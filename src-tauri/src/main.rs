#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod mcp;
mod updater;

use brrr_engine::{
    redact_secrets, Config, Profile, ProfileSaveInput, ProfileStore, QueryStore, Reply, Request,
    SaveOutcome, SavedQuery, SavedTransfer, Server, Transfer, TransferStore,
};
use std::collections::BTreeMap;
use std::sync::Arc;
use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use updater::PendingUpdate;

struct AppState {
    server: Arc<Server>,
    profiles: Arc<ProfileStore>,
    queries: QueryStore,
    transfers: TransferStore,
}

impl AppState {
    async fn owner(&self, connection: &str) -> Result<Profile, String> {
        let profile = self.profiles.get_profile(connection).await;
        profile.ok_or_else(|| "Connection profile not found.".to_string())
    }
}

#[tauri::command]
async fn profile_safety(
    state: State<'_, AppState>,
    id: String,
    change: Option<brrr_engine::profiles::Safety>,
) -> Result<brrr_engine::profiles::Safety, String> {
    state.profiles.safety(&id, change).await
}

#[tauri::command]
async fn profiles_list(state: State<'_, AppState>) -> Result<Vec<Profile>, String> {
    Ok(state.profiles.list().await)
}

#[tauri::command]
async fn profiles_config(state: State<'_, AppState>, id: String) -> Result<Option<Config>, String> {
    Ok(state.profiles.read_config(&id).await)
}

#[tauri::command]
async fn profiles_save(
    app: AppHandle,
    state: State<'_, AppState>,
    profile: ProfileSaveInput,
) -> Result<SaveOutcome, String> {
    mcp::forget(&app, &profile.id).await;
    state.profiles.save(profile).await
}

#[tauri::command]
async fn profiles_arrange(
    state: State<'_, AppState>,
    folders: BTreeMap<String, Option<String>>,
) -> Result<(), String> {
    state.profiles.arrange(folders).await
}

#[tauri::command]
async fn profiles_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    mcp::forget(&app, &id).await;
    state.profiles.remove(&id).await?;
    state.queries.remove_all(&id)?;
    let _ = state
        .server
        .handle(Request {
            action: "disconnect".into(),
            connection: id,
            ..Default::default()
        })
        .await;
    Ok(())
}

#[tauri::command]
async fn queries_list(
    state: State<'_, AppState>,
    connection: String,
) -> Result<Vec<SavedQuery>, String> {
    state.queries.list(&state.owner(&connection).await?)
}

#[tauri::command]
async fn queries_read(
    state: State<'_, AppState>,
    connection: String,
    database: String,
    name: String,
) -> Result<String, String> {
    let owner = state.owner(&connection).await?;
    state.queries.read(&owner, &database, &name)
}

#[tauri::command]
async fn queries_save(
    state: State<'_, AppState>,
    connection: String,
    database: String,
    name: String,
    text: String,
    replace: bool,
) -> Result<bool, String> {
    let owner = state.owner(&connection).await?;
    state.queries.save(&owner, &database, &name, &text, replace)
}

#[tauri::command]
async fn queries_rename(
    state: State<'_, AppState>,
    connection: String,
    database: String,
    name: String,
    to: String,
) -> Result<(), String> {
    let owner = state.owner(&connection).await?;
    state.queries.rename(&owner, &database, &name, &to)
}

#[tauri::command]
async fn queries_remove(
    state: State<'_, AppState>,
    connection: String,
    database: String,
    name: String,
) -> Result<(), String> {
    let owner = state.owner(&connection).await?;
    state.queries.remove(&owner, &database, &name)
}

#[tauri::command]
async fn queries_move(
    state: State<'_, AppState>,
    connection: String,
    from: String,
    to: String,
) -> Result<(), String> {
    let owner = state.owner(&connection).await?;
    state.queries.move_database(&owner, &from, &to)
}

#[tauri::command]
async fn db_request(
    app: AppHandle,
    state: State<'_, AppState>,
    mut req: Request,
) -> Result<Reply, String> {
    if matches!(req.action.as_str(), "connect" | "disconnect") {
        mcp::forget(&app, &req.connection).await;
    }
    let mut raw_settings_map = None;
    let mut raw_uri = req.uri.clone();

    if req.action == "connect" && req.uri.is_empty() {
        let Some(profile) = state.profiles.get_profile(&req.connection).await else {
            return Ok(Reply::err("Connection profile not found."));
        };
        req.driver = profile.driver;
        let Some(config) = state.profiles.read_config(&profile.id).await else {
            return Ok(Reply::needs_uri());
        };
        raw_uri = config.uri.clone();
        req.uri = config.uri;
        if let Some(settings_map) = config.settings {
            raw_settings_map = Some(settings_map.clone());
            if let Ok(parsed) = serde_json::from_value(serde_json::Value::Object(settings_map)) {
                req.settings = parsed;
            }
        }
    }

    let should_redact = matches!(req.action.as_str(), "connect" | "test");

    match state.server.handle(req).await {
        Ok(data) => Ok(Reply::ok(data)),
        Err(err) => {
            let message = if should_redact {
                redact_secrets(&err, &raw_uri, raw_settings_map.as_ref())
            } else {
                err
            };
            Ok(Reply::err(message))
        }
    }
}

/// Runs for as long as it takes, and tells the UI how far it is.
#[tauri::command]
async fn transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    order: Transfer,
) -> Result<bool, String> {
    let report = |progress| {
        let _ = app.emit("transfer-progress", progress);
    };
    state.server.transfer(order, report).await
}

#[tauri::command]
async fn transfers_list(state: State<'_, AppState>) -> Result<Vec<SavedTransfer>, String> {
    state.transfers.list()
}

#[tauri::command]
async fn transfers_save(
    state: State<'_, AppState>,
    name: String,
    plan: serde_json::Value,
    replace: bool,
) -> Result<bool, String> {
    state.transfers.save(&name, plan, replace)
}

#[tauri::command]
async fn transfers_remove(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state.transfers.remove(&name)
}

#[tauri::command]
async fn pick_target(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(name)
        .add_filter("SQL", &["sql"])
        .save_file(move |file| {
            let path = file.and_then(|f| f.into_path().ok());
            let _ = tx.send(path.map(|p| p.to_string_lossy().into_owned()));
        });
    rx.await.map_err(|_| "save dialog cancelled".to_string())
}

#[tauri::command]
async fn pick_file(app: AppHandle, folder: bool) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let picked = move |file: Option<tauri_plugin_dialog::FilePath>| {
        let path = file
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned());
        let _ = tx.send(path);
    };
    if folder {
        app.dialog().file().pick_folder(picked);
    } else {
        app.dialog().file().pick_file(picked);
    }
    rx.await.map_err(|_| "file picker cancelled".to_string())
}

#[tauri::command]
async fn export_csv(app: AppHandle, csv: String) -> Result<bool, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name("brrr-results.csv")
        .add_filter("CSV", &["csv"])
        .save_file(move |file| {
            let path = file.and_then(|f| f.into_path().ok());
            let _ = tx.send(path);
        });
    let Some(path) = rx.await.map_err(|_| "save dialog cancelled".to_string())? else {
        return Ok(false);
    };
    std::fs::write(path, csv).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
fn window_action(window: WebviewWindow, action: String) -> Result<(), String> {
    match action.as_str() {
        "minimize" => window.minimize().map_err(|e| e.to_string()),
        "maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize().map_err(|e| e.to_string())
            } else {
                window.maximize().map_err(|e| e.to_string())
            }
        }
        "close" => window.close().map_err(|e| e.to_string()),
        // Closes without asking the UI again.
        "destroy" => window.destroy().map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

/// The Quit item that macOS provides ends the app right away. This one closes the window instead, so
/// the UI can ask about unsaved queries first.
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(own)) = menu.items()?.first() {
        own.remove_at(own.items()?.len().saturating_sub(1))?;
        let title = format!("Quit {}", app.package_info().name);
        own.append(&MenuItem::with_id(app, "quit", title, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("mcp")) {
        if mcp::cli().is_err() {
            eprintln!("Start Brrr and enable MCP in Preferences.");
            std::process::exit(1)
        }
        return;
    }
    let mut builder = tauri::Builder::default();
    if cfg!(target_os = "macos") {
        builder = builder.menu(app_menu).on_menu_event(|app, event| {
            if event.id() == "quit" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
        });
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let profiles = ProfileStore::load_sync(data_dir.join("connections.json"))
                .map_err(|e| std::io::Error::other(e))?;
            let profiles = Arc::new(profiles);
            app.manage(AppState {
                server: Arc::new(Server::with_profiles(profiles.clone())),
                profiles,
                queries: QueryStore::new(data_dir.join("queries")),
                transfers: TransferStore::new(data_dir.join("transfers.json")),
            });
            app.manage(PendingUpdate::default());
            mcp::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            profile_safety,
            mcp::mcp,
            mcp::agent_opened,
            profiles_list,
            profiles_config,
            profiles_save,
            profiles_arrange,
            profiles_remove,
            queries_list,
            queries_read,
            queries_save,
            queries_rename,
            queries_remove,
            queries_move,
            db_request,
            transfer,
            transfers_list,
            transfers_save,
            transfers_remove,
            pick_target,
            pick_file,
            export_csv,
            window_action,
            updater::app_version,
            updater::check_update,
            updater::install_update,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Brrr")
        .run(|app, event| {
            // The process ends right after this, without dropping any state.
            if matches!(event, RunEvent::Exit) {
                tauri::async_runtime::block_on(app.state::<AppState>().server.close_all());
            }
        });
}
