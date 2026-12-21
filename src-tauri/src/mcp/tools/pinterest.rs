//! MCP tool for creating, scheduling, or drafting Pinterest Pins via authenticated Flowpilot WebView2 profiles.
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{json, Value};

#[cfg(windows)]
use crate::automation::publishing::{PinRequest, PinterestPublisher, SocialPublisher};
use crate::automation::publishing::PinPublishMode;
use crate::facebook_pages;
use crate::orchestrator::PathSandbox;

use super::{parse_args, ToolContext, ToolDefinition};

const MAX_TITLE_CHARS: usize = 100;
const MAX_DESCRIPTION_CHARS: usize = 500;
const MAX_ALT_TEXT_CHARS: usize = 500;
const MAX_TOPICS: usize = 10;
const MIN_SCHEDULE_AHEAD_SECS: i64 = 30 * 60;
const MAX_SCHEDULE_AHEAD_SECS: i64 = 14 * 86_400;

pub(super) fn list_pinterest_tools() -> Vec<ToolDefinition> {
    vec![ToolDefinition {
        name: "pinterest_pin",
        description: "Publish, schedule, or save a draft Pin on Pinterest using an authenticated Flowpilot Pinterest WebView2 profile (via https://id.pinterest.com/pin-creation-tool/, with automatic /business/hub/ warm-up retry if the editor loads blank). Supports title, description, destination/affiliate link, board selection, multiple tagged topics (up to 10), and mode ('now', 'schedule', 'draft'). Local media_path must be inside MCP allowed folders.",
        input_schema: json!({
            "type": "object",
            "properties": {
                "profile_id": {
                    "type": "string",
                    "description": "Optional Pinterest profile id or name from service_list_profiles(service: 'pinterest'). Defaults to the first Pinterest profile."
                },
                "media_path": {
                    "type": "string",
                    "description": "Absolute local path of the image or video file inside Download Folder, Bulk Output Folder, or allowed_folders."
                },
                "title": {
                    "type": "string",
                    "description": "Pin title (1-100 characters)."
                },
                "description": {
                    "type": "string",
                    "description": "Optional Pin description (max 500 characters)."
                },
                "link": {
                    "type": "string",
                    "description": "Optional destination/affiliate URL (http or https)."
                },
                "alt_text": {
                    "type": "string",
                    "description": "Optional Alt Text describing the Pin's visual details (max 500 characters, filled via More options -> #storyboardAltText)."
                },
                "board": {
                    "type": "string",
                    "description": "Exact board name where the Pin should be saved."
                },
                "topics": {
                    "type": "array",
                    "items": { "type": "string" },
                    "maxItems": MAX_TOPICS,
                    "description": "Optional list of tagged topics (up to 10) entered via #combobox-storyboard-interest-tags."
                },
                "mode": {
                    "type": "string",
                    "enum": ["now", "schedule", "draft"],
                    "default": "now",
                    "description": "Publishing mode: 'now' (publish immediately, default), 'schedule' (publish at schedule_at), or 'draft' (fill details and leave as draft)."
                },
                "schedule_at": {
                    "type": ["string", "integer"],
                    "description": "Required when mode='schedule'. RFC 3339 with zone (e.g. '2026-12-22T19:00:00+07:00') or Unix seconds/milliseconds. Must be 30 minutes to 14 days ahead."
                }
            },
            "required": ["media_path", "title", "board"],
            "additionalProperties": false
        }),
        meta: None,
    }]
}

#[derive(Deserialize)]
struct PinterestPinArgs {
    #[serde(default)]
    profile_id: Option<String>,
    media_path: String,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    link: Option<String>,
    #[serde(default)]
    alt_text: Option<String>,
    board: String,
    #[serde(default)]
    topics: Vec<String>,
    #[serde(default = "default_pin_mode")]
    mode: String,
    #[serde(default)]
    schedule_at: Option<Value>,
}

fn default_pin_mode() -> String {
    "now".to_string()
}

pub(super) fn parse_mode(raw: &str) -> Result<PinPublishMode, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "now" => Ok(PinPublishMode::Now),
        "schedule" => Ok(PinPublishMode::Schedule),
        "draft" => Ok(PinPublishMode::Draft),
        other => Err(format!(
            "Invalid mode '{other}'. Expected 'now', 'schedule', or 'draft'."
        )),
    }
}

pub(super) fn parse_schedule_ms(value: &Value, now_secs: i64) -> Result<i64, String> {
    let raw = match value {
        Value::Number(n) => n
            .as_i64()
            .ok_or_else(|| "schedule_at must be a whole Unix timestamp.".to_string())?,
        Value::String(s) => match s.trim().parse::<i64>() {
            Ok(n) => n,
            Err(_) => facebook_pages::parse_rfc3339(s).ok_or_else(|| {
                "schedule_at must be RFC 3339 with timezone or Unix seconds/milliseconds."
                    .to_string()
            })?,
        },
        _ => {
            return Err(
                "schedule_at must be RFC 3339 with timezone or Unix seconds/milliseconds."
                    .to_string(),
            )
        }
    };
    let at_secs = if raw.abs() > 10_000_000_000 {
        raw / 1000
    } else {
        raw
    };
    if at_secs < now_secs + MIN_SCHEDULE_AHEAD_SECS {
        return Err("Pinterest schedule_at must be at least 30 minutes ahead.".to_string());
    }
    if at_secs > now_secs + MAX_SCHEDULE_AHEAD_SECS {
        return Err("Pinterest schedule_at must be at most 14 days ahead.".to_string());
    }
    Ok(if raw.abs() > 10_000_000_000 {
        raw
    } else {
        raw * 1000
    })
}

pub(super) fn validate_pin_link(link: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = link.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let parsed = tauri::Url::parse(raw).map_err(|_| format!("Invalid destination URL: {raw}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Destination link must be an http:// or https:// URL.".to_string());
    }
    Ok(Some(raw.to_string()))
}

fn resolve_pinterest_profile(ctx: &ToolContext, requested: Option<&str>) -> Result<(String, String), String> {
    let accounts = ctx
        .load_accounts()?
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let list = accounts
        .as_array()
        .ok_or_else(|| "Account store is invalid.".to_string())?;
    let profiles: Vec<(String, String)> = list
        .iter()
        .filter(|item| {
            item.get("service")
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("pinterest"))
        })
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?.trim().to_string();
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&id)
                .trim()
                .to_string();
            Some((id, name))
        })
        .collect();
    if profiles.is_empty() {
        return Err("No Pinterest profiles found in Flowpilot.".to_string());
    }
    let Some(want) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(profiles[0].clone());
    };
    profiles
        .into_iter()
        .find(|(id, name)| id.eq_ignore_ascii_case(want) || name.eq_ignore_ascii_case(want))
        .ok_or_else(|| format!("Pinterest profile '{want}' not found."))
}

pub(super) async fn handle_pin(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: PinterestPinArgs = parse_args(args)?;
    let title = parsed.title.trim().to_string();
    if title.is_empty() {
        return Err("title cannot be empty.".to_string());
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("title must be at most {MAX_TITLE_CHARS} characters."));
    }
    let description = parsed.description.trim().to_string();
    if description.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(format!(
            "description must be at most {MAX_DESCRIPTION_CHARS} characters."
        ));
    }
    let board = parsed.board.trim().to_string();
    if board.is_empty() {
        return Err("board cannot be empty.".to_string());
    }
    let link = validate_pin_link(parsed.link.as_deref())?;
    let alt_text = parsed
        .alt_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref alt) = alt_text {
        if alt.chars().count() > MAX_ALT_TEXT_CHARS {
            return Err(format!(
                "alt_text must be at most {MAX_ALT_TEXT_CHARS} characters."
            ));
        }
    }
    let mode = parse_mode(&parsed.mode)?;
    let mode_label = match mode {
        PinPublishMode::Now => "now",
        PinPublishMode::Schedule => "schedule",
        PinPublishMode::Draft => "draft",
    };
    let topics: Vec<String> = parsed
        .topics
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    if topics.len() > MAX_TOPICS {
        return Err(format!("At most {MAX_TOPICS} topics are supported."));
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    let schedule_at_ms = match (mode, parsed.schedule_at.as_ref()) {
        (PinPublishMode::Schedule, Some(v)) if !v.is_null() => Some(parse_schedule_ms(v, now_secs)?),
        (PinPublishMode::Schedule, _) => {
            return Err("schedule_at is required when mode is 'schedule'.".to_string())
        }
        _ => None,
    };

    let allowed_roots = ctx.allowed_roots()?;
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let media_path = sandbox.check_existing_file(Path::new(parsed.media_path.trim()))?;
    let (profile_id, profile_name) = resolve_pinterest_profile(ctx, parsed.profile_id.as_deref())?;

    #[cfg(not(windows))]
    {
        let _ = (
            title,
            description,
            link,
            alt_text,
            board,
            topics,
            mode_label,
            schedule_at_ms,
            media_path,
            profile_id,
            profile_name,
        );
        Err("Pinterest publishing via WebView2 requires Windows.".to_string())
    }

    #[cfg(windows)]
    {
        let app = ctx.app_handle().map_err(|_| {
            "Pinterest publishing requires the Live Tauri runtime.".to_string()
        })?;
        let pid = profile_id.clone();
        let b = board.clone();
        let t = title.clone();
        let d = description.clone();
        let l = link.clone();
        let alt = alt_text.clone();
        let tp = topics.clone();
        let mp = media_path.clone();
        let published = tokio::task::spawn_blocking(move || {
            let mut publisher = SocialPublisher(&app);
            publisher.publish_pin(PinRequest {
                profile_id: &pid,
                board: &b,
                title: &t,
                description: &d,
                destination_url: l.as_deref(),
                alt_text: alt.as_deref(),
                topics: &tp,
                mode,
                schedule_at_ms,
                media: &mp,
            })
        })
        .await
        .map_err(|e| format!("Pinterest publish task failed: {e}"))?
        .map_err(|e| format!("{e:?}"))?;

        Ok(json!({
            "ok": true,
            "mode": mode_label,
            "board": board,
            "topics": topics,
            "url": published.permalink,
            "profileId": profile_id,
            "profileName": profile_name
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::OrchestratorState;
    use std::fs;
    use uuid::Uuid;

    fn test_ctx(allowed_roots: Vec<String>) -> ToolContext {
        ToolContext::Test {
            orchestrator: OrchestratorState::new(),
            allowed_roots,
            accounts: json!([
                { "id": "pin-1", "name": "Pin One", "service": "pinterest" },
                { "id": "pin-2", "name": "Pin Two", "service": "pinterest" }
            ]),
        }
    }

    #[test]
    fn pinterest_tool_schema_and_validators_work() {
        let names: Vec<_> = list_pinterest_tools().iter().map(|t| t.name).collect();
        assert_eq!(names, vec!["pinterest_pin"]);

        assert_eq!(parse_mode("now").unwrap(), PinPublishMode::Now);
        assert_eq!(parse_mode("schedule").unwrap(), PinPublishMode::Schedule);
        assert_eq!(parse_mode("draft").unwrap(), PinPublishMode::Draft);
        assert!(parse_mode("invalid").is_err());

        assert_eq!(validate_pin_link(None).unwrap(), None);
        assert_eq!(
            validate_pin_link(Some("https://example.com/item")).unwrap(),
            Some("https://example.com/item".to_string())
        );
        assert!(validate_pin_link(Some("javascript:alert(1)")).is_err());

        let now = 1_797_000_000;
        assert_eq!(
            parse_schedule_ms(&json!(now + 3600), now).unwrap(),
            (now + 3600) * 1000
        );
        assert!(parse_schedule_ms(&json!(now + 60), now).is_err());
        assert!(parse_schedule_ms(&json!(now + 20 * 86_400), now).is_err());
    }

    #[test]
    fn pinterest_pin_validates_sandbox_topics_and_schedule() {
        let base = std::env::temp_dir().join(format!("flowpilot-pin-test-{}", Uuid::new_v4()));
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let ok_img = allowed.join("pin.png");
        let bad_img = outside.join("pin.png");
        fs::write(&ok_img, b"png").unwrap();
        fs::write(&bad_img, b"png").unwrap();

        tauri::async_runtime::block_on(async {
            let ctx = test_ctx(vec![allowed.to_string_lossy().into_owned()]);

            let outside_err = handle_pin(
                &ctx,
                json!({
                    "media_path": bad_img.to_string_lossy(),
                    "title": "Test",
                    "board": "OOTD"
                }),
            )
            .await
            .unwrap_err();
            assert!(outside_err.contains("outside the configured allowed folders"));

            let too_many_topics = handle_pin(
                &ctx,
                json!({
                    "media_path": ok_img.to_string_lossy(),
                    "title": "Test",
                    "board": "OOTD",
                    "topics": (0..11).map(|i| format!("topic-{i}")).collect::<Vec<_>>()
                }),
            )
            .await
            .unwrap_err();
            assert!(too_many_topics.contains("10 topics"));

            let missing_schedule = handle_pin(
                &ctx,
                json!({
                    "media_path": ok_img.to_string_lossy(),
                    "title": "Test",
                    "board": "OOTD",
                    "mode": "schedule"
                }),
            )
            .await
            .unwrap_err();
            assert!(missing_schedule.contains("schedule_at is required"));

            let too_long_alt = handle_pin(
                &ctx,
                json!({
                    "media_path": ok_img.to_string_lossy(),
                    "title": "Test",
                    "board": "OOTD",
                    "alt_text": "a".repeat(501)
                }),
            )
            .await
            .unwrap_err();
            assert!(too_long_alt.contains("500 characters"));

            let live_err = handle_pin(
                &ctx,
                json!({
                    "profile_id": "Pin Two",
                    "media_path": ok_img.to_string_lossy(),
                    "title": "Test",
                    "board": "OOTD",
                    "alt_text": "Model memakai gamis katun warna sage",
                    "topics": ["fashion", "ootd"],
                    "mode": "draft"
                }),
            )
            .await
            .unwrap_err();
            assert!(
                live_err.contains("Live Tauri runtime") || live_err.contains("requires Windows"),
                "got: {live_err}"
            );
        });

        let _ = fs::remove_dir_all(&base);
    }
}
