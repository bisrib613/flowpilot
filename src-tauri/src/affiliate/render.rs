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

/// "Duration: 00:00:08.04," in ffmpeg's banner → 8.04
pub(crate) fn parse_duration(stderr: &str) -> Option<f64> {
    let at = stderr.find("Duration: ")? + "Duration: ".len();
    let raw = stderr.get(at..at + 11)?;
    let mut parts = raw.split(':');
    let h: f64 = parts.next()?.trim().parse().ok()?;
    let m: f64 = parts.next()?.trim().parse().ok()?;
    let s: f64 = parts.next()?.trim().trim_end_matches(',').parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Checks the arguments of one ffmpeg run of the render (render/merge.ts): an absolute path may only name an
/// existing input file (after -i), every output is relative to the work folder, no option reads a script file.
pub(crate) fn check_args(args: &[String]) -> Result<(), String> {
    let mut prev = "";
    for a in args {
        if matches!(a.as_str(), "-filter_script" | "-filter_complex_script" | "-dump_attachment" | "-attach") {
            return Err(format!("Argumen ffmpeg tidak diizinkan: {a}"));
        }
        let looks_absolute = a.len() > 2 && (a.as_bytes()[1] == b':' || a.starts_with("\\\\") || a.starts_with('/'));
        if looks_absolute && !(prev == "-i" && std::path::Path::new(a).is_file()) {
            return Err(format!("Path absolut hanya boleh untuk file input: {a}"));
        }
        if a.contains("..") && !a.contains('=') && !a.contains(':') {
            return Err(format!("Path tidak valid: {a}"));
        }
        prev = a.as_str();
    }
    Ok(())
}

#[tauri::command]
pub async fn affiliate_media_duration(app: tauri::AppHandle, path: String) -> Result<f64, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() || !path.is_file() {
        return Err("File video tidak ditemukan".into());
    }
    tokio::task::spawn_blocking(move || duration_of(&app, &path)).await.map_err(|e| e.to_string())?
}

/// Runs ffmpeg in `work_dir` (the project's render folder) with the render's arguments.
#[tauri::command]
pub async fn affiliate_ffmpeg(app: tauri::AppHandle, work_dir: String, args: Vec<String>) -> Result<(), String> {
    let dir = PathBuf::from(&work_dir);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("Folder kerja render tidak valid".into());
    }
    check_args(&args)?;
    tokio::task::spawn_blocking(move || run(&app, &dir, &args)).await.map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn ffmpeg_command(app: &tauri::AppHandle) -> Result<std::process::Command, String> {
    use std::os::windows::process::CommandExt;
    let (ffmpeg, _) = crate::ffmpeg::resolve(app).ok_or("FFmpeg belum terpasang. Pasang lewat Flow Generation → FFmpeg.")?;
    let mut cmd = std::process::Command::new(ffmpeg);
    cmd.creation_flags(0x0800_0000); // no console window
    Ok(cmd)
}

#[cfg(windows)]
fn duration_of(app: &tauri::AppHandle, path: &std::path::Path) -> Result<f64, String> {
    let out = ffmpeg_command(app)?.arg("-hide_banner").arg("-i").arg(path).output().map_err(|e| e.to_string())?;
    parse_duration(&String::from_utf8_lossy(&out.stderr)).ok_or_else(|| "Durasi video tidak terbaca".to_string())
}

#[cfg(windows)]
fn run(app: &tauri::AppHandle, dir: &std::path::Path, args: &[String]) -> Result<(), String> {
    let out = ffmpeg_command(app)?.current_dir(dir).arg("-hide_banner").arg("-loglevel").arg("error").args(args).output().map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(());
    }
    let log = String::from_utf8_lossy(&out.stderr);
    let tail: String = log.chars().rev().take(400).collect::<String>().chars().rev().collect();
    Err(format!("ffmpeg gagal: {}", tail.trim()))
}

#[cfg(not(windows))]
fn duration_of(_app: &tauri::AppHandle, _path: &std::path::Path) -> Result<f64, String> {
    Err("Render hanya tersedia di Windows".into())
}

#[cfg(not(windows))]
fn run(_app: &tauri::AppHandle, _dir: &std::path::Path, _args: &[String]) -> Result<(), String> {
    Err("Render hanya tersedia di Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_duration_from_the_banner() {
        assert_eq!(parse_duration("  Duration: 00:00:08.04, start: 0.000000"), Some(8.04));
        assert_eq!(parse_duration("  Duration: 00:01:02.50, start"), Some(62.5));
        assert_eq!(parse_duration("no duration"), None);
    }

    #[test]
    fn render_arguments_stay_in_the_work_folder() {
        let ok: Vec<String> = ["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-y", "final.mp4"].iter().map(|s| s.to_string()).collect();
        assert!(check_args(&ok).is_ok());
        let bad_out: Vec<String> = ["-i", "x.mp4", "-y", "C:\\Windows\\evil.mp4"].iter().map(|s| s.to_string()).collect();
        assert!(check_args(&bad_out).is_err());
        let bad_script: Vec<String> = ["-filter_complex_script", "f.txt"].iter().map(|s| s.to_string()).collect();
        assert!(check_args(&bad_script).is_err());
        let climb: Vec<String> = ["-y", "..\\x.mp4"].iter().map(|s| s.to_string()).collect();
        assert!(check_args(&climb).is_err());
    }
}
