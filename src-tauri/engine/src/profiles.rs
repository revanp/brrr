use crate::types::{Config, Profile, ProfileSaveInput, SaveOutcome};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

#[cfg(feature = "system-keyring")]
const KEYRING_SERVICE: &str = "com.brrr.desktop";

fn keyring_get(id: &str) -> Option<String> {
    #[cfg(feature = "system-keyring")]
    {
        let entry = keyring::Entry::new(KEYRING_SERVICE, id).ok()?;
        entry.get_password().ok()
    }
    #[cfg(not(feature = "system-keyring"))]
    {
        let _ = id;
        None
    }
}

fn keyring_set(id: &str, value: &str) -> bool {
    #[cfg(feature = "system-keyring")]
    {
        match keyring::Entry::new(KEYRING_SERVICE, id) {
            Ok(entry) => entry.set_password(value).is_ok(),
            Err(_) => false,
        }
    }
    #[cfg(not(feature = "system-keyring"))]
    {
        let _ = (id, value);
        false
    }
}

fn keyring_delete(id: &str) {
    #[cfg(feature = "system-keyring")]
    {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, id) {
            let _ = entry.delete_credential();
        }
    }
    #[cfg(not(feature = "system-keyring"))]
    {
        let _ = id;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredProfile {
    #[serde(default)]
    safety: Safety,
    id: String,
    name: String,
    driver: String,
    #[serde(default)]
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    has_secret: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<String>,
}

fn clean_folder(folder: Option<String>) -> Option<String> {
    folder
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Safety {
    pub environment: String,
    pub read_only: bool,
}

pub struct ProfileStore {
    path: PathBuf,
    inner: Mutex<StoreState>,
}

struct StoreState {
    profiles: BTreeMap<String, StoredProfile>,
    session_secrets: BTreeMap<String, Config>,
}

impl ProfileStore {
    pub fn load_sync(path: PathBuf) -> Result<Self, String> {
        let mut profiles = BTreeMap::new();
        match std::fs::read_to_string(&path) {
            Ok(raw) => {
                let items: Vec<StoredProfile> = serde_json::from_str(&raw)
                    .map_err(|e| format!("Could not load Brrr connections: {e}"))?;
                for item in items {
                    profiles.insert(item.id.clone(), item);
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("Could not load Brrr connections: {err}")),
        }
        Ok(Self {
            path,
            inner: Mutex::new(StoreState {
                profiles,
                session_secrets: BTreeMap::new(),
            }),
        })
    }

    pub async fn safety(&self, id: &str, change: Option<Safety>) -> Result<Safety, String> {
        let mut state = self.inner.lock().await;
        let current = state.profiles.get(id).ok_or("Unknown profile")?;
        let Some(next) = change else {
            return Ok(current.safety.clone());
        };
        if !matches!(
            next.environment.as_str(),
            "" | "Local" | "Staging" | "Production"
        ) {
            return Err("Invalid environment".into());
        }
        let mut profiles = state.profiles.clone();
        profiles.get_mut(id).unwrap().safety = next.clone();
        let payload = serde_json::to_vec_pretty(&profiles.values().collect::<Vec<_>>())
            .map_err(|e| e.to_string())?;
        write_atomic(&self.path, &payload).await?;
        state.profiles = profiles;
        Ok(next)
    }

    pub async fn list(&self) -> Vec<Profile> {
        let state = self.inner.lock().await;
        state
            .profiles
            .values()
            .map(|p| Profile {
                id: p.id.clone(),
                name: p.name.clone(),
                driver: p.driver.clone(),
                folder: p.folder.clone(),
            })
            .collect()
    }

    pub async fn get_profile(&self, id: &str) -> Option<Profile> {
        let state = self.inner.lock().await;
        state.profiles.get(id).map(|p| Profile {
            id: p.id.clone(),
            name: p.name.clone(),
            driver: p.driver.clone(),
            folder: p.folder.clone(),
        })
    }

    pub async fn read_config(&self, id: &str) -> Option<Config> {
        let state = self.inner.lock().await;
        if let Some(cfg) = state.session_secrets.get(id) {
            return Some(cfg.clone());
        }
        let profile = state.profiles.get(id)?;
        if !profile.has_secret.unwrap_or(false) {
            return None;
        }
        let secret = keyring_get(id)?;
        serde_json::from_str(&secret).ok()
    }

    pub async fn save(&self, input: ProfileSaveInput) -> Result<SaveOutcome, String> {
        let config = Config {
            uri: input.uri,
            settings: input.settings,
        };
        let serialized = serde_json::to_string(&config).map_err(|e| e.to_string())?;
        let persistent = keyring_set(&input.id, &serialized);

        let mut state = self.inner.lock().await;
        let safety = state
            .profiles
            .get(&input.id)
            .map(|p| p.safety.clone())
            .unwrap_or_default();
        let previous = state.profiles.insert(
            input.id.clone(),
            StoredProfile {
                safety,
                id: input.id.clone(),
                name: input.name,
                driver: input.driver,
                version: 2,
                has_secret: Some(persistent),
                folder: clean_folder(input.folder),
            },
        );

        let payload = serde_json::to_string_pretty(&state.profiles.values().collect::<Vec<_>>())
            .map_err(|e| e.to_string())?;
        if let Err(err) = write_atomic(&self.path, payload.as_bytes()).await {
            if let Some(prev) = previous {
                state.profiles.insert(input.id, prev);
            } else {
                state.profiles.remove(&input.id);
            }
            return Err(err);
        }

        state.session_secrets.insert(input.id, config);
        Ok(SaveOutcome { persistent })
    }

    /// Moves each listed profile into a folder, or out of one when the value is `None`.
    pub async fn arrange(&self, folders: BTreeMap<String, Option<String>>) -> Result<(), String> {
        let mut state = self.inner.lock().await;
        let mut profiles = state.profiles.clone();
        for (id, folder) in folders {
            if let Some(profile) = profiles.get_mut(&id) {
                profile.folder = clean_folder(folder);
            }
        }
        let payload = serde_json::to_string_pretty(&profiles.values().collect::<Vec<_>>())
            .map_err(|e| e.to_string())?;
        write_atomic(&self.path, payload.as_bytes()).await?;
        state.profiles = profiles;
        Ok(())
    }

    pub async fn remove(&self, id: &str) -> Result<(), String> {
        let mut state = self.inner.lock().await;
        state.profiles.remove(id);
        state.session_secrets.remove(id);
        keyring_delete(id);
        let payload = serde_json::to_string_pretty(&state.profiles.values().collect::<Vec<_>>())
            .map_err(|e| e.to_string())?;
        write_atomic(&self.path, payload.as_bytes()).await
    }
}

pub fn redact_secrets(
    message: &str,
    uri: &str,
    settings: Option<&serde_json::Map<String, serde_json::Value>>,
) -> String {
    let mut out = message.to_string();
    if !uri.is_empty() {
        out = out.replace(uri, "[redacted]");
    }
    if let Some(map) = settings {
        for key in ["password", "jumpPassword", "passphrase"] {
            if let Some(val) = map.get(key).and_then(|v| v.as_str()) {
                if !val.is_empty() {
                    out = out.replace(val, "[redacted]");
                }
            }
        }
    }
    out
}

async fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension("json.tmp");
    tokio::fs::write(&tmp, bytes)
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o600);
        let _ = std::fs::set_permissions(&tmp, perms);
    }
    tokio::fs::rename(&tmp, target)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn safety_changes_survive_reload_and_invalid_changes_leave_them_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("connections.json");
        std::fs::write(&path, r#"[{"id":"p","name":"Demo","driver":"sqlite"}]"#).unwrap();
        let store = ProfileStore::load_sync(path.clone()).unwrap();
        assert!(!store.safety("p", None).await.unwrap().read_only);
        store
            .safety(
                "p",
                Some(Safety {
                    environment: "Production".into(),
                    read_only: true,
                }),
            )
            .await
            .unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(store
            .safety(
                "p",
                Some(Safety {
                    environment: "bad".into(),
                    read_only: false
                })
            )
            .await
            .is_err());
        assert_eq!(before, std::fs::read(&path).unwrap());
        let safety = ProfileStore::load_sync(path)
            .unwrap()
            .safety("p", None)
            .await
            .unwrap();
        assert!(safety.read_only);
        assert_eq!(safety.environment, "Production");
    }

    #[tokio::test]
    async fn folders_survive_a_reload() {
        let dir = std::env::temp_dir().join(format!("brrr-folders-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("connections.json");
        // Written by a version without folders.
        std::fs::write(
            &path,
            r#"[{"id":"a","name":"staging","driver":"postgres","version":2,"has_secret":true},
                {"id":"b","name":"production","driver":"mysql","version":2}]"#,
        )
        .unwrap();
        let store = ProfileStore::load_sync(path.clone()).unwrap();
        let moves = [
            ("a", Some(" Project A ")),
            ("b", Some("  ")),
            ("gone", Some("x")),
        ];
        store
            .arrange(
                moves
                    .map(|(id, name)| (id.to_string(), name.map(String::from)))
                    .into(),
            )
            .await
            .unwrap();

        let reloaded = ProfileStore::load_sync(path.clone()).unwrap();
        let folders: Vec<_> = reloaded
            .list()
            .await
            .into_iter()
            .map(|p| (p.id, p.folder))
            .collect();
        assert_eq!(
            folders,
            [("a".into(), Some("Project A".into())), ("b".into(), None)]
        );
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("\"has_secret\": true"));

        reloaded.arrange([("a".into(), None)].into()).await.unwrap();
        assert_eq!(reloaded.get_profile("a").await.unwrap().folder, None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(not(feature = "system-keyring"))]
    #[tokio::test]
    async fn session_passwords_never_reach_the_profile_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("connections.json");
        let store = ProfileStore::load_sync(path.clone()).unwrap();
        let input = serde_json::from_value(serde_json::json!({
            "id": "local", "name": "Demo", "driver": "postgres",
            "uri": "postgres://user:uri-secret@localhost/demo",
            "settings": {"password": "db-secret", "jumpPassword": "ssh-secret"}
        }))
        .unwrap();
        assert!(!store.save(input).await.unwrap().persistent);
        assert!(store.read_config("local").await.is_some());
        let text = std::fs::read_to_string(&path).unwrap();
        for secret in ["uri-secret", "db-secret", "ssh-secret"] {
            assert!(!text.contains(secret));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let reopened = ProfileStore::load_sync(path).unwrap();
        assert_eq!(reopened.list().await.len(), 1);
        assert!(reopened.read_config("local").await.is_none());
    }

    #[test]
    fn test_redact_secrets() {
        let mut settings = serde_json::Map::new();
        settings.insert("password".into(), serde_json::json!("s3cr3t"));
        let msg = redact_secrets(
            "failed to connect to postgres://u:s3cr3t@host/db with s3cr3t",
            "postgres://u:s3cr3t@host/db",
            Some(&settings),
        );
        assert!(!msg.contains("s3cr3t"));
        assert!(!msg.contains("postgres://u:"));
        assert!(msg.contains("[redacted]"));
    }
}
