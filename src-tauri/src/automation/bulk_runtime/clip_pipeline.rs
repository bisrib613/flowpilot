#![cfg(windows)]

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use serde_json::{json, Value};

use crate::automation::{
    browser::{failed, Browser},
    bulk_project::{
        clamp_bulk_duration, episode_merged_filename, estimate_bulk_video_credits,
        expected_plain_body, merged_video_filename, referenced_prompt_assets,
        resolve_episode_temp_videos_dir, resolve_project_temp_image_dir,
        resolve_project_temp_videos_dir, scene_clip_filename, split_prompt_mentions,
        NormalizedBulkProject, NormalizedEpisode, NormalizedVideo, PromptSegment,
    },
    flow_session::{
        attach_ingredient_to_prompt, attach_inline_mention, canonical_asb_id, clear_blocking_modal, is_credit_error, script, set_duration, step,
        stream_blob_chunks, type_human_lines, validate_video_file, wait_stage,
    },
    pacing::{pause, retry_with_backoff, Pace},
    AutomationError,
};

use super::{
    asset_pipeline::{asset_aliases, find_local_asset_file},
    check_cancelled, collect_ignored_media_ids, read_json_file, write_json_atomic, BulkSession,
    BulkVideoInput, FlowConfigKey, LogLevel,
};

pub(super) fn find_existing_scene_clip(project_dir: &Path, clip_name: &str) -> Option<PathBuf> {
    let temp_clip = resolve_project_temp_videos_dir(project_dir).join(clip_name);
    if temp_clip.is_file() && validate_video_file(&temp_clip).is_ok() {
        return Some(temp_clip);
    }
    let legacy_clip = project_dir.join(clip_name);
    if legacy_clip.is_file() && validate_video_file(&legacy_clip).is_ok() {
        return Some(legacy_clip);
    }
    None
}

pub(super) fn find_existing_episode_clip(
    project_dir: &Path,
    episode: usize,
    is_episodic: bool,
    clip_name: &str,
) -> Option<PathBuf> {
    if is_episodic {
        let ep_clip = resolve_episode_temp_videos_dir(project_dir, episode, true).join(clip_name);
        if ep_clip.is_file() && validate_video_file(&ep_clip).is_ok() {
            return Some(ep_clip);
        }
        None
    } else {
        find_existing_scene_clip(project_dir, clip_name)
    }
}

pub(super) fn video_receipt_filename(episode: usize, video_index: usize, is_episodic: bool) -> String {
    if is_episodic {
        format!("video-ep{episode:02}-{:02}.json", video_index + 1)
    } else {
        format!("video-{:02}.json", video_index + 1)
    }
}

pub(super) fn episode_final_mp4_path(
    project_dir: &Path,
    project: &NormalizedBulkProject,
    ep: &NormalizedEpisode,
) -> PathBuf {
    if project.is_episodic {
        project_dir.join(episode_merged_filename(ep.episode, ep.title.as_deref()))
    } else {
        project_dir.join(merged_video_filename(&project.project_name))
    }
}

pub(super) fn is_episode_complete_on_disk(
    project_dir: &Path,
    project: &NormalizedBulkProject,
    ep: &NormalizedEpisode,
    output_mode: &str,
) -> bool {
    let all_clips_present = ep.videos.iter().all(|v| {
        let clip_name = scene_clip_filename(v.scene_number, ep.videos.len());
        find_existing_episode_clip(project_dir, ep.episode, project.is_episodic, &clip_name)
            .is_some()
    });
    if !all_clips_present {
        return false;
    }
    if output_mode == "merge" {
        let mp4 = episode_final_mp4_path(project_dir, project, ep);
        return mp4.is_file() && validate_video_file(&mp4).is_ok();
    }
    true
}


impl BulkSession<'_> {
    pub(super) fn configure_video_mode(
        &mut self,
        browser: &Browser,
        profile_id: &str,
        current_url: &str,
        input: &BulkVideoInput,
        video: &NormalizedVideo,
        label: &str,
    ) -> Result<(), AutomationError> {
        let clamped = clamp_bulk_duration(video.duration, &input.model);
        let desired_duration = clamped.map(|(secs, _)| secs);
        let desired = FlowConfigKey::Video {
            profile: profile_id.to_owned(),
            project_url: current_url.to_owned(),
            model: input.model.clone(),
            aspect_ratio: input.aspect_ratio.clone(),
            quality: input.quality.clone(),
            duration: desired_duration,
        };

        if self.configured_key.as_ref() != Some(&desired) {
            let _ = clear_blocking_modal(browser, false, check_cancelled, |m| {
                self.tracker.emit(LogLevel::Info, m);
            })?;
            step(browser, "focus", Value::Null)?;
            step(browser, "settings", Value::Null)?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "mode", json!("videocam"))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "mode", json!("chrome_extension"))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(
                browser,
                "mode",
                json!(if input.aspect_ratio == "9:16" {
                    "crop_9_16"
                } else {
                    "crop_16_9"
                }),
            )?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "modelMenu", json!(input.model))?;
            pause(Pace::MenuOpen, check_cancelled)?;
            step(browser, "model", json!(input.model))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "videoResolution", json!(input.quality))?;
            pause(Pace::ActionSettle, check_cancelled)?;
            step(browser, "outputCount", json!(1))?;
            pause(Pace::ActionSettle, check_cancelled)?;

            let has_duration = browser
                .eval(&script("hasDurationControl", Value::Null))
                .unwrap_or(Value::Bool(false))
                .as_bool()
                .unwrap_or(false);
            if has_duration {
                if let Some((secs, was_clamped)) = clamped {
                    if was_clamped {
                        if let Some(req) = video.duration {
                            self.tracker.emit(
                                LogLevel::Warn,
                                format!("[{label}] Scene #{} duration {req}s clamped to {secs}s for {}.", video.scene_number, input.model),
                            );
                        }
                    }
                    set_duration(browser, secs, &input.model, &input.quality, check_cancelled)?;
                    pause(Pace::ActionSettle, check_cancelled)?;
                }
            } else if video.duration.is_some()
                && self.fixed_duration_logged_models.insert(input.model.clone())
            {
                self.tracker.emit(
                    LogLevel::Info,
                    format!("Model {} uses fixed clip duration; per-scene duration skipped.", input.model),
                );
            }

            step(browser, "closeSettings", Value::Null)?;
            pause(Pace::ActionSettle, check_cancelled)?;
            self.configured_key = Some(desired);
        }
        Ok(())
    }

    pub(super) fn ensure_assets_on_canvas(
        &mut self,
        browser: &Browser,
        profile_id: &str,
        current_url: &str,
        stems: &[String],
        local_assets: &HashMap<String, PathBuf>,
        label: &str,
    ) -> Result<bool, AutomationError> {
        let mut missing_assets: Vec<(PathBuf, String)> = Vec::new();
        let mut missing_keys: HashSet<String> = HashSet::new();
        for stem in stems {
            check_cancelled()?;
            let key = stem.to_ascii_lowercase();
            if self.canvas_assets.contains(&(
                profile_id.to_owned(),
                current_url.to_owned(),
                key.clone(),
            )) || !missing_keys.insert(key.clone())
            {
                continue;
            }
            let Some(path) = local_assets
                .get(&key)
                .cloned()
                .or_else(|| find_local_asset_file(self.project_dir, stem))
            else {
                return Err(failed(format!(
                    "[{label}] Required asset @{stem} not found in {} (or {}).",
                    resolve_project_temp_image_dir(self.project_dir).display(),
                    self.project_dir.display()
                )));
            };
            missing_assets.push((path, stem.clone()));
        }
        if missing_assets.is_empty() {
            return Ok(false);
        }
        let reloaded_during_upload = self.upload_assets_batch(browser, &missing_assets)?;
        for (_, stem) in &missing_assets {
            self.canvas_assets.insert((
                profile_id.to_owned(),
                current_url.to_owned(),
                stem.to_ascii_lowercase(),
            ));
        }
        Ok(reloaded_during_upload)
    }

    pub(super) fn preupload_local_assets(
        &mut self,
        profile_id: &str,
        assets: &[(PathBuf, String)],
    ) -> Result<(), AutomationError> {
        if assets.is_empty() {
            return Ok(());
        }
        check_cancelled()?;
        let browser_ref = self.ensure_browser(profile_id)?;
        let current_url = browser_ref
            .eval("location.href")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "https://flow.google.com/".to_string());
        let (_, browser) = self.browser.take().ok_or_else(|| failed("Flow browser unavailable"))?;

        let outcome = (|| -> Result<(), AutomationError> {
            let _ = clear_blocking_modal(&browser, false, check_cancelled, |m| {
                self.tracker.emit(LogLevel::Info, m);
            })?;
            step(&browser, "normalMode", Value::Null)?;
            step(&browser, "normalReady", Value::Null)?;

            let mut to_upload: Vec<(PathBuf, String)> = Vec::new();
            let mut seen_keys: HashSet<String> = HashSet::new();
            for (path, stem) in assets {
                let key = stem.to_ascii_lowercase();
                if self.canvas_assets.contains(&(
                    profile_id.to_owned(),
                    current_url.clone(),
                    key.clone(),
                )) || !seen_keys.insert(key)
                {
                    continue;
                }
                to_upload.push((path.clone(), stem.clone()));
            }
            if to_upload.is_empty() {
                return Ok(());
            }
            self.tracker.emit(
                LogLevel::Info,
                format!(
                    "Pre-uploading {} existing local asset(s) to Flow canvas...",
                    to_upload.len()
                ),
            );
            let reloaded = self.upload_assets_batch(&browser, &to_upload)?;
            for (_, stem) in &to_upload {
                self.canvas_assets.insert((
                    profile_id.to_owned(),
                    current_url.clone(),
                    stem.to_ascii_lowercase(),
                ));
            }
            if reloaded {
                self.configured_key = None;
            }
            Ok(())
        })();

        self.browser = Some((profile_id.to_owned(), browser));
        outcome
    }

    pub(super) fn compose_prompt_with_assets(
        &self,
        browser: &Browser,
        prompt: &str,
        assets: &[String],
        local_assets: &HashMap<String, PathBuf>,
        label: &str,
    ) -> Result<(), AutomationError> {
        step(browser, "clearPrompt", Value::Null)?;
        step(browser, "promptCleared", Value::Null)?;
        pause(Pace::ActionSettle, check_cancelled)?;

        let segments = split_prompt_mentions(prompt, assets);
        let plain_body = expected_plain_body(&segments);
        let inline_mentioned: HashSet<String> = referenced_prompt_assets(prompt, assets)
            .into_iter()
            .map(|s| s.to_ascii_lowercase())
            .collect();

        let mut attached_total = 0usize;
        let mut last_char_was_ws = true;
        let mut mention_specs_seen = HashSet::new();
        let mut mention_specs = Vec::new();

        // Attach assets declared in `assets` that are NOT written as inline `@mention`
        // directly to the prompt's Ingredients bar via the `+` button, without prepending `@` text.
        for stem in assets {
            check_cancelled()?;
            let key = stem.to_ascii_lowercase();
            if inline_mentioned.contains(&key) || !mention_specs_seen.insert(key.clone()) {
                continue;
            }
            let local_path = local_assets.get(&key).map(PathBuf::as_path);
            let aliases = asset_aliases(stem, local_path);
            attach_ingredient_to_prompt(browser, stem, &aliases, "image", false, check_cancelled)?;
            let counts = browser
                .eval(&script("countAttachedMentions", Value::Null))
                .unwrap_or(Value::Null);
            let new_total = counts["total"].as_u64().unwrap_or(0) as usize;
            if new_total <= attached_total {
                return Err(failed(format!(
                    "[{label}] Ingredient asset {stem} did not attach to the Flow prompt."
                )));
            }
            attached_total = new_total;
            mention_specs.push(json!({
                "names": aliases,
                "kind": "image",
                "count": 1
            }));
            pause(Pace::ActionSettle, check_cancelled)?;
        }

        for seg in &segments {
            check_cancelled()?;
            match seg {
                PromptSegment::Text(text) => {
                    if text.is_empty() {
                        continue;
                    }
                    step(browser, "focus", Value::Null)?;
                    pause(Pace::TypingPreFocus, check_cancelled)?;
                    type_human_lines(browser, text, check_cancelled)?;
                    last_char_was_ws = text.chars().next_back().is_some_and(char::is_whitespace);
                }
                PromptSegment::Mention(stem) => {
                    let local_path = local_assets
                        .get(&stem.to_ascii_lowercase())
                        .map(PathBuf::as_path);
                    let aliases = asset_aliases(stem, local_path);
                    attach_inline_mention(browser, stem, &aliases, "image", false, !last_char_was_ws, check_cancelled)?;
                    let counts = browser
                        .eval(&script("countAttachedMentions", Value::Null))
                        .unwrap_or(Value::Null);
                    let new_total = counts["total"].as_u64().unwrap_or(0) as usize;
                    if new_total <= attached_total {
                        return Err(failed(format!(
                            "[{label}] Mention @{stem} did not produce an inline/attached chip in Flow."
                        )));
                    }
                    attached_total = new_total;
                    last_char_was_ws = true;
                    if mention_specs_seen.insert(stem.to_ascii_lowercase()) {
                        mention_specs.push(json!({
                            "names": aliases,
                            "kind": "image",
                            "count": 1
                        }));
                    }
                    pause(Pace::ActionSettle, check_cancelled)?;
                }
            }
        }

        step(
            browser,
            "submitReady",
            json!({ "body": plain_body, "mentions": mention_specs }),
        )?;
        Ok(())
    }

    pub(super) fn download_video_clip(
        &self,
        browser: &Browser,
        media_id: &str,
        url: &str,
        quality: &str,
        target: &Path,
        label: &str,
        project_url: &str,
    ) -> Result<(), AutomationError> {
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        let part_target = target.with_extension("mp4.part");
        let res = retry_with_backoff(3, 1200, check_cancelled, |attempt| {
            if attempt > 0 {
                self.tracker
                    .emit(LogLevel::Info, format!("[{label}] Retrying video download..."));
            }
            let _ = fs::remove_file(&part_target);
            let native_res = self.native_ui_download(browser, media_id, &part_target, false, quality, label);
            match native_res {
                Ok(()) => validate_video_file(&part_target),
                Err(native_err) => {
                    if matches!(native_err, AutomationError::Cancelled | AutomationError::LoginRequired) {
                        return Err(native_err);
                    }
                    if url.contains("/asb/") && !url.contains("=mm,") {
                        return Err(native_err);
                    }
                    let size = browser
                        .eval_timeout(&script("downloadStart", json!(url)), 60)?
                        .as_u64()
                        .filter(|s| *s > 1024 && *s <= 128 * 1024 * 1024)
                        .ok_or_else(|| failed("Flow returned an invalid video download size"))?;
                    stream_blob_chunks(browser, size, &part_target, label, check_cancelled, |m| {
                        self.tracker.emit(LogLevel::Info, m);
                    })?;
                    let _ = browser.eval(&script("downloadClear", Value::Null));
                    validate_video_file(&part_target)
                }
            }?;
            if target.exists() {
                let _ = fs::remove_file(target);
            }
            fs::rename(&part_target, target).map_err(failed)?;
            Ok(())
        });
        if res.is_err() {
            let _ = fs::remove_file(&part_target);
            if let Err(ref e) = res {
                if matches!(e, AutomationError::Failed(_)) {
                    return Err(failed(format!(
                        "[{label}] Video download failed ({e:?}). Output remains in {project_url}"
                    )));
                }
            }
        }
        res
    }

    pub(super) fn generate_single_video(
        &mut self,
        profile_id: &str,
        input: &BulkVideoInput,
        video: &NormalizedVideo,
        episode: usize,
        label: &str,
        receipt_filename: &str,
        target: &Path,
        local_assets: &HashMap<String, PathBuf>,
    ) -> Result<(), AutomationError> {
        check_cancelled()?;
        let receipt_path = self.job_dir.join(receipt_filename);
        let clip_name = target
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("scene.mp4")
            .to_string();

        let browser_ref = self.ensure_browser(profile_id)?;
        let current_url = browser_ref
            .eval("location.href")
            .ok()
            .and_then(|v| v.as_str().map(str::to_owned))
            .unwrap_or_else(|| "https://flow.google.com/".to_string());
        let (_, browser) = self.browser.take().ok_or_else(|| failed("Flow browser unavailable"))?;

        let outcome = (|| -> Result<(), AutomationError> {
            step(&browser, "normalMode", Value::Null)?;
            step(&browser, "normalReady", Value::Null)?;

            // Attempt 0-credit resume adoption if this scene was previously submitted on the same profile.
            let mut adopted: Option<(Value, Value)> = None;
            if let Some(receipt_val) = read_json_file(&receipt_path) {
                let status = receipt_val["status"].as_str().unwrap_or("");
                if receipt_val["profileId"].as_str() == Some(profile_id)
                    && matches!(status, "complete" | "pending" | "submission_unconfirmed")
                {
                    let ignore_media_ids = collect_ignored_media_ids(
                        self.job_dir,
                        "video-",
                        "downloaded",
                        &receipt_path,
                        Some(&receipt_val),
                    );
                    let target_media_id = if status == "complete" {
                        receipt_val["mediaId"].as_str().map(str::to_owned)
                    } else {
                        None
                    };
                    let existing = browser
                        .eval(&script(
                            "existingResult",
                            json!({
                                "referenceNames": [],
                                "ignoreMediaIds": ignore_media_ids,
                                "targetMediaId": target_media_id
                            }),
                        ))
                        .unwrap_or(Value::Null);
                    if existing["status"] == "complete" && existing["url"].as_str().is_some() {
                        self.tracker.emit(
                            LogLevel::Info,
                            format!("[{label}] Adopted completed {clip_name} from canvas (0 credits)."),
                        );
                        adopted = Some((receipt_val, existing));
                    }
                }
            }

            let (mut receipt, result) = match adopted {
                Some(pair) => pair,
                None => {
                    let estimated_cost =
                        estimate_bulk_video_credits(&input.model, &input.quality, video.duration);
                    let remaining = self.ensure_profile_credits(&browser, profile_id)?;
                    if remaining < estimated_cost {
                        self.tracker.emit(
                            LogLevel::Warn,
                            format!("[{label}] Profile {profile_id} credits low ({remaining} < {estimated_cost}), switching profile..."),
                        );
                        return Err(AutomationError::InsufficientCredits {
                            remaining,
                            required: estimated_cost,
                        });
                    }

                    let _ = clear_blocking_modal(&browser, false, check_cancelled, |m| {
                        self.tracker.emit(LogLevel::Info, m);
                    })?;
                    self.configure_video_mode(
                        &browser,
                        profile_id,
                        &current_url,
                        input,
                        video,
                        &label,
                    )?;

                    let reloaded_during_upload = self.ensure_assets_on_canvas(
                        &browser,
                        profile_id,
                        &current_url,
                        &video.assets,
                        local_assets,
                        &label,
                    )?;
                    if reloaded_during_upload {
                        self.configured_key = None;
                        self.configure_video_mode(
                            &browser,
                            profile_id,
                            &current_url,
                            input,
                            video,
                            &label,
                        )?;
                    }

                    self.compose_prompt_with_assets(
                        &browser,
                        &video.prompt,
                        &video.assets,
                        local_assets,
                        &label,
                    )?;

                    pause(Pace::PreSubmit, check_cancelled)?;
                    let snapshot = browser.eval(&script(
                        "beforeSubmit",
                        json!({ "referenceNames": [] }),
                    ))?;
                    let project = snapshot["projectPath"]
                        .as_str()
                        .filter(|p| p.starts_with("/project/") && p.len() > "/project/".len())
                        .ok_or_else(|| failed("Could not identify Flow project before video submit"))?;
                    let previous = snapshot["previous"]
                        .as_array()
                        .ok_or_else(|| failed("Could not record previous Flow videos"))?;
                    let project_url = format!("https://flow.google.com{project}");

                    let mut receipt = json!({
                        "episode": episode,
                        "sceneNumber": video.scene_number,
                        "project": project_url,
                        "profileId": profile_id,
                        "previous": previous,
                        "status": "submission_unconfirmed"
                    });
                    write_json_atomic(&receipt_path, &receipt)?;

                    let submit = wait_stage(&browser, "submitTarget", Value::Null, 25)?;
                    self.tracker.emit(
                        LogLevel::Info,
                        format!("[{label}] Generating {clip_name} on profile {profile_id}..."),
                    );
                    browser.click_at(&submit)?;

                    let poll_payload = json!({
                        "previous": previous,
                        "referenceNames": []
                    });
                    let submitted = browser.wait(&script("submission", poll_payload.clone()), 60)?;
                    if submitted["status"] == "error" {
                        let reason = submitted["reason"].as_str().unwrap_or("Generation failed");
                        if is_credit_error(reason) {
                            receipt["status"] = json!("insufficient_credits");
                            let _ = write_json_atomic(&receipt_path, &receipt);
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: estimated_cost,
                            });
                        }
                        receipt["status"] = json!("error");
                        let _ = write_json_atomic(&receipt_path, &receipt);
                        return Err(failed(format!("Flow rejected {clip_name}: {reason}")));
                    }

                    let next_remaining = remaining.saturating_sub(estimated_cost);
                    self.profile_credits = Some((profile_id.to_owned(), next_remaining));
                    self.tracker.emit(
                        LogLevel::Info,
                        format!("[{label}] Credits used: {estimated_cost} (remaining: {next_remaining})"),
                    );

                    receipt["status"] = submitted["status"].clone();
                    write_json_atomic(&receipt_path, &receipt)?;

                    let res = if submitted["status"] == "pending" {
                        self.poll_generation(
                            &browser,
                            "result",
                            &poll_payload,
                            Value::Null,
                            Duration::from_secs(600),
                            &label,
                            &clip_name,
                        )?
                        .ok_or_else(|| {
                            failed(format!(
                                "Timed out waiting for {clip_name}. Check {project_url}"
                            ))
                        })?
                    } else {
                        submitted
                    };

                    if res["status"] == "error" {
                        let reason = res["reason"].as_str().unwrap_or("Generation failed");
                        if is_credit_error(reason) {
                            receipt["status"] = json!("insufficient_credits");
                            let _ = write_json_atomic(&receipt_path, &receipt);
                            return Err(AutomationError::InsufficientCredits {
                                remaining,
                                required: estimated_cost,
                            });
                        }
                        return Err(failed(format!("Flow video error on {clip_name}: {reason}")));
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
            write_json_atomic(&receipt_path, &receipt)?;

            let url = match result["status"].as_str() {
                Some("complete") => result["url"]
                    .as_str()
                    .ok_or_else(|| failed("Flow result did not contain a video URL"))?,
                Some("ambiguous") => {
                    return Err(failed(format!(
                        "[{label}] Flow returned multiple candidate videos."
                    )));
                }
                _ => {
                    let reason = result["reason"].as_str().unwrap_or("Generation failed");
                    return Err(failed(format!("Google Flow error: {reason}")));
                }
            };
            let media_id = result["mediaId"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| canonical_asb_id(url))
                .ok_or_else(|| failed("Flow result missing media ID"))?;

            let project_url = receipt["project"].as_str().unwrap_or("https://flow.google.com");
            self.download_video_clip(
                &browser,
                &media_id,
                url,
                &input.quality,
                target,
                &label,
                project_url,
            )?;

            receipt["downloadPath"] = json!(target);
            receipt["status"] = json!("downloaded");
            receipt["mediaId"] = json!(media_id);
            receipt["url"] = json!(url);
            write_json_atomic(&receipt_path, &receipt)?;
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