use crate::connection::pg_message;
use crate::tls::PgTls;
use mysql_async::prelude::Queryable;
use mysql_async::{Conn as MysqlConn, Opts};
use rusqlite::InterruptHandle;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_postgres::error::SqlState;
use tokio_postgres::{CancelToken, NoTls};

/// Tells MySQL servers behind one address apart. MariaDB has no `@@server_uuid`.
pub const MYSQL_SERVER: &str = "SELECT CONCAT_WS(':', @@server_id, @@hostname, @@port)";
const MYSQL_INTERRUPTED: u16 = 1317;

/// How to stop a running statement. The connection that runs it is busy, so servers need a second one.
#[derive(Clone)]
pub enum Stop {
    Postgres {
        token: CancelToken,
        tls: Option<PgTls>,
    },
    Mysql {
        opts: Opts,
        id: u32,
        /// What `MYSQL_SERVER` returned there, because ids only mean something on their own server.
        server: String,
    },
    Sqlite(Arc<InterruptHandle>),
}

/// What a request and the code that may stop it know about each other.
#[derive(Default, Clone)]
pub struct Control(Arc<State>);

#[derive(Default)]
struct State {
    stop: Mutex<Option<Stop>>,
    requested: AtomicBool,
    interrupted: AtomicBool,
}

impl Control {
    /// Called just before the first statement, so there is something to stop.
    pub fn arm(&self, stop: Stop) {
        *self.0.stop.lock().unwrap() = Some(stop);
    }

    pub fn stop(&self) -> Option<Stop> {
        self.0.stop.lock().unwrap().clone()
    }

    pub fn request(&self) {
        self.0.requested.store(true, Ordering::SeqCst);
    }

    /// Whether the statement ended because it was stopped, not because of a mistake in it.
    pub fn interrupted(&self) -> bool {
        self.0.interrupted.load(Ordering::SeqCst)
    }

    /// Stops between two statements, where the server has nothing to cancel.
    pub fn check(&self) -> Result<(), String> {
        if self.0.requested.load(Ordering::SeqCst) {
            self.0.interrupted.store(true, Ordering::SeqCst);
            return Err("Query stopped.".to_string());
        }
        Ok(())
    }

    /// Cuts a read short once it has enough rows. Without this it is simply read to the end.
    pub async fn cut(&self) -> bool {
        match self.stop() {
            Some(stop) => stop.send().await.is_ok(),
            None => false,
        }
    }

    pub fn pg_error(&self, error: &tokio_postgres::Error) -> String {
        if error.code() == Some(&SqlState::QUERY_CANCELED) {
            self.0.interrupted.store(true, Ordering::SeqCst);
        }
        pg_message(error)
    }

    pub fn sqlite_error(&self, error: &rusqlite::Error) -> String {
        if error.sqlite_error_code() == Some(rusqlite::ErrorCode::OperationInterrupted) {
            self.0.interrupted.store(true, Ordering::SeqCst);
        }
        match error {
            // Its own text repeats the whole query.
            rusqlite::Error::SqlInputError { msg, .. } => msg.clone(),
            other => other.to_string(),
        }
    }

    pub fn mysql_error(&self, error: &mysql_async::Error) -> String {
        if matches!(error, mysql_async::Error::Server(e) if e.code == MYSQL_INTERRUPTED) {
            self.0.interrupted.store(true, Ordering::SeqCst);
        }
        error.to_string()
    }
}

impl Stop {
    pub async fn send(&self) -> Result<(), String> {
        tokio::time::timeout(Duration::from_secs(5), self.request())
            .await
            .map_err(|_| "stopping the query timed out".to_string())?
    }

    async fn request(&self) -> Result<(), String> {
        match self {
            Self::Postgres { token, tls } => match tls {
                Some(tls) => token.cancel_query(tls.clone()).await,
                None => token.cancel_query(NoTls).await,
            }
            .map_err(|e| pg_message(&e)),
            Self::Sqlite(handle) => {
                handle.interrupt();
                Ok(())
            }
            Self::Mysql { opts, id, server } => {
                // Outside the pool, which may have no connection to spare.
                let mut conn = MysqlConn::new(opts.clone())
                    .await
                    .map_err(|e| e.to_string())?;
                let reached: Option<String> = conn
                    .query_first(MYSQL_SERVER)
                    .await
                    .map_err(|e| e.to_string())?;
                if reached.as_ref() != Some(server) {
                    return Err("reached a different server".to_string());
                }
                conn.query_drop(format!("KILL QUERY {id}"))
                    .await
                    .map_err(|e| e.to_string())?;
                conn.disconnect().await.map_err(|e| e.to_string())
            }
        }
    }
}

/// Whether a query can be stopped partway without losing anything but rows.
///
/// Stopping also abandons later statements and, on PostgreSQL, rolls back earlier ones.
/// Function calls can write too, so anything that isn't clearly one plain read says no.
pub fn is_plain_read(query: &str) -> bool {
    let query = query
        .trim_end_matches(|c: char| c.is_whitespace() || c == ';')
        .to_lowercase();
    if query.contains([';', '(']) {
        return false;
    }
    let mut words = query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|word| !word.is_empty());
    matches!(words.next(), Some("select" | "table")) && !words.any(|w| matches!(w, "into" | "for"))
}

#[cfg(test)]
mod tests {
    use super::is_plain_read;

    #[test]
    fn only_single_reads_can_be_cut_short() {
        for query in [
            "SELECT * FROM big",
            "  select a, b from big where a > 3 order by b ;\n",
            "TABLE big;",
        ] {
            assert!(is_plain_read(query), "{query}");
        }
        for query in [
            "",
            "SELECT * FROM big; UPDATE big SET a = 1",
            "UPDATE big SET a = 1; SELECT * FROM big",
            "SELECT archive(id) FROM big",
            "SELECT * INTO copy FROM big",
            "SELECT * FROM big FOR UPDATE",
            "WITH gone AS (DELETE FROM big RETURNING *) SELECT * FROM gone",
            "DELETE FROM big RETURNING *",
        ] {
            assert!(!is_plain_read(query), "{query}");
        }
    }
}
