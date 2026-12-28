use tauri::Manager;
#[cfg(windows)]
mod ffmpeg;
use std::time::Duration;
use tauri::Emitter;

mod account_store;
mod activity_log;
mod atomic_store;
mod prompt_store;
mod google_relogin;
mod flow_auto_login;
mod name_generator;
mod facebook_pages;
mod affiliate;
mod webview_manager;
mod webview_setup;
mod webview_health;
mod native_downloads;
mod download_settings;
mod diagnostics;
mod automation_bridge;
mod automation;
mod tray;
mod orchestrator;
mod mcp;
#[cfg(all(windows, feature = "diag"))]
mod webview_diagnostics;

async fn run_on_ui_thread<F, T>(app: &tauri::AppHandle, operation: F) -> Result<T, String>
where
    F: FnOnce() -> Result<T, String> + Send + 'static,
    T: Send + 'static,
{
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        // A timeout drops the receiver. Do not execute abandoned UI work later
        // and let an old hide/open overtake a newer workspace activation.
        if sender.is_closed() { return; }
        let _ = sender.send(operation());
    })
    .map_err(|e| e.to_string())?;
    // This cancels work that has not started; it cannot interrupt a running
    // native COM call or roll back its side effects.
    tokio::time::timeout(Duration::from_secs(30), receiver)
        .await
        .map_err(|_| "WebView operation timed out".to_string())?
        .map_err(|_| "WebView operation was not completed".to_string())?
}

#[tauri::command]
async fn show_workspace(
    app: tauri::AppHandle,
    account_id: String,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || {
        webview_manager::open(&operation_app, account_id, service, x, y, width, height)
    })
    .await
}

#[tauri::command]
async fn prepare_workspace(app: tauri::AppHandle, account_id: String, service: String,
    x: f64, y: f64, width: f64, height: f64) -> Result<u64, String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || webview_manager::prepare_workspace(&operation_app, account_id, service, x, y, width, height)).await
}

#[tauri::command]
async fn close_profiles(app: tauri::AppHandle, service: String, account_ids: Vec<String>) -> Result<Vec<String>, String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || webview_manager::close_profiles(&operation_app, service, account_ids)).await
}

#[tauri::command]
async fn close_workspaces(app: tauri::AppHandle, service: Option<String>, account_id: Option<String>) -> Result<(), String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || webview_manager::close_workspaces(&operation_app, service, account_id)).await
}

#[tauri::command]
async fn hide_workspace(
    app: tauri::AppHandle,
    account_id: Option<String>,
    service: Option<String>,
) -> Result<(), String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || {
        webview_manager::hide(&operation_app, account_id, service)
    })
    .await
}

#[tauri::command]
async fn resize_workspace(
    app: tauri::AppHandle,
    account_id: String,
    service: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || {
        webview_manager::resize(&operation_app, account_id, service, x, y, width, height)
    })
    .await
}

#[tauri::command]
async fn navigate_service_bookmark(
    app: tauri::AppHandle,
    account_id: String,
    service: String,
    url: String,
) -> Result<(), String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || {
        webview_manager::navigate_service_bookmark(&operation_app, account_id, service, url)
    })
    .await
}

#[tauri::command]
async fn remove_workspace_account(
    app: tauri::AppHandle,
    account_id: String,
    service: String,
) -> Result<bool, String> {
    let operation_app = app.clone();
    run_on_ui_thread(&app, move || {
        webview_manager::remove(&operation_app, account_id, service)
    })
    .await
}

#[tauri::command]
async fn clear_workspace_cache(
    app: tauri::AppHandle,
    account_id: String,
    service: String,
) -> Result<(), String> {
    let operation_app = app.clone();
    let receiver = run_on_ui_thread(&app, move || {
        webview_manager::begin_clear_disk_cache(&operation_app, account_id, service)
    })
    .await?;
    let Some(receiver) = receiver else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv_timeout(Duration::from_secs(30))
            .map_err(|_| "Cache clear operation timed out".to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}


#[derive(PartialEq, Eq, Debug, Clone, Copy)]
enum FlowLocation { Landing, Working, GoogleAuth, VerificationSkipped, Unknown }

fn flow_location(raw: &str) -> FlowLocation {
    let Ok(url) = tauri::Url::parse(raw) else { return FlowLocation::Unknown };
    if url.scheme() != "https" { return FlowLocation::Unknown; }
    // Skip CAPTCHA and non-password Google verification challenges.
    // /challenge/pwd is the ordinary password step and must remain permitted.
    let path = url.path().to_ascii_lowercase();
    let other_challenge = path.contains("/challenge/") && !path.contains("/challenge/pwd");
    if url.host_str() == Some("accounts.google.com") &&
        (path.contains("recaptcha") || path.contains("captcha") ||
         path.contains("/sorry") || other_challenge) {
        return FlowLocation::VerificationSkipped;
    }
    if matches!(url.host_str(), Some("www.google.com" | "google.com")) &&
        (path.contains("recaptcha") || path.contains("/sorry")) {
        return FlowLocation::VerificationSkipped;
    }
    if url.host_str() == Some("accounts.google.com") { return FlowLocation::GoogleAuth; }
    if url.host_str() != Some("flow.google.com") { return FlowLocation::Unknown; }
    match url.path() {
        "/about" => FlowLocation::Landing,
        "/" => FlowLocation::Working,
        path if path.starts_with("/project/") || path.starts_with("/library") => FlowLocation::Working,
        _ => FlowLocation::Unknown,
    }
}

#[tauri::command]
async fn check_flow_profile(app: tauri::AppHandle, account_id: String) -> Result<&'static str, String> {
    if !google_relogin::google_relogin_status()? {
        return Err("Enable Google Flow auto re-login in Settings first".into());
    }
    let start_app = app.clone();
    let start_id = account_id.clone();
    let Some(workspace) = run_on_ui_thread(&app, move || {
        webview_manager::begin_flow_profile_check(&start_app, start_id)
    }).await? else {
        return Ok("no_previous_session");
    };

    let result = async {
        let mut landing_seen = false;
        let mut working_ticks = 0_u32;
        let mut last_location = FlowLocation::Unknown;
        for attempt in 0..22 {
            tokio::time::sleep(Duration::from_millis(1000)).await;
            let poll_app = app.clone();
            let poll_id = account_id.clone();
            let url = run_on_ui_thread(&app, move || {
                webview_manager::poll_flow_profile_check(&poll_app, poll_id)
            }).await?;
            let location = flow_location(&url);
            match location {
                FlowLocation::Working if attempt >= 7 => {
                    working_ticks += 1;
                    if working_ticks >= 3 { return Ok("signed_in"); }
                }
                FlowLocation::VerificationSkipped => return Ok("verification_skipped"),
                FlowLocation::Landing => {
                    working_ticks = 0;
                    if !landing_seen {
                        landing_seen = true;
                        let click_app = app.clone();
                        let click_id = account_id.clone();
                        run_on_ui_thread(&app, move || {
                            webview_manager::click_flow_relogin_entry(&click_app, click_id)
                        }).await?;
                    }
                }
                _ => { working_ticks = 0; }
            }
            last_location = location;
        }
        if landing_seen { Ok("relogin_unconfirmed") }
        else if last_location == FlowLocation::GoogleAuth { Ok("google_auth_pending") }
        else { Ok("unknown") }
    }.await;
    // A temporary check WebView is never retained across profiles.
    // A user-opened view remains intact.
    let finish_app = app.clone();
    let cleanup = run_on_ui_thread(&app, move || {
        webview_manager::finish_flow_profile_check(&finish_app, workspace)
    }).await;
    match (result, cleanup) {
        (Ok(status), Ok(())) => Ok(status),
        (Err(error), _) => Err(error),
        (_, Err(error)) => Err(error),
    }
}

// A single command owns one destination's OAuth attempt. The frontend awaits it
// before starting the next account, so shared Flow sessions are never raced.
#[tauri::command]
async fn run_bulk_shared_login(
    app: tauri::AppHandle, account_id: String, service: String, local_name: Option<String>,
) -> Result<&'static str, String> {
    let source_accounts = account_store::load_accounts(app.clone())?
        .ok_or("Account storage unavailable")?;
    let linked = source_accounts.as_array()
        .and_then(|rows| rows.iter().find(|row|
            row.get("id").and_then(|v| v.as_str()) == Some(account_id.as_str()) &&
            row.get("service").and_then(|v| v.as_str()) == Some(service.as_str())
        )).ok_or("Destination account not found")?;
    let profile_name = linked.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let flow_id = linked.get("flowSessionId").and_then(|v| v.as_str())
        .ok_or("Destination is not linked to a Flow profile")?;
    let expected_email = source_accounts.as_array().and_then(|rows| rows.iter().find(|row|
        row.get("id").and_then(|v| v.as_str()) == Some(flow_id) &&
        row.get("service").and_then(|v| v.as_str()).unwrap_or("flow") == "flow"
    )).and_then(|row| row.get("email")).and_then(|v| v.as_str())
        .unwrap_or("").to_string();

    let start_app = app.clone();
    let start_id = account_id.clone();
    let start_service = service.clone();
    let workspace = run_on_ui_thread(&app, move || {
        webview_manager::begin_bulk_shared_login(&start_app, start_id, start_service)
    }).await?;

    let result = async {
        let mut service_google_clicked = false;
        let mut saw_entry = false;
        let mut consent_pending = false;
        let mut saw_consent = false;
        let mut signup_name_ready = false;
        let mut signup_name: Option<String> = None;
        // A first-time Google OAuth consent needs a human click. Keep polling
        // rather than closing the dialog while the user reads the permission.
        for attempt in 0..120 {
            // Keep the original short timeout if no consent is involved.
            if attempt >= 35 && !saw_consent { break; }
            tokio::time::sleep(Duration::from_secs(1)).await;
            let poll_app = app.clone();
            let poll_id = account_id.clone();
            let poll_service = service.clone();
            let email = expected_email.clone();
            let name = profile_name.clone();
            let generated_name = signup_name.clone();
            let responses = run_on_ui_thread(&app, move || {
                webview_manager::evaluate_bulk_shared_login(
                    &poll_app, poll_id, poll_service, email, name, generated_name, signup_name_ready, !service_google_clicked,
                )
            }).await?;
            let mut signals = Vec::new();
            for receiver in responses {
                let raw = tauri::async_runtime::spawn_blocking(move ||
                    receiver.recv_timeout(Duration::from_secs(3)).ok()
                ).await.map_err(|error| error.to_string())?;
                if let Some(raw) = raw {
                    // eval_with_callback serializes the returned JavaScript value.
                    if let Ok(signal) = serde_json::from_str::<String>(&raw) {
                        signals.push(signal);
                    }
                }
            }
            // Prefer success over a stale popup. Otherwise fail closed on
            // Google session loss or an unrecognized chooser.
            if signals.iter().any(|s| s == "signed_in") { return Ok("signed_in"); }
            consent_pending = signals.iter().any(|s| s == "consent_required");
            if consent_pending && !saw_consent {
                saw_consent = true;
                // No emails, Google page text, tokens or credentials are sent.
                let _ = app.emit_to("main", "flowpilot-bulk-login-action", serde_json::json!({
                    "accountId": account_id,
                    "status": "consent_required"
                }));
            }
            if signals.iter().any(|s| s == "signup_name_required") && !signup_name_ready {
                signup_name = name_generator::random_indonesian_name(local_name.as_deref()).await;
                signup_name_ready = true;
                continue;
            }
            if signals.iter().any(|s| s == "invalid_session") { return Ok("invalid_session"); }
            if signals.iter().any(|s| s == "verification_required") { return Ok("verification_required"); }
            if signals.iter().any(|s| s == "signup_required") { return Ok("signup_required"); }
            if signals.iter().any(|s| s == "onboarding_required") { return Ok("onboarding_required"); }
            if signals.iter().any(|s| s == "reauth_required") { return Ok("reauth_required"); }
            if signals.iter().any(|s| s == "needs_attention") { return Ok("needs_attention"); }
            if signals.iter().any(|s| s == "google_clicked") {
                service_google_clicked = true;
            }
            if signals.iter().any(|s| matches!(s.as_str(), "entry_clicked" | "chooser_clicked" | "consent_clicked" | "signup_filled" | "signup_clicked" | "onboarding_clicked")) {
                saw_entry = true;
            }
        }
        Ok(if consent_pending { "consent_required" }
            else if service_google_clicked || saw_entry { "login_unconfirmed" }
            else { "login_button_not_found" })
    }.await;

    let keep_attention_view = matches!(&result, Ok("consent_required" | "verification_required" |
        "signup_required" | "onboarding_required" | "reauth_required" | "needs_attention" | "invalid_session" | "login_unconfirmed"));
    let finish_app = app.clone();
    let cleanup = run_on_ui_thread(&app, move || {
        webview_manager::finish_bulk_shared_login(
            &finish_app, workspace,
            keep_attention_view,
        )
    }).await;
    match (result, cleanup) {
        (Ok(status), Ok(())) => Ok(status),
        (Err(error), _) => Err(error),
        (_, Err(error)) => Err(error),
    }
}

#[cfg(test)]
mod flow_location_tests {
    use super::{flow_location, FlowLocation};
    #[test]
    fn logged_out_landing_differs_from_healthy_flow_and_unexpected_urls() {
        assert_eq!(flow_location("https://flow.google.com/about"), FlowLocation::Landing);
        assert_eq!(flow_location("https://flow.google.com/"), FlowLocation::Working);
        assert_eq!(flow_location("https://flow.google.com/project/123"), FlowLocation::Working);
        assert_eq!(flow_location("https://accounts.google.com/signin"), FlowLocation::GoogleAuth);
        assert_eq!(flow_location("https://accounts.google.com/v3/signin/challenge/pwd"), FlowLocation::GoogleAuth);
        assert_eq!(flow_location("https://accounts.google.com/v3/signin/challenge/totp"), FlowLocation::VerificationSkipped);
        assert_eq!(flow_location("https://accounts.google.com/recaptcha"), FlowLocation::VerificationSkipped);
        assert_eq!(flow_location("https://www.google.com/sorry/index"), FlowLocation::VerificationSkipped);
        assert_eq!(flow_location("https://flow.google.com/404?reason=project"), FlowLocation::Unknown);
        assert_eq!(flow_location("https://flow.google.com.evil.invalid/about"), FlowLocation::Unknown);
        assert_eq!(flow_location("http://flow.google.com/about"), FlowLocation::Unknown);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if !args.iter().any(|arg| arg == "--background") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.unminimize();
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        }))
        .manage(webview_manager::WebviewManager::default())
        .manage(orchestrator::OrchestratorState::default())
        .setup(|app| {
            activity_log::init(app.handle().clone());
            automation_bridge::start(app.handle().clone()).map_err(std::io::Error::other)?;
            let mcp_status = mcp::start_if_enabled(app.handle()).unwrap_or_else(|err| {
                diagnostics::diag("McpGateway", &format!("startup error: {err}"));
                mcp::config::McpStatus {
                    enabled: false,
                    running: false,
                    port: mcp::config::DEFAULT_MCP_PORT,
                    endpoint: mcp::config::endpoint_for_port(mcp::config::DEFAULT_MCP_PORT),
                    error: Some(err),
                }
            });
            tray::init(app, mcp_status.running, mcp_status.port).map_err(std::io::Error::other)?;
            if tray::should_start_in_background() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let close_to_tray = mcp::is_close_to_tray_enabled(window.app_handle());
                tray::handle_close_requested(window, api, close_to_tray);
            }
        })
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            choose_motion_file,
            choose_motion_output_folder,
            get_motion_output_dir,
            save_motion_output_dir,
            list_unfinished_motion_jobs,
            delete_unfinished_motion_job,
            choose_bulk_json,
            load_bulk_json_raw,
            choose_bulk_output_folder,
            prepare_bulk_project_folders,
            read_clipboard_text,
            open_folder_path,
            ffmpeg_status,
            install_ffmpeg,
            generate_motion,
            resume_motion,
            cancel_motion,
            generate_bulk_video,
            resume_bulk_video,
            cancel_bulk_video,
            get_bulk_excluded_profiles,
            save_bulk_excluded_profiles,
            get_bulk_output_dir,
            save_bulk_output_dir,
            set_bulk_stop_after_episode,
            list_unfinished_bulk_jobs,
            delete_unfinished_bulk_job,
            choose_batch_spreadsheet,
            load_batch_spreadsheet,
            choose_batch_asset_file,
            allow_batch_asset_files,
            run_batch_job,
            cancel_batch_job,
            download_settings::get_download_folder,
            download_settings::choose_download_folder,
            download_settings::open_download_folder,
            show_workspace,
            prepare_workspace,
            close_profiles,
            close_workspaces,
            hide_workspace,
            resize_workspace,
            navigate_service_bookmark,
            remove_workspace_account,
            clear_workspace_cache,
            check_flow_profile,
            run_bulk_shared_login,
            flow_auto_login::choose_flow_import_file,
            flow_auto_login::run_flow_fresh_login,
            flow_auto_login::skip_flow_fresh_login,
            flow_auto_login::cancel_flow_fresh_login,
            name_generator::name_generator_status,
            name_generator::name_generator_save_key,
            name_generator::name_generator_disable,
            google_relogin::google_relogin_status,
            google_relogin::google_relogin_save_password,
            google_relogin::google_relogin_disable,
            affiliate::api::affiliate_api_ask,
            affiliate::browser::affiliate_browser,
            affiliate::media::affiliate_fetch_image,
            affiliate::media::affiliate_resolve_link,
            affiliate::media::affiliate_save_file,
            affiliate::render::affiliate_concat,
            affiliate::render::affiliate_media_duration,
            affiliate::render::affiliate_ffmpeg,
            affiliate::media::affiliate_read_image,
            affiliate::media::affiliate_read_audio,
            affiliate::media::affiliate_choose_folder,
            affiliate::keys::affiliate_keys_status,
            affiliate::keys::affiliate_key_save,
            affiliate::keys::affiliate_key_delete,
            affiliate::projects::affiliate_settings_load,
            affiliate::projects::affiliate_settings_save,
            affiliate::projects::affiliate_projects_list,
            affiliate::projects::affiliate_project_load,
            affiliate::projects::affiliate_project_save,
            affiliate::projects::affiliate_project_delete,
            affiliate::projects::affiliate_items_delete,
            affiliate::threads::affiliate_threads_me,
            affiliate::threads::affiliate_threads_post,
            affiliate::nexabot::affiliate_nexabot,
            affiliate::nexabot::affiliate_nexabot_status,
            affiliate::projects::affiliate_allow_media,
            affiliate::projects::affiliate_project_dir,
            affiliate::media::affiliate_move_file,
            affiliate::media::affiliate_drop_render,
            affiliate::media::affiliate_choose_image,
            facebook_pages::facebook_pages_list,
            facebook_pages::facebook_pages_connect,
            facebook_pages::facebook_pages_disconnect,
            facebook_pages::facebook_page_posts,
            facebook_pages::facebook_post_update,
            facebook_pages::facebook_post_delete,
            facebook_pages::facebook_choose_media,
            facebook_pages::facebook_excluded_pages,
            facebook_pages::facebook_exclude_pages,
            facebook_pages::facebook_publish,
            facebook_pages::facebook_open_url,
            prompt_store::list_prompts,
            prompt_store::mutate_prompt,
            account_store::load_accounts,
            account_store::save_accounts,
            mcp::mcp_get_settings,
            mcp::mcp_save_settings,
            mcp::mcp_status,
            mcp::mcp_get_token,
            mcp::mcp_rotate_token,
            mcp::mcp_get_oauth_credentials,
            mcp::tailscale_status,
            mcp::tailscale_set_funnel,
            autostart_status,
            set_autostart,
            activity_log::get_activity_logs,
            activity_log::affiliate_log,
            activity_log::clear_activity_logs
        ])
        .run(tauri::generate_context!())
        .expect("error while running Flowpilot");
}

#[tauri::command]
async fn choose_motion_file(app: tauri::AppHandle, kind: String) -> Result<Option<String>, String> {
    let dialog = rfd::AsyncFileDialog::new();
    let file = match kind.as_str() {
        "image" => dialog.add_filter("Image", &["png", "jpg", "jpeg", "webp"]).pick_file().await,
        "video" => dialog.add_filter("Video", &["mp4", "mov", "webm"]).pick_file().await,
        _ => return Err("Invalid Motion Control file type".into()),
    };
    let Some(file) = file else { return Ok(None) };
    {
        let allowed: &[&str] = if kind == "image" { &["png", "jpg", "jpeg", "webp"] } else { &["mp4", "mov", "webm"] };
        if !file.path().is_file() || !file.path().extension().and_then(|ext| ext.to_str()).is_some_and(|ext| allowed.contains(&ext.to_ascii_lowercase().as_str())) {
            return Err("Choose a supported image or video file".into());
        }
        app.asset_protocol_scope().allow_file(file.path()).map_err(|error| error.to_string())?;
    }
    Ok(Some(file.path().to_string_lossy().into_owned()))
}

#[cfg(windows)]
type MotionCommandInput = automation::motion_runtime::MotionInput;
#[cfg(not(windows))]
type MotionCommandInput = serde_json::Value;

#[tauri::command]
async fn generate_motion(app: tauri::AppHandle, input: MotionCommandInput) -> Result<String, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || automation::motion_runtime::run(app, input))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, input);
        Err("Motion Control requires Windows and WebView2".into())
    }
}

#[tauri::command]
async fn ffmpeg_status(app: tauri::AppHandle) -> Result<&'static str, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move ||
        ffmpeg::resolve(&app).map(|(_, source)| source).unwrap_or("missing")
    ).await.map_err(|err| err.to_string());
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok("unsupported")
    }
}

#[tauri::command]
async fn install_ffmpeg(app: tauri::AppHandle) -> Result<&'static str, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || ffmpeg::install(&app))
        .await.map_err(|err| err.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Managed FFmpeg is available on Windows".into())
    }
}

#[tauri::command]
async fn resume_motion(app: tauri::AppHandle, job_id: String) -> Result<String, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || automation::motion_runtime::resume(app, job_id)).await.map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    { let _ = (app, job_id); Err("Motion Control requires Windows".into()) }
}
#[tauri::command]
fn cancel_motion() {
    #[cfg(windows)]
    automation::motion_runtime::cancel();
}

#[tauri::command]
async fn choose_motion_output_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let folder = rfd::AsyncFileDialog::new()
        .set_title("Choose Motion Control output folder")
        .pick_folder()
        .await;
    let Some(folder) = folder else {
        return Ok(None);
    };
    let path = folder.path().to_string_lossy().into_owned();
    let _ = automation::bulk_settings::save_motion_output_dir(&app, Some(path.clone()));
    Ok(Some(path))
}

#[tauri::command]
fn get_motion_output_dir(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(automation::bulk_settings::load_settings(&app)?.motion_output_dir)
}

#[tauri::command]
fn save_motion_output_dir(
    app: tauri::AppHandle,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    automation::bulk_settings::save_motion_output_dir(&app, output_dir)
}

#[cfg(windows)]
type UnfinishedMotionJobItem = automation::motion_runtime::UnfinishedMotionJob;
#[cfg(not(windows))]
type UnfinishedMotionJobItem = serde_json::Value;

#[tauri::command]
async fn list_unfinished_motion_jobs(
    app: tauri::AppHandle,
) -> Result<Vec<UnfinishedMotionJobItem>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            automation::motion_runtime::list_unfinished_jobs(&app)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[tauri::command]
async fn delete_unfinished_motion_job(
    app: tauri::AppHandle,
    job_id: String,
) -> Result<bool, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            automation::motion_runtime::delete_unfinished_job(&app, &job_id)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, job_id);
        Err("Motion Control requires Windows".into())
    }
}

#[tauri::command]
async fn choose_bulk_json() -> Result<Option<automation::bulk_project::BulkProjectPreview>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("Choose project JSON")
        .add_filter("JSON", &["json"])
        .pick_file()
        .await;
    let Some(file) = file else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        automation::bulk_project::load_project_file(&path).map(|(_, preview)| Some(preview))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn save_raw_bulk_json_in_dir(
    base_dir: &std::path::Path,
    raw_json: &str,
) -> Result<automation::bulk_project::BulkProjectPreview, String> {
    if raw_json.trim().is_empty() {
        return Err("Paste project JSON before loading.".into());
    }
    let dest_path = base_dir
        .join("bulk-pasted")
        .join(format!("{}.json", uuid::Uuid::new_v4()));
    let (_, preview) = automation::bulk_project::parse_project_preview_from_str(
        raw_json,
        "Bulk Video",
        &dest_path,
    )?;
    atomic_store::write(&dest_path, raw_json.as_bytes())?;
    Ok(preview)
}

#[tauri::command]
async fn load_bulk_json_raw(
    app: tauri::AppHandle,
    raw_json: String,
) -> Result<automation::bulk_project::BulkProjectPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let local_data_dir = app
            .path()
            .app_local_data_dir()
            .map_err(|error| error.to_string())?;
        save_raw_bulk_json_in_dir(&local_data_dir, &raw_json)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn autostart_status() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(tray::is_autostart_enabled)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        tray::set_autostart_enabled(enabled)?;
        Ok(tray::is_autostart_enabled())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn choose_bulk_output_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let selected = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title("Choose output folder")
            .pick_folder()
    })
    .await
    .map_err(|error| error.to_string())?;
    let Some(path) = selected else {
        return Ok(None);
    };
    if !path.is_absolute() || !path.is_dir() {
        return Err("Choose an existing folder.".into());
    }
    let probe = path.join(format!(".flowpilot-write-check-{}", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map_err(|error| format!("Cannot write to this folder: {error}"))?;
    drop(file);
    std::fs::remove_file(&probe).map_err(|error| error.to_string())?;
    let picked = path.to_string_lossy().into_owned();
    let _ = automation::bulk_settings::save_output_dir(&app, Some(picked.clone()));
    Ok(Some(picked))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparedBulkProjectFolders {
    project_dir: String,
    temp_image_dir: String,
    temp_videos_dir: String,
}

#[tauri::command]
fn prepare_bulk_project_folders(
    output_dir: String,
    project_name: String,
) -> Result<PreparedBulkProjectFolders, String> {
    let trimmed_dir = output_dir.trim();
    if trimmed_dir.is_empty() {
        return Err("Choose an Output folder first.".into());
    }
    let base_dir = std::path::PathBuf::from(trimmed_dir);
    if !base_dir.is_absolute() || !base_dir.is_dir() {
        return Err("Selected Output folder does not exist.".into());
    }
    let trimmed_name = project_name.trim();
    if trimmed_name.is_empty() {
        return Err("Enter a Project name first.".into());
    }
    let project_dir =
        automation::bulk_project::resolve_project_output_dir(&base_dir, trimmed_name);
    let temp_image_dir = automation::bulk_project::resolve_project_temp_image_dir(&project_dir);
    let temp_videos_dir = automation::bulk_project::resolve_project_temp_videos_dir(&project_dir);
    std::fs::create_dir_all(&temp_image_dir)
        .map_err(|error| format!("Cannot create temp/image folder: {error}"))?;
    std::fs::create_dir_all(&temp_videos_dir)
        .map_err(|error| format!("Cannot create temp/videos folder: {error}"))?;
    Ok(PreparedBulkProjectFolders {
        project_dir: project_dir.to_string_lossy().into_owned(),
        temp_image_dir: temp_image_dir.to_string_lossy().into_owned(),
        temp_videos_dir: temp_videos_dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
fn read_clipboard_text() -> Result<String, String> {
    #[cfg(windows)]
    {
        use windows::Win32::{
            Foundation::HGLOBAL,
            System::{
                DataExchange::{
                    CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
                },
                Memory::{GlobalLock, GlobalSize, GlobalUnlock},
            },
        };
        const CF_UNICODETEXT: u32 = 13;

        unsafe {
            let mut opened = false;
            for _ in 0..5 {
                if OpenClipboard(None).is_ok() {
                    opened = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            if !opened {
                return Err("Clipboard is currently busy. Try again.".into());
            }

            let result = (|| -> Result<String, String> {
                if IsClipboardFormatAvailable(CF_UNICODETEXT).is_err() {
                    return Ok(String::new());
                }
                let handle = GetClipboardData(CF_UNICODETEXT)
                    .map_err(|error| format!("Failed to read clipboard data: {error}"))?;
                let hglobal = HGLOBAL(handle.0);
                let byte_len = GlobalSize(hglobal);
                if byte_len < 2 {
                    return Ok(String::new());
                }
                let ptr = GlobalLock(hglobal) as *const u16;
                if ptr.is_null() {
                    return Err("Failed to lock clipboard memory.".into());
                }
                let max_u16 = byte_len / 2;
                let slice = std::slice::from_raw_parts(ptr, max_u16);
                let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
                let text = String::from_utf16_lossy(&slice[..end]);
                let _ = GlobalUnlock(hglobal);
                Ok(text)
            })();

            let _ = CloseClipboard();
            result
        }
    }
    #[cfg(not(windows))]
    {
        Err("Native clipboard read is supported on Windows.".into())
    }
}

#[tauri::command]
fn open_folder_path(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(path.trim());
    if !target.is_absolute() || !target.is_dir() {
        return Err("Output folder is unavailable.".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(target)
            .spawn()
            .map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("Opening folders is supported on Windows.".into())
    }
}

#[cfg(windows)]
type BulkCommandInput = automation::bulk_runtime::BulkVideoInput;
#[cfg(not(windows))]
type BulkCommandInput = serde_json::Value;

#[tauri::command]
async fn generate_bulk_video(app: tauri::AppHandle, input: BulkCommandInput) -> Result<String, String> {
    #[cfg(windows)]
    {
        let out_str = input.output_dir.to_string_lossy().into_owned();
        if !out_str.trim().is_empty() {
            let _ = automation::bulk_settings::save_output_dir(&app, Some(out_str));
        }
        tauri::async_runtime::spawn_blocking(move || automation::bulk_runtime::run(app, input))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, input);
        Err("Bulk Video requires Windows and WebView2".into())
    }
}

#[tauri::command]
async fn resume_bulk_video(app: tauri::AppHandle, job_id: String) -> Result<String, String> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || automation::bulk_runtime::resume(app, job_id))
        .await
        .map_err(|error| error.to_string())?;
    #[cfg(not(windows))]
    {
        let _ = (app, job_id);
        Err("Bulk Video requires Windows".into())
    }
}

#[tauri::command]
fn cancel_bulk_video() {
    #[cfg(windows)]
    automation::bulk_runtime::cancel();
}

#[tauri::command]
fn get_bulk_excluded_profiles(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    automation::bulk_settings::load_settings(&app).map(|s| s.excluded_profile_ids)
}

#[tauri::command]
fn save_bulk_excluded_profiles(
    app: tauri::AppHandle,
    profile_ids: Vec<String>,
) -> Result<Vec<String>, String> {
    automation::bulk_settings::save_excluded_profiles(&app, profile_ids)
}

#[tauri::command]
fn get_bulk_output_dir(app: tauri::AppHandle) -> Result<Option<String>, String> {
    automation::bulk_settings::load_settings(&app).map(|s| s.output_dir)
}

#[tauri::command]
fn save_bulk_output_dir(
    app: tauri::AppHandle,
    output_dir: Option<String>,
) -> Result<Option<String>, String> {
    automation::bulk_settings::save_output_dir(&app, output_dir)
}

#[tauri::command]
fn set_bulk_stop_after_episode(episode: Option<usize>) -> Result<Option<usize>, String> {
    #[cfg(windows)]
    {
        automation::bulk_runtime::set_stop_after_episode(episode)
    }
    #[cfg(not(windows))]
    {
        let _ = episode;
        Err("Bulk Video requires Windows".into())
    }
}

#[cfg(windows)]
type UnfinishedBulkJobItem = automation::bulk_runtime::UnfinishedBulkJob;
#[cfg(not(windows))]
type UnfinishedBulkJobItem = serde_json::Value;

#[tauri::command]
async fn list_unfinished_bulk_jobs(
    app: tauri::AppHandle,
) -> Result<Vec<UnfinishedBulkJobItem>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            automation::bulk_runtime::list_unfinished_jobs(&app)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[tauri::command]
async fn delete_unfinished_bulk_job(
    app: tauri::AppHandle,
    job_id: String,
) -> Result<bool, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            automation::bulk_runtime::delete_unfinished_job(&app, &job_id)
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, job_id);
        Err("Bulk Video requires Windows".into())
    }
}

#[tauri::command]
async fn choose_batch_spreadsheet() -> Result<Option<automation::batch_table::BatchSpreadsheetPreview>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Spreadsheet", &["xlsx", "xls", "xlsm", "xlsb", "csv"])
        .pick_file()
        .await;
    let Some(file) = file else { return Ok(None) };
    let path = file.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        automation::batch_table::load_spreadsheet(&path, None).map(|loaded| Some(loaded.preview))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_batch_spreadsheet(
    path: String,
    sheet_name: Option<String>,
) -> Result<automation::batch_table::BatchSpreadsheetPreview, String> {
    let path_buf = std::path::PathBuf::from(path.trim());
    tauri::async_runtime::spawn_blocking(move || {
        automation::batch_table::load_spreadsheet(&path_buf, sheet_name.as_deref())
            .map(|loaded| loaded.preview)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn choose_batch_asset_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let file = rfd::AsyncFileDialog::new()
        .add_filter("Image", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
        .await;
    let Some(file) = file else { return Ok(None) };
    let allowed = ["png", "jpg", "jpeg", "webp"];
    if !file.path().is_file()
        || !file
            .path()
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| allowed.contains(&e.to_ascii_lowercase().as_str()))
    {
        return Err("Choose a supported image file (.png, .jpg, .jpeg, .webp).".into());
    }
    app.asset_protocol_scope()
        .allow_file(file.path())
        .map_err(|e| e.to_string())?;
    Ok(Some(file.path().to_string_lossy().into_owned()))
}

#[tauri::command]
async fn allow_batch_asset_files(app: tauri::AppHandle, paths: Vec<String>) -> Result<(), String> {
    for raw in paths {
        let p = std::path::Path::new(raw.trim());
        if p.is_file() {
            let _ = app.asset_protocol_scope().allow_file(p);
        }
    }
    Ok(())
}

#[cfg(windows)]
type BatchRunCommandInput = automation::batch_runtime::BatchRunInput;
#[cfg(not(windows))]
type BatchRunCommandInput = serde_json::Value;

#[cfg(windows)]
type BatchSummaryOutput = automation::batch_runtime::BatchSummary;
#[cfg(not(windows))]
type BatchSummaryOutput = serde_json::Value;

#[tauri::command]
async fn run_batch_job(
    app: tauri::AppHandle,
    input: BatchRunCommandInput,
) -> Result<BatchSummaryOutput, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || automation::batch_runtime::run(app, input))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, input);
        Err("Flow Generation requires Windows and WebView2.".into())
    }
}

#[tauri::command]
fn cancel_batch_job() -> bool {
    #[cfg(windows)]
    {
        automation::batch_runtime::cancel()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(all(test, windows, target_env = "msvc"))]
#[used]
#[link_section = ".drectve"]
static TEST_COMMON_CONTROLS_MANIFEST: [u8; 168] =
    *b" /MANIFESTDEPENDENCY:\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\" ";

#[cfg(test)]
mod bulk_raw_tests {
    use super::save_raw_bulk_json_in_dir;
    use std::fs;
    use std::path::PathBuf;

    #[test]
    fn saves_valid_raw_json_atomically_and_rejects_invalid_without_writing() {
        let base = std::env::temp_dir().join(format!("flowpilot-raw-json-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();

        assert!(save_raw_bulk_json_in_dir(&base, "   ").is_err());
        assert!(save_raw_bulk_json_in_dir(&base, "{not json}").is_err());
        assert!(!base.join("bulk-pasted").exists());

        let raw = r#"{
            "project_name": "Pasted Demo",
            "assets": [{ "filename": "hero.png", "prompt": "Hero" }],
            "videos": [{ "assets": ["hero"], "duration": 6, "prompt": "@hero runs" }]
        }"#;
        let preview = save_raw_bulk_json_in_dir(&base, raw).unwrap();
        let saved_path = PathBuf::from(&preview.json_path);
        assert!(saved_path.is_file());
        assert_eq!(
            saved_path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()),
            Some("bulk-pasted")
        );
        assert_eq!(preview.project_name, "Pasted Demo");
        assert_eq!(preview.asset_count, 1);
        assert_eq!(preview.video_count, 1);
        assert_eq!(fs::read_to_string(&saved_path).unwrap(), raw);

        let _ = fs::remove_dir_all(&base);
    }
}
