//! Exposes Flowpilot MCP on HTTPS port 443 via path routing (`/mcp`, `/oauth`, `/.well-known`)
//! so existing root `/` Funnel handlers remain undisturbed.

use serde::Serialize;
use serde_json::Value;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const FLOWPILOT_FUNNEL_PORT: u16 = 443;
const FLOWPILOT_FUNNEL_PATHS: [&str; 3] = ["/mcp", "/oauth", "/.well-known"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TailscaleStatus {
    pub(crate) installed: bool,
    pub(crate) online: bool,
    pub(crate) dns_name: Option<String>,
    pub(crate) funnel_active: bool,
    pub(crate) public_url: Option<String>,
    pub(crate) error: Option<String>,
}

#[cfg(windows)]
fn run_tailscale(args: &[&str]) -> Result<(bool, String, String), String> {
    let output = Command::new("tailscale")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|err| format!("tailscale CLI unavailable: {err}"))?;
    Ok((
        output.status.success(),
        String::from_utf8_lossy(&output.stdout).into_owned(),
        String::from_utf8_lossy(&output.stderr).into_owned(),
    ))
}

#[cfg(not(windows))]
fn run_tailscale(_args: &[&str]) -> Result<(bool, String, String), String> {
    Err("Tailscale Funnel control is only supported on Windows".to_string())
}

pub(crate) fn parse_self_dns_and_online(raw_json: &str) -> (Option<String>, bool) {
    let Ok(val) = serde_json::from_str::<Value>(raw_json) else {
        return (None, false);
    };
    let dns = val["Self"]["DNSName"]
        .as_str()
        .map(|s| s.trim().trim_end_matches('.').to_string())
        .filter(|s| !s.is_empty());
    let online = val["Self"]["Online"].as_bool().unwrap_or(false);
    (dns, online)
}

pub(crate) fn parse_funnel_443_active(raw_json: &str, dns_name: &str, mcp_port: u16) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(raw_json) else {
        return false;
    };
    let host_port = format!("{dns_name}:{FLOWPILOT_FUNNEL_PORT}");
    let allow = val["AllowFunnel"][&host_port].as_bool().unwrap_or(false);
    if !allow {
        return false;
    }
    let handlers = &val["Web"][&host_port]["Handlers"];
    FLOWPILOT_FUNNEL_PATHS.iter().all(|path| {
        let proxy = handlers[*path]["Proxy"].as_str().unwrap_or("");
        let expected_a = format!("http://127.0.0.1:{mcp_port}{path}");
        let expected_b = format!("http://localhost:{mcp_port}{path}");
        proxy == expected_a || proxy == expected_b
    })
}

pub(crate) fn detect_status(mcp_port: u16) -> TailscaleStatus {
    let Ok((ok, stdout, stderr)) = run_tailscale(&["status", "--json"]) else {
        return TailscaleStatus {
            installed: false,
            online: false,
            dns_name: None,
            funnel_active: false,
            public_url: None,
            error: None,
        };
    };

    if !ok {
        return TailscaleStatus {
            installed: true,
            online: false,
            dns_name: None,
            funnel_active: false,
            public_url: None,
            error: Some(stderr.trim().to_string()).filter(|s| !s.is_empty()),
        };
    }

    let (dns_name, online) = parse_self_dns_and_online(&stdout);
    let mut funnel_active = false;
    if let Some(ref dns) = dns_name {
        if let Ok((f_ok, f_out, _)) = run_tailscale(&["funnel", "status", "--json"]) {
            if f_ok {
                funnel_active = parse_funnel_443_active(&f_out, dns, mcp_port);
            }
        }
    }

    let public_url = dns_name
        .as_ref()
        .map(|dns| format!("https://{dns}/mcp"));

    TailscaleStatus {
        installed: true,
        online,
        dns_name,
        funnel_active,
        public_url,
        error: None,
    }
}

pub(crate) fn set_funnel(enabled: bool, mcp_port: u16) -> Result<TailscaleStatus, String> {
    let https_arg = format!("--https={FLOWPILOT_FUNNEL_PORT}");
    for path in FLOWPILOT_FUNNEL_PATHS {
        let set_path_arg = format!("--set-path={path}");
        let (ok, _stdout, stderr) = if enabled {
            let target_arg = format!("http://127.0.0.1:{mcp_port}{path}");
            run_tailscale(&["funnel", "--bg", &https_arg, &set_path_arg, &target_arg])?
        } else {
            run_tailscale(&["funnel", &https_arg, &set_path_arg, "off"])?
        };
        if !ok {
            let msg = stderr.trim();
            return Err(if msg.is_empty() {
                format!("Failed to update Tailscale Funnel path {path}")
            } else {
                msg.to_string()
            });
        }
    }

    Ok(detect_status(mcp_port))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tailscale_dns_name_without_trailing_dot_and_443_path_rules() {
        let status_json = r#"{"Self":{"DNSName":"wpiwfc.tailc1ef19.ts.net.","Online":true}}"#;
        let (dns, online) = parse_self_dns_and_online(status_json);
        assert_eq!(dns.as_deref(), Some("wpiwfc.tailc1ef19.ts.net"));
        assert!(online);

        let funnel_json = r#"{
            "AllowFunnel": { "wpiwfc.tailc1ef19.ts.net:443": true },
            "Web": {
                "wpiwfc.tailc1ef19.ts.net:443": {
                    "Handlers": {
                        "/": { "Proxy": "http://127.0.0.1:20128" },
                        "/mcp": { "Proxy": "http://127.0.0.1:48190/mcp" },
                        "/oauth": { "Proxy": "http://127.0.0.1:48190/oauth" },
                        "/.well-known": { "Proxy": "http://127.0.0.1:48190/.well-known" }
                    }
                }
            }
        }"#;
        assert!(parse_funnel_443_active(funnel_json, "wpiwfc.tailc1ef19.ts.net", 48190));
        assert!(!parse_funnel_443_active(funnel_json, "wpiwfc.tailc1ef19.ts.net", 9999));
    }
}
