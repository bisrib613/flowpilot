use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[cfg(windows)]
use tauri::AppHandle;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[cfg(windows)]
use super::lease::ProfileLeaseManager;

pub(crate) const MAX_RECENT_LOGS: usize = 50;
const MAX_RETAINED_JOBS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum JobKind {
    BulkVideo,
    MotionControl,
    FlowBatch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum JobStatus {
    Queued,
    Running,
    Done,
    Error,
    Cancelled,
}

impl JobStatus {
    pub(crate) fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Error | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JobRecord {
    pub(crate) job_id: String,
    pub(crate) kind: JobKind,
    pub(crate) status: JobStatus,
    pub(crate) phase: String,
    pub(crate) progress_percent: u8,
    pub(crate) recent_logs: Vec<String>,
    pub(crate) output_path: Option<String>,
    #[serde(default)]
    pub(crate) output_dir: Option<String>,
    #[serde(default)]
    pub(crate) output_paths: Vec<String>,
    pub(crate) error: Option<String>,
    pub(crate) cancel_requested: bool,
    pub(crate) created_at_ms: u64,
    pub(crate) updated_at_ms: u64,
}

#[derive(Default)]
pub(crate) struct JobRegistry {
    jobs: Mutex<HashMap<String, JobEntry>>,
}

struct JobEntry {
    record: JobRecord,
    logs: VecDeque<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[allow(dead_code)]
impl JobRegistry {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn create_job(
        &self,
        kind: JobKind,
        initial_phase: impl Into<String>,
    ) -> Result<JobRecord, String> {
        self.create_job_with_id(Uuid::new_v4().to_string(), kind, initial_phase)
    }

    /// Creates and registers a new queued job with a caller-supplied `job_id`,
    /// rejecting duplicate IDs or concurrent active jobs of the same `JobKind`.
    pub(crate) fn create_job_with_id(
        &self,
        job_id: impl Into<String>,
        kind: JobKind,
        initial_phase: impl Into<String>,
    ) -> Result<JobRecord, String> {
        let job_id = job_id.into();
        if job_id.trim().is_empty() {
            return Err("Job ID cannot be empty.".into());
        }

        let mut map = self
            .jobs
            .lock()
            .map_err(|_| "Job registry lock is unavailable.".to_string())?;

        if let Some((active_id, _)) = map.iter().find(|(_, entry)| {
            entry.record.kind == kind && !entry.record.status.is_terminal()
        }) {
            let label = match kind {
                JobKind::BulkVideo => "Bulk Video",
                JobKind::MotionControl => "Motion Control",
                JobKind::FlowBatch => "Flow Batch",
            };
            return Err(format!(
                "A {label} job is already active (job_id: {active_id}). Wait for it to finish or cancel it first."
            ));
        }

        if map.contains_key(&job_id) {
            return Err(format!("Job ID '{job_id}' already exists."));
        }

        Self::prune_finished_locked(&mut map);

        let ts = now_ms();
        let record = JobRecord {
            job_id: job_id.clone(),
            kind,
            status: JobStatus::Queued,
            phase: initial_phase.into(),
            progress_percent: 0,
            recent_logs: Vec::new(),
            output_path: None,
            output_dir: None,
            output_paths: Vec::new(),
            error: None,
            cancel_requested: false,
            created_at_ms: ts,
            updated_at_ms: ts,
        };
        map.insert(
            job_id,
            JobEntry {
                record: record.clone(),
                logs: VecDeque::with_capacity(MAX_RECENT_LOGS),
            },
        );
        Ok(record)
    }

    fn prune_finished_locked(map: &mut HashMap<String, JobEntry>) {
        if map.len() < MAX_RETAINED_JOBS {
            return;
        }
        let mut finished: Vec<(String, u64)> = map
            .iter()
            .filter(|(_, entry)| entry.record.status.is_terminal())
            .map(|(id, entry)| (id.clone(), entry.record.updated_at_ms))
            .collect();
        finished.sort_by_key(|(_, updated)| *updated);
        let to_remove = map.len().saturating_sub(MAX_RETAINED_JOBS - 1);
        for (id, _) in finished.into_iter().take(to_remove) {
            map.remove(&id);
        }
    }

    pub(crate) fn get(&self, job_id: &str) -> Option<JobRecord> {
        let map = self.jobs.lock().ok()?;
        map.get(job_id).map(|entry| entry.record.clone())
    }

    pub(crate) fn list(&self) -> Vec<JobRecord> {
        let Ok(map) = self.jobs.lock() else {
            return Vec::new();
        };
        let mut rows: Vec<JobRecord> = map.values().map(|entry| entry.record.clone()).collect();
        rows.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        rows
    }

    pub(crate) fn is_cancel_requested(&self, job_id: &str) -> bool {
        let Ok(map) = self.jobs.lock() else {
            return false;
        };
        map.get(job_id)
            .is_some_and(|entry| entry.record.cancel_requested)
    }

    pub(crate) fn mark_running(&self, job_id: &str, phase: impl Into<String>) {
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            if entry.record.status.is_terminal() {
                return;
            }
            entry.record.status = JobStatus::Running;
            entry.record.phase = phase.into();
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn append_log(&self, job_id: &str, log_line: impl Into<String>) {
        let line = log_line.into();
        if line.trim().is_empty() {
            return;
        }
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            Self::push_log_locked(entry, line);
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn set_output_dir(&self, job_id: &str, dir: impl Into<String>) {
        let dir_str = dir.into();
        if dir_str.trim().is_empty() {
            return;
        }
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            entry.record.output_dir = Some(dir_str);
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn add_output_path(&self, job_id: &str, path: impl Into<String>) {
        let path_str = path.into();
        if path_str.trim().is_empty() {
            return;
        }
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            if !entry.record.output_paths.iter().any(|existing| existing == &path_str) {
                entry.record.output_paths.push(path_str);
                entry.record.updated_at_ms = now_ms();
            }
        }
    }

    pub(crate) fn update_progress(
        &self,
        job_id: &str,
        phase: impl Into<String>,
        progress_percent: Option<u8>,
        log_line: Option<String>,
    ) {
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            if entry.record.status.is_terminal() {
                return;
            }
            entry.record.status = JobStatus::Running;
            let phase_str = phase.into();
            if !phase_str.is_empty() {
                entry.record.phase = phase_str;
            }
            if let Some(pct) = progress_percent {
                entry.record.progress_percent = pct.min(99);
            }
            if let Some(line) = log_line {
                if !line.trim().is_empty() {
                    Self::push_log_locked(entry, line);
                }
            }
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn mark_done(
        &self,
        job_id: &str,
        output_path: impl Into<String>,
        log_line: Option<String>,
    ) {
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            entry.record.status = JobStatus::Done;
            entry.record.phase = "done".into();
            entry.record.progress_percent = 100;
            entry.record.output_path = Some(output_path.into());
            entry.record.error = None;
            if let Some(line) = log_line {
                if !line.trim().is_empty() {
                    Self::push_log_locked(entry, line);
                }
            }
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn mark_error(&self, job_id: &str, error: impl Into<String>) {
        let err_msg = error.into();
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            entry.record.status = JobStatus::Error;
            entry.record.phase = "error".into();
            entry.record.error = Some(err_msg.clone());
            Self::push_log_locked(entry, format!("Error: {err_msg}"));
            entry.record.updated_at_ms = now_ms();
        }
    }

    pub(crate) fn mark_cancelled(&self, job_id: &str, log_line: Option<String>) {
        let Ok(mut map) = self.jobs.lock() else {
            return;
        };
        if let Some(entry) = map.get_mut(job_id) {
            entry.record.status = JobStatus::Cancelled;
            entry.record.phase = "cancelled".into();
            entry.record.cancel_requested = true;
            entry.record.error = Some("Job was cancelled.".into());
            if let Some(line) = log_line {
                if !line.trim().is_empty() {
                    Self::push_log_locked(entry, line);
                }
            }
            entry.record.updated_at_ms = now_ms();
        }
    }

    /// Marks `cancel_requested = true` on `job_id` and transitions `Queued` jobs
    /// directly to `Cancelled`. Callers should also trigger runtime cancel flags.
    pub(crate) fn request_cancel(&self, job_id: &str) -> Result<JobRecord, String> {
        let mut map = self
            .jobs
            .lock()
            .map_err(|_| "Job registry lock is unavailable.".to_string())?;
        let entry = map
            .get_mut(job_id)
            .ok_or_else(|| format!("Job '{job_id}' was not found."))?;
        if entry.record.status.is_terminal() {
            return Ok(entry.record.clone());
        }
        entry.record.cancel_requested = true;
        if entry.record.status == JobStatus::Queued {
            entry.record.status = JobStatus::Cancelled;
            entry.record.phase = "cancelled".into();
            entry.record.error = Some("Job was cancelled before starting.".into());
        } else {
            entry.record.phase = "cancelling".into();
        }
        Self::push_log_locked(entry, "Cancellation requested.".into());
        entry.record.updated_at_ms = now_ms();
        Ok(entry.record.clone())
    }

    fn push_log_locked(entry: &mut JobEntry, line: String) {
        if entry.logs.len() >= MAX_RECENT_LOGS {
            entry.logs.pop_front();
        }
        entry.logs.push_back(line);
        entry.record.recent_logs = entry.logs.iter().cloned().collect();
    }

    #[cfg(windows)]
    pub(crate) fn spawn_bulk_job(
        self: &Arc<Self>,
        app: AppHandle,
        job_id: String,
        input: crate::automation::bulk_runtime::BulkVideoInput,
        leases: Arc<ProfileLeaseManager>,
    ) -> Result<JobRecord, String> {
        let mut record = self.create_job_with_id(job_id.clone(), JobKind::BulkVideo, "queued")?;
        if let Ok((proj, _)) = crate::automation::bulk_project::load_project_file(&input.json_path)
        {
            let proj_dir = crate::automation::bulk_project::resolve_project_output_dir(
                &input.output_dir,
                &proj.project_name,
            );
            let proj_dir_str = proj_dir.to_string_lossy().into_owned();
            self.set_output_dir(&job_id, proj_dir_str);
            if let Some(updated) = self.get(&job_id) {
                record = updated;
            }
        }
        let registry = self.clone();

        tauri::async_runtime::spawn(async move {
            registry.mark_running(&job_id, "acquiring_leases");
            let mut profile_ids = input.profile_order.clone();
            if !input.profile_id.is_empty() {
                profile_ids.push(input.profile_id.clone());
            }

            let cancel_registry = registry.clone();
            let cancel_job_id = job_id.clone();
            let _lease_guards = match leases
                .acquire_many_cancellable(&app, "flow", &profile_ids, move || {
                    cancel_registry.is_cancel_requested(&cancel_job_id)
                })
                .await
            {
                Ok(guards) => guards,
                Err(err) => {
                    crate::automation::bulk_runtime::clear_pending_cancel(&job_id);
                    if registry.is_cancel_requested(&job_id) {
                        registry.mark_cancelled(&job_id, Some("Bulk Video job cancelled before launch.".into()));
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                    return;
                }
            };

            if registry.is_cancel_requested(&job_id) {
                crate::automation::bulk_runtime::clear_pending_cancel(&job_id);
                registry.mark_cancelled(&job_id, Some("Bulk Video job cancelled before launch.".into()));
                return;
            }

            registry.update_progress(
                &job_id,
                "setup",
                Some(2),
                Some("Starting Bulk Video job...".into()),
            );

            let tracker_registry = registry.clone();
            let tracker_job_id = job_id.clone();
            let output_registry = registry.clone();
            let output_job_id = job_id.clone();
            let parsed_uuid = Uuid::parse_str(&job_id).ok();
            let worker_app = app.clone();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                crate::automation::bulk_runtime::run_with_callbacks(
                    worker_app,
                    parsed_uuid,
                    input,
                    move |phase, assets_done, assets_total, videos_done, videos_total, message| {
                        let pct = compute_bulk_progress(
                            phase,
                            assets_done,
                            assets_total,
                            videos_done,
                            videos_total,
                        );
                        tracker_registry.update_progress(
                            &tracker_job_id,
                            phase,
                            pct,
                            Some(message.to_string()),
                        );
                    },
                    move |merged_path| {
                        output_registry.add_output_path(&output_job_id, merged_path);
                    },
                )
            })
            .await;

            match outcome {
                Ok(Ok(output_path)) => {
                    registry.mark_done(
                        &job_id,
                        output_path,
                        Some("Bulk Video job completed.".into()),
                    );
                }
                Ok(Err(err)) => {
                    if registry.is_cancel_requested(&job_id) || err.contains("Cancelled") {
                        registry.mark_cancelled(&job_id, Some(err));
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                }
                Err(join_err) => {
                    registry.mark_error(&job_id, format!("Bulk Video task panicked: {join_err}"));
                }
            }
        });

        Ok(record)
    }

    #[cfg(windows)]
    pub(crate) fn spawn_motion_job(
        self: &Arc<Self>,
        app: AppHandle,
        input: crate::automation::motion_runtime::MotionInput,
        leases: Arc<ProfileLeaseManager>,
    ) -> Result<JobRecord, String> {
        let record = self.create_job(JobKind::MotionControl, "queued")?;
        let job_id = record.job_id.clone();
        let registry = self.clone();

        tauri::async_runtime::spawn(async move {
            registry.mark_running(&job_id, "acquiring_leases");
            let mut profile_ids = input.profile_order.clone();
            if !input.profile_id.is_empty() {
                profile_ids.push(input.profile_id.clone());
            }

            let cancel_registry = registry.clone();
            let cancel_job_id = job_id.clone();
            let _lease_guards = match leases
                .acquire_many_cancellable(&app, "flow", &profile_ids, move || {
                    cancel_registry.is_cancel_requested(&cancel_job_id)
                })
                .await
            {
                Ok(guards) => guards,
                Err(err) => {
                    crate::automation::motion_runtime::clear_pending_cancel(&job_id);
                    if registry.is_cancel_requested(&job_id) {
                        registry.mark_cancelled(
                            &job_id,
                            Some("Motion Control job cancelled before launch.".into()),
                        );
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                    return;
                }
            };

            if registry.is_cancel_requested(&job_id) {
                crate::automation::motion_runtime::clear_pending_cancel(&job_id);
                registry.mark_cancelled(
                    &job_id,
                    Some("Motion Control job cancelled before launch.".into()),
                );
                return;
            }

            registry.update_progress(
                &job_id,
                "setup",
                Some(2),
                Some("Starting Motion Control job...".into()),
            );

            let tracker_registry = registry.clone();
            let tracker_job_id = job_id.clone();
            let worker_app = app.clone();
            let parsed_uuid = Uuid::parse_str(&job_id).ok();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                crate::automation::motion_runtime::run_with_tracker(
                    worker_app,
                    parsed_uuid,
                    input,
                    move |message| {
                        let (phase, pct) = infer_motion_progress(message);
                        tracker_registry.update_progress(
                            &tracker_job_id,
                            phase,
                            pct,
                            Some(message.to_string()),
                        );
                    },
                )
            })
            .await;

            match outcome {
                Ok(Ok(output_path)) => {
                    registry.mark_done(
                        &job_id,
                        output_path,
                        Some("Motion Control job completed.".into()),
                    );
                }
                Ok(Err(err)) => {
                    if registry.is_cancel_requested(&job_id) || err.contains("Cancelled") {
                        registry.mark_cancelled(&job_id, Some(err));
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                }
                Err(join_err) => {
                    registry.mark_error(
                        &job_id,
                        format!("Motion Control task panicked: {join_err}"),
                    );
                }
            }
        });

        Ok(record)
    }

    /// Runs `batch_runtime` (image batch over inline rows) as a background job.
    /// Progress comes from the runtime's `batch-progress` / `batch-output`
    /// events; only one batch can run at a time, so every event belongs to it.
    #[cfg(windows)]
    pub(crate) fn spawn_flow_batch_job(
        self: &Arc<Self>,
        app: AppHandle,
        input: crate::automation::batch_runtime::BatchRunInput,
        output_dir: String,
        leases: Arc<ProfileLeaseManager>,
    ) -> Result<JobRecord, String> {
        use tauri::Listener;

        let record = self.create_job(JobKind::FlowBatch, "queued")?;
        let job_id = record.job_id.clone();
        self.set_output_dir(&job_id, output_dir);
        let record = self.get(&job_id).unwrap_or(record);
        let registry = self.clone();

        tauri::async_runtime::spawn(async move {
            registry.mark_running(&job_id, "acquiring_leases");
            let profile_ids: Vec<String> =
                match crate::automation::batch_runtime::ordered_flow_profiles(&app, input.start_profile_id.trim()) {
                    Ok(list) => list.into_iter().map(|(id, _)| id).collect(),
                    Err(err) => {
                        registry.mark_error(&job_id, err);
                        return;
                    }
                };

            let cancel_registry = registry.clone();
            let cancel_job_id = job_id.clone();
            let _lease_guards = match leases
                .acquire_many_cancellable(&app, "flow", &profile_ids, move || {
                    cancel_registry.is_cancel_requested(&cancel_job_id)
                })
                .await
            {
                Ok(guards) => guards,
                Err(err) => {
                    if registry.is_cancel_requested(&job_id) {
                        registry.mark_cancelled(&job_id, Some("Flow Batch job cancelled before launch.".into()));
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                    return;
                }
            };
            if registry.is_cancel_requested(&job_id) {
                registry.mark_cancelled(&job_id, Some("Flow Batch job cancelled before launch.".into()));
                return;
            }
            registry.update_progress(&job_id, "setup", Some(2), Some("Starting Flow Batch job...".into()));

            let progress_registry = registry.clone();
            let progress_job_id = job_id.clone();
            let progress_listener = app.listen("batch-progress", move |event| {
                let Ok(payload) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
                    return;
                };
                let done = payload["done"].as_u64().unwrap_or(0);
                let total = payload["total"].as_u64().unwrap_or(0).max(1);
                let pct = ((done.min(total) * 100) / total) as u8;
                let phase = payload["phase"].as_str().unwrap_or("running").to_string();
                let message = payload["message"].as_str().map(str::to_string);
                if phase == "done" || phase == "cancelled" {
                    progress_registry.append_log(&progress_job_id, message.unwrap_or_default());
                } else {
                    progress_registry.update_progress(&progress_job_id, phase, Some(pct.max(2)), message);
                }
            });
            let output_registry = registry.clone();
            let output_job_id = job_id.clone();
            let output_listener = app.listen("batch-output", move |event| {
                if let Ok(path) = serde_json::from_str::<String>(event.payload()) {
                    output_registry.add_output_path(&output_job_id, path);
                }
            });

            let worker_app = app.clone();
            let outcome = tauri::async_runtime::spawn_blocking(move || {
                crate::automation::batch_runtime::run(worker_app, input)
            })
            .await;
            app.unlisten(progress_listener);
            app.unlisten(output_listener);

            match outcome {
                Ok(Ok(summary)) => {
                    let line = format!(
                        "Flow Batch finished: {}/{} succeeded, {} skipped, {} failed.",
                        summary.succeeded, summary.total, summary.skipped, summary.failed
                    );
                    if registry.is_cancel_requested(&job_id) {
                        registry.mark_cancelled(&job_id, Some(line));
                    } else if summary.succeeded == 0 && summary.skipped == 0 && summary.failed > 0 {
                        let reasons: Vec<String> = summary
                            .failed_lines
                            .iter()
                            .take(5)
                            .map(|f| format!("item {}: {}", f.line, f.reason))
                            .collect();
                        registry.mark_error(&job_id, format!("{line} {}", reasons.join("; ")));
                    } else {
                        for failed in &summary.failed_lines {
                            registry.append_log(&job_id, format!("Item {} failed: {}", failed.line, failed.reason));
                        }
                        registry.mark_done(&job_id, summary.output_dir.clone(), Some(line));
                    }
                }
                Ok(Err(err)) => {
                    if registry.is_cancel_requested(&job_id) || err.contains("Cancelled") {
                        registry.mark_cancelled(&job_id, Some(err));
                    } else {
                        registry.mark_error(&job_id, err);
                    }
                }
                Err(join_err) => {
                    registry.mark_error(&job_id, format!("Flow Batch task panicked: {join_err}"));
                }
            }
        });

        Ok(record)
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn compute_bulk_progress(
    phase: &str,
    assets_done: usize,
    assets_total: usize,
    videos_done: usize,
    videos_total: usize,
) -> Option<u8> {
    match phase {
        "setup" => Some(2),
        "assets" => {
            if assets_total == 0 {
                Some(40)
            } else {
                let ratio = (assets_done.min(assets_total) * 35) / assets_total;
                Some((5 + ratio) as u8)
            }
        }
        "videos" => {
            let base = if assets_total > 0 { 40usize } else { 5usize };
            let span = 92usize - base;
            if videos_total == 0 {
                Some(92)
            } else {
                let ratio = (videos_done.min(videos_total) * span) / videos_total;
                Some((base + ratio) as u8)
            }
        }
        "merge" => Some(95),
        "done" => Some(99), // mark_done sets 100 along with output_path
        _ => None,
    }
}

#[cfg(windows)]
fn infer_motion_progress(message: &str) -> (&'static str, Option<u8>) {
    let lower = message.to_ascii_lowercase();
    if lower.contains("complete") || lower.contains("saved to") {
        ("merge", Some(99))
    } else if lower.contains("merg") || lower.contains("assembling") || lower.contains("audio") {
        ("merge", Some(92))
    } else if lower.contains("segment") {
        ("segments", Some(50))
    } else if lower.contains("prepar") || lower.contains("split") {
        ("prepare", Some(12))
    } else {
        ("running", None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifecycle_and_capped_logs_and_cancellation() {
        let registry = JobRegistry::new();
        let created = registry.create_job(JobKind::BulkVideo, "queued").unwrap();
        assert_eq!(created.status, JobStatus::Queued);
        assert_eq!(created.progress_percent, 0);

        // Concurrent job of the same kind is rejected while active
        assert!(registry.create_job(JobKind::BulkVideo, "queued").is_err());
        // Different job kind can coexist
        let motion = registry.create_job(JobKind::MotionControl, "queued").unwrap();
        assert_eq!(motion.status, JobStatus::Queued);

        registry.mark_running(&created.job_id, "assets");
        for i in 0..(MAX_RECENT_LOGS + 15) {
            registry.update_progress(
                &created.job_id,
                "assets",
                Some(25),
                Some(format!("log line {i}")),
            );
        }

        let mid = registry.get(&created.job_id).unwrap();
        assert_eq!(mid.status, JobStatus::Running);
        assert_eq!(mid.progress_percent, 25);
        assert_eq!(mid.recent_logs.len(), MAX_RECENT_LOGS);
        assert_eq!(mid.recent_logs.first().unwrap(), "log line 15");
        assert_eq!(
            mid.recent_logs.last().unwrap(),
            &format!("log line {}", MAX_RECENT_LOGS + 14)
        );

        let cancel_req = registry.request_cancel(&created.job_id).unwrap();
        assert!(cancel_req.cancel_requested);
        assert_eq!(cancel_req.phase, "cancelling");

        registry.mark_cancelled(&created.job_id, Some("Stopped cleanly.".into()));
        let after_cancel = registry.get(&created.job_id).unwrap();
        assert_eq!(after_cancel.status, JobStatus::Cancelled);

        // Once terminal, another bulk job can be created
        let next_bulk = registry.create_job(JobKind::BulkVideo, "queued").unwrap();
        let queued_cancel = registry.request_cancel(&next_bulk.job_id).unwrap();
        assert_eq!(queued_cancel.status, JobStatus::Cancelled);

        registry.mark_done(&motion.job_id, r"D:\Out\motion.mp4", Some("Done!".into()));
        let done = registry.get(&motion.job_id).unwrap();
        assert_eq!(done.status, JobStatus::Done);
        assert_eq!(done.progress_percent, 100);
        assert_eq!(done.output_path.as_deref(), Some(r"D:\Out\motion.mp4"));
    }

    #[test]
    fn bulk_progress_percentage_advances_monotonically() {
        assert_eq!(compute_bulk_progress("setup", 0, 2, 0, 2), Some(2));
        assert_eq!(compute_bulk_progress("assets", 0, 2, 0, 2), Some(5));
        assert_eq!(compute_bulk_progress("assets", 1, 2, 0, 2), Some(22));
        assert_eq!(compute_bulk_progress("assets", 2, 2, 0, 2), Some(40));
        assert_eq!(compute_bulk_progress("videos", 2, 2, 1, 2), Some(66));
        assert_eq!(compute_bulk_progress("videos", 2, 2, 2, 2), Some(92));
        assert_eq!(compute_bulk_progress("merge", 2, 2, 2, 2), Some(95));
    }

    #[test]
    fn tracks_live_output_dir_and_deduplicated_episode_output_paths() {
        let registry = JobRegistry::new();
        let created = registry.create_job(JobKind::BulkVideo, "queued").unwrap();
        assert_eq!(created.output_dir, None);
        assert!(created.output_paths.is_empty());

        registry.set_output_dir(&created.job_id, r"D:\Out\THE WRONG NUMBER");
        registry.add_output_path(
            &created.job_id,
            r"D:\Out\THE WRONG NUMBER\Episode 01 - WRONG NUMBER.mp4",
        );
        registry.add_output_path(
            &created.job_id,
            r"D:\Out\THE WRONG NUMBER\Episode 01 - WRONG NUMBER.mp4",
        );
        registry.add_output_path(
            &created.job_id,
            r"D:\Out\THE WRONG NUMBER\Episode 02 - MY FAVORITE STRANGER.mp4",
        );

        let updated = registry.get(&created.job_id).unwrap();
        assert_eq!(
            updated.output_dir.as_deref(),
            Some(r"D:\Out\THE WRONG NUMBER")
        );
        assert_eq!(
            updated.output_paths,
            vec![
                r"D:\Out\THE WRONG NUMBER\Episode 01 - WRONG NUMBER.mp4".to_string(),
                r"D:\Out\THE WRONG NUMBER\Episode 02 - MY FAVORITE STRANGER.mp4".to_string(),
            ]
        );

        let serialized = serde_json::to_value(&updated).unwrap();
        assert_eq!(serialized["outputDir"], r"D:\Out\THE WRONG NUMBER");
        assert_eq!(serialized["outputPaths"].as_array().unwrap().len(), 2);
    }
}
