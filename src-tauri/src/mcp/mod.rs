pub(crate) mod auth;
pub(crate) mod browser_tools;
pub(crate) mod config;
pub(crate) mod file_tools;
pub(crate) mod oauth;
pub(crate) mod protocol;
pub(crate) mod tailscale;
pub(crate) mod tools;

use std::{
    convert::Infallible,
    net::{Ipv4Addr, SocketAddr},
    sync::{Arc, LazyLock, RwLock},
    time::Duration,
};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde_json::json;
use tauri::AppHandle;
use tokio::sync::{watch, Mutex as AsyncMutex};

use config::{McpSettings, McpStatus};
use protocol::HttpRpcOutput;
use tools::ToolContext;

struct ActiveServer {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
struct McpServerRuntime {
    active: Option<ActiveServer>,
}

impl McpServerRuntime {
    async fn stop_active(&mut self) {
        browser_tools::close_all_sessions();
        if let Some(active) = self.active.take() {
            let _ = active.shutdown_tx.send(true);
            let mut task = active.task;
            if tokio::time::timeout(Duration::from_secs(3), &mut task)
                .await
                .is_err()
            {
                task.abort();
                let _ = task.await;
            }
        }
    }
}

const MAX_MCP_BODY_BYTES: usize = 40 * 1024 * 1024;

static RUNTIME: LazyLock<AsyncMutex<McpServerRuntime>> =
    LazyLock::new(|| AsyncMutex::new(McpServerRuntime::default()));
static LIVE_TOKEN: LazyLock<Arc<RwLock<String>>> =
    LazyLock::new(|| Arc::new(RwLock::new(String::new())));
static LAST_STATUS: LazyLock<RwLock<Option<McpStatus>>> =
    LazyLock::new(|| RwLock::new(None));

#[derive(Clone)]
struct HttpAppState {
    tool_ctx: Arc<ToolContext>,
    token: Arc<RwLock<String>>,
    require_local_auth: bool,
    shutdown_rx: watch::Receiver<bool>,
}

fn set_live_token(token: &str) {
    if let Ok(mut guard) = LIVE_TOKEN.write() {
        if *guard != token {
            // A new master token revokes every code and refresh token issued
            // under the previous one, so rotation actually cuts off OAuth clients.
            if !guard.is_empty() {
                oauth::revoke_all_grants();
            }
            *guard = token.to_string();
        }
    }
}

fn set_last_status(status: &McpStatus) {
    if let Ok(mut guard) = LAST_STATUS.write() {
        *guard = Some(status.clone());
    }
}

fn build_router(state: HttpAppState) -> Router {
    let oauth_routes = oauth::oauth_router(state.token.clone());
    let mcp_routes = Router::new()
        .route("/mcp", post(handle_mcp_post).get(handle_mcp_get))
        // files_save_media accepts up to 25 MB of base64 (~34 MB encoded) plus JSON overhead.
        .layer(DefaultBodyLimit::max(MAX_MCP_BODY_BYTES))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            bearer_auth_middleware,
        ));

    Router::new()
        .route("/health", get(handle_health))
        .merge(mcp_routes)
        .with_state(state)
        .merge(oauth_routes)
}

async fn bearer_auth_middleware(
    State(state): State<HttpAppState>,
    request: Request,
    next: Next,
) -> Response {
    let is_local = auth::is_trusted_local_request(request.headers());
    if !state.require_local_auth && is_local {
        return next.run(request).await;
    }

    let auth_header = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok());
    let authorized = state
        .token
        .read()
        .map(|expected| auth::verify_bearer_header(auth_header, &expected))
        .unwrap_or(false);

    if !authorized {
        crate::activity_log::log("mcp", "warn", "Rejected unauthorized /mcp request (401)");
        let www_auth = if is_local {
            "Bearer".to_string()
        } else {
            let origin = oauth::resolve_origin(request.headers());
            format!("Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource\"")
        };
        return (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, www_auth)],
            Json(json!({ "error": "Unauthorized" })),
        )
            .into_response();
    }

    next.run(request).await
}

async fn handle_health() -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "service": "flowpilot-mcp",
            "version": env!("CARGO_PKG_VERSION"),
        })),
    )
}

async fn handle_mcp_post(State(state): State<HttpAppState>, body: Bytes) -> Response {
    let started = std::time::Instant::now();
    let parsed_meta = serde_json::from_slice::<serde_json::Value>(&body).ok();
    let method = parsed_meta
        .as_ref()
        .and_then(|v| v["method"].as_str())
        .unwrap_or("unknown");
    let tool_name = parsed_meta
        .as_ref()
        .and_then(|v| v["params"]["name"].as_str());
    let label = match tool_name {
        Some(tool) => format!("{method} ({tool})"),
        None => method.to_string(),
    };

    match protocol::handle_http_payload(&state.tool_ctx, &body).await {
        HttpRpcOutput::Accepted => {
            crate::activity_log::log(
                "mcp",
                "info",
                format!("POST /mcp {label} -> 202 ({}ms)", started.elapsed().as_millis()),
            );
            StatusCode::ACCEPTED.into_response()
        }
        HttpRpcOutput::Json(val) => {
            let is_err = val.get("error").is_some()
                || val["result"]["isError"].as_bool().unwrap_or(false);
            crate::activity_log::log(
                "mcp",
                if is_err { "warn" } else { "ok" },
                format!(
                    "POST /mcp {label} -> {} ({}ms)",
                    if is_err { "error" } else { "ok" },
                    started.elapsed().as_millis()
                ),
            );
            (StatusCode::OK, Json(val)).into_response()
        }
        HttpRpcOutput::BadRequest(val) => {
            crate::activity_log::log("mcp", "warn", format!("POST /mcp {label} -> 400 Bad Request"));
            (StatusCode::BAD_REQUEST, Json(val)).into_response()
        }
    }
}

async fn handle_mcp_get(State(state): State<HttpAppState>, headers: HeaderMap) -> Response {
    let accepts_sse = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("text/event-stream"));

    if !accepts_sse {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, "POST, GET")],
            Json(json!({
                "error": "Send POST /mcp for JSON-RPC requests or GET /mcp with Accept: text/event-stream."
            })),
        )
            .into_response();
    }

    let rx = state.shutdown_rx.clone();
    let sse_stream = stream::unfold(rx, |mut rx| async move {
        if *rx.borrow_and_update() {
            return None;
        }
        let _ = rx.wait_for(|shutting_down| *shutting_down).await;
        None::<(Result<Event, Infallible>, watch::Receiver<bool>)>
    });

    Sse::new(sse_stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        )
        .into_response()
}

/// Starts the local MCP HTTP Gateway during Tauri setup if `enabled` is true.
/// Bind errors are captured in [`McpStatus::error`] so desktop startup never aborts.
pub(crate) fn start_if_enabled(app: &AppHandle) -> Result<McpStatus, String> {
    let settings = config::load_settings(app)?;
    if !settings.enabled {
        let status = McpStatus::from_settings(&settings, false, None);
        set_last_status(&status);
        crate::activity_log::log("server", "info", "MCP Gateway stopped");
        return Ok(status);
    }
    tauri::async_runtime::block_on(reload_server(app))
}

/// Gracefully stops any active MCP server instance and starts a new listener if enabled.
pub(crate) async fn reload_server(app: &AppHandle) -> Result<McpStatus, String> {
    let mut runtime = RUNTIME.lock().await;
    runtime.stop_active().await;

    let settings = config::load_settings(app)?;
    if !settings.enabled {
        let status = McpStatus::from_settings(&settings, false, None);
        set_last_status(&status);
        crate::activity_log::log("server", "info", "MCP Gateway stopped");
        return Ok(status);
    }

    let token = match tauri::async_runtime::spawn_blocking(auth::get_or_create_token).await {
        Ok(Ok(t)) => t,
        Ok(Err(err)) => {
            let status = McpStatus::from_settings(&settings, false, Some(err));
            set_last_status(&status);
            return Ok(status);
        }
        Err(err) => {
            let status = McpStatus::from_settings(
                &settings,
                false,
                Some(format!("Failed to initialize MCP token: {err}")),
            );
            set_last_status(&status);
            return Ok(status);
        }
    };
    set_live_token(&token);

    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, settings.port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => listener,
        Err(err) => {
            let msg = format!("Failed to bind {addr}: {err}");
            crate::activity_log::log("server", "error", &msg);
            let status = McpStatus::from_settings(&settings, false, Some(msg));
            set_last_status(&status);
            return Ok(status);
        }
    };

    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let http_state = HttpAppState {
        tool_ctx: Arc::new(ToolContext::Live { app: app.clone() }),
        token: LIVE_TOKEN.clone(),
        require_local_auth: settings.require_local_auth,
        shutdown_rx: shutdown_rx.clone(),
    };
    let router = build_router(http_state);

    let failed_settings = settings.clone();
    let task = tauri::async_runtime::spawn(async move {
        let mut graceful_rx = shutdown_rx;
        let server = axum::serve(listener, router).with_graceful_shutdown(async move {
            let _ = graceful_rx.wait_for(|shutting_down| *shutting_down).await;
        });
        if let Err(err) = server.await {
            let status = McpStatus::from_settings(
                &failed_settings,
                false,
                Some(format!("MCP HTTP server exited with error: {err}")),
            );
            set_last_status(&status);
        }
    });

    runtime.active = Some(ActiveServer {
        port: settings.port,
        shutdown_tx,
        task,
    });

    let status = McpStatus::from_settings(&settings, true, None);
    set_last_status(&status);
    crate::activity_log::log(
        "server",
        "ok",
        format!("MCP Gateway listening on {}", status.endpoint),
    );
    Ok(status)
}

/// Returns true only when MCP Gateway is enabled and `closeToTray` is checked.
pub(crate) fn is_close_to_tray_enabled(app: &AppHandle) -> bool {
    config::load_settings(app)
        .map(|s| s.enabled && s.close_to_tray)
        .unwrap_or(false)
}

#[tauri::command]
pub async fn mcp_get_settings(app: AppHandle) -> Result<McpSettings, String> {
    config::load_settings(&app)
}

#[tauri::command]
pub async fn mcp_save_settings(
    app: AppHandle,
    settings: McpSettings,
) -> Result<McpStatus, String> {
    config::save_settings(&app, &settings)?;
    let status = reload_server(&app).await?;
    crate::tray::update_mcp_status(&app, status.running, status.port);
    if !settings.enabled {
        let port = settings.port;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let ts = tailscale::detect_status(port);
            if ts.funnel_active {
                let _ = tailscale::set_funnel(false, port);
                crate::activity_log::log("server", "info", "Tailscale Funnel :8443 turned off (Local MCP stopped)");
            }
        })
        .await;
    }
    Ok(status)
}

#[tauri::command]
pub async fn mcp_status(app: AppHandle) -> Result<McpStatus, String> {
    let settings = config::load_settings(&app)?;
    let runtime = RUNTIME.lock().await;
    let running = runtime
        .active
        .as_ref()
        .is_some_and(|active| settings.enabled && active.port == settings.port && !active.task.inner().is_finished());

    let error = if running {
        None
    } else {
        LAST_STATUS
            .read()
            .ok()
            .and_then(|guard| guard.as_ref().and_then(|s| s.error.clone()))
    };

    let status = McpStatus::from_settings(&settings, running, error);
    set_last_status(&status);
    Ok(status)
}

#[tauri::command]
pub async fn mcp_get_token() -> Result<String, String> {
    let token = tauri::async_runtime::spawn_blocking(auth::get_or_create_token)
        .await
        .map_err(|err| err.to_string())??;
    set_live_token(&token);
    Ok(token)
}

#[tauri::command]
pub async fn mcp_rotate_token() -> Result<String, String> {
    let token = tauri::async_runtime::spawn_blocking(auth::rotate_token)
        .await
        .map_err(|err| err.to_string())??;
    set_live_token(&token);
    Ok(token)
}

#[tauri::command]
pub async fn mcp_get_oauth_credentials() -> Result<oauth::OAuthClientCredentials, String> {
    let token = mcp_get_token().await?;
    Ok(oauth::derive_static_credentials(&token))
}

#[tauri::command]
pub async fn tailscale_status(app: AppHandle) -> Result<tailscale::TailscaleStatus, String> {
    let settings = config::load_settings(&app)?;
    let port = settings.port;
    tauri::async_runtime::spawn_blocking(move || tailscale::detect_status(port))
        .await
        .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn tailscale_set_funnel(
    app: AppHandle,
    enabled: bool,
) -> Result<tailscale::TailscaleStatus, String> {
    let mut settings = config::load_settings(&app)?;
    if enabled && !settings.enabled {
        settings.enabled = true;
        config::save_settings(&app, &settings)?;
        let status = reload_server(&app).await?;
        crate::tray::update_mcp_status(&app, status.running, status.port);
        if !status.running {
            return Err(status
                .error
                .unwrap_or_else(|| "Could not start Local MCP Gateway before enabling Tailscale".into()));
        }
    }
    let port = settings.port;
    let result = tauri::async_runtime::spawn_blocking(move || tailscale::set_funnel(enabled, port))
        .await
        .map_err(|err| err.to_string())?;
    match &result {
        Ok(ts) if ts.funnel_active => {
            crate::activity_log::log(
                "server",
                "ok",
                format!(
                    "Tailscale Funnel active: {}",
                    ts.public_url.as_deref().unwrap_or(":8443")
                ),
            );
        }
        Ok(_) => {
            crate::activity_log::log("server", "info", "Tailscale Funnel :8443 turned off");
        }
        Err(err) => {
            crate::activity_log::log("server", "error", format!("Tailscale Funnel error: {err}"));
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::OrchestratorState;

    #[test]
    fn http_server_enforces_bearer_auth_and_serves_mcp_over_localhost() {
        tauri::async_runtime::block_on(async {
            let token_value = auth::generate_token();
            let token_store = Arc::new(RwLock::new(token_value.clone()));
            let (shutdown_tx, shutdown_rx) = watch::channel(false);

            let state = HttpAppState {
                tool_ctx: Arc::new(ToolContext::Test {
                    orchestrator: OrchestratorState::new(),
                    allowed_roots: Vec::new(),
                    accounts: json!([]),
                }),
                token: token_store,
                require_local_auth: true,
                shutdown_rx: shutdown_rx.clone(),
            };
            let router = build_router(state);

            let listener = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
                .await
                .unwrap();
            let port = listener.local_addr().unwrap().port();
            let base_url = format!("http://127.0.0.1:{port}");

            let mut graceful_rx = shutdown_rx;
            let server_task = tauri::async_runtime::spawn(async move {
                axum::serve(listener, router)
                    .with_graceful_shutdown(async move {
                        let _ = graceful_rx.wait_for(|v| *v).await;
                    })
                    .await
                    .unwrap();
            });

            let client = reqwest::Client::new();

            // /health does not require auth.
            let health = client.get(format!("{base_url}/health")).send().await.unwrap();
            assert_eq!(health.status(), reqwest::StatusCode::OK);
            let health_json: serde_json::Value =
                serde_json::from_slice(&health.bytes().await.unwrap()).unwrap();
            assert_eq!(health_json["ok"], true);

            // /mcp rejects missing or invalid Bearer tokens.
            let unauth = client
                .post(format!("{base_url}/mcp"))
                .header("content-type", "application/json")
                .body(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

            let wrong_auth = client
                .post(format!("{base_url}/mcp"))
                .header("authorization", "Bearer wrong-token")
                .header("content-type", "application/json")
                .body(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(wrong_auth.status(), reqwest::StatusCode::UNAUTHORIZED);

            let init_resp = client
                .post(format!("{base_url}/mcp"))
                .header("authorization", format!("Bearer {token_value}"))
                .header("content-type", "application/json")
                .body(
                    r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#,
                )
                .send()
                .await
                .unwrap();
            assert_eq!(init_resp.status(), reqwest::StatusCode::OK);
            let init_json: serde_json::Value =
                serde_json::from_slice(&init_resp.bytes().await.unwrap()).unwrap();
            assert_eq!(init_json["result"]["protocolVersion"], "2025-03-26");

            let notif_resp = client
                .post(format!("{base_url}/mcp"))
                .header("authorization", format!("Bearer {token_value}"))
                .header("content-type", "application/json")
                .body(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(notif_resp.status(), reqwest::StatusCode::ACCEPTED);

            let est_resp = client
                .post(format!("{base_url}/mcp"))
                .header("authorization", format!("Bearer {token_value}"))
                .header("content-type", "application/json")
                .body(
                    r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"flow_estimate_cost","arguments":{"model":"Omni 1.2 Flash","quality":"360p","duration":6}}}"#,
                )
                .send()
                .await
                .unwrap();
            assert_eq!(est_resp.status(), reqwest::StatusCode::OK);
            let est_json: serde_json::Value =
                serde_json::from_slice(&est_resp.bytes().await.unwrap()).unwrap();
            let text = est_json["result"]["content"][0]["text"].as_str().unwrap();
            let payload: serde_json::Value = serde_json::from_str(text).unwrap();
            assert_eq!(payload["estimatedCreditsPerVideo"], 6);

            // GET /mcp without SSE Accept header returns 405 Method Not Allowed.
            let get_no_sse = client
                .get(format!("{base_url}/mcp"))
                .header("authorization", format!("Bearer {token_value}"))
                .send()
                .await
                .unwrap();
            assert_eq!(get_no_sse.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);

            let _ = shutdown_tx.send(true);
            tokio::time::timeout(Duration::from_secs(3), server_task)
                .await
                .unwrap()
                .unwrap();
        });
    }

    #[test]
    fn http_server_allows_direct_localhost_without_auth_while_protecting_remote_and_browser_traffic() {
        tauri::async_runtime::block_on(async {
            let token_value = auth::generate_token();
            let token_store = Arc::new(RwLock::new(token_value.clone()));
            let (shutdown_tx, shutdown_rx) = watch::channel(false);

            let state = HttpAppState {
                tool_ctx: Arc::new(ToolContext::Test {
                    orchestrator: OrchestratorState::new(),
                    allowed_roots: Vec::new(),
                    accounts: json!([]),
                }),
                token: token_store,
                require_local_auth: false,
                shutdown_rx: shutdown_rx.clone(),
            };
            let router = build_router(state);

            let listener = tokio::net::TcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
                .await
                .unwrap();
            let port = listener.local_addr().unwrap().port();
            let base_url = format!("http://127.0.0.1:{port}");

            let mut graceful_rx = shutdown_rx;
            let server_task = tauri::async_runtime::spawn(async move {
                axum::serve(listener, router)
                    .with_graceful_shutdown(async move {
                        let _ = graceful_rx.wait_for(|v| *v).await;
                    })
                    .await
                    .unwrap();
            });

            let client = reqwest::Client::new();

            // Direct local client (Antigravity, OpenCode, Cursor) succeeds with zero headers
            let local_ping = client
                .post(format!("{base_url}/mcp"))
                .header("content-type", "application/json")
                .body(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(local_ping.status(), reqwest::StatusCode::OK);

            // Direct localhost returns 404 on OAuth discovery so local clients never prompt for OAuth codes
            let local_oauth = client
                .get(format!("{base_url}/.well-known/oauth-protected-resource"))
                .send()
                .await
                .unwrap();
            assert_eq!(local_oauth.status(), reqwest::StatusCode::NOT_FOUND);

            // Remote Tailscale Funnel traffic without Bearer token is still rejected (401)
            let remote_unauth = client
                .post(format!("{base_url}/mcp"))
                .header("content-type", "application/json")
                .header("x-forwarded-host", "node.tailnet.ts.net")
                .header("x-forwarded-proto", "https")
                .header("tailscale-funnel-request", "?1")
                .body(r#"{"jsonrpc":"2.0","id":2,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(remote_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

            // Remote Tailscale Funnel traffic still receives OAuth 2.1 discovery metadata (200)
            let remote_oauth = client
                .get(format!("{base_url}/.well-known/oauth-protected-resource"))
                .header("x-forwarded-host", "node.tailnet.ts.net")
                .header("x-forwarded-proto", "https")
                .header("tailscale-funnel-request", "?1")
                .send()
                .await
                .unwrap();
            assert_eq!(remote_oauth.status(), reqwest::StatusCode::OK);

            // Remote Tailscale Funnel traffic with valid Bearer token succeeds
            let remote_authed = client
                .post(format!("{base_url}/mcp"))
                .header("content-type", "application/json")
                .header("x-forwarded-host", "node.tailnet.ts.net")
                .header("authorization", format!("Bearer {token_value}"))
                .body(r#"{"jsonrpc":"2.0","id":3,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(remote_authed.status(), reqwest::StatusCode::OK);

            // Browser cross-origin requests on localhost without Bearer token are rejected (401)
            let browser_csrf = client
                .post(format!("{base_url}/mcp"))
                .header("content-type", "application/json")
                .header("origin", "https://evil.example")
                .body(r#"{"jsonrpc":"2.0","id":4,"method":"ping"}"#)
                .send()
                .await
                .unwrap();
            assert_eq!(browser_csrf.status(), reqwest::StatusCode::UNAUTHORIZED);

            let _ = shutdown_tx.send(true);
            tokio::time::timeout(Duration::from_secs(3), server_task)
                .await
                .unwrap()
                .unwrap();
        });
    }
}
