#![cfg(windows)]

use std::{
    fs,
    io::{Read, Write},
    path::Path,
    time::{Duration, Instant},
};

use serde_json::{json, Value};

use super::{
    browser::{failed, Browser},
    pacing::{pause, retry_with_backoff, sleep_ms_cancellable, split_human_chunks, Pace},
    AutomationError,
};

pub(super) fn script(action: &str, value: Value) -> String {
    format!(
        "({})({}, {})",
        include_str!("flow.js"),
        json!(action),
        value
    )
}

pub(super) fn wait_stage(
    browser: &Browser,
    action: &str,
    value: Value,
    timeout: u64,
) -> Result<Value, AutomationError> {
    let label = match value.as_str() {
        Some(s) if !s.is_empty() && s.len() <= 32 => format!("{action}({s})"),
        _ => action.to_string(),
    };
    browser
        .wait(&script(action, value), timeout)
        .map_err(|error| match error {
            AutomationError::Failed(message) => failed(format!("Flow step {label}: {message}")),
            other => other,
        })
}

pub(super) fn step(browser: &Browser, action: &str, value: Value) -> Result<(), AutomationError> {
    wait_stage(browser, action, value, 35).map(|_| ())
}

pub(super) fn canonical_asb_id(url: &str) -> Option<String> {
    let parsed = url.parse::<tauri::Url>().ok()?;
    let path = parsed.path();
    if path.contains("/asb/") {
        let stripped = path.split('=').next().unwrap_or(path);
        Some(stripped.to_string())
    } else {
        Some(match parsed.query() {
            Some(q) => format!("{path}?{q}"),
            None => path.to_string(),
        })
    }
}

pub(super) fn validate_video_file(path: &Path) -> Result<(), AutomationError> {
    let meta = fs::metadata(path).map_err(failed)?;
    if meta.len() < 1024 {
        return Err(failed("Downloaded video file is too small or empty"));
    }
    let mut file = fs::File::open(path).map_err(failed)?;
    let mut head = [0u8; 32];
    let n = file.read(&mut head).map_err(failed)?;
    let slice = &head[..n];
    let trimmed = String::from_utf8_lossy(slice);
    if trimmed.trim_start().starts_with('<') {
        return Err(failed("Flow returned HTML/XML instead of a video stream"));
    }
    let is_mp4 = n >= 8 && &slice[4..8] == b"ftyp";
    let is_webm = n >= 4 && slice.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]);
    if !is_mp4 && !is_webm {
        return Err(failed("Downloaded file is not a valid MP4 or WebM video"));
    }
    Ok(())
}

/// Returns true only when a Flow `result` / `imageResult` poll has reached a final state.
/// `null`, `false`, and `{ "status": "pending" }` mean the tile is still rendering.
pub(super) fn is_terminal_generation_result(val: &Value) -> bool {
    matches!(val["status"].as_str(), Some("complete" | "error" | "ambiguous"))
}

pub(super) fn is_credit_error(reason: &str) -> bool {
    let low = reason.to_ascii_lowercase();
    ["credit", "kredit", "insufficient", "not enough", "out of", "quota", "kuota", "saldo"]
        .iter()
        .any(|needle| low.contains(needle))
}

pub(super) fn read_credits<C>(
    browser: &Browser,
    mut check_cancel: C,
) -> Result<u64, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    step(browser, "openCredits", Value::Null)?;
    pause(Pace::ActionSettle, &mut check_cancel)?;
    let remaining = browser
        .wait(&script("credits", Value::Null), 15)
        .and_then(|balance| {
            balance
                .as_u64()
                .ok_or_else(|| failed("Flow credit balance could not be read"))
        })
        .map_err(|error| {
            failed(format!(
                "Could not verify credits for the active Flow profile: {error:?}"
            ))
        });
    let _ = step(browser, "closeCredits", Value::Null);
    let _ = step(browser, "creditsClosed", Value::Null);
    pause(Pace::TypingPreFocus, &mut check_cancel)?;
    remaining
}

/// Shared pre-flight credit validator for Flow Generation, Bulk Video, and Single Flow (Affiliate).
/// Reads credits once into `cache` if missing and returns `InsufficientCredits` when below `required`.
pub(super) fn ensure_credits<C>(
    browser: &Browser,
    cache: &mut Option<u64>,
    required: u64,
    check_cancel: C,
) -> Result<Option<u64>, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    if required == 0 {
        return Ok(*cache);
    }
    let remaining = match *cache {
        Some(c) => c,
        None => match read_credits(browser, check_cancel) {
            Ok(c) => {
                *cache = Some(c);
                c
            }
            Err(AutomationError::Cancelled) => return Err(AutomationError::Cancelled),
            Err(_) => return Ok(None),
        },
    };
    if remaining < required {
        return Err(AutomationError::InsufficientCredits { remaining, required });
    }
    Ok(Some(remaining))
}

pub(super) fn read_estimated_cost(browser: &Browser) -> Option<u64> {
    browser
        .wait(&script("generationCost", Value::Null), 5)
        .ok()
        .and_then(|v| v.as_u64())
}

pub(super) fn dismiss_consent<C>(
    browser: &Browser,
    mut check_cancel: C,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    for _ in 0..4 {
        let res = browser
            .eval(&script("approveConsent", Value::Null))
            .unwrap_or(Value::Null);
        if res.is_object() || res.as_bool() == Some(true) {
            pause(Pace::ActionSettle, &mut check_cancel)?;
        } else {
            break;
        }
    }
    Ok(())
}

pub(super) fn duration_matches_expected(
    shown_seconds: Option<u32>,
    shown_cost: Option<u64>,
    target_duration: u32,
    model: &str,
    quality: &str,
) -> bool {
    if shown_seconds != Some(target_duration) {
        return false;
    }
    if model.to_ascii_lowercase().contains("omni") {
        if let Some(cost) = shown_cost.filter(|&c| c > 0) {
            let expected_cost =
                super::bulk_project::estimate_bulk_video_credits(model, quality, Some(target_duration));
            if cost != expected_cost {
                return false;
            }
        }
    }
    true
}

pub(super) fn set_duration<C>(
    browser: &Browser,
    target_duration: u32,
    model: &str,
    quality: &str,
    mut check_cancel: C,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    let _ = browser.wait(&script("duration", json!(target_duration)), 4);
    let read_state = || -> (Option<u32>, Option<u64>, bool) {
        let val = browser
            .eval(&script("readDurationState", Value::Null))
            .unwrap_or(Value::Null);
        let secs = val["seconds"].as_u64().map(|v| v as u32);
        let cost = val["cost"].as_u64();
        let is_slider = val["kind"].as_str() == Some("slider");
        (secs, cost, is_slider)
    };

    let (mut shown_secs, mut shown_cost, _) = read_state();
    if duration_matches_expected(shown_secs, shown_cost, target_duration, model, quality) {
        return Ok(());
    }

    if let Ok(pt) = browser.eval(&script("durationSliderPoint", json!(target_duration))) {
        if pt.is_object() {
            let _ = browser.click_at(&pt);
            pause(Pace::TypingPreFocus, &mut check_cancel)?;
        }
    }
    let _ = browser.wait(&script("duration", json!(target_duration)), 6);
    let (s2, c2, is_slider) = read_state();
    shown_secs = s2;
    shown_cost = c2;
    if duration_matches_expected(shown_secs, shown_cost, target_duration, model, quality) {
        return Ok(());
    }

    // Double-verified keyboard nudge for off-by-1 slider rounding (ArrowLeft / ArrowRight)
    if is_slider {
        for _ in 0..8 {
            let Some(cur) = shown_secs else { break };
            if duration_matches_expected(shown_secs, shown_cost, target_duration, model, quality) {
                return Ok(());
            }
            if cur == target_duration {
                // Duration label matches but credit cost still settling; wait briefly and re-read
                pause(Pace::ActionSettle, &mut check_cancel)?;
            } else {
                let _ = browser.eval(&script("focusDurationSlider", Value::Null));
                if cur < target_duration {
                    let _ = browser.press_key("ArrowRight", "ArrowRight", 39);
                } else {
                    let _ = browser.press_key("ArrowLeft", "ArrowLeft", 37);
                }
                pause(Pace::TypingPreFocus, &mut check_cancel)?;
            }
            let (s_next, c_next, _) = read_state();
            shown_secs = s_next;
            shown_cost = c_next;
            if duration_matches_expected(shown_secs, shown_cost, target_duration, model, quality) {
                return Ok(());
            }
        }
    }

    let expected_cost =
        super::bulk_project::estimate_bulk_video_credits(model, quality, Some(target_duration));
    Err(failed(format!(
        "Flow step duration({target_duration}s): verification mismatch (shown={shown_secs:?}s, live_cost={shown_cost:?}, expected_cost={expected_cost})"
    )))
}

pub(super) fn reload_flow_page<C, L>(
    browser: &Browser,
    reason: &str,
    mut check_cancel: C,
    mut on_log: L,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    on_log(reason.to_string());
    let _ = browser.eval("location.reload()");
    pause(Pace::ActionSettle, &mut check_cancel)?;
    browser.wait_for_navigation()?;
    let reloaded_session = wait_stage(browser, "session", Value::Null, 45)?;
    if reloaded_session.as_str() == Some("login-required") {
        return Err(AutomationError::LoginRequired);
    }
    pause(Pace::ActionSettle, &mut check_cancel)?;
    let _ = step(browser, "normalMode", Value::Null);
    let _ = step(browser, "normalReady", Value::Null);
    pause(Pace::ActionSettle, &mut check_cancel)?;
    Ok(())
}

pub(super) fn accept_cookie_banner<C>(
    browser: &Browser,
    mut check_cancel: C,
) -> Result<bool, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    let res = browser
        .eval(&script("acceptCookies", Value::Null))
        .unwrap_or(Value::Null);
    if res.as_str() == Some("accepted") {
        pause(Pace::ActionSettle, &mut check_cancel)?;
        return Ok(true);
    }
    Ok(false)
}

/// Dismisses Flow's "What's new" / changelog update popup; reloads the page when
/// the modal cannot be closed directly (e.g. multi-slide changelog with disabled
/// "Get started" button behind a right-arrow carousel). Returns `Ok(true)` if the
/// page was reloaded.
pub(super) fn clear_blocking_modal<C, L>(
    browser: &Browser,
    wait_for_late_popup: bool,
    mut check_cancel: C,
    mut on_log: L,
) -> Result<bool, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    let _ = accept_cookie_banner(browser, &mut check_cancel)?;
    let max_passes = if wait_for_late_popup { 5 } else { 4 };
    let mut saw_modal = false;
    for pass in 0..max_passes {
        let modal_state = browser
            .eval(&script("dismissBlockingModal", Value::Null))
            .unwrap_or(Value::Null);
        match modal_state.as_str() {
            Some("onboarding-scroll") => {
                saw_modal = true;
                pause(Pace::ActionSettle, &mut check_cancel)?;
            }
            Some("dismissed") => {
                saw_modal = true;
                pause(Pace::ActionSettle, &mut check_cancel)?;
            }
            Some("reload-needed") => {
                reload_flow_page(
                    browser,
                    "Refreshing Flow page to clear update popup...",
                    &mut check_cancel,
                    &mut on_log,
                )?;
                return Ok(true);
            }
            _ => {
                if saw_modal || !wait_for_late_popup || pass >= 1 {
                    return Ok(false);
                }
                pause(Pace::HoverReveal, &mut check_cancel)?;
            }
        }
    }
    if saw_modal {
        let check_again = browser
            .eval(&script("dismissBlockingModal", Value::Null))
            .unwrap_or(Value::Null);
        if check_again.as_str() != Some("clear") {
            reload_flow_page(
                browser,
                "Refreshing Flow page to clear update popup...",
                &mut check_cancel,
                &mut on_log,
            )?;
            return Ok(true);
        }
    }
    Ok(false)
}

/// Shared bootstrap used by BOTH Bulk Video and Motion Control to open a Flow
/// profile, verify login, clear any home-page or project-page update modals
/// (refreshing the page if needed), create or reconnect the project, and ensure
/// normal editor mode is ready.
pub(super) fn open_and_prepare_flow_project<C, L>(
    app: &tauri::AppHandle,
    profile_id: &str,
    project_receipt: &Path,
    allowed_hosts: &'static [&'static str],
    window_title: Option<&str>,
    mut check_cancel: C,
    mut on_log: L,
) -> Result<Browser, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    let existing_project = fs::read_to_string(project_receipt)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| {
            let p = v["projectUrl"].as_str()?.to_owned();
            let prof = v["profileId"].as_str()?.to_owned();
            if prof == profile_id && p.contains("/project/") {
                Some(p)
            } else {
                None
            }
        });

    let start_url = existing_project
        .as_deref()
        .unwrap_or("https://flow.google.com/");
    on_log(format!("Opening Flow profile {profile_id}..."));
    let browser = match window_title {
        Some(title) => Browser::open_with_title(app, "flow", profile_id, start_url, allowed_hosts, title)?,
        None => Browser::open(app, "flow", profile_id, start_url, allowed_hosts)?,
    };
    browser.wait_for_navigation()?;

    let is_404 = browser
        .eval("(() => location.pathname.includes('/404') || location.search.includes('reason=project') || document.body.innerText.includes('Project not found') || document.body.innerText.includes('Proyek tidak ditemukan'))()")
        .unwrap_or(Value::Bool(false))
        .as_bool()
        .unwrap_or(false);
    let needs_new_project = existing_project.is_none() || is_404;
    if is_404 {
        on_log("Saved Flow project not found. Creating a new project...".to_string());
        let _ = fs::remove_file(project_receipt);
        let _ = browser.eval("location.href = 'https://flow.google.com/'");
        let _ = browser.wait_for_navigation();
    }

    on_log("Verifying Google Flow session...".to_string());
    let session = wait_stage(&browser, "session", Value::Null, 45)?;
    if session.as_str() == Some("login-required") {
        return Err(AutomationError::LoginRequired);
    }

    // Clear any "What's new" / changelog popup that appears on the Home page
    // BEFORE clicking "New project" (refreshes the page if Get Started is disabled).
    pause(Pace::ActionSettle, &mut check_cancel)?;
    let _ = clear_blocking_modal(&browser, true, &mut check_cancel, &mut on_log)?;

    if needs_new_project {
        on_log("Initializing new Flow project...".to_string());
        step(&browser, "project", Value::Null)?;
        let project_url = browser
            .wait(
                "location.pathname.startsWith('/project/') ? location.href : null",
                45,
            )
            .unwrap_or(Value::Null);
        if let Some(u) = project_url.as_str() {
            let _ = crate::atomic_store::write(
                project_receipt,
                json!({ "projectUrl": u, "profileId": profile_id })
                    .to_string()
                    .as_bytes(),
            );
            on_log("Flow project saved.".to_string());
        }
    } else {
        on_log("Reconnected to saved Flow project.".to_string());
    }

    // Also clear any late-appearing modal once inside /project/ before editor actions.
    pause(Pace::ActionSettle, &mut check_cancel)?;
    let _ = clear_blocking_modal(&browser, true, &mut check_cancel, &mut on_log)?;
    step(&browser, "normalMode", Value::Null)?;
    step(&browser, "normalReady", Value::Null)?;
    pause(Pace::ActionSettle, &mut check_cancel)?;
    Ok(browser)
}

/// Types multi-line text into ProseMirror while preserving paragraph breaks and
/// keeping focus anchored on the final `<p>` so later `@mention` triggers work.
pub(super) fn type_human_lines<C>(
    browser: &Browser,
    text: &str,
    mut check_cancel: C,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    if text.is_empty() {
        return Ok(());
    }
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let chunks = split_human_chunks(&normalized, 120);
    let total = chunks.len();
    for (idx, chunk) in chunks.into_iter().enumerate() {
        check_cancel()?;
        if chunk.contains('\n') {
            let pasted = browser
                .eval(&script("pasteText", json!(chunk)))
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if pasted {
                step(browser, "focus", Value::Null)?;
            } else {
                let lines: Vec<&str> = chunk.split('\n').collect();
                let line_count = lines.len();
                for (line_idx, line) in lines.into_iter().enumerate() {
                    if !line.is_empty() {
                        check_cancel()?;
                        browser.insert_text(line)?;
                    }
                    if line_idx + 1 < line_count {
                        check_cancel()?;
                        let mode = browser
                            .eval(&script("insertLineBreak", Value::Null))
                            .unwrap_or(Value::Null);
                        if mode.as_str() == Some("paragraph") {
                            step(browser, "focus", Value::Null)?;
                        } else {
                            browser.insert_text(" ")?;
                        }
                    }
                }
            }
        } else {
            browser.insert_text(&chunk)?;
        }
        if idx + 1 < total {
            pause(Pace::ChunkTyping, &mut check_cancel)?;
        }
    }
    Ok(())
}

pub(super) fn stream_blob_chunks<C, L>(
    browser: &Browser,
    size: u64,
    part_target: &Path,
    label: &str,
    mut check_cancel: C,
    mut on_log: L,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    use base64::{engine::general_purpose::STANDARD, Engine};
    let total_mb = size as f64 / 1_048_576.0;
    if total_mb >= 0.3 {
        on_log(format!("{label}: Saving file ({total_mb:.1} MB)..."));
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(part_target)
        .map_err(failed)?;
    let mut last_notify = Instant::now();
    for offset in (0..size).step_by(262_144) {
        check_cancel()?;
        let value = browser.eval_timeout(&script("downloadChunk", json!(offset)), 60)?;
        let encoded = value
            .as_str()
            .ok_or_else(|| failed("Flow returned an invalid download chunk"))?;
        let bytes = STANDARD.decode(encoded).map_err(failed)?;
        if bytes.len() as u64 != (size - offset).min(262_144) {
            return Err(failed("Flow download stream was incomplete"));
        }
        file.write_all(&bytes).map_err(failed)?;
        if last_notify.elapsed() >= Duration::from_secs(2) && size > 524_288 {
            let cur_mb = (offset + bytes.len() as u64) as f64 / 1_048_576.0;
            on_log(format!(
                "{label}: Saving {cur_mb:.1} / {total_mb:.1} MB ({:.0}%)...",
                (cur_mb / total_mb) * 100.0
            ));
            last_notify = Instant::now();
        }
    }
    file.sync_all().map_err(failed)
}

/// Attaches a canvas asset to the Flow prompt's Ingredients bar via the `+` button
/// without injecting any `@` text into the prompt editor.
pub(super) fn attach_ingredient_to_prompt<C>(
    browser: &Browser,
    search_stem: &str,
    aliases: &[String],
    kind: &str,
    allow_type_fallback: bool,
    mut check_cancel: C,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    let add_btn = wait_stage(browser, "addIngredientTarget", Value::Null, 25)?;
    if !add_btn["alreadyOpen"].as_bool().unwrap_or(false) {
        browser.click_at(&add_btn)?;
    }
    pause(Pace::MentionTrigger, &mut check_cancel)?;
    wait_stage(browser, "mentionSearch", json!(search_stem), 25)?;
    pause(Pace::MentionFilterSettle, &mut check_cancel)?;
    wait_stage(
        browser,
        "mentionSelect",
        json!({
            "names": aliases,
            "kind": kind,
            "allowTypeFallback": allow_type_fallback
        }),
        60,
    )?;
    step(browser, "mentionClosed", Value::Null)?;
    wait_stage(
        browser,
        "mentionAttached",
        json!({ "names": aliases, "kind": kind, "count": 1 }),
        20,
    )?;
    Ok(())
}

/// Attaches a canvas asset inline at the current cursor position in Flow's ProseMirror
/// editor by typing `@` and selecting the matching ingredient chip.
pub(super) fn attach_inline_mention<C>(
    browser: &Browser,
    search_stem: &str,
    aliases: &[String],
    kind: &str,
    allow_type_fallback: bool,
    prepend_space: bool,
    mut check_cancel: C,
) -> Result<(), AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
{
    step(browser, "focus", Value::Null)?;
    pause(Pace::TypingPreFocus, &mut check_cancel)?;
    if prepend_space {
        browser.insert_text(" ")?;
        pause(Pace::ChunkTyping, &mut check_cancel)?;
    }
    browser.insert_text("@")?;
    pause(Pace::MentionTrigger, &mut check_cancel)?;
    wait_stage(browser, "mentionSearch", json!(search_stem), 25)?;
    pause(Pace::MentionFilterSettle, &mut check_cancel)?;
    wait_stage(
        browser,
        "mentionSelect",
        json!({
            "names": aliases,
            "kind": kind,
            "allowTypeFallback": allow_type_fallback
        }),
        60,
    )?;
    step(browser, "mentionClosed", Value::Null)?;
    wait_stage(
        browser,
        "mentionAttached",
        json!({ "names": aliases, "kind": kind, "count": 1 }),
        30,
    )?;
    Ok(())
}

/// Builds a safe flat filename stem from a Flow `mediaId` (which may start with
/// `/asb/...` or `/image/...`), guaranteeing no path separators or invalid Windows
/// filename characters can ever create accidental subdirectories.
pub(super) fn sanitize_media_id_stem(media_id: &str) -> String {
    let last_seg = media_id
        .split(['/', '\\'])
        .rev()
        .find(|seg| !seg.trim().is_empty())
        .unwrap_or(media_id);
    let cleaned: String = last_seg
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(16)
        .collect();
    if cleaned.is_empty() {
        "flow_output".to_string()
    } else {
        format!("flow_{cleaned}")
    }
}

/// Renames a generated image tile on the Flow canvas using the 3-step context menu
/// (`imageTileHoverPoint` -> `imageTileMoreButton` -> `renameMenuTarget` -> `renameApply` -> `renameDone`).
pub(super) fn rename_canvas_image<C, L>(
    browser: &Browser,
    media_id: &str,
    stem: &str,
    label: &str,
    check_cancel: C,
    mut on_log: L,
) -> Result<(), AutomationError>
where
    C: Fn() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    retry_with_backoff(2, 900, &check_cancel, |_| {
        let hover_pt = wait_stage(browser, "imageTileHoverPoint", json!({ "mediaId": media_id }), 20)?;
        browser.hover_at(&hover_pt)?;
        pause(Pace::HoverReveal, &check_cancel)?;

        let more_pt = wait_stage(browser, "imageTileMoreButton", json!({ "mediaId": media_id }), 12)?;
        browser.click_at(&more_pt)?;
        pause(Pace::MenuOpen, &check_cancel)?;

        let rename_pt = wait_stage(browser, "renameMenuTarget", Value::Null, 12)?;
        browser.click_at(&rename_pt)?;
        pause(Pace::MenuOpen, &check_cancel)?;

        let applied = wait_stage(browser, "renameApply", json!(stem), 12)?;
        if applied["method"].as_str() == Some("enter") {
            pause(Pace::TypingPreFocus, &check_cancel)?;
            browser.press_enter()?;
        }
        pause(Pace::ActionSettle, &check_cancel)?;

        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            check_cancel()?;
            let status = browser
                .eval(&script(
                    "renameDone",
                    json!({ "mediaId": media_id, "expectedName": stem }),
                ))
                .unwrap_or(Value::Null);
            if status["closed"].as_bool() == Some(true) {
                if status["nameMatched"].as_bool() != Some(true) {
                    on_log(format!("{label}: Rename dialog closed cleanly for @{stem}."));
                }
                pause(Pace::ActionSettle, &check_cancel)?;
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
            sleep_ms_cancellable(400, &check_cancel)?;
        }
    })
}

fn direct_reqwest_download(url: &str, is_image: bool, part_target: &Path) -> Result<(), String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .get(url)
        .send()
        .map_err(|e| format!("HTTP request failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.starts_with("text/html") || content_type.starts_with("application/json") {
        return Err(format!("unexpected content-type {content_type}"));
    }
    if !is_image && content_type.starts_with("image/") {
        return Err(format!("expected video, got {content_type}"));
    }
    let bytes = resp.bytes().map_err(|e| format!("read body failed: {e}"))?;
    if bytes.len() <= 256 {
        return Err("downloaded media is empty or too small".into());
    }
    fs::write(part_target, &bytes).map_err(|e| format!("write failed: {e}"))?;
    Ok(())
}

/// Shared battle-tested Flow media downloader used by Batch and Single MCP flows.
/// 1) Native UI download (`hover` -> `More` -> `Download` -> `ArrowRight` submenu fallback -> exact quality)
/// 2) WebView `fetch` fallback (`downloadStart` / `downloadImageStart`)
/// 3) Direct Rust `reqwest` fallback (immune to browser CORS restrictions on signed GCS URLs)
/// Returns the browser's original suggested filename when captured from native download.
pub(super) fn download_flow_media<C, L>(
    browser: &Browser,
    media_id: &str,
    url: &str,
    is_image: bool,
    quality: &str,
    part_target: &Path,
    label: &str,
    check_cancel: C,
    mut on_log: L,
) -> Result<Option<String>, AutomationError>
where
    C: Fn() -> Result<(), AutomationError>,
    L: FnMut(String),
{
    if let Some(parent) = part_target.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }

    retry_with_backoff(3, 1200, &check_cancel, |attempt| {
        if attempt > 0 {
            on_log(format!("[{label}] Retrying Flow download (attempt {})...", attempt + 1));
        }
        let _ = fs::remove_file(part_target);

        let rx = browser.begin_download(part_target.to_path_buf())?;
        let _ = browser.eval(&script("prepareBlobFallback", json!({ "acceptImage": is_image })));

        let hover_action = if is_image { "imageTileHoverPoint" } else { "tileHoverPoint" };
        let more_action = if is_image { "imageTileMoreButton" } else { "tileMoreButton" };

        let ui_res = (|| -> Result<(), AutomationError> {
            let hover_pt = wait_stage(browser, hover_action, json!({ "mediaId": media_id }), 20)?;
            browser.hover_at(&hover_pt)?;
            pause(Pace::HoverReveal, &check_cancel)?;

            let more_pt = wait_stage(browser, more_action, json!({ "mediaId": media_id }), 12)?;
            browser.click_at(&more_pt)?;
            pause(Pace::MenuOpen, &check_cancel)?;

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
                pause(Pace::ActionSettle, &check_cancel)?;
                if browser.wait(&script("downloadSubmenuReady", Value::Null), 3).is_err() {
                    let _ = browser.press_key("ArrowRight", "ArrowRight", 39);
                    pause(Pace::ActionSettle, &check_cancel)?;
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

        let wait_res = if ui_res.is_ok() {
            let started = Instant::now();
            loop {
                check_cancel()?;
                match rx.recv_timeout(Duration::from_millis(250)) {
                    Ok(Ok(_)) => break Ok(()),
                    Ok(Err(msg)) => break Err(failed(msg)),
                    Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                        break Err(failed("Native download channel disconnected"));
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                        if started.elapsed() >= Duration::from_secs(10) {
                            if let Ok(Value::Number(n)) =
                                browser.eval(&script("blobFallbackReady", Value::Null))
                            {
                                if let Some(size) = n.as_u64().filter(|s| *s > 256) {
                                    browser.clear_download();
                                    stream_blob_chunks(
                                        browser,
                                        size,
                                        part_target,
                                        label,
                                        &check_cancel,
                                        &mut on_log,
                                    )?;
                                    break Ok(());
                                }
                            }
                        }
                        if started.elapsed() >= Duration::from_secs(120) {
                            break Err(failed("Timed out waiting for Flow download"));
                        }
                    }
                }
            }
        } else {
            ui_res
        };

        let suggested_name = browser.take_suggested_download_name();
        browser.clear_download();
        let _ = browser.eval(&script("downloadClear", Value::Null));
        let _ = browser.press_escape();

        if let Err(native_err) = wait_res {
            if matches!(
                native_err,
                AutomationError::Cancelled | AutomationError::LoginRequired
            ) {
                return Err(native_err);
            }
            let can_fetch_url = !url.is_empty() && !(url.contains("/asb/") && !url.contains("=mm,"));
            if !can_fetch_url {
                let _ = fs::remove_file(part_target);
                return Err(native_err);
            }
            let dl_action = if is_image { "downloadImageStart" } else { "downloadStart" };
            let webview_res = browser
                .eval_timeout(&script(dl_action, json!(url)), 60)
                .and_then(|val| {
                    let size = val
                        .as_u64()
                        .or_else(|| val["size"].as_u64())
                        .filter(|s| *s > 256)
                        .ok_or_else(|| failed("Flow returned an invalid media download size"))?;
                    stream_blob_chunks(
                        browser,
                        size,
                        part_target,
                        label,
                        &check_cancel,
                        &mut on_log,
                    )?;
                    let _ = browser.eval(&script("downloadClear", Value::Null));
                    Ok(())
                });
            if let Err(web_err) = webview_res {
                if matches!(
                    web_err,
                    AutomationError::Cancelled | AutomationError::LoginRequired
                ) {
                    return Err(web_err);
                }
                if let Err(http_err) = direct_reqwest_download(url, is_image, part_target) {
                    let _ = fs::remove_file(part_target);
                    return Err(failed(format!(
                        "Native download failed ({native_err:?}); fallback failed ({web_err:?} | {http_err})"
                    )));
                }
            }
        }

        if !is_image {
            validate_video_file(part_target)?;
        }
        Ok(suggested_name)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_generation_result_ignores_pending_and_empty_polls() {
        assert!(!is_terminal_generation_result(&Value::Null));
        assert!(!is_terminal_generation_result(&json!(false)));
        assert!(!is_terminal_generation_result(&json!({ "status": "pending" })));
        assert!(!is_terminal_generation_result(&json!({})));
        assert!(is_terminal_generation_result(&json!({
            "status": "complete",
            "mediaId": "img-grog",
            "url": "https://flow.google.com/asb/grog"
        })));
        assert!(is_terminal_generation_result(&json!({ "status": "error", "reason": "policy" })));
        assert!(is_terminal_generation_result(&json!({ "status": "ambiguous" })));
    }

    #[test]
    fn credit_error_and_canonical_asb_id_work() {
        assert!(is_credit_error("Insufficient Google Flow credits"));
        assert!(is_credit_error("Kredit tidak mencukupi"));
        assert!(!is_credit_error("We noticed some unusual activity"));

        assert_eq!(
            canonical_asb_id("https://flow.google.com/asb/ANqv123=mm,22,15").as_deref(),
            Some("/asb/ANqv123")
        );
        assert_eq!(
            canonical_asb_id("https://flow-content.google/video/abc?Expires=123").as_deref(),
            Some("/video/abc?Expires=123")
        );
    }
}
