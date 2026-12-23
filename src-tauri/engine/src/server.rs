use crate::connection::{connect_pg, open, pg_message, Connection};
use crate::types::{Entity, QueryResult, Request, ROW_LIMIT};
use crate::workspace::{build_diagram, identifier, namespace, plan_edit};
use bytes::BytesMut;
use futures_util::TryStreamExt;
use mongodb::bson::{doc, Bson, Document};
use mongodb::Client as MongoClient;
use mysql_async::prelude::*;
use mysql_async::{Pool as MysqlPool, Row as MysqlRow, Value as MysqlValue};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;
use tokio_postgres::types::{to_sql_checked, Format, IsNull, ToSql, Type};
use tokio_postgres::{Client as PgClient, Row as PgRow, SimpleQueryMessage};

#[derive(Default)]
pub struct Server {
    connections: RwLock<HashMap<String, Arc<Connection>>>,
}

impl Server {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn handle(&self, req: Request) -> Result<Value, String> {
        let connecting = matches!(req.action.as_str(), "test" | "connect");
        let result = tokio::time::timeout(Duration::from_secs(30), self.dispatch(req)).await;
        match result {
            Ok(inner) => inner,
            Err(_) if connecting => Err("database request timed out".to_string()),
            // Nothing cancels the statement, so the server can still complete it.
            Err(_) => Err("database request timed out. The server may still finish it, so check before you try again.".to_string()),
        }
    }

    async fn dispatch(&self, req: Request) -> Result<Value, String> {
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
                    map.remove(&req.connection)
                };
                if let Some(conn) = removed {
                    conn.close().await;
                }
                return Ok(Value::Bool(true));
            }
            _ => {}
        }

        let conn = {
            let map = self.connections.read().await;
            map.get(&req.connection)
                .cloned()
                .ok_or_else(|| "connect to a database first".to_string())?
        };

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
                let client = connect_pg(&cfg, tls.as_ref()).await?;
                handle_postgres(&client, &req).await
            }
            Connection::Mysql { pool, .. } => handle_mysql(pool, &req).await,
            Connection::Mongo { client, .. } => handle_mongo(client, &req).await,
        }
    }
}

async fn handle_postgres(client: &PgClient, req: &Request) -> Result<Value, String> {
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
            if req.offset < 0 {
                return Err("invalid offset".to_string());
            }
            let qualified = format!(
                "{}.{}",
                identifier("postgres", &req.schema),
                identifier("postgres", &req.object)
            );
            let sql = format!(
                "SELECT * FROM {qualified} LIMIT {} OFFSET {}",
                ROW_LIMIT + 1,
                req.offset
            );
            Ok(json!(pg_simple_query(client, &sql).await?))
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

            let pk_sql = r#"SELECT k.column_name FROM information_schema.table_constraints t JOIN information_schema.key_column_usage k
 USING (constraint_catalog,constraint_schema,constraint_name,table_schema,table_name)
 WHERE t.constraint_type='PRIMARY KEY' AND t.table_schema=$1 AND t.table_name=$2"#;
            let result: Result<Value, String> = async {
                let rows = client
                    .query(pk_sql, &[&req.schema, &req.object])
                    .await
                    .map_err(|e| pg_message(&e))?;
                let keys: Vec<String> = rows.iter().map(|r| r.get(0)).collect();
                let mut preview = Vec::new();
                for edit in &req.edits {
                    let stmt = plan_edit("postgres", req, edit, &keys)?;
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
        "query" => Ok(json!(pg_simple_query(client, &req.query).await?)),
        "command" => Err("select a MongoDB database first".to_string()),
        _ => Err("unknown operation".to_string()),
    }
}

async fn pg_simple_query(client: &PgClient, query: &str) -> Result<QueryResult, String> {
    let messages = client
        .simple_query(query)
        .await
        .map_err(|e| pg_message(&e))?;
    let mut out = QueryResult::empty(Vec::new());
    let mut last_affected = None;
    for msg in messages {
        match msg {
            SimpleQueryMessage::RowDescription(desc) => {
                if out.columns.is_empty() {
                    out.columns = desc.iter().map(|c| c.name().to_string()).collect();
                }
            }
            SimpleQueryMessage::Row(row) => {
                if out.columns.is_empty() {
                    out.columns = row.columns().iter().map(|c| c.name().to_string()).collect();
                }
                if out.rows.len() >= ROW_LIMIT {
                    out.more = true;
                    continue;
                }
                let values: Vec<Value> = (0..row.len())
                    .map(|i| match row.get(i) {
                        Some(s) => Value::String(s.to_string()),
                        None => Value::Null,
                    })
                    .collect();
                out.rows.push(values);
            }
            SimpleQueryMessage::CommandComplete(n) => {
                last_affected = Some(n);
            }
            _ => {}
        }
    }
    if out.columns.is_empty() {
        out.affected = last_affected;
    }
    Ok(out)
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

async fn handle_mysql(pool: &MysqlPool, req: &Request) -> Result<Value, String> {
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
            if req.offset < 0 {
                return Err("invalid offset".to_string());
            }
            if !req.database.is_empty() {
                conn.query_drop(format!("USE {}", identifier("mysql", &req.database)))
                    .await
                    .map_err(|e| e.to_string())?;
            }
            let qualified = format!(
                "{}.{}",
                identifier("mysql", &req.database),
                identifier("mysql", &req.object)
            );
            let sql = format!(
                "SELECT * FROM {qualified} LIMIT {} OFFSET {}",
                ROW_LIMIT + 1,
                req.offset
            );
            Ok(json!(mysql_select(&mut conn, &sql).await?))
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
        "foreignKeys" => {
            let sql = "SELECT CONSTRAINT_NAME, GROUP_CONCAT(CONCAT(COLUMN_NAME,' → ',REFERENCED_TABLE_SCHEMA,'.',REFERENCED_TABLE_NAME,'.',REFERENCED_COLUMN_NAME) ORDER BY ORDINAL_POSITION SEPARATOR ', '),'foreign key' FROM information_schema.key_column_usage WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND REFERENCED_TABLE_NAME IS NOT NULL GROUP BY CONSTRAINT_NAME ORDER BY CONSTRAINT_NAME";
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
            let keys: Vec<String> = tx
                .exec(
                    "SELECT column_name FROM information_schema.key_column_usage WHERE constraint_name='PRIMARY' AND table_schema=? AND table_name=?",
                    (schema, &req.object),
                )
                .await
                .map_err(|e| e.to_string())?;

            let mut preview = Vec::new();
            for edit in &req.edits {
                let stmt = match plan_edit("mysql", req, edit, &keys) {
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
        "query" => {
            if !req.database.is_empty() {
                conn.query_drop(format!("USE {}", identifier("mysql", &req.database)))
                    .await
                    .map_err(|e| e.to_string())?;
            }
            let mut out = mysql_select(&mut conn, &req.query).await?;
            if out.columns.is_empty() {
                out.affected = Some(conn.affected_rows());
            }
            Ok(json!(out))
        }
        "command" => Err("select a MongoDB database first".to_string()),
        _ => Err("unknown operation".to_string()),
    }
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

/// Rows carry their own column names, so an empty result has to take them from the statement.
async fn mysql_select(conn: &mut mysql_async::Conn, sql: &str) -> Result<QueryResult, String> {
    let result = conn.query_iter(sql).await.map_err(|e| e.to_string())?;
    let columns = result
        .columns_ref()
        .iter()
        .map(|c| c.name_str().into_owned())
        .collect();
    let rows: Vec<MysqlRow> = result.collect_and_drop().await.map_err(|e| e.to_string())?;
    if rows.is_empty() {
        return Ok(QueryResult::empty(columns));
    }
    Ok(mysql_rows_to_result(rows))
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
            Ok(json!(mongo_documents(client, req, doc! {}).await?))
        }
        "query" => {
            let filter: Document = parse_extjson_doc(&req.query)?;
            Ok(json!(mongo_documents(client, req, filter).await?))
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
            let json_str = serde_json::to_string(&Bson::Document(raw).into_relaxed_extjson())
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

fn parse_extjson_doc(raw: &str) -> Result<Document, String> {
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
) -> Result<QueryResult, String> {
    if req.database.is_empty() || req.object.is_empty() {
        return Err("select a MongoDB collection first".to_string());
    }
    let limit = if req.limit == 0 || req.limit > ROW_LIMIT {
        ROW_LIMIT
    } else {
        req.limit
    };
    let collection = client
        .database(&req.database)
        .collection::<Document>(&req.object);
    let mut find = collection
        .find(filter)
        .limit((limit + 1) as i64)
        .skip(req.offset as u64);
    if !req.sort.is_empty() {
        let sort_doc = parse_extjson_doc(&req.sort)?;
        find = find.sort(sort_doc);
    }
    let mut cursor = find.await.map_err(|e| e.to_string())?;
    let mut out = QueryResult::empty(vec!["Document".to_string()]);
    while let Some(doc) = cursor.try_next().await.map_err(|e| e.to_string())? {
        if out.rows.len() >= limit {
            out.more = true;
            break;
        }
        let json_str = serde_json::to_string(&Bson::Document(doc).into_relaxed_extjson())
            .map_err(|e| e.to_string())?;
        out.rows.push(vec![Value::String(json_str)]);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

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
