use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{path::BaseDirectory, AppHandle, Manager};

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkSettings {
    #[serde(default)]
    pub(crate) excluded_profile_ids: Vec<String>,
    #[serde(default)]
    pub(crate) output_dir: Option<String>,
    #[serde(default)]
    pub(crate) motion_output_dir: Option<String>,
}

pub(crate) fn normalize_excluded_ids(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for raw in ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

pub(crate) fn normalize_output_dir(raw: Option<String>) -> Option<String> {
    raw.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

pub(crate) fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resolve("bulk-settings.json", BaseDirectory::AppLocalData)
        .map_err(|err| err.to_string())
}

pub(crate) fn load_settings_from_path(path: &Path) -> Result<BulkSettings, String> {
    match fs::read(path) {
        Ok(bytes) => {
            let parsed: BulkSettings = serde_json::from_slice(&bytes)
                .map_err(|err| format!("Bulk settings contain invalid JSON: {err}"))?;
            Ok(BulkSettings {
                excluded_profile_ids: normalize_excluded_ids(parsed.excluded_profile_ids),
                output_dir: normalize_output_dir(parsed.output_dir),
                motion_output_dir: normalize_output_dir(parsed.motion_output_dir),
            })
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(BulkSettings::default()),
        Err(err) => Err(format!("Unable to read Bulk settings: {err}")),
    }
}

pub(crate) fn save_excluded_profiles_to_path(
    path: &Path,
    ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let normalized = normalize_excluded_ids(ids);
    let mut settings = load_settings_from_path(path).unwrap_or_default();
    settings.excluded_profile_ids = normalized.clone();
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|err| err.to_string())?;
    crate::atomic_store::write(path, &bytes)?;
    Ok(normalized)
}

pub(crate) fn save_output_dir_to_path(
    path: &Path,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    let normalized = normalize_output_dir(output_dir);
    let mut settings = load_settings_from_path(path).unwrap_or_default();
    settings.output_dir = normalized.clone();
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|err| err.to_string())?;
    crate::atomic_store::write(path, &bytes)?;
    Ok(normalized)
}

pub(crate) fn save_motion_output_dir_to_path(
    path: &Path,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    let normalized = normalize_output_dir(output_dir);
    let mut settings = load_settings_from_path(path).unwrap_or_default();
    settings.motion_output_dir = normalized.clone();
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|err| err.to_string())?;
    crate::atomic_store::write(path, &bytes)?;
    Ok(normalized)
}

pub(crate) fn load_settings(app: &AppHandle) -> Result<BulkSettings, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "Bulk settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    load_settings_from_path(&path)
}

pub(crate) fn load_output_dir(app: &AppHandle) -> Option<PathBuf> {
    load_settings(app)
        .ok()
        .and_then(|settings| settings.output_dir)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
}

pub(crate) fn load_motion_output_dir(app: &AppHandle) -> Option<PathBuf> {
    load_settings(app)
        .ok()
        .and_then(|settings| settings.motion_output_dir)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
}

pub(crate) fn save_excluded_profiles(
    app: &AppHandle,
    ids: Vec<String>,
) -> Result<Vec<String>, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "Bulk settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    save_excluded_profiles_to_path(&path, ids)
}

/// Adds and removes IDs on the stored exclusion list without rewriting the rest of it.
pub(crate) fn change_excluded_profiles(
    app: &AppHandle,
    add: &[String],
    remove: &[String],
) -> Result<Vec<String>, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "Bulk settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    change_excluded_profiles_to_path(&path, add, remove)
}

pub(crate) fn apply_exclude_change(
    current: Vec<String>,
    add: &[String],
    remove: &[String],
) -> Vec<String> {
    let mut ids: Vec<String> = current
        .into_iter()
        .filter(|id| !remove.iter().any(|r| r.trim().eq_ignore_ascii_case(id.trim())))
        .collect();
    for id in add {
        if !ids.iter().any(|existing| existing.trim().eq_ignore_ascii_case(id.trim())) {
            ids.push(id.clone());
        }
    }
    normalize_excluded_ids(ids)
}

pub(crate) fn change_excluded_profiles_to_path(
    path: &Path,
    add: &[String],
    remove: &[String],
) -> Result<Vec<String>, String> {
    // Unlike the replace path, a settings file that cannot be read is an error here:
    // falling back to defaults would silently drop the existing exclusions.
    let mut settings = load_settings_from_path(path)?;
    let updated = apply_exclude_change(settings.excluded_profile_ids.clone(), add, remove);
    if updated == settings.excluded_profile_ids {
        return Ok(updated);
    }
    settings.excluded_profile_ids = updated.clone();
    let bytes = serde_json::to_vec_pretty(&settings).map_err(|err| err.to_string())?;
    crate::atomic_store::write(path, &bytes)?;
    Ok(updated)
}

pub(crate) fn save_output_dir(
    app: &AppHandle,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "Bulk settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    save_output_dir_to_path(&path, output_dir)
}

pub(crate) fn save_motion_output_dir(
    app: &AppHandle,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    let _guard = SETTINGS_LOCK
        .lock()
        .map_err(|_| "Bulk settings lock unavailable.".to_string())?;
    let path = settings_path(app)?;
    save_motion_output_dir_to_path(&path, output_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn missing_file_returns_empty_and_save_deduplicates_atomically() {
        let dir = std::env::temp_dir().join(format!("flowpilot-bulk-settings-{}", Uuid::new_v4()));
        let path = dir.join("bulk-settings.json");

        assert_eq!(load_settings_from_path(&path).unwrap(), BulkSettings::default());

        let saved = save_excluded_profiles_to_path(
            &path,
            vec![
                "  prof-a  ".into(),
                "".into(),
                "prof-b".into(),
                "prof-a".into(),
                "   ".into(),
            ],
        )
        .unwrap();
        assert_eq!(saved, vec!["prof-a".to_string(), "prof-b".to_string()]);

        let raw_json: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            raw_json["excludedProfileIds"],
            serde_json::json!(["prof-a", "prof-b"])
        );

        let reloaded = load_settings_from_path(&path).unwrap();
        assert_eq!(reloaded.excluded_profile_ids, saved);

        let cleared = save_excluded_profiles_to_path(&path, vec![]).unwrap();
        assert!(cleared.is_empty());
        assert!(load_settings_from_path(&path).unwrap().excluded_profile_ids.is_empty());

        let saved_dir = save_output_dir_to_path(&path, Some("  D:\\Garapan\\stickman  ".into()))
            .unwrap();
        assert_eq!(saved_dir.as_deref(), Some("D:\\Garapan\\stickman"));

        let saved_again = save_excluded_profiles_to_path(&path, vec!["prof-c".into()]).unwrap();
        assert_eq!(saved_again, vec!["prof-c".to_string()]);
        let after = load_settings_from_path(&path).unwrap();
        assert_eq!(after.output_dir.as_deref(), Some("D:\\Garapan\\stickman"));
        assert_eq!(after.excluded_profile_ids, vec!["prof-c".to_string()]);

        let saved_motion_dir =
            save_motion_output_dir_to_path(&path, Some("  D:\\Garapan\\motion  ".into())).unwrap();
        assert_eq!(saved_motion_dir.as_deref(), Some("D:\\Garapan\\motion"));
        let after_motion = load_settings_from_path(&path).unwrap();
        assert_eq!(after_motion.motion_output_dir.as_deref(), Some("D:\\Garapan\\motion"));
        assert_eq!(after_motion.output_dir.as_deref(), Some("D:\\Garapan\\stickman"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn change_excluded_profiles_adds_and_removes_without_dropping_others() {
        let dir = std::env::temp_dir().join(format!("flowpilot-bulk-settings-{}", Uuid::new_v4()));
        let path = dir.join("bulk-settings.json");
        save_output_dir_to_path(&path, Some("D:\\out".into())).unwrap();
        save_excluded_profiles_to_path(&path, vec!["prof-a".into()]).unwrap();

        let added =
            change_excluded_profiles_to_path(&path, &["prof-b".into(), "PROF-A".into()], &[])
                .unwrap();
        assert_eq!(added, vec!["prof-a".to_string(), "prof-b".to_string()]);

        let removed = change_excluded_profiles_to_path(&path, &[], &["Prof-A".into()]).unwrap();
        assert_eq!(removed, vec!["prof-b".to_string()]);

        let after = load_settings_from_path(&path).unwrap();
        assert_eq!(after.excluded_profile_ids, vec!["prof-b".to_string()]);
        assert_eq!(after.output_dir.as_deref(), Some("D:\\out"));

        fs::write(&path, b"not json").unwrap();
        assert!(change_excluded_profiles_to_path(&path, &["prof-c".into()], &[]).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"not json");

        let _ = fs::remove_dir_all(&dir);
    }
}
