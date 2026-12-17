//! System tray integration, background launch detection, close-to-tray handling,
//! and Windows login autostart registration for Flowpilot.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::process::Command;

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, CloseRequestApi, Manager, Runtime, Window,
};

const TRAY_ICON_ID: &str = "flowpilot-tray";
const MENU_ID_OPEN: &str = "tray_open";
const MENU_ID_MCP_STATUS: &str = "tray_mcp_status";
const MENU_ID_QUIT: &str = "tray_quit";
const MAIN_WINDOW_LABEL: &str = "main";
const BACKGROUND_ARG: &str = "--background";

#[cfg(windows)]
const AUTOSTART_REG_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_VALUE_NAME: &str = "Flowpilot";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub(crate) struct TrayState<R: Runtime> {
    mcp_status_item: Mutex<Option<MenuItem<R>>>,
}

pub(crate) fn format_mcp_status_label(running: bool, port: u16) -> String {
    if running {
        format!("MCP Gateway: http://127.0.0.1:{port}")
    } else {
        "MCP Gateway: Stopped".to_string()
    }
}

fn restore_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub(crate) fn init<R: Runtime>(
    app: &App<R>,
    mcp_running: bool,
    mcp_port: u16,
) -> Result<(), String> {
    let open_item =
        MenuItem::with_id(app, MENU_ID_OPEN, "Open Flowpilot", true, None::<&str>)
            .map_err(|error| error.to_string())?;

    let mcp_status_item = MenuItem::with_id(
        app,
        MENU_ID_MCP_STATUS,
        format_mcp_status_label(mcp_running, mcp_port),
        false,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;

    let separator = PredefinedMenuItem::separator(app).map_err(|error| error.to_string())?;

    let quit_item =
        MenuItem::with_id(app, MENU_ID_QUIT, "Quit Flowpilot", true, None::<&str>)
            .map_err(|error| error.to_string())?;

    let menu = Menu::with_items(app, &[&open_item, &mcp_status_item, &separator, &quit_item])
        .map_err(|error| error.to_string())?;

    if let Some(state) = app.try_state::<TrayState<R>>() {
        if let Ok(mut guard) = state.mcp_status_item.lock() {
            *guard = Some(mcp_status_item);
        }
    } else {
        app.manage(TrayState {
            mcp_status_item: Mutex::new(Some(mcp_status_item)),
        });
    }

    let mut builder = TrayIconBuilder::<R>::with_id(TRAY_ICON_ID)
        .tooltip("Flowpilot")
        .menu(&menu)
        // Left-clicking restores the window directly instead of popping up the menu over it.
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            MENU_ID_OPEN => restore_main_window(app_handle),
            MENU_ID_QUIT => app_handle.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                restore_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app).map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn update_mcp_status<R: Runtime>(app: &AppHandle<R>, running: bool, port: u16) {
    // Clone and release the mutex before calling `set_text`, which dispatches to the main thread.
    let status_item = app
        .try_state::<TrayState<R>>()
        .and_then(|state| state.mcp_status_item.lock().ok().and_then(|guard| guard.clone()));
    if let Some(item) = status_item {
        let _ = item.set_text(format_mcp_status_label(running, port));
    }
}

fn has_background_arg<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| arg.as_ref() == BACKGROUND_ARG)
}

pub(crate) fn should_start_in_background() -> bool {
    has_background_arg(std::env::args())
}

fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.as_os_str().to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{stripped}"))
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

fn format_autostart_command(exe_path: &Path) -> String {
    let normalized = strip_verbatim_prefix(exe_path);
    format!("\"{}\" {BACKGROUND_ARG}", normalized.display())
}

fn parse_reg_query_has_value(stdout: &str, value_name: &str) -> bool {
    stdout.lines().any(|line| {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix(value_name) else {
            return false;
        };
        rest.starts_with(char::is_whitespace) && rest.contains("REG_")
    })
}

pub(crate) fn is_autostart_enabled() -> bool {
    #[cfg(windows)]
    {
        let Ok(output) = Command::new("reg")
            .args(["query", AUTOSTART_REG_KEY, "/v", AUTOSTART_VALUE_NAME])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return false;
        };
        if !output.status.success() {
            return false;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        parse_reg_query_has_value(&stdout, AUTOSTART_VALUE_NAME)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

pub(crate) fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        if enabled {
            let exe = std::env::current_exe()
                .map_err(|error| format!("Failed to locate Flowpilot executable: {error}"))?;
            let command = format_autostart_command(&exe);
            let output = Command::new("reg")
                .args([
                    "add",
                    AUTOSTART_REG_KEY,
                    "/v",
                    AUTOSTART_VALUE_NAME,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &command,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|error| format!("Failed to run reg.exe: {error}"))?;

            if !output.status.success() {
                let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let fallback = String::from_utf8_lossy(&output.stdout).trim().to_string();
                let reason = if !detail.is_empty() { detail } else { fallback };
                return Err(format!("Failed to enable autostart: {reason}"));
            }
            return Ok(());
        }

        if !is_autostart_enabled() {
            return Ok(());
        }

        let output = Command::new("reg")
            .args(["delete", AUTOSTART_REG_KEY, "/v", AUTOSTART_VALUE_NAME, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|error| format!("Failed to run reg.exe: {error}"))?;

        if !output.status.success() && is_autostart_enabled() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let fallback = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let reason = if !detail.is_empty() { detail } else { fallback };
            return Err(format!("Failed to disable autostart: {reason}"));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Err("Windows autostart is only supported on Windows.".to_string())
    }
}

/// Intercepts closing the main window when `close_to_tray` is active and hides it instead.
pub(crate) fn handle_close_requested<R: Runtime>(
    window: &Window<R>,
    api: &CloseRequestApi,
    close_to_tray: bool,
) {
    // Only hide the primary application window; popup/automation windows must still close normally.
    if close_to_tray && window.label() == MAIN_WINDOW_LABEL {
        api.prevent_close();
        let _ = window.hide();
    }
}

#[cfg(test)]
mod tests {
    use super::{
        format_autostart_command, format_mcp_status_label, has_background_arg,
        parse_reg_query_has_value, AUTOSTART_VALUE_NAME,
    };
    use std::path::Path;

    #[test]
    fn formats_mcp_status_label_for_running_and_stopped_states() {
        assert_eq!(
            format_mcp_status_label(true, 48190),
            "MCP Gateway: http://127.0.0.1:48190"
        );
        assert_eq!(
            format_mcp_status_label(false, 48190),
            "MCP Gateway: Stopped"
        );
    }

    #[test]
    fn detects_background_flag_only_on_exact_match() {
        assert!(has_background_arg(["flowpilot.exe", "--background"]));
        assert!(has_background_arg([
            "flowpilot.exe",
            "--other",
            "--background"
        ]));
        assert!(!has_background_arg(["flowpilot.exe"]));
        assert!(!has_background_arg(["flowpilot.exe", "--background=true"]));
        assert!(!has_background_arg(["flowpilot.exe", "background"]));
    }

    #[test]
    fn formats_autostart_command_with_quoted_executable_path() {
        assert_eq!(
            format_autostart_command(Path::new(r"C:\Program Files\Flowpilot\flowpilot.exe")),
            r#""C:\Program Files\Flowpilot\flowpilot.exe" --background"#
        );
        assert_eq!(
            format_autostart_command(Path::new(r"\\?\C:\Users\Admin\AppData\Local\Flowpilot\flowpilot.exe")),
            r#""C:\Users\Admin\AppData\Local\Flowpilot\flowpilot.exe" --background"#
        );
        assert_eq!(
            format_autostart_command(Path::new(r"\\?\UNC\server\share\flowpilot.exe")),
            r#""\\server\share\flowpilot.exe" --background"#
        );
    }

    #[test]
    fn parses_reg_query_output_without_partial_name_false_positives() {
        let valid = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    Flowpilot    REG_SZ    \"C:\\Program Files\\Flowpilot\\flowpilot.exe\" --background\r\n\r\n";
        assert!(parse_reg_query_has_value(valid, AUTOSTART_VALUE_NAME));

        let similar_name = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    FlowpilotHelper    REG_SZ    \"C:\\helper.exe\"\r\n";
        assert!(!parse_reg_query_has_value(similar_name, AUTOSTART_VALUE_NAME));

        assert!(!parse_reg_query_has_value("", AUTOSTART_VALUE_NAME));
    }
}
