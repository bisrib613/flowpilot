//! Product photos and generated media for the Affiliate menu.
//! - `affiliate_fetch_image`: downloads a product photo the shop page listed (images only, size-capped), because the
//!   app page cannot read shop CDNs across origins. Returned as a data URL for the brain and Google Flow.
//! - `affiliate_resolve_link`: reads where a Shopee short link leads from its redirect header, without opening the page.
//! - `affiliate_save_file`: writes a finished file (video, picture, caption, fact sheet) into the project's output
//!   folder, creating the folders; paths stay inside that folder.
use std::path::{Component, Path, PathBuf};

use base64::Engine;

const MAX_IMAGE_BYTES: usize = 15 * 1024 * 1024;
const MAX_SAVE_BYTES: usize = 512 * 1024 * 1024;

pub(crate) fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"GIF8") {
        Some("image/gif")
    } else {
        None
    }
}

fn fetch_image_blocking(url: &str) -> Result<String, String> {
    let parsed: reqwest::Url = url.parse().map_err(|_| "Alamat foto tidak valid".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Foto harus https".into());
    }
    let host = parsed.host_str().unwrap_or("");
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() {
        return Err("Alamat foto tidak diizinkan".into());
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;
    let res = client.get(parsed).send().map_err(|e| format!("Foto tidak bisa diunduh: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Foto tidak bisa diunduh ({})", res.status().as_u16()));
    }
    if res.content_length().is_some_and(|n| n as usize > MAX_IMAGE_BYTES) {
        return Err("Foto terlalu besar".into());
    }
    let bytes = res.bytes().map_err(|e| e.to_string())?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Foto terlalu besar".into());
    }
    let mime = image_mime(&bytes).ok_or("Bukan file gambar")?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

/// A picture Flow made (or a saved product photo) as a data URL, for the visual check and the brain.
#[tauri::command]
pub async fn affiliate_read_image(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("Gambar tidak ditemukan".to_string());
        }
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if meta.len() as usize > MAX_IMAGE_BYTES {
            return Err("Gambar terlalu besar".into());
        }
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        let mime = image_mime(&bytes).ok_or("Bukan file gambar")?;
        Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The kind of a voice-over file Flowpilot saved (AI Studio gives WAV; MP3 and Ogg are accepted too).
pub(crate) fn audio_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        Some("audio/wav")
    } else if bytes.starts_with(b"ID3") || (bytes.len() > 1 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0) {
        Some("audio/mpeg")
    } else if bytes.starts_with(b"OggS") {
        Some("audio/ogg")
    } else {
        None
    }
}

/// A voice-over file saved in the project folder (vo/scene-01.wav) as a data URL, for the render.
#[tauri::command]
pub async fn affiliate_read_audio(path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("File suara tidak ditemukan".to_string());
        }
        if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() as usize > MAX_IMAGE_BYTES * 4 {
            return Err("File suara terlalu besar".into());
        }
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        let mime = audio_mime(&bytes).ok_or("Bukan file suara")?;
        Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn affiliate_fetch_image(url: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || fetch_image_blocking(&url)).await.map_err(|e| e.to_string())?
}

/// Shopee's short-link hosts, the only ones `affiliate_resolve_link` asks.
pub(crate) fn is_short_link_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    matches!(host.as_str(), "s.shopee.co.id" | "s.shopee.com.my" | "shope.ee" | "shp.ee") || host.ends_with(".shp.ee")
}

fn resolve_link_blocking(url: &str) -> Result<String, String> {
    let mut at: reqwest::Url = url.parse().map_err(|_| "Link tidak valid".to_string())?;
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36")
        .build()
        .map_err(|e| e.to_string())?;
    // a short link may lead to another short link; the first other address is the answer and is never requested
    for _ in 0..4 {
        if at.scheme() != "https" || !at.host_str().is_some_and(is_short_link_host) {
            return Err("Bukan link pendek Shopee".into());
        }
        let res = client.get(at.clone()).send().map_err(|e| format!("jaringan: {e}"))?;
        let next = res
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| at.join(v).ok())
            .ok_or("Link pendek tidak memberi alamat tujuan")?;
        if !next.host_str().is_some_and(is_short_link_host) {
            return Ok(next.to_string());
        }
        at = next;
    }
    Err("Link pendek berputar-putar".into())
}

/// Where a Shopee short link leads (its `Location` header).
#[tauri::command]
pub async fn affiliate_resolve_link(url: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || resolve_link_blocking(&url)).await.map_err(|e| e.to_string())?
}

/// `relative` (e.g. "01-rak-sepatu/caption.txt") joined under `root`, refusing anything that climbs out.
pub(crate) fn safe_join(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if relative.is_empty() || rel.is_absolute() {
        return Err("Nama file tidak valid".into());
    }
    let mut out = root.to_path_buf();
    for part in rel.components() {
        match part {
            Component::Normal(p) => {
                let name = p.to_string_lossy();
                if name.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || c.is_control()) {
                    return Err("Nama file tidak valid".into());
                }
                out.push(p);
            }
            _ => return Err("Nama file tidak valid".into()),
        }
    }
    Ok(out)
}

/// Saves bytes (base64 or a data URL) or UTF-8 text under the output folder. Returns the full path.
#[tauri::command]
pub async fn affiliate_save_file(root: String, relative: String, base64: Option<String>, text: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let root = PathBuf::from(root.trim());
        if !root.is_absolute() {
            return Err("Folder hasil harus berupa path lengkap".to_string());
        }
        let target = safe_join(&root, &relative)?;
        let bytes = match (base64, text) {
            (Some(b), _) => {
                let data = b.split_once(";base64,").map(|(_, d)| d.to_string()).unwrap_or(b);
                base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).map_err(|_| "Data file rusak".to_string())?
            }
            (None, Some(t)) => t.into_bytes(),
            (None, None) => return Err("Isi file kosong".into()),
        };
        if bytes.len() > MAX_SAVE_BYTES {
            return Err("File terlalu besar".into());
        }
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
        crate::facebook_pages::allow_generated_media(&target);
        Ok(target.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Pengaturan → Penyimpanan: the Windows folder picker (like Settings → Download). Returns the chosen folder, or None
/// when the dialog was cancelled. The folder must exist and be writable; nothing is stored here (the settings save it).
#[tauri::command]
pub async fn affiliate_choose_folder(current: Option<String>) -> Result<Option<String>, String> {
    let picked = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Folder hasil Affiliate");
        if let Some(dir) = current.map(PathBuf::from).filter(|d| d.is_dir()) {
            dialog = dialog.set_directory(dir);
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked else { return Ok(None) };
    if !path.is_absolute() || !path.is_dir() {
        return Err("Pilih folder yang ada.".into());
    }
    let probe = path.join(format!(".flowpilot-write-check-{}", uuid::Uuid::new_v4()));
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|e| format!("Folder ini tidak bisa ditulisi: {e}"))?;
    let _ = std::fs::remove_file(&probe);
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// The one clip of a video becomes the video: moved out of the product's `recipe` folder (or, in a project of an older
/// Flowpilot, from beside it) into the product folder, not kept twice. Only that move is possible. Doing it again (the clip already is the video) changes nothing.
pub(crate) fn move_out_of_recipe(from: &Path, to: &Path) -> Result<(), String> {
    if from == to && to.is_file() {
        return Ok(());
    }
    let here = from.parent();
    let home = here.filter(|d| d.file_name().is_some_and(|n| n == "recipe")).and_then(Path::parent);
    let inside = to.parent().is_some_and(|dir| here == Some(dir) || home == Some(dir));
    if !from.is_absolute() || !from.is_file() || !inside || to.extension() != from.extension() {
        return Err("Klip tidak bisa dipindah ke folder produk".into());
    }
    std::fs::rename(from, to).map_err(|e| format!("Video tidak bisa disimpan: {e}"))
}

#[tauri::command]
pub async fn affiliate_move_file(from: String, to: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let to = PathBuf::from(to);
        move_out_of_recipe(Path::new(&from), &to)?;
        crate::facebook_pages::allow_generated_media(&to);
        Ok(to.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes the render's working folders (`render`, `render-…`) in a product's `recipe` folder, nothing else.
pub(crate) fn drop_render(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() || dir.file_name().is_none_or(|n| n != "recipe") {
        return Err("Folder render tidak valid".into());
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return Ok(()) };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().is_ok_and(|t| t.is_dir()) && (name == "render" || name.starts_with("render-")) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn affiliate_drop_render(dir: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || drop_render(Path::new(&dir))).await.map_err(|e| e.to_string())?
}

/// The character sheet: the user's own picture. Only its path is kept, nothing is copied.
#[tauri::command]
pub async fn affiliate_choose_image() -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("Character sheet")
        .add_filter("Gambar", &["jpg", "jpeg", "png", "webp"])
        .pick_file()
        .await;
    let Some(file) = picked else { return Ok(None) };
    let path = file.path().to_path_buf();
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Gambar terlalu besar (maksimal 15 MB).".into());
    }
    image_mime(&bytes).ok_or("Bukan file gambar")?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clip_leaves_recipe_and_only_render_folders_are_dropped() {
        let home = std::env::temp_dir().join(format!("fp-recipe-{}", uuid::Uuid::new_v4().simple()));
        let recipe = home.join("recipe");
        for d in ["render", "render-video", "vo"] {
            std::fs::create_dir_all(recipe.join(d)).unwrap();
        }
        std::fs::write(recipe.join("part-1.mp4"), b"x").unwrap();
        let video = home.join("video.mp4");
        assert!(move_out_of_recipe(&recipe.join("part-1.mp4"), &home.join("vo").join("video.mp4")).is_err());
        move_out_of_recipe(&recipe.join("part-1.mp4"), &video).unwrap();
        move_out_of_recipe(&video, &video).unwrap();
        // an older project keeps its clip beside the video
        std::fs::rename(&video, home.join("part-1.mp4")).unwrap();
        move_out_of_recipe(&home.join("part-1.mp4"), &video).unwrap();
        assert!(video.is_file() && !recipe.join("part-1.mp4").exists());
        assert!(drop_render(&home).is_err());
        drop_render(&recipe).unwrap();
        assert!(!recipe.join("render").exists() && !recipe.join("render-video").exists() && recipe.join("vo").is_dir());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn only_real_images_pass() {
        assert_eq!(image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(image_mime(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_mime(b"<html>"), None);
    }

    #[test]
    fn only_shopee_short_links_are_resolved() {
        for ok in ["s.shopee.co.id", "S.Shopee.com.my", "shope.ee", "id.shp.ee"] {
            assert!(is_short_link_host(ok), "{ok}");
        }
        for bad in ["shopee.co.id", "affiliate.shopee.co.id", "s.shopee.co.id.evil.com", "evilshp.ee", "localhost"] {
            assert!(!is_short_link_host(bad), "{bad}");
        }
        assert!(resolve_link_blocking("https://example.com/x").is_err());
        assert!(resolve_link_blocking("http://s.shopee.co.id/x").is_err());
    }

    #[test]
    fn only_real_audio_passes() {
        assert_eq!(audio_mime(b"RIFF\0\0\0\0WAVEfmt "), Some("audio/wav"));
        assert_eq!(audio_mime(b"ID3\x04rest"), Some("audio/mpeg"));
        assert_eq!(audio_mime(b"<html>"), None);
    }

    #[test]
    fn saved_files_stay_in_the_output_folder() {
        let root = Path::new("C:\\out");
        assert_eq!(safe_join(root, "01-rak/caption.txt").unwrap(), root.join("01-rak").join("caption.txt"));
        for bad in ["", "../x.txt", "a/../../x", "C:\\x.txt", "a/b:c.txt", "a/<b>.txt"] {
            assert!(safe_join(root, bad).is_err(), "{bad}");
        }
    }
}
