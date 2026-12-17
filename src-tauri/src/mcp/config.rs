use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{path::BaseDirectory, AppHandle, Manager};

use crate::orchestrator::PathSandbox;

pub(crate) const DEFAULT_MCP_PORT: u16 = 48190;
pub(crate) const MIN_MCP_PORT: u16 = 1024;

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

fn default_port() -> u16 {
    DEFAULT_MCP_PORT
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default)]
    pub require_local_auth: bool,
    #[serde(default)]
    pub allowed_roots: Vec<String>,
}

impl Default for McpSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            port: DEFAULT_MCP_PORT,
            close_to_tray: true,
            require_local_auth: false,
            allowed_roots: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub endpoint: String,
    pub error: Option<String>,
}

impl McpStatus {
    pub(crate) fn from_settings(settings: &McpSettings, running: bool, error: Option<String>) -> Self {
        Self {
            enabled: settings.enabled,
            running,
            port: settings.port,
            endpoint: endpoint_for_port(settings.port),
            error,
        }
    }
}

pub(crate) fn endpoint_for_port(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp")
}

pub(crate) fn validate_settings(settings: McpSettings) -> Result<McpSettings, String> {
    if settings.port < MIN_MCP_PORT {
        return Err(format!(
            "MCP port must be between {MIN_MCP_PORT} and 65535 (got {}).",
            settings.port
        ));
    }

    let mut clean_roots = Vec::with_capacity(settings.allowed_roots.len());
    let mut seen = HashSet::new();
    for raw in settings.allowed_roots {
        if raw.trim().is_empty() {
            continue;
        }
        let normalized = PathSandbox::validate_root(&raw)?;
        #[cfg(windows)]
        let dedup_key = normalized.to_lowercase();
        #[cfg(not(windows))]
        let dedup_key = normalized.clone();

        if seen.insert(dedup_key) {
            clean_roots.push(normalized);
        }
    }

    Ok(McpSettings {
        enabled: settings.enabled,
        port: settings.port,
        close_to_tray: settings.close_to_tray,
        require_local_auth: settings.require_local_auth,
        allowed_roots: clean_roots,
    })
}

pub(crate) fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resolve("mcp-settings.json", BaseDirectory::AppLocalData)
        .map_err(|err| err.to_string())
}

pub(crate) fn load_from_path(path: &Path) -> Result<McpSettings, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let parsed: McpSettings = serde_json::from_slice(&bytes)
                .map_err(|err| format!("MCP settings contain invalid JSON: {err}"))?;
            validate_settings(parsed)
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(McpSettings::default()),
        Err(err) => Err(format!("Unable to read MCP settings: {err}")),
    }
}

pub(crate) fn save_to_path(path: &Path, settings: &McpSettings) -> Result<McpSettings, String> {
    let validated = validate_settings(settings.clone())?;
    let bytes = serde_json::to_vec_pretty(&validated).map_err(|err| err.to_string())?;
    crate::atomic_store::write(path, &bytes)?;
    Ok(validated)
}

pub(crate) fn load_settings(app: &AppHandle) -> Result<McpSettings, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "MCP settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    load_from_path(&path)
}

pub(crate) fn save_settings(app: &AppHandle, settings: &McpSettings) -> Result<McpSettings, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "MCP settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    save_to_path(&path, settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn defaults_and_camel_case_serialization_match_contract() {
        let def = McpSettings::default();
        assert!(!def.enabled);
        assert_eq!(def.port, 48190);
        assert!(def.close_to_tray);
        assert!(!def.require_local_auth);
        assert!(def.allowed_roots.is_empty());

        let json_val = serde_json::to_value(&def).unwrap();
        assert_eq!(json_val["enabled"], false);
        assert_eq!(json_val["port"], 48190);
        assert_eq!(json_val["closeToTray"], true);
        assert_eq!(json_val["requireLocalAuth"], false);
        assert_eq!(json_val["allowedRoots"], serde_json::json!([]));

        let partial: McpSettings = serde_json::from_str(r#"{"enabled":true}"#).unwrap();
        assert!(partial.enabled);
        assert_eq!(partial.port, 48190);
        assert!(partial.close_to_tray);
        assert!(!partial.require_local_auth);
    }

    #[test]
    fn validates_port_and_normalizes_dedups_roots() {
        let low_port = McpSettings {
            enabled: true,
            port: 80,
            close_to_tray: true,
            require_local_auth: false,
            allowed_roots: vec![],
        };
        assert!(validate_settings(low_port).is_err());

        let rel_root = McpSettings {
            enabled: true,
            port: 48190,
            close_to_tray: true,
            require_local_auth: false,
            allowed_roots: vec!["relative/dir".into()],
        };
        assert!(validate_settings(rel_root).is_err());

        #[cfg(windows)]
        {
            let valid = validate_settings(McpSettings {
                enabled: true,
                port: 48191,
                close_to_tray: false,
                require_local_auth: true,
                allowed_roots: vec![
                    r"  d:\Work\Sub\..\Out  ".into(),
                    r"D:\Work\Out".into(),
                    "   ".into(),
                ],
            })
            .unwrap();
            assert!(valid.require_local_auth);
            assert_eq!(valid.allowed_roots, vec![r"D:\Work\Out".to_string()]);
        }
    }

    #[test]
    fn atomic_save_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!("flowpilot-mcp-cfg-{}", Uuid::new_v4()));
        let file = dir.join("mcp-settings.json");

        // Missing file loads defaults cleanly
        assert_eq!(load_from_path(&file).unwrap(), McpSettings::default());

        #[cfg(windows)]
        let sample_root = r"C:\Temp\Flowpilot";
        #[cfg(not(windows))]
        let sample_root = "/tmp/flowpilot";

        let updated = McpSettings {
            enabled: true,
            port: 49000,
            close_to_tray: false,
            require_local_auth: true,
            allowed_roots: vec![sample_root.into()],
        };
        let saved = save_to_path(&file, &updated).unwrap();
        let reloaded = load_from_path(&file).unwrap();
        assert_eq!(saved, reloaded);

        let _ = fs::remove_dir_all(&dir);
    }
}
