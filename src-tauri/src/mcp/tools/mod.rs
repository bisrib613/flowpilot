use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::orchestrator::OrchestratorState;
#[cfg(test)]
use crate::orchestrator::JobKind;

use super::config;

mod chat_studio;
mod facebook;
mod flow_handlers;
mod pinterest;
mod schemas;

pub(crate) const BULK_TEMPLATE_URI: &str = "flowpilot://templates/bulk-project.json";
pub(crate) const BULK_TEMPLATE_SKELETON: &str =
    r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}"#;
pub(crate) const BULK_DRAMA_TEMPLATE_URI: &str = "flowpilot://templates/bulk-drama.json";
pub(crate) const BULK_DRAMA_TEMPLATE_SKELETON: &str =
    r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"episodes":[{"episode":1,"title":"","videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}]}"#;
pub(crate) const STUDIO_APP_URI: &str = "ui://flowpilot/studio.html";
pub(crate) const STUDIO_APP_MIME: &str = "text/html;profile=mcp-app";
const STUDIO_APP_HTML: &str = include_str!("../studio_app.html");

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToolDefinition {
    pub(crate) name: &'static str,
    pub(crate) description: &'static str,
    pub(crate) input_schema: Value,
    #[serde(rename = "_meta", skip_serializing_if = "Option::is_none")]
    pub(crate) meta: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceDescriptor {
    pub(crate) uri: &'static str,
    pub(crate) name: &'static str,
    pub(crate) description: &'static str,
    pub(crate) mime_type: &'static str,
    #[serde(rename = "_meta", skip_serializing_if = "Option::is_none")]
    pub(crate) meta: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResourceContent {
    pub(crate) uri: String,
    pub(crate) mime_type: String,
    pub(crate) text: String,
    #[serde(rename = "_meta", skip_serializing_if = "Option::is_none")]
    pub(crate) meta: Option<Value>,
}

#[derive(Clone)]
pub(crate) enum ToolContext {
    Live {
        app: AppHandle,
    },
    #[cfg(test)]
    Test {
        orchestrator: OrchestratorState,
        allowed_roots: Vec<String>,
        accounts: Value,
    },
}

impl ToolContext {
    pub(in crate::mcp) fn app_handle(&self) -> Result<AppHandle, String> {
        match self {
            Self::Live { app } => Ok(app.clone()),
            #[cfg(test)]
            Self::Test { .. } => Err("AppHandle is unavailable in test context.".to_string()),
        }
    }

    pub(in crate::mcp) fn orchestrator(&self) -> Result<OrchestratorState, String> {
        match self {
            Self::Live { app } => {
                app.try_state::<OrchestratorState>()
                    .map(|state| (*state).clone())
                    .ok_or_else(|| "OrchestratorState is not managed by Tauri.".to_string())
            }
            #[cfg(test)]
            Self::Test { orchestrator, .. } => Ok(orchestrator.clone()),
        }
    }

    pub(in crate::mcp) fn download_folder(&self) -> Option<PathBuf> {
        match self {
            Self::Live { app } => crate::download_settings::folder(app).ok(),
            #[cfg(test)]
            Self::Test { .. } => None,
        }
    }

    pub(in crate::mcp) fn bulk_output_dir(&self) -> Option<PathBuf> {
        match self {
            Self::Live { app } => crate::automation::bulk_settings::load_output_dir(app),
            #[cfg(test)]
            Self::Test { .. } => None,
        }
    }

    pub(in crate::mcp) fn motion_output_dir(&self) -> Option<PathBuf> {
        match self {
            Self::Live { app } => crate::automation::bulk_settings::load_motion_output_dir(app),
            #[cfg(test)]
            Self::Test { .. } => None,
        }
    }

    pub(in crate::mcp) fn workspace_roots(&self) -> Vec<String> {
        match self {
            Self::Live { app } => config::load_settings(app)
                .map(|s| s.allowed_roots)
                .unwrap_or_default(),
            #[cfg(test)]
            Self::Test { allowed_roots, .. } => allowed_roots.clone(),
        }
    }

    pub(in crate::mcp) fn default_workspace_dir(&self) -> Option<PathBuf> {
        for root in self.workspace_roots() {
            let p = PathBuf::from(&root);
            if p.is_absolute() && p.is_dir() {
                return Some(p);
            }
        }
        if let Some(bulk) = self.bulk_output_dir() {
            return Some(bulk);
        }
        if let Some(motion) = self.motion_output_dir() {
            return Some(motion);
        }
        self.download_folder()
    }

    pub(in crate::mcp) fn allowed_roots(&self) -> Result<Vec<String>, String> {
        match self {
            Self::Live { app } => {
                let mut roots = config::load_settings(app)?.allowed_roots;
                if let Ok(dl) = crate::download_settings::folder(app) {
                    let dl_str = dl.to_string_lossy().into_owned();
                    if !roots.iter().any(|r| r.eq_ignore_ascii_case(&dl_str)) {
                        roots.push(dl_str);
                    }
                }
                if let Some(bulk_dir) = crate::automation::bulk_settings::load_output_dir(app) {
                    let bulk_str = bulk_dir.to_string_lossy().into_owned();
                    if !roots.iter().any(|r| r.eq_ignore_ascii_case(&bulk_str)) {
                        roots.push(bulk_str);
                    }
                }
                if let Some(motion_dir) = crate::automation::bulk_settings::load_motion_output_dir(app) {
                    let motion_str = motion_dir.to_string_lossy().into_owned();
                    if !roots.iter().any(|r| r.eq_ignore_ascii_case(&motion_str)) {
                        roots.push(motion_str);
                    }
                }
                Ok(roots)
            }
            #[cfg(test)]
            Self::Test { allowed_roots, .. } => Ok(allowed_roots.clone()),
        }
    }

    pub(in crate::mcp) fn load_accounts(&self) -> Result<Option<Value>, String> {
        match self {
            Self::Live { app } => crate::account_store::load_accounts(app.clone()),
            #[cfg(test)]
            Self::Test { accounts, .. } => Ok(Some(accounts.clone())),
        }
    }

    pub(in crate::mcp) fn load_bulk_excluded_profiles(&self) -> Vec<String> {
        match self {
            Self::Live { app } => crate::automation::bulk_settings::load_settings(app)
                .map(|s| s.excluded_profile_ids)
                .unwrap_or_default(),
            #[cfg(test)]
            Self::Test { .. } => Vec::new(),
        }
    }
}

#[derive(Debug)]
pub(crate) enum ToolCallOutcome {
    Success(Value),
    SuccessStructured {
        summary: String,
        structured: Value,
    },
    #[cfg_attr(not(windows), allow(dead_code))]
    SuccessWithImage {
        meta: Value,
        mime_type: String,
        base64_data: String,
    },
    SuccessWithResource {
        meta: Value,
        uri: String,
        mime_type: String,
        base64_blob: String,
    },
    ToolError(String),
    UnknownTool(String),
}

pub(crate) fn list_resources() -> Vec<ResourceDescriptor> {
    vec![
        ResourceDescriptor {
            uri: BULK_TEMPLATE_URI,
            name: "Bulk Video Project Template",
            description: "Canonical empty skeleton JSON for single-video Flowpilot Bulk Video projects (project_name, assets[], videos[]).",
            mime_type: "application/json",
            meta: None,
        },
        ResourceDescriptor {
            uri: BULK_DRAMA_TEMPLATE_URI,
            name: "Bulk Short Drama Template",
            description: "Canonical empty skeleton JSON for multi-episode Flowpilot Short Drama projects (project_name, assets[], episodes[]).",
            mime_type: "application/json",
            meta: None,
        },
        ResourceDescriptor {
            uri: STUDIO_APP_URI,
            name: "Flowpilot Studio",
            description: "Interactive Flowpilot Studio MCP App dashboard for profiles, live Bulk Video and Motion Control jobs, active browser leases, and Google Flow credit estimation.",
            mime_type: STUDIO_APP_MIME,
            meta: Some(json!({ "ui": { "prefersBorder": false } })),
        },
    ]
}

fn load_studio_html() -> String {
    if let Ok(override_path) = std::env::var("FLOWPILOT_MCP_APP_HTML") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            if let Ok(text) = std::fs::read_to_string(trimmed) {
                if !text.trim().is_empty() {
                    return text;
                }
            }
        }
    }
    STUDIO_APP_HTML.to_string()
}

pub(crate) fn read_resource(uri: &str) -> Result<ResourceContent, String> {
    match uri.trim() {
        BULK_TEMPLATE_URI => Ok(ResourceContent {
            uri: BULK_TEMPLATE_URI.to_string(),
            mime_type: "application/json".to_string(),
            text: BULK_TEMPLATE_SKELETON.to_string(),
            meta: None,
        }),
        BULK_DRAMA_TEMPLATE_URI => Ok(ResourceContent {
            uri: BULK_DRAMA_TEMPLATE_URI.to_string(),
            mime_type: "application/json".to_string(),
            text: BULK_DRAMA_TEMPLATE_SKELETON.to_string(),
            meta: None,
        }),
        STUDIO_APP_URI => Ok(ResourceContent {
            uri: STUDIO_APP_URI.to_string(),
            mime_type: STUDIO_APP_MIME.to_string(),
            text: load_studio_html(),
            meta: Some(json!({ "ui": { "prefersBorder": false } })),
        }),
        other => Err(format!("Resource not found: {other}")),
    }
}

fn inline_app_meta() -> Value {
    json!({
        "ui": {
            "resourceUri": STUDIO_APP_URI,
            "visibility": ["model", "app"]
        }
    })
}

pub(crate) fn list_tools() -> Vec<ToolDefinition> {
    let mut tools = schemas::list_core_tools();
    tools.extend(super::browser_tools::list_browser_tools());
    tools.extend(super::file_tools::list_file_tools());
    tools.extend(facebook::list_facebook_tools());
    tools.extend(pinterest::list_pinterest_tools());
    tools
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> Result<T, String> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized).map_err(|err| format!("Invalid tool arguments: {err}"))
}

pub(crate) async fn call_tool(ctx: &ToolContext, name: &str, args: Value) -> ToolCallOutcome {
    match name {
        "flowpilot_studio" | "app_studio_state" => match chat_studio::handle_studio(ctx, args) {
            Ok((summary, structured)) => ToolCallOutcome::SuccessStructured { summary, structured },
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "service_list_profiles" => match chat_studio::handle_list_profiles(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "job_status" => match chat_studio::handle_job_status(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "job_cancel" => match chat_studio::handle_job_cancel(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "flow_estimate_cost" => match flow_handlers::handle_estimate_cost(args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "flow_run_bulk" => match flow_handlers::handle_run_bulk(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "bulk_set_excluded_profiles" => match flow_handlers::handle_bulk_set_excluded_profiles(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "bulk_set_stop_episode" => match flow_handlers::handle_bulk_set_stop_episode(args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "flow" => match flow_handlers::handle_flow(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "flow_run_batch" => match flow_handlers::handle_flow_run_batch(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "flow_run_motion" => match flow_handlers::handle_run_motion(ctx, args) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "chatgpt_prompt" => match chat_studio::handle_chat_prompt(ctx, "chatgpt", args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "claude_prompt" => match chat_studio::handle_chat_prompt(ctx, "claude", args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "facebook_pages" => match facebook::handle_pages(ctx) {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "facebook_post" => match facebook::handle_post(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "facebook_posts" => match facebook::handle_posts(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "facebook_post_update" => match facebook::handle_post_update(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "facebook_post_delete" => match facebook::handle_post_delete(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        "pinterest_pin" => match pinterest::handle_pin(ctx, args).await {
            Ok(val) => ToolCallOutcome::Success(val),
            Err(err) => ToolCallOutcome::ToolError(err),
        },
        other => {
            if super::file_tools::is_file_tool(other) {
                // File tools do blocking disk and network I/O; keep it off the async runtime.
                let worker_ctx = ctx.clone();
                let worker_name = other.to_string();
                return match tauri::async_runtime::spawn_blocking(move || {
                    super::file_tools::call_file_tool(&worker_ctx, &worker_name, args)
                })
                .await
                {
                    Ok(Some(outcome)) => outcome,
                    Ok(None) => ToolCallOutcome::UnknownTool(other.to_string()),
                    Err(err) => ToolCallOutcome::ToolError(format!("File tool task failed: {err}")),
                };
            }
            match super::browser_tools::call_browser_tool(ctx, other, args).await {
                Some(outcome) => outcome,
                None => ToolCallOutcome::UnknownTool(other.to_string()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::chat_studio::validate_conversation_url;
    use std::fs;
    use uuid::Uuid;

    fn test_ctx(allowed_roots: Vec<String>) -> ToolContext {
        ToolContext::Test {
            orchestrator: OrchestratorState::new(),
            allowed_roots,
            accounts: json!([
                { "id": "flow-1", "name": "Flow One", "service": "flow", "email": "a@example.com", "favorite": true },
                { "id": "flow-2", "name": "Flow Backup", "service": "flow", "email": "b@example.com", "favorite": false },
                { "id": "gpt-1", "name": "GPT One", "service": "chatgpt", "email": null, "favorite": false, "flowSessionId": "flow-1" },
                { "id": "claude-1", "name": "Claude One", "service": "claude", "email": "c@example.com", "favorite": false }
            ]),
        }
    }

    #[test]
    fn bulk_template_resources_are_clean_empty_skeletons() {
        let resources = list_resources();
        assert_eq!(resources.len(), 3);
        assert_eq!(resources[0].uri, BULK_TEMPLATE_URI);
        assert_eq!(resources[1].uri, BULK_DRAMA_TEMPLATE_URI);
        assert_eq!(resources[2].uri, STUDIO_APP_URI);
        assert_eq!(resources[2].mime_type, STUDIO_APP_MIME);

        let content = read_resource(BULK_TEMPLATE_URI).unwrap();
        assert_eq!(content.mime_type, "application/json");
        assert_eq!(
            content.text,
            r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}"#
        );

        let parsed: Value = serde_json::from_str(&content.text).unwrap();
        assert_eq!(parsed["project_name"], "");
        assert_eq!(parsed["assets"][0]["filename"], "");
        assert!(parsed["assets"][0].get("assets").is_none());
        assert_eq!(parsed["assets"][0]["prompt"], "");
        assert_eq!(parsed["videos"][0]["scene"], 1);
        assert_eq!(parsed["videos"][0]["assets"], json!([]));
        assert!(parsed["videos"][0]["duration"].is_null());
        assert_eq!(parsed["videos"][0]["prompt"], "");

        let drama = read_resource(BULK_DRAMA_TEMPLATE_URI).unwrap();
        assert_eq!(drama.mime_type, "application/json");
        assert_eq!(
            drama.text,
            r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"episodes":[{"episode":1,"title":"","videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}]}"#
        );
        let parsed_drama: Value = serde_json::from_str(&drama.text).unwrap();
        assert_eq!(parsed_drama["episodes"][0]["episode"], 1);
        assert_eq!(parsed_drama["episodes"][0]["title"], "");
        assert_eq!(parsed_drama["episodes"][0]["videos"][0]["scene"], 1);
        assert!(parsed_drama["episodes"][0]["videos"][0]["duration"].is_null());

        assert!(read_resource("flowpilot://templates/missing.json").is_err());
    }

    #[test]
    fn flow_estimate_cost_matches_bulk_project_tiers() {
        tauri::async_runtime::block_on(async {
            let ctx = test_ctx(vec![]);
            let res = call_tool(
                &ctx,
                "flow_estimate_cost",
                json!({
                    "model": "Omni 1.2 Flash",
                    "quality": "720p",
                    "duration": 8,
                    "video_count": 3
                }),
            )
            .await;
            match res {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["estimatedCreditsPerVideo"], 24);
                    assert_eq!(val["totalEstimatedCredits"], 72);
                }
                other => panic!("unexpected outcome: {other:?}"),
            }

            let bad = call_tool(
                &ctx,
                "flow_estimate_cost",
                json!({ "model": "Veo 3.1 - Lite", "quality": "4k" }),
            )
            .await;
            assert!(matches!(bad, ToolCallOutcome::ToolError(_)));
        });
    }

    #[test]
    fn service_list_profiles_and_job_status_and_sandbox_checks_work() {
        let base = std::env::temp_dir().join(format!("flowpilot-tools-test-{}", Uuid::new_v4()));
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();

        tauri::async_runtime::block_on(async {
            let ctx = test_ctx(vec![allowed.to_string_lossy().into_owned()]);

            let flow_list = call_tool(
                &ctx,
                "service_list_profiles",
                json!({ "service": "flow" }),
            )
            .await;
            match flow_list {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["count"], 2);
                    assert_eq!(val["profiles"][0]["id"], "flow-1");
                    assert_eq!(val["profiles"][0]["bulkExcluded"], false);
                    assert_eq!(val["profiles"][1]["id"], "flow-2");
                    assert_eq!(val["profiles"][1]["bulkExcluded"], false);
                }
                other => panic!("unexpected outcome: {other:?}"),
            }

            let list_res = call_tool(
                &ctx,
                "service_list_profiles",
                json!({ "service": "chatgpt" }),
            )
            .await;
            match list_res {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["count"], 1);
                    assert_eq!(val["profiles"][0]["id"], "gpt-1");
                    assert_eq!(val["profiles"][0]["flowSessionId"], "flow-1");
                    assert!(val["profiles"][0].get("bulkExcluded").is_none());
                }
                other => panic!("unexpected outcome: {other:?}"),
            }

            let bad_svc = call_tool(
                &ctx,
                "service_list_profiles",
                json!({ "service": "google_flow" }),
            )
            .await;
            match bad_svc {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("Unknown service 'google_flow'"), "got: {msg}");
                }
                other => panic!("expected ToolError for unknown service, got {other:?}"),
            }

            let blocked_bulk = call_tool(
                &ctx,
                "flow_run_bulk",
                json!({
                    "project": {
                        "project_name": "Test",
                        "assets": [],
                        "videos": [{ "prompt": "A cat runs" }]
                    },
                    "output_dir": outside.to_string_lossy(),
                    "profile_ids": ["flow-1"]
                }),
            )
            .await;
            match blocked_bulk {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("outside the configured allowed folders"), "got: {msg}");
                }
                other => panic!("expected ToolError, got {other:?}"),
            }

            let excluded_res = call_tool(
                &ctx,
                "bulk_set_excluded_profiles",
                json!({ "profile_ids": ["flow backup"] }),
            )
            .await;
            match excluded_res {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["excludedProfileIds"], json!(["flow-2"]));
                }
                other => panic!("unexpected outcome: {other:?}"),
            }

            let bad_exclude = call_tool(
                &ctx,
                "bulk_set_excluded_profiles",
                json!({ "profile_ids": ["nonexistent-flow"] }),
            )
            .await;
            assert!(matches!(bad_exclude, ToolCallOutcome::ToolError(_)));

            // Removing accepts an ID that no longer matches any profile.
            let remove_stale = call_tool(
                &ctx,
                "bulk_set_excluded_profiles",
                json!({ "profile_ids": ["deleted-flow"], "mode": "remove" }),
            )
            .await;
            match remove_stale {
                ToolCallOutcome::Success(val) => assert_eq!(val["mode"], "remove"),
                other => panic!("unexpected outcome: {other:?}"),
            }

            let bad_mode = call_tool(
                &ctx,
                "bulk_set_excluded_profiles",
                json!({ "profile_ids": ["flow backup"], "mode": "replace" }),
            )
            .await;
            assert!(matches!(bad_mode, ToolCallOutcome::ToolError(_)));

            let all_excluded_run = call_tool(
                &ctx,
                "flow_run_bulk",
                json!({
                    "project": {
                        "project_name": "Drama",
                        "episodes": [{
                            "episode": 1,
                            "title": "Pilot",
                            "videos": [{ "scene": 1, "duration": null, "prompt": "Opening shot" }]
                        }]
                    },
                    "output_dir": allowed.to_string_lossy(),
                    "exclude_profile_ids": ["flow-1", "Flow Backup"]
                }),
            )
            .await;
            match all_excluded_run {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("excluded"), "got: {msg}");
                }
                other => panic!("expected ToolError when all profiles excluded, got {other:?}"),
            }

            let valid_drama_run = call_tool(
                &ctx,
                "flow_run_bulk",
                json!({
                    "project": {
                        "project_name": "Drama",
                        "episodes": [{
                            "episode": 1,
                            "title": "Pilot",
                            "videos": [{ "scene": 1, "duration": null, "prompt": "Opening shot" }]
                        }]
                    },
                    "output_dir": allowed.to_string_lossy(),
                    "exclude_profile_ids": ["Flow One"],
                    "selected_clips": ["1:1"],
                    "force_regenerate": true
                }),
            )
            .await;
            match valid_drama_run {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("Live Tauri runtime"), "got: {msg}");
                }
                other => panic!("expected Live runtime error after passing validation, got {other:?}"),
            }

            let bad_clip = call_tool(
                &ctx,
                "flow_run_bulk",
                json!({
                    "project": {
                        "project_name": "Drama",
                        "videos": [{ "prompt": "Clip" }]
                    },
                    "output_dir": allowed.to_string_lossy(),
                    "selected_clips": ["0:1"]
                }),
            )
            .await;
            assert!(matches!(bad_clip, ToolCallOutcome::ToolError(_)));

            let set_stop = call_tool(
                &ctx,
                "bulk_set_stop_episode",
                json!({ "stop_after_episode": 3 }),
            )
            .await;
            match set_stop {
                ToolCallOutcome::Success(val) => assert_eq!(val["stopAfterEpisode"], 3),
                other => panic!("unexpected stop outcome: {other:?}"),
            }

            let clear_stop = call_tool(
                &ctx,
                "bulk_set_stop_episode",
                json!({ "stop_after_episode": null }),
            )
            .await;
            match clear_stop {
                ToolCallOutcome::Success(val) => assert!(val["stopAfterEpisode"].is_null()),
                other => panic!("unexpected clear stop outcome: {other:?}"),
            }

            let unknown = call_tool(&ctx, "nonexistent_tool", json!({})).await;
            assert!(matches!(unknown, ToolCallOutcome::UnknownTool(_)));
        });

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn job_status_and_cancel_and_motion_sandbox_and_urls_work() {
        let base = std::env::temp_dir().join(format!("flowpilot-tools-jobs-{}", Uuid::new_v4()));
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let img = allowed.join("char.png");
        let vid = allowed.join("motion.mp4");
        let bad_vid = outside.join("motion.mp4");
        fs::write(&img, b"png").unwrap();
        fs::write(&vid, b"mp4").unwrap();
        fs::write(&bad_vid, b"mp4").unwrap();

        tauri::async_runtime::block_on(async {
            let orch = OrchestratorState::new();
            let job = orch.jobs.create_job(JobKind::MotionControl, "queued").unwrap();
            let ctx = ToolContext::Test {
                orchestrator: orch,
                allowed_roots: vec![allowed.to_string_lossy().into_owned()],
                accounts: json!([]),
            };

            let status = call_tool(&ctx, "job_status", json!({ "job_id": job.job_id })).await;
            match status {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["status"], "queued");
                    assert_eq!(val["kind"], "motion_control");
                }
                other => panic!("unexpected status outcome: {other:?}"),
            }

            let cancelled = call_tool(&ctx, "job_cancel", json!({ "job_id": job.job_id })).await;
            match cancelled {
                ToolCallOutcome::Success(val) => {
                    assert_eq!(val["status"], "cancelled");
                    assert_eq!(val["cancelRequested"], true);
                }
                other => panic!("unexpected cancel outcome: {other:?}"),
            }

            let missing = call_tool(&ctx, "job_status", json!({ "job_id": "missing" })).await;
            assert!(matches!(missing, ToolCallOutcome::ToolError(_)));

            // Motion sandbox blocks outside video_path before Live runtime check
            let blocked_motion = call_tool(
                &ctx,
                "flow_run_motion",
                json!({
                    "image_path": img.to_string_lossy(),
                    "video_path": bad_vid.to_string_lossy(),
                    "output_dir": allowed.to_string_lossy(),
                    "profile_ids": ["flow-1"]
                }),
            )
            .await;
            match blocked_motion {
                ToolCallOutcome::ToolError(msg) => {
                    assert!(msg.contains("outside the configured allowed folders"), "got: {msg}");
                }
                other => panic!("expected ToolError, got {other:?}"),
            }
        });

        assert!(validate_conversation_url("chatgpt", Some("https://chatgpt.com/c/abc")).is_ok());
        assert!(validate_conversation_url("chatgpt", Some("https://chat.openai.com/c/abc")).is_ok());
        assert!(validate_conversation_url("chatgpt", Some("https://evil.example/c/abc")).is_err());
        assert!(validate_conversation_url("claude", Some("https://claude.ai/chat/123")).is_ok());
        assert!(validate_conversation_url("claude", Some("https://www.claude.ai/chat/123")).is_ok());
        assert!(validate_conversation_url("claude", Some("http://claude.ai/chat/123")).is_err());

        let _ = fs::remove_dir_all(&base);
    }
}