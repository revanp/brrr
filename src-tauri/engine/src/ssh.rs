use crate::types::Settings;
use russh::client::{self, Config as SshConfig, Handle, Handler};
use russh::keys::known_hosts::check_known_hosts;
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKey};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::copy_bidirectional;
use tokio::net::TcpListener;
use tokio::task::AbortHandle;

struct HostKeyVerifier {
    host: String,
    port: u16,
    fingerprint: String,
}

impl Handler for HostKeyVerifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        if !self.fingerprint.is_empty() {
            let actual = server_public_key.fingerprint(HashAlg::Sha256).to_string();
            return Ok(actual == self.fingerprint);
        }
        match check_known_hosts(&self.host, self.port, server_public_key) {
            Ok(matched) => Ok(matched),
            Err(_) => Ok(false),
        }
    }
}

pub struct SshTunnel {
    pub local_port: u16,
    session: Arc<Handle<HostKeyVerifier>>,
    accept_task: AbortHandle,
}

impl SshTunnel {
    pub async fn start(
        settings: &Settings,
        target_host: &str,
        target_port: u16,
        timeout: Duration,
    ) -> Result<Self, String> {
        let jump_port: u16 = if settings.jump_port.is_empty() {
            22
        } else {
            settings
                .jump_port
                .parse()
                .map_err(|_| "SSH: invalid jump port".to_string())?
        };
        if settings.jump_host.is_empty() {
            return Err("SSH: jump host is required".to_string());
        }

        let config = Arc::new(SshConfig {
            inactivity_timeout: Some(Duration::from_secs(300)),
            ..Default::default()
        });
        let handler = HostKeyVerifier {
            host: settings.jump_host.clone(),
            port: jump_port,
            fingerprint: settings.fingerprint.clone(),
        };

        let mut session = tokio::time::timeout(
            timeout,
            client::connect(config, (settings.jump_host.as_str(), jump_port), handler),
        )
        .await
        .map_err(|_| "SSH: connection timed out".to_string())?
        .map_err(|e| format!("SSH: {e}"))?;

        let auth_ok = if settings.method == "key" {
            let passphrase = if settings.passphrase.is_empty() {
                None
            } else {
                Some(settings.passphrase.as_str())
            };
            let key = load_secret_key(&settings.key_file, passphrase)
                .map_err(|e| format!("SSH: failed to load key file: {e}"))?;
            let key_with_alg = PrivateKeyWithHashAlg::new(Arc::new(key), None);
            session
                .authenticate_publickey(&settings.jump_user, key_with_alg)
                .await
                .map_err(|e| format!("SSH: {e}"))?
        } else {
            session
                .authenticate_password(&settings.jump_user, &settings.jump_password)
                .await
                .map_err(|e| format!("SSH: {e}"))?
        };

        if !auth_ok.success() {
            return Err("SSH: authentication failed".to_string());
        }

        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("SSH: failed to bind local tunnel port: {e}"))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| format!("SSH: {e}"))?
            .port();

        let session = Arc::new(session);
        let loop_session = session.clone();
        let remote_host = target_host.to_string();

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut inbound, peer)) = listener.accept().await else {
                    break;
                };
                let sess = loop_session.clone();
                let rhost = remote_host.clone();
                tokio::spawn(async move {
                    let Ok(channel) = sess
                        .channel_open_direct_tcpip(
                            rhost,
                            target_port as u32,
                            "127.0.0.1",
                            peer.port() as u32,
                        )
                        .await
                    else {
                        return;
                    };
                    let mut outbound = channel.into_stream();
                    let _ = copy_bidirectional(&mut inbound, &mut outbound).await;
                });
            }
        });

        Ok(Self {
            local_port,
            session,
            accept_task: handle.abort_handle(),
        })
    }

    pub async fn close(&self) {
        self.accept_task.abort();
        let _ = self
            .session
            .disconnect(russh::Disconnect::ByApplication, "", "en")
            .await;
    }
}

impl Drop for SshTunnel {
    fn drop(&mut self) {
        self.accept_task.abort();
    }
}
