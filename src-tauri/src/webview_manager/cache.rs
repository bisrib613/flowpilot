use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime};

#[cfg(windows)]
use webview2_com::{
    ClearBrowsingDataCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile2, ICoreWebView2_13,
        COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
    },
};
#[cfg(windows)]
use windows::core::Interface;

use super::catalog::{profile_key, profile_path, session_key, session_key_from_accounts, webview_label};
use super::WebviewManager;
const CHROMIUM_DISK_CACHE_DIRS: &[&str] = &[
    "EBWebView/Default/Cache",
    "EBWebView/Default/Code Cache",
    "EBWebView/Default/GPUCache",
    "EBWebView/Default/Media Cache",
    "EBWebView/Default/DawnGraphiteCache",
    "EBWebView/Default/DawnWebGPUCache",
    "EBWebView/Default/Service Worker/CacheStorage",
    "EBWebView/Default/Service Worker/ScriptCache",
    "EBWebView/GrShaderCache",
    "EBWebView/GraphiteDawnCache",
    "EBWebView/ShaderCache",
];

fn remove_dir_best_effort(dir: &std::path::Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            remove_dir_best_effort(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
    let _ = std::fs::remove_dir(dir);
}

// Clear Chromium disk-cache directories directly on disk when no WebView2 process
// is running for this profile. Never touches Network/Cookies, Local Storage,
// IndexedDB, Session Storage, or Preferences so login sessions remain intact.
pub(super) fn clear_profile_disk_cache_files(profile_dir: &std::path::Path) {
    for rel in CHROMIUM_DISK_CACHE_DIRS {
        let target = profile_dir.join(rel);
        if target.is_dir() {
            remove_dir_best_effort(&target);
        }
    }
}

#[cfg(windows)]
fn find_live_webview_for_session<R: Runtime>(
    app: &AppHandle<R>,
    profile_key: &str,
    session_key: &str,
) -> Option<tauri::Webview<R>> {
    let regular_label = webview_label(profile_key);
    let shared_label = webview_label(session_key);
    if let Some(view) = app
        .get_webview(&regular_label)
        .or_else(|| app.get_webview(&shared_label))
    {
        return Some(view);
    }
    let accounts = crate::account_store::load_accounts(app.clone())
        .ok()
        .flatten()
        .unwrap_or(serde_json::Value::Null);
    if let Some(rows) = accounts.as_array() {
        for row in rows {
            let Some(id) = row.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let row_service = row.get("service").and_then(|v| v.as_str()).unwrap_or("flow");
            if session_key_from_accounts(&accounts, row_service, id).ok().as_deref() == Some(session_key) {
                if let Ok(row_key) = super::catalog::profile_key(row_service, id) {
                    if let Some(view) = app.get_webview(&webview_label(&row_key)) {
                        return Some(view);
                    }
                }
            }
        }
    }
    None
}

#[cfg(windows)]
fn begin_windows_disk_cache_clear<R: Runtime>(
    app: &AppHandle<R>,
    profile_key: &str,
    session_key: &str,
    profile: PathBuf,
) -> Result<std::sync::mpsc::Receiver<Result<(), String>>, String> {
    let live_webview = find_live_webview_for_session(app, profile_key, session_key);

    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let Some(target) = live_webview else {
        if crate::automation::browser::profile_in_use(&profile) {
            return Err("This profile is currently in use by an active automation or MCP browser session. Close that session before clearing cache.".into());
        }
        std::thread::spawn(move || {
            clear_profile_disk_cache_files(&profile);
            let _ = sender.send(Ok(()));
        });
        return Ok(receiver);
    };

    let scheduling_sender = sender.clone();
    let with_webview_result = target.with_webview(move |platform| {
        let start_result = (|| -> Result<(), String> {
            let native = unsafe { platform.controller().CoreWebView2() }
                .map_err(|e| e.to_string())?;
            let webview13 = native
                .cast::<ICoreWebView2_13>()
                .map_err(|e| e.to_string())?;
            let profile = unsafe { webview13.Profile() }.map_err(|e| e.to_string())?;
            let profile2 = profile
                .cast::<ICoreWebView2Profile2>()
                .map_err(|e| e.to_string())?;
            let completion = ClearBrowsingDataCompletedHandler::create(Box::new(
                move |result| {
                    let _ = sender.send(result.map_err(|e| e.to_string()));
                    Ok(())
                },
            ));
            unsafe {
                profile2.ClearBrowsingData(
                    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
                    &completion,
                )
            }
            .map_err(|e| e.to_string())
        })();

        if let Err(error) = start_result {
            let _ = scheduling_sender.send(Err(error));
        }
    });

    if let Err(error) = with_webview_result {
        return Err(error.to_string());
    }
    Ok(receiver)
}

pub fn begin_clear_disk_cache<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    service: String,
) -> Result<Option<std::sync::mpsc::Receiver<Result<(), String>>>, String> {
    let key = profile_key(&service, &account_id)?;
    let sess_key = session_key(app, &service, &account_id)?;
    let profile = profile_path(app, &sess_key)?;
    if !profile.exists() {
        return Ok(None);
    }

    #[cfg(windows)]
    {
        let state = app.state::<WebviewManager>();
        let _operation = state
            .operation
            .lock()
            .map_err(|_| "webview state unavailable")?;
        begin_windows_disk_cache_clear(app, &key, &sess_key, profile).map(Some)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, key, sess_key);
        Err("cache clearing is only supported on Windows".to_string())
    }
}
