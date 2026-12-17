use std::path::PathBuf;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl};

use super::catalog::{profile_key, profile_path, service_url, session_key_from_accounts, validate_account_id, webview_label};
use super::win32::{attach_webview_permissions, browser_environment};
use super::{destroy_view, open_view, touch_account, WebviewManager, AUTOMATION_LABEL_PREFIX};
pub fn open_automation_session<R: Runtime>(app: &AppHandle<R>, account_id: String) -> Result<u16, String> {
    if !crate::automation_bridge::enabled() { return Err("External CDP automation is disabled. Enable FLOWPILOT_AUTOMATION_CDP=1 before starting Flowpilot.".into()); }
    validate_account_id(&account_id)?;
    let accounts = crate::account_store::load_accounts(app.clone())?
        .ok_or_else(|| "FlowPilot has no saved accounts".to_string())?;
    let is_flow_account = accounts.as_array().is_some_and(|rows| rows.iter().any(|row| {
        row.get("id").and_then(|value| value.as_str()) == Some(account_id.as_str())
            && row.get("service").and_then(|value| value.as_str()).unwrap_or("flow") == "flow"
    }));
    if !is_flow_account {
        return Err("The requested Google Flow account does not exist in FlowPilot".to_string());
    }

    let key = profile_key("flow", &account_id)?;
    let state = app.state::<WebviewManager>();
    let profile = profile_path(app, &key)?;
    let regular_label = webview_label(&key);
    if let Some(_webview) = app.get_webview(&regular_label) {
        // Attach to the existing page without navigating away from a user's project.
        // A hidden child stays hidden; opening automation must not overlay another service.
        touch_account(&state, &key)?;
        return state.automation_ports.lock().map_err(|_| "webview state unavailable".to_string())?
            .get(&key).copied()
            .ok_or_else(|| "The Flow WebView does not have an automation endpoint. Restart FlowPilot.".to_string());
    }

    let label = format!("{AUTOMATION_LABEL_PREFIX}-{key}");
    if let Some(window) = app.get_webview_window(&label) {

        window.show().map_err(|error| error.to_string())?;
        window.set_focus().map_err(|error| error.to_string())?;
        touch_account(&state, &key)?;
        return state.automation_ports.lock().map_err(|_| "webview state unavailable".to_string())?
            .get(&key).copied()
            .ok_or_else(|| "The Flow automation window has no registered endpoint. Restart FlowPilot.".to_string());
    }

    let (port, browser_args) = browser_environment(&state, &key)?.ok_or("Missing Flow environment")?;
    tauri::WebviewWindowBuilder::new(
        app,
        label.clone(),
        WebviewUrl::External(service_url("flow")?.parse().map_err(|_| "invalid Flow URL")?),
    )
    .data_directory(profile)
    .additional_browser_args(&browser_args)
    
    .title("Flowpilot: AutoPrompt session")
    .inner_size(1280.0, 800.0)
    .visible(true)
    .focused(true)
    .on_download(crate::native_downloads::handle)
    .on_navigation(|url| url.scheme() == "https" || url.scheme() == "blob")
    .build()
    .map_err(|error| error.to_string())?;
    if let Some(window) = app.get_webview_window(&label) {
        attach_webview_permissions(window.as_ref())?;
    }
    state.automation_ports.lock().map_err(|_| "webview state unavailable")?.insert(key.clone(), port);
    touch_account(&state, &key)?;
    Ok(port)
}

// Background jobs may only clean up the exact revision they borrowed; foreground
// touch_account calls invalidate older leases automatically.
pub struct BackgroundView {
    key: String,
    revision: u64,
    created: bool,
}

pub(super) fn background_view(state: &WebviewManager, key: String, created: bool) -> Result<BackgroundView, String> {
    let revision = state.cached_accounts.lock().map_err(|_| "webview state unavailable")?
        .get(&key).ok_or("background WebView is no longer open")?.revision;
    Ok(BackgroundView { key, revision, created })
}

pub(super) fn background_view_is_current(state: &WebviewManager, view: &BackgroundView) -> Result<bool, String> {
    Ok(state.cached_accounts.lock().map_err(|_| "webview state unavailable")?
        .get(&view.key).map(|entry| entry.revision) == Some(view.revision))
}

fn finish_background_view<R: Runtime>(app: &AppHandle<R>, view: BackgroundView) -> Result<(), String> {
    let state = app.state::<WebviewManager>();
    let _operation = state.operation.lock().map_err(|_| "webview state unavailable")?;
    if !background_view_is_current(&state, &view)? { return Ok(()); }
    if view.created { return destroy_view(app, &view.key); }
    let prefix = format!("{}-popup-", webview_label(&view.key));
    for (label, popup) in app.webview_windows() {
        if label.starts_with(&prefix) { popup.close().map_err(|error| error.to_string())?; }
    }
    Ok(())
}

// Bulk sharing only creates service WebViews that reference existing Flow
// directories. Never delete or clear a source profile during the batch.
pub fn begin_bulk_shared_login<R: Runtime>(
    app: &AppHandle<R>, account_id: String, service: String,
) -> Result<BackgroundView, String> {
    if service == "flow" { return Err("Bulk shared login needs a destination service".into()); }
    let key = profile_key(&service, &account_id)?;
    let accounts = crate::account_store::load_accounts(app.clone())?
        .ok_or("Account storage unavailable")?;
    let rows = accounts.as_array().ok_or("Invalid account storage")?;
    let account = rows.iter().find(|row|
        row.get("id").and_then(|v| v.as_str()) == Some(account_id.as_str()) &&
        row.get("service").and_then(|v| v.as_str()) == Some(service.as_str())
    ).ok_or("Linked destination account was not saved")?;
    let source_id = account.get("flowSessionId").and_then(|v| v.as_str())
        .ok_or("Account does not have a linked Flow session")?;
    let source_exists = rows.iter().any(|row|
        row.get("id").and_then(|v| v.as_str()) == Some(source_id) &&
        row.get("service").and_then(|v| v.as_str()).unwrap_or("flow") == "flow"
    );
    if !source_exists || !profile_path(app, &profile_key("flow", source_id)?)?.exists() {
        return Err("invalid_flow_session".into());
    }
    let created = app.get_webview(&webview_label(&key)).is_none();
    open_view(app, account_id, service, 0.0, 0.0, 980.0, 720.0, true)?;
    background_view(&app.state::<WebviewManager>(), key, created)
}

// Only evaluate our local, fixed scripts on the matching service or Google
// chooser. Remote pages never receive native Tauri capabilities or secrets.
pub fn evaluate_bulk_shared_login<R: Runtime>(
    app: &AppHandle<R>, account_id: String, service: String,
    expected_email: String, profile_name: String, signup_name: Option<String>,
    signup_name_ready: bool, click_enabled: bool,
) -> Result<Vec<std::sync::mpsc::Receiver<String>>, String> {
    let key = profile_key(&service, &account_id)?;
    let label = webview_label(&key);
    let mut responses = Vec::new();
    let mut evaluate = |view: &tauri::Webview<R>| -> Result<(), String> {
        let url = view.url().map_err(|e| e.to_string())?;
        if url.scheme() != "https" { return Ok(()); }
        let host = url.host_str().unwrap_or("");
        let google = host == "accounts.google.com";
        let allowed = match service.as_str() {
            "claude" => matches!(host, "claude.ai"),
            "chatgpt" => matches!(host, "chatgpt.com" | "auth.openai.com"),
            "leonardo" => matches!(host, "app.leonardo.ai" | "leonardo.ai"),
            "dola" => matches!(host, "www.dola.com" | "dola.com"),
            "migoo" => matches!(host, "migoo.ai" | "www.migoo.ai"),
            _ => false,
        };
        if !google && !allowed { return Ok(()); }
        let js = if google {
            include_str!("../bulk_shared_google_chooser.js")
                .replace("__FLOWPILOT_EXPECTED_EMAIL__", &serde_json::to_string(&expected_email).map_err(|e| e.to_string())?)
                .replace("__FLOWPILOT_CAN_CLICK__", "true")
        } else {
            include_str!("../bulk_shared_service_login.js")
                .replace("__FLOWPILOT_SERVICE__", &serde_json::to_string(&service).map_err(|e| e.to_string())?)
                .replace("__FLOWPILOT_PROFILE_NAME__", &serde_json::to_string(&profile_name).map_err(|e| e.to_string())?)
                .replace("__FLOWPILOT_GENERATED_NAME__", &serde_json::to_string(&signup_name).map_err(|e| e.to_string())?)
                .replace("__FLOWPILOT_SIGNUP_NAME_READY__", if signup_name_ready { "true" } else { "false" })
                .replace("__FLOWPILOT_CAN_CLICK__", if click_enabled { "true" } else { "false" })
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        view.eval_with_callback(js, move |result| {
            let _ = tx.send(result);
        }).map_err(|e| e.to_string())?;
        responses.push(rx);
        Ok(())
    };
    if let Some(view) = app.get_webview(&label) { evaluate(&view)?; }
    for (popup_label, popup) in app.webview_windows() {
        if popup_label.starts_with(&format!("{label}-popup-")) {
            evaluate(popup.as_ref())?;
        }
    }
    Ok(responses)
}

pub fn finish_bulk_shared_login<R: Runtime>(
    app: &AppHandle<R>, view: BackgroundView, preserve_attention_view: bool,
) -> Result<(), String> {
    if preserve_attention_view { return Ok(()); }
    finish_background_view(app, view)
}

const FLOW_CHECK_URL: &str = "https://flow.google.com/";

// A manual re-login scan opens at most one temporary profile at a time.
// Existing cached WebViews are reused without changing the active account.
pub fn begin_flow_profile_check<R: Runtime>(app: &AppHandle<R>, account_id: String) -> Result<Option<BackgroundView>, String> {
    let key = profile_key("flow", &account_id)?;
    let accounts = crate::account_store::load_accounts(app.clone())?
        .ok_or_else(|| "Account storage unavailable".to_string())?;
    let exists = accounts.as_array().is_some_and(|rows| rows.iter().any(|row| {
        row.get("id").and_then(|value| value.as_str()) == Some(account_id.as_str())
            && row.get("service").and_then(|value| value.as_str()).unwrap_or("flow") == "flow"
    }));
    if !exists { return Err("Google Flow profile not found".into()); }
    // Do not initiate a fresh login for profiles that have never been opened.
    if !profile_path(app, &key)?.exists() { return Ok(None); }
    let label = webview_label(&key);
    let created = app.get_webview(&label).is_none();
    if created {
        open_view(app, account_id, "flow".into(), 0.0, 0.0, 980.0, 720.0, true)?;
    }
    let webview = app.get_webview(&label).ok_or("Flow WebView was not created")?;
    webview.navigate(FLOW_CHECK_URL.parse().map_err(|_| "Invalid Flow check URL")?)
        .map_err(|error| error.to_string())?;
    background_view(&app.state::<WebviewManager>(), key, created).map(Some)
}

pub fn poll_flow_profile_check<R: Runtime>(app: &AppHandle<R>, account_id: String) -> Result<String, String> {
    let key = profile_key("flow", &account_id)?;
    let view = app.get_webview(&webview_label(&key)).ok_or("Flow WebView is no longer open")?;
    view.url().map(|url| url.to_string()).map_err(|error| error.to_string())
}

pub fn click_flow_relogin_entry<R: Runtime>(app: &AppHandle<R>, account_id: String) -> Result<(), String> {
    let key = profile_key("flow", &account_id)?;
    let view = app.get_webview(&webview_label(&key)).ok_or("Flow WebView is no longer open")?;
    let current = view.url().map_err(|error| error.to_string())?;
    if current.scheme() != "https" || current.host_str() != Some("flow.google.com") || current.path() != "/about" {
        return Err("Flow is not on the signed-out landing page".into());
    }
    // No password is ever used here; login proceeds through Google's ordinary OAuth UI.
    // Fail closed if Flow changes the landing-page button markup.
    view.eval(include_str!("../flow_landing_relogin.js")).map_err(|error| error.to_string())
}

pub fn finish_flow_profile_check<R: Runtime>(app: &AppHandle<R>, view: BackgroundView) -> Result<(), String> {
    if !view.created { return Ok(()); }
    finish_background_view(app, view)
}

pub(crate) fn flow_profile_dir_and_args<R: Runtime>(
    app: &AppHandle<R>,
    account_id: &str,
) -> Result<(PathBuf, Option<String>), String> {
    let key = profile_key("flow", account_id)?;
    // Release any cached workspace WebView for this profile so WebView2 does not conflict.
    let state = app.state::<WebviewManager>();
    let _operation = state.operation.lock().map_err(|_| "webview state unavailable")?;
    if app.get_webview(&webview_label(&key)).is_some() {
        destroy_view(app, &key)?;
    }
    let dir = profile_path(app, &key)?;
    let args = browser_environment(&state, &key)?.map(|(_, args)| args);
    Ok((dir, args))
}

// These operations run on the UI thread. Epochs reject stale queued preload work.

#[cfg(windows)]
pub(crate) fn validate_automation_profile(
    app: &AppHandle,
    service: &str,
    account: &str,
) -> Result<serde_json::Value, String> {
    let accounts = crate::account_store::load_accounts(app.clone())?
        .ok_or("No profiles are saved")?;
    let exists = accounts.as_array().is_some_and(|rows| rows.iter().any(|row| {
        row.get("id").and_then(|value| value.as_str()) == Some(account)
            && row.get("service").and_then(|value| value.as_str()).unwrap_or("flow") == service
    }));
    if !exists { return Err("The selected profile does not exist for this service".into()); }
    Ok(accounts)
}

#[cfg(windows)]
pub(crate) fn automation_profile_directory(
    app: &AppHandle,
    service: &str,
    account: &str,
) -> Result<(PathBuf, Option<String>), String> {
    let accounts = validate_automation_profile(app, service, account)?;
    let key = session_key_from_accounts(&accounts, service, account)?;
    let args = browser_environment(&app.state::<WebviewManager>(), &key)?.map(|(_, args)| args);
    Ok((profile_path(app, &key)?, args))
}


