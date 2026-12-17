//! OAuth 2.1 + PKCE (`S256`) and Dynamic Client Registration (RFC 7591)
//! endpoints for Remote MCP clients (ChatGPT, Claude, Google Gemini).

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, RwLock},
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::auth;

const AUTH_CODE_TTL: Duration = Duration::from_secs(300);
const REFRESH_TOKEN_TTL: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const MAX_DYNAMIC_CLIENTS: usize = 256;
const MAX_AUTH_CODES: usize = 256;
const MAX_REFRESH_TOKENS: usize = 1024;
const MAX_REDIRECT_URIS: usize = 10;
const MAX_REDIRECT_URI_LEN: usize = 2048;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OAuthClientCredentials {
    pub(crate) client_id: String,
    pub(crate) client_secret: String,
}

#[derive(Clone, Debug)]
struct DynamicClient {
    redirect_uris: Vec<String>,
    created_at: Instant,
}

#[derive(Clone, Debug)]
struct AuthCodeEntry {
    client_id: String,
    redirect_uri: String,
    code_challenge: String,
    created_at: Instant,
}

#[derive(Clone, Debug)]
struct RefreshTokenEntry {
    client_id: String,
    created_at: Instant,
}

#[derive(Default)]
struct OAuthMemoryStore {
    dynamic_clients: HashMap<String, DynamicClient>,
    auth_codes: HashMap<String, AuthCodeEntry>,
    refresh_tokens: HashMap<String, RefreshTokenEntry>,
}

impl OAuthMemoryStore {
    fn prune(&mut self) {
        self.auth_codes
            .retain(|_, v| v.created_at.elapsed() < AUTH_CODE_TTL);
        self.refresh_tokens
            .retain(|_, v| v.created_at.elapsed() < REFRESH_TOKEN_TTL);
    }
}

/// Removes the oldest entries (by `created_at`) until `map` holds fewer than `max`.
fn evict_oldest<V>(map: &mut HashMap<String, V>, max: usize, created_at: impl Fn(&V) -> Instant) {
    if map.len() < max {
        return;
    }
    let mut keys: Vec<(String, Instant)> = map
        .iter()
        .map(|(k, v)| (k.clone(), created_at(v)))
        .collect();
    keys.sort_by_key(|(_, t)| *t);
    let excess = map.len() + 1 - max;
    for (key, _) in keys.into_iter().take(excess) {
        map.remove(&key);
    }
}

/// Drops every issued authorization code and refresh token. Called when the
/// master Bearer token changes so rotation revokes all OAuth-derived access.
pub(crate) fn revoke_all_grants() {
    if let Ok(mut store) = OAUTH_STORE.lock() {
        store.auth_codes.clear();
        store.refresh_tokens.clear();
    }
}

/// Accepts `https://` redirect URIs, or plain `http://` only when the host is
/// exactly a loopback name (so `http://localhost.evil.com` is rejected).
fn is_safe_redirect_uri(raw: &str) -> bool {
    if raw.is_empty() || raw.len() > MAX_REDIRECT_URI_LEN {
        return false;
    }
    let Ok(url) = tauri::Url::parse(raw) else {
        return false;
    };
    if url.fragment().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        "https" => url.host_str().is_some_and(|h| !h.is_empty()),
        "http" => matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        _ => false,
    }
}

static OAUTH_STORE: LazyLock<Mutex<OAuthMemoryStore>> =
    LazyLock::new(|| Mutex::new(OAuthMemoryStore::default()));

/// Derives deterministic static OAuth credentials from the current master Bearer token.
/// Rotating the Bearer token automatically invalidates prior static credentials.
pub(crate) fn derive_static_credentials(master_token: &str) -> OAuthClientCredentials {
    let mut cid_hash = Sha256::new();
    cid_hash.update(master_token.as_bytes());
    cid_hash.update(b":flowpilot-oauth-client-id");
    let cid_hex = format!("{:x}", cid_hash.finalize());

    let mut csec_hash = Sha256::new();
    csec_hash.update(master_token.as_bytes());
    csec_hash.update(b":flowpilot-oauth-client-secret");
    let csec_hex = format!("{:x}", csec_hash.finalize());

    OAuthClientCredentials {
        client_id: format!("flowpilot-{}", &cid_hex[..16]),
        client_secret: csec_hex[..48].to_string(),
    }
}

pub(crate) fn oauth_router(token: Arc<RwLock<String>>) -> Router {
    Router::new()
        .route(
            "/.well-known/oauth-protected-resource",
            get(handle_protected_resource),
        )
        .route(
            "/.well-known/oauth-protected-resource/mcp",
            get(handle_protected_resource),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(handle_auth_server_metadata),
        )
        .route("/oauth/register", post(handle_register))
        .route(
            "/oauth/authorize",
            get(handle_authorize_get).post(handle_authorize_post),
        )
        .route("/oauth/token", post(handle_token))
        .with_state(token)
}

pub(crate) fn resolve_origin(headers: &HeaderMap) -> String {
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .unwrap_or("127.0.0.1:48190");

    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|p| *p == "http" || *p == "https")
        .unwrap_or_else(|| {
            if host.starts_with("127.0.0.1") || host.starts_with("localhost") {
                "http"
            } else {
                "https"
            }
        });

    format!("{proto}://{host}")
}

async fn handle_protected_resource(headers: HeaderMap) -> Response {
    if auth::is_trusted_local_request(&headers) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let origin = resolve_origin(&headers);
    crate::activity_log::log("mcp", "info", format!("OAuth resource metadata requested ({origin})"));
    Json(json!({
        "resource": format!("{origin}/mcp"),
        "authorization_servers": [origin],
        "bearer_methods_supported": ["header"],
        "scopes_supported": ["mcp:tools"],
    }))
    .into_response()
}

async fn handle_auth_server_metadata(headers: HeaderMap) -> Response {
    if auth::is_trusted_local_request(&headers) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let origin = resolve_origin(&headers);
    crate::activity_log::log("mcp", "info", format!("OAuth server metadata requested ({origin})"));
    Json(json!({
        "issuer": origin,
        "authorization_endpoint": format!("{origin}/oauth/authorize"),
        "token_endpoint": format!("{origin}/oauth/token"),
        "registration_endpoint": format!("{origin}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "scopes_supported": ["mcp:tools"],
    }))
    .into_response()
}

#[derive(Deserialize)]
struct RegisterRequest {
    #[serde(default)]
    redirect_uris: Vec<String>,
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

async fn handle_register(Json(req): Json<RegisterRequest>) -> Response {
    if req.redirect_uris.is_empty()
        || req.redirect_uris.len() > MAX_REDIRECT_URIS
        || req.redirect_uris.iter().any(|u| !is_safe_redirect_uri(u))
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_redirect_uri" })),
        )
            .into_response();
    }

    let client_id = format!("fp-dyn-{}", Uuid::new_v4().simple());
    crate::activity_log::log("mcp", "info", format!("OAuth client registered: {client_id}"));
    if let Ok(mut store) = OAUTH_STORE.lock() {
        evict_oldest(&mut store.dynamic_clients, MAX_DYNAMIC_CLIENTS, |c| c.created_at);
        store.dynamic_clients.insert(
            client_id.clone(),
            DynamicClient {
                redirect_uris: req.redirect_uris.clone(),
                created_at: Instant::now(),
            },
        );
    }

    (
        StatusCode::CREATED,
        Json(json!({
            "client_id": client_id,
            "client_name": req.client_name.unwrap_or_else(|| "MCP Client".into()),
            "redirect_uris": req.redirect_uris,
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": req.token_endpoint_auth_method.unwrap_or_else(|| "none".into()),
        })),
    )
        .into_response()
}

#[derive(Deserialize, Default)]
struct AuthorizeParams {
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    redirect_uri: String,
    #[serde(default)]
    response_type: String,
    #[serde(default)]
    state: String,
    #[serde(default)]
    code_challenge: String,
    #[serde(default)]
    code_challenge_method: String,
}

fn html_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn render_authorize_page(params: &AuthorizeParams, error: Option<&str>) -> Html<String> {
    let err_html = error
        .map(|msg| format!(r#"<p class="err">{}</p>"#, html_escape(msg)))
        .unwrap_or_default();
    Html(format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Authorize Flowpilot MCP</title>
<style>
  body {{ margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0f1115; color:#eef1f6; display:grid; place-items:center; min-height:100vh; }}
  .card {{ width:100%; max-width:420px; background:#171a21; border:1px solid #2a303d; border-radius:12px; padding:24px; box-sizing:border-box; }}
  h1 {{ margin:0 0 8px; font-size:18px; }}
  p {{ margin:0 0 16px; font-size:13px; color:#9ba3b4; line-height:1.5; }}
  label {{ display:block; font-size:12px; font-weight:600; margin-bottom:6px; color:#cfd6e4; }}
  input[type=password] {{ width:100%; box-sizing:border-box; padding:10px 12px; border-radius:8px; border:1px solid #343c4d; background:#0f1115; color:#fff; font-size:14px; margin-bottom:16px; }}
  button {{ width:100%; padding:10px 14px; border:0; border-radius:8px; background:#3b82f6; color:#fff; font-weight:600; font-size:14px; cursor:pointer; }}
  button:hover {{ background:#2563eb; }}
  .err {{ color:#f87171; background:rgba(248,113,113,0.12); padding:8px 10px; border-radius:6px; }}
  code {{ color:#93c5fd; font-size:12px; }}
</style>
</head>
<body>
  <div class="card">
    <h1>Authorize Flowpilot MCP</h1>
    <p>Enter your Flowpilot Bearer Token (from <strong>Settings &rarr; MCP Gateway</strong>) to grant access to client <code>{}</code>.</p>
    {err_html}
    <form method="post" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="{}" />
      <input type="hidden" name="redirect_uri" value="{}" />
      <input type="hidden" name="response_type" value="{}" />
      <input type="hidden" name="state" value="{}" />
      <input type="hidden" name="code_challenge" value="{}" />
      <input type="hidden" name="code_challenge_method" value="{}" />
      <label for="token">Flowpilot Bearer Token</label>
      <input id="token" name="token" type="password" autocomplete="off" required placeholder="Paste Bearer Token" />
      <button type="submit">Authorize &amp; Connect</button>
    </form>
  </div>
</body>
</html>"#,
        html_escape(&params.client_id),
        html_escape(&params.client_id),
        html_escape(&params.redirect_uri),
        html_escape(&params.response_type),
        html_escape(&params.state),
        html_escape(&params.code_challenge),
        html_escape(&params.code_challenge_method),
    ))
}

/// PKCE is mandatory (OAuth 2.1): every authorization request must carry an
/// S256 `code_challenge`, since dynamic clients authenticate with no secret.
fn has_valid_pkce(params: &AuthorizeParams) -> bool {
    let challenge = params.code_challenge.trim();
    params.code_challenge_method == "S256"
        && (43..=128).contains(&challenge.len())
        && challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_redirect(redirect_uri: &str, client_id: &str, static_cid: &str) -> bool {
    if !is_safe_redirect_uri(redirect_uri) {
        return false;
    }
    if client_id == static_cid {
        return true;
    }
    OAUTH_STORE
        .lock()
        .ok()
        .and_then(|s| {
            s.dynamic_clients
                .get(client_id)
                .map(|c| c.redirect_uris.iter().any(|u| u == redirect_uri))
        })
        .unwrap_or(false)
}

async fn handle_authorize_get(
    State(token_lock): State<Arc<RwLock<String>>>,
    Query(params): Query<AuthorizeParams>,
) -> Response {
    let expected = token_lock.read().map(|g| g.clone()).unwrap_or_default();
    let static_creds = derive_static_credentials(&expected);
    if params.response_type != "code"
        || !is_valid_redirect(&params.redirect_uri, &params.client_id, &static_creds.client_id)
    {
        return (
            StatusCode::BAD_REQUEST,
            render_authorize_page(&params, Some("Invalid client_id, response_type, or redirect_uri.")),
        )
            .into_response();
    }
    if !has_valid_pkce(&params) {
        return (
            StatusCode::BAD_REQUEST,
            render_authorize_page(&params, Some("PKCE is required: send code_challenge with code_challenge_method=S256.")),
        )
            .into_response();
    }
    render_authorize_page(&params, None).into_response()
}

fn decode_form_component(raw: &str) -> String {
    let plus_spaces = raw.replace('+', " ");
    let bytes = plus_spaces.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_form_urlencoded(body: &[u8]) -> HashMap<String, String> {
    let text = String::from_utf8_lossy(body);
    let mut map = HashMap::new();
    for pair in text.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(decode_form_component(k), decode_form_component(v));
    }
    map
}

async fn handle_authorize_post(
    State(token_lock): State<Arc<RwLock<String>>>,
    body: Bytes,
) -> Response {
    let form = parse_form_urlencoded(&body);
    let params = AuthorizeParams {
        client_id: form.get("client_id").cloned().unwrap_or_default(),
        redirect_uri: form.get("redirect_uri").cloned().unwrap_or_default(),
        response_type: form.get("response_type").cloned().unwrap_or_default(),
        state: form.get("state").cloned().unwrap_or_default(),
        code_challenge: form.get("code_challenge").cloned().unwrap_or_default(),
        code_challenge_method: form.get("code_challenge_method").cloned().unwrap_or_default(),
    };
    let supplied_token = form.get("token").map(String::as_str).unwrap_or("");
    let expected_token = token_lock.read().map(|g| g.clone()).unwrap_or_default();
    let static_creds = derive_static_credentials(&expected_token);

    if params.response_type != "code"
        || !is_valid_redirect(&params.redirect_uri, &params.client_id, &static_creds.client_id)
    {
        return (
            StatusCode::BAD_REQUEST,
            render_authorize_page(&params, Some("Invalid OAuth authorization parameters.")),
        )
            .into_response();
    }
    if !has_valid_pkce(&params) {
        return (
            StatusCode::BAD_REQUEST,
            render_authorize_page(&params, Some("PKCE is required: send code_challenge with code_challenge_method=S256.")),
        )
            .into_response();
    }

    if expected_token.is_empty()
        || !auth::constant_time_eq(supplied_token.trim().as_bytes(), expected_token.as_bytes())
    {
        crate::activity_log::log("mcp", "warn", format!("OAuth authorization rejected for {} (invalid token)", params.client_id));
        return (
            StatusCode::UNAUTHORIZED,
            render_authorize_page(&params, Some("Invalid Flowpilot Bearer Token.")),
        )
            .into_response();
    }

    let code = format!("fpcode-{}", Uuid::new_v4().simple());
    if let Ok(mut store) = OAUTH_STORE.lock() {
        store.prune();
        evict_oldest(&mut store.auth_codes, MAX_AUTH_CODES, |c| c.created_at);
        store.auth_codes.insert(
            code.clone(),
            AuthCodeEntry {
                client_id: params.client_id.clone(),
                redirect_uri: params.redirect_uri.clone(),
                code_challenge: params.code_challenge.trim().to_string(),
                created_at: Instant::now(),
            },
        );
    }

    let Ok(mut target) = tauri::Url::parse(&params.redirect_uri) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    {
        let mut qp = target.query_pairs_mut();
        qp.append_pair("code", &code);
        if !params.state.is_empty() {
            qp.append_pair("state", &params.state);
        }
    }
    crate::activity_log::log("mcp", "ok", format!("OAuth authorization approved for {}", params.client_id));
    Redirect::to(target.as_str()).into_response()
}

fn issue_refresh_token(client_id: &str) -> String {
    let refresh_token = format!("fprt-{}", Uuid::new_v4().simple());
    if let Ok(mut store) = OAUTH_STORE.lock() {
        store.prune();
        evict_oldest(&mut store.refresh_tokens, MAX_REFRESH_TOKENS, |e| e.created_at);
        store.refresh_tokens.insert(
            refresh_token.clone(),
            RefreshTokenEntry {
                client_id: client_id.to_string(),
                created_at: Instant::now(),
            },
        );
    }
    refresh_token
}

fn verify_pkce_s256(verifier: &str, challenge: &str) -> bool {
    let digest = Sha256::digest(verifier.as_bytes());
    let computed = URL_SAFE_NO_PAD.encode(digest);
    auth::constant_time_eq(computed.as_bytes(), challenge.as_bytes())
}

fn extract_basic_auth(headers: &HeaderMap) -> Option<(String, String)> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let b64 = raw.strip_prefix("Basic ")?;
    let decoded = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let text = String::from_utf8(decoded).ok()?;
    let (id, secret) = text.split_once(':')?;
    Some((id.to_string(), secret.to_string()))
}

async fn handle_token(
    State(token_lock): State<Arc<RwLock<String>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut fields: HashMap<String, String> = HashMap::new();
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("application/json"));

    if is_json {
        if let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(&body) {
            for (k, v) in map {
                if let Some(s) = v.as_str() {
                    fields.insert(k, s.to_string());
                }
            }
        }
    } else {
        fields = parse_form_urlencoded(&body);
    }

    let expected_token = token_lock.read().map(|g| g.clone()).unwrap_or_default();
    let static_creds = derive_static_credentials(&expected_token);
    let basic = extract_basic_auth(&headers);
    let client_id = fields
        .get("client_id")
        .cloned()
        .or_else(|| basic.as_ref().map(|(id, _)| id.clone()))
        .unwrap_or_default();
    let client_secret = fields
        .get("client_secret")
        .cloned()
        .or_else(|| basic.as_ref().map(|(_, sec)| sec.clone()))
        .unwrap_or_default();

    if client_id == static_creds.client_id
        && !auth::constant_time_eq(client_secret.as_bytes(), static_creds.client_secret.as_bytes())
    {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "invalid_client" })),
        )
            .into_response();
    }

    let grant_type = fields.get("grant_type").map(String::as_str).unwrap_or("");
    match grant_type {
        "authorization_code" => {
            let code = fields.get("code").map(String::as_str).unwrap_or("");
            let redirect_uri = fields.get("redirect_uri").map(String::as_str).unwrap_or("");
            let code_verifier = fields.get("code_verifier").map(String::as_str).unwrap_or("");

            let entry = OAUTH_STORE
                .lock()
                .ok()
                .and_then(|mut s| s.auth_codes.remove(code));
            let Some(entry) = entry else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant" })),
                )
                    .into_response();
            };

            if entry.created_at.elapsed() > AUTH_CODE_TTL
                || entry.client_id != client_id
                || (!redirect_uri.is_empty() && entry.redirect_uri != redirect_uri)
            {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant" })),
                )
                    .into_response();
            }

            if code_verifier.is_empty() || !verify_pkce_s256(code_verifier, &entry.code_challenge) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant" })),
                )
                    .into_response();
            }

            let refresh_token = issue_refresh_token(&client_id);

            crate::activity_log::log("mcp", "ok", format!("OAuth access token issued (authorization_code) for {client_id}"));
            Json(json!({
                "access_token": expected_token,
                "token_type": "Bearer",
                "expires_in": 2592000,
                "refresh_token": refresh_token,
                "scope": "mcp:tools",
            }))
            .into_response()
        }
        "refresh_token" => {
            let rt = fields.get("refresh_token").map(String::as_str).unwrap_or("");
            // Refresh tokens are single-use: the presented one is consumed and a new one issued.
            let valid = OAUTH_STORE.lock().ok().is_some_and(|mut s| {
                s.prune();
                match s.refresh_tokens.get(rt) {
                    Some(entry) if entry.client_id == client_id => {
                        s.refresh_tokens.remove(rt);
                        true
                    }
                    _ => false,
                }
            });
            if !valid {
                crate::activity_log::log("mcp", "warn", format!("OAuth refresh_token rejected for {client_id}"));
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "invalid_grant" })),
                )
                    .into_response();
            }
            let next_refresh = issue_refresh_token(&client_id);
            crate::activity_log::log("mcp", "ok", format!("OAuth access token refreshed for {client_id}"));
            Json(json!({
                "access_token": expected_token,
                "token_type": "Bearer",
                "expires_in": 2592000,
                "refresh_token": next_refresh,
                "scope": "mcp:tools",
            }))
            .into_response()
        }
        _ => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "unsupported_grant_type" })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_stable_static_credentials_and_rotates_with_token() {
        let a1 = derive_static_credentials("token-alpha");
        let a2 = derive_static_credentials("token-alpha");
        let b1 = derive_static_credentials("token-beta");
        assert_eq!(a1.client_id, a2.client_id);
        assert_eq!(a1.client_secret, a2.client_secret);
        assert_ne!(a1.client_id, b1.client_id);
        assert_ne!(a1.client_secret, b1.client_secret);
        assert!(a1.client_id.starts_with("flowpilot-"));
    }

    #[test]
    fn redirect_uris_require_https_or_exact_loopback_host() {
        assert!(is_safe_redirect_uri("https://chatgpt.com/connector/oauth/cb"));
        assert!(is_safe_redirect_uri("http://localhost:6274/callback"));
        assert!(is_safe_redirect_uri("http://127.0.0.1/cb"));
        assert!(!is_safe_redirect_uri("http://localhost.evil.com/cb"));
        assert!(!is_safe_redirect_uri("http://127.0.0.1.attacker.net/cb"));
        assert!(!is_safe_redirect_uri("http://example.com/cb"));
        assert!(!is_safe_redirect_uri("javascript:alert(1)"));
        assert!(!is_safe_redirect_uri("https://example.com/cb#frag"));
    }

    #[test]
    fn pkce_is_mandatory_and_s256_only() {
        let mut params = AuthorizeParams {
            code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM".into(),
            code_challenge_method: "S256".into(),
            ..Default::default()
        };
        assert!(has_valid_pkce(&params));
        params.code_challenge_method = "plain".into();
        assert!(!has_valid_pkce(&params));
        params.code_challenge_method = "S256".into();
        params.code_challenge.clear();
        assert!(!has_valid_pkce(&params));
    }

    #[test]
    fn evict_oldest_caps_map_size() {
        let mut map: HashMap<String, Instant> = HashMap::new();
        let base = Instant::now();
        for i in 0..5u64 {
            map.insert(format!("k{i}"), base + Duration::from_secs(i));
        }
        evict_oldest(&mut map, 3, |t| *t);
        assert_eq!(map.len(), 2);
        assert!(map.contains_key("k4") && map.contains_key("k3"));
    }

    #[test]
    fn pkce_s256_verification_matches_rfc7636_vector() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert!(verify_pkce_s256(verifier, challenge));
        assert!(!verify_pkce_s256("wrong-verifier", challenge));
    }
}
