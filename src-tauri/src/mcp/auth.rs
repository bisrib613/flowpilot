use std::hint::black_box;

use axum::http::{header, HeaderMap};
use keyring::Entry;
use uuid::Uuid;

const CREDENTIAL_SERVICE: &str = "flowpilot-mcp";
const CREDENTIAL_USER: &str = "bearer-token";

fn entry() -> Result<Entry, String> {
    Entry::new(CREDENTIAL_SERVICE, CREDENTIAL_USER)
        .map_err(|err| format!("Credential Manager unavailable: {err}"))
}

/// Generates a 32-byte (64 lowercase hex characters) bearer token using two
/// CSPRNG-backed UUID v4 values.
pub(crate) fn generate_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// Reads the MCP Bearer token from Windows Credential Manager, creating and
/// persisting a fresh token if none exists yet.
pub(crate) fn get_or_create_token() -> Result<String, String> {
    let cred = entry()?;
    match cred.get_password() {
        Ok(token) if !token.trim().is_empty() => Ok(token),
        Ok(_) | Err(keyring::Error::NoEntry) => {
            let generated = generate_token();
            cred.set_password(&generated)
                .map_err(|err| format!("Could not store MCP bearer token: {err}"))?;
            Ok(generated)
        }
        Err(err) => Err(format!("Could not read MCP bearer token: {err}")),
    }
}

pub(crate) fn rotate_token() -> Result<String, String> {
    let cred = entry()?;
    let next = generate_token();
    cred.set_password(&next)
        .map_err(|err| format!("Could not rotate MCP bearer token: {err}"))?;
    Ok(next)
}

/// Constant-time comparison of two byte slices to avoid timing side channels
/// on Bearer token verification.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let max_len = a.len().max(b.len());
    let mut diff: usize = a.len() ^ b.len();
    for i in 0..max_len {
        let left = *a.get(i).unwrap_or(&0) as usize;
        let right = *b.get(i).unwrap_or(&0) as usize;
        diff |= left ^ right;
    }
    black_box(diff) == 0
}

pub(crate) fn extract_bearer_token(header_value: &str) -> Option<&str> {
    let trimmed = header_value.trim();
    let (scheme, token) = trimmed.split_once(char::is_whitespace)?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = token.trim();
    if token.is_empty() || token.chars().any(char::is_whitespace) {
        return None;
    }
    Some(token)
}

pub(crate) fn verify_bearer_header(auth_header: Option<&str>, expected_token: &str) -> bool {
    if expected_token.trim().is_empty() {
        return false;
    }
    let Some(header) = auth_header else {
        return false;
    };
    let Some(provided) = extract_bearer_token(header) else {
        return false;
    };
    constant_time_eq(provided.as_bytes(), expected_token.as_bytes())
}

const PROXY_AND_TUNNEL_HEADERS: [&str; 9] = [
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-real-ip",
    "forwarded",
    "tailscale-funnel-request",
    "tailscale-user-login",
    "tailscale-user-name",
    "cf-connecting-ip",
];

fn strip_host_port(raw_host: &str) -> &str {
    let trimmed = raw_host.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(end_bracket) = rest.find(']') {
            return &trimmed[..=end_bracket + 1];
        }
        return trimmed;
    }
    match trimmed.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host,
        _ => trimmed,
    }
}

/// Returns true only for direct local non-browser MCP clients (such as Antigravity,
/// OpenCode, Claude Code, or Cursor) connecting to loopback without reverse-proxy
/// or browser cross-origin headers. Remote Tailscale Funnel traffic and browser
/// fetch requests always return false so Bearer/OAuth protection stays enforced.
pub(crate) fn is_trusted_local_request(headers: &HeaderMap) -> bool {
    for name in PROXY_AND_TUNNEL_HEADERS {
        if headers.contains_key(name) {
            return false;
        }
    }
    if headers.contains_key(header::ORIGIN)
        || headers.contains_key("sec-fetch-site")
        || headers.contains_key("sec-fetch-mode")
    {
        return false;
    }
    let Some(raw_host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    matches!(
        strip_host_port(raw_host).to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "[::1]"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_tokens_are_64_hex_chars_and_distinct() {
        let a = generate_token();
        let b = generate_token();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert_ne!(a, b);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert!(b.bytes().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn constant_time_eq_handles_equal_unequal_and_different_lengths() {
        assert!(constant_time_eq(b"secret-token-value", b"secret-token-value"));
        assert!(!constant_time_eq(b"secret-token-value", b"secret-token-valuX"));
        assert!(!constant_time_eq(b"secret-token-value", b"Xecret-token-value"));
        assert!(!constant_time_eq(b"secret-token", b"secret-token-value"));
        assert!(!constant_time_eq(b"secret-token-value", b"secret-token"));
        assert!(!constant_time_eq(b"", b"nonempty"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn bearer_header_verification_enforces_scheme_and_constant_time_token() {
        let expected = generate_token();

        assert!(verify_bearer_header(Some(&format!("Bearer {expected}")), &expected));
        assert!(verify_bearer_header(Some(&format!("  bearer   {expected}  ")), &expected));

        // Wrong token of equal length
        let mut wrong = expected.clone();
        let replacement = if wrong.ends_with('a') { "b" } else { "a" };
        wrong.replace_range(wrong.len() - 1.., replacement);
        assert!(!verify_bearer_header(Some(&format!("Bearer {wrong}")), &expected));

        // Prefix / truncated / extended tokens
        assert!(!verify_bearer_header(Some(&format!("Bearer {}", &expected[..32])), &expected));
        assert!(!verify_bearer_header(Some(&format!("Bearer {expected}0")), &expected));

        // Missing, malformed, or wrong auth scheme
        assert!(!verify_bearer_header(None, &expected));
        assert!(!verify_bearer_header(Some(&expected), &expected));
        assert!(!verify_bearer_header(Some(&format!("Basic {expected}")), &expected));
        assert!(!verify_bearer_header(Some("Bearer "), &expected));
        assert!(!verify_bearer_header(Some(&format!("Bearer {expected} extra")), &expected));
        assert!(!verify_bearer_header(Some(&format!("Bearer {expected}")), ""));
    }

    #[test]
    fn trusted_local_request_allows_direct_loopback_and_blocks_proxies_and_browsers() {
        let mut local = HeaderMap::new();
        local.insert(header::HOST, "127.0.0.1:48190".parse().unwrap());
        assert!(is_trusted_local_request(&local));

        let mut localhost = HeaderMap::new();
        localhost.insert(header::HOST, "localhost:48190".parse().unwrap());
        assert!(is_trusted_local_request(&localhost));

        let mut ipv6 = HeaderMap::new();
        ipv6.insert(header::HOST, "[::1]:48190".parse().unwrap());
        assert!(is_trusted_local_request(&ipv6));

        // Tailscale Funnel / reverse proxy headers must never bypass auth
        let mut funnel = local.clone();
        funnel.insert("tailscale-funnel-request", "?1".parse().unwrap());
        assert!(!is_trusted_local_request(&funnel));

        let mut xff = local.clone();
        xff.insert("x-forwarded-host", "node.tailnet.ts.net".parse().unwrap());
        assert!(!is_trusted_local_request(&xff));

        // Browser cross-origin requests must never bypass auth
        let mut browser_origin = local.clone();
        browser_origin.insert(header::ORIGIN, "https://evil.example".parse().unwrap());
        assert!(!is_trusted_local_request(&browser_origin));

        let mut sec_fetch = local.clone();
        sec_fetch.insert("sec-fetch-site", "cross-site".parse().unwrap());
        assert!(!is_trusted_local_request(&sec_fetch));

        // DNS rebinding / remote Host headers must never bypass auth
        let mut rebind = HeaderMap::new();
        rebind.insert(header::HOST, "rebind.evil.example:48190".parse().unwrap());
        assert!(!is_trusted_local_request(&rebind));

        assert!(!is_trusted_local_request(&HeaderMap::new()));
    }
}
