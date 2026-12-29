//! Copies tables and collections from one connection to another, or into a file with SQL.
//!
//! The UI decides what to create and in which order. This runs those steps, and moves the rows in
//! batches so that a table never has to fit in memory. It uses connections of its own, because a
//! transfer from and to the same pool could otherwise wait for itself.

use crate::cells::{copy_text, fit, kind, literal, unhex, Cell, Kind};
use crate::connection::{connect_pg, pg_message, Connection};
use crate::server::{parse_extjson_doc, UNFINISHED_STOP};
use crate::sqlite;
use crate::stop::{Control, Stop, MYSQL_SERVER};
use crate::workspace::identifier;
use futures_util::{SinkExt, TryStreamExt};
use mongodb::bson::{doc, Document, RawDocumentBuf};
use mongodb::error::ErrorKind;
use mongodb::Database as MongoDatabase;
use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::prelude::*;
use mysql_async::{Conn as MysqlConn, Value as MysqlValue};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection as SqliteConnection};
use serde::{Deserialize, Serialize};
use std::io::{BufWriter, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tempfile::{NamedTempFile, TempPath};
use tokio::sync::{mpsc, Notify};
use tokio_postgres::types::Type;
use tokio_postgres::{Client as PgClient, SimpleQueryMessage};

/// How long one batch may take. Building an index has no limit, because Stop is always there.
const BATCH_TIME: Duration = Duration::from_secs(30);
const BATCH_ROWS: usize = 1000;
const BATCH_BYTES: usize = 2 << 20;
/// Something is wrong with the whole table when this many rows in a row are refused.
const REFUSED_LIMIT: usize = 100;
const REFUSED_SHOWN: usize = 5;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Place {
    pub connection: String,
    pub database: String,
    #[serde(default)]
    pub schema: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SqlFile {
    pub path: PathBuf,
    /// Which engine's SQL to write.
    pub driver: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    /// Names the transfer, so that "cancel" can stop it.
    pub run: String,
    pub source: Place,
    #[serde(default)]
    pub target: Place,
    /// Written instead of the target when it's there.
    #[serde(default)]
    pub file: Option<SqlFile>,
    pub steps: Vec<Step>,
    /// Goes on with the next row or step after a mistake.
    #[serde(default)]
    pub lenient: bool,
    /// Copies each table as a whole or not at all.
    #[serde(default)]
    pub whole: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Step {
    /// Earlier steps that have to succeed first, by index.
    #[serde(default)]
    pub needs: Vec<usize>,
    #[serde(flatten)]
    pub work: Work,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Work {
    Run {
        text: String,
        /// MySQL remembers the SQL mode views and triggers are made in, so they get the server's own.
        #[serde(default)]
        stored: bool,
    },
    Copy {
        from: String,
        to: String,
        #[serde(default)]
        columns: Vec<Pair>,
        /// What goes after WHERE, or a MongoDB filter.
        #[serde(default)]
        filter: String,
    },
}

#[derive(Debug, Clone, Deserialize)]
pub struct Pair {
    pub from: String,
    pub to: String,
    /// The type of the target column.
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Progress {
    pub run: String,
    pub step: usize,
    /// "running", "note", "done", "failed" or "skipped".
    pub state: &'static str,
    pub rows: u64,
    /// Rows the target refused.
    pub refused: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub message: String,
}

/// What went wrong, by how much of the transfer it ends.
enum Trouble {
    Row(String),
    /// More than fits in one statement, which fewer rows may still do.
    Large(String),
    Table(String),
    Transfer(String),
}
use Trouble::*;

impl Trouble {
    fn text(self) -> String {
        match self {
            Row(text) | Large(text) | Table(text) | Transfer(text) => text,
        }
    }
}

type Rows = Vec<Vec<Cell>>;
type SharedSqlite = Arc<Mutex<SqliteConnection>>;

enum Source {
    Postgres(PgClient),
    Mysql(Box<MysqlConn>),
    Sqlite {
        conn: SharedSqlite,
        /// Keeps the copy of CSV files for as long as it's read.
        _copy: Option<Arc<TempPath>>,
    },
    Mongo(MongoDatabase),
}

enum Target {
    Postgres(PgClient),
    Mysql {
        conn: Box<MysqlConn>,
        packet: usize,
    },
    Sqlite(SharedSqlite),
    Mongo(MongoDatabase),
    File {
        file: Box<BufWriter<NamedTempFile>>,
        path: PathBuf,
        driver: String,
        /// Where the file goes back to when what is being written fails.
        mark: u64,
    },
}

struct Table<'a> {
    to: &'a str,
    /// Its quoted name, with the schema.
    name: String,
    columns: String,
    kinds: Vec<Kind>,
    pairs: &'a [Pair],
}

fn sqlite_error(e: rusqlite::Error) -> String {
    Control::default().sqlite_error(&e)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

fn pg_setup(schema: &str) -> String {
    format!(
        "SET datestyle = 'ISO, MDY'; SET intervalstyle = 'postgres'; SET extra_float_digits = 3; SET bytea_output = 'hex';
         SET timezone = 'UTC'; SET standard_conforming_strings = on; SET client_min_messages = warning;
         SET idle_in_transaction_session_timeout = 0; SET search_path = {}, public",
        identifier("postgres", schema)
    )
}

const MYSQL_MODE: &str = "SET SESSION sql_mode = 'NO_AUTO_VALUE_ON_ZERO,STRICT_ALL_TABLES'";

async fn open_pg(
    conn: &Connection,
    place: &Place,
    control: &Control,
) -> Result<Option<PgClient>, String> {
    let Connection::Postgres {
        base_config, tls, ..
    } = conn
    else {
        return Ok(None);
    };
    let mut config = (**base_config).clone();
    config.dbname(&place.database);
    let client = connect_pg(&config, tls.as_ref())
        .await
        .map_err(|e| pg_message(&e))?;
    control.arm(Stop::Postgres {
        token: client.cancel_token(),
        tls: tls.clone(),
    });
    client
        .batch_execute(&pg_setup(&place.schema))
        .await
        .map_err(|e| pg_message(&e))?;
    Ok(Some(client))
}

async fn open_mysql(
    conn: &Connection,
    place: &Place,
    control: &Control,
) -> Result<Option<MysqlConn>, String> {
    let Connection::Mysql { pool, .. } = conn else {
        return Ok(None);
    };
    let opts = {
        let pooled = pool.get_conn().await.map_err(|e| e.to_string())?;
        pooled.opts().clone()
    };
    let mut conn = MysqlConn::new(opts).await.map_err(|e| e.to_string())?;
    // Shared hosts often close idle connections after a minute, which a slow target can cause.
    let setup = format!(
        "USE {}; SET SESSION time_zone = '+00:00', wait_timeout = 28800, net_write_timeout = 600, net_read_timeout = 600; {MYSQL_MODE}",
        identifier("mysql", &place.database)
    );
    conn.query_drop(setup).await.map_err(|e| e.to_string())?;
    let server: Option<String> = conn
        .query_first(MYSQL_SERVER)
        .await
        .map_err(|e| e.to_string())?;
    control.arm(Stop::Mysql {
        opts: conn.opts().clone(),
        id: conn.id(),
        server: server.unwrap_or_default(),
    });
    Ok(Some(conn))
}

fn arm_sqlite(conn: &SqliteConnection, control: &Control) {
    control.arm(Stop::Sqlite(Arc::new(conn.get_interrupt_handle())));
}

impl Source {
    /// Everything is read as it was at one moment, and nothing can be written.
    async fn open(conn: &Connection, place: &Place, control: &Control) -> Result<Self, String> {
        if let Some(client) = open_pg(conn, place, control).await? {
            client
                .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY")
                .await
                .map_err(|e| pg_message(&e))?;
            return Ok(Self::Postgres(client));
        }
        if let Some(mut conn) = open_mysql(conn, place, control).await? {
            conn.query_drop("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ; START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
                .await
                .map_err(|e| e.to_string())?;
            return Ok(Self::Mysql(Box::new(conn)));
        }
        let (path, copy) = match conn {
            Connection::Sqlite { path } => (path.clone(), None),
            Connection::Csv(source) => {
                let source = source.clone();
                let copy = blocking(move || source.database(false)).await?;
                (copy.to_path_buf(), Some(copy))
            }
            Connection::Mongo { client, .. } => {
                return Ok(Self::Mongo(client.database(&place.database)))
            }
            _ => return Err("unsupported database driver".to_string()),
        };
        let conn = blocking(move || {
            let conn = sqlite::open(&path, true)?;
            conn.execute_batch("BEGIN").map_err(sqlite_error)?;
            Ok(conn)
        })
        .await?;
        arm_sqlite(&conn, control);
        Ok(Self::Sqlite {
            conn: Arc::new(Mutex::new(conn)),
            _copy: copy,
        })
    }

    fn driver(&self) -> &'static str {
        match self {
            Self::Postgres(_) => "postgres",
            Self::Mysql(_) => "mysql",
            Self::Sqlite { .. } => "sqlite",
            Self::Mongo(_) => "mongo",
        }
    }

    /// Names the database this reads, the same way however it was reached.
    async fn identity(&mut self) -> Result<String, String> {
        match self {
            Self::Postgres(client) => pg_identity(client).await,
            Self::Mysql(conn) => mysql_identity(conn).await,
            Self::Sqlite { conn, .. } => sqlite_identity(conn),
            Self::Mongo(db) => mongo_identity(db).await,
        }
    }

    /// Sends every row, until the other side stops listening.
    async fn read(
        &mut self,
        query: &str,
        batches: mpsc::Sender<Rows>,
        limit: usize,
        control: &Control,
    ) -> Result<(), String> {
        match self {
            Self::Postgres(client) => {
                // A mistake would otherwise end the transaction all tables are read in.
                client
                    .batch_execute("SAVEPOINT brrr_read")
                    .await
                    .map_err(|e| control.pg_error(&e))?;
                let result = read_pg(client, query, batches, limit, control).await;
                client
                    .batch_execute("ROLLBACK TO brrr_read")
                    .await
                    .map_err(|e| control.pg_error(&e))?;
                result
            }
            Self::Mysql(conn) => read_mysql(conn, query, batches, limit, control).await,
            Self::Sqlite { conn, .. } => {
                let (conn, query, control) = (conn.clone(), query.to_string(), control.clone());
                blocking(move || {
                    let conn = conn.lock().unwrap();
                    let error = |e: rusqlite::Error| control.sqlite_error(&e);
                    let mut statement = conn.prepare(&query).map_err(error)?;
                    let count = statement.column_count();
                    let mut rows = statement.query([]).map_err(error)?;
                    let mut batch = Batch::new(limit);
                    while let Some(row) = rows.next().map_err(error)? {
                        let cells = (0..count)
                            .map(|i| row.get_ref(i).map(sqlite_cell))
                            .collect::<Result<_, _>>()
                            .map_err(error)?;
                        if let Some(full) = batch.push(cells) {
                            if batches.blocking_send(full).is_err() {
                                return Ok(());
                            }
                        }
                    }
                    let _ = batches.blocking_send(batch.rows);
                    Ok(())
                })
                .await
            }
            Self::Mongo(_) => Err("select a SQL database first".to_string()),
        }
    }
}

async fn pg_identity(client: &PgClient) -> Result<String, String> {
    let row = client
        .query_one(
            "SELECT concat_ws(':', pg_postmaster_start_time(), current_database())",
            &[],
        )
        .await
        .map_err(|e| pg_message(&e))?;
    Ok(row.get(0))
}

async fn mysql_identity(conn: &mut MysqlConn) -> Result<String, String> {
    let found: Option<String> = conn
        .query_first(format!(
            "SELECT CONCAT_WS(':', ({MYSQL_SERVER}), DATABASE())"
        ))
        .await
        .map_err(|e| e.to_string())?;
    Ok(found.unwrap_or_default())
}

fn sqlite_identity(conn: &SharedSqlite) -> Result<String, String> {
    let conn = conn.lock().unwrap();
    let path = conn.path().unwrap_or_default();
    std::fs::canonicalize(path)
        .map(|p| p.display().to_string())
        .map_err(|e| e.to_string())
}

async fn mongo_identity(db: &MongoDatabase) -> Result<String, String> {
    let hello = db
        .run_command(doc! { "hello": 1 })
        .await
        .map_err(|e| e.to_string())?;
    // Every member of a replica set holds the same data.
    let server = match (hello.get_str("setName"), hello.get_array("hosts")) {
        (Ok(set), Ok(hosts)) => format!("{set} {hosts:?}"),
        _ => format!("{:?}", hello.get_document("topologyVersion").ok()),
    };
    Ok(format!("{server}:{}", db.name()))
}

/// Rows collected until there are enough to send.
struct Batch {
    rows: Rows,
    size: usize,
    limit: usize,
}

impl Batch {
    fn new(limit: usize) -> Self {
        Self {
            rows: Vec::new(),
            size: 0,
            limit,
        }
    }

    fn push(&mut self, row: Vec<Cell>) -> Option<Rows> {
        self.size += row.iter().map(Cell::size).sum::<usize>();
        self.rows.push(row);
        if self.rows.len() < BATCH_ROWS && self.size < self.limit {
            return None;
        }
        self.size = 0;
        Some(std::mem::take(&mut self.rows))
    }
}

fn sqlite_cell(value: ValueRef) -> Cell {
    match value {
        ValueRef::Null => Cell::Null,
        ValueRef::Integer(v) => Cell::Int(v),
        ValueRef::Real(v) => Cell::Float(v),
        ValueRef::Text(v) => text_cell(v.to_vec()),
        ValueRef::Blob(v) => Cell::Bytes(v.to_vec()),
    }
}

fn text_cell(bytes: Vec<u8>) -> Cell {
    String::from_utf8(bytes).map_or_else(|e| Cell::Bytes(e.into_bytes()), Cell::Text)
}

async fn read_pg(
    client: &PgClient,
    query: &str,
    batches: mpsc::Sender<Rows>,
    limit: usize,
    control: &Control,
) -> Result<(), String> {
    let error = |e: tokio_postgres::Error| control.pg_error(&e);
    let types: Vec<Type> = client
        .prepare(query)
        .await
        .map_err(error)?
        .columns()
        .iter()
        .map(|c| c.type_().clone())
        .collect();
    // Declared by the extended protocol, which only takes a single statement.
    client
        .execute(
            &format!("DECLARE brrr_rows NO SCROLL CURSOR FOR {query}"),
            &[],
        )
        .await
        .map_err(error)?;
    let mut batch = Batch::new(limit);
    loop {
        let stream = client
            .simple_query_raw(&format!("FETCH {BATCH_ROWS} FROM brrr_rows"))
            .await
            .map_err(error)?;
        let mut stream = std::pin::pin!(stream);
        let mut found = false;
        while let Some(message) = stream.try_next().await.map_err(error)? {
            let SimpleQueryMessage::Row(row) = message else {
                continue;
            };
            found = true;
            let cells = types
                .iter()
                .enumerate()
                .map(|(i, ty)| row.get(i).map_or(Cell::Null, |v| pg_cell(ty, v)))
                .collect();
            if let Some(full) = batch.push(cells) {
                if batches.send(full).await.is_err() {
                    return Ok(());
                }
            }
        }
        if !found {
            let _ = batches.send(batch.rows).await;
            return Ok(());
        }
    }
}

fn pg_cell(ty: &Type, value: &str) -> Cell {
    let text = || Cell::Text(value.to_string());
    match *ty {
        Type::BOOL => Cell::Bool(value == "t"),
        Type::INT2 | Type::INT4 | Type::INT8 => value.parse().map_or_else(|_| text(), Cell::Int),
        // PostgreSQL writes up to 17 digits, which don't mean that SQLite would round it. The names of
        // other values, such as NaN, stay text, because SQLite would make NULL of them.
        Type::FLOAT8 => match value.parse::<f64>() {
            Ok(v) if v.is_finite() => Cell::Float(v),
            _ => text(),
        },
        Type::BYTEA => unhex(value).map_or_else(text, Cell::Bytes),
        // Both sessions use UTC, and only PostgreSQL writes the offset.
        Type::TIMESTAMPTZ => Cell::Text(value.strip_suffix("+00").unwrap_or(value).to_string()),
        _ => text(),
    }
}

#[derive(Clone, Copy)]
enum MysqlKind {
    Text,
    Binary,
    Bit,
    Date,
}

async fn read_mysql(
    conn: &mut MysqlConn,
    query: &str,
    batches: mpsc::Sender<Rows>,
    limit: usize,
    control: &Control,
) -> Result<(), String> {
    use ColumnType::*;
    const BINARY: u16 = 63;
    // A prepared statement returns numbers as numbers. As text, FLOAT would lose digits.
    let mut result = conn
        .exec_iter(query, ())
        .await
        .map_err(|e| control.mysql_error(&e))?;
    let kinds: Vec<MysqlKind> = result
        .columns_ref()
        .iter()
        .map(|c| {
            let named = c
                .flags()
                .intersects(ColumnFlags::ENUM_FLAG | ColumnFlags::SET_FLAG);
            match c.column_type() {
                MYSQL_TYPE_BIT => MysqlKind::Bit,
                MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => MysqlKind::Date,
                MYSQL_TYPE_STRING
                | MYSQL_TYPE_VAR_STRING
                | MYSQL_TYPE_VARCHAR
                | MYSQL_TYPE_BLOB
                | MYSQL_TYPE_TINY_BLOB
                | MYSQL_TYPE_MEDIUM_BLOB
                | MYSQL_TYPE_LONG_BLOB
                | MYSQL_TYPE_GEOMETRY
                | MYSQL_TYPE_VECTOR
                    if c.character_set() == BINARY && !named =>
                {
                    MysqlKind::Binary
                }
                _ => MysqlKind::Text,
            }
        })
        .collect();
    let mut batch = Batch::new(limit);
    while let Some(row) = result.next().await.map_err(|e| control.mysql_error(&e))? {
        let values = row.unwrap().into_iter().zip(&kinds);
        let Some(full) = batch.push(values.map(|(v, k)| mysql_cell(v, *k)).collect()) else {
            continue;
        };
        if batches.send(full).await.is_err() {
            // What is left would have to be read before anything else can run.
            control.cut().await;
            while let Ok(Some(_)) = result.next().await {}
            return Ok(());
        }
    }
    let _ = batches.send(batch.rows).await;
    Ok(())
}

fn mysql_cell(value: MysqlValue, kind: MysqlKind) -> Cell {
    let fraction = |us: u32| match us {
        0 => String::new(),
        us => format!(".{us:06}"),
    };
    match value {
        MysqlValue::NULL => Cell::Null,
        MysqlValue::Int(v) => Cell::Int(v),
        MysqlValue::UInt(v) => Cell::UInt(v),
        // As text it stays 0.1, where a wider number would turn into 0.10000000149.
        MysqlValue::Float(v) => Cell::Text(v.to_string()),
        MysqlValue::Double(v) => Cell::Float(v),
        MysqlValue::Bytes(v) => match kind {
            MysqlKind::Bit => Cell::UInt(v.iter().fold(0, |sum, byte| sum << 8 | u64::from(*byte))),
            MysqlKind::Binary => Cell::Bytes(v),
            _ => text_cell(v),
        },
        MysqlValue::Date(y, m, d, ..) if matches!(kind, MysqlKind::Date) => {
            Cell::Text(format!("{y:04}-{m:02}-{d:02}"))
        }
        MysqlValue::Date(y, m, d, h, min, s, us) => Cell::Text(format!(
            "{y:04}-{m:02}-{d:02} {h:02}:{min:02}:{s:02}{}",
            fraction(us)
        )),
        MysqlValue::Time(negative, d, h, min, s, us) => Cell::Text(format!(
            "{}{:02}:{min:02}:{s:02}{}",
            if negative { "-" } else { "" },
            d * 24 + u32::from(h),
            fraction(us)
        )),
    }
}

/// These undo everything the transaction did so far, or leave it unclear.
fn mysql_trouble(error: &mysql_async::Error, control: &Control) -> Trouble {
    const LOCK_TIMEOUT: u16 = 1205;
    const DEADLOCK: u16 = 1213;
    let message = control.mysql_error(error);
    match error {
        mysql_async::Error::Server(e) if matches!(e.code, LOCK_TIMEOUT | DEADLOCK) => {
            Table(message)
        }
        mysql_async::Error::Server(_) => Row(message),
        _ => Transfer(message),
    }
}

impl Target {
    async fn open(conn: &Connection, place: &Place, control: &Control) -> Result<Self, String> {
        if let Some(client) = open_pg(conn, place, control).await? {
            return Ok(Self::Postgres(client));
        }
        if let Some(mut conn) = open_mysql(conn, place, control).await? {
            let packet: Option<usize> = conn
                .query_first("SELECT @@max_allowed_packet")
                .await
                .map_err(|e| e.to_string())?;
            let packet = packet.unwrap_or(BATCH_BYTES);
            return Ok(Self::Mysql {
                conn: Box::new(conn),
                packet,
            });
        }
        match conn {
            Connection::Mongo { client, .. } => Ok(Self::Mongo(client.database(&place.database))),
            Connection::Sqlite { path } => {
                let path = path.clone();
                let conn = blocking(move || {
                    let conn = sqlite::open(&path, false)?;
                    // Keys are checked at the end, because tables can refer to each other.
                    conn.pragma_update(None, "foreign_keys", false)
                        .map_err(sqlite_error)?;
                    Ok(conn)
                })
                .await?;
                arm_sqlite(&conn, control);
                Ok(Self::Sqlite(Arc::new(Mutex::new(conn))))
            }
            Connection::Csv(_) => Err("CSV files are read-only".to_string()),
            _ => Err("unsupported database driver".to_string()),
        }
    }

    fn create(file: &SqlFile, schema: &str) -> Result<Self, String> {
        let header = match file.driver.as_str() {
            "postgres" => format!("{};", pg_setup(schema)),
            "mysql" => format!("SET NAMES utf8mb4;\nSET time_zone = '+00:00';\n{MYSQL_MODE};"),
            "sqlite" => "PRAGMA foreign_keys = OFF;\nBEGIN;".to_string(),
            _ => return Err("choose which SQL to write".to_string()),
        };
        // The file only gets its name once it's complete.
        let folder = file.path.parent().ok_or("choose where to save the file")?;
        let mut out = BufWriter::new(
            NamedTempFile::new_in(folder)
                .map_err(|e| format!("Brrr can’t write a file in {}: {e}", folder.display()))?,
        );
        writeln!(out, "-- Written by Brrr\n{header}\n").map_err(|e| e.to_string())?;
        Ok(Self::File {
            file: Box::new(out),
            path: file.path.clone(),
            driver: file.driver.clone(),
            mark: 0,
        })
    }

    fn driver(&self) -> &str {
        match self {
            Self::Postgres(_) => "postgres",
            Self::Mysql { .. } => "mysql",
            Self::Sqlite(_) => "sqlite",
            Self::Mongo(_) => "mongo",
            Self::File { driver, .. } => driver,
        }
    }

    async fn identity(&mut self) -> Result<String, String> {
        match self {
            Self::Postgres(client) => pg_identity(client).await,
            Self::Mysql { conn, .. } => mysql_identity(conn).await,
            Self::Sqlite(conn) => sqlite_identity(conn),
            Self::Mongo(db) => mongo_identity(db).await,
            Self::File { .. } => Ok(String::new()),
        }
    }

    /// Escaping can double the size of a value, and a batch has to fit in one MySQL packet.
    fn limit(&self) -> usize {
        match self {
            Self::Mysql { packet, .. } => BATCH_BYTES.min(packet / 3),
            _ => BATCH_BYTES,
        }
    }

    async fn run(&mut self, text: &str, stored: bool, control: &Control) -> Result<(), String> {
        match self {
            Self::Postgres(client) => client
                .batch_execute(text)
                .await
                .map_err(|e| control.pg_error(&e)),
            Self::Mysql { conn, .. } => {
                if stored {
                    conn.query_drop("SET SESSION sql_mode = @@GLOBAL.sql_mode")
                        .await
                        .map_err(|e| control.mysql_error(&e))?;
                }
                let result = conn
                    .query_drop(text)
                    .await
                    .map_err(|e| control.mysql_error(&e));
                if stored {
                    conn.query_drop(MYSQL_MODE)
                        .await
                        .map_err(|e| control.mysql_error(&e))?;
                }
                result
            }
            Self::Sqlite(conn) => {
                let (conn, text, control) = (conn.clone(), text.to_string(), control.clone());
                blocking(move || {
                    let conn = conn.lock().unwrap();
                    let result = conn
                        .execute_batch(&text)
                        .map_err(|e| control.sqlite_error(&e));
                    if result.is_err() && !conn.is_autocommit() {
                        let _ = conn.execute_batch("ROLLBACK");
                    }
                    result
                })
                .await
            }
            Self::Mongo(db) => {
                let reply = db
                    .run_command(parse_extjson_doc(text)?)
                    .await
                    .map_err(|e| e.to_string())?;
                match reply.get_document("writeConcernError") {
                    Ok(error) => Err(error.get_str("errmsg").unwrap_or("not saved").to_string()),
                    Err(_) => Ok(()),
                }
            }
            Self::File { file, driver, .. } => {
                let text = text.trim_end();
                // The body of a trigger has semicolons of its own.
                let written = if stored && driver == "mysql" {
                    writeln!(file, "DELIMITER ;;\n{text}\n;;\nDELIMITER ;\n")
                } else {
                    writeln!(file, "{text}\n")
                };
                written.map_err(|e| e.to_string())
            }
        }
    }

    /// Makes sure that a failed batch leaves nothing behind.
    async fn prepare(&mut self, table: &Table<'_>, control: &Control) -> Result<(), String> {
        let Self::Mysql { conn, .. } = self else {
            return Ok(());
        };
        let safe: Option<String> = conn
            .exec_first(
                "SELECT e.TRANSACTIONS FROM information_schema.TABLES t JOIN information_schema.ENGINES e ON e.ENGINE = t.ENGINE WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME = ?",
                (table.to,),
            )
            .await
            .map_err(|e| control.mysql_error(&e))?;
        if safe.as_deref() == Some("NO") {
            return Err(
                "The target table can’t undo a failed batch. Change its engine to InnoDB first."
                    .into(),
            );
        }
        Ok(())
    }

    async fn begin(&mut self, control: &Control) -> Result<(), String> {
        match self {
            Self::File { file, mark, .. } => {
                *mark = file.stream_position().map_err(|e| e.to_string())?;
                Ok(())
            }
            _ => self.run("BEGIN", false, control).await,
        }
    }

    async fn end(&mut self, keep: bool, control: &Control) -> Result<(), String> {
        match self {
            Self::File { file, mark, .. } if !keep => {
                // Seeking also writes what is still in memory, so nothing of it can follow later.
                file.seek(SeekFrom::Start(*mark))
                    .and_then(|at| file.get_ref().as_file().set_len(at))
                    .map_err(|e| e.to_string())
            }
            Self::File { .. } => Ok(()),
            _ => {
                self.run(if keep { "COMMIT" } else { "ROLLBACK" }, false, control)
                    .await
            }
        }
    }

    /// Adds these rows, or none of them.
    async fn write(
        &mut self,
        table: &Table<'_>,
        rows: &[Vec<Cell>],
        control: &Control,
    ) -> Result<(), Trouble> {
        match self {
            Self::Postgres(client) => {
                let trouble = |e: tokio_postgres::Error| match e.as_db_error() {
                    Some(_) => Row(control.pg_error(&e)),
                    None => Transfer(pg_message(&e)),
                };
                let mut data = Vec::new();
                for row in rows {
                    for (i, cell) in row.iter().enumerate() {
                        if i > 0 {
                            data.push(b'\t');
                        }
                        copy_text(cell, &mut data);
                    }
                    data.push(b'\n');
                }
                client
                    .batch_execute("SAVEPOINT brrr_batch")
                    .await
                    .map_err(trouble)?;
                let query = format!("COPY {} ({}) FROM STDIN", table.name, table.columns);
                let copied = async {
                    let sink = client.copy_in(&query).await?;
                    let mut sink = std::pin::pin!(sink);
                    sink.send(bytes::Bytes::from(data)).await?;
                    sink.finish().await
                }
                .await;
                match copied {
                    Ok(_) => client
                        .batch_execute("RELEASE brrr_batch")
                        .await
                        .map_err(trouble),
                    Err(e) => {
                        let found = trouble(e);
                        client
                            .batch_execute("ROLLBACK TO brrr_batch")
                            .await
                            .map_err(|e| Transfer(pg_message(&e)))?;
                        Err(found)
                    }
                }
            }
            Self::Mysql { conn, packet } => {
                let query = insert("mysql", table, rows)?;
                // The server closes the connection when it gets more than this.
                if query.len() + 1 >= *packet {
                    return Err(Large(format!(
                        "A row takes more than the {packet} bytes the target accepts at once. Raise max_allowed_packet there first."
                    )));
                }
                conn.query_drop(query)
                    .await
                    .map_err(|e| mysql_trouble(&e, control))?;
                Ok(())
            }
            Self::Sqlite(conn) => {
                let marks = vec!["?"; table.kinds.len()].join(", ");
                let query = format!(
                    "INSERT INTO {} ({}) VALUES ({marks})",
                    table.name, table.columns
                );
                let (conn, rows, control) = (conn.clone(), rows.to_vec(), control.clone());
                blocking(move || {
                    let conn = conn.lock().unwrap();
                    let error = |e: rusqlite::Error| control.sqlite_error(&e);
                    conn.execute_batch("SAVEPOINT brrr_batch").map_err(error)?;
                    let added = (|| {
                        let mut statement = conn.prepare(&query)?;
                        for row in rows {
                            statement.execute(params_from_iter(row.into_iter().map(parameter)))?;
                        }
                        Ok(())
                    })();
                    if added.is_err() && !conn.is_autocommit() {
                        conn.execute_batch("ROLLBACK TO brrr_batch")
                            .map_err(error)?;
                    }
                    if !conn.is_autocommit() {
                        conn.execute_batch("RELEASE brrr_batch").map_err(error)?;
                    }
                    added.map_err(error)
                })
                .await
                .map_err(Row)
            }
            Self::File { file, driver, .. } => {
                let mut query = insert(driver, table, rows)?;
                query.extend_from_slice(b";\n\n");
                file.write_all(&query).map_err(|e| Transfer(e.to_string()))
            }
            Self::Mongo(_) => Err(Table("select a SQL database first".into())),
        }
    }

    /// Checks what couldn't be checked before, and puts a file in its place.
    async fn finish(self, tables: &[String]) -> Result<Vec<String>, String> {
        match self {
            Self::Sqlite(conn) => {
                let tables = tables.to_vec();
                blocking(move || {
                    let conn = conn.lock().unwrap();
                    let mut broken = Vec::new();
                    for table in tables {
                        let count: i64 = conn
                            .query_row(
                                "SELECT count(*) FROM pragma_foreign_key_check(?1)",
                                [&table],
                                |r| r.get(0),
                            )
                            .map_err(sqlite_error)?;
                        if count > 0 {
                            broken.push(format!(
                                "{count} rows in {table} refer to a row that isn’t there."
                            ));
                        }
                    }
                    Ok(broken)
                })
                .await
            }
            Self::File {
                mut file,
                path,
                driver,
                ..
            } => {
                if driver == "sqlite" {
                    writeln!(file, "COMMIT;").map_err(|e| e.to_string())?;
                }
                let file = file.into_inner().map_err(|e| e.to_string())?;
                file.as_file().sync_all().map_err(|e| e.to_string())?;
                file.persist(&path).map_err(|e| e.to_string())?;
                Ok(Vec::new())
            }
            _ => Ok(Vec::new()),
        }
    }
}

fn parameter(cell: Cell) -> SqlValue {
    match cell {
        Cell::Null => SqlValue::Null,
        Cell::Bool(v) => SqlValue::Integer(v.into()),
        Cell::Int(v) => SqlValue::Integer(v),
        // `fit` turned every one that is too large away.
        Cell::UInt(v) => SqlValue::Integer(v as i64),
        Cell::Float(v) => SqlValue::Real(v),
        Cell::Text(v) => SqlValue::Text(v),
        Cell::Bytes(v) => SqlValue::Blob(v),
    }
}

fn insert(driver: &str, table: &Table, rows: &[Vec<Cell>]) -> Result<Vec<u8>, Trouble> {
    let mut out = format!("INSERT INTO {} ({}) VALUES ", table.name, table.columns).into_bytes();
    for (i, row) in rows.iter().enumerate() {
        out.extend_from_slice(if i > 0 { b",\n(" } else { b"\n(" });
        for (j, cell) in row.iter().enumerate() {
            if j > 0 {
                out.extend_from_slice(b", ");
            }
            literal(driver, cell, &mut out)
                .map_err(|e| Row(format!("{}: {e}.", table.pairs[j].to)))?;
        }
        out.push(b')');
    }
    Ok(out)
}

/// Counts what happened to the rows of one table, and says so now and then.
struct Tally<'a> {
    step: usize,
    rows: u64,
    refused: u64,
    in_a_row: usize,
    undated: u64,
    told: Instant,
    report: &'a (dyn Fn(Progress) + Send + Sync),
}

impl Tally<'_> {
    fn say(&self, state: &'static str, message: String) {
        (self.report)(Progress {
            run: String::new(),
            step: self.step,
            state,
            rows: self.rows,
            refused: self.refused,
            message,
        });
    }

    fn add(&mut self, rows: usize) {
        self.rows += rows as u64;
        self.in_a_row = 0;
        if self.told.elapsed() > Duration::from_millis(150) {
            self.told = Instant::now();
            self.say("running", String::new());
        }
    }

    fn refuse(&mut self, reason: String) -> Result<(), Trouble> {
        self.refused += 1;
        self.in_a_row += 1;
        if self.refused <= REFUSED_SHOWN as u64 {
            self.say("note", format!("A row was left out. {reason}"));
        }
        if self.in_a_row >= REFUSED_LIMIT {
            return Err(Table(format!(
                "The target refused {REFUSED_LIMIT} rows in a row. The last time: {reason}"
            )));
        }
        Ok(())
    }
}

struct Job<'a> {
    source: Source,
    target: Target,
    order: &'a Transfer,
    reading: &'a Control,
    writing: &'a Control,
    report: &'a (dyn Fn(Progress) + Send + Sync),
}

/// Waits for a batch, but not forever. After a timeout the connection can't be trusted anymore.
async fn in_time<T>(
    work: impl std::future::Future<Output = Result<T, Trouble>>,
    control: &Control,
) -> Result<T, Trouble> {
    let mut work = std::pin::pin!(work);
    if let Ok(result) = tokio::time::timeout(BATCH_TIME, &mut work).await {
        return result;
    }
    control.cut().await;
    let _ = tokio::time::timeout(Duration::from_secs(5), work).await;
    Err(Transfer("One batch took longer than 30 seconds.".into()))
}

impl Job<'_> {
    async fn run(mut self) -> Result<(), String> {
        let mut failed: Vec<bool> = Vec::with_capacity(self.order.steps.len());
        let mut copied = Vec::new();
        for (index, step) in self.order.steps.iter().enumerate() {
            self.writing.check()?;
            let mut tally = Tally {
                step: index,
                rows: 0,
                refused: 0,
                in_a_row: 0,
                undated: 0,
                told: Instant::now(),
                report: self.report,
            };
            if step
                .needs
                .iter()
                .any(|i| failed.get(*i).copied().unwrap_or(true))
            {
                tally.say("skipped", String::new());
                failed.push(true);
                continue;
            }
            tally.say("running", String::new());
            let result = match &step.work {
                Work::Run { text, stored } => self
                    .target
                    .run(text, *stored, self.writing)
                    .await
                    .map_err(Table),
                Work::Copy {
                    from,
                    to,
                    columns,
                    filter,
                } => {
                    copied.push(to.clone());
                    self.copy(from, to, columns, filter, &mut tally).await
                }
            };
            // A stop looks like a mistake to whatever was running.
            self.writing.check()?;
            failed.push(result.is_err());
            match result {
                Ok(()) => tally.say("done", String::new()),
                Err(trouble) => {
                    let last = matches!(trouble, Transfer(_)) || !self.order.lenient;
                    let text = trouble.text();
                    tally.say("failed", text.clone());
                    if last {
                        return Err(text);
                    }
                }
            }
        }
        let notes = self.target.finish(&copied).await?;
        for message in notes {
            (self.report)(Progress {
                step: self.order.steps.len(),
                state: "note",
                message,
                ..Default::default()
            });
        }
        Ok(())
    }

    async fn copy(
        &mut self,
        from: &str,
        to: &str,
        pairs: &[Pair],
        filter: &str,
        tally: &mut Tally<'_>,
    ) -> Result<(), Trouble> {
        if let (Source::Mongo(source), Target::Mongo(target)) = (&self.source, &self.target) {
            let ordered = !self.order.lenient;
            return copy_documents(
                source,
                target,
                from,
                to,
                filter,
                ordered,
                self.writing,
                tally,
            )
            .await;
        }
        let (source, driver) = (self.source.driver(), self.target.driver().to_string());
        let list = |driver: &str, names: Vec<&String>| {
            let quoted: Vec<_> = names.iter().map(|n| identifier(driver, n)).collect();
            quoted.join(", ")
        };
        let name = |driver: &str, place: &Place, name: &str| {
            let schema = match driver {
                "mysql" => &place.database,
                "sqlite" => "main",
                _ => &place.schema,
            };
            let name = identifier(driver, name);
            if schema.is_empty() {
                return name;
            }
            format!("{}.{name}", identifier(driver, schema))
        };
        let mut query = format!(
            "SELECT {} FROM {}",
            list(source, pairs.iter().map(|p| &p.from).collect()),
            name(source, &self.order.source, from)
        );
        if !filter.trim().is_empty() {
            // The line break ends a comment that the filter may close with.
            query.push_str(&format!(" WHERE (\n{filter}\n)"));
        }
        let table = Table {
            to,
            name: name(&driver, &self.order.target, to),
            columns: list(&driver, pairs.iter().map(|p| &p.to).collect()),
            kinds: pairs.iter().map(|p| kind(&driver, &p.kind)).collect(),
            pairs,
        };
        let (target, whole, control) = (&mut self.target, self.order.whole, self.writing);
        target.prepare(&table, control).await.map_err(Table)?;
        if whole {
            target.begin(control).await.map_err(Table)?;
        }
        let (sender, mut batches) = mpsc::channel(1);
        let reading = self
            .source
            .read(&query, sender, target.limit(), self.reading);
        let writing = async {
            let result = loop {
                let Ok(next) = tokio::time::timeout(BATCH_TIME, batches.recv()).await else {
                    self.reading.cut().await;
                    break Err(Table(
                        "The source took longer than 30 seconds to send the next rows.".into(),
                    ));
                };
                let Some(rows) = next else { break Ok(()) };
                if let Err(e) = write_batch(target, &table, rows, self.order, control, tally).await
                {
                    break Err(e);
                }
            };
            drop(batches);
            result
        };
        let (read, written) = tokio::join!(reading, writing);
        let mut result = written.and(read.map_err(Table));
        if whole {
            let ended = target.end(result.is_ok(), control).await.map_err(Table);
            if result.is_ok() {
                result = ended;
            }
            if result.is_err() {
                tally.rows = 0;
            }
        }
        if tally.undated > 0 {
            tally.say(
                "note",
                format!("{} dates of 0000-00-00 became NULL.", tally.undated),
            );
        }
        result
    }
}

/// Adds a batch. When the target refuses it, halves it until only the bad rows are left out.
async fn write_batch(
    target: &mut Target,
    table: &Table<'_>,
    rows: Rows,
    order: &Transfer,
    control: &Control,
    tally: &mut Tally<'_>,
) -> Result<(), Trouble> {
    let mut fitted = Vec::with_capacity(rows.len());
    for row in rows {
        let mut undated = 0;
        let cells = row.into_iter().enumerate().map(|(i, cell)| {
            let (cell, zero) = fit(target.driver(), table.kinds[i], cell)
                .map_err(|e| format!("{}: {e}.", table.pairs[i].to))?;
            undated += u64::from(zero);
            Ok(cell)
        });
        match cells.collect::<Result<Vec<_>, String>>() {
            Ok(cells) => fitted.push(cells),
            Err(e) if order.lenient => tally.refuse(e)?,
            Err(e) => return Err(Row(e)),
        }
        tally.undated += undated;
    }
    let mut parts = vec![fitted.as_slice()];
    while let Some(part) = parts.pop() {
        if part.is_empty() {
            continue;
        }
        control.check().map_err(Transfer)?;
        if !order.whole {
            target.begin(control).await.map_err(Table)?;
        }
        let mut result = in_time(target.write(table, part, control), control).await;
        if !order.whole {
            let ended = target.end(result.is_ok(), control).await.map_err(Table);
            result = result.and(ended);
        }
        match result {
            Ok(()) => tally.add(part.len()),
            Err(trouble)
                if part.len() > 1
                    && (matches!(trouble, Large(_))
                        || order.lenient && matches!(trouble, Row(_))) =>
            {
                control.check().map_err(Transfer)?;
                let (first, second) = part.split_at(part.len() / 2);
                parts.push(second);
                parts.push(first);
            }
            Err(Row(e) | Large(e)) if order.lenient => {
                control.check().map_err(Transfer)?;
                tally.refuse(e)?;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn copy_documents(
    source: &MongoDatabase,
    target: &MongoDatabase,
    from: &str,
    to: &str,
    filter: &str,
    ordered: bool,
    control: &Control,
    tally: &mut Tally<'_>,
) -> Result<(), Trouble> {
    let filter: Document = match filter.trim() {
        "" => doc! {},
        filter => parse_extjson_doc(filter).map_err(Table)?,
    };
    let failed = |e: mongodb::error::Error| Table(e.to_string());
    let mut cursor = in_time(
        async {
            let collection = source.collection::<RawDocumentBuf>(from);
            collection.find(filter).await.map_err(failed)
        },
        control,
    )
    .await?;
    // Raw documents keep every type and the order of fields.
    let collection = target.collection::<RawDocumentBuf>(to);
    loop {
        control.check().map_err(Transfer)?;
        let mut documents = Vec::new();
        let mut size = 0;
        while documents.len() < BATCH_ROWS && size < BATCH_BYTES {
            let next = in_time(async { cursor.try_next().await.map_err(failed) }, control).await?;
            let Some(document) = next else { break };
            size += document.as_bytes().len();
            documents.push(document);
        }
        if documents.is_empty() {
            return Ok(());
        }
        let added = in_time(
            async { Ok(collection.insert_many(&documents).ordered(ordered).await) },
            control,
        )
        .await?;
        let Err(error) = added else {
            tally.add(documents.len());
            continue;
        };
        let ErrorKind::InsertMany(many) = error.kind.as_ref() else {
            return Err(failed(error));
        };
        let refused = many.write_errors.as_deref().unwrap_or_default();
        if ordered || refused.is_empty() {
            tally.rows += refused.first().map_or(0, |e| e.index) as u64;
            let reason = refused.first().map(|e| e.message.clone());
            return Err(Table(reason.unwrap_or_else(|| error.to_string())));
        }
        tally.add(documents.len() - refused.len());
        for error in refused {
            tally.refuse(error.message.clone())?;
        }
    }
}

/// Returns false when it was stopped before the end.
pub async fn perform(
    source: &Connection,
    target: Option<&Connection>,
    order: &Transfer,
    cancelled: &Notify,
    report: &(dyn Fn(Progress) + Send + Sync),
) -> Result<bool, String> {
    let (reading, writing) = (Control::default(), Control::default());
    let named = |progress: Progress| {
        report(Progress {
            run: order.run.clone(),
            ..progress
        });
    };
    let work = async {
        let mut source = Source::open(source, &order.source, &reading).await?;
        let mut target = match (&order.file, target) {
            (Some(file), _) => Target::create(file, &order.target.schema)?,
            (None, Some(target)) => Target::open(target, &order.target, &writing).await?,
            _ => return Err("choose where to copy to".to_string()),
        };
        if (source.driver() == "mongo") != (target.driver() == "mongo") {
            return Err("MongoDB can only be copied to MongoDB.".to_string());
        }
        // Two connections can lead to one database, where dropping a target would drop its source.
        if source.driver() == target.driver()
            && order.source.schema == order.target.schema
            && source.identity().await? == target.identity().await?
        {
            return Err(
                "The source and the target are the same database. Choose another one.".to_string(),
            );
        }
        let job = Job {
            source,
            target,
            order,
            reading: &reading,
            writing: &writing,
            report: &named,
        };
        job.run().await
    };
    let mut work = std::pin::pin!(work);
    tokio::select! {
        result = &mut work => return result.map(|()| true),
        _ = cancelled.notified() => {}
    }
    writing.request();
    for _ in 0..3 {
        for control in [&reading, &writing] {
            control.cut().await;
        }
        if let Ok(result) = tokio::time::timeout(Duration::from_secs(3), &mut work).await {
            return match result {
                Ok(()) => Ok(true),
                Err(_) => Ok(false),
            };
        }
    }
    Err(UNFINISHED_STOP.to_string())
}

#[cfg(test)]
mod tests {
    use crate::{Server, Transfer};
    use rusqlite::Connection;
    use serde_json::{json, Value};
    use std::path::Path;
    use std::sync::Mutex;

    async fn connect(server: &Server, id: &str, path: &Path) {
        let connect = json!({"action": "connect", "driver": "sqlite", "connection": id, "settings": {"file": path}});
        server
            .handle(serde_json::from_value(connect).unwrap())
            .await
            .unwrap();
    }

    fn count(path: &Path, table: &str) -> i64 {
        let query = format!("SELECT count(*) FROM {table}");
        Connection::open(path)
            .unwrap()
            .query_row(&query, [], |r| r.get(0))
            .unwrap()
    }

    /// Two databases, and what a transfer between them reported.
    async fn transfer(order: Value) -> (tempfile::TempDir, Result<bool, String>, Vec<Value>) {
        let dir = tempfile::tempdir().unwrap();
        let (from, to) = (dir.path().join("from.db"), dir.path().join("to.db"));
        Connection::open(&from)
            .unwrap()
            .execute_batch(
                "CREATE TABLE t (id INTEGER PRIMARY KEY, parent INT, v);
                 WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
                 INSERT INTO t SELECT i, 1, CASE i % 3 WHEN 0 THEN x'00ff' WHEN 1 THEN 'it''s ' || i END FROM n;",
            )
            .unwrap();
        Connection::open(&to)
            .unwrap()
            .execute_batch(
                "CREATE TABLE used (id INTEGER PRIMARY KEY, v); INSERT INTO used VALUES (700, 'mine'), (701, 'mine');",
            )
            .unwrap();
        let server = Server::new();
        connect(&server, "from", &from).await;
        connect(&server, "to", &to).await;
        let mut whole = json!({
            "run": "r",
            "source": {"connection": "from", "database": "main", "schema": "main"},
            "target": {"connection": "to", "database": "main", "schema": "main"},
        });
        for (key, value) in order.as_object().unwrap() {
            whole[key] = value.clone();
        }
        if order.get("file").is_some() {
            whole["file"]["path"] = json!(dir.path().join("out.sql"));
        }
        let order: Transfer = serde_json::from_value(whole).unwrap();
        let said = Mutex::new(Vec::new());
        let result = server
            .transfer(order, |p| said.lock().unwrap().push(json!(p)))
            .await;
        (dir, result, said.into_inner().unwrap())
    }

    fn copy(to: &str) -> Value {
        json!({"kind": "copy", "from": "t", "to": to, "columns": [
            {"from": "id", "to": "id", "type": "integer"}, {"from": "v", "to": "v", "type": ""}]})
    }

    #[tokio::test]
    async fn copies_every_row_and_type() {
        let create = json!({"kind": "run", "text": "CREATE TABLE t (id INTEGER PRIMARY KEY, v);"});
        let mut rows = copy("t");
        rows["needs"] = json!([0]);
        let (dir, result, said) = transfer(json!({"steps": [create, rows]})).await;
        assert_eq!(result, Ok(true));
        assert_eq!(said.last().unwrap()["rows"], 2500);
        let conn = Connection::open(dir.path().join("to.db")).unwrap();
        conn.execute("ATTACH ? AS old", [dir.path().join("from.db").to_str()])
            .unwrap();
        let same: i64 = conn
            .query_row(
                "SELECT count(*) FROM t JOIN old.t o USING (id) WHERE t.v IS o.v AND typeof(t.v) = typeof(o.v)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(same, 2500);
    }

    #[tokio::test]
    async fn a_failed_table_keeps_what_was_there() {
        let (dir, result, _) = transfer(json!({"steps": [copy("used")], "whole": true})).await;
        assert!(result.unwrap_err().contains("UNIQUE"));
        assert_eq!(count(&dir.path().join("to.db"), "used"), 2);
    }

    #[tokio::test]
    async fn leaves_out_only_the_rows_that_fail() {
        for whole in [true, false] {
            let order = json!({"steps": [copy("used")], "whole": whole, "lenient": true});
            let (dir, result, said) = transfer(order).await;
            assert_eq!(result, Ok(true));
            assert_eq!(count(&dir.path().join("to.db"), "used"), 2500);
            let last = said.last().unwrap();
            assert_eq!((&last["rows"], &last["refused"]), (&json!(2498), &json!(2)));
        }
    }

    #[tokio::test]
    async fn skips_what_depends_on_a_failed_step() {
        // Without this, rows would be added to a table that should have been replaced.
        let steps = json!([
            {"kind": "run", "text": "DROP TABLE missing"},
            {"kind": "run", "text": "CREATE TABLE used (id)", "needs": [0]},
            copy("used"),
        ]);
        let mut steps = steps;
        steps[2]["needs"] = json!([1]);
        let (dir, result, said) = transfer(json!({"steps": steps, "lenient": true})).await;
        assert_eq!(result, Ok(true));
        assert_eq!(said.last().unwrap()["state"], "skipped");
        assert_eq!(count(&dir.path().join("to.db"), "used"), 2);
    }

    #[tokio::test]
    async fn refuses_to_copy_a_database_onto_itself() {
        let place = json!({"connection": "from", "database": "main", "schema": "main"});
        let drop = json!({"kind": "run", "text": "DROP TABLE t"});
        let (dir, result, _) = transfer(json!({"target": place, "steps": [drop]})).await;
        assert!(result.unwrap_err().contains("same database"));
        assert_eq!(count(&dir.path().join("from.db"), "t"), 2500);
    }

    #[tokio::test]
    async fn writes_a_file_that_runs() {
        let create = json!({"kind": "run", "text": "CREATE TABLE t (id INTEGER PRIMARY KEY, v);"});
        let order = json!({"file": {"driver": "sqlite"}, "steps": [create, copy("t")]});
        let (dir, result, _) = transfer(order).await;
        assert_eq!(result, Ok(true));
        let sql = std::fs::read_to_string(dir.path().join("out.sql")).unwrap();
        let fresh = Connection::open_in_memory().unwrap();
        fresh.execute_batch(&sql).unwrap();
        let rows: i64 = fresh
            .query_row("SELECT count(*) FROM t WHERE v IS NOT NULL", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(rows, 1667);
        // A table that fails leaves none of its rows in the file, and what follows is still there.
        let after = json!({"kind": "run", "text": "CREATE TABLE last (id);"});
        for whole in [true, false] {
            let create =
                json!({"kind": "run", "text": "CREATE TABLE t (id INTEGER PRIMARY KEY, v);"});
            let mut broken = copy("t");
            broken["filter"] = json!("id < 2400 OR abs(-9223372036854775808) > id");
            let order = json!({"file": {"driver": "sqlite"}, "lenient": true, "whole": whole, "steps": [create, broken, after]});
            let (dir, result, said) = transfer(order).await;
            assert_eq!(result, Ok(true));
            assert!(said.iter().any(|p| p["state"] == "failed"));
            let sql = std::fs::read_to_string(dir.path().join("out.sql")).unwrap();
            let fresh = Connection::open_in_memory().unwrap();
            fresh.execute_batch(&sql).unwrap();
            let kept: i64 = fresh
                .query_row(
                    "SELECT count(*) FROM t, (SELECT count(*) FROM last)",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(kept, if whole { 0 } else { 2000 });
        }
        // A transfer that fails leaves no half file.
        let order = json!({"file": {"driver": "sqlite"}, "steps": [copy("t"), {"kind": "copy", "from": "nope", "to": "t"}]});
        let (dir, result, _) = transfer(order).await;
        assert!(result.is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
