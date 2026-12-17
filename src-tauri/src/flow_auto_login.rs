use std::{
    collections::HashSet,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const FRESH_LOGIN_SCRIPT: &str = include_str!("flow_fresh_login.js");
const LANDING_CLICK_SCRIPT: &str = include_str!("flow_landing_relogin.js");
const FLOW_START_URL: &str = "https://flow.google.com/";

static SKIP_CURRENT: AtomicBool = AtomicBool::new(false);
static CANCEL_BATCH: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowImportFilePayload {
    pub file_name: String,
    pub raw_text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowImportRow {
    pub line_number: usize,
    pub email: String,
    pub profile_name: String,
    pub password: String,
    pub status: &'static str,
    pub error: Option<String>,
}

fn is_valid_email(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 254 || trimmed.contains(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = trimmed.split_once('@') else {
        return false;
    };
    !local.is_empty() && !domain.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.')
}

fn detect_delimiter(line: &str) -> char {
    if line.contains('\t') {
        '\t'
    } else if line.contains(',') {
        ','
    } else if line.contains(';') {
        ';'
    } else {
        ','
    }
}

fn split_delimited_line(line: &str, delimiter: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '"' {
            if in_quotes && chars.peek() == Some(&'"') {
                chars.next();
                current.push('"');
            } else {
                in_quotes = !in_quotes;
            }
        } else if ch == delimiter && !in_quotes {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

fn is_header_row(fields: &[String]) -> bool {
    let first = fields
        .first()
        .map(|s| s.trim().trim_start_matches('\u{feff}').to_ascii_lowercase())
        .unwrap_or_default();
    if is_valid_email(&first) {
        return false;
    }
    matches!(first.as_str(), "email" | "e-mail" | "gmail" | "account" | "akun")
}

#[allow(dead_code)]
pub(crate) fn parse_flow_import_text(raw: &str, existing_emails: &HashSet<String>) -> Vec<FlowImportRow> {
    let mut rows = Vec::new();
    let mut seen_in_batch = HashSet::new();
    let mut header_checked = false;

    for (idx, raw_line) in raw.lines().enumerate() {
        let line_number = idx + 1;
        let trimmed = raw_line.trim().trim_start_matches('\u{feff}');
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let delimiter = detect_delimiter(trimmed);
        let fields = split_delimited_line(trimmed, delimiter);
        if !header_checked {
            header_checked = true;
            if is_header_row(&fields) {
                continue;
            }
        }
        let email = fields.first().cloned().unwrap_or_default().trim().to_ascii_lowercase();
        let password = fields.get(1).cloned().unwrap_or_default();
        let custom_name = fields.get(2).map(|s| s.trim()).unwrap_or("");
        let profile_name = if custom_name.is_empty() {
            email.clone()
        } else {
            custom_name.chars().take(80).collect()
        };

        if !is_valid_email(&email) {
            rows.push(FlowImportRow {
                line_number,
                email,
                profile_name,
                password,
                status: "invalid",
                error: Some("Invalid email address".into()),
            });
            continue;
        }

        let is_duplicate = existing_emails.contains(&email) || !seen_in_batch.insert(email.clone());
        rows.push(FlowImportRow {
            line_number,
            email,
            profile_name,
            password,
            status: if is_duplicate { "duplicate" } else { "ready" },
            error: if is_duplicate { Some("Already exists".into()) } else { None },
        });
    }

    rows
}

#[tauri::command]
pub async fn choose_flow_import_file() -> Result<Option<FlowImportFilePayload>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Choose CSV or TXT account list")
        .add_filter("Account list (CSV, TXT)", &["csv", "txt"])
        .pick_file()
        .await;
    let Some(file) = file else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_text = std::fs::read_to_string(&path)
            .map_err(|err| format!("Unable to read file: {err}"))?;
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("accounts.csv")
            .to_string();
        Ok(Some(FlowImportFilePayload { file_name, raw_text }))
    })
    .await
    .map_err(|err| err.to_string())?
}

#[tauri::command]
pub fn skip_flow_fresh_login() {
    SKIP_CURRENT.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn cancel_flow_fresh_login() {
    CANCEL_BATCH.store(true, Ordering::SeqCst);
    SKIP_CURRENT.store(true, Ordering::SeqCst);
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum FreshLocation {
    Landing,
    Working,
    GoogleAuth,
    VerificationChallenge,
    Unknown,
}

fn classify_url(raw: &str) -> FreshLocation {
    let Ok(url) = tauri::Url::parse(raw) else {
        return FreshLocation::Unknown;
    };
    if url.scheme() != "https" {
        return FreshLocation::Unknown;
    }
    let path = url.path().to_ascii_lowercase();
    if url.host_str() == Some("accounts.google.com")
        && (path.contains("recaptcha") || path.contains("captcha") || path.contains("/sorry"))
    {
        return FreshLocation::VerificationChallenge;
    }
    if matches!(url.host_str(), Some("www.google.com" | "google.com"))
        && (path.contains("recaptcha") || path.contains("/sorry"))
    {
        return FreshLocation::VerificationChallenge;
    }
    if url.host_str().is_some_and(|h| h != "flow.google.com" && h.ends_with(".google.com")) {
        return FreshLocation::GoogleAuth;
    }
    if url.host_str() != Some("flow.google.com") {
        return FreshLocation::Unknown;
    }
    match url.path() {
        "/about" => FreshLocation::Landing,
        "/" => FreshLocation::Working,
        p if p.starts_with("/project/") || p.starts_with("/library") => FreshLocation::Working,
        _ => FreshLocation::Unknown,
    }
}

/// True only for `https://accounts.google.com/...`, the one host where the
/// saved password may be typed.
fn is_google_accounts_url(raw: &str) -> bool {
    tauri::Url::parse(raw).is_ok_and(|url| {
        url.scheme() == "https" && url.host_str() == Some("accounts.google.com")
    })
}

async fn run_on_main<F, T>(app: &AppHandle, work: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        if !tx.is_closed() {
            let _ = tx.send(work());
        }
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(20), rx)
        .await
        .map_err(|_| "WebView operation timed out".to_string())?
        .map_err(|_| "WebView operation failed".to_string())?
}

#[tauri::command]
pub async fn run_flow_fresh_login(
    app: AppHandle,
    account_id: String,
    email: String,
    password: Option<String>,
    use_shared_password: bool,
    cleanup_on_failure: Option<bool>,
) -> Result<&'static str, String> {
    SKIP_CURRENT.store(false, Ordering::SeqCst);
    CANCEL_BATCH.store(false, Ordering::SeqCst);

    let clean_email = email.trim().to_ascii_lowercase();
    if !is_valid_email(&clean_email) {
        return Err("Invalid email address.".into());
    }

    let resolved_password = match password.filter(|p| !p.is_empty()) {
        Some(p) => Some(p),
        None if use_shared_password => crate::google_relogin::load_shared_password()?,
        None => None,
    };

    let open_app = app.clone();
    let open_id = account_id.clone();
    let open_email = clean_email.clone();
    let label = format!("flowpilot-fresh-login-{}", uuid::Uuid::new_v4());
    let open_label = label.clone();

    let profile_dir = run_on_main(&app, move || {
        let (profile_dir, args) =
            crate::webview_manager::flow_profile_dir_and_args(&open_app, &open_id)?;
        let url: tauri::Url = FLOW_START_URL.parse().map_err(|_| "Invalid Flow URL")?;
        let mut builder = WebviewWindowBuilder::new(
            &open_app,
            open_label,
            WebviewUrl::External(url),
        )
        .data_directory(profile_dir.clone())
        .inner_size(1024.0, 740.0)
        .title(format!("Flowpilot - Sign in ({open_email})"))
        .visible(true)
        .focused(true)
        .on_navigation(|url| url.scheme() == "https" || url.scheme() == "blob");
        if let Some(browser_args) = args {
            builder = builder.additional_browser_args(&browser_args);
        }
        builder.build().map_err(|e| e.to_string())?;
        Ok(profile_dir)
    })
    .await?;

    let email_json = serde_json::to_string(&clean_email).map_err(|e| e.to_string())?;
    let password_json =
        serde_json::to_string(resolved_password.as_deref().unwrap_or("")).map_err(|e| e.to_string())?;
    // The password is embedded only in the script used on accounts.google.com.
    // Other *.google.com prompt pages (some host user content) get an empty one.
    let eval_script = FRESH_LOGIN_SCRIPT
        .replace("__FLOWPILOT_EMAIL__", &email_json)
        .replace("__FLOWPILOT_PASSWORD__", &password_json);
    let prompt_only_script = FRESH_LOGIN_SCRIPT
        .replace("__FLOWPILOT_EMAIL__", &email_json)
        .replace("__FLOWPILOT_PASSWORD__", "\"\"");

    let outcome = async {
        let mut landing_clicked = false;
        let mut working_ticks: u32 = 0;
        let mut verification_emitted = false;
        let mut max_attempts: u32 = 75;

        for attempt in 0..300_u32 {
            if attempt >= max_attempts {
                break;
            }
            if CANCEL_BATCH.load(Ordering::SeqCst) {
                return Ok("cancelled");
            }
            if SKIP_CURRENT.load(Ordering::SeqCst) {
                return Ok("skipped");
            }
            tokio::time::sleep(Duration::from_secs(1)).await;

            let poll_app = app.clone();
            let poll_label = label.clone();
            let poll_url = run_on_main(&app, move || {
                let Some(win) = poll_app.get_webview_window(&poll_label) else {
                    return Ok(None);
                };
                win.url().map(|u| Some(u.to_string())).map_err(|e| e.to_string())
            })
            .await?;

            let Some(current_url) = poll_url else {
                return Ok("window_closed");
            };

            match classify_url(&current_url) {
                FreshLocation::Working if attempt >= 3 => {
                    working_ticks += 1;
                    if working_ticks >= 3 {
                        return Ok("signed_in");
                    }
                }
                FreshLocation::Working => {
                    working_ticks = 0;
                }
                FreshLocation::Landing => {
                    working_ticks = 0;
                    if !landing_clicked {
                        landing_clicked = true;
                        let click_app = app.clone();
                        let click_label = label.clone();
                        let _ = run_on_main(&app, move || {
                            if let Some(win) = click_app.get_webview_window(&click_label) {
                                let _ = win.eval(LANDING_CLICK_SCRIPT);
                            }
                            Ok(())
                        })
                        .await;
                    }
                }
                FreshLocation::VerificationChallenge => {
                    working_ticks = 0;
                    max_attempts = 300;
                    if !verification_emitted {
                        verification_emitted = true;
                        let _ = app.emit_to(
                            "main",
                            "flowpilot-flow-login-status",
                            serde_json::json!({
                                "accountId": account_id,
                                "status": "verification_required"
                            }),
                        );
                    }
                }
                FreshLocation::GoogleAuth => {
                    working_ticks = 0;
                    let ev_app = app.clone();
                    let ev_label = label.clone();
                    let script = if is_google_accounts_url(&current_url) {
                        eval_script.clone()
                    } else {
                        prompt_only_script.clone()
                    };
                    let rx = run_on_main(&app, move || {
                        let Some(win) = ev_app.get_webview_window(&ev_label) else {
                            return Ok(None);
                        };
                        let (tx, rx) = std::sync::mpsc::sync_channel(1);
                        win.eval_with_callback(script, move |result| {
                            let _ = tx.send(result);
                        })
                        .map_err(|e| e.to_string())?;
                        Ok(Some(rx))
                    })
                    .await?;

                    if let Some(rx) = rx {
                        let raw = tauri::async_runtime::spawn_blocking(move || {
                            rx.recv_timeout(Duration::from_secs(3)).ok()
                        })
                        .await
                        .map_err(|e| e.to_string())?;
                        if let Some(raw_val) = raw {
                            if let Ok(signal) = serde_json::from_str::<String>(&raw_val) {
                                match signal.as_str() {
                                    "wrong_password" => return Ok("wrong_password"),
                                    "account_not_found" => return Ok("account_not_found"),
                                    "password_missing" => return Ok("password_missing"),
                                    "verification_required" => {
                                        max_attempts = 300;
                                        if !verification_emitted {
                                            verification_emitted = true;
                                            let _ = app.emit_to(
                                                "main",
                                                "flowpilot-flow-login-status",
                                                serde_json::json!({
                                                    "accountId": account_id,
                                                    "status": "verification_required"
                                                }),
                                            );
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                FreshLocation::Unknown => {
                    working_ticks = 0;
                }
            }
        }
        Ok(if verification_emitted {
            "verification_timeout"
        } else {
            "timeout"
        })
    }
    .await;

    let close_app = app.clone();
    let close_label = label.clone();
    let _ = run_on_main(&app, move || {
        if let Some(win) = close_app.get_webview_window(&close_label) {
            let _ = win.destroy();
        }
        Ok(())
    })
    .await;

    let should_cleanup = cleanup_on_failure.unwrap_or(false)
        && !matches!(&outcome, Ok("signed_in"));
    if should_cleanup && profile_dir.exists() {
        let dir_to_remove = profile_dir;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            for _ in 0..6 {
                if std::fs::remove_dir_all(&dir_to_remove).is_ok() || !dir_to_remove.exists() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        })
        .await;
    }

    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_txt_and_csv_with_or_without_headers_and_workspace_emails() {
        let mut existing = HashSet::new();
        existing.insert("existing@gmail.com".to_string());

        let raw = "\
email,password,name
first@gmail.com,secret123
team@workspace.co.id;pass;Custom Team
onlyemail@gmail.com
existing@gmail.com,ignored
first@gmail.com,dup
not-an-email,pass
";
        let rows = parse_flow_import_text(raw, &existing);
        assert_eq!(rows.len(), 6);

        assert_eq!(rows[0].email, "first@gmail.com");
        assert_eq!(rows[0].profile_name, "first@gmail.com");
        assert_eq!(rows[0].password, "secret123");
        assert_eq!(rows[0].status, "ready");

        assert_eq!(rows[1].email, "team@workspace.co.id");
        assert_eq!(rows[1].profile_name, "Custom Team");
        assert_eq!(rows[1].password, "pass");
        assert_eq!(rows[1].status, "ready");

        assert_eq!(rows[2].email, "onlyemail@gmail.com");
        assert_eq!(rows[2].profile_name, "onlyemail@gmail.com");
        assert_eq!(rows[2].password, "");
        assert_eq!(rows[2].status, "ready");

        assert_eq!(rows[3].status, "duplicate");
        assert_eq!(rows[4].status, "duplicate");
        assert_eq!(rows[5].status, "invalid");
    }

    #[test]
    fn parses_headerless_csv_and_txt_lines() {
        let existing = HashSet::new();
        let raw = "user1@gmail.com,pw1\nuser2@company.io\t\"pw,2\"\nuser3@gmail.com\n";
        let rows = parse_flow_import_text(raw, &existing);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].email, "user1@gmail.com");
        assert_eq!(rows[0].password, "pw1");
        assert_eq!(rows[1].email, "user2@company.io");
        assert_eq!(rows[1].password, "pw,2");
        assert_eq!(rows[2].email, "user3@gmail.com");
        assert_eq!(rows[2].password, "");
    }

    #[test]
    fn password_is_only_sent_to_accounts_google_com() {
        assert!(is_google_accounts_url("https://accounts.google.com/v3/signin/identifier"));
        assert!(!is_google_accounts_url("https://sites.google.com/view/x"));
        assert!(!is_google_accounts_url("http://accounts.google.com/"));
        assert!(!is_google_accounts_url("https://accounts.google.com.evil.com/"));
    }

    #[test]
    fn fresh_login_script_is_scoped_to_google_accounts_and_detects_challenges() {
        assert!(FRESH_LOGIN_SCRIPT.contains("https://accounts.google.com"));
        assert!(FRESH_LOGIN_SCRIPT.contains("verification_required"));
        assert!(FRESH_LOGIN_SCRIPT.contains("wrong_password"));
        assert!(FRESH_LOGIN_SCRIPT.contains("#identifierId"));
        assert!(FRESH_LOGIN_SCRIPT.contains("#passwordNext"));
    }
}
