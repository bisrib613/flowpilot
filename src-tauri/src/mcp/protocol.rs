use serde::Deserialize;
use serde_json::{json, Value};

use super::tools::{self, ToolCallOutcome, ToolContext};

pub(crate) const PROTOCOL_2025_03_26: &str = "2025-03-26";
pub(crate) const PROTOCOL_2024_11_05: &str = "2024-11-05";

const ERR_PARSE: i64 = -32700;
const ERR_INVALID_REQUEST: i64 = -32600;
const ERR_METHOD_NOT_FOUND: i64 = -32601;
const ERR_INVALID_PARAMS: i64 = -32602;
const ERR_RESOURCE_NOT_FOUND: i64 = -32002;

#[derive(Debug, PartialEq)]
pub(crate) enum HttpRpcOutput {
    // 202 Accepted for JSON-RPC notifications or batches with no request IDs.
    Accepted,
    // 200 OK JSON-RPC response payload.
    Json(Value),
    // 400 Bad Request for malformed JSON envelopes.
    BadRequest(Value),
}

#[derive(Deserialize)]
struct JsonRpcEnvelope {
    jsonrpc: Option<String>,
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    params: Option<Value>,
}

fn rpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn rpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        },
    })
}

pub(crate) async fn handle_http_payload(ctx: &ToolContext, body: &[u8]) -> HttpRpcOutput {
    let parsed: Value = match serde_json::from_slice(body) {
        Ok(val) => val,
        Err(err) => {
            return HttpRpcOutput::BadRequest(rpc_err(
                Value::Null,
                ERR_PARSE,
                format!("Invalid JSON payload: {err}"),
            ));
        }
    };

    match parsed {
        Value::Object(_) => match handle_single_message(ctx, parsed).await {
            Some(response) => HttpRpcOutput::Json(response),
            None => HttpRpcOutput::Accepted,
        },
        Value::Array(items) => {
            if items.is_empty() {
                return HttpRpcOutput::BadRequest(rpc_err(
                    Value::Null,
                    ERR_INVALID_REQUEST,
                    "JSON-RPC batch cannot be empty.",
                ));
            }
            let mut responses = Vec::new();
            for item in items {
                if let Some(resp) = handle_single_message(ctx, item).await {
                    responses.push(resp);
                }
            }
            if responses.is_empty() {
                HttpRpcOutput::Accepted
            } else {
                HttpRpcOutput::Json(Value::Array(responses))
            }
        }
        _ => HttpRpcOutput::BadRequest(rpc_err(
            Value::Null,
            ERR_INVALID_REQUEST,
            "JSON-RPC payload must be an object or array.",
        )),
    }
}

pub(crate) async fn handle_single_message(ctx: &ToolContext, raw: Value) -> Option<Value> {
    let envelope: JsonRpcEnvelope = match serde_json::from_value(raw) {
        Ok(env) => env,
        Err(err) => {
            return Some(rpc_err(
                Value::Null,
                ERR_INVALID_REQUEST,
                format!("Invalid JSON-RPC request: {err}"),
            ));
        }
    };

    let has_id = envelope.id.is_some();
    let id = envelope.id.unwrap_or(Value::Null);

    if envelope.jsonrpc.as_deref() != Some("2.0") {
        return Some(rpc_err(
            id,
            ERR_INVALID_REQUEST,
            "Field 'jsonrpc' must be '2.0'.",
        ));
    }

    let Some(method) = envelope.method.as_deref() else {
        // JSON-RPC response object (no method) requires no reply.
        return None;
    };

    if !has_id {
        // Notification (e.g. notifications/initialized, notifications/cancelled).
        let _ = dispatch_notification(method);
        return None;
    }

    if matches!(id, Value::Bool(_) | Value::Array(_) | Value::Object(_)) {
        return Some(rpc_err(
            Value::Null,
            ERR_INVALID_REQUEST,
            "JSON-RPC 'id' must be a string, number, or null.",
        ));
    }

    let params = envelope.params.unwrap_or(Value::Null);
    match dispatch_request(ctx, method, params).await {
        Ok(result) => Some(rpc_ok(id, result)),
        Err((code, msg)) => Some(rpc_err(id, code, msg)),
    }
}

fn dispatch_notification(method: &str) -> Result<(), ()> {
    match method {
        "notifications/initialized" | "notifications/cancelled" => Ok(()),
        _ => Ok(()),
    }
}

async fn dispatch_request(
    ctx: &ToolContext,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    match method {
        "initialize" => handle_initialize(params),
        "notifications/initialized" => Ok(json!({})),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools::list_tools() })),
        "tools/call" => handle_tools_call(ctx, params).await,
        "resources/list" => Ok(json!({ "resources": tools::list_resources() })),
        "resources/read" => handle_resources_read(params),
        other => Err((ERR_METHOD_NOT_FOUND, format!("Method not found: {other}"))),
    }
}

fn handle_initialize(params: Value) -> Result<Value, (i64, String)> {
    let requested_version = match params.get("protocolVersion") {
        None | Some(Value::Null) => None,
        Some(Value::String(v)) => Some(v.as_str()),
        Some(_) => {
            return Err((
                ERR_INVALID_PARAMS,
                "params.protocolVersion must be a string.".into(),
            ));
        }
    };

    let negotiated_version = match requested_version {
        Some(PROTOCOL_2024_11_05) => PROTOCOL_2024_11_05,
        _ => PROTOCOL_2025_03_26,
    };

    Ok(json!({
        "protocolVersion": negotiated_version,
        "capabilities": {
            "tools": {
                "listChanged": false
            },
            "resources": {
                "subscribe": false,
                "listChanged": false
            }
        },
        "serverInfo": {
            "name": "flowpilot-mcp",
            "version": env!("CARGO_PKG_VERSION")
        },
        "instructions": concat!(
            "Flowpilot MCP Gateway (Windows desktop WebView2 & media automation).\n",
            "1. Discovery & Studio UI: Call `service_list_profiles` first to get valid profile IDs (including `bulkExcluded` on `flow` profiles; never invent IDs), and call `files_list` (`{}`) to inspect `allowed_folders` and the default Download Folder before passing file paths. Call `flowpilot_studio` (`{}`) when the user wants an interactive dashboard for profiles, live job progress, active browser leases, or Flow credit calculation.\n",
            "2. Async Video Jobs (`flow_run_bulk`, `flow_run_motion`, `bulk_set_excluded_profiles`, `bulk_set_stop_episode`): Video jobs start in the background and return `jobId` immediately (`flow_run_bulk` also returns `episodeCount`, `outputDir`, and `projectDir`). Poll `job_status` (`job_id`) for live `outputDir`, per-episode `outputPaths`, and terminal `status` (`done`, `error`, or `cancelled`), then use `files_list` / `files_read_media` to retrieve outputs. Before building an inline `project` for `flow_run_bulk`, read resource `flowpilot://templates/bulk-project.json` (single-video `videos[]`) or `flowpilot://templates/bulk-drama.json` (multi-episode Short Drama `episodes[]`). Use `selected_clips` (e.g. `[\"3:2\"]`) with `force_regenerate: true` for surgical clip revisions, `bulk_set_excluded_profiles` or `exclude_profile_ids` to skip Flow profiles during failover, and `bulk_set_stop_episode` to stop cleanly after a specific episode.\n",
            "3. Chat vs Browser Tools: Use `chatgpt_prompt` and `claude_prompt` for prompt-response turns (with `conversation_url`, `new_chat`, rate-limit failover, and clean Markdown extraction). Use `browser_open` -> `browser_snapshot` -> `browser_click`/`browser_type` -> `browser_close` for interactive UI workflows; Flowpilot has no default service, so always pass an explicit `service` (`flow`, `chatgpt`, `claude`, `gemini`, `aistudio`, `dola`, `leonardo`, `migoo`, `suno`, `pinterest`, `threads`, `facebook`, `shopee`, `tiktok`, `youtube`).\n",
            "3b. Facebook Pages: To post on a Facebook Page, call `facebook_pages` and then `facebook_post` (text, link, 1-10 photos or one video, optional `schedule_at`); it uses the official Graph API without a browser lease. To explore a Page, `facebook_posts` lists recent or scheduled posts; `facebook_post_update` edits text, publishes now or reschedules; `facebook_post_delete` deletes (confirm with the user first). Each result has a `url` the user can open. Personal timelines and Groups are not supported by that API; use browser tools with service `facebook` for those.\n",
            "3c. Image batches: `flow_run_batch` generates many images (items with prompt, reference_images, filename stem) in one job reusing one browser and Flow project; it returns `jobId` like the video jobs, and `job_status` lists each saved image in `outputPaths`.\n",
            "4. Profile Leases: An open `browser_open` session locks `(service, profile_id)` until `browser_close` (or 10m idle timeout). Always call `browser_close` when finished so `flow_run_bulk`, `flow_run_motion`, or chat tools can use that profile."
        )
    }))
}

#[derive(Deserialize)]
struct ToolCallParams {
    name: String,
    #[serde(default)]
    arguments: Option<Value>,
}

async fn handle_tools_call(ctx: &ToolContext, params: Value) -> Result<Value, (i64, String)> {
    let parsed: ToolCallParams = serde_json::from_value(params)
        .map_err(|err| (ERR_INVALID_PARAMS, format!("Invalid tools/call params: {err}")))?;
    let name = parsed.name.trim();
    if name.is_empty() {
        return Err((ERR_INVALID_PARAMS, "Tool name cannot be empty.".into()));
    }

    let args = parsed.arguments.unwrap_or_else(|| json!({}));
    match tools::call_tool(ctx, name, args).await {
        ToolCallOutcome::Success(val) => {
            let text = serde_json::to_string_pretty(&val)
                .map_err(|err| (-32603, err.to_string()))?;
            if val.is_object() {
                Ok(json!({
                    "content": [{ "type": "text", "text": text }],
                    "structuredContent": val,
                    "isError": false
                }))
            } else {
                Ok(json!({
                    "content": [{ "type": "text", "text": text }],
                    "isError": false
                }))
            }
        }
        ToolCallOutcome::SuccessStructured { summary, structured } => Ok(json!({
            "content": [{ "type": "text", "text": summary }],
            "structuredContent": structured,
            "isError": false
        })),
        ToolCallOutcome::SuccessWithImage {
            meta,
            mime_type,
            base64_data,
        } => {
            let text = serde_json::to_string_pretty(&meta)
                .map_err(|err| (-32603, err.to_string()))?;
            Ok(json!({
                "content": [
                    { "type": "image", "data": base64_data, "mimeType": mime_type },
                    { "type": "text", "text": text }
                ],
                "isError": false
            }))
        }
        ToolCallOutcome::SuccessWithResource {
            meta,
            uri,
            mime_type,
            base64_blob,
        } => {
            let text = serde_json::to_string_pretty(&meta)
                .map_err(|err| (-32603, err.to_string()))?;
            Ok(json!({
                "content": [
                    {
                        "type": "resource",
                        "resource": {
                            "uri": uri,
                            "mimeType": mime_type,
                            "blob": base64_blob
                        }
                    },
                    { "type": "text", "text": text }
                ],
                "isError": false
            }))
        }
        ToolCallOutcome::ToolError(msg) => Ok(json!({
            "content": [{ "type": "text", "text": msg }],
            "isError": true
        })),
        ToolCallOutcome::UnknownTool(unknown) => Err((
            ERR_INVALID_PARAMS,
            format!("Unknown tool: {unknown}"),
        )),
    }
}

#[derive(Deserialize)]
struct ResourceReadParams {
    uri: String,
}

fn handle_resources_read(params: Value) -> Result<Value, (i64, String)> {
    let parsed: ResourceReadParams = serde_json::from_value(params).map_err(|err| {
        (
            ERR_INVALID_PARAMS,
            format!("Invalid resources/read params: {err}"),
        )
    })?;
    let content = tools::read_resource(&parsed.uri)
        .map_err(|msg| (ERR_RESOURCE_NOT_FOUND, msg))?;
    Ok(json!({
        "contents": [content]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::orchestrator::OrchestratorState;

    fn ctx() -> ToolContext {
        ToolContext::Test {
            orchestrator: OrchestratorState::new(),
            allowed_roots: Vec::new(),
            accounts: json!([]),
        }
    }

    #[test]
    fn initialize_supports_2025_03_26_and_2024_11_05_and_notifications() {
        tauri::async_runtime::block_on(async {
            let c = ctx();

            let req_2025 = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": { "name": "test-client", "version": "1.0" }
                }
            }))
            .unwrap();
            let HttpRpcOutput::Json(resp_2025) = handle_http_payload(&c, &req_2025).await else {
                panic!("expected Json response");
            };
            assert_eq!(resp_2025["id"], 1);
            assert_eq!(resp_2025["result"]["protocolVersion"], "2025-03-26");
            assert_eq!(resp_2025["result"]["serverInfo"]["name"], "flowpilot-mcp");
            assert!(resp_2025["result"]["capabilities"]["tools"].is_object());
            assert!(resp_2025["result"]["capabilities"]["resources"].is_object());

            let req_2024 = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": "init-2",
                "method": "initialize",
                "params": { "protocolVersion": "2024-11-05" }
            }))
            .unwrap();
            let HttpRpcOutput::Json(resp_2024) = handle_http_payload(&c, &req_2024).await else {
                panic!("expected Json response");
            };
            assert_eq!(resp_2024["id"], "init-2");
            assert_eq!(resp_2024["result"]["protocolVersion"], "2024-11-05");

            let notif = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "method": "notifications/initialized"
            }))
            .unwrap();
            assert_eq!(
                handle_http_payload(&c, &notif).await,
                HttpRpcOutput::Accepted
            );

            let ping = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "ping"
            }))
            .unwrap();
            let HttpRpcOutput::Json(ping_resp) = handle_http_payload(&c, &ping).await else {
                panic!("expected Json response");
            };
            assert_eq!(ping_resp["result"], json!({}));
        });
    }

    #[test]
    fn tools_list_exposes_all_expected_tools() {
        tauri::async_runtime::block_on(async {
            let c = ctx();
            let req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/list"
            }))
            .unwrap();
            let HttpRpcOutput::Json(resp) = handle_http_payload(&c, &req).await else {
                panic!("expected Json response");
            };
            let tools = resp["result"]["tools"].as_array().unwrap();
            let names: Vec<&str> = tools
                .iter()
                .map(|t| t["name"].as_str().unwrap())
                .collect();
            assert_eq!(
                names,
                vec![
                    "flowpilot_studio",
                    "app_studio_state",
                    "service_list_profiles",
                    "job_status",
                    "job_cancel",
                    "flow_estimate_cost",
                    "flow_run_bulk",
                    "bulk_set_excluded_profiles",
                    "bulk_set_stop_episode",
                    "flow_run_motion",
                    "flow",
                    "flow_run_batch",
                    "chatgpt_prompt",
                    "claude_prompt",
                    "browser_open",
                    "browser_navigate",
                    "browser_snapshot",
                    "browser_screenshot",
                    "browser_click",
                    "browser_type",
                    "browser_press_key",
                    "browser_scroll",
                    "browser_wait",
                    "browser_eval",
                    "browser_upload",
                    "browser_close",
                    "files_list",
                    "files_read",
                    "files_write",
                    "files_read_media",
                    "files_save_media",
                    "files_mkdir",
                    "files_move",
                    "files_delete",
                    "facebook_pages",
                    "facebook_post",
                    "facebook_posts",
                    "facebook_post_update",
                    "facebook_post_delete",
                    "pinterest_pin",
                ]
            );
            let studio_tool = tools.iter().find(|t| t["name"] == "flowpilot_studio").unwrap();
            assert_eq!(studio_tool["_meta"]["ui"]["resourceUri"], "ui://flowpilot/studio.html");
            assert_eq!(
                studio_tool["_meta"]["com.google.antigravity/ui"]["entrypoints"]
                    .as_array()
                    .unwrap()
                    .len(),
                2
            );
            let app_only = tools.iter().find(|t| t["name"] == "app_studio_state").unwrap();
            assert_eq!(app_only["_meta"]["ui"]["visibility"], json!(["app"]));
            let excl_tool = tools
                .iter()
                .find(|t| t["name"] == "bulk_set_excluded_profiles")
                .unwrap();
            assert_eq!(excl_tool["_meta"]["ui"]["visibility"], json!(["model", "app"]));
            let stop_tool = tools
                .iter()
                .find(|t| t["name"] == "bulk_set_stop_episode")
                .unwrap();
            assert_eq!(stop_tool["_meta"]["ui"]["visibility"], json!(["model", "app"]));
            for tool in tools {
                let tool_name = tool["name"].as_str().unwrap();
                let desc = tool["description"].as_str().unwrap_or("");
                assert!(!desc.trim().is_empty(), "tool {tool_name} missing description");
                assert!(tool["inputSchema"].is_object());
                assert_eq!(tool["inputSchema"]["type"], "object");
                if let Some(props) = tool["inputSchema"]["properties"].as_object() {
                    for (prop_name, prop_schema) in props {
                        let pdesc = prop_schema["description"].as_str().unwrap_or("");
                        assert!(
                            !pdesc.trim().is_empty(),
                            "property {tool_name}.{prop_name} missing description"
                        );
                    }
                }
            }
        });
    }

    #[test]
    fn resources_list_and_read_return_clean_empty_bulk_template() {
        tauri::async_runtime::block_on(async {
            let c = ctx();
            let list_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "resources/list"
            }))
            .unwrap();
            let HttpRpcOutput::Json(list_resp) = handle_http_payload(&c, &list_req).await else {
                panic!("expected Json response");
            };
            let resources = list_resp["result"]["resources"].as_array().unwrap();
            assert_eq!(resources.len(), 3);
            assert_eq!(resources[0]["uri"], "flowpilot://templates/bulk-project.json");
            assert_eq!(resources[1]["uri"], "flowpilot://templates/bulk-drama.json");
            assert_eq!(resources[2]["uri"], "ui://flowpilot/studio.html");
            assert_eq!(resources[2]["mimeType"], "text/html;profile=mcp-app");

            let read_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "resources/read",
                "params": { "uri": "flowpilot://templates/bulk-project.json" }
            }))
            .unwrap();
            let HttpRpcOutput::Json(read_resp) = handle_http_payload(&c, &read_req).await else {
                panic!("expected Json response");
            };
            let contents = read_resp["result"]["contents"].as_array().unwrap();
            assert_eq!(contents.len(), 1);
            assert_eq!(contents[0]["mimeType"], "application/json");
            assert_eq!(
                contents[0]["text"],
                r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}"#
            );

            let drama_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 23,
                "method": "resources/read",
                "params": { "uri": "flowpilot://templates/bulk-drama.json" }
            }))
            .unwrap();
            let HttpRpcOutput::Json(drama_resp) = handle_http_payload(&c, &drama_req).await else {
                panic!("expected Json response");
            };
            let drama_contents = drama_resp["result"]["contents"].as_array().unwrap();
            assert_eq!(drama_contents.len(), 1);
            assert_eq!(drama_contents[0]["mimeType"], "application/json");
            assert_eq!(
                drama_contents[0]["text"],
                r#"{"project_name":"","assets":[{"filename":"","prompt":""}],"episodes":[{"episode":1,"title":"","videos":[{"scene":1,"assets":[],"duration":null,"prompt":""}]}]}"#
            );

            let app_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "resources/read",
                "params": { "uri": "ui://flowpilot/studio.html" }
            }))
            .unwrap();
            let HttpRpcOutput::Json(app_resp) = handle_http_payload(&c, &app_req).await else {
                panic!("expected Json response");
            };
            let app_contents = app_resp["result"]["contents"].as_array().unwrap();
            assert_eq!(app_contents[0]["mimeType"], "text/html;profile=mcp-app");
            let html = app_contents[0]["text"].as_str().unwrap();
            assert!(html.contains("<!doctype html>"));
            assert!(html.len() < 10 * 1024 * 1024);
        });
    }

    #[test]
    fn tools_call_flow_estimate_cost_returns_structured_result() {
        tauri::async_runtime::block_on(async {
            let c = ctx();
            let req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "flow_estimate_cost",
                    "arguments": {
                        "model": "Veo 3.1 - Lite",
                        "quality": "720p",
                        "video_count": 4
                    }
                }
            }))
            .unwrap();
            let HttpRpcOutput::Json(resp) = handle_http_payload(&c, &req).await else {
                panic!("expected Json response");
            };
            assert_eq!(resp["result"]["isError"], false);
            assert_eq!(resp["result"]["structuredContent"]["estimatedCreditsPerVideo"], 10);
            assert_eq!(resp["result"]["structuredContent"]["totalEstimatedCredits"], 40);
            let text = resp["result"]["content"][0]["text"].as_str().unwrap();
            let parsed: Value = serde_json::from_str(text).unwrap();
            assert_eq!(parsed["estimatedCreditsPerVideo"], 10);
            assert_eq!(parsed["totalEstimatedCredits"], 40);

            let studio_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 32,
                "method": "tools/call",
                "params": { "name": "flowpilot_studio", "arguments": {} }
            }))
            .unwrap();
            let HttpRpcOutput::Json(studio_resp) = handle_http_payload(&c, &studio_req).await else {
                panic!("expected Json response");
            };
            assert_eq!(studio_resp["result"]["isError"], false);
            assert_eq!(studio_resp["result"]["structuredContent"]["view"], "studio");
            assert_eq!(studio_resp["result"]["structuredContent"]["tab"], "profiles");

            let bad_req = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 31,
                "method": "tools/call",
                "params": { "name": "does_not_exist", "arguments": {} }
            }))
            .unwrap();
            let HttpRpcOutput::Json(bad_resp) = handle_http_payload(&c, &bad_req).await else {
                panic!("expected Json response");
            };
            assert_eq!(bad_resp["error"]["code"], ERR_INVALID_PARAMS);
        });
    }
}
