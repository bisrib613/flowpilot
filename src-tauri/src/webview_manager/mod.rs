use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use crate::webview_health::ViewHealth;

use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl};

mod background;
mod cache;
mod catalog;
mod win32;

pub use background::{
    begin_bulk_shared_login, begin_flow_profile_check, click_flow_relogin_entry,
    evaluate_bulk_shared_login, finish_bulk_shared_login, finish_flow_profile_check,
    open_automation_session, poll_flow_profile_check,
};
pub(crate) use background::flow_profile_dir_and_args;
#[cfg(windows)]
pub(crate) use background::{automation_profile_directory, validate_automation_profile};
pub use cache::begin_clear_disk_cache;
pub use catalog::navigate_service_bookmark;
pub(crate) use catalog::{canonical_service_id, service_url, SUPPORTED_SERVICES};
pub(crate) use win32::{attach_popup_window_close_handler as attach_popup_close_handler, BASE_BROWSER_ARGS};

use catalog::{
    may_delete_session_directory, profile_key, profile_path, session_key,
    session_key_from_accounts, webview_label,
};
use win32::{
    attach_popup_window_close_handler, attach_view_health, attach_webview_permissions,
    browser_environment, flow_builder, sync_child_z_order,
};
const WEBVIEW_LABEL_PREFIX: &str = "flowpilot-service";
const AUTOMATION_LABEL_PREFIX: &str = "flowpilot-automation";


struct CachedView {
    revision: u64,
    health: Arc<ViewHealth>,
}

pub struct WebviewManager {
    active_account_id: Mutex<Option<String>>,
    cached_accounts: Mutex<HashMap<String, CachedView>>,
    usage_counter: Mutex<u64>,
    operation: Mutex<()>,
    preload_epoch: Mutex<u64>,
    browser_profile_ports: Mutex<HashMap<String, u16>>,
    automation_ports: Mutex<HashMap<String, u16>>,
}

impl Default for WebviewManager {
    fn default() -> Self {
        Self {
            active_account_id: Mutex::new(None),
            cached_accounts: Mutex::new(HashMap::new()),
            usage_counter: Mutex::new(0),
            operation: Mutex::new(()),
            preload_epoch: Mutex::new(0),
            browser_profile_ports: Mutex::new(HashMap::new()),
            automation_ports: Mutex::new(HashMap::new()),
        }
    }
}


fn touch_account(state: &WebviewManager, account_id: &str) -> Result<(), String> {
    let mut counter = state
        .usage_counter
        .lock()
        .map_err(|_| "webview state unavailable")?;
    *counter = counter.wrapping_add(1);
    let mut cached = state
        .cached_accounts
        .lock()
        .map_err(|_| "webview state unavailable")?;
    cached.entry(account_id.to_string())
        .and_modify(|entry| entry.revision = *counter)
        .or_insert_with(|| CachedView { revision: *counter, health: Arc::new(ViewHealth::default()) });
    Ok(())
}

fn cached_view_failed(state: &WebviewManager, key: &str) -> Result<bool, String> {
    Ok(state.cached_accounts.lock().map_err(|_| "webview state unavailable")?
        .get(key).is_some_and(|entry| entry.health.needs_recreate()))
}


fn validate_bounds(x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    if ![x, y, width, height].iter().all(|value| value.is_finite())
        || x < 0.0
        || y < 0.0
        || width <= 0.0
        || height <= 0.0
    {
        return Err("invalid WebView bounds".to_string());
    }
    Ok(())
}


pub fn open<R: Runtime>(
    app: &AppHandle<R>, account_id: String, service: String,
    x: f64, y: f64, width: f64, height: f64,
) -> Result<(), String> {
    open_view(app, account_id, service, x, y, width, height, false)
}

fn open_view<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    background: bool,
) -> Result<(), String> {
    let state = app.state::<WebviewManager>();
    let operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let key = profile_key(&service, &account_id)?;
    validate_bounds(x, y, width, height)?;
    let window = app
        .get_window("main")
        .ok_or_else(|| "main window not found".to_string())?;

    let requested_label = webview_label(&key);
    crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=open-request background={}", requested_label, background));
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if !background {
        if let Some(active_id) = active_account.as_deref() {
            if active_id != key {
                if let Some(webview) = app.get_webview(&webview_label(active_id)) {
                    webview.hide().map_err(|e| e.to_string())?;
                }
            }
        }
    }
    if cached_view_failed(&state, &key)? {
        if background {
            return Err("Cached WebView reported a native process failure; open this profile to recover it".into());
        }
        // Recovery is owned by the foreground open, outside the native callback.
        // Destroy only this controller; keep its cookies and profile directory.
        destroy_view(app, &key)?;
    }
    if let Some(webview) = app.get_webview(&requested_label) {
        if background { return Ok(()); }
        webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        webview.show().map_err(|e| e.to_string())?;
        // Lift the child HWND to the top of Z-order, nudge the WebView2 compositor
        // (WebView2Feedback #5673), and restore Windows input focus (wry's focus()
        // calls MoveFocus(PROGRAMMATIC) internally).
        sync_child_z_order(&webview, true);
        webview.set_focus().map_err(|error| error.to_string())?;
        crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=restored-focus-requested", requested_label));
        log_opened(app, &key);
        *state
            .active_account_id
            .lock()
            .map_err(|_| "webview state unavailable")? = Some(key.clone());
        touch_account(&state, &key)?;
        return Ok(());
    }

    let storage_key = session_key(app, &service, &account_id)?;
    let profile = profile_path(app, &storage_key)?;
    let url = WebviewUrl::External(
        service_url(&service)?
            .parse()
        .map_err(|_| "invalid service URL")?,
    );
    let popup_app = app.clone();
    let relogin_source_id = if service == "flow" { Some(account_id.clone()) } else { None };
    let popup_relogin_id = relogin_source_id.clone();
    let popup_prefix = format!("{requested_label}-popup-");
    let popup_profile = profile.clone();
    // Every WebView sharing the Flow directory must use identical browser arguments.
    let flow_environment = browser_environment(&state, &storage_key)?;
    let popup_flow_args = flow_environment.as_ref().map(|(_, args)| args.clone());
    #[allow(unused_mut)]
    let mut builder = if let Some((_, browser_args)) = &flow_environment {
        flow_builder(requested_label.clone(), url, profile, browser_args)
    } else {
        WebviewBuilder::new(requested_label.clone(), url)
            .data_directory(profile)
            .additional_browser_args(BASE_BROWSER_ARGS)
    }
        .focused(!background)
        .on_download(crate::native_downloads::handle)
        .on_page_load(move |webview, payload| {
            if let Some(id) = &relogin_source_id {
                crate::google_relogin::on_page_load(&webview, payload, id);
            }
        })
        .on_navigation(|url| url.scheme() == "https" || url.scheme() == "blob")
        .on_new_window(move |url, features| {
            if url.scheme() == "https" || url.scheme() == "blob" || url.as_str() == "about:blank" {
                // window_features retains the opener environment and OAuth popup relationship.
                let popup_builder = tauri::WebviewWindowBuilder::new(
                    &popup_app,
                    format!("{}{}", popup_prefix, uuid::Uuid::new_v4()),
                    WebviewUrl::External("about:blank".parse().expect("valid blank URL")),
                )
                .data_directory(popup_profile.clone())
                
                .window_features(features)
                .title("Flowpilot: service window")
                .on_page_load({
                    let flow_id = popup_relogin_id.clone();
                    move |webview, payload| {
                        if let Some(id) = &flow_id {
                            crate::google_relogin::on_page_load(webview.as_ref(), payload, id);
                        }
                    }
                })
                .on_download(crate::native_downloads::handle)
                .inner_size(520.0, 720.0)
                .on_navigation(|url| url.scheme() == "https" || url.scheme() == "blob" || url.as_str() == "about:blank")
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
                let popup = if let Some(browser_args) = &popup_flow_args {
                    popup_builder.additional_browser_args(browser_args).build()
                } else {
                    popup_builder.additional_browser_args(BASE_BROWSER_ARGS).build()
                };
                match popup {
                    Ok(window) => {
                        // Keep the opener relationship for Google OAuth and
                        // preserve the shared browser profile/cookies.
                        if let Err(error) = attach_webview_permissions(window.as_ref()) {
                            eprintln!("[flowpilot-webview] popup permission setup failed: {error}");
                        }
                        if let Err(error) = attach_popup_window_close_handler(&window) {
                            eprintln!("[flowpilot-webview] popup close setup failed: {error}");
                        }
                        return tauri::webview::NewWindowResponse::Create { window };
                    }
                    Err(error) => eprintln!("[flowpilot-webview] sign-in window failed: {error}"),
                }
            }
            tauri::webview::NewWindowResponse::Deny
        });
    #[cfg(all(windows, feature = "diag"))]
    {
        builder = builder.initialization_script(include_str!("../webview_interaction_diagnostics.js"));
    }
    let view = window
        .add_child(
            builder,
            tauri::LogicalPosition::new(if background { -10000.0 } else { x }, if background { -10000.0 } else { y }),
            tauri::LogicalSize::new(width, height),
        )
        .map_err(|e| e.to_string())?;
    let result = crate::webview_setup::initialize(|| -> Result<(), String> {
        // Track the child before fallible setup so a failed rollback still leaves
        // it discoverable by Close Current / Platform / All and the next eviction.
        touch_account(&state, &key)?;
        let health = state.cached_accounts.lock().map_err(|_| "webview state unavailable")?
            .get(&key).ok_or("new WebView is not tracked")?.health.clone();
        attach_view_health(&view, health)?;
        attach_webview_permissions(&view)?;
        if let Some((port, _)) = flow_environment {
            state.automation_ports.lock().map_err(|_| "webview state unavailable")?.insert(key.clone(), port);
        }

        #[cfg(all(windows, feature = "diag"))]
        {
            let diagnostic_label = requested_label.clone();
            view
                .with_webview(move |platform| {
                    if let Err(error) = crate::webview_diagnostics::attach(&platform.controller(), &platform.environment(), &diagnostic_label) {
                        crate::diagnostics::diag("InstrumentationAttachFailed", &format!("webview={} available=0", diagnostic_label));
                        eprintln!("[flowpilot-diag] native instrumentation unavailable: {error}");
                    }
                })
                .map_err(|e| e.to_string())?;
        }

        if background {
            view.hide().map_err(|e| e.to_string())?;
            sync_child_z_order(&view, false);
            crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=preloaded-hidden", requested_label));
            return Ok(());
        }
        // Match the cached-view path: ensure Z-order and native input focus on the
        // newly displayed service child.
        sync_child_z_order(&view, true);
        view.set_focus().map_err(|error| error.to_string())?;
        crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=created-focus-requested", requested_label));
        log_opened(app, &key);
        *state
            .active_account_id
            .lock()
            .map_err(|_| "webview state unavailable")? = Some(key.clone());
        Ok(())
    }, || destroy_view(app, &key));
    drop(operation);
    result
}


fn cancel_preloads(state: &WebviewManager) -> Result<u64, String> {
    let mut epoch = state.preload_epoch.lock().map_err(|_| "webview state unavailable")?;
    *epoch = epoch.wrapping_add(1);
    Ok(*epoch)
}

pub(crate) fn cancel_all_preloads<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    cancel_preloads(&app.state::<WebviewManager>()).map(|_| ())
}

fn destroy_view<R: Runtime>(app: &AppHandle<R>, key: &str) -> Result<(), String> {
    crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=destroy", webview_label(key)));
    let state = app.state::<WebviewManager>();
    let label = webview_label(key);
    if state.cached_accounts.lock().map_err(|_| "webview state unavailable")?.contains_key(key) {
        crate::activity_log::log("profile", "info", format!("Closed {}", profile_display(app, key)));
    }
    if let Ok(mut last) = LAST_OPENED.lock() {
        if last.as_deref() == Some(key) { *last = None; }
    }
    crate::native_downloads::clear_active(&label);
    for (popup_label, popup) in app.webview_windows() {
        if popup_label.starts_with(&format!("{label}-popup-")) { popup.close().map_err(|e| e.to_string())?; }
    }
    if let Some(webview) = app.get_webview(&label) { webview.close().map_err(|e| e.to_string())?; }
    if let Some(window) = app.get_webview_window(&format!("{AUTOMATION_LABEL_PREFIX}-{key}")) {
        window.destroy().map_err(|e| e.to_string())?;
    }
    state.cached_accounts.lock().map_err(|_| "webview state unavailable")?.remove(key);
    state.automation_ports.lock().map_err(|_| "webview state unavailable")?.remove(key);
    let mut active = state.active_account_id.lock().map_err(|_| "webview state unavailable")?;
    if active.as_deref() == Some(key) {
        *active = None;
    }
    Ok(())
}

fn destroy_views<R: Runtime>(app: &AppHandle<R>, service: Option<&str>, keep: &[String]) -> Result<(), String> {
    let state = app.state::<WebviewManager>();
    let keys: Vec<String> = state.cached_accounts.lock().map_err(|_| "webview state unavailable")?
        .keys().filter(|key| service.map_or(true, |s| key.starts_with(&format!("{s}-"))) && !keep.contains(key)).cloned().collect();
    for key in keys {
        if !keep.is_empty() && (crate::native_downloads::is_downloading(&webview_label(&key))
            || app.get_webview_window(&format!("{AUTOMATION_LABEL_PREFIX}-{key}")).is_some()) { continue; }
        destroy_view(app, &key)?;
    }
    Ok(())
}

/// Last profile reported as opened, so hiding and re-showing the same profile
/// (dialogs, bookmark manager) does not repeat the log line.
static LAST_OPENED: Mutex<Option<String>> = Mutex::new(None);

fn log_opened<R: Runtime>(app: &AppHandle<R>, key: &str) {
    let Ok(mut last) = LAST_OPENED.lock() else { return };
    if last.as_deref() == Some(key) { return; }
    *last = Some(key.to_string());
    drop(last);
    crate::activity_log::log("profile", "info", format!("Opened {}", profile_display(app, key)));
}

/// Display name for a profile key ("service-accountId"), used only in the
/// in-memory activity log.
fn profile_display<R: Runtime>(app: &AppHandle<R>, key: &str) -> String {
    let Some((service, account_id)) = key.split_once('-') else { return key.to_string() };
    let name = crate::account_store::load_accounts(app.clone()).ok().flatten().and_then(|accounts| {
        accounts.as_array()?.iter().find(|row| {
            row.get("id").and_then(|v| v.as_str()) == Some(account_id)
                && row.get("service").and_then(|v| v.as_str()).unwrap_or("flow") == service
        })?.get("name")?.as_str().map(str::to_string)
    });
    format!("{service} · {}", name.unwrap_or_else(|| account_id.to_string()))
}

pub fn prepare_workspace<R: Runtime>(app: &AppHandle<R>, account_id: String, service: String,
    x: f64, y: f64, width: f64, height: f64) -> Result<u64, String> {
    let state = app.state::<WebviewManager>();
    let keep = vec![profile_key(&service, &account_id)?];
    let epoch = cancel_preloads(&state)?;
    // Opened profiles stay cached until the user closes them (profile tab
    // context menu, Close current) or the LRU cap below is reached.
    let active = state.active_account_id.lock().map_err(|_| "webview state unavailable")?.clone();
    let (current, additional_needed, mut candidates) = {
        let cached = state.cached_accounts.lock().map_err(|_| "webview state unavailable")?;
        let additional = keep.iter().filter(|k| !cached.contains_key(*k)).count();
        let list: Vec<_> = cached
            .iter()
            .filter(|(key, _)| !keep.contains(key) && active.as_ref() != Some(*key)
                && !crate::native_downloads::is_downloading(&webview_label(key))
                && app.get_webview_window(&format!("{AUTOMATION_LABEL_PREFIX}-{key}")).is_none())
            .map(|(key, entry)| (key.clone(), entry.revision))
            .collect();
        (cached.len(), additional, list)
    };
    candidates.sort_by_key(|(_, revision)| *revision);
    for (key, _) in candidates.into_iter().take(current.saturating_add(additional_needed).saturating_sub(16)) {
        destroy_view(app, &key)?;
    }
    open(app, account_id, service, x, y, width, height)?;
    Ok(epoch)
}

/// Closes several profiles of one service (profile tab context menu). Views
/// that are downloading or driven by automation are skipped, not cancelled.
/// Returns the account ids that were skipped.
pub fn close_profiles<R: Runtime>(app: &AppHandle<R>, service: String, account_ids: Vec<String>) -> Result<Vec<String>, String> {
    if account_ids.len() > 500 { return Err("too many profiles".into()); }
    let state = app.state::<WebviewManager>();
    cancel_preloads(&state)?;
    let mut skipped = Vec::new();
    for id in account_ids {
        let key = profile_key(&service, &id)?;
        if !state.cached_accounts.lock().map_err(|_| "webview state unavailable")?.contains_key(&key) { continue; }
        if crate::native_downloads::is_downloading(&webview_label(&key))
            || app.get_webview_window(&format!("{AUTOMATION_LABEL_PREFIX}-{key}")).is_some()
        {
            skipped.push(id);
            continue;
        }
        destroy_view(app, &key)?;
    }
    Ok(skipped)
}

pub fn close_workspaces<R: Runtime>(app: &AppHandle<R>, service: Option<String>, account_id: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    {
        crate::automation::motion_runtime::cancel_for(service.as_deref(), account_id.as_deref());
        crate::automation::bulk_runtime::cancel_for(service.as_deref(), account_id.as_deref());
    }
    if let Some(s) = &service { service_url(s)?; }
    let target = match account_id {
        Some(id) => Some(profile_key(service.as_deref().ok_or("service required for profile close")?, &id)?),
        None => None,
    };
    cancel_preloads(&app.state::<WebviewManager>())?;
    match target {
        Some(key) => destroy_view(app, &key),
        None => destroy_views(app, service.as_deref(), &[]),
    }
}


pub fn hide<R: Runtime>(app: &AppHandle<R>, account_id: Option<String>, service: Option<String>) -> Result<(), String> {
    let state = app.state::<WebviewManager>();
    let operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if let Some(active_id) = active_account {
        let requested_key = match (account_id.as_deref(), service.as_deref()) {
            (Some(id), Some(service)) => Some(profile_key(service, id)?),
            _ => None,
        };
        if account_id
            .as_deref()
            .map_or(true, |_| requested_key.as_deref() == Some(active_id.as_str()))
        {
            cancel_preloads(&state)?;
            let label = webview_label(&active_id);
            let popup_prefix = format!("{label}-popup-");
            for (popup_label, popup) in app.webview_windows() {
                if popup_label.starts_with(&popup_prefix) {
                    let _ = popup.close();
                }
            }
            if let Some(webview) = app.get_webview(&label) {
                webview.hide().map_err(|e| e.to_string())?;
                crate::diagnostics::diag("WorkspaceLifecycle", &format!("webview={} action=hidden", label));
            }
            let mut active = state.active_account_id.lock().map_err(|_| "webview state unavailable")?;
            if active.as_deref() == Some(active_id.as_str()) {
                *active = None;
            }
        }
    }
    drop(operation);
    Ok(())
}

pub fn resize<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    validate_bounds(x, y, width, height)?;
    let key = profile_key(&service, &account_id)?;
    let state = app.state::<WebviewManager>();
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if active_account.as_deref() != Some(key.as_str()) {
        return Ok(());
    }
    if let Some(webview) = app.get_webview(&webview_label(&key)) {
        webview
            .set_position(tauri::LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        webview
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn remove<R: Runtime>(app: &AppHandle<R>, account_id: String, service: String) -> Result<bool, String> {
    let key = profile_key(&service, &account_id)?;
    let accounts = crate::account_store::load_accounts(app.clone())?.unwrap_or(serde_json::Value::Null);
    let storage_key = session_key_from_accounts(&accounts, &service, &account_id)?;
    let delete_directory = may_delete_session_directory(&accounts, &service, &account_id)?;
    if let Some(window) = app.get_webview_window(&format!("{AUTOMATION_LABEL_PREFIX}-{key}")) {
        window.destroy().map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    if crate::automation::browser::profile_in_use(&profile_path(app, &storage_key)?) {
        return Err("This profile has an active automation job. Stop that job before deleting it.".into());
    }
    let affected = vec![key.clone()];
    let state = app.state::<WebviewManager>();
    cancel_preloads(&state)?;
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    for affected_key in &affected {
        let label = webview_label(affected_key);
        let popup_prefix = format!("{label}-popup-");
        for (popup_label, popup) in app.webview_windows() {
            if popup_label.starts_with(&popup_prefix) {
                popup.close().map_err(|e| e.to_string())?;
            }
        }
        if let Some(webview) = app.get_webview(&label) {
            webview.close().map_err(|e| e.to_string())?;
        }
    }
    {
        let mut cached = state
            .cached_accounts
            .lock()
            .map_err(|_| "webview state unavailable")?;
        for affected_key in &affected { cached.remove(affected_key); }
    }
    {
        let mut active = state
            .active_account_id
            .lock()
            .map_err(|_| "webview state unavailable")?;
        if active.as_ref().is_some_and(|key| affected.contains(key)) {
            *active = None;
        }
    }

    let profile = profile_path(app, &storage_key)?;
    // Rename first: a failed metadata commit can restore the entire session.
    // Never recursively delete the live directory before its index is committed.
    let quarantine = profile.with_file_name(format!(".deleted-{}", uuid::Uuid::new_v4()));
    let moved = delete_directory && profile.exists();
    if moved { std::fs::rename(&profile, &quarantine).map_err(|e| format!("Session is still in use: {e}"))?; }
    if let Err(error) = crate::account_store::remove_index(app, &accounts, &account_id, &service) {
        if moved {
            std::fs::rename(&quarantine, &profile).map_err(|restore| format!("{error}; session recovery needed at {}: {restore}", quarantine.display()))?;
        }
        return Err(error);
    }
    state.automation_ports.lock().map_err(|_| "webview state unavailable")?.remove(&key);
    if service == "facebook" {
        // The profile is gone; its Page tokens must not outlive it.
        if let Err(error) = crate::facebook_pages::forget(app, &account_id) {
            eprintln!("[flowpilot] Facebook Page token cleanup failed: {error}");
        }
    }
    if moved {
        if let Err(error) = std::fs::remove_dir_all(&quarantine) {
            eprintln!("[flowpilot] Deleted profile cleanup deferred: {error}");
        }
    }
    Ok(true)
}

#[cfg(test)]
mod preload_tests {
    use super::{cancel_preloads, WebviewManager};

    #[test]
    fn cache_promotion_preserves_controller_failure_state() {
        use super::{cached_view_failed, touch_account};
        use crate::webview_health::Failure;
        let state = WebviewManager::default();
        touch_account(&state, "claude-a").unwrap();
        let health = state.cached_accounts.lock().unwrap().get("claude-a").unwrap().health.clone();
        health.record(Failure::Exited);
        touch_account(&state, "claude-a").unwrap();
        assert!(cached_view_failed(&state, "claude-a").unwrap());
        touch_account(&state, "claude-b").unwrap();
        assert!(!cached_view_failed(&state, "claude-b").unwrap());
    }

    #[test]
    fn replacing_a_failed_cache_entry_isolated_from_old_native_callbacks() {
        use super::{cached_view_failed, touch_account};
        use crate::webview_health::Failure;
        let state = WebviewManager::default();
        touch_account(&state, "claude-a").unwrap();
        let old_callback = state.cached_accounts.lock().unwrap().get("claude-a").unwrap().health.clone();
        old_callback.record(Failure::Exited);
        state.cached_accounts.lock().unwrap().remove("claude-a");
        touch_account(&state, "claude-a").unwrap();
        old_callback.record(Failure::Unresponsive);
        assert!(!cached_view_failed(&state, "claude-a").unwrap());
    }

    #[test]
    fn background_cleanup_lease_survives_only_until_the_view_is_reused() {
        use super::background::{background_view, background_view_is_current}; use super::touch_account;
        let state = WebviewManager::default();
        touch_account(&state, "chatgpt-a").unwrap();
        let batch = background_view(&state, "chatgpt-a".into(), true).unwrap();
        assert!(background_view_is_current(&state, &batch).unwrap());
        // Opening the batch-created view transfers it to the user. Switching
        // away again must not give the old background job ownership back.
        touch_account(&state, "chatgpt-a").unwrap();
        touch_account(&state, "claude-b").unwrap();
        assert!(!background_view_is_current(&state, &batch).unwrap());
        let borrowed = background_view(&state, "chatgpt-a".into(), false).unwrap();
        state.cached_accounts.lock().unwrap().remove("chatgpt-a");
        assert!(!background_view_is_current(&state, &borrowed).unwrap());
        // A replacement with the same account ID is a different revision.
        touch_account(&state, "chatgpt-a").unwrap();
        assert!(!background_view_is_current(&state, &batch).unwrap());
        assert!(!background_view_is_current(&state, &borrowed).unwrap());
    }

    #[test]
    fn bookmark_urls_are_limited_to_the_active_service_domain() {
        assert!(super::catalog::parse_bookmark_url("flow", "https://labs.google/fx/tools/flow/project/123").is_ok());
        assert!(super::catalog::parse_bookmark_url("flow", "https://flow.google.com/project/123").is_ok());
        assert!(super::catalog::parse_bookmark_url("flow", "https://flow.google.com/about").is_err());
        assert!(super::catalog::parse_bookmark_url("chatgpt", "https://chatgpt.com/c/123").is_ok());
        assert!(super::catalog::parse_bookmark_url("flow", "https://chatgpt.com/c/123").is_err());
        assert!(super::catalog::parse_bookmark_url("chatgpt", "https://labs.google/fx/tools/flow").is_err());
        assert!(super::catalog::parse_bookmark_url("chatgpt", "https://example.com/").is_err());
        assert!(super::catalog::parse_bookmark_url("chatgpt", "https://user:pass@chatgpt.com/c/123").is_err());
        assert!(super::catalog::parse_bookmark_url("shopee", "https://shopee.co.id/").is_ok());
        assert!(super::catalog::parse_bookmark_url("shopee", "https://affiliate.shopee.co.id/").is_ok());
        assert!(super::catalog::parse_bookmark_url("shopee", "https://seller.shopee.co.id/").is_ok());
        assert!(super::catalog::parse_bookmark_url("shopee", "https://shopee.co.id.evil.com/").is_err());
    }

    #[test]
    fn cancelling_advances_the_epoch() {
        let state = WebviewManager::default();
        let first = cancel_preloads(&state).unwrap();
        let closed = cancel_preloads(&state).unwrap();
        assert_ne!(first, closed);
        let reopened = cancel_preloads(&state).unwrap();
        assert_ne!(closed, reopened);
    }

    #[test]
    fn clear_profile_disk_cache_files_removes_only_caches_and_preserves_cookies_and_storage() {
        let root = std::env::temp_dir().join(format!("flowpilot-cache-test-{}", uuid::Uuid::new_v4()));
        let cache_files = [
            "EBWebView/Default/Cache/Cache_Data/data_0",
            "EBWebView/Default/Code Cache/js/abc",
            "EBWebView/Default/GPUCache/data_0",
            "EBWebView/Default/Service Worker/CacheStorage/entry",
            "EBWebView/GrShaderCache/shader",
        ];
        let preserved_files = [
            "EBWebView/Default/Network/Cookies",
            "EBWebView/Default/Local Storage/leveldb/000003.log",
            "EBWebView/Default/IndexedDB/site.indexeddb.leveldb/LOG",
            "EBWebView/Default/Preferences",
        ];
        for rel in cache_files.iter().chain(preserved_files.iter()) {
            let p = root.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"fixture").unwrap();
        }

        super::cache::clear_profile_disk_cache_files(&root);

        for rel in cache_files {
            assert!(!root.join(rel).exists(), "cache file should be removed: {rel}");
        }
        for rel in preserved_files {
            assert!(root.join(rel).is_file(), "auth/session file must be preserved: {rel}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}

