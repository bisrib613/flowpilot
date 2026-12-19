use serde::Deserialize;
use serde_json::{json, Value};

#[cfg(any(windows, test))]
use crate::orchestrator::JobKind;

use super::{parse_args, ToolContext};

#[derive(Deserialize)]
struct ListProfilesArgs {
    #[serde(default)]
    service: Option<String>,
}

#[derive(Deserialize)]
struct JobIdArgs {
    job_id: String,
}

#[derive(Deserialize)]
struct ChatPromptArgs {
    prompt: String,
    #[serde(default)]
    profile_id: Option<String>,
    #[serde(default)]
    conversation_url: Option<String>,
    #[serde(default)]
    new_chat: bool,
    #[serde(default = "default_true")]
    auto_failover: bool,
    #[serde(default)]
    timeout_secs: Option<u64>,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct StudioArgs {
    #[serde(default)]
    tab: Option<String>,
    #[serde(default)]
    service: Option<String>,
}

pub(super) fn handle_studio(ctx: &ToolContext, args: Value) -> Result<(String, Value), String> {
    let parsed: StudioArgs = parse_args(args)?;
    let tab = match parsed.tab.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some("profiles" | "jobs" | "sessions" | "credits") => parsed.tab.unwrap(),
        Some(other) => {
            return Err(format!(
                "Invalid tab '{other}'. Valid tabs: profiles, jobs, sessions, credits."
            ))
        }
        None => "profiles".to_string(),
    };
    let service_filter = match parsed.service.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(crate::webview_manager::canonical_service_id(raw)?.to_string()),
        None => None,
    };

    let profiles_val = handle_list_profiles(ctx, json!({}))?;
    let profiles = profiles_val
        .get("profiles")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let profile_count = profiles.as_array().map_or(0, Vec::len);

    let jobs = ctx
        .orchestrator()
        .map(|o| o.jobs.list())
        .unwrap_or_default();
    let active_jobs = jobs
        .iter()
        .filter(|j| !j.status.is_terminal())
        .count();
    let jobs_val = serde_json::to_value(&jobs).unwrap_or_else(|_| json!([]));

    let browser_sessions = crate::mcp::browser_tools::list_active_sessions();
    let allowed_folders = ctx.allowed_roots().unwrap_or_default();
    let download_folder = ctx
        .download_folder()
        .map(|p| p.to_string_lossy().into_owned());

    let summary = format!(
        "Flowpilot Studio opened on tab '{tab}': {profile_count} configured profiles, {} jobs ({active_jobs} active), {} open browser leases.",
        jobs.len(),
        browser_sessions.len()
    );
    let structured = json!({
        "view": "studio",
        "tab": tab,
        "serviceFilter": service_filter,
        "version": env!("CARGO_PKG_VERSION"),
        "profiles": profiles,
        "jobs": jobs_val,
        "browserSessions": browser_sessions,
        "allowedFolders": allowed_folders,
        "downloadFolder": download_folder,
    });
    Ok((summary, structured))
}

pub(super) fn handle_list_profiles(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: ListProfilesArgs = parse_args(args)?;
    let filter = match parsed.service.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(crate::webview_manager::canonical_service_id(raw)?),
        None => None,
    };

    let Some(accounts) = ctx.load_accounts()? else {
        return Ok(json!({ "count": 0, "profiles": [] }));
    };
    let rows = accounts
        .as_array()
        .ok_or_else(|| "Stored accounts must be a JSON array.".to_string())?;

    let excluded_ids = ctx.load_bulk_excluded_profiles();
    let mut profiles = Vec::new();
    for row in rows {
        let service = row
            .get("service")
            .and_then(|v| v.as_str())
            .unwrap_or("flow")
            .to_ascii_lowercase();
        if filter.is_some_and(|want| want != service) {
            continue;
        }
        let Some(id) = row.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = row.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let email = row.get("email").and_then(|v| v.as_str());
        let favorite = row
            .get("favorite")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let flow_session_id = row.get("flowSessionId").and_then(|v| v.as_str());

        let mut entry = json!({
            "id": id,
            "name": name,
            "service": service,
            "email": email,
            "favorite": favorite,
            "flowSessionId": flow_session_id,
        });
        if service == "flow" {
            let bulk_excluded = excluded_ids.iter().any(|ex| ex.eq_ignore_ascii_case(id));
            entry["bulkExcluded"] = json!(bulk_excluded);
        }
        profiles.push(entry);
    }

    Ok(json!({
        "count": profiles.len(),
        "profiles": profiles,
    }))
}

pub(super) fn handle_job_status(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: JobIdArgs = parse_args(args)?;
    let job_id = parsed.job_id.trim();
    if job_id.is_empty() {
        return Err("job_id is required.".into());
    }
    let orch = ctx.orchestrator()?;
    let record = orch
        .jobs
        .get(job_id)
        .ok_or_else(|| format!("Job '{job_id}' was not found."))?;
    serde_json::to_value(record).map_err(|err| err.to_string())
}

pub(super) fn handle_job_cancel(ctx: &ToolContext, args: Value) -> Result<Value, String> {
    let parsed: JobIdArgs = parse_args(args)?;
    let job_id = parsed.job_id.trim();
    if job_id.is_empty() {
        return Err("job_id is required.".into());
    }
    let orch = ctx.orchestrator()?;
    let record = orch.jobs.request_cancel(job_id)?;

    #[cfg(windows)]
    if matches!(ctx, ToolContext::Live { .. }) && record.phase == "cancelling" {
        match record.kind {
            JobKind::BulkVideo => crate::automation::bulk_runtime::cancel_job(&record.job_id),
            JobKind::MotionControl => crate::automation::motion_runtime::cancel_job(&record.job_id),
            JobKind::FlowBatch => {
                let _ = crate::automation::batch_runtime::cancel();
            }
        }
    }

    serde_json::to_value(record).map_err(|err| err.to_string())
}

pub(super) fn service_profile_ids(ctx: &ToolContext, service: &str) -> Result<Vec<String>, String> {
    let Some(accounts) = ctx.load_accounts()? else {
        return Ok(Vec::new());
    };
    let Some(rows) = accounts.as_array() else {
        return Err("Stored accounts must be a JSON array.".into());
    };
    let mut entries: Vec<(String, f64, usize)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        let row_service = row
            .get("service")
            .and_then(|v| v.as_str())
            .unwrap_or("flow");
        if row_service.eq_ignore_ascii_case(service) {
            if let Some(id) = row.get("id").and_then(|v| v.as_str()).map(str::trim) {
                if !id.is_empty() && !entries.iter().any(|(existing, _, _)| existing == id) {
                    let order = row
                        .get("order")
                        .and_then(|v| v.as_f64())
                        .filter(|n| n.is_finite())
                        .unwrap_or(f64::MAX);
                    entries.push((id.to_string(), order, idx));
                }
            }
        }
    }
    entries.sort_by(|a, b| {
        a.1.total_cmp(&b.1)
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    Ok(entries.into_iter().map(|(id, _, _)| id).collect())
}

pub(super) fn validate_conversation_url(service: &str, url: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = url.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let parsed: tauri::Url = raw
        .parse()
        .map_err(|_| format!("Invalid conversation_url for {service}."))?;
    if parsed.scheme() != "https" || !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("conversation_url must be a clean https:// URL.".into());
    }
    let host_ok = match service {
        "chatgpt" => matches!(parsed.host_str(), Some("chatgpt.com" | "chat.openai.com")),
        "claude" => matches!(parsed.host_str(), Some("claude.ai" | "www.claude.ai")),
        _ => return Err("Unsupported chat service.".into()),
    };
    if !host_ok {
        let expected = if service == "chatgpt" {
            "https://chatgpt.com/"
        } else {
            "https://claude.ai/"
        };
        return Err(format!(
            "conversation_url for {service} must target {expected}"
        ));
    }
    Ok(Some(parsed.to_string()))
}

pub(super) async fn handle_chat_prompt(
    ctx: &ToolContext,
    service: &str,
    args: Value,
) -> Result<Value, String> {
    let parsed: ChatPromptArgs = parse_args(args)?;
    let prompt = parsed.prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("prompt cannot be empty.".into());
    }
    let conversation_url =
        validate_conversation_url(service, parsed.conversation_url.as_deref())?;

    let available_ids = service_profile_ids(ctx, service)?;
    if available_ids.is_empty() {
        return Err(format!(
            "No {service} profiles are configured in Flowpilot."
        ));
    }

    let requested_id = parsed
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(ref pid) = requested_id {
        if !available_ids.iter().any(|existing| existing == pid) {
            return Err(format!(
                "Profile '{pid}' does not exist for service '{service}'."
            ));
        }
    }

    let app = match ctx {
        ToolContext::Live { app } => app.clone(),
        #[cfg(test)]
        ToolContext::Test { .. } => {
            return Err(format!(
                "Live Tauri runtime is required to run {service}_prompt."
            ));
        }
    };

    #[cfg(not(windows))]
    {
        let _ = (
            app,
            prompt,
            conversation_url,
            requested_id,
            parsed.new_chat,
            parsed.auto_failover,
            parsed.timeout_secs,
        );
        Err(format!("{service} automation requires Windows and WebView2."))
    }

    #[cfg(windows)]
    {
        let orch = ctx.orchestrator()?;
        let _lease_guards = if parsed.auto_failover && available_ids.len() > 1 {
            orch.leases
                .acquire_many(&app, service, &available_ids)
                .await?
        } else {
            let target = requested_id
                .clone()
                .unwrap_or_else(|| available_ids[0].clone());
            vec![orch.leases.acquire(&app, service, &target).await?]
        };

        let request = crate::automation::chat_session::ChatPromptRequest {
            prompt,
            profile_id: requested_id,
            conversation_url,
            new_chat: parsed.new_chat,
            auto_failover: parsed.auto_failover,
            timeout_secs: parsed.timeout_secs,
        };

        let svc = service.to_string();
        let worker_app = app.clone();
        let result = tauri::async_runtime::spawn_blocking(move || match svc.as_str() {
            "chatgpt" => crate::automation::chatgpt_runtime::run_prompt(worker_app, request),
            "claude" => crate::automation::claude_runtime::run_prompt(worker_app, request),
            _ => Err(crate::automation::AutomationError::InvalidInput(
                "Unsupported chat service",
            )),
        })
        .await
        .map_err(|err| format!("{service} prompt task panicked: {err}"))?
        .map_err(|err| format_automation_error(service, err))?;

        serde_json::to_value(result).map_err(|err| err.to_string())
    }
}

#[cfg(windows)]
pub(super) fn format_automation_error(service: &str, err: crate::automation::AutomationError) -> String {
    use crate::automation::AutomationError;
    match err {
        AutomationError::InvalidInput(msg) => msg.to_string(),
        AutomationError::LoginRequired => format!(
            "{service} profile requires login. Open the profile in Flowpilot and sign in first."
        ),
        AutomationError::Cancelled => "Automation was cancelled.".to_string(),
        AutomationError::InsufficientCredits {
            remaining,
            required,
        } => {
            format!("Insufficient credits (remaining: {remaining}, required: {required}).")
        }
        AutomationError::ProfilesExhausted => {
            format!("All {service} profiles were exhausted or rate-limited.")
        }
        AutomationError::DependencyMissing(dep) => format!("Missing dependency: {dep}"),
        AutomationError::Failed(msg) => msg,
        AutomationError::SubmissionUnconfirmed => {
            "Prompt submission could not be confirmed; check the conversation before retrying."
                .to_string()
        }
    }
}