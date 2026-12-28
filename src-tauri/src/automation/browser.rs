use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, LazyLock, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use tauri::{webview::DownloadEvent, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    },
    CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    PermissionRequestedEventHandler,
};
use windows::core::{PCWSTR, PWSTR};

use super::AutomationError;

/// Browser folders with an automation window, per service: Claude, Pinterest … use the folder of a Flow profile, and
/// their windows may be open next to Flow's. Two tasks of one service in one folder may not.
static ACTIVE_PROFILES: LazyLock<Mutex<HashSet<(PathBuf, String)>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

struct PendingDownload {
    target: PathBuf,
    done: mpsc::SyncSender<Result<PathBuf, String>>,
}

pub(crate) struct Browser {
    app: AppHandle,
    label: String,
    profile: (PathBuf, String),
    hosts: &'static [&'static str],
    download_slot: Arc<Mutex<Option<PendingDownload>>>,
    suggested_download_name: Arc<Mutex<Option<String>>>,
    /// Labels of popup windows opened by the page (open-host sessions only), oldest first.
    popups: Arc<Mutex<Vec<String>>>,
}

/// Hides FedCM so Google Identity Services falls back to its iframe and popup
/// flows, which automation can see and click; FedCM's account chooser is native
/// browser UI outside the page.
const DISABLE_FEDCM_SCRIPT: &str = r#"(() => { try { delete window.IdentityCredential; } catch (_) {} })();"#;

fn on_open_host(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "https" | "blob" | "http" | "about")
}

struct ProfileReservation {
    profile: Option<(PathBuf, String)>,
}

impl ProfileReservation {
    fn acquire(folder: PathBuf, service: &str) -> Result<Self, AutomationError> {
        let profile = (folder, service.trim().to_ascii_lowercase());
        if !ACTIVE_PROFILES.lock().map_err(failed)?.insert(profile.clone()) {
            return Err(failed("This browser profile already has an automation task"));
        }
        Ok(Self { profile: Some(profile) })
    }

    fn commit(mut self) -> (PathBuf, String) {
        self.profile.take().expect("reservation active")
    }
}

impl Drop for ProfileReservation {
    fn drop(&mut self) {
        if let Some(profile) = self.profile.take() {
            if let Ok(mut profiles) = ACTIVE_PROFILES.lock() {
                profiles.remove(&profile);
            }
        }
    }
}

fn attach_automation_permissions(window: &WebviewWindow, hosts: &'static [&'static str]) -> Result<(), AutomationError> {
    window.with_webview(move |platform| {
        let _ = (|| -> Result<(), String> {
            let native = unsafe { platform.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
            let mut token = Default::default();
            unsafe {
                native.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()); };
                        let mut kind = Default::default();
                        args.PermissionKind(&mut kind)?;
                        if kind != COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS {
                            return Ok(());
                        }
                        let mut raw_uri = PWSTR::null();
                        args.Uri(&mut raw_uri)?;
                        let uri = take_pwstr(raw_uri);
                        if let Ok(parsed) = uri.parse::<tauri::Url>() {
                            let allowed = if hosts.is_empty() {
                                matches!(parsed.scheme(), "https" | "blob")
                            } else {
                                parsed.scheme() == "https"
                                    && parsed.host_str().is_some_and(|h| {
                                        hosts.contains(&h) || h == "flow-content.google"
                                    })
                            };
                            if allowed {
                                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                )
            }
            .map_err(|e| e.to_string())
        })();
    }).map_err(failed)
}

pub(super) fn failed(error: impl ToString) -> AutomationError {
    AutomationError::Failed(error.to_string())
}

impl Browser {
    pub(super) fn open(
        app: &AppHandle,
        service: &str,
        account: &str,
        url: &str,
        hosts: &'static [&'static str],
    ) -> Result<Self, AutomationError> {
        Self::open_with_title(app, service, account, url, hosts, "FlowPilot - Motion Control Automation")
    }

    pub(crate) fn open_with_title(
        app: &AppHandle,
        service: &str,
        account: &str,
        url: &str,
        hosts: &'static [&'static str],
        title: &str,
    ) -> Result<Self, AutomationError> {
        let app = app.clone();
        let service = service.to_owned();
        let account = account.to_owned();
        let title = title.to_owned();
        let url: tauri::Url = url.parse().map_err(failed)?;
        Self::dispatch(&app.clone(), move || {
            let (profile, args) =
                crate::webview_manager::automation_profile_directory(&app, &service, &account)
                    .map_err(failed)?;
            let reservation = ProfileReservation::acquire(profile.clone(), &service)?;
            let label = format!("flowpilot-job-{}", uuid::Uuid::new_v4());
            let allow_any_host = hosts.is_empty();
            let download_slot = Arc::new(Mutex::new(None::<PendingDownload>));
            let dl_slot = download_slot.clone();
            let suggested_download_name = Arc::new(Mutex::new(None::<String>));
            let dl_name_slot = suggested_download_name.clone();
            let builder = WebviewWindowBuilder::new(
                &app,
                label.clone(),
                WebviewUrl::External(url),
            )
            .data_directory(profile.clone())
            .inner_size(1280.0, 800.0)
            .title(title)
            .visible(true)
            .focused(true)
            .on_download(move |webview, event| {
                let Ok(mut guard) = dl_slot.lock() else { return false; };
                if guard.is_some() {
                    match event {
                        DownloadEvent::Requested { destination, .. } => {
                            if let Some(pending) = guard.as_ref() {
                                if let Some(name) = destination
                                    .file_name()
                                    .and_then(|n| n.to_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    if let Ok(mut name_guard) = dl_name_slot.lock() {
                                        *name_guard = Some(name.to_string());
                                    }
                                }
                                *destination = pending.target.clone();
                                true
                            } else {
                                false
                            }
                        }
                        DownloadEvent::Finished { path, success, .. } => {
                            if let Some(pending) = guard.take() {
                                let res = if success {
                                    Ok(path.unwrap_or(pending.target))
                                } else {
                                    Err("Browser download failed or was cancelled".to_string())
                                };
                                let _ = pending.done.send(res);
                            }
                            true
                        }
                        _ => true,
                    }
                } else if allow_any_host {
                    drop(guard);
                    crate::native_downloads::handle(webview, event)
                } else {
                    false
                }
            });
            let builder = builder.on_navigation(move |url| {
                url.scheme() == "https"
                    || url.scheme() == "blob"
                    || (allow_any_host && (url.scheme() == "http" || url.scheme() == "about"))
            });
            let popups = Arc::new(Mutex::new(Vec::<String>::new()));
            let builder = if allow_any_host {
                // Open-host (MCP) sessions: keep popups such as "Continue with Google"
                // as tracked windows the tools can drive, instead of untracked
                // native WebView2 windows.
                let popup_app = app.clone();
                let popup_profile = profile.clone();
                let popup_args = args.clone();
                let popup_list = popups.clone();
                let popup_prefix = format!("{label}-popup-");
                builder
                    .initialization_script_for_all_frames(DISABLE_FEDCM_SCRIPT)
                    .on_new_window(move |url, features| {
                        if !on_open_host(&url) {
                            return tauri::webview::NewWindowResponse::Deny;
                        }
                        let popup_label = format!("{popup_prefix}{}", uuid::Uuid::new_v4().simple());
                        let popup_builder = WebviewWindowBuilder::new(
                            &popup_app,
                            popup_label.clone(),
                            WebviewUrl::External("about:blank".parse().expect("valid blank URL")),
                        )
                        .data_directory(popup_profile.clone())
                        // Keeps the opener relationship OAuth popups rely on.
                        .window_features(features)
                        .title("Flowpilot MCP: popup")
                        .inner_size(520.0, 720.0)
                        .initialization_script_for_all_frames(DISABLE_FEDCM_SCRIPT)
                        .on_navigation(on_open_host)
                        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                        .additional_browser_args(
                            popup_args
                                .as_deref()
                                .unwrap_or(crate::webview_manager::BASE_BROWSER_ARGS),
                        );
                        match popup_builder.build() {
                            Ok(window) => {
                                if let Err(error) =
                                    crate::webview_manager::attach_popup_close_handler(&window)
                                {
                                    eprintln!("[flowpilot-automation] popup close setup failed: {error}");
                                }
                                if let Ok(mut list) = popup_list.lock() {
                                    list.push(popup_label);
                                }
                                tauri::webview::NewWindowResponse::Create { window }
                            }
                            Err(error) => {
                                eprintln!("[flowpilot-automation] popup window failed: {error}");
                                tauri::webview::NewWindowResponse::Deny
                            }
                        }
                    })
            } else {
                builder
            };
            let builder = match &args {
                Some(args) => builder.additional_browser_args(args),
                None => builder.additional_browser_args(crate::webview_manager::BASE_BROWSER_ARGS),
            };
            let window = builder.build().map_err(failed)?;
            let _ = attach_automation_permissions(&window, hosts);
            let committed_profile = reservation.commit();
            Ok(Self {
                app,
                label,
                profile: committed_profile,
                hosts,
                download_slot,
                suggested_download_name,
                popups,
            })
        })
    }

    /// Label of the window commands go to: the newest popup still open, else the main window.
    fn active_label(&self) -> String {
        let Ok(mut list) = self.popups.lock() else {
            return self.label.clone();
        };
        list.retain(|label| self.app.get_webview_window(label).is_some());
        list.last().cloned().unwrap_or_else(|| self.label.clone())
    }

    /// "popup" while a page-opened popup receives commands, else "main".
    pub(crate) fn active_window_kind(&self) -> &'static str {
        if self.active_label() == self.label { "main" } else { "popup" }
    }

    /// Number of popup windows still open (always 0 for fixed-host sessions).
    pub(crate) fn open_popup_count(&self) -> usize {
        let Ok(mut list) = self.popups.lock() else { return 0; };
        list.retain(|label| self.app.get_webview_window(label).is_some());
        list.len()
    }

    /// Closes the newest open popup, returning whether one was closed.
    pub(crate) fn close_active_popup(&self) -> Result<bool, AutomationError> {
        let label = self.active_label();
        if label == self.label {
            return Ok(false);
        }
        let app = self.app.clone();
        Self::dispatch(&self.app, move || {
            if let Some(window) = app.get_webview_window(&label) {
                window.destroy().map_err(failed)?;
            }
            Ok(())
        })?;
        Ok(true)
    }

    pub(super) fn begin_download(&self, target: PathBuf) -> Result<mpsc::Receiver<Result<PathBuf, String>>, AutomationError> {
        let (tx, rx) = mpsc::sync_channel(1);
        if let Ok(mut name_guard) = self.suggested_download_name.lock() {
            *name_guard = None;
        }
        let mut guard = self.download_slot.lock().map_err(failed)?;
        *guard = Some(PendingDownload { target, done: tx });
        Ok(rx)
    }

    pub(super) fn take_suggested_download_name(&self) -> Option<String> {
        self.suggested_download_name
            .lock()
            .ok()
            .and_then(|mut g| g.take())
    }

    pub(super) fn clear_download(&self) {
        if let Ok(mut guard) = self.download_slot.lock() {
            *guard = None;
        }
    }

    fn dispatch<T: Send + 'static>(
        app: &AppHandle,
        work: impl FnOnce() -> Result<T, AutomationError> + Send + 'static,
    ) -> Result<T, AutomationError> {
        let (sender, receiver) = mpsc::sync_channel(1);
        let cancelled = Arc::new(AtomicBool::new(false));
        let abandoned = cancelled.clone();
        app.run_on_main_thread(move || {
            if !abandoned.load(Ordering::Acquire) {
                let _ = sender.send(work());
            }
        })
        .map_err(failed)?;
        receiver
            .recv_timeout(Duration::from_secs(20))
            .map_err(|error| {
                cancelled.store(true, Ordering::Release);
                failed(error)
            })?
    }

    pub(super) fn wait_for_navigation(&self) -> Result<(), AutomationError> {
        let deadline = Instant::now() + Duration::from_secs(35);
        loop {
            if self.hosts.contains(&"flow.google.com") {
                super::motion_runtime::check_cancelled()?;
                super::bulk_runtime::check_cancelled()?;
                super::batch_runtime::check_cancelled()?;
            }
            let app = self.app.clone();
            let label = self.label.clone();
            let url = Self::dispatch(&self.app, move || {
                app.get_webview_window(&label)
                    .ok_or_else(|| failed("Automation window closed"))?
                    .url().map_err(failed)
            })?;
            match url.host_str() {
                Some(host) if url.scheme() == "https" && self.hosts.contains(&host) => return Ok(()),
                Some("accounts.google.com") if url.scheme() == "https" => {
                    return Err(AutomationError::LoginRequired);
                }
                _ if Instant::now() < deadline => thread::sleep(Duration::from_millis(350)),
                _ => return Err(failed("Automation page did not reach the expected service")),
            }
        }
    }

    fn cdp(&self, method: &'static str, params: Value) -> Result<Value, AutomationError> {
        self.cdp_timeout(method, params, 25)
    }

    fn cdp_timeout(&self, method: &'static str, params: Value, timeout_secs: u64) -> Result<Value, AutomationError> {
        let app = self.app.clone();
        let label = self.active_label();
        let hosts = self.hosts;
        let (sender, receiver) = mpsc::sync_channel(1);
        Self::dispatch(&self.app, move || {
            let window = app
                .get_webview_window(&label)
                .ok_or_else(|| failed("Automation window closed"))?;
            let url = window.url().map_err(failed)?;
            if !hosts.is_empty()
                && (url.scheme() != "https" || !url.host_str().is_some_and(|host| hosts.contains(&host)))
            {
                return Err(if url.scheme() == "https" && url.host_str() == Some("accounts.google.com") {
                    AutomationError::LoginRequired
                } else {
                    failed("Automation navigated away from the expected service")
                });
            }
            let errors = sender.clone();
            window
                .with_webview(move |platform| {
                    let start = (|| {
                        let native =
                            unsafe { platform.controller().CoreWebView2() }.map_err(failed)?;
                        let method: Vec<u16> = method.encode_utf16().chain([0]).collect();
                        let params: Vec<u16> =
                            params.to_string().encode_utf16().chain([0]).collect();
                        let callback = CallDevToolsProtocolMethodCompletedHandler::create(
                            Box::new(move |status, body| {
                                let result = status
                                    .map_err(failed)
                                    .and_then(|()| serde_json::from_str(&body).map_err(failed));
                                let _ = sender.send(result);
                                Ok(())
                            }),
                        );
                        unsafe {
                            native.CallDevToolsProtocolMethod(
                                PCWSTR(method.as_ptr()),
                                PCWSTR(params.as_ptr()),
                                &callback,
                            )
                        }
                        .map_err(failed)
                    })();
                    if let Err(error) = start {
                        let _ = errors.send(Err(error));
                    }
                })
                .map_err(failed)
        })?;
        receiver
            .recv_timeout(Duration::from_secs(timeout_secs))
            .map_err(failed)?
    }

    pub(crate) fn eval(&self, expression: &str) -> Result<Value, AutomationError> {
        self.eval_timeout(expression, 25)
    }

    pub(crate) fn eval_timeout(&self, expression: &str, timeout_secs: u64) -> Result<Value, AutomationError> {
        let expression = if self.hosts.is_empty() {
            format!("(() => {{ return ({expression}); }})()")
        } else {
            let allowed = json!(self.hosts);
            format!("(() => {{ if (location.protocol !== 'https:' || !{allowed}.includes(location.hostname)) throw Error('Unexpected page'); return ({expression}); }})()")
        };
        let result = self.cdp_timeout(
            "Runtime.evaluate",
            json!({
                "expression": expression, "returnByValue": true, "awaitPromise": true
            }),
            timeout_secs,
        )?;
        if result.get("exceptionDetails").is_some() {
            return Err(failed(
                result["exceptionDetails"]["exception"]["description"]
                    .as_str()
                    .unwrap_or("Browser script failed"),
            ));
        }
        Ok(result["result"]["value"].clone())
    }

    pub(super) fn wait(&self, expression: &str, seconds: u64) -> Result<Value, AutomationError> {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        loop {
            if self.hosts.contains(&"flow.google.com") {
                super::motion_runtime::check_cancelled()?;
                super::bulk_runtime::check_cancelled()?;
                super::batch_runtime::check_cancelled()?;
            }
            let value = self.eval(expression)?;
            if !matches!(value, Value::Null | Value::Bool(false)) {
                return Ok(value);
            }
            if Instant::now() >= deadline {
                return Err(failed("Timed out waiting for the platform"));
            }
            thread::sleep(Duration::from_millis(350));
        }
    }

    pub(super) fn intercept_file_chooser(&self) -> Result<(), AutomationError> {
        self.cdp(
            "Page.setInterceptFileChooserDialog",
            json!({"enabled": true}),
        )
        .map(|_| ())
    }

    pub(super) fn upload_from_chooser(
        &self,
        path: &Path,
        click_upload: impl FnOnce() -> Result<(), AutomationError>,
        upload_trace: &str,
        pointer_fallback: &str,
        approve_consent: &str,
    ) -> Result<(), AutomationError> {
        self.upload_files_from_chooser(
            &[path],
            click_upload,
            upload_trace,
            pointer_fallback,
            approve_consent,
        )
    }

    pub(super) fn upload_files_from_chooser(
        &self,
        paths: &[&Path],
        click_upload: impl FnOnce() -> Result<(), AutomationError>,
        upload_trace: &str,
        pointer_fallback: &str,
        approve_consent: &str,
    ) -> Result<(), AutomationError> {
        if paths.is_empty() {
            return Ok(());
        }
        let mut resolved = Vec::with_capacity(paths.len());
        for path in paths {
            resolved.push(local_file(path)?);
        }
        let (events, pending) = mpsc::channel();
        let token = self.chooser_listener(Some(events), 0)?;
        let result = (|| {
            self.cdp("Page.enable", json!({}))?;
            self.intercept_file_chooser()?;
            click_upload()?;
            let started = Instant::now();
            let mut tried_pointer = false;
            let node = loop {
                if self.hosts.contains(&"flow.google.com") {
                    super::motion_runtime::check_cancelled()?;
                    super::bulk_runtime::check_cancelled()?;
                }
                match pending.recv_timeout(Duration::from_millis(500)) {
                    Ok(event) => break event?,
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err(failed("Flow upload: WebView2 chooser listener disconnected"));
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let trace = self.eval(upload_trace)?;
                        if trace["consent"] == true {
                            let _ = self.eval(approve_consent);
                        } else if !tried_pointer && started.elapsed() >= Duration::from_millis(1000) {
                            tried_pointer = true;
                            if trace["click"].as_str() == Some("none") {
                                let point = self.eval(pointer_fallback)?;
                                if point.is_object() {
                                    self.click_at(&point)?;
                                }
                            }
                        }
                        if started.elapsed() >= Duration::from_secs(25) {
                            return Err(failed(format!(
                                "Flow upload: WebView2 did not report a file chooser within 25 seconds; observed state: {trace}"
                            )));
                        }
                    }
                }
            };
            self.cdp("DOM.setFileInputFiles", json!({"backendNodeId": node, "files": resolved}))
                .map_err(|error| match error {
                    AutomationError::Failed(message) => failed(format!("Flow upload: could not set files on the chooser: {message}")),
                    other => other,
                })?;
            Ok(())
        })();
        let remove = self.chooser_listener(None, token).map(|_| ());
        let reset = self.cdp("Page.setInterceptFileChooserDialog", json!({"enabled": false})).map(|_| ());
        result?;
        remove?;
        reset
    }

    pub(super) fn press_key(&self, key: &str, code: &str, vk: u32) -> Result<(), AutomationError> {
        self.cdp("Input.dispatchKeyEvent", json!({
            "type": "rawKeyDown", "key": key, "code": code,
            "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk
        }))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(35, 85)));
        self.cdp("Input.dispatchKeyEvent", json!({
            "type": "keyUp", "key": key, "code": code,
            "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk
        }))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(30, 70)));
        Ok(())
    }

    pub(super) fn press_enter(&self) -> Result<(), AutomationError> {
        self.press_key("Enter", "Enter", 13)
    }

    pub(super) fn press_escape(&self) -> Result<(), AutomationError> {
        self.press_key("Escape", "Escape", 27)
    }

    pub(super) fn hover_at(&self, point: &Value) -> Result<(), AutomationError> {
        let x = point["x"].as_f64().filter(|x| x.is_finite())
            .ok_or_else(|| failed("Flow hover: invalid target position"))?;
        let y = point["y"].as_f64().filter(|y| y.is_finite())
            .ok_or_else(|| failed("Flow hover: invalid target position"))?;
        let ax = (x - super::pacing::jitter_ms(3, 10) as f64).max(0.0);
        let ay = (y - super::pacing::jitter_ms(3, 10) as f64).max(0.0);
        self.cdp("Input.dispatchMouseEvent", json!({
            "type": "mouseMoved", "x": ax, "y": ay
        }))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(40, 85)));
        self.cdp("Input.dispatchMouseEvent", json!({
            "type": "mouseMoved", "x": x, "y": y
        })).map(|_| ())
    }

    pub(crate) fn click_at(&self, point: &Value) -> Result<(), AutomationError> {
        if point["alreadyOpen"].as_bool() == Some(true) {
            return Ok(());
        }
        let x = point["x"].as_f64().filter(|x| x.is_finite())
            .ok_or_else(|| failed("Flow upload: invalid button position"))?;
        let y = point["y"].as_f64().filter(|y| y.is_finite())
            .ok_or_else(|| failed("Flow upload: invalid button position"))?;
        let ox = (super::pacing::jitter_ms(0, 300) as f64 / 100.0) - 1.5;
        let oy = (super::pacing::jitter_ms(0, 300) as f64 / 100.0) - 1.5;
        let cx = (x + ox).max(0.0);
        let cy = (y + oy).max(0.0);
        self.hover_at(&json!({"x": cx, "y": cy}))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(60, 140)));
        self.cdp("Input.dispatchMouseEvent", json!({
            "type": "mousePressed", "x": cx, "y": cy, "button": "left", "buttons": 1, "clickCount": 1
        }))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(45, 115)));
        self.cdp("Input.dispatchMouseEvent", json!({
            "type": "mouseReleased", "x": cx, "y": cy, "button": "left", "buttons": 0, "clickCount": 1
        }))?;
        thread::sleep(Duration::from_millis(super::pacing::jitter_ms(45, 95)));
        Ok(())
    }

    fn chooser_listener(
        &self,
        events: Option<mpsc::Sender<Result<u64, AutomationError>>>,
        mut token: i64,
    ) -> Result<i64, AutomationError> {
        let app = self.app.clone();
        let label = self.active_label();
        let (done, result) = mpsc::channel();
        Self::dispatch(&self.app, move || {
            let window = app.get_webview_window(&label)
                .ok_or_else(|| failed("Automation window closed"))?;
            window.with_webview(move |platform| {
                let registration = (|| {
                    let native = unsafe { platform.controller().CoreWebView2() }.map_err(failed)?;
                    let event: Vec<u16> = "Page.fileChooserOpened".encode_utf16().chain([0]).collect();
                    let receiver = unsafe { native.GetDevToolsProtocolEventReceiver(PCWSTR(event.as_ptr())) }
                        .map_err(failed)?;
                    if let Some(events) = events {
                        let callback = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                            let node = (|| {
                                let args = args.ok_or_else(|| failed("File chooser did not supply event arguments"))?;
                                let mut raw = PWSTR::null();
                                unsafe { args.ParameterObjectAsJson(&mut raw) }.map_err(failed)?;
                                let data: Value = serde_json::from_str(&take_pwstr(raw)).map_err(failed)?;
                                data["backendNodeId"].as_u64().filter(|id| *id > 0)
                                    .ok_or_else(|| failed("Flow file chooser did not identify its file input"))
                            })();
                            let _ = events.send(node);
                            Ok(())
                        }));
                        unsafe { receiver.add_DevToolsProtocolEventReceived(&callback, &mut token) }
                            .map_err(failed)?;
                    } else {
                        unsafe { receiver.remove_DevToolsProtocolEventReceived(token) }.map_err(failed)?;
                    }
                    Ok(token)
                })();
                let _ = done.send(registration);
            }).map_err(failed)
        })?;
        result.recv_timeout(Duration::from_secs(20))
            .map_err(|_| failed("Timed out registering Flow's file chooser listener"))?
    }

    pub(crate) fn insert_text(&self, text: &str) -> Result<(), AutomationError> {
        self.cdp("Input.insertText", json!({"text": text}))
            .map(|_| ())
    }

    pub(crate) fn current_url(&self) -> Result<String, AutomationError> {
        let app = self.app.clone();
        let label = self.active_label();
        Self::dispatch(&self.app, move || {
            let url = app
                .get_webview_window(&label)
                .ok_or_else(|| failed("Automation window closed"))?
                .url()
                .map_err(failed)?;
            Ok(url.to_string())
        })
    }

    pub(crate) fn navigate(&self, url: &str) -> Result<(), AutomationError> {
        self.cdp("Page.navigate", json!({ "url": url }))
            .map(|_| ())
    }

    pub(crate) fn capture_screenshot_base64(&self, full_page: bool) -> Result<String, AutomationError> {
        let params = if full_page {
            json!({ "format": "png", "captureBeyondViewport": true })
        } else {
            json!({ "format": "png" })
        };
        let res = self.cdp_timeout("Page.captureScreenshot", params, 20)?;
        res["data"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| failed("Browser screenshot returned empty data"))
    }

    pub(crate) fn send_key(&self, key: &str, modifiers: i32) -> Result<(), AutomationError> {
        let (code, vk, text) = match key {
            "Enter" => ("Enter", 13, Some("\r")),
            "Tab" => ("Tab", 9, None),
            "Escape" => ("Escape", 27, None),
            "Backspace" => ("Backspace", 8, None),
            "Delete" => ("Delete", 46, None),
            "ArrowUp" => ("ArrowUp", 38, None),
            "ArrowDown" => ("ArrowDown", 40, None),
            "ArrowLeft" => ("ArrowLeft", 37, None),
            "ArrowRight" => ("ArrowRight", 39, None),
            "Home" => ("Home", 36, None),
            "End" => ("End", 35, None),
            "PageUp" => ("PageUp", 33, None),
            "PageDown" => ("PageDown", 34, None),
            "Space" | " " => ("Space", 32, Some(" ")),
            other => {
                let first = other.chars().next();
                let vk = first
                    .filter(|c| c.is_ascii_alphanumeric())
                    .map(|c| c.to_ascii_uppercase() as i32)
                    .unwrap_or(0);
                let text = if other.chars().count() == 1 && modifiers == 0 {
                    Some(other)
                } else {
                    None
                };
                (other, vk, text)
            }
        };
        let mut down = json!({
            "type": if text.is_some() { "keyDown" } else { "rawKeyDown" },
            "key": key,
            "code": code,
            "windowsVirtualKeyCode": vk,
            "nativeVirtualKeyCode": vk,
            "modifiers": modifiers
        });
        if let Some(t) = text {
            down["text"] = json!(t);
            down["unmodifiedText"] = json!(t);
        }
        self.cdp("Input.dispatchKeyEvent", down)?;
        let up = json!({
            "type": "keyUp",
            "key": key,
            "code": code,
            "windowsVirtualKeyCode": vk,
            "nativeVirtualKeyCode": vk,
            "modifiers": modifiers
        });
        self.cdp("Input.dispatchKeyEvent", up).map(|_| ())
    }

    pub(crate) fn scroll_wheel(&self, x: f64, y: f64, delta_x: f64, delta_y: f64) -> Result<(), AutomationError> {
        self.cdp(
            "Input.dispatchMouseEvent",
            json!({
                "type": "mouseWheel",
                "x": x,
                "y": y,
                "deltaX": delta_x,
                "deltaY": delta_y
            }),
        )
        .map(|_| ())
    }

    pub(super) fn capture_screenshot(&self, target: &Path) -> Result<(), AutomationError> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let res = self.cdp_timeout("Page.captureScreenshot", json!({ "format": "png" }), 10)?;
        let encoded = res["data"]
            .as_str()
            .ok_or_else(|| failed("Browser screenshot returned empty data"))?;
        let bytes = STANDARD.decode(encoded).map_err(failed)?;
        crate::atomic_store::write(target, &bytes).map_err(failed)
    }

    pub(crate) fn upload(&self, selector: &str, path: &Path) -> Result<(), AutomationError> {
        self.upload_many(selector, &[path.to_path_buf()])
    }

    pub(crate) fn upload_many(&self, selector: &str, paths: &[PathBuf]) -> Result<(), AutomationError> {
        if paths.is_empty() {
            return Err(AutomationError::InvalidInput("At least one media file is required"));
        }
        let mut resolved = Vec::with_capacity(paths.len());
        for path in paths {
            resolved.push(local_file(path)?);
        }
        let candidate = json!(selector);
        self.wait(&format!("!!document.querySelector({candidate})"), 20)?;
        let document = self.cdp("DOM.getDocument", json!({ "depth": 0 }))?;
        let input = self.cdp(
            "DOM.querySelector",
            json!({"nodeId": document["root"]["nodeId"], "selector": selector}),
        )?;
        if input["nodeId"].as_u64().filter(|id| *id > 0).is_none() {
            return Err(failed("Upload field disappeared"));
        }
        self.cdp(
            "DOM.setFileInputFiles",
            json!({"nodeId": input["nodeId"], "files": resolved}),
        )?;
        Ok(())
    }
}

pub(super) fn local_file(path: &Path) -> Result<PathBuf, AutomationError> {
    let file = std::path::absolute(path).map_err(failed)?;
    if !file.is_file() {
        return Err(AutomationError::InvalidInput("Media file does not exist"));
    }
    Ok(file)
}

impl Drop for Browser {
    fn drop(&mut self) {
        self.clear_download();
        let app = self.app.clone();
        let label = self.label.clone();
        let popups = self.popups.lock().map(|list| list.clone()).unwrap_or_default();
        let (done_tx, done_rx) = mpsc::sync_channel(1);
        if self.app.run_on_main_thread(move || {
            for popup in popups.iter().rev() {
                if let Some(window) = app.get_webview_window(popup) {
                    let _ = window.destroy();
                }
            }
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.destroy();
            }
            let _ = done_tx.send(());
        }).is_ok() {
            let _ = done_rx.recv_timeout(Duration::from_secs(5));
        }
        if let Ok(mut profiles) = ACTIVE_PROFILES.lock() {
            profiles.remove(&self.profile);
        }
    }
}

/// Any service has an automation window open in this browser folder.
pub(crate) fn profile_in_use(path: &Path) -> bool {
    ACTIVE_PROFILES.lock().map(|profiles| profiles.iter().any(|(folder, _)| folder == path)).unwrap_or(true)
}

#[cfg(test)]
mod reservation_tests {
    use super::*;

    #[test]
    fn services_share_a_browser_folder_but_one_service_holds_it_once() {
        let folder = PathBuf::from("reservation-test-folder");
        let flow = ProfileReservation::acquire(folder.clone(), "flow").unwrap();
        let claude = ProfileReservation::acquire(folder.clone(), "claude").unwrap();
        assert!(ProfileReservation::acquire(folder.clone(), "Claude").is_err());
        drop(flow);
        assert!(profile_in_use(&folder));
        drop(claude);
        assert!(!profile_in_use(&folder));
        assert!(ProfileReservation::acquire(folder, "claude").is_ok());
    }
}
