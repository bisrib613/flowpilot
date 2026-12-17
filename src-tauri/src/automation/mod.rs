// Desktop workflows and the internal publishing implementation.

pub(crate) mod batch_table;
#[cfg(windows)]
pub(crate) mod batch_runtime;
#[cfg(windows)]
pub(crate) mod browser;
pub(crate) mod bulk_project;
#[cfg(windows)]
pub(crate) mod bulk_runtime;
pub(crate) mod bulk_settings;
pub(crate) mod chat_session;
#[cfg(windows)]
pub(crate) mod chatgpt_runtime;
#[cfg(windows)]
pub(crate) mod claude_runtime;
pub(crate) mod flow;
#[cfg(windows)]
pub(crate) mod flow_session;
#[cfg(windows)]
pub(crate) mod flow_single;
pub(crate) mod motion_control;
pub(crate) mod motion_runtime;
pub(crate) mod pacing;
#[allow(dead_code, unused_imports)] // Auto Post has no desktop caller yet.
pub(crate) mod publishing;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AutomationError {
    InvalidInput(&'static str),
    LoginRequired,
    Cancelled,
    InsufficientCredits { remaining: u64, required: u64 },
    ProfilesExhausted,
    DependencyMissing(&'static str),
    Failed(String),
    // A request may have been accepted. Check the platform before retrying.
    SubmissionUnconfirmed,
}

#[cfg(windows)]
mod motion_prompt;
