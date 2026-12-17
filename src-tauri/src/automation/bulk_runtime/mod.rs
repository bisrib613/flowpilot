#![cfg(windows)]

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use uuid::Uuid;

use super::{
    browser::{failed, Browser},
    bulk_project::{
        load_project_file, merged_video_filename, required_assets_for_videos,
        resolve_episode_temp_videos_dir, resolve_project_output_dir,
        resolve_project_temp_image_dir, resolve_project_temp_videos_dir, scene_clip_filename,
        NormalizedAsset, NormalizedBulkProject, NormalizedEpisode, NormalizedVideo,
    },
    flow_session::{
        canonical_asb_id, is_terminal_generation_result, open_and_prepare_flow_project, read_credits,
        script, stream_blob_chunks, validate_video_file, wait_stage,
    },
    pacing::{jitter_ms, pause, sleep_ms_cancellable, Pace},
    AutomationError,
};

mod asset_pipeline;
mod clip_pipeline;
mod ffmpeg_merge;

use asset_pipeline::{
    detect_image_extension, distinguishing_tokens, find_local_asset_file, AssetSubmitOutcome,
    QueuedAsset, MAX_CONCURRENT_ASSETS,
};
use clip_pipeline::{
    episode_final_mp4_path, find_existing_episode_clip, is_episode_complete_on_disk,
    video_receipt_filename,
};
pub(crate) use ffmpeg_merge::merge_clips_ffmpeg;
#[cfg(test)]
use clip_pipeline::find_existing_scene_clip;
#[cfg(test)]
use ffmpeg_merge::{probe_clip, run_ffmpeg};

static RUNNING: Mutex<()> = Mutex::new(());
static ACTIVE_JOB_ID: Mutex<Option<String>> = Mutex::new(None);
static PROFILES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static STOP_AFTER_EPISODE: Mutex<Option<usize>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);
/// MCP job IDs whose cancellation arrived before their run started.
static PENDING_CANCEL: Mutex<Vec<String>> = Mutex::new(Vec::new());

const FLOW: &[&str] = &["flow.google.com"];
const FLOW_WINDOW_TITLE: &str = "FlowPilot - Bulk Video Automation";

struct ProfileLease;
impl Drop for ProfileLease {
    fn drop(&mut self) {
        if let Ok(mut ids) = PROFILES.lock() {
            ids.clear();
        }
    }
}

struct ActiveJobGuard;
impl Drop for ActiveJobGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_JOB_ID.lock() {
            *active = None;
        }
    }
}

pub(crate) fn set_stop_after_episode(episode: Option<usize>) -> Result<Option<usize>, String> {
    let normalized = episode.filter(|&ep| ep > 0);
    let mut guard = STOP_AFTER_EPISODE
        .lock()
        .map_err(|_| "Bulk stop-after-episode lock unavailable.".to_string())?;
    *guard = normalized;
    Ok(*guard)
}

pub(crate) fn get_stop_after_episode() -> Option<usize> {
    STOP_AFTER_EPISODE.lock().ok().and_then(|g| *g)
}

pub(crate) fn cancel_for(service: Option<&str>, account: Option<&str>) {
    if service.is_some_and(|s| s != "flow") {
        return;
    }
    if PROFILES
        .lock()
        .is_ok_and(|ids| !ids.is_empty() && account.map_or(true, |id| ids.iter().any(|i| i == id)))
    {
        cancel();
    }
}

pub(crate) fn cancel() {
    CANCEL.store(true, Ordering::Release);
}

/// Cancels one MCP job: stops the run only if `job_id` is the active run,
/// otherwise remembers the request so the run is cancelled as soon as it starts.
/// Never touches an unrelated (e.g. desktop-launched) run.
pub(crate) fn cancel_job(job_id: &str) {
    let Ok(active) = ACTIVE_JOB_ID.lock() else {
        return;
    };
    if active.as_deref() == Some(job_id) {
        cancel();
    } else if let Ok(mut pending) = PENDING_CANCEL.lock() {
        if !pending.iter().any(|id| id == job_id) {
            pending.push(job_id.to_string());
        }
    }
}

/// Forgets a pending cancellation for a job that will never start.
pub(crate) fn clear_pending_cancel(job_id: &str) {
    if let Ok(mut pending) = PENDING_CANCEL.lock() {
        pending.retain(|id| id != job_id);
    }
}

pub(crate) fn check_cancelled() -> Result<(), AutomationError> {
    if CANCEL.load(Ordering::Acquire) {
        Err(AutomationError::Cancelled)
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkVideoInput {
    pub(crate) json_path: PathBuf,
    pub(crate) output_dir: PathBuf,
    pub(crate) profile_id: String,
    pub(crate) profile_order: Vec<String>,
    pub(crate) model: String,
    pub(crate) aspect_ratio: String,
    pub(crate) quality: String,
    pub(crate) output_mode: String,
    #[serde(default)]
    pub(crate) start_episode: Option<usize>,
    #[serde(default)]
    pub(crate) end_episode: Option<usize>,
    #[serde(default)]
    pub(crate) selected_clips: Vec<String>,
    #[serde(default)]
    pub(crate) force_regenerate: bool,
    #[serde(default)]
    pub(crate) excluded_profile_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UnfinishedBulkJob {
    pub(crate) job_id: String,
    pub(crate) project_name: String,
    pub(crate) project_dir: String,
    pub(crate) json_path: String,
    pub(crate) model: String,
    pub(crate) aspect_ratio: String,
    pub(crate) quality: String,
    pub(crate) assets_done: usize,
    pub(crate) assets_total: usize,
    pub(crate) videos_done: usize,
    pub(crate) videos_total: usize,
    pub(crate) current_episode: Option<usize>,
    pub(crate) status_note: String,
    pub(crate) updated_at_ms: u64,
}

#[derive(Clone, Copy)]
enum LogLevel {
    Info,
    Ok,
    Warn,
    Error,
}

impl LogLevel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Ok => "ok",
            Self::Warn => "warn",
            Self::Error => "error",
        }
    }
}

type BulkProgressCallback = Arc<dyn Fn(&str, usize, usize, usize, usize, &str) + Send + Sync>;
type BulkOutputCallback = Arc<dyn Fn(&str) + Send + Sync>;

fn load_flow_profile_names(app: &AppHandle) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Ok(Some(Value::Array(rows))) = crate::account_store::load_accounts(app.clone()) {
        for row in rows {
            if let (Some(id), Some(name)) = (row["id"].as_str(), row["name"].as_str()) {
                let clean = name.trim();
                if !id.is_empty() && !clean.is_empty() {
                    map.insert(id.to_string(), clean.to_string());
                }
            }
        }
    }
    map
}

#[derive(Clone)]
struct ProgressTracker {
    app: AppHandle,
    phase: String,
    assets_done: usize,
    assets_total: usize,
    videos_done: usize,
    videos_total: usize,
    active_profile: String,
    profile_names: HashMap<String, String>,
    on_progress: Option<BulkProgressCallback>,
}

impl ProgressTracker {
    fn format_message(&self, raw: String) -> String {
        let mut msg = raw;
        for (id, name) in &self.profile_names {
            if msg.contains(id.as_str()) {
                msg = msg.replace(id.as_str(), name.as_str());
            }
        }
        msg
    }

    fn emit(&self, level: LogLevel, message: impl Into<String>) {
        let message = self.format_message(message.into());
        crate::activity_log::log("bulk", level.as_str(), &message);
        if let Some(ref callback) = self.on_progress {
            callback(
                &self.phase,
                self.assets_done,
                self.assets_total,
                self.videos_done,
                self.videos_total,
                &message,
            );
        }
        let _ = self.app.emit_to(
            "main",
            "bulk-progress",
            json!({
                "level": level.as_str(),
                "message": message,
                "phase": self.phase,
                "assetsDone": self.assets_done,
                "assetsTotal": self.assets_total,
                "videosDone": self.videos_done,
                "videosTotal": self.videos_total,
                "activeProfile": self.active_profile,
            }),
        );
    }
}

fn read_json_file(path: &Path) -> Option<Value> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn write_json_atomic(path: &Path, value: &Value) -> Result<(), AutomationError> {
    let bytes = serde_json::to_vec_pretty(value).map_err(failed)?;
    crate::atomic_store::write(path, &bytes).map_err(failed)
}


fn parse_selected_clips(raw: &[String]) -> Result<HashSet<(usize, usize)>, String> {
    let mut set = HashSet::new();
    for item in raw {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((ep_raw, scene_raw)) = trimmed.split_once(':') else {
            return Err(format!(
                "Invalid clip selector '{trimmed}'. Expected '<episode>:<scene>', e.g. '3:2'."
            ));
        };
        let ep: usize = ep_raw
            .trim()
            .parse()
            .ok()
            .filter(|&n| n > 0)
            .ok_or_else(|| format!("Invalid episode number in clip selector '{trimmed}'."))?;
        let scene: usize = scene_raw
            .trim()
            .parse()
            .ok()
            .filter(|&n| n > 0)
            .ok_or_else(|| format!("Invalid scene number in clip selector '{trimmed}'."))?;
        set.insert((ep, scene));
    }
    Ok(set)
}

fn select_target_episodes<'a>(
    project: &'a NormalizedBulkProject,
    start_episode: Option<usize>,
    end_episode: Option<usize>,
    selected_clips: &HashSet<(usize, usize)>,
) -> Result<Vec<&'a NormalizedEpisode>, String> {
    if !selected_clips.is_empty() {
        for &(ep_num, scene_num) in selected_clips {
            let exists = project.episodes.iter().any(|ep| {
                ep.episode == ep_num && ep.videos.iter().any(|v| v.scene_number == scene_num)
            });
            if !exists {
                return Err(format!(
                    "Selected clip '{ep_num}:{scene_num}' does not exist in this project."
                ));
            }
        }
        let targeted: Vec<&NormalizedEpisode> = project
            .episodes
            .iter()
            .filter(|ep| {
                ep.videos
                    .iter()
                    .any(|v| selected_clips.contains(&(ep.episode, v.scene_number)))
            })
            .collect();
        return Ok(targeted);
    }

    let start = start_episode.filter(|&n| n > 0);
    let end = end_episode.filter(|&n| n > 0);
    if let (Some(lo), Some(hi)) = (start, end) {
        if lo > hi {
            return Err(format!(
                "Start episode ({lo}) cannot be greater than end episode ({hi})."
            ));
        }
    }
    let targeted: Vec<&NormalizedEpisode> = project
        .episodes
        .iter()
        .filter(|ep| start.map_or(true, |lo| ep.episode >= lo) && end.map_or(true, |hi| ep.episode <= hi))
        .collect();
    if targeted.is_empty() {
        return Err("No episodes matched the selected episode range.".into());
    }
    Ok(targeted)
}

fn filter_active_profiles(
    profile_id: &str,
    profile_order: &[String],
    saved_excluded: &[String],
    input_excluded: &[String],
) -> Result<Vec<String>, String> {
    let mut profiles = Vec::new();
    let mut seen = HashSet::new();
    for candidate in std::iter::once(profile_id).chain(profile_order.iter().map(String::as_str)) {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            profiles.push(trimmed.to_string());
        }
    }
    if profiles.is_empty() {
        return Err("Add a Google Flow profile to start.".into());
    }

    let excluded: HashSet<String> = saved_excluded
        .iter()
        .chain(input_excluded.iter())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if !excluded.is_empty() {
        profiles.retain(|p| !excluded.contains(p));
        if profiles.is_empty() {
            return Err(
                "All Google Flow profiles are excluded. Uncheck at least one excluded profile to start."
                    .into(),
            );
        }
    }
    Ok(profiles)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_mtime_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn count_project_completion_on_disk(
    project_dir: &Path,
    job_dir: &Path,
    project: &NormalizedBulkProject,
) -> (usize, usize) {
    let assets_done = project
        .assets
        .iter()
        .filter(|asset| {
            find_local_asset_file(project_dir, &asset.stem).is_some()
                || read_json_file(&job_dir.join(format!("asset-{:02}.json", asset.index + 1)))
                    .filter(|v| v["status"] == "ready")
                    .and_then(|v| v["localPath"].as_str().map(PathBuf::from))
                    .is_some_and(|p| p.is_file() && detect_image_extension(&p).is_ok())
        })
        .count();

    let mut videos_done = 0usize;
    for ep in &project.episodes {
        for video in &ep.videos {
            let clip_name = scene_clip_filename(video.scene_number, ep.videos.len());
            let receipt_name = video_receipt_filename(ep.episode, video.index, project.is_episodic);
            let done = find_existing_episode_clip(
                project_dir,
                ep.episode,
                project.is_episodic,
                &clip_name,
            )
            .is_some()
                || read_json_file(&job_dir.join(receipt_name))
                    .filter(|v| v["status"] == "downloaded")
                    .and_then(|v| v["downloadPath"].as_str().map(PathBuf::from))
                    .is_some_and(|p| p.is_file() && validate_video_file(&p).is_ok());
            if done {
                videos_done += 1;
            }
        }
    }

    (assets_done, videos_done)
}

fn save_job_meta(
    job_dir: &Path,
    job_id: Uuid,
    project: &NormalizedBulkProject,
    project_dir: &Path,
    input: &BulkVideoInput,
    current_episode: Option<usize>,
    status_note: impl Into<String>,
) {
    let (assets_done, videos_done) = count_project_completion_on_disk(project_dir, job_dir, project);
    let meta = UnfinishedBulkJob {
        job_id: job_id.to_string(),
        project_name: project.project_name.clone(),
        project_dir: project_dir.to_string_lossy().into_owned(),
        json_path: input.json_path.to_string_lossy().into_owned(),
        model: input.model.clone(),
        aspect_ratio: input.aspect_ratio.clone(),
        quality: input.quality.clone(),
        assets_done,
        assets_total: project.assets.len(),
        videos_done,
        videos_total: project.videos.len(),
        current_episode,
        status_note: status_note.into(),
        updated_at_ms: now_ms(),
    };
    if let Ok(bytes) = serde_json::to_vec_pretty(&meta) {
        let _ = crate::atomic_store::write(&job_dir.join("job-meta.json"), &bytes);
    }
}

pub(crate) fn list_unfinished_jobs_in_dir(
    jobs_root: &Path,
    active_job_id: Option<&str>,
) -> Result<Vec<UnfinishedBulkJob>, String> {
    if !jobs_root.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(jobs_root).map_err(|err| err.to_string())?;
    let mut out = Vec::new();

    for entry in entries.flatten() {
        let folder = entry.path();
        if !folder.is_dir() {
            continue;
        }
        let Some(dir_name) = folder.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(uuid) = Uuid::parse_str(dir_name) else {
            continue;
        };
        let job_id_str = uuid.to_string();
        if active_job_id.is_some_and(|active| active.eq_ignore_ascii_case(&job_id_str)) {
            continue;
        }

        let meta_path = folder.join("job-meta.json");
        if let Ok(bytes) = fs::read(&meta_path) {
            if let Ok(meta) = serde_json::from_slice::<UnfinishedBulkJob>(&bytes) {
                out.push(meta);
                continue;
            }
        }

        let input_path = folder.join("input.json");
        let Ok(input_bytes) = fs::read(&input_path) else {
            continue;
        };
        let Ok(input) = serde_json::from_slice::<BulkVideoInput>(&input_bytes) else {
            continue;
        };

        let updated_at_ms = file_mtime_ms(&input_path).max(file_mtime_ms(&folder));
        let (project_name, project_dir, assets_done, assets_total, videos_done, videos_total) =
            if let Ok((proj, _)) = load_project_file(&input.json_path) {
                let pdir = resolve_project_output_dir(&input.output_dir, &proj.project_name);
                let (ad, vd) = count_project_completion_on_disk(&pdir, &folder, &proj);
                (
                    proj.project_name,
                    pdir.to_string_lossy().into_owned(),
                    ad,
                    proj.assets.len(),
                    vd,
                    proj.videos.len(),
                )
            } else {
                let fallback_name = input
                    .json_path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Bulk Video")
                    .to_string();
                let pdir = resolve_project_output_dir(&input.output_dir, &fallback_name);
                (
                    fallback_name,
                    pdir.to_string_lossy().into_owned(),
                    0,
                    0,
                    0,
                    0,
                )
            };

        out.push(UnfinishedBulkJob {
            job_id: job_id_str,
            project_name,
            project_dir,
            json_path: input.json_path.to_string_lossy().into_owned(),
            model: input.model,
            aspect_ratio: input.aspect_ratio,
            quality: input.quality,
            assets_done,
            assets_total,
            videos_done,
            videos_total,
            current_episode: input.start_episode,
            status_note: "Interrupted job".into(),
            updated_at_ms,
        });
    }

    out.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| a.job_id.cmp(&b.job_id))
    });
    Ok(out)
}

pub(crate) fn delete_unfinished_job_in_dir(
    jobs_root: &Path,
    job_id: &str,
    active_job_id: Option<&str>,
) -> Result<bool, String> {
    let uuid = Uuid::parse_str(job_id.trim()).map_err(|_| "Invalid Bulk Video job ID.".to_string())?;
    let canonical = uuid.to_string();
    if active_job_id.is_some_and(|active| active.eq_ignore_ascii_case(&canonical)) {
        return Err("Cannot remove a Bulk Video job while it is running.".into());
    }
    let folder = jobs_root.join(&canonical);
    if !folder.exists() {
        return Ok(false);
    }
    fs::remove_dir_all(&folder).map_err(|err| err.to_string())?;
    Ok(true)
}

pub(crate) fn list_unfinished_jobs(app: &AppHandle) -> Result<Vec<UnfinishedBulkJob>, String> {
    let jobs_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("bulk-jobs");
    let active = ACTIVE_JOB_ID.lock().ok().and_then(|g| g.clone());
    list_unfinished_jobs_in_dir(&jobs_root, active.as_deref())
}

pub(crate) fn delete_unfinished_job(app: &AppHandle, job_id: &str) -> Result<bool, String> {
    let jobs_root = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("bulk-jobs");
    let active = ACTIVE_JOB_ID.lock().ok().and_then(|g| g.clone());
    delete_unfinished_job_in_dir(&jobs_root, job_id, active.as_deref())
}


fn collect_ignored_media_ids(
    job_dir: &Path,
    prefix: &str,
    done_status: &str,
    current_receipt_path: &Path,
    current_receipt: Option<&Value>,
) -> Vec<String> {
    let mut ids = HashSet::new();
    if let Some(prev) = current_receipt.and_then(|v| v["previous"].as_array()) {
        for item in prev {
            if let Some(s) = item.as_str() {
                ids.insert(s.to_string());
            }
        }
    }
    if let Ok(entries) = fs::read_dir(job_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path == current_receipt_path || path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !fname.starts_with(prefix) {
                continue;
            }
            if let Some(val) = read_json_file(&path) {
                if val["status"] != done_status {
                    continue;
                }
                if let Some(mid) = val["mediaId"].as_str() {
                    ids.insert(mid.to_string());
                }
                if let Some(url) = val["url"].as_str() {
                    if let Some(id) = canonical_asb_id(url) {
                        ids.insert(id);
                    }
                }
            }
        }
    }
    ids.into_iter().collect()
}

#[derive(Clone, PartialEq, Eq)]
enum FlowConfigKey {
    Image {
        profile: String,
        project_url: String,
    },
    Video {
        profile: String,
        project_url: String,
        model: String,
        aspect_ratio: String,
        quality: String,
        duration: Option<u32>,
    },
}

struct BulkSession<'a> {
    app: &'a AppHandle,
    job_dir: &'a Path,
    project_dir: &'a Path,
    browser: Option<(String, Browser)>,
    configured_key: Option<FlowConfigKey>,
    profile_credits: Option<(String, u64)>,
    fixed_duration_logged_models: HashSet<String>,
    canvas_assets: HashSet<(String, String, String)>,
    tracker: ProgressTracker,
}

impl<'a> BulkSession<'a> {
    fn new(
        app: &'a AppHandle,
        job_dir: &'a Path,
        project_dir: &'a Path,
        tracker: ProgressTracker,
    ) -> Self {
        Self {
            app,
            job_dir,
            project_dir,
            browser: None,
            configured_key: None,
            profile_credits: None,
            fixed_duration_logged_models: HashSet::new(),
            canvas_assets: HashSet::new(),
            tracker,
        }
    }

    fn close_browser(&mut self) {
        self.browser = None;
        self.configured_key = None;
        self.profile_credits = None;
    }

    /// Reads Flow credits once per browser session and caches the balance locally
    /// to avoid reopening Account or Settings panels on subsequent scenes.
    fn ensure_profile_credits(
        &mut self,
        browser: &Browser,
        profile_id: &str,
    ) -> Result<u64, AutomationError> {
        if let Some((ref cached_profile, remaining)) = self.profile_credits {
            if cached_profile == profile_id {
                return Ok(remaining);
            }
        }
        let remaining = read_credits(browser, check_cancelled)?;
        self.profile_credits = Some((profile_id.to_owned(), remaining));
        self.tracker.emit(
            LogLevel::Info,
            format!("Profile {profile_id} credits: {remaining}"),
        );
        Ok(remaining)
    }

    fn capture_error_screenshot(&self, browser: &Browser) {
        let shot = self.job_dir.join("last-error.png");
        if browser.capture_screenshot(&shot).is_ok() {
            self.tracker.emit(
                LogLevel::Warn,
                format!("Saved error screenshot: {}", shot.display()),
            );
        }
    }

    fn ensure_browser(&mut self, profile_id: &str) -> Result<&Browser, AutomationError> {
        if let Some((ref current_profile, _)) = self.browser {
            if current_profile != profile_id {
                self.close_browser();
            }
        }
        if self.browser.is_none() {
            let project_receipt = self.job_dir.join("active-project.json");
            let browser = open_and_prepare_flow_project(
                self.app,
                profile_id,
                &project_receipt,
                FLOW,
                Some(FLOW_WINDOW_TITLE),
                check_cancelled,
                |m| self.tracker.emit(LogLevel::Info, m),
            )?;
            self.browser = Some((profile_id.to_owned(), browser));
        }

        self.browser
            .as_ref()
            .map(|(_, b)| b)
            .ok_or_else(|| failed("Flow browser unavailable"))
    }

    /// Polls a Flow result action until terminal (`complete`, `error`, `ambiguous`);
    /// returns `Ok(None)` on timeout so callers attach scene-specific context.
    fn poll_generation(
        &self,
        browser: &Browser,
        action: &str,
        payload: &Value,
        progress_kind: Value,
        timeout: Duration,
        label: &str,
        subject: &str,
    ) -> Result<Option<Value>, AutomationError> {
        let started = Instant::now();
        let deadline = started + timeout;
        let mut last_notify = Instant::now();
        let mut consecutive_eval_errors = 0u32;
        while Instant::now() < deadline {
            check_cancelled()?;
            match browser.eval(&script(action, payload.clone())) {
                Ok(val) => {
                    consecutive_eval_errors = 0;
                    if is_terminal_generation_result(&val) {
                        return Ok(Some(val));
                    }
                }
                Err(err) => {
                    consecutive_eval_errors += 1;
                    if matches!(err, AutomationError::LoginRequired | AutomationError::Cancelled)
                        || consecutive_eval_errors >= 8
                    {
                        return Err(err);
                    }
                }
            }
            if last_notify.elapsed() >= Duration::from_secs(6) {
                let secs = started.elapsed().as_secs();
                let pct = browser
                    .eval(&script("generationProgress", progress_kind.clone()))
                    .ok()
                    .and_then(|v| v["percent"].as_u64());
                let detail = match pct {
                    Some(p) => format!("{p}%, {secs}s"),
                    None => format!("{secs}s"),
                };
                self.tracker
                    .emit(LogLevel::Info, format!("[{label}] Rendering {subject}... ({detail})"));
                last_notify = Instant::now();
            }
            sleep_ms_cancellable(jitter_ms(800, 1200), check_cancelled)?;
        }
        Ok(None)
    }

    fn native_ui_download(
        &self,
        browser: &Browser,
        media_id: &str,
        part_target: &Path,
        is_image: bool,
        quality: &str,
        label: &str,
    ) -> Result<(), AutomationError> {
        let rx = browser.begin_download(part_target.to_path_buf())?;
        let _ = browser.eval(&script(
            "prepareBlobFallback",
            json!({ "acceptImage": is_image }),
        ));

        let hover_action = if is_image {
            "imageTileHoverPoint"
        } else {
            "tileHoverPoint"
        };
        let more_action = if is_image {
            "imageTileMoreButton"
        } else {
            "tileMoreButton"
        };

        let ui_trigger = (|| -> Result<(), AutomationError> {
            let hover_pt = wait_stage(browser, hover_action, json!({"mediaId": media_id}), 20)?;
            browser.hover_at(&hover_pt)?;
            pause(Pace::HoverReveal, check_cancelled)?;

            let more_pt = wait_stage(browser, more_action, json!({"mediaId": media_id}), 12)?;
            browser.click_at(&more_pt)?;
            pause(Pace::MenuOpen, check_cancelled)?;

            let dl_pt = wait_stage(browser, "downloadMenuTarget", Value::Null, 12)?;
            if dl_pt["hasSubmenu"].as_bool() == Some(false) {
                browser.click_at(&dl_pt)?;
                return Ok(());
            }

            browser.hover_at(&dl_pt)?;
            let sub_info = browser
                .eval(&script("openDownloadSubmenu", Value::Null))
                .unwrap_or(Value::Null);
            if browser.wait(&script("downloadSubmenuReady", Value::Null), 3).is_err()
                && sub_info["panels"].as_u64().unwrap_or(1) < 2
                && dl_pt["expanded"].as_bool() != Some(true)
            {
                let _ = browser.click_at(&dl_pt);
                pause(Pace::ActionSettle, check_cancelled)?;
                if browser.wait(&script("downloadSubmenuReady", Value::Null), 3).is_err() {
                    let _ = browser.press_key("ArrowRight", "ArrowRight", 39);
                    pause(Pace::ActionSettle, check_cancelled)?;
                }
            }

            let opt_payload = json!({ "quality": if is_image { "image" } else { quality } });
            if let Err(err) = wait_stage(browser, "downloadOriginalOption", opt_payload, 15) {
                let debug = browser
                    .eval(&script("downloadMenuDebug", Value::Null))
                    .unwrap_or(Value::Null);
                return Err(failed(format!("{err:?}; visible menus: {debug}")));
            }
            Ok(())
        })();

        if let Err(err) = ui_trigger {
            browser.clear_download();
            let _ = browser.press_escape();
            return Err(err);
        }

        let started = Instant::now();
        let mut last_notify = Instant::now();
        let max_bytes = if is_image { 32 } else { 128 } * 1024 * 1024;
        let outcome = loop {
            check_cancelled()?;
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(Ok(_)) => break Ok(()),
                Ok(Err(msg)) => break Err(failed(msg)),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    break Err(failed("Native download channel disconnected"));
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if started.elapsed() >= Duration::from_secs(10) {
                        if let Ok(Value::Number(size_num)) =
                            browser.eval(&script("blobFallbackReady", Value::Null))
                        {
                            if let Some(size) = size_num.as_u64().filter(|s| *s > 256 && *s <= max_bytes) {
                                browser.clear_download();
                                stream_blob_chunks(browser, size, part_target, label, check_cancelled, |m| {
                                    self.tracker.emit(LogLevel::Info, m);
                                })?;
                                break Ok(());
                            }
                        }
                    }
                    if last_notify.elapsed() >= Duration::from_secs(5) {
                        let s = started.elapsed().as_secs();
                        self.tracker
                            .emit(LogLevel::Info, format!("{label}: Waiting for Flow download... ({s}s)"));
                        last_notify = Instant::now();
                    }
                    if started.elapsed() >= Duration::from_secs(180) {
                        break Err(failed("Timed out waiting for Flow download"));
                    }
                }
            }
        };

        browser.clear_download();
        let _ = browser.eval(&script("downloadClear", Value::Null));
        let _ = browser.press_escape();
        pause(Pace::TypingPreFocus, check_cancelled)?;
        outcome
    }

}

fn job_folder(app: &AppHandle, id: Uuid) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("bulk-jobs")
        .join(id.to_string()))
}

fn initial_profile_index(job_dir: &Path, profiles: &[String], resume: bool) -> usize {
    if !resume {
        return 0;
    }
    let Some(val) = read_json_file(&job_dir.join("active-project.json")) else {
        return 0;
    };
    let Some(saved_prof) = val["profileId"].as_str() else {
        return 0;
    };
    profiles.iter().position(|p| p == saved_prof).unwrap_or(0)
}

fn write_resumable_input(folder: &Path, base: &BulkVideoInput) {
    let mut cleared = base.clone();
    cleared.start_episode = None;
    cleared.end_episode = None;
    cleared.selected_clips.clear();
    cleared.force_regenerate = false;
    if let Ok(bytes) = serde_json::to_vec(&cleared) {
        let _ = crate::atomic_store::write(&folder.join("input.json"), &bytes);
    }
}

pub(crate) fn run(app: AppHandle, input: BulkVideoInput) -> Result<String, String> {
    execute(app, input, Uuid::new_v4(), false, None, None)
}

#[allow(dead_code)]
pub(crate) fn run_with_tracker<F>(
    app: AppHandle,
    input: BulkVideoInput,
    on_progress: F,
) -> Result<String, String>
where
    F: Fn(&str, usize, usize, usize, usize, &str) + Send + Sync + 'static,
{
    execute(
        app,
        input,
        Uuid::new_v4(),
        false,
        Some(Arc::new(on_progress)),
        None,
    )
}

pub(crate) fn run_with_callbacks<FP, FO>(
    app: AppHandle,
    job_id: Option<Uuid>,
    input: BulkVideoInput,
    on_progress: FP,
    on_output: FO,
) -> Result<String, String>
where
    FP: Fn(&str, usize, usize, usize, usize, &str) + Send + Sync + 'static,
    FO: Fn(&str) + Send + Sync + 'static,
{
    execute(
        app,
        input,
        job_id.unwrap_or_else(Uuid::new_v4),
        false,
        Some(Arc::new(on_progress)),
        Some(Arc::new(on_output)),
    )
}

pub(crate) fn resume(app: AppHandle, id: String) -> Result<String, String> {
    let id = Uuid::parse_str(&id).map_err(|_| "Invalid job ID")?;
    let folder = job_folder(&app, id)?;
    let mut input: BulkVideoInput = serde_json::from_slice(
        &fs::read(folder.join("input.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    if let Ok((project, _)) = load_project_file(&input.json_path) {
        let project_dir = resolve_project_output_dir(&input.output_dir, &project.project_name);
        if let Ok(clip_set) = parse_selected_clips(&input.selected_clips) {
            if let Ok(targeted) =
                select_target_episodes(&project, input.start_episode, input.end_episode, &clip_set)
            {
                let subset_done = targeted
                    .iter()
                    .all(|ep| is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode));
                let any_remaining = project
                    .episodes
                    .iter()
                    .any(|ep| !is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode));
                if subset_done && any_remaining {
                    input.start_episode = None;
                    input.end_episode = None;
                    input.selected_clips.clear();
                    input.force_regenerate = false;
                }
            }
        }
    }

    execute(app, input, id, true, None, None)
}

fn execute(
    app: AppHandle,
    input: BulkVideoInput,
    job_id: Uuid,
    resume: bool,
    on_progress: Option<BulkProgressCallback>,
    on_output: Option<BulkOutputCallback>,
) -> Result<String, String> {
    // A panic in an earlier run poisons RUNNING; that must not block every later run.
    let _guard = match RUNNING.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            return Err("A Bulk Video job is already running".into())
        }
    };

    // Set the active job and apply any cancellation that arrived before the run
    // started, under the same lock cancel_job() uses, so no request is lost.
    match ACTIVE_JOB_ID.lock() {
        Ok(mut active) => {
            let id = job_id.to_string();
            let cancelled_early = PENDING_CANCEL
                .lock()
                .map(|mut pending| {
                    let had = pending.iter().any(|p| p == &id);
                    pending.retain(|p| p != &id);
                    had
                })
                .unwrap_or(false);
            CANCEL.store(cancelled_early, Ordering::Release);
            *active = Some(id);
        }
        Err(_) => CANCEL.store(false, Ordering::Release),
    }
    let _active_guard = ActiveJobGuard;

    if let Ok(mut stop_guard) = STOP_AFTER_EPISODE.lock() {
        *stop_guard = input.end_episode.filter(|&ep| ep > 0);
    }

    let saved_input = serde_json::to_vec(&input).map_err(|e| e.to_string())?;
    let (project, _) = load_project_file(&input.json_path)?;

    if !matches!(input.aspect_ratio.as_str(), "9:16" | "16:9") {
        return Err("Select a supported aspect ratio (16:9 or 9:16).".into());
    }
    if !matches!(input.output_mode.as_str(), "merge" | "separate") {
        return Err("Select a supported output mode.".into());
    }
    if !matches!(input.quality.as_str(), "360p" | "720p" | "1080p") {
        return Err("Select a supported video quality (360p, 720p, or 1080p).".into());
    }
    if !input.output_dir.is_absolute() || !input.output_dir.is_dir() {
        return Err("Choose a valid existing output folder.".into());
    }

    let selected_clip_set = parse_selected_clips(&input.selected_clips)?;
    let targeted_episodes = select_target_episodes(
        &project,
        input.start_episode,
        input.end_episode,
        &selected_clip_set,
    )?;

    let saved_excluded = super::bulk_settings::load_settings(&app)
        .map(|s| s.excluded_profile_ids)
        .unwrap_or_default();
    let profiles = filter_active_profiles(
        &input.profile_id,
        &input.profile_order,
        &saved_excluded,
        &input.excluded_profile_ids,
    )?;

    *PROFILES.lock().map_err(|_| "Bulk job state unavailable")? = profiles.clone();
    let _lease = ProfileLease;
    for profile in &profiles {
        crate::webview_manager::validate_automation_profile(&app, "flow", profile)?;
    }

    let ffmpeg_bin = if input.output_mode == "merge" {
        let (bin, _) = crate::ffmpeg::resolve(&app).ok_or(
            "FFmpeg is required for Merge Video. Install it in Settings -> Dependencies, or switch Output mode to Separate Clips.",
        )?;
        Some(bin)
    } else {
        None
    };

    let project_dir = resolve_project_output_dir(&input.output_dir, &project.project_name);
    fs::create_dir_all(&project_dir)
        .map_err(|err| format!("Cannot create project folder {}: {err}", project_dir.display()))?;
    let temp_image_dir = resolve_project_temp_image_dir(&project_dir);
    let temp_videos_dir = resolve_project_temp_videos_dir(&project_dir);
    fs::create_dir_all(&temp_image_dir).map_err(|err| {
        format!(
            "Cannot create temp image folder {}: {err}",
            temp_image_dir.display()
        )
    })?;
    fs::create_dir_all(&temp_videos_dir).map_err(|err| {
        format!(
            "Cannot create temp videos folder {}: {err}",
            temp_videos_dir.display()
        )
    })?;
    for ep in &targeted_episodes {
        let ep_dir = resolve_episode_temp_videos_dir(&project_dir, ep.episode, project.is_episodic);
        fs::create_dir_all(&ep_dir).map_err(|err| {
            format!(
                "Cannot create episode videos folder {}: {err}",
                ep_dir.display()
            )
        })?;
    }

    let probe = project_dir.join(format!(".{job_id}.write-check"));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|err| format!("Cannot write to project folder: {err}"))?;
    let _ = fs::remove_file(&probe);

    let folder = job_folder(&app, job_id)?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    if !resume {
        crate::atomic_store::write(&folder.join("input.json"), &saved_input)?;
    }
    save_job_meta(
        &folder,
        job_id,
        &project,
        &project_dir,
        &input,
        targeted_episodes.first().map(|ep| ep.episode),
        if resume { "Resuming..." } else { "Running..." },
    );

    // Pre-scan targeted episodes and apply surgical deletion only to selected clips on revision.
    let mut videos_needing_generation: Vec<&NormalizedVideo> = Vec::new();
    let mut total_selected_videos = 0usize;

    for ep in &targeted_episodes {
        let ep_selected: Vec<&NormalizedVideo> = ep
            .videos
            .iter()
            .filter(|v| {
                selected_clip_set.is_empty()
                    || selected_clip_set.contains(&(ep.episode, v.scene_number))
            })
            .collect();
        total_selected_videos += ep_selected.len();

        if !input.force_regenerate
            && is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode)
        {
            continue;
        }

        let ep_temp_dir =
            resolve_episode_temp_videos_dir(&project_dir, ep.episode, project.is_episodic);
        for video in ep_selected {
            let clip_name = scene_clip_filename(video.scene_number, ep.videos.len());
            let clip_target = ep_temp_dir.join(&clip_name);
            let receipt_name = video_receipt_filename(ep.episode, video.index, project.is_episodic);
            let receipt_path = folder.join(&receipt_name);

            if input.force_regenerate && !resume {
                let _ = fs::remove_file(&clip_target);
                if !project.is_episodic {
                    let _ = fs::remove_file(project_dir.join(&clip_name));
                }
                let _ = fs::remove_file(&receipt_path);
                videos_needing_generation.push(video);
            } else {
                let existing = read_json_file(&receipt_path)
                    .filter(|v| v["status"] == "downloaded")
                    .and_then(|v| v["downloadPath"].as_str().map(PathBuf::from))
                    .filter(|p| p.is_file() && validate_video_file(p).is_ok())
                    .or_else(|| {
                        find_existing_episode_clip(
                            &project_dir,
                            ep.episode,
                            project.is_episodic,
                            &clip_name,
                        )
                    });
                if existing.is_none() {
                    videos_needing_generation.push(video);
                }
            }
        }
    }

    let needed_assets = required_assets_for_videos(&project.assets, &videos_needing_generation);
    let profile_names = load_flow_profile_names(&app);
    let tracker = ProgressTracker {
        app: app.clone(),
        phase: "setup".into(),
        assets_done: 0,
        assets_total: needed_assets.len(),
        videos_done: 0,
        videos_total: total_selected_videos,
        active_profile: profiles[0].clone(),
        profile_names,
        on_progress,
    };

    let summary_target = if project.is_episodic {
        format!(
            "{} episode(s), {} selected clip(s)",
            targeted_episodes.len(),
            total_selected_videos
        )
    } else {
        format!("{} video(s)", total_selected_videos)
    };
    tracker.emit(
        LogLevel::Info,
        format!(
            "{} {} ({} needed asset(s), {summary_target}) -> {}",
            if resume { "Resuming" } else { "Starting" },
            project.project_name,
            needed_assets.len(),
            project_dir.display()
        ),
    );

    let mut session = BulkSession::new(&app, &folder, &project_dir, tracker);
    let mut profile_idx = initial_profile_index(&folder, &profiles, resume);
    let mut local_assets: HashMap<String, PathBuf> = HashMap::new();

    let fail_with_note = |session: &mut BulkSession<'_>,
                          current_ep: Option<usize>,
                          note: &str,
                          msg: String,
                          emit_err: bool|
     -> String {
        save_job_meta(&folder, job_id, &project, &project_dir, &input, current_ep, note);
        if emit_err {
            session.tracker.phase = "error".into();
            session.tracker.emit(LogLevel::Error, &msg);
        }
        msg
    };

    // Skip Flow WebView startup completely when zero clips need generation (e.g. 0-credit re-merge).
    if !videos_needing_generation.is_empty() {
        let mut preupload_assets: Vec<(PathBuf, String)> = Vec::new();
        let mut preupload_seen: HashSet<String> = HashSet::new();
        let mut remaining_assets: Vec<&NormalizedAsset> = Vec::new();

        if !needed_assets.is_empty() {
            session.tracker.phase = "assets".into();
            let total_project_assets = project.assets.len();

            for asset in &needed_assets {
                if let Err(err) = check_cancelled() {
                    return Err(fail_with_note(
                        &mut session,
                        None,
                        "Cancelled",
                        format!("{err:?}. Resume job: {job_id}"),
                        false,
                    ));
                }
                let receipt_path = folder.join(format!("asset-{:02}.json", asset.index + 1));
                let cached_from_receipt = if resume {
                    read_json_file(&receipt_path)
                        .filter(|v| v["status"] == "ready")
                        .and_then(|v| v["localPath"].as_str().map(PathBuf::from))
                        .filter(|p| p.is_file() && detect_image_extension(p).is_ok())
                } else {
                    None
                };
                if let Some(cached) =
                    cached_from_receipt.or_else(|| find_local_asset_file(&project_dir, &asset.stem))
                {
                    let fname = cached
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or(&asset.stem)
                        .to_string();
                    let key = asset.stem.to_ascii_lowercase();
                    if preupload_seen.insert(key.clone()) {
                        preupload_assets.push((cached.clone(), asset.stem.clone()));
                    }
                    local_assets.insert(key, cached);
                    session.tracker.assets_done += 1;
                    session.tracker.emit(
                        LogLevel::Info,
                        format!(
                            "[Asset {}/{total_project_assets}] @{} already saved ({fname}), skipped.",
                            asset.index + 1,
                            asset.stem
                        ),
                    );
                    continue;
                }
                remaining_assets.push(*asset);
            }
        }

        // Also discover non-generated local files referenced by needed assets or pending clips.
        for stem in needed_assets
            .iter()
            .flat_map(|a| a.assets.iter())
            .chain(videos_needing_generation.iter().flat_map(|v| v.assets.iter()))
        {
            let key = stem.to_ascii_lowercase();
            if local_assets.contains_key(&key) {
                continue;
            }
            if let Some(found) = find_local_asset_file(&project_dir, stem) {
                if preupload_seen.insert(key.clone()) {
                    preupload_assets.push((found.clone(), stem.clone()));
                }
                local_assets.insert(key, found);
            }
        }

        if !preupload_assets.is_empty() && profile_idx < profiles.len() {
            let active_prof = profiles[profile_idx].clone();
            session.tracker.active_profile = active_prof.clone();
            if let Err(err) = session.preupload_local_assets(&active_prof, &preupload_assets) {
                let (note, msg) = match err {
                    AutomationError::Cancelled => (
                        "Cancelled",
                        format!("{err:?}. Resume job: {job_id}"),
                    ),
                    AutomationError::LoginRequired => (
                        "Flow sign-in required",
                        format!(
                            "Google Flow requests sign-in for profile {active_prof} during asset upload. Resume job: {job_id}"
                        ),
                    ),
                    other => ("Asset upload failed", format!("{other:?}. Resume job: {job_id}")),
                };
                return Err(fail_with_note(
                    &mut session,
                    None,
                    note,
                    msg,
                    note != "Cancelled",
                ));
            }
        }

        if !remaining_assets.is_empty() {
            session.tracker.phase = "assets".into();
            let total_project_assets = project.assets.len();
            let token_map = distinguishing_tokens(&project.assets);

            let mut cursor = 0usize;
            let mut completed_media_ids: Vec<String> = Vec::new();
            while cursor < remaining_assets.len() {
                if let Err(err) = check_cancelled() {
                    return Err(fail_with_note(
                        &mut session,
                        None,
                        "Cancelled",
                        format!("{err:?}. Resume job: {job_id}"),
                        false,
                    ));
                }
                if profile_idx >= profiles.len() {
                    let msg = format!(
                        "All Flow profiles ran out of credits before asset @{}. Resume job: {job_id}",
                        remaining_assets[cursor].stem
                    );
                    return Err(fail_with_note(
                        &mut session,
                        None,
                        "Profiles out of credits",
                        msg,
                        true,
                    ));
                }

                let active_prof = profiles[profile_idx].clone();
                session.tracker.active_profile = active_prof.clone();
                let mut queued: Vec<QueuedAsset> = Vec::new();
                let mut baseline_previous: Vec<String> = Vec::new();
                let mut switch_profile_after_drain = false;

                while cursor < remaining_assets.len() && queued.len() < MAX_CONCURRENT_ASSETS {
                    let asset = remaining_assets[cursor];
                    let waits_on_queued = asset
                        .assets
                        .iter()
                        .any(|dep| queued.iter().any(|q| q.stem.eq_ignore_ascii_case(dep)));
                    if waits_on_queued {
                        break;
                    }
                    let tokens = token_map
                        .get(&asset.stem.to_ascii_lowercase())
                        .cloned()
                        .unwrap_or_default();
                    let is_first = queued.is_empty();
                    match session.submit_asset_for_batch(
                        &active_prof,
                        asset,
                        total_project_assets,
                        tokens,
                        is_first,
                        &mut baseline_previous,
                        &local_assets,
                    ) {
                        Ok(AssetSubmitOutcome::Done(saved_path, fname)) => {
                            local_assets.insert(asset.stem.to_ascii_lowercase(), saved_path);
                            session.tracker.assets_done += 1;
                            session.tracker.emit(
                                LogLevel::Ok,
                                format!(
                                    "[Asset {}/{total_project_assets}] @{} generated, renamed, saved {fname}.",
                                    asset.index + 1,
                                    asset.stem
                                ),
                            );
                            save_job_meta(
                                &folder,
                                job_id,
                                &project,
                                &project_dir,
                                &input,
                                None,
                                "Generating assets...",
                            );
                            cursor += 1;
                        }
                        Ok(AssetSubmitOutcome::Queued(job)) => {
                            queued.push(job);
                            cursor += 1;
                            if cursor < remaining_assets.len()
                                && queued.len() < MAX_CONCURRENT_ASSETS
                            {
                                if let Err(err) = pause(Pace::BetweenItems, check_cancelled) {
                                    return Err(fail_with_note(
                                        &mut session,
                                        None,
                                        "Cancelled",
                                        format!("{err:?}. Resume job: {job_id}"),
                                        false,
                                    ));
                                }
                            }
                        }
                        Err(AutomationError::InsufficientCredits { .. }) => {
                            switch_profile_after_drain = true;
                            break;
                        }
                        Err(AutomationError::LoginRequired) => {
                            let msg = format!(
                                "Google Flow requests sign-in for profile {active_prof} at asset @{}. Resume job: {job_id}",
                                asset.stem
                            );
                            return Err(fail_with_note(
                                &mut session,
                                None,
                                "Flow sign-in required",
                                msg,
                                true,
                            ));
                        }
                        Err(AutomationError::Cancelled) => {
                            return Err(fail_with_note(
                                &mut session,
                                None,
                                "Cancelled",
                                format!("Cancelled. Resume job: {job_id}"),
                                false,
                            ));
                        }
                        Err(err) => {
                            let msg = format!("{err:?}. Resume job: {job_id}");
                            return Err(fail_with_note(
                                &mut session,
                                None,
                                "Asset generation failed",
                                msg,
                                true,
                            ));
                        }
                    }
                }

                if !queued.is_empty() {
                    if let Err(err) = session.drain_queued_assets(
                        &active_prof,
                        &mut queued,
                        total_project_assets,
                        &baseline_previous,
                        &mut completed_media_ids,
                        &mut local_assets,
                    ) {
                        match err {
                            AutomationError::InsufficientCredits { .. } => {
                                let mut retry_list: Vec<&NormalizedAsset> = queued
                                    .iter()
                                    .filter_map(|q| project.assets.get(q.index))
                                    .collect();
                                for item in retry_list.drain(..).rev() {
                                    remaining_assets.insert(cursor, item);
                                }
                                switch_profile_after_drain = true;
                            }
                            AutomationError::LoginRequired => {
                                let msg = format!(
                                    "Google Flow requests sign-in for profile {active_prof}. Resume job: {job_id}"
                                );
                                return Err(fail_with_note(
                                    &mut session,
                                    None,
                                    "Flow sign-in required",
                                    msg,
                                    true,
                                ));
                            }
                            AutomationError::Cancelled => {
                                return Err(fail_with_note(
                                    &mut session,
                                    None,
                                    "Cancelled",
                                    format!("Cancelled. Resume job: {job_id}"),
                                    false,
                                ));
                            }
                            other => {
                                let msg = format!("{other:?}. Resume job: {job_id}");
                                return Err(fail_with_note(
                                    &mut session,
                                    None,
                                    "Asset generation failed",
                                    msg,
                                    true,
                                ));
                            }
                        }
                    } else {
                        save_job_meta(
                            &folder,
                            job_id,
                            &project,
                            &project_dir,
                            &input,
                            None,
                            "Assets ready",
                        );
                    }
                }

                if switch_profile_after_drain {
                    profile_idx += 1;
                } else if cursor < remaining_assets.len() {
                    if let Err(err) = pause(Pace::BetweenItems, check_cancelled) {
                        return Err(fail_with_note(
                            &mut session,
                            None,
                            "Cancelled",
                            format!("{err:?}. Resume job: {job_id}"),
                            false,
                        ));
                    }
                }
            }
        }
    }

    session.tracker.phase = "videos".into();
    let mut merged_paths: Vec<PathBuf> = Vec::new();
    let mut stopped_early_after_ep: Option<usize> = None;
    let total_generated_target = videos_needing_generation.len();
    let mut generated_so_far = 0usize;

    for (ep_idx, ep) in targeted_episodes.iter().enumerate() {
        if let Err(err) = check_cancelled() {
            return Err(fail_with_note(
                &mut session,
                Some(ep.episode),
                "Cancelled",
                format!("{err:?}. Resume job: {job_id}"),
                false,
            ));
        }

        let ep_selected_count = ep
            .videos
            .iter()
            .filter(|v| {
                selected_clip_set.is_empty()
                    || selected_clip_set.contains(&(ep.episode, v.scene_number))
            })
            .count();

        if !input.force_regenerate
            && is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode)
        {
            session.tracker.videos_done += ep_selected_count;
            if input.output_mode == "merge" {
                let mp4 = episode_final_mp4_path(&project_dir, &project, ep);
                if let Some(ref cb) = on_output {
                    cb(&mp4.to_string_lossy());
                }
                merged_paths.push(mp4);
            }
            let skip_msg = if project.is_episodic {
                format!(
                    "[Episode {:02}] Already complete on disk, skipped (0 credits).",
                    ep.episode
                )
            } else {
                format!(
                    "{} already complete on disk, skipped (0 credits).",
                    project.project_name
                )
            };
            session.tracker.emit(LogLevel::Info, skip_msg);
        } else {
            save_job_meta(
                &folder,
                job_id,
                &project,
                &project_dir,
                &input,
                Some(ep.episode),
                if project.is_episodic {
                    format!("Generating Episode {}", ep.episode)
                } else {
                    "Generating videos...".to_string()
                },
            );

            let ep_temp_dir =
                resolve_episode_temp_videos_dir(&project_dir, ep.episode, project.is_episodic);
            fs::create_dir_all(&ep_temp_dir).map_err(|err| err.to_string())?;
            let ep_total_videos = ep.videos.len();

            for video in &ep.videos {
                if let Err(err) = check_cancelled() {
                    return Err(fail_with_note(
                        &mut session,
                        Some(ep.episode),
                        "Cancelled",
                        format!("{err:?}. Resume job: {job_id}"),
                        false,
                    ));
                }
                let is_selected = selected_clip_set.is_empty()
                    || selected_clip_set.contains(&(ep.episode, video.scene_number));
                if !is_selected {
                    continue;
                }

                let clip_name = scene_clip_filename(video.scene_number, ep_total_videos);
                let clip_target = ep_temp_dir.join(&clip_name);
                let receipt_name =
                    video_receipt_filename(ep.episode, video.index, project.is_episodic);
                let receipt_path = folder.join(&receipt_name);
                let label = if project.is_episodic {
                    format!(
                        "Ep {:02} Video {}/{ep_total_videos}",
                        ep.episode,
                        video.index + 1
                    )
                } else {
                    format!("Video {}/{ep_total_videos}", video.index + 1)
                };

                if !input.force_regenerate || resume {
                    if let Some(_existing) = read_json_file(&receipt_path)
                        .filter(|v| v["status"] == "downloaded")
                        .and_then(|v| v["downloadPath"].as_str().map(PathBuf::from))
                        .filter(|p| p.is_file() && validate_video_file(p).is_ok())
                        .or_else(|| {
                            find_existing_episode_clip(
                                &project_dir,
                                ep.episode,
                                project.is_episodic,
                                &clip_name,
                            )
                        })
                    {
                        session.tracker.videos_done += 1;
                        session
                            .tracker
                            .emit(LogLevel::Info, format!("[{label}] {clip_name} already on disk, skipped."));
                        continue;
                    }
                }

                loop {
                    if profile_idx >= profiles.len() {
                        let msg = format!(
                            "All Flow profiles ran out of credits before {label} ({clip_name}). Resume job: {job_id}"
                        );
                        return Err(fail_with_note(
                            &mut session,
                            Some(ep.episode),
                            "Profiles out of credits",
                            msg,
                            true,
                        ));
                    }
                    let active_prof = profiles[profile_idx].clone();
                    session.tracker.active_profile = active_prof.clone();
                    match session.generate_single_video(
                        &active_prof,
                        &input,
                        video,
                        ep.episode,
                        &label,
                        &receipt_name,
                        &clip_target,
                        &local_assets,
                    ) {
                        Ok(()) => {
                            generated_so_far += 1;
                            session.tracker.videos_done += 1;
                            session
                                .tracker
                                .emit(LogLevel::Ok, format!("[{label}] Downloaded {clip_name}."));
                            save_job_meta(
                                &folder,
                                job_id,
                                &project,
                                &project_dir,
                                &input,
                                Some(ep.episode),
                                if project.is_episodic {
                                    format!("Episode {}: {}/{} clips", ep.episode, video.index + 1, ep_total_videos)
                                } else {
                                    format!("Video {}/{ep_total_videos} downloaded", video.index + 1)
                                },
                            );
                            break;
                        }
                        Err(AutomationError::InsufficientCredits { .. }) => {
                            profile_idx += 1;
                        }
                        Err(AutomationError::LoginRequired) => {
                            let msg = format!(
                                "Google Flow requests sign-in for profile {active_prof} at {label}. Resume job: {job_id}"
                            );
                            return Err(fail_with_note(
                                &mut session,
                                Some(ep.episode),
                                "Flow sign-in required",
                                msg,
                                true,
                            ));
                        }
                        Err(AutomationError::Cancelled) => {
                            return Err(fail_with_note(
                                &mut session,
                                Some(ep.episode),
                                "Cancelled",
                                format!("Cancelled. Resume job: {job_id}"),
                                false,
                            ));
                        }
                        Err(err) => {
                            let msg = format!("{err:?}. Resume job: {job_id}");
                            return Err(fail_with_note(
                                &mut session,
                                Some(ep.episode),
                                &format!("Failed at {label}"),
                                msg,
                                true,
                            ));
                        }
                    }
                }

                if generated_so_far < total_generated_target {
                    if let Err(err) = pause(Pace::BetweenItems, check_cancelled) {
                        return Err(fail_with_note(
                            &mut session,
                            Some(ep.episode),
                            "Cancelled",
                            format!("{err:?}. Resume job: {job_id}"),
                            false,
                        ));
                    }
                }
            }

            if let Some(ref ffmpeg) = ffmpeg_bin {
                let mut ep_clips = Vec::with_capacity(ep_total_videos);
                for v in &ep.videos {
                    let cname = scene_clip_filename(v.scene_number, ep_total_videos);
                    if let Some(found) = find_existing_episode_clip(
                        &project_dir,
                        ep.episode,
                        project.is_episodic,
                        &cname,
                    ) {
                        ep_clips.push(found);
                    }
                }

                if ep_clips.len() == ep_total_videos {
                    let stop_here =
                        get_stop_after_episode().is_some_and(|limit| ep.episode >= limit);
                    let is_final_merge = (ep_idx + 1 == targeted_episodes.len()) || stop_here;
                    // Keep WebView alive and phase="videos" during mid-run merges so progress stays monotonic.
                    if is_final_merge {
                        session.close_browser();
                        session.tracker.phase = "merge".into();
                    }
                    let merged_path = episode_final_mp4_path(&project_dir, &project, ep);
                    let merged_name = merged_path
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Episode.mp4")
                        .to_string();
                    session.tracker.emit(
                        LogLevel::Info,
                        format!(
                            "Merging {} clips with FFmpeg into {merged_name}...",
                            ep_clips.len()
                        ),
                    );
                    if let Err(err) =
                        merge_clips_ffmpeg(ffmpeg, &folder, &ep_clips, &merged_path)
                    {
                        let msg = format!(
                            "FFmpeg merge failed for {merged_name}: {err:?}. Clips kept in {}. Resume job: {job_id}",
                            ep_temp_dir.display()
                        );
                        return Err(fail_with_note(
                            &mut session,
                            Some(ep.episode),
                            &format!("FFmpeg merge failed ({merged_name})"),
                            msg,
                            true,
                        ));
                    }
                    let merged_str = merged_path.to_string_lossy().into_owned();
                    if let Some(ref cb) = on_output {
                        cb(&merged_str);
                    }
                    if !is_final_merge {
                        session.tracker.emit(
                            LogLevel::Ok,
                            format!("[Episode {:02}] Merged {merged_name}.", ep.episode),
                        );
                        save_job_meta(
                            &folder,
                            job_id,
                            &project,
                            &project_dir,
                            &input,
                            Some(ep.episode),
                            format!("Completed Episode {}", ep.episode),
                        );
                    }
                    merged_paths.push(merged_path);
                } else if selected_clip_set.is_empty() {
                    let msg = format!(
                        "Missing scene clips before merging Episode {:02} ({}/{ep_total_videos} found). Resume job: {job_id}",
                        ep.episode,
                        ep_clips.len()
                    );
                    return Err(fail_with_note(
                        &mut session,
                        Some(ep.episode),
                        "Missing episode clips",
                        msg,
                        true,
                    ));
                } else {
                    session.tracker.emit(
                        LogLevel::Info,
                        format!(
                            "[Episode {:02}] Saved selected clip(s); episode merge deferred until all {ep_total_videos} clips exist.",
                            ep.episode
                        ),
                    );
                }
            }
        }

        if let Some(limit) = get_stop_after_episode() {
            if ep.episode >= limit && ep_idx + 1 < targeted_episodes.len() {
                stopped_early_after_ep = Some(ep.episode);
                session.close_browser();
                write_resumable_input(&folder, &input);
                save_job_meta(
                    &folder,
                    job_id,
                    &project,
                    &project_dir,
                    &input,
                    Some(ep.episode),
                    format!("Stopped after Episode {}", ep.episode),
                );
                session.tracker.phase = "done".into();
                session.tracker.emit(
                    LogLevel::Ok,
                    format!(
                        "Stopped after Episode {} as requested. Resume anytime from Unfinished jobs.",
                        ep.episode
                    ),
                );
                break;
            }
        }
    }

    let mut done_tracker = session.tracker.clone();
    drop(session);

    let result_path = if !project.is_episodic && input.output_mode == "merge" {
        merged_paths
            .last()
            .cloned()
            .unwrap_or_else(|| project_dir.join(merged_video_filename(&project.project_name)))
            .to_string_lossy()
            .into_owned()
    } else if merged_paths.len() == 1 && stopped_early_after_ep.is_none() {
        merged_paths[0].to_string_lossy().into_owned()
    } else {
        project_dir.to_string_lossy().into_owned()
    };

    if stopped_early_after_ep.is_none() {
        done_tracker.phase = "done".into();
        let done_msg = if !project.is_episodic && input.output_mode == "merge" {
            format!("Completed: Saved {result_path}")
        } else if input.output_mode == "merge" && !merged_paths.is_empty() {
            format!(
                "Completed: {} merged episode file(s) in {}",
                merged_paths.len(),
                project_dir.display()
            )
        } else {
            format!(
                "Completed: {total_selected_videos} clip(s) saved in {}",
                project_dir.display()
            )
        };
        done_tracker.emit(LogLevel::Ok, done_msg);

        let all_project_episodes_done = project
            .episodes
            .iter()
            .all(|ep| is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode));
        if all_project_episodes_done {
            let _ = fs::remove_dir_all(&folder);
        } else {
            let done_eps = project
                .episodes
                .iter()
                .filter(|ep| {
                    is_episode_complete_on_disk(&project_dir, &project, ep, &input.output_mode)
                })
                .count();
            let note = match input.end_episode.filter(|&n| n > 0) {
                Some(end_ep) if project.is_episodic => format!("Stopped after Episode {end_ep}"),
                _ => format!(
                    "Completed {done_eps}/{} episodes",
                    project.episodes.len()
                ),
            };
            write_resumable_input(&folder, &input);
            save_job_meta(
                &folder,
                job_id,
                &project,
                &project_dir,
                &input,
                targeted_episodes.last().map(|ep| ep.episode),
                note,
            );
        }
    }

    Ok(result_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find_ffmpeg_on_path() -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("ffmpeg.exe"))
            .find(|p| p.is_file())
    }

    #[test]
    fn distinguishing_tokens_finds_unique_words_across_shared_style_prompts() {
        let assets = vec![
            NormalizedAsset {
                index: 0,
                stem: "grog".into(),
                assets: vec![],
                prompt: "Crude hand-drawn 2D black ink outlines. Character: Grog holding a flint spear.".into(),
            },
            NormalizedAsset {
                index: 1,
                stem: "bram".into(),
                assets: vec![],
                prompt: "Crude hand-drawn 2D black ink outlines. Character: Bram with a bone topknot.".into(),
            },
            NormalizedAsset {
                index: 2,
                stem: "egg_bird".into(),
                assets: vec![],
                prompt: "Crude hand-drawn 2D black ink outlines. Giant spotted watermelon egg and grumpy chick.".into(),
            },
        ];
        let map = distinguishing_tokens(&assets);
        assert!(map["grog"].contains(&"grog".to_string()));
        assert!(map["grog"].contains(&"spear".to_string()));
        assert!(!map["grog"].contains(&"crude".to_string()));
        assert!(map["bram"].contains(&"topknot".to_string()));
        assert!(map["egg_bird"].contains(&"chick".to_string()));
    }

    #[test]
    fn merges_matching_clips_with_audio_preserving_full_duration() {
        let Some(ffmpeg_bin) = find_ffmpeg_on_path() else {
            return;
        };
        let work = std::env::temp_dir().join(format!("flowpilot-bulk-merge-ok-{}", Uuid::new_v4()));
        fs::create_dir_all(&work).unwrap();

        let clip1 = work.join("scene-01.mp4");
        let clip2 = work.join("scene-02.mp4");
        run_ffmpeg(
            &ffmpeg_bin,
            &work,
            &[
                "-f", "lavfi", "-i", "color=c=red:s=360x640:r=30:d=2.0",
                "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                clip1.to_str().unwrap(),
            ],
        )
        .unwrap();
        run_ffmpeg(
            &ffmpeg_bin,
            &work,
            &[
                "-f", "lavfi", "-i", "color=c=blue:s=360x640:r=30:d=3.0",
                "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=3.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                clip2.to_str().unwrap(),
            ],
        )
        .unwrap();

        let out = work.join("The Great Egg Heist.mp4");
        merge_clips_ffmpeg(&ffmpeg_bin, &work, &[clip1, clip2], &out).unwrap();
        assert!(out.is_file());
        let probed = probe_clip(&ffmpeg_bin, &work, &out).unwrap();
        assert!(probed.has_audio);
        assert_eq!(probed.width, 360);
        assert_eq!(probed.height, 640);
        assert!((probed.duration_secs - 5.0).abs() < 0.35, "duration was {}", probed.duration_secs);

        let _ = fs::remove_dir_all(&work);
    }

    #[test]
    fn merges_mismatched_and_mixed_audio_clips_via_filter_complex_without_trimming() {
        let Some(ffmpeg_bin) = find_ffmpeg_on_path() else {
            return;
        };
        let work = std::env::temp_dir().join(format!("flowpilot-bulk-merge-mix-{}", Uuid::new_v4()));
        fs::create_dir_all(&work).unwrap();

        let clip1 = work.join("scene-01.mp4");
        let clip2 = work.join("scene-02.mp4");
        run_ffmpeg(
            &ffmpeg_bin,
            &work,
            &[
                "-f", "lavfi", "-i", "color=c=green:s=720x1280:r=24:d=2.0",
                "-f", "lavfi", "-i", "sine=frequency=520:sample_rate=44100:duration=2.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                clip1.to_str().unwrap(),
            ],
        )
        .unwrap();
        run_ffmpeg(
            &ffmpeg_bin,
            &work,
            &[
                "-f", "lavfi", "-i", "color=c=yellow:s=540x960:r=30:d=2.5",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an",
                clip2.to_str().unwrap(),
            ],
        )
        .unwrap();

        let out = work.join("Mixed Output.mp4");
        merge_clips_ffmpeg(&ffmpeg_bin, &work, &[clip1, clip2], &out).unwrap();
        let probed = probe_clip(&ffmpeg_bin, &work, &out).unwrap();
        assert!(probed.has_audio);
        assert_eq!(probed.width, 720);
        assert_eq!(probed.height, 1280);
        assert!((probed.duration_secs - 4.5).abs() < 0.35, "duration was {}", probed.duration_secs);

        let _ = fs::remove_dir_all(&work);
    }

    #[test]
    fn finds_assets_and_clips_in_temp_dirs_with_legacy_fallback() {
        let project_dir =
            std::env::temp_dir().join(format!("flowpilot-bulk-temp-lookup-{}", Uuid::new_v4()));
        let temp_image_dir = resolve_project_temp_image_dir(&project_dir);
        let temp_videos_dir = resolve_project_temp_videos_dir(&project_dir);
        fs::create_dir_all(&temp_image_dir).unwrap();
        fs::create_dir_all(&temp_videos_dir).unwrap();

        let mut png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png_bytes.resize(300, 0);
        let mut mp4_bytes = vec![0u8; 1100];
        mp4_bytes[4..8].copy_from_slice(b"ftyp");

        // Legacy root-level files work when temp folders do not contain them.
        let legacy_asset = project_dir.join("hero.png");
        let legacy_clip = project_dir.join("scene-01.mp4");
        fs::write(&legacy_asset, &png_bytes).unwrap();
        fs::write(&legacy_clip, &mp4_bytes).unwrap();

        assert_eq!(find_local_asset_file(&project_dir, "hero"), Some(legacy_asset.clone()));
        assert_eq!(
            find_existing_scene_clip(&project_dir, "scene-01.mp4"),
            Some(legacy_clip.clone())
        );

        // New temp/image and temp/videos entries take precedence over root fallbacks.
        let temp_asset = temp_image_dir.join("hero.png");
        let temp_clip = temp_videos_dir.join("scene-01.mp4");
        fs::write(&temp_asset, &png_bytes).unwrap();
        fs::write(&temp_clip, &mp4_bytes).unwrap();

        assert_eq!(find_local_asset_file(&project_dir, "hero"), Some(temp_asset));
        assert_eq!(
            find_existing_scene_clip(&project_dir, "scene-01.mp4"),
            Some(temp_clip)
        );

        let _ = fs::remove_dir_all(&project_dir);
    }

    #[test]
    fn targets_episodes_and_clips_and_filters_excluded_profiles() {
        let json = r#"{
            "project_name": "Drama Test",
            "episodes": [
                { "episode": 1, "title": "ONE", "videos": [{ "clip": 1, "prompt": "a" }, { "clip": 2, "prompt": "b" }] },
                { "episode": 2, "title": "TWO", "videos": [{ "clip": 1, "prompt": "c" }, { "clip": 2, "prompt": "d" }] },
                { "episode": 3, "title": "THREE", "videos": [{ "clip": 1, "prompt": "e" }, { "clip": 2, "prompt": "f" }] }
            ]
        }"#;
        let proj = crate::automation::bulk_project::parse_project_str(json, "drama").unwrap();

        let clips = parse_selected_clips(&[" 3:2 ".into(), "1:1".into()]).unwrap();
        let targeted = select_target_episodes(&proj, None, None, &clips).unwrap();
        let ep_nums: Vec<usize> = targeted.iter().map(|e| e.episode).collect();
        assert_eq!(ep_nums, vec![1, 3]);
        assert!(parse_selected_clips(&["bad".into()]).is_err());
        assert!(select_target_episodes(&proj, None, None, &parse_selected_clips(&["9:1".into()]).unwrap()).is_err());

        let range_targeted =
            select_target_episodes(&proj, Some(2), Some(3), &HashSet::new()).unwrap();
        assert_eq!(
            range_targeted.iter().map(|e| e.episode).collect::<Vec<_>>(),
            vec![2, 3]
        );
        assert!(select_target_episodes(&proj, Some(3), Some(1), &HashSet::new()).is_err());

        let active = filter_active_profiles(
            "prof-1",
            &["prof-1".into(), "prof-2".into(), "prof-3".into()],
            &["prof-1".into()],
            &["prof-3".into()],
        )
        .unwrap();
        assert_eq!(active, vec!["prof-2".to_string()]);

        let all_excluded = filter_active_profiles(
            "prof-1",
            &["prof-1".into(), "prof-2".into()],
            &["prof-1".into()],
            &["prof-2".into()],
        )
        .unwrap_err();
        assert_eq!(
            all_excluded,
            "All Google Flow profiles are excluded. Uncheck at least one excluded profile to start."
        );

        assert_eq!(set_stop_after_episode(Some(3)).unwrap(), Some(3));
        assert_eq!(get_stop_after_episode(), Some(3));
        assert_eq!(set_stop_after_episode(None).unwrap(), None);
        assert_eq!(get_stop_after_episode(), None);
    }

    #[test]
    fn unfinished_jobs_list_falls_back_to_input_sorts_and_deletes_safely() {
        let base = std::env::temp_dir().join(format!("flowpilot-unfinished-jobs-{}", Uuid::new_v4()));
        let jobs_root = base.join("bulk-jobs");
        let out_dir = base.join("out");
        fs::create_dir_all(&jobs_root).unwrap();
        fs::create_dir_all(&out_dir).unwrap();

        let proj_json = base.join("drama.json");
        fs::write(
            &proj_json,
            r#"{"project_name":"THE WRONG NUMBER","assets":[{"filename":"nara","prompt":"Nara"}],"episodes":[{"episode":1,"title":"EP1","videos":[{"clip":1,"prompt":"p1"},{"clip":2,"prompt":"p2"}]}]}"#,
        )
        .unwrap();

        let legacy_id = Uuid::new_v4();
        let legacy_dir = jobs_root.join(legacy_id.to_string());
        fs::create_dir_all(&legacy_dir).unwrap();
        let legacy_input = BulkVideoInput {
            json_path: proj_json.clone(),
            output_dir: out_dir.clone(),
            profile_id: "p1".into(),
            profile_order: vec!["p1".into()],
            model: "Omni 1.2 Flash".into(),
            aspect_ratio: "9:16".into(),
            quality: "720p".into(),
            output_mode: "merge".into(),
            ..Default::default()
        };
        fs::write(
            legacy_dir.join("input.json"),
            serde_json::to_vec(&legacy_input).unwrap(),
        )
        .unwrap();

        let newer_id = Uuid::new_v4();
        let newer_dir = jobs_root.join(newer_id.to_string());
        fs::create_dir_all(&newer_dir).unwrap();
        let newer_meta = UnfinishedBulkJob {
            job_id: newer_id.to_string(),
            project_name: "THE WRONG NUMBER".into(),
            project_dir: out_dir.join("THE WRONG NUMBER").to_string_lossy().into_owned(),
            json_path: proj_json.to_string_lossy().into_owned(),
            model: "Omni 1.2 Flash".into(),
            aspect_ratio: "9:16".into(),
            quality: "720p".into(),
            assets_done: 1,
            assets_total: 1,
            videos_done: 1,
            videos_total: 2,
            current_episode: Some(1),
            status_note: "Stopped after Episode 1".into(),
            updated_at_ms: u64::MAX - 10,
        };
        fs::write(
            newer_dir.join("job-meta.json"),
            serde_json::to_vec_pretty(&newer_meta).unwrap(),
        )
        .unwrap();

        let listed = list_unfinished_jobs_in_dir(&jobs_root, None).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].job_id, newer_id.to_string());
        assert_eq!(listed[0].status_note, "Stopped after Episode 1");
        assert_eq!(listed[1].job_id, legacy_id.to_string());
        assert_eq!(listed[1].assets_total, 1);
        assert_eq!(listed[1].videos_total, 2);

        // Active running job is excluded from listing and protected from deletion.
        let without_active =
            list_unfinished_jobs_in_dir(&jobs_root, Some(&newer_id.to_string())).unwrap();
        assert_eq!(without_active.len(), 1);
        assert!(
            delete_unfinished_job_in_dir(&jobs_root, &newer_id.to_string(), Some(&newer_id.to_string()))
                .is_err()
        );
        assert!(delete_unfinished_job_in_dir(&jobs_root, "../not-a-uuid", None).is_err());

        assert!(delete_unfinished_job_in_dir(&jobs_root, &legacy_id.to_string(), None).unwrap());
        assert!(!delete_unfinished_job_in_dir(&jobs_root, &legacy_id.to_string(), None).unwrap());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn merges_multiple_episodes_into_episode_titled_mp4s_and_detects_disk_completion() {
        let Some(ffmpeg_bin) = find_ffmpeg_on_path() else {
            return;
        };
        let base = std::env::temp_dir().join(format!("flowpilot-multi-ep-merge-{}", Uuid::new_v4()));
        let project_dir = base.join("THE WRONG NUMBER");
        let work_dir = base.join("job-work");
        fs::create_dir_all(&work_dir).unwrap();

        let json = r#"{
            "project_name": "THE WRONG NUMBER",
            "episodes": [
                { "episode": 1, "title": "WRONG NUMBER", "videos": [{ "clip": 1, "prompt": "a" }, { "clip": 2, "prompt": "b" }] },
                { "episode": 2, "title": "MY FAVORITE STRANGER", "videos": [{ "clip": 1, "prompt": "c" }] }
            ]
        }"#;
        let project = crate::automation::bulk_project::parse_project_str(json, "drama").unwrap();

        for ep in &project.episodes {
            let ep_dir = resolve_episode_temp_videos_dir(&project_dir, ep.episode, true);
            fs::create_dir_all(&ep_dir).unwrap();
            let mut clips = Vec::new();
            for v in &ep.videos {
                let clip_path = ep_dir.join(scene_clip_filename(v.scene_number, ep.videos.len()));
                run_ffmpeg(
                    &ffmpeg_bin,
                    &work_dir,
                    &[
                        "-f", "lavfi", "-i", "color=c=navy:s=360x640:r=24:d=1.2",
                        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.2",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                        clip_path.to_str().unwrap(),
                    ],
                )
                .unwrap();
                clips.push(clip_path);
            }
            assert!(!is_episode_complete_on_disk(&project_dir, &project, ep, "merge"));
            assert!(is_episode_complete_on_disk(&project_dir, &project, ep, "separate"));

            let final_mp4 = episode_final_mp4_path(&project_dir, &project, ep);
            merge_clips_ffmpeg(&ffmpeg_bin, &work_dir, &clips, &final_mp4).unwrap();
            assert!(final_mp4.is_file());
            assert!(is_episode_complete_on_disk(&project_dir, &project, ep, "merge"));
        }

        assert!(project_dir.join("Episode 01 - WRONG NUMBER.mp4").is_file());
        assert!(project_dir.join("Episode 02 - MY FAVORITE STRANGER.mp4").is_file());
        assert_eq!(
            video_receipt_filename(3, 1, true),
            "video-ep03-02.json"
        );
        assert_eq!(video_receipt_filename(1, 0, false), "video-01.json");

        let _ = fs::remove_dir_all(&base);
    }
}