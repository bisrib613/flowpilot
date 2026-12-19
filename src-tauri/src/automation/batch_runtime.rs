#![cfg(windows)]

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::{
    batch_table::{
        find_existing_output, load_spreadsheet, resolve_filename_stem, resolve_output_subfolder,
        resolve_prompt_stage, sanitize_filename_stem, unique_output_path, validate_global_assets,
        BatchGlobalAsset, BatchRefSource,
    },
    browser::{failed, Browser},
    bulk_project::{clamp_bulk_duration, estimate_bulk_video_credits, normalize_asset_stem},
    bulk_settings::load_settings,
    flow_session::{
        clear_blocking_modal, download_flow_media, is_credit_error, read_credits,
        rename_canvas_image, sanitize_media_id_stem, script, set_duration, step, wait_stage,
    },
    flow_single::{
        collect_reference_names, compose_prompt_and_refs, detect_image_ext, download_direct,
        ensure_reference_images_on_canvas, open_flow_project, poll_generation,
    },
    pacing::{pause, Pace},
    AutomationError,
};

const MAX_GENERATIONS_PER_PROJECT: usize = 40;

static BATCH_ACTIVE: AtomicBool = AtomicBool::new(false);
static BATCH_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchRunInput {
    #[serde(default)]
    pub(crate) spreadsheet_path: Option<String>,
    #[serde(default)]
    pub(crate) sheet_name: Option<String>,
    #[serde(default)]
    pub(crate) from_row: Option<usize>,
    #[serde(default)]
    pub(crate) to_row: Option<usize>,
    #[serde(default = "default_true")]
    pub(crate) skip_existing: bool,
    #[serde(default)]
    pub(crate) global_assets: Vec<BatchGlobalAsset>,
    /// `"image"` or `"video"`
    pub(crate) output_type: String,
    #[serde(default)]
    pub(crate) image_prompt_enabled: bool,
    #[serde(default)]
    pub(crate) image_prompt: String,
    #[serde(default)]
    pub(crate) video_prompt: String,
    #[serde(default)]
    pub(crate) image_model: String,
    #[serde(default)]
    pub(crate) video_model: String,
    #[serde(default)]
    pub(crate) aspect_ratio: String,
    #[serde(default)]
    pub(crate) quality: String,
    #[serde(default)]
    pub(crate) duration: Option<u32>,
    pub(crate) output_dir: String,
    #[serde(default)]
    pub(crate) filename_pattern: String,
    #[serde(default)]
    pub(crate) start_profile_id: String,
    /// Inline rows used when no spreadsheet is given (MCP `flow_run_batch`).
    #[serde(default)]
    pub(crate) rows: Vec<HashMap<String, String>>,
    /// When true, each row's `ROW_ASSETS_COLUMN` cell (newline-separated asset
    /// names) limits which Global Assets that row attaches.
    #[serde(default)]
    pub(crate) per_row_assets: bool,
}

pub(crate) const ROW_ASSETS_COLUMN: &str = "__assets";

/// Keeps only the refs a row asked for; refs that are not Global Assets
/// (row-cell images) always stay.
fn retain_row_assets(
    refs: &mut Vec<BatchRefSource>,
    row: &HashMap<String, String>,
    global_assets: &[BatchGlobalAsset],
) {
    let wanted: Vec<String> = row
        .get(ROW_ASSETS_COLUMN)
        .map(|cell| {
            cell.lines()
                .map(|name| normalize_asset_stem(name.trim()))
                .filter(|name| !name.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let global_stems: Vec<String> = global_assets
        .iter()
        .map(|asset| normalize_asset_stem(asset.name.trim()))
        .collect();
    refs.retain(|r| {
        let stem = r.canvas_stem();
        !global_stems.iter().any(|g| g == stem) || wanted.iter().any(|w| w == stem)
    });
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchFailedLine {
    pub(crate) line: usize,
    pub(crate) reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchSummary {
    pub(crate) total: usize,
    pub(crate) succeeded: usize,
    pub(crate) skipped: usize,
    pub(crate) failed: usize,
    pub(crate) output_dir: String,
    pub(crate) failed_lines: Vec<BatchFailedLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchProgressEvent {
    level: String,
    message: String,
    phase: String,
    done: usize,
    total: usize,
    succeeded: usize,
    skipped: usize,
    failed: usize,
    active_profile: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<BatchSummary>,
}

struct BatchGuard;
impl Drop for BatchGuard {
    fn drop(&mut self) {
        BATCH_ACTIVE.store(false, Ordering::SeqCst);
        BATCH_CANCEL.store(false, Ordering::SeqCst);
    }
}

pub(super) fn check_cancelled() -> Result<(), AutomationError> {
    if BATCH_CANCEL.load(Ordering::SeqCst) {
        Err(AutomationError::Cancelled)
    } else {
        Ok(())
    }
}

pub(crate) fn cancel() -> bool {
    if BATCH_ACTIVE.load(Ordering::SeqCst) {
        BATCH_CANCEL.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

fn emit(
    app: &AppHandle,
    level: &str,
    message: impl Into<String>,
    phase: &str,
    done: usize,
    total: usize,
    succeeded: usize,
    skipped: usize,
    failed_count: usize,
    active_profile: &str,
    summary: Option<BatchSummary>,
) {
    let _ = app.emit(
        "batch-progress",
        BatchProgressEvent {
            level: level.to_string(),
            message: message.into(),
            phase: phase.to_string(),
            done,
            total,
            succeeded,
            skipped,
            failed: failed_count,
            active_profile: active_profile.to_string(),
            summary,
        },
    );
}

pub(crate) fn ordered_flow_profiles(app: &AppHandle, start_profile_id: &str) -> Result<Vec<(String, String)>, String> {
    let excluded = load_settings(app)
        .map(|s| s.excluded_profile_ids)
        .unwrap_or_default();
    let data = crate::account_store::load_accounts(app.clone())?
        .ok_or_else(|| "No Google Flow accounts found.".to_string())?;
    let rows = data
        .as_array()
        .or_else(|| data["flow"].as_array())
        .ok_or_else(|| "Stored accounts must be a JSON array.".to_string())?;
    let mut entries: Vec<(String, String, f64, usize)> = Vec::new();
    for (idx, item) in rows.iter().enumerate() {
        let svc = item
            .get("service")
            .and_then(|v| v.as_str())
            .unwrap_or("flow");
        if !svc.eq_ignore_ascii_case("flow") {
            continue;
        }
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty() || excluded.iter().any(|e| e == id) {
            continue;
        }
        if entries.iter().any(|(existing, _, _, _)| existing == id) {
            continue;
        }
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_string();
        let sort_order = item
            .get("sortOrder")
            .and_then(|v| v.as_f64())
            .unwrap_or(f64::INFINITY);
        entries.push((id.to_string(), name, sort_order, idx));
    }
    entries.sort_by(|a, b| a.2.total_cmp(&b.2).then_with(|| a.3.cmp(&b.3)));
    let mut profiles: Vec<(String, String)> = entries
        .into_iter()
        .map(|(id, name, _, _)| (id, name))
        .collect();
    if profiles.is_empty() {
        return Err("No active (non-excluded) Google Flow profiles are available.".into());
    }
    if let Some(pos) = profiles.iter().position(|(id, _)| id == start_profile_id) {
        let chosen = profiles.remove(pos);
        profiles.insert(0, chosen);
    }
    Ok(profiles)
}

fn download_remote_image(
    client: &reqwest::blocking::Client,
    url: &str,
    temp_dir: &Path,
    stem: &str,
) -> Result<PathBuf, String> {
    let resp = client
        .get(url)
        .timeout(Duration::from_secs(45))
        .send()
        .map_err(|err| format!("failed to download image URL: {err}"))?;
    if !resp.status().is_success() {
        return Err(format!("image URL returned HTTP {}", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let bytes = resp
        .bytes()
        .map_err(|err| format!("failed to read image body: {err}"))?;
    if bytes.len() < 64 {
        return Err("downloaded image is empty or too small".into());
    }
    let part = temp_dir.join(format!("{stem}.tmp"));
    fs::write(&part, &bytes).map_err(|err| format!("failed to write temp image: {err}"))?;
    let detected = detect_image_ext(&part);
    if detected.is_none() && !content_type.starts_with("image/") {
        let _ = fs::remove_file(&part);
        return Err(format!(
            "invalid image URL (expected image, got {})",
            if content_type.is_empty() { "non-image content" } else { content_type.as_str() }
        ));
    }
    let ext = detected.unwrap_or("jpg");
    let final_path = temp_dir.join(format!("{stem}.{ext}"));
    if final_path.exists() {
        let _ = fs::remove_file(&final_path);
    }
    fs::rename(&part, &final_path).map_err(|err| format!("failed to finalize temp image: {err}"))?;
    Ok(final_path)
}

fn configure_flow_stage(
    browser: &Browser,
    is_image: bool,
    aspect_ratio: &str,
    model: &str,
    quality: &str,
    duration: Option<u32>,
) -> Result<(), AutomationError> {
    let _ = clear_blocking_modal(browser, false, check_cancelled, |_| {})?;
    step(browser, "focus", Value::Null)?;
    step(browser, "settings", Value::Null)?;
    pause(Pace::ActionSettle, check_cancelled)?;
    step(browser, "mode", json!(if is_image { "image" } else { "videocam" }))?;
    pause(Pace::ActionSettle, check_cancelled)?;
    if !is_image {
        step(browser, "mode", json!("chrome_extension"))?;
        pause(Pace::ActionSettle, check_cancelled)?;
    }
    let ratio_token = match aspect_ratio {
        "16:9" => "crop_16_9",
        "9:16" => "crop_9_16",
        other => other,
    };
    step(browser, "mode", json!(ratio_token))?;
    pause(Pace::ActionSettle, check_cancelled)?;
    if !model.trim().is_empty() {
        step(browser, "modelMenu", json!(model))?;
        pause(Pace::MenuOpen, check_cancelled)?;
        step(browser, "model", json!(model))?;
        pause(Pace::ActionSettle, check_cancelled)?;
    }
    step(browser, "outputCount", json!(1))?;
    pause(Pace::ActionSettle, check_cancelled)?;
    if !is_image {
        step(browser, "videoResolution", json!(quality))?;
        pause(Pace::ActionSettle, check_cancelled)?;
        if let Some((secs, _)) = clamp_bulk_duration(duration, model) {
            let has_dur = browser
                .eval(&script("hasDurationControl", Value::Null))
                .unwrap_or(Value::Bool(false))
                .as_bool()
                .unwrap_or(false);
            if has_dur {
                set_duration(browser, secs, model, quality, check_cancelled)?;
                pause(Pace::ActionSettle, check_cancelled)?;
            }
        }
    }
    step(browser, "closeSettings", Value::Null)?;
    pause(Pace::ActionSettle, check_cancelled)?;
    Ok(())
}

fn submit_and_wait_stage(
    browser: &Browser,
    is_image: bool,
    prompt: &str,
    refs: &[(PathBuf, String)],
    canvas_only_stems: &[String],
) -> Result<(String, String), AutomationError> {
    if !refs.is_empty() {
        ensure_reference_images_on_canvas(browser, refs)?;
    }
    let mut all_refs: Vec<(PathBuf, String)> = refs.to_vec();
    for stem in canvas_only_stems {
        if !all_refs.iter().any(|(_, s)| s.eq_ignore_ascii_case(stem)) {
            all_refs.push((PathBuf::new(), stem.clone()));
        }
    }
    compose_prompt_and_refs(browser, prompt, &all_refs)?;

    let ref_names = collect_reference_names(&all_refs);
    let before_action = if is_image { "beforeImageSubmit" } else { "beforeSubmit" };
    let snapshot = browser.eval(&script(before_action, json!({ "referenceNames": ref_names })))?;
    let previous = snapshot["previous"]
        .as_array()
        .cloned()
        .unwrap_or_default();

    let submit = wait_stage(browser, "submitTarget", Value::Null, 20)?;
    browser.click_at(&submit)?;

    let poll_payload = json!({ "previous": previous, "referenceNames": ref_names });
    let sub_action = if is_image { "imageSubmission" } else { "submission" };
    let res_action = if is_image { "imageResult" } else { "result" };
    let submitted = browser.wait(&script(sub_action, poll_payload.clone()), 60)?;

    let result = if submitted["status"] == "pending" {
        poll_generation(browser, res_action, &poll_payload, if is_image { 240 } else { 600 })?
    } else {
        submitted
    };

    if result["status"] == "error" {
        let reason = result["reason"].as_str().unwrap_or("Generation failed");
        if is_credit_error(reason) {
            return Err(AutomationError::InsufficientCredits {
                remaining: 0,
                required: 1,
            });
        }
        return Err(failed(format!("Google Flow error: {reason}")));
    }
    if result["status"] != "complete" {
        return Err(failed("Flow generation did not complete cleanly"));
    }

    let media_url = result["url"].as_str().unwrap_or("").to_string();
    let media_id = result["mediaId"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| failed("Flow result missing media ID"))?;

    Ok((media_id, media_url))
}

fn save_batch_output(
    browser: &Browser,
    media_id: &str,
    url: &str,
    is_image: bool,
    quality: &str,
    output_dir: &Path,
    custom_stem: Option<&str>,
    label: &str,
) -> Result<PathBuf, AutomationError> {
    fs::create_dir_all(output_dir).map_err(failed)?;
    let part_target = output_dir.join(format!(".flowpilot_dl_{}.part", uuid::Uuid::new_v4()));
    let _ = fs::remove_file(&part_target);

    let suggested_name = download_flow_media(
        browser,
        media_id,
        url,
        is_image,
        quality,
        &part_target,
        label,
        check_cancelled,
        |_| {},
    )?;

    let stem = custom_stem
        .map(sanitize_filename_stem)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            suggested_name
                .as_deref()
                .and_then(|n| Path::new(n).file_stem().and_then(|s| s.to_str()))
                .map(sanitize_filename_stem)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| sanitize_media_id_stem(media_id));

    let ext = if is_image {
        detect_image_ext(&part_target).unwrap_or("jpg")
    } else {
        "mp4"
    };
    let final_path = unique_output_path(output_dir, &stem, ext);
    if let Err(err) = fs::rename(&part_target, &final_path) {
        let _ = fs::remove_file(&part_target);
        return Err(failed(err));
    }
    Ok(final_path)
}

fn ensure_profile_credits(
    browser: &Browser,
    cache: &mut Option<u64>,
    required: u64,
) -> Result<(), AutomationError> {
    if required == 0 {
        return Ok(());
    }
    let remaining = match *cache {
        Some(c) => c,
        None => match read_credits(browser, check_cancelled) {
            Ok(c) => {
                *cache = Some(c);
                c
            }
            Err(AutomationError::Cancelled) => return Err(AutomationError::Cancelled),
            Err(_) => return Ok(()),
        },
    };
    if remaining < required {
        return Err(AutomationError::InsufficientCredits { remaining, required });
    }
    Ok(())
}

fn format_auto_err(err: &AutomationError) -> String {
    match err {
        AutomationError::InvalidInput(msg) => (*msg).to_string(),
        AutomationError::LoginRequired => "Google Flow login required on active profile".into(),
        AutomationError::Cancelled => "Cancelled by user".into(),
        AutomationError::InsufficientCredits { .. } => "Insufficient credits".into(),
        AutomationError::ProfilesExhausted => "All active Flow profiles ran out of credits".into(),
        AutomationError::DependencyMissing(m) => (*m).to_string(),
        AutomationError::SubmissionUnconfirmed => "Timed out waiting for Flow result".into(),
        AutomationError::Failed(m) => m.clone(),
    }
}

pub(crate) fn run(app: AppHandle, input: BatchRunInput) -> Result<BatchSummary, String> {
    if BATCH_ACTIVE.swap(true, Ordering::SeqCst) {
        return Err("A Flow Generation batch job is already running.".into());
    }
    let _guard = BatchGuard;
    BATCH_CANCEL.store(false, Ordering::SeqCst);

    let is_image_output = input.output_type.eq_ignore_ascii_case("image");
    let use_step1_image = !is_image_output
        && input.image_prompt_enabled
        && !input.image_prompt.trim().is_empty();

    if is_image_output && input.image_prompt.trim().is_empty() {
        return Err("Image Prompt is required when Output is Image.".into());
    }
    if !is_image_output && input.video_prompt.trim().is_empty() {
        return Err("Video Prompt is required when Output is Video.".into());
    }
    if input.output_dir.trim().is_empty() {
        return Err("Choose an Output folder first.".into());
    }
    validate_global_assets(&input.global_assets)?;

    let profiles = ordered_flow_profiles(&app, input.start_profile_id.trim())?;
    let final_output_dir = resolve_output_subfolder(Path::new(input.output_dir.trim()), is_image_output);
    fs::create_dir_all(&final_output_dir)
        .map_err(|err| format!("Failed to create output folder '{}': {err}", final_output_dir.display()))?;

    // Load spreadsheet rows or single empty row when running without Excel
    let rows_with_line: Vec<(usize, HashMap<String, String>)> =
        if let Some(sheet_path) = input
            .spreadsheet_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let loaded = load_spreadsheet(Path::new(sheet_path), input.sheet_name.as_deref())?;
            if loaded.rows.is_empty() {
                return Err("Spreadsheet has no data rows.".into());
            }
            let from = input.from_row.unwrap_or(1).max(1);
            let to = input.to_row.unwrap_or(loaded.rows.len()).min(loaded.rows.len());
            if from > to {
                return Err(format!("Invalid row range: {from}..{to}."));
            }
            loaded
                .rows
                .into_iter()
                .enumerate()
                .filter_map(|(idx, row)| {
                    let line = idx + 1;
                    if line >= from && line <= to {
                        Some((line, row))
                    } else {
                        None
                    }
                })
                .collect()
        } else if !input.rows.is_empty() {
            input
                .rows
                .iter()
                .cloned()
                .enumerate()
                .map(|(idx, row)| (idx + 1, row))
                .collect()
        } else {
            vec![(1, HashMap::new())]
        };

    let total = rows_with_line.len();
    let mut done = 0usize;
    let mut succeeded = 0usize;
    let mut skipped = 0usize;
    let mut failed_lines: Vec<BatchFailedLine> = Vec::new();

    let job_temp_dir = std::env::temp_dir().join(format!("flowpilot-batch-{}", uuid::Uuid::new_v4()));
    let _ = fs::create_dir_all(&job_temp_dir);

    let http_client = reqwest::blocking::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .build()
        .map_err(|err| format!("HTTP client error: {err}"))?;

    let image_model = if input.image_model.trim().is_empty() {
        "Nano Banana 3".to_string()
    } else {
        input.image_model.trim().to_string()
    };
    let video_model = if input.video_model.trim().is_empty() {
        "Veo 3.1 - Lite".to_string()
    } else {
        input.video_model.trim().to_string()
    };
    let aspect_ratio = if input.aspect_ratio.trim().is_empty() {
        "9:16".to_string()
    } else {
        input.aspect_ratio.trim().to_string()
    };
    let quality = if input.quality.trim().is_empty() {
        "720p".to_string()
    } else {
        input.quality.trim().to_string()
    };

    let mut profile_idx = 0usize;
    let mut active_browser: Option<Browser> = None;
    let mut active_project_gens = 0usize;
    let mut active_profile_credits: Option<u64> = None;
    let mut was_cancelled = false;

    let open_profile = |idx: usize,
                        browser_slot: &mut Option<Browser>,
                        gens_slot: &mut usize,
                        credits_slot: &mut Option<u64>|
     -> Result<(String, String), AutomationError> {
        let (pid, pname) = profiles[idx].clone();
        *browser_slot = None;
        *credits_slot = None;
        let (br, _url) = open_flow_project(&app, &pid, None)?;
        *browser_slot = Some(br);
        *gens_slot = 0;
        Ok((pid, pname))
    };

    let mut active_profile_name = profiles[0].1.clone();
    emit(
        &app,
        "info",
        format!(
            "Starting Flow Generation ({} {}) -> {}",
            total,
            if total == 1 { "item" } else { "items" },
            final_output_dir.display()
        ),
        "setup",
        0,
        total,
        0,
        0,
        0,
        &active_profile_name,
        None,
    );

    for (line, row) in rows_with_line {
        if BATCH_CANCEL.load(Ordering::SeqCst) {
            was_cancelled = true;
            break;
        }

        // Check skip_existing when a deterministic filename pattern is set
        let resolved_stem = resolve_filename_stem(&input.filename_pattern, &row);
        if input.skip_existing {
            if let Some(stem) = resolved_stem.as_deref() {
                if let Some(existing) = find_existing_output(&final_output_dir, stem, is_image_output) {
                    done += 1;
                    skipped += 1;
                    emit(
                        &app,
                        "info",
                        format!(
                            "Line {line}: skipped (already exists: {})",
                            existing.file_name().and_then(|s| s.to_str()).unwrap_or(stem)
                        ),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                    continue;
                }
            }
        }

        // Resolve prompts & validate image URLs locally before opening/spending Flow time
        let stage1_plan = if is_image_output || use_step1_image {
            match resolve_prompt_stage(
                &input.image_prompt,
                line,
                &row,
                &input.global_assets,
                true,
                use_step1_image,
                None,
            ) {
                Ok(mut plan) => {
                    if input.per_row_assets {
                        retain_row_assets(&mut plan.refs, &row, &input.global_assets);
                    }
                    Some(plan)
                }
                Err(reason) => {
                    done += 1;
                    failed_lines.push(BatchFailedLine {
                        line,
                        reason: reason.clone(),
                    });
                    emit(
                        &app,
                        "error",
                        format!("Skipping Line {line}: {reason}"),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                    continue;
                }
            }
        } else {
            None
        };

        let gen_stem_name = format!("r{line}_gen_image");
        let stage2_plan = if !is_image_output {
            match resolve_prompt_stage(
                &input.video_prompt,
                line,
                &row,
                &input.global_assets,
                false,
                use_step1_image,
                if use_step1_image { Some(gen_stem_name.as_str()) } else { None },
            ) {
                Ok(plan) => Some(plan),
                Err(reason) => {
                    done += 1;
                    failed_lines.push(BatchFailedLine {
                        line,
                        reason: reason.clone(),
                    });
                    emit(
                        &app,
                        "error",
                        format!("Skipping Line {line}: {reason}"),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                    continue;
                }
            }
        } else {
            None
        };

        // Materialize remote image URLs into temp files for this row
        let materialize_refs = |refs: &[BatchRefSource]| -> Result<Vec<(PathBuf, String)>, String> {
            let mut out = Vec::new();
            for r in refs {
                match r {
                    BatchRefSource::LocalFile { path, canvas_stem } => {
                        out.push((path.clone(), canvas_stem.clone()));
                    }
                    BatchRefSource::RemoteUrl { url, canvas_stem } => {
                        let local = download_remote_image(&http_client, url, &job_temp_dir, canvas_stem)?;
                        out.push((local, canvas_stem.clone()));
                    }
                    BatchRefSource::GeneratedImage { .. } => {}
                }
            }
            Ok(out)
        };

        let stage1_refs = match stage1_plan.as_ref().map(|p| materialize_refs(&p.refs)).transpose() {
            Ok(v) => v.unwrap_or_default(),
            Err(reason) => {
                done += 1;
                failed_lines.push(BatchFailedLine {
                    line,
                    reason: reason.clone(),
                });
                emit(
                    &app,
                    "error",
                    format!("Skipping Line {line}: {reason}"),
                    "running",
                    done,
                    total,
                    succeeded,
                    skipped,
                    failed_lines.len(),
                    &active_profile_name,
                    None,
                );
                continue;
            }
        };

        let mut stage2_refs = match stage2_plan.as_ref().map(|p| materialize_refs(&p.refs)).transpose() {
            Ok(v) => v.unwrap_or_default(),
            Err(reason) => {
                done += 1;
                failed_lines.push(BatchFailedLine {
                    line,
                    reason: reason.clone(),
                });
                emit(
                    &app,
                    "error",
                    format!("Skipping Line {line}: {reason}"),
                    "running",
                    done,
                    total,
                    succeeded,
                    skipped,
                    failed_lines.len(),
                    &active_profile_name,
                    None,
                );
                continue;
            }
        };

        // Execute row with automatic profile credit failover
        let mut row_done = false;
        let mut temp_handoff_img: Option<PathBuf> = None;
        let mut step1_completed_on_canvas = false;
        let mut step1_media: Option<(String, String)> = None;

        while !row_done {
            if BATCH_CANCEL.load(Ordering::SeqCst) {
                was_cancelled = true;
                break;
            }
            if active_browser.is_none() || active_project_gens >= MAX_GENERATIONS_PER_PROJECT {
                match open_profile(
                    profile_idx,
                    &mut active_browser,
                    &mut active_project_gens,
                    &mut active_profile_credits,
                ) {
                    Ok((_pid, pname)) => {
                        active_profile_name = pname;
                    }
                    Err(AutomationError::Cancelled) => {
                        was_cancelled = true;
                        break;
                    }
                    Err(err) => {
                        if profile_idx + 1 < profiles.len() {
                            profile_idx += 1;
                            continue;
                        }
                        let reason = format_auto_err(&err);
                        failed_lines.push(BatchFailedLine {
                            line,
                            reason: reason.clone(),
                        });
                        emit(
                            &app,
                            "error",
                            format!("Skipping Line {line}: {reason}"),
                            "running",
                            done + 1,
                            total,
                            succeeded,
                            skipped,
                            failed_lines.len(),
                            &active_profile_name,
                            None,
                        );
                        break;
                    }
                }
            }

            let browser = active_browser.as_ref().unwrap();
            let attempt: Result<PathBuf, AutomationError> = (|| {
                let line_label = format!("Line {line}");

                // Step 1: Image generation (either final Image mode or disposable @{{gen_image}})
                if let Some(plan1) = stage1_plan.as_ref() {
                    if !step1_completed_on_canvas && temp_handoff_img.is_none() {
                        ensure_profile_credits(browser, &mut active_profile_credits, 1)?;
                        emit(
                            &app,
                            "info",
                            format!("Line {line}/{total}: generating image ({image_model})..."),
                            "running",
                            done,
                            total,
                            succeeded,
                            skipped,
                            failed_lines.len(),
                            &active_profile_name,
                            None,
                        );
                        configure_flow_stage(browser, true, &aspect_ratio, &image_model, &quality, None)?;
                        let (mid, murl) = submit_and_wait_stage(browser, true, &plan1.prompt, &stage1_refs, &[])?;
                        active_project_gens += 1;
                        if let Some(c) = active_profile_credits.as_mut() {
                            *c = c.saturating_sub(1);
                        }

                        if is_image_output {
                            let saved = save_batch_output(
                                browser,
                                &mid,
                                &murl,
                                true,
                                &quality,
                                &final_output_dir,
                                resolved_stem.as_deref(),
                                &line_label,
                            )?;
                            return Ok(saved);
                        }

                        // Disposable Step 1 image: rename on canvas via 3-step Flow context menu
                        let clean_gen = normalize_asset_stem(&gen_stem_name);
                        rename_canvas_image(browser, &mid, &clean_gen, &line_label, check_cancelled, |_| {})?;
                        step1_completed_on_canvas = true;
                        step1_media = Some((mid, murl));
                    }
                }

                // Step 2: Video generation
                let plan2 = stage2_plan
                    .as_ref()
                    .ok_or(AutomationError::InvalidInput("Missing video prompt"))?;
                let video_cost = estimate_bulk_video_credits(&video_model, &quality, input.duration);
                ensure_profile_credits(browser, &mut active_profile_credits, video_cost)?;
                emit(
                    &app,
                    "info",
                    format!("Line {line}/{total}: generating video ({video_model})..."),
                    "running",
                    done,
                    total,
                    succeeded,
                    skipped,
                    failed_lines.len(),
                    &active_profile_name,
                    None,
                );
                configure_flow_stage(browser, false, &aspect_ratio, &video_model, &quality, input.duration)?;
                let canvas_stems = if step1_completed_on_canvas && temp_handoff_img.is_none() {
                    vec![normalize_asset_stem(&gen_stem_name)]
                } else {
                    Vec::new()
                };
                let (vid_id, vid_url) =
                    submit_and_wait_stage(browser, false, &plan2.prompt, &stage2_refs, &canvas_stems)?;
                active_project_gens += 1;
                if let Some(c) = active_profile_credits.as_mut() {
                    *c = c.saturating_sub(video_cost);
                }

                let saved = save_batch_output(
                    browser,
                    &vid_id,
                    &vid_url,
                    false,
                    &quality,
                    &final_output_dir,
                    resolved_stem.as_deref(),
                    &line_label,
                )?;
                Ok(saved)
            })();

            match attempt {
                Ok(saved_path) => {
                    done += 1;
                    succeeded += 1;
                    row_done = true;
                    let _ = app.emit("batch-output", saved_path.to_string_lossy().into_owned());
                    emit(
                        &app,
                        "info",
                        format!(
                            "Line {line}/{total}: saved {}",
                            saved_path.file_name().and_then(|s| s.to_str()).unwrap_or("output")
                        ),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                }
                Err(AutomationError::Cancelled) => {
                    was_cancelled = true;
                    break;
                }
                Err(AutomationError::InsufficientCredits { .. }) => {
                    if profile_idx + 1 < profiles.len() {
                        // If Step 1 already generated an image on Profile A, hand it off via temp file before switching
                        if step1_completed_on_canvas && temp_handoff_img.is_none() {
                            if let Some((mid, murl)) = step1_media.as_ref() {
                                let tmp_target = job_temp_dir.join(format!("{gen_stem_name}.jpg"));
                                if let Ok(saved_tmp) =
                                    download_direct(browser, mid, murl, true, &quality, &tmp_target)
                                {
                                    stage2_refs.push((saved_tmp.clone(), normalize_asset_stem(&gen_stem_name)));
                                    temp_handoff_img = Some(saved_tmp);
                                    step1_completed_on_canvas = false;
                                }
                            }
                        }
                        profile_idx += 1;
                        active_browser = None;
                        emit(
                            &app,
                            "warn",
                            format!(
                                "Line {line}: insufficient credits on {active_profile_name}, switching to {}...",
                                profiles[profile_idx].1
                            ),
                            "running",
                            done,
                            total,
                            succeeded,
                            skipped,
                            failed_lines.len(),
                            &profiles[profile_idx].1,
                            None,
                        );
                        continue;
                    }
                    done += 1;
                    let reason = "all active profiles ran out of credits".to_string();
                    failed_lines.push(BatchFailedLine {
                        line,
                        reason: reason.clone(),
                    });
                    emit(
                        &app,
                        "error",
                        format!("Skipping Line {line}: {reason}"),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                    row_done = true;
                }
                Err(err) => {
                    done += 1;
                    let reason = format_auto_err(&err);
                    failed_lines.push(BatchFailedLine {
                        line,
                        reason: reason.clone(),
                    });
                    emit(
                        &app,
                        "error",
                        format!("Skipping Line {line}: {reason}"),
                        "running",
                        done,
                        total,
                        succeeded,
                        skipped,
                        failed_lines.len(),
                        &active_profile_name,
                        None,
                    );
                    row_done = true;
                }
            }
        }

        // Clean up any temporary handoff image from Step 1 immediately
        if let Some(tmp) = temp_handoff_img {
            let _ = fs::remove_file(tmp);
        }
        if was_cancelled {
            break;
        }
    }

    drop(active_browser);
    let _ = fs::remove_dir_all(&job_temp_dir);

    let summary = BatchSummary {
        total,
        succeeded,
        skipped,
        failed: failed_lines.len(),
        output_dir: final_output_dir.to_string_lossy().into_owned(),
        failed_lines,
    };

    if was_cancelled {
        emit(
            &app,
            "warn",
            format!(
                "Batch stopped by user ({}/{} succeeded · {} skipped · {} failed).",
                summary.succeeded, summary.total, summary.skipped, summary.failed
            ),
            "cancelled",
            done,
            total,
            summary.succeeded,
            summary.skipped,
            summary.failed,
            &active_profile_name,
            Some(summary.clone()),
        );
    } else {
        emit(
            &app,
            if summary.failed == 0 { "info" } else { "warn" },
            format!(
                "Done: {}/{} succeeded · {} skipped · {} failed",
                summary.succeeded, summary.total, summary.skipped, summary.failed
            ),
            "done",
            done,
            total,
            summary.succeeded,
            summary.skipped,
            summary.failed,
            &active_profile_name,
            Some(summary.clone()),
        );
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str) -> BatchGlobalAsset {
        BatchGlobalAsset {
            name: name.into(),
            path: format!(r"D:\ref\{name}.png"),
            attach_image: true,
            attach_video: true,
        }
    }

    #[test]
    fn rows_keep_only_their_own_global_assets() {
        let assets = vec![asset("baju_merah"), asset("tas_kulit"), asset("sepatu")];
        let mut refs: Vec<BatchRefSource> = assets
            .iter()
            .map(|a| BatchRefSource::LocalFile {
                path: PathBuf::from(&a.path),
                canvas_stem: a.name.clone(),
            })
            .collect();
        refs.push(BatchRefSource::RemoteUrl {
            url: "https://example.com/x.png".into(),
            canvas_stem: "r1_photo".into(),
        });
        let mut row = HashMap::new();
        row.insert(ROW_ASSETS_COLUMN.to_string(), "baju_merah\nsepatu".to_string());
        retain_row_assets(&mut refs, &row, &assets);
        let stems: Vec<&str> = refs.iter().map(|r| r.canvas_stem()).collect();
        assert_eq!(stems, vec!["baju_merah", "sepatu", "r1_photo"]);

        let mut none = vec![BatchRefSource::LocalFile {
            path: PathBuf::from(r"D:\ref\tas_kulit.png"),
            canvas_stem: "tas_kulit".into(),
        }];
        retain_row_assets(&mut none, &HashMap::new(), &assets);
        assert!(none.is_empty());
    }
}
