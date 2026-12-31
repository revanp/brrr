use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

pub const ROW_LIMIT: usize = 500;
pub const PAGE_LIMIT: usize = 1000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Settings {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub db: String,
    #[serde(default, alias = "authSource", alias = "auth_source")]
    pub auth_source: String,
    #[serde(default)]
    pub timeout: u64,
    #[serde(default)]
    pub pool: usize,
    #[serde(default)]
    pub ssh: bool,
    #[serde(default, alias = "jumpHost", alias = "jump_host")]
    pub jump_host: String,
    #[serde(default, alias = "jumpPort", alias = "jump_port")]
    pub jump_port: String,
    #[serde(default, alias = "jumpUser", alias = "jump_user")]
    pub jump_user: String,
    #[serde(default)]
    pub method: String,
    #[serde(default, alias = "jumpPassword", alias = "jump_password")]
    pub jump_password: String,
    #[serde(default, alias = "keyFile", alias = "key_file")]
    pub key_file: String,
    #[serde(default)]
    pub passphrase: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default, alias = "tlsMode", alias = "tls_mode")]
    pub tls_mode: String,
    #[serde(default)]
    pub ca: String,
    #[serde(default)]
    pub cert: String,
    #[serde(default, alias = "certKey", alias = "cert_key")]
    pub cert_key: String,
    #[serde(default, alias = "serverName", alias = "server_name")]
    pub server_name: String,
    /// The path of a SQLite database, or of a CSV file or a folder with several.
    #[serde(default)]
    pub file: String,
    /// How to read CSV files. Whatever is empty is detected.
    #[serde(default)]
    pub delimiter: String,
    #[serde(default)]
    pub header: String,
    #[serde(default)]
    pub types: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RowEdit {
    #[serde(default)]
    pub before: Option<BTreeMap<String, Value>>,
    #[serde(default)]
    pub values: BTreeMap<String, Value>,
    /// Deletes the row that `before` describes.
    #[serde(default)]
    pub remove: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Order {
    pub column: String,
    #[serde(default)]
    pub descending: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Condition {
    pub column: String,
    pub operator: String,
    #[serde(default)]
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Request {
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub driver: String,
    #[serde(default)]
    pub uri: String,
    #[serde(default)]
    pub connection: String,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub object: String,
    #[serde(default)]
    pub query: String,
    /// Names a request so that a later "cancel" can stop it.
    #[serde(default)]
    pub run: String,
    #[serde(default)]
    pub session: String,
    #[serde(default)]
    pub sort: String,
    #[serde(default)]
    pub limit: usize,
    #[serde(default)]
    pub offset: i64,
    /// How "preview" sorts and filters a table.
    #[serde(default)]
    pub order: Option<Order>,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    /// Whether one matching condition is enough.
    #[serde(default)]
    pub any: bool,
    #[serde(default)]
    pub edits: Vec<RowEdit>,
    #[serde(default)]
    pub settings: Settings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entity {
    pub name: String,
    pub schema: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub types: Option<Vec<String>>,
    pub rows: Vec<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affected: Option<u64>,
    /// Full count when the driver drained more rows than the grid can display.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub returned: Option<u64>,
    pub more: bool,
}

impl QueryResult {
    pub fn empty(columns: Vec<String>) -> Self {
        Self {
            columns,
            types: None,
            rows: Vec::new(),
            affected: None,
            returned: None,
            more: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(rename = "needsURI", skip_serializing_if = "Option::is_none")]
    pub needs_uri: Option<bool>,
}

impl Reply {
    pub fn ok(data: Value) -> Self {
        Self {
            data: Some(data),
            error: None,
            needs_uri: None,
        }
    }

    pub fn err(msg: impl Into<String>) -> Self {
        Self {
            data: None,
            error: Some(msg.into()),
            needs_uri: None,
        }
    }

    pub fn needs_uri() -> Self {
        Self {
            data: None,
            error: None,
            needs_uri: Some(true),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub driver: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<serde_json::Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfileSaveInput {
    pub id: String,
    pub name: String,
    pub driver: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(default)]
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<serde_json::Map<String, Value>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedQuery {
    pub database: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SaveOutcome {
    pub persistent: bool,
}
