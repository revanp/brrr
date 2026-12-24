//! Runs the engine against real servers. Start them, then:
//! `cargo test --manifest-path src-tauri/engine/Cargo.toml --test databases -- --ignored`
//!
//! Every test makes its own tables, so they can run in parallel. The addresses can be changed with
//! `BRRR_TEST_POSTGRES`, `BRRR_TEST_MYSQL` and `BRRR_TEST_MONGO`.

use brrr_engine::stop::Stop;
use brrr_engine::{Request, Server};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Db {
    server: Arc<Server>,
    database: &'static str,
    schema: &'static str,
}

impl Db {
    async fn open(driver: &str) -> Self {
        let (variable, default, database, schema) = match driver {
            "postgres" => (
                "BRRR_TEST_POSTGRES",
                "postgresql://postgres:brrr@127.0.0.1:55432/postgres",
                "postgres",
                "public",
            ),
            "mysql" => (
                "BRRR_TEST_MYSQL",
                "mysql://root:brrr@127.0.0.1:53306/brrr",
                "brrr",
                "",
            ),
            _ => (
                "BRRR_TEST_MONGO",
                "mongodb://127.0.0.1:57017",
                "brrr_test",
                "",
            ),
        };
        let db = Self {
            server: Arc::new(Server::new()),
            database,
            schema,
        };
        let request = json!({"action": "connect", "driver": driver, "uri": std::env::var(variable).unwrap_or(default.into())});
        db.send(request).await.unwrap();
        db
    }

    fn request(&self, mut request: Value) -> Request {
        request["connection"] = json!("test");
        request["database"] = json!(self.database);
        request["schema"] = json!(self.schema);
        serde_json::from_value(request).unwrap()
    }

    async fn send(&self, request: Value) -> Result<Value, String> {
        self.server.handle(self.request(request)).await
    }

    async fn run(&self, query: &str) -> Result<Value, String> {
        self.send(json!({"action": "run", "query": query, "run": query}))
            .await
    }

    /// Starts a request, cancels it once it is under way, and returns its outcome.
    async fn cancel(&self, mut request: Value) -> Result<Value, String> {
        request["run"] = json!("slow");
        let (server, request) = (self.server.clone(), self.request(request));
        let work = tokio::spawn(async move { server.handle(request).await });
        tokio::time::sleep(Duration::from_millis(700)).await;
        let found = self.send(json!({"action": "cancel", "run": "slow"})).await;
        assert_eq!(found, Ok(json!(true)));
        work.await.unwrap()
    }
}

async fn many_rows(db: &Db, table: &str) {
    db.run(&format!("DROP TABLE IF EXISTS {table}"))
        .await
        .unwrap();
    let fill = if db.schema.is_empty() {
        let digits = "(SELECT 0 d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)";
        format!("CREATE TABLE {table} AS SELECT a.d+10*b.d+100*c.d+1000*d.d AS id, REPEAT('x', 100) AS body FROM {digits} a, {digits} b, {digits} c, {digits} d")
    } else {
        format!("CREATE TABLE {table} AS SELECT id, repeat('x', 100) AS body FROM generate_series(1, 10000) id")
    };
    db.run(&fill).await.unwrap();
}

async fn stops_reading_at_the_limit(driver: &str) {
    let db = Db::open(driver).await;
    many_rows(&db, "limit_rows").await;
    // A hundred million rows are too many to read, so this only returns if the server was told to stop.
    let results = db
        .run("SELECT * FROM limit_rows a, limit_rows b")
        .await
        .unwrap();
    assert_eq!(results[0]["rows"].as_array().unwrap().len(), 500);
    assert_eq!(results[0]["more"], true);
    // The connection has to be usable afterwards.
    let results = db.run("SELECT 1 AS one").await.unwrap();
    assert_eq!(results[0]["rows"], json!([["1"]]));
}

/// Cutting the first statement short would lose the second one.
async fn finishes_statements_after_a_long_read(driver: &str) {
    let db = Db::open(driver).await;
    many_rows(&db, "limit_then_write").await;
    let results = db
        .run("SELECT * FROM limit_then_write; UPDATE limit_then_write SET body = 'done' WHERE id = 7")
        .await
        .unwrap();
    assert_eq!(results[0]["more"], true);
    assert_eq!(results[1]["affected"], 1);
    let results = db
        .run("SELECT body FROM limit_then_write WHERE id = 7")
        .await
        .unwrap();
    assert_eq!(results[0]["rows"], json!([["done"]]));
}

async fn separates_results(driver: &str) {
    let db = Db::open(driver).await;
    db.run("DROP TABLE IF EXISTS parts").await.unwrap();
    let results = db
        .run("CREATE TABLE parts (id int); INSERT INTO parts VALUES (1), (2); SELECT id FROM parts WHERE id > 5; SELECT 'a' AS x, NULL AS y")
        .await
        .unwrap();
    let results = results.as_array().unwrap();
    assert_eq!(results.len(), 4);
    assert_eq!(results[1]["affected"], 2);
    assert_eq!(
        (&results[2]["columns"], &results[2]["rows"]),
        (&json!(["id"]), &json!([]))
    );
    assert_eq!(
        (&results[3]["columns"], &results[3]["rows"]),
        (&json!(["x", "y"]), &json!([["a", null]]))
    );
    let one = db
        .send(json!({"action": "query", "query": "SELECT 1 AS a; SELECT 2 AS b"}))
        .await
        .unwrap();
    assert_eq!(
        (&one["columns"], &one["rows"]),
        (&json!(["a"]), &json!([["1"]]))
    );
}

async fn cancels_on_the_server(driver: &str, sleep: &str, still_running: &str) {
    let db = Db::open(driver).await;
    let start = Instant::now();
    let error = db
        .cancel(json!({"action": "run", "query": sleep}))
        .await
        .unwrap_err();
    assert!(error.starts_with("Query stopped."), "{error}");
    assert!(start.elapsed() < Duration::from_secs(5));
    let left = db.run(still_running).await.unwrap();
    assert_eq!(left[0]["rows"], json!([["0"]]));
    let found = db.send(json!({"action": "cancel", "run": "slow"})).await;
    assert_eq!(found, Ok(json!(false)));
}

/// A failure must not hide behind the results of earlier statements.
async fn reports_errors_in_later_statements(driver: &str) {
    let db = Db::open(driver).await;
    for query in [
        "SELECT nope",
        "SELECT 1; SELECT nope; SELECT 2",
        "SELECT 1; SELECT nope",
    ] {
        let error = db.run(query).await.unwrap_err();
        assert!(error.contains("nope"), "{error}");
    }
    let results = db.run("SELECT 3").await.unwrap();
    assert_eq!(results[0]["rows"], json!([["3"]]));
}

/// An edit that fails partway must leave nothing behind.
async fn edits_are_all_or_nothing(driver: &str) {
    let db = Db::open(driver).await;
    db.run("DROP TABLE IF EXISTS edits").await.unwrap();
    db.run(
        "CREATE TABLE edits (id int PRIMARY KEY, price decimal(8,2), day date, note varchar(20))",
    )
    .await
    .unwrap();
    let apply =
        |edits: Value| db.send(json!({"action": "apply", "object": "edits", "edits": edits}));
    apply(json!([
        {"values": {"id": "1", "price": "9.50", "day": "2026-12-24", "note": null}},
        {"values": {"id": "2", "note": "two"}}
    ]))
    .await
    .unwrap();
    let error = apply(json!([
        {"before": {"id": "1", "note": null}, "values": {"note": "changed"}},
        {"before": {"id": "2", "note": "stale"}, "values": {"note": "changed"}}
    ]))
    .await
    .unwrap_err();
    assert!(error.contains("expected one changed row"), "{error}");
    let page = db
        .send(json!({"action": "preview", "object": "edits"}))
        .await
        .unwrap();
    assert_eq!(
        page["rows"],
        json!([["1", "9.50", "2026-12-24", null], ["2", null, null, "two"]])
    );
    assert_eq!(page["types"].as_array().unwrap().len(), 4);
}

macro_rules! on_sql_servers {
    ($($test:ident),*) => {
        mod postgres { $(#[tokio::test] #[ignore = "needs a database"] async fn $test() { super::$test("postgres").await })* }
        mod mysql { $(#[tokio::test] #[ignore = "needs a database"] async fn $test() { super::$test("mysql").await })* }
    };
}
on_sql_servers!(
    stops_reading_at_the_limit,
    finishes_statements_after_a_long_read,
    separates_results,
    reports_errors_in_later_statements,
    edits_are_all_or_nothing
);

#[tokio::test]
#[ignore = "needs a database"]
async fn postgres_cancels_on_the_server() {
    cancels_on_the_server("postgres", "SELECT pg_sleep(20)", "SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query = 'SELECT pg_sleep(20)'").await;
}

/// Reading the column types waits for the lock as well, and stopping only that must not let the write through.
#[tokio::test]
#[ignore = "needs a database"]
async fn postgres_stops_a_write_that_waits_for_a_lock() {
    let db = Db::open("postgres").await;
    db.run("DROP TABLE IF EXISTS locked; CREATE TABLE locked AS SELECT 1 AS id")
        .await
        .unwrap();
    let (server, lock) = (db.server.clone(), db.request(json!({"action": "run", "run": "lock", "query": "BEGIN; LOCK TABLE locked; SELECT pg_sleep(4); COMMIT"})));
    let lock = tokio::spawn(async move { server.handle(lock).await });
    tokio::time::sleep(Duration::from_millis(500)).await;
    let error = db
        .cancel(json!({"action": "run", "query": "UPDATE locked SET id = 2"}))
        .await
        .unwrap_err();
    assert_eq!(error, "Query stopped.");
    lock.await.unwrap().unwrap();
    let results = db.run("SELECT id FROM locked").await.unwrap();
    assert_eq!(results[0]["rows"], json!([["1"]]));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn postgres_does_not_report_a_real_failure_as_stopped() {
    let db = Db::open("postgres").await;
    let query = "DO $$ BEGIN PERFORM pg_sleep(20); EXCEPTION WHEN query_canceled THEN RAISE 'disk full'; END $$";
    let error = db
        .cancel(json!({"action": "run", "query": query}))
        .await
        .unwrap_err();
    assert!(error.contains("disk full"), "{error}");
}

#[tokio::test]
#[ignore = "needs a database"]
async fn mysql_says_what_ran_before_a_read_failed() {
    let db = Db::open("mysql").await;
    db.run("DROP TABLE IF EXISTS logs; CREATE TABLE logs (id int PRIMARY KEY, body text); INSERT INTO logs VALUES (1, '{}'), (2, 'broken')")
        .await
        .unwrap();
    let error = db
        .run("UPDATE logs SET id = 3 WHERE id = 1; SELECT JSON_EXTRACT(body, '$.x') FROM logs")
        .await
        .unwrap_err();
    assert!(
        error.starts_with("Statement 2 failed") && error.contains("already ran"),
        "{error}"
    );
}

/// The same id can belong to someone else's query on another server behind the address.
#[tokio::test]
#[ignore = "needs a database"]
async fn mysql_never_stops_queries_on_another_server() {
    let uri =
        std::env::var("BRRR_TEST_MYSQL").unwrap_or("mysql://root:brrr@127.0.0.1:53306/brrr".into());
    let stop = Stop::Mysql {
        opts: mysql_async::Opts::from_url(&uri).unwrap(),
        id: 1,
        server: "9:elsewhere:3306".into(),
    };
    assert_eq!(
        stop.send().await,
        Err("reached a different server".to_string())
    );
}

#[tokio::test]
#[ignore = "needs a database"]
async fn mysql_cancels_on_the_server() {
    cancels_on_the_server("mysql", "SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c", "SELECT COUNT(*) FROM information_schema.processlist WHERE info LIKE '%columns a, information_schema.columns b%' AND id <> CONNECTION_ID()").await;
}

#[tokio::test]
#[ignore = "needs a database"]
async fn result_columns_have_types() {
    let db = Db::open("postgres").await;
    let results = db
        .run("SELECT 1::int8, 'a'::text, ARRAY[1], '{}'::jsonb")
        .await
        .unwrap();
    assert_eq!(
        results[0]["types"],
        json!(["int8", "text", "int4[]", "jsonb"])
    );
    let db = Db::open("mysql").await;
    db.run("DROP TABLE IF EXISTS typed").await.unwrap();
    db.run("CREATE TABLE typed (a bigint, b varchar(9), c text, d blob, e enum('x'), f decimal(5,2), g json, h datetime)")
        .await
        .unwrap();
    let results = db.run("SELECT * FROM typed").await.unwrap();
    assert_eq!(
        results[0]["types"],
        json!(["bigint", "varchar", "text", "blob", "enum", "decimal", "json", "datetime"])
    );
}

#[tokio::test]
#[ignore = "needs a database"]
async fn mysql_keeps_to_the_connection_limit() {
    let server = Arc::new(Server::new());
    let uri =
        std::env::var("BRRR_TEST_MYSQL").unwrap_or("mysql://root:brrr@127.0.0.1:53306/brrr".into());
    let send = |request: Value| {
        let server = server.clone();
        async move {
            server
                .handle(serde_json::from_value(request).unwrap())
                .await
        }
    };
    send(json!({"action": "connect", "connection": "test", "driver": "mysql", "uri": uri, "settings": {"pool": 2}}))
        .await
        .unwrap();
    let start = Instant::now();
    let sleep = |n: u8| {
        send(
            json!({"action": "run", "run": n.to_string(), "connection": "test", "database": "brrr", "query": "SELECT SLEEP(0.6)"}),
        )
    };
    let (a, b, c) = tokio::join!(sleep(1), sleep(2), sleep(3));
    assert!(a.is_ok() && b.is_ok() && c.is_ok());
    // The third query has to wait for one of the first two.
    assert!(start.elapsed() > Duration::from_millis(1100));
}

#[tokio::test]
#[ignore = "needs a database"]
async fn mongo_edits_keep_types_and_other_peoples_changes() {
    let db = Db::open("mongo").await;
    let command = |command: String| db.send(json!({"action": "command", "query": command}));
    let reply = |result: Value| -> Value {
        serde_json::from_str(result["rows"][0][0].as_str().unwrap()).unwrap()
    };
    let _ = command(json!({"drop": "typed"}).to_string()).await;
    command(r#"{"insert":"typed","documents":[{"_id":{"$numberLong":"9007199254740993"},"z":{"$numberLong":"5"},"whole":2.0,"name":"a"}]}"#.into())
        .await
        .unwrap();
    let page = db
        .send(json!({"action": "preview", "object": "typed"}))
        .await
        .unwrap();
    let shown = page["rows"][0][0].as_str().unwrap();
    let edit = db
        .send(json!({"action": "editDocument", "object": "typed", "query": shown}))
        .await
        .unwrap();
    let edit = edit.as_str().unwrap();
    let mine = edit.replacen(r#""name": "a""#, r#""name": "mine""#, 1);
    assert_eq!(reply(command(mine.clone()).await.unwrap())["nModified"], 1);
    let kept = json!({"count": "typed", "query": {"z": {"$type": "long"}, "whole": {"$type": "double"}, "name": "mine"}});
    assert_eq!(reply(command(kept.to_string()).await.unwrap())["n"], 1);
    // The document no longer is what `edit` was made from.
    assert_eq!(reply(command(mine).await.unwrap())["n"], 0);
}

#[tokio::test]
#[ignore = "needs a database"]
async fn mongo_finds_pages_and_cancels() {
    let db = Db::open("mongo").await;
    let command =
        |command: Value| db.send(json!({"action": "command", "query": command.to_string()}));
    let _ = command(json!({"drop": "items"})).await;
    let documents: Vec<Value> = (0..600).map(|n| json!({"_id": n})).collect();
    command(json!({"insert": "items", "documents": documents}))
        .await
        .unwrap();
    let find = |query: &str, limit: usize| json!({"action": "query", "object": "items", "query": query, "sort": r#"{"_id":-1}"#, "limit": limit});
    let page = db.send(find("{}", 0)).await.unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 500);
    assert_eq!(page["more"], true);
    let page = db.send(find(r#"{"_id":{"$lt":2}}"#, 5)).await.unwrap();
    assert_eq!(page["rows"], json!([[r#"{"_id":1}"#], [r#"{"_id":0}"#]]));

    let slow = find(r#"{"$where":"sleep(100) || true"}"#, 500);
    assert_eq!(db.cancel(slow).await.unwrap_err(), "Query stopped.");
}
