use std::path::PathBuf;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime};

use super::{touch_account, WebviewManager, WEBVIEW_LABEL_PREFIX};
pub(crate) const SUPPORTED_SERVICES: [&str; 15] = [
    "flow",
    "chatgpt",
    "claude",
    "gemini",
    "aistudio",
    "dola",
    "leonardo",
    "migoo",
    "suno",
    "pinterest",
    "threads",
    "facebook",
    "shopee",
    "tiktok",
    "youtube",
];

pub(crate) fn canonical_service_id(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "flow" => Ok("flow"),
        "chatgpt" => Ok("chatgpt"),
        "claude" => Ok("claude"),
        "gemini" => Ok("gemini"),
        "aistudio" => Ok("aistudio"),
        "dola" => Ok("dola"),
        "leonardo" => Ok("leonardo"),
        "migoo" => Ok("migoo"),
        "suno" => Ok("suno"),
        "pinterest" => Ok("pinterest"),
        "threads" => Ok("threads"),
        "facebook" => Ok("facebook"),
        "shopee" => Ok("shopee"),
        "tiktok" => Ok("tiktok"),
        "youtube" => Ok("youtube"),
        other => Err(format!(
            "Unknown service '{other}'. Valid services: {}.",
            SUPPORTED_SERVICES.join(", ")
        )),
    }
}

pub(crate) fn service_url(service: &str) -> Result<&'static str, String> {
    match service {
        "flow" => Ok("https://flow.google.com/"),
        "dola" => Ok("https://www.dola.com/"),
        "leonardo" => Ok("https://app.leonardo.ai/"),
        "chatgpt" => Ok("https://chatgpt.com/"),
        "migoo" => Ok("https://migoo.ai/home"),
        "gemini" => Ok("https://gemini.google.com/app"),
        "aistudio" => Ok("https://aistudio.google.com/"),
        "suno" => Ok("https://suno.com/"),
        "claude" => Ok("https://claude.ai/"),
        "pinterest" => Ok("https://www.pinterest.com/"),
        "threads" => Ok("https://www.threads.com/"),
        "facebook" => Ok("https://www.facebook.com/"),
        "shopee" => Ok("https://shopee.co.id/"),
        "tiktok" => Ok("https://www.tiktok.com/tiktokstudio"),
        "youtube" => Ok("https://studio.youtube.com/"),
        _ => Err("invalid service".to_string()),
    }
}

pub(super) fn uses_flow_session_directly(service: &str) -> bool {
    matches!(service, "gemini" | "aistudio" | "youtube")
}

pub(super) fn profile_key(service: &str, account_id: &str) -> Result<String, String> {
    service_url(service)?;
    validate_account_id(account_id)?;
    Ok(format!("{service}-{account_id}"))
}

pub(super) fn webview_label(profile_key: &str) -> String {
    format!("{WEBVIEW_LABEL_PREFIX}-{profile_key}")
}

// Webview labels remain per service account; only the disk profile is shared.
pub(super) fn session_key_from_accounts(accounts: &serde_json::Value, service: &str, account_id: &str) -> Result<String, String> {
    let own_key = profile_key(service, account_id)?;
    if let Some(account) = accounts.as_array().and_then(|rows| rows.iter().find(|row| {
        row.get("id").and_then(|v| v.as_str()) == Some(account_id)
            && row.get("service").and_then(|v| v.as_str()).unwrap_or("flow") == service
    })) {
        if let Some(source) = account.get("flowSessionId") {
            if service == "flow" { return Err("Flow profiles cannot link to another session".into()); }
            let source_id = source.as_str().ok_or("invalid Flow session id")?;
            return profile_key("flow", source_id);
        }
    }
    if uses_flow_session_directly(service) {
        let label = match service {
            "aistudio" => "AI Studio",
            "youtube" => "YouTube",
            _ => "Gemini",
        };
        return Err(format!("{label} profiles must be linked to an existing Flow profile."));
    }
    Ok(own_key)
}

pub(super) fn session_key<R: Runtime>(app: &AppHandle<R>, service: &str, account_id: &str) -> Result<String, String> {
    let accounts = crate::account_store::load_accounts(app.clone())?.unwrap_or(serde_json::Value::Null);
    session_key_from_accounts(&accounts, service, account_id)
}

// Linked cards borrow their source directory; they never own its deletion.
// An owner also keeps its directory while another card still references it.
pub(super) fn may_delete_session_directory(accounts: &serde_json::Value, service: &str, account_id: &str) -> Result<bool, String> {
    if uses_flow_session_directly(service) {
        return Ok(false);
    }
    let own_key = profile_key(service, account_id)?;
    let storage_key = session_key_from_accounts(accounts, service, account_id)?;
    if own_key != storage_key { return Ok(false); }
    if let Some(rows) = accounts.as_array() {
        for row in rows {
            let Some(id) = row.get("id").and_then(|v| v.as_str()) else { continue };
            let row_service = row.get("service").and_then(|v| v.as_str()).unwrap_or("flow");
            if id == account_id && row_service == service { continue; }
            if session_key_from_accounts(accounts, row_service, id)? == storage_key {
                return Ok(false);
            }
        }
    }
    Ok(true)
}



pub(super) fn validate_account_id(account_id: &str) -> Result<(), String> {
    if account_id.is_empty()
        || account_id.len() > 128
        || !account_id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        })
    {
        return Err("invalid account id".to_string());
    }
    Ok(())
}

pub(super) fn profile_path<R: Runtime>(app: &AppHandle<R>, profile_key: &str) -> Result<PathBuf, String> {
    let root = app
        .path()
        .resolve("webview-profiles", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())?;
    let profile = root.join(profile_key);
    if profile.parent() != Some(root.as_path()) {
        return Err("invalid account profile path".to_string());
    }
    Ok(profile)
}


// Only the app's known HTTPS services and associated CDNs may trigger multiple downloads
// without a new permission prompt. Supports embedded blob: origins from trusted services.
pub(crate) fn trusted_service_origin(url: &tauri::Url) -> bool {
    let effective_url = if url.scheme() == "blob" {
        if let Some(inner) = url.as_str().strip_prefix("blob:") {
            if let Ok(parsed) = inner.parse::<tauri::Url>() {
                if parsed.scheme() == "https" {
                    parsed
                } else {
                    return false;
                }
            } else {
                return false;
            }
        } else {
            return false;
        }
    } else if url.scheme() == "https" {
        url.clone()
    } else {
        return false;
    };
    let Some(host) = effective_url.host_str() else { return false; };
    matches!(
        host,
        "flow.google.com" | "labs.google" | "claude.ai" | "chatgpt.com" | "app.leonardo.ai" |
        "leonardo.ai" | "www.dola.com" | "dola.com" | "migoo.ai" |
        "www.migoo.ai" | "gemini.google.com" | "aistudio.google.com" | "suno.com" | "www.suno.com" |
        "pinterest.com" | "www.pinterest.com" | "threads.com" | "www.threads.com" |
        "facebook.com" | "www.facebook.com" |
        "shopee.co.id" | "www.shopee.co.id" | "affiliate.shopee.co.id" | "seller.shopee.co.id" |
        "youtube.com" | "www.youtube.com" | "studio.youtube.com" |
        "tiktok.com" | "www.tiktok.com"
    ) || host.ends_with(".oaiusercontent.com")
      || host.ends_with(".oaistatic.com")
      || host == "anthropic.com"
      || host.ends_with(".anthropic.com")
      || host == "claudeusercontent.com"
      || host.ends_with(".claudeusercontent.com")
      || host.ends_with(".googleusercontent.com")
      || host.ends_with(".googleapis.com")
      || host.ends_with(".gstatic.com")
      || host == "makersuite.google.com"
      || host.ends_with(".dola.com")
      || host.ends_with(".migoo.ai")
      || host.ends_with(".leonardo.ai")
      || host.ends_with(".suno.ai")
      || host.ends_with(".suno.com")
      || host.ends_with(".pinterest.com")
      || host.ends_with(".pinimg.com")
      || host.ends_with(".threads.com")
      || host.ends_with(".cdninstagram.com")
      || host.ends_with(".facebook.com")
      || host.ends_with(".fbcdn.net")
      || host.ends_with(".youtube.com")
      || host.ends_with(".shopee.co.id")
      || host.ends_with(".tiktok.com")
      || host.ends_with(".tiktokcdn.com")
      || host.ends_with(".tiktokv.com")
      || host.ends_with(".ibytedtos.com")
      || host.ends_with(".claude.ai")
}

pub(super) fn parse_bookmark_url(service: &str, url: &str) -> Result<tauri::Url, String> {
    let parsed: tauri::Url = url
        .parse()
        .map_err(|_| "invalid bookmark URL".to_string())?;
    let valid_target = parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && match service {
            "flow" => {
                (parsed.host_str() == Some("flow.google.com")
                    && (parsed.path() == "/" || parsed.path().starts_with("/project/")
                        || parsed.path().starts_with("/library")
                        || parsed.path() == "/shared/tool/c66ec783-8729-4035-9934-b7f48907365c"))
                || (parsed.host_str() == Some("labs.google")
                    && (parsed.path() == "/fx/tools/flow"
                        || parsed.path().starts_with("/fx/tools/flow/")))
            }
            "gemini" => parsed.host_str() == Some("gemini.google.com")
                || (parsed.host_str() == Some("share.gemini.google") && parsed.path() == "/jLVZLHqihx0e"),
            "chatgpt" => parsed.host_str() == Some("chatgpt.com"),
            "shopee" => parsed.host_str() == Some("shopee.co.id")
                || parsed.host_str().is_some_and(|host| host.ends_with(".shopee.co.id")),
            _ => false,
        };
    if valid_target {
        Ok(parsed)
    } else {
        Err(format!("unsupported {service} bookmark URL"))
    }
}

pub fn navigate_service_bookmark<R: Runtime>(
    app: &AppHandle<R>,
    account_id: String,
    service: String,
    url: String,
) -> Result<(), String> {
    let parsed = parse_bookmark_url(&service, &url)?;
    let key = profile_key(&service, &account_id)?;
    let state = app.state::<WebviewManager>();
    let _operation = state
        .operation
        .lock()
        .map_err(|_| "webview state unavailable")?;
    let active_account = state
        .active_account_id
        .lock()
        .map_err(|_| "webview state unavailable")?
        .clone();
    if active_account.as_deref() != Some(key.as_str()) {
        return Err(format!("{service} account is not active"));
    }
    let webview = app
        .get_webview(&webview_label(&key))
        .ok_or_else(|| format!("{service} WebView is not open"))?;
    webview.navigate(parsed).map_err(|e| e.to_string())?;
    touch_account(&state, &key)
}

#[cfg(test)]
mod session_tests {
    use super::{session_key_from_accounts, may_delete_session_directory};
    #[test]
    fn automatic_download_permissions_are_scoped_to_trusted_https_services() {
        use super::trusted_service_origin;
        let parse = |url: &str| url.parse::<tauri::Url>().unwrap();
        for url in [
            "https://claude.ai/new", "https://chatgpt.com/", "https://flow.google.com/",
            "https://labs.google/fx/tools/flow", "https://files.oaiusercontent.com/file",
            "https://www.pinterest.com/", "https://www.threads.com/", "https://www.tiktok.com/tiktokstudio",
            "https://aistudio.google.com/",
            "blob:https://claude.ai/3fae5655-01b2-4703-9856-22ca553f35f7",
            "blob:https://chatgpt.com/download-item",
            "blob:https://flow.google.com/asb/test"
        ] {
            assert!(trusted_service_origin(&parse(url)), "expected {url} to be trusted");
        }
        for url in [
            "https://claude.ai.evil.invalid/", "http://claude.ai/", "https://accounts.google.com/",
            "blob:http://claude.ai/insecure", "blob:https://evil.com/test", "about:blank"
        ] {
            assert!(!trusted_service_origin(&parse(url)), "expected {url} to NOT be trusted");
        }
    }

    use serde_json::json;

    #[test]
    fn social_profiles_are_distinct_and_can_borrow_a_flow_session() {
        use super::{profile_key, service_url};
        assert_eq!(service_url("pinterest").unwrap(), "https://www.pinterest.com/");
        assert_eq!(service_url("threads").unwrap(), "https://www.threads.com/");
        assert_eq!(profile_key("pinterest", "a").unwrap(), "pinterest-a");
        assert_eq!(profile_key("threads", "a").unwrap(), "threads-a");
        assert_eq!(service_url("facebook").unwrap(), "https://www.facebook.com/");
        assert_eq!(profile_key("facebook", "a").unwrap(), "facebook-a");
        assert_eq!(service_url("tiktok").unwrap(), "https://www.tiktok.com/tiktokstudio");
        assert_eq!(profile_key("tiktok", "a").unwrap(), "tiktok-a");
        assert_eq!(super::canonical_service_id("TikTok").unwrap(), "tiktok");
        let accounts = json!([
            {"id":"source","service":"flow"},
            {"id":"pin","service":"pinterest","flowSessionId":"source"},
            {"id":"thread","service":"threads","flowSessionId":"source"},
            {"id":"standalone","service":"threads"}
        ]);
        assert_eq!(session_key_from_accounts(&accounts, "pinterest", "pin").unwrap(), "flow-source");
        assert_eq!(session_key_from_accounts(&accounts, "threads", "thread").unwrap(), "flow-source");
        assert_eq!(session_key_from_accounts(&accounts, "threads", "standalone").unwrap(), "threads-standalone");
        assert!(!may_delete_session_directory(&accounts, "flow", "source").unwrap());
    }

    #[test]
    fn deletion_preserves_borrowed_and_referenced_session_directories() {
        let accounts = json!([
            {"id":"a","service":"flow"},
            {"id":"b","service":"claude","flowSessionId":"a"},
            {"id":"c","service":"chatgpt","flowSessionId":"a"},
            {"id":"d","service":"claude"}
        ]);
        assert!(!may_delete_session_directory(&accounts, "claude", "b").unwrap());
        assert!(!may_delete_session_directory(&accounts, "flow", "a").unwrap());
        assert!(may_delete_session_directory(&accounts, "claude", "d").unwrap());
        // Deleting the final borrowed card must not wipe an orphaned source.
        let orphan = json!([accounts[1].clone()]);
        assert!(!may_delete_session_directory(&orphan, "claude", "b").unwrap());
        let owner_only = json!([accounts[0].clone()]);
        assert!(may_delete_session_directory(&owner_only, "flow", "a").unwrap());
    }

    #[test]
    fn aistudio_reuses_flow_session_and_never_deletes_flow_directory() {
        use super::service_url;
        assert_eq!(service_url("aistudio").unwrap(), "https://aistudio.google.com/");
        assert_eq!(service_url("youtube").unwrap(), "https://studio.youtube.com/");
        let accounts = json!([
            {"id":"flow-1","service":"flow"},
            {"id":"ai-1","service":"aistudio","flowSessionId":"flow-1"},
            {"id":"ai-unlinked","service":"aistudio"},
            {"id":"yt-1","service":"youtube","flowSessionId":"flow-1"},
            {"id":"yt-unlinked","service":"youtube"}
        ]);
        assert_eq!(session_key_from_accounts(&accounts, "aistudio", "ai-1").unwrap(), "flow-flow-1");
        assert!(session_key_from_accounts(&accounts, "aistudio", "ai-unlinked").is_err());
        assert!(!may_delete_session_directory(&accounts, "aistudio", "ai-1").unwrap());
        assert!(!may_delete_session_directory(&accounts, "aistudio", "ai-unlinked").unwrap());
        assert_eq!(session_key_from_accounts(&accounts, "youtube", "yt-1").unwrap(), "flow-flow-1");
        assert!(session_key_from_accounts(&accounts, "youtube", "yt-unlinked").is_err());
        assert!(!may_delete_session_directory(&accounts, "youtube", "yt-1").unwrap());
        assert!(!may_delete_session_directory(&accounts, "youtube", "yt-unlinked").unwrap());
        assert!(!may_delete_session_directory(&accounts, "flow", "flow-1").unwrap());
    }

    #[test]
    fn legacy_and_normal_profiles_keep_their_existing_directories() {
        let accounts = json!([{"id":"a","name":"Original"}, {"id":"b","service":"chatgpt"}]);
        assert_eq!(session_key_from_accounts(&accounts, "flow", "a").unwrap(), "flow-a");
        assert_eq!(session_key_from_accounts(&accounts, "chatgpt", "b").unwrap(), "chatgpt-b");
        assert_eq!(session_key_from_accounts(&accounts, "claude", "new").unwrap(), "claude-new");
    }

    #[test]
    fn selected_identity_survives_rename_and_source_card_deletion() {
        let accounts = json!([
            {"id":"a","service":"flow","name":"Renamed Flow"},
            {"id":"b","service":"chatgpt","name":"GPT Work","flowSessionId":"a"},
            {"id":"c","service":"dola","flowSessionId":"other"}
        ]);
        assert_eq!(session_key_from_accounts(&accounts, "chatgpt", "b").unwrap(), "flow-a");
        assert_eq!(session_key_from_accounts(&accounts, "dola", "c").unwrap(), "flow-other");
        assert_eq!(session_key_from_accounts(&accounts, "claude", "unlinked").unwrap(), "claude-unlinked");
        let remaining = json!([accounts[1].clone()]);
        assert_eq!(session_key_from_accounts(&remaining, "chatgpt", "b").unwrap(), "flow-a");
    }

    #[test]
    fn linked_ids_cannot_escape_the_profile_root() {
        let accounts = json!([{"id":"b","service":"chatgpt","flowSessionId":"../other"}]);
        assert!(session_key_from_accounts(&accounts, "chatgpt", "b").is_err());
        let accounts = json!([{"id":"a","service":"flow","flowSessionId":"b"}]);
        assert!(session_key_from_accounts(&accounts, "flow", "a").is_err());
    }
}
