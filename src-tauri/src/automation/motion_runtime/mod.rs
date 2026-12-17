#![cfg(windows)]

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde_json::Value;
use tauri::AppHandle;
use uuid::Uuid;

use super::{
    browser::local_file,
    motion_control::{self, MotionControlRequest},
    AutomationError,
};
#[cfg(test)]
use super::flow_session::is_credit_error;

mod ffmpeg_segments;
mod flow_driver;

pub(super) use ffmpeg_segments::{parse_ffmpeg_probe, VideoProbe};
use ffmpeg_segments::Ffmpeg;
use flow_driver::{segment_receipt_path, FlowSession};
#[cfg(test)]
use ffmpeg_segments::{compute_balanced_segments, parse_segment_csv};
#[cfg(test)]
use flow_driver::compute_target_duration;

static RUNNING: std::sync::Mutex<()> = std::sync::Mutex::new(());
static PROFILES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static ACTIVE_JOB_ID: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
/// MCP job IDs whose cancellation arrived before their run started.
static PENDING_CANCEL: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

struct ActiveJobGuard;
impl Drop for ActiveJobGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_JOB_ID.lock() {
            *active = None;
        }
    }
}

/// Cancels one MCP job without touching an unrelated (e.g. desktop-launched) run.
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

struct ProfileLease;
impl Drop for ProfileLease {
    fn drop(&mut self) {
        if let Ok(mut ids) = PROFILES.lock() {
            ids.clear();
        }
    }
}

/// Drops excluded Flow profiles while keeping the original order (primary first).
fn filter_excluded_profiles(profiles: Vec<String>, excluded: &[String]) -> Result<Vec<String>, String> {
    let kept: Vec<String> = profiles
        .into_iter()
        .filter(|p| !p.trim().is_empty())
        .filter(|p| !excluded.iter().any(|ex| ex.trim().eq_ignore_ascii_case(p.trim())))
        .collect();
    if kept.is_empty() {
        return Err(
            "All selected Google Flow profiles are excluded. Uncheck at least one excluded profile to start."
                .into(),
        );
    }
    Ok(kept)
}

pub(crate) fn cancel() {
    CANCEL.store(true, std::sync::atomic::Ordering::Release);
}

pub(crate) fn check_cancelled() -> Result<(), AutomationError> {
    if CANCEL.load(std::sync::atomic::Ordering::Acquire) {
        Err(AutomationError::Cancelled)
    } else {
        Ok(())
    }
}


type MotionProgressCallback = std::sync::Arc<dyn Fn(&str) + Send + Sync>;

fn notify(app: &AppHandle, tracker: Option<&MotionProgressCallback>, msg: impl Into<String>) {
    use tauri::Emitter;
    let text = msg.into();
    crate::activity_log::log("motion", "info", &text);
    if let Some(callback) = tracker {
        callback(&text);
    }
    let _ = app.emit_to("main", "motion-progress", text);
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MotionInput {
    pub(crate) profile_id: String,
    pub(crate) profile_order: Vec<String>,
    pub(crate) character_image: PathBuf,
    pub(crate) motion_video: PathBuf,
    pub(crate) prompt: String,
    #[serde(default)]
    pub(crate) prompt_mode: Option<String>,
    pub(crate) aspect_ratio: String,
    #[serde(default)]
    pub(crate) quality: Option<String>,
    #[serde(default)]
    pub(crate) model: Option<String>,
    pub(crate) preserve_audio: bool,
    #[serde(default)]
    pub(crate) smart_compress: bool,
    #[serde(default)]
    pub(crate) output_dir: Option<PathBuf>,
}

pub(crate) fn run(app: AppHandle, input: MotionInput) -> Result<String, String> {
    execute(app, input, Uuid::new_v4(), None, None)
}

pub(crate) fn run_with_tracker<F>(
    app: AppHandle,
    job_id: Option<Uuid>,
    input: MotionInput,
    on_progress: F,
) -> Result<String, String>
where
    F: Fn(&str) + Send + Sync + 'static,
{
    execute(
        app,
        input,
        job_id.unwrap_or_else(Uuid::new_v4),
        None,
        Some(std::sync::Arc::new(on_progress)),
    )
}

const MOTION_TEMP_DIR_NAME: &str = ".motion-temp";

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MotionJobIndexRecord {
    job_id: String,
    work_dir: PathBuf,
    output_dir: PathBuf,
    motion_video_name: String,
    character_image_name: String,
    model: String,
    aspect_ratio: String,
    updated_at_ms: u64,
    #[serde(default)]
    status_note: String,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UnfinishedMotionJob {
    pub(crate) job_id: String,
    pub(crate) motion_video_name: String,
    pub(crate) character_image_name: String,
    pub(crate) output_dir: String,
    pub(crate) work_dir: String,
    pub(crate) clips_done: usize,
    pub(crate) clips_total: usize,
    pub(crate) model: String,
    pub(crate) aspect_ratio: String,
    pub(crate) updated_at_ms: u64,
    pub(crate) status_note: String,
}

fn now_unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn file_display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn motion_jobs_root(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("motion-jobs"))
}

fn legacy_job_folder(jobs_root: &Path, id: Uuid) -> PathBuf {
    jobs_root.join(id.to_string())
}

fn job_index_path(jobs_root: &Path, id: Uuid) -> PathBuf {
    jobs_root.join(format!("{id}.json"))
}

fn temp_job_folder(output_dir: &Path, id: Uuid) -> PathBuf {
    output_dir.join(MOTION_TEMP_DIR_NAME).join(id.to_string())
}

fn remove_dir_if_empty(dir: &Path) {
    if let Ok(mut entries) = fs::read_dir(dir) {
        if entries.next().is_none() {
            let _ = fs::remove_dir(dir);
        }
    }
}

fn cleanup_motion_job_artifacts(jobs_root: &Path, id: Uuid, work_dir: Option<&Path>) -> bool {
    let mut removed = false;
    let index_path = job_index_path(jobs_root, id);
    let indexed_work_dir = fs::read(&index_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<MotionJobIndexRecord>(&bytes).ok())
        .map(|rec| rec.work_dir);

    for candidate in [work_dir.map(Path::to_path_buf), indexed_work_dir, Some(legacy_job_folder(jobs_root, id))]
        .into_iter()
        .flatten()
    {
        if candidate.exists() {
            if fs::remove_dir_all(&candidate).is_ok() {
                removed = true;
            }
            if let Some(parent) = candidate.parent() {
                if parent
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n == MOTION_TEMP_DIR_NAME)
                {
                    remove_dir_if_empty(parent);
                }
            }
        }
    }

    if index_path.exists() && fs::remove_file(&index_path).is_ok() {
        removed = true;
    }
    removed
}

fn write_job_index(jobs_root: &Path, record: &MotionJobIndexRecord) {
    if fs::create_dir_all(jobs_root).is_err() {
        return;
    }
    if let Ok(id) = Uuid::parse_str(&record.job_id) {
        if let Ok(bytes) = serde_json::to_vec_pretty(record) {
            let _ = crate::atomic_store::write(&job_index_path(jobs_root, id), &bytes);
        }
    }
}

fn count_work_dir_progress(work_dir: &Path) -> (usize, usize) {
    let clips_done = fs::read(work_dir.join("completed.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<PathBuf>>(&bytes).ok())
        .map(|clips| clips.len())
        .unwrap_or(0);
    let clips_total = fs::read_to_string(work_dir.join("reference-segments.csv"))
        .ok()
        .map(|csv| csv.lines().filter(|line| !line.trim().is_empty()).count())
        .unwrap_or(0);
    (clips_done, clips_total)
}

fn list_unfinished_jobs_in_root(jobs_root: &Path) -> Vec<UnfinishedMotionJob> {
    let Ok(entries) = fs::read_dir(jobs_root) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut jobs = Vec::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let Ok(rec) = serde_json::from_slice::<MotionJobIndexRecord>(&bytes) else {
                continue;
            };
            if !rec.work_dir.join("input.json").is_file() {
                let _ = fs::remove_file(&path);
                continue;
            }
            if !seen.insert(rec.job_id.clone()) {
                continue;
            }
            let (clips_done, clips_total) = count_work_dir_progress(&rec.work_dir);
            jobs.push(UnfinishedMotionJob {
                job_id: rec.job_id,
                motion_video_name: rec.motion_video_name,
                character_image_name: rec.character_image_name,
                output_dir: rec.output_dir.to_string_lossy().into_owned(),
                work_dir: rec.work_dir.to_string_lossy().into_owned(),
                clips_done,
                clips_total,
                model: rec.model,
                aspect_ratio: rec.aspect_ratio,
                updated_at_ms: rec.updated_at_ms,
                status_note: rec.status_note,
            });
        }
    }

    // Also include legacy AppData/motion-jobs/<uuid> directories if any exist.
    if let Ok(entries) = fs::read_dir(jobs_root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if Uuid::parse_str(name).is_err() || !seen.insert(name.to_string()) {
                continue;
            }
            let input_path = path.join("input.json");
            let Ok(bytes) = fs::read(&input_path) else {
                continue;
            };
            let Ok(input) = serde_json::from_slice::<MotionInput>(&bytes) else {
                continue;
            };
            let (clips_done, clips_total) = count_work_dir_progress(&path);
            let updated_at_ms = fs::metadata(&input_path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            jobs.push(UnfinishedMotionJob {
                job_id: name.to_string(),
                motion_video_name: file_display_name(&input.motion_video),
                character_image_name: file_display_name(&input.character_image),
                output_dir: input
                    .output_dir
                    .as_ref()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                work_dir: path.to_string_lossy().into_owned(),
                clips_done,
                clips_total,
                model: input.model.unwrap_or_else(|| "Omni 1.2 Flash".into()),
                aspect_ratio: input.aspect_ratio,
                updated_at_ms,
                status_note: "Saved".into(),
            });
        }
    }

    jobs.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    jobs
}

pub(crate) fn list_unfinished_jobs(app: &AppHandle) -> Result<Vec<UnfinishedMotionJob>, String> {
    let root = motion_jobs_root(app)?;
    Ok(list_unfinished_jobs_in_root(&root))
}

pub(crate) fn delete_unfinished_job(app: &AppHandle, job_id: &str) -> Result<bool, String> {
    let id = Uuid::parse_str(job_id.trim()).map_err(|_| "Invalid Motion Control job ID.")?;
    if matches!(RUNNING.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
        return Err("Cannot delete a Motion Control job while a job is running.".into());
    }
    let root = motion_jobs_root(app)?;
    Ok(cleanup_motion_job_artifacts(&root, id, None))
}

fn resolve_resume_work_dir(jobs_root: &Path, id: Uuid) -> Result<PathBuf, String> {
    let index_path = job_index_path(jobs_root, id);
    if let Ok(bytes) = fs::read(&index_path) {
        if let Ok(rec) = serde_json::from_slice::<MotionJobIndexRecord>(&bytes) {
            if rec.work_dir.join("input.json").is_file() {
                return Ok(rec.work_dir);
            }
        }
    }
    let legacy = legacy_job_folder(jobs_root, id);
    if legacy.join("input.json").is_file() {
        return Ok(legacy);
    }
    Err(format!("Saved Motion Control job {id} not found."))
}

pub(crate) fn resume(app: AppHandle, id: String) -> Result<String, String> {
    let id = Uuid::parse_str(id.trim()).map_err(|_| "Invalid job ID")?;
    let jobs_root = motion_jobs_root(&app)?;
    let folder = resolve_resume_work_dir(&jobs_root, id)?;
    let input: MotionInput =
        serde_json::from_slice(&fs::read(folder.join("input.json")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    execute(app, input, id, Some(folder), None)
}

fn execute(
    app: AppHandle,
    mut input: MotionInput,
    job_id: Uuid,
    resume_folder: Option<PathBuf>,
    tracker: Option<MotionProgressCallback>,
) -> Result<String, String> {
    let resume = resume_folder.is_some();
    // A panic in an earlier run poisons RUNNING; that must not block every later run.
    let _guard = match RUNNING.try_lock() {
        Ok(guard) => guard,
        Err(std::sync::TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        Err(std::sync::TryLockError::WouldBlock) => {
            return Err("A Motion Control job is already running".into())
        }
    };
    // Apply any cancellation that arrived before the run started, under the
    // same lock cancel_job() uses, so no request is lost.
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
            CANCEL.store(cancelled_early, std::sync::atomic::Ordering::Release);
            *active = Some(id);
        }
        Err(_) => CANCEL.store(false, std::sync::atomic::Ordering::Release),
    }
    let _active_guard = ActiveJobGuard;
    let override_default = match input.prompt_mode.as_deref().map(str::trim) {
        None | Some("") | Some("append") => false,
        Some("override") => {
            if input.prompt.trim().is_empty() {
                return Err("Enter a custom prompt when Override mode is selected".into());
            }
            true
        }
        Some(other) => return Err(format!("Unsupported promptMode '{other}'. Use 'append' or 'override'.")),
    };
    let prompt = super::motion_prompt::compose_with_mode(&input.prompt, override_default);
    if !matches!(input.aspect_ratio.as_str(), "9:16" | "16:9") {
        return Err("Select a supported aspect ratio".into());
    }
    let mut profiles = input.profile_order.clone();
    profiles.retain(|profile| profile != &input.profile_id);
    profiles.insert(0, input.profile_id.clone());
    let mut seen = HashSet::new();
    profiles.retain(|profile| seen.insert(profile.clone()));
    // Same exclusion list as Bulk Video / Flow Generation (Settings -> excluded Flow profiles).
    let excluded = crate::automation::bulk_settings::load_settings(&app)
        .map(|s| s.excluded_profile_ids)
        .unwrap_or_default();
    let profiles = filter_excluded_profiles(profiles, &excluded)?;
    *PROFILES.lock().map_err(|_| "Motion job state unavailable")? = profiles.clone();
    let _lease = ProfileLease;
    for profile in &profiles {
        crate::webview_manager::validate_automation_profile(&app, "flow", profile)?;
    }
    let character = local_file(&input.character_image).map_err(|err| format!("{err:?}"))?;
    let motion = local_file(&input.motion_video).map_err(|err| format!("{err:?}"))?;
    let output_dir = match input.output_dir.as_ref().filter(|p| !p.as_os_str().is_empty()) {
        Some(dir) => {
            if !dir.is_absolute() {
                return Err("Choose a valid existing output folder.".into());
            }
            dir.clone()
        }
        None => crate::automation::bulk_settings::load_motion_output_dir(&app)
            .unwrap_or(crate::download_settings::folder(&app)?.join("Motion Control")),
    };
    input.output_dir = Some(output_dir.clone());
    let saved_input = serde_json::to_vec(&input).map_err(|e| e.to_string())?;
    fs::create_dir_all(&output_dir).map_err(|err| format!("Cannot create Motion Control output folder: {err}"))?;
    let output = output_dir.join(format!("Motion-Control-{job_id}.mp4"));

    // Check write access before spending Flow credits.
    let probe = output_dir.join(format!(".{job_id}.write-check"));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|err| format!("Cannot write to Motion Control output folder: {err}"))?;
    fs::remove_file(&probe).map_err(|err| err.to_string())?;

    let (binary, _) = crate::ffmpeg::resolve(&app).ok_or(
        "FFmpeg is required. Select Install FFmpeg in Motion Control or Settings -> Dependencies.",
    )?;
    let jobs_root = motion_jobs_root(&app)?;
    let folder = resume_folder.unwrap_or_else(|| temp_job_folder(&output_dir, job_id));
    fs::create_dir_all(&folder).map_err(|err| err.to_string())?;
    if !resume {
        crate::atomic_store::write(&folder.join("input.json"), &saved_input)?;
    }

    let model_name = input
        .model
        .clone()
        .unwrap_or_else(|| "Omni 1.2 Flash".to_string());
    let mut index_record = MotionJobIndexRecord {
        job_id: job_id.to_string(),
        work_dir: folder.clone(),
        output_dir: output_dir.clone(),
        motion_video_name: file_display_name(&motion),
        character_image_name: file_display_name(&character),
        model: model_name.clone(),
        aspect_ratio: input.aspect_ratio.clone(),
        updated_at_ms: now_unix_ms(),
        status_note: "In progress".into(),
    };
    write_job_index(&jobs_root, &index_record);

    let mut completed: Vec<PathBuf> = if resume && folder.join("completed.json").exists() {
        serde_json::from_slice(&fs::read(folder.join("completed.json")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?
    } else {
        vec![]
    };
    if resume {
        // Recover a downloaded clip if the app stopped between download and checkpoint.
        loop {
            let seg_receipt = segment_receipt_path(&folder, completed.len() + 1);
            let legacy_receipt = folder.join(format!("motion-{}-{:05}.json", job_id.simple(), completed.len()));
            let receipt = if seg_receipt.exists() {
                seg_receipt
            } else if legacy_receipt.exists() {
                legacy_receipt
            } else {
                break;
            };
            let value: Value = serde_json::from_slice(&fs::read(receipt).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            if value["status"] == "downloaded" {
                let path = PathBuf::from(value["downloadPath"].as_str().ok_or("Saved download path missing")?);
                if path.parent() != Some(folder.as_path()) || !path.is_file() {
                    return Err("Saved clip is missing".into());
                }
                completed.push(path);
            } else {
                break;
            }
        }
    }

    let image_extension = character
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| {
            matches!(
                value.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp"
            )
        })
        .ok_or("Choose a PNG, JPG, or WebP character image")?;
    let short_id = &job_id.simple().to_string()[..8];
    let image = folder.join(format!("char-{short_id}.{image_extension}"));
    if !image.exists() {
        fs::copy(&character, &image).map_err(|error| error.to_string())?;
    }

    let model = input.model.as_deref().unwrap_or("Omni 1.2 Flash");
    let quality = match input.quality.as_deref().map(str::trim) {
        Some("360p") => "360p",
        Some("1080p") => "1080p",
        _ => "720p",
    };
    notify(
        &app,
        tracker.as_ref(),
        format!(
            "Starting Motion Control job (model {}, aspect ratio {})...",
            model, input.aspect_ratio
        ),
    );
    let mut flow_session = FlowSession::new(&app, &folder, tracker.clone());
    let result = motion_control::generate(
        &mut flow_session,
        &mut Ffmpeg(&folder, binary, job_id, input.smart_compress),
        MotionControlRequest {
            profile_ids: &profiles,
            prompt: &prompt,
            model,
            aspect_ratio: &input.aspect_ratio,
            quality,
            character_image: &image,
            motion_video: &motion,
            output: &output,
            preserve_audio: input.preserve_audio,
            completed_clips: &completed,
        },
    );
    drop(flow_session);

    match result {
        Ok(path) => {
            notify(
                &app,
                tracker.as_ref(),
                format!("Motion Control complete! Saved to {}", path.display()),
            );
            let _ = cleanup_motion_job_artifacts(&jobs_root, job_id, Some(&folder));
            Ok(path.to_string_lossy().into_owned())
        }
        Err(motion_control::MotionControlError::Generate {
            segment,
            completed_clips,
            source: AutomationError::ProfilesExhausted,
        }) => {
            index_record.updated_at_ms = now_unix_ms();
            index_record.status_note = format!("Out of credits before segment {segment}");
            write_job_index(&jobs_root, &index_record);
            Err(format!(
                "Flow profiles ran out of credits before segment {segment}. {} completed clip(s) kept in {}. Resume job: {job_id}",
                completed_clips.len(),
                folder.display()
            ))
        }
        Err(motion_control::MotionControlError::Generate {
            segment,
            completed_clips,
            source: AutomationError::LoginRequired,
        }) => {
            index_record.updated_at_ms = now_unix_ms();
            index_record.status_note = format!("Sign-in required at segment {segment}");
            write_job_index(&jobs_root, &index_record);
            Err(format!(
                "Google Flow requests sign-in for segment {segment}. Open the selected Flow profile and confirm it reaches the Projects page, then retry. {} completed clip(s) kept in {}. Resume job: {job_id}",
                completed_clips.len(),
                folder.display()
            ))
        }
        Err(error) => {
            index_record.updated_at_ms = now_unix_ms();
            index_record.status_note = match &error {
                motion_control::MotionControlError::Generate {
                    source: AutomationError::Cancelled,
                    ..
                }
                | motion_control::MotionControlError::Finish {
                    source: AutomationError::Cancelled,
                    ..
                }
                | motion_control::MotionControlError::Prepare(AutomationError::Cancelled) => {
                    "Cancelled".into()
                }
                _ => "Failed (resumable)".into(),
            };
            write_job_index(&jobs_root, &index_record);
            Err(format!(
                "{error:?}. Working folder: {}. Resume job: {job_id}",
                folder.display()
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn excluded_flow_profiles_are_skipped_in_order() {
        let profiles = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        assert_eq!(
            super::filter_excluded_profiles(profiles.clone(), &["B".to_string()]).unwrap(),
            vec!["a".to_string(), "c".to_string()]
        );
        assert_eq!(super::filter_excluded_profiles(profiles.clone(), &[]).unwrap(), profiles);
        assert!(super::filter_excluded_profiles(
            vec!["a".to_string()],
            &["a".to_string()]
        )
        .is_err());
    }

    use super::*;
    use crate::automation::motion_control::MotionMedia;

    fn find_ffmpeg_on_path() -> Option<PathBuf> {
        let path = std::env::var_os("PATH")?;
        std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join("ffmpeg.exe"))
            .find(|p| p.is_file())
    }

    #[test]
    fn balanced_segments_split_evenly_under_10_seconds() {
        let segs_25 = compute_balanced_segments(25.0).unwrap();
        assert_eq!(segs_25.len(), 3);
        for (start, end) in &segs_25 {
            let d = end - start;
            assert!(d > 8.0 && d <= 10.0, "unexpected segment duration {d}");
        }
        assert_eq!(segs_25[0].0, 0.0);
        assert_eq!(segs_25[2].1, 25.0);

        let segs_7 = compute_balanced_segments(7.5).unwrap();
        assert_eq!(segs_7, vec![(0.0, 7.5)]);

        assert!(compute_balanced_segments(0.05).is_err());
    }

    #[test]
    fn computes_target_duration_for_omni_models() {
        assert_eq!(compute_target_duration(7.60, "Omni 1.2 Flash"), 8);
        assert_eq!(compute_target_duration(6.001, "Omni 1.2 Flash"), 6);
        assert_eq!(compute_target_duration(3.2, "Omni 1.2 Flash"), 4);
        assert_eq!(compute_target_duration(2.1, "Omni 1.2 Flash"), 3);
        assert_eq!(compute_target_duration(10.0, "Omni 1.2 Flash"), 10);
    }

    #[test]
    fn identifies_flow_credit_errors() {
        assert!(is_credit_error("Not enough credits"));
        assert!(is_credit_error("Insufficient Google Flow credits"));
        assert!(is_credit_error("Kredit tidak mencukupi"));
        assert!(is_credit_error("Quota exceeded"));
        assert!(!is_credit_error("Policy violation detected"));
    }

    #[test]
    fn parses_ffmpeg_probe_output_for_video_and_audio() {
        let sample = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'input.mp4':
  Duration: 00:00:25.40, start: 0.000000, bitrate: 1500 kb/s
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p(tv, progressive), 1080x1920 [SAR 1:1 DAR 9:16], 30 fps
  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp, 128 kb/s";
        let probed = parse_ffmpeg_probe(sample).unwrap();
        assert!((probed.duration_secs - 25.4).abs() < 0.001);
        assert_eq!(probed.width, 1080);
        assert_eq!(probed.height, 1920);
        assert!(probed.has_audio);

        let silent = "\
  Duration: 00:00:08.00, start: 0.000000
  Stream #0:0: Video: h264, yuv420p, 720x1280, 30 fps";
        let probed_silent = parse_ffmpeg_probe(silent).unwrap();
        assert!(!probed_silent.has_audio);
        assert_eq!(probed_silent.width, 720);
        assert_eq!(probed_silent.height, 1280);
    }

    #[test]
    fn parses_new_and_legacy_segment_csv() {
        let id = Uuid::new_v4();
        let legacy = id.simple().to_string();
        let short = legacy[..8].to_string();
        let csv = format!(
            "seg01-{short}.mp4,0.000000,8.333333\nseg02-{short}.mp4,8.333333,16.666667\n"
        );
        let parsed = parse_segment_csv(&csv, &short, &legacy).unwrap();
        assert_eq!(parsed.len(), 2);
        assert!((parsed[0].1 - 8.333333).abs() < 0.0001);

        let csv_legacy = format!("motion-{legacy}-00000.mp4,0.0,10.0\n");
        let parsed_legacy = parse_segment_csv(&csv_legacy, &short, &legacy).unwrap();
        assert_eq!(parsed_legacy.len(), 1);
    }

    #[test]
    fn smart_compress_and_tolerance_reduce_segment_count() {
        let (norm_10_2, factor_10_2) =
            ffmpeg_segments::compute_segments_with_mode(10.2, false).unwrap();
        assert_eq!(norm_10_2.len(), 1);
        assert!(factor_10_2 > 1.0 && factor_10_2 < 1.05);

        let (norm_15, _) = ffmpeg_segments::compute_segments_with_mode(15.0, false).unwrap();
        assert_eq!(norm_15.len(), 2);
        let (comp_15, factor_15) = ffmpeg_segments::compute_segments_with_mode(15.0, true).unwrap();
        assert_eq!(comp_15.len(), 1);
        assert!(factor_15 > 1.45 && factor_15 <= 1.55);

        let (comp_22, factor_22) = ffmpeg_segments::compute_segments_with_mode(22.0, true).unwrap();
        assert_eq!(comp_22.len(), 2);
        assert!(factor_22 > 1.05 && factor_22 <= 1.15);
    }

    #[test]
    fn real_ffmpeg_prepare_and_finish_with_audio_and_mismatched_clips() {
        let Some(ffmpeg_bin) = find_ffmpeg_on_path() else {
            return;
        };
        let work = std::env::temp_dir().join(format!("flowpilot-ffmpeg-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&work).unwrap();
        let id = Uuid::new_v4();
        let ff = Ffmpeg(&work, ffmpeg_bin, id, false);

        // Build a 12-second 360x640 test reference video with 440Hz sine audio
        let ref_video = work.join("source.mp4");
        ff.run(&[
            "-f", "lavfi", "-i", "color=c=blue:s=360x640:r=30:d=12",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=12",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            ref_video.to_str().unwrap(),
        ])
        .unwrap();

        let mut media = Ffmpeg(&work, ff.1.clone(), id, false);
        let segs = media.prepare(&ref_video, "Omni 1.2 Flash").unwrap();
        assert_eq!(segs.len(), 2); // 12s -> 2 balanced segments of 6s each

        // Simulate Flow returning mismatched resolutions & slightly shorter duration on clip 2
        let clip1 = work.join("clip-1.mp4");
        let clip2 = work.join("clip-2.mp4");
        ff.run(&[
            "-f", "lavfi", "-i", "color=c=red:s=720x1280:r=24:d=6.2",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", clip1.to_str().unwrap(),
        ])
        .unwrap();
        ff.run(&[
            "-f", "lavfi", "-i", "color=c=green:s=540x960:r=30:d=5.1",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", clip2.to_str().unwrap(),
        ])
        .unwrap();

        let final_out = work.join("final-out.mp4");
        media.finish(&[clip1, clip2], Some(&ref_video), &final_out).unwrap();
        assert!(final_out.is_file());
        let final_probe = ff.probe_video(&final_out).unwrap();
        assert!(final_probe.has_audio);
        assert_eq!(final_probe.width, 720);
        assert_eq!(final_probe.height, 1280);
        assert!((final_probe.duration_secs - 12.0).abs() < 0.3);

        // Also test silent finish when reference has no audio
        let silent_ref = work.join("silent.mp4");
        ff.run(&[
            "-f", "lavfi", "-i", "color=c=black:s=360x640:r=30:d=12",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", silent_ref.to_str().unwrap(),
        ])
        .unwrap();
        let silent_out = work.join("final-silent.mp4");
        media.finish(&[work.join("clip-1.mp4"), work.join("clip-2.mp4")], Some(&silent_ref), &silent_out).unwrap();
        let silent_probe = ff.probe_video(&silent_out).unwrap();
        assert!(!silent_probe.has_audio);

        let _ = fs::remove_dir_all(&work);
    }

    #[test]
    fn unfinished_motion_jobs_store_temp_in_output_dir_and_cleanup_completely() {
        let base = std::env::temp_dir().join(format!("flowpilot-motion-temp-test-{}", Uuid::new_v4()));
        let jobs_root = base.join("motion-jobs");
        let output_dir = base.join("out");
        fs::create_dir_all(&output_dir).unwrap();

        let id = Uuid::new_v4();
        let work_dir = temp_job_folder(&output_dir, id);
        fs::create_dir_all(&work_dir).unwrap();
        fs::write(work_dir.join("input.json"), br#"{"profileId":"p1","profileOrder":["p1"],"characterImage":"c.png","motionVideo":"m.mp4","prompt":"","aspectRatio":"9:16","preserveAudio":true}"#).unwrap();
        fs::write(work_dir.join("reference-segments.csv"), "seg1.mp4,0,5\nseg2.mp4,5,10\n").unwrap();
        fs::write(work_dir.join("completed.json"), br#"["clip-1.mp4"]"#).unwrap();

        let record = MotionJobIndexRecord {
            job_id: id.to_string(),
            work_dir: work_dir.clone(),
            output_dir: output_dir.clone(),
            motion_video_name: "dance.mp4".into(),
            character_image_name: "hero.png".into(),
            model: "Omni 1.2 Flash".into(),
            aspect_ratio: "9:16".into(),
            updated_at_ms: 123456,
            status_note: "Cancelled".into(),
        };
        write_job_index(&jobs_root, &record);

        let listed = list_unfinished_jobs_in_root(&jobs_root);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].job_id, id.to_string());
        assert_eq!(listed[0].clips_done, 1);
        assert_eq!(listed[0].clips_total, 2);
        assert_eq!(listed[0].motion_video_name, "dance.mp4");
        assert_eq!(resolve_resume_work_dir(&jobs_root, id).unwrap(), work_dir);

        // Deleting/completing the job removes both work_dir, empty .motion-temp, and index file.
        assert!(cleanup_motion_job_artifacts(&jobs_root, id, None));
        assert!(!work_dir.exists());
        assert!(!output_dir.join(MOTION_TEMP_DIR_NAME).exists());
        assert!(!job_index_path(&jobs_root, id).exists());
        assert!(list_unfinished_jobs_in_root(&jobs_root).is_empty());

        let _ = fs::remove_dir_all(&base);
    }
}