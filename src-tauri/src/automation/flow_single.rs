#![cfg(windows)]

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::{
    browser::{failed, Browser},
    bulk_project::{
        clamp_bulk_duration, estimate_bulk_video_credits, expected_plain_body,
        normalize_asset_stem, split_prompt_mentions, PromptSegment,
    },
    flow_session::{
        accept_cookie_banner, attach_ingredient_to_prompt, attach_inline_mention, canonical_asb_id,
        clear_blocking_modal, download_flow_media, is_credit_error, is_terminal_generation_result,
        read_credits, rename_canvas_image, script, set_duration, step, type_human_lines, wait_stage,
    },
    pacing::{jitter_ms, pause, sleep_ms_cancellable, Pace},
    AutomationError,
};

const FLOW_HOSTS: &[&str] = &["flow.google.com"];
const FLOW_SINGLE_TITLE: &str = "FlowPilot - Flow Studio";

pub(crate) enum FlowAction {
    AcceptCookies,
    GenerateImage,
    GenerateVideo,
}

pub(crate) struct FlowSingleRequest {
    pub(crate) action: FlowAction,
    pub(crate) profile_id: String,
    pub(crate) project_url: Option<String>,
    pub(crate) prompt: String,
    pub(crate) reference_images: Vec<PathBuf>,
    pub(crate) aspect_ratio: String,
    pub(crate) model: String,
    pub(crate) quality: String,
    pub(crate) duration: Option<u32>,
    pub(crate) min_credits: Option<u64>,
    pub(crate) output_path: Option<PathBuf>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FlowSingleResult {
    pub(crate) action: String,
    pub(crate) profile_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) project_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) canvas_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) media_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) accepted: Option<bool>,
}

fn no_cancel() -> Result<(), AutomationError> {
    super::batch_runtime::check_cancelled()
}

fn upload_search_query(stem: &str, path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(stem)
        .to_string()
}

pub(super) fn ref_aliases(stem: &str, path: &Path) -> Vec<String> {
    let mut aliases = Vec::new();
    if let Some(name) = path.file_name().and_then(|v| v.to_str()).map(str::trim).filter(|s| !s.is_empty()) {
        aliases.push(name.to_string());
    }
    if let Some(fstem) = path.file_stem().and_then(|v| v.to_str()).map(str::trim).filter(|s| !s.is_empty()) {
        if !aliases.iter().any(|a| a.eq_ignore_ascii_case(fstem)) {
            aliases.push(fstem.to_string());
        }
    }
    // Only include placeholder stem when there is no local file path (e.g. canvas-renamed @gen_image)
    if aliases.is_empty() && !stem.trim().is_empty() {
        aliases.push(stem.trim().to_string());
    }
    aliases
}

pub(super) fn collect_reference_names(refs: &[(PathBuf, String)]) -> Vec<String> {
    let mut names = Vec::new();
    for (path, stem) in refs {
        for alias in ref_aliases(stem, path) {
            if !names.iter().any(|n: &String| n.eq_ignore_ascii_case(&alias)) {
                names.push(alias);
            }
        }
        if !stem.trim().is_empty() && !names.iter().any(|n: &String| n.eq_ignore_ascii_case(stem.trim())) {
            names.push(stem.trim().to_string());
        }
    }
    names
}

pub(super) fn open_flow_project(
    app: &AppHandle,
    profile_id: &str,
    requested_project_url: Option<&str>,
) -> Result<(Browser, String), AutomationError> {
    let start_url = requested_project_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("https://flow.google.com/");
    let browser = Browser::open_with_title(
        app,
        "flow",
        profile_id,
        start_url,
        FLOW_HOSTS,
        FLOW_SINGLE_TITLE,
    )?;
    browser.wait_for_navigation()?;

    let session = wait_stage(&browser, "session", Value::Null, 45)?;
    if session.as_str() == Some("login-required") {
        return Err(AutomationError::LoginRequired);
    }

    pause(Pace::ActionSettle, no_cancel)?;
    let _ = clear_blocking_modal(&browser, true, no_cancel, |_| {})?;

    let current_path = browser
        .eval("location.pathname")
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    if !current_path.starts_with("/project/") {
        step(&browser, "project", Value::Null)?;
        let _ = browser.wait(
            "location.pathname.startsWith('/project/') ? location.href : null",
            45,
        );
        pause(Pace::ActionSettle, no_cancel)?;
        let _ = clear_blocking_modal(&browser, true, no_cancel, |_| {})?;
    }

    step(&browser, "normalMode", Value::Null)?;
    step(&browser, "normalReady", Value::Null)?;
    pause(Pace::ActionSettle, no_cancel)?;

    let project_url = browser
        .eval("location.href")
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| start_url.to_string());
    Ok((browser, project_url))
}

pub(super) fn ensure_reference_images_on_canvas(
    browser: &Browser,
    refs: &[(PathBuf, String)],
) -> Result<(), AutomationError> {
    for (path, stem) in refs {
        let aliases = ref_aliases(stem, path);
        let exists = browser
            .eval(&script("assetExists", json!({ "names": aliases, "kind": "image" })))
            .unwrap_or(Value::Null);
        if exists.as_str().is_some() {
            continue;
        }
        let _ = clear_blocking_modal(browser, false, no_cancel, |_| {})?;
        step(browser, "beforeUpload", Value::Null)?;
        pause(Pace::TypingPreFocus, no_cancel)?;
        browser
            .upload_from_chooser(
                path,
                || {
                    let add = wait_stage(browser, "addTarget", Value::Null, 25)?;
                    browser.click_at(&add)?;
                    step(browser, "uploadMenuReady", Value::Null)?;
                    pause(Pace::MenuOpen, no_cancel)?;
                    step(browser, "focusUpload", Value::Null)?;
                    let upload_pt = wait_stage(browser, "uploadPointerFallback", Value::Null, 10)?;
                    browser.click_at(&upload_pt)
                },
                &script("uploadTrace", Value::Null),
                &script("uploadPointerFallback", Value::Null),
                &script("approveConsent", Value::Null),
            )
            .map_err(|err| failed(format!("Reference upload ({stem}): {err:?}")))?;
        let started = Instant::now();
        let mut uploaded_confirmed = false;
        while started.elapsed() < Duration::from_secs(120) {
            let check = browser
                .eval(&script("asset", json!({ "names": aliases, "kind": "image" })))
                .unwrap_or(Value::Null);
            if check.as_str().is_some_and(|s| s != "consent-required") {
                uploaded_confirmed = true;
                break;
            }
            sleep_ms_cancellable(800, no_cancel)?;
        }
        if !uploaded_confirmed {
            return Err(failed(format!(
                "Timed out waiting for uploaded asset ({stem}) to appear on Flow canvas"
            )));
        }
        pause(Pace::ActionSettle, no_cancel)?;
    }
    Ok(())
}

pub(super) fn compose_prompt_and_refs(
    browser: &Browser,
    prompt: &str,
    refs: &[(PathBuf, String)],
) -> Result<(), AutomationError> {
    step(browser, "clearPrompt", Value::Null)?;
    step(browser, "promptCleared", Value::Null)?;
    pause(Pace::ActionSettle, no_cancel)?;

    let stems: Vec<String> = refs.iter().map(|(_, s)| s.clone()).collect();
    let path_map: HashMap<String, PathBuf> = refs
        .iter()
        .map(|(p, s)| (s.to_ascii_lowercase(), p.clone()))
        .collect();
    let segments = split_prompt_mentions(prompt, &stems);
    let plain_body = expected_plain_body(&segments);

    let mut inline_used: HashSet<String> = HashSet::new();
    for seg in &segments {
        if let PromptSegment::Mention(stem) = seg {
            inline_used.insert(stem.to_ascii_lowercase());
        }
    }

    let mut mention_specs: Vec<Value> = Vec::new();
    let mut mention_specs_seen: HashSet<String> = HashSet::new();

    for (path, stem) in refs {
        let key = stem.to_ascii_lowercase();
        if inline_used.contains(&key) || !mention_specs_seen.insert(key) {
            continue;
        }
        let query = upload_search_query(stem, path);
        let aliases = ref_aliases(stem, path);
        attach_ingredient_to_prompt(browser, &query, &aliases, "image", false, no_cancel)?;
        mention_specs.push(json!({ "names": aliases, "kind": "image", "count": 1 }));
        pause(Pace::ActionSettle, no_cancel)?;
    }

    let mut last_char_was_ws = true;
    for seg in &segments {
        match seg {
            PromptSegment::Text(text) => {
                if text.is_empty() {
                    continue;
                }
                step(browser, "focus", Value::Null)?;
                pause(Pace::TypingPreFocus, no_cancel)?;
                type_human_lines(browser, text, no_cancel)?;
                last_char_was_ws = text.chars().next_back().is_some_and(char::is_whitespace);
            }
            PromptSegment::Mention(stem) => {
                let key = stem.to_ascii_lowercase();
                let path = path_map.get(&key).map(PathBuf::as_path).unwrap_or(Path::new(""));
                let query = upload_search_query(stem, path);
                let aliases = ref_aliases(stem, path);
                attach_inline_mention(
                    browser,
                    &query,
                    &aliases,
                    "image",
                    false,
                    !last_char_was_ws,
                    no_cancel,
                )?;
                last_char_was_ws = true;
                if mention_specs_seen.insert(key) {
                    mention_specs.push(json!({ "names": aliases, "kind": "image", "count": 1 }));
                }
                pause(Pace::ActionSettle, no_cancel)?;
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

pub(super) fn poll_generation(
    browser: &Browser,
    result_action: &str,
    payload: &Value,
    timeout_secs: u64,
) -> Result<Value, AutomationError> {
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    let mut err_count = 0u32;
    while Instant::now() < deadline {
        match browser.eval(&script(result_action, payload.clone())) {
            Ok(val) => {
                err_count = 0;
                if is_terminal_generation_result(&val) {
                    return Ok(val);
                }
            }
            Err(err) => {
                err_count += 1;
                if matches!(err, AutomationError::LoginRequired | AutomationError::Cancelled)
                    || err_count >= 8
                {
                    return Err(err);
                }
            }
        }
        sleep_ms_cancellable(jitter_ms(800, 1200), no_cancel)?;
    }
    Err(AutomationError::SubmissionUnconfirmed)
}

pub(super) fn detect_image_ext(path: &Path) -> Option<&'static str> {
    let mut file = fs::File::open(path).ok()?;
    let mut head = [0u8; 12];
    let n = file.read(&mut head).ok()?;
    if n >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF {
        return Some("jpg");
    }
    if n >= 8 && head[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return Some("png");
    }
    if n >= 12 && &head[0..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some("webp");
    }
    if n >= 6 && (&head[0..6] == b"GIF87a" || &head[0..6] == b"GIF89a") {
        return Some("gif");
    }
    None
}

fn resolve_image_target_path(target: &Path, part: &Path) -> PathBuf {
    let Some(actual) = detect_image_ext(part) else {
        return target.to_path_buf();
    };
    let requested = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    let matches = match (requested.as_deref(), actual) {
        (Some("jpg" | "jpeg"), "jpg") => true,
        (Some(req), act) => req == act,
        (None, _) => false,
    };
    if matches {
        target.to_path_buf()
    } else {
        target.with_extension(actual)
    }
}

pub(super) fn download_direct(
    browser: &Browser,
    media_id: &str,
    url: &str,
    is_image: bool,
    quality: &str,
    target: &Path,
) -> Result<PathBuf, AutomationError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let part_ext = if is_image { "png.part" } else { "mp4.part" };
    let part_target = target.with_extension(part_ext);
    let _ = fs::remove_file(&part_target);

    let _suggested = download_flow_media(
        browser,
        media_id,
        url,
        is_image,
        quality,
        &part_target,
        "Flow",
        no_cancel,
        |_| {},
    )?;

    let final_target = if is_image {
        resolve_image_target_path(target, &part_target)
    } else {
        target.to_path_buf()
    };
    if final_target.exists() {
        let _ = fs::remove_file(&final_target);
    }
    fs::rename(&part_target, &final_target).map_err(failed)?;
    Ok(final_target)
}

pub(crate) fn run(app: AppHandle, req: FlowSingleRequest) -> Result<FlowSingleResult, AutomationError> {
    match req.action {
        FlowAction::AcceptCookies => {
            let start_url = req
                .project_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("https://flow.google.com/");
            let browser = Browser::open_with_title(
                &app,
                "flow",
                &req.profile_id,
                start_url,
                FLOW_HOSTS,
                FLOW_SINGLE_TITLE,
            )?;
            browser.wait_for_navigation()?;
            pause(Pace::ActionSettle, no_cancel)?;
            let accepted = accept_cookie_banner(&browser, no_cancel)?;
            Ok(FlowSingleResult {
                action: "accept_cookies".into(),
                profile_id: req.profile_id,
                project_url: None,
                path: None,
                canvas_name: None,
                media_id: None,
                accepted: Some(accepted),
            })
        }
        FlowAction::GenerateImage | FlowAction::GenerateVideo => {
            let is_image = matches!(req.action, FlowAction::GenerateImage);
            let target_path = req
                .output_path
                .ok_or(AutomationError::InvalidInput("Output path is required"))?;
            let refs: Vec<(PathBuf, String)> = req
                .reference_images
                .into_iter()
                .map(|p| {
                    let raw = p.file_stem().and_then(|s| s.to_str()).unwrap_or("ref");
                    let stem = normalize_asset_stem(raw);
                    (p, stem)
                })
                .collect();

            let (browser, project_url) = open_flow_project(
                &app,
                &req.profile_id,
                req.project_url.as_deref(),
            )?;

            let _ = clear_blocking_modal(&browser, false, no_cancel, |_| {})?;
            // Pre-flight credit check (same as Bulk Video / Flow Generation / Motion Control):
            // switch to another profile BEFORE spending credits on a storyboard image if the account lacks credits.
            let required_credits = req.min_credits.unwrap_or_else(|| {
                if is_image {
                    1
                } else {
                    estimate_bulk_video_credits(&req.model, &req.quality, req.duration)
                }
            });
            if required_credits > 0 {
                match read_credits(&browser, no_cancel) {
                    Ok(remaining) if remaining < required_credits => {
                        return Err(AutomationError::InsufficientCredits {
                            remaining,
                            required: required_credits,
                        });
                    }
                    Err(AutomationError::Cancelled) => return Err(AutomationError::Cancelled),
                    _ => {}
                }
            }
            step(&browser, "focus", Value::Null)?;
            step(&browser, "settings", Value::Null)?;
            pause(Pace::ActionSettle, no_cancel)?;
            step(&browser, "mode", json!(if is_image { "image" } else { "videocam" }))?;
            pause(Pace::ActionSettle, no_cancel)?;
            if !is_image {
                step(&browser, "mode", json!("chrome_extension"))?;
                pause(Pace::ActionSettle, no_cancel)?;
            }
            // flow.js accepts crop_* tokens and any plain "N:M" ratio from the menu.
            let crop_mode = match req.aspect_ratio.as_str() {
                "16:9" => "crop_16_9",
                "9:16" | "" => "crop_9_16",
                other => other,
            };
            step(&browser, "mode", json!(crop_mode))?;
            pause(Pace::ActionSettle, no_cancel)?;
            if !req.model.trim().is_empty() {
                step(&browser, "modelMenu", json!(req.model))?;
                pause(Pace::MenuOpen, no_cancel)?;
                step(&browser, "model", json!(req.model))?;
                pause(Pace::ActionSettle, no_cancel)?;
            }
            step(&browser, "outputCount", json!(1))?;
            pause(Pace::ActionSettle, no_cancel)?;
            if !is_image {
                step(&browser, "videoResolution", json!(req.quality))?;
                pause(Pace::ActionSettle, no_cancel)?;
                if let Some((secs, _)) = clamp_bulk_duration(req.duration, &req.model) {
                    let has_dur = browser
                        .eval(&script("hasDurationControl", Value::Null))
                        .unwrap_or(Value::Bool(false))
                        .as_bool()
                        .unwrap_or(false);
                    if has_dur {
                        set_duration(&browser, secs, &req.model, &req.quality, no_cancel)?;
                        pause(Pace::ActionSettle, no_cancel)?;
                    }
                }
            }
            step(&browser, "closeSettings", Value::Null)?;
            pause(Pace::ActionSettle, no_cancel)?;

            if !refs.is_empty() {
                ensure_reference_images_on_canvas(&browser, &refs)?;
            }
            compose_prompt_and_refs(&browser, &req.prompt, &refs)?;

            let ref_names = collect_reference_names(&refs);
            let before_action = if is_image { "beforeImageSubmit" } else { "beforeSubmit" };
            let snapshot = browser.eval(&script(before_action, json!({ "referenceNames": ref_names })))?;
            let previous = snapshot["previous"]
                .as_array()
                .cloned()
                .unwrap_or_default();

            let submit = wait_stage(&browser, "submitTarget", Value::Null, 20)?;
            browser.click_at(&submit)?;

            let poll_payload = json!({ "previous": previous, "referenceNames": ref_names });
            let sub_action = if is_image { "imageSubmission" } else { "submission" };
            let res_action = if is_image { "imageResult" } else { "result" };
            let submitted = browser.wait(&script(sub_action, poll_payload.clone()), 60)?;

            let result = if submitted["status"] == "pending" {
                poll_generation(&browser, res_action, &poll_payload, if is_image { 240 } else { 600 })?
            } else {
                submitted
            };

            if result["status"] == "error" {
                let reason = result["reason"].as_str().unwrap_or("Generation failed");
                if is_credit_error(reason) {
                    return Err(AutomationError::InsufficientCredits { remaining: 0, required: 1 });
                }
                return Err(failed(format!("Google Flow error: {reason}")));
            }
            if result["status"] != "complete" {
                return Err(failed("Flow generation did not complete cleanly"));
            }

            let media_url = result["url"].as_str().unwrap_or("");
            let media_id = result["mediaId"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| canonical_asb_id(media_url))
                .ok_or_else(|| failed("Flow result missing media ID"))?;

            let saved_path =
                download_direct(&browser, &media_id, media_url, is_image, &req.quality, &target_path)?;

            let mut canvas_name = None;
            if is_image {
                if let Some(stem) = saved_path.file_stem().and_then(|s| s.to_str()) {
                    let clean_stem = normalize_asset_stem(stem);
                    if !clean_stem.is_empty()
                        && rename_canvas_image(&browser, &media_id, &clean_stem, "Flow", no_cancel, |_| {}).is_ok()
                    {
                        canvas_name = Some(clean_stem);
                    }
                }
            }

            Ok(FlowSingleResult {
                action: if is_image { "generate_image" } else { "generate_video" }.into(),
                profile_id: req.profile_id,
                project_url: Some(project_url),
                path: Some(saved_path.to_string_lossy().into_owned()),
                canvas_name,
                media_id: Some(media_id),
                accepted: None,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_image_extension_from_magic_bytes() {
        let dir = std::env::temp_dir().join(format!("flowpilot-img-ext-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let jpg_part = dir.join("sample.png.part");
        fs::write(&jpg_part, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01]).unwrap();
        assert_eq!(
            resolve_image_target_path(&dir.join("out.png"), &jpg_part),
            dir.join("out.jpg")
        );
        assert_eq!(
            resolve_image_target_path(&dir.join("out.jpeg"), &jpg_part),
            dir.join("out.jpeg")
        );

        let png_part = dir.join("sample2.png.part");
        fs::write(&png_part, [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D]).unwrap();
        assert_eq!(
            resolve_image_target_path(&dir.join("out.png"), &png_part),
            dir.join("out.png")
        );

        let webp_part = dir.join("sample3.png.part");
        fs::write(&webp_part, b"RIFF\x24\x00\x00\x00WEBP").unwrap();
        assert_eq!(
            resolve_image_target_path(&dir.join("out.png"), &webp_part),
            dir.join("out.webp")
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
