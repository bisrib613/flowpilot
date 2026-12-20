//! Nexabot API generator (Affiauto nexabot.js, API-key mode): storyboard pictures with Nano Banana Pro 2.1 and clips
//! with Omni Flash 1.2, without Google Flow. The user's own key (nxb_…) stays in Windows Credential Manager
//! (keys.rs, kind "nexabot") and is sent only to nexabot.id. Results are written straight into the project folder.
use std::{
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

use base64::Engine;
use serde_json::{json, Value};

const BASE: &str = "https://nexabot.id";
const JOB_MAX: Duration = Duration::from_secs(15 * 60);
const QUEUE_MAX: Duration = Duration::from_secs(30 * 60);
const SUBMIT_MAX: Duration = Duration::from_secs(10 * 60);
const MAX_REF_BYTES: u64 = 15 * 1024 * 1024;
const MAX_RESULT_BYTES: usize = 512 * 1024 * 1024;

struct NxError {
    status: u16,
    message: String,
    retry_after: u64,
    refunded: bool,
}

/// What an HTTP status means for the user (Affiauto explain()).
pub(crate) fn explain(status: u16, body: &Value) -> String {
    let said = body.get("error").or_else(|| body.get("message")).and_then(Value::as_str).unwrap_or("");
    let with = |s: &str| if said.is_empty() { s.to_string() } else { format!("{s}: {said}") };
    match status {
        400 => format!("{}.", with("Permintaan ditolak Nexabot")),
        401 => "API key Nexabot tidak valid. Salin ulang key dari nexabot.id/developers ke Affiliate → Pengaturan → Generator.".into(),
        402 => "Kredit API Nexabot tidak cukup. Top up di nexabot.id/credits (paket Unlimited dari website tidak berlaku untuk API).".into(),
        403 => format!("{}.", with("Key ini tidak punya akses ke model yang dipilih")),
        404 => "Job tidak ditemukan di Nexabot.".into(),
        409 => "Hasil belum siap diunduh.".into(),
        410 => "Hasil sudah dihapus Nexabot (file disimpan 30 menit setelah jadi). Buat ulang.".into(),
        429 => "Terlalu banyak permintaan ke Nexabot, menunggu sebentar.".into(),
        502 => format!("Generator Nexabot gagal{}.", if body.get("refunded").and_then(Value::as_bool) == Some(true) { " (kredit dikembalikan)" } else { "" }),
        503 => "Nexabot sedang sibuk atau perawatan. Coba lagi beberapa menit lagi.".into(),
        _ => with(&format!("Nexabot menjawab HTTP {status}")),
    }
}

fn key() -> Result<String, String> {
    super::keys::read_key("nexabot")?
        .and_then(|k| k.split(&['\n', ','][..]).map(str::trim).find(|t| !t.is_empty()).map(str::to_owned))
        .ok_or_else(|| "API key Nexabot belum diisi (Affiliate → Pengaturan → Generator).".into())
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| "HTTPS client tidak bisa dimulai".into())
}

fn api(c: &reqwest::blocking::Client, key: &str, path: &str, body: Option<&Value>) -> Result<Value, NxError> {
    let url = format!("{BASE}{path}");
    let req = match body {
        Some(b) => c.post(&url).header("Content-Type", "application/json").body(b.to_string()),
        None => c.get(&url),
    }
    .header("x-api-key", key)
    .header("Accept", "application/json");
    let res = req.send().map_err(|e| NxError { status: 0, message: format!("nexabot.id tidak bisa dihubungi ({}). Cek internet.", e.without_url()), retry_after: 0, refunded: false })?;
    let status = res.status().as_u16();
    let retry_after = res.headers().get("Retry-After").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0);
    let body: Value = serde_json::from_str(&res.text().unwrap_or_default()).unwrap_or(Value::Null);
    if !(200..300).contains(&status) || body.get("ok").and_then(Value::as_bool) == Some(false) {
        let refunded = body.get("refunded").and_then(Value::as_bool) == Some(true) || body.get("charged").and_then(Value::as_bool) == Some(false);
        return Err(NxError { status, message: explain(status, &body), retry_after, refunded });
    }
    Ok(body)
}

/// Sends again only what was not charged: 429 (up to 10 minutes) and a 502/503 that says refunded (3 times).
fn submit(c: &reqwest::blocking::Client, key: &str, path: &str, body: &Value) -> Result<Value, String> {
    let t0 = Instant::now();
    for i in 0u64.. {
        match api(c, key, path, Some(body)) {
            Ok(v) => return Ok(v),
            Err(e) => {
                let retry = if e.status == 429 { t0.elapsed() < SUBMIT_MAX } else { (e.status == 502 || e.status == 503) && e.refunded && i < 3 };
                if !retry {
                    return Err(e.message);
                }
                let wait = if e.retry_after > 0 { e.retry_after * 1000 } else if e.status == 429 { (10_000 * (i + 1)).min(60_000) } else { 8_000 };
                sleep(Duration::from_millis(wait + 1500));
            }
        }
    }
    unreachable!()
}

fn data_url(path: &Path) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|_| format!("File acuan tidak ada: {}", path.display()))?.len();
    if size == 0 || size > MAX_REF_BYTES {
        return Err(format!("File acuan terlalu besar atau kosong: {}", path.display()));
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mime = super::media::image_mime(&bytes).ok_or_else(|| format!("Bukan gambar: {}", path.display()))?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

/// A result address: nexabot.id (with the key) or another https host (a storage link), never a local address.
fn download(c: &reqwest::blocking::Client, key: &str, raw: &str) -> Result<Vec<u8>, NxError> {
    let url = if raw.starts_with("http://") || raw.starts_with("https://") { raw.to_string() } else { format!("{BASE}/{}", raw.trim_start_matches('/')) };
    let parsed: reqwest::Url = url.parse().map_err(|_| NxError { status: 0, message: "Alamat hasil Nexabot tidak valid".into(), retry_after: 0, refunded: false })?;
    let host = parsed.host_str().unwrap_or("").to_string();
    if parsed.scheme() != "https" || host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() {
        return Err(NxError { status: 0, message: "Alamat hasil Nexabot tidak diizinkan".into(), retry_after: 0, refunded: false });
    }
    let own = host == "nexabot.id" || host.ends_with(".nexabot.id");
    let mut req = c.get(parsed);
    if own {
        req = req.header("x-api-key", key);
    }
    let res = req.send().map_err(|e| NxError { status: 0, message: format!("Hasil Nexabot tidak bisa diunduh ({})", e.without_url()), retry_after: 0, refunded: false })?;
    let status = res.status().as_u16();
    if !(200..300).contains(&status) {
        let body: Value = serde_json::from_str(&res.text().unwrap_or_default()).unwrap_or(Value::Null);
        return Err(NxError { status, message: explain(status, &body), retry_after: 0, refunded: false });
    }
    let bytes = res.bytes().map_err(|e| NxError { status: 0, message: e.without_url().to_string(), retry_after: 0, refunded: false })?;
    if bytes.is_empty() || bytes.len() > MAX_RESULT_BYTES {
        return Err(NxError { status: 0, message: "Nexabot mengirim file kosong atau terlalu besar".into(), retry_after: 0, refunded: false });
    }
    Ok(bytes.to_vec())
}

fn save(output: &Path, bytes: &[u8]) -> Result<String, String> {
    if let Some(dir) = output.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(output, bytes).map_err(|e| e.to_string())?;
    crate::facebook_pages::allow_generated_media(output);
    Ok(output.to_string_lossy().into_owned())
}

struct Job {
    kind: String,
    prompt: String,
    refs: Vec<PathBuf>,
    start_frame: Option<PathBuf>,
    aspect: String,
    clip: u32,
    resolution: u32,
    output: PathBuf,
}

fn make_image(c: &reqwest::blocking::Client, key: &str, job: &Job) -> Result<String, String> {
    let images: Vec<String> = job.refs.iter().take(10).map(|p| data_url(p)).collect::<Result<_, _>>()?;
    let res = submit(c, key, "/api/v1/image", &json!({ "prompt": job.prompt, "images": images, "aspect": job.aspect }))?;
    let url = res.pointer("/image/url").and_then(Value::as_str).ok_or("Nexabot tidak mengirim gambar")?;
    let bytes = download(c, key, url).map_err(|e| e.message)?;
    save(&job.output, &bytes)
}

fn make_video(c: &reqwest::blocking::Client, key: &str, job: &Job) -> Result<String, String> {
    let start = job.start_frame.as_deref().map(data_url).transpose()?;
    let refs: Vec<String> = job.refs.iter().take(5).map(|p| data_url(p)).collect::<Result<_, _>>()?;
    let mode = if start.is_some() { "sfv" } else if !refs.is_empty() { "i2v" } else { "t2v" };
    let mut body = json!({ "model": "omni_flash", "mode": mode, "prompt": job.prompt, "ratio": 2, "resolution": job.resolution, "duration": job.clip });
    if let Some(s) = start {
        body["media"] = json!([s]);
    } else if !refs.is_empty() {
        body["media"] = json!(refs);
    }
    let sub = submit(c, key, "/api/v1/api", &body).map_err(|m| if m.contains("Kredit API") { format!("{m} API Unlimited juga tidak aktif.") } else { m })?;
    let id = sub
        .get("job_id")
        .or_else(|| sub.get("id"))
        .or_else(|| sub.pointer("/job/id"))
        .and_then(|v| v.as_str().map(str::to_owned).or_else(|| v.as_i64().map(|n| n.to_string())))
        .ok_or("Nexabot tidak mengirim job_id")?;
    if !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        return Err("job_id Nexabot tidak valid".into());
    }
    let dl = sub.get("download_url").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| format!("/api/v1/jobs/{id}/download"));
    let t0 = Instant::now();
    let mut running: Option<Instant> = None;
    loop {
        if let Some(r) = running {
            if r.elapsed() > JOB_MAX {
                return Err(format!("Job video {id} belum selesai setelah 15 menit diproses"));
            }
        } else if t0.elapsed() > QUEUE_MAX {
            return Err(format!("Job video {id} masih antre setelah 30 menit"));
        }
        sleep(Duration::from_secs(3));
        let st = match api(c, key, &format!("/api/v1/jobs/{id}"), None) {
            Ok(v) => v,
            Err(e) if e.status == 429 || e.status >= 500 || e.status == 0 => continue,
            Err(e) => return Err(e.message),
        };
        let j = st.get("job").cloned().unwrap_or(st);
        let status = j.get("status").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
        if running.is_none() && !status.is_empty() && status != "queued" && status != "pending" {
            running = Some(Instant::now());
        }
        if status == "done" || status == "completed" {
            break;
        }
        if ["failed", "error", "canceled", "cancelled", "expired", "rejected"].contains(&status.as_str()) {
            let why = j.get("error").and_then(Value::as_str).unwrap_or(&status).to_string();
            let refunded = if j.get("refunded").and_then(Value::as_bool) == Some(true) { " (kredit dikembalikan)" } else { "" };
            return Err(format!("Omni Flash 1.2 gagal: {why}{refunded}"));
        }
    }
    for i in 0..4 {
        match download(c, key, &dl) {
            Ok(bytes) => return save(&job.output, &bytes),
            Err(e) if e.status == 409 && i < 3 => sleep(Duration::from_secs(3)),
            Err(e) => return Err(e.message),
        }
    }
    Err("Hasil Nexabot tidak bisa diunduh".into())
}

/// One picture or clip from Nexabot, saved to `output` (an absolute .png/.jpg/.mp4 path). `refs` and `start_frame`
/// are files Flowpilot made or read earlier (product photos, storyboard pictures).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn affiliate_nexabot(
    kind: String,
    prompt: String,
    refs: Vec<String>,
    start_frame: Option<String>,
    aspect: Option<String>,
    clip: Option<u32>,
    resolution: Option<u32>,
    output: String,
) -> Result<String, String> {
    let output = PathBuf::from(output);
    let ext = output.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    let want: &[&str] = if kind == "video" { &["mp4"] } else { &["png", "jpg", "jpeg"] };
    if !output.is_absolute() || !want.contains(&ext.as_str()) || (kind != "video" && kind != "image") {
        return Err("Permintaan Nexabot tidak valid".into());
    }
    if prompt.trim().is_empty() || prompt.len() > 60_000 || refs.len() > 10 {
        return Err("Prompt atau acuan Nexabot tidak valid".into());
    }
    let job = Job {
        kind,
        prompt,
        refs: refs.into_iter().map(PathBuf::from).collect(),
        start_frame: start_frame.map(PathBuf::from),
        aspect: aspect.filter(|a| ["9:16", "16:9", "1:1", "3:4", "4:3"].contains(&a.as_str())).unwrap_or_else(|| "9:16".into()),
        clip: clip.unwrap_or(8).clamp(3, 15),
        resolution: if resolution == Some(1080) { 1080 } else { 720 },
        output,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let key = key()?;
        let c = client()?;
        if job.kind == "video" { make_video(&c, &key, &job) } else { make_image(&c, &key, &job) }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Cek status API: the credit answer of the saved key ({ credit, image_credit_cost, video_credit_cost, … }).
#[tauri::command]
pub async fn affiliate_nexabot_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let key = key()?;
        api(&client()?, &key, "/api/v1/api/credit", None).map_err(|e| e.message)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nexabot_statuses_are_explained() {
        assert!(explain(401, &Value::Null).contains("tidak valid"));
        assert!(explain(402, &Value::Null).contains("Top up"));
        assert!(explain(502, &json!({ "refunded": true })).contains("dikembalikan"));
        assert_eq!(explain(400, &json!({ "error": "bad prompt" })), "Permintaan ditolak Nexabot: bad prompt.");
    }
}
