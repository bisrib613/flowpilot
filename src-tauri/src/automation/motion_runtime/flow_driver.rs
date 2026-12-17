#![cfg(windows)]

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::automation::{
    browser::{failed, Browser},
    flow::{FlowReference, FlowVideo, FlowVideoRequest},
    flow_session::{
        attach_ingredient_to_prompt, attach_inline_mention, canonical_asb_id, clear_blocking_modal, dismiss_consent, is_credit_error,
        is_terminal_generation_result, open_and_prepare_flow_project, read_credits, read_estimated_cost, script, set_duration,
        step, stream_blob_chunks, type_human_lines, validate_video_file, wait_stage,
    },
    pacing::{pause, sleep_ms_cancellable, Pace},
    AutomationError,
};

use super::{check_cancelled, notify, MotionProgressCallback};

const FLOW: &[&str] = &["flow.google.com"];

fn csv_segment_entries(folder: &Path) -> Vec<(String, f64)> {
    let Ok(csv) = fs::read_to_string(folder.join("reference-segments.csv")) else {
        return Vec::new();
    };
    csv.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return None;
            }
            let (name, timestamps) = trimmed.split_once(',')?;
            let (start, end) = timestamps.split_once(',')?;
            let dur = end.trim().parse::<f64>().ok()? - start.trim().parse::<f64>().ok()?;
            Some((name.trim().to_string(), dur))
        })
        .collect()
}

pub(super) fn read_json_file(path: &Path) -> Option<Value> {
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(super) fn segment_receipt_path(folder: &Path, segment_index: usize) -> PathBuf {
    folder.join(format!("segment-{segment_index:02}.json"))
}

fn collect_ignored_media_ids(
    folder: &Path,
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
    if let Ok(entries) = fs::read_dir(folder) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path == current_receipt_path || path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !(fname.starts_with("segment-") || fname.starts_with("motion-")) {
                continue;
            }
            if let Some(val) = read_json_file(&path) {
                if val["status"] != "downloaded" {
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

pub(super) fn compute_target_duration(dur: f64, _model: &str) -> u32 {
    let secs = (dur - 0.05).ceil().max(1.0) as u32;
    secs.clamp(3, 10)
}

fn build_all_ref_names(folder: &Path, refs: &[FlowReference]) -> Vec<String> {
    let mut names = Vec::new();
    let push_unique = |list: &mut Vec<String>, item: String| {
        if !item.is_empty() && !list.contains(&item) {
            list.push(item);
        }
    };
    for (name, _) in csv_segment_entries(folder) {
        if let Some(stem) = Path::new(&name).file_stem().and_then(|s| s.to_str()) {
            push_unique(&mut names, stem.to_string());
        }
        push_unique(&mut names, name);
    }
    for reference in refs {
        let (is_image, path) = match reference {
            FlowReference::MotionVideo(p) => (false, p),
            FlowReference::Image(p) => (true, p),
        };
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            push_unique(&mut names, stem.to_string());
        }
        if let Some(fname) = path.file_name().and_then(|s| s.to_str()) {
            push_unique(&mut names, fname.to_string());
        }
        if is_image {
            push_unique(&mut names, "image.png".to_string());
            push_unique(&mut names, "image".to_string());
        }
    }
    names
}

pub(super) struct FlowSession<'a> {
    app: &'a AppHandle,
    folder: &'a Path,
    tracker: Option<MotionProgressCallback>,
    browser: Option<(String, Browser)>,
    configured_key: Option<(String, String, u32, String)>,
    last_cost: Option<u64>,
}

impl<'a> FlowSession<'a> {
    pub(super) fn new(
        app: &'a AppHandle,
        folder: &'a Path,
        tracker: Option<MotionProgressCallback>,
    ) -> Self {
        Self {
            app,
            folder,
            tracker,
            browser: None,
            configured_key: None,
            last_cost: None,
        }
    }

    fn notify(&self, msg: impl Into<String>) {
        notify(self.app, self.tracker.as_ref(), msg);
    }

    pub(super) fn close_browser(&mut self) {
        self.browser = None;
        self.configured_key = None;
        self.last_cost = None;
    }

    fn dismiss_consent(browser: &Browser) {
        let _ = dismiss_consent(browser, check_cancelled);
    }

    fn ensure_browser(&mut self, profile_id: &str) -> Result<&Browser, AutomationError> {
        if let Some((ref current_profile, _)) = self.browser {
            if current_profile != profile_id {
                self.close_browser();
            }
        }
        if self.browser.is_none() {
            let project_receipt = self.folder.join("active-project.json");
            let browser = open_and_prepare_flow_project(
                self.app,
                profile_id,
                &project_receipt,
                FLOW,
                None,
                check_cancelled,
                |m| self.notify(m),
            )?;
            self.browser = Some((profile_id.to_owned(), browser));
        }

        let (_, browser) = self.browser.as_ref().ok_or_else(|| failed("Flow browser unavailable"))?;
        Ok(browser)
    }

    fn upload_asset(&self, browser: &Browser, path: &Path, kind: &str, aliases: &[String]) -> Result<(), AutomationError> {
        let filename = path.file_name().and_then(|v| v.to_str()).unwrap_or("asset");
        let meta = json!({"names": aliases, "kind": kind});
        let existing = browser.eval(&script("assetExists", meta.clone())).unwrap_or(Value::Null);
        if existing.as_str().is_some() {
            return Ok(());
        }
        self.notify(format!("Uploading {kind} ({filename})..."));
        let _ = clear_blocking_modal(browser, false, check_cancelled, |m| self.notify(m))?;
        step(browser, "beforeUpload", Value::Null)?;
        pause(Pace::TypingPreFocus, check_cancelled)?;
        browser
            .upload_from_chooser(
                path,
                || {
                    let add = wait_stage(browser, "addTarget", Value::Null, 20)?;
                    browser.click_at(&add)?;
                    step(browser, "uploadMenuReady", Value::Null)?;
                    pause(Pace::MenuOpen, check_cancelled)?;
                    step(browser, "focusUpload", Value::Null)?;
                    let upload_pt = wait_stage(browser, "uploadPointerFallback", Value::Null, 10)?;
                    browser.click_at(&upload_pt)
                },
                &script("uploadTrace", Value::Null),
                &script("uploadPointerFallback", Value::Null),
                &script("approveConsent", Value::Null),
            )
            .map_err(|error| match error {
                AutomationError::Failed(message) => failed(format!("{kind} upload ({filename}): {message}")),
                other => other,
            })?;
        pause(Pace::ActionSettle, check_cancelled)?;
        Self::dismiss_consent(browser);
        let _ = wait_stage(browser, "assetHover", meta, 15);
        Self::dismiss_consent(browser);
        Ok(())
    }

    fn try_native_download(
        &self,
        browser: &Browser,
        media_id: &str,
        part_target: &Path,
        seg_label: &str,
    ) -> Result<(), AutomationError> {
        let rx = browser.begin_download(part_target.to_path_buf())?;
        let _ = browser.eval(&script("prepareBlobFallback", Value::Null));

        let ui_trigger = (|| -> Result<(), AutomationError> {
            let hover_pt = wait_stage(browser, "tileHoverPoint", json!({"mediaId": media_id}), 15)?;
            browser.hover_at(&hover_pt)?;
            pause(Pace::HoverReveal, check_cancelled)?;
            let more_pt = wait_stage(browser, "tileMoreButton", json!({"mediaId": media_id}), 10)?;
            browser.click_at(&more_pt)?;
            pause(Pace::MenuOpen, check_cancelled)?;
            let dl_pt = wait_stage(browser, "downloadMenuTarget", Value::Null, 10)?;
            if dl_pt["hasSubmenu"].as_bool() == Some(false) {
                browser.click_at(&dl_pt)?;
                return Ok(());
            }

            browser.hover_at(&dl_pt)?;
            let sub_info = browser
                .eval(&script("openDownloadSubmenu", Value::Null))
                .unwrap_or(Value::Null);
            if browser.wait(&script("downloadSubmenuReady", Value::Null), 2).is_err()
                && sub_info["panels"].as_u64().unwrap_or(1) < 2
                && dl_pt["expanded"].as_bool() != Some(true)
            {
                let _ = browser.click_at(&dl_pt);
                pause(Pace::ActionSettle, check_cancelled)?;
                if browser.wait(&script("downloadSubmenuReady", Value::Null), 2).is_err() {
                    let _ = browser.press_key("ArrowRight", "ArrowRight", 39);
                    pause(Pace::ActionSettle, check_cancelled)?;
                }
            }

            if let Err(err) = wait_stage(browser, "downloadOriginalOption", Value::Null, 12) {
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
        let outcome = loop {
            check_cancelled()?;
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(Ok(_saved_path)) => break Ok(()),
                Ok(Err(msg)) => break Err(failed(msg)),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    break Err(failed("Native download channel disconnected"));
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if started.elapsed() >= Duration::from_secs(10) {
                        if let Ok(Value::Number(size_num)) = browser.eval(&script("blobFallbackReady", Value::Null)) {
                            if let Some(size) = size_num.as_u64().filter(|s| *s > 1024 && *s <= 128 * 1024 * 1024) {
                                browser.clear_download();
                                stream_blob_chunks(browser, size, part_target, seg_label, check_cancelled, |m| {
                                    self.notify(m);
                                })?;
                                break Ok(());
                            }
                        }
                    }
                    if last_notify.elapsed() >= Duration::from_secs(4) {
                        let s = started.elapsed().as_secs();
                        self.notify(format!("{seg_label}: Downloading original MP4 from Flow... ({s}s)"));
                        last_notify = Instant::now();
                    }
                    if started.elapsed() >= Duration::from_secs(120) {
                        break Err(failed("Timed out waiting for Flow MP4 download"));
                    }
                }
            }
        };

        browser.clear_download();
        let _ = browser.eval(&script("downloadClear", Value::Null));
        let _ = browser.press_escape();
        outcome
    }

    fn try_fetch_fallback(
        &self,
        browser: &Browser,
        url: &str,
        part_target: &Path,
        seg_label: &str,
    ) -> Result<(), AutomationError> {
        let size = browser
            .eval_timeout(&script("downloadStart", json!(url)), 60)?
            .as_u64()
            .filter(|size| *size > 1024 && *size <= 128 * 1024 * 1024)
            .ok_or_else(|| failed("Flow returned an invalid download size"))?;
        let res = stream_blob_chunks(browser, size, part_target, seg_label, check_cancelled, |m| {
            self.notify(m);
        });
        let _ = browser.eval(&script("downloadClear", Value::Null));
        res
    }

    fn download_clip(
        &self,
        browser: &Browser,
        media_id: &str,
        url: &str,
        part_target: &Path,
        target: &Path,
        seg_label: &str,
        project_url: &str,
    ) -> Result<(), AutomationError> {
        for attempt in 0..2 {
            let _ = fs::remove_file(part_target);
            let native_res = self.try_native_download(browser, media_id, part_target, seg_label);
            let attempt_res = match native_res {
                Ok(()) => validate_video_file(part_target),
                Err(native_err) => {
                    if matches!(native_err, AutomationError::Cancelled | AutomationError::LoginRequired) {
                        return Err(native_err);
                    }
                    if (url.contains("/asb/") && !url.contains("=mm,")) || url.contains("flow-content.google/image/") {
                        Err(native_err)
                    } else {
                        match self.try_fetch_fallback(browser, url, part_target, seg_label) {
                            Ok(()) => validate_video_file(part_target),
                            Err(fetch_err) => Err(failed(format!("{native_err:?}; fallback failed: {fetch_err:?}"))),
                        }
                    }
                }
            };
            if attempt_res.is_ok() {
                if target.exists() {
                    let _ = fs::remove_file(target);
                }
                fs::rename(part_target, target).map_err(failed)?;
                return Ok(());
            }
            let _ = fs::remove_file(part_target);
            if attempt == 0 {
                self.notify(format!("{seg_label}: Retrying video download..."));
                sleep_ms_cancellable(800, check_cancelled)?;
            } else if let Err(err) = attempt_res {
                return Err(failed(format!(
                    "Video download failed after retry: {err:?}. Result is in {project_url}"
                )));
            }
        }
        Err(failed("Video download failed"))
    }
}

impl FlowVideo for FlowSession<'_> {
    fn generate_video(
        &mut self,
        request: FlowVideoRequest<'_>,
    ) -> Result<PathBuf, AutomationError> {
        let res = self.generate_video_inner(request);
        if matches!(
            res,
            Err(AutomationError::LoginRequired)
                | Err(AutomationError::InsufficientCredits { .. })
                | Err(AutomationError::Failed(_))
        ) {
            self.close_browser();
        }
        res
    }
}

impl FlowSession<'_> {
    fn generate_video_inner(
        &mut self,
        request: FlowVideoRequest<'_>,
    ) -> Result<PathBuf, AutomationError> {
        check_cancelled()?;
        let seg_label = format!("Segment {}/{}", request.segment_index, request.total_segments);
        self.notify(format!("{seg_label}: Preparing Flow workspace..."));

        let browser_owned_check = self.ensure_browser(request.profile_id)?;
        let current_url = browser_owned_check
            .eval("location.href")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "https://flow.google.com/".to_string());

        let (_, browser) = self.browser.take().ok_or_else(|| failed("Flow browser unavailable"))?;
        let res = (|| -> Result<PathBuf, AutomationError> {
            step(&browser, "normalMode", Value::Null)?;
            step(&browser, "normalReady", Value::Null)?;

            let receipt_path = segment_receipt_path(self.folder, request.segment_index);
            let record = |value: &Value| {
                let bytes = serde_json::to_vec_pretty(value).map_err(failed)?;
                crate::atomic_store::write(&receipt_path, &bytes).map_err(failed)
            };
            let all_ref_names = build_all_ref_names(self.folder, request.references);

            // Attempt 0-credit resume adoption FIRST so already-generated segments can be
            // downloaded even if the profile now has 0 credits remaining for subsequent segments.
            let mut adopted_result: Option<(Value, Value)> = None;
            if let Some(receipt_val) = read_json_file(&receipt_path) {
                let status = receipt_val["status"].as_str().unwrap_or("");
                let receipt_profile_matches =
                    receipt_val["profileId"].as_str() == Some(request.profile_id);
                if receipt_profile_matches
                    && matches!(status, "complete" | "pending" | "submission_unconfirmed")
                {
                    self.notify(format!("{seg_label}: Checking canvas for existing result from previous run..."));
                    let ignore_media_ids =
                        collect_ignored_media_ids(self.folder, &receipt_path, Some(&receipt_val));
                    let target_media_id = if status == "complete" {
                        receipt_val["mediaId"].as_str().map(str::to_owned)
                    } else {
                        None
                    };
                    let existing = browser
                        .eval(&script(
                            "existingResult",
                            json!({
                                "referenceNames": &all_ref_names,
                                "ignoreMediaIds": ignore_media_ids,
                                "targetMediaId": target_media_id,
                            }),
                        ))
                        .unwrap_or(Value::Null);
                    if existing["status"] == "complete" && existing["url"].as_str().is_some() {
                        self.notify(format!("{seg_label}: Adopting completed clip from canvas..."));
                        adopted_result = Some((receipt_val, existing));
                    }
                }
            }

            let (mut receipt, result) = match adopted_result {
                Some(pair) => pair,
                None => {
                    self.notify(format!("{seg_label}: Checking Flow credits..."));
                    let remaining = read_credits(&browser, check_cancelled)?;
                    self.notify(format!("{seg_label}: Profile credits = {remaining}"));
                    if remaining == 0 {
                        self.notify(format!(
                            "{seg_label}: Profile has 0 credits. Switching to next profile..."
                        ));
                        return Err(AutomationError::InsufficientCredits {
                            remaining: 0,
                            required: 1,
                        });
                    }

                    let target_duration: u32 = (|| {
                        let motion_path = request.references.iter().find_map(|r| match r {
                            FlowReference::MotionVideo(p) => Some(p),
                            _ => None,
                        })?;
                        let filename = motion_path.file_name()?.to_str()?;
                        let entries = csv_segment_entries(self.folder);
                        let (_, dur) = entries.into_iter().find(|(n, _)| n == filename)?;
                        Some(compute_target_duration(dur, request.model))
                    })()
                    .unwrap_or(10);

                    let desired_key = (request.profile_id.to_owned(), current_url.clone(), target_duration, request.quality.to_owned());
                    if self.configured_key.as_ref() != Some(&desired_key) {
                        self.notify(format!(
                            "{seg_label}: Configuring Flow settings ({}s, {}, {}, {})...",
                            target_duration, request.model, request.aspect_ratio, request.quality
                        ));
                        let _ = clear_blocking_modal(&browser, false, check_cancelled, |m| self.notify(m))?;
                        step(&browser, "focus", Value::Null)?;
                        step(&browser, "settings", Value::Null)?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(&browser, "mode", json!("videocam"))?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(&browser, "mode", json!("chrome_extension"))?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(
                            &browser,
                            "mode",
                            json!(if request.aspect_ratio == "9:16" {
                                "crop_9_16"
                            } else {
                                "crop_16_9"
                            }),
                        )?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(&browser, "modelMenu", json!(request.model))?;
                        pause(Pace::MenuOpen, check_cancelled)?;
                        step(&browser, "model", json!(request.model))?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(&browser, "videoResolution", json!(request.quality))?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        step(&browser, "outputCount", json!(1))?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        set_duration(&browser, target_duration, &request.model, &request.quality, check_cancelled)?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        let base_cost = read_estimated_cost(&browser);
                        step(&browser, "closeSettings", Value::Null)?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        if let Some(cost) = base_cost {
                            self.last_cost = Some(cost);
                            if remaining < cost {
                                self.notify(format!(
                                    "{seg_label}: Insufficient credits (balance {remaining} < estimated {cost}). Switching to next profile..."
                                ));
                                return Err(AutomationError::InsufficientCredits {
                                    remaining,
                                    required: cost,
                                });
                            }
                        }
                        self.configured_key = Some(desired_key);
                    } else if let Some(prev_cost) = self.last_cost {
                        if remaining < prev_cost {
                            self.notify(format!(
                                "{seg_label}: Insufficient credits (balance {remaining} < estimated {prev_cost}). Switching to next profile..."
                            ));
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: prev_cost,
                            });
                        }
                    }

                    let mut ref_aliases: [Vec<String>; 2] = [Vec::new(), Vec::new()];
                    for reference in request.references {
                        let (index, kind, path) = match reference {
                            FlowReference::MotionVideo(path) => (0, "video", path),
                            FlowReference::Image(path) => (1, "image", path),
                        };
                        let stem = path
                            .file_stem()
                            .and_then(|name| name.to_str())
                            .ok_or(AutomationError::InvalidInput("Reference filename is invalid"))?;
                        let filename = path
                            .file_name()
                            .and_then(|value| value.to_str())
                            .ok_or(AutomationError::InvalidInput("Reference filename is invalid"))?;
                        let mut aliases = vec![filename.to_string(), stem.to_string()];
                        if kind == "image" {
                            if !aliases.iter().any(|a| a == "image.png") {
                                aliases.push("image.png".to_string());
                            }
                            if !aliases.iter().any(|a| a == "image") {
                                aliases.push("image".to_string());
                            }
                        }
                        self.upload_asset(&browser, path, kind, &aliases)?;
                        ref_aliases[index] = aliases;
                    }

                    // Pre-upload upcoming segments from reference-segments.csv for parallel Flow processing
                    let upcoming: Vec<String> = csv_segment_entries(self.folder)
                        .into_iter()
                        .skip(request.segment_index)
                        .map(|(name, _)| name)
                        .collect();
                    for seg_fname in upcoming {
                        check_cancelled()?;
                        let seg_path = self.folder.join(&seg_fname);
                        if !seg_path.is_file() {
                            continue;
                        }
                        let seg_stem = seg_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                        let seg_aliases = vec![seg_fname.clone(), seg_stem.to_string()];
                        let _ = self.upload_asset(&browser, &seg_path, "video", &seg_aliases);
                    }

                    let mut assets: [Option<(String, Vec<String>)>; 2] = [None, None];
                    for reference in request.references.iter() {
                        let (slot, kind, path) = match reference {
                            FlowReference::MotionVideo(path) => (0, "video", path),
                            FlowReference::Image(path) => (1, "image", path),
                        };
                        let filename = path
                            .file_name()
                            .and_then(|value| value.to_str())
                            .ok_or(AutomationError::InvalidInput("Reference filename is invalid"))?;
                        let aliases = ref_aliases[slot].clone();
                        let reference_meta = json!({"names": aliases, "kind": kind});

                        let existing_asset = browser
                            .eval(&script("assetExists", reference_meta.clone()))
                            .unwrap_or(Value::Null);
                        if let Some(display_name) = existing_asset.as_str() {
                            if display_name != "processing" {
                                self.notify(format!("{seg_label}: Reference {kind} ready ({filename})"));
                                assets[slot] = Some((display_name.to_owned(), aliases));
                                continue;
                            }
                        }

                        self.notify(format!("{seg_label}: Processing {kind} ({filename}) in Flow..."));
                        let wait_start = Instant::now();
                        let mut last_progress_notify = Instant::now();
                        let mut ready_display_name = None;

                        while wait_start.elapsed() < Duration::from_secs(300) {
                            check_cancelled()?;
                            Self::dismiss_consent(&browser);

                            if kind == "video" {
                                let observed = browser
                                    .eval(&script("assetHover", reference_meta.clone()))
                                    .unwrap_or(Value::Null);
                                if observed.as_str() == Some("consent-required") {
                                    Self::dismiss_consent(&browser);
                                } else if observed.is_object() {
                                    let _ = browser.hover_at(&observed);
                                }
                            }

                            let check = browser
                                .eval(&script("asset", reference_meta.clone()))
                                .unwrap_or(Value::Null);
                            if let Some(val_str) = check.as_str() {
                                if val_str == "consent-required" {
                                    Self::dismiss_consent(&browser);
                                } else {
                                    ready_display_name = Some(val_str.to_string());
                                    break;
                                }
                            }

                            if last_progress_notify.elapsed() >= Duration::from_secs(3) {
                                let elapsed = wait_start.elapsed().as_secs();
                                let prog = browser
                                    .eval(&script("assetProgress", reference_meta.clone()))
                                    .unwrap_or(Value::Null);
                                if let Some(pct) = prog["percent"].as_u64() {
                                    self.notify(format!(
                                        "{seg_label}: Processing {kind} ({filename}): {pct}% ({elapsed}s)"
                                    ));
                                } else {
                                    self.notify(format!(
                                        "{seg_label}: Processing {kind} ({filename})... ({elapsed}s)"
                                    ));
                                }
                                last_progress_notify = Instant::now();
                            }
                            sleep_ms_cancellable(600, check_cancelled)?;
                        }

                        let display_name = match ready_display_name {
                            Some(name) => name,
                            None => {
                                let state = browser
                                    .eval(&script("assetState", reference_meta.clone()))
                                    .unwrap_or(Value::Null);
                                return Err(failed(format!(
                                    "Flow step asset: Timed out waiting for {kind} ({filename}) in Flow canvas. State: {state}"
                                )));
                            }
                        };
                        self.notify(format!("{seg_label}: Reference {kind} ready ({filename})"));
                        assets[slot] = Some((display_name, aliases));
                    }

                    let motion = assets[0].as_ref().ok_or_else(|| failed("Missing video reference"))?;

                    step(&browser, "clearPrompt", Value::Null)?;
                    step(&browser, "promptCleared", Value::Null)?;
                    pause(Pace::ActionSettle, check_cancelled)?;

                    let parsed_parts = crate::automation::motion_prompt::parts(request.prompt);
                    let has_inline = [
                        parsed_parts.iter().any(|p| matches!(p, crate::automation::motion_prompt::Part::Video)),
                        parsed_parts.iter().any(|p| matches!(p, crate::automation::motion_prompt::Part::Image)),
                    ];
                    let mut mention_counts = [0usize, 0usize];
                    let mut mention_specs: Vec<Value> = Vec::new();
                    let kind_labels = ["video", "image"];

                    for index in 0..2 {
                        if has_inline[index] {
                            continue;
                        }
                        let kind = kind_labels[index];
                        let (display_name, aliases) = assets[index]
                            .as_ref()
                            .ok_or_else(|| failed("Motion reference missing"))?;
                        let mut mention_names = aliases.clone();
                        if !display_name.is_empty() && !mention_names.contains(display_name) {
                            mention_names.insert(0, display_name.clone());
                        }
                        let search_stem = aliases.get(1).cloned().unwrap_or_else(|| aliases[0].clone());
                        self.notify(format!("{seg_label}: Adding @{kind} ({}) to Ingredients...", mention_names[0]));
                        attach_ingredient_to_prompt(
                            &browser,
                            &search_stem,
                            &mention_names,
                            kind,
                            request.total_segments == 1,
                            check_cancelled,
                        )?;
                        pause(Pace::ActionSettle, check_cancelled)?;
                        mention_counts[index] = 1;
                        mention_specs.push(json!({"names": aliases, "kind": kind, "count": 1}));
                    }

                    let mut last_char_was_ws = true;
                    for part in &parsed_parts {
                        match part {
                            crate::automation::motion_prompt::Part::Text(raw_text) => {
                                let text = raw_text.trim_matches('\r');
                                if text.is_empty() {
                                    continue;
                                }
                                step(&browser, "focus", Value::Null)?;
                                pause(Pace::TypingPreFocus, check_cancelled)?;
                                type_human_lines(&browser, text, check_cancelled)?;
                                last_char_was_ws = text.chars().next_back().is_some_and(char::is_whitespace);
                                pause(Pace::ActionSettle, check_cancelled)?;
                            }
                            crate::automation::motion_prompt::Part::Video
                            | crate::automation::motion_prompt::Part::Image => {
                                let (index, kind) = if matches!(part, crate::automation::motion_prompt::Part::Video) {
                                    (0, "video")
                                } else {
                                    (1, "image")
                                };
                                if mention_counts[index] > 0 {
                                    continue;
                                }
                                let (display_name, aliases) = assets[index]
                                    .as_ref()
                                    .ok_or_else(|| failed("Motion reference missing"))?;
                                let mut mention_names = aliases.clone();
                                if !display_name.is_empty() && !mention_names.contains(display_name) {
                                    mention_names.insert(0, display_name.clone());
                                }
                                let search_stem = aliases.get(1).cloned().unwrap_or_else(|| aliases[0].clone());
                                self.notify(format!("{seg_label}: Attaching @{kind} ({})...", mention_names[0]));
                                attach_inline_mention(
                                    &browser,
                                    &search_stem,
                                    &mention_names,
                                    kind,
                                    request.total_segments == 1,
                                    !last_char_was_ws,
                                    check_cancelled,
                                )?;
                                pause(Pace::ActionSettle, check_cancelled)?;
                                mention_counts[index] = 1;
                                last_char_was_ws = true;
                                mention_specs.push(json!({"names": aliases, "kind": kind, "count": 1}));
                            }
                        }
                    }

                    if mention_counts[0] == 0 || mention_counts[1] == 0 {
                        return Err(failed("Both video and image references must be attached to prompt"));
                    }

                    let body = crate::automation::motion_prompt::body_text(request.prompt);

                    self.notify(format!("{seg_label}: Validating prompt and attachments..."));
                    step(
                        &browser,
                        "submitReady",
                        json!({"body": body, "mentions": mention_specs}),
                    )?;

                    // Re-read estimated cost after attaching ingredients right before Generate.
                    step(&browser, "settings", Value::Null)?;
                    let attached_cost = read_estimated_cost(&browser);
                    step(&browser, "closeSettings", Value::Null)?;
                    step(
                        &browser,
                        "submitReady",
                        json!({"body": body, "mentions": mention_specs}),
                    )?;
                    if let Some(cost) = attached_cost.or(self.last_cost) {
                        self.last_cost = Some(cost);
                        self.notify(format!(
                            "{seg_label}: Credit check: balance {remaining}, estimated prompt cost {cost} credits."
                        ));
                        if remaining < cost {
                            let _ = step(&browser, "clearPrompt", Value::Null);
                            self.notify(format!(
                                "{seg_label}: Insufficient credits (balance {remaining} < prompt cost {cost}). Switching to next profile..."
                            ));
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: cost,
                            });
                        }
                    }

                    pause(Pace::PreSubmit, check_cancelled)?;
                    let snapshot = browser.eval(&script("beforeSubmit", json!({"referenceNames": &all_ref_names})))?;
                    let project = snapshot["projectPath"]
                        .as_str()
                        .filter(|path| path.starts_with("/project/") && path.len() > "/project/".len())
                        .ok_or_else(|| failed("Could not identify the Flow project before submitting"))?;
                    let previous = snapshot["previous"]
                        .as_array()
                        .ok_or_else(|| failed("Could not record previously generated Flow videos"))?;

                    let project_url = format!("https://flow.google.com{project}");
                    let mut receipt = json!({
                        "project": project_url,
                        "profileId": request.profile_id,
                        "segmentIndex": request.segment_index,
                        "reference": motion.1[0],
                        "previous": previous,
                        "status": "submission_unconfirmed"
                    });
                    let _ = crate::atomic_store::write(
                        &self.folder.join("active-project.json"),
                        json!({"projectUrl": project_url, "profileId": request.profile_id})
                            .to_string()
                            .as_bytes(),
                    );
                    record(&receipt)?;

                    let inspect_project = || {
                        failed(format!(
                            "Flow submission could not be resolved. Check {project_url} before retrying."
                        ))
                    };

                    let submit = wait_stage(&browser, "submitTarget", Value::Null, 20)?;
                    self.notify(format!("{seg_label}: Clicking Generate..."));
                    browser.click_at(&submit).map_err(|_| inspect_project())?;
                    self.notify(format!("{seg_label}: Waiting for Flow to start generation..."));

                    let poll_payload = json!({
                        "previous": previous,
                        "referenceNames": &all_ref_names
                    });
                    let submitted = browser
                        .wait(&script("submission", poll_payload.clone()), 60)
                        .map_err(|_| inspect_project())?;
                    if submitted["status"] == "error" {
                        let reason = submitted["reason"].as_str().unwrap_or("Generation failed");
                        if is_credit_error(reason) {
                            receipt["status"] = json!("insufficient_credits");
                            let _ = record(&receipt);
                            self.notify(format!(
                                "{seg_label}: Flow reported insufficient credits ({reason}). Switching to next profile..."
                            ));
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: self.last_cost.unwrap_or(remaining.saturating_add(1)),
                            });
                        }
                        receipt["status"] = json!("error");
                        let _ = record(&receipt);
                        return Err(failed(format!("Google Flow rejected {seg_label}: {reason}")));
                    }

                    receipt["status"] = submitted["status"].clone();
                    record(&receipt)?;

                    let res = if submitted["status"] == "pending" {
                        self.notify(format!("{seg_label}: Rendering video in Flow canvas..."));
                        let gen_start = Instant::now();
                        let mut last_gen_notify = Instant::now();
                        let deadline = Instant::now() + Duration::from_secs(600);
                        let mut consecutive_eval_errors = 0u32;
                        let mut final_val = None;
                        while Instant::now() < deadline {
                            check_cancelled()?;
                            match browser.eval(&script("result", poll_payload.clone())) {
                                Ok(val) => {
                                    consecutive_eval_errors = 0;
                                    if is_terminal_generation_result(&val) {
                                        final_val = Some(val);
                                        break;
                                    }
                                }
                                Err(err) => {
                                    consecutive_eval_errors += 1;
                                    if matches!(err, AutomationError::LoginRequired | AutomationError::Cancelled) {
                                        return Err(err);
                                    }
                                    if consecutive_eval_errors >= 5 {
                                        return Err(err);
                                    }
                                }
                            }
                            if last_gen_notify.elapsed() >= Duration::from_secs(4) {
                                let s = gen_start.elapsed().as_secs();
                                let pct = browser
                                    .eval(&script("generationProgress", Value::Null))
                                    .ok()
                                    .and_then(|v| v["percent"].as_u64());
                                if let Some(p) = pct {
                                    self.notify(format!("{seg_label}: Generating video... ({p}%, {s}s)"));
                                } else {
                                    self.notify(format!("{seg_label}: Generating video... ({s}s elapsed)"));
                                }
                                last_gen_notify = Instant::now();
                            }
                            sleep_ms_cancellable(800, check_cancelled)?;
                        }
                        final_val.ok_or_else(inspect_project)?
                    } else {
                        submitted
                    };
                    if res["status"] == "error" {
                        let reason = res["reason"].as_str().unwrap_or("Generation failed");
                        if is_credit_error(reason) {
                            receipt["status"] = json!("insufficient_credits");
                            let _ = record(&receipt);
                            self.notify(format!(
                                "{seg_label}: Flow reported insufficient credits ({reason}). Switching to next profile..."
                            ));
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: self.last_cost.unwrap_or(remaining.saturating_add(1)),
                            });
                        }
                    }
                    (receipt, res)
                }
            };

            receipt["status"] = result["status"].clone();
            if let Some(mid) = result["mediaId"].as_str() {
                receipt["mediaId"] = json!(mid);
            }
            if let Some(u) = result["url"].as_str() {
                receipt["url"] = json!(u);
            }
            record(&receipt)?;

            let url = match result["status"].as_str() {
                Some("complete") => result["url"]
                    .as_str()
                    .ok_or_else(|| failed("Flow result did not contain a video URL"))?,
                Some("ambiguous") => {
                    return Err(failed("Flow returned multiple candidate videos for this segment"));
                }
                _ => {
                    let reason = result["reason"].as_str().unwrap_or("Generation failed");
                    return Err(failed(format!("Google Flow reported a generation error: {reason}")));
                }
            };
            let media_id = result["mediaId"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| canonical_asb_id(url))
                .ok_or_else(|| failed("Flow result missing media ID"))?;

            let project_url = receipt["project"].as_str().unwrap_or("https://flow.google.com");
            let target = self.folder.join(format!("clip-{}.mp4", request.segment_index));
            let part_target = self.folder.join(format!("clip-{}.mp4.part", request.segment_index));
            self.notify(format!("{seg_label}: Generation complete! Downloading clip-{}.mp4...", request.segment_index));
            self.download_clip(&browser, &media_id, url, &part_target, &target, &seg_label, project_url)?;

            self.notify(format!("{seg_label}: Downloaded clip-{}.mp4.", request.segment_index));
            receipt["downloadPath"] = json!(target);
            receipt["status"] = json!("downloaded");
            receipt["mediaId"] = json!(media_id);
            receipt["url"] = json!(url);
            record(&receipt)?;
            if request.segment_index < request.total_segments {
                pause(Pace::BetweenItems, check_cancelled)?;
            }
            Ok(target)
        })();

        if matches!(res, Err(AutomationError::Failed(_))) {
            let shot = self.folder.join("last-error.png");
            if browser.capture_screenshot(&shot).is_ok() {
                self.notify(format!("Saved error screenshot: {}", shot.display()));
            }
        }
        self.browser = Some((request.profile_id.to_owned(), browser));
        res
    }
}

