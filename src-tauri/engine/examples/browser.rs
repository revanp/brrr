//! Playwright's line-delimited IPC adapter. Each browser gets a disposable SQLite database.
use brrr_engine::{Reply, Request, Server};
use std::io::{self, BufRead};

#[tokio::main]
async fn main() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("demo.db");
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "CREATE TABLE authors(id INTEGER PRIMARY KEY,name TEXT);
             INSERT INTO authors VALUES(1,'Alice');
             CREATE TABLE articles(id INTEGER PRIMARY KEY,author INTEGER REFERENCES authors(id),title TEXT);
             INSERT INTO articles VALUES(5,1,'Title');
             CREATE TABLE notes(body TEXT);
             INSERT INTO notes VALUES ('winter');
             CREATE VIEW summary AS SELECT body FROM notes;",
        )
        .unwrap();
    let server = Server::new();
    for line in io::stdin().lock().lines() {
        let mut req: Request = serde_json::from_str(&line.unwrap()).unwrap();
        if matches!(req.action.as_str(), "connect" | "test") {
            assert_eq!(req.driver, "sqlite");
            assert!(req.uri.is_empty());
            req.settings.file = match req.settings.file.as_str() {
                "demo.db" => path.clone(),
                _ => dir.path().join("missing.db"),
            }
            .to_string_lossy()
            .into_owned();
        }
        let reply = match server.handle(req).await {
            Ok(data) => Reply::ok(data),
            Err(message) => Reply::err(message),
        };
        println!("{}", serde_json::to_string(&reply).unwrap());
    }
}
