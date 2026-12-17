use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::orchestrator::PathSandbox;

use super::tools::{ToolCallOutcome, ToolContext, ToolDefinition};

const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_TEXT_BYTES: usize = 256 * 1024;
const MAX_MEDIA_BYTES: u64 = 20 * 1024 * 1024;
const MAX_WRITE_TEXT_BYTES: usize = 10 * 1024 * 1024;
const MAX_BASE64_UPLOAD_BYTES: usize = 25 * 1024 * 1024;
const MAX_URL_DOWNLOAD_BYTES: usize = 200 * 1024 * 1024;
const URL_DOWNLOAD_TIMEOUT_SECS: u64 = 180;
const ALLOWED_TEXT_WRITE_EXTENSIONS: &[&str] = &[
    "json", "srt", "txt", "md", "csv", "vtt", "ass", "xml", "yaml", "yml", "log",
];
/// Binary types files_save_media may create (and files_move may rename into),
/// in addition to the text extensions above. Executable/script types are never allowed.
const ALLOWED_MEDIA_WRITE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "heic", "svg",
    "mp4", "m4v", "webm", "mov", "mkv", "avi",
    "mp3", "wav", "m4a", "ogg", "flac", "aac", "opus",
    "pdf",
];
const MAX_URL_REDIRECTS: usize = 5;

pub(crate) fn list_file_tools() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "files_list",
            description: "List files and folders inside a permitted Flowpilot directory, sorted newest-first. Returns 'workspace_folders', 'bulk_output_dir', 'motion_output_dir', 'download_folder' (browser downloads only, not a project workspace), and combined 'allowed_folders' so you can pick the right directory for project files, Bulk Video, Motion Control, or browser downloads.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "folder": {
                        "type": "string",
                        "description": "Optional absolute folder path inside any permitted root (workspace_folders, bulk_output_dir, motion_output_dir, or download_folder). Omit to list the default workspace folder (falls back to Browser Download Folder only if no workspace/output dir is configured)."
                    },
                    "recursive": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, recursively lists subdirectories and files up to depth 4 (default: false)."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "default": 50,
                        "description": "Maximum number of entries to return, newest first (1-200, default: 50)."
                    }
                },
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_read",
            description: "Read a UTF-8 text, JSON, CSV, Markdown, or log file from Flowpilot's Download Folder, Bulk Output Folder, or an Allowed Sandbox Folder.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path to the text file inside Download Folder, Bulk Output Folder, or allowed_folders."
                    },
                    "max_bytes": {
                        "type": "integer",
                        "minimum": 1024,
                        "maximum": 2097152,
                        "default": 262144,
                        "description": "Maximum bytes to read before truncating (1024-2097152, default: 262144)."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_write",
            description: "Write a UTF-8 text file (.json, .srt, .txt, .md, .csv, .vtt, .ass, .xml, .yaml, .yml, .log; up to 10 MB) into a permitted Workspace, Bulk Output, Motion Output, or Browser Download folder without base64 encoding. Automatically creates missing parent folders inside allowed_folders. Ideal for saving bulk-project.json, subtitles (.srt/.vtt), or scripts locally.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": {
                        "type": "string",
                        "description": "Target file name with an allowed text extension (e.g. 'bulk-project.json', 'episode-1.srt', 'script.md')."
                    },
                    "content": {
                        "type": "string",
                        "description": "UTF-8 text content to write (max 10 MB)."
                    },
                    "folder": {
                        "type": "string",
                        "description": "Optional absolute destination folder inside allowed_folders (created automatically if it does not exist yet). Omit to save into the default Workspace folder (falls back to Browser Download Folder only if unset)."
                    },
                    "overwrite": {
                        "type": "boolean",
                        "default": true,
                        "description": "Whether to overwrite an existing file with the same name (default: true)."
                    }
                },
                "required": ["filename", "content"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_read_media",
            description: "Read and transfer a binary media file (image, video .mp4, audio .wav/.mp3, PDF, etc., up to 20 MB) from Flowpilot's Download Folder, Bulk Output Folder, or an Allowed Sandbox Folder directly over MCP. Images return as MCP image content; videos/audio/other binaries return as MCP embedded binary resources (base64 blob).",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path to the media file (e.g. from files_list or job_status)."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_save_media",
            description: "Save a binary or media file (image, audio, video, etc.) from base64 data (up to 25 MB) or an https:// URL (up to 200 MB, downloaded directly by the local PC) into Flowpilot's Workspace, Bulk Output, or Browser Download Folder. Automatically creates missing parent folders inside allowed_folders. For plain UTF-8 text files (.json, .srt, .txt, .md), prefer files_write. For direct one-step browser upload without saving permanently, prefer browser_upload.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "filename": {
                        "type": "string",
                        "description": "Target file name with extension (e.g. 'character_sheet.png', 'clip.mp4')."
                    },
                    "folder": {
                        "type": "string",
                        "description": "Optional absolute destination folder inside Download Folder, Bulk Output Folder, or allowed_folders (created automatically if it does not exist yet). Omit to save into the default Workspace folder."
                    },
                    "base64": {
                        "type": "string",
                        "description": "Base64-encoded file bytes or a data:<mime>;base64,... URL (max 25 MB; mutually exclusive with 'url')."
                    },
                    "url": {
                        "type": "string",
                        "description": "HTTPS URL to download the media directly on this PC (max 200 MB; mutually exclusive with 'base64')."
                    },
                    "overwrite": {
                        "type": "boolean",
                        "default": true,
                        "description": "Whether to overwrite an existing file with the same name (default: true)."
                    }
                },
                "required": ["filename"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_mkdir",
            description: "Create a folder (including any missing parent folders) inside a permitted Workspace, Bulk Output, Motion Output, or Browser Download root. Safe and idempotent if the folder already exists.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute folder path to create inside allowed_folders (e.g. 'D:\\Data\\FlowMCp\\ProjectA\\assets')."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_move",
            description: "Move or rename a file or folder inside permitted allowed_folders. If destination_path is an existing directory, the source item is moved inside it keeping its filename. Missing destination parent folders inside allowed_folders are created automatically.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "source_path": {
                        "type": "string",
                        "description": "Absolute path of the existing file or folder inside allowed_folders."
                    },
                    "destination_path": {
                        "type": "string",
                        "description": "Absolute target path inside allowed_folders (either a full target path for rename/move, or an existing destination directory to move the item into)."
                    },
                    "overwrite": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, replaces an existing file at destination_path (default: false; never overwrites a directory)."
                    }
                },
                "required": ["source_path", "destination_path"],
                "additionalProperties": false
            }),
            meta: None,
        },
        ToolDefinition {
            name: "files_delete",
            description: "Delete a file or folder inside permitted allowed_folders. By default the item is moved to the Windows Recycle Bin so it can be restored; set permanent=true to delete it irreversibly. Folders that are not empty require recursive=true. A configured allowed root folder itself can never be deleted.",
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the existing file or folder inside allowed_folders."
                    },
                    "recursive": {
                        "type": "boolean",
                        "default": false,
                        "description": "Required to delete a folder that still contains files or subfolders (default: false)."
                    },
                    "permanent": {
                        "type": "boolean",
                        "default": false,
                        "description": "When true, deletes permanently instead of moving to the Recycle Bin (default: false). Cannot be undone."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }),
            meta: None,
        },
    ]
}

#[derive(Deserialize)]
struct FilesDeleteArgs {
    path: String,
    #[serde(default)]
    recursive: bool,
    #[serde(default)]
    permanent: bool,
}

#[derive(Deserialize)]
struct FilesListArgs {
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    recursive: bool,
    #[serde(default = "default_list_limit")]
    limit: usize,
}

fn default_list_limit() -> usize {
    50
}

#[derive(Deserialize)]
struct FilesReadArgs {
    path: String,
    #[serde(default = "default_max_text_bytes")]
    max_bytes: usize,
}

fn default_max_text_bytes() -> usize {
    DEFAULT_TEXT_BYTES
}

#[derive(Deserialize)]
struct FilesReadMediaArgs {
    path: String,
}

#[derive(Deserialize)]
struct FilesWriteArgs {
    filename: String,
    content: String,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default = "default_true")]
    overwrite: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct FilesSaveMediaArgs {
    filename: String,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    base64: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default = "default_true")]
    overwrite: bool,
}

#[derive(Deserialize)]
struct FilesMkdirArgs {
    path: String,
}

#[derive(Deserialize)]
struct FilesMoveArgs {
    source_path: String,
    destination_path: String,
    #[serde(default)]
    overwrite: bool,
}

fn lower_extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

fn is_allowed_write_extension(ext: &str) -> bool {
    ALLOWED_TEXT_WRITE_EXTENSIONS.contains(&ext) || ALLOWED_MEDIA_WRITE_EXTENSIONS.contains(&ext)
}

fn validate_media_write_extension(filename: &str) -> Result<(), String> {
    let ext = lower_extension(Path::new(filename));
    if is_allowed_write_extension(&ext) {
        Ok(())
    } else {
        Err(format!(
            "Unsupported file extension for files_save_media: '{filename}'. Allowed: {}.",
            ALLOWED_MEDIA_WRITE_EXTENSIONS
                .iter()
                .chain(ALLOWED_TEXT_WRITE_EXTENSIONS)
                .map(|e| format!(".{e}"))
                .collect::<Vec<_>>()
                .join(", ")
        ))
    }
}

/// Rejects URL hosts that point at this machine or a private network, so a
/// remote MCP client cannot use the download tool to reach internal services.
fn is_public_https_url(url: &tauri::Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    match bare.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => {
            let o = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_documentation()
                || (o[0] == 100 && (64..128).contains(&o[1])))
        }
        Ok(std::net::IpAddr::V6(ip)) => {
            let seg0 = ip.segments()[0];
            !(ip.is_loopback()
                || ip.is_unspecified()
                || (seg0 & 0xfe00) == 0xfc00
                || (seg0 & 0xffc0) == 0xfe80
                || ip.to_ipv4_mapped().is_some())
        }
        Err(_) => {
            let d = bare.trim_end_matches('.').to_ascii_lowercase();
            !(d.is_empty()
                || d == "localhost"
                || d.ends_with(".localhost")
                || d.ends_with(".local")
                || d.ends_with(".internal"))
        }
    }
}

fn validate_text_write_extension(filename: &str) -> Result<String, String> {
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ALLOWED_TEXT_WRITE_EXTENSIONS.contains(&ext.as_str()) {
        Ok(ext)
    } else {
        Err(format!(
            "Unsupported text file extension for files_write: '{filename}'. Allowed extensions: {}.",
            ALLOWED_TEXT_WRITE_EXTENSIONS
                .iter()
                .map(|e| format!(".{e}"))
                .collect::<Vec<_>>()
                .join(", ")
        ))
    }
}

pub(crate) fn sanitize_upload_filename(raw: &str) -> String {
    let base = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("upload.png");
    let clean: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .take(120)
        .collect();
    let trimmed = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if trimmed.is_empty() {
        "upload.png".to_string()
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn decode_or_fetch_media_bytes(
    base64_input: Option<&str>,
    url_input: Option<&str>,
) -> Result<Vec<u8>, String> {
    let has_b64 = base64_input.is_some_and(|s| !s.trim().is_empty());
    let has_url = url_input.is_some_and(|s| !s.trim().is_empty());
    if has_b64 && has_url {
        return Err("Provide either 'base64' or 'url', not both.".into());
    }
    if !has_b64 && !has_url {
        return Err("Provide either 'base64' or 'url'.".into());
    }

    if let Some(raw) = base64_input.map(str::trim).filter(|s| !s.is_empty()) {
        let payload = if let Some(rest) = raw.strip_prefix("data:") {
            rest.split_once(',')
                .map(|(_, body)| body)
                .ok_or_else(|| "Invalid data URL format.".to_string())?
        } else {
            raw
        };
        let compact: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
        let bytes = STANDARD
            .decode(compact)
            .map_err(|e| format!("Invalid base64 payload: {e}"))?;
        if bytes.is_empty() {
            return Err("Media payload is empty.".into());
        }
        if bytes.len() > MAX_BASE64_UPLOAD_BYTES {
            return Err(format!(
                "Base64 media payload exceeds 25 MB limit ({:.2} MB). Use 'url' (up to 200 MB) for larger files.",
                bytes.len() as f64 / (1024.0 * 1024.0)
            ));
        }
        Ok(bytes)
    } else {
        let raw_url = url_input.unwrap_or("").trim();
        let parsed = tauri::Url::parse(raw_url)
            .map_err(|e| format!("Invalid media URL: {e}"))?;
        if parsed.scheme() != "https" {
            return Err("Media URL must use https://.".into());
        }
        if !is_public_https_url(&parsed) {
            return Err("Media URL must point to a public internet host.".into());
        }
        // Re-check every redirect hop: https only, public hosts only.
        let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_URL_REDIRECTS {
                attempt.error("too many redirects")
            } else if !is_public_https_url(attempt.url()) {
                attempt.error("redirect to a non-https or non-public host was blocked")
            } else {
                attempt.follow()
            }
        });
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(URL_DOWNLOAD_TIMEOUT_SECS))
            .redirect(redirect_policy)
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;
        let resp = client
            .get(parsed)
            .send()
            .map_err(|e| format!("Failed to fetch media URL: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Media URL returned HTTP {}.", resp.status().as_u16()));
        }
        if let Some(content_len) = resp.content_length() {
            if content_len > MAX_URL_DOWNLOAD_BYTES as u64 {
                return Err(format!(
                    "Media URL exceeds 200 MB limit ({:.2} MB).",
                    content_len as f64 / (1024.0 * 1024.0)
                ));
            }
        }
        // Stream with a hard cap so a missing or lying Content-Length cannot exhaust memory.
        let mut bytes = Vec::new();
        resp.take(MAX_URL_DOWNLOAD_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Failed to read media response: {e}"))?;
        if bytes.is_empty() {
            return Err("Media payload is empty.".into());
        }
        if bytes.len() > MAX_URL_DOWNLOAD_BYTES {
            return Err(format!(
                "Downloaded media from URL exceeds 200 MB limit ({:.2} MB).",
                bytes.len() as f64 / (1024.0 * 1024.0)
            ));
        }
        Ok(bytes)
    }
}

fn parse_args<T: for<'de> Deserialize<'de>>(args: Value) -> Result<T, String> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized).map_err(|err| format!("Invalid tool arguments: {err}"))
}

fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "txt" | "md" | "log" | "csv" | "srt" | "vtt" | "ass" | "xml" | "yaml" | "yml" => {
            "text/plain"
        }
        _ => "application/octet-stream",
    }
}

fn path_to_file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let clean = raw.trim_start_matches("//?/");
    if clean.starts_with('/') {
        format!("file://{clean}")
    } else {
        format!("file:///{clean}")
    }
}

fn collect_entries(
    dir: &Path,
    recursive: bool,
    depth: usize,
    out: &mut Vec<(u128, Value)>,
) -> Result<(), String> {
    if depth > 4 {
        return Ok(());
    }
    let read_dir = fs::read_dir(dir)
        .map_err(|err| format!("Cannot read folder {}: {err}", dir.display()))?;
    for entry in read_dir.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let is_dir = meta.is_dir();
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let item = json!({
            "name": name,
            "path": path.to_string_lossy(),
            "kind": if is_dir { "dir" } else { "file" },
            "size_bytes": if is_dir { 0 } else { meta.len() },
            "modified_ms": modified_ms as u64,
            "mime_type": if is_dir { Value::Null } else { json!(mime_for_path(&path)) }
        });
        out.push((modified_ms, item));
        if recursive && is_dir {
            let _ = collect_entries(&path, true, depth + 1, out);
        }
    }
    Ok(())
}

pub(crate) fn is_file_tool(name: &str) -> bool {
    matches!(
        name,
        "files_list"
            | "files_read"
            | "files_write"
            | "files_read_media"
            | "files_save_media"
            | "files_mkdir"
            | "files_move"
            | "files_delete"
    )
}

pub(crate) fn call_file_tool(
    ctx: &ToolContext,
    name: &str,
    args: Value,
) -> Option<ToolCallOutcome> {
    match name {
        "files_list" => Some(handle_files_list(ctx, args)),
        "files_read" => Some(handle_files_read(ctx, args)),
        "files_write" => Some(handle_files_write(ctx, args)),
        "files_read_media" => Some(handle_files_read_media(ctx, args)),
        "files_save_media" => Some(handle_files_save_media(ctx, args)),
        "files_mkdir" => Some(handle_files_mkdir(ctx, args)),
        "files_move" => Some(handle_files_move(ctx, args)),
        "files_delete" => Some(handle_files_delete(ctx, args)),
        _ => None,
    }
}

fn handle_files_list(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesListArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let target_raw: PathBuf = match parsed.folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(f) => PathBuf::from(f),
        None => match ctx.default_workspace_dir() {
            Some(ws) => ws,
            None => match allowed_roots.first() {
                Some(first) => PathBuf::from(first),
                None => {
                    return ToolCallOutcome::ToolError(
                        "No Workspace Folder, Output Folder, or Browser Download Folder is available.".into(),
                    )
                }
            },
        },
    };
    let target = match sandbox.check_path(&target_raw) {
        Ok(p) => p,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    if !target.is_dir() {
        return ToolCallOutcome::ToolError(format!(
            "Target path is not an existing directory: {}",
            target.display()
        ));
    }

    let mut collected = Vec::new();
    if let Err(e) = collect_entries(&target, parsed.recursive, 0, &mut collected) {
        return ToolCallOutcome::ToolError(e);
    }
    collected.sort_by(|a, b| b.0.cmp(&a.0));
    let limit = parsed.limit.clamp(1, 200);
    let entries: Vec<Value> = collected.into_iter().take(limit).map(|(_, v)| v).collect();

    ToolCallOutcome::Success(json!({
        "folder": target.to_string_lossy(),
        "workspace_folders": ctx.workspace_roots(),
        "bulk_output_dir": ctx.bulk_output_dir().map(|p| p.to_string_lossy().into_owned()),
        "motion_output_dir": ctx.motion_output_dir().map(|p| p.to_string_lossy().into_owned()),
        "download_folder": ctx.download_folder().map(|p| p.to_string_lossy().into_owned()),
        "allowed_folders": allowed_roots,
        "count": entries.len(),
        "entries": entries
    }))
}

fn handle_files_read(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesReadArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let target = match sandbox.check_path(Path::new(parsed.path.trim())) {
        Ok(p) => p,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let size_bytes = match fs::metadata(&target) {
        Ok(m) if m.is_file() => m.len(),
        _ => return ToolCallOutcome::ToolError(format!("File does not exist: {}", target.display())),
    };
    let max_bytes = parsed.max_bytes.clamp(1024, MAX_TEXT_BYTES);
    // Read at most max_bytes so large media/log files are never loaded whole.
    let mut bytes = Vec::with_capacity(max_bytes.min(size_bytes as usize));
    let read_result = fs::File::open(&target)
        .and_then(|f| f.take(max_bytes as u64).read_to_end(&mut bytes));
    if let Err(e) = read_result {
        return ToolCallOutcome::ToolError(format!("Cannot read file: {e}"));
    }
    let truncated = size_bytes > bytes.len() as u64;
    let content = String::from_utf8_lossy(&bytes).into_owned();

    ToolCallOutcome::Success(json!({
        "path": target.to_string_lossy(),
        "size_bytes": size_bytes,
        "truncated": truncated,
        "content": content
    }))
}

fn handle_files_read_media(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesReadMediaArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let target = match sandbox.check_path(Path::new(parsed.path.trim())) {
        Ok(p) => p,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let meta = match fs::metadata(&target) {
        Ok(m) if m.is_file() => m,
        _ => {
            return ToolCallOutcome::ToolError(format!(
                "Media file does not exist: {}",
                target.display()
            ))
        }
    };
    if meta.len() > MAX_MEDIA_BYTES {
        return ToolCallOutcome::ToolError(format!(
            "Media file is too large for MCP transfer ({:.2} MB > 20 MB limit).",
            meta.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    let bytes = match fs::read(&target) {
        Ok(b) => b,
        Err(e) => return ToolCallOutcome::ToolError(format!("Cannot read media file: {e}")),
    };
    let mime = mime_for_path(&target).to_string();
    let encoded = STANDARD.encode(&bytes);
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let info = json!({
        "name": file_name,
        "path": target.to_string_lossy(),
        "mime_type": mime,
        "size_bytes": bytes.len()
    });

    if mime.starts_with("image/") {
        ToolCallOutcome::SuccessWithImage {
            meta: info,
            mime_type: mime,
            base64_data: encoded,
        }
    } else {
        ToolCallOutcome::SuccessWithResource {
            meta: info,
            uri: path_to_file_uri(&target),
            mime_type: mime,
            base64_blob: encoded,
        }
    }
}

fn ensure_sandbox_dir(sandbox: &PathSandbox, raw: &Path) -> Result<PathBuf, String> {
    let safe = sandbox.check_path(raw)?;
    if safe.is_file() {
        return Err(format!(
            "Target folder path is an existing file: {}",
            safe.display()
        ));
    }
    if !safe.exists() {
        fs::create_dir_all(&safe)
            .map_err(|e| format!("Failed to create folder {}: {e}", safe.display()))?;
    }
    Ok(safe)
}

fn handle_files_save_media(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesSaveMediaArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let target_dir_raw = match parsed.folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(f) => PathBuf::from(f),
        None => match ctx.default_workspace_dir() {
            Some(ws) => ws,
            None => {
                return ToolCallOutcome::ToolError(
                    "No Workspace or Download Folder available. Specify 'folder' inside allowed_folders.".into(),
                )
            }
        },
    };
    let clean_name = sanitize_upload_filename(&parsed.filename);
    if let Err(e) = validate_media_write_extension(&clean_name) {
        return ToolCallOutcome::ToolError(e);
    }
    let target_dir = match ensure_sandbox_dir(&sandbox, &target_dir_raw) {
        Ok(d) => d,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let dest = target_dir.join(&clean_name);
    if !parsed.overwrite && dest.exists() {
        return ToolCallOutcome::ToolError(format!(
            "File already exists and overwrite is false: {}",
            dest.display()
        ));
    }
    let bytes = match decode_or_fetch_media_bytes(parsed.base64.as_deref(), parsed.url.as_deref()) {
        Ok(b) => b,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    if let Err(e) = crate::atomic_store::write(&dest, &bytes) {
        return ToolCallOutcome::ToolError(format!("Failed to save media file: {e}"));
    }
    ToolCallOutcome::Success(json!({
        "name": clean_name,
        "path": dest.to_string_lossy(),
        "size_bytes": bytes.len(),
        "mime_type": mime_for_path(&dest)
    }))
}

fn write_text_file_in_sandbox(
    sandbox: &PathSandbox,
    target_dir_raw: &Path,
    filename: &str,
    content: &str,
    overwrite: bool,
) -> Result<Value, String> {
    if filename.trim().is_empty() {
        return Err("Filename is required.".into());
    }
    if content.len() > MAX_WRITE_TEXT_BYTES {
        return Err(format!(
            "Text content exceeds 10 MB limit ({:.2} MB).",
            content.len() as f64 / (1024.0 * 1024.0)
        ));
    }
    let target_dir = ensure_sandbox_dir(sandbox, target_dir_raw)?;
    let clean_name = sanitize_upload_filename(filename);
    validate_text_write_extension(&clean_name)?;
    let dest = target_dir.join(&clean_name);
    if !overwrite && dest.exists() {
        return Err(format!(
            "File already exists and overwrite is false: {}",
            dest.display()
        ));
    }
    crate::atomic_store::write(&dest, content.as_bytes())
        .map_err(|e| format!("Failed to write text file: {e}"))?;
    Ok(json!({
        "name": clean_name,
        "path": dest.to_string_lossy(),
        "size_bytes": content.len(),
        "mime_type": mime_for_path(&dest)
    }))
}

fn handle_files_write(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesWriteArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    let target_dir_raw = match parsed.folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(f) => PathBuf::from(f),
        None => match ctx.default_workspace_dir() {
            Some(ws) => ws,
            None => {
                return ToolCallOutcome::ToolError(
                    "No Workspace or Download Folder available. Specify 'folder' inside allowed_folders.".into(),
                )
            }
        },
    };
    match write_text_file_in_sandbox(
        &sandbox,
        &target_dir_raw,
        &parsed.filename,
        &parsed.content,
        parsed.overwrite,
    ) {
        Ok(val) => ToolCallOutcome::Success(val),
        Err(e) => ToolCallOutcome::ToolError(e),
    }
}

fn mkdir_in_sandbox(sandbox: &PathSandbox, raw_path: &Path) -> Result<Value, String> {
    let safe = sandbox.check_path(raw_path)?;
    if safe.is_file() {
        return Err(format!(
            "Cannot create folder because a file already exists at: {}",
            safe.display()
        ));
    }
    let already_existed = safe.is_dir();
    if !already_existed {
        fs::create_dir_all(&safe)
            .map_err(|e| format!("Failed to create folder {}: {e}", safe.display()))?;
    }
    Ok(json!({
        "path": safe.to_string_lossy(),
        "created": !already_existed,
        "already_existed": already_existed
    }))
}

fn handle_files_mkdir(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesMkdirArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    match mkdir_in_sandbox(&sandbox, Path::new(parsed.path.trim())) {
        Ok(val) => ToolCallOutcome::Success(val),
        Err(e) => ToolCallOutcome::ToolError(e),
    }
}

fn move_in_sandbox(
    sandbox: &PathSandbox,
    source_raw: &Path,
    dest_raw: &Path,
    overwrite: bool,
) -> Result<Value, String> {
    let source = sandbox.check_path(source_raw)?;
    if !source.exists() {
        return Err(format!("Source path does not exist: {}", source.display()));
    }
    if sandbox.is_root(&source) {
        return Err(format!(
            "Cannot move or rename a configured allowed root folder: {}",
            source.display()
        ));
    }
    let is_dir = source.is_dir();
    let initial_dest = sandbox.check_path(dest_raw)?;

    // If destination_path is an existing directory (and not the source itself),
    // move the source item inside it keeping its original filename.
    let dest = if initial_dest.is_dir() && initial_dest != source {
        let name = source
            .file_name()
            .ok_or_else(|| format!("Source path has no file name: {}", source.display()))?;
        sandbox.check_path(&initial_dest.join(name))?
    } else {
        initial_dest
    };

    if !is_dir {
        let src_ext = lower_extension(&source);
        let dest_ext = lower_extension(&dest);
        if src_ext != dest_ext && !is_allowed_write_extension(&dest_ext) {
            return Err(format!(
                "files_move cannot change the extension to '.{dest_ext}'. Allowed target extensions: {}.",
                ALLOWED_TEXT_WRITE_EXTENSIONS
                    .iter()
                    .chain(ALLOWED_MEDIA_WRITE_EXTENSIONS)
                    .map(|e| format!(".{e}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
    }

    if is_dir && PathSandbox::is_proper_descendant(&source, &dest) {
        return Err(format!(
            "Cannot move folder '{}' into a subdirectory of itself ('{}').",
            source.display(),
            dest.display()
        ));
    }

    if source == dest {
        return Ok(json!({
            "source_path": source.to_string_lossy(),
            "destination_path": dest.to_string_lossy(),
            "kind": if is_dir { "dir" } else { "file" },
            "moved": false
        }));
    }

    if let Some(parent) = dest.parent() {
        ensure_sandbox_dir(sandbox, parent)?;
    }

    let is_case_only_rename = source
        .to_string_lossy()
        .eq_ignore_ascii_case(&dest.to_string_lossy());
    if dest.exists() && !is_case_only_rename {
        if dest.is_dir() {
            return Err(format!(
                "Destination already exists as a directory: {}",
                dest.display()
            ));
        }
        if !overwrite {
            return Err(format!(
                "Destination already exists and overwrite is false: {}",
                dest.display()
            ));
        }
    }

    // Files: replace the destination atomically (rename-over / MoveFileEx) instead of
    // deleting it first, so a failed move never loses the existing destination.
    let move_result = if is_dir {
        fs::rename(&source, &dest).map_err(|e| e.to_string())
    } else {
        replace_file(&source, &dest)
    };
    if let Err(move_err) = move_result {
        if !is_dir {
            // Last resort (e.g. cross-volume without MoveFileEx support): copy to a
            // temporary sibling, atomically swap it in, then remove the source.
            let tmp = dest.with_file_name(format!(
                ".{}.{}.moving",
                dest.file_name().and_then(|n| n.to_str()).unwrap_or("file"),
                uuid::Uuid::new_v4().simple()
            ));
            let copied = fs::copy(&source, &tmp)
                .map_err(|e| e.to_string())
                .and_then(|_| replace_file(&tmp, &dest));
            if let Err(copy_err) = copied {
                let _ = fs::remove_file(&tmp);
                return Err(format!(
                    "Failed to move {} to {} (move: {move_err}; copy fallback: {copy_err})",
                    source.display(),
                    dest.display()
                ));
            }
            fs::remove_file(&source).map_err(|rm_err| {
                format!(
                    "Copied to {} but failed to remove source {}: {rm_err}",
                    dest.display(),
                    source.display()
                )
            })?;
        } else {
            return Err(format!(
                "Failed to move folder {} to {}: {move_err}",
                source.display(),
                dest.display()
            ));
        }
    }

    Ok(json!({
        "source_path": source.to_string_lossy(),
        "destination_path": dest.to_string_lossy(),
        "kind": if is_dir { "dir" } else { "file" },
        "moved": true
    }))
}

/// Sends a file or folder to the Windows Recycle Bin without any UI.
#[cfg(windows)]
fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
            FO_DELETE, SHFILEOPSTRUCTW,
        },
    };
    // SHFileOperationW does not accept \\?\ verbatim paths; pFrom must be double-NUL terminated.
    let plain = path.to_string_lossy();
    let plain = plain.strip_prefix(r"\\?\").unwrap_or(&plain).to_string();
    let wide: Vec<u16> = std::ffi::OsStr::new(&plain)
        .encode_wide()
        .chain([0u16, 0u16])
        .collect();
    let flags = (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0) as u16;
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(wide.as_ptr()),
        fFlags: flags,
        ..Default::default()
    };
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 {
        return Err(format!("Recycle Bin operation failed (code {code:#x})."));
    }
    if op.fAnyOperationsAborted.as_bool() {
        return Err("Recycle Bin operation was aborted.".into());
    }
    if path.exists() {
        return Err("Item still exists after moving it to the Recycle Bin.".into());
    }
    Ok(())
}

fn delete_in_sandbox(
    sandbox: &PathSandbox,
    raw_path: &Path,
    recursive: bool,
    permanent: bool,
) -> Result<Value, String> {
    let target = sandbox.check_path(raw_path)?;
    let meta = fs::symlink_metadata(&target)
        .map_err(|_| format!("Path does not exist: {}", target.display()))?;
    if sandbox.is_root(&target) {
        return Err(format!(
            "Cannot delete a configured allowed root folder: {}",
            target.display()
        ));
    }
    let is_dir = meta.is_dir();
    if is_dir && !recursive {
        let has_children = fs::read_dir(&target)
            .map_err(|e| format!("Cannot read folder {}: {e}", target.display()))?
            .next()
            .is_some();
        if has_children {
            return Err(format!(
                "Folder is not empty: {}. Pass recursive=true to delete it with its contents.",
                target.display()
            ));
        }
    }

    let recycled = if permanent {
        let res = if is_dir {
            if recursive { fs::remove_dir_all(&target) } else { fs::remove_dir(&target) }
        } else {
            fs::remove_file(&target)
        };
        res.map_err(|e| format!("Failed to delete {}: {e}", target.display()))?;
        false
    } else {
        #[cfg(windows)]
        {
            move_to_recycle_bin(&target)
                .map_err(|e| format!("Failed to move {} to the Recycle Bin: {e}", target.display()))?;
            true
        }
        #[cfg(not(windows))]
        {
            return Err("Recycle Bin is only supported on Windows; pass permanent=true to delete.".into());
        }
    };

    Ok(json!({
        "path": target.to_string_lossy(),
        "kind": if is_dir { "dir" } else { "file" },
        "deleted": true,
        "recycled": recycled,
        "permanent": permanent
    }))
}

fn handle_files_delete(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesDeleteArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    match delete_in_sandbox(
        &sandbox,
        Path::new(parsed.path.trim()),
        parsed.recursive,
        parsed.permanent,
    ) {
        Ok(val) => ToolCallOutcome::Success(val),
        Err(e) => ToolCallOutcome::ToolError(e),
    }
}

/// Moves `source` onto `dest`, replacing an existing file atomically.
fn replace_file(source: &Path, dest: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::{
            core::HSTRING,
            Win32::Storage::FileSystem::{
                MoveFileExW, MOVEFILE_COPY_ALLOWED, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
            },
        };
        unsafe {
            MoveFileExW(
                &HSTRING::from(source.as_os_str()),
                &HSTRING::from(dest.as_os_str()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_COPY_ALLOWED | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    {
        fs::rename(source, dest).map_err(|e| e.to_string())
    }
}

fn handle_files_move(ctx: &ToolContext, args: Value) -> ToolCallOutcome {
    let parsed: FilesMoveArgs = match parse_args(args) {
        Ok(v) => v,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let allowed_roots = match ctx.allowed_roots() {
        Ok(r) => r,
        Err(e) => return ToolCallOutcome::ToolError(e),
    };
    let sandbox = PathSandbox::from_strings(&allowed_roots);
    match move_in_sandbox(
        &sandbox,
        Path::new(parsed.source_path.trim()),
        Path::new(parsed.destination_path.trim()),
        parsed.overwrite,
    ) {
        Ok(val) => ToolCallOutcome::Success(val),
        Err(e) => ToolCallOutcome::ToolError(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "flowpilot-file-tools-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validate_text_write_extension_accepts_text_and_rejects_binaries() {
        for ok in [
            "bulk-project.json",
            "ep1.srt",
            "notes.txt",
            "README.MD",
            "captions.vtt",
            "config.yaml",
        ] {
            assert!(validate_text_write_extension(ok).is_ok(), "should accept {ok}");
        }
        for bad in ["malware.exe", "script.bat", "run.ps1", "image.png", "noext"] {
            assert!(validate_text_write_extension(bad).is_err(), "should reject {bad}");
        }
    }

    #[test]
    fn write_text_file_in_sandbox_handles_create_overwrite_and_security() {
        let root = unique_temp_dir("write");
        let outside = unique_temp_dir("outside");
        let sandbox = PathSandbox::from_strings(&[root.to_string_lossy().into_owned()]);

        // Write valid JSON directly without base64
        let res = write_text_file_in_sandbox(
            &sandbox,
            &root,
            "bulk-project.json",
            r#"{"videos":[]}"#,
            true,
        )
        .unwrap();
        assert_eq!(res["name"], "bulk-project.json");
        assert_eq!(res["mime_type"], "application/json");
        assert_eq!(fs::read_to_string(root.join("bulk-project.json")).unwrap(), r#"{"videos":[]}"#);

        // Respect overwrite = false
        let err = write_text_file_in_sandbox(
            &sandbox,
            &root,
            "bulk-project.json",
            r#"{"videos":[1]}"#,
            false,
        )
        .unwrap_err();
        assert!(err.contains("overwrite is false"));

        // Sanitize path traversal in filename and write .srt
        let srt_res = write_text_file_in_sandbox(
            &sandbox,
            &root,
            "../../ep1.srt",
            "1\n00:00:00,000 --> 00:00:02,000\nHalo dunia\n",
            true,
        )
        .unwrap();
        assert_eq!(srt_res["name"], "ep1.srt");
        assert!(root.join("ep1.srt").is_file());

        // Reject disallowed extension
        let ext_err = write_text_file_in_sandbox(&sandbox, &root, "run.ps1", "echo hi", true)
            .unwrap_err();
        assert!(ext_err.contains("Unsupported text file extension"));

        // Reject directory outside sandbox
        let dir_err = write_text_file_in_sandbox(&sandbox, &outside, "notes.txt", "hi", true)
            .unwrap_err();
        assert!(!dir_err.is_empty());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn decode_or_fetch_media_bytes_splits_base64_and_url_limits() {
        assert_eq!(MAX_BASE64_UPLOAD_BYTES, 25 * 1024 * 1024);
        assert_eq!(MAX_URL_DOWNLOAD_BYTES, 200 * 1024 * 1024);

        // Valid base64 and data URL
        let b64 = STANDARD.encode(b"hello-media");
        assert_eq!(
            decode_or_fetch_media_bytes(Some(&b64), None).unwrap(),
            b"hello-media"
        );
        let data_url = format!("data:image/png;base64,{b64}");
        assert_eq!(
            decode_or_fetch_media_bytes(Some(&data_url), None).unwrap(),
            b"hello-media"
        );

        // Reject http:// URL
        let http_err =
            decode_or_fetch_media_bytes(None, Some("http://example.com/file.mp4")).unwrap_err();
        assert!(http_err.contains("https://"));

        // Reject both or neither
        assert!(decode_or_fetch_media_bytes(None, None).is_err());
        assert!(decode_or_fetch_media_bytes(Some(&b64), Some("https://example.com/a.png")).is_err());

        // Reject base64 larger than 25 MB
        let oversized = vec![0u8; MAX_BASE64_UPLOAD_BYTES + 1];
        let oversized_b64 = STANDARD.encode(&oversized);
        let size_err = decode_or_fetch_media_bytes(Some(&oversized_b64), None).unwrap_err();
        assert!(size_err.contains("25 MB"));
        assert!(size_err.contains("200 MB"));
    }

    #[test]
    fn media_write_extensions_reject_executables() {
        assert!(validate_media_write_extension("clip.mp4").is_ok());
        assert!(validate_media_write_extension("sheet.PNG").is_ok());
        assert!(validate_media_write_extension("notes.json").is_ok());
        for bad in ["setup.exe", "run.bat", "x.ps1", "link.lnk", "noext"] {
            assert!(validate_media_write_extension(bad).is_err(), "should reject {bad}");
        }
    }

    #[test]
    fn url_host_filter_blocks_private_and_loopback_targets() {
        let ok = |u: &str| is_public_https_url(&tauri::Url::parse(u).unwrap());
        assert!(ok("https://example.com/a.png"));
        assert!(!ok("http://example.com/a.png"));
        assert!(!ok("https://localhost/a.png"));
        assert!(!ok("https://127.0.0.1/a.png"));
        assert!(!ok("https://192.168.1.1/a.png"));
        assert!(!ok("https://10.0.0.5/a.png"));
        assert!(!ok("https://100.100.1.1/a.png"));
        assert!(!ok("https://[::1]/a.png"));
        assert!(!ok("https://[fd00::1]/a.png"));
    }

    #[test]
    fn move_cannot_rename_into_executable_extension_and_overwrite_keeps_data() {
        let root = unique_temp_dir("move-ext");
        let sandbox = PathSandbox::from_strings(&[root.to_string_lossy().into_owned()]);
        let src = root.join("run.txt");
        fs::write(&src, "echo hi").unwrap();
        assert!(move_in_sandbox(&sandbox, &src, &root.join("run.bat"), false).is_err());
        assert!(src.exists());

        // Unknown extension is fine when unchanged.
        let zip = root.join("a.zip");
        fs::write(&zip, "z").unwrap();
        assert!(move_in_sandbox(&sandbox, &zip, &root.join("b.zip"), false).is_ok());

        // Overwrite replaces atomically.
        let dest = root.join("dest.txt");
        fs::write(&dest, "old").unwrap();
        move_in_sandbox(&sandbox, &src, &dest, true).unwrap();
        assert_eq!(fs::read_to_string(&dest).unwrap(), "echo hi");
        assert!(!src.exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_in_sandbox_guards_roots_nonempty_dirs_and_escapes() {
        let root = unique_temp_dir("delete");
        let outside = unique_temp_dir("delete-outside");
        let sandbox = PathSandbox::from_strings(&[root.to_string_lossy().into_owned()]);

        // Root itself and paths outside the sandbox are refused.
        assert!(delete_in_sandbox(&sandbox, &root, true, true).is_err());
        fs::write(outside.join("keep.txt"), "x").unwrap();
        assert!(delete_in_sandbox(&sandbox, &outside.join("keep.txt"), false, true).is_err());
        assert!(outside.join("keep.txt").exists());

        // Missing path errors.
        assert!(delete_in_sandbox(&sandbox, &root.join("nope.txt"), false, true).is_err());

        // Non-empty folder needs recursive.
        let dir = root.join("proj");
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub").join("a.txt"), "a").unwrap();
        assert!(delete_in_sandbox(&sandbox, &dir, false, true).is_err());
        assert!(dir.exists());

        // Permanent file delete, then recursive folder delete.
        let file = root.join("old.json");
        fs::write(&file, "{}").unwrap();
        let res = delete_in_sandbox(&sandbox, &file, false, true).unwrap();
        assert_eq!(res["kind"], "file");
        assert!(!file.exists());
        delete_in_sandbox(&sandbox, &dir, true, true).unwrap();
        assert!(!dir.exists());

        // Empty folder deletes without recursive.
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        delete_in_sandbox(&sandbox, &empty, false, true).unwrap();
        assert!(!empty.exists());

        #[cfg(windows)]
        {
            // Default mode goes to the Recycle Bin.
            let recycled = root.join("recycle-me.txt");
            fs::write(&recycled, "bye").unwrap();
            let res = delete_in_sandbox(&sandbox, &recycled, false, false).unwrap();
            assert_eq!(res["recycled"], true);
            assert!(!recycled.exists());
        }

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn files_read_reads_only_up_to_max_bytes() {
        let root = unique_temp_dir("read-cap");
        let file = root.join("big.log");
        fs::write(&file, vec![b'a'; 5000]).unwrap();
        let ctx = ToolContext::Test {
            orchestrator: crate::orchestrator::OrchestratorState::new(),
            allowed_roots: vec![root.to_string_lossy().into_owned()],
            accounts: json!([]),
        };
        let out = handle_files_read(&ctx, json!({ "path": file.to_string_lossy(), "max_bytes": 1024 }));
        match out {
            ToolCallOutcome::Success(v) => {
                assert_eq!(v["size_bytes"], 5000);
                assert_eq!(v["truncated"], true);
                assert_eq!(v["content"].as_str().unwrap().len(), 1024);
            }
            other => panic!("unexpected {other:?}"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mkdir_and_auto_parent_write_work_inside_sandbox_and_reject_escapes() {
        let root = unique_temp_dir("mkdir");
        let outside = unique_temp_dir("mkdir-outside");
        let sandbox = PathSandbox::from_strings(&[root.to_string_lossy().into_owned()]);

        let nested = root.join("MintStyle_Pinterest").join("assets");
        let res = mkdir_in_sandbox(&sandbox, &nested).unwrap();
        assert_eq!(res["created"], true);
        assert_eq!(res["already_existed"], false);
        assert!(nested.is_dir());

        // Idempotent second call
        let res2 = mkdir_in_sandbox(&sandbox, &nested).unwrap();
        assert_eq!(res2["created"], false);
        assert_eq!(res2["already_existed"], true);

        // files_write auto-creates missing subfolder inside sandbox
        let auto_dir = root.join("AutoProject").join("scripts");
        let w = write_text_file_in_sandbox(&sandbox, &auto_dir, "plan.md", "# Plan", true).unwrap();
        assert_eq!(w["name"], "plan.md");
        assert!(auto_dir.join("plan.md").is_file());

        // Reject mkdir outside sandbox or via traversal
        assert!(mkdir_in_sandbox(&sandbox, &outside.join("escape")).is_err());
        assert!(mkdir_in_sandbox(&sandbox, &root.join("..").join("escape")).is_err());

        // Reject mkdir when path is an existing file
        assert!(mkdir_in_sandbox(&sandbox, &auto_dir.join("plan.md")).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn move_in_sandbox_supports_move_into_dir_rename_overwrite_and_security() {
        let root = unique_temp_dir("move");
        let outside = unique_temp_dir("move-outside");
        let sandbox = PathSandbox::from_strings(&[root.to_string_lossy().into_owned()]);

        let src_file = root.join("prod1.txt");
        fs::write(&src_file, "product 1").unwrap();
        let workspace = root.join("MintStyle_Pinterest");
        fs::create_dir_all(&workspace).unwrap();

        // Move file into existing directory (keeps filename)
        let moved = move_in_sandbox(&sandbox, &src_file, &workspace, false).unwrap();
        assert_eq!(moved["moved"], true);
        assert_eq!(moved["kind"], "file");
        assert!(!src_file.exists());
        assert_eq!(fs::read_to_string(workspace.join("prod1.txt")).unwrap(), "product 1");

        // Rename file in place + auto-create missing parent dir
        let renamed_dest = workspace.join("renamed").join("prod1_v2.txt");
        let renamed =
            move_in_sandbox(&sandbox, &workspace.join("prod1.txt"), &renamed_dest, false).unwrap();
        assert_eq!(renamed["moved"], true);
        assert!(renamed_dest.is_file());

        // Respect overwrite = false vs overwrite = true
        let other = root.join("other.txt");
        fs::write(&other, "new content").unwrap();
        let err = move_in_sandbox(&sandbox, &other, &renamed_dest, false).unwrap_err();
        assert!(err.contains("overwrite is false"));
        let replaced = move_in_sandbox(&sandbox, &other, &renamed_dest, true).unwrap();
        assert_eq!(replaced["moved"], true);
        assert_eq!(fs::read_to_string(&renamed_dest).unwrap(), "new content");

        // Reject moving root folder itself
        assert!(move_in_sandbox(&sandbox, &root, &root.join("moved-root"), false).is_err());
        // Reject moving a folder into a subdirectory of itself
        assert!(move_in_sandbox(&sandbox, &workspace, &workspace.join("child"), false).is_err());
        // Reject moving outside sandbox
        assert!(move_in_sandbox(&sandbox, &renamed_dest, &outside.join("leak.txt"), false).is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }
}
