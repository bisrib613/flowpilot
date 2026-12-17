use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Value};
#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
use uuid::Uuid;

use crate::{
    automation::bulk_project::{
        estimate_bulk_video_credits, parse_project_str, resolve_project_output_dir,
    },
    orchestrator::PathSandbox,
};

use super::{chat_studio::service_profile_ids, parse_args, ToolContext};

#[derive(Deserialize)]
struct EstimateCostArgs {
    model: String,
    quality: String,
    #[serde(default)]
    duration: Option<u32>,
    #[serde(default)]
    video_count: Option<u64>,
}

#[derive(Deserialize)]
struct RunBulkArgs {
    #[serde(default)]
    project: Option<Value>,
    #[serde(default)]
    project_json_path: Option<String>,
    #[serde(default)]
    output_dir: Option<String>,
    #[serde(default)]
    profile_ids: Option<Vec<String>>,
    #[serde(default)]
    exclude_profile_ids: Option<Vec<String>>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    quality: Option<String>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    output_mode: Option<String>,
    #[serde(default)]
    start_episode: Option<usize>,
    #[serde(default)]
    end_episode: Option<usize>,
    #[serde(default)]
    selected_clips: Option<Vec<String>>,
    #[serde(default)]
    force_regenerate: Option<bool>,
}

#[derive(Deserialize)]
struct BulkSetExcludedProfilesArgs {
    profile_ids: Vec<String>,
    #[serde(default)]
    mode: ExcludeMode,
}

#[derive(Deserialize, Default, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum ExcludeMode {
    #[default]
    Add,
    Remove,
}

#[derive(Deserialize)]
struct BulkSetStopEpisodeArgs {
    #[serde(default)]
    stop_after_episode: Option<usize>,
}

#[derive(Deserialize)]
struct RunMotionArgs {
    image_path: String,
    video_path: String,
    #[serde(default)]
    output_dir: Option<String>,
    #[serde(default)]
    profile_ids: Option<Vec<String>>,
    #[serde(default)]
    prompt: Option<String>,
    #[serde(default)]
    prompt_mode: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    quality: Option<String>,
    #[serde(default)]
    preserve_audio: Option<bool>,
    #[serde(default)]
    smart_compress: Option<bool>,
}

pub(super) fn handle_estimate_cost(args: Value) -> Result<Value, String> {
    let parsed: EstimateCostArgs = parse_args(args)?;
    let model = parsed.model.trim();
    if model.is_empty() {
        return Err("model is required.".into());
    }
    let quality = parsed.quality.trim();
    if !matches!(quality, "360p" | "720p" | "1080p") {
        return Err("quality must be one of '360p', '720p', or '1080p'.".into());
    }

    let per_video = estimate_bulk_video_credits(model, quality, parsed.duration);
    let mut response = json!({
        "model": model,
        "quality": quality,
        "duration": parsed.duration,
        "estimatedCreditsPerVideo": per_video,
    });
    if let Some(count) = parsed.video_count {
        response["videoCount"] = json!(count);
        response["totalEstimatedCredits"] = json!(per_video.saturating_mul(count));
    }
    Ok(response)
}

fn list_flow_profiles_ordered(ctx: &ToolContext) -> Result<Vec<(String, String)>, String> {
    let Some(accounts) = ctx.load_accounts()? else {
        return Ok(Vec::new());
    };
    let Some(rows) = accounts.as_array() else {
        return Err("Stored accounts must be a JSON array.".into());
    };
    let mut entries: Vec<(String, String, f64, usize)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let row_service = row
            .get("service")
            .and_then(|v| v.as_str())
            .unwrap_or("flow");
        if !row_service.eq_ignore_ascii_case("flow") {
            continue;
        }
        if let Some(id) = row.get("id").and_then(|v| v.as_str()).map(str::trim) {
            if !id.is_empty() && !entries.iter().any(|(existing, _, _, _)| existing == id) {
                let name = row
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string();
                let order = row
                    .get("order")
                    .and_then(|v| v.as_f64())
                    .filter(|n| n.is_finite())
                    .unwrap_or(f64::MAX);
                entries.push((id.to_string(), name, order, idx));
            }
        }
    }
    entries.sort_by(|a, b| {
        a.2.total_cmp(&b.2)
            .then_with(|| a.3.cmp(&b.3))
            .then_with(|| a.0.cmp(&b.0))
    });
    Ok(entries.into_iter().map(|(id, name, _, _)| (id, name)).collect())
}

pub(super) fn resolve_flow_profile_token_pub(
    flow_profiles: &[(String, String)],
    raw: &str,
) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Flow profile identifier cannot be empty.".into());
    }
    if let Some((id, _)) = flow_profiles.iter().find(|(id, _)| id == trimmed) {
        return Ok(id.clone());
    }
    if let Some((id, _)) = flow_profiles
        .iter()
        .find(|(id, _)| id.eq_ignore_ascii_case(trimmed))
    {
        return Ok(id.clone());
    }
    if let Some((id, _)) = flow_profiles
        .iter()
        .find(|(_, name)| !name.is_empty() && name.eq_ignore_ascii_case(trimmed))
    {
        return Ok(id.clone());
    }
    Err(format!(
        "Flow profile '{trimmed}' was not found. Call service_list_profiles({{\"service\": \"flow\"}}) to inspect configured Flow profiles."
    ))
}

fn normalize_profile_ids(raw: Vec<String>) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for item in raw {
        let trimmed = item.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    if out.is_empty() {
        return Err("profile_ids must contain at least one Flow profile ID.".into());
    }
    Ok(out)
}

fn resolve_flow_profile_ids(
    ctx: &ToolContext,
    provided: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    match provided {
        Some(raw) if !raw.is_empty() => normalize_profile_ids(raw),
        _ => {
            let defaults = service_profile_ids(ctx, "flow")?;
            if defaults.is_empty() {
                Err("No Google Flow profiles are configured in Flowpilot. Add a Flow profile first.".into())
            } else {
                Ok(defaults)
            }
        }
    }
}

fn resolve_bulk_flow_profiles(
    ctx: &ToolContext,
    provided: Option<Vec<String>>,
    exclude_profile_ids: Option<Vec<String>>,
) -> Result<(Vec<String>, Vec<String>), String> {
    let flow_profiles = list_flow_profiles_ordered(ctx)?;

    let mut run_excluded_ids = Vec::new();
    for raw in exclude_profile_ids.unwrap_or_default() {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resolved = resolve_flow_profile_token_pub(&flow_profiles, trimmed)?;
        if !run_excluded_ids.iter().any(|existing| existing == &resolved) {
            run_excluded_ids.push(resolved);
        }
    }

    let mut candidates = match provided {
        Some(raw) if !raw.is_empty() => {
            let mut out = Vec::new();
            for item in raw {
                let trimmed = item.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let resolved = if flow_profiles.is_empty() {
                    trimmed.to_string()
                } else {
                    resolve_flow_profile_token_pub(&flow_profiles, trimmed)?
                };
                if !out.iter().any(|existing| existing == &resolved) {
                    out.push(resolved);
                }
            }
            if out.is_empty() {
                return Err("profile_ids must contain at least one Flow profile ID.".into());
            }
            out
        }
        _ => {
            if flow_profiles.is_empty() {
                return Err(
                    "No Google Flow profiles are configured in Flowpilot. Add a Flow profile first."
                        .into(),
                );
            }
            let saved_excluded = ctx.load_bulk_excluded_profiles();
            flow_profiles
                .iter()
                .map(|(id, _)| id.clone())
                .filter(|id| !saved_excluded.iter().any(|ex| ex.eq_ignore_ascii_case(id)))
                .collect()
        }
    };

    candidates.retain(|id| !run_excluded_ids.iter().any(|ex| ex.eq_ignore_ascii_case(id)));
    if candidates.is_empty() {
        return Err(
            "All Google Flow profiles are excluded. Clear exclusions or pass at least one non-excluded Flow profile."
                .into(),
        );
    }
    Ok((candidates, run_excluded_ids))
}

fn normalize_selected_clips(raw: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let Some(items) = raw else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((ep_str, scene_str)) = trimmed.split_once(':') else {
            return Err(format!(
                "Invalid selected_clips entry '{trimmed}': expected '<episode>:<scene>' (e.g. '3:2')."
            ));
        };
        let ep: usize = ep_str
            .trim()
            .parse()
            .ok()
            .filter(|&n| n >= 1)
            .ok_or_else(|| {
                format!(
                    "Invalid episode number in selected_clips entry '{trimmed}': expected integer >= 1."
                )
            })?;
        let scene: usize = scene_str
            .trim()
            .parse()
            .ok()
            .filter(|&n| n >= 1)
            .ok_or_else(|| {
                format!(
                    "Invalid scene number in selected_clips entry '{trimmed}': expected integer >= 1."
                )
            })?;
        let canonical = format!("{ep}:{scene}");
        if !out.contains(&canonical) {
            out.push(canonical);
        }
    }
    Ok(out)
}

pub(super) fn handle_bulk_set_excluded_profiles(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: BulkSetExcludedProfilesArgs = parse_args(args)?;
    let flow_profiles = list_flow_profiles_ordered(ctx)?;
    let mut resolved_ids = Vec::new();
    for item in parsed.profile_ids {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let id = match (parsed.mode, resolve_flow_profile_token_pub(&flow_profiles, trimmed)) {
            (_, Ok(id)) => id,
            // A profile that no longer exists can still be taken off the list by its raw ID.
            (ExcludeMode::Remove, Err(_)) => trimmed.to_string(),
            (ExcludeMode::Add, Err(err)) => return Err(err),
        };
        if !resolved_ids.iter().any(|existing| existing == &id) {
            resolved_ids.push(id);
        }
    }
    let (add, remove) = match parsed.mode {
        ExcludeMode::Add => (resolved_ids, Vec::new()),
        ExcludeMode::Remove => (Vec::new(), resolved_ids),
    };
    let mode = match parsed.mode {
        ExcludeMode::Add => "add",
        ExcludeMode::Remove => "remove",
    };

    match ctx {
        ToolContext::Live { app } => {
            let saved =
                crate::automation::bulk_settings::change_excluded_profiles(app, &add, &remove)?;
            Ok(json!({ "mode": mode, "excludedProfileIds": saved }))
        }
        #[cfg(test)]
        ToolContext::Test { .. } => {
            let saved = crate::automation::bulk_settings::apply_exclude_change(Vec::new(), &add, &remove);
            Ok(json!({ "mode": mode, "excludedProfileIds": saved }))
        }
    }
}

pub(super) fn handle_bulk_set_stop_episode(args: Value) -> Result<Value, String> {
    let parsed: BulkSetStopEpisodeArgs = parse_args(args)?;
    if parsed.stop_after_episode == Some(0) {
        return Err("stop_after_episode must be >= 1, or null to clear.".into());
    }
    #[cfg(windows)]
    {
        let updated =
            crate::automation::bulk_runtime::set_stop_after_episode(parsed.stop_after_episode)?;
        Ok(json!({ "stopAfterEpisode": updated }))
    }
    #[cfg(not(windows))]
    {
        Ok(json!({ "stopAfterEpisode": parsed.stop_after_episode }))
    }
}

enum OutputDirTarget {
    Bulk,
    Motion,
}

fn resolve_output_dir(
    ctx: &ToolContext,
    sandbox: &PathSandbox,
    provided: Option<&str>,
    target: OutputDirTarget,
) -> Result<PathBuf, String> {
    if let Some(raw) = provided.map(str::trim).filter(|s| !s.is_empty()) {
        return sandbox.check_dir(Path::new(raw));
    }
    match target {
        OutputDirTarget::Bulk => {
            if let Some(bulk_dir) = ctx.bulk_output_dir() {
                return sandbox.check_dir(&bulk_dir);
            }
        }
        OutputDirTarget::Motion => {
            if let Some(motion_dir) = ctx.motion_output_dir() {
                return sandbox.check_dir(&motion_dir);
            }
        }
    }
    if let Some(ws) = ctx.default_workspace_dir() {
        return sandbox.check_dir(&ws);
    }
    Err("output_dir is required when no Workspace, Bulk/Motion Output Folder, or Browser Download Folder is available. Call files_list({}) to inspect allowed_folders.".into())
}

pub(super) fn handle_run_bulk(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: RunBulkArgs = parse_args(args)?;
    let has_inline = parsed.project.is_some();
    let has_path = parsed
        .project_json_path
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());

    if has_inline && has_path {
        return Err("Provide either 'project' or 'project_json_path', not both.".into());
    }
    if !has_inline && !has_path {
        return Err("Provide either 'project' (inline JSON object) or 'project_json_path'.".into());
    }
    if parsed.start_episode == Some(0) {
        return Err("start_episode must be >= 1.".into());
    }
    if parsed.end_episode == Some(0) {
        return Err("end_episode must be >= 1.".into());
    }
    if let (Some(start_ep), Some(end_ep)) = (parsed.start_episode, parsed.end_episode) {
        if start_ep > end_ep {
            return Err("start_episode cannot be greater than end_episode.".into());
        }
    }
    let selected_clips = normalize_selected_clips(parsed.selected_clips)?;
    let force_regenerate = parsed.force_regenerate.unwrap_or(false);

    let model = parsed
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Veo 3.1 - Lite")
        .to_string();
    let quality = parsed
        .quality
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("720p")
        .to_string();
    let aspect_ratio = parsed
        .aspect_ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("16:9")
        .to_string();
    let output_mode = parsed
        .output_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("merge")
        .to_string();

    if !matches!(quality.as_str(), "360p" | "720p" | "1080p") {
        return Err("quality must be one of '360p', '720p', or '1080p'.".into());
    }
    if !matches!(aspect_ratio.as_str(), "16:9" | "9:16") {
        return Err("aspect_ratio must be '16:9' or '9:16'.".into());
    }
    if !matches!(output_mode.as_str(), "merge" | "separate") {
        return Err("output_mode must be 'merge' or 'separate'.".into());
    }

    let (profile_ids, excluded_profile_ids) =
        resolve_bulk_flow_profiles(ctx, parsed.profile_ids, parsed.exclude_profile_ids)?;
    let sandbox = PathSandbox::from_strings(&ctx.allowed_roots()?);
    let safe_output_dir = resolve_output_dir(ctx, &sandbox, parsed.output_dir.as_deref(), OutputDirTarget::Bulk)?;

    let (raw_json, fallback_name, existing_json_path): (String, String, Option<PathBuf>) =
        if let Some(project_val) = parsed.project {
            if !project_val.is_object() {
                return Err("'project' must be a JSON object.".into());
            }
            let serialized =
                serde_json::to_string_pretty(&project_val).map_err(|err| err.to_string())?;
            (serialized, "project".to_string(), None)
        } else {
            let raw_path = parsed.project_json_path.unwrap_or_default();
            let safe_path = sandbox.check_existing_file(Path::new(raw_path.trim()))?;
            let contents = std::fs::read_to_string(&safe_path)
                .map_err(|err| format!("Cannot read project JSON file: {err}"))?;
            let fallback = safe_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Bulk Video")
                .to_string();
            (contents, fallback, Some(safe_path))
        };

    let normalized_project = parse_project_str(&raw_json, &fallback_name)?;
    let estimated_credits: u64 = normalized_project
        .videos
        .iter()
        .map(|v| estimate_bulk_video_credits(&model, &quality, v.duration))
        .sum();
    let episode_count = if normalized_project.is_episodic {
        normalized_project.episodes.len()
    } else {
        0
    };
    let project_dir = resolve_project_output_dir(&safe_output_dir, &normalized_project.project_name);

    let app = match ctx {
        ToolContext::Live { app } => app.clone(),
        #[cfg(test)]
        ToolContext::Test { .. } => {
            return Err("Live Tauri runtime is required to start Bulk Video jobs.".into());
        }
    };

    #[cfg(not(windows))]
    {
        let _ = (
            app,
            raw_json,
            model,
            quality,
            aspect_ratio,
            output_mode,
            safe_output_dir,
            project_dir,
            episode_count,
            profile_ids,
            excluded_profile_ids,
            selected_clips,
            force_regenerate,
            parsed.start_episode,
            parsed.end_episode,
            existing_json_path,
            normalized_project,
            estimated_credits,
        );
        Err("Bulk Video automation requires Windows and WebView2.".into())
    }

    #[cfg(windows)]
    {
        for pid in &profile_ids {
            crate::webview_manager::validate_automation_profile(&app, "flow", pid)?;
        }
        if output_mode == "merge" && crate::ffmpeg::resolve(&app).is_none() {
            return Err(
                "FFmpeg is required for output_mode 'merge'. Install FFmpeg in Settings -> Dependencies or use output_mode 'separate'."
                    .into(),
            );
        }

        let job_id = Uuid::new_v4().to_string();
        let json_path = match existing_json_path {
            Some(path) => path,
            None => {
                let job_dir = app
                    .path()
                    .app_local_data_dir()
                    .map_err(|err| err.to_string())?
                    .join("mcp-jobs")
                    .join(&job_id);
                let inline_path = job_dir.join("project.json");
                crate::atomic_store::write(&inline_path, raw_json.as_bytes())?;
                inline_path
            }
        };

        let orch = ctx.orchestrator()?;
        let input = crate::automation::bulk_runtime::BulkVideoInput {
            json_path: json_path.clone(),
            output_dir: safe_output_dir.clone(),
            profile_id: profile_ids[0].clone(),
            profile_order: profile_ids,
            model: model.clone(),
            aspect_ratio: aspect_ratio.clone(),
            quality: quality.clone(),
            output_mode: output_mode.clone(),
            start_episode: parsed.start_episode,
            end_episode: parsed.end_episode,
            selected_clips,
            force_regenerate,
            excluded_profile_ids,
        };

        let record = orch
            .jobs
            .spawn_bulk_job(app, job_id, input, orch.leases.clone())?;

        Ok(json!({
            "jobId": record.job_id,
            "kind": record.kind,
            "status": record.status,
            "projectName": normalized_project.project_name,
            "assetCount": normalized_project.assets.len(),
            "episodeCount": episode_count,
            "videoCount": normalized_project.videos.len(),
            "estimatedVideoCredits": estimated_credits,
            "projectJsonPath": json_path.to_string_lossy(),
            "outputDir": safe_output_dir.to_string_lossy(),
            "projectDir": project_dir.to_string_lossy(),
        }))
    }
}

fn validate_extension(path: &Path, allowed: &[&str], kind_label: &str) -> Result<(), String> {
    let valid = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| allowed.contains(&ext.to_ascii_lowercase().as_str()));
    if !valid {
        return Err(format!(
            "{kind_label} must have one of these extensions: {}",
            allowed.join(", ")
        ));
    }
    Ok(())
}

pub(super) fn handle_run_motion(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: RunMotionArgs = parse_args(args)?;
    let profile_ids = resolve_flow_profile_ids(ctx, parsed.profile_ids)?;

    let aspect_ratio = parsed
        .aspect_ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("9:16")
        .to_string();
    if !matches!(aspect_ratio.as_str(), "9:16" | "16:9") {
        return Err("aspect_ratio must be '9:16' or '16:9'.".into());
    }

    let model = parsed
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Omni 1.2 Flash")
        .to_string();
    if model != "Omni 1.2 Flash" {
        return Err("Motion Control model must be 'Omni 1.2 Flash'.".into());
    }
    let model = Some(model);
    let prompt = parsed.prompt.unwrap_or_default();
    let prompt_mode = match parsed.prompt_mode.as_deref().map(str::trim) {
        None | Some("") | Some("append") => Some("append".to_string()),
        Some("override") => {
            if prompt.trim().is_empty() {
                return Err("prompt is required when prompt_mode is 'override'.".into());
            }
            Some("override".to_string())
        }
        Some(_) => return Err("prompt_mode must be 'append' or 'override'.".into()),
    };
    let preserve_audio = parsed.preserve_audio.unwrap_or(true);

    let sandbox = PathSandbox::from_strings(&ctx.allowed_roots()?);
    let safe_image = sandbox.check_existing_file(Path::new(parsed.image_path.trim()))?;
    validate_extension(&safe_image, &["png", "jpg", "jpeg", "webp"], "image_path")?;

    let safe_video = sandbox.check_existing_file(Path::new(parsed.video_path.trim()))?;
    validate_extension(&safe_video, &["mp4", "mov", "webm"], "video_path")?;

    let safe_output_dir = resolve_output_dir(ctx, &sandbox, parsed.output_dir.as_deref(), OutputDirTarget::Motion)?;

    let app = match ctx {
        ToolContext::Live { app } => app.clone(),
        #[cfg(test)]
        ToolContext::Test { .. } => {
            return Err("Live Tauri runtime is required to start Motion Control jobs.".into());
        }
    };

    #[cfg(not(windows))]
    {
        let _ = (
            app,
            model,
            prompt,
            prompt_mode,
            preserve_audio,
            profile_ids,
            safe_image,
            safe_video,
            safe_output_dir,
            aspect_ratio,
        );
        Err("Motion Control automation requires Windows and WebView2.".into())
    }

    #[cfg(windows)]
    {
        for pid in &profile_ids {
            crate::webview_manager::validate_automation_profile(&app, "flow", pid)?;
        }
        if crate::ffmpeg::resolve(&app).is_none() {
            return Err(
                "FFmpeg is required for Motion Control. Install FFmpeg in Settings -> Dependencies."
                    .into(),
            );
        }

        let orch = ctx.orchestrator()?;
        let input = crate::automation::motion_runtime::MotionInput {
            profile_id: profile_ids[0].clone(),
            profile_order: profile_ids,
            character_image: safe_image.clone(),
            motion_video: safe_video.clone(),
            prompt,
            prompt_mode,
            aspect_ratio,
            quality: Some(match parsed.quality.as_deref().map(str::trim).filter(|s| !s.is_empty()) { None => "720p".to_string(), Some("360p" | "720p" | "1080p") => parsed.quality.unwrap().trim().to_string(), Some(other) => return Err(format!("Invalid quality '{other}'. Expected '360p', '720p', or '1080p'.")), }),
            model,
            preserve_audio,
            smart_compress: parsed.smart_compress.unwrap_or(false),
            output_dir: Some(safe_output_dir.clone()),
        };

        let record = orch
            .jobs
            .spawn_motion_job(app, input, orch.leases.clone())?;

        Ok(json!({
            "jobId": record.job_id,
            "kind": record.kind,
            "status": record.status,
            "imagePath": safe_image.to_string_lossy(),
            "videoPath": safe_video.to_string_lossy(),
            "outputDir": safe_output_dir.to_string_lossy(),
        }))
    }
}
#[derive(Deserialize)]
struct FlowToolArgs {
    action: String,
    #[serde(default)]
    prompt: Option<String>,
    #[serde(default)]
    reference_images: Option<Vec<String>>,
    #[serde(default)]
    project_url: Option<String>,
    #[serde(default)]
    output_dir: Option<String>,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    aspect_ratio: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    quality: Option<String>,
    #[serde(default)]
    duration: Option<u32>,
}

pub(super) async fn handle_flow(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: FlowToolArgs = parse_args(args)?;
    let action_str = parsed.action.trim();
    if !matches!(action_str, "generate_image" | "generate_video" | "accept_cookies") {
        return Err(format!(
            "Invalid flow action '{action_str}'. Valid actions: generate_image, generate_video, accept_cookies."
        ));
    }

    let project_url = match parsed.project_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let url = tauri::Url::parse(raw)
                .map_err(|e| format!("Invalid project_url '{raw}': {e}"))?;
            if url.scheme() != "https" || url.host_str() != Some("flow.google.com") {
                return Err("project_url must be an https://flow.google.com/... URL.".into());
            }
            Some(url.to_string())
        }
        None => None,
    };

    let available = service_profile_ids(ctx, "flow")?;
    if available.is_empty() {
        return Err("No configured Google Flow profiles are available.".into());
    }
    let flow_profiles = list_flow_profiles_ordered(ctx)?;
    let profile_id = match parsed.profile_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => resolve_flow_profile_token_pub(&flow_profiles, raw)?,
        None => available[0].clone(),
    };

    let mut prompt = String::new();
    let mut ref_paths: Vec<PathBuf> = Vec::new();
    let mut output_path: Option<PathBuf> = None;
    let aspect_ratio = match parsed.aspect_ratio.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("9:16") => "9:16".to_string(),
        Some("16:9") => "16:9".to_string(),
        Some(other) => return Err(format!("Invalid aspect_ratio '{other}'. Expected '9:16' or '16:9'.")),
    };
    let model = match parsed
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(m) => m.to_string(),
        None if action_str == "generate_video" => "Veo 3.1 - Lite".to_string(),
        None => String::new(),
    };
    let quality = match parsed.quality.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("720p") => "720p".to_string(),
        Some("360p") => "360p".to_string(),
        Some("1080p") => "1080p".to_string(),
        Some(other) => return Err(format!("Invalid quality '{other}'. Expected '360p', '720p', or '1080p'.")),
    };

    if action_str != "accept_cookies" {
        prompt = parsed.prompt.unwrap_or_default().trim().to_string();
        if prompt.is_empty() {
            return Err("prompt is required for generate_image and generate_video.".into());
        }
        let allowed_roots = ctx.allowed_roots()?;
        let sandbox = PathSandbox::from_strings(&allowed_roots);

        if let Some(refs) = parsed.reference_images {
            for r in refs {
                let p = sandbox.check_existing_file(Path::new(r.trim()))?;
                validate_extension(&p, &["png", "jpg", "jpeg", "webp"], "reference image")?;
                ref_paths.push(p);
            }
        }

        let out_dir = match parsed.output_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(dir) => sandbox.check_path(Path::new(dir))?,
            None => ctx
                .default_workspace_dir()
                .ok_or_else(|| "No Workspace or Download Folder available. Specify output_dir.".to_string())?,
        };
        let is_image = action_str == "generate_image";
        let default_ext = if is_image { "png" } else { "mp4" };
        let clean_name = match parsed.filename.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => {
                let s = crate::mcp::file_tools::sanitize_upload_filename(raw);
                if Path::new(&s).extension().is_none() {
                    format!("{s}.{default_ext}")
                } else {
                    s
                }
            }
            None => {
                let ts = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                format!("flow-{ts}.{default_ext}")
            }
        };
        let target = sandbox.check_path(&out_dir.join(clean_name))?;
        output_path = Some(target);
    }

    let app = ctx.app_handle()?;
    #[cfg(not(windows))]
    {
        let _ = (app, project_url, profile_id, prompt, ref_paths, output_path, aspect_ratio, model, quality);
        Err("Flow automation requires Windows and WebView2.".into())
    }

    #[cfg(windows)]
    {
        crate::webview_manager::validate_automation_profile(&app, "flow", &profile_id)?;
        let orch = ctx.orchestrator()?;
        let _lease = orch.leases.acquire(&app, "flow", &profile_id).await?;
        let action = match action_str {
            "accept_cookies" => crate::automation::flow_single::FlowAction::AcceptCookies,
            "generate_image" => crate::automation::flow_single::FlowAction::GenerateImage,
            _ => crate::automation::flow_single::FlowAction::GenerateVideo,
        };
        let req = crate::automation::flow_single::FlowSingleRequest {
            action,
            profile_id,
            project_url,
            prompt,
            reference_images: ref_paths,
            aspect_ratio,
            model,
            quality,
            duration: parsed.duration,
            output_path,
        };
        let worker_app = app.clone();
        let res = tauri::async_runtime::spawn_blocking(move || crate::automation::flow_single::run(worker_app, req))
            .await
            .map_err(|err| format!("flow task panicked: {err}"))?
            .map_err(|err| super::chat_studio::format_automation_error("flow", err))?;
        serde_json::to_value(res).map_err(|err| err.to_string())
    }
}