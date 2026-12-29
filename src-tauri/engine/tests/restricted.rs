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
