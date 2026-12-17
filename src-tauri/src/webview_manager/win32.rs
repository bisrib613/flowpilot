use std::path::PathBuf;
use std::sync::Arc;
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl};
use crate::webview_health::ViewHealth;

#[cfg(windows)]
use webview2_com::{
    WindowCloseRequestedEventHandler,
    PermissionRequestedEventHandler, ProcessFailedEventHandler, NavigationCompletedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    },
};

use super::catalog::trusted_service_origin;
use super::WebviewManager;
#[cfg(windows)]
pub(super) fn attach_view_health<R: Runtime>(view: &tauri::Webview<R>, health: Arc<ViewHealth>) -> Result<(), String> {
    use crate::webview_health::Failure;
    let label = view.label().to_string();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    view.with_webview(move |platform| {
        let result = (|| -> Result<(), String> {
            let native = unsafe { platform.controller().CoreWebView2() }.map_err(|e| e.to_string())?;
            let process_health = health.clone();
            let mut token = Default::default();
            unsafe { native.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut kind = Default::default();
                    args.ProcessFailedKind(&mut kind)?;
                    let failure = match kind {
                        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED |
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => Failure::Exited,
                        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => Failure::Unresponsive,
                        _ => Failure::Other,
                    };
                    process_health.record(failure);
                    crate::diagnostics::diag("NativeProcessFailed", &format!("webview={} kind={}", label, kind.0));
                }
                Ok(())
            })), &mut token) }.map_err(|e| e.to_string())?;
            unsafe { native.add_NavigationCompleted(&NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    let mut success = Default::default();
                    args.IsSuccess(&mut success)?;
                    if success.as_bool() { health.navigation_completed(); }
                }
                Ok(())
            })), &mut token) }.map_err(|e| e.to_string())?;
            Ok(())
        })();
        let _ = sender.send(result);
    }).map_err(|e| e.to_string())?;
    // open_view is dispatched on the UI thread, so with_webview is inline.
    // Never block the UI thread waiting for another event-loop turn.
    receiver.try_recv().map_err(|_| "WebView health setup must run on the UI thread".to_string())?
}

#[cfg(not(windows))]
pub(super) fn attach_view_health<R: Runtime>(_view: &tauri::Webview<R>, _health: Arc<ViewHealth>) -> Result<(), String> { Ok(()) }


pub(super) fn reserve_loopback_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .map_err(|error| error.to_string())?;
    listener.local_addr().map(|address| address.port()).map_err(|error| error.to_string())
}

pub(super) fn browser_environment(state: &WebviewManager, key: &str) -> Result<Option<(u16, String)>, String> {
    if !key.starts_with("flow-") { return Ok(None); }
    let mut ports = state.browser_profile_ports.lock().map_err(|_| "webview state unavailable")?;
    let port = match ports.get(key) {
        Some(port) => *port,
        None => { let port = reserve_loopback_port()?; ports.insert(key.into(), port); port }
    };
    Ok(Some((port, flow_browser_args(port))))
}

pub(crate) const BASE_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI";

pub(super) fn flow_browser_args(port: u16) -> String {
    if crate::automation_bridge::enabled() {
        format!("{BASE_BROWSER_ARGS} --remote-debugging-port={port}")
    } else {
        BASE_BROWSER_ARGS.to_string()
    }
}


#[cfg(windows)]
pub(super) fn attach_webview_permissions<R: Runtime>(
    webview: &tauri::Webview<R>,
) -> Result<(), String> {
    // Tauri 2.11 lacks on_permission_request; grant repeated downloads and clipboard
    // access directly on CoreWebView2 for trusted service origins.
    let diagnostic_label = webview.label().to_string();
    webview.with_webview(move |platform| {
        let result = (|| -> Result<(), String> {
            let native = unsafe { platform.controller().CoreWebView2() }
                .map_err(|error| error.to_string())?;
            let mut token = Default::default();
            unsafe {
                native.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()); };
                        let mut kind = Default::default();
                        args.PermissionKind(&mut kind)?;
                        crate::diagnostics::diag("PermissionRequested", &format!("webview={} kind={}", diagnostic_label, kind.0));
                        let mut raw_origin = windows::core::PWSTR::null();
                        args.Uri(&mut raw_origin)?;
                        // WebView2 allocates with CoTaskMemAlloc; always release
                        // the returned pointer and do not log sensitive URLs.
                        let origin = raw_origin.to_string();
                        windows::Win32::System::Com::CoTaskMemFree(Some(raw_origin.0.cast()));
                        let Ok(origin) = origin else { return Ok(()); };
                        if let Ok(url) = origin.parse::<tauri::Url>() {
                            let allowed_kind = matches!(
                                kind,
                                COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS
                                    | COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
                            );
                            if allowed_kind && trusted_service_origin(&url) {
                                args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                                eprintln!("[flowpilot-permission] allowed {:?} for {}", kind.0, url.host_str().unwrap_or("unknown"));
                            }
                        }
                        Ok(())
                    })),
                    &mut token,
                )
            }.map_err(|error| error.to_string())?;
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("[flowpilot-webview] permission handler unavailable: {error}");
        }
    }).map_err(|error| error.to_string())
}

#[cfg(not(windows))]
pub(super) fn attach_webview_permissions<R: Runtime>(
    _webview: &tauri::Webview<R>,
) -> Result<(), String> {
    Ok(())
}

pub(super) fn flow_builder<R: Runtime>(label: String, url: WebviewUrl, profile: PathBuf, browser_args: &str) -> WebviewBuilder<R> {
    WebviewBuilder::new(label, url)
        .data_directory(profile)
        .additional_browser_args(browser_args)
        
}

#[cfg(windows)]
pub(crate) fn attach_popup_window_close_handler<R: Runtime>(
    popup: &tauri::WebviewWindow<R>,
) -> Result<(), String> {
    let app = popup.app_handle().clone();
    let popup_label = popup.label().to_string();
    // Close the top-level Tauri popup on window.close(); register only on popups,
    // never on service workspaces or shared Flow profiles.
    popup.with_webview(move |platform| {
        let result = (|| -> Result<(), String> {
            let native = unsafe { platform.controller().CoreWebView2() }
                .map_err(|error| error.to_string())?;
            let callback_app = app.clone();
            let callback_label = popup_label.clone();
            let mut token = Default::default();
            unsafe {
                native.add_WindowCloseRequested(
                    &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                        let dispatch_app = callback_app.clone();
                        let close_app = callback_app.clone();
                        let close_label = callback_label.clone();
                        // Dispatch AFTER WebView2's event returns to avoid
                        // destroying a WebView from its own COM callback.
                        let _ = dispatch_app.run_on_main_thread(move || {
                            if let Some(window) = close_app.get_webview_window(&close_label) {
                                let _ = window.close();
                            }
                        });
                        Ok(())
                    })),
                    &mut token,
                )
            }
            .map_err(|error| error.to_string())?;
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("[flowpilot-webview] OAuth popup close handler unavailable: {error}");
        }
    })
    .map_err(|error| error.to_string())
}

#[cfg(not(windows))]
pub(crate) fn attach_popup_window_close_handler<R: Runtime>(
    _popup: &tauri::WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}


#[cfg(windows)]
pub(super) fn sync_child_z_order<R: Runtime>(webview: &tauri::Webview<R>, to_top: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_BOTTOM, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let _ = webview.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let mut hwnd = HWND::default();
        if controller.ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
            let insert_after = if to_top { HWND_TOP } else { HWND_BOTTOM };
            let _ = SetWindowPos(
                hwnd,
                Some(insert_after),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    });
}

#[cfg(not(windows))]
pub(super) fn sync_child_z_order<R: Runtime>(_webview: &tauri::Webview<R>, _to_top: bool) {}


#[cfg(windows)]
pub(super) fn main_window_blocked_by_modal<R: Runtime>(app: &AppHandle<R>) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    let Some(window) = app.get_window("main") else {
        return false;
    };
    let Ok(hwnd) = window.hwnd() else {
        return false;
    };
    unsafe { !IsWindowEnabled(hwnd).as_bool() }
}

#[cfg(not(windows))]
pub(super) fn main_window_blocked_by_modal<R: Runtime>(_app: &AppHandle<R>) -> bool {
    false
}

