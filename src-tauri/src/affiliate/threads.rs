//! Threads posting through Meta's official Threads API (Affiauto threads.js + postaff-send.js).
//! The user's own long-lived Threads token (permissions threads_basic + threads_content_publish) is kept in Windows
//! Credential Manager (keys.rs, kind "threads") and never reaches the page. Threads takes pictures only from a public
//! address: each picture is first uploaded to the user's connected Facebook Page as a hidden, temporary photo.
use std::{path::PathBuf, thread::sleep, time::Duration};

use serde_json::{json, Value};
use tauri::{AppHandle, Runtime};

const API: &str = "https://graph.threads.net/v1.0";
/// Threads limit per post (the page cuts the caption with threadsText first).
const TEXT_MAX: usize = 500;
const MAX_IMAGES: usize = 20;

fn token() -> Result<String, String> {
    super::keys::read_key("threads")?
        .and_then(|k| k.split(&['\n', ','][..]).map(str::trim).find(|t| !t.is_empty()).map(str::to_owned))
        .ok_or_else(|| "Token Threads belum diisi (Affiliate → Pengaturan → Posting → Token Threads).".into())
}

fn client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "HTTPS client tidak bisa dimulai".into())
}

pub(crate) fn error_text(status: u16, body: &Value, raw: &str) -> String {
    let err = body.get("error").cloned().unwrap_or(Value::Null);
    let msg = err
        .get("error_user_msg")
        .or_else(|| err.get("message"))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| if raw.is_empty() { format!("HTTP {status}") } else { raw.chars().take(200).collect() });
    let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
    let low = msg.to_lowercase();
    if code == 190 || low.contains("expired") || low.contains("invalid oauth") {
        "Token Threads sudah kedaluwarsa atau salah. Ambil token baru di app Meta-mu lalu simpan lagi di Pengaturan.".into()
    } else if code == 10 || code == 200 || low.contains("permission") || low.contains("not authorized") {
        "Token Threads tidak punya izin threads_basic dan threads_content_publish.".into()
    } else {
        format!("Threads: {msg}")
    }
}

fn call(req: reqwest::blocking::RequestBuilder) -> Result<Value, String> {
    let res = req.send().map_err(|e| format!("Threads tidak bisa dihubungi: {}", e.without_url()))?;
    let status = res.status().as_u16();
    let raw = res.text().unwrap_or_default();
    let body: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
    if !(200..300).contains(&status) || body.get("error").is_some() {
        return Err(error_text(status, &body, &raw));
    }
    Ok(body)
}

fn get(c: &reqwest::blocking::Client, path: &str, token: &str, fields: &str) -> Result<Value, String> {
    call(c.get(format!("{API}{path}")).query(&[("fields", fields), ("access_token", token)]))
}

fn post(c: &reqwest::blocking::Client, path: &str, token: &str, form: &[(&str, String)]) -> Result<Value, String> {
    let mut form: Vec<(&str, String)> = form.to_vec();
    form.push(("access_token", token.to_string()));
    call(c.post(format!("{API}{path}")).form(&form))
}

fn id_of(v: &Value) -> Option<String> {
    v.get("id").and_then(|x| x.as_str().map(str::to_owned).or_else(|| x.as_i64().map(|n| n.to_string())))
}

/// Container → wait until FINISHED (polled, at most 60 s) → ready to publish.
fn wait_ready(c: &reqwest::blocking::Client, id: &str, token: &str, what: &str) -> Result<(), String> {
    for i in 0..30 {
        let st = get(c, &format!("/{id}"), token, "status,error_message").unwrap_or(Value::Null);
        match st.get("status").and_then(Value::as_str).unwrap_or("IN_PROGRESS") {
            "FINISHED" => return Ok(()),
            "ERROR" | "EXPIRED" => {
                let why = st.get("error_message").and_then(Value::as_str).unwrap_or("ditolak");
                return Err(format!("Threads menolak {what}: {why}"));
            }
            _ if i == 29 => return Err(format!("Threads belum selesai memproses {what} setelah 60 detik")),
            _ => sleep(Duration::from_secs(2)),
        }
    }
    Ok(())
}

fn me(c: &reqwest::blocking::Client, token: &str) -> Result<(String, String), String> {
    let r = get(c, "/me", token, "id,username")?;
    let id = id_of(&r).ok_or("Threads tidak mengenali token ini")?;
    Ok((id, r.get("username").and_then(Value::as_str).unwrap_or("").to_string()))
}

/// The Threads account of the saved token: { id, username }.
#[tauri::command]
pub async fn affiliate_threads_me() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let token = token()?;
        let (id, username) = me(&client()?, &token)?;
        Ok(json!({ "id": id, "username": username }))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn post_blocking(account_id: &str, page_id: &str, images: &[PathBuf], text: &str) -> Result<Value, String> {
    let token = token()?;
    let c = client()?;
    let (user, _) = me(&c, &token)?;
    let mut urls = Vec::new();
    for img in images {
        urls.push(crate::facebook_pages::hidden_photo_url(account_id, page_id, img)?);
    }
    let text: String = text.chars().take(TEXT_MAX).collect();
    let creation = if urls.len() == 1 {
        let r = post(&c, &format!("/{user}/threads"), &token, &[("media_type", "IMAGE".into()), ("image_url", urls[0].clone()), ("text", text)])?;
        let id = id_of(&r).ok_or("Threads tidak membuat kontainer post")?;
        wait_ready(&c, &id, &token, "gambar")?;
        id
    } else {
        let mut kids = Vec::new();
        for u in &urls {
            let r = post(&c, &format!("/{user}/threads"), &token, &[("media_type", "IMAGE".into()), ("image_url", u.clone()), ("is_carousel_item", "true".into())])?;
            kids.push(id_of(&r).ok_or("Threads tidak menerima gambar")?);
        }
        for k in &kids {
            wait_ready(&c, k, &token, "gambar")?;
        }
        let r = post(&c, &format!("/{user}/threads"), &token, &[("media_type", "CAROUSEL".into()), ("children", kids.join(",")), ("text", text)])?;
        let id = id_of(&r).ok_or("Threads tidak membuat post carousel")?;
        wait_ready(&c, &id, &token, "carousel")?;
        id
    };
    let p = post(&c, &format!("/{user}/threads_publish"), &token, &[("creation_id", creation)])?;
    let id = id_of(&p).ok_or("Threads tidak memposting")?;
    let permalink = get(&c, &format!("/{id}"), &token, "permalink")
        .ok()
        .and_then(|v| v.get("permalink").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_default();
    Ok(json!({ "id": id, "url": permalink }))
}

/// One picture (or carousel) post on Threads. The pictures are hosted on the given Facebook Page first.
#[tauri::command]
pub async fn affiliate_threads_post<R: Runtime>(
    app: AppHandle<R>,
    account_id: String,
    page_id: String,
    images: Vec<String>,
    text: String,
) -> Result<Value, String> {
    crate::facebook_pages::ensure_facebook_account(&app, &account_id)?;
    if images.is_empty() || images.len() > MAX_IMAGES {
        return Err(format!("Post Threads butuh 1–{MAX_IMAGES} gambar."));
    }
    let images: Vec<PathBuf> = images.into_iter().map(PathBuf::from).collect();
    if images.iter().any(|p| !crate::facebook_pages::is_allowed_media(p)) {
        return Err("Gambar ini bukan file proyek Affiliate.".into());
    }
    tauri::async_runtime::spawn_blocking(move || post_blocking(&account_id, &page_id, &images, &text))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threads_errors_say_what_to_do() {
        let expired = json!({ "error": { "message": "Error validating access token: Session has expired", "code": 190 } });
        assert!(error_text(400, &expired, "").contains("kedaluwarsa"));
        let denied = json!({ "error": { "message": "(#10) Application does not have permission", "code": 10 } });
        assert!(error_text(403, &denied, "").contains("izin"));
        assert_eq!(error_text(500, &Value::Null, ""), "Threads: HTTP 500");
    }
}
