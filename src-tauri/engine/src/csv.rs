use crate::types::Settings;
use crate::workspace::identifier;
use csv::{ByteRecord, Reader, ReaderBuilder};
use rusqlite::{params_from_iter, Connection};
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tempfile::TempPath;

/// Shorter than the time a request may take, so that this gets to say what went wrong.
const LOAD_LIMIT: Duration = Duration::from_secs(25);
const DELIMITERS: [u8; 4] = *b",;\t|";

/// CSV files copied into a temporary SQLite database, one table each. The files are only ever read.
pub struct Source {
    path: PathBuf,
    /// Found by looking at each file when it's `None`.
    delimiter: Option<u8>,
    header: Option<bool>,
    all_text: bool,
    loaded: Mutex<Option<(Stamp, Arc<TempPath>)>>,
}

type Stamp = Vec<(PathBuf, u64, Option<SystemTime>)>;

impl Source {
    pub fn new(settings: &Settings) -> Result<Self, String> {
        let delimiter = match settings.delimiter.as_str() {
            "" => None,
            "tab" => Some(b'\t'),
            other => match other.as_bytes() {
                [byte] => Some(*byte),
                _ => return Err("choose a single character as the delimiter".to_string()),
            },
        };
        Ok(Self {
            path: PathBuf::from(&settings.file),
            delimiter,
            header: match settings.header.as_str() {
                "yes" => Some(true),
                "no" => Some(false),
                _ => None,
            },
            all_text: settings.types == "text",
            loaded: Mutex::new(None),
        })
    }

    /// Reads the files the first time, and again on `refresh` if any of them changed.
    pub fn database(&self, refresh: bool) -> Result<Arc<TempPath>, String> {
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if let (Some((_, database)), false) = (&*loaded, refresh) {
            return Ok(database.clone());
        }
        let stamp = self.files()?;
        if let Some((known, database)) = &*loaded {
            if *known == stamp {
                return Ok(database.clone());
            }
        }
        let database = Arc::new(self.load(&stamp)?);
        *loaded = Some((stamp, database.clone()));
        Ok(database)
    }

    fn files(&self) -> Result<Stamp, String> {
        let failed = |e: std::io::Error| format!("{}: {e}", self.path.display());
        let mut paths = vec![self.path.clone()];
        if self.path.is_dir() {
            paths = std::fs::read_dir(&self.path)
                .and_then(|entries| entries.map(|e| Ok(e?.path())).collect())
                .map_err(failed)?;
            paths.retain(|path| {
                let extension = path.extension().unwrap_or_default().to_ascii_lowercase();
                path.is_file() && (extension == "csv" || extension == "tsv")
            });
            paths.sort();
            if paths.is_empty() {
                return Err(format!(
                    "There are no CSV files in {}.",
                    self.path.display()
                ));
            }
        } else if !self.path.is_file() {
            return Err(format!(
                "There is no file or folder at {}.",
                self.path.display()
            ));
        }
        paths
            .into_iter()
            .map(|path| {
                let about = std::fs::metadata(&path).map_err(failed)?;
                Ok((path, about.len(), about.modified().ok()))
            })
            .collect()
    }

    fn load(&self, files: &Stamp) -> Result<TempPath, String> {
        let deadline = Instant::now() + LOAD_LIMIT;
        // Only this user can read it, and it's deleted with the connection.
        let target = tempfile::Builder::new()
            .prefix("brrr-")
            .suffix(".db")
            .tempfile()
            .map_err(|e| e.to_string())?
            .into_temp_path();
        let mut conn = Connection::open(&target).map_err(|e| e.to_string())?;
        // Nothing here has to survive a crash.
        conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF")
            .map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut taken = HashSet::new();
        for (path, ..) in files {
            let stem = path.file_stem().unwrap_or_default().to_string_lossy();
            // SQLite keeps this prefix for itself.
            let reserved = stem.to_lowercase().starts_with("sqlite_");
            let table = unique(
                &format!("{}{stem}", if reserved { "_" } else { "" }),
                &mut taken,
            );
            self.load_file(&tx, path, &table, deadline)
                .map_err(|e| format!("{}: {e}", path.display()))?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        conn.close().map_err(|(_, e)| e.to_string())?;
        Ok(target)
    }

    fn load_file(
        &self,
        conn: &Connection,
        path: &Path,
        table: &str,
        deadline: Instant,
    ) -> Result<(), String> {
        let mut start = Vec::new();
        File::open(path)
            .and_then(|file| file.take(256 * 1024).read_to_end(&mut start))
            .map_err(|e| e.to_string())?;
        if start.starts_with(&[0xff, 0xfe]) || start.starts_with(&[0xfe, 0xff]) {
            return Err("this file is in UTF-16. Save it as UTF-8 first".to_string());
        }
        let delimiter = self.delimiter.unwrap_or_else(|| guess_delimiter(&start));
        let open = || -> Result<Reader<File>, String> {
            let mut options = ReaderBuilder::new();
            options
                .has_headers(false)
                .flexible(true)
                .delimiter(delimiter);
            options.from_path(path).map_err(|e| e.to_string())
        };
        let late = || {
            if Instant::now() < deadline {
                return Ok(());
            }
            Err("reading takes too long. Open fewer or smaller files".to_string())
        };

        // The first pass finds how wide the table is and what each column holds.
        let mut record = ByteRecord::new();
        let mut reader = open()?;
        let mut first: Vec<String> = Vec::new();
        if reader
            .read_byte_record(&mut record)
            .map_err(|e| e.to_string())?
        {
            first = record
                .iter()
                .map(|v| decode(v).trim().to_string())
                .collect();
        }
        let header = self.header.unwrap_or_else(|| looks_like_header(&first));
        let mut kinds = vec![Kind::default(); first.len()];
        let mut more = !first.is_empty();
        let mut skip = header;
        let mut count = 0_u64;
        while more {
            if !skip {
                kinds.resize(kinds.len().max(record.len()), Kind::default());
                for (kind, value) in kinds.iter_mut().zip(record.iter()) {
                    kind.see(value);
                }
            }
            skip = false;
            count += 1;
            if count.is_multiple_of(4096) {
                late()?;
            }
            more = reader
                .read_byte_record(&mut record)
                .map_err(|e| e.to_string())?;
        }
        if kinds.is_empty() {
            kinds.push(Kind::default());
        }
        if kinds.len() > 2000 {
            return Err(format!("{} columns are too many", kinds.len()));
        }

        let mut taken = HashSet::new();
        let columns: Vec<String> = kinds
            .iter()
            .enumerate()
            .map(|(i, kind)| {
                let given = first.get(i).filter(|name| header && !name.is_empty());
                let name = given.cloned().unwrap_or(format!("column_{}", i + 1));
                let kind = if self.all_text { "TEXT" } else { kind.name() };
                let name = unique(&name, &mut taken);
                format!("{} {kind}", identifier("sqlite", &name))
            })
            .collect();
        let table = identifier("sqlite", table);
        conn.execute(
            &format!("CREATE TABLE {table} ({})", columns.join(", ")),
            [],
        )
        .map_err(|e| e.to_string())?;

        let marks = vec!["?"; kinds.len()].join(", ");
        let mut insert = conn
            .prepare(&format!("INSERT INTO {table} VALUES ({marks})"))
            .map_err(|e| e.to_string())?;
        let mut reader = open()?;
        let mut skip = header;
        let mut count = 0_u64;
        while reader
            .read_byte_record(&mut record)
            .map_err(|e| e.to_string())?
        {
            if std::mem::take(&mut skip) {
                continue;
            }
            let values = (0..kinds.len()).map(|i| match record.get(i) {
                None | Some(b"") => None,
                Some(value) => Some(decode(value)),
            });
            insert
                .execute(params_from_iter(values))
                .map_err(|e| e.to_string())?;
            count += 1;
            if count.is_multiple_of(4096) {
                late()?;
            }
        }
        Ok(())
    }
}

/// What every value of a column has been so far. Only numbers that survive the conversion count, so
/// codes such as `007` or `12E5` stay text.
#[derive(Clone)]
struct Kind {
    seen: bool,
    integer: bool,
    real: bool,
}

impl Default for Kind {
    fn default() -> Self {
        Self {
            seen: false,
            integer: true,
            real: true,
        }
    }
}

impl Kind {
    fn see(&mut self, value: &[u8]) {
        if value.is_empty() || !(self.integer || self.real) {
            return;
        }
        self.seen = true;
        let text = std::str::from_utf8(value).unwrap_or_default();
        self.integer &= text.parse::<i64>().is_ok_and(|v| v.to_string() == text);
        self.real &= is_decimal(text);
    }

    fn name(&self) -> &'static str {
        match self {
            Self { seen: false, .. } => "TEXT",
            Self { integer: true, .. } => "INTEGER",
            Self { real: true, .. } => "REAL",
            _ => "TEXT",
        }
    }
}

fn is_decimal(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let (whole, fraction) = digits.split_once('.').unwrap_or((digits, "0"));
    let number = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    number(whole)
        && number(fraction)
        && (whole == "0" || !whole.starts_with('0'))
        // More digits than this don't fit a double.
        && whole.len() + fraction.len() <= 15
}

/// Exports often leave a name out or repeat one, but a number is hardly ever a name.
fn looks_like_header(first: &[String]) -> bool {
    let named = first.iter().filter(|name| !name.is_empty()).count();
    named * 2 >= first.len() && first.iter().all(|name| name.parse::<f64>().is_err())
}

/// The delimiter that splits the most lines into the same number of columns.
fn guess_delimiter(start: &[u8]) -> u8 {
    let score = |delimiter: u8| {
        let mut reader = ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter)
            .from_reader(start);
        let widths: Vec<usize> = reader
            .byte_records()
            .take(50)
            .map_while(Result::ok)
            .map(|record| record.len())
            .collect();
        let same = |width: usize| widths.iter().filter(|w| **w == width).count();
        let width = widths.iter().copied().max_by_key(|w| same(*w)).unwrap_or(0);
        if width < 2 {
            return (0, 0);
        }
        (same(width) * 100 / widths.len(), width)
    };
    let mut best = (DELIMITERS[0], score(DELIMITERS[0]));
    for delimiter in &DELIMITERS[1..] {
        let found = score(*delimiter);
        if found > best.1 {
            best = (*delimiter, found);
        }
    }
    best.0
}

/// Excel still saves CSV as Windows-1252 on many computers.
fn decode(value: &[u8]) -> String {
    const HIGH: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
    match std::str::from_utf8(value) {
        Ok(text) => text.trim_start_matches('\u{feff}').to_string(),
        Err(_) => value
            .iter()
            .map(|byte| match byte {
                0x80..=0x9f => HIGH.chars().nth(usize::from(byte - 0x80)).unwrap_or('?'),
                _ => char::from(*byte),
            })
            .collect(),
    }
}

/// SQLite ignores case in names, so `Name` and `name` can't both be used.
fn unique(name: &str, taken: &mut HashSet<String>) -> String {
    let mut chosen = name.to_string();
    let mut number = 1;
    while !taken.insert(chosen.to_lowercase()) {
        number += 1;
        chosen = format!("{name}_{number}");
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Server;
    use serde_json::{json, Value};

    async fn send(server: &Server, mut request: Value) -> Result<Value, String> {
        request["connection"] = json!("c");
        request["database"] = json!("main");
        request["schema"] = json!("main");
        server
            .handle(serde_json::from_value(request).unwrap())
            .await
    }

    async fn rows(server: &Server, query: &str) -> Value {
        let results = send(server, json!({"action": "run", "run": "r", "query": query})).await;
        results.unwrap()[0]["rows"].clone()
    }

    async fn connect(settings: Value) -> Result<Server, String> {
        let server = Server::new();
        let request = json!({"action": "connect", "driver": "csv", "settings": settings});
        send(&server, request).await?;
        Ok(server)
    }

    #[tokio::test]
    async fn a_folder_can_be_joined_and_reloaded_but_not_changed() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, text: &[u8]| std::fs::write(dir.path().join(name), text).unwrap();
        let customers = "\u{feff}\"id\",Name,name,,phone\r\n1,\"Ayu, \"\"A\"\"\",x,,0812\r\n2,Budi,\"two\nlines\",9,0813,extra\r\n";
        write("customers.csv", customers.as_bytes());
        write(
            "orders.TSV",
            b"customer\ttotal\tcode\n1\t10.50\t1E5\n1\t2\t2\n2\t\t3\n",
        );
        write("Orders.csv", b"caf\xe9;\x93q\x94\n1,5;2\n");
        write("notes.txt", b"ignored");
        let server = connect(json!({"file": dir.path()})).await.unwrap();

        let objects = send(&server, json!({"action": "objects"})).await.unwrap();
        let names: Vec<_> = objects
            .as_array()
            .unwrap()
            .iter()
            .map(|o| o["name"].clone())
            .collect();
        assert_eq!(names, ["customers", "Orders", "orders_2"]);
        assert_eq!(
            rows(&server, "SELECT * FROM customers").await,
            json!([
                ["1", "Ayu, \"A\"", "x", null, "0812", null],
                ["2", "Budi", "two\nlines", "9", "0813", "extra"]
            ])
        );
        let structure = send(
            &server,
            json!({"action": "structure", "object": "customers"}),
        )
        .await
        .unwrap();
        let columns: Vec<_> = structure["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| format!("{} {}", r[0].as_str().unwrap(), r[1].as_str().unwrap()))
            .collect();
        assert_eq!(
            columns,
            [
                "id INTEGER",
                "Name TEXT",
                "name_2 TEXT",
                "column_4 INTEGER",
                "phone TEXT",
                "column_6 TEXT"
            ]
        );
        assert_eq!(
            rows(&server, "SELECT c.name, sum(o.total), max(o.code) FROM customers c JOIN orders_2 o ON o.customer = c.id GROUP BY c.id").await,
            json!([["Ayu, \"A\"", "12.5", "2"], ["Budi", null, "3"]])
        );
        assert_eq!(
            rows(&server, "SELECT \"café\", \"“q”\" FROM Orders").await,
            json!([["1,5", "2"]])
        );

        // Neither the copy nor the files can be written to.
        for query in [
            "DELETE FROM customers",
            "CREATE TABLE x (y)",
            &format!(
                "ATTACH '{}' AS other; CREATE TABLE other.x (y)",
                dir.path().join("new.db").display()
            ),
        ] {
            assert!(send(
                &server,
                json!({"action": "run", "run": "w", "query": query})
            )
            .await
            .is_err());
        }
        assert!(!dir.path().join("new.db").exists());
        let edit =
            json!({"action": "apply", "object": "customers", "edits": [{"values": {"id": "3"}}]});
        assert!(send(&server, edit).await.unwrap_err().contains("read-only"));
        assert_eq!(
            std::fs::read(dir.path().join("customers.csv")).unwrap(),
            customers.as_bytes()
        );

        write("customers.csv", b"id,city\n7,Bandung\n");
        assert_eq!(
            rows(&server, "SELECT count(*) FROM customers").await,
            json!([["2"]])
        );
        send(&server, json!({"action": "objects"})).await.unwrap();
        assert_eq!(
            rows(&server, "SELECT * FROM customers").await,
            json!([["7", "Bandung"]])
        );
    }

    #[tokio::test]
    async fn detection_can_be_overridden() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sqlite_years.csv");
        std::fs::write(&path, "2023,2024\n1;x,2\n").unwrap();
        let table = "SELECT * FROM _sqlite_years";
        let server = connect(json!({"file": path})).await.unwrap();
        assert_eq!(
            rows(&server, table).await,
            json!([["2023", "2024"], ["1;x", "2"]])
        );
        let server = connect(json!({"file": path, "header": "yes", "types": "text"}))
            .await
            .unwrap();
        assert_eq!(
            rows(&server, "SELECT typeof(\"2024\") FROM _sqlite_years").await,
            json!([["text"]])
        );
        let server = connect(json!({"file": path, "delimiter": ";", "header": "no"}))
            .await
            .unwrap();
        assert_eq!(
            rows(&server, table).await,
            json!([["2023,2024", null], ["1", "x,2"]])
        );

        assert!(connect(json!({"file": dir.path().join("gone.csv")}))
            .await
            .is_err());
        std::fs::write(&path, b"\xff\xfea\0").unwrap();
        assert!(connect(json!({"file": path}))
            .await
            .err()
            .unwrap()
            .contains("UTF-16"));
        std::fs::write(&path, "").unwrap();
        let server = connect(json!({"file": path})).await.unwrap();
        assert_eq!(rows(&server, table).await, json!([]));
    }

    #[test]
    fn copies_are_deleted_with_their_connection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.csv");
        std::fs::write(&path, "id\n1\n").unwrap();
        let settings = Settings {
            file: path.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let source = Source::new(&settings).unwrap();
        let copy = source.database(false).unwrap().to_path_buf();
        assert!(copy.exists());
        drop(source);
        assert!(!copy.exists());
        assert!(path.exists());
    }

    #[test]
    fn only_lossless_numbers_become_numbers() {
        for text in ["0", "-1.5", "10.50", "123456789012.345"] {
            assert!(is_decimal(text), "{text}");
        }
        for text in [
            "007",
            "1e5",
            ".5",
            "5.",
            "+1",
            "1,5",
            "NaN",
            "12345678901234567.5",
            "-",
        ] {
            assert!(!is_decimal(text), "{text}");
        }
    }
}
