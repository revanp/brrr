use brrr_engine::Server;
use serde_json::{json, Value};

async fn send(server: &Server, action: &str, query: &str) -> Result<Value, String> {
    server.handle(serde_json::from_value(json!({"action":action,"query":query,"session":"tab","connection":"demo","run":"test"})).unwrap()).await
}

#[tokio::test]
async fn sqlite_transactions_are_isolated_and_fail_closed() {
    let db = tempfile::NamedTempFile::new().unwrap();
    let observer = rusqlite::Connection::open(db.path()).unwrap();
    observer
        .execute_batch("CREATE TABLE t(id INTEGER PRIMARY KEY);")
        .unwrap();
    let count = || {
        observer
            .query_row("SELECT COUNT(*) FROM t", [], |row| row.get::<_, i64>(0))
            .unwrap()
    };
    let server = Server::new();
    server.handle(serde_json::from_value(json!({"connection":"demo","action":"connect","driver":"sqlite","settings":{"file":db.path()}})).unwrap()).await.unwrap();
    let batch=send(&server,"beginRun","WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<501) INSERT INTO t SELECT i FROM n RETURNING id; UPDATE t SET id=id WHERE id>501 RETURNING id; SELECT * FROM t").await.unwrap();
    assert_eq!(batch[0]["affected"], 501);
    assert_eq!(batch[0]["rows"].as_array().unwrap().len(), 500);
    assert_eq!(batch[1]["affected"], 0);
    assert!(batch[2]["affected"].is_null());
    send(&server, "rollback", "").await.unwrap();
    send(&server, "releaseSession", "").await.unwrap();
    assert_eq!(count(), 0);
    send(
        &server,
        "beginRun",
        "CREATE TEMP TABLE tmp AS SELECT 7 AS id; INSERT INTO t SELECT * FROM tmp",
    )
    .await
    .unwrap();
    assert_eq!(count(), 0);
    assert_eq!(
        send(&server, "sessionRun", "SELECT id FROM t")
            .await
            .unwrap()[0]["rows"][0][0],
        json!("7")
    );
    send(&server, "commit", "").await.unwrap();
    assert_eq!(count(), 1);
    send(&server, "sessionRun", "INSERT INTO t SELECT id+1 FROM tmp")
        .await
        .unwrap();
    send(&server, "rollback", "").await.unwrap();
    assert_eq!(count(), 1);
    for bad in ["COMMIT", "END", "INSERT INTO missing VALUES (1)"] {
        assert!(send(&server, "atomicRun", &format!("DELETE FROM t; {bad}"))
            .await
            .is_err());
        assert_eq!(count(), 1);
    }
    send(&server, "sessionRun", "DELETE FROM t").await.unwrap();
    assert!(send(&server, "sessionRun", "SELECT * FROM missing")
        .await
        .is_err());
    assert_eq!(count(), 1);
    assert!(send(&server, "sessionRun", "SELECT 1").await.is_err());
    send(&server, "atomicRun", "INSERT INTO t VALUES(8)")
        .await
        .unwrap();
    assert_eq!(count(), 2);
    send(&server, "beginRun", "DELETE FROM t").await.unwrap();
    let slow = send(
        &server,
        "sessionRun",
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*) FROM n",
    );
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        server
            .handle(serde_json::from_value(json!({"action":"cancel","run":"test"})).unwrap())
            .await
    };
    let (stopped, cancelled) = tokio::join!(slow, cancel);
    assert_eq!(cancelled.unwrap(), json!(true));
    assert!(stopped.unwrap_err().starts_with("Query stopped."));
    assert_eq!(count(), 2);
    send(&server, "beginRun", "DELETE FROM t").await.unwrap();
    send(&server, "disconnect", "").await.unwrap();
    assert_eq!(count(), 2);
}
