//! Text brains reached with an API key (Pengaturan → Otak → key cadangan).
//! Claude goes through the official Anthropic SDK; Gemini and the OpenAI-compatible services (Groq, OpenAI,
//! DeepSeek, SumoPod, Helbi; the same endpoints Affiauto used) go through plain HTTPS. Keys come from
//! Windows Credential Manager (keys.rs); several keys may be saved, and the next one is tried when one is refused.
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use super::keys::read_key;

/// Default Claude model when the settings name none.
pub(crate) const DEFAULT_CLAUDE_MODEL: &str = "claude-opus-5-5";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiAsk {
    /// claude | gemini | groq | openai | deepseek | sumopod | helbi
    pub kind: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub system: String,
    pub user: String,
    /// data:image/...;base64,... (at most 4 are sent)
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
}

pub(crate) fn split_keys(saved: &str) -> Vec<String> {
    saved.split([',', '\n', '\r']).map(str::trim).filter(|k| !k.is_empty()).map(str::to_owned).collect()
}

/// "data:image/png;base64,AAAA" → ("image/png", "AAAA")
pub(crate) fn data_url(url: &str) -> Option<(String, String)> {
    let rest = url.strip_prefix("data:")?;
    let (meta, data) = rest.split_once(',')?;
    let mime = meta.strip_suffix(";base64")?;
    if !mime.starts_with("image/") || data.is_empty() {
        return None;
    }
    // reject anything that is not base64 before it leaves the PC
    base64::engine::general_purpose::STANDARD.decode(data.as_bytes()).ok()?;
    Some((mime.to_string(), data.to_string()))
}

/// OpenAI-compatible chat completion endpoints (Affiauto openai.js / groq.js).
pub(crate) fn compat_endpoint(kind: &str) -> Option<&'static str> {
    match kind {
        "groq" => Some("https://api.groq.com/openai/v1/chat/completions"),
        "openai" => Some("https://api.openai.com/v1/chat/completions"),
        "deepseek" => Some("https://api.deepseek.com/chat/completions"),
        "sumopod" => Some("https://ai.sumopod.com/v1/chat/completions"),
        "helbi" => Some("https://api.helbi.id/v1/chat/completions"),
        _ => None,
    }
}

/// Errors where the next key may still work (limit, quota, key refused).
fn next_key_helps(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    ["429", "401", "403", "rate", "quota", "limit", "invalid api key", "insufficient", "credit", "billing"].iter().any(|w| m.contains(w))
}

/// Seconds to wait: a long answer (several scripts in one request) takes longer than the usual 4 minutes.
pub(crate) fn wait_secs(max_tokens: Option<u32>) -> u64 {
    u64::from(max_tokens.unwrap_or(0) / 25).clamp(240, 1500)
}

fn http(max_tokens: Option<u32>) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(wait_secs(max_tokens)))
        .build()
        .map_err(|e| e.to_string())
}

fn post_json(url: &str, headers: &[(&str, String)], body: &Value, max_tokens: Option<u32>) -> Result<Value, String> {
    let mut req = http(max_tokens)?.post(url).header("content-type", "application/json");
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let res = req.body(serde_json::to_vec(body).map_err(|e| e.to_string())?).send().map_err(|e| format!("jaringan: {e}"))?;
    let status = res.status();
    let text = res.text().map_err(|e| e.to_string())?;
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.pointer("/error/message").and_then(Value::as_str).map(str::to_owned))
            .unwrap_or_else(|| text.chars().take(300).collect());
        return Err(format!("{} {}", status.as_u16(), detail));
    }
    serde_json::from_str(&text).map_err(|_| "jawaban API bukan JSON".to_string())
}

fn ask_compat(kind: &str, key: &str, ask: &ApiAsk) -> Result<String, String> {
    let url = compat_endpoint(kind).ok_or("layanan tidak dikenal")?;
    let mut content = vec![json!({ "type": "text", "text": ask.user })];
    for img in ask.images.iter().filter_map(|u| data_url(u).map(|_| u)).take(4) {
        content.push(json!({ "type": "image_url", "image_url": { "url": img } }));
    }
    let user = if content.len() == 1 { json!(ask.user) } else { Value::Array(content) };
    let mut messages = Vec::new();
    if !ask.system.is_empty() {
        messages.push(json!({ "role": "system", "content": ask.system }));
    }
    messages.push(json!({ "role": "user", "content": user }));
    let mut body = json!({
        "model": ask.model,
        "messages": messages,
        "response_format": { "type": "json_object" },
        "max_tokens": ask.max_tokens.unwrap_or(4000),
    });
    let headers = [("authorization", format!("Bearer {key}"))];
    let v = match post_json(url, &headers, &body, ask.max_tokens) {
        // a model with a smaller output limit than asked: its own maximum
        Err(e) if e.starts_with("400") && e.to_ascii_lowercase().replace('_', " ").contains("max tokens") => {
            if let Some(b) = body.as_object_mut() {
                b.remove("max_tokens");
            }
            post_json(url, &headers, &body, ask.max_tokens)?
        }
        other => other?,
    };
    v.pointer("/choices/0/message/content").and_then(Value::as_str).map(str::to_owned).ok_or_else(|| "jawaban kosong".to_string())
}

fn ask_gemini(key: &str, ask: &ApiAsk) -> Result<String, String> {
    let model = if ask.model.is_empty() { "gemini-3.8-flash" } else { ask.model.as_str() };
    if !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_')) {
        return Err("nama model Gemini tidak valid".into());
    }
    let mut parts = vec![json!({ "text": ask.user })];
    for (mime, data) in ask.images.iter().filter_map(|u| data_url(u)).take(4) {
        parts.push(json!({ "inline_data": { "mime_type": mime, "data": data } }));
    }
    let mut body = json!({
        "contents": [{ "role": "user", "parts": parts }],
        "generationConfig": { "responseMimeType": "application/json", "maxOutputTokens": ask.max_tokens.unwrap_or(8000) },
    });
    if !ask.system.is_empty() {
        body["systemInstruction"] = json!({ "parts": [{ "text": ask.system }] });
    }
    let url = format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent");
    let v = post_json(&url, &[("x-goog-api-key", key.to_string())], &body, ask.max_tokens)?;
    let text: String = v
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
        .map(|ps| ps.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect())
        .unwrap_or_default();
    if text.is_empty() { Err("jawaban kosong".into()) } else { Ok(text) }
}

async fn ask_claude(key: &str, ask: &ApiAsk) -> Result<String, String> {
    use anthropic::types::messages::{
        Base64ImageSourceMediaType, ContentBlockParam, ImageBlockParam, ImageBlockParamSource, MessageCreateParams,
        MessageParam, StopReason,
    };
    let client = anthropic::Client::new(key).map_err(|e| e.to_string())?;
    let mut content: Vec<ContentBlockParam> = Vec::new();
    for (mime, data) in ask.images.iter().filter_map(|u| data_url(u)).take(4) {
        let media = Base64ImageSourceMediaType::from_raw(&mime);
        content.push(ImageBlockParam::new(ImageBlockParamSource::base64(data, media)).into());
    }
    content.push(ask.user.as_str().into());
    let model = if ask.model.is_empty() { DEFAULT_CLAUDE_MODEL.to_string() } else { ask.model.clone() };
    let mut params = MessageCreateParams::new(model.as_str(), [MessageParam::user(content)], i64::from(ask.max_tokens.unwrap_or(16000).min(20000)));
    if !ask.system.is_empty() {
        params = params.system(ask.system.as_str());
    }
    let message = client.messages().create(params).await.map_err(|e| e.to_string())?;
    if matches!(message.stop_reason, Some(StopReason::Refusal)) {
        // Flowpilot's brain failover moves on to the next brain
        return Err("Claude API menolak permintaan ini (refusal)".into());
    }
    let text = message.text();
    if text.trim().is_empty() { Err("jawaban kosong".into()) } else { Ok(text) }
}

/// One request to an API brain; the saved keys of that kind are tried in turn.
#[tauri::command]
pub async fn affiliate_api_ask(ask: ApiAsk) -> Result<String, String> {
    let saved = tokio::task::spawn_blocking({
        let kind = ask.kind.clone();
        move || read_key(&kind)
    })
    .await
    .map_err(|e| e.to_string())??
    .ok_or_else(|| format!("API key {} belum diisi", ask.kind))?;
    let keys = split_keys(&saved);
    let mut last = String::from("API key kosong");
    for key in keys {
        let result = match ask.kind.as_str() {
            "claude" => ask_claude(&key, &ask).await,
            "gemini" => {
                let ask = ApiAsk { kind: ask.kind.clone(), model: ask.model.clone(), system: ask.system.clone(), user: ask.user.clone(), images: ask.images.clone(), max_tokens: ask.max_tokens };
                tokio::task::spawn_blocking(move || ask_gemini(&key, &ask)).await.map_err(|e| e.to_string())?
            }
            kind if compat_endpoint(kind).is_some() => {
                let ask = ApiAsk { kind: ask.kind.clone(), model: ask.model.clone(), system: ask.system.clone(), user: ask.user.clone(), images: ask.images.clone(), max_tokens: ask.max_tokens };
                tokio::task::spawn_blocking(move || ask_compat(&ask.kind, &key, &ask)).await.map_err(|e| e.to_string())?
            }
            other => return Err(format!("Otak API tidak dikenal: {other}")),
        };
        match result {
            Ok(text) => return Ok(text),
            Err(e) if next_key_helps(&e) => last = e,
            Err(e) => return Err(e),
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_split_on_commas_and_lines() {
        assert_eq!(split_keys(" a, b\n\nc ,"), ["a", "b", "c"]);
    }

    #[test]
    fn only_base64_image_data_urls_are_sent() {
        assert_eq!(data_url("data:image/png;base64,iVBORw0KGgo="), Some(("image/png".into(), "iVBORw0KGgo=".into())));
        assert_eq!(data_url("data:text/plain;base64,aGk="), None);
        assert_eq!(data_url("https://x/y.png"), None);
        assert_eq!(data_url("data:image/png;base64,***"), None);
    }

    #[test]
    fn compatible_endpoints_match_affiauto() {
        assert_eq!(compat_endpoint("groq"), Some("https://api.groq.com/openai/v1/chat/completions"));
        assert_eq!(compat_endpoint("helbi"), Some("https://api.helbi.id/v1/chat/completions"));
        assert_eq!(compat_endpoint("claude"), None);
        assert!(next_key_helps("429 rate limit reached"));
        assert!(!next_key_helps("400 bad model"));
    }
}
