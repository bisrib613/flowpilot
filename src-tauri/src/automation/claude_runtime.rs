#[cfg(windows)]
use tauri::AppHandle;

#[cfg(windows)]
use super::chat_session::{ChatPromptRequest, ChatPromptResult};
#[cfg(windows)]
use super::AutomationError;

#[cfg(windows)]
const CLAUDE_HOSTS: &[&str] = &["claude.ai", "www.claude.ai"];

#[cfg(windows)]
const CLAUDE_CONVERSATION_HOSTS: &[&str] = &["claude.ai", "www.claude.ai"];

#[cfg(windows)]
const CLAUDE_CONFIG: super::chat_session::runtime::ChatServiceConfig =
    super::chat_session::runtime::ChatServiceConfig {
        service: "claude",
        default_url: "https://claude.ai/new",
        allowed_hosts: CLAUDE_HOSTS,
        conversation_hosts: CLAUDE_CONVERSATION_HOSTS,
        window_title: "FlowPilot - Claude Automation",
        script_source: include_str!("scripts/claude.js"),
    };

#[cfg(windows)]
pub(crate) fn run_prompt(
    app: AppHandle,
    req: ChatPromptRequest,
) -> Result<ChatPromptResult, AutomationError> {
    super::chat_session::runtime::run_service_prompt(app, req, &CLAUDE_CONFIG)
}
