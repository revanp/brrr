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

/// The first column of a page, as one string.
async fn page(db: &Db, table: &str, mut options: Value) -> Result<String, String> {
    options["action"] = json!("preview");
    options["object"] = json!(table);
    let page = db.send(options).await?;
    let rows = page["rows"].as_array().unwrap().iter();
    let more = if page["more"] == true { "+" } else { "" };
    Ok(rows
        .map(|r| r[0].as_str().unwrap())
        .collect::<Vec<_>>()
        .join(" ")
        + more)
}

async fn tables_are_paged_sorted_and_filtered(driver: &str) {
    let db = Db::open(driver).await;
    let collate = if db.schema.is_empty() {
        " COLLATE utf8mb4_unicode_ci"
    } else {
        ""
    };
    db.run(&format!("DROP TABLE IF EXISTS paged; CREATE TABLE paged (id bigint PRIMARY KEY, name varchar(50){collate}, price decimal(10,2), at date);
        INSERT INTO paged VALUES (3, 'Ayu', 1.50, '2024-01-01'), (1, 'O''Reilly', 2.50, '2024-01-02'), (2, '50%_!', 1.50, NULL), (4, NULL, 1.50, '2024-01-04'), (9007199254740993, 'budi', 9, '2025-01-01')"))
        .await
        .unwrap();
    let show = |options: Value| page(&db, "paged", options);
    let big = "9007199254740993";
    assert_eq!(show(json!({"limit": 2})).await.unwrap(), "1 2+");
    assert_eq!(show(json!({"limit": 2, "offset": 4})).await.unwrap(), big);
    // Equal prices fall back to the key, across pages.
    let price = json!({"column": "price"});
    assert_eq!(
        show(json!({"limit": 2, "order": price})).await.unwrap(),
        "2 3+"
    );
    assert_eq!(
        show(json!({"limit": 2, "offset": 2, "order": price}))
            .await
            .unwrap(),
        "4 1+"
    );
    let filtered = |column: &str, operator: &str, values: &[&str]| {
        show(json!({"conditions": [{"column": column, "operator": operator, "values": values}]}))
    };
    for (column, operator, values, expected) in [
        ("name", "contains", &["50%_!"][..], "2"),
        ("name", "contains", &["%"], "2"),
        ("name", "contains", &["AY"], "3"),
        ("name", "starts", &["o'"], "1"),
        ("name", "=", &["O'Reilly"], "1"),
        ("name", "=", &["' OR 1=1 --"], ""),
        ("name", "null", &[], "4"),
        ("name", "in", &["Ayu", "budi"], &format!("3 {big}")),
        ("id", "=", &[big], big),
        ("id", ">=", &["4"], &format!("4 {big}")),
        ("id", "!=", &["4"], &format!("1 2 3 {big}")),
        ("price", "between", &["2", "2.50"], "1"),
        ("at", "<", &["2024-01-02"], "3"),
        ("at", "notnull", &[], &format!("1 3 4 {big}")),
    ] {
        assert_eq!(
            filtered(column, operator, values).await.as_deref(),
            Ok(expected),
            "{column} {operator} {values:?}"
        );
    }
    assert!(filtered("id", "=", &["abc"]).await.is_err());
    assert!(filtered("id; DROP TABLE paged", "=", &["1"]).await.is_err());
    let either = json!({"any": true, "conditions": [{"column": "id", "operator": "=", "values": ["1"]}, {"column": "name", "operator": "=", "values": ["Ayu"]}]});
    assert_eq!(show(either).await.unwrap(), "1 3");

    many_rows(&db, "many_paged").await;
    assert_eq!(
        page(&db, "many_paged", json!({"limit": 1000}))
            .await
            .unwrap()
            .split(' ')
            .count(),
        1000
    );
}

/// Rows with every kind of value can be cleared and deleted, but not after someone changed them.
async fn rows_can_be_deleted_and_set_to_null(driver: &str) {
    let db = Db::open(driver).await;
    let columns = if db.schema.is_empty() {
        "a tinyint(1), b decimal(12,2), c float, d double, e date, f time(3), g datetime(3), h timestamp NULL, j json, k enum('a','b'), l binary(4), m blob, n bit(3), o char(5), p year, q text"
    } else {
        "a boolean, b numeric(12,2), c real, d double precision, e date, f time, g timestamp, h timestamptz, j json, k jsonb, l bytea, m uuid, n text[], o char(5), p interval, q text, r json[], s tstzrange, t inet, u point, v xml"
    };
    let values = if db.schema.is_empty() {
        "1, 1.50, 0.1, 1e20, '2024-02-29', '10:11:12.5', '2024-01-01 10:00:00.123', '2024-01-01 10:00:00', '{\"b\": 1.0, \"a\": [1, 2]}', 'b', x'00ff10', x'fffe', 5, 'ab', 2024, 'O''R \\\\ \"x\"'"
    } else {
        "true, 1.50, 0.1, 1e20, '2024-02-29', '10:11:12.5', '2024-01-01 10:00:00.123', '2024-01-01 10:00:00+07', '{\"b\": 1.0,  \"a\": [1, 2]}', '{\"a\":1}', '\\x00ff10', gen_random_uuid(), '{a,\"b c\"}', 'ab', '1 day 2 hours', 'O''R \\ \"x\"', array['{\"a\": 1}'::json], '[2024-01-01,2024-02-01)', '10.0.0.1', '(1,2)', '<a>1</a>'"
    };
    db.run(&format!("DROP TABLE IF EXISTS typed_rows; CREATE TABLE typed_rows (id int PRIMARY KEY, {columns}); INSERT INTO typed_rows VALUES (1, {values}), (2, {values})"))
        .await
        .unwrap();
    let load = || async {
        let page = db
            .send(json!({"action": "preview", "object": "typed_rows"}))
            .await
            .unwrap();
        let names: Vec<String> = serde_json::from_value(page["columns"].clone()).unwrap();
        let rows = page["rows"].as_array().unwrap().clone();
        rows.into_iter()
            .map(|row| {
                let values = row.as_array().unwrap().clone();
                Value::Object(names.iter().cloned().zip(values).collect())
            })
            .collect::<Vec<_>>()
    };
    let apply =
        |edits: Value| db.send(json!({"action": "apply", "object": "typed_rows", "edits": edits}));
    let rows = load().await;
    let remove = |row: &Value| json!({"before": row, "values": {}, "remove": true});
    assert_eq!(
        apply(json!([remove(&rows[0])])).await,
        Ok(Value::Null),
        "{}",
        rows[0]
    );

    // Every nullable column can be cleared, one at a time.
    for name in rows[1].as_object().unwrap().keys().filter(|n| *n != "id") {
        let row = load().await.remove(0);
        let unreadable = db.schema.is_empty() && matches!(name.as_str(), "l" | "m");
        let result = apply(json!([{"before": row, "values": {name: null}}])).await;
        assert_eq!(result.is_ok(), !unreadable, "{name}: {result:?}");
    }
    assert_eq!(load().await[0]["q"], Value::Null);

    // What was reviewed is no longer there, so neither change is kept.
    let edit = json!({"before": load().await[0], "values": {"q": "mine"}});
    let error = apply(json!([edit, remove(&rows[1])])).await.unwrap_err();
    assert!(error.contains("expected one changed row"), "{error}");
    assert_eq!(load().await[0]["q"], Value::Null);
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
    edits_are_all_or_nothing,
    tables_are_paged_sorted_and_filtered,
    rows_can_be_deleted_and_set_to_null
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

#[tokio::test]
#[ignore = "needs a server"]
async fn postgres_without_a_database_lists_them_all() {
    let db = Db::open("postgres").await;
    db.run("DROP ROLE IF EXISTS brrr_homeless; CREATE ROLE brrr_homeless LOGIN PASSWORD 'brrr'")
        .await
        .unwrap();
    let address = std::env::var("BRRR_TEST_POSTGRES")
        .unwrap_or("postgresql://postgres:brrr@127.0.0.1:55432/postgres".into());
    let server = address
        .rsplit('@')
        .next()
        .unwrap()
        .split('/')
        .next()
        .unwrap();
    let connect = |path: &str| {
        let uri = format!("postgresql://brrr_homeless:brrr@{server}{path}");
        let request = json!({"action": "connect", "driver": "postgres", "uri": uri, "connection": "homeless"});
        db.server.handle(serde_json::from_value(request).unwrap())
    };

    // A name that was given is never swapped for another.
    let wrong = connect("/brrr_missing").await.unwrap_err();
    assert!(wrong.contains("brrr_missing"), "{wrong}");

    connect("").await.unwrap();
    let request = json!({"action": "databases", "connection": "homeless"});
    let found = db
        .server
        .handle(serde_json::from_value(request).unwrap())
        .await
        .unwrap();
    assert!(found.as_array().unwrap().contains(&json!("postgres")));
    db.run("DROP ROLE brrr_homeless").await.unwrap();
}

mod transfers {
    use super::*;
    use brrr_engine::Transfer;
    use std::sync::Mutex;

    /// Two connections on one engine, as "test" and "other".
    async fn pair(from: &str, to: &str) -> (Db, Db) {
        let (source, target) = (Db::open(from).await, Db::open(to).await);
        let uri = match to {
            "postgres" => std::env::var("BRRR_TEST_POSTGRES")
                .unwrap_or("postgresql://postgres:brrr@127.0.0.1:55432/postgres".into()),
            "mysql" => std::env::var("BRRR_TEST_MYSQL")
                .unwrap_or("mysql://root:brrr@127.0.0.1:53306/brrr".into()),
            _ => std::env::var("BRRR_TEST_MONGO").unwrap_or("mongodb://127.0.0.1:57017".into()),
        };
        let request = json!({"action": "connect", "driver": to, "uri": uri, "connection": "other"});
        source
            .server
            .handle(serde_json::from_value(request).unwrap())
            .await
            .unwrap();
        (source, target)
    }

    fn order(source: &Db, target: &Db, schema: &str, more: Value) -> Transfer {
        let mut order = json!({
            "run": "transfer",
            "source": {"connection": "test", "database": source.database, "schema": source.schema},
            "target": {"connection": "other", "database": target.database, "schema": schema},
            "whole": true,
        });
        for (key, value) in more.as_object().unwrap() {
            order[key] = value.clone();
        }
        serde_json::from_value(order).unwrap()
    }

    fn columns(names: &[(&str, &str)]) -> Value {
        names
            .iter()
            .map(|(name, kind)| json!({"from": name, "to": name, "type": kind}))
            .collect()
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn mysql_to_postgres_and_back_keeps_values() {
        let (my, pg) = pair("mysql", "postgres").await;
        my.run("DROP TABLE IF EXISTS moved_out, moved_back")
            .await
            .unwrap();
        let fields = "id BIGINT UNSIGNED PRIMARY KEY, name VARCHAR(50), body LONGBLOB, price DECIMAL(30,10), ratio FLOAT, big DOUBLE, flag BIT(1), bits BIT(5), at DATETIME(6), day DATE, clock TIME, doc JSON, pick ENUM('a','b')";
        my.run(&format!(
            "CREATE TABLE moved_out ({fields}); CREATE TABLE moved_back ({fields})"
        ))
        .await
        .unwrap();
        my.run(r#"INSERT INTO moved_out VALUES
            (18446744073709551615, 'it''s \\ tab\t line\n é 🎉', X'00FF5C27', 12345678901234567890.1234567890, 0.1, 1e300, b'1', b'10101', '2024-02-29 23:59:59.123456', '1999-12-31', '23:01:02', '{"a": [1, "é"]}', 'b'),
            (0, '', '', -1, -2.5, 0, b'0', b'0', '1000-01-01 00:00:00', '1000-01-01', '00:00:00', 'null', 'a'),
            (2, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)"#)
            .await
            .unwrap();
        pg.run("DROP TABLE IF EXISTS moved_out; CREATE TABLE moved_out (id numeric(20) PRIMARY KEY, name varchar(50), body bytea, price numeric(30,10), ratio real, big double precision, flag boolean, bits bit(5), at timestamp(6), day date, clock time, doc jsonb, pick varchar(255))")
            .await
            .unwrap();
        let there = columns(&[
            ("id", "numeric(20)"),
            ("name", "varchar(50)"),
            ("body", "bytea"),
            ("price", "numeric(30,10)"),
            ("ratio", "real"),
            ("big", "double precision"),
            ("flag", "boolean"),
            ("bits", "bit(5)"),
            ("at", "timestamp(6)"),
            ("day", "date"),
            ("clock", "time"),
            ("doc", "jsonb"),
            ("pick", "varchar(255)"),
        ]);
        let steps =
            json!([{"kind": "copy", "from": "moved_out", "to": "moved_out", "columns": there}]);
        my.server
            .transfer(order(&my, &pg, "public", json!({"steps": steps})), |_| {})
            .await
            .unwrap();
        let back = columns(&[
            ("id", "bigint unsigned"),
            ("name", "varchar(50)"),
            ("body", "longblob"),
            ("price", "decimal(30,10)"),
            ("ratio", "float"),
            ("big", "double"),
            ("flag", "bit(1)"),
            ("bits", "bit(5)"),
            ("at", "datetime(6)"),
            ("day", "date"),
            ("clock", "time"),
            ("doc", "json"),
            ("pick", "enum('a','b')"),
        ]);
        let (pg, my) = pair("postgres", "mysql").await;
        let steps =
            json!([{"kind": "copy", "from": "moved_out", "to": "moved_back", "columns": back}]);
        pg.server
            .transfer(order(&pg, &my, "", json!({"steps": steps})), |_| {})
            .await
            .unwrap();
        let same = my
            .run("SELECT count(*) FROM moved_out a JOIN moved_back b ON a.id = b.id AND BINARY a.name <=> BINARY b.name AND a.body <=> b.body AND a.price <=> b.price AND a.ratio <=> b.ratio AND a.big <=> b.big AND a.flag <=> b.flag AND a.bits <=> b.bits AND a.at <=> b.at AND a.day <=> b.day AND a.clock <=> b.clock AND a.doc <=> b.doc AND a.pick <=> b.pick")
            .await
            .unwrap();
        assert_eq!(same[0]["rows"], json!([["3"]]));
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn postgres_to_sqlite_keeps_floats() {
        let pg = Db::open("postgres").await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("floats.db");
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch("CREATE TABLE floats (id integer, v real)")
            .unwrap();
        pg.run("DROP TABLE IF EXISTS floats; CREATE TABLE floats AS SELECT 1 AS id, 0.1::float8 + 0.2::float8 AS v UNION ALL SELECT 2, -1.7976931348623157e308")
            .await
            .unwrap();
        let request = json!({"action": "connect", "driver": "sqlite", "connection": "file", "settings": {"file": path}});
        pg.server
            .handle(serde_json::from_value(request).unwrap())
            .await
            .unwrap();
        let steps = json!([{"kind": "copy", "from": "floats", "to": "floats", "columns": columns(&[("id", "integer"), ("v", "real")])}]);
        let order = order(
            &pg,
            &pg,
            "main",
            json!({"steps": steps, "target": {"connection": "file", "database": "main", "schema": "main"}}),
        );
        pg.server.transfer(order, |_| {}).await.unwrap();
        let conn = rusqlite::Connection::open(&path).unwrap();
        let read = |id: i64| -> f64 {
            conn.query_row("SELECT v FROM floats WHERE id = ?", [id], |r| r.get(0))
                .unwrap()
        };
        assert_eq!((read(1), read(2)), (0.1 + 0.2, f64::MIN));
    }

    /// A row the server can't take has to be refused, because sending it would end the connection.
    #[tokio::test]
    #[ignore = "needs a server"]
    async fn mysql_leaves_out_rows_that_are_too_large() {
        let (pg, my) = pair("postgres", "mysql").await;
        let packet = my.run("SELECT @@max_allowed_packet").await.unwrap()[0]["rows"][0][0]
            .to_string()
            .trim_matches('"')
            .parse::<usize>()
            .unwrap();
        // Written as hex digits, so half of it is already too much.
        let size = packet / 2;
        pg.run(&format!("DROP TABLE IF EXISTS large_rows; CREATE TABLE large_rows AS SELECT i AS id, CASE i WHEN 2 THEN convert_to(repeat('x', {size}), 'UTF8') ELSE '\\x00'::bytea END AS body FROM generate_series(1, 3) i"))
            .await
            .unwrap();
        my.run("DROP TABLE IF EXISTS large_rows; CREATE TABLE large_rows (id INT PRIMARY KEY, body LONGBLOB)")
            .await
            .unwrap();
        for (lenient, kept) in [(false, "0"), (true, "2")] {
            let steps = json!([{"kind": "copy", "from": "large_rows", "to": "large_rows", "columns": columns(&[("id", "int"), ("body", "longblob")])}]);
            let result = pg
                .server
                .transfer(
                    order(&pg, &my, "", json!({"steps": steps, "lenient": lenient})),
                    |_| {},
                )
                .await;
            match result {
                Ok(_) => assert!(lenient),
                Err(e) => assert!(!lenient && e.contains("max_allowed_packet"), "{e}"),
            }
            let rows = my.run("SELECT count(*) FROM large_rows").await.unwrap();
            assert_eq!(rows[0]["rows"], json!([[kept]]));
        }
        my.run("DROP TABLE large_rows").await.unwrap();
        pg.run("DROP TABLE large_rows").await.unwrap();
    }

    async fn leaves_out_bad_rows(driver: &str) {
        let (source, target) = pair(driver, driver).await;
        let table = format!("lenient_{driver}");
        many_rows(&source, &table).await;
        let place = if driver == "postgres" {
            "transfer_target"
        } else {
            "brrr_transfer"
        };
        source
            .run(&format!(
                "DROP SCHEMA IF EXISTS {place} {}",
                if driver == "postgres" { "CASCADE" } else { "" }
            ))
            .await
            .unwrap();
        source
            .run(&format!("CREATE SCHEMA {place}; CREATE TABLE {place}.t (id INT PRIMARY KEY CHECK (id NOT IN (17, 4000)), body VARCHAR(200))"))
            .await
            .unwrap();
        for whole in [true, false] {
            source.run(&format!("DELETE FROM {place}.t")).await.unwrap();
            let steps = json!([{"kind": "copy", "from": table, "to": "t", "columns": columns(&[("id", "int"), ("body", "varchar(200)")])}]);
            let said = Mutex::new(Vec::new());
            let mut order = order(
                &source,
                &target,
                place,
                json!({"steps": steps, "lenient": true, "whole": whole}),
            );
            if driver == "mysql" {
                order.target.database = place.into();
                order.target.schema = String::new();
            }
            let result = source
                .server
                .transfer(order, |p| said.lock().unwrap().push(json!(p)))
                .await;
            assert_eq!(result, Ok(true));
            let last = said.lock().unwrap().last().cloned().unwrap();
            assert_eq!((&last["rows"], &last["refused"]), (&json!(9998), &json!(2)));
            let count = source
                .run(&format!("SELECT count(*) FROM {place}.t"))
                .await
                .unwrap();
            assert_eq!(count[0]["rows"], json!([["9998"]]));
        }
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn postgres_leaves_out_bad_rows() {
        leaves_out_bad_rows("postgres").await;
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn mysql_leaves_out_bad_rows() {
        leaves_out_bad_rows("mysql").await;
    }

    /// Stopping has to leave the target empty, and quickly.
    async fn stops_and_rolls_back(driver: &str) {
        let (source, target) = pair(driver, driver).await;
        let table = format!("stopped_{driver}");
        many_rows(&source, &table).await;
        let other = if driver == "postgres" {
            "mysql"
        } else {
            "postgres"
        };
        drop(target);
        let (source, target) = {
            drop(source);
            pair(driver, other).await
        };
        target
            .run(&format!("DROP TABLE IF EXISTS {table}_in"))
            .await
            .unwrap();
        target
            .run(&format!(
                "CREATE TABLE {table}_in (id INT, body VARCHAR(200))"
            ))
            .await
            .unwrap();
        source
            .run(&format!("DROP VIEW IF EXISTS {table}_huge"))
            .await
            .unwrap();
        source
            .run(&format!(
                "CREATE VIEW {table}_huge AS SELECT a.id, a.body FROM {table} a, {table} b"
            ))
            .await
            .unwrap();
        let steps = json!([{"kind": "copy", "from": format!("{table}_huge"), "to": format!("{table}_in"), "columns": columns(&[("id", "int"), ("body", "varchar(200)")])}]);
        let order = order(
            &source,
            &target,
            target.schema,
            json!({"steps": steps, "lenient": true}),
        );
        let server = source.server.clone();
        let work = tokio::spawn(async move { server.transfer(order, |_| {}).await });
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let began = Instant::now();
        let found = source
            .send(json!({"action": "cancel", "run": "transfer"}))
            .await;
        assert_eq!(found, Ok(json!(true)));
        assert_eq!(work.await.unwrap(), Ok(false));
        assert!(began.elapsed() < Duration::from_secs(5));
        let count = target
            .run(&format!("SELECT count(*) FROM {table}_in"))
            .await
            .unwrap();
        assert_eq!(count[0]["rows"], json!([["0"]]));
        source
            .run(&format!("DROP VIEW {table}_huge"))
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn postgres_to_mysql_stops() {
        stops_and_rolls_back("postgres").await;
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn mysql_to_postgres_stops() {
        stops_and_rolls_back("mysql").await;
    }

    #[tokio::test]
    #[ignore = "needs a server"]
    async fn mongo_copies_documents_as_they_are() {
        let (source, target) = pair("mongo", "mongo").await;
        for database in ["brrr_test", "brrr_transfer"] {
            let mut request =
                source.request(json!({"action": "command", "query": r#"{"drop": "moved"}"#}));
            request.database = database.into();
            let _ = source.server.handle(request).await;
        }
        let insert = r#"{"insert": "moved", "documents": [{"_id": 1, "long": {"$numberLong": "5"}, "whole": {"$numberDouble": "5.0"}, "at": {"$date": "2024-01-01T00:00:00Z"}}, {"_id": 2}]}"#;
        source
            .send(json!({"action": "command", "query": insert}))
            .await
            .unwrap();
        let steps =
            json!([{"kind": "copy", "from": "moved", "to": "moved", "filter": r#"{"_id": 1}"#}]);
        let mut there = order(&source, &target, "", json!({"steps": steps}));
        there.target.database = "brrr_transfer".into();
        source.server.transfer(there.clone(), |_| {}).await.unwrap();
        let mut request = source.request(
            json!({"action": "editDocument", "object": "moved", "query": r#"{"_id": 1}"#}),
        );
        request.database = "brrr_transfer".into();
        let text = source.server.handle(request).await.unwrap().to_string();
        assert!(
            text.contains("$numberLong") && text.contains("5.0"),
            "{text}"
        );
        let error = source.server.transfer(there, |_| {}).await.unwrap_err();
        assert!(error.contains("duplicate key"), "{error}");
        let mut same = order(&source, &target, "", json!({"steps": []}));
        same.target.database = "brrr_test".into();
        let error = source.server.transfer(same, |_| {}).await.unwrap_err();
        assert!(error.contains("same database"), "{error}");
    }
}

#[tokio::test]
#[ignore = "needs servers"]
async fn read_grants_and_related_rows() {
    for driver in ["postgres", "mysql"] {
        let db = Db::open(driver).await;
        db.run("DROP TABLE IF EXISTS agent_notes; DROP TABLE IF EXISTS agent_users; CREATE TABLE agent_users(id int PRIMARY KEY); CREATE TABLE agent_notes(owner_id int, FOREIGN KEY(owner_id) REFERENCES agent_users(id)); INSERT INTO agent_users VALUES(7); INSERT INTO agent_notes VALUES(7)").await.unwrap();
        let fk = db
            .send(json!({"action":"relations","object":"agent_notes"}))
            .await
            .unwrap();
        assert_eq!(fk["rows"][0][3], "owner_id");
        assert_eq!(fk["rows"][0][5], "agent_users");
        let page=db.request(json!({"action":"preview","object":"agent_notes","limit":10,"conditions":[{"column":"owner_id","operator":"=","values":["7"]}]}));
        assert!(db.server.restricted(page.clone(), false).await.is_err());
        assert_eq!(
            db.server.restricted(page, true).await.unwrap()["rows"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        for query in [
            "DELETE FROM agent_notes",
            "SELECT 1; DELETE FROM agent_notes",
            "SELECT pg_sleep(1)",
            "SET TRANSACTION READ WRITE",
            "EXPLAIN ANALYZE DELETE FROM agent_notes",
        ] {
            assert!(db
                .server
                .restricted(db.request(json!({"action":"query","query":query})), true)
                .await
                .is_err());
        }
        if driver == "postgres" {
            let result = db
                .server
                .restricted(
                    db.request(
                        json!({"action":"query","query":"SELECT owner_id FROM agent_notes"}),
                    ),
                    true,
                )
                .await
                .unwrap();
            assert_eq!(result["rows"], json!([["7"]]));
        }
        assert_eq!(
            db.run("SELECT owner_id FROM agent_notes").await.unwrap()[0]["rows"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}

/// The same server through a profile that is marked read-only.
async fn read_only(driver: &str) -> (tempfile::TempDir, Db) {
    let open = Db::open(driver).await;
    let folder = tempfile::tempdir().unwrap();
    let profiles = folder.path().join("connections.json");
    std::fs::write(&profiles, json!([{"id":"test","name":"Example","driver":driver,"safety":{"environment":"","readOnly":true}}]).to_string()).unwrap();
    let server = Server::with_profiles(Arc::new(
        brrr_engine::ProfileStore::load_sync(profiles).unwrap(),
    ));
    let (variable, default) = match driver {
        "postgres" => (
            "BRRR_TEST_POSTGRES",
            "postgresql://postgres:brrr@127.0.0.1:55432/postgres",
        ),
        "mysql" => ("BRRR_TEST_MYSQL", "mysql://root:brrr@127.0.0.1:53306/brrr"),
        _ => ("BRRR_TEST_MONGO", "mongodb://127.0.0.1:57017"),
    };
    let db = Db {
        server: Arc::new(server),
        ..open
    };
    db.send(json!({"action":"connect","driver":driver,"uri":std::env::var(variable).unwrap_or(default.into())})).await.unwrap();
    (folder, db)
}

#[tokio::test]
#[ignore = "needs servers"]
async fn read_only_profiles_still_answer_catalog_queries() {
    for (driver, reads) in [
        ("postgres", vec![
            "SELECT coalesce(json_agg(nspname ORDER BY nspname),'[]') FROM pg_namespace WHERE nspname !~ '^pg_'",
            "SHOW server_version",
        ]),
        ("mysql", vec!["SHOW CREATE TABLE brrr.catalog_mysql", "SHOW GRANTS", "SELECT version()"]),
    ] {
        let open = Db::open(driver).await;
        let table = format!("catalog_{driver}");
        open.run(&format!("DROP TABLE IF EXISTS {table}; CREATE TABLE {table}(id int); INSERT INTO {table} VALUES(1)")).await.unwrap();
        let (_folder, db) = read_only(driver).await;
        for action in ["beginRun","sessionRun","atomicRun","commit"]{
            let denied=db.send(json!({"action":action,"session":"locked","query":format!("DELETE FROM {table}")})).await.unwrap_err();
            assert!(denied.contains("Read-only"),"{denied}");
        }
        for query in reads {
            let found = db.send(json!({"action":"query","query":query})).await;
            assert!(!found.unwrap()["rows"].as_array().unwrap().is_empty(), "{query}");
        }
        for query in [
            format!("DROP TABLE {table}"),
            format!("DELETE FROM {table}"),
            format!("SELECT 1; DELETE FROM {table}"),
            format!("SELECT 1; COMMIT; DELETE FROM {table}"),
        ] {
            assert!(db.send(json!({"action":"query","query":query})).await.is_err(), "{query}");
        }
        // Agents and the editor don't get these functions.
        let request = db.request(json!({"action":"query","query":"SELECT version()"}));
        assert!(db.server.restricted(request, true).await.is_err());
        assert_eq!(open.run(&format!("SELECT id FROM {table}")).await.unwrap()[0]["rows"], json!([["1"]]));
    }
    let (_folder, db) = read_only("mongo").await;
    let command = |command: Value| json!({"action":"command","query":command.to_string()});
    db.send(command(json!({"listCollections":1})))
        .await
        .unwrap();
    assert!(db
        .send(command(json!({"insert":"catalog","documents":[{"a":1}]})))
        .await
        .is_err());
    assert!(db
        .send(json!({"action":"query","object":"catalog","query":"{}"}))
        .await
        .is_err());
}

#[tokio::test]
#[ignore = "needs servers"]
async fn read_only_postgres_takes_formatted_and_explained_reads() {
    let (_folder, db) = read_only("postgres").await;
    for query in [
        "SELECT\n  relname\nFROM\n  pg_class",
        "select\trelname from pg_class;",
    ] {
        assert!(db.run(query).await.is_ok(), "{query}");
    }
    let plan = db
        .run("EXPLAIN SELECT\n relname FROM pg_class")
        .await
        .unwrap();
    assert!(plan[0]["rows"][0][0].as_str().unwrap().contains("Seq Scan"));
    for query in [
        "EXPLAIN ANALYZE SELECT relname FROM pg_class",
        "EXPLAIN (ANALYZE) SELECT relname FROM pg_class",
        "EXPLAIN DELETE FROM pg_class",
        "selection",
    ] {
        assert!(db.run(query).await.is_err(), "{query}");
    }
}

#[tokio::test]
#[ignore = "needs servers"]
async fn agents_hear_what_is_wrong_with_postgres_sql() {
    let db = Db::open("postgres").await;
    let ask = |database: &str, query: &str| {
        let mut req = db.request(json!({"action": "query", "query": query}));
        req.database = database.into();
        let server = db.server.clone();
        async move { server.restricted(req, true).await.unwrap_err() }
    };
    for (query, reason) in [
        (
            "SELECT nope FROM pg_class",
            "column \"nope\" does not exist",
        ),
        ("SELECT 1/0", "division by zero"),
        ("SELECT now()", "without functions"),
    ] {
        let error = ask(db.database, query).await;
        assert!(
            error.starts_with(brrr_engine::QUERY_ERROR) && error.contains(reason),
            "{error}"
        );
    }
    let error = ask("missing_database", "SELECT 1").await;
    assert!(!error.starts_with(brrr_engine::QUERY_ERROR), "{error}");
}

#[tokio::test]
#[ignore = "needs servers"]
async fn mysql_foreign_keys_name_their_target() {
    let db = Db::open("mysql").await;
    db.run("DROP TABLE IF EXISTS fk_child, fk_parent; CREATE TABLE fk_parent(id int PRIMARY KEY); CREATE TABLE fk_child(parent int, CONSTRAINT fk_named FOREIGN KEY(parent) REFERENCES fk_parent(id))").await.unwrap();
    let keys = db
        .send(json!({"action":"foreignKeys","object":"fk_child"}))
        .await
        .unwrap();
    let definition = keys["rows"][0][1].as_str().unwrap();
    assert!(
        definition.starts_with("parent REFERENCES ") && definition.ends_with(".fk_parent.id"),
        "{definition}"
    );
}

#[tokio::test]
#[ignore = "needs servers"]
async fn a_failed_page_says_what_is_wrong() {
    let db = Db::open("postgres").await;
    db.run("DROP TABLE IF EXISTS unsortable; CREATE TABLE unsortable(data json)")
        .await
        .unwrap();
    let error = db.send(json!({"action":"preview","object":"unsortable","order":{"column":"data","descending":false}})).await.unwrap_err();
    assert!(error.contains("ordering operator"), "{error}");
}

#[tokio::test]
#[ignore = "needs servers"]
async fn browsing_mysql_leaves_no_transaction_open() {
    let mut db = Db::open("mysql").await;
    db.run("DROP TABLE IF EXISTS browsed; CREATE TABLE browsed(id int PRIMARY KEY, a int); INSERT INTO browsed VALUES(1,1)").await.unwrap();
    let uri =
        std::env::var("BRRR_TEST_MYSQL").unwrap_or("mysql://root:brrr@127.0.0.1:53306/brrr".into());
    db.server = Arc::new(Server::new());
    db.send(json!({"action":"connect","driver":"mysql","uri":format!("{uri}?reset_connection=false&pool_min=1&pool_max=1")})).await.unwrap();
    for object in ["browsed", "gone"] {
        let _ = db.send(json!({"action":"preview","object":object})).await;
        db.run("UPDATE browsed SET a=a+1 WHERE id=1").await.unwrap();
    }
    assert_eq!(
        db.run("SELECT a FROM browsed").await.unwrap()[0]["rows"],
        json!([["3"]])
    );
}

#[tokio::test]
#[ignore]
async fn editor_transactions() {
    for driver in ["postgres", "mysql"] {
        let db = Db::open(driver).await;
        db.run("DROP TABLE IF EXISTS editor_tx").await.unwrap();
        db.run("CREATE TABLE editor_tx(id INT PRIMARY KEY)")
            .await
            .unwrap();
        let tx = |action: &str, query: &str| {
            db.send(json!({"action":action,"session":"one","query":query,"run":"editor"}))
        };
        tx("beginRun","CREATE TEMPORARY TABLE scratch(id INT); INSERT INTO scratch VALUES(1); INSERT INTO editor_tx SELECT * FROM scratch").await.unwrap();
        let rows = || db.run("SELECT * FROM editor_tx");
        assert_eq!(rows().await.unwrap()[0]["rows"], json!([]));
        assert_eq!(
            tx("sessionRun", "SELECT * FROM editor_tx").await.unwrap()[0]["rows"],
            json!([["1"]])
        );
        let series = if driver == "postgres" {
            Some("generate_series(2,502)")
        } else if db.run("SELECT version()").await.unwrap()[0]["rows"][0][0]
            .as_str()
            .unwrap()
            .contains("MariaDB")
        {
            Some("seq FROM seq_2_to_502")
        } else {
            None
        };
        if let Some(series) = series {
            let sql=format!("INSERT INTO editor_tx SELECT {series} RETURNING id; DELETE FROM editor_tx WHERE id>1 RETURNING id; SELECT id FROM editor_tx");
            let batch = tx("sessionRun", &sql).await.unwrap();
            for result in &batch.as_array().unwrap()[..2] {
                assert_eq!(result["returned"], 501);
                assert_eq!(result["rows"].as_array().unwrap().len(), 500);
            }
            assert!(batch[2]["affected"].is_null());
        }
        tx("commit", "").await.unwrap();
        tx(
            "sessionRun",
            "DELETE FROM editor_tx WHERE id IN (SELECT id FROM scratch)",
        )
        .await
        .unwrap();
        tx("rollback", "").await.unwrap();
        tx("releaseSession", "").await.unwrap();
        assert!(tx(
            "atomicRun",
            "DELETE FROM editor_tx; INSERT INTO editor_tx VALUES(2),(2)"
        )
        .await
        .is_err());
        assert_eq!(rows().await.unwrap()[0]["rows"], json!([["1"]]));
        tx("beginRun", "DELETE FROM editor_tx").await.unwrap();
        let slow = if driver == "postgres" {
            "SELECT pg_sleep(10)"
        } else {
            "SELECT SLEEP(10)"
        };
        let stopped = db
            .cancel(json!({"action":"sessionRun","session":"one","query":slow}))
            .await
            .unwrap_err();
        assert!(stopped.starts_with("Query stopped"), "{stopped}");
        assert_eq!(rows().await.unwrap()[0]["rows"], json!([["1"]]));
        assert!(tx("commit", "").await.is_err());
        tx("atomicRun", "DELETE FROM editor_tx").await.unwrap();
        assert_eq!(rows().await.unwrap()[0]["rows"], json!([]));
        db.run("DROP TABLE editor_tx").await.unwrap();
    }
}
