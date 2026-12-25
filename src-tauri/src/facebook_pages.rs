//! Facebook Page publishing through Meta's official Graph API.
//! Page access tokens stay in Windows Credential Manager, one entry per Page;
//! facebook-pages.json holds only Page ids, names and token expiry.
use std::{
    collections::BTreeMap,
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

use keyring::Entry;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{path::BaseDirectory, AppHandle, Manager, Runtime};

const GRAPH: &str = "https://graph.facebook.com/v24.0";
const GRAPH_VIDEO: &str = "https://graph-video.facebook.com/v24.0";
const CREDENTIAL_SERVICE: &str = "Flowpilot.FacebookPage";
pub(crate) const MAX_PHOTOS: usize = 10;
pub(crate) const MAX_PHOTO_BYTES: u64 = 10 * 1024 * 1024;
pub(crate) const MAX_VIDEO_BYTES: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_MESSAGE_CHARS: usize = 60_000;
pub(crate) const PHOTO_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "bmp"];
pub(crate) const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "m4v"];
static INDEX_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub id: String,
    pub name: String,
    /// Unix seconds. 0 means the token never expires; None means Facebook did not say.
    pub expires_at: Option<i64>,
}

pub(crate) type PageIndex = BTreeMap<String, Vec<PageInfo>>;

fn index_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .resolve("facebook-pages.json", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())
}

fn read_index(file: &Path) -> Result<PageIndex, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "The saved Facebook Page list is corrupt.".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PageIndex::new()),
        Err(_) => Err("Unable to read the saved Facebook Page list.".into()),
    }
}

fn write_index(file: &Path, index: &PageIndex) -> Result<(), String> {
    let bytes = serde_json::to_vec(index).map_err(|e| e.to_string())?;
    crate::atomic_store::write(file, &bytes)
}

pub(crate) fn load_index<R: Runtime>(app: &AppHandle<R>) -> Result<PageIndex, String> {
    let _guard = INDEX_LOCK.lock().map_err(|_| "Facebook Page storage lock unavailable")?;
    read_index(&index_path(app)?)
}

fn excluded_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .resolve("facebook-pages-excluded.json", BaseDirectory::AppLocalData)
        .map_err(|e| e.to_string())
}

fn read_excluded(file: &Path) -> Result<Vec<String>, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "The excluded Facebook Page list is corrupt.".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("Unable to read the excluded Facebook Page list.".into()),
    }
}

/// Page ids that automation (Affiliate, MCP posting) skips. A local list only: the tokens stay saved, nothing is
/// changed on Facebook, and a Page can be included again at any time.
pub(crate) fn load_excluded<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<String>, String> {
    let _guard = INDEX_LOCK.lock().map_err(|_| "Facebook Page storage lock unavailable")?;
    read_excluded(&excluded_path(app)?)
}

/// The connected Pages without the excluded ones.
pub(crate) fn without_excluded(mut index: PageIndex, excluded: &[String]) -> PageIndex {
    for pages in index.values_mut() {
        pages.retain(|page| !excluded.contains(&page.id));
    }
    index
}

#[tauri::command]
pub fn facebook_excluded_pages<R: Runtime>(app: AppHandle<R>) -> Result<Vec<String>, String> {
    load_excluded(&app)
}

#[tauri::command]
pub fn facebook_exclude_pages<R: Runtime>(app: AppHandle<R>, page_ids: Vec<String>) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = page_ids.into_iter().filter(|id| valid_page_id(id)).collect();
    ids.sort();
    ids.dedup();
    let _guard = INDEX_LOCK.lock().map_err(|_| "Facebook Page storage lock unavailable")?;
    crate::atomic_store::write(&excluded_path(&app)?, &serde_json::to_vec(&ids).map_err(|e| e.to_string())?)?;
    Ok(ids)
}

fn valid_account_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn valid_page_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.bytes().all(|c| c.is_ascii_digit())
}

fn credential(account_id: &str, page_id: &str) -> Result<Entry, String> {
    Entry::new(CREDENTIAL_SERVICE, &format!("{account_id}/{page_id}"))
        .map_err(|_| "Windows Credential Manager is unavailable.".into())
}

fn load_token(account_id: &str, page_id: &str) -> Result<String, String> {
    match credential(account_id, page_id)?.get_password() {
        Ok(token) if !token.is_empty() => Ok(token),
        Ok(_) | Err(keyring::Error::NoEntry) => {
            Err("No saved token for this Facebook Page. Open the profile in Flowpilot and use Replace token.".into())
        }
        Err(_) => Err("Windows Credential Manager is unavailable.".into()),
    }
}

fn delete_token(account_id: &str, page_id: &str) {
    if let Ok(entry) = credential(account_id, page_id) {
        let _ = entry.delete_credential();
    }
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(30 * 60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not start the HTTPS client.".into())
}

pub(crate) fn graph_error_message(error: &Value) -> String {
    let code = error.get("code").and_then(Value::as_i64).unwrap_or(0);
    let message: String = error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("unknown error")
        .chars()
        .take(300)
        .collect();
    match code {
        190 => format!("The Facebook token is invalid or expired; open the profile in Flowpilot and use Replace token. ({message})"),
        10 | 200..=299 => format!(
            "Facebook denied permission; the token needs pages_manage_posts, pages_read_engagement and pages_show_list. ({message})"
        ),
        4 | 17 | 32 | 613 => format!("Facebook rate limit reached; try again later. ({message})"),
        _ => format!("Facebook error {code}: {message}"),
    }
}

// Tokens travel in the Authorization header or the body; errors never carry the URL.
fn graph_result(response: Result<reqwest::blocking::Response, reqwest::Error>) -> Result<Value, String> {
    let response = response.map_err(|e| format!("Facebook request failed: {}", e.without_url()))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .map_err(|e| format!("Facebook response was interrupted: {}", e.without_url()))?;
    let body: Value = serde_json::from_slice(&bytes)
        .map_err(|_| format!("Facebook returned an unreadable response (HTTP {status})."))?;
    if let Some(error) = body.get("error") {
        return Err(graph_error_message(error));
    }
    if !status.is_success() {
        return Err(format!("Facebook returned HTTP {status}."));
    }
    Ok(body)
}

#[derive(Deserialize)]
struct GraphPage {
    id: String,
    name: String,
    access_token: Option<String>,
}

/// Accepts either a Page token or a user token that manages one or more Pages.
fn discover_pages(client: &reqwest::blocking::Client, token: &str) -> Result<Vec<(String, String, String)>, String> {
    let me = graph_result(
        client
            .get(format!("{GRAPH}/me"))
            .query(&[("fields", "id,name"), ("metadata", "1")])
            .bearer_auth(token)
            .send(),
    )?;
    let kind = me.pointer("/metadata/type").and_then(Value::as_str);
    let own_page = || -> Result<Vec<(String, String, String)>, String> {
        let id = me.get("id").and_then(Value::as_str).ok_or("Facebook did not return the Page id.")?;
        let name = me.get("name").and_then(Value::as_str).unwrap_or(id);
        Ok(vec![(id.to_string(), name.to_string(), token.to_string())])
    };
    if kind == Some("page") {
        return own_page();
    }
    let accounts = graph_result(
        client
            .get(format!("{GRAPH}/me/accounts"))
            .query(&[("fields", "id,name,access_token"), ("limit", "100")])
            .bearer_auth(token)
            .send(),
    );
    let accounts = match accounts {
        Ok(body) => body,
        Err(_) if kind.is_none() => return own_page(),
        Err(error) => return Err(error),
    };
    let pages: Vec<GraphPage> = serde_json::from_value(accounts.get("data").cloned().unwrap_or(json!([])))
        .map_err(|_| "Facebook returned an unexpected Page list.")?;
    Ok(pages
        .into_iter()
        .filter_map(|page| page.access_token.map(|token| (page.id, page.name, token)))
        .collect())
}

fn token_expiry(client: &reqwest::blocking::Client, token: &str) -> Option<i64> {
    let body = graph_result(
        client
            .get(format!("{GRAPH}/debug_token"))
            .query(&[("input_token", token)])
            .bearer_auth(token)
            .send(),
    )
    .ok()?;
    body.pointer("/data/expires_at").and_then(Value::as_i64)
}

fn connect_blocking(file: &Path, account_id: &str, token: &str) -> Result<Vec<PageInfo>, String> {
    let token = token.trim();
    if token.len() < 20 || token.len() > 2048 || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Paste a valid Facebook access token.".into());
    }
    let client = client()?;
    let pages = discover_pages(&client, token)?;
    if pages.is_empty() {
        return Err("This token cannot manage any Facebook Page. Generate it with pages_show_list, pages_manage_posts and pages_read_engagement.".into());
    }
    let mut infos = Vec::new();
    for (id, name, page_token) in pages {
        if !valid_page_id(&id) {
            continue;
        }
        let expires_at = token_expiry(&client, &page_token);
        credential(account_id, &id)?
            .set_password(&page_token)
            .map_err(|_| "Could not save the Page token in Windows Credential Manager.")?;
        infos.push(PageInfo { id, name: name.chars().take(200).collect(), expires_at });
    }
    if infos.is_empty() {
        return Err("Facebook returned no usable Page.".into());
    }
    let _guard = INDEX_LOCK.lock().map_err(|_| "Facebook Page storage lock unavailable")?;
    let mut index = read_index(file)?;
    let previous = index.insert(account_id.to_string(), infos.clone()).unwrap_or_default();
    write_index(file, &index)?;
    for old in previous {
        if !infos.iter().any(|page| page.id == old.id) {
            delete_token(account_id, &old.id);
        }
    }
    Ok(infos)
}

pub(crate) fn ensure_facebook_account<R: Runtime>(app: &AppHandle<R>, account_id: &str) -> Result<(), String> {
    if !valid_account_id(account_id) {
        return Err("invalid account id".into());
    }
    let accounts = crate::account_store::load_accounts(app.clone())?.unwrap_or(Value::Null);
    let exists = accounts.as_array().is_some_and(|rows| {
        rows.iter().any(|row| {
            row.get("id").and_then(Value::as_str) == Some(account_id)
                && row.get("service").and_then(Value::as_str) == Some("facebook")
        })
    });
    if exists { Ok(()) } else { Err("Facebook profile not found.".into()) }
}

#[tauri::command]
pub fn facebook_pages_list<R: Runtime>(app: AppHandle<R>) -> Result<PageIndex, String> {
    load_index(&app)
}

#[tauri::command]
pub async fn facebook_pages_connect<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    token: String,
) -> Result<Vec<PageInfo>, String> {
    ensure_facebook_account(&app, &account_id)?;
    let file = index_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || connect_blocking(&file, &account_id, &token))
        .await
        .map_err(|_| "The Facebook connect task failed.".to_string())?
}

#[tauri::command]
pub fn facebook_pages_disconnect<R: Runtime>(app: AppHandle<R>, account_id: String) -> Result<(), String> {
    if !valid_account_id(&account_id) {
        return Err("invalid account id".into());
    }
    forget(&app, &account_id)
}

/// Removes a profile's Page tokens. Writes the index only when it held the profile.
pub(crate) fn forget<R: Runtime>(app: &AppHandle<R>, account_id: &str) -> Result<(), String> {
    let file = index_path(app)?;
    let _guard = INDEX_LOCK.lock().map_err(|_| "Facebook Page storage lock unavailable")?;
    let mut index = read_index(&file)?;
    let Some(pages) = index.remove(account_id) else { return Ok(()) };
    write_index(&file, &index)?;
    for page in pages {
        delete_token(account_id, &page.id);
    }
    Ok(())
}

pub(crate) struct PostRequest {
    pub account_id: String,
    pub page_id: String,
    pub message: Option<String>,
    pub link: Option<String>,
    pub photos: Vec<PathBuf>,
    pub video: Option<PathBuf>,
    pub video_title: Option<String>,
    pub scheduled_at: Option<i64>,
}

fn upload_filename(path: &Path) -> String {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("upload");
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .take(100)
        .collect();
    if cleaned.is_empty() { "upload".into() } else { cleaned }
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("mp4" | "m4v") => "video/mp4",
        Some("mov") => "video/quicktime",
        _ => "application/octet-stream",
    }
}

/// Streams the file as multipart/form-data without buffering it in memory.
fn upload(
    client: &reqwest::blocking::Client,
    url: &str,
    token: &str,
    fields: &[(&str, String)],
    file: &Path,
) -> Result<Value, String> {
    let boundary = format!("flowpilot-{}", uuid::Uuid::new_v4().simple());
    let mut head = Vec::new();
    for (name, value) in fields {
        head.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes(),
        );
    }
    head.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"source\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            upload_filename(file),
            mime_for(file)
        )
        .as_bytes(),
    );
    let tail = format!("\r\n--{boundary}--\r\n").into_bytes();
    let handle = fs::File::open(file).map_err(|e| format!("Cannot read {}: {e}", file.display()))?;
    let length = handle.metadata().map_err(|e| e.to_string())?.len();
    let total = head.len() as u64 + length + tail.len() as u64;
    let reader = Cursor::new(head).chain(handle.take(length)).chain(Cursor::new(tail));
    graph_result(
        client
            .post(url)
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, format!("multipart/form-data; boundary={boundary}"))
            .body(reqwest::blocking::Body::sized(reader, total))
            .send(),
    )
}

fn string_field(body: &Value, key: &str) -> Option<String> {
    body.get(key).and_then(|v| v.as_str().map(str::to_owned).or_else(|| v.as_i64().map(|n| n.to_string())))
}

pub(crate) fn publish_blocking(request: &PostRequest) -> Result<Value, String> {
    if !valid_account_id(&request.account_id) || !valid_page_id(&request.page_id) {
        return Err("invalid Facebook Page reference".into());
    }
    let token = load_token(&request.account_id, &request.page_id)?;
    let client = client()?;
    let page = &request.page_id;
    let mut schedule: Vec<(&str, String)> = Vec::new();
    if let Some(at) = request.scheduled_at {
        schedule.push(("published", "false".into()));
        schedule.push(("scheduled_publish_time", at.to_string()));
    }
    let scheduled = request.scheduled_at.is_some();

    if let Some(video) = &request.video {
        let mut fields = schedule.clone();
        if let Some(message) = &request.message {
            fields.push(("description", message.clone()));
        }
        if let Some(title) = &request.video_title {
            fields.push(("title", title.clone()));
        }
        let body = upload(&client, &format!("{GRAPH_VIDEO}/{page}/videos"), &token, &fields, video)?;
        let id = string_field(&body, "id").ok_or("Facebook did not return the video id.")?;
        let url = format!("https://www.facebook.com/{page}/videos/{id}");
        return Ok(json!({
            "type": "video",
            "video_id": id,
            "url": url,
            "scheduled": scheduled,
        }));
    }

    if request.photos.len() == 1 {
        let mut fields = schedule.clone();
        if let Some(message) = &request.message {
            fields.push(("caption", message.clone()));
        }
        let body = upload(&client, &format!("{GRAPH}/{page}/photos"), &token, &fields, &request.photos[0])?;
        let photo_id = string_field(&body, "id");
        let post_id = string_field(&body, "post_id");
        let url = post_id.as_ref().or(photo_id.as_ref()).map(|id| format!("https://www.facebook.com/{id}"));
        return Ok(json!({
            "type": "photo",
            "photo_id": photo_id,
            "post_id": post_id,
            "url": url,
            "scheduled": scheduled,
        }));
    }

    let mut form: Vec<(String, String)> = schedule.iter().map(|(k, v)| (k.to_string(), v.clone())).collect();
    if let Some(message) = &request.message {
        form.push(("message".into(), message.clone()));
    }
    if let Some(link) = &request.link {
        form.push(("link".into(), link.clone()));
    }
    let mut photo_ids = Vec::new();
    for photo in &request.photos {
        // Unpublished photos become one multi-photo post through attached_media.
        let mut fields = vec![("published", "false".to_string())];
        if scheduled {
            fields.push(("temporary", "true".to_string()));
        }
        let body = upload(&client, &format!("{GRAPH}/{page}/photos"), &token, &fields, photo)?;
        let id = string_field(&body, "id").ok_or("Facebook did not return a photo id.")?;
        form.push((format!("attached_media[{}]", photo_ids.len()), json!({ "media_fbid": id }).to_string()));
        photo_ids.push(id);
    }
    let body = graph_result(client.post(format!("{GRAPH}/{page}/feed")).bearer_auth(&token).form(&form).send())?;
    let post_id = string_field(&body, "id").ok_or("Facebook did not return the post id.")?;
    let kind = if photo_ids.is_empty() { "post" } else { "photos" };
    let url = format!("https://www.facebook.com/{post_id}");
    Ok(json!({
        "type": kind,
        "post_id": post_id,
        "photo_ids": photo_ids,
        "url": url,
        "scheduled": scheduled,
    }))
}

/// Post ids are "{page_id}_{post_id}"; only posts of the given Page are accepted.
pub(crate) fn valid_post_id(page_id: &str, post_id: &str) -> bool {
    post_id.len() <= 80
        && post_id
            .strip_prefix(page_id)
            .and_then(|rest| rest.strip_prefix('_'))
            .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|c| c.is_ascii_digit()))
}

fn page_token(account_id: &str, page_id: &str) -> Result<String, String> {
    if !valid_account_id(account_id) || !valid_page_id(page_id) {
        return Err("invalid Facebook Page reference".into());
    }
    load_token(account_id, page_id)
}

fn summary_count(post: &Value, field: &str) -> Option<i64> {
    post.pointer(&format!("/{field}/summary/total_count")).and_then(Value::as_i64)
}

/// Recent published posts, or scheduled posts, of one Page, newest first.
pub(crate) fn list_posts_blocking(
    account_id: &str,
    page_id: &str,
    scheduled: bool,
    after: Option<&str>,
    limit: u32,
) -> Result<Value, String> {
    let token = page_token(account_id, page_id)?;
    let client = client()?;
    let (edge, fields) = if scheduled {
        ("scheduled_posts", "id,message,created_time,scheduled_publish_time,permalink_url,full_picture")
    } else {
        (
            "published_posts",
            "id,message,created_time,permalink_url,full_picture,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)",
        )
    };
    let limit = limit.clamp(1, 50).to_string();
    let mut query = vec![("fields", fields), ("limit", limit.as_str())];
    if let Some(cursor) = after.filter(|c| !c.is_empty() && c.len() <= 512) {
        query.push(("after", cursor));
    }
    let body = graph_result(client.get(format!("{GRAPH}/{page_id}/{edge}")).query(&query).bearer_auth(&token).send())?;
    let posts: Vec<Value> = body
        .get("data")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|post| {
                    let id = string_field(post, "id").unwrap_or_default();
                    let url = string_field(post, "permalink_url").unwrap_or_else(|| format!("https://www.facebook.com/{id}"));
                    json!({
                        "id": id,
                        "message": string_field(post, "message"),
                        "created_time": string_field(post, "created_time"),
                        "scheduled_publish_time": post.get("scheduled_publish_time").and_then(Value::as_i64),
                        "picture": string_field(post, "full_picture"),
                        "url": url,
                        "reactions": summary_count(post, "reactions"),
                        "comments": summary_count(post, "comments"),
                        "shares": post.pointer("/shares/count").and_then(Value::as_i64),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let next = if body.pointer("/paging/next").is_some() {
        body.pointer("/paging/cursors/after").and_then(Value::as_str).map(str::to_owned)
    } else {
        None
    };
    Ok(json!({ "posts": posts, "next": next }))
}

/// Edits a post's text, publishes a scheduled post now, or moves its schedule.
pub(crate) fn update_post_blocking(
    account_id: &str,
    page_id: &str,
    post_id: &str,
    message: Option<&str>,
    publish_now: bool,
    scheduled_at: Option<i64>,
) -> Result<Value, String> {
    if !valid_post_id(page_id, post_id) {
        return Err("This post does not belong to the selected Page.".into());
    }
    if publish_now && scheduled_at.is_some() {
        return Err("Choose either publish now or a new schedule, not both.".into());
    }
    let mut form: Vec<(&str, String)> = Vec::new();
    if let Some(text) = message {
        if text.chars().count() > MAX_MESSAGE_CHARS {
            return Err(format!("The text is longer than {MAX_MESSAGE_CHARS} characters."));
        }
        form.push(("message", text.to_string()));
    }
    if publish_now {
        form.push(("is_published", "true".into()));
    }
    if let Some(at) = scheduled_at {
        form.push(("scheduled_publish_time", at.to_string()));
    }
    if form.is_empty() {
        return Err("Nothing to change.".into());
    }
    let token = page_token(account_id, page_id)?;
    let client = client()?;
    graph_result(client.post(format!("{GRAPH}/{post_id}")).bearer_auth(&token).form(&form).send())?;
    Ok(json!({ "post_id": post_id, "url": format!("https://www.facebook.com/{post_id}") }))
}

pub(crate) fn delete_post_blocking(account_id: &str, page_id: &str, post_id: &str) -> Result<Value, String> {
    if !valid_post_id(page_id, post_id) {
        return Err("This post does not belong to the selected Page.".into());
    }
    let token = page_token(account_id, page_id)?;
    let client = client()?;
    graph_result(client.delete(format!("{GRAPH}/{post_id}")).bearer_auth(&token).send())?;
    Ok(json!({ "post_id": post_id, "deleted": true }))
}

/// Files the user picked in the Add post dialog. The UI may publish only these,
/// so a compromised page script cannot upload arbitrary local files.
static CHOSEN_MEDIA: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Same window as the MCP tool: 10 minutes to 180 days ahead.
pub(crate) fn check_schedule(at: i64, now: i64) -> Result<i64, String> {
    if at < now + 600 {
        return Err("Schedule at least 10 minutes from now.".into());
    }
    if at > now + 180 * 86_400 {
        return Err("Schedule at most 180 days ahead.".into());
    }
    Ok(at)
}

#[tauri::command]
pub async fn facebook_choose_media(kind: String) -> Result<Vec<String>, String> {
    let dialog = rfd::AsyncFileDialog::new();
    let files = match kind.as_str() {
        "photo" => dialog.add_filter("Photo", PHOTO_EXTENSIONS).pick_files().await.unwrap_or_default(),
        "video" => dialog.add_filter("Video", VIDEO_EXTENSIONS).pick_file().await.into_iter().collect(),
        _ => return Err("invalid media kind".into()),
    };
    let (extensions, max) = if kind == "photo" { (PHOTO_EXTENSIONS, MAX_PHOTO_BYTES) } else { (VIDEO_EXTENSIONS, MAX_VIDEO_BYTES) };
    let mut chosen = Vec::new();
    for file in files.into_iter().take(MAX_PHOTOS) {
        let path = file.path().to_path_buf();
        let ext_ok = path.extension().and_then(|e| e.to_str()).is_some_and(|e| extensions.contains(&e.to_ascii_lowercase().as_str()));
        let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if !ext_ok || !path.is_file() || size == 0 || size > max {
            return Err(format!("{} is not a supported file or is too large.", upload_filename(&path)));
        }
        chosen.push(path);
    }
    let mut allowed = CHOSEN_MEDIA.lock().map_err(|_| "media list unavailable")?;
    for path in &chosen {
        if !allowed.contains(path) {
            allowed.push(path.clone());
        }
    }
    let overflow = allowed.len().saturating_sub(100);
    allowed.drain(..overflow);
    Ok(chosen.iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Files Flowpilot itself made for the Affiliate menu (joined videos, saved pictures) may be posted like files the
/// user picked: the Affiliate Rust commands add them here, never page code.
pub(crate) fn allow_generated_media(path: &Path) {
    if let Ok(mut allowed) = CHOSEN_MEDIA.lock() {
        let path = path.to_path_buf();
        if !allowed.contains(&path) {
            allowed.push(path);
        }
        let overflow = allowed.len().saturating_sub(100);
        allowed.drain(..overflow);
    }
}

/// Whether a file was picked by the user or made by Flowpilot for the Affiliate menu.
pub(crate) fn is_allowed_media(path: &Path) -> bool {
    CHOSEN_MEDIA.lock().map(|allowed| allowed.iter().any(|p| p == path)).unwrap_or(false)
}

/// A picture uploaded to the Page as a hidden, temporary photo nobody sees; only its public address is returned
/// (Threads takes pictures from an address). Affiauto fbpost.js uploadPhoto(hidden) + photoUrl.
pub(crate) fn hidden_photo_url(account_id: &str, page_id: &str, photo: &Path) -> Result<String, String> {
    let token = page_token(account_id, page_id)?;
    let client = client()?;
    let fields = vec![("published", "false".to_string()), ("temporary", "true".to_string())];
    let body = upload(&client, &format!("{GRAPH}/{page_id}/photos"), &token, &fields, photo)?;
    let id = string_field(&body, "id").ok_or("Facebook did not return a photo id.")?;
    let info = graph_result(client.get(format!("{GRAPH}/{id}")).bearer_auth(&token).query(&[("fields", "images")]).send())?;
    info.get("images")
        .and_then(Value::as_array)
        .and_then(|list| list.iter().max_by_key(|i| i.get("width").and_then(Value::as_i64).unwrap_or(0)))
        .and_then(|i| i.get("source").and_then(Value::as_str))
        .map(str::to_owned)
        .ok_or_else(|| "Facebook did not give the photo address.".into())
}

fn chosen_path(raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    let allowed = CHOSEN_MEDIA.lock().map_err(|_| "media list unavailable")?;
    if allowed.contains(&path) { Ok(path) } else { Err("Choose the file again with the Add photo/video button.".into()) }
}

fn optional_text(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn facebook_publish<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    page_id: String,
    message: Option<String>,
    link: Option<String>,
    photos: Vec<String>,
    video: Option<String>,
    schedule_at: Option<i64>,
) -> Result<Value, String> {
    ensure_facebook_account(&app, &account_id)?;
    let message = optional_text(message);
    let link = optional_text(link);
    if message.as_ref().is_some_and(|m| m.chars().count() > MAX_MESSAGE_CHARS) {
        return Err(format!("The text is longer than {MAX_MESSAGE_CHARS} characters."));
    }
    if photos.len() > MAX_PHOTOS {
        return Err(format!("At most {MAX_PHOTOS} photos per post."));
    }
    if !photos.is_empty() && video.is_some() {
        return Err("A post can have photos or one video, not both.".into());
    }
    if let Some(url) = &link {
        if !url.starts_with("https://") || url.len() > 2048 {
            return Err("The link must start with https://".into());
        }
        if !photos.is_empty() || video.is_some() {
            return Err("A link can only be added to a text post.".into());
        }
    }
    if message.is_none() && link.is_none() && photos.is_empty() && video.is_none() {
        return Err("Write something or add a photo or video.".into());
    }
    let scheduled_at = schedule_at.map(|at| check_schedule(at, now_unix())).transpose()?;
    let request = PostRequest {
        account_id,
        page_id,
        message,
        link,
        photos: photos.iter().map(|p| chosen_path(p)).collect::<Result<_, _>>()?,
        video: video.as_deref().map(chosen_path).transpose()?,
        video_title: None,
        scheduled_at,
    };
    tauri::async_runtime::spawn_blocking(move || publish_blocking(&request))
        .await
        .map_err(|_| "The Facebook publish task failed.".to_string())?
}

/// Opens a facebook.com address in the default browser (Token profiles have no
/// signed-in WebView of their own).
#[tauri::command]
pub fn facebook_open_url(url: String) -> Result<(), String> {
    let parsed: tauri::Url = url.trim().parse().map_err(|_| "invalid address")?;
    let host = parsed.host_str().unwrap_or("");
    if parsed.scheme() != "https"
        || !(host == "facebook.com" || host.ends_with(".facebook.com"))
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Only facebook.com addresses can be opened.".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(parsed.as_str())
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Opening the browser is only supported on Windows.".into())
    }
}

#[tauri::command]
pub async fn facebook_page_posts<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    page_id: String,
    scheduled: bool,
    after: Option<String>,
) -> Result<Value, String> {
    ensure_facebook_account(&app, &account_id)?;
    tauri::async_runtime::spawn_blocking(move || list_posts_blocking(&account_id, &page_id, scheduled, after.as_deref(), 20))
        .await
        .map_err(|_| "The Facebook task failed.".to_string())?
}

#[tauri::command]
pub async fn facebook_post_update<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    page_id: String,
    post_id: String,
    message: Option<String>,
    publish_now: bool,
    schedule_at: Option<i64>,
) -> Result<Value, String> {
    ensure_facebook_account(&app, &account_id)?;
    let scheduled_at = schedule_at.map(|at| check_schedule(at, now_unix())).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        update_post_blocking(&account_id, &page_id, &post_id, message.as_deref(), publish_now, scheduled_at)
    })
    .await
    .map_err(|_| "The Facebook task failed.".to_string())?
}

#[tauri::command]
pub async fn facebook_post_delete<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    page_id: String,
    post_id: String,
) -> Result<Value, String> {
    ensure_facebook_account(&app, &account_id)?;
    tauri::async_runtime::spawn_blocking(move || delete_post_blocking(&account_id, &page_id, &post_id))
        .await
        .map_err(|_| "The Facebook task failed.".to_string())?
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = (if year >= 0 { year } else { year - 399 }) / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Parses RFC 3339 times such as 2026-12-20T19:00:00+07:00. A zone is required.
pub(crate) fn parse_rfc3339(text: &str) -> Option<i64> {
    let (date, rest) = text.trim().split_once(['T', 't', ' '])?;
    let mut date_parts = date.split('-');
    let year: i64 = date_parts.next()?.parse().ok()?;
    let month: i64 = date_parts.next()?.parse().ok()?;
    let day: i64 = date_parts.next()?.parse().ok()?;
    if date_parts.next().is_some() {
        return None;
    }
    let (time, offset) = if let Some(time) = rest.strip_suffix(['Z', 'z']) {
        (time, 0)
    } else {
        let at = rest.rfind(['+', '-'])?;
        let (time, zone) = rest.split_at(at);
        let sign = if zone.starts_with('-') { -1 } else { 1 };
        let (hours, minutes) = zone[1..].split_once(':')?;
        let hours: i64 = hours.parse().ok()?;
        let minutes: i64 = minutes.parse().ok()?;
        if hours > 23 || minutes > 59 {
            return None;
        }
        (time, sign * (hours * 3600 + minutes * 60))
    };
    let mut clock = time.split(':');
    let hour: i64 = clock.next()?.parse().ok()?;
    let minute: i64 = clock.next()?.parse().ok()?;
    let second: i64 = match clock.next() {
        Some(value) => value.split('.').next()?.parse().ok()?,
        None => 0,
    };
    if clock.next().is_some()
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second - offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_times_require_a_zone_and_convert_to_unix_seconds() {
        assert_eq!(parse_rfc3339("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_rfc3339("2026-12-20T19:00:00+07:00"), Some(1_797_768_000));
        assert_eq!(parse_rfc3339("2026-12-20T12:00Z"), Some(1_797_768_000));
        assert_eq!(parse_rfc3339("2026-12-20T07:00:00.500-05:00"), Some(1_797_768_000));
        for bad in ["2026-12-20T19:00:00", "2026-13-01T00:00Z", "tomorrow", "2026-12-20"] {
            assert_eq!(parse_rfc3339(bad), None, "{bad}");
        }
    }

    #[test]
    fn graph_errors_explain_tokens_and_permissions() {
        assert!(graph_error_message(&json!({"code": 190, "message": "expired"})).contains("Replace token"));
        assert!(graph_error_message(&json!({"code": 200, "message": "no"})).contains("pages_manage_posts"));
        assert!(graph_error_message(&json!({"code": 368, "message": "blocked"})).starts_with("Facebook error 368"));
    }

    #[test]
    fn posts_must_belong_to_the_page_and_schedules_stay_in_window() {
        assert!(valid_post_id("123", "123_456"));
        assert!(!valid_post_id("123", "999_456"));
        assert!(!valid_post_id("123", "123_"));
        assert!(!valid_post_id("123", "1234_56"));
        assert!(!valid_post_id("123", "123_45/comments"));
        let now = 1_000_000;
        assert!(check_schedule(now + 300, now).is_err());
        assert_eq!(check_schedule(now + 600, now), Ok(now + 600));
        assert!(check_schedule(now + 181 * 86_400, now).is_err());
    }

    #[test]
    fn index_round_trips_and_ids_are_validated() {
        let file = std::env::temp_dir().join(format!("flowpilot-fb-test-{}.json", uuid::Uuid::new_v4()));
        assert!(read_index(&file).unwrap().is_empty());
        let mut index = PageIndex::new();
        index.insert("fb-1".into(), vec![PageInfo { id: "123".into(), name: "Toko".into(), expires_at: Some(0) }]);
        write_index(&file, &index).unwrap();
        assert_eq!(read_index(&file).unwrap(), index);
        assert!(without_excluded(index.clone(), &["123".into()])["fb-1"].is_empty());
        assert_eq!(without_excluded(index.clone(), &["9".into()]), index);
        fs::remove_file(&file).unwrap();
        assert!(valid_page_id("1234567890"));
        assert!(!valid_page_id("12/34"));
        assert!(!valid_account_id("../x"));
        assert_eq!(upload_filename(Path::new("C:/x/foto produk #1.jpg")), "foto_produk__1.jpg");
    }
}
