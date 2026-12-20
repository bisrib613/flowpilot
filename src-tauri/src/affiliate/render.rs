//! Step ② Jadi, last stage: the product's clips joined into one video with Flowpilot's own ffmpeg
//! (ffmpeg.rs, the binary Flowpilot installs), reusing the Flow Generation merge (bulk_runtime::merge_clips_ffmpeg).
use std::path::PathBuf;

/// Joins `clips` (in order) into `output`. One clip is copied as it is.
#[tauri::command]
pub async fn affiliate_concat(app: tauri::AppHandle, clips: Vec<String>, output: String) -> Result<String, String> {
    let clips: Vec<PathBuf> = clips.into_iter().map(PathBuf::from).collect();
    let output = PathBuf::from(output);
    if clips.is_empty() {
        return Err("Tidak ada klip untuk digabung".into());
    }
    if !output.is_absolute() || clips.iter().any(|c| !c.is_absolute() || !c.is_file()) {
        return Err("Path klip atau video akhir tidak valid".into());
    }
    tokio::task::spawn_blocking(move || join(&app, &clips, &output)).await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn join(app: &tauri::AppHandle, clips: &[PathBuf], output: &PathBuf) -> Result<String, String> {
    if let Some(dir) = output.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    if clips.len() == 1 {
        std::fs::copy(&clips[0], output).map_err(|e| e.to_string())?;
        crate::facebook_pages::allow_generated_media(output);
        return Ok(output.to_string_lossy().into_owned());
    }
    let (ffmpeg, _) = crate::ffmpeg::resolve(app).ok_or("FFmpeg belum terpasang. Pasang lewat Flow Generation → FFmpeg.")?;
    let work = output.with_extension("parts");
    let result = crate::automation::bulk_runtime::merge_clips_ffmpeg(&ffmpeg, &work, clips, output).map_err(|e| format!("{e:?}"));
    let _ = std::fs::remove_dir_all(&work);
    result?;
    crate::facebook_pages::allow_generated_media(output);
    Ok(output.to_string_lossy().into_owned())
}

#[cfg(not(windows))]
fn join(_app: &tauri::AppHandle, _clips: &[PathBuf], _output: &PathBuf) -> Result<String, String> {
    Err("Render hanya tersedia di Windows".into())
}
