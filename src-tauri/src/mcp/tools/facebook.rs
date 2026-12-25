//! MCP tools for posting to Facebook Pages through the Graph API (no WebView).
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::facebook_pages::{
    self, PageIndex, PostRequest, MAX_MESSAGE_CHARS, MAX_PHOTOS, MAX_PHOTO_BYTES, MAX_VIDEO_BYTES,
    PHOTO_EXTENSIONS, VIDEO_EXTENSIONS,
};
use crate::orchestrator::PathSandbox;

use super::{ToolContext, ToolDefinition};

pub(super) fn list_facebook_tools() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "facebook_pages",
            description: "List Facebook Pages connected for API posting (Facebook profiles added in Token mode), grouped by Flowpilot Facebook profile. Returns profile ids/names, Page ids/names and token expiry (expires_at 0 = never). Tokens are never returned; Pages the user excluded are left out. Call this before facebook_post to pick a page.",
            input_schema: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "facebook_post",
            description: "Publish or schedule a post on a connected Facebook Page through the official Graph API (no browser, no clicking). Supports text, a link, 1-10 photos (one multi-photo post) or one video. Local files must be inside MCP allowed folders. Profile personal timelines and Groups are NOT supported by Facebook's API; use browser tools for those. Publishing is public and immediate unless schedule_at is set.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "page": {
                        "type": "string",
                        "description": "Page id or exact Page name from facebook_pages. Optional when exactly one Page is connected (after the profile filter)."
                    },
                    "profile": {
                        "type": "string",
                        "description": "Optional Flowpilot Facebook profile id or name, to disambiguate Pages with the same name."
                    },
                    "message": {
                        "type": "string",
                        "description": "Post text (caption for photos, description for video)."
                    },
                    "link": {
                        "type": "string",
                        "description": "Optional https URL to share. Text-only posts only; cannot be combined with photos or video."
                    },
                    "photos": {
                        "type": "array",
                        "items": { "type": "string" },
                        "maxItems": MAX_PHOTOS,
                        "description": "Absolute local paths of 1-10 images (jpg, jpeg, png, gif, bmp; max 10 MB each)."
                    },
                    "video": {
                        "type": "string",
                        "description": "Absolute local path of one video (mp4, mov, m4v; max 1 GB). Cannot be combined with photos."
                    },
                    "video_title": {
                        "type": "string",
                        "description": "Optional title for the video."
                    },
                    "schedule_at": {
                        "type": ["string", "integer"],
                        "description": "Optional publish time: RFC 3339 with zone (e.g. '2026-12-20T19:00:00+07:00') or Unix seconds. Must be at least 10 minutes ahead. Omit to publish now."
                    }
                },
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "facebook_posts",
            description: "List recent published posts (default) or scheduled posts of a connected Facebook Page, newest first: id, text, time, picture, url and reaction/comment/share counts. Use the returned id with facebook_post_update or facebook_post_delete, and url to open the post in a browser.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "page": { "type": "string", "description": "Page id or exact name from facebook_pages. Optional when exactly one Page is connected." },
                    "profile": { "type": "string", "description": "Optional Flowpilot Facebook profile id or name." },
                    "scheduled": { "type": "boolean", "description": "true lists scheduled (not yet published) posts. Default false." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "Posts per page (default 20)." },
                    "after": { "type": "string", "description": "Paging cursor from a previous call's next." }
                },
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "facebook_post_update",
            description: "Change a Facebook Page post: edit its text, publish a scheduled post now, or move its schedule. Facebook may refuse edits to posts that were not created through the API. Confirm with the user before changing published content.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "post_id": { "type": "string", "description": "Post id from facebook_posts (form PAGEID_POSTID)." },
                    "page": { "type": "string", "description": "Optional; the Page is taken from post_id." },
                    "profile": { "type": "string", "description": "Optional Flowpilot Facebook profile id or name." },
                    "message": { "type": "string", "description": "New post text." },
                    "publish_now": { "type": "boolean", "description": "Publish a scheduled post immediately." },
                    "schedule_at": { "type": ["string", "integer"], "description": "New publish time for a scheduled post: RFC 3339 with zone or Unix seconds, at least 10 minutes ahead." }
                },
                "required": ["post_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "facebook_post_delete",
            description: "Permanently delete a Facebook Page post (published or scheduled). Cannot be undone; confirm with the user first.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "post_id": { "type": "string", "description": "Post id from facebook_posts (form PAGEID_POSTID)." },
                    "page": { "type": "string", "description": "Optional; the Page is taken from post_id." },
                    "profile": { "type": "string", "description": "Optional Flowpilot Facebook profile id or name." }
                },
                "required": ["post_id"],
                "additionalProperties": false
            }),
            meta: None,
        },
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostsArgs {
    page: Option<String>,
    profile: Option<String>,
    #[serde(default)]
    scheduled: bool,
    limit: Option<u32>,
    after: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostTargetArgs {
    post_id: String,
    page: Option<String>,
    profile: Option<String>,
    message: Option<String>,
    #[serde(default)]
    publish_now: bool,
    schedule_at: Option<Value>,
}

fn parse_args<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, String> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized).map_err(|e| format!("Invalid tool arguments: {e}"))
}

/// Resolves the Page of a post: the page argument, or the id before "_" in post_id.
fn resolve_post_page(ctx: &ToolContext, args: &PostTargetArgs) -> Result<(String, String, String), String> {
    let post_id = args.post_id.trim();
    let page = non_empty(args.page.clone()).or_else(|| post_id.split_once('_').map(|(page, _)| page.to_string()));
    let (account_id, page_id, page_name) = resolve_page(
        &facebook_profiles(ctx)?,
        &load_page_index(ctx)?,
        non_empty(args.profile.clone()).as_deref(),
        page.as_deref(),
    )?;
    if !facebook_pages::valid_post_id(&page_id, post_id) {
        return Err(format!("post_id {post_id} does not belong to Page {page_name} ({page_id})."));
    }
    Ok((account_id, page_id, page_name))
}

pub(super) async fn handle_posts(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let args: PostsArgs = parse_args(args)?;
    let (account_id, page_id, page_name) = resolve_page(
        &facebook_profiles(ctx)?,
        &load_page_index(ctx)?,
        non_empty(args.profile).as_deref(),
        non_empty(args.page).as_deref(),
    )?;
    let (account, page) = (account_id.clone(), page_id.clone());
    let mut result = tauri::async_runtime::spawn_blocking(move || {
        facebook_pages::list_posts_blocking(&account, &page, args.scheduled, args.after.as_deref(), args.limit.unwrap_or(20))
    })
    .await
    .map_err(|e| format!("Facebook task failed: {e}"))??;
    if let Some(object) = result.as_object_mut() {
        object.insert("page_id".into(), json!(page_id));
        object.insert("page_name".into(), json!(page_name));
        object.insert("profile_id".into(), json!(account_id));
    }
    Ok(result)
}

pub(super) async fn handle_post_update(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let args: PostTargetArgs = parse_args(args)?;
    let (account_id, page_id, _) = resolve_post_page(ctx, &args)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    let scheduled_at = match &args.schedule_at {
        None | Some(Value::Null) => None,
        Some(value) => Some(parse_schedule(value, now)?),
    };
    let post_id = args.post_id.trim().to_string();
    let message = args.message;
    let publish_now = args.publish_now;
    tauri::async_runtime::spawn_blocking(move || {
        facebook_pages::update_post_blocking(&account_id, &page_id, &post_id, message.as_deref(), publish_now, scheduled_at)
    })
    .await
    .map_err(|e| format!("Facebook task failed: {e}"))?
}

pub(super) async fn handle_post_delete(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let args: PostTargetArgs = parse_args(args)?;
    if args.message.is_some() || args.publish_now || args.schedule_at.is_some() {
        return Err("facebook_post_delete takes only post_id, page and profile.".into());
    }
    let (account_id, page_id, _) = resolve_post_page(ctx, &args)?;
    let post_id = args.post_id.trim().to_string();
    tauri::async_runtime::spawn_blocking(move || facebook_pages::delete_post_blocking(&account_id, &page_id, &post_id))
        .await
        .map_err(|e| format!("Facebook task failed: {e}"))?
}

fn load_page_index(ctx: &ToolContext) -> Result<PageIndex, String> {
    facebook_pages::load_index(&ctx.app_handle()?)
}

/// The Pages posting may use: without the ones the user excluded from automation in Flowpilot.
fn load_active_pages(ctx: &ToolContext) -> Result<PageIndex, String> {
    Ok(facebook_pages::without_excluded(load_page_index(ctx)?, &facebook_pages::load_excluded(&ctx.app_handle()?)?))
}

fn facebook_profiles(ctx: &ToolContext) -> Result<Vec<(String, String)>, String> {
    let accounts = ctx.load_accounts()?.unwrap_or(Value::Null);
    Ok(accounts
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter(|row| row.get("service").and_then(Value::as_str) == Some("facebook"))
                .filter_map(|row| {
                    let id = row.get("id")?.as_str()?.to_string();
                    let name = row.get("name").and_then(Value::as_str).unwrap_or(&id).to_string();
                    Some((id, name))
                })
                .collect()
        })
        .unwrap_or_default())
}

pub(super) fn handle_pages(ctx: &ToolContext) -> Result<Value, String> {
    let index = load_active_pages(ctx)?;
    let profiles: Vec<Value> = facebook_profiles(ctx)?
        .into_iter()
        .map(|(id, name)| {
            let pages = index.get(&id).cloned().unwrap_or_default();
            json!({ "profile_id": id, "profile_name": name, "pages": pages })
        })
        .collect();
    let connected = profiles.iter().map(|p| p["pages"].as_array().map_or(0, Vec::len)).sum::<usize>();
    let hint = if connected == 0 {
        "No Page connected, or every Page is excluded in Flowpilot. To connect one, in Flowpilot open Facebook > Add account, choose Token and paste a Page or user access token. The user must do this; never ask for the token in chat."
    } else {
        "Pass a page id or name to facebook_post."
    };
    Ok(json!({
        "profiles": profiles,
        "connected_pages": connected,
        "hint": hint
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PostArgs {
    page: Option<String>,
    profile: Option<String>,
    message: Option<String>,
    link: Option<String>,
    #[serde(default)]
    photos: Vec<String>,
    video: Option<String>,
    video_title: Option<String>,
    schedule_at: Option<Value>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Picks exactly one (profile, page) pair from the connected Pages.
pub(super) fn resolve_page(
    profiles: &[(String, String)],
    index: &PageIndex,
    profile: Option<&str>,
    page: Option<&str>,
) -> Result<(String, String, String), String> {
    let mut matches = Vec::new();
    for (profile_id, profile_name) in profiles {
        if let Some(filter) = profile {
            if profile_id != filter && !profile_name.eq_ignore_ascii_case(filter) {
                continue;
            }
        }
        for info in index.get(profile_id).into_iter().flatten() {
            if let Some(filter) = page {
                if info.id != filter && !info.name.eq_ignore_ascii_case(filter) {
                    continue;
                }
            }
            matches.push((profile_id.clone(), info.id.clone(), info.name.clone()));
        }
    }
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => Err("No connected Facebook Page matches (a Page excluded in Flowpilot is not used). Call facebook_pages to see the connected Pages.".into()),
        _ => Err(format!(
            "Several Facebook Pages match; pass page (and profile if needed): {}",
            matches
                .iter()
                .map(|(profile, id, name)| format!("{name} (page {id}, profile {profile})"))
                .collect::<Vec<_>>()
                .join("; ")
        )),
    }
}

pub(super) fn parse_schedule(value: &Value, now: i64) -> Result<i64, String> {
    let at = match value {
        Value::Number(n) => n.as_i64().ok_or("schedule_at must be whole Unix seconds.")?,
        Value::String(s) => match s.trim().parse::<i64>() {
            Ok(n) => n,
            Err(_) => facebook_pages::parse_rfc3339(s).ok_or(
                "schedule_at must be RFC 3339 with a time zone, such as 2026-12-20T19:00:00+07:00.",
            )?,
        },
        _ => return Err("schedule_at must be a string or Unix seconds.".into()),
    };
    if at < now + 10 * 60 {
        return Err("schedule_at must be at least 10 minutes in the future.".into());
    }
    if at > now + 180 * 86_400 {
        return Err("schedule_at is too far ahead; Facebook accepts at most about 6 months.".into());
    }
    Ok(at)
}

fn checked_file(sandbox: &PathSandbox, raw: &str, extensions: &[&str], max_bytes: u64, label: &str) -> Result<PathBuf, String> {
    let path = sandbox.check_path(Path::new(raw.trim()))?;
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !extensions.contains(&extension.as_str()) {
        return Err(format!("{label} must be one of: {}.", extensions.join(", ")));
    }
    let meta = std::fs::metadata(&path).map_err(|_| format!("{label} not found: {}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{label} is not a file: {}", path.display()));
    }
    if meta.len() == 0 || meta.len() > max_bytes {
        return Err(format!(
            "{label} must be between 1 byte and {} MB: {}",
            max_bytes / (1024 * 1024),
            path.display()
        ));
    }
    Ok(path)
}

pub(super) async fn handle_post(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let normalized = if args.is_null() { json!({}) } else { args };
    let args: PostArgs = serde_json::from_value(normalized).map_err(|e| format!("Invalid tool arguments: {e}"))?;
    let message = non_empty(args.message);
    let link = non_empty(args.link);
    let video_title = non_empty(args.video_title);
    let video_raw = non_empty(args.video);
    let photo_raw: Vec<String> = args.photos.into_iter().filter(|p| !p.trim().is_empty()).collect();

    if message.as_ref().is_some_and(|m| m.chars().count() > MAX_MESSAGE_CHARS) {
        return Err(format!("message is longer than {MAX_MESSAGE_CHARS} characters."));
    }
    if video_title.as_ref().is_some_and(|t| t.chars().count() > 255) {
        return Err("video_title is longer than 255 characters.".into());
    }
    if photo_raw.len() > MAX_PHOTOS {
        return Err(format!("At most {MAX_PHOTOS} photos per post."));
    }
    if video_raw.is_some() && !photo_raw.is_empty() {
        return Err("Post either photos or one video, not both.".into());
    }
    if link.is_some() && (video_raw.is_some() || !photo_raw.is_empty()) {
        return Err("link can only be used on a text post without photos or video.".into());
    }
    if video_title.is_some() && video_raw.is_none() {
        return Err("video_title needs a video.".into());
    }
    if let Some(url) = &link {
        let parsed: tauri::Url = url.parse().map_err(|_| "link must be a valid https URL.")?;
        if parsed.scheme() != "https" || parsed.host_str().is_none() {
            return Err("link must be a valid https URL.".into());
        }
    }
    if message.is_none() && link.is_none() && photo_raw.is_empty() && video_raw.is_none() {
        return Err("Nothing to post: give message, link, photos or video.".into());
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    let scheduled_at = match &args.schedule_at {
        None | Some(Value::Null) => None,
        Some(value) => Some(parse_schedule(value, now)?),
    };

    let (photos, video) = if photo_raw.is_empty() && video_raw.is_none() {
        (Vec::new(), None)
    } else {
        let sandbox = PathSandbox::from_strings(&ctx.allowed_roots()?);
        let photos = photo_raw
            .iter()
            .map(|p| checked_file(&sandbox, p, PHOTO_EXTENSIONS, MAX_PHOTO_BYTES, "Photo"))
            .collect::<Result<Vec<_>, _>>()?;
        let video = video_raw
            .as_deref()
            .map(|v| checked_file(&sandbox, v, VIDEO_EXTENSIONS, MAX_VIDEO_BYTES, "Video"))
            .transpose()?;
        (photos, video)
    };

    let index = load_active_pages(ctx)?;
    let profiles = facebook_profiles(ctx)?;
    let (account_id, page_id, page_name) = resolve_page(
        &profiles,
        &index,
        non_empty(args.profile).as_deref(),
        non_empty(args.page).as_deref(),
    )?;

    let request = PostRequest {
        account_id: account_id.clone(),
        page_id: page_id.clone(),
        message,
        link,
        photos,
        video,
        video_title,
        scheduled_at,
    };
    let mut result = tauri::async_runtime::spawn_blocking(move || facebook_pages::publish_blocking(&request))
        .await
        .map_err(|e| format!("Facebook post task failed: {e}"))??;
    if let Some(object) = result.as_object_mut() {
        object.insert("page_id".into(), json!(page_id));
        object.insert("page_name".into(), json!(page_name));
        object.insert("profile_id".into(), json!(account_id));
        if let Some(at) = scheduled_at {
            object.insert("scheduled_publish_time".into(), json!(at));
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facebook_pages::PageInfo;

    fn fixture() -> (Vec<(String, String)>, PageIndex) {
        let profiles = vec![("fb-1".to_string(), "Admin A".to_string()), ("fb-2".to_string(), "Admin B".to_string())];
        let mut index = PageIndex::new();
        index.insert("fb-1".into(), vec![
            PageInfo { id: "111".into(), name: "Toko Satu".into(), expires_at: Some(0) },
            PageInfo { id: "222".into(), name: "Toko Dua".into(), expires_at: Some(0) },
        ]);
        index.insert("fb-2".into(), vec![PageInfo { id: "222".into(), name: "Toko Dua".into(), expires_at: None }]);
        (profiles, index)
    }

    #[test]
    fn page_resolution_requires_one_unambiguous_match() {
        let (profiles, index) = fixture();
        assert_eq!(resolve_page(&profiles, &index, None, Some("111")).unwrap().1, "111");
        assert_eq!(resolve_page(&profiles, &index, None, Some("toko satu")).unwrap().0, "fb-1");
        assert!(resolve_page(&profiles, &index, None, Some("Toko Dua")).unwrap_err().contains("Several"));
        assert_eq!(resolve_page(&profiles, &index, Some("Admin B"), Some("Toko Dua")).unwrap().0, "fb-2");
        assert!(resolve_page(&profiles, &index, None, None).is_err());
        assert!(resolve_page(&profiles, &index, None, Some("999")).unwrap_err().contains("No connected"));
        assert_eq!(resolve_page(&profiles, &index, Some("fb-2"), None).unwrap().1, "222");
    }

    #[test]
    fn schedule_accepts_zoned_times_and_unix_seconds_in_range() {
        let now = 1_797_000_000;
        assert_eq!(parse_schedule(&json!(now + 3600), now).unwrap(), now + 3600);
        assert_eq!(parse_schedule(&json!((now + 3600).to_string()), now).unwrap(), now + 3600);
        assert!(parse_schedule(&json!("2026-12-20T19:00:00+07:00"), now).is_ok());
        assert!(parse_schedule(&json!("2026-12-20T19:00:00"), now).is_err());
        assert!(parse_schedule(&json!(now + 60), now).is_err());
        assert!(parse_schedule(&json!(now + 365 * 86_400), now).is_err());
    }

    #[test]
    fn tool_schemas_are_listed() {
        let names: Vec<_> = list_facebook_tools().iter().map(|t| t.name).collect();
        assert_eq!(
            names,
            vec!["facebook_pages", "facebook_post", "facebook_posts", "facebook_post_update", "facebook_post_delete"]
        );
    }
}
