use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Runtime};

use super::AutomationError;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodeBlock {
    pub language: String,
    pub code: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatPromptRequest {
    pub prompt: String,
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub conversation_url: Option<String>,
    #[serde(default)]
    pub new_chat: bool,
    #[serde(default = "default_true")]
    pub auto_failover: bool,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatPromptResult {
    pub service: String,
    pub profile_id: String,
    pub switched_from: Option<String>,
    pub conversation_url: String,
    pub raw_markdown: String,
    pub text: String,
    pub code_blocks: Vec<CodeBlock>,
}

/// Loads saved FlowPilot accounts for `service` (`"chatgpt"` or `"claude"`),
/// ordering `requested_profile_id` first followed by remaining profiles for failover.
pub(crate) fn load_service_profiles<R: Runtime>(
    app: &AppHandle<R>,
    service: &str,
    requested_profile_id: Option<&str>,
    auto_failover: bool,
) -> Result<Vec<String>, AutomationError> {
    let accounts = crate::account_store::load_accounts(app.clone())
        .map_err(AutomationError::Failed)?;
    order_service_accounts(accounts.as_ref(), service, requested_profile_id, auto_failover)
}

/// Orders saved accounts for `service`, placing `requested_profile_id` first
/// followed by remaining profiles sorted by UI order for failover.
pub(crate) fn order_service_accounts(
    accounts: Option<&Value>,
    service: &str,
    requested_profile_id: Option<&str>,
    auto_failover: bool,
) -> Result<Vec<String>, AutomationError> {
    if !matches!(service, "chatgpt" | "claude") {
        return Err(AutomationError::InvalidInput("Unsupported chat service"));
    }

    let rows = accounts.and_then(|v| v.as_array()).map(Vec::as_slice).unwrap_or(&[]);
    let mut entries: Vec<(String, f64, usize)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let row_service = row
            .get("service")
            .and_then(|v| v.as_str())
            .unwrap_or("flow");
        if row_service != service {
            continue;
        }
        let Some(id) = row.get("id").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if id.is_empty() || entries.iter().any(|(existing, _, _)| existing == id) {
            continue;
        }
        let order = row
            .get("order")
            .and_then(|v| v.as_f64())
            .filter(|n| n.is_finite())
            .unwrap_or(f64::MAX);
        entries.push((id.to_string(), order, idx));
    }

    entries.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.2.cmp(&b.2)).then_with(|| a.0.cmp(&b.0)));

    let requested = requested_profile_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(req_id) = requested {
        if !entries.iter().any(|(id, _, _)| id == req_id) {
            return Err(AutomationError::Failed(format!(
                "Profile '{req_id}' was not found for service '{service}'"
            )));
        }
        let mut ordered = vec![req_id.to_string()];
        if auto_failover {
            for (id, _, _) in entries {
                if id != req_id {
                    ordered.push(id);
                }
            }
        }
        return Ok(ordered);
    }

    if entries.is_empty() {
        return Err(AutomationError::Failed(format!(
            "No {service} profiles are saved in FlowPilot"
        )));
    }

    let mut ordered: Vec<String> = entries.into_iter().map(|(id, _, _)| id).collect();
    if !auto_failover {
        ordered.truncate(1);
    }
    Ok(ordered)
}

/// Validates a target conversation URL against the expected HTTPS hosts for `service`.
pub(crate) fn validate_conversation_url(
    service: &str,
    raw: &str,
    allowed_hosts: &[&str],
) -> Result<String, AutomationError> {
    let trimmed = raw.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|_| {
        AutomationError::InvalidInput("Conversation URL must be a valid HTTPS URL")
    })?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AutomationError::InvalidInput(
            "Conversation URL must use HTTPS without credentials",
        ));
    }
    let Some(host) = parsed.host_str() else {
        return Err(AutomationError::InvalidInput(
            "Conversation URL is missing a host",
        ));
    };
    if !allowed_hosts.contains(&host) {
        return Err(AutomationError::InvalidInput(match service {
            "chatgpt" => "Conversation URL must belong to chatgpt.com",
            "claude" => "Conversation URL must belong to claude.ai",
            _ => "Conversation URL host is not allowed for this service",
        }));
    }
    Ok(parsed.to_string())
}

/// Detects whether a UI error/alert string indicates a ChatGPT or Claude rate limit,
/// usage cap, or temporary capacity exhaustion suitable for profile failover.
pub(crate) fn is_rate_limit_error(message: &str) -> bool {
    let low = message.trim().to_ascii_lowercase();
    if low.is_empty() {
        return false;
    }
    // Soft warnings ("approaching your usage limit", "5 messages remaining") still allow sending.
    if low.contains("approaching") && !low.contains("reached") && !low.contains("exceeded") {
        return false;
    }

    const DIRECT_NEEDLES: &[&str] = &[
        "you've reached our limit",
        "you have reached our limit",
        "you've reached the current usage cap",
        "reached the current usage cap",
        "usage cap for",
        "you've reached your",
        "you have reached your",
        "you've hit the",
        "you've hit your",
        "you hit your",
        "you have exceeded your",
        "exceeded your message limit",
        "message limit reached",
        "session limit reached",
        "usage limit reached",
        "weekly limit reached",
        "5-hour limit reached",
        "out of free messages",
        "out of messages",
        "limit will reset",
        "limit resets",
        "too many requests",
        "too many concurrent requests",
        "rate limit reached",
        "rate limit exceeded",
        "rate_limit_error",
        "429 too many requests",
        "at capacity right now",
        "unexpected capacity constraints",
        "overloaded_error",
    ];

    if DIRECT_NEEDLES.iter().any(|needle| low.contains(needle)) {
        return true;
    }

    (low.contains("rate limit") || low.contains("usage limit") || low.contains("message limit"))
        && (low.contains("try again")
            || low.contains("reset")
            || low.contains("upgrade")
            || low.contains("exceeded")
            || low.contains("reached")
            || low.contains("wait"))
}

/// Detects whether a page error string represents a CAPTCHA / anti-bot challenge.
pub(crate) fn is_captcha_error(message: &str) -> bool {
    let low = message.to_ascii_lowercase();
    [
        "captcha",
        "turnstile",
        "verify you are human",
        "anti-bot",
        "cloudflare",
        "just a moment",
    ]
    .iter()
    .any(|needle| low.contains(needle))
}

fn format_fenced_code_block(block: &CodeBlock) -> String {
    let lang = block
        .language
        .trim()
        .strip_prefix("language-")
        .unwrap_or(block.language.trim());
    let code = block.code.replace("\r\n", "\n").replace('\r', "\n");
    let code_trimmed = code.trim_end_matches('\n');
    let fence = if code_trimmed.contains("```") {
        "````"
    } else {
        "```"
    };
    if code_trimmed.is_empty() {
        format!("{fence}{lang}\n{fence}")
    } else {
        format!("{fence}{lang}\n{code_trimmed}\n{fence}")
    }
}

/// Constructs clean Markdown with fenced ```` ```lang\ncode\n``` ```` blocks
/// when clipboard interception of the service Copy button does not yield Markdown.
pub(crate) fn build_fallback_markdown(text: &str, code_blocks: &[CodeBlock]) -> String {
    let normalized_text = text.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed_text = normalized_text.trim();

    if code_blocks.is_empty() {
        return trimmed_text.to_string();
    }

    let mut missing_blocks = Vec::new();
    for block in code_blocks {
        let fenced = format_fenced_code_block(block);
        if trimmed_text.is_empty() || !trimmed_text.contains(&fenced) {
            missing_blocks.push(fenced);
        }
    }

    if trimmed_text.is_empty() {
        return missing_blocks.join("\n\n");
    }

    if missing_blocks.is_empty() {
        trimmed_text.to_string()
    } else {
        format!("{trimmed_text}\n\n{}", missing_blocks.join("\n\n"))
    }
}

/// Parses fenced code blocks from Markdown when DOM code-block extraction returns empty.
pub(crate) fn extract_code_blocks_from_markdown(markdown: &str) -> Vec<CodeBlock> {
    let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks = Vec::new();
    let mut in_fence = false;
    let mut fence_len = 0usize;
    let mut current_lang = String::new();
    let mut current_lines: Vec<&str> = Vec::new();

    for line in normalized.lines() {
        let trimmed_start = line.trim_start();
        let tick_count = trimmed_start.bytes().take_while(|&b| b == b'`').count();
        if !in_fence {
            if tick_count >= 3 {
                let info = trimmed_start[tick_count..].trim();
                if !info.contains('`') {
                    in_fence = true;
                    fence_len = tick_count;
                    current_lang = info.split_whitespace().next().unwrap_or("").to_string();
                    current_lines.clear();
                    continue;
                }
            }
        } else if tick_count >= fence_len && trimmed_start[tick_count..].trim().is_empty() {
            blocks.push(CodeBlock {
                language: std::mem::take(&mut current_lang),
                code: current_lines.join("\n"),
            });
            current_lines.clear();
            in_fence = false;
            fence_len = 0;
            continue;
        } else {
            current_lines.push(line);
        }
    }

    blocks
}

/// Selects exact copied Markdown if available, otherwise DOM-serialized Markdown or
/// structured text + fenced code block fallback, and ensures `text` / `code_blocks` are populated.
pub(crate) fn resolve_chat_output(
    copied_markdown: Option<&str>,
    dom_markdown: Option<&str>,
    plain_text: &str,
    mut code_blocks: Vec<CodeBlock>,
) -> (String, String, Vec<CodeBlock>) {
    let copied = copied_markdown
        .map(|s| s.replace("\r\n", "\n").replace('\r', "\n"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let dom_md = dom_markdown
        .map(|s| s.replace("\r\n", "\n").replace('\r', "\n"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let clean_text = plain_text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string();

    let raw_markdown = if let Some(md) = copied {
        md
    } else if let Some(md) = dom_md {
        build_fallback_markdown(&md, &code_blocks)
    } else {
        build_fallback_markdown(&clean_text, &code_blocks)
    };

    if code_blocks.is_empty() && !raw_markdown.is_empty() {
        code_blocks = extract_code_blocks_from_markdown(&raw_markdown);
    }

    let final_text = if clean_text.is_empty() {
        raw_markdown.clone()
    } else {
        clean_text
    };

    (raw_markdown, final_text, code_blocks)
}

#[cfg(windows)]
pub(super) mod runtime {
    use std::{
        thread,
        time::{Duration, Instant},
    };

    use serde_json::{json, Value};
    use tauri::AppHandle;

    use super::{
        is_captcha_error, is_rate_limit_error, load_service_profiles, resolve_chat_output,
        validate_conversation_url, ChatPromptRequest, ChatPromptResult, CodeBlock,
    };
    use crate::automation::{
        browser::{failed, Browser},
        pacing::{jitter_ms, pause, sleep_ms_cancellable, split_human_chunks, Pace},
        AutomationError,
    };

    pub(in crate::automation) struct ChatServiceConfig {
        pub(in crate::automation) service: &'static str,
        pub(in crate::automation) default_url: &'static str,
        pub(in crate::automation) allowed_hosts: &'static [&'static str],
        pub(in crate::automation) conversation_hosts: &'static [&'static str],
        pub(in crate::automation) window_title: &'static str,
        pub(in crate::automation) script_source: &'static str,
    }

    fn script(source: &str, action: &str, data: Value) -> String {
        format!("({source})({}, {data})", json!(action))
    }

    fn ok_cancel() -> Result<(), AutomationError> {
        Ok(())
    }

    pub(in crate::automation) fn run_service_prompt(
        app: AppHandle,
        req: ChatPromptRequest,
        cfg: &ChatServiceConfig,
    ) -> Result<ChatPromptResult, AutomationError> {
        if req.prompt.trim().is_empty() {
            return Err(AutomationError::InvalidInput("Prompt cannot be empty"));
        }

        let target_url = if req.new_chat {
            cfg.default_url.to_string()
        } else if let Some(url) = req
            .conversation_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            validate_conversation_url(cfg.service, url, cfg.conversation_hosts)?
        } else {
            cfg.default_url.to_string()
        };

        let profiles = load_service_profiles(
            &app,
            cfg.service,
            req.profile_id.as_deref(),
            req.auto_failover,
        )?;
        let timeout_secs = req.timeout_secs.unwrap_or(180).max(5);
        let first_profile = profiles[0].clone();

        let mut rate_limit_failures = 0usize;
        let mut login_failures = 0usize;
        let mut last_error: Option<AutomationError> = None;

        for (idx, profile_id) in profiles.iter().enumerate() {
            match run_single_profile(&app, &req.prompt, &target_url, profile_id, timeout_secs, cfg)
            {
                Ok(mut res) => {
                    res.switched_from = if idx > 0 { Some(first_profile) } else { None };
                    return Ok(res);
                }
                Err(err) => {
                    let should_failover = match &err {
                        AutomationError::InvalidInput(_)
                        | AutomationError::Cancelled
                        | AutomationError::SubmissionUnconfirmed => return Err(err),
                        AutomationError::LoginRequired => {
                            login_failures += 1;
                            true
                        }
                        AutomationError::Failed(msg) if is_captcha_error(msg) => return Err(err),
                        AutomationError::Failed(msg) if is_rate_limit_error(msg) => {
                            rate_limit_failures += 1;
                            true
                        }
                        AutomationError::Failed(msg)
                            if msg.contains("already has an automation task")
                                && req.profile_id.is_none() =>
                        {
                            true
                        }
                        AutomationError::Failed(msg)
                            if req.conversation_url.is_some()
                                && !req.new_chat
                                && req.profile_id.is_none()
                                && msg.contains("Conversation URL was not found") =>
                        {
                            true
                        }
                        _ => false,
                    };

                    last_error = Some(err);
                    if !should_failover || !req.auto_failover || idx + 1 >= profiles.len() {
                        break;
                    }
                    pause(Pace::ActionSettle, ok_cancel)?;
                }
            }
        }

        if profiles.len() > 1
            && rate_limit_failures > 0
            && (rate_limit_failures + login_failures) == profiles.len()
        {
            return Err(AutomationError::ProfilesExhausted);
        }
        if login_failures == profiles.len() {
            return Err(AutomationError::LoginRequired);
        }
        Err(last_error.unwrap_or(AutomationError::ProfilesExhausted))
    }

    fn run_single_profile(
        app: &AppHandle,
        prompt: &str,
        target_url: &str,
        profile_id: &str,
        timeout_secs: u64,
        cfg: &ChatServiceConfig,
    ) -> Result<ChatPromptResult, AutomationError> {
        let browser = Browser::open_with_title(
            app,
            cfg.service,
            profile_id,
            target_url,
            cfg.allowed_hosts,
            cfg.window_title,
        )?;
        browser.wait_for_navigation()?;

        wait_session_ready(&browser, cfg)?;
        sleep_ms_cancellable(jitter_ms(280, 520), ok_cancel)?;

        let baseline = browser.eval(&script(cfg.script_source, "snapshot", Value::Null))?;
        insert_prompt(&browser, prompt, cfg)?;
        pause(Pace::TypingPreFocus, ok_cancel)?;
        submit_prompt(&browser, cfg)?;

        poll_for_completion(&browser, &baseline, timeout_secs, cfg)?;
        extract_result(&browser, profile_id, target_url, cfg)
    }

    fn wait_session_ready(
        browser: &Browser,
        cfg: &ChatServiceConfig,
    ) -> Result<(), AutomationError> {
        let deadline = Instant::now() + Duration::from_secs(45);
        loop {
            let state = browser.eval(&script(cfg.script_source, "session", Value::Null))?;
            match state["status"].as_str() {
                Some("ready") => return Ok(()),
                Some("login-required") => return Err(AutomationError::LoginRequired),
                Some("captcha-blocked") => {
                    let detail = state["error"]
                        .as_str()
                        .unwrap_or("Verification challenge (CAPTCHA / anti-bot) detected; manual action required");
                    return Err(failed(detail));
                }
                Some("rate-limited") => {
                    let detail = state["error"]
                        .as_str()
                        .unwrap_or("Rate limit reached for this profile");
                    return Err(failed(detail));
                }
                Some("conversation-not-found") => {
                    return Err(failed(
                        "Conversation URL was not found or is inaccessible for this profile",
                    ));
                }
                _ => {
                    if Instant::now() >= deadline {
                        return Err(failed(format!(
                            "Timed out waiting for {} composer to become ready",
                            cfg.service
                        )));
                    }
                    thread::sleep(Duration::from_millis(400));
                }
            }
        }
    }

    fn insert_prompt(
        browser: &Browser,
        prompt: &str,
        cfg: &ChatServiceConfig,
    ) -> Result<(), AutomationError> {
        if let Ok(pt) = browser.eval(&script(cfg.script_source, "inputPoint", Value::Null)) {
            if pt.is_object() {
                let _ = browser.click_at(&pt);
            }
        }
        let focused = browser.eval(&script(cfg.script_source, "focusInput", Value::Null))?;
        if focused != Value::Bool(true) {
            return Err(failed(format!(
                "Could not focus {} prompt composer",
                cfg.service
            )));
        }

        let normalized = prompt.replace("\r\n", "\n").replace('\r', "\n");
        let _ = browser.eval(&script(cfg.script_source, "clearInput", Value::Null));
        let pasted = browser
            .eval(&script(cfg.script_source, "pasteText", json!(&normalized)))
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        if !pasted {
            let lines: Vec<&str> = normalized.split('\n').collect();
            let line_count = lines.len();
            for (line_idx, line) in lines.into_iter().enumerate() {
                if !line.is_empty() {
                    let chunks = split_human_chunks(line, 120);
                    let chunk_total = chunks.len();
                    for (chunk_idx, chunk) in chunks.into_iter().enumerate() {
                        browser.insert_text(&chunk)?;
                        if chunk_idx + 1 < chunk_total {
                            pause(Pace::ChunkTyping, ok_cancel)?;
                        }
                    }
                }
                if line_idx + 1 < line_count {
                    let broke = browser
                        .eval(&script(
                            cfg.script_source,
                            "insertLineBreak",
                            Value::Null,
                        ))
                        .ok()
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    if !broke {
                        browser.insert_text(" ")?;
                    }
                }
            }
        }

        let has_input = browser
            .eval(&script(cfg.script_source, "hasInput", Value::Null))
            .ok()
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !has_input {
            return Err(failed(format!(
                "Failed to enter prompt into {} composer",
                cfg.service
            )));
        }
        Ok(())
    }

    fn submit_prompt(browser: &Browser, cfg: &ChatServiceConfig) -> Result<(), AutomationError> {
        let mut clicked = false;
        if let Ok(pt) = browser.eval(&script(cfg.script_source, "submitButtonPoint", Value::Null)) {
            if pt.is_object() && browser.click_at(&pt).is_ok() {
                clicked = true;
            }
        }
        if !clicked {
            clicked = browser
                .eval(&script(cfg.script_source, "submitClick", Value::Null))
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
        }
        if !clicked {
            browser.press_enter()?;
        } else {
            sleep_ms_cancellable(450, ok_cancel)?;
            let needs_enter = browser
                .eval(&script(cfg.script_source, "needsEnterFallback", Value::Null))
                .ok()
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if needs_enter {
                browser.press_enter()?;
            }
        }
        Ok(())
    }

    fn poll_for_completion(
        browser: &Browser,
        baseline: &Value,
        timeout_secs: u64,
        cfg: &ChatServiceConfig,
    ) -> Result<(), AutomationError> {
        let deadline = Instant::now() + Duration::from_secs(timeout_secs);
        let mut stable_polls = 0u8;
        let mut last_signature: Option<String> = None;
        let mut consecutive_eval_errors = 0u32;

        loop {
            match browser.eval(&script(cfg.script_source, "pollCompletion", baseline.clone())) {
                Ok(state) => {
                    consecutive_eval_errors = 0;
                    match state["status"].as_str() {
                        Some("captcha-blocked") => {
                            let detail = state["error"]
                                .as_str()
                                .unwrap_or("Verification challenge (CAPTCHA / anti-bot) detected");
                            return Err(failed(detail));
                        }
                        Some("login-required") => return Err(AutomationError::LoginRequired),
                        Some("rate-limited") => {
                            let detail = state["error"]
                                .as_str()
                                .unwrap_or("Rate limit reached while waiting for response");
                            return Err(failed(detail));
                        }
                        Some("error") => {
                            let detail = state["error"]
                                .as_str()
                                .unwrap_or("Chat service returned an error");
                            return Err(failed(detail));
                        }
                        Some("complete") => {
                            let sig = state["signature"]
                                .as_str()
                                .unwrap_or("")
                                .to_string();
                            if last_signature.as_deref() == Some(sig.as_str()) {
                                stable_polls += 1;
                            } else {
                                last_signature = Some(sig);
                                stable_polls = 1;
                            }
                            if stable_polls >= 2 {
                                return Ok(());
                            }
                        }
                        _ => {
                            last_signature = None;
                            stable_polls = 0;
                        }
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

            if Instant::now() >= deadline {
                return Err(failed(format!(
                    "Timed out waiting for {} response after {}s",
                    cfg.service, timeout_secs
                )));
            }
            thread::sleep(Duration::from_millis(450));
        }
    }

    fn extract_result(
        browser: &Browser,
        profile_id: &str,
        fallback_url: &str,
        cfg: &ChatServiceConfig,
    ) -> Result<ChatPromptResult, AutomationError> {
        let extracted =
            browser.eval_timeout(&script(cfg.script_source, "extract", Value::Null), 20)?;

        if let Some(err) = extracted["errorMessage"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let text_empty = extracted["text"]
                .as_str()
                .map(str::trim)
                .unwrap_or("")
                .is_empty();
            let copied_empty = extracted["copiedMarkdown"]
                .as_str()
                .map(str::trim)
                .unwrap_or("")
                .is_empty();
            if is_rate_limit_error(err) || (text_empty && copied_empty) {
                return Err(failed(err));
            }
        }

        let conversation_url = extracted["conversationUrl"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(fallback_url)
            .to_string();

        let copied_markdown = extracted["copiedMarkdown"].as_str();
        let dom_markdown = extracted["domMarkdown"].as_str();
        let plain_text = extracted["text"].as_str().unwrap_or("");

        let code_blocks: Vec<CodeBlock> = extracted["codeBlocks"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| {
                        let code = item.get("code")?.as_str()?.to_string();
                        let language = item
                            .get("language")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        Some(CodeBlock { language, code })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let (raw_markdown, text, code_blocks) =
            resolve_chat_output(copied_markdown, dom_markdown, plain_text, code_blocks);

        if raw_markdown.trim().is_empty() && text.trim().is_empty() && code_blocks.is_empty() {
            return Err(failed(format!(
                "{} finished without readable response content",
                cfg.service
            )));
        }

        Ok(ChatPromptResult {
            service: cfg.service.to_string(),
            profile_id: profile_id.to_string(),
            switched_from: None,
            conversation_url,
            raw_markdown,
            text,
            code_blocks,
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn request_and_result_structs_serialize_with_camel_case_and_defaults() {
        let req: ChatPromptRequest = serde_json::from_value(json!({
            "prompt": "Hello world"
        }))
        .unwrap();
        assert_eq!(req.prompt, "Hello world");
        assert_eq!(req.profile_id, None);
        assert_eq!(req.conversation_url, None);
        assert!(!req.new_chat);
        assert!(req.auto_failover);
        assert_eq!(req.timeout_secs, None);

        let serialized_req = serde_json::to_value(&ChatPromptRequest {
            prompt: "hi".into(),
            profile_id: Some("p1".into()),
            conversation_url: Some("https://chatgpt.com/c/123".into()),
            new_chat: true,
            auto_failover: false,
            timeout_secs: Some(90),
        })
        .unwrap();
        assert_eq!(
            serialized_req,
            json!({
                "prompt": "hi",
                "profileId": "p1",
                "conversationUrl": "https://chatgpt.com/c/123",
                "newChat": true,
                "autoFailover": false,
                "timeoutSecs": 90
            })
        );

        let res = ChatPromptResult {
            service: "claude".into(),
            profile_id: "c2".into(),
            switched_from: Some("c1".into()),
            conversation_url: "https://claude.ai/chat/abc".into(),
            raw_markdown: "```rust\nfn main() {}\n```".into(),
            text: "fn main() {}".into(),
            code_blocks: vec![CodeBlock {
                language: "rust".into(),
                code: "fn main() {}".into(),
            }],
        };
        let serialized_res = serde_json::to_value(&res).unwrap();
        assert_eq!(
            serialized_res,
            json!({
                "service": "claude",
                "profileId": "c2",
                "switchedFrom": "c1",
                "conversationUrl": "https://claude.ai/chat/abc",
                "rawMarkdown": "```rust\nfn main() {}\n```",
                "text": "fn main() {}",
                "codeBlocks": [{ "language": "rust", "code": "fn main() {}" }]
            })
        );
    }

    #[test]
    fn orders_requested_profile_first_and_filters_by_service() {
        let accounts = json!([
            { "id": "flow-1", "order": 0 },
            { "id": "gpt-b", "service": "chatgpt", "order": 2 },
            { "id": "claude-1", "service": "claude", "order": 0 },
            { "id": "gpt-a", "service": "chatgpt", "order": 0 },
            { "id": "gpt-c", "service": "chatgpt", "order": 1 }
        ]);

        assert_eq!(
            order_service_accounts(Some(&accounts), "chatgpt", None, true).unwrap(),
            vec!["gpt-a", "gpt-c", "gpt-b"]
        );
        assert_eq!(
            order_service_accounts(Some(&accounts), "chatgpt", Some("gpt-b"), true).unwrap(),
            vec!["gpt-b", "gpt-a", "gpt-c"]
        );
        assert_eq!(
            order_service_accounts(Some(&accounts), "chatgpt", Some("gpt-b"), false).unwrap(),
            vec!["gpt-b"]
        );
        assert_eq!(
            order_service_accounts(Some(&accounts), "claude", None, false).unwrap(),
            vec!["claude-1"]
        );
        assert_eq!(
            order_service_accounts(Some(&accounts), "chatgpt", Some("   "), true).unwrap(),
            vec!["gpt-a", "gpt-c", "gpt-b"]
        );
        let dup_accounts = json!([
            { "id": "gpt-2", "service": "chatgpt", "order": 10 },
            { "id": "gpt-1", "service": "chatgpt" },
            { "id": "gpt-2", "service": "chatgpt", "order": 1 }
        ]);
        assert_eq!(
            order_service_accounts(Some(&dup_accounts), "chatgpt", None, true).unwrap(),
            vec!["gpt-2", "gpt-1"]
        );
        assert!(order_service_accounts(Some(&accounts), "chatgpt", Some("claude-1"), true).is_err());
        assert!(order_service_accounts(None, "chatgpt", None, true).is_err());
    }

    #[test]
    fn detects_rate_limit_messages_without_false_positives() {
        assert!(is_rate_limit_error(
            "You've reached our limit of messages per hour. Please try again later."
        ));
        assert!(is_rate_limit_error(
            "You've reached the current usage cap for GPT-4o, please try again after 3:45 PM."
        ));
        assert!(is_rate_limit_error(
            "You have exceeded your message limit. Your message limit will reset at 8:00 PM."
        ));
        assert!(is_rate_limit_error("5-hour limit reached · resets 2:00 PM"));
        // the banner and the dialog of a free Claude account, as shown on 28 Dec 2026
        assert!(is_rate_limit_error(
            "You are out of free messages until 6:10 PM"
        ));
        assert!(is_rate_limit_error(
            "You hit your 5-hour message limit. It resets at 6:10 PM, or you can upgrade for higher limits."
        ));
        assert!(is_rate_limit_error("HTTP 429 Too Many Requests"));
        assert!(is_rate_limit_error(
            "Due to unexpected capacity constraints, Claude is unable to respond."
        ));

        assert!(!is_rate_limit_error(
            "Approaching your usage limit — 4 messages remaining."
        ));
        assert!(!is_rate_limit_error(
            "Here is the Rust struct you requested for your REST API."
        ));
        assert!(!is_rate_limit_error(""));

        assert!(is_captcha_error("Cloudflare Turnstile challenge detected"));
        assert!(is_captcha_error("Please verify you are human"));
        assert!(!is_captcha_error("Rate limit exceeded"));
    }

    #[test]
    fn validates_conversation_urls_strictly() {
        assert_eq!(
            validate_conversation_url(
                "chatgpt",
                "https://chatgpt.com/c/1234-5678",
                &["chatgpt.com", "chat.openai.com"]
            )
            .unwrap(),
            "https://chatgpt.com/c/1234-5678"
        );
        assert!(validate_conversation_url(
            "chatgpt",
            "https://claude.ai/chat/123",
            &["chatgpt.com", "chat.openai.com"]
        )
        .is_err());
        assert!(validate_conversation_url(
            "claude",
            "http://claude.ai/chat/123",
            &["claude.ai"]
        )
        .is_err());
        assert!(validate_conversation_url(
            "claude",
            "https://user:pass@claude.ai/chat/123",
            &["claude.ai"]
        )
        .is_err());
    }

    #[test]
    fn builds_structured_markdown_fallback_and_prefers_clipboard_output() {
        let blocks = vec![
            CodeBlock {
                language: "rust".into(),
                code: "fn main() {\n    println!(\"hi\");\n}\n".into(),
            },
            CodeBlock {
                language: "markdown".into(),
                code: "```inner\nhi\n```".into(),
            },
        ];

        let fallback = build_fallback_markdown("Here is the example:", &blocks);
        assert_eq!(
            fallback,
            "Here is the example:\n\n```rust\nfn main() {\n    println!(\"hi\");\n}\n```\n\n````markdown\n```inner\nhi\n```\n````"
        );

        let (raw, text, resolved_blocks) = resolve_chat_output(
            Some("  # Exact Copy\n\n```rust\nfn exact() {}\n```\n"),
            Some("# DOM Copy"),
            "Exact Copy",
            vec![blocks[0].clone()],
        );
        assert_eq!(raw, "# Exact Copy\n\n```rust\nfn exact() {}\n```");
        assert_eq!(text, "Exact Copy");
        assert_eq!(resolved_blocks.len(), 1);
        assert_eq!(resolved_blocks[0].language, "rust");

        let (raw_fb, text_fb, parsed_blocks) = resolve_chat_output(
            None,
            None,
            "Summary only",
            vec![CodeBlock {
                language: "python".into(),
                code: "print(42)".into(),
            }],
        );
        assert_eq!(raw_fb, "Summary only\n\n```python\nprint(42)\n```");
        assert_eq!(text_fb, "Summary only");
        assert_eq!(parsed_blocks.len(), 1);

        let (raw_parsed, _, extracted) = resolve_chat_output(
            None,
            Some("Intro\n\n```ts\nconst x = 1;\n```"),
            "Intro",
            Vec::new(),
        );
        assert_eq!(raw_parsed, "Intro\n\n```ts\nconst x = 1;\n```");
        assert_eq!(
            extracted,
            vec![CodeBlock {
                language: "ts".into(),
                code: "const x = 1;".into(),
            }]
        );
    }
}
