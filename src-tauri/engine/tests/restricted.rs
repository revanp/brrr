use brrr_engine::{Request, Server};
use serde_json::json;

#[tokio::test]
async fn sqlite_agent_access_preserves_the_original_file() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("sample.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1); CREATE TABLE orders(uid INTEGER REFERENCES users(id)); INSERT INTO orders VALUES(1)").unwrap();
    let profiles = folder.path().join("connections.json");
    std::fs::write(&profiles,r#"[{"id":"local","name":"Example","driver":"sqlite","safety":{"environment":"Production","readOnly":true}}]"#).unwrap();
    let server = Server::with_profiles(std::sync::Arc::new(
        brrr_engine::ProfileStore::load_sync(profiles).unwrap(),
    ));
    server.handle(serde_json::from_value(json!({"action":"connect","driver":"sqlite","settings":{"file":path},"connection":"local"})).unwrap()).await.unwrap();
    let req = |action: &str, query: &str| Request {
        action: action.into(),
        connection: "local".into(),
        database: "main".into(),
        schema: "main".into(),
        object: "orders".into(),
        query: query.into(),
        ..Default::default()
    };
    for action in ["run", "command", "apply", "editDocument"] {
        assert!(server
            .handle(req(action, "DELETE FROM users"))
            .await
            .is_err());
    }
    let links = server
        .restricted(req("relations", ""), false)
        .await
        .unwrap();
    assert_eq!(links["rows"][0][5], "users");
    assert!(server
        .restricted(req("query", "select 1"), false)
        .await
        .is_err());
    for sql in [
        "DELETE FROM users",
        "SELECT 1; DELETE FROM users",
        "PRAGMA query_only=0",
        "ATTACH ':memory:' AS tempdb",
        "SELECT load_extension('x')",
        "VACUUM",
        "CREATE TEMP TABLE bad(id)",
    ] {
        assert!(
            server.restricted(req("query", sql), true).await.is_err(),
            "{sql}"
        );
        assert_eq!(
            db.query_row("SELECT id FROM users", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            1
        );
    }
    let result = server
        .restricted(req("query", "select count(*) from users"), true)
        .await
        .unwrap();
    assert_eq!(result["rows"].as_array().unwrap().len(), 1);
    assert!(server
        .restricted(req("explain", "select * from users"), true)
        .await
        .is_ok());
}

#[tokio::test]
async fn sqlite_relations_use_the_real_names() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("sample.db");
    rusqlite::Connection::open(&path).unwrap().execute_batch("CREATE TABLE authors(id INTEGER PRIMARY KEY); CREATE TABLE articles(author INTEGER REFERENCES Authors(ID)); CREATE TABLE drafts(author INTEGER REFERENCES AUTHORS)").unwrap();
    let server = Server::new();
    server.handle(serde_json::from_value(json!({"action":"connect","driver":"sqlite","settings":{"file":path},"connection":"local"})).unwrap()).await.unwrap();
    for (table, count) in [("articles", 1), ("drafts", 1), ("authors", 2)] {
        let links = server.handle(serde_json::from_value(json!({"action":"relations","connection":"local","database":"main","schema":"main","object":table})).unwrap()).await.unwrap();
        let rows = links["rows"].as_array().unwrap();
        assert_eq!(rows.len(), count, "{table}");
        for row in rows {
            assert_eq!((&row[5], &row[6]), (&json!("authors"), &json!("id")));
        }
    }
}

#[tokio::test]
async fn read_only_sqlite_answers_catalog_queries_and_explains() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("sample.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE notes(id INTEGER); INSERT INTO notes VALUES(1)")
        .unwrap();
    let profiles = folder.path().join("connections.json");
    std::fs::write(&profiles,r#"[{"id":"local","name":"Example","driver":"sqlite","safety":{"environment":"","readOnly":true}}]"#).unwrap();
    let server = Server::with_profiles(std::sync::Arc::new(
        brrr_engine::ProfileStore::load_sync(profiles).unwrap(),
    ));
    server.handle(serde_json::from_value(json!({"action":"connect","driver":"sqlite","settings":{"file":path},"connection":"local"})).unwrap()).await.unwrap();
    let send = |action: &str, query: &str| {
        server.handle(Request {
            action: action.into(),
            connection: "local".into(),
            query: query.into(),
            ..Default::default()
        })
    };
    let found = send("query", "SELECT json_object('sql', sql) FROM sqlite_schema")
        .await
        .unwrap();
    assert!(found["rows"][0][0].as_str().unwrap().contains("notes"));
    send("run", "EXPLAIN QUERY PLAN SELECT id FROM notes")
        .await
        .unwrap();
    // The prefix is for agents, not for the editor.
    assert_eq!(
        send("run", "SELECT nope FROM notes").await.unwrap_err(),
        "no such column: nope"
    );
    for query in ["DELETE FROM notes", "SELECT 1; DELETE FROM notes"] {
        assert!(send("query", query).await.is_err(), "{query}");
    }
    let left: i32 = db
        .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
        .unwrap();
    assert_eq!(left, 1);
}
