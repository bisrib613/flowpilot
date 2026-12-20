//! API keys of the Affiliate brains and services, kept in Windows Credential Manager.
//! The UI can only ask which keys are set; the keys themselves are read by Rust when it calls the API.
use std::collections::BTreeMap;

use keyring::Entry;

const SERVICE: &str = "Flowpilot.Affiliate";
/// Several keys may be pasted, comma or newline separated (rotated per request, like Affiauto).
const MAX_LEN: usize = 4096;

/// Kinds of key the Affiliate menu stores.
pub(crate) const KEY_KINDS: [&str; 9] = ["claude", "gemini", "groq", "openai", "deepseek", "sumopod", "helbi", "nexabot", "threads"];

fn entry(kind: &str) -> Result<Entry, String> {
    if !KEY_KINDS.contains(&kind) {
        return Err(format!("Jenis key tidak dikenal: {kind}"));
    }
    Entry::new(SERVICE, kind).map_err(|_| "Credential Manager tidak tersedia".into())
}

pub(crate) fn valid_key(key: &str) -> bool {
    let key = key.trim();
    !key.is_empty() && key.len() <= MAX_LEN && !key.chars().any(|c| c.is_control() && c != '\n' && c != '\r')
}

/// The saved key(s) of a kind, for Rust callers only.
#[allow(dead_code)] // used by the brain and posting clients (Fase 3 and 6)
pub(crate) fn read_key(kind: &str) -> Result<Option<String>, String> {
    match entry(kind)?.get_password() {
        Ok(key) => Ok(Some(key)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("Key tidak bisa dibaca dari Credential Manager".into()),
    }
}

#[tauri::command]
pub fn affiliate_keys_status() -> Result<BTreeMap<String, bool>, String> {
    let mut out = BTreeMap::new();
    for kind in KEY_KINDS {
        let set = matches!(entry(kind)?.get_password(), Ok(ref k) if !k.trim().is_empty());
        out.insert(kind.to_string(), set);
    }
    Ok(out)
}

#[tauri::command]
pub fn affiliate_key_save(kind: String, key: String) -> Result<(), String> {
    if !valid_key(&key) {
        return Err("Isi key yang valid (maksimal 4096 karakter).".into());
    }
    entry(&kind)?.set_password(key.trim()).map_err(|_| "Key tidak bisa disimpan".into())
}

#[tauri::command]
pub fn affiliate_key_delete(kind: String) -> Result<(), String> {
    match entry(&kind)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("Key tidak bisa dihapus".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_checked_before_they_reach_credential_manager() {
        assert!(valid_key("sk-abc"));
        assert!(valid_key("gsk_1,\ngsk_2"));
        assert!(!valid_key("   "));
        assert!(!valid_key("a\u{0}b"));
        assert!(!valid_key(&"x".repeat(MAX_LEN + 1)));
        assert!(entry("unknown").is_err());
    }
}
