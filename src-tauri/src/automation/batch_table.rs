use std::{
    collections::{HashMap, HashSet},
    fs::OpenOptions,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

use calamine::{open_workbook_auto_from_rs, Data, Reader};
use serde::{Deserialize, Serialize};
use tauri::Url;

use super::bulk_project::normalize_asset_stem;

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "avif"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchSpreadsheetPreview {
    pub(crate) path: String,
    pub(crate) sheet_names: Vec<String>,
    pub(crate) active_sheet: String,
    pub(crate) headers: Vec<String>,
    pub(crate) row_count: usize,
    pub(crate) sample_rows: Vec<HashMap<String, String>>,
}

#[derive(Debug, Clone)]
pub(crate) struct LoadedSpreadsheet {
    pub(crate) preview: BatchSpreadsheetPreview,
    pub(crate) rows: Vec<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchGlobalAsset {
    pub(crate) name: String,
    pub(crate) path: String,
    #[serde(default = "default_true")]
    pub(crate) attach_image: bool,
    #[serde(default = "default_true")]
    pub(crate) attach_video: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BatchRefSource {
    LocalFile { path: PathBuf, canvas_stem: String },
    RemoteUrl { url: String, canvas_stem: String },
    GeneratedImage { canvas_stem: String },
}

impl BatchRefSource {
    pub(crate) fn canvas_stem(&self) -> &str {
        match self {
            Self::LocalFile { canvas_stem, .. }
            | Self::RemoteUrl { canvas_stem, .. }
            | Self::GeneratedImage { canvas_stem } => canvas_stem,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ResolvedPromptStage {
    pub(crate) prompt: String,
    pub(crate) refs: Vec<BatchRefSource>,
}

/// Opens a file with full Windows read-share flags so spreadsheets open in Microsoft Excel
/// can still be read cleanly without sharing violation errors.
pub(crate) fn read_file_read_share(path: &Path) -> Result<Vec<u8>, String> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ (1) | FILE_SHARE_WRITE (2) | FILE_SHARE_DELETE (4)
        opts.share_mode(0x07);
    }
    let mut file = opts
        .open(path)
        .map_err(|err| format!("Failed to open '{}': {err}", path.display()))?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)
        .map_err(|err| format!("Failed to read '{}': {err}", path.display()))?;
    Ok(buf)
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.trim().to_string(),
        Data::Error(e) => format!("{e:?}"),
    }
}

fn parse_csv_bytes(bytes: &[u8]) -> Result<Vec<Vec<String>>, String> {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim_start_matches('\u{feff}');
    let first_line = trimmed.lines().next().unwrap_or("");
    let comma_count = first_line.matches(',').count();
    let semi_count = first_line.matches(';').count();
    let delim = if semi_count > comma_count { ';' } else { ',' };

    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut chars = trimmed.chars().peekable();
    let mut in_quotes = false;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else if ch == '"' && field.is_empty() {
            in_quotes = true;
        } else if ch == delim {
            row.push(field.trim().to_string());
            field.clear();
        } else if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(field.trim().to_string());
            field.clear();
            if row.iter().any(|c| !c.is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else if ch == '\n' {
            row.push(field.trim().to_string());
            field.clear();
            if row.iter().any(|c| !c.is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            field.push(ch);
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field.trim().to_string());
        if row.iter().any(|c| !c.is_empty()) {
            rows.push(row);
        }
    }
    Ok(rows)
}

pub(crate) fn load_spreadsheet(
    path: &Path,
    requested_sheet: Option<&str>,
) -> Result<LoadedSpreadsheet, String> {
    if !path.is_file() {
        return Err(format!("Spreadsheet file not found: {}", path.display()));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let bytes = read_file_read_share(path)?;
    let (sheet_names, active_sheet, raw_rows): (Vec<String>, String, Vec<Vec<String>>) =
        if ext == "csv" {
            let parsed = parse_csv_bytes(&bytes)?;
            (vec!["CSV".to_string()], "CSV".to_string(), parsed)
        } else if matches!(ext.as_str(), "xlsx" | "xls" | "xlsm" | "xlsb" | "ods") {
            let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes))
                .map_err(|err| format!("Failed to parse spreadsheet: {err}"))?;
            let sheets = wb.sheet_names().to_vec();
            if sheets.is_empty() {
                return Err("Spreadsheet contains no sheets.".into());
            }
            let target_sheet = requested_sheet
                .map(str::trim)
                .filter(|s| !s.is_empty() && sheets.iter().any(|name| name == s))
                .map(str::to_string)
                .unwrap_or_else(|| sheets[0].clone());
            let range = wb
                .worksheet_range(&target_sheet)
                .map_err(|err| format!("Failed to read sheet '{target_sheet}': {err}"))?;
            let mut out = Vec::new();
            for r in range.rows() {
                let vals: Vec<String> = r.iter().map(cell_to_string).collect();
                if vals.iter().any(|v| !v.is_empty()) {
                    out.push(vals);
                }
            }
            (sheets, target_sheet, out)
        } else {
            return Err("Unsupported spreadsheet format. Use .xlsx, .xls, or .csv.".into());
        };

    if raw_rows.is_empty() {
        return Err("Spreadsheet is empty.".into());
    }

    let mut headers: Vec<String> = Vec::new();
    let mut seen_headers: HashMap<String, usize> = HashMap::new();
    for (idx, h) in raw_rows[0].iter().enumerate() {
        let base = if h.trim().is_empty() {
            format!("Column_{}", idx + 1)
        } else {
            h.trim().to_string()
        };
        let key = base.to_ascii_lowercase();
        let count = seen_headers.entry(key).or_insert(0);
        *count += 1;
        let final_name = if *count == 1 {
            base
        } else {
            format!("{base}_{count}")
        };
        headers.push(final_name);
    }

    let mut rows: Vec<HashMap<String, String>> = Vec::new();
    for raw in raw_rows.iter().skip(1) {
        let mut map = HashMap::new();
        for (idx, header) in headers.iter().enumerate() {
            let val = raw.get(idx).cloned().unwrap_or_default();
            map.insert(header.clone(), val);
        }
        if map.values().any(|v| !v.is_empty()) {
            rows.push(map);
        }
    }

    let sample_rows = rows.iter().take(5).cloned().collect();
    let preview = BatchSpreadsheetPreview {
        path: path.to_string_lossy().into_owned(),
        sheet_names,
        active_sheet,
        headers,
        row_count: rows.len(),
        sample_rows,
    };

    Ok(LoadedSpreadsheet { preview, rows })
}

pub(crate) fn validate_global_assets(assets: &[BatchGlobalAsset]) -> Result<(), String> {
    let mut seen = HashSet::new();
    for asset in assets {
        let name = asset.name.trim();
        if name.is_empty() {
            return Err("Every Global Asset must have a placeholder name.".into());
        }
        let low = name.to_ascii_lowercase();
        if low == "gen_image" {
            return Err("'gen_image' is reserved for generated images. Choose another asset name.".into());
        }
        if !seen.insert(low) {
            return Err(format!("Duplicate Global Asset name '{name}'. Each asset name must be unique."));
        }
        if !Path::new(asset.path.trim()).is_file() {
            return Err(format!("Global Asset '{name}' file not found: {}", asset.path));
        }
    }
    Ok(())
}

/// Validates whether a cell value looks like a valid image URL or an existing local image path.
pub(crate) fn classify_image_value(raw: &str) -> Option<Result<String, PathBuf>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(url) = Url::parse(trimmed) {
        if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
            let path_low = url.path().to_ascii_lowercase();
            let has_img_ext = IMAGE_EXTENSIONS
                .iter()
                .any(|ext| path_low.ends_with(&format!(".{ext}")));
            // Also recognize common image CDN paths (e.g. Shopee / Susercontent / Google CDN)
            let is_known_img_cdn = url.host_str().is_some_and(|h| {
                let hl = h.to_ascii_lowercase();
                (hl.contains("susercontent.com") || hl.starts_with("cf.shopee."))
                    && path_low.contains("/file/")
            });
            if has_img_ext || is_known_img_cdn {
                return Some(Ok(url.to_string()));
            }
            return None;
        }
    }
    let p = Path::new(trimmed);
    if p.is_file() {
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
            return Some(Err(p.to_path_buf()));
        }
    }
    None
}

fn is_json_prompt(template: &str) -> bool {
    let t = template.trim();
    if !(t.starts_with('{') || t.starts_with('[')) {
        return false;
    }
    // Replace {{...}} and @{{...}} with safe placeholder strings to verify valid JSON structure
    let mut probe = String::with_capacity(t.len());
    let chars: Vec<char> = t.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '@' && i + 2 < chars.len() && chars[i + 1] == '{' && chars[i + 2] == '{' {
            if let Some(end) = find_closing_braces(&chars, i + 3) {
                probe.push_str("placeholder");
                i = end + 2;
                continue;
            }
        }
        if i + 1 < chars.len() && chars[i] == '{' && chars[i + 1] == '{' {
            if let Some(end) = find_closing_braces(&chars, i + 2) {
                probe.push_str("placeholder");
                i = end + 2;
                continue;
            }
        }
        probe.push(chars[i]);
        i += 1;
    }
    serde_json::from_str::<serde_json::Value>(&probe).is_ok()
}

fn escape_json_inner(val: &str) -> String {
    let serialized = serde_json::to_string(val).unwrap_or_else(|_| format!("\"{val}\""));
    serialized
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(val)
        .to_string()
}

fn find_closing_braces(chars: &[char], start: usize) -> Option<usize> {
    let mut i = start;
    while i + 1 < chars.len() {
        if chars[i] == '}' && chars[i + 1] == '}' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn lookup_row_value<'a>(row: &'a HashMap<String, String>, token: &str) -> Option<&'a str> {
    let key = token.trim();
    if let Some(v) = row.get(key) {
        return Some(v.as_str());
    }
    row.iter()
        .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
        .map(|(_, v)| v.as_str())
}

fn lookup_global_asset<'a>(
    assets: &'a [BatchGlobalAsset],
    token: &str,
) -> Option<&'a BatchGlobalAsset> {
    let key = token.trim();
    assets
        .iter()
        .find(|a| a.name.trim().eq_ignore_ascii_case(key))
}

fn push_unique_ref(refs: &mut Vec<BatchRefSource>, item: BatchRefSource) {
    if !refs.iter().any(|r| r.canvas_stem() == item.canvas_stem()) {
        refs.push(item);
    }
}

/// Resolves a prompt containing `{{Column}}` text substitutions and `@{{AssetOrColumn}}` image mentions.
/// Also appends any checked Global Assets (and `gen_image` when `gen_image_stem` is Some) that were
/// not explicitly referenced inline via `@{{...}}`.
pub(crate) fn resolve_prompt_stage(
    template: &str,
    row_number: usize,
    row: &HashMap<String, String>,
    global_assets: &[BatchGlobalAsset],
    is_image_stage: bool,
    dual_stage: bool,
    gen_image_stem: Option<&str>,
) -> Result<ResolvedPromptStage, String> {
    let json_mode = is_json_prompt(template);
    let chars: Vec<char> = template.chars().collect();
    let mut out = String::with_capacity(template.len() + 64);
    let mut refs: Vec<BatchRefSource> = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        // Case 1: @{{Token}} -> Asset / Image mention
        if chars[i] == '@' && i + 2 < chars.len() && chars[i + 1] == '{' && chars[i + 2] == '{' {
            if let Some(end) = find_closing_braces(&chars, i + 3) {
                let token: String = chars[i + 3..end].iter().collect();
                let clean_token = token.trim();
                if clean_token.eq_ignore_ascii_case("gen_image") {
                    if let Some(stem) = gen_image_stem {
                        out.push('@');
                        out.push_str(stem);
                        push_unique_ref(
                            &mut refs,
                            BatchRefSource::GeneratedImage {
                                canvas_stem: stem.to_string(),
                            },
                        );
                    } else {
                        return Err("@{{gen_image}} is used in Video Prompt, but Image Prompt is disabled or empty.".into());
                    }
                } else if let Some(asset) = lookup_global_asset(global_assets, clean_token) {
                    let path = PathBuf::from(asset.path.trim());
                    let stem = normalize_asset_stem(asset.name.trim());
                    out.push('@');
                    out.push_str(&stem);
                    push_unique_ref(
                        &mut refs,
                        BatchRefSource::LocalFile {
                            path,
                            canvas_stem: stem,
                        },
                    );
                } else if let Some(cell_val) = lookup_row_value(row, clean_token) {
                    match classify_image_value(cell_val) {
                        Some(Ok(url)) => {
                            let stem = normalize_asset_stem(&format!("r{row_number}_{clean_token}"));
                            out.push('@');
                            out.push_str(&stem);
                            push_unique_ref(
                                &mut refs,
                                BatchRefSource::RemoteUrl {
                                    url,
                                    canvas_stem: stem,
                                },
                            );
                        }
                        Some(Err(local_path)) => {
                            let stem = normalize_asset_stem(&format!("r{row_number}_{clean_token}"));
                            out.push('@');
                            out.push_str(&stem);
                            push_unique_ref(
                                &mut refs,
                                BatchRefSource::LocalFile {
                                    path: local_path,
                                    canvas_stem: stem,
                                },
                            );
                        }
                        None => {
                            return Err(format!(
                                "invalid image URL/path in @{{{{{clean_token}}}}} ('{}')",
                                cell_val.chars().take(60).collect::<String>()
                            ));
                        }
                    }
                } else {
                    return Err(format!("unknown asset or column '@{{{{{clean_token}}}}}'"));
                }
                i = end + 2;
                continue;
            }
        }

        // Case 2: {{Column}} -> Plaintext / JSON-escaped text substitution
        if i + 1 < chars.len() && chars[i] == '{' && chars[i + 1] == '{' {
            if let Some(end) = find_closing_braces(&chars, i + 2) {
                let token: String = chars[i + 2..end].iter().collect();
                let clean_token = token.trim();
                if let Some(cell_val) = lookup_row_value(row, clean_token) {
                    if json_mode {
                        out.push_str(&escape_json_inner(cell_val));
                    } else {
                        out.push_str(cell_val);
                    }
                } else {
                    // Preserve literal if not a known column
                    out.push_str("{{");
                    out.push_str(&token);
                    out.push_str("}}");
                }
                i = end + 2;
                continue;
            }
        }

        out.push(chars[i]);
        i += 1;
    }

    // Auto-attach checked Global Assets for this stage even if omitted from inline @{{...}}.
    // When running in single-stage mode (Video-only or Image-only), the per-stage checkboxes
    // are hidden in the UI, so every configured Global Asset is always attached.
    for asset in global_assets {
        let enabled = if !dual_stage {
            true
        } else if is_image_stage {
            asset.attach_image
        } else {
            asset.attach_video
        };
        if enabled {
            let stem = normalize_asset_stem(asset.name.trim());
            push_unique_ref(
                &mut refs,
                BatchRefSource::LocalFile {
                    path: PathBuf::from(asset.path.trim()),
                    canvas_stem: stem,
                },
            );
        }
    }

    // Auto-attach Step 1 generated image to Step 2 Video Prompt even if @{{gen_image}} wasn't written
    if !is_image_stage {
        if let Some(stem) = gen_image_stem {
            push_unique_ref(
                &mut refs,
                BatchRefSource::GeneratedImage {
                    canvas_stem: stem.to_string(),
                },
            );
        }
    }

    Ok(ResolvedPromptStage { prompt: out, refs })
}

pub(crate) fn resolve_output_subfolder(base_output_dir: &Path, is_image: bool) -> PathBuf {
    base_output_dir.join(if is_image { "image" } else { "video" })
}

pub(crate) fn sanitize_filename_stem(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_us = false;
    for ch in raw.trim().chars() {
        let bad = matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control();
        if bad || ch.is_whitespace() {
            if !prev_us && !out.is_empty() {
                out.push('_');
                prev_us = true;
            }
        } else {
            out.push(ch);
            prev_us = false;
        }
    }
    let trimmed = out.trim_matches(|c: char| c == '_' || c == '.').to_string();
    trimmed.chars().take(96).collect()
}

/// Resolves an optional `{{Column}}` filename pattern into a sanitized filename stem.
/// Returns `None` when the pattern is empty (meaning: use Google Flow's original download filename).
pub(crate) fn resolve_filename_stem(
    pattern: &str,
    row: &HashMap<String, String>,
) -> Option<String> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if i + 1 < chars.len() && chars[i] == '{' && chars[i + 1] == '{' {
            if let Some(end) = find_closing_braces(&chars, i + 2) {
                let token: String = chars[i + 2..end].iter().collect();
                if let Some(val) = lookup_row_value(row, token.trim()) {
                    out.push_str(val);
                }
                i = end + 2;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    let cleaned = sanitize_filename_stem(&out);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub(crate) fn find_existing_output(dir: &Path, stem: &str, is_image: bool) -> Option<PathBuf> {
    let exts: &[&str] = if is_image {
        &["jpg", "jpeg", "png", "webp", "gif"]
    } else {
        &["mp4", "webm"]
    };
    for ext in exts {
        let candidate = dir.join(format!("{stem}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub(crate) fn unique_output_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..10_000 {
        let cand = dir.join(format!("{stem} ({n}).{ext}"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{stem}_{}.{ext}", uuid::Uuid::new_v4()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_plaintext_and_json_escaped_tokens_with_space_headers() {
        let mut row = HashMap::new();
        row.insert("Nama Produk".into(), "Cardigan \"Monica\" Pita".into());
        row.insert(
            "Gambar Produk".into(),
            "https://down-id.img.susercontent.com/file/id-11134207-7r98o-abc.webp".into(),
        );
        row.insert("Link Produk".into(), "https://shopee.co.id/product/123".into());

        let assets = vec![BatchGlobalAsset {
            name: "env".into(),
            path: "C:\\fake\\env.png".into(),
            attach_image: true,
            attach_video: false,
        }];

        // Plaintext prompt
        let plain = resolve_prompt_stage(
            "Use {{Nama Produk}} from @{{Gambar Produk}} in @{{env}}",
            1,
            &row,
            &assets,
            true,
            true,
            None,
        )
        .unwrap();
        assert_eq!(
            plain.prompt,
            "Use Cardigan \"Monica\" Pita from @r1_gambar_produk in @env"
        );
        assert_eq!(plain.refs.len(), 2);

        // JSON prompt escapes quotes automatically
        let json_res = resolve_prompt_stage(
            r#"{"product": "{{Nama Produk}}", "ref": "@{{Gambar Produk}}"}"#,
            1,
            &row,
            &assets,
            true,
            true,
            None,
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json_res.prompt).unwrap();
        assert_eq!(parsed["product"], "Cardigan \"Monica\" Pita");

        // Non-image product link fails cleanly when used as @{{Link Produk}}
        let bad = resolve_prompt_stage("Show @{{Link Produk}}", 1, &row, &assets, true, true, None);
        assert!(bad.is_err());

        // Step 2 auto-attaches gen_image even when omitted from Video Prompt
        let vid = resolve_prompt_stage(
            "Smooth zoom in",
            1,
            &row,
            &assets,
            false,
            true,
            Some("r1_gen_image"),
        )
        .unwrap();
        assert_eq!(vid.refs.len(), 1);
        assert_eq!(vid.refs[0].canvas_stem(), "r1_gen_image");
    }

    #[test]
    fn resolves_output_subfolders_and_filename_patterns() {
        let base = Path::new("D:\\affiliate");
        assert_eq!(resolve_output_subfolder(base, true), Path::new("D:\\affiliate\\image"));
        assert_eq!(resolve_output_subfolder(base, false), Path::new("D:\\affiliate\\video"));

        let mut row = HashMap::new();
        row.insert("Nama Produk".into(), "Cardigan: Pita / Mint".into());
        assert_eq!(resolve_filename_stem("", &row), None);
        assert_eq!(
            resolve_filename_stem("{{Nama Produk}}", &row).as_deref(),
            Some("Cardigan_Pita_Mint")
        );
    }
}
