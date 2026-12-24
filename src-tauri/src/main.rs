#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod updater;

use brrr_engine::{
    redact_secrets, Config, Profile, ProfileSaveInput, ProfileStore, Reply, Request, SaveOutcome,
    Server,
};
use std::collections::BTreeMap;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use updater::PendingUpdate;

struct AppState {
    server: Arc<Server>,
    profiles: Arc<ProfileStore>,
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
    state: State<'_, AppState>,
    profile: ProfileSaveInput,
) -> Result<SaveOutcome, String> {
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
async fn profiles_remove(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.profiles.remove(&id).await?;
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
async fn db_request(state: State<'_, AppState>, mut req: Request) -> Result<Reply, String> {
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

#[tauri::command]
async fn pick_file(app: AppHandle, folder: bool) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let picked = move |file: Option<tauri_plugin_dialog::FilePath>| {
        let path = file.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned());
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
        _ => Ok(()),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let profiles = ProfileStore::load_sync(data_dir.join("connections.json"))
                .map_err(|e| std::io::Error::other(e))?;
            app.manage(AppState {
                server: Arc::new(Server::new()),
                profiles: Arc::new(profiles),
            });
            app.manage(PendingUpdate::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            profiles_list,
            profiles_config,
            profiles_save,
            profiles_arrange,
            profiles_remove,
            db_request,
            pick_file,
            export_csv,
            window_action,
            updater::app_version,
            updater::check_update,
            updater::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Brrr");
}
