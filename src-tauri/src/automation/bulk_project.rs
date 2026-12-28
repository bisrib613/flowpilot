use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

const MAX_WINDOWS_NAME_CHARS: usize = 120;
const MAX_PROMPT_PREVIEW_CHARS: usize = 72;
const RESERVED_WINDOWS_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];
const IMAGE_EXTENSIONS: &[&str] = &[".jpeg", ".webp", ".jpg", ".png", ".gif"];

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct BulkProjectJson {
    #[serde(default, alias = "projectName", alias = "name")]
    pub(crate) project_name: Option<String>,
    #[serde(default)]
    pub(crate) assets: Vec<BulkAssetJson>,
    #[serde(default)]
    pub(crate) videos: Vec<BulkVideoJson>,
    #[serde(default)]
    pub(crate) episodes: Vec<BulkEpisodeJson>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct BulkEpisodeJson {
    #[serde(default, alias = "episode_number", alias = "episodeNumber")]
    pub(crate) episode: Option<usize>,
    #[serde(default)]
    pub(crate) title: Option<String>,
    #[serde(default)]
    pub(crate) videos: Vec<BulkVideoJson>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct BulkAssetJson {
    pub(crate) filename: String,
    #[serde(default)]
    pub(crate) assets: Vec<String>,
    pub(crate) prompt: String,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct BulkVideoJson {
    #[serde(default, alias = "sceneNumber", alias = "scene", alias = "clip")]
    pub(crate) scene_number: Option<usize>,
    #[serde(default)]
    pub(crate) duration: Option<u32>,
    #[serde(default)]
    pub(crate) assets: Vec<String>,
    pub(crate) prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NormalizedAsset {
    pub(crate) index: usize,
    pub(crate) stem: String,
    pub(crate) assets: Vec<String>,
    pub(crate) prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NormalizedVideo {
    pub(crate) index: usize,
    pub(crate) scene_number: usize,
    pub(crate) duration: Option<u32>,
    pub(crate) assets: Vec<String>,
    pub(crate) prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NormalizedEpisode {
    pub(crate) episode: usize,
    pub(crate) title: Option<String>,
    pub(crate) videos: Vec<NormalizedVideo>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NormalizedBulkProject {
    pub(crate) project_name: String,
    pub(crate) assets: Vec<NormalizedAsset>,
    pub(crate) videos: Vec<NormalizedVideo>,
    pub(crate) episodes: Vec<NormalizedEpisode>,
    pub(crate) is_episodic: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkClipSummary {
    pub(crate) scene_number: usize,
    pub(crate) duration: Option<u32>,
    pub(crate) prompt_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkEpisodeSummary {
    pub(crate) episode: usize,
    pub(crate) title: Option<String>,
    pub(crate) video_count: usize,
    pub(crate) clips: Vec<BulkClipSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkProjectPreview {
    pub(crate) json_path: String,
    pub(crate) file_name: String,
    pub(crate) project_name: String,
    pub(crate) asset_count: usize,
    pub(crate) video_count: usize,
    pub(crate) asset_names: Vec<String>,
    pub(crate) episode_count: usize,
    pub(crate) episodes: Vec<BulkEpisodeSummary>,
    pub(crate) has_custom_duration: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PromptSegment {
    Text(String),
    Mention(String),
}

fn parse_percent_byte(bytes: &[u8], idx: usize) -> Option<u8> {
    if idx + 2 >= bytes.len() || bytes[idx] != b'%' {
        return None;
    }
    let hi = (bytes[idx + 1] as char).to_digit(16)?;
    let lo = (bytes[idx + 2] as char).to_digit(16)?;
    Some(((hi << 4) | lo) as u8)
}

fn percent_decode_utf8(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'%' {
            if let Some(b0) = parse_percent_byte(bytes, i) {
                let expected_len = match b0 {
                    0x00..=0x7F => 1,
                    0xC2..=0xDF => 2,
                    0xE0..=0xEF => 3,
                    0xF0..=0xF4 => 4,
                    _ => 0,
                };
                if expected_len > 0 {
                    let mut buf = [0u8; 4];
                    buf[0] = b0;
                    let mut ok = true;
                    for k in 1..expected_len {
                        match parse_percent_byte(bytes, i + k * 3) {
                            Some(b) => buf[k] = b,
                            None => {
                                ok = false;
                                break;
                            }
                        }
                    }
                    if ok {
                        if let Ok(decoded) = std::str::from_utf8(&buf[..expected_len]) {
                            out.push_str(decoded);
                            i += expected_len * 3;
                            continue;
                        }
                    }
                }
            }
            out.push('%');
            i += 1;
            continue;
        }

        let ch = raw[i..].chars().next().expect("valid utf8 boundary");
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

fn is_uuid_36(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (idx, &ch) in b.iter().enumerate() {
        if matches!(idx, 8 | 13 | 18 | 23) {
            if ch != b'-' {
                return false;
            }
        } else if !ch.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn strip_trailing_uuid_suffixes(mut s: &str) -> &str {
    loop {
        s = s.trim();
        let bytes = s.as_bytes();
        if bytes.len() >= 37 {
            let sep_idx = bytes.len() - 37;
            let sep = bytes[sep_idx];
            if (sep == b'-' || sep == b'_') && s.is_char_boundary(sep_idx) && is_uuid_36(&s[sep_idx + 1..]) {
                s = &s[..sep_idx];
                continue;
            }
        }
        return s;
    }
}

/// Decodes valid UTF-8 `%XX` sequences and strips trailing `-<uuid>` / `_<uuid>` suffixes
/// commonly appended by agent/download pipelines.
pub(crate) fn clean_agent_filename(raw: &str) -> String {
    let decoded = percent_decode_utf8(raw);
    strip_trailing_uuid_suffixes(&decoded).to_string()
}

pub(crate) fn sanitize_windows_name(raw: &str) -> String {
    let agent_clean = clean_agent_filename(raw);
    let replaced: String = agent_clean
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                ' '
            } else {
                ch
            }
        })
        .collect();

    let collapsed = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut clean = collapsed
        .trim_matches(|ch: char| ch == '.' || ch.is_whitespace())
        .to_string();

    if clean.chars().count() > MAX_WINDOWS_NAME_CHARS {
        clean = clean.chars().take(MAX_WINDOWS_NAME_CHARS).collect();
        clean = clean
            .trim_matches(|ch: char| ch == '.' || ch.is_whitespace())
            .to_string();
    }

    if clean.is_empty() {
        return "Bulk Video".to_string();
    }

    let upper = clean.to_ascii_uppercase();
    let stem_upper = upper.split('.').next().unwrap_or(&upper);
    if RESERVED_WINDOWS_NAMES.contains(&stem_upper) {
        clean.push_str("_project");
    }

    clean
}

pub(crate) fn normalize_asset_stem(raw: &str) -> String {
    let agent_clean = clean_agent_filename(raw);
    let trimmed = agent_clean.trim().trim_start_matches('@').trim();
    let lower = trimmed.to_ascii_lowercase();
    let without_ext = IMAGE_EXTENSIONS
        .iter()
        .find_map(|ext| lower.strip_suffix(ext).map(|_| &trimmed[..trimmed.len() - ext.len()]))
        .unwrap_or(trimmed);
    // Strip any trailing UUID exposed once an image extension has been removed.
    let without_uuid = strip_trailing_uuid_suffixes(without_ext);

    without_uuid
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect::<String>()
        .trim()
        .to_string()
}

fn normalize_video_list(
    raw_videos: Vec<BulkVideoJson>,
    episode_num: Option<usize>,
) -> Result<Vec<NormalizedVideo>, String> {
    let mut videos = Vec::with_capacity(raw_videos.len());
    let mut seen_scenes = HashSet::new();
    for (idx, video) in raw_videos.into_iter().enumerate() {
        let prompt = video.prompt.trim().to_string();
        if prompt.is_empty() {
            return match episode_num {
                Some(ep) => Err(format!(
                    "Episode #{ep} video #{} has an empty prompt.",
                    idx + 1
                )),
                None => Err(format!("Video #{} has an empty prompt.", idx + 1)),
            };
        }
        let mut video_assets = Vec::new();
        let mut seen_video_assets = HashSet::new();
        for raw_name in video.assets {
            let stem = normalize_asset_stem(&raw_name);
            if !stem.is_empty() && seen_video_assets.insert(stem.to_ascii_lowercase()) {
                video_assets.push(stem);
            }
        }
        let scene_number = video.scene_number.filter(|n| *n > 0).unwrap_or(idx + 1);
        if !seen_scenes.insert(scene_number) {
            return match episode_num {
                Some(ep) => Err(format!(
                    "Duplicate scene/clip number {scene_number} in episode #{ep}."
                )),
                None => Err(format!("Duplicate scene/clip number {scene_number} in \"videos\".")),
            };
        }
        videos.push(NormalizedVideo {
            index: idx,
            scene_number,
            duration: video.duration.filter(|d| *d > 0),
            assets: video_assets,
            prompt,
        });
    }
    Ok(videos)
}

fn truncate_prompt_preview(prompt: &str) -> String {
    let collapsed = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_PROMPT_PREVIEW_CHARS {
        return collapsed;
    }
    let head: String = collapsed
        .chars()
        .take(MAX_PROMPT_PREVIEW_CHARS - 3)
        .collect();
    format!("{}...", head.trim_end())
}

pub(crate) fn parse_project_str(
    raw: &str,
    fallback_name: &str,
) -> Result<NormalizedBulkProject, String> {
    let clean_raw = raw.strip_prefix('\u{FEFF}').unwrap_or(raw);
    let parsed: BulkProjectJson =
        serde_json::from_str(clean_raw).map_err(|err| format!("Invalid project JSON: {err}"))?;

    if parsed.videos.is_empty() && parsed.episodes.is_empty() {
        return Err(
            "Project JSON must contain at least 1 item in \"videos\" or \"episodes\".".into(),
        );
    }
    if !parsed.videos.is_empty() && !parsed.episodes.is_empty() {
        return Err(
            "Project JSON cannot define both root \"videos\" and \"episodes\". Use one format."
                .into(),
        );
    }

    let chosen_name = parsed
        .project_name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| {
            let trimmed = fallback_name.trim();
            if trimmed.is_empty() {
                "Bulk Video"
            } else {
                trimmed
            }
        });
    let project_name = sanitize_windows_name(chosen_name);

    let mut seen_assets = HashSet::new();
    let mut assets = Vec::with_capacity(parsed.assets.len());
    for (idx, asset) in parsed.assets.into_iter().enumerate() {
        let stem = normalize_asset_stem(&asset.filename);
        if stem.is_empty() {
            return Err(format!("Asset #{} is missing a valid filename.", idx + 1));
        }
        let stem_lower = stem.to_ascii_lowercase();
        if !seen_assets.insert(stem_lower.clone()) {
            return Err(format!("Duplicate asset filename \"{stem}\" in assets list."));
        }
        let prompt = asset.prompt.trim().to_string();
        if prompt.is_empty() {
            return Err(format!("Asset \"{stem}\" has an empty prompt."));
        }
        let mut ref_assets = Vec::new();
        let mut seen_refs = HashSet::new();
        for raw_ref in asset.assets {
            let ref_stem = normalize_asset_stem(&raw_ref);
            let ref_lower = ref_stem.to_ascii_lowercase();
            if ref_lower == stem_lower {
                return Err(format!("Asset \"{stem}\" cannot reference itself."));
            }
            if !ref_stem.is_empty() && seen_refs.insert(ref_lower) {
                ref_assets.push(ref_stem);
            }
        }
        assets.push(NormalizedAsset {
            index: idx,
            stem,
            assets: ref_assets,
            prompt,
        });
    }

    // Ensure no generated asset references another generated asset declared after it.
    let asset_positions: HashMap<String, usize> = assets
        .iter()
        .map(|a| (a.stem.to_ascii_lowercase(), a.index))
        .collect();
    for asset in &assets {
        for ref_stem in &asset.assets {
            if let Some(&dep_idx) = asset_positions.get(&ref_stem.to_ascii_lowercase()) {
                if dep_idx > asset.index {
                    return Err(format!(
                        "Asset \"{}\" references \"{ref_stem}\" which is generated later (item #{}). Place \"{ref_stem}\" earlier in \"assets\".",
                        asset.stem,
                        dep_idx + 1
                    ));
                }
            }
        }
    }

    let is_episodic = !parsed.episodes.is_empty();
    let (videos, episodes) = if is_episodic {
        let mut seen_episodes = HashSet::new();
        let mut flat_videos = Vec::new();
        let mut normalized_episodes = Vec::with_capacity(parsed.episodes.len());

        for (ep_idx, raw_ep) in parsed.episodes.into_iter().enumerate() {
            let ep_num = raw_ep.episode.filter(|n| *n > 0).unwrap_or(ep_idx + 1);
            if !seen_episodes.insert(ep_num) {
                return Err(format!("Duplicate episode number {ep_num} in \"episodes\"."));
            }
            if raw_ep.videos.is_empty() {
                return Err(format!(
                    "Episode #{ep_num} must contain at least 1 item in \"videos\"."
                ));
            }
            let title = raw_ep
                .title
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty());
            let ep_videos = normalize_video_list(raw_ep.videos, Some(ep_num))?;
            flat_videos.extend(ep_videos.iter().cloned());
            normalized_episodes.push(NormalizedEpisode {
                episode: ep_num,
                title,
                videos: ep_videos,
            });
        }
        (flat_videos, normalized_episodes)
    } else {
        let single_videos = normalize_video_list(parsed.videos, None)?;
        let synthetic_episode = NormalizedEpisode {
            episode: 1,
            title: None,
            videos: single_videos.clone(),
        };
        (single_videos, vec![synthetic_episode])
    };

    Ok(NormalizedBulkProject {
        project_name,
        assets,
        videos,
        episodes,
        is_episodic,
    })
}

pub(crate) fn parse_project_preview_from_str(
    raw: &str,
    fallback_name: &str,
    saved_json_path: &Path,
) -> Result<(NormalizedBulkProject, BulkProjectPreview), String> {
    let project = parse_project_str(raw, fallback_name)?;
    let episode_summaries: Vec<BulkEpisodeSummary> = project
        .episodes
        .iter()
        .map(|ep| BulkEpisodeSummary {
            episode: ep.episode,
            title: ep.title.clone(),
            video_count: ep.videos.len(),
            clips: ep
                .videos
                .iter()
                .map(|v| BulkClipSummary {
                    scene_number: v.scene_number,
                    duration: v.duration,
                    prompt_preview: truncate_prompt_preview(&v.prompt),
                })
                .collect(),
        })
        .collect();
    let has_custom_duration = project.videos.iter().any(|v| v.duration.is_some());

    let preview = BulkProjectPreview {
        json_path: saved_json_path.to_string_lossy().into_owned(),
        file_name: saved_json_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("project.json")
            .to_string(),
        project_name: project.project_name.clone(),
        asset_count: project.assets.len(),
        video_count: project.videos.len(),
        asset_names: project.assets.iter().map(|a| a.stem.clone()).collect(),
        episode_count: if project.is_episodic {
            project.episodes.len()
        } else {
            0
        },
        episodes: episode_summaries,
        has_custom_duration,
    };
    Ok((project, preview))
}

pub(crate) fn load_project_file(
    path: &Path,
) -> Result<(NormalizedBulkProject, BulkProjectPreview), String> {
    if !path.is_file() {
        return Err("Selected project JSON file does not exist.".into());
    }
    let raw = fs::read_to_string(path).map_err(|err| format!("Cannot read JSON file: {err}"))?;
    let fallback = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Bulk Video");
    parse_project_preview_from_str(&raw, fallback, path)
}

pub(crate) fn resolve_project_output_dir(base_output_dir: &Path, project_name: &str) -> PathBuf {
    base_output_dir.join(sanitize_windows_name(project_name))
}

pub(crate) fn resolve_project_temp_image_dir(project_dir: &Path) -> PathBuf {
    project_dir.join("temp").join("image")
}

pub(crate) fn resolve_project_temp_videos_dir(project_dir: &Path) -> PathBuf {
    project_dir.join("temp").join("videos")
}

pub(crate) fn resolve_episode_temp_videos_dir(
    project_dir: &Path,
    episode: usize,
    is_episodic: bool,
) -> PathBuf {
    if is_episodic {
        project_dir
            .join("temp")
            .join("videos")
            .join(format!("ep-{episode:02}"))
    } else {
        resolve_project_temp_videos_dir(project_dir)
    }
}

pub(crate) fn scene_clip_filename(scene_number: usize, total_videos: usize) -> String {
    if total_videos >= 100 || scene_number >= 100 {
        format!("scene-{scene_number:03}.mp4")
    } else {
        format!("scene-{scene_number:02}.mp4")
    }
}

pub(crate) fn merged_video_filename(project_name: &str) -> String {
    format!("{}.mp4", sanitize_windows_name(project_name))
}

pub(crate) fn episode_merged_filename(episode: usize, title: Option<&str>) -> String {
    match title.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => format!("Episode {episode:02} - {}.mp4", sanitize_windows_name(t)),
        None => format!("Episode {episode:02}.mp4"),
    }
}

/// Computes the upstream asset closure required by `target_videos`, preserving `all_assets` order.
pub(crate) fn required_assets_for_videos<'a>(
    all_assets: &'a [NormalizedAsset],
    target_videos: &[&NormalizedVideo],
) -> Vec<&'a NormalizedAsset> {
    if all_assets.is_empty() || target_videos.is_empty() {
        return Vec::new();
    }
    let all_stems: Vec<String> = all_assets.iter().map(|a| a.stem.clone()).collect();
    let by_lower: HashMap<String, &NormalizedAsset> = all_assets
        .iter()
        .map(|a| (a.stem.to_ascii_lowercase(), a))
        .collect();

    let mut needed_lower: HashSet<String> = HashSet::new();
    let mut queue: VecDeque<String> = VecDeque::new();

    let enqueue = |raw: &str, needed: &mut HashSet<String>, q: &mut VecDeque<String>| {
        let key = normalize_asset_stem(raw).to_ascii_lowercase();
        if !key.is_empty() && by_lower.contains_key(&key) && needed.insert(key.clone()) {
            q.push_back(key);
        }
    };

    for video in target_videos {
        for stem in &video.assets {
            enqueue(stem, &mut needed_lower, &mut queue);
        }
        for stem in referenced_prompt_assets(&video.prompt, &all_stems) {
            enqueue(&stem, &mut needed_lower, &mut queue);
        }
    }

    while let Some(key) = queue.pop_front() {
        if let Some(asset) = by_lower.get(&key) {
            for dep in &asset.assets {
                enqueue(dep, &mut needed_lower, &mut queue);
            }
            for dep in referenced_prompt_assets(&asset.prompt, &all_stems) {
                enqueue(&dep, &mut needed_lower, &mut queue);
            }
        }
    }

    all_assets
        .iter()
        .filter(|a| needed_lower.contains(&a.stem.to_ascii_lowercase()))
        .collect()
}

fn is_mention_left_boundary(before: Option<char>) -> bool {
    match before {
        None => true,
        Some(ch) => !(ch.is_ascii_alphanumeric() || ch == '_'),
    }
}

fn is_mention_right_boundary(after: Option<char>) -> bool {
    match after {
        None => true,
        Some(ch) => !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'),
    }
}

fn match_mention_length(after_at: &str, after_at_lower: &str, lower_stem: &str) -> Option<usize> {
    if after_at.len() < lower_stem.len()
        || !after_at_lower.starts_with(lower_stem)
        || !after_at.is_char_boundary(lower_stem.len())
    {
        return None;
    }
    let rest = &after_at[lower_stem.len()..];
    let rest_lower = &after_at_lower[lower_stem.len()..];
    if let Some(ext) = IMAGE_EXTENSIONS.iter().find(|&&ext| {
        rest_lower.starts_with(ext)
            && rest.is_char_boundary(ext.len())
            && is_mention_right_boundary(rest[ext.len()..].chars().next())
    }) {
        return Some(lower_stem.len() + ext.len());
    }
    is_mention_right_boundary(rest.chars().next()).then_some(lower_stem.len())
}

/// Splits `prompt` around inline `@<asset_stem>` (and `@<asset_stem>.<ext>`) references while
/// preserving text verbatim. Unreferenced declared assets are never auto-prepended.
pub(crate) fn split_prompt_mentions(
    prompt: &str,
    declared_assets: &[String],
) -> Vec<PromptSegment> {
    let mut candidates: Vec<(String, String)> = Vec::new();
    let mut seen = HashSet::new();
    for raw in declared_assets {
        let stem = normalize_asset_stem(raw);
        if !stem.is_empty() && seen.insert(stem.to_ascii_lowercase()) {
            candidates.push((stem.to_ascii_lowercase(), stem));
        }
    }

    if candidates.is_empty() {
        return if prompt.is_empty() {
            Vec::new()
        } else {
            vec![PromptSegment::Text(prompt.to_string())]
        };
    }

    // Match longer stems before shorter prefixes (e.g. "egg_bird" before "egg").
    let mut match_order = candidates;
    match_order.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

    let mut inline_segments = Vec::new();
    let mut text_start = 0usize;
    let mut cursor = 0usize;
    let bytes = prompt.as_bytes();

    while cursor < prompt.len() {
        if bytes[cursor] == b'@' {
            let before_char = prompt[..cursor].chars().next_back();
            if is_mention_left_boundary(before_char) {
                let after_at = &prompt[cursor + 1..];
                let after_at_lower = after_at.to_ascii_lowercase();
                let found = match_order.iter().find_map(|(lower_stem, canonical_stem)| {
                    match_mention_length(after_at, &after_at_lower, lower_stem)
                        .map(|matched_len| (matched_len, canonical_stem))
                });

                if let Some((matched_len, canonical_stem)) = found {
                    if cursor > text_start {
                        inline_segments.push(PromptSegment::Text(
                            prompt[text_start..cursor].to_string(),
                        ));
                    }
                    inline_segments.push(PromptSegment::Mention(canonical_stem.clone()));
                    cursor += 1 + matched_len;
                    text_start = cursor;
                    continue;
                }
            }
        }
        let ch_len = prompt[cursor..]
            .chars()
            .next()
            .map_or(1, char::len_utf8);
        cursor += ch_len;
    }

    if text_start < prompt.len() {
        inline_segments.push(PromptSegment::Text(prompt[text_start..].to_string()));
    }

    inline_segments
}

/// Returns unique canonical asset stems explicitly referenced via `@mention` in `prompt`.
pub(crate) fn referenced_prompt_assets(prompt: &str, declared_assets: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for seg in split_prompt_mentions(prompt, declared_assets) {
        if let PromptSegment::Mention(stem) = seg {
            if seen.insert(stem.to_ascii_lowercase()) {
                out.push(stem);
            }
        }
    }
    out
}

pub(crate) fn expected_plain_body(segments: &[PromptSegment]) -> String {
    segments
        .iter()
        .filter_map(|seg| match seg {
            PromptSegment::Text(t) => Some(t.as_str()),
            PromptSegment::Mention(_) => Some(" "),
        })
        .collect::<Vec<_>>()
        .join("")
}

pub(crate) fn clamp_bulk_duration(requested: Option<u32>, _model: &str) -> Option<(u32, bool)> {
    let raw = requested?;
    let clamped = raw.clamp(3, 10);
    Some((clamped, clamped != raw))
}

/// The longest clip one generate can make: Flow's Omni slider ends at 15 s on Pro accounts, at 10 s on the others.
pub(crate) const FLOW_CLIP_MAX: u32 = 15;

/// Credits of one clip that may use the whole slider (single generations: the `flow` tool and Affiliate).
pub(crate) fn estimate_flow_clip_credits(model: &str, quality: &str, duration: Option<u32>) -> u64 {
    match duration {
        Some(secs) if secs > 10 && model.to_ascii_lowercase().contains("omni") => {
            let secs = secs.min(FLOW_CLIP_MAX) as u64;
            if quality.eq_ignore_ascii_case("360p") { secs } else { secs * 3 }
        }
        _ => estimate_bulk_video_credits(model, quality, duration),
    }
}

/// Live-verified Google Flow credit cost (`Output count: x1`, `Video + Ingredients`).
/// `1080p` uses the `720p` generation tier because Flow generates at 720p and upscales on download.
pub(crate) fn estimate_bulk_video_credits(model: &str, quality: &str, duration: Option<u32>) -> u64 {
    let m = model.to_ascii_lowercase();
    let is_360p = quality.eq_ignore_ascii_case("360p");
    if m.contains("omni") {
        let secs = clamp_bulk_duration(duration, model)
            .map(|(s, _)| s)
            .unwrap_or(10) as u64;
        return if is_360p { secs } else { secs * 3 };
    }
    if m.contains("veo") {
        if m.contains("quality") {
            return 100;
        }
        if m.contains("fast") {
            return 20;
        }
        return 10;
    }
    15
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimates_live_verified_video_credits_for_all_models() {
        // Omni 1.2 Flash: 1/s @ 360p, 3/s @ 720p/1080p (3..=10s)
        assert_eq!(estimate_bulk_video_credits("Omni 1.2 Flash", "360p", Some(3)), 3);
        assert_eq!(estimate_bulk_video_credits("Omni 1.2 Flash", "360p", Some(10)), 10);
        assert_eq!(estimate_bulk_video_credits("Omni 1.2 Flash", "720p", Some(3)), 9);
        assert_eq!(estimate_bulk_video_credits("Omni 1.2 Flash", "720p", Some(8)), 24);
        assert_eq!(estimate_bulk_video_credits("Omni 1.2 Flash", "1080p", Some(12)), 30);
        assert_eq!(super::estimate_flow_clip_credits("Omni 1.2 Flash", "360p", Some(15)), 15);
        assert_eq!(super::estimate_flow_clip_credits("Omni 1.2 Flash", "720p", Some(20)), 45);
        assert_eq!(super::estimate_flow_clip_credits("Omni 1.2 Flash", "720p", Some(8)), 24);
        assert_eq!(super::estimate_flow_clip_credits("Veo 3.1 - Lite", "720p", Some(15)), 10);

        // Veo 3.1 fixed tiers
        assert_eq!(estimate_bulk_video_credits("Veo 3.1 - Lite", "720p", Some(10)), 10);
        assert_eq!(estimate_bulk_video_credits("Veo 3.1 - Fast", "720p", Some(8)), 20);
        assert_eq!(estimate_bulk_video_credits("Veo 3.1 - Quality", "720p", Some(8)), 100);
    }

    #[test]
    fn parses_v2_project_json_with_project_name_and_scene_numbers() {
        let json = r#"{
            "project_name": "The Great Egg Heist",
            "assets": [
                { "filename": "grog", "prompt": "Caveman Grog sheet" },
                { "filename": "egg_bird", "prompt": "Giant spotted egg" }
            ],
            "videos": [
                {
                    "assets": ["grog", "egg_bird"],
                    "duration": 12,
                    "prompt": "Intro.\n\nCast:\n- @grog Grog walks.\n- @egg_bird Giant egg.",
                    "scene_number": 1
                },
                {
                    "assets": ["grog"],
                    "duration": 8,
                    "prompt": "Grog runs with @grog.",
                    "scene_number": 2
                }
            ]
        }"#;
        let parsed = parse_project_str(json, "v2").unwrap();
        assert_eq!(parsed.project_name, "The Great Egg Heist");
        assert_eq!(parsed.assets.len(), 2);
        assert_eq!(parsed.videos.len(), 2);
        assert_eq!(parsed.videos[0].scene_number, 1);
        assert_eq!(parsed.videos[0].duration, Some(12));
        assert_eq!(
            resolve_project_output_dir(Path::new(r"D:\Garapan\stickman"), &parsed.project_name),
            PathBuf::from(r"D:\Garapan\stickman\The Great Egg Heist")
        );
        assert_eq!(
            merged_video_filename(&parsed.project_name),
            "The Great Egg Heist.mp4"
        );
    }

    #[test]
    fn parses_v1_and_project_json_variants_and_assetless_bulk() {
        let v1 = r#"{
            "assets": [{ "filename": "bram.png", "prompt": "Bram" }],
            "videos": [{ "assets": ["@bram"], "duration": 10, "prompt": "Bram waves @bram", "scene_number": 3 }]
        }"#;
        let parsed_v1 = parse_project_str(v1, "v1").unwrap();
        assert_eq!(parsed_v1.project_name, "v1");
        assert_eq!(parsed_v1.assets[0].stem, "bram");
        assert_eq!(parsed_v1.videos[0].scene_number, 3);
        assert_eq!(parsed_v1.videos[0].assets, vec!["bram"]);

        let legacy = r#"{
            "videos": [
                { "prompt": "Independent clip A" },
                { "prompt": "Independent clip B" }
            ]
        }"#;
        let parsed_legacy = parse_project_str(legacy, "my_batch").unwrap();
        assert_eq!(parsed_legacy.project_name, "my_batch");
        assert!(parsed_legacy.assets.is_empty());
        assert_eq!(parsed_legacy.videos[0].scene_number, 1);
        assert_eq!(parsed_legacy.videos[1].scene_number, 2);
        assert_eq!(scene_clip_filename(1, 2), "scene-01.mp4");
        assert_eq!(scene_clip_filename(12, 120), "scene-012.mp4");
    }

    #[test]
    fn sanitizes_windows_names_and_reserved_words() {
        assert_eq!(sanitize_windows_name("  Foo: <Bar>? / Baz*.. "), "Foo Bar Baz");
        assert_eq!(sanitize_windows_name("con"), "con_project");
        assert_eq!(sanitize_windows_name("..."), "Bulk Video");
    }

    #[test]
    fn sanitizes_percent_encoded_and_uuid_filenames() {
        let messy = "The%20Impossible%20Panama%20Canal-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475";
        assert_eq!(clean_agent_filename(messy), "The Impossible Panama Canal");
        assert_eq!(sanitize_windows_name(messy), "The Impossible Panama Canal");
        assert_eq!(normalize_asset_stem(messy), "The Impossible Panama Canal");

        assert_eq!(
            clean_agent_filename("Hero_Pose_F9655DD3-B7B2-4A93-AF04-CB2BB4BBF475"),
            "Hero_Pose"
        );
        assert_eq!(
            normalize_asset_stem("@hero%20sheet-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475.png"),
            "hero sheet"
        );
        assert_eq!(
            clean_agent_filename("Caf%C3%A9%20Scene-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475"),
            "Café Scene"
        );
        // Invalid percent/UTF-8 sequences and non-trailing UUIDs stay intact.
        assert_eq!(clean_agent_filename("100%ZZ%20%FF%20done%"), "100%ZZ %FF done%");
        assert_eq!(clean_agent_filename("50%2520off"), "50%20off");
        assert_eq!(
            clean_agent_filename("clip-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475-v2"),
            "clip-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475-v2"
        );
    }

    #[test]
    fn splits_inline_mentions_precisely_without_email_false_positives() {
        let prompt = "Contact team@grog.com if needed.\nCast:\n- @grog Grog stands.\n- @egg Giant egg.\n- @egg_bird Chick blinks.";
        let segments = split_prompt_mentions(
            prompt,
            &[
                "grog".into(),
                "egg".into(),
                "egg_bird".into(),
                "bram".into(),
            ],
        );

        assert_eq!(
            segments,
            vec![
                PromptSegment::Text("Contact team@grog.com if needed.\nCast:\n- ".into()),
                PromptSegment::Mention("grog".into()),
                PromptSegment::Text(" Grog stands.\n- ".into()),
                PromptSegment::Mention("egg".into()),
                PromptSegment::Text(" Giant egg.\n- ".into()),
                PromptSegment::Mention("egg_bird".into()),
                PromptSegment::Text(" Chick blinks.".into()),
            ]
        );
        assert!(expected_plain_body(&segments).contains("Contact team@grog.com"));
        assert!(!expected_plain_body(&segments).contains("@egg_bird"));
    }

    #[test]
    fn optional_mentions_never_auto_prepend_and_strip_image_extensions() {
        let declared = vec![
            "hero".to_string(),
            "sidekick".to_string(),
            "prop".to_string(),
            "bg".to_string(),
        ];

        // No @mention in prompt -> zero auto-prepend and zero referenced assets.
        let unmentioned = split_prompt_mentions("Wide shot of an empty jungle.", &declared);
        assert_eq!(
            unmentioned,
            vec![PromptSegment::Text("Wide shot of an empty jungle.".into())]
        );
        assert!(referenced_prompt_assets("Wide shot of an empty jungle.", &declared).is_empty());

        // Single extension stripping without leftover ".jpg".
        assert_eq!(
            split_prompt_mentions("@hero.jpg walks", &declared),
            vec![
                PromptSegment::Mention("hero".into()),
                PromptSegment::Text(" walks".into()),
            ]
        );

        // Case-insensitive image extension stripping across all supported extensions.
        let multi = "@hero.JPG runs, @hero.jpeg stops, @sidekick.PNG waves, @prop.WebP glows, @bg.GIF loops.";
        let multi_segs = split_prompt_mentions(multi, &declared);
        assert_eq!(
            multi_segs,
            vec![
                PromptSegment::Mention("hero".into()),
                PromptSegment::Text(" runs, ".into()),
                PromptSegment::Mention("hero".into()),
                PromptSegment::Text(" stops, ".into()),
                PromptSegment::Mention("sidekick".into()),
                PromptSegment::Text(" waves, ".into()),
                PromptSegment::Mention("prop".into()),
                PromptSegment::Text(" glows, ".into()),
                PromptSegment::Mention("bg".into()),
                PromptSegment::Text(" loops.".into()),
            ]
        );
        assert_eq!(
            referenced_prompt_assets(multi, &declared),
            vec![
                "hero".to_string(),
                "sidekick".to_string(),
                "prop".to_string(),
                "bg".to_string(),
            ]
        );

        // Email false-positive protection with image extensions.
        let email_prompt = "Send foo@hero.jpg to team@sidekick.png now.";
        assert_eq!(
            split_prompt_mentions(email_prompt, &declared),
            vec![PromptSegment::Text(email_prompt.into())]
        );
        assert!(referenced_prompt_assets(email_prompt, &declared).is_empty());

        // Extension not followed by right boundary should not eat trailing token characters.
        assert_eq!(
            split_prompt_mentions("@hero.jpg2 walks", &declared),
            vec![
                PromptSegment::Mention("hero".into()),
                PromptSegment::Text(".jpg2 walks".into()),
            ]
        );
    }

    #[test]
    fn resolves_temp_dirs_and_parses_raw_preview() {
        let project_dir = Path::new(r"D:\Output\My Project");
        assert_eq!(
            resolve_project_temp_image_dir(project_dir),
            PathBuf::from(r"D:\Output\My Project\temp\image")
        );
        assert_eq!(
            resolve_project_temp_videos_dir(project_dir),
            PathBuf::from(r"D:\Output\My Project\temp\videos")
        );

        let raw = r#"{
            "assets": [{ "filename": "hero%20pose-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475.png", "prompt": "Hero" }],
            "videos": [{ "assets": ["hero pose"], "prompt": "@hero pose.jpg waves" }]
        }"#;
        let saved_path = Path::new(r"C:\app\raw-projects\The%20Impossible%20Panama%20Canal-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475.json");
        let (project, preview) = parse_project_preview_from_str(
            raw,
            "The%20Impossible%20Panama%20Canal-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475",
            saved_path,
        )
        .unwrap();

        assert_eq!(project.project_name, "The Impossible Panama Canal");
        assert_eq!(project.assets[0].stem, "hero pose");
        assert_eq!(preview.project_name, "The Impossible Panama Canal");
        assert_eq!(preview.asset_count, 1);
        assert_eq!(preview.video_count, 1);
        assert_eq!(preview.asset_names, vec!["hero pose".to_string()]);
        assert_eq!(preview.json_path, saved_path.to_string_lossy());
        assert_eq!(
            preview.file_name,
            "The%20Impossible%20Panama%20Canal-f9655dd3-b7b2-4a93-af04-cb2bb4bbf475.json"
        );
    }

    #[test]
    fn clamps_duration_to_model_limits() {
        assert_eq!(clamp_bulk_duration(None, "Omni 1.2 Flash"), None);
        assert_eq!(clamp_bulk_duration(Some(12), "Omni 1.2 Flash"), Some((10, true)));
        assert_eq!(clamp_bulk_duration(Some(8), "Omni 1.2 Flash"), Some((8, false)));
        assert_eq!(clamp_bulk_duration(Some(2), "Omni 1.2 Flash"), Some((3, true)));
    }

    #[test]
    fn parses_episodic_drama_schema_and_ignores_extra_metadata() {
        let json = r#"{
            "project_name": "THE WRONG NUMBER",
            "generation_method": "Text-to-Image for asset references; Text-to-Video for clips",
            "video_generator": "Google Omni Flash",
            "dialogue_language": "Indonesian",
            "project_duration_seconds": 300,
            "episode_duration_seconds": 60,
            "available_clip_durations_seconds": [4, 6, 8, 10],
            "assets": [
                { "filename": "character-nara.png", "prompt": "Nara character sheet" },
                { "filename": "character-arka.png", "prompt": "Arka character sheet" },
                { "filename": "character-maya.png", "prompt": "Maya character sheet" },
                { "filename": "set-corridor.png", "prompt": "Apartment corridor" },
                { "filename": "set-nara-home.png", "prompt": "Nara apartment" },
                { "filename": "set-arka-home.png", "prompt": "Arka apartment" },
                { "filename": "set-cafe.png", "prompt": "Coffee shop" },
                { "filename": "prop-nara-phone.png", "prompt": "Lavender smartphone" },
                { "filename": "prop-arka-phone.png", "prompt": "Graphite smartphone" },
                { "filename": "prop-nara-bag.png", "prompt": "Cream canvas tote bag" },
                { "filename": "prop-coffee-cup.png", "prompt": "Takeaway coffee cup" }
            ],
            "episodes": [
                {
                    "episode": 1,
                    "title": "WRONG NUMBER",
                    "duration": 60,
                    "videos": [
                        { "clip": 1, "assets": ["character-nara.png", "set-nara-home.png", "prop-nara-phone.png"], "duration": 10, "prompt": "Ep1 clip 1 very long prompt text that exceeds seventy two characters easily so we can verify truncation behavior cleanly." },
                        { "clip": 2, "assets": ["character-arka.png", "set-arka-home.png", "prop-arka-phone.png"], "duration": 10, "prompt": "Ep1 clip 2" }
                    ]
                },
                {
                    "episodeNumber": 2,
                    "title": "MY FAVORITE STRANGER",
                    "duration": 60,
                    "videos": [
                        { "scene": 1, "assets": ["character-nara.png", "character-maya.png", "set-cafe.png"], "duration": 10, "prompt": "Ep2 clip 1" }
                    ]
                },
                {
                    "episode_number": 3,
                    "title": "THE ANNOYING NEIGHBOR",
                    "videos": [
                        { "assets": ["character-nara.png", "character-arka.png", "set-corridor.png"], "duration": 8, "prompt": "Ep3 clip 1" }
                    ]
                },
                {
                    "title": "DEFAULT EPISODE FOUR",
                    "videos": [
                        { "prompt": "Ep4 clip 1" }
                    ]
                },
                {
                    "episode": 0,
                    "title": "   ",
                    "videos": [
                        { "prompt": "Ep5 clip 1" }
                    ]
                }
            ]
        }"#;

        let saved_path = Path::new(r"C:\Downloads\the_wrong_number.json");
        let (proj, preview) =
            parse_project_preview_from_str(json, "fallback", saved_path).unwrap();

        assert!(proj.is_episodic);
        assert_eq!(proj.project_name, "THE WRONG NUMBER");
        assert_eq!(proj.assets.len(), 11);
        assert_eq!(proj.episodes.len(), 5);
        assert_eq!(proj.videos.len(), 6);

        assert_eq!(proj.episodes[0].episode, 1);
        assert_eq!(proj.episodes[0].title.as_deref(), Some("WRONG NUMBER"));
        assert_eq!(proj.episodes[0].videos[0].scene_number, 1);
        assert_eq!(proj.episodes[0].videos[0].index, 0);
        assert_eq!(proj.episodes[0].videos[1].scene_number, 2);
        assert_eq!(proj.episodes[0].videos[1].index, 1);

        assert_eq!(proj.episodes[1].episode, 2);
        assert_eq!(proj.episodes[1].videos[0].scene_number, 1);
        assert_eq!(proj.episodes[1].videos[0].index, 0);

        assert_eq!(proj.episodes[3].episode, 4);
        assert_eq!(proj.episodes[4].episode, 5);
        assert_eq!(proj.episodes[4].title, None);

        assert_eq!(preview.episode_count, 5);
        assert_eq!(preview.episodes.len(), 5);
        assert!(preview.has_custom_duration);
        assert!(preview.episodes[0].clips[0].prompt_preview.ends_with("..."));
        assert!(preview.episodes[0].clips[0].prompt_preview.chars().count() <= 72);

        let sample_file = Path::new(r"C:\Users\Admin\Downloads\Flowpilot\wrong number.json");
        if sample_file.is_file() {
            let (real_proj, real_prev) = load_project_file(sample_file).unwrap();
            assert_eq!(real_proj.project_name, "THE WRONG NUMBER");
            assert_eq!(real_proj.assets.len(), 11);
            assert_eq!(real_proj.episodes.len(), 5);
            assert_eq!(real_proj.videos.len(), 30);
            assert_eq!(real_prev.episode_count, 5);
            assert!(real_prev.has_custom_duration);
        }
    }

    #[test]
    fn single_video_preview_keeps_zero_episode_count_with_synthetic_episode_one() {
        let json = r#"{
            "project_name": "Single Clip",
            "videos": [
                { "scene": 1, "duration": null, "prompt": "Clip one without custom duration" }
            ]
        }"#;
        let (proj, preview) =
            parse_project_preview_from_str(json, "fallback", Path::new(r"C:\p.json")).unwrap();
        assert!(!proj.is_episodic);
        assert_eq!(proj.episodes.len(), 1);
        assert_eq!(proj.episodes[0].episode, 1);
        assert_eq!(preview.episode_count, 0);
        assert_eq!(preview.episodes.len(), 1);
        assert_eq!(preview.episodes[0].episode, 1);
        assert_eq!(preview.episodes[0].clips.len(), 1);
        assert!(!preview.has_custom_duration);
    }

    #[test]
    fn rejects_ambiguous_empty_or_duplicate_episode_definitions() {
        assert!(parse_project_str(r#"{"project_name":"Empty"}"#, "f").is_err());
        assert!(parse_project_str(
            r#"{"videos":[{"prompt":"a"}],"episodes":[{"episode":1,"videos":[{"prompt":"b"}]}]}"#,
            "f"
        )
        .is_err());
        assert!(parse_project_str(
            r#"{"episodes":[{"episode":1,"videos":[]}]}"#,
            "f"
        )
        .is_err());
        assert!(parse_project_str(
            r#"{"episodes":[{"episode":2,"videos":[{"prompt":"a"}]},{"episode":2,"videos":[{"prompt":"b"}]}]}"#,
            "f"
        )
        .is_err());
    }

    #[test]
    fn episode_paths_and_transitive_asset_closure_preserve_order() {
        assert_eq!(
            episode_merged_filename(1, Some("WRONG: NUMBER?")),
            "Episode 01 - WRONG NUMBER.mp4"
        );
        assert_eq!(episode_merged_filename(3, Some("   ")), "Episode 03.mp4");
        assert_eq!(episode_merged_filename(12, None), "Episode 12.mp4");

        let proj_dir = Path::new(r"D:\Out\Drama");
        assert_eq!(
            resolve_episode_temp_videos_dir(proj_dir, 2, true),
            PathBuf::from(r"D:\Out\Drama\temp\videos\ep-02")
        );
        assert_eq!(
            resolve_episode_temp_videos_dir(proj_dir, 1, false),
            PathBuf::from(r"D:\Out\Drama\temp\videos")
        );

        let json = r#"{
            "assets": [
                { "filename": "base_face", "prompt": "Base face" },
                { "filename": "unused_prop", "prompt": "Unused" },
                { "filename": "hero_outfit", "assets": ["base_face"], "prompt": "Outfit on @base_face" },
                { "filename": "cafe_bg", "prompt": "Cafe interior" },
                { "filename": "hero_in_cafe", "prompt": "Standing inside @cafe_bg wearing @hero_outfit" }
            ],
            "episodes": [
                {
                    "episode": 1,
                    "videos": [
                        { "clip": 1, "assets": [], "prompt": "Close up of @hero_in_cafe smiling." }
                    ]
                },
                {
                    "episode": 2,
                    "videos": [
                        { "clip": 1, "assets": ["unused_prop"], "prompt": "Prop shot." }
                    ]
                }
            ]
        }"#;
        let proj = parse_project_str(json, "drama").unwrap();
        let ep1_refs: Vec<&NormalizedVideo> = proj.episodes[0].videos.iter().collect();
        let needed = required_assets_for_videos(&proj.assets, &ep1_refs);
        let stems: Vec<&str> = needed.iter().map(|a| a.stem.as_str()).collect();
        let indices: Vec<usize> = needed.iter().map(|a| a.index).collect();
        assert_eq!(
            stems,
            vec!["base_face", "hero_outfit", "cafe_bg", "hero_in_cafe"]
        );
        assert_eq!(indices, vec![0, 2, 3, 4]);
        assert!(required_assets_for_videos(&proj.assets, &[]).is_empty());
    }
}
