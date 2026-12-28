//! Global in-memory activity and console log shared across MCP Gateway, OAuth,
//! Tailscale Funnel, Bulk Video, and Motion Control.

use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex, RwLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_ENTRIES: usize = 500;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivityLogEntry {
    pub(crate) id: u64,
    pub(crate) timestamp_ms: u64,
    pub(crate) source: String,
    pub(crate) level: String,
    pub(crate) message: String,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static ENTRIES: LazyLock<Mutex<VecDeque<ActivityLogEntry>>> =
    LazyLock::new(|| Mutex::new(VecDeque::with_capacity(MAX_ENTRIES)));
static APP_HANDLE: LazyLock<RwLock<Option<AppHandle>>> = LazyLock::new(|| RwLock::new(None));

pub(crate) fn init(app: AppHandle) {
    if let Ok(mut guard) = APP_HANDLE.write() {
        *guard = Some(app);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Records an entry in the global ring buffer and streams it to the main window.
/// Never pass raw secrets, bearer tokens, or private keys into `message`.
pub(crate) fn log(source: &str, level: &str, message: impl Into<String>) {
    let text = message.into();
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }

    let entry = ActivityLogEntry {
        id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
        timestamp_ms: now_ms(),
        source: source.to_string(),
        level: level.to_string(),
        message: trimmed.to_string(),
    };

    if let Ok(mut guard) = ENTRIES.lock() {
        if guard.len() >= MAX_ENTRIES {
            guard.pop_front();
        }
        guard.push_back(entry.clone());
    }

    if let Ok(guard) = APP_HANDLE.read() {
        if let Some(app) = guard.as_ref() {
            let _ = app.emit_to("main", "activity-log", &entry);
        }
    }
}

pub(crate) fn snapshot() -> Vec<ActivityLogEntry> {
    ENTRIES
        .lock()
        .map(|guard| guard.iter().cloned().collect())
        .unwrap_or_default()
}

pub(crate) fn clear() {
    if let Ok(mut guard) = ENTRIES.lock() {
        guard.clear();
    }
}

#[tauri::command]
pub fn get_activity_logs() -> Vec<ActivityLogEntry> {
    snapshot()
}

/// Lines of the Affiliate menu's runs, shown in the Log like every other tool.
#[tauri::command]
pub fn affiliate_log(level: String, message: String) {
    let level = match level.as_str() {
        "warn" | "error" | "ok" => level.as_str(),
        _ => "info",
    };
    log("affiliate", level, message.chars().take(2000).collect::<String>());
}

#[tauri::command]
pub fn clear_activity_logs() {
    clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_records_caps_and_clears_entries() {
        clear();
        for idx in 0..(MAX_ENTRIES + 25) {
            log("mcp", "info", format!("event-{idx}"));
        }
        let all = snapshot();
        assert_eq!(all.len(), MAX_ENTRIES);
        assert_eq!(all.first().unwrap().message, "event-25");
        assert_eq!(all.last().unwrap().message, format!("event-{}", MAX_ENTRIES + 24));

        clear();
        assert!(snapshot().is_empty());
    }
}
