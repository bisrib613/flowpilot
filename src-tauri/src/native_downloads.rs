//! Native downloads retain the WebView's authentication and support arbitrary file types.
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager, Runtime, Webview};
use tauri::webview::DownloadEvent;

fn is_windows_reserved_stem(stem: &str) -> bool {
    let upper = stem.trim().to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    )
}

fn sanitize_filename(suggested: &Path) -> String {
    let raw = suggested
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("download");
    let clean: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(160)
        .collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if clean.is_empty() {
        return "download".to_string();
    }
    let path = Path::new(clean);
    let stem = path.file_stem().and_then(|v| v.to_str()).unwrap_or("download");
    let safe_stem = if is_windows_reserved_stem(stem) {
        format!("{stem}_file")
    } else {
        stem.to_string()
    };
    match path.extension().and_then(|v| v.to_str()).filter(|v| !v.is_empty()) {
        Some(extension) => format!("{safe_stem}.{extension}"),
        None => safe_stem,
    }
}

fn unique_destination(folder: &Path, suggested: &Path) -> PathBuf {
    let base_name = sanitize_filename(suggested);
    let candidate = folder.join(&base_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(&base_name);
    let stem = path.file_stem().and_then(|v| v.to_str()).unwrap_or("download");
    let ext = path.extension().and_then(|v| v.to_str()).filter(|v| !v.is_empty());
    for n in 1..=9999u32 {
        let next_name = match ext {
            Some(extension) => format!("{stem} ({n}).{extension}"),
            None => format!("{stem} ({n})"),
        };
        let next = folder.join(&next_name);
        if !next.exists() {
            return next;
        }
    }
    let fallback = uuid::Uuid::new_v4();
    match ext {
        Some(extension) => folder.join(format!("{stem}-{fallback}.{extension}")),
        None => folder.join(format!("{stem}-{fallback}")),
    }
}

fn destination<R: Runtime>(webview: &Webview<R>, suggested: &Path) -> Result<PathBuf, String> {
    let folder = crate::download_settings::folder(webview.app_handle())?;
    Ok(unique_destination(&folder, suggested))
}

fn notify<R: Runtime>(webview: &Webview<R>, message: String) {
    let _ = webview.app_handle().emit_to("main", "flowpilot-download", message);
}

pub fn handle<R: Runtime>(webview: Webview<R>, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination: target, .. } => {
            // Do not log signed URLs or query tokens: file type is enough
            // to distinguish an event reaching Tauri from a blocked click.
            eprintln!("[flowpilot-download] requested extension={}",
                target.extension().and_then(|ext| ext.to_str()).unwrap_or("unknown"));
            match destination(&webview, target) {
                Ok(path) => {
                    notify(&webview, format!("Downloading to {}", path.display()));
                    if let Ok(mut active) = ACTIVE.lock() { *active.entry(webview.label().to_string()).or_default() += 1; }
                    *target = path;
                    true
                }
                Err(error) => {
                    eprintln!("[flowpilot-download] destination rejected: {error}");
                    notify(&webview, format!("Download could not start: {error}"));
                    false
                }
            }
        }
        DownloadEvent::Finished { path, success, .. } => {
            if let Ok(mut active) = ACTIVE.lock() {
                if let Some(count) = active.get_mut(webview.label()) { *count = count.saturating_sub(1); }
            }
            eprintln!("[flowpilot-download] finished success={success}");
            let location = path.map(|p| p.display().to_string()).unwrap_or_else(|| "the configured download folder".into());
            notify(&webview, if success { format!("Downloaded: {location}") } else { format!("Download failed or was cancelled: {location}") });
            true
        }
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_image_document_and_video_extensions() {
        for name in ["storyboard.png", "document.pdf", "clip.mp4", "archive.zip"] {
            let result = sanitize_filename(Path::new(name));
            assert_eq!(result, name);
        }
    }
    #[test]
    fn filenames_are_single_safe_components() {
        for name in ["../image.png", "bad:name?.png", "..", "CON", ""] {
            let result = sanitize_filename(Path::new(name));
            assert!(!result.is_empty());
            assert!(!result.contains(['/', '\\', ':', '?']));
            assert_ne!(result.to_ascii_uppercase(), "CON");
        }
    }
    #[test]
    fn unique_destination_keeps_default_name_and_adds_counter_only_on_collision() {
        let dir = std::env::temp_dir().join(format!("flowpilot-dl-name-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = unique_destination(&dir, Path::new("video.mp4"));
        assert_eq!(first.file_name().unwrap().to_str().unwrap(), "video.mp4");
        std::fs::write(&first, b"1").unwrap();
        let second = unique_destination(&dir, Path::new("video.mp4"));
        assert_eq!(second.file_name().unwrap().to_str().unwrap(), "video (1).mp4");
        std::fs::write(&second, b"2").unwrap();
        let third = unique_destination(&dir, Path::new("video.mp4"));
        assert_eq!(third.file_name().unwrap().to_str().unwrap(), "video (2).mp4");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

static ACTIVE: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, usize>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));
pub(crate) fn is_downloading(label: &str) -> bool {
    ACTIVE.lock().map(|m| m.get(label).copied().unwrap_or(0) > 0).unwrap_or(true)
}
pub(crate) fn clear_active(label: &str) {
    if let Ok(mut active) = ACTIVE.lock() {
        active.remove(label);
    }
}
