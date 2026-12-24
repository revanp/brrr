use crate::connection::{connect_pg_tls, pg_message};
use mysql_async::prelude::Queryable;
use mysql_async::{Conn as MysqlConn, Opts};
use rustls::ClientConfig;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_postgres::{CancelToken, NoTls};

/// How to stop a running statement. The connection that runs it is busy, so both engines need a second one.
#[derive(Clone)]
pub enum Stop {
    Postgres {
        token: CancelToken,
        tls: Option<Arc<ClientConfig>>,
    },
    Mysql {
        opts: Opts,
        id: u32,
    },
}

/// Filled in once a statement is about to run, so there is something to stop.
pub type StopSlot = Mutex<Option<Stop>>;

impl Stop {
    pub async fn send(&self) -> Result<(), String> {
        tokio::time::timeout(Duration::from_secs(5), self.request())
            .await
            .map_err(|_| "stopping the query timed out".to_string())?
    }

    async fn request(&self) -> Result<(), String> {
        match self {
            Self::Postgres { token, tls } => match tls {
                Some(tls) => token.cancel_query(connect_pg_tls(tls)).await,
                None => token.cancel_query(NoTls).await,
            }
            .map_err(|e| pg_message(&e)),
            Self::Mysql { opts, id } => {
                // Outside the pool, which may have no connection to spare.
                let mut conn = MysqlConn::new(opts.clone())
                    .await
                    .map_err(|e| e.to_string())?;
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
