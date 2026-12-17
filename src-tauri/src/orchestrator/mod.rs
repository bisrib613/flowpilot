pub(crate) mod jobs;
pub(crate) mod lease;
pub(crate) mod sandbox;

use std::sync::Arc;

#[allow(unused_imports)]
pub(crate) use jobs::{JobKind, JobRecord, JobRegistry, JobStatus};
#[allow(unused_imports)]
pub(crate) use lease::ProfileLeaseManager;
pub(crate) use sandbox::PathSandbox;

/// Shared desktop/MCP automation orchestrator managed via `tauri::Builder::manage`.
#[derive(Clone, Default)]
pub(crate) struct OrchestratorState {
    pub(crate) leases: Arc<ProfileLeaseManager>,
    pub(crate) jobs: Arc<JobRegistry>,
}

#[allow(dead_code)]
impl OrchestratorState {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn sandbox(&self, allowed_roots: &[String]) -> PathSandbox {
        PathSandbox::from_strings(allowed_roots)
    }
}
