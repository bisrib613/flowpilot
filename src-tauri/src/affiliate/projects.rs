use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime};

/// One lock for the whole affiliate folder: saves are small and rare.
static STORE_LOCK: Mutex<()> = Mutex::new(());

const ROOT: &str = "affiliate";
const SETTINGS_FILE: &str = "settings.json";
const PROJECTS_DIR: &str = "projects";
/// Upper bound for one saved file, so a runaway state never fills the disk.
const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;

fn root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().resolve(ROOT, BaseDirectory::AppLocalData).map_err(|e| e.to_string())
}

/// Project ids are made by the UI (uuid-like). Anything else could escape the folder.
pub(crate) fn valid_project_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn read_json(file: &Path) -> Result<Option<Value>, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| format!("{} is corrupt", file.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes only when the bytes differ from what is on disk. Returns whether it wrote.
fn write_if_changed(file: &Path, value: &Value) -> Result<bool, String> {
    let bytes = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err("Data proyek terlalu besar untuk disimpan.".into());
    }
    if fs::read(file).map(|old| old == bytes).unwrap_or(false) {
        return Ok(false);
    }
    crate::atomic_store::write(file, &bytes)?;
    Ok(true)
}

/// What the project list shows; read from the project's own fields so the UI decides their meaning.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) updated_at: f64,
    pub(crate) summary: Value,
}

pub(crate) fn summarize(id: &str, project: &Value) -> ProjectSummary {
    ProjectSummary {
        id: id.to_string(),
        name: project.get("name").and_then(Value::as_str).unwrap_or("Proyek").to_string(),
        kind: project.get("kind").and_then(Value::as_str).unwrap_or("video").to_string(),
        updated_at: project.get("updatedAt").and_then(Value::as_f64).unwrap_or(0.0),
        summary: project.get("summary").cloned().unwrap_or(Value::Null),
    }
}

fn list_in(dir: &Path) -> Result<Vec<ProjectSummary>, String> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|x| x.to_str()).map(str::to_owned) else { continue };
        if !valid_project_id(&id) {
            continue;
        }
        // a corrupt file is skipped, not fatal: the other projects still open
        if let Ok(Some(project)) = read_json(&path) {
            out.push(summarize(&id, &project));
        }
    }
    out.sort_by(|a, b| b.updated_at.partial_cmp(&a.updated_at).unwrap_or(std::cmp::Ordering::Equal));
    Ok(out)
}

#[tauri::command]
pub fn affiliate_settings_load<R: Runtime>(app: AppHandle<R>) -> Result<Value, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    Ok(read_json(&root(&app)?.join(SETTINGS_FILE))?.unwrap_or_else(|| Value::Object(Default::default())))
}

#[tauri::command]
pub fn affiliate_settings_save<R: Runtime>(app: AppHandle<R>, settings: Value) -> Result<(), String> {
    if !settings.is_object() {
        return Err("Pengaturan harus berupa objek.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    write_if_changed(&root(&app)?.join(SETTINGS_FILE), &settings).map(|_| ())
}

#[tauri::command]
pub fn affiliate_projects_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<ProjectSummary>, String> {
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    list_in(&root(&app)?.join(PROJECTS_DIR))
}

#[tauri::command]
pub fn affiliate_project_load<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Value, String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    read_json(&root(&app)?.join(PROJECTS_DIR).join(format!("{id}.json")))?
        .ok_or_else(|| "Proyek tidak ditemukan.".to_string())
}

/// Media files a saved project lists (finished videos, Flow pictures, slide videos) may be posted to a Facebook Page or
/// Threads like files the user picked: each path must be named in the project file on disk and be a real picture or
/// video. Needed after a restart, when the in-memory list of made files is empty.
#[tauri::command]
pub fn affiliate_allow_media<R: Runtime>(app: AppHandle<R>, id: String, paths: Vec<String>) -> Result<(), String> {
    if !valid_project_id(&id) || paths.len() > 200 {
        return Err("Permintaan tidak valid.".into());
    }
    let project = {
        let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
        read_json(&root(&app)?.join(PROJECTS_DIR).join(format!("{id}.json")))?.ok_or("Proyek tidak ditemukan.")?
    };
    let text = serde_json::to_string(&project).map_err(|e| e.to_string())?;
    for raw in paths {
        let path = PathBuf::from(&raw);
        let quoted = serde_json::to_string(&raw).map_err(|e| e.to_string())?;
        let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
        let media = crate::facebook_pages::PHOTO_EXTENSIONS.contains(&ext.as_str()) || crate::facebook_pages::VIDEO_EXTENSIONS.contains(&ext.as_str());
        if !path.is_absolute() || !media || !text.contains(&quoted) || !path.is_file() {
            return Err(format!("File tidak bisa diposting: {raw}"));
        }
        crate::facebook_pages::allow_generated_media(&path);
    }
    Ok(())
}

#[tauri::command]
pub fn affiliate_project_save<R: Runtime>(app: AppHandle<R>, id: String, project: Value) -> Result<bool, String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    if !project.is_object() {
        return Err("Proyek harus berupa objek.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    write_if_changed(&root(&app)?.join(PROJECTS_DIR).join(format!("{id}.json")), &project)
}

#[tauri::command]
pub fn affiliate_project_delete<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    match fs::remove_file(root(&app)?.join(PROJECTS_DIR).join(format!("{id}.json"))) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn project_ids_cannot_leave_the_folder() {
        assert!(valid_project_id("p_20261220-ab12"));
        let too_long = "x".repeat(65);
        for bad in ["", "../x", "a/b", "a\\b", "a.json", too_long.as_str()] {
            assert!(!valid_project_id(bad), "{bad}");
        }
    }

    #[test]
    fn summaries_fall_back_and_sort_newest_first() {
        let dir = std::env::temp_dir().join(format!("fp-affiliate-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("old.json"), br#"{"name":"Lama","kind":"image","updatedAt":1}"#).unwrap();
        fs::write(dir.join("new.json"), br#"{"updatedAt":5,"summary":{"products":3}}"#).unwrap();
        fs::write(dir.join("broken.json"), b"{nope").unwrap();
        fs::write(dir.join("bad id.json"), b"{}").unwrap();
        let list = list_in(&dir).unwrap();
        assert_eq!(list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["new", "old"]);
        assert_eq!(list[0].name, "Proyek");
        assert_eq!(list[0].kind, "video");
        assert_eq!(list[0].summary, json!({"products": 3}));
        assert_eq!(list[1].kind, "image");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unchanged_data_is_not_written_again() {
        let dir = std::env::temp_dir().join(format!("fp-affiliate-{}", uuid::Uuid::new_v4().simple()));
        let file = dir.join("p.json");
        assert!(write_if_changed(&file, &json!({"a": 1})).unwrap());
        assert!(!write_if_changed(&file, &json!({"a": 1})).unwrap());
        assert!(write_if_changed(&file, &json!({"a": 2})).unwrap());
        assert!(write_if_changed(&file, &json!({"big": "x".repeat(MAX_FILE_BYTES)})).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
