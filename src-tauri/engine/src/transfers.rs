use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{ErrorKind, Write};
use std::path::PathBuf;
use std::sync::Mutex;

/// Transfers the user saved to run again: which connections, objects and options, never a password.
pub struct TransferStore {
    path: PathBuf,
    /// Held while the file is read and written, so that two saves can't lose one another.
    lock: Mutex<()>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedTransfer {
    pub name: String,
    pub plan: Value,
}

impl TransferStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn list(&self) -> Result<Vec<SavedTransfer>, String> {
        match std::fs::read(&self.path) {
            Ok(raw) => serde_json::from_slice(&raw)
                .map_err(|e| format!("Could not read the saved transfers: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    /// Returns false, and saves nothing, when the name is taken and `replace` is off.
    pub fn save(&self, name: &str, plan: Value, replace: bool) -> Result<bool, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Enter a name first.".to_string());
        }
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = self.list()?;
        let saved = SavedTransfer {
            name: name.to_string(),
            plan,
        };
        match all.iter_mut().find(|t| t.name == name) {
            Some(_) if !replace => return Ok(false),
            Some(found) => *found = saved,
            None => all.push(saved),
        }
        all.sort_by_cached_key(|t| t.name.to_lowercase());
        self.write(&all)?;
        Ok(true)
    }

    pub fn remove(&self, name: &str) -> Result<(), String> {
        let _held = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut all = self.list()?;
        all.retain(|t| t.name != name);
        self.write(&all)
    }

    fn write(&self, all: &[SavedTransfer]) -> Result<(), String> {
        let folder = self.path.parent().ok_or("no folder to save in")?;
        std::fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec_pretty(all).map_err(|e| e.to_string())?;
        // Only this user can read it. Moving it into place keeps the old file if writing fails.
        let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
        file.write_all(&bytes)
            .and_then(|()| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        file.persist(&self.path).map_err(|e| e.to_string())?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn asks_before_replacing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("transfers.json");
        let store = TransferStore::new(path.clone());
        assert_eq!(store.list().unwrap(), []);
        assert!(store.save(" ", json!({}), false).is_err());
        assert_eq!(store.save("b", json!(1), false), Ok(true));
        assert_eq!(store.save("b", json!(2), false), Ok(false));
        assert_eq!(store.save("A", json!(3), false), Ok(true));
        assert_eq!(store.save("b", json!(4), true), Ok(true));
        let found: Vec<_> = store.list().unwrap();
        assert_eq!(
            found
                .iter()
                .map(|t| (&*t.name, &t.plan))
                .collect::<Vec<_>>(),
            [("A", &json!(3)), ("b", &json!(4))]
        );
        store.remove("A").unwrap();
        assert_eq!(store.list().unwrap().len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::write(&path, "broken").unwrap();
        assert!(store.save("c", json!(1), false).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "broken");
    }
}
