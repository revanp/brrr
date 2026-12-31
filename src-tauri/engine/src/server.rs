mod transaction;
use crate::connection::{connect_pg, open, pg_message, Connection};
use crate::sqlite;
use crate::stop::{is_plain_read, Control, Stop, MYSQL_SERVER};
use crate::transfer::{self, Progress, Transfer};
use crate::types::{Entity, QueryResult, Request, ROW_LIMIT};
use crate::workspace::{
    build_diagram, identifier, namespace, page_size, plan_edit, plan_page, Column,
};
use bytes::BytesMut;
use futures_util::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::Client as MongoClient;
use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::prelude::*;
use mysql_async::{Column as MysqlColumn, Pool as MysqlPool, Row as MysqlRow, Value as MysqlValue};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Notify, RwLock};
use tokio_postgres::types::{to_sql_checked, Format, IsNull, Kind, ToSql, Type};
use tokio_postgres::{Client as PgClient, Row as PgRow, SimpleQueryMessage};

const TIME_LIMIT: Duration = Duration::from_secs(30);
const UNFINISHED: &str =
    "database request timed out. The server may still finish it, so check before you try again.";
pub(crate) const UNFINISHED_STOP: &str =
    "Brrr stopped waiting, but the server may still finish this. Check before you try again.";
/// Starts an error of `restricted` that is about the statement itself. Agents may read those, while other
/// errors can name the host, user or file.
pub const QUERY_ERROR: &str = "Query error: ";

#[derive(Default)]
pub struct Server {
    profiles: Option<Arc<crate::ProfileStore>>,
    connections: RwLock<HashMap<String, Arc<Connection>>>,
    sessions: Mutex<HashMap<(String, String, String), transaction::Session>>,
    runs: Mutex<HashMap<String, Arc<Notify>>>,
}

impl Server {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_profiles(profiles: Arc<crate::ProfileStore>) -> Self {
        Self {
            profiles: Some(profiles),
            ..Self::default()
        }
    }

    async fn read_only(&self, id: &str) -> Result<bool, String> {
        match &self.profiles {
            Some(store) => Ok(store.safety(id, None).await?.read_only),
            None => Ok(false),
        }
    }

    /// Lets go of every connection, which deletes the temporary copies of CSV files.
    pub async fn close_all(&self) {
        self.connections.write().await.clear();
        self.sessions.lock().unwrap().clear();
    }

    pub async fn restricted(&self, mut req: Request, data: bool) -> Result<Value, String> {
        match req.action.as_str() {
            "objects" | "databases" | "indexes" | "foreignKeys" | "diagram" | "structure"
            | "relations" => {}
            "preview" if data => {}
            "query" | "run" | "explain" if data => {
                req.action = match req.action.as_str() {
                    "explain" => "safeExplain",
                    "run" => "safeRun",
                    _ => "safeQuery",
                }
                .into();
            }
            _ => return Err("Read-only access. Operation not permitted.".into()),
        }
        self.execute(req).await
    }

    pub async fn handle(&self, mut req: Request) -> Result<Value, String> {
        if !matches!(
            req.action.as_str(),
            "test" | "connect" | "disconnect" | "cancel" | "releaseSession" | "rollback"
        ) && self.read_only(&req.connection).await?
        {
            // The app reads catalogs with SQL of its own, which `restricted` is too strict for.
            // The editor sends "run" and agents never get here.
            return match req.action.as_str() {
                "query" => {
                    req.action = "catalog".into();
                    self.execute(req).await
                }
                "command" if is_catalog_command(&req.query) => self.execute(req).await,
                _ => self
                    .restricted(req, true)
                    .await
                    .map_err(|e| e.strip_prefix(QUERY_ERROR).map(str::to_owned).unwrap_or(e)),
            };
        }
        self.execute(req).await
    }

    async fn execute(&self, req: Request) -> Result<Value, String> {
        if req.action == "cancel" {
            let run = self.runs.lock().unwrap().get(&req.run).cloned();
            if let Some(run) = &run {
                run.notify_one();
            }
            return Ok(Value::Bool(run.is_some()));
        }
        let connecting = matches!(req.action.as_str(), "test" | "connect");
        if req.run.is_empty() {
            let control = Control::default();
            return match tokio::time::timeout(TIME_LIMIT, self.dispatch(req, &control)).await {
                Ok(inner) => inner,
                Err(_) if connecting => Err("database request timed out".to_string()),
                // Nothing cancels the statement, so the server can still complete it.
                Err(_) => Err(UNFINISHED.to_string()),
            };
        }

        let id = req.run.clone();
        let cancelled = Arc::new(Notify::new());
        self.runs
            .lock()
            .unwrap()
            .insert(id.clone(), cancelled.clone());
        let result = self.run_until(req, &cancelled).await;
        self.runs.lock().unwrap().remove(&id);
        result
    }

    async fn connection(&self, id: &str) -> Result<Arc<Connection>, String> {
        let map = self.connections.read().await;
        map.get(id)
            .cloned()
            .ok_or_else(|| "connect to a database first".to_string())
    }

    /// Copies between two connections, for as long as that takes. A "cancel" with the same `run`
    /// stops it, and then this returns false.
    pub async fn transfer(
        &self,
        order: Transfer,
        report: impl Fn(Progress) + Send + Sync,
    ) -> Result<bool, String> {
        if order.file.is_none() && self.read_only(&order.target.connection).await? {
            return Err("Target is read-only".into());
        }
        let source = self.connection(&order.source.connection).await?;
        let target = match order.file {
            Some(_) => None,
            None => Some(self.connection(&order.target.connection).await?),
        };
        let cancelled = Arc::new(Notify::new());
        self.runs
            .lock()
            .unwrap()
            .insert(order.run.clone(), cancelled.clone());
        let result =
            transfer::perform(&source, target.as_deref(), &order, &cancelled, &report).await;
        self.runs.lock().unwrap().remove(&order.run);
        result
    }

    /// Runs a request until it finishes, is cancelled or takes too long. The last two also stop it on the server.
    async fn run_until(&self, req: Request, cancelled: &Notify) -> Result<Value, String> {
        let control = Control::default();
        let command = req.action == "command";
        let managed = matches!(req.action.as_str(), "beginRun" | "sessionRun" | "atomicRun");
        let mut work = std::pin::pin!(self.dispatch(req, &control));
        let timed_out = tokio::select! {
            result = &mut work => return result,
            _ = cancelled.notified() => false,
            _ = tokio::time::sleep(TIME_LIMIT) => true,
        };
        control.request();
        let stop = control.stop();
        let keeps = matches!(stop, Some(Stop::Mysql { .. } | Stop::Sqlite(_)));
        if let Some(stop) = stop {
            // One try can arrive between two statements, or reach another server behind the same address.
            let mut ended = None;
            for _ in 0..3 {
                let _ = stop.send().await;
                if let Ok(result) = tokio::time::timeout(Duration::from_secs(1), &mut work).await {
                    ended = Some(result);
                    break;
                }
            }
            match ended {
                None => return Err(UNFINISHED_STOP.to_string()),
                Some(Err(_)) if control.interrupted() => {}
                // It finished or failed by itself just before the stop.
                Some(result) => return result,
            }
        } else if command {
            // MongoDB commands have no handle to stop them by.
            return Err(UNFINISHED_STOP.to_string());
        }
        let reason = if timed_out {
            "Query stopped after 30 seconds."
        } else {
            "Query stopped."
        };
        Err(if keeps && !managed {
            format!("{reason} Statements that had already finished keep their changes.")
        } else {
            reason.to_string()
        })
    }

    async fn dispatch(&self, req: Request, control: &Control) -> Result<Value, String> {
        match req.action.as_str() {
            "test" | "connect" => {
                let timeout_secs = if (1..=30).contains(&req.settings.timeout) {
                    req.settings.timeout
                } else {
                    10
                };
                let conn = open(&req, Duration::from_secs(timeout_secs)).await?;
                if req.action == "test" {
                    conn.close().await;
                    return Ok(Value::Bool(true));
                }
                let previous = {
                    let mut map = self.connections.write().await;
                    self.clear_sessions(&req.connection);
                    map.insert(req.connection.clone(), Arc::new(conn))
                };
                if let Some(prev) = previous {
                    prev.close().await;
                }
                return Ok(Value::Bool(true));
            }
            "disconnect" => {
                let removed = {
                    let mut map = self.connections.write().await;
                    self.clear_sessions(&req.connection);
                    map.remove(&req.connection)
                };
                if let Some(conn) = removed {
                    conn.close().await;
                }
                return Ok(Value::Bool(true));
            }
            _ => {}
        }

        if req.action == "catalog" && !is_catalog_read(&req.query) {
            return Err("Read-only access. Operation not permitted.".into());
        }
        let conn = self.connection(&req.connection).await?;

        if matches!(
            req.action.as_str(),
            "beginRun" | "sessionRun" | "atomicRun" | "commit" | "rollback" | "releaseSession"
        ) {
            return self.transaction(conn, req, control).await;
        }
        match conn.as_ref() {
            Connection::Postgres {
                base_config,
                tls,
                slots,
                default_db,
                ..
            } => {
                let _permit = slots
                    .acquire()
                    .await
                    .map_err(|_| "connection closed".to_string())?;
                let mut cfg = (**base_config).clone();
                if req.action != "databases"
                    && !req.database.is_empty()
                    && req.database != *default_db
                {
                    cfg.dbname(&req.database);
                }
                let client = connect_pg(&cfg, tls.as_ref())
                    .await
                    .map_err(|e| pg_message(&e))?;
                control.arm(Stop::Postgres {
                    token: client.cancel_token(),
                    tls: tls.clone(),
                });
                if req.action.starts_with("safe") {
                    let mut q = req.query.trim().trim_end_matches(';');
                    let mut explain = req.action == "safeExplain";
                    if let Some((word, rest)) = q.split_once(char::is_whitespace) {
                        if word.eq_ignore_ascii_case("explain") {
                            explain = true;
                            q = rest.trim_start();
                        }
                    }
                    if !is_plain_read(q)
                        || !q
                            .split(char::is_whitespace)
                            .next()
                            .is_some_and(|word| word.eq_ignore_ascii_case("select"))
                        || q.contains("--")
                        || q.contains("/*")
                        || q.contains([':', '$', '[', ']'])
                    {
                        return Err(format!("{QUERY_ERROR}Read-only access supports only simple SELECT statements without functions."));
                    }
                    client
                        .batch_execute("BEGIN READ ONLY")
                        .await
                        .map_err(|e| pg_message(&e))?;
                    let text = if explain {
                        format!("EXPLAIN {q}")
                    } else {
                        q.to_owned()
                    };
                    client
                        .prepare(&text)
                        .await
                        .map_err(|e| format!("{QUERY_ERROR}{}", pg_message(&e)))?;
                    let rows = pg_run(&client, &text, None, true, ROW_LIMIT, control)
                        .await
                        .map_err(|e| format!("{QUERY_ERROR}{e}"))?;
                    return Ok(if req.action == "safeRun" {
                        json!(rows)
                    } else {
                        json!(primary(rows))
                    });
                }
                if matches!(req.action.as_str(), "preview" | "catalog") {
                    client
                        .batch_execute("BEGIN READ ONLY")
                        .await
                        .map_err(|e| pg_message(&e))?;
                }
                handle_postgres(&client, &req, control).await
            }
            Connection::Mysql { .. } | Connection::Mongo { .. }
                if req.action.starts_with("safe")
                    || req.action == "catalog" && matches!(*conn, Connection::Mongo { .. }) =>
            {
                Err("Read-only mode supports table browsing only for this driver.".into())
            }
            Connection::Mysql { pool, .. } => handle_mysql(pool, &req, control).await,
            Connection::Mongo { client, .. } => handle_mongo(client, &req).await,
            Connection::Sqlite { path } => {
                let (path, control) = (path.clone(), control.clone());
                tokio::task::spawn_blocking(move || {
                    sqlite::handle(
                        &path,
                        req.action.starts_with("safe")
                            || matches!(req.action.as_str(), "preview" | "catalog"),
                        &req,
                        &control,
                    )
                })
                .await
                .map_err(|e| e.to_string())?
            }
            Connection::Csv(source) => {
                if matches!(req.action.as_str(), "plan" | "apply") {
                    return Err("CSV files are read-only".to_string());
                }
                let (source, control) = (source.clone(), control.clone());
                tokio::task::spawn_blocking(move || {
                    // The list of objects is what Refresh asks for.
                    let database = source.database(req.action == "objects")?;
                    sqlite::handle(&database, true, &req, &control)
                })
                .await
                .map_err(|e| e.to_string())?
            }
        }
    }
}

async fn handle_postgres(
    client: &PgClient,
    req: &Request,
    control: &Control,
) -> Result<Value, String> {
    match req.action.as_str() {
        "databases" => {
            let sql = r#"SELECT datname FROM pg_catalog.pg_database
                WHERE datallowconn AND NOT datistemplate
                  AND has_database_privilege(oid, 'CONNECT')
                ORDER BY (datname = current_database()) DESC, datname"#;
            let rows = client.query(sql, &[]).await.map_err(|e| pg_message(&e))?;
            let names: Vec<String> = rows.iter().map(|r| r.get::<_, String>(0)).collect();
            Ok(json!(names))
        }
        "objects" => {
            // information_schema leaves out materialized views.
            let sql = "SELECT table_name::text, table_schema::text, table_type::text FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
 UNION ALL SELECT c.relname::text, n.nspname::text, 'MATERIALIZED VIEW' FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE c.relkind='m' AND (pg_has_role(c.relowner,'USAGE') OR has_table_privilege(c.oid,'SELECT')) ORDER BY 2, 1";
            let rows = client.query(sql, &[]).await.map_err(|e| pg_message(&e))?;
            let objects: Vec<Entity> = rows
                .iter()
                .map(|r| Entity {
                    name: r.get(0),
                    schema: r.get(1),
                    kind: r.get(2),
                })
                .collect();
            Ok(json!(objects))
        }
        "preview" => {
            let columns = pg_columns(client, req).await?;
            let page = plan_page("postgres", req, &columns)?;
            let types = pg_types(client, &page.query)
                .await
                .map_err(|e| control.pg_error(&e))?;
            let mut query = page.query;
            if !page.args.is_empty() {
                // Only the extended protocol binds values, and only the simple one returns text.
                control.check()?;
                let params: Vec<PgText> = page.args.iter().map(json_to_pg_param).collect();
                let refs: Vec<&(dyn ToSql + Sync)> =
                    params.iter().map(|v| v as &(dyn ToSql + Sync)).collect();
                client
                    .execute(
                        &format!("DECLARE brrr_page NO SCROLL CURSOR FOR {query}"),
                        &refs,
                    )
                    .await
                    .map_err(|e| control.pg_error(&e))?;
                query = "FETCH ALL FROM brrr_page".to_string();
            }
            // The LIMIT already ends it, so there is nothing to cut short.
            let size = page_size(req)?;
            Ok(json!(primary(
                pg_run(client, &query, Some(types), false, size, control).await?
            )))
        }
        "structure" => {
            let sql = r#"SELECT
                a.attname AS column_name,
                pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
                COALESCE((
                    SELECT string_agg(DISTINCT CASE con.contype
                        WHEN 'p' THEN 'PK'
                        WHEN 'f' THEN 'FK'
                        WHEN 'u' THEN 'UQ'
                    END, ', ' ORDER BY CASE con.contype
                        WHEN 'p' THEN 'PK'
                        WHEN 'f' THEN 'FK'
                        WHEN 'u' THEN 'UQ'
                    END)
                    FROM pg_catalog.pg_constraint con
                    WHERE con.conrelid = c.oid
                      AND con.contype IN ('p', 'f', 'u')
                      AND a.attnum = ANY(con.conkey)
                ), '') AS key,
                CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS nullable,
                pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS "default",
                CASE
                    WHEN a.attidentity = 'a' THEN 'identity (always)'
                    WHEN a.attidentity = 'd' THEN 'identity (by default)'
                    WHEN a.attgenerated = 's' THEN 'generated (stored)'
                    ELSE ''
                END AS extra,
                coll.collname AS collation,
                pg_catalog.col_description(c.oid, a.attnum) AS comment
            FROM pg_catalog.pg_attribute a
            JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
            LEFT JOIN pg_catalog.pg_collation coll ON coll.oid = a.attcollation AND a.attcollation <> 0
            WHERE n.nspname = $1
              AND c.relname = $2
              AND a.attnum > 0
              AND NOT a.attisdropped
            ORDER BY a.attnum"#;
            let rows = client
                .query(sql, &[&req.schema, &req.object])
                .await
                .map_err(|e| pg_message(&e))?;
            Ok(json!(pg_rows_to_result(&rows)))
        }
        "indexes" => {
            let sql = r#"SELECT idx.relname, pg_get_indexdef(idx.oid),
 CASE WHEN con.oid IS NULL THEN 'index' ELSE 'constraint' END
 FROM pg_catalog.pg_index i
 JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid
 LEFT JOIN pg_catalog.pg_constraint con ON con.conindid=idx.oid AND con.conrelid=t.oid AND con.contype IN ('p','u','x')
 WHERE n.nspname=$1 AND t.relname=$2 ORDER BY idx.relname"#;
            let rows = client
                .query(sql, &[&req.schema, &req.object])
                .await
                .map_err(|e| pg_message(&e))?;
            Ok(json!(pg_rows_to_result(&rows)))
        }
        "relations" => {
            let rows=client.query("SELECT k.oid::text, a.nspname, s.relname, x.attname, b.nspname, t.relname, y.attname FROM pg_constraint k JOIN pg_class s ON s.oid=k.conrelid JOIN pg_namespace a ON a.oid=s.relnamespace JOIN pg_class t ON t.oid=k.confrelid JOIN pg_namespace b ON b.oid=t.relnamespace CROSS JOIN LATERAL unnest(k.conkey,k.confkey) AS z(i,j) JOIN pg_attribute x ON x.attrelid=s.oid AND x.attnum=z.i JOIN pg_attribute y ON y.attrelid=t.oid AND y.attnum=z.j WHERE k.contype='f' AND ((a.nspname=$1 AND s.relname=$2) OR (b.nspname=$1 AND t.relname=$2)) ORDER BY k.oid", &[&req.schema,&req.object]).await.map_err(|e|pg_message(&e))?;
            Ok(json!(pg_rows_to_result(&rows)))
        }
        "foreignKeys" => {
            let sql = r#"SELECT con.conname, pg_get_constraintdef(con.oid), 'foreign key'
 FROM pg_catalog.pg_constraint con
 JOIN pg_catalog.pg_class t ON t.oid=con.conrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 WHERE n.nspname=$1 AND t.relname=$2 AND con.contype='f' ORDER BY con.conname"#;
            let rows = client
                .query(sql, &[&req.schema, &req.object])
                .await
                .map_err(|e| pg_message(&e))?;
            Ok(json!(pg_rows_to_result(&rows)))
        }
        "diagram" => {
            let sql = r#"SELECT c.table_name,c.column_name,c.data_type,f.ref FROM information_schema.columns c LEFT JOIN (
 SELECT k.table_schema,k.table_name,k.column_name,u.table_name AS ref FROM information_schema.key_column_usage k
 JOIN information_schema.referential_constraints rc USING (constraint_catalog,constraint_schema,constraint_name)
 JOIN information_schema.key_column_usage u ON u.constraint_catalog=rc.unique_constraint_catalog AND u.constraint_schema=rc.unique_constraint_schema AND u.constraint_name=rc.unique_constraint_name AND u.ordinal_position=k.position_in_unique_constraint AND u.table_schema=k.table_schema
 ) f USING(table_schema,table_name,column_name) WHERE c.table_schema=$1 ORDER BY c.table_name,c.ordinal_position"#;
            let rows = client
                .query(sql, &[&req.schema])
                .await
                .map_err(|e| pg_message(&e))?;
            let tuples = rows
                .iter()
                .map(|r| {
                    (
                        r.get::<_, String>(0),
                        r.get::<_, String>(1),
                        r.get::<_, String>(2),
                        r.get::<_, Option<String>>(3),
                    )
                })
                .collect();
            Ok(json!(build_diagram(tuples)))
        }
        "plan" | "apply" => {
            if req.edits.is_empty() {
                return Err("empty change set".to_string());
            }
            let mut client_mut = client.simple_query("BEGIN").await;
            if let Err(e) = client_mut {
                return Err(pg_message(&e));
            }
            client_mut = Ok(Vec::new());
            let _ = client_mut;

            let result: Result<Value, String> = async {
                let columns = pg_columns(client, req).await?;
                let mut preview = Vec::new();
                for edit in &req.edits {
                    let stmt = plan_edit("postgres", req, edit, &columns)?;
                    if req.action == "plan" {
                        preview.push(format!("{};", stmt.query));
                        continue;
                    }
                    let params: Vec<PgText> = stmt.args.iter().map(json_to_pg_param).collect();
                    let refs: Vec<&(dyn ToSql + Sync)> =
                        params.iter().map(|v| v as &(dyn ToSql + Sync)).collect();
                    let affected = client
                        .execute(&stmt.query, &refs)
                        .await
                        .map_err(|e| pg_message(&e))?;
                    if affected != 1 {
                        return Err(format!(
                            "expected one changed row, got {affected}. Refresh and review the record"
                        ));
                    }
                }
                if req.action == "plan" {
                    Ok(Value::String(preview.join("\n")))
                } else {
                    Ok(Value::Null)
                }
            }
            .await;

            match &result {
                Ok(_) if req.action == "apply" => {
                    client
                        .simple_query("COMMIT")
                        .await
                        .map_err(|e| pg_message(&e))?;
                }
                _ => {
                    let _ = client.simple_query("ROLLBACK").await;
                }
            }
            result
        }
        "catalog" => {
            // Preparing refuses a second statement, which could end the read-only transaction.
            pg_types(client, &req.query)
                .await
                .map_err(|e| control.pg_error(&e))?;
            Ok(json!(primary(
                pg_run(client, &req.query, None, false, ROW_LIMIT, control).await?
            )))
        }
        "query" => Ok(json!(primary(
            pg_run(
                client,
                &req.query,
                None,
                is_plain_read(&req.query),
                ROW_LIMIT,
                control
            )
            .await?
        ))),
        "run" => {
            // Mistakes are reported when it runs, and several statements can't be prepared.
            let types = pg_types(client, &req.query).await.ok();
            Ok(json!(
                pg_run(
                    client,
                    &req.query,
                    types,
                    is_plain_read(&req.query),
                    ROW_LIMIT,
                    control
                )
                .await?
            ))
        }
        "command" => Err("select a MongoDB database first".to_string()),
        _ => Err("unknown operation".to_string()),
    }
}

/// The result callers mean when they expect one: the first with columns, or else the last statement's.
pub(crate) fn primary(mut results: Vec<QueryResult>) -> QueryResult {
    match results.iter().position(|r| !r.columns.is_empty()) {
        Some(index) => results.swap_remove(index),
        None => results
            .pop()
            .unwrap_or_else(|| QueryResult::empty(Vec::new())),
    }
}

async fn pg_columns(client: &PgClient, req: &Request) -> Result<Vec<Column>, String> {
    let sql = "SELECT a.attname::text, pg_catalog.format_type(a.atttypid, NULL), array_position(p.conkey, a.attnum)
        FROM pg_catalog.pg_attribute a
        JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        LEFT JOIN pg_catalog.pg_constraint p ON p.conrelid = c.oid AND p.contype = 'p'
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum";
    let rows = client
        .query(sql, &[&req.schema, &req.object])
        .await
        .map_err(|e| pg_message(&e))?;
    Ok(rows
        .iter()
        .map(|r| Column {
            name: r.get(0),
            kind: r.get(1),
            key: r.get::<_, Option<i32>>(2).map(i64::from),
        })
        .collect())
}

/// The text protocol leaves out column types, so they come from preparing the query.
/// That only works for a single statement.
async fn pg_types(client: &PgClient, query: &str) -> Result<Vec<String>, tokio_postgres::Error> {
    let statement = client.prepare(query).await?;
    let name = |ty: &Type| match ty.kind() {
        Kind::Array(item) => format!("{}[]", item.name()),
        _ => ty.name().to_string(),
    };
    Ok(statement
        .columns()
        .iter()
        .map(|c| name(c.type_()))
        .collect())
}

/// Returns one result per statement, each holding up to `limit` rows.
async fn pg_run(
    client: &PgClient,
    query: &str,
    types: Option<Vec<String>>,
    cut: bool,
    limit: usize,
    control: &Control,
) -> Result<Vec<QueryResult>, String> {
    // Finding the types may have been what was stopped.
    control.check()?;
    let stream = client
        .simple_query_raw(query)
        .await
        .map_err(|e| control.pg_error(&e))?;
    let mut stream = std::pin::pin!(stream);
    let mut results = Vec::new();
    let mut current: Option<QueryResult> = None;
    let mut stopped = false;
    loop {
        let message = match stream.try_next().await {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(_) if stopped => break,
            Err(e) => return Err(control.pg_error(&e)),
        };
        match message {
            SimpleQueryMessage::RowDescription(columns) => {
                let names = columns.iter().map(|c| c.name().to_string()).collect();
                current = Some(QueryResult::empty(names));
            }
            SimpleQueryMessage::Row(row) => {
                let Some(out) = &mut current else { continue };
                if out.rows.len() < limit {
                    let value = |i| row.get(i).map_or(Value::Null, |s: &str| json!(s));
                    out.rows.push((0..row.len()).map(value).collect());
                    continue;
                }
                if !out.more {
                    out.more = true;
                    stopped = cut && control.cut().await;
                }
            }
            SimpleQueryMessage::CommandComplete(affected) => {
                // The simple protocol reports a count for SELECT as well as DML.
                if let Some(out) = current.as_mut().filter(|out| out.more && !cut) {
                    out.returned = Some(affected);
                }
                results.push(current.take().unwrap_or_else(|| QueryResult {
                    affected: Some(affected),
                    ..QueryResult::empty(Vec::new())
                }));
            }
            _ => {}
        }
    }
    results.extend(current);
    if let ([only], Some(types)) = (results.as_mut_slice(), types) {
        if only.columns.len() == types.len() && !types.is_empty() {
            only.types = Some(types);
        }
    }
    Ok(results)
}

fn pg_rows_to_result(rows: &[PgRow]) -> QueryResult {
    let Some(first) = rows.first() else {
        return QueryResult::empty(Vec::new());
    };
    let columns: Vec<String> = first
        .columns()
        .iter()
        .map(|c| c.name().to_string())
        .collect();
    let mut out = QueryResult::empty(columns);
    for (idx, row) in rows.iter().enumerate() {
        if idx >= ROW_LIMIT {
            out.more = true;
            break;
        }
        let values = (0..row.len())
            .map(|i| {
                let col_type = row.columns()[i].type_();
                match *col_type {
                    Type::BOOL => row
                        .try_get::<_, Option<bool>>(i)
                        .ok()
                        .flatten()
                        .map(Value::Bool)
                        .unwrap_or(Value::Null),
                    Type::INT2 => row
                        .try_get::<_, Option<i16>>(i)
                        .ok()
                        .flatten()
                        .map(|v| Value::String(v.to_string()))
                        .unwrap_or(Value::Null),
                    Type::INT4 => row
                        .try_get::<_, Option<i32>>(i)
                        .ok()
                        .flatten()
                        .map(|v| Value::String(v.to_string()))
                        .unwrap_or(Value::Null),
                    Type::INT8 => row
                        .try_get::<_, Option<i64>>(i)
                        .ok()
                        .flatten()
                        .map(|v| Value::String(v.to_string()))
                        .unwrap_or(Value::Null),
                    _ => row
                        .try_get::<_, Option<String>>(i)
                        .ok()
                        .flatten()
                        .map(Value::String)
                        .unwrap_or(Value::Null),
                }
            })
            .collect();
        out.rows.push(values);
    }
    out
}

/// Sends a value in text format so PostgreSQL parses it as the column's own type.
/// Binding a plain `String` is rejected for anything but text columns.
#[derive(Debug)]
struct PgText(Option<String>);

impl ToSql for PgText {
    fn to_sql(
        &self,
        _ty: &Type,
        out: &mut BytesMut,
    ) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match &self.0 {
            Some(text) => {
                out.extend_from_slice(text.as_bytes());
                Ok(IsNull::No)
            }
            None => Ok(IsNull::Yes),
        }
    }

    fn accepts(_ty: &Type) -> bool {
        true
    }

    fn encode_format(&self, _ty: &Type) -> Format {
        Format::Text
    }

    to_sql_checked!();
}

fn json_to_pg_param(v: &Value) -> PgText {
    PgText(match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_string()),
    })
}

async fn handle_mysql(pool: &MysqlPool, req: &Request, control: &Control) -> Result<Value, String> {
    let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
    match req.action.as_str() {
        "databases" => {
            let names: Vec<String> = conn
                .query("SHOW DATABASES")
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(names))
        }
        "objects" => {
            let rows: Vec<MysqlRow> = conn
                .exec(
                    "SELECT table_name, table_schema, table_type FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name",
                    (&req.database,),
                )
                .await
                .map_err(|e| e.to_string())?;
            let objects: Vec<Entity> = rows
                .into_iter()
                .map(|r| Entity {
                    name: mysql_string(&r, 0),
                    schema: mysql_string(&r, 1),
                    kind: mysql_string(&r, 2),
                })
                .collect();
            Ok(json!(objects))
        }
        "preview" => {
            mysql_begin(&mut conn, &req.database, control).await?;
            conn.query_drop("START TRANSACTION READ ONLY")
                .await
                .map_err(|e| e.to_string())?;
            let found = async {
                let columns = mysql_columns(&mut conn, req).await?;
                let page = plan_page("mysql", req, &columns)?;
                let mut query = page.query;
                if !page.args.is_empty() {
                    // Prepared this way, values are bound and rows still come back as text.
                    let names: Vec<String> =
                        (0..page.args.len()).map(|i| format!("@brrr_{i}")).collect();
                    let set: String = names.iter().map(|name| format!(", {name} = ?")).collect();
                    let mut params = vec![MysqlValue::from(query)];
                    params.extend(page.args.iter().map(json_to_mysql_param));
                    conn.exec_drop(format!("SET @brrr_page = ?{set}"), params)
                        .await
                        .map_err(|e| e.to_string())?;
                    conn.query_drop("PREPARE brrr_page FROM @brrr_page")
                        .await
                        .map_err(|e| e.to_string())?;
                    query = format!("EXECUTE brrr_page USING {}", names.join(", "));
                }
                let size = page_size(req)?;
                mysql_run(&mut conn, &query, false, size, control).await
            }
            .await;
            // The pool only ends transactions it started itself.
            let _ = conn.query_drop("ROLLBACK").await;
            Ok(json!(primary(found?)))
        }
        "structure" => {
            let sql = r#"SELECT
                COLUMN_NAME AS column_name,
                COLUMN_TYPE AS data_type,
                COLUMN_KEY AS `key`,
                IS_NULLABLE AS nullable,
                COLUMN_DEFAULT AS `default`,
                EXTRA AS extra,
                COLLATION_NAME AS collation,
                COLUMN_COMMENT AS comment
            FROM information_schema.columns
            WHERE table_schema = ? AND table_name = ?
            ORDER BY ordinal_position"#;
            let rows: Vec<MysqlRow> = conn
                .exec(sql, (&req.database, &req.object))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(mysql_rows_to_result(rows)))
        }
        "indexes" => {
            let sql = "SELECT INDEX_NAME, CONCAT(IF(MIN(NON_UNIQUE)=0,'UNIQUE ',''), MIN(INDEX_TYPE),' (',GROUP_CONCAT(COALESCE(COLUMN_NAME,'expression') ORDER BY SEQ_IN_INDEX SEPARATOR ', '),')'), IF(INDEX_NAME='PRIMARY','constraint','index') FROM information_schema.statistics WHERE TABLE_SCHEMA=? AND TABLE_NAME=? GROUP BY INDEX_NAME ORDER BY INDEX_NAME";
            let rows: Vec<MysqlRow> = conn
                .exec(sql, (&req.database, &req.object))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(mysql_rows_to_result(rows)))
        }
        "relations" => {
            let rows:Vec<MysqlRow>=conn.exec("SELECT CONSTRAINT_NAME,TABLE_SCHEMA,TABLE_NAME,COLUMN_NAME,REFERENCED_TABLE_SCHEMA,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME FROM information_schema.key_column_usage WHERE REFERENCED_TABLE_NAME IS NOT NULL AND ((TABLE_SCHEMA=? AND TABLE_NAME=?) OR (REFERENCED_TABLE_SCHEMA=? AND REFERENCED_TABLE_NAME=?)) ORDER BY TABLE_SCHEMA,TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION",(&req.database,&req.object,&req.database,&req.object)).await.map_err(|e|e.to_string())?;
            Ok(json!(mysql_rows_to_result(rows)))
        }
        "foreignKeys" => {
            let sql = "SELECT CONSTRAINT_NAME, GROUP_CONCAT(CONCAT(COLUMN_NAME,' REFERENCES ',REFERENCED_TABLE_SCHEMA,'.',REFERENCED_TABLE_NAME,'.',REFERENCED_COLUMN_NAME) ORDER BY ORDINAL_POSITION SEPARATOR ', '),'foreign key' FROM information_schema.key_column_usage WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND REFERENCED_TABLE_NAME IS NOT NULL GROUP BY CONSTRAINT_NAME ORDER BY CONSTRAINT_NAME";
            let rows: Vec<MysqlRow> = conn
                .exec(sql, (&req.database, &req.object))
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(mysql_rows_to_result(rows)))
        }
        "diagram" => {
            let sql = "SELECT c.table_name,c.column_name,c.data_type,k.referenced_table_name FROM information_schema.columns c LEFT JOIN information_schema.key_column_usage k ON k.table_schema=c.table_schema AND k.table_name=c.table_name AND k.column_name=c.column_name AND k.referenced_table_schema=c.table_schema WHERE c.table_schema=? ORDER BY c.table_name,c.ordinal_position";
            let rows: Vec<MysqlRow> = conn
                .exec(sql, (&req.database,))
                .await
                .map_err(|e| e.to_string())?;
            let tuples = rows
                .into_iter()
                .map(|r| {
                    let reference = r
                        .get_opt::<Option<String>, _>(3)
                        .and_then(|res| res.ok())
                        .flatten();
                    (
                        mysql_string(&r, 0),
                        mysql_string(&r, 1),
                        mysql_string(&r, 2),
                        reference,
                    )
                })
                .collect();
            Ok(json!(build_diagram(tuples)))
        }
        "plan" | "apply" => {
            if req.edits.is_empty() {
                return Err("empty change set".to_string());
            }
            let schema = namespace("mysql", req);
            let mut tx = conn
                .start_transaction(mysql_async::TxOpts::default())
                .await
                .map_err(|e| e.to_string())?;
            let engine: Option<String> = tx
                .exec_first(
                    "SELECT engine FROM information_schema.tables WHERE table_schema=? AND table_name=?",
                    (schema, &req.object),
                )
                .await
                .map_err(|e| e.to_string())?;
            let engine = engine.unwrap_or_default();
            if !engine.eq_ignore_ascii_case("InnoDB") {
                let _ = tx.rollback().await;
                return Err("editing requires InnoDB".to_string());
            }
            let columns = mysql_columns(&mut tx, req).await?;

            let mut preview = Vec::new();
            for edit in &req.edits {
                let stmt = match plan_edit("mysql", req, edit, &columns) {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = tx.rollback().await;
                        return Err(e);
                    }
                };
                if req.action == "plan" {
                    preview.push(format!("{};", stmt.query));
                    continue;
                }
                let params: Vec<MysqlValue> = stmt.args.iter().map(json_to_mysql_param).collect();
                if let Err(e) = tx.exec_drop(&stmt.query, params).await {
                    let _ = tx.rollback().await;
                    return Err(e.to_string());
                }
                let affected = tx.affected_rows();
                if affected != 1 {
                    let _ = tx.rollback().await;
                    return Err(format!(
                        "expected one changed row, got {affected}. Refresh and review the record"
                    ));
                }
            }
            if req.action == "plan" {
                let _ = tx.rollback().await;
                Ok(Value::String(preview.join("\n")))
            } else {
                tx.commit().await.map_err(|e| e.to_string())?;
                Ok(Value::Null)
            }
        }
        "catalog" => {
            mysql_begin(&mut conn, &req.database, control).await?;
            conn.query_drop("START TRANSACTION READ ONLY")
                .await
                .map_err(|e| e.to_string())?;
            let found = async {
                // Preparing refuses a second statement, which could end the read-only transaction.
                let statement = conn.prep(&req.query).await.map_err(|e| e.to_string())?;
                let _ = conn.close(statement).await;
                mysql_run(&mut conn, &req.query, false, ROW_LIMIT, control).await
            }
            .await;
            let _ = conn.query_drop("ROLLBACK").await;
            Ok(json!(primary(found?)))
        }
        "query" | "run" => {
            mysql_begin(&mut conn, &req.database, control).await?;
            let results = mysql_run(
                &mut conn,
                &req.query,
                is_plain_read(&req.query),
                ROW_LIMIT,
                control,
            )
            .await?;
            Ok(if req.action == "run" {
                json!(results)
            } else {
                json!(primary(results))
            })
        }
        "command" => Err("select a MongoDB database first".to_string()),
        _ => Err("unknown operation".to_string()),
    }
}

/// Whether the app's own query only reads. The read-only transaction it runs in refuses the rest.
fn is_catalog_read(query: &str) -> bool {
    let word = query.split_whitespace().next().unwrap_or_default();
    word.eq_ignore_ascii_case("select") || word.eq_ignore_ascii_case("show")
}

fn is_catalog_command(query: &str) -> bool {
    parse_extjson_doc(query).is_ok_and(|command| {
        matches!(
            command.keys().next().map(String::as_str),
            Some(
                "buildInfo" | "listCollections" | "listIndexes" | "usersInfo" | "connectionStatus"
            )
        )
    })
}

async fn mysql_columns(conn: &mut impl Queryable, req: &Request) -> Result<Vec<Column>, String> {
    let sql = "SELECT c.column_name, c.data_type, k.ordinal_position FROM information_schema.columns c
        LEFT JOIN information_schema.key_column_usage k ON k.constraint_name = 'PRIMARY'
            AND k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name
        WHERE c.table_schema = ? AND c.table_name = ? ORDER BY c.ordinal_position";
    let rows: Vec<(String, String, Option<i64>)> = conn
        .exec(sql, (&req.database, &req.object))
        .await
        .map_err(|e| e.to_string())?;
    let column = |(name, kind, key)| Column { name, kind, key };
    Ok(rows.into_iter().map(column).collect())
}

fn mysql_string(row: &MysqlRow, idx: usize) -> String {
    match row.as_ref(idx) {
        Some(v) => match mysql_value_to_json(v.clone()) {
            Value::String(s) => s,
            Value::Null => String::new(),
            other => other.to_string(),
        },
        None => String::new(),
    }
}

fn mysql_value_to_json(value: MysqlValue) -> Value {
    match value {
        MysqlValue::NULL => Value::Null,
        MysqlValue::Bytes(b) => Value::String(String::from_utf8_lossy(&b).into_owned()),
        MysqlValue::Int(i) => Value::String(i.to_string()),
        MysqlValue::UInt(u) => Value::String(u.to_string()),
        MysqlValue::Float(f) => Value::String(f.to_string()),
        MysqlValue::Double(d) => Value::String(d.to_string()),
        MysqlValue::Date(y, m, d, h, min, s, us) => {
            if us > 0 {
                Value::String(format!(
                    "{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}.{us:06}"
                ))
            } else {
                Value::String(format!("{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}"))
            }
        }
        MysqlValue::Time(neg, d, h, min, s, us) => {
            let sign = if neg { "-" } else { "" };
            let total_h = d * 24 + h as u32;
            if us > 0 {
                Value::String(format!("{sign}{total_h:02}:{min:02}:{s:02}.{us:06}"))
            } else {
                Value::String(format!("{sign}{total_h:02}:{min:02}:{s:02}"))
            }
        }
    }
}

/// Selects the database and makes what runs next stoppable, in one round trip.
async fn mysql_begin(
    conn: &mut mysql_async::Conn,
    database: &str,
    control: &Control,
) -> Result<(), String> {
    let select = if database.is_empty() {
        String::new()
    } else {
        format!("USE {}; ", identifier("mysql", database))
    };
    let query = format!("{select}{MYSQL_SERVER}");
    let found = primary(mysql_run(conn, &query, false, 1, control).await?);
    let server = found.rows.first().and_then(|row| row.first()?.as_str());
    control.arm(Stop::Mysql {
        opts: conn.opts().clone(),
        id: conn.id(),
        server: server.unwrap_or_default().to_string(),
    });
    Ok(())
}

/// Returns one result per statement, each holding up to `limit` rows.
async fn mysql_run(
    conn: &mut mysql_async::Conn,
    query: &str,
    cut: bool,
    limit: usize,
    control: &Control,
) -> Result<Vec<QueryResult>, String> {
    control.check()?;
    // Each statement is saved on its own, so say so when a later one fails.
    let explain = |e: mysql_async::Error, done: usize| {
        let message = control.mysql_error(&e);
        if done == 0 {
            return message;
        }
        let failed = done + 1;
        format!("Statement {failed} failed: {message}. The statements before it already ran.")
    };
    let mut result = conn.query_iter(query).await.map_err(|e| explain(e, 0))?;
    let mut results = Vec::new();
    let mut stopped = false;
    while let Some(columns) = result.columns() {
        let names = columns.iter().map(|c| c.name_str().into_owned()).collect();
        let mut out = QueryResult::empty(names);
        if columns.is_empty() {
            out.affected = Some(result.affected_rows());
        } else {
            out.types = Some(columns.iter().map(mysql_type).collect());
        }
        let mut returned = 0;
        loop {
            let row = match result.next().await {
                Ok(Some(row)) => row,
                Ok(None) => break,
                Err(_) if stopped => break,
                Err(e) => return Err(explain(e, results.len())),
            };
            returned += 1;
            if out.rows.len() < limit {
                out.rows
                    .push(row.unwrap().into_iter().map(mysql_value_to_json).collect());
            } else if !out.more {
                out.more = true;
                stopped = cut && control.cut().await;
            }
        }
        if out.more && !cut {
            out.returned = Some(returned);
        }
        results.push(out);
        if stopped {
            return Ok(results);
        }
    }
    // `columns` hides an error in a later statement, and `next` reports it.
    result.next().await.map_err(|e| explain(e, results.len()))?;
    Ok(results)
}

fn mysql_type(column: &MysqlColumn) -> String {
    const BINARY: u16 = 63;
    let binary = column.character_set() == BINARY;
    let flags = column.flags();
    let name = match column.column_type() {
        // The protocol sends ENUM and SET as strings with a flag.
        _ if flags.contains(ColumnFlags::ENUM_FLAG) => "enum",
        _ if flags.contains(ColumnFlags::SET_FLAG) => "set",
        ColumnType::MYSQL_TYPE_TINY => "tinyint",
        ColumnType::MYSQL_TYPE_SHORT => "smallint",
        ColumnType::MYSQL_TYPE_INT24 => "mediumint",
        ColumnType::MYSQL_TYPE_LONG => "int",
        ColumnType::MYSQL_TYPE_LONGLONG => "bigint",
        ColumnType::MYSQL_TYPE_FLOAT => "float",
        ColumnType::MYSQL_TYPE_DOUBLE => "double",
        ColumnType::MYSQL_TYPE_DECIMAL | ColumnType::MYSQL_TYPE_NEWDECIMAL => "decimal",
        ColumnType::MYSQL_TYPE_DATE | ColumnType::MYSQL_TYPE_NEWDATE => "date",
        ColumnType::MYSQL_TYPE_TIME | ColumnType::MYSQL_TYPE_TIME2 => "time",
        ColumnType::MYSQL_TYPE_DATETIME | ColumnType::MYSQL_TYPE_DATETIME2 => "datetime",
        ColumnType::MYSQL_TYPE_TIMESTAMP | ColumnType::MYSQL_TYPE_TIMESTAMP2 => "timestamp",
        ColumnType::MYSQL_TYPE_YEAR => "year",
        ColumnType::MYSQL_TYPE_BIT => "bit",
        ColumnType::MYSQL_TYPE_JSON => "json",
        ColumnType::MYSQL_TYPE_GEOMETRY => "geometry",
        ColumnType::MYSQL_TYPE_VECTOR => "vector",
        ColumnType::MYSQL_TYPE_NULL => "null",
        ColumnType::MYSQL_TYPE_STRING if binary => "binary",
        ColumnType::MYSQL_TYPE_STRING => "char",
        ColumnType::MYSQL_TYPE_VARCHAR | ColumnType::MYSQL_TYPE_VAR_STRING if binary => "varbinary",
        ColumnType::MYSQL_TYPE_VARCHAR | ColumnType::MYSQL_TYPE_VAR_STRING => "varchar",
        _ if binary => "blob",
        _ => "text",
    };
    name.to_string()
}

fn mysql_rows_to_result(rows: Vec<MysqlRow>) -> QueryResult {
    let Some(first) = rows.first() else {
        return QueryResult::empty(Vec::new());
    };
    let columns: Vec<String> = first
        .columns_ref()
        .iter()
        .map(|c| c.name_str().into_owned())
        .collect();
    let mut out = QueryResult::empty(columns);
    for (idx, row) in rows.into_iter().enumerate() {
        if idx >= ROW_LIMIT {
            out.more = true;
            break;
        }
        let values = row.unwrap().into_iter().map(mysql_value_to_json).collect();
        out.rows.push(values);
    }
    out
}

fn json_to_mysql_param(v: &Value) -> MysqlValue {
    match v {
        Value::Null => MysqlValue::NULL,
        Value::Bool(b) => MysqlValue::Int(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                MysqlValue::Int(i)
            } else if let Some(u) = n.as_u64() {
                MysqlValue::UInt(u)
            } else {
                MysqlValue::Double(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => MysqlValue::Bytes(s.as_bytes().to_vec()),
        other => MysqlValue::Bytes(other.to_string().into_bytes()),
    }
}

async fn handle_mongo(client: &MongoClient, req: &Request) -> Result<Value, String> {
    match req.action.as_str() {
        "databases" => {
            let names = client
                .list_database_names()
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!(names))
        }
        "objects" => {
            let specs: Vec<_> = client
                .database(&req.database)
                .list_collections()
                .await
                .map_err(|e| e.to_string())?
                .try_collect()
                .await
                .map_err(|e| e.to_string())?;
            let objects: Vec<Entity> = specs
                .into_iter()
                .map(|s| Entity {
                    name: s.name,
                    schema: String::new(),
                    kind: format!("{:?}", s.collection_type).to_lowercase(),
                })
                .collect();
            Ok(json!(objects))
        }
        "preview" => {
            if req.offset < 0 {
                return Err("invalid offset".to_string());
            }
            let mut sort = doc! {};
            if let Some(order) = &req.order {
                sort.insert(&order.column, if order.descending { -1 } else { 1 });
            }
            if !sort.contains_key("_id") {
                sort.insert("_id", 1);
            }
            let page = mongo_documents(client, req, doc! {}, sort, page_size(req)?).await?;
            Ok(json!(page))
        }
        "query" => {
            let filter: Document = parse_extjson_doc(&req.query)?;
            let sort = match req.sort.as_str() {
                "" => doc! {},
                sort => parse_extjson_doc(sort)?,
            };
            let limit = match req.limit {
                1..=ROW_LIMIT => req.limit,
                _ => ROW_LIMIT,
            };
            let found = mongo_documents(client, req, filter, sort, limit).await?;
            Ok(json!(found))
        }
        "editDocument" => {
            let shown = parse_extjson_doc(&req.query)?;
            let id = shown.get("_id").ok_or("this document has no _id")?;
            let document = client
                .database(&req.database)
                .collection::<Document>(&req.object)
                .find_one(doc! { "_id": { "$eq": id.clone() } })
                .await
                .map_err(|e| e.to_string())?
                .ok_or("this document isn't on the server anymore")?;
            let id = json_for_editing(Bson::from(doc! { "$eq": id.clone() }));
            let document = json_for_editing(Bson::Document(document));
            // Replaces the document only if it is still exactly what was read here.
            let command = json!({
                "update": req.object,
                "updates": [{
                    "u": document,
                    "q": { "_id": id, "$expr": { "$eq": ["$$ROOT", { "$literal": document }] } },
                    "multi": false,
                }],
            });
            let text = serde_json::to_string_pretty(&command).map_err(|e| e.to_string())?;
            Ok(Value::String(text))
        }
        "command" => {
            if req.database.is_empty() {
                return Err("select a MongoDB database first".to_string());
            }
            let command: Document = parse_extjson_doc(&req.query)?;
            if command.is_empty() {
                return Err(r#"enter a database command, e.g. {"ping":1}"#.to_string());
            }
            let raw = client
                .database(&req.database)
                .run_command(command)
                .await
                .map_err(|e| e.to_string())?;
            let json_str = serde_json::to_string(&json_for_reading(Bson::Document(raw)))
                .map_err(|e| e.to_string())?;
            let mut out = QueryResult::empty(vec!["Document".to_string()]);
            out.rows.push(vec![Value::String(json_str)]);
            Ok(json!(out))
        }
        "structure" => Err("MongoDB collections are schemaless".to_string()),
        "indexes" | "foreignKeys" | "plan" | "apply" | "diagram" => {
            Err("SQL connection required".to_string())
        }
        _ => Err("unknown operation".to_string()),
    }
}

/// Readable extended JSON, where 64-bit integers that `wrap` picks keep their type.
fn extended_json(value: Bson, wrap: fn(i64) -> bool) -> Value {
    match value {
        Bson::Int64(v) if wrap(v) => json!({ "$numberLong": v.to_string() }),
        Bson::Array(items) => items.into_iter().map(|v| extended_json(v, wrap)).collect(),
        Bson::Document(fields) => Value::Object(
            fields
                .into_iter()
                .map(|(k, v)| (k, extended_json(v, wrap)))
                .collect(),
        ),
        other => other.into_relaxed_extjson(),
    }
}

/// The UI reads numbers as doubles, which are only exact up to 2^53.
fn json_for_reading(value: Bson) -> Value {
    extended_json(value, |v| v.unsigned_abs() > (1 << 53) - 1)
}

/// Sent back as text, where a small plain number would become a 32-bit integer.
fn json_for_editing(value: Bson) -> Value {
    extended_json(value, |v| i32::try_from(v).is_ok())
}

pub(crate) fn parse_extjson_doc(raw: &str) -> Result<Document, String> {
    let value: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let bson = Bson::try_from(value).map_err(|e| e.to_string())?;
    match bson {
        Bson::Document(d) => Ok(d),
        _ => Err("expected a JSON object".to_string()),
    }
}

async fn mongo_documents(
    client: &MongoClient,
    req: &Request,
    filter: Document,
    sort: Document,
    limit: usize,
) -> Result<QueryResult, String> {
    if req.database.is_empty() || req.object.is_empty() {
        return Err("select a MongoDB collection first".to_string());
    }
    let collection = client
        .database(&req.database)
        .collection::<Document>(&req.object);
    let mut cursor = collection
        .find(filter)
        .limit((limit + 1) as i64)
        .skip(req.offset as u64)
        // Without this, a find that Brrr stopped waiting for could keep running.
        .max_time(TIME_LIMIT)
        .sort(sort)
        .await
        .map_err(|e| e.to_string())?;
    let mut out = QueryResult::empty(vec!["Document".to_string()]);
    while let Some(doc) = cursor.try_next().await.map_err(|e| e.to_string())? {
        if out.rows.len() >= limit {
            out.more = true;
            break;
        }
        let json_str = serde_json::to_string(&json_for_reading(Bson::Document(doc)))
            .map_err(|e| e.to_string())?;
        out.rows.push(vec![Value::String(json_str)]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancel_only_signals_the_requested_query() {
        let server = Server::new();
        let first = Arc::new(Notify::new());
        let second = Arc::new(Notify::new());
        server.runs.lock().unwrap().extend([
            ("first".into(), first.clone()),
            ("second".into(), second.clone()),
        ]);
        for (run, found) in [("unknown", false), ("first", true)] {
            let req = serde_json::from_value(json!({"action":"cancel","run":run})).unwrap();
            assert_eq!(server.handle(req).await.unwrap(), found);
        }
        assert!(
            tokio::time::timeout(std::time::Duration::ZERO, first.notified())
                .await
                .is_ok()
        );
        assert!(
            tokio::time::timeout(std::time::Duration::ZERO, second.notified())
                .await
                .is_err()
        );
    }

    #[test]
    fn editing_a_document_keeps_every_number_type() {
        let original = doc! {
            "z": 5_i32, "long": 5_i64, "huge": 9_007_199_254_740_993_i64, "whole": 5.0, "a": [1_i64, { "deep": 2.0 }],
        };
        let text = json_for_editing(Bson::Document(original.clone())).to_string();
        assert_eq!(parse_extjson_doc(&text).unwrap(), original);
        let shown = json_for_reading(Bson::Document(original));
        assert_eq!(shown["long"], json!(5));
        assert_eq!(shown["huge"], json!({ "$numberLong": "9007199254740993" }));
    }

    #[test]
    fn pg_params_are_sent_as_text_for_any_column_type() {
        for ty in [Type::INT4, Type::NUMERIC, Type::UUID, Type::JSONB] {
            let mut out = BytesMut::new();
            let param = json_to_pg_param(&json!("42"));
            assert!(matches!(param.encode_format(&ty), Format::Text));
            assert!(matches!(
                param.to_sql_checked(&ty, &mut out),
                Ok(IsNull::No)
            ));
            assert_eq!(&out[..], b"42");
            assert!(matches!(
                json_to_pg_param(&Value::Null).to_sql_checked(&ty, &mut out),
                Ok(IsNull::Yes)
            ));
        }
    }
}
