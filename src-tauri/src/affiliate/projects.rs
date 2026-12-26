use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager, Runtime};

/// One lock for the whole affiliate folder: saves are small and rare.
static STORE_LOCK: Mutex<()> = Mutex::new(());

const ROOT: &str = "affiliate";
const SETTINGS_FILE: &str = "settings.json";
/// Projects made before the log moved into the project folder; each one moves there on its next save.
const PROJECTS_DIR: &str = "projects";
/// The only thing kept here about a project: its id and its folder.
const FOLDERS_FILE: &str = "project-folders.json";
/// The project's own log, in the project folder: settings, status and paths.
const LOG_FILE: &str = "proyek.json";
/// Ids of the projects whose folder Flowpilot made.
const MADE_FILE: &str = "project-folders-made.json";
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

type Folders = BTreeMap<String, PathBuf>;

fn read_folders(root: &Path) -> Result<Folders, String> {
    match read_json(&root.join(FOLDERS_FILE))? {
        Some(v) => serde_json::from_value(v).map_err(|_| "Daftar folder proyek rusak".to_string()),
        None => Ok(Folders::new()),
    }
}

fn write_folders(root: &Path, folders: &Folders) -> Result<(), String> {
    let value = serde_json::to_value(folders).map_err(|e| e.to_string())?;
    write_if_changed(&root.join(FOLDERS_FILE), &value).map(|_| ())
}

/// The projects whose folder was empty when Flowpilot took it: everything in it is the project's own.
fn read_made(root: &Path) -> Result<Vec<String>, String> {
    match read_json(&root.join(MADE_FILE))? {
        Some(v) => serde_json::from_value(v).map_err(|_| "Daftar folder proyek rusak".to_string()),
        None => Ok(Vec::new()),
    }
}

fn write_made(root: &Path, made: &[String]) -> Result<(), String> {
    let value = serde_json::to_value(made).map_err(|e| e.to_string())?;
    write_if_changed(&root.join(MADE_FILE), &value).map(|_| ())
}

/// The product folders a project's log names: plain names of folders right inside the project folder.
fn product_folders(log: &Value) -> Vec<String> {
    let used = log.get("usedFolders").and_then(Value::as_array).into_iter().flatten();
    let given = log.get("products").and_then(Value::as_array).into_iter().flatten().filter_map(|p| p.get("result")?.get("folder"));
    let mut names: Vec<String> = used.chain(given).filter_map(Value::as_str).filter(|n| folder_name(n) == **n && !n.starts_with('.')).map(String::from).collect();
    names.sort();
    names.dedup();
    names
}

/// A project name as a folder name.
pub(crate) fn folder_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { ' ' } else { c }).collect();
    let short: String = clean.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
    // Windows drops a dot or space at the end of a folder name
    let short = short.trim_end_matches(['.', ' ']);
    if short.is_empty() { "Proyek".into() } else { short.into() }
}

/// The folder of a new project under `base`: its name, or "name (2)" when that one belongs to another project or holds
/// any file already (of an older Flowpilot, or of the user). Only an empty or a new folder is taken.
fn free_folder(base: &Path, name: &str, id: &str, folders: &Folders) -> PathBuf {
    let name = folder_name(name);
    let taken = |dir: &Path| {
        folders.iter().any(|(other, d)| other != id && d.to_string_lossy().eq_ignore_ascii_case(&dir.to_string_lossy()))
            || (dir.exists() && !fs::read_dir(dir).is_ok_and(|mut files| files.next().is_none()))
    };
    let mut dir = base.join(&name);
    let mut n = 2;
    while taken(&dir) {
        dir = base.join(format!("{name} ({n})"));
        n += 1;
    }
    dir
}

/// Pengaturan → folder hasil, else Download Folder\Affiliate.
fn base_folder<R: Runtime>(app: &AppHandle<R>, root: &Path) -> Result<PathBuf, String> {
    let settings = read_json(&root.join(SETTINGS_FILE))?.unwrap_or(Value::Null);
    let custom = settings.get("folder").and_then(Value::as_str).map(str::trim).filter(|f| !f.is_empty()).map(PathBuf::from);
    match custom {
        Some(dir) if dir.is_absolute() => Ok(dir),
        _ => Ok(crate::download_settings::folder(app)?.join("Affiliate")),
    }
}

/// The project's folder, chosen once: renaming the project later does not move it.
fn project_dir(root: &Path, id: &str, name: &str, base: impl FnOnce() -> Result<PathBuf, String>) -> Result<PathBuf, String> {
    let mut folders = read_folders(root)?;
    if let Some(dir) = folders.get(id) {
        return Ok(dir.clone());
    }
    let dir = free_folder(&base()?, name, id, &folders);
    fs::create_dir_all(&dir).map_err(|e| format!("Folder proyek tidak bisa dibuat: {e}"))?;
    folders.insert(id.to_string(), dir.clone());
    write_folders(root, &folders)?;
    let mut made = read_made(root)?;
    if !made.iter().any(|x| x == id) {
        made.push(id.to_string());
        write_made(root, &made)?;
    }
    Ok(dir)
}

/// `{"$file": "01-rak/recipe/fakta.json"}` in the log stands for that file's content (null when it is gone).
fn fill_files(value: &mut Value, dir: &Path) {
    match value {
        Value::Object(map) => {
            if map.len() == 1 {
                if let Some(rel) = map.get("$file").and_then(Value::as_str) {
                    let content = super::media::safe_join(dir, rel).ok().and_then(|f| read_json(&f).ok().flatten());
                    *value = content.unwrap_or(Value::Null);
                    return;
                }
            }
            map.values_mut().for_each(|v| fill_files(v, dir));
        }
        Value::Array(list) => list.iter_mut().for_each(|v| fill_files(v, dir)),
        _ => {}
    }
}

fn legacy_file(root: &Path, id: &str) -> PathBuf {
    root.join(PROJECTS_DIR).join(format!("{id}.json"))
}

/// The project's log as saved, and its folder (None: still in the old place).
fn read_log(root: &Path, id: &str) -> Result<(Value, Option<PathBuf>), String> {
    if let Some(dir) = read_folders(root)?.remove(id) {
        if let Some(log) = read_json(&dir.join(LOG_FILE))? {
            return Ok((log, Some(dir)));
        }
    }
    read_json(&legacy_file(root, id))?.map(|log| (log, None)).ok_or_else(|| "Proyek tidak ditemukan. Foldernya sudah dihapus atau dipindah.".to_string())
}

/// A file of the project written next to the log (recipe/fakta.json, recipe/naskah.json).
#[derive(Debug, Deserialize)]
pub struct ProjectFile {
    relative: String,
    value: Value,
}

fn write_project(root: &Path, id: &str, dir: &Path, project: &Value, files: &[ProjectFile]) -> Result<bool, String> {
    let mut wrote = false;
    for file in files {
        if !file.relative.ends_with(".json") {
            return Err("Nama file tidak valid".into());
        }
        wrote |= write_if_changed(&super::media::safe_join(dir, &file.relative)?, &file.value)?;
    }
    wrote |= write_if_changed(&dir.join(LOG_FILE), project)?;
    // the old copy goes only after the new one is on disk
    match fs::remove_file(legacy_file(root, id)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(wrote)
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
    list_all(&root(&app)?)
}

/// Projects in their own folders, then the ones not moved yet. A project whose folder was deleted is not listed.
fn list_all(root: &Path) -> Result<Vec<ProjectSummary>, String> {
    let folders = read_folders(root)?;
    let mut out: Vec<ProjectSummary> = folders
        .iter()
        .filter_map(|(id, dir)| read_json(&dir.join(LOG_FILE)).ok().flatten().map(|p| summarize(id, &p)))
        .collect();
    let old = list_in(&root.join(PROJECTS_DIR))?;
    out.extend(old.into_iter().filter(|p| !folders.contains_key(&p.id) || !folders[&p.id].join(LOG_FILE).exists()));
    out.sort_by(|a, b| b.updated_at.partial_cmp(&a.updated_at).unwrap_or(std::cmp::Ordering::Equal));
    Ok(out)
}

/// The project's output folder (made and remembered on the first call).
#[tauri::command]
pub fn affiliate_project_dir<R: Runtime>(app: AppHandle<R>, id: String, name: String) -> Result<String, String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    let root = root(&app)?;
    project_dir(&root, &id, &name, || base_folder(&app, &root)).map(|d| d.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn affiliate_project_load<R: Runtime>(app: AppHandle<R>, id: String) -> Result<Value, String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    let (mut project, dir) = read_log(&root(&app)?, &id)?;
    if let Some(dir) = dir {
        fill_files(&mut project, &dir);
        if let Some(map) = project.as_object_mut() {
            map.insert("dir".into(), Value::String(dir.to_string_lossy().into_owned()));
        }
    }
    Ok(project)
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
        read_log(&root(&app)?, &id)?.0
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
pub fn affiliate_project_save<R: Runtime>(app: AppHandle<R>, id: String, project: Value, files: Option<Vec<ProjectFile>>) -> Result<bool, String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    if !project.is_object() {
        return Err("Proyek harus berupa objek.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    let root = root(&app)?;
    let name = project.get("name").and_then(Value::as_str).unwrap_or("Proyek").to_string();
    let dir = project_dir(&root, &id, &name, || base_folder(&app, &root))?;
    write_project(&root, &id, &dir, &project, &files.unwrap_or_default())
}

#[tauri::command]
pub fn affiliate_project_delete<R: Runtime>(app: AppHandle<R>, id: String, files: Option<bool>) -> Result<(), String> {
    if !valid_project_id(&id) {
        return Err("ID proyek tidak valid.".into());
    }
    let _guard = STORE_LOCK.lock().map_err(|_| "Affiliate storage lock unavailable")?;
    delete_project(&root(&app)?, &id, files.unwrap_or(false))
}

/// Forgets a project. Its folder stays unless `files`: then a folder Flowpilot made goes whole. A folder that had files
/// before the project came (possible in an older Flowpilot) only loses the project's product folders and its log.
fn delete_project(root: &Path, id: &str, files: bool) -> Result<(), String> {
    let gone = |r: std::io::Result<()>| match r {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    };
    let mut folders = read_folders(root)?;
    if let Some(dir) = folders.get(id).cloned() {
        let log = dir.join(LOG_FILE);
        let project = read_json(&log).ok().flatten().filter(|p| p.get("id").and_then(Value::as_str) == Some(id));
        let own = project.is_some();
        let mut made = read_made(root)?;
        let mine = made.iter().any(|x| x == id);
        if own && files && mine && dir.parent().is_some_and(|p| p.parent().is_some()) {
            gone(fs::remove_dir_all(&dir)).map_err(|e| format!("Folder proyek tidak bisa dihapus: {e}"))?;
        } else if let Some(project) = project {
            if files {
                for name in product_folders(&project) {
                    gone(fs::remove_dir_all(dir.join(name))).map_err(|e| format!("Folder produk tidak bisa dihapus: {e}"))?;
                }
            }
            gone(fs::remove_file(&log))?;
            if files {
                // only an empty folder goes
                let _ = fs::remove_dir(&dir);
            }
        }
        if mine {
            made.retain(|x| x != id);
            write_made(root, &made)?;
        }
        folders.remove(id);
        write_folders(root, &folders)?;
    }
    gone(fs::remove_file(legacy_file(root, id)))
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
    fn a_project_lives_in_its_own_folder() {
        let tmp = std::env::temp_dir().join(format!("fp-affiliate-{}", uuid::Uuid::new_v4().simple()));
        let (root, base) = (tmp.join("app"), tmp.join("out"));
        fs::create_dir_all(root.join(PROJECTS_DIR)).unwrap();
        fs::write(legacy_file(&root, "a"), br#"{"id":"a","name":"Proyek 1/2"}"#).unwrap();
        assert!(read_log(&root, "a").unwrap().1.is_none());
        let dir = project_dir(&root, "a", "Proyek 1/2", || Ok(base.clone())).unwrap();
        assert_eq!(dir, base.join("Proyek 1 2"));
        let files = [ProjectFile { relative: "01-rak/recipe/naskah.json".into(), value: json!({"script": {"hook": "x"}}) }];
        let log = json!({"id": "a", "name": "Baru", "products": [{"result": {"naskah": {"$file": "01-rak/recipe/naskah.json"}, "fakta": {"$file": "hilang.json"}}}]});
        assert!(write_project(&root, "a", &dir, &log, &files).unwrap());
        assert!(!write_project(&root, "a", &dir, &log, &files).unwrap());
        assert!(!legacy_file(&root, "a").exists());
        // the folder stays when the name changes, another project gets its own
        assert_eq!(project_dir(&root, "a", "Baru", || Err("tidak dipakai".into())).unwrap(), dir);
        assert_eq!(project_dir(&root, "b", "Proyek 1/2", || Ok(base.clone())).unwrap(), base.join("Proyek 1 2 (2)"));
        let (mut got, at) = read_log(&root, "a").unwrap();
        fill_files(&mut got, &at.unwrap());
        assert_eq!(got["products"][0]["result"], json!({"naskah": {"script": {"hook": "x"}}, "fakta": null}));
        assert_eq!(list_all(&root).unwrap().iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["a"]);
        assert!(write_project(&root, "a", &dir, &log, &[ProjectFile { relative: "../x.json".into(), value: json!(1) }]).is_err());
        delete_project(&root, "a", false).unwrap();
        assert!(dir.join("01-rak").is_dir() && !dir.join(LOG_FILE).exists());
        assert!(read_log(&root, "a").is_err());
        let dir = project_dir(&root, "c", "Lain", || Ok(base.clone())).unwrap();
        write_project(&root, "c", &dir, &json!({"id": "c"}), &[]).unwrap();
        delete_project(&root, "c", true).unwrap();
        assert!(!dir.exists() && base.is_dir());
        // a folder with somebody's files is never taken over; one taken by an older Flowpilot keeps what is not the project's
        fs::create_dir_all(base.join("Foto")).unwrap();
        fs::write(base.join("Foto/liburan.jpg"), b"x").unwrap();
        assert_eq!(project_dir(&root, "d", "Foto", || Ok(base.clone())).unwrap(), base.join("Foto (2)"));
        let old = base.join("Foto");
        write_folders(&root, &Folders::from([("e".to_string(), old.clone())])).unwrap();
        fs::create_dir_all(old.join("01-rak/recipe")).unwrap();
        write_project(&root, "e", &old, &json!({"id": "e", "usedFolders": ["..", "01-rak"]}), &[]).unwrap();
        delete_project(&root, "e", true).unwrap();
        assert!(old.join("liburan.jpg").is_file() && !old.join("01-rak").exists() && !old.join(LOG_FILE).exists());
        assert_eq!(folder_name("  Proyek: 25 Des 15.30. "), "Proyek 25 Des 15.30");
        fs::remove_dir_all(&tmp).unwrap();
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
