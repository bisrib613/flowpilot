//! Browser work of the Affiliate menu (brains on Claude/ChatGPT/Gemini/AI Studio web, shop pages, posting pages)
//! runs on Flowpilot's own browser sessions: profile leases, idle close and real CDP input come from the
//! session pool in mcp/browser_tools.rs. This command lets the Affiliate engine call a fixed set of those tools.
use serde_json::Value;
use tauri::AppHandle;

use crate::mcp::tools::{call_tool, ToolCallOutcome, ToolContext};

pub(crate) const ALLOWED_TOOLS: [&str; 17] = [
    "service_list_profiles",
    "browser_open",
    "browser_navigate",
    "browser_eval",
    "browser_wait",
    "browser_upload",
    "browser_click",
    "browser_type",
    "browser_press_key",
    "browser_scroll",
    "browser_screenshot",
    "browser_close",
    "files_list",
    "files_save_media",
    "files_mkdir",
    // shared credit estimator (mcp/tools/flow_handlers.rs -> bulk_project::estimate_bulk_video_credits)
    "flow_estimate_cost",
    // single Google Flow generation (mcp/tools/flow_handlers.rs handle_flow: lease, refs, output folder)
    "flow",
];

pub(crate) fn outcome_value(outcome: ToolCallOutcome) -> Result<Value, String> {
    match outcome {
        ToolCallOutcome::Success(value) => Ok(value),
        ToolCallOutcome::SuccessStructured { structured, .. } => Ok(structured),
        ToolCallOutcome::SuccessWithImage { meta, mime_type, base64_data } => {
            Ok(serde_json::json!({ "meta": meta, "mimeType": mime_type, "base64": base64_data }))
        }
        ToolCallOutcome::SuccessWithResource { meta, uri, mime_type, base64_blob } => {
            Ok(serde_json::json!({ "meta": meta, "uri": uri, "mimeType": mime_type, "base64": base64_blob }))
        }
        ToolCallOutcome::ToolError(message) => Err(message),
        ToolCallOutcome::UnknownTool(name) => Err(format!("Unknown tool: {name}")),
    }
}

#[tauri::command]
pub async fn affiliate_browser(app: AppHandle, tool: String, args: Value) -> Result<Value, String> {
    if !ALLOWED_TOOLS.contains(&tool.as_str()) {
        return Err(format!("Affiliate tidak boleh memakai {tool}."));
    }
    let args = if args.is_null() { Value::Object(Default::default()) } else { args };
    outcome_value(call_tool(&ToolContext::Live { app }, &tool, args).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_browser_and_media_tools_are_reachable() {
        assert!(ALLOWED_TOOLS.contains(&"browser_eval"));
        for tool in ["files_delete", "files_move", "flow_run_bulk", "facebook_post", "job_cancel"] {
            assert!(!ALLOWED_TOOLS.contains(&tool), "{tool}");
        }
        assert_eq!(outcome_value(ToolCallOutcome::ToolError("x".into())), Err("x".to_string()));
    }
}
