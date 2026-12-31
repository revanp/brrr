use super::*;
use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use tokio::sync::OwnedSemaphorePermit;

pub(super) struct Session {
    db: Database,
    active: bool,
    stop: Stop,
}

enum Database {
    Pg {
        client: PgClient,
        _permit: OwnedSemaphorePermit,
    },
    Mysql(Box<mysql_async::Conn>),
    Sqlite(Arc<Mutex<rusqlite::Connection>>),
}

impl Server {
    pub(super) fn clear_sessions(&self, profile: &str) {
        self.sessions
            .lock()
            .unwrap()
            .retain(|(id, _, _), _| id != profile);
    }

    pub(super) async fn transaction(
        &self,
        profile: Arc<Connection>,
        req: Request,
        control: &Control,
    ) -> Result<Value, String> {
        let key = (
            req.connection.clone(),
            req.database.clone(),
            req.session.clone(),
        );
        let atomic = req.action == "atomicRun";
        if !atomic && req.session.is_empty() {
            return Err("Missing session ID".into());
        }
        // Only return a connection to the tab after success. Dropping failed or
        // interrupted work closes the session (MySQL resets pooled connections).
        let mut session = if atomic || req.action == "beginRun" {
            if !atomic && self.sessions.lock().unwrap().contains_key(&key) {
                return Err("Session already open".into());
            }
            Session::open(&profile, &req.database, control).await?
        } else {
            let previous = self.sessions.lock().unwrap().remove(&key);
            if req.action == "releaseSession" {
                return Ok(json!(true));
            }
            previous.ok_or("Session ended. Review your changes before starting again.")?
        };
        control.arm(session.stop.clone());
        let end = matches!(req.action.as_str(), "commit" | "rollback");
        let result = if end {
            if !session.active {
                return Err("No active transaction".into());
            }
            session
                .command(if req.action == "commit" {
                    "COMMIT"
                } else {
                    "ROLLBACK"
                })
                .await?;
            session.active = false;
            json!(true)
        } else {
            if !session.active {
                session.command("BEGIN").await?;
                session.active = true;
            }
            let rows = session.query(req.query, control).await?;
            control.check()?;
            if atomic {
                session.command("COMMIT").await.map_err(|e| {
                    format!("Commit failed. Verify the outcome before retrying. {e}")
                })?;
                return Ok(rows);
            }
            rows
        };
        let profiles = self.connections.read().await;
        if !profiles
            .get(&req.connection)
            .is_some_and(|current| Arc::ptr_eq(current, &profile))
        {
            return Err("Connection changed. Verify the transaction outcome.".into());
        }
        self.sessions.lock().unwrap().insert(key, session);
        Ok(result)
    }
}

impl Session {
    async fn open(profile: &Connection, database: &str, control: &Control) -> Result<Self, String> {
        let (db, stop) = match profile {
            Connection::Postgres {
                base_config,
                tls,
                slots,
                ..
            } => {
                let permit = slots
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| "No free connection. Close another manual session.")?;
                let mut cfg = (**base_config).clone();
                if !database.is_empty() {
                    cfg.dbname(database);
                }
                let client = connect_pg(&cfg, tls.as_ref())
                    .await
                    .map_err(|e| pg_message(&e))?;
                let stop = Stop::Postgres {
                    token: client.cancel_token(),
                    tls: tls.clone(),
                };
                (
                    Database::Pg {
                        client,
                        _permit: permit,
                    },
                    stop,
                )
            }
            Connection::Mysql { pool, .. } => {
                let mut conn = pool.get_conn().await.map_err(|e| e.to_string())?;
                conn.reset_connection(true);
                mysql_begin(&mut conn, database, control).await?;
                (Database::Mysql(Box::new(conn)), control.stop().unwrap())
            }
            Connection::Sqlite { path } => {
                let path = path.clone();
                let conn = tokio::task::spawn_blocking(move || sqlite::open(&path, false))
                    .await
                    .map_err(|e| e.to_string())??;
                let stop = Stop::Sqlite(Arc::new(conn.get_interrupt_handle()));
                (Database::Sqlite(Arc::new(Mutex::new(conn))), stop)
            }
            _ => return Err("Transactions are unavailable on this connection".into()),
        };
        Ok(Self {
            db,
            stop,
            active: false,
        })
    }
    async fn command(&mut self, sql: &'static str) -> Result<(), String> {
        match &mut self.db {
            Database::Pg { client: c, .. } => {
                c.batch_execute(sql).await.map_err(|e| pg_message(&e))
            }
            Database::Mysql(c) => c.query_drop(sql).await.map_err(|e| e.to_string()),
            Database::Sqlite(c) => {
                let db = c.clone();
                tokio::task::spawn_blocking(move || {
                    db.lock()
                        .unwrap()
                        .execute_batch(sql)
                        .map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())?
            }
        }
    }
    async fn query(&mut self, sql: String, control: &Control) -> Result<Value, String> {
        let results = match &mut self.db {
            Database::Pg { client: c, .. } => {
                validate(&sql, false)?;
                pg_run(c, &sql, None, false, ROW_LIMIT, control).await?
            }
            Database::Mysql(c) => {
                validate(&sql, true)?;
                mysql_run(c, &sql, false, ROW_LIMIT, control).await?
            }
            Database::Sqlite(c) => {
                let db = c.clone();
                let control = control.clone();
                tokio::task::spawn_blocking(move || {
                    let mut c = db.lock().unwrap();
                    c.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
                        AuthAction::Transaction { .. }
                        | AuthAction::Savepoint { .. }
                        | AuthAction::Attach { .. }
                        | AuthAction::Detach { .. } => Authorization::Deny,
                        _ => Authorization::Allow,
                    }))
                    .map_err(|e| e.to_string())?;
                    let rows = sqlite::run(&c, &sql, &control)?;
                    c.authorizer(None::<fn(AuthContext<'_>) -> Authorization>)
                        .map_err(|e| e.to_string())?;
                    Ok::<_, String>(rows)
                })
                .await
                .map_err(|e| e.to_string())??
            }
        };
        Ok(json!(results))
    }
}

// Check every possible statement start conservatively. Dialects and SQL modes
// disagree about quotes, escapes and executable comments.
fn validate(sql: &str, mysql: bool) -> Result<(), String> {
    let upper = sql.to_ascii_uppercase();
    let denied = if mysql {
        "Use queries and transactional DML only. MySQL DDL can implicitly commit."
    } else {
        "Use the Commit and Rollback buttons. Unsupported statement in managed transaction."
    };
    if mysql && (upper.contains("/*!") || upper.contains("/*M!")) {
        return Err(denied.into());
    }
    for part in upper.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        let mut words = part.split_whitespace();
        let first = words.next().unwrap();
        if matches!(
            first,
            "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "WITH" | "VALUES" | "EXPLAIN" | "SHOW"
        ) {
            continue;
        }
        if mysql
            && (first == "REPLACE"
                || first == "CREATE"
                    && words.next() == Some("TEMPORARY")
                    && words.next() == Some("TABLE"))
        {
            continue;
        }
        if !mysql
            && matches!(
                first,
                "CREATE" | "ALTER" | "DROP" | "TRUNCATE" | "MERGE" | "SET" | "TABLE"
            )
        {
            continue;
        }
        return Err(denied.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_control_of_transaction_boundaries() {
        for mysql in [false, true] {
            assert!(validate("UPDATE t SET x=1; SELECT * FROM t;", mysql).is_ok());
            for sql in [
                "SELECT 1; COMMIT",
                "BEGIN",
                "END",
                "ROLLBACK",
                "SELECT 1; /* comment */ COMMIT",
            ] {
                assert!(validate(sql, mysql).is_err());
            }
        }
        for sql in [
            "ALTER TABLE t ADD n INT",
            "SET autocommit=1",
            "SELECT 1; /*! COMMIT */",
            "TRUNCATE t",
            "CALL p()",
        ] {
            assert!(validate(sql, true).is_err());
        }
        assert!(validate("CREATE TEMPORARY TABLE t (id int)", true).is_ok());
        assert!(validate("CREATE TEMP TABLE t (id int)", false).is_ok());
    }
}
