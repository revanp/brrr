use rustls::pki_types::ServerName;
use rustls::ClientConfig;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::copy_bidirectional;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::AbortHandle;
use tokio_postgres::tls::MakeTlsConnect;
use tokio_postgres::Socket;
use tokio_postgres_rustls::MakeRustlsConnect;
use tokio_rustls::TlsConnector;

/// TLS for PostgreSQL that can expect another name than the host it connects to.
#[derive(Clone)]
pub struct PgTls {
    connect: MakeRustlsConnect,
    name: Option<String>,
}

impl PgTls {
    pub fn new(config: &ClientConfig, name: Option<String>) -> Self {
        Self {
            connect: MakeRustlsConnect::new(config.clone()),
            name,
        }
    }
}

impl MakeTlsConnect<Socket> for PgTls {
    type Stream = <MakeRustlsConnect as MakeTlsConnect<Socket>>::Stream;
    type TlsConnect = <MakeRustlsConnect as MakeTlsConnect<Socket>>::TlsConnect;
    type Error = <MakeRustlsConnect as MakeTlsConnect<Socket>>::Error;

    fn make_tls_connect(&mut self, host: &str) -> Result<Self::TlsConnect, Self::Error> {
        let name = self.name.as_deref().unwrap_or(host);
        <MakeRustlsConnect as MakeTlsConnect<Socket>>::make_tls_connect(&mut self.connect, name)
    }
}

/// Adds TLS on the way to a server. The MongoDB driver can only expect the name it dials, so when
/// that differs from the certificate it dials this on the loopback interface instead.
pub struct TlsForwarder {
    pub local_port: u16,
    accept_task: AbortHandle,
}

impl TlsForwarder {
    pub async fn start(
        config: Arc<ClientConfig>,
        name: &str,
        address: (String, u16),
        timeout: Duration,
    ) -> Result<Self, String> {
        let name = ServerName::try_from(name.to_string())
            .map_err(|_| format!("TLS: {name} is not a valid server name"))?;
        let connector = TlsConnector::from(config);
        let connect = move || {
            let (connector, name, address) = (connector.clone(), name.clone(), address.clone());
            async move {
                let stream = TcpStream::connect(address).await?;
                connector.connect(name, stream).await
            }
        };
        // The driver would only see a closed connection, so find certificate problems here.
        tokio::time::timeout(timeout, connect())
            .await
            .map_err(|_| "connection timed out".to_string())?
            .map_err(|e| format!("TLS: {e}"))?;

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("TLS: failed to bind a local port: {e}"))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| format!("TLS: {e}"))?
            .port();
        let task = tokio::spawn(async move {
            while let Ok((mut inbound, _)) = listener.accept().await {
                let outbound = connect();
                tokio::spawn(async move {
                    if let Ok(mut outbound) = outbound.await {
                        let _ = copy_bidirectional(&mut inbound, &mut outbound).await;
                    }
                });
            }
        });
        Ok(Self {
            local_port,
            accept_task: task.abort_handle(),
        })
    }
}

impl Drop for TlsForwarder {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
    use rustls::{RootCertStore, ServerConfig};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A server whose certificate says `db.internal`, and a client configuration that trusts it.
    async fn server(postgres: bool) -> (u16, Arc<ClientConfig>) {
        let made = rcgen::generate_simple_self_signed(vec!["db.internal".to_string()]).unwrap();
        let cert = made.cert.der().clone();
        let key = PrivateKeyDer::from(PrivatePkcs8KeyDer::from(made.signing_key.serialize_der()));
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let mut roots = RootCertStore::empty();
        roots.add(cert.clone()).unwrap();
        let client = ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let server = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert], key)
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(server));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                if postgres {
                    let mut request = [0; 8];
                    socket.read_exact(&mut request).await.unwrap();
                    socket.write_all(b"S").await.unwrap();
                }
                if let Ok(mut stream) = acceptor.accept(socket).await {
                    let _ = stream.write_all(b"hello").await;
                    let _ = stream.shutdown().await;
                }
            }
        });
        (port, Arc::new(client))
    }

    #[tokio::test]
    async fn forwarder_checks_the_given_name() {
        let (port, config) = server(false).await;
        let start = |name: &'static str| {
            let address = ("127.0.0.1".to_string(), port);
            TlsForwarder::start(config.clone(), name, address, Duration::from_secs(2))
        };
        assert!(start("other.internal").await.is_err());
        let forwarder = start("db.internal").await.unwrap();
        let mut plain = TcpStream::connect(("127.0.0.1", forwarder.local_port))
            .await
            .unwrap();
        let mut text = String::new();
        plain.read_to_string(&mut text).await.unwrap();
        assert_eq!(text, "hello");
    }

    #[tokio::test]
    async fn postgres_checks_the_given_name() {
        let (port, config) = server(true).await;
        let connect = |name: Option<&str>| {
            let tls = PgTls::new(&config, name.map(String::from));
            async move {
                let mut target = tokio_postgres::Config::new();
                target
                    .host("127.0.0.1")
                    .port(port)
                    .user("u")
                    .ssl_mode(tokio_postgres::config::SslMode::Require);
                let error = target.connect(tls).await.err().unwrap();
                format!("{error:?}")
            }
        };
        // This server is no PostgreSQL, so a good handshake still fails, only later.
        assert!(connect(None).await.contains("Tls"));
        assert!(connect(Some("other.internal")).await.contains("Tls"));
        assert!(!connect(Some("db.internal")).await.contains("Tls"));
    }
}
