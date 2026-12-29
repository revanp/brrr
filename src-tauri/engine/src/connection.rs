use crate::csv;
use crate::sqlite;
use crate::ssh::SshTunnel;
use crate::tls::{PgTls, TlsForwarder};
use crate::types::{Request, Settings};
use mongodb::options::{ClientOptions, Credential, ServerAddress, Tls, TlsOptions};
use mongodb::Client as MongoClient;
use mysql_async::prelude::Queryable;
use mysql_async::{ClientIdentity, Opts, OptsBuilder, Pool as MysqlPool, PoolConstraints, SslOpts};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::{ClientConfig, RootCertStore};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio_postgres::config::{Config as PgConfig, SslMode};
use tokio_postgres::error::SqlState;
use tokio_postgres::{Client as PgClient, NoTls};

pub enum Connection {
    Postgres {
        base_config: Box<PgConfig>,
        tls: Option<PgTls>,
        slots: Arc<Semaphore>,
        default_db: String,
        tunnel: Option<SshTunnel>,
    },
    Mysql {
        pool: MysqlPool,
        tunnel: Option<SshTunnel>,
    },
    Mongo {
        client: MongoClient,
        tunnel: Option<SshTunnel>,
        /// Kept for as long as the client needs it.
        _forwarder: Option<TlsForwarder>,
    },
    Sqlite {
        path: PathBuf,
    },
    Csv(Arc<csv::Source>),
}

impl Connection {
    pub fn driver(&self) -> &'static str {
        match self {
            Self::Postgres { .. } => "postgres",
            Self::Mysql { .. } => "mysql",
            Self::Mongo { .. } => "mongo",
            Self::Sqlite { .. } => "sqlite",
            Self::Csv(_) => "csv",
        }
    }

    pub async fn close(&self) {
        match self {
            Self::Postgres { tunnel, .. } => {
                if let Some(t) = tunnel {
                    t.close().await;
                }
            }
            Self::Mysql { pool, tunnel } => {
                let _ = pool.clone().disconnect().await;
                if let Some(t) = tunnel {
                    t.close().await;
                }
            }
            Self::Mongo { tunnel, .. } => {
                if let Some(t) = tunnel {
                    t.close().await;
                }
            }
            // Every request opens the file itself.
            Self::Sqlite { .. } | Self::Csv(_) => {}
        }
    }
}

fn validate_pool(settings: &Settings) -> Result<usize, String> {
    let pool = if settings.pool == 0 { 4 } else { settings.pool };
    if !(1..=100).contains(&pool) {
        return Err("pool size must be 1–100".to_string());
    }
    Ok(pool)
}

pub fn build_rustls_config(settings: &Settings) -> Result<Option<Arc<ClientConfig>>, String> {
    if settings.tls_mode != "verify" {
        return Ok(None);
    }

    let mut roots = RootCertStore::empty();
    if !settings.ca.is_empty() {
        let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_file_iter(&settings.ca)
            .map_err(|e| format!("Failed to read CA file: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("CA file must contain PEM certificates: {e}"))?;
        if certs.is_empty() {
            return Err("CA file must contain PEM certificates".to_string());
        }
        for cert in certs {
            roots
                .add(cert)
                .map_err(|e| format!("Invalid CA certificate: {e}"))?;
        }
    } else {
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    }

    let builder = ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|e| format!("Failed to initialize TLS: {e}"))?
    .with_root_certificates(roots);
    let config = if !settings.cert.is_empty() || !settings.cert_key.is_empty() {
        let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_file_iter(&settings.cert)
            .map_err(|e| format!("Failed to read TLS client cert: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Invalid TLS client cert: {e}"))?;
        let key = PrivateKeyDer::from_pem_file(&settings.cert_key)
            .map_err(|e| format!("Failed to read TLS client key: {e}"))?;
        builder
            .with_client_auth_cert(certs, key)
            .map_err(|e| format!("Invalid TLS client identity: {e}"))?
    } else {
        builder.with_no_client_auth()
    };

    Ok(Some(Arc::new(config)))
}

/// `tokio_postgres::Error` prints only its kind (such as "db error"); the reason is in its source.
pub(crate) fn pg_message(error: &tokio_postgres::Error) -> String {
    if let Some(db) = error.as_db_error() {
        return [Some(db.message()), db.detail(), db.hint()]
            .into_iter()
            .flatten()
            .map(|part| part.trim_end_matches('.'))
            .collect::<Vec<_>>()
            .join(". ");
    }
    match std::error::Error::source(error) {
        Some(source) => format!("{error}: {source}"),
        None => error.to_string(),
    }
}

pub async fn connect_pg(
    config: &PgConfig,
    tls: Option<&PgTls>,
) -> Result<PgClient, tokio_postgres::Error> {
    if let Some(tls) = tls {
        let (client, conn) = config.connect(tls.clone()).await?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Ok(client)
    } else {
        let (client, conn) = config.connect(NoTls).await?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        Ok(client)
    }
}

fn trim_brackets(host: &str) -> &str {
    host.trim_matches(|c| c == '[' || c == ']')
}

/// The name to expect in the server's certificate, when it isn't simply the address being dialled.
/// A tunnel is dialled at 127.0.0.1, so there it has to be the host behind the tunnel.
fn tls_name(settings: &Settings, target_host: &str) -> Option<String> {
    let name = trim_brackets(settings.server_name.trim());
    if !name.is_empty() {
        return Some(name.to_string());
    }
    settings.ssh.then(|| trim_brackets(target_host).to_string())
}

pub async fn open(req: &Request, timeout: Duration) -> Result<Connection, String> {
    let settings = &req.settings;
    let pool_size = validate_pool(settings)?;
    let tls = build_rustls_config(settings)?;

    match req.driver.as_str() {
        "postgres" => {
            let mut config = if !req.uri.is_empty() {
                req.uri.parse::<PgConfig>().map_err(|e| pg_message(&e))?
            } else {
                let mut cfg = PgConfig::new();
                cfg.host(trim_brackets(&settings.host));
                if !settings.port.is_empty() {
                    let port: u16 = settings
                        .port
                        .parse()
                        .map_err(|_| "invalid port".to_string())?;
                    cfg.port(port);
                }
                if !settings.user.is_empty() {
                    cfg.user(&settings.user);
                }
                if !settings.password.is_empty() {
                    cfg.password(&settings.password);
                }
                if !settings.db.is_empty() {
                    cfg.dbname(&settings.db);
                }
                cfg
            };

            let target_host = match config.get_hosts().first() {
                Some(tokio_postgres::config::Host::Tcp(h)) => h.clone(),
                _ => trim_brackets(&settings.host).to_string(),
            };
            let tls = tls.map(|tls| PgTls::new(&tls, tls_name(settings, &target_host)));
            let tunnel = if settings.ssh {
                let target_port = config.get_ports().first().copied().unwrap_or(5432);
                let tun = SshTunnel::start(settings, &target_host, target_port, timeout).await?;
                let mut tun_cfg = PgConfig::new();
                tun_cfg.host("127.0.0.1");
                tun_cfg.port(tun.local_port);
                if let Some(user) = config.get_user() {
                    tun_cfg.user(user);
                }
                if let Some(pass) = config.get_password() {
                    tun_cfg.password(pass);
                }
                if let Some(db) = config.get_dbname() {
                    tun_cfg.dbname(db);
                }
                config = tun_cfg;
                Some(tun)
            } else {
                None
            };

            if tls.is_some() {
                // The default mode, Prefer, silently falls back to plaintext.
                config.ssl_mode(SslMode::Require);
            }
            config.connect_timeout(timeout);

            let client = tokio::time::timeout(timeout, async {
                let first = connect_pg(&config, tls.as_ref()).await;
                // Without a name, PostgreSQL looks for a database named after the user, which often doesn't exist.
                match &first {
                    Err(e)
                        if config.get_dbname().is_none()
                            && e.code() == Some(&SqlState::INVALID_CATALOG_NAME) =>
                    {
                        config.dbname("postgres");
                        connect_pg(&config, tls.as_ref()).await
                    }
                    _ => first,
                }
            })
            .await
            .map_err(|_| "connection timed out".to_string())?
            .map_err(|e| pg_message(&e))?;
            let default_db = config.get_dbname().unwrap_or("").to_string();
            client
                .simple_query("SELECT 1")
                .await
                .map_err(|e| e.to_string())?;

            Ok(Connection::Postgres {
                base_config: Box::new(config),
                tls,
                slots: Arc::new(Semaphore::new(pool_size)),
                default_db,
                tunnel,
            })
        }
        "mysql" => {
            let mut builder = if !req.uri.is_empty() {
                let opts = Opts::from_url(&req.uri).map_err(|e| e.to_string())?;
                OptsBuilder::from_opts(opts)
            } else {
                let port: u16 = if settings.port.is_empty() {
                    3306
                } else {
                    settings
                        .port
                        .parse()
                        .map_err(|_| "invalid port".to_string())?
                };
                let mut b = OptsBuilder::default()
                    .ip_or_hostname(trim_brackets(&settings.host))
                    .tcp_port(port);
                if !settings.user.is_empty() {
                    b = b.user(Some(settings.user.as_str()));
                }
                if !settings.password.is_empty() {
                    b = b.pass(Some(settings.password.as_str()));
                }
                if !settings.db.is_empty() {
                    b = b.db_name(Some(settings.db.as_str()));
                }
                b
            };

            let opts = Opts::from(builder.clone());
            let target_host = opts.ip_or_hostname().to_string();
            let tunnel = if settings.ssh {
                let target_port = opts.tcp_port();
                let tun = SshTunnel::start(settings, &target_host, target_port, timeout).await?;
                builder = builder.ip_or_hostname("127.0.0.1").tcp_port(tun.local_port);
                Some(tun)
            } else {
                None
            };

            // A connection string can ask for TLS as well.
            let mut ssl = opts.ssl_opts().cloned();
            if settings.tls_mode == "verify" {
                let mut verified = SslOpts::default();
                if !settings.ca.is_empty() {
                    verified = verified.with_root_certs(vec![PathBuf::from(&settings.ca).into()]);
                }
                if !settings.cert.is_empty() && !settings.cert_key.is_empty() {
                    verified = verified.with_client_identity(Some(ClientIdentity::new(
                        PathBuf::from(&settings.cert).into(),
                        PathBuf::from(&settings.cert_key).into(),
                    )));
                }
                ssl = Some(verified);
            }
            if let (Some(ssl), Some(name)) = (&mut ssl, tls_name(settings, &target_host)) {
                *ssl = ssl.clone().with_danger_tls_hostname_override(Some(name));
            }
            // Idle connections up to the minimum are kept, which saves signing in again for every query.
            let limit = PoolConstraints::new(pool_size, pool_size).unwrap_or_default();
            builder = builder
                .ssl_opts(ssl)
                .pool_opts(opts.pool_opts().clone().with_constraints(limit));

            let pool = MysqlPool::new(builder);
            let mut conn = tokio::time::timeout(timeout, pool.get_conn())
                .await
                .map_err(|_| "connection timed out".to_string())?
                .map_err(|e| e.to_string())?;
            conn.ping().await.map_err(|e| e.to_string())?;
            drop(conn);

            Ok(Connection::Mysql { pool, tunnel })
        }
        "mongo" => {
            let mut opts = if !req.uri.is_empty() {
                ClientOptions::parse(&req.uri)
                    .await
                    .map_err(|e| e.to_string())?
            } else {
                let port: Option<u16> = if settings.port.is_empty() {
                    None
                } else {
                    Some(
                        settings
                            .port
                            .parse()
                            .map_err(|_| "invalid port".to_string())?,
                    )
                };
                let mut o = ClientOptions::builder()
                    .hosts(vec![ServerAddress::Tcp {
                        host: trim_brackets(&settings.host).to_string(),
                        port,
                    }])
                    .build();
                if !settings.user.is_empty() {
                    let source = if !settings.auth_source.is_empty() {
                        settings.auth_source.clone()
                    } else if !settings.db.is_empty() {
                        settings.db.clone()
                    } else {
                        "admin".to_string()
                    };
                    o.credential = Some(
                        Credential::builder()
                            .username(settings.user.clone())
                            .password(settings.password.clone())
                            .source(source)
                            .build(),
                    );
                }
                o
            };

            let (target_host, target_port) = match opts.hosts.first() {
                Some(ServerAddress::Tcp { host, port }) => (host.clone(), port.unwrap_or(27017)),
                _ => {
                    let p = settings.port.parse().unwrap_or(27017);
                    (trim_brackets(&settings.host).to_string(), p)
                }
            };
            let tunnel = if settings.ssh {
                let tun = SshTunnel::start(settings, &target_host, target_port, timeout).await?;
                opts.hosts = vec![ServerAddress::Tcp {
                    host: "127.0.0.1".to_string(),
                    port: Some(tun.local_port),
                }];
                opts.direct_connection = Some(true);
                Some(tun)
            } else {
                None
            };

            if settings.tls_mode == "verify" {
                let mut tls_opts = TlsOptions::default();
                if !settings.ca.is_empty() {
                    tls_opts.ca_file_path = Some(PathBuf::from(&settings.ca));
                }
                if !settings.cert.is_empty() {
                    tls_opts.cert_key_file_path = Some(PathBuf::from(&settings.cert));
                }
                opts.tls = Some(Tls::Enabled(tls_opts));
            }
            let forwarder = match (tls_name(settings, &target_host), &opts.tls) {
                (Some(name), Some(Tls::Enabled(wanted)))
                    if wanted.allow_invalid_certificates != Some(true) =>
                {
                    // A connection string can ask for TLS too, with its own files.
                    let config = match tls {
                        Some(config) => config,
                        None => {
                            let file = |path: &Option<PathBuf>| {
                                path.as_ref()
                                    .map_or(String::new(), |p| p.display().to_string())
                            };
                            let from_uri = Settings {
                                tls_mode: "verify".into(),
                                ca: file(&wanted.ca_file_path),
                                cert: file(&wanted.cert_key_file_path),
                                cert_key: file(&wanted.cert_key_file_path),
                                ..Default::default()
                            };
                            build_rustls_config(&from_uri)?.ok_or("TLS is not set up")?
                        }
                    };
                    let address = match &tunnel {
                        Some(tunnel) => ("127.0.0.1".to_string(), tunnel.local_port),
                        None => (target_host, target_port),
                    };
                    Some(TlsForwarder::start(config, &name, address, timeout).await?)
                }
                _ => None,
            };
            if let Some(forwarder) = &forwarder {
                opts.hosts = vec![ServerAddress::Tcp {
                    host: "127.0.0.1".to_string(),
                    port: Some(forwarder.local_port),
                }];
                opts.direct_connection = Some(true);
                opts.tls = Some(Tls::Disabled);
            }
            if settings.pool > 0 {
                opts.max_pool_size = Some(pool_size as u32);
            }
            opts.server_selection_timeout = Some(timeout);
            opts.connect_timeout = Some(timeout);

            let client = MongoClient::with_options(opts).map_err(|e| e.to_string())?;
            client
                .database("admin")
                .run_command(mongodb::bson::doc! { "ping": 1 })
                .await
                .map_err(|e| e.to_string())?;

            Ok(Connection::Mongo {
                client,
                tunnel,
                _forwarder: forwarder,
            })
        }
        "sqlite" => {
            let path = PathBuf::from(&settings.file);
            let opened = path.clone();
            tokio::task::spawn_blocking(move || sqlite::test(&opened))
                .await
                .map_err(|e| e.to_string())??;
            Ok(Connection::Sqlite { path })
        }
        "csv" => {
            let source = Arc::new(csv::Source::new(settings)?);
            let opened = source.clone();
            tokio::task::spawn_blocking(move || opened.database(false))
                .await
                .map_err(|e| e.to_string())??;
            Ok(Connection::Csv(source))
        }
        _ => Err("unsupported database driver".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn verified_tls_never_falls_back_to_plaintext() {
        for query in ["", "?sslmode=prefer", "?sslmode=disable"] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = [0; 8];
                socket.read_exact(&mut request).await.unwrap();
                socket.write_all(b"N").await.unwrap();
                let mut rest = Vec::new();
                let _ = socket.read_to_end(&mut rest).await;
                (request, rest)
            });
            let req = Request {
                driver: "postgres".into(),
                uri: format!("postgresql://u:secret@127.0.0.1:{port}/db{query}"),
                settings: Settings {
                    tls_mode: "verify".into(),
                    ..Default::default()
                },
                ..Default::default()
            };
            assert!(open(&req, Duration::from_secs(2)).await.is_err());
            let (request, rest) = server.await.unwrap();
            assert_eq!(request, [0, 0, 0, 8, 4, 210, 22, 47], "expected SSLRequest");
            assert!(rest.is_empty(), "sent data after TLS was refused");
        }
    }
}
