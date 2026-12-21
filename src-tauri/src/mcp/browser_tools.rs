use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};

use serde::Deserialize;
use serde_json::{json, Value};

#[cfg(windows)]
use crate::{
    automation::browser::Browser,
    orchestrator::{lease::ProfileLeaseGuard, PathSandbox},
};

use super::tools::{ToolCallOutcome, ToolContext, ToolDefinition};

const IDLE_TIMEOUT: Duration = Duration::from_secs(600);

#[cfg(windows)]
struct ManagedBrowserSession {
    browser: Browser,
    _lease: ProfileLeaseGuard,
    profile_id: String,
    service: String,
    last_used: Instant,
    temp_uploads: Vec<std::path::PathBuf>,
}

#[cfg(windows)]
impl Drop for ManagedBrowserSession {
    fn drop(&mut self) {
        for dir in self.temp_uploads.drain(..) {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

/// Each session has its own lock so a long operation on one session never blocks
/// the pool (other sessions, open/close, listing, eviction).
#[cfg(windows)]
type SessionSlot = Arc<Mutex<ManagedBrowserSession>>;

#[cfg(windows)]
static BROWSER_SESSIONS: LazyLock<Mutex<HashMap<String, SessionSlot>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn close_all_sessions() {
    #[cfg(windows)]
    {
        let removed: Vec<SessionSlot> = match BROWSER_SESSIONS.lock() {
            Ok(mut guard) => guard.drain().map(|(_, slot)| slot).collect(),
            Err(_) => Vec::new(),
        };
        // Dropping a session closes its WebView (blocking); do it outside the pool lock.
        drop(removed);
    }
}

/// Closes sessions idle longer than the timeout and releases their profile leases.
/// Safe to call from blocking contexts; no-op off Windows.
pub(crate) fn evict_idle_sessions_now() {
    #[cfg(windows)]
    {
        let removed = match BROWSER_SESSIONS.lock() {
            Ok(mut guard) => take_idle_sessions(&mut guard),
            Err(_) => Vec::new(),
        };
        drop(removed);
    }
}

pub(crate) fn list_active_sessions() -> Vec<Value> {
    #[cfg(windows)]
    {
        let (removed, slots): (Vec<SessionSlot>, Vec<(String, SessionSlot)>) = {
            let Ok(mut guard) = BROWSER_SESSIONS.lock() else {
                return Vec::new();
            };
            let removed = take_idle_sessions(&mut guard);
            let slots = guard.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
            (removed, slots)
        };
        drop(removed);
        let now = Instant::now();
        let mut items: Vec<Value> = slots
            .iter()
            .map(|(sid, slot)| match slot.try_lock() {
                Ok(s) => json!({
                    "sessionId": sid,
                    "service": s.service,
                    "profileId": s.profile_id,
                    "idleSecs": now.duration_since(s.last_used).as_secs(),
                }),
                Err(_) => json!({
                    "sessionId": sid,
                    "busy": true,
                    "idleSecs": 0,
                }),
            })
            .collect();
        items.sort_by(|a, b| {
            a["sessionId"]
                .as_str()
                .unwrap_or("")
                .cmp(b["sessionId"].as_str().unwrap_or(""))
        });
        items
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Removes idle sessions from the pool and returns them so the caller can drop
/// them (closing WebViews) after releasing the pool lock. Busy sessions stay.
#[cfg(windows)]
fn take_idle_sessions(sessions: &mut HashMap<String, SessionSlot>) -> Vec<SessionSlot> {
    let now = Instant::now();
    let idle: Vec<String> = sessions
        .iter()
        .filter(|(_, slot)| match slot.try_lock() {
            Ok(s) => now.duration_since(s.last_used) >= IDLE_TIMEOUT,
            Err(std::sync::TryLockError::Poisoned(_)) => true,
            Err(std::sync::TryLockError::WouldBlock) => false,
        })
        .map(|(k, _)| k.clone())
        .collect();
    idle.into_iter().filter_map(|k| sessions.remove(&k)).collect()
}

#[cfg(windows)]
fn resolve_service_and_profile(
    ctx: &ToolContext,
    requested_service: &str,
    requested_profile: Option<&str>,
) -> Result<(String, String, String), String> {
    let wanted_service = crate::webview_manager::canonical_service_id(requested_service)?;

    let accounts = ctx
        .load_accounts()?
        .ok_or_else(|| "No Flowpilot profiles found. Add a profile in Flowpilot first.".to_string())?;
    let list = accounts
        .as_array()
        .or_else(|| accounts.get("accounts").and_then(Value::as_array))
        .ok_or_else(|| "Flowpilot account store must be a JSON array of profiles.".to_string())?;

    let req_profile = requested_profile.map(str::trim).filter(|s| !s.is_empty());

    let matched = if let Some(target) = req_profile {
        list.iter().find(|entry| {
            let id = entry.get("id").and_then(Value::as_str).unwrap_or("");
            let name = entry.get("name").and_then(Value::as_str).unwrap_or("");
            // v1 accounts.json records predating multi-service omitted 'service' on disk.
            let svc = entry
                .get("service")
                .and_then(Value::as_str)
                .unwrap_or("flow");
            svc.eq_ignore_ascii_case(wanted_service)
                && (id == target || name.eq_ignore_ascii_case(target))
        })
    } else {
        list.iter().find(|entry| {
            entry
                .get("service")
                .and_then(Value::as_str)
                .unwrap_or("flow")
                .eq_ignore_ascii_case(wanted_service)
        })
    };

    let entry = matched.ok_or_else(|| {
        format!(
            "No matching Flowpilot profile found for service '{wanted_service}' (profile_id={requested_profile:?}). Call service_list_profiles first."
        )
    })?;

    let id = entry
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Profile entry is missing an id.".to_string())?
        .to_string();
    let name = entry
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&id)
        .to_string();
    Ok((wanted_service.to_string(), id, name))
}

#[cfg(windows)]
fn parse_modifiers(mods: &[String]) -> i32 {
    let mut mask = 0i32;
    for m in mods {
        match m.trim().to_ascii_lowercase().as_str() {
            "alt" => mask |= 1,
            "ctrl" | "control" => mask |= 2,
            "meta" | "cmd" | "win" => mask |= 4,
            "shift" => mask |= 8,
            _ => {}
        }
    }
    mask
}

#[cfg(windows)]
fn resolve_element_point(
    browser: &Browser,
    ref_id: Option<&str>,
    selector: Option<&str>,
) -> Result<Value, String> {
    let ref_val = json!(ref_id);
    let sel_val = json!(selector);
    let js = format!(
        r#"(() => {{
            const refId = {ref_val};
            const sel = {sel_val};
            let el = null;
            if (refId && window.__flowpilotRefs && window.__flowpilotRefs[refId]) {{
                el = window.__flowpilotRefs[refId];
            }} else if (sel) {{
                el = document.querySelector(sel);
            }}
            if (!el || !el.isConnected) return {{ error: 'Element not found or detached. Run browser_snapshot again.' }};
            el.scrollIntoView({{ block: 'center', inline: 'nearest' }});
            const r = el.getBoundingClientRect();
            if (!r || r.width <= 0 || r.height <= 0) return {{ error: 'Element is hidden or has zero size.' }};
            return {{ x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName }};
        }})()"#
    );
    let res = browser.eval(&js).map_err(|e| format!("{e:?}"))?;
    if let Some(err) = res.get("error").and_then(Value::as_str) {
        return Err(err.to_string());
    }
    Ok(res)
}

#[cfg(windows)]
fn with_session<T, F>(session_id: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&mut ManagedBrowserSession) -> Result<T, String>,
{
    let (removed, slot) = {
        let mut guard = BROWSER_SESSIONS
            .lock()
            .map_err(|_| "Browser session pool lock poisoned.".to_string())?;
        let removed = take_idle_sessions(&mut guard);
        (removed, guard.get(session_id).cloned())
    };
    drop(removed);
    let slot = slot.ok_or_else(|| {
        format!("Browser session \"{session_id}\" not found or expired. Call browser_open first.")
    })?;
    // Only this session is locked while the operation runs.
    let mut session = slot
        .lock()
        .map_err(|_| "Browser session lock poisoned.".to_string())?;
    session.last_used = Instant::now();
    let result = f(&mut session);
    session.last_used = Instant::now();
    result
}

pub(crate) fn list_browser_tools() -> Vec<ToolDefinition> {
    let defs = vec![
        ToolDefinition {
            name: "browser_open",
            description: "Open an interactive authenticated Flowpilot WebView2 session for an explicit service and profile, returning session_id ('br_...'). Service guide: default image = 'flow' (Nano Banana); default video = 'flow' (Veo 3.1/Omni; prefer flow_run_bulk/flow_run_motion); voice/TTS .wav = 'aistudio' (/generate-speech); music = 'suno'; chat/code = 'chatgpt'/'claude' (prefer chatgpt_prompt/claude_prompt) or 'gemini'; social/commerce = 'pinterest'/'threads'/'facebook'/'shopee'/'youtube' (Facebook Page posts: prefer facebook_post). LOW PRIORITY (only use when explicitly requested by user): 'leonardo', 'dola' (Seedance 2.5), 'migoo' (Seedance 2.5). Web downloads save automatically to Download Folder (files_list). Holds an exclusive lease until browser_close or 10m idle.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "service": {
                        "type": "string",
                        "enum": crate::webview_manager::SUPPORTED_SERVICES,
                        "description": "Target service identifier (required; Flowpilot has no default service)."
                    },
                    "profile_id": {
                        "type": "string",
                        "description": "Optional Flowpilot profile ID or exact display name for that service from service_list_profiles. Defaults to the first configured profile of the requested service."
                    },
                    "path": {
                        "type": "string",
                        "description": "Optional relative path on the service start URL (e.g. '/library' or '/c/...'). Preferred over 'url' to stay on the service domain."
                    },
                    "url": {
                        "type": "string",
                        "description": "Optional full https:// or http:// URL to open instead of the service start URL."
                    }
                },
                "required": ["service"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_navigate",
            description: "Navigate an open browser session to a relative path, a full URL, perform history back/forward/reload, or close a popup window (close_popup). Invalidates previous browser_snapshot element refs.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "path": { "type": "string", "description": "Relative path on the current origin when action is 'goto' (preferred over full 'url')." },
                    "url": { "type": "string", "description": "Full https:// or http:// destination URL when action is 'goto'." },
                    "action": {
                        "type": "string",
                        "enum": ["goto", "back", "forward", "reload", "close_popup"],
                        "default": "goto",
                        "description": "Navigation action ('goto' requires either 'path' or 'url'; 'back', 'forward', and 'reload' ignore them; 'close_popup' closes the popup window tools are currently acting on and returns to the previous window)."
                    }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_snapshot",
            description: "Capture visible interactive elements on the current page with element refs ('e1', 'e2', ...), coordinates, labels, input values, and a visible text excerpt. Embedded frames (e.g. Google sign-in buttons and One Tap) are listed under 'frames' with their position; elements inside cross-origin frames have no refs, so click them by x/y (take browser_screenshot to locate them). When the page opens a popup (e.g. 'Continue with Google'), 'window' becomes 'popup' and all browser tools act on that popup until it closes. Re-run after any navigation or DOM transition before using refs.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "max_elements": {
                        "type": "integer",
                        "minimum": 10,
                        "maximum": 300,
                        "default": 120,
                        "description": "Maximum number of visible interactive elements to index (10-300, default: 120)."
                    },
                    "max_text_chars": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 20000,
                        "default": 4000,
                        "description": "Maximum characters of visible page text to include (0-20000, default: 4000)."
                    }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_screenshot",
            description: "Capture a PNG screenshot of the open browser session. Returns inline MCP image content and optionally writes the PNG inside Download Folder or allowed_folders.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "full_page": { "type": "boolean", "default": false, "description": "Capture the full scrollable document height instead of the visible viewport (default: false)." },
                    "save_path": { "type": "string", "description": "Optional absolute .png path inside Download Folder or allowed_folders to persist the screenshot on disk." }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_click",
            description: "Click a target in an open browser session. Provide either snapshot 'ref' (recommended), CSS 'selector', or viewport coordinates ('x' and 'y'). Clicking Download buttons saves files automatically into Flowpilot's Download Folder (verify via files_list).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "ref": { "type": "string", "description": "Element ref from the latest browser_snapshot (e.g. 'e5'). Scrolls into view before clicking." },
                    "selector": { "type": "string", "description": "CSS selector fallback when no snapshot ref is used." },
                    "x": { "type": "number", "description": "Viewport X coordinate in CSS pixels (must be paired with 'y'; takes precedence over ref/selector)." },
                    "y": { "type": "number", "description": "Viewport Y coordinate in CSS pixels (must be paired with 'x'; takes precedence over ref/selector)." }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_type",
            description: "Type text into an input, textarea, or contenteditable element. Pass 'ref' or 'selector' to click and focus the target first (recommended); omitting both types into whichever element currently has focus.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "ref": { "type": "string", "description": "Element ref from the latest browser_snapshot (e.g. 'e3') to focus before typing." },
                    "selector": { "type": "string", "description": "CSS selector fallback to focus before typing." },
                    "text": { "type": "string", "description": "Text string to insert." },
                    "clear": { "type": "boolean", "default": false, "description": "Select all (Ctrl+A) and Backspace existing field contents before typing (default: false)." },
                    "submit": { "type": "boolean", "default": false, "description": "Press Enter after inserting text (default: false)." }
                },
                "required": ["session_id", "text"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_press_key",
            description: "Send a keyboard key press to the open browser session with optional modifier keys.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "key": { "type": "string", "description": "Key name (e.g. 'Enter', 'Escape', 'Tab', 'Backspace', 'ArrowDown', 'ArrowUp', 'a')." },
                    "modifiers": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["alt", "ctrl", "meta", "shift"] },
                        "description": "Optional modifier keys held during the key press."
                    }
                },
                "required": ["session_id", "key"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_scroll",
            description: "Scroll the open browser page up, down, to top, or to bottom and return updated scroll coordinates.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "direction": { "type": "string", "enum": ["down", "up", "top", "bottom"], "default": "down", "description": "Scroll direction (default: 'down')." },
                    "amount": { "type": "integer", "minimum": 50, "maximum": 5000, "default": 600, "description": "Wheel scroll distance in pixels for 'up' or 'down' (50-5000, default: 600)." }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_wait",
            description: "Wait for a fixed delay ('ms') or poll until a CSS 'selector' and/or visible 'text' appears on the page.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "selector": { "type": "string", "description": "Optional CSS selector to wait for in document.querySelector." },
                    "text": { "type": "string", "description": "Optional visible substring to wait for in document.body.innerText." },
                    "ms": { "type": "integer", "minimum": 50, "maximum": 30000, "description": "Optional fixed sleep duration in milliseconds (50-30000). When set, returns immediately after sleeping without checking selector/text." },
                    "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 60, "default": 15, "description": "Maximum seconds to poll for selector/text (1-60, default: 15)." }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_eval",
            description: "Evaluate JavaScript in the open browser page via CDP (bypasses page CSP, awaits Promises) and return its JSON-serializable value. Accepts either an expression ('document.title') or multi-statement body ('const el = ...; return el?.textContent;').",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "expression": { "type": "string", "description": "JavaScript expression or multi-statement function body returning a JSON-serializable value." },
                    "timeout_secs": { "type": "integer", "minimum": 1, "maximum": 60, "default": 20, "description": "Evaluation timeout in seconds (1-60, default: 20)." }
                },
                "required": ["session_id", "expression"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_upload",
            description: "Upload one or more files into an <input type='file'> element in an open browser session (e.g. image-to-image reference on Google Flow Nano Banana or multi-image visual checks). Accepts EITHER local 'path' / 'paths' inside Download Folder/Bulk Output Folder/allowed_folders, OR direct 'base64' (up to 25 MB) / 'url' (https://, up to 200 MB), OR 'files' array of { base64 | url, filename } (temp files auto-cleaned when browser closes).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." },
                    "selector": { "type": "string", "default": "input[type=\"file\"]", "description": "CSS selector for the file input element (default: 'input[type=\"file\"]')." },
                    "path": { "type": "string", "description": "Absolute local file path inside Download Folder, Bulk Output Folder, or allowed_folders (mutually exclusive with paths/base64/url/files)." },
                    "paths": { "type": "array", "items": { "type": "string" }, "description": "Array of absolute local file paths to attach together in a single DOM.setFileInputFiles call." },
                    "base64": { "type": "string", "description": "Direct base64-encoded bytes or data:<mime>;base64,... URL (max 25 MB) to upload without saving permanently to Download Folder." },
                    "url": { "type": "string", "description": "Direct https:// URL (max 200 MB, downloaded directly on this PC) to fetch and upload without saving permanently to Download Folder." },
                    "filename": { "type": "string", "default": "upload.png", "description": "Filename to use when uploading via 'base64' or 'url' (e.g. 'character_sheet.png', default: 'upload.png')." },
                    "files": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "base64": { "type": "string" },
                                "url": { "type": "string" },
                                "filename": { "type": "string" }
                            },
                            "additionalProperties": false
                        },
                        "description": "Array of inline files ({ base64 | url, filename }) to attach together in a single DOM.setFileInputFiles call."
                    }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "browser_close",
            description: "Close an open browser session and release its exclusive Flowpilot profile lease.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "session_id": { "type": "string", "description": "Active browser session_id returned by browser_open." }
                },
                "required": ["session_id"],
                "additionalProperties": false
            }),
            meta: Some(json!({ "ui": { "visibility": ["model", "app"] } })),
        },
    ];
    defs
}

#[derive(Deserialize)]
struct BrowserOpenArgs {
    service: String,
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    url: Option<String>,
}

#[derive(Deserialize)]
struct BrowserNavigateArgs {
    session_id: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default = "default_goto")]
    action: String,
}

fn default_goto() -> String {
    "goto".to_string()
}

#[derive(Deserialize)]
struct BrowserSnapshotArgs {
    session_id: String,
    #[serde(default = "default_max_elements")]
    max_elements: usize,
    #[serde(default = "default_max_text_chars")]
    max_text_chars: usize,
}

fn default_max_elements() -> usize {
    120
}

fn default_max_text_chars() -> usize {
    4000
}

#[derive(Deserialize)]
struct BrowserScreenshotArgs {
    session_id: String,
    #[serde(default)]
    full_page: bool,
    #[serde(default)]
    save_path: Option<String>,
}

#[derive(Deserialize)]
struct BrowserClickArgs {
    session_id: String,
    #[serde(default, rename = "ref")]
    element_ref: Option<String>,
    #[serde(default)]
    selector: Option<String>,
    #[serde(default)]
    x: Option<f64>,
    #[serde(default)]
    y: Option<f64>,
}

#[derive(Deserialize)]
struct BrowserTypeArgs {
    session_id: String,
    #[serde(default, rename = "ref")]
    element_ref: Option<String>,
    #[serde(default)]
    selector: Option<String>,
    text: String,
    #[serde(default)]
    clear: bool,
    #[serde(default)]
    submit: bool,
}

#[derive(Deserialize)]
struct BrowserPressKeyArgs {
    session_id: String,
    key: String,
    #[serde(default)]
    modifiers: Vec<String>,
}

#[derive(Deserialize)]
struct BrowserScrollArgs {
    session_id: String,
    #[serde(default = "default_down")]
    direction: String,
    #[serde(default = "default_scroll_amount")]
    amount: i32,
}

fn default_down() -> String {
    "down".to_string()
}

fn default_scroll_amount() -> i32 {
    600
}

#[derive(Deserialize)]
struct BrowserWaitArgs {
    session_id: String,
    #[serde(default)]
    selector: Option<String>,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    ms: Option<u64>,
    #[serde(default = "default_wait_timeout")]
    timeout_secs: u64,
}

fn default_wait_timeout() -> u64 {
    15
}

#[derive(Deserialize)]
struct BrowserEvalArgs {
    session_id: String,
    expression: String,
    #[serde(default = "default_eval_timeout")]
    timeout_secs: u64,
}

fn default_eval_timeout() -> u64 {
    20
}

#[derive(Deserialize)]
struct UploadInlineFile {
    #[serde(default)]
    base64: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default = "default_upload_filename")]
    filename: String,
}

#[derive(Deserialize)]
struct BrowserUploadArgs {
    session_id: String,
    #[serde(default = "default_file_input_selector")]
    selector: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    paths: Option<Vec<String>>,
    #[serde(default)]
    base64: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default = "default_upload_filename")]
    filename: String,
    #[serde(default)]
    files: Option<Vec<UploadInlineFile>>,
}

fn default_file_input_selector() -> String {
    r#"input[type="file"]"#.to_string()
}

fn default_upload_filename() -> String {
    "upload.png".to_string()
}

#[derive(Deserialize)]
struct BrowserCloseArgs {
    session_id: String,
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> Result<T, String> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized).map_err(|err| format!("Invalid tool arguments: {err}"))
}

pub(crate) async fn call_browser_tool(
    ctx: &ToolContext,
    name: &str,
    args: Value,
) -> Option<ToolCallOutcome> {
    match name {
        "browser_open" => Some(handle_browser_open(ctx, args).await),
        "browser_navigate" => Some(handle_browser_navigate(args).await),
        "browser_snapshot" => Some(handle_browser_snapshot(args).await),
        "browser_screenshot" => Some(handle_browser_screenshot(ctx, args).await),
        "browser_click" => Some(handle_browser_click(args).await),
        "browser_type" => Some(handle_browser_type(args).await),
        "browser_press_key" => Some(handle_browser_press_key(args).await),
        "browser_scroll" => Some(handle_browser_scroll(args).await),
        "browser_wait" => Some(handle_browser_wait(args).await),
        "browser_eval" => Some(handle_browser_eval(args).await),
        "browser_upload" => Some(handle_browser_upload(ctx, args).await),
        "browser_close" => Some(handle_browser_close(args).await),
        _ => None,
    }
}

#[cfg(not(windows))]
async fn handle_browser_open(_ctx: &ToolContext, _args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_navigate(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_snapshot(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_screenshot(_ctx: &ToolContext, _args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_click(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_type(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_press_key(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_scroll(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_wait(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_eval(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_upload(_ctx: &ToolContext, _args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}
#[cfg(not(windows))]
async fn handle_browser_close(_args: Value) -> ToolCallOutcome {
    ToolCallOutcome::ToolError("Browser automation tools require Windows WebView2.".into())
}

#[cfg(windows)]
fn origin_of(url: &str) -> &str {
    if let Some(after_scheme) = url.find("://").map(|idx| idx + 3) {
        if let Some(path_slash) = url[after_scheme..].find('/') {
            return &url[..after_scheme + path_slash];
        }
    }
    url.trim_end_matches('/')
}

#[cfg(windows)]
fn resolve_browser_open_url(
    service: &str,
    url: Option<&str>,
    path: Option<&str>,
) -> Result<String, String> {
    let target_url = if let Some(raw_url) = url.map(str::trim).filter(|u| !u.is_empty()) {
        raw_url.to_string()
    } else {
        let start_url = crate::webview_manager::service_url(service)?;
        match path.map(str::trim).filter(|p| !p.is_empty()) {
            Some(rel) => format!("{}/{}", origin_of(start_url), rel.trim_start_matches('/')),
            None => start_url.to_string(),
        }
    };
    if !(target_url.starts_with("https://") || target_url.starts_with("http://")) {
        return Err("URL must start with https:// or http://.".into());
    }
    Ok(target_url)
}

#[cfg(windows)]
async fn handle_browser_open(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: BrowserOpenArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let (service, profile_id, profile_name) =
        match resolve_service_and_profile(ctx, &parsed.service, parsed.profile_id.as_deref()) {
            Ok(v) => v,
            Err(e) => return ToolCallOutcome::ToolError(e),
        };
    let target_url = match resolve_browser_open_url(
        &service,
        parsed.url.as_deref(),
        parsed.path.as_deref(),
    ) {
        Ok(u) => u,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let app = match ctx.app_handle() {
        Ok(a) => a,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let orchestrator = match ctx.orchestrator() {
        Ok(o) => o,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };

    // Evict expired sessions before acquiring a profile lease (closing a WebView blocks).
    let _ = tokio::task::spawn_blocking(evict_idle_sessions_now).await;

    let session_id = format!("br_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let lease = match orchestrator.leases.try_acquire_async(&app, &service, &profile_id).await {
        Ok(l) => l,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };

    let open_service = service.clone();
    let open_profile = profile_id.clone();
    let open_url = target_url.clone();
    let title = format!("Flowpilot MCP: {service} ({profile_name})");

    let open_res = tokio::task::spawn_blocking(move || {
        let browser = Browser::open_with_title(&app, &open_service, &open_profile, &open_url, &[], &title)
            .map_err(|e| format!("{e:?}"))?;
        // Give the initial page a brief moment to settle.
        let deadline = Instant::now() + Duration::from_secs(12);
        while Instant::now() < deadline {
            if let Ok(state) = browser.eval("document.readyState") {
                if matches!(state.as_str(), Some("interactive" | "complete")) {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        let current_url = browser.current_url().unwrap_or_else(|_| open_url.clone());
        let page_title = browser
            .eval("document.title || ''")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_default();
        Ok::<_, String>((browser, current_url, page_title))
    })
    .await;

    match open_res {
        Ok(Ok((browser, current_url, page_title))) => {
            let session = ManagedBrowserSession {
                browser,
                _lease: lease,
                profile_id: profile_id.clone(),
                service: service.clone(),
                last_used: Instant::now(),
                temp_uploads: Vec::new(),
            };
            // Insert without holding the pool guard across any await.
            let rejected = match BROWSER_SESSIONS.lock() {
                Ok(mut guard) => {
                    guard.insert(session_id.clone(), Arc::new(Mutex::new(session)));
                    None
                }
                Err(_) => Some(session),
            };
            if let Some(session) = rejected {
                let _ = tokio::task::spawn_blocking(move || drop(session)).await;
                return ToolCallOutcome::ToolError("Browser session pool lock poisoned.".into());
            }
            ToolCallOutcome::Success(json!({
                "session_id": session_id,
                "service": service,
                "profile_id": profile_id,
                "profile_name": profile_name,
                "url": current_url,
                "title": page_title
            }))
        }
        Ok(Err(err)) => ToolCallOutcome::ToolError(err),
        Err(err) => ToolCallOutcome::ToolError(format!("Browser open task failed: {err}")),
    }
}

#[cfg(windows)]
async fn handle_browser_navigate(args: Value) -> ToolCallOutcome {
    let parsed: BrowserNavigateArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            match parsed.action.as_str() {
                "back" => {
                    let _ = s.browser.eval("history.back(); true");
                }
                "forward" => {
                    let _ = s.browser.eval("history.forward(); true");
                }
                "reload" => {
                    let _ = s.browser.eval("location.reload(); true");
                }
                "close_popup" => {
                    let closed = s.browser.close_active_popup().map_err(|e| format!("{e:?}"))?;
                    if !closed {
                        return Err("No popup window is open in this session.".into());
                    }
                }
                _ => {
                    let target = if let Some(url) = parsed.url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
                        url.to_string()
                    } else if let Some(rel) = parsed.path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
                        let origin = match s
                            .browser
                            .eval("location.origin")
                            .ok()
                            .and_then(|v| v.as_str().map(str::to_owned))
                            .filter(|o| o.starts_with("https://") || o.starts_with("http://"))
                        {
                            Some(current_origin) => current_origin,
                            None => origin_of(crate::webview_manager::service_url(&s.service)?).to_string(),
                        };
                        format!("{origin}/{}", rel.trim_start_matches('/'))
                    } else {
                        return Err("Provide 'path' or 'url' for action 'goto'.".into());
                    };
                    if !(target.starts_with("https://") || target.starts_with("http://")) {
                        return Err("URL must start with https:// or http://.".into());
                    }
                    s.browser.navigate(&target).map_err(|e| format!("{e:?}"))?;
                }
            }
            std::thread::sleep(Duration::from_millis(600));
            let deadline = Instant::now() + Duration::from_secs(12);
            while Instant::now() < deadline {
                if let Ok(state) = s.browser.eval("document.readyState") {
                    if matches!(state.as_str(), Some("interactive" | "complete")) {
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(250));
            }
            let current_url = s.browser.current_url().unwrap_or_default();
            let title = s
                .browser
                .eval("document.title || ''")
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            Ok(json!({
                "session_id": parsed.session_id,
                "url": current_url,
                "title": title,
                "window": s.browser.active_window_kind(),
                "open_popups": s.browser.open_popup_count()
            }))
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Navigate task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_snapshot(args: Value) -> ToolCallOutcome {
    let parsed: BrowserSnapshotArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let max_elements = parsed.max_elements.clamp(10, 300);
    let max_text_chars = parsed.max_text_chars.min(20000);

    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            let js = format!(
                r#"(() => {{
                    const maxEls = {max_elements};
                    const maxTxt = {max_text_chars};
                    const refs = {{}};
                    const isVisible = el => {{
                        if (!el || !el.getClientRects || !el.getClientRects().length) return false;
                        const st = getComputedStyle(el);
                        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
                        const r = el.getBoundingClientRect();
                        return r.width > 1 && r.height > 1;
                    }};
                    const selector = [
                        'a[href]', 'button', 'input', 'textarea', 'select',
                        '[role="button"]', '[role="link"]', '[role="textbox"]',
                        '[role="menuitem"]', '[role="tab"]', '[role="checkbox"]',
                        '[role="radio"]', '[role="combobox"]', '[role="option"]',
                        '[contenteditable="true"]', '[contenteditable=""]'
                    ].join(',');
                    const nodes = [...document.querySelectorAll(selector)];
                    const elements = [];
                    let idx = 0;
                    for (const el of nodes) {{
                        if (elements.length >= maxEls) break;
                        if (!isVisible(el)) continue;
                        idx += 1;
                        const ref = 'e' + idx;
                        refs[ref] = el;
                        const r = el.getBoundingClientRect();
                        const tag = el.tagName.toLowerCase();
                        const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag);
                        const label = (
                            el.getAttribute('aria-label') ||
                            el.getAttribute('placeholder') ||
                            el.getAttribute('title') ||
                            el.getAttribute('name') ||
                            ''
                        ).replace(/\s+/g, ' ').trim().slice(0, 120);
                        const text = (el.innerText || el.textContent || '')
                            .replace(/\s+/g, ' ').trim().slice(0, 120);
                        const item = {{
                            ref,
                            tag,
                            role,
                            x: Math.round(r.left + r.width / 2),
                            y: Math.round(r.top + r.height / 2)
                        }};
                        if (label) item.label = label;
                        if (text && text !== label) item.text = text;
                        if (tag === 'input' || tag === 'textarea' || tag === 'select') {{
                            if (el.type) item.inputType = el.type;
                            if (el.value && el.type !== 'password') item.value = String(el.value).slice(0, 120);
                        }}
                        if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.disabled = true;
                        elements.push(item);
                    }}
                    window.__flowpilotRefs = refs;
                    const frames = [];
                    for (const fr of document.querySelectorAll('iframe, frame')) {{
                        if (frames.length >= 20) break;
                        if (!isVisible(fr)) continue;
                        const r = fr.getBoundingClientRect();
                        let src = fr.getAttribute('src') || '';
                        try {{ const u = new URL(fr.src, location.href); src = u.origin + u.pathname; }} catch (_) {{}}
                        let sameOrigin = false;
                        try {{ sameOrigin = !!fr.contentDocument; }} catch (_) {{}}
                        const item = {{
                            src: src.slice(0, 160),
                            x: Math.round(r.left + r.width / 2),
                            y: Math.round(r.top + r.height / 2),
                            width: Math.round(r.width),
                            height: Math.round(r.height),
                            sameOrigin
                        }};
                        const t = (fr.getAttribute('title') || fr.getAttribute('aria-label') || '').trim().slice(0, 120);
                        if (t) item.title = t;
                        frames.push(item);
                    }}
                    const bodyText = maxTxt > 0
                        ? (document.body?.innerText || '').replace(/\n{{3,}}/g, '\n\n').trim().slice(0, maxTxt)
                        : '';
                    return {{
                        url: location.href,
                        title: document.title || '',
                        viewport: {{
                            width: window.innerWidth,
                            height: window.innerHeight,
                            scrollY: Math.round(window.scrollY),
                            scrollHeight: document.documentElement?.scrollHeight || 0
                        }},
                        elementCount: elements.length,
                        elements,
                        frames,
                        text: bodyText
                    }};
                }})()"#
            );
            let mut val = s.browser.eval(&js).map_err(|e| format!("{e:?}"))?;
            if let Some(obj) = val.as_object_mut() {
                obj.insert("session_id".into(), json!(parsed.session_id));
                obj.insert("profile_id".into(), json!(s.profile_id));
                obj.insert("service".into(), json!(s.service));
                obj.insert("window".into(), json!(s.browser.active_window_kind()));
                obj.insert("open_popups".into(), json!(s.browser.open_popup_count()));
            }
            Ok(val)
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Snapshot task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_screenshot(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: BrowserScreenshotArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };

    let validated_save = if let Some(ref raw_path) = parsed.save_path {
        let roots = match ctx.allowed_roots() {
            Ok(r) => r,
            Err(e) => return ToolCallOutcome::ToolError(e),
        };
        let sandbox = PathSandbox::from_strings(&roots);
        match sandbox.check_path(std::path::Path::new(raw_path)) {
            Ok(p) => Some(p),
            Err(e) => return ToolCallOutcome::ToolError(e),
        }
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            let b64 = s
                .browser
                .capture_screenshot_base64(parsed.full_page)
                .map_err(|e| format!("{e:?}"))?;
            let saved_path = if let Some(target) = validated_save {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let bytes = STANDARD
                    .decode(&b64)
                    .map_err(|e| format!("Failed to decode screenshot PNG: {e}"))?;
                crate::atomic_store::write(&target, &bytes)?;
                Some(target.to_string_lossy().into_owned())
            } else {
                None
            };
            let current_url = s.browser.current_url().unwrap_or_default();
            let title = s
                .browser
                .eval("document.title || ''")
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            Ok((
                b64,
                json!({
                    "session_id": parsed.session_id,
                    "url": current_url,
                    "title": title,
                    "saved_path": saved_path
                }),
            ))
        })
    })
    .await;

    match res {
        Ok(Ok((base64_png, meta))) => ToolCallOutcome::SuccessWithImage {
            meta,
            mime_type: "image/png".to_string(),
            base64_data: base64_png,
        },
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Screenshot task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_click(args: Value) -> ToolCallOutcome {
    let parsed: BrowserClickArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            let point = if let (Some(x), Some(y)) = (parsed.x, parsed.y) {
                json!({ "x": x, "y": y })
            } else if parsed.element_ref.is_some() || parsed.selector.is_some() {
                resolve_element_point(
                    &s.browser,
                    parsed.element_ref.as_deref(),
                    parsed.selector.as_deref(),
                )?
            } else {
                return Err("Provide ref, selector, or both x and y coordinates.".into());
            };
            let before = s.browser.active_window_kind();
            s.browser.click_at(&point).map_err(|e| format!("{e:?}"))?;
            std::thread::sleep(Duration::from_millis(200));
            let current_url = s.browser.current_url().unwrap_or_default();
            let window = s.browser.active_window_kind();
            let mut out = json!({
                "session_id": parsed.session_id,
                "clicked": point,
                "url": current_url,
                "window": window,
                "open_popups": s.browser.open_popup_count()
            });
            if before != window {
                out["note"] = json!(if window == "popup" {
                    "A popup window opened; following tools now act on it until it closes. Run browser_snapshot."
                } else {
                    "The popup closed; tools act on the main window again. Run browser_snapshot."
                });
            }
            Ok(out)
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Click task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_type(args: Value) -> ToolCallOutcome {
    let parsed: BrowserTypeArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            if parsed.element_ref.is_some() || parsed.selector.is_some() {
                let point = resolve_element_point(
                    &s.browser,
                    parsed.element_ref.as_deref(),
                    parsed.selector.as_deref(),
                )?;
                s.browser.click_at(&point).map_err(|e| format!("{e:?}"))?;
                let ref_val = json!(parsed.element_ref);
                let sel_val = json!(parsed.selector);
                let _ = s.browser.eval(&format!(
                    r#"(() => {{
                        const el = ({ref_val} && window.__flowpilotRefs?.[{ref_val}]) || ({sel_val} ? document.querySelector({sel_val}) : null);
                        if (el && typeof el.focus === 'function') el.focus();
                        return true;
                    }})()"#
                ));
            }
            if parsed.clear {
                let _ = s.browser.send_key("a", 2); // Ctrl+A
                std::thread::sleep(Duration::from_millis(50));
                let _ = s.browser.send_key("Backspace", 0);
                std::thread::sleep(Duration::from_millis(50));
            }
            s.browser
                .insert_text(&parsed.text)
                .map_err(|e| format!("{e:?}"))?;
            if parsed.submit {
                std::thread::sleep(Duration::from_millis(120));
                s.browser
                    .send_key("Enter", 0)
                    .map_err(|e| format!("{e:?}"))?;
            }
            Ok(json!({
                "session_id": parsed.session_id,
                "typed_chars": parsed.text.chars().count(),
                "submitted": parsed.submit
            }))
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Type task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_press_key(args: Value) -> ToolCallOutcome {
    let parsed: BrowserPressKeyArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let modifiers = parse_modifiers(&parsed.modifiers);
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            s.browser
                .send_key(&parsed.key, modifiers)
                .map_err(|e| format!("{e:?}"))?;
            Ok(json!({
                "session_id": parsed.session_id,
                "key": parsed.key,
                "modifiers": parsed.modifiers
            }))
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Press key task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_scroll(args: Value) -> ToolCallOutcome {
    let parsed: BrowserScrollArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            match parsed.direction.as_str() {
                "top" => {
                    let _ = s.browser.eval("window.scrollTo({ top: 0, behavior: 'instant' }); true");
                }
                "bottom" => {
                    let _ = s
                        .browser
                        .eval("window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }); true");
                }
                "up" => {
                    let delta = -(parsed.amount.abs() as f64);
                    s.browser
                        .scroll_wheel(640.0, 400.0, 0.0, delta)
                        .map_err(|e| format!("{e:?}"))?;
                }
                _ => {
                    let delta = parsed.amount.abs() as f64;
                    s.browser
                        .scroll_wheel(640.0, 400.0, 0.0, delta)
                        .map_err(|e| format!("{e:?}"))?;
                }
            }
            std::thread::sleep(Duration::from_millis(180));
            let pos = s
                .browser
                .eval("({ scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight })")
                .unwrap_or_else(|_| json!({}));
            Ok(json!({
                "session_id": parsed.session_id,
                "direction": parsed.direction,
                "position": pos
            }))
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Scroll task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_wait(args: Value) -> ToolCallOutcome {
    let parsed: BrowserWaitArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let timeout_secs = parsed.timeout_secs.clamp(1, 60);
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            if let Some(ms) = parsed.ms {
                let capped = ms.min(30_000);
                std::thread::sleep(Duration::from_millis(capped));
                return Ok(json!({ "session_id": parsed.session_id, "waited_ms": capped }));
            }
            if parsed.selector.is_none() && parsed.text.is_none() {
                return Err("Provide selector, text, or ms to wait for.".into());
            }
            let deadline = Instant::now() + Duration::from_secs(timeout_secs);
            let sel_val = json!(parsed.selector);
            let txt_val = json!(parsed.text);
            let js = format!(
                r#"(() => {{
                    const sel = {sel_val};
                    const txt = {txt_val};
                    const selOk = !sel || !!document.querySelector(sel);
                    const txtOk = !txt || ((document.body?.innerText || '').includes(txt));
                    return selOk && txtOk;
                }})()"#
            );
            loop {
                if let Ok(Value::Bool(true)) = s.browser.eval(&js) {
                    return Ok(json!({
                        "session_id": parsed.session_id,
                        "matched": true,
                        "selector": parsed.selector,
                        "text": parsed.text
                    }));
                }
                if Instant::now() >= deadline {
                    return Err(format!(
                        "Timed out after {timeout_secs}s waiting for selector={:?} text={:?}.",
                        parsed.selector, parsed.text
                    ));
                }
                std::thread::sleep(Duration::from_millis(300));
            }
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Wait task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_eval(args: Value) -> ToolCallOutcome {
    let parsed: BrowserEvalArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let timeout_secs = parsed.timeout_secs.clamp(1, 60);
    let res = tokio::task::spawn_blocking(move || {
        with_session(&parsed.session_id, |s| {
            let value = match s.browser.eval_timeout(&parsed.expression, timeout_secs) {
                Ok(v) => v,
                Err(first_err) => {
                    let msg = format!("{first_err:?}");
                    if msg.contains("SyntaxError") {
                        let wrapped = format!("(async () => {{\n{}\n}})()", parsed.expression);
                        s.browser
                            .eval_timeout(&wrapped, timeout_secs)
                            .map_err(|e| format!("{e:?}"))?
                    } else {
                        return Err(msg);
                    }
                }
            };
            Ok(json!({
                "session_id": parsed.session_id,
                "result": value
            }))
        })
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => ToolCallOutcome::ToolError(e),
        Err(e) => ToolCallOutcome::ToolError(format!("Eval task failed: {e}")),
    }
}

#[cfg(windows)]
async fn handle_browser_upload(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: BrowserUploadArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let selector = parsed.selector.trim().to_string();
    if selector.is_empty() {
        return ToolCallOutcome::ToolError("selector cannot be empty.".into());
    }
    let has_path = parsed.path.as_deref().is_some_and(|s| !s.trim().is_empty());
    let has_paths = parsed.paths.as_ref().is_some_and(|v| !v.is_empty());
    let has_files = parsed.files.as_ref().is_some_and(|v| !v.is_empty());
    let has_inline = parsed.base64.as_deref().is_some_and(|s| !s.trim().is_empty())
        || parsed.url.as_deref().is_some_and(|s| !s.trim().is_empty());
    let source_kinds = usize::from(has_path) + usize::from(has_paths) + usize::from(has_inline) + usize::from(has_files);
    if source_kinds > 1 {
        return ToolCallOutcome::ToolError(
            "Provide only one of 'path', 'paths', 'base64'/'url', or 'files'.".into(),
        );
    }
    if source_kinds == 0 {
        return ToolCallOutcome::ToolError(
            "Provide 'path', 'paths', 'base64', 'url', or 'files' to upload.".into(),
        );
    }

    let (upload_paths, temp_dir_opt, size_bytes) = if has_path || has_paths {
        let allowed_roots = match ctx.allowed_roots() {
            Ok(r) => r,
            Err(e) => return ToolCallOutcome::ToolError(e),
        };
        let sandbox = PathSandbox::from_strings(&allowed_roots);
        let raw_paths: Vec<String> = if let Some(list) = parsed.paths.clone() {
            list
        } else {
            vec![parsed.path.clone().unwrap_or_default()]
        };
        let mut safe_paths = Vec::with_capacity(raw_paths.len());
        let mut total_size = 0usize;
        for raw in raw_paths {
            let safe = match sandbox.check_existing_file(std::path::Path::new(raw.trim())) {
                Ok(p) => p,
                Err(e) => return ToolCallOutcome::ToolError(e),
            };
            total_size += std::fs::metadata(&safe).map(|m| m.len() as usize).unwrap_or(0);
            safe_paths.push(safe);
        }
        (safe_paths, None, total_size)
    } else {
        let items: Vec<(Option<String>, Option<String>, String)> = if let Some(list) = parsed.files {
            list.into_iter()
                .map(|f| (f.base64, f.url, super::file_tools::sanitize_upload_filename(&f.filename)))
                .collect()
        } else {
            vec![(
                parsed.base64.clone(),
                parsed.url.clone(),
                super::file_tools::sanitize_upload_filename(&parsed.filename),
            )]
        };
        let staged = tokio::task::spawn_blocking(move || {
            let dir = std::env::temp_dir()
                .join(format!("flowpilot-mcp-upload-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to create temp upload dir: {e}"))?;
            let mut staged_paths = Vec::with_capacity(items.len());
            let mut total_size = 0usize;
            for (idx, (b64, url, fname)) in items.into_iter().enumerate() {
                let bytes = match super::file_tools::decode_or_fetch_media_bytes(
                    b64.as_deref(),
                    url.as_deref(),
                ) {
                    Ok(b) => b,
                    Err(e) => {
                        let _ = std::fs::remove_dir_all(&dir);
                        return Err(e);
                    }
                };
                let unique_name = if staged_paths.iter().any(|p: &std::path::PathBuf| {
                    p.file_name().and_then(|s| s.to_str()) == Some(fname.as_str())
                }) {
                    format!("{idx}-{fname}")
                } else {
                    fname
                };
                let file_path = dir.join(&unique_name);
                if let Err(e) = std::fs::write(&file_path, &bytes) {
                    let _ = std::fs::remove_dir_all(&dir);
                    return Err(format!("Failed to stage upload file: {e}"));
                }
                total_size += bytes.len();
                staged_paths.push(file_path);
            }
            Ok::<_, String>((staged_paths, dir, total_size))
        })
        .await;
        match staged {
            Ok(Ok((fps, dir, sz))) => (fps, Some(dir), sz),
            Ok(Err(e)) => return ToolCallOutcome::ToolError(e),
            Err(e) => return ToolCallOutcome::ToolError(format!("Upload staging failed: {e}")),
        }
    };

    let sid = parsed.session_id.clone();
    let sel = selector.clone();
    let fps = upload_paths.clone();
    let temp_dir_for_session = temp_dir_opt.clone();
    let is_temp = temp_dir_opt.is_some();

    let res = tokio::task::spawn_blocking(move || {
        with_session(&sid, |session| {
            session
                .browser
                .upload_many(&sel, &fps)
                .map_err(|e| format!("Browser upload failed: {e:?}"))?;
            if let Some(dir) = temp_dir_for_session {
                session.temp_uploads.push(dir);
            }
            Ok(())
        })?;
        let names: Vec<String> = fps
            .iter()
            .map(|p| p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string())
            .collect();
        Ok::<_, String>(json!({
            "session_id": sid,
            "selector": sel,
            "filename": names.first().cloned().unwrap_or_default(),
            "filenames": names,
            "count": names.len(),
            "size_bytes": size_bytes,
            "temporary": is_temp,
            "uploaded": true
        }))
    })
    .await;

    match res {
        Ok(Ok(val)) => ToolCallOutcome::Success(val),
        Ok(Err(e)) => {
            if let Some(dir) = temp_dir_opt {
                let _ = std::fs::remove_dir_all(dir);
            }
            ToolCallOutcome::ToolError(e)
        }
        Err(e) => {
            if let Some(dir) = temp_dir_opt {
                let _ = std::fs::remove_dir_all(dir);
            }
            ToolCallOutcome::ToolError(format!("Upload task failed: {e}"))
        }
    }
}

#[cfg(windows)]
async fn handle_browser_close(args: Value) -> ToolCallOutcome {
    let parsed: BrowserCloseArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let removed = BROWSER_SESSIONS
        .lock()
        .map_err(|_| "Browser session pool lock poisoned.".to_string())
        .map(|mut guard| guard.remove(&parsed.session_id));
    let closed = match removed {
        Ok(slot) => {
            let was_open = slot.is_some();
            // Closing the WebView blocks; keep it off the async runtime.
            let _ = tokio::task::spawn_blocking(move || drop(slot)).await;
            Ok(was_open)
        }
        Err(e) => Err(e),
    };
    match closed {
        Ok(was_open) => ToolCallOutcome::Success(json!({
            "session_id": parsed.session_id,
            "closed": was_open
        })),
        Err(e) => ToolCallOutcome::ToolError(e),
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::orchestrator::OrchestratorState;

    #[test]
    fn browser_open_requires_explicit_service_and_uses_canonical_start_urls() {
        let open_def = list_browser_tools()
            .into_iter()
            .find(|t| t.name == "browser_open")
            .expect("browser_open definition");
        assert_eq!(open_def.input_schema["required"], json!(["service"]));

        let ctx = ToolContext::Test {
            orchestrator: OrchestratorState::new(),
            allowed_roots: Vec::new(),
            accounts: json!([
                { "id": "threads-1", "name": "Social", "service": "threads" },
                { "id": "legacy-flow-1", "name": "Main Studio" }
            ]),
        };

        // Missing service in browser_open must fail rather than picking accounts[0].
        tauri::async_runtime::block_on(async {
            match handle_browser_open(&ctx, json!({})).await {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("missing field `service`"), "got: {msg}");
                }
                other => panic!("expected missing service ToolError, got {other:?}"),
            }

            match handle_browser_open(&ctx, json!({ "service": "google" })).await {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("Unknown service 'google'"), "got: {msg}");
                }
                other => panic!("expected unknown service ToolError, got {other:?}"),
            }
        });

        // Legacy v1 disk entries without a service field resolve only when "flow" is requested.
        let (svc, id, name) =
            resolve_service_and_profile(&ctx, "flow", None).expect("legacy flow matches");
        assert_eq!(svc, "flow");
        assert_eq!(id, "legacy-flow-1");
        assert_eq!(name, "Main Studio");

        assert!(resolve_service_and_profile(&ctx, "", None).is_err());
        assert!(resolve_service_and_profile(&ctx, "unknown", None).is_err());

        assert_eq!(
            resolve_browser_open_url("flow", None, None).unwrap(),
            "https://flow.google.com/"
        );
        assert_eq!(
            resolve_browser_open_url("flow", None, Some("/library")).unwrap(),
            "https://flow.google.com/library"
        );
        assert_eq!(
            resolve_browser_open_url("gemini", None, None).unwrap(),
            "https://gemini.google.com/app"
        );
        assert_eq!(
            resolve_browser_open_url("gemini", None, Some("/gem/abc")).unwrap(),
            "https://gemini.google.com/gem/abc"
        );
        assert_eq!(
            resolve_browser_open_url("aistudio", None, None).unwrap(),
            "https://aistudio.google.com/"
        );
        assert_eq!(
            resolve_browser_open_url("youtube", None, None).unwrap(),
            "https://studio.youtube.com/"
        );
        assert_eq!(
            resolve_browser_open_url("migoo", None, None).unwrap(),
            "https://migoo.ai/home"
        );
        assert_eq!(
            resolve_browser_open_url("threads", None, None).unwrap(),
            "https://www.threads.com/"
        );
    }
}
