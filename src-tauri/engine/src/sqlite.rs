use crate::server::{primary, QUERY_ERROR};
use crate::stop::{Control, Stop};
use crate::types::{Entity, QueryResult, Request, ROW_LIMIT};
use crate::workspace::{build_diagram, page_size, plan_edit, plan_page, Column};
use rusqlite::fallible_iterator::FallibleIterator;
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Batch, Connection, OpenFlags, Statement, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// Opens a file that already exists. SQLite would otherwise create a missing one.
pub fn open(path: &Path, read_only: bool) -> Result<Connection, String> {
    if !path.is_file() {
        return Err(format!("There is no file at {}.", path.display()));
    }
    let access = if read_only {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    };
    let conn = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| e.to_string())?;
    // Another app may be writing. Waiting can't be interrupted, so don't do it for long.
    conn.busy_timeout(Duration::from_millis(2500))
        .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|e| e.to_string())?;
    Ok(conn)
}

/// SQLite only looks at a file once it needs something from it.
pub fn test(path: &Path) -> Result<(), String> {
    open(path, false)?
        .query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
        .map_err(|e| match e.sqlite_error_code() {
            Some(rusqlite::ErrorCode::NotADatabase) => {
                format!(
                    "{} is not a SQLite database, or it is encrypted.",
                    path.display()
                )
            }
            _ => e.to_string(),
        })
}

/// Runs on a thread that may block, because SQLite does its work in the calling one.
pub fn handle(
    path: &Path,
    read_only: bool,
    req: &Request,
    control: &Control,
) -> Result<Value, String> {
    let mut conn = open(path, read_only)?;
    control.arm(Stop::Sqlite(Arc::new(conn.get_interrupt_handle())));
    let error = |e: rusqlite::Error| control.sqlite_error(&e);
    match req.action.as_str() {
        "databases" => Ok(json!(["main"])),
        "objects" => {
            let sql = "SELECT name, CASE type WHEN 'view' THEN 'VIEW' ELSE 'BASE TABLE' END FROM pragma_table_list
                WHERE schema = 'main' AND type <> 'shadow' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' ORDER BY name COLLATE NOCASE";
            let objects = conn
                .prepare(sql)
                .and_then(|mut list| {
                    list.query_map([], |r| {
                        Ok(Entity {
                            name: r.get(0)?,
                            schema: "main".to_string(),
                            kind: r.get(1)?,
                        })
                    })?
                    .collect::<Result<Vec<_>, _>>()
                })
                .map_err(error)?;
            Ok(json!(objects))
        }
        "structure" => list(
            &conn,
            "SELECT c.name AS column_name, c.type AS data_type,
                concat_ws(', ', iif(c.pk > 0, 'PK', NULL), (SELECT 'FK' FROM pragma_foreign_key_list(?1) f WHERE f.\"from\" = c.name COLLATE NOCASE LIMIT 1)) AS key,
                iif(c.\"notnull\", 'NO', 'YES') AS nullable, c.dflt_value AS \"default\",
                CASE c.hidden WHEN 2 THEN 'generated (virtual)' WHEN 3 THEN 'generated (stored)' ELSE '' END AS extra
            FROM pragma_table_xinfo(?1) c WHERE c.hidden <> 1 ORDER BY c.cid",
            &req.object,
            control,
        ),
        "indexes" => list(
            &conn,
            "SELECT i.name AS index_name, coalesce(
                (SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = i.name),
                iif(i.\"unique\", 'UNIQUE ', '') || '(' || (SELECT group_concat(coalesce(name, 'expression'), ', ') FROM pragma_index_info(i.name)) || ')') AS definition,
                iif(i.origin = 'c', 'index', 'constraint') AS kind
            FROM pragma_index_list(?1) i ORDER BY i.name",
            &req.object,
            control,
        ),
        "relations"=>list(&conn,r#"-- A reference keeps the case it was written in, which can differ from the table's own.
            SELECT f.id,'main',t.name,f."from",'main',coalesce(r.name,f."table"),
                coalesce((SELECT name FROM pragma_table_xinfo(f."table") WHERE iif(f."to" IS NULL, pk=f.seq+1, name=f."to" COLLATE NOCASE)),f."to")
            FROM pragma_table_list t JOIN pragma_foreign_key_list(t.name) f
                LEFT JOIN pragma_table_list r ON r.schema='main' AND r.name=f."table" COLLATE NOCASE
            WHERE t.schema='main' AND (t.name=?1 OR f."table"=?1 COLLATE NOCASE) ORDER BY t.name,f.id,f.seq"#,&req.object,control),
        "foreignKeys" => list(
            &conn,
            "SELECT 'foreign key ' || (id + 1) AS constraint_name,
                group_concat(\"from\" || ' REFERENCES ' || \"table\" || coalesce('.' || \"to\", ''), ', ' ORDER BY seq) AS definition, 'foreign key' AS kind
            FROM pragma_foreign_key_list(?1) GROUP BY id ORDER BY id",
            &req.object,
            control,
        ),
        "diagram" => {
            let sql = "SELECT t.name, c.name, c.type, (SELECT \"table\" FROM pragma_foreign_key_list(t.name) f WHERE f.\"from\" = c.name COLLATE NOCASE LIMIT 1)
                FROM pragma_table_list t, pragma_table_xinfo(t.name) c
                WHERE t.schema = 'main' AND t.type <> 'shadow' AND t.name NOT LIKE 'sqlite!_%' ESCAPE '!' AND c.hidden <> 1 ORDER BY t.name, c.cid";
            let fields = conn
                .prepare(sql)
                .and_then(|mut list| {
                    list.query_map([], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()
                })
                .map_err(error)?;
            Ok(json!(build_diagram(fields)))
        }
        "preview" => {
            let page = plan_page("sqlite", req, &columns(&conn, &req.object, control)?)?;
            let mut statement = conn.prepare(&page.query).map_err(error)?;
            Ok(json!(read(
                &mut statement,
                &page.args,
                page_size(req)?,
                control
            )?))
        }
        "safeQuery"|"safeRun"|"safeExplain"=>{
            use rusqlite::hooks::{AuthAction,AuthContext,Authorization};
            conn.authorizer(Some(|ctx:AuthContext<'_>| match ctx.action {
                AuthAction::Select|AuthAction::Read{..}|AuthAction::Recursive=>Authorization::Allow,
                AuthAction::Function{function_name} if matches!(function_name.to_ascii_lowercase().as_str(),"sum"|"avg"|"count"|"min"|"max"|"lower"|"upper"|"length"|"like"|"coalesce"|"date"|"round"|"abs")=>Authorization::Allow,
                _=>Authorization::Deny
            })).map_err(error)?;
            let mistake=|e:rusqlite::Error|format!("{QUERY_ERROR}{}",control.sqlite_error(&e));
            let sql=if req.action=="safeExplain"{format!("EXPLAIN QUERY PLAN {}",req.query)}else{req.query.clone()};
            let mut batch=Batch::new(&conn,&sql);
            let mut stmt=batch.next().map_err(mistake)?.ok_or_else(||format!("{QUERY_ERROR}Empty query"))?;
            if !stmt.readonly()||batch.next().map_err(mistake)?.is_some(){return Err(format!("{QUERY_ERROR}Expected one read-only query"))}
            let result=read(&mut stmt,&[],ROW_LIMIT,control).map_err(|e|format!("{QUERY_ERROR}{e}"))?;
            Ok(if req.action=="safeRun"{json!([result])}else{json!(result)})
        }
        "query" | "run" | "catalog" => {
            let results = run(&conn, &req.query, control)?;
            Ok(if req.action == "run" {
                json!(results)
            } else {
                json!(primary(results))
            })
        }
        "plan" | "apply" => {
            if req.edits.is_empty() {
                return Err("empty change set".to_string());
            }
            let applying = req.action == "apply";
            let behavior = if applying {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            };
            // Dropping it before the commit rolls everything back.
            let tx = conn.transaction_with_behavior(behavior).map_err(error)?;
            let columns = columns(&tx, &req.object, control)?;
            let mut preview = Vec::new();
            for edit in &req.edits {
                let statement = plan_edit("sqlite", req, edit, &columns)?;
                if !applying {
                    preview.push(format!("{};", statement.query));
                    continue;
                }
                let affected = tx
                    .execute(
                        &statement.query,
                        params_from_iter(statement.args.iter().map(parameter)),
                    )
                    .map_err(error)?;
                if affected != 1 {
                    return Err(format!(
                        "expected one changed row, got {affected}. Refresh and review the record"
                    ));
                }
            }
            if !applying {
                return Ok(Value::String(preview.join("\n")));
            }
            tx.commit().map_err(error)?;
            Ok(Value::Null)
        }
        "command" => Err("select a MongoDB database first".to_string()),
        _ => Err("unknown operation".to_string()),
    }
}

fn columns(conn: &Connection, table: &str, control: &Control) -> Result<Vec<Column>, String> {
    conn.prepare("SELECT name, type, nullif(pk, 0) FROM pragma_table_xinfo(?1) WHERE hidden <> 1 ORDER BY cid")
        .and_then(|mut list| {
            list.query_map([table], |r| {
                Ok(Column {
                    name: r.get(0)?,
                    kind: r.get(1)?,
                    key: r.get(2)?,
                })
            })?
            .collect()
        })
        .map_err(|e| control.sqlite_error(&e))
}

fn list(conn: &Connection, sql: &str, table: &str, control: &Control) -> Result<Value, String> {
    let mut statement = conn.prepare(sql).map_err(|e| control.sqlite_error(&e))?;
    let mut result = read(&mut statement, &[json!(table)], ROW_LIMIT, control)?;
    result.types = None;
    Ok(json!(result))
}

/// Returns one result per statement. SQLite reads rows as they are asked for, so stopping at the limit is free.
pub(crate) fn run(
    conn: &Connection,
    query: &str,
    control: &Control,
) -> Result<Vec<QueryResult>, String> {
    let mut results: Vec<QueryResult> = Vec::new();
    let mut batch = Batch::new(conn, query);
    loop {
        control.check()?;
        let before = conn.total_changes();
        let result =
            batch
                .next()
                .map_err(|e| control.sqlite_error(&e))
                .and_then(|next| match next {
                    Some(mut statement) => {
                        let writes = !statement.readonly();
                        read(&mut statement, &[], ROW_LIMIT, control)
                            .map(|rows| Some((rows, writes)))
                    }
                    None => Ok(None),
                });
        match result {
            Ok(Some((mut result, writes))) => {
                if writes || result.columns.is_empty() {
                    // `changes` keeps the count of an earlier statement when this one writes nothing.
                    let wrote = conn.total_changes() != before;
                    result.affected = Some(if wrote { conn.changes() } else { 0 });
                }
                results.push(result);
            }
            Ok(None) => return Ok(results),
            // Without a transaction each statement is saved on its own, so say so when a later one fails.
            Err(e) if !results.is_empty() && conn.is_autocommit() => {
                let failed = results.len() + 1;
                return Err(format!(
                    "Statement {failed} failed: {e}. The statements before it already ran."
                ));
            }
            Err(e) => return Err(e),
        }
    }
}

fn read(
    statement: &mut Statement,
    args: &[Value],
    limit: usize,
    control: &Control,
) -> Result<QueryResult, String> {
    let (columns, kinds): (Vec<_>, Vec<_>) = statement
        .columns()
        .map(|c| {
            let kind = c.decl_type().unwrap_or_default().to_lowercase();
            (c.name().to_string(), kind)
        })
        .unzip();
    let mut out = QueryResult::empty(columns);
    let mut rows = statement
        .query(params_from_iter(args.iter().map(parameter)))
        .map_err(|e| control.sqlite_error(&e))?;
    while let Some(row) = rows.next().map_err(|e| control.sqlite_error(&e))? {
        if out.rows.len() == limit {
            out.more = true;
            break;
        }
        let values = (0..out.columns.len()).map(|i| row.get_ref(i).map(shown));
        out.rows.push(
            values
                .collect::<Result<_, _>>()
                .map_err(|e| e.to_string())?,
        );
    }
    if !kinds.is_empty() {
        out.types = Some(kinds);
    }
    Ok(out)
}

/// Numbers travel as text, because the UI would round large ones.
fn shown(value: ValueRef) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(v) => Value::String(v.to_string()),
        ValueRef::Real(v) => Value::String(format!("{v:?}")),
        ValueRef::Text(v) => Value::String(String::from_utf8_lossy(v).into_owned()),
        ValueRef::Blob(v) => {
            let hex: String = v.iter().map(|byte| format!("{byte:02X}")).collect();
            Value::String(format!("X'{hex}'"))
        }
    }
}

fn parameter(value: &Value) -> SqlValue {
    match value {
        Value::Null => SqlValue::Null,
        Value::Bool(v) => SqlValue::Integer((*v).into()),
        Value::Number(v) => match v.as_i64() {
            Some(whole) => SqlValue::Integer(whole),
            None => SqlValue::Real(v.as_f64().unwrap_or_default()),
        },
        Value::String(v) => SqlValue::Text(v.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Server;
    use std::time::Instant;

    async fn open_server(setup: &str) -> (tempfile::TempDir, Arc<Server>) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shop.db");
        Connection::open(&path)
            .unwrap()
            .execute_batch(setup)
            .unwrap();
        let server = Arc::new(Server::new());
        let connect = json!({"action": "connect", "driver": "sqlite", "connection": "c", "settings": {"file": path}});
        server
            .handle(serde_json::from_value(connect).unwrap())
            .await
            .unwrap();
        (dir, server)
    }

    async fn send(server: &Server, mut request: Value) -> Result<Value, String> {
        request["connection"] = json!("c");
        request["database"] = json!("main");
        request["schema"] = json!("main");
        server
            .handle(serde_json::from_value(request).unwrap())
            .await
    }

    async fn run(server: &Server, query: &str) -> Result<Value, String> {
        send(
            server,
            json!({"action": "run", "run": query, "query": query}),
        )
        .await
    }

    #[tokio::test]
    async fn only_opens_databases_that_exist() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.db");
        assert!(test(&path).unwrap_err().contains("no file"));
        assert!(!path.exists());
        std::fs::write(&path, "id,name\n".repeat(200)).unwrap();
        assert!(test(&path).unwrap_err().contains("not a SQLite database"));
    }

    #[tokio::test]
    async fn runs_statements_and_browses() {
        let (_dir, server) = open_server(
            "CREATE TABLE Users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL);
             CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INT REFERENCES users(id), total REAL DEFAULT 1);
             CREATE VIEW big AS SELECT * FROM orders WHERE total > 5;",
        )
        .await;
        let results = run(
            &server,
            "INSERT INTO users VALUES (1, 'a'), (2, 'b'); CREATE TABLE x (y); SELECT id, 1.0 AS r, 1e20 AS e, x'0aff' AS b, 9007199254740993 AS big FROM users; -- end",
        )
        .await
        .unwrap();
        assert_eq!(results.as_array().unwrap().len(), 3);
        assert_eq!(results[0]["affected"], 2);
        assert_eq!(results[1]["affected"], 0);
        assert_eq!(
            results[2]["rows"][0],
            json!(["1", "1.0", "1e20", "X'0AFF'", "9007199254740993"])
        );
        assert_eq!(results[2]["types"][0], "integer");
        let error = run(&server, "INSERT INTO users VALUES (3, 'c'); SELECT nope")
            .await
            .unwrap_err();
        assert!(error.contains("already ran"), "{error}");
        assert!(error.contains("no such column: nope"), "{error}");

        let objects = send(&server, json!({"action": "objects"})).await.unwrap();
        let names: Vec<_> = objects
            .as_array()
            .unwrap()
            .iter()
            .map(|o| {
                format!(
                    "{} {}",
                    o["name"].as_str().unwrap(),
                    o["kind"].as_str().unwrap()
                )
            })
            .collect();
        assert_eq!(
            names,
            [
                "big VIEW",
                "orders BASE TABLE",
                "Users BASE TABLE",
                "x BASE TABLE"
            ]
        );
        let structure = send(&server, json!({"action": "structure", "object": "orders"}))
            .await
            .unwrap();
        assert_eq!(
            structure["rows"][1],
            json!(["user_id", "INT", "FK", "YES", null, ""])
        );
        let keys = send(
            &server,
            json!({"action": "foreignKeys", "object": "orders"}),
        )
        .await
        .unwrap();
        assert_eq!(keys["rows"][0][1], "user_id REFERENCES users.id");
        let indexes = send(&server, json!({"action": "indexes", "object": "Users"}))
            .await
            .unwrap();
        assert_eq!(indexes["rows"][0][1], "UNIQUE (email)");
        let diagram = send(&server, json!({"action": "diagram"})).await.unwrap();
        assert_eq!(diagram[2][1][1], json!(["user_id", "INT", "users"]));
    }

    #[tokio::test]
    async fn reads_stop_at_the_limit_or_when_asked() {
        let (_dir, server) = open_server("").await;
        let endless = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT";
        let results = run(&server, &format!("{endless} i FROM n")).await.unwrap();
        assert_eq!(results[0]["rows"].as_array().unwrap().len(), 500);
        assert_eq!(results[0]["more"], true);

        let slow = {
            let server = server.clone();
            let query = format!("{endless} count(*) FROM n");
            tokio::spawn(async move {
                send(
                    &server,
                    json!({"action": "run", "run": "slow", "query": query}),
                )
                .await
            })
        };
        tokio::time::sleep(Duration::from_millis(300)).await;
        let start = Instant::now();
        send(&server, json!({"action": "cancel", "run": "slow"}))
            .await
            .unwrap();
        let error = slow.await.unwrap().unwrap_err();
        assert!(error.starts_with("Query stopped."), "{error}");
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[tokio::test]
    async fn edits_match_what_was_shown_and_are_all_or_nothing() {
        let (dir, server) = open_server(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, price DECIMAL(9,2), any_value, r REAL, b BLOB);
             INSERT INTO t VALUES (1, 'Ayu', 1.5, 5, 0.1, x'00ff'), (2, 'Budi', 2, 'text', 1e20, NULL), (3, 'Cici', 3, 2.5, 0.30000000000000004, x'');",
        )
        .await;
        let load = || async {
            let page = send(&server, json!({"action": "preview", "object": "t"}))
                .await
                .unwrap();
            let names: Vec<String> = serde_json::from_value(page["columns"].clone()).unwrap();
            let rows = page["rows"].as_array().unwrap().clone();
            rows.into_iter()
                .map(|r| {
                    let values = r.as_array().unwrap().clone();
                    Value::Object(names.iter().cloned().zip(values).collect())
                })
                .collect::<Vec<_>>()
        };
        let apply = |edits: Value| {
            send(
                &server,
                json!({"action": "apply", "object": "t", "edits": edits}),
            )
        };
        let rows = load().await;
        for name in ["name", "price", "any_value", "r", "b"] {
            let result = apply(json!([{"before": rows[0], "values": {name: null}}])).await;
            assert_eq!(result, Ok(Value::Null), "{name}");
        }
        for row in &rows[1..] {
            let result = apply(json!([{"before": row, "remove": true}])).await;
            assert_eq!(result, Ok(Value::Null), "{row}");
        }
        assert_eq!(load().await.len(), 1);

        // Another app only changed the case, which NOCASE columns call equal.
        let add = json!({"values": {"id": "9", "name": "Dewi", "price": "4.50"}});
        apply(json!([add])).await.unwrap();
        let row = load().await.remove(1);
        assert_eq!(row["price"], "4.5");
        Connection::open(dir.path().join("shop.db"))
            .unwrap()
            .execute("UPDATE t SET name = 'DEWI' WHERE id = 9", [])
            .unwrap();
        let error =
            apply(json!([{"values": {"id": "10"}}, {"before": row, "values": {"name": "mine"}}]))
                .await
                .unwrap_err();
        assert!(error.contains("expected one changed row"), "{error}");
        let rows = load().await;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1]["name"], "DEWI");
    }

    #[tokio::test]
    async fn pages_sort_and_filter() {
        let (_dir, server) = open_server(
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, loose);
             INSERT INTO t VALUES (3, 'O''Reilly', 5), (1, '50%', 'a'), (2, NULL, 10), (4, 'ayu', 7.5);",
        )
        .await;
        for (options, expected) in [
            (json!({"limit": 2}), "1 2+"),
            (json!({"limit": 2, "offset": 2}), "3 4"),
            (
                json!({"order": {"column": "name", "descending": true}}),
                "4 3 1 2",
            ),
            (
                json!({"conditions": [{"column": "name", "operator": "contains", "values": ["%"]}]}),
                "1",
            ),
            (
                json!({"conditions": [{"column": "name", "operator": "=", "values": ["O'Reilly"]}]}),
                "3",
            ),
            (
                json!({"conditions": [{"column": "name", "operator": "starts", "values": ["AY"]}]}),
                "4",
            ),
            (
                json!({"conditions": [{"column": "id", "operator": "in", "values": ["1", "4"]}]}),
                "1 4",
            ),
            (
                json!({"conditions": [{"column": "loose", "operator": "between", "values": ["5", "8"]}]}),
                "3 4",
            ),
        ] {
            let mut request = options.clone();
            request["action"] = json!("preview");
            request["object"] = json!("t");
            let page = send(&server, request).await.unwrap();
            let ids: Vec<_> = page["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r[0].as_str().unwrap())
                .collect();
            let more = if page["more"] == true { "+" } else { "" };
            assert_eq!(ids.join(" ") + more, expected, "{options}");
        }
    }
}
