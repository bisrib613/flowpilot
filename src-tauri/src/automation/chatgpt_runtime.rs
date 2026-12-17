#[cfg(windows)]
use tauri::AppHandle;

#[cfg(windows)]
use super::chat_session::{ChatPromptRequest, ChatPromptResult};
#[cfg(windows)]
use super::AutomationError;

#[cfg(windows)]
const CHATGPT_HOSTS: &[&str] = &[
    "chatgpt.com",
    "chat.openai.com",
    "auth.openai.com",
    "auth0.openai.com",
    "login.openai.com",
];

#[cfg(windows)]
const CHATGPT_CONVERSATION_HOSTS: &[&str] = &["chatgpt.com", "chat.openai.com"];

#[cfg(windows)]
const CHATGPT_CONFIG: super::chat_session::runtime::ChatServiceConfig =
    super::chat_session::runtime::ChatServiceConfig {
        service: "chatgpt",
        default_url: "https://chatgpt.com/",
        allowed_hosts: CHATGPT_HOSTS,
        conversation_hosts: CHATGPT_CONVERSATION_HOSTS,
        window_title: "FlowPilot - ChatGPT Automation",
        script_source: include_str!("scripts/chatgpt.js"),
    };

#[cfg(windows)]
pub(crate) fn run_prompt(
    app: AppHandle,
    req: ChatPromptRequest,
) -> Result<ChatPromptResult, AutomationError> {
    super::chat_session::runtime::run_service_prompt(app, req, &CHATGPT_CONFIG)
}
