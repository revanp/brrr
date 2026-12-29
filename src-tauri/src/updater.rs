use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[cfg(any(target_os = "macos", all(test, unix)))]
mod relaunch;

#[derive(Default)]
pub struct PendingUpdate(pub Mutex<Option<Update>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub stage: &'static str,
}

#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        body: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.0.lock().await = update;
    Ok(info)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<(), String> {
    let update = {
        let mut guard = pending.0.lock().await;
        match guard.take() {
            Some(u) => u,
            None => {
                let updater = app.updater().map_err(|e| e.to_string())?;
                updater
                    .check()
                    .await
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| "No update available.".to_string())?
            }
        }
    };

    #[cfg(target_os = "macos")]
    let bundle = {
        use tauri::Manager;
        let executable = tauri::process::current_binary(&app.env()).map_err(|e| e.to_string())?;
        executable
            .ancestors()
            .nth(3)
            .filter(|path| path.extension().is_some_and(|ext| ext == "app"))
            .ok_or("Open the installed Brrr.app to update it.")?
            .to_owned()
    };

    let mut downloaded: u64 = 0;
    let app_for_progress = app.clone();
    let app_for_finish = app.clone();

    update
        .download_and_install(
            move |chunk_length, content_length| {
                downloaded += chunk_length as u64;
                let _ = app_for_progress.emit(
                    "update-progress",
                    UpdateProgress {
                        downloaded,
                        total: content_length,
                        stage: "downloading",
                    },
                );
            },
            move || {
                let _ = app_for_finish.emit(
                    "update-progress",
                    UpdateProgress {
                        downloaded,
                        total: None,
                        stage: "installing",
                    },
                );
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    let _ = app.emit(
        "update-progress",
        UpdateProgress {
            downloaded,
            total: None,
            stage: "restarting",
        },
    );
    #[cfg(target_os = "macos")]
    {
        relaunch::relaunch(std::process::id(), "/usr/bin/open", &bundle)
            .spawn()
            .map_err(|e| format!("Update installed. Quit and reopen Brrr manually. ({e})"))?;
        app.exit(0);
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    app.restart()
}
