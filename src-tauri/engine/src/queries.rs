use crate::types::{Profile, SavedQuery};
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

/// Queries the user saved, as plain files that other apps can open:
/// `<connection>/<database>/<name>.sql`, or `.json` for MongoDB.
pub struct QueryStore {
    root: PathBuf,
}

impl QueryStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn list(&self, owner: &Profile) -> Result<Vec<SavedQuery>, String> {
        let mut found = Vec::new();
        for folder in entries(&self.root.join(encode(&owner.id)))? {
            let Some(database) = folder.file_name().and_then(|n| decode(n.to_str()?)) else {
                continue;
            };
            if !folder.is_dir() {
                continue;
            }
            for file in entries(&folder)? {
                let name = file.file_name().and_then(|n| n.to_str());
                let Some(name) = name.and_then(|n| n.strip_suffix(extension(owner))) else {
                    continue;
                };
                // Skips what another app left here and couldn't be opened by name.
                if check(name).is_ok() {
                    found.push(SavedQuery {
                        database: database.clone(),
                        name: name.to_string(),
                    });
                }
            }
        }
        found.sort_by_cached_key(|q| (q.database.clone(), q.name.to_lowercase()));
        Ok(found)
    }

    pub fn read(&self, owner: &Profile, database: &str, name: &str) -> Result<String, String> {
        let bytes = fs::read(self.file(owner, database, name)?).map_err(|e| match e.kind() {
            ErrorKind::NotFound => format!("{name} isn’t on this computer anymore."),
            _ => e.to_string(),
        })?;
        let text = String::from_utf8(bytes).map_err(|_| format!("{name} isn’t a text file."))?;
        Ok(text.trim_start_matches('\u{feff}').replace("\r\n", "\n"))
    }

    /// Returns false, and saves nothing, when the name is taken and `replace` is off.
    pub fn save(
        &self,
        owner: &Profile,
        database: &str,
        name: &str,
        text: &str,
        replace: bool,
    ) -> Result<bool, String> {
        let path = self.file(owner, database, name)?;
        let folder = path.parent().unwrap_or(&self.root);
        fs::create_dir_all(folder).map_err(|e| e.to_string())?;
        // Only this user can read it. Moving it into place keeps the old text if writing fails.
        let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes())
            .and_then(|()| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        if replace {
            file.persist(&path).map_err(|e| e.to_string())?;
            return Ok(true);
        }
        match file.persist_noclobber(&path) {
            Ok(_) => Ok(true),
            Err(e) if e.error.kind() == ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn rename(
        &self,
        owner: &Profile,
        database: &str,
        name: &str,
        to: &str,
    ) -> Result<(), String> {
        let from = self.file(owner, database, name)?;
        let target = self.file(owner, database, to)?;
        // Where files ignore case, a new spelling of the same name finds the file itself.
        if target.exists() && fs::canonicalize(&target).ok() != fs::canonicalize(&from).ok() {
            return Err(format!("There’s already a query called {to}."));
        }
        fs::rename(from, target).map_err(|e| e.to_string())
    }

    pub fn remove(&self, owner: &Profile, database: &str, name: &str) -> Result<(), String> {
        gone(fs::remove_file(self.file(owner, database, name)?))
    }

    pub fn remove_all(&self, connection: &str) -> Result<(), String> {
        gone(fs::remove_dir_all(self.root.join(encode(connection))))
    }

    /// Follows a database that was renamed.
    pub fn move_database(&self, owner: &Profile, from: &str, to: &str) -> Result<(), String> {
        let folder = self.root.join(encode(&owner.id));
        gone(fs::rename(
            folder.join(encode(from)),
            folder.join(encode(to)),
        ))
    }

    fn file(&self, owner: &Profile, database: &str, name: &str) -> Result<PathBuf, String> {
        check(name)?;
        let folder = self.root.join(encode(&owner.id)).join(encode(database));
        Ok(folder.join(format!("{name}{}", extension(owner))))
    }
}

fn extension(owner: &Profile) -> &'static str {
    if owner.driver == "mongo" {
        ".json"
    } else {
        ".sql"
    }
}

fn entries(folder: &Path) -> Result<Vec<PathBuf>, String> {
    match fs::read_dir(folder) {
        Ok(entries) => Ok(entries.filter_map(|e| Some(e.ok()?.path())).collect()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn gone(result: std::io::Result<()>) -> Result<(), String> {
    match result {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Allows only names that are valid files on every system, so they never lead out of their folder.
fn check(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("Enter a name first.".to_string());
    }
    if name.chars().count() > 80 {
        return Err("Use a name of up to 80 characters.".to_string());
    }
    let refused = |c: char| c.is_control() || r#"/\:*?"<>|"#.contains(c);
    if name.contains(refused) {
        return Err(r#"A name can’t contain / \ : * ? " < > or |."#.to_string());
    }
    if name.trim() != name || name.starts_with('.') || name.ends_with('.') {
        return Err("A name can’t start or end with a dot or a space.".to_string());
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    let stem = stem.to_uppercase();
    let numbered = |port: &str| {
        stem.strip_prefix(port)
            .is_some_and(|n| n.len() == 1 && n.bytes().all(|b| b.is_ascii_digit()))
    };
    if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT") {
        return Err(format!("Windows doesn’t allow files called {stem}."));
    }
    Ok(())
}

/// Turns any database name into a folder name. Capitals are escaped too, because `Shop` and `shop`
/// can be two databases but only one folder on macOS and Windows.
fn encode(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c == '_' || c == '-' || c.is_alphanumeric() && c.to_lowercase().eq([c]) {
            out.push(c);
        } else {
            for byte in c.to_string().bytes() {
                out.push_str(&format!("%{byte:02x}"));
            }
        }
    }
    out
}

fn decode(folder: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = folder.as_bytes();
    while let Some((first, tail)) = rest.split_first() {
        if *first == b'%' {
            let digits = std::str::from_utf8(tail.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(*first);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owner(driver: &str) -> Profile {
        Profile {
            id: "a1-b2".into(),
            name: "shop".into(),
            driver: driver.into(),
            folder: None,
        }
    }

    #[test]
    fn queries_survive_a_restart_and_are_not_overwritten_by_accident() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("queries");
        let (store, pg) = (QueryStore::new(root.clone()), owner("postgres"));
        assert!(store.list(&pg).unwrap().is_empty());
        assert!(store
            .save(&pg, "Shop", "Laporan mei", "select 1", false)
            .unwrap());
        assert!(!store
            .save(&pg, "Shop", "Laporan mei", "select 2", false)
            .unwrap());
        assert_eq!(store.read(&pg, "Shop", "Laporan mei").unwrap(), "select 1");
        assert!(store
            .save(&pg, "Shop", "Laporan mei", "select 2", true)
            .unwrap());
        assert!(store.save(&pg, "shop", "a.b", "select 3", false).unwrap());

        let store = QueryStore::new(root.clone());
        let names = |store: &QueryStore, owner: &Profile| -> Vec<_> {
            let list = store.list(owner).unwrap().into_iter();
            list.map(|q| format!("{}/{}", q.database, q.name)).collect()
        };
        assert_eq!(names(&store, &pg), ["Shop/Laporan mei", "shop/a.b"]);
        assert!(names(&store, &owner("mongo")).is_empty());
        let file = root.join("a1-b2/%53hop/Laporan mei.sql");
        assert_eq!(fs::read_to_string(&file).unwrap(), "select 2");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }

        store.save(&pg, "Shop", "other", "x", false).unwrap();
        assert!(store.rename(&pg, "Shop", "other", "Laporan mei").is_err());
        store
            .rename(&pg, "Shop", "Laporan mei", "laporan Mei")
            .unwrap();
        store.move_database(&pg, "Shop", "Toko").unwrap();
        store.move_database(&pg, "nothing saved", "x").unwrap();
        store.remove(&pg, "Toko", "other").unwrap();
        assert_eq!(names(&store, &pg), ["Toko/laporan Mei", "shop/a.b"]);
        assert!(store
            .read(&pg, "Toko", "other")
            .unwrap_err()
            .contains("anymore"));
        store.remove_all(&pg.id).unwrap();
        assert!(names(&store, &pg).is_empty());
    }

    #[test]
    fn names_stay_inside_their_folder() {
        for name in [
            "", " ", "../x", "a/b", "a\\b", ".hidden", "x.", "x ", "nul", "Com1.old", "a\nb",
        ] {
            assert!(check(name).is_err(), "{name:?}");
        }
        for name in ["Laporan Mei 2026", "日本", "console", "v1.2"] {
            assert!(check(name).is_ok(), "{name:?}");
        }
        for name in ["../x", "Shop", "日本 ÉÉ", "a%b", ".", "con"] {
            let folder = encode(name);
            assert!(!folder.contains(['/', '.', '\\']), "{folder}");
            assert_eq!(decode(&folder).as_deref(), Some(name));
        }
    }
}
