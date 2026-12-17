#![cfg(windows)]

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use crate::automation::{
    browser::{failed, Browser},
    bulk_project::{normalize_asset_stem, resolve_project_temp_image_dir, NormalizedAsset},
    flow_session::{
        canonical_asb_id, clear_blocking_modal, is_credit_error, reload_flow_page, script, step,
        stream_blob_chunks, wait_stage,
    },
    pacing::{jitter_ms, pause, retry_with_backoff, sleep_ms_cancellable, Pace},
    AutomationError,
};

use super::{
    check_cancelled, collect_ignored_media_ids, read_json_file, write_json_atomic, BulkSession,
    FlowConfigKey, LogLevel,
};

pub(super) const MAX_CONCURRENT_ASSETS: usize = 4;

pub(super) struct QueuedAsset {
    pub(super) index: usize,
    pub(super) stem: String,
    pub(super) receipt_path: PathBuf,
    pub(super) receipt: Value,
    pub(super) tokens: Vec<String>,
}

pub(super) enum AssetSubmitOutcome {
    Done(PathBuf, String),
    Queued(QueuedAsset),
}

/// Computes lowercase prompt words that appear uniquely in each asset's prompt,
/// used as a fallback identifier when matching finished tiles in a parallel batch.
pub(super) fn distinguishing_tokens(assets: &[NormalizedAsset]) -> HashMap<String, Vec<String>> {
    let mut word_sets: Vec<(String, HashSet<String>)> = Vec::with_capacity(assets.len());
    let mut doc_freq: HashMap<String, usize> = HashMap::new();
    for asset in assets {
        let mut set = HashSet::new();
        for tok in asset
            .prompt
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .map(str::to_ascii_lowercase)
            .filter(|w| w.len() >= 4)
        {
            set.insert(tok);
        }
        for w in &set {
            *doc_freq.entry(w.clone()).or_insert(0) += 1;
        }
        word_sets.push((asset.stem.to_ascii_lowercase(), set));
    }
    let mut out = HashMap::new();
    for (stem_low, set) in word_sets {
        let mut unique: Vec<String> = set
            .into_iter()
            .filter(|w| doc_freq.get(w).copied().unwrap_or(0) == 1)
            .collect();
        unique.sort();
        unique.truncate(12);
        out.insert(stem_low, unique);
    }
    out
}


pub(super) fn detect_image_extension(path: &Path) -> Result<&'static str, AutomationError> {
    let meta = fs::metadata(path).map_err(failed)?;
    if meta.len() < 256 {
        return Err(failed("Downloaded image file is too small or empty"));
    }
    let mut file = fs::File::open(path).map_err(failed)?;
    let mut head = [0u8; 32];
    let n = file.read(&mut head).map_err(failed)?;
    let slice = &head[..n];
    let trimmed = String::from_utf8_lossy(slice);
    if trimmed.trim_start().starts_with('<') {
        return Err(failed("Flow returned HTML/XML instead of an image file"));
    }
    if n >= 8 && slice.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Ok("png");
    }
    if n >= 3 && slice.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok("jpg");
    }
    if n >= 12 && &slice[..4] == b"RIFF" && &slice[8..12] == b"WEBP" {
        return Ok("webp");
    }
    Err(failed("Downloaded file is not a valid PNG, JPG, or WebP image"))
}

pub(super) fn find_local_asset_file(project_dir: &Path, stem: &str) -> Option<PathBuf> {
    let clean = normalize_asset_stem(stem);
    if clean.is_empty() {
        return None;
    }
    let temp_image_dir = resolve_project_temp_image_dir(project_dir);
    for search_dir in [temp_image_dir.as_path(), project_dir] {
        for ext in ["png", "jpg", "jpeg", "webp"] {
            let candidate = search_dir.join(format!("{clean}.{ext}"));
            if candidate.is_file() && detect_image_extension(&candidate).is_ok() {
                return Some(candidate);
            }
        }
    }
    None
}


pub(super) fn asset_aliases(stem: &str, local_path: Option<&Path>) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_unique = |s: String| {
        if !s.is_empty() && !out.iter().any(|existing| existing == &s) {
            out.push(s);
        }
    };
    push_unique(stem.to_string());
    if let Some(p) = local_path {
        if let Some(fname) = p.file_name().and_then(|v| v.to_str()) {
            push_unique(fname.to_string());
        }
    }
    for ext in ["png", "jpg", "jpeg", "webp"] {
        push_unique(format!("{stem}.{ext}"));
    }
    out
}


impl BulkSession<'_> {
    pub(super) fn upload_assets_batch(
        &self,
        browser: &Browser,
        assets: &[(PathBuf, String)],
    ) -> Result<bool, AutomationError> {
        if assets.is_empty() {
            return Ok(false);
        }

        let mut to_upload: Vec<(&Path, &str, Value)> = Vec::new();
        let mut pending_all: Vec<(&str, Value)> = Vec::new();
        for (path, stem) in assets {
            let aliases = asset_aliases(stem, Some(path.as_path()));
            let meta = json!({"names": aliases, "kind": "image"});
            let existing = browser
                .eval(&script("assetExists", meta.clone()))
                .unwrap_or(Value::Null);
            if existing.as_str().is_some_and(|s| s != "processing") {
                continue;
            }
            if existing.as_str().is_none() {
                to_upload.push((path.as_path(), stem.as_str(), meta.clone()));
            }
            pending_all.push((stem.as_str(), meta));
        }

        if pending_all.is_empty() {
            return Ok(false);
        }

        let trigger_chooser = || {
            let add = wait_stage(browser, "addTarget", Value::Null, 25)?;
            browser.click_at(&add)?;
            step(browser, "uploadMenuReady", Value::Null)?;
            pause(Pace::MenuOpen, check_cancelled)?;
            step(browser, "focusUpload", Value::Null)?;
            let upload_pt = wait_stage(browser, "uploadPointerFallback", Value::Null, 10)?;
            browser.click_at(&upload_pt)
        };

        let mut reloaded_page = false;
        if !to_upload.is_empty() {
            if clear_blocking_modal(browser, false, check_cancelled, |m| {
                self.tracker.emit(LogLevel::Info, m);
            })? {
                reloaded_page = true;
            }
            let names = to_upload
                .iter()
                .map(|(_, stem, _)| format!("@{stem}"))
                .collect::<Vec<_>>()
                .join(", ");
            self.tracker.emit(
                LogLevel::Info,
                format!("Uploading {} cached asset(s) ({names})...", to_upload.len()),
            );

            let paths: Vec<&Path> = to_upload.iter().map(|(p, _, _)| *p).collect();
            let mut upload_attempt = 0usize;
            loop {
                step(browser, "beforeUpload", Value::Null)?;
                pause(Pace::TypingPreFocus, check_cancelled)?;
                let attempt_res = browser.upload_files_from_chooser(
                    &paths,
                    trigger_chooser,
                    &script("uploadTrace", Value::Null),
                    &script("uploadPointerFallback", Value::Null),
                    &script("approveConsent", Value::Null),
                );
                match attempt_res {
                    Ok(()) => break,
                    Err(AutomationError::Failed(_)) if upload_attempt == 0 => {
                        upload_attempt += 1;
                        let cleared = clear_blocking_modal(browser, false, check_cancelled, |m| {
                            self.tracker.emit(LogLevel::Info, m);
                        })?;
                        if !cleared {
                            reload_flow_page(
                                browser,
                                &format!("Reloading Flow page to clear blocking overlay before retrying batch upload ({names})..."),
                                check_cancelled,
                                |m| self.tracker.emit(LogLevel::Info, m),
                            )?;
                        }
                        reloaded_page = true;
                    }
                    Err(error) => {
                        return Err(match error {
                            AutomationError::Failed(message) => {
                                failed(format!("Asset batch upload ({names}): {message}"))
                            }
                            other => other,
                        });
                    }
                }
            }
            pause(Pace::ActionSettle, check_cancelled)?;

            // If Flow ingested only part of a multi-file batch, queue the rest immediately.
            if to_upload.len() > 1 {
                sleep_ms_cancellable(1500, check_cancelled)?;
                for (path, stem, meta) in &to_upload {
                    check_cancelled()?;
                    let exists = browser
                        .eval(&script("assetExists", meta.clone()))
                        .unwrap_or(Value::Null);
                    if exists.as_str().is_some() {
                        continue;
                    }
                    let filename = path.file_name().and_then(|v| v.to_str()).unwrap_or(stem);
                    self.tracker.emit(
                        LogLevel::Info,
                        format!("Queueing remaining cached asset @{stem} ({filename})..."),
                    );
                    step(browser, "beforeUpload", Value::Null)?;
                    pause(Pace::TypingPreFocus, check_cancelled)?;
                    browser
                        .upload_from_chooser(
                            path,
                            trigger_chooser,
                            &script("uploadTrace", Value::Null),
                            &script("uploadPointerFallback", Value::Null),
                            &script("approveConsent", Value::Null),
                        )
                        .map_err(|error| match error {
                            AutomationError::Failed(message) => {
                                failed(format!("Asset upload ({filename}): {message}"))
                            }
                            other => other,
                        })?;
                    pause(Pace::ActionSettle, check_cancelled)?;
                }
            }
        }

        let wait_start = Instant::now();
        let mut last_notify = Instant::now();
        let mut remaining_assets = pending_all;
        while !remaining_assets.is_empty() && wait_start.elapsed() < Duration::from_secs(240) {
            check_cancelled()?;
            remaining_assets.retain(|(_, meta)| {
                let check = browser
                    .eval(&script("asset", meta.clone()))
                    .unwrap_or(Value::Null);
                !check
                    .as_str()
                    .is_some_and(|val_str| val_str != "consent-required")
            });
            if remaining_assets.is_empty() {
                pause(Pace::ActionSettle, check_cancelled)?;
                return Ok(reloaded_page);
            }
            if last_notify.elapsed() >= Duration::from_secs(4) {
                let s = wait_start.elapsed().as_secs();
                let waiting_names = remaining_assets
                    .iter()
                    .map(|(stem, _)| format!("@{stem}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                self.tracker.emit(
                    LogLevel::Info,
                    format!(
                        "Processing {} uploaded asset(s) ({waiting_names})... ({s}s)",
                        remaining_assets.len()
                    ),
                );
                last_notify = Instant::now();
            }
            sleep_ms_cancellable(850, check_cancelled)?;
        }

        if let Some((stem, meta)) = remaining_assets.first() {
            let state = browser
                .eval(&script("assetState", meta.clone()))
                .unwrap_or(Value::Null);
            return Err(failed(format!(
                "Timed out waiting for uploaded asset @{stem} in Flow canvas. State: {state}"
            )));
        }
        Ok(reloaded_page)
    }

    pub(super) fn configure_image_mode(
        &mut self,
        browser: &Browser,
        profile_id: &str,
        current_url: &str,
    ) -> Result<(), AutomationError> {
        let desired = FlowConfigKey::Image {
            profile: profile_id.to_owned(),
            project_url: current_url.to_owned(),
        };
        if self.configured_key.as_ref() != Some(&desired) {
            let _ = clear_blocking_modal(browser, false, check_cancelled, |m| {
                self.tracker.emit(LogLevel::Info, m);
            })?;
            step(browser, "focus", Value::Null)?;
            step(browser, "settings", Value::Null)?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "mode", json!("image"))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "mode", json!("crop_16_9"))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "outputCount", json!(1))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "closeSettings", Value::Null)?;
            pause(Pace::ActionSettle, check_cancelled)?;
            self.configured_key = Some(desired);
        }
        Ok(())
    }

    pub(super) fn rename_image_tile(
        &self,
        browser: &Browser,
        media_id: &str,
        stem: &str,
        label: &str,
    ) -> Result<(), AutomationError> {
        retry_with_backoff(2, 900, check_cancelled, |_| {
            let hover_pt = wait_stage(browser, "imageTileHoverPoint", json!({ "mediaId": media_id }), 20)?;
            browser.hover_at(&hover_pt)?;
            pause(Pace::HoverReveal, check_cancelled)?;

            let more_pt = wait_stage(browser, "imageTileMoreButton", json!({ "mediaId": media_id }), 12)?;
            browser.click_at(&more_pt)?;
            pause(Pace::MenuOpen, check_cancelled)?;

            let rename_pt = wait_stage(browser, "renameMenuTarget", Value::Null, 12)?;
            browser.click_at(&rename_pt)?;
            pause(Pace::MenuOpen, check_cancelled)?;

            let applied = wait_stage(browser, "renameApply", json!(stem), 12)?;
            if applied["method"].as_str() == Some("enter") {
                pause(Pace::TypingPreFocus, check_cancelled)?;
                browser.press_enter()?;
            }
            pause(Pace::ActionSettle, check_cancelled)?;

            let deadline = Instant::now() + Duration::from_secs(15);
            loop {
                check_cancelled()?;
                let status = browser
                    .eval(&script(
                        "renameDone",
                        json!({ "mediaId": media_id, "expectedName": stem }),
                    ))
                    .unwrap_or(Value::Null);
                if status["closed"].as_bool() == Some(true) {
                    if status["nameMatched"].as_bool() != Some(true) {
                        self.tracker.emit(
                            LogLevel::Info,
                            format!("{label}: Rename dialog closed cleanly for @{stem}."),
                        );
                    }
                    pause(Pace::ActionSettle, check_cancelled)?;
                    return Ok(());
                }
                if let Some(err_txt) = status["error"].as_str() {
                    let _ = browser.press_escape();
                    return Err(failed(format!("Rename failed for @{stem}: {err_txt}")));
                }
                if Instant::now() >= deadline {
                    let _ = browser.press_escape();
                    return Err(failed(format!("Timed out confirming rename for @{stem}")));
                }
                sleep_ms_cancellable(400, check_cancelled)?;
            }
        })
    }

    pub(super) fn download_image_asset(
        &self,
        browser: &Browser,
        media_id: &str,
        url: &str,
        stem: &str,
        label: &str,
    ) -> Result<PathBuf, AutomationError> {
        let image_dir = resolve_project_temp_image_dir(self.project_dir);
        fs::create_dir_all(&image_dir).map_err(failed)?;
        let part_target = image_dir.join(format!("{stem}.img.part"));
        let res = retry_with_backoff(3, 1000, check_cancelled, |attempt| {
            if attempt > 0 {
                self.tracker.emit(
                    LogLevel::Info,
                    format!("{label}: Retrying image download for @{stem}..."),
                );
            }
            let _ = fs::remove_file(&part_target);
            let native_res = self.native_ui_download(browser, media_id, &part_target, true, "image", label);
            let valid_ext = match native_res {
                Ok(()) => detect_image_extension(&part_target),
                Err(native_err) => {
                    if matches!(native_err, AutomationError::Cancelled | AutomationError::LoginRequired) {
                        return Err(native_err);
                    }
                    let info = browser
                        .eval_timeout(&script("downloadImageStart", json!(url)), 60)?;
                    let size = info["size"]
                        .as_u64()
                        .filter(|s| *s > 256 && *s <= 32 * 1024 * 1024)
                        .ok_or_else(|| failed(format!("Image download failed: {native_err:?}")))?;
                    stream_blob_chunks(browser, size, &part_target, label, check_cancelled, |m| {
                        self.tracker.emit(LogLevel::Info, m);
                    })?;
                    let _ = browser.eval(&script("downloadClear", Value::Null));
                    detect_image_extension(&part_target)
                }
            }?;

            let final_path = image_dir.join(format!("{stem}.{valid_ext}"));
            if final_path.exists() {
                let _ = fs::remove_file(&final_path);
            }
            fs::rename(&part_target, &final_path).map_err(failed)?;
            Ok(final_path)
        });
        if res.is_err() {
            let _ = fs::remove_file(&part_target);
        }
        res
    }

    pub(super) fn submit_asset_for_batch(
        &mut self,
        profile_id: &str,
        asset: &NormalizedAsset,
        total_assets: usize,
        tokens: Vec<String>,
        is_first_in_batch: bool,
        baseline_previous: &mut Vec<String>,
        local_assets: &HashMap<String, PathBuf>,
    ) -> Result<AssetSubmitOutcome, AutomationError> {
        check_cancelled()?;
        let label = format!("Asset {}/{}", asset.index + 1, total_assets);
        let receipt_path = self.job_dir.join(format!("asset-{:02}.json", asset.index + 1));

        let browser_ref = self.ensure_browser(profile_id)?;
        let current_url = browser_ref
            .eval("location.href")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "https://flow.google.com/".to_string());
        let (_, browser) = self.browser.take().ok_or_else(|| failed("Flow browser unavailable"))?;

        let outcome = (|| -> Result<AssetSubmitOutcome, AutomationError> {
            let _ = clear_blocking_modal(&browser, false, check_cancelled, |m| {
                self.tracker.emit(LogLevel::Info, m);
            })?;
            step(&browser, "normalMode", Value::Null)?;
            step(&browser, "normalReady", Value::Null)?;

            if is_first_in_batch {
                if let Ok(base_snap) = browser.eval(&script("beforeImageSubmit", Value::Null)) {
                    if let Some(arr) = base_snap["previous"].as_array() {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                if !baseline_previous.iter().any(|x| x == s) {
                                    baseline_previous.push(s.to_string());
                                }
                            }
                        }
                    }
                }
            }

            // Check 0-credit resume adoption if this asset was already submitted on this profile.
            if let Some(mut receipt_val) = read_json_file(&receipt_path) {
                let status = receipt_val["status"].as_str().unwrap_or("");
                if receipt_val["profileId"].as_str() == Some(profile_id)
                    && matches!(status, "complete" | "pending" | "submission_unconfirmed")
                {
                    let ignore_ids = collect_ignored_media_ids(
                        self.job_dir,
                        "asset-",
                        "ready",
                        &receipt_path,
                        Some(&receipt_val),
                    );
                    let adopt_payload = json!({ "previous": ignore_ids, "referenceNames": [] });
                    let mut existing = browser
                        .eval(&script("imageResult", adopt_payload.clone()))
                        .unwrap_or(Value::Null);
                    if existing["status"] == "pending" {
                        self.tracker.emit(
                            LogLevel::Info,
                            format!("[{label}] @{} is still rendering on canvas, waiting (0 credits)...", asset.stem),
                        );
                        existing = self
                            .poll_generation(
                                &browser,
                                "imageResult",
                                &adopt_payload,
                                json!("image"),
                                Duration::from_secs(240),
                                &label,
                                &format!("@{}", asset.stem),
                            )?
                            .unwrap_or(Value::Null);
                    }
                    if existing["status"] == "complete" && existing["url"].as_str().is_some() {
                        self.tracker.emit(
                            LogLevel::Info,
                            format!("[{label}] Adopted existing generated image @{} from canvas.", asset.stem),
                        );
                        let url = existing["url"].as_str().unwrap_or_default().to_owned();
                        let media_id = existing["mediaId"]
                            .as_str()
                            .map(str::to_owned)
                            .or_else(|| canonical_asb_id(&url))
                            .ok_or_else(|| failed(format!("Adopted image @{} missing media ID", asset.stem)))?;
                        receipt_val["status"] = json!("complete");
                        receipt_val["mediaId"] = json!(media_id);
                        receipt_val["url"] = json!(url);
                        write_json_atomic(&receipt_path, &receipt_val)?;

                        self.rename_image_tile(&browser, &media_id, &asset.stem, &label)?;
                        let saved_path =
                            self.download_image_asset(&browser, &media_id, &url, &asset.stem, &label)?;
                        receipt_val["status"] = json!("ready");
                        receipt_val["localPath"] = json!(saved_path);
                        write_json_atomic(&receipt_path, &receipt_val)?;
                        self.canvas_assets.insert((
                            profile_id.to_owned(),
                            current_url.clone(),
                            asset.stem.to_ascii_lowercase(),
                        ));
                        let fname = saved_path
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(&asset.stem)
                            .to_string();
                        return Ok(AssetSubmitOutcome::Done(saved_path, fname));
                    }
                }
            }

            self.configure_image_mode(&browser, profile_id, &current_url)?;

            if !asset.assets.is_empty() {
                let reloaded_during_upload = self.ensure_assets_on_canvas(
                    &browser,
                    profile_id,
                    &current_url,
                    &asset.assets,
                    local_assets,
                    &label,
                )?;
                if reloaded_during_upload {
                    self.configured_key = None;
                    self.configure_image_mode(&browser, profile_id, &current_url)?;
                }
            }

            self.compose_prompt_with_assets(
                &browser,
                &asset.prompt,
                &asset.assets,
                local_assets,
                &label,
            )?;

            pause(Pace::PreSubmit, check_cancelled)?;
            let snapshot = browser.eval(&script("beforeBatchImageSubmit", Value::Null))?;
            let project = snapshot["projectPath"]
                .as_str()
                .filter(|p| p.starts_with("/project/") && p.len() > "/project/".len())
                .ok_or_else(|| failed("Could not identify Flow project before image submit"))?;
            let previous = snapshot["previous"]
                .as_array()
                .ok_or_else(|| failed("Could not capture existing image tiles"))?;
            let project_url = format!("https://flow.google.com{project}");

            let mut receipt = json!({
                "stem": asset.stem,
                "project": project_url,
                "profileId": profile_id,
                "previous": previous,
                "status": "submission_unconfirmed"
            });
            write_json_atomic(&receipt_path, &receipt)?;

            let submit = wait_stage(&browser, "submitTarget", Value::Null, 25)?;
            self.tracker.emit(
                LogLevel::Info,
                format!("[{label}] Queueing asset @{} on profile {profile_id}...", asset.stem),
            );
            browser.click_at(&submit)?;

            let poll_payload = json!({
                "previous": previous,
                "referenceNames": []
            });
            let submitted = browser.wait(&script("imageSubmission", poll_payload), 60)?;
            if submitted["status"] == "error" {
                let reason = submitted["reason"].as_str().unwrap_or("Image generation failed");
                if is_credit_error(reason) {
                    receipt["status"] = json!("insufficient_credits");
                    let _ = write_json_atomic(&receipt_path, &receipt);
                    return Err(AutomationError::InsufficientCredits {
                        remaining: 0,
                        required: 1,
                    });
                }
                receipt["status"] = json!("error");
                let _ = write_json_atomic(&receipt_path, &receipt);
                return Err(failed(format!("Flow rejected @{}: {reason}", asset.stem)));
            }

            // Stamp the newly spawned tile container with data-flowpilot-asset-stem so
            // parallel completion order never swaps assets during rename/download.
            let _ = browser.wait(
                &script("tagNewImageTile", json!({ "stem": asset.stem, "previous": previous })),
                6,
            );

            receipt["status"] = json!("pending");
            write_json_atomic(&receipt_path, &receipt)?;
            Ok(AssetSubmitOutcome::Queued(QueuedAsset {
                index: asset.index,
                stem: asset.stem.clone(),
                receipt_path,
                receipt,
                tokens,
            }))
        })();

        if matches!(outcome, Err(AutomationError::Failed(_))) {
            self.capture_error_screenshot(&browser);
        }
        self.browser = Some((profile_id.to_owned(), browser));
        if matches!(
            outcome,
            Err(AutomationError::LoginRequired) | Err(AutomationError::Failed(_))
        ) {
            self.close_browser();
        }
        outcome
    }

    pub(super) fn drain_queued_assets(
        &mut self,
        profile_id: &str,
        queued: &mut Vec<QueuedAsset>,
        total_assets: usize,
        baseline_previous: &[String],
        completed_media_ids: &mut Vec<String>,
        local_assets: &mut HashMap<String, PathBuf>,
    ) -> Result<(), AutomationError> {
        if queued.is_empty() {
            return Ok(());
        }
        let browser_ref = self.ensure_browser(profile_id)?;
        let current_url = browser_ref
            .eval("location.href")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "https://flow.google.com/".to_string());
        let (_, browser) = self.browser.take().ok_or_else(|| failed("Flow browser unavailable"))?;

        let outcome = (|| -> Result<(), AutomationError> {
            let started = Instant::now();
            let timeout = Duration::from_secs(240 + (queued.len() as u64).saturating_mul(60));
            let deadline = started + timeout;
            let mut last_notify = Instant::now();
            let mut consecutive_eval_errors = 0u32;

            while !queued.is_empty() {
                check_cancelled()?;
                if Instant::now() >= deadline {
                    let remaining_names: Vec<String> =
                        queued.iter().map(|q| format!("@{}", q.stem)).collect();
                    return Err(failed(format!(
                        "Timed out waiting for assets ({}). Check {current_url}",
                        remaining_names.join(", ")
                    )));
                }

                let stems_payload: Vec<Value> = queued
                    .iter()
                    .map(|q| json!({ "stem": q.stem, "tokens": q.tokens }))
                    .collect();
                let poll_payload = json!({
                    "stems": stems_payload,
                    "completedMediaIds": completed_media_ids,
                    "previous": baseline_previous
                });

                let poll_val = match browser.eval(&script("batchImagePoll", poll_payload)) {
                    Ok(v) => {
                        consecutive_eval_errors = 0;
                        v
                    }
                    Err(err) => {
                        consecutive_eval_errors += 1;
                        if matches!(err, AutomationError::LoginRequired | AutomationError::Cancelled)
                            || consecutive_eval_errors >= 8
                        {
                            return Err(err);
                        }
                        sleep_ms_cancellable(jitter_ms(800, 1200), check_cancelled)?;
                        continue;
                    }
                };

                // Process any finished asset immediately (first-finished-first renamed & downloaded).
                if let Some(ready_list) = poll_val["ready"].as_array() {
                    if !ready_list.is_empty() {
                        for item in ready_list {
                            check_cancelled()?;
                            let Some(media_id) = item["mediaId"].as_str().map(str::to_owned) else {
                                continue;
                            };
                            if completed_media_ids.iter().any(|id| id == &media_id) {
                                continue;
                            }
                            let Some(url) = item["url"].as_str().map(str::to_owned) else {
                                continue;
                            };
                            let matched_pos = item["stem"]
                                .as_str()
                                .and_then(|s| {
                                    queued
                                        .iter()
                                        .position(|q| q.stem.eq_ignore_ascii_case(s))
                                })
                                .or_else(|| (!queued.is_empty()).then_some(0));
                            let Some(pos) = matched_pos else {
                                continue;
                            };

                            let mut job = queued.remove(pos);
                            let label = format!("Asset {}/{}", job.index + 1, total_assets);
                            job.receipt["status"] = json!("complete");
                            job.receipt["mediaId"] = json!(media_id);
                            job.receipt["url"] = json!(url);
                            write_json_atomic(&job.receipt_path, &job.receipt)?;

                            self.rename_image_tile(&browser, &media_id, &job.stem, &label)?;
                            let saved_path = self.download_image_asset(
                                &browser, &media_id, &url, &job.stem, &label,
                            )?;

                            job.receipt["status"] = json!("ready");
                            job.receipt["localPath"] = json!(saved_path);
                            write_json_atomic(&job.receipt_path, &job.receipt)?;

                            completed_media_ids.push(media_id);
                            self.canvas_assets.insert((
                                profile_id.to_owned(),
                                current_url.clone(),
                                job.stem.to_ascii_lowercase(),
                            ));
                            let fname = saved_path
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or(&job.stem)
                                .to_string();
                            local_assets.insert(job.stem.to_ascii_lowercase(), saved_path);
                            self.tracker.assets_done += 1;
                            self.tracker.emit(
                                LogLevel::Ok,
                                format!(
                                    "[{label}] @{} generated, renamed, saved {fname}.",
                                    job.stem
                                ),
                            );
                            pause(Pace::ActionSettle, check_cancelled)?;
                        }
                        last_notify = Instant::now();
                        continue;
                    }
                }

                // Check errors only after draining any already-ready tiles above.
                if let Some(errors) = poll_val["errors"].as_array() {
                    if let Some(first_err) = errors.first() {
                        let reason = first_err["reason"]
                            .as_str()
                            .unwrap_or("Image generation failed");
                        let err_stem = first_err["stem"]
                            .as_str()
                            .or_else(|| queued.first().map(|q| q.stem.as_str()))
                            .unwrap_or("asset");
                        if is_credit_error(reason) {
                            return Err(AutomationError::InsufficientCredits {
                                remaining: 0,
                                required: 1,
                            });
                        }
                        return Err(failed(format!("Flow image error for @{err_stem}: {reason}")));
                    }
                }

                if last_notify.elapsed() >= Duration::from_secs(6) {
                    let secs = started.elapsed().as_secs();
                    let names: Vec<String> = queued.iter().map(|q| format!("@{}", q.stem)).collect();
                    let detail = match poll_val["percent"].as_u64() {
                        Some(p) => format!("{p}%, {secs}s"),
                        None => format!("{secs}s"),
                    };
                    self.tracker.emit(
                        LogLevel::Info,
                        format!(
                            "Rendering {} asset(s) ({})... ({detail})",
                            queued.len(),
                            names.join(", ")
                        ),
                    );
                    last_notify = Instant::now();
                }

                sleep_ms_cancellable(jitter_ms(850, 1250), check_cancelled)?;
            }
            Ok(())
        })();

        if matches!(outcome, Err(AutomationError::Failed(_))) {
            self.capture_error_screenshot(&browser);
        }
        self.browser = Some((profile_id.to_owned(), browser));
        if matches!(
            outcome,
            Err(AutomationError::LoginRequired)
                | Err(AutomationError::InsufficientCredits { .. })
                | Err(AutomationError::Failed(_))
        ) {
            self.close_browser();
        }
        outcome
    }
}