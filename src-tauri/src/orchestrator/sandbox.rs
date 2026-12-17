use std::{
    ffi::OsString,
    fs,
    path::{Component, Path, PathBuf, Prefix},
};

/// Enforces that file-system paths accessed by external automation (e.g. MCP tools)
/// remain strictly within one of the user-configured `allowed_roots`.
#[derive(Debug, Clone, Default)]
pub(crate) struct PathSandbox {
    roots: Vec<NormalizedRoot>,
}

#[derive(Debug, Clone)]
struct NormalizedRoot {
    canonical: PathBuf,
    comparable: PathBuf,
}

impl PathSandbox {
    pub(crate) fn new<I, P>(allowed_roots: I) -> Self
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        let mut roots = Vec::new();
        for root in allowed_roots {
            if let Ok(resolved) = resolve_for_sandbox(root.as_ref()) {
                let comparable = comparable_path(&resolved);
                if !roots.iter().any(|existing: &NormalizedRoot| existing.comparable == comparable) {
                    roots.push(NormalizedRoot {
                        canonical: resolved,
                        comparable,
                    });
                }
            }
        }
        Self { roots }
    }

    pub(crate) fn from_strings(roots: &[String]) -> Self {
        Self::new(roots.iter().map(String::as_str))
    }

    #[allow(dead_code)]
    pub(crate) fn is_empty(&self) -> bool {
        self.roots.is_empty()
    }

    #[allow(dead_code)]
    pub(crate) fn roots(&self) -> Vec<PathBuf> {
        self.roots.iter().map(|r| r.canonical.clone()).collect()
    }

    pub(crate) fn validate_root(raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("Allowed folder path cannot be empty.".into());
        }
        if trimmed.chars().any(|ch| ch == '\0' || ch.is_control()) {
            return Err("Allowed folder path contains invalid control characters.".into());
        }
        let normalized = normalize_lexical(Path::new(trimmed))?;
        Ok(normalized.to_string_lossy().into_owned())
    }

    #[allow(dead_code)]
    pub(crate) fn is_allowed(&self, candidate: &Path) -> bool {
        self.check_path(candidate).is_ok()
    }

    pub(crate) fn check_path(&self, candidate: &Path) -> Result<PathBuf, String> {
        if self.roots.is_empty() {
            return Err(
                "No allowed folders are configured in MCP Gateway settings. Add an allowed folder first."
                    .into(),
            );
        }
        let resolved = resolve_for_sandbox(candidate)?;
        let candidate_comp = comparable_path(&resolved);
        if self
            .roots
            .iter()
            .any(|root| candidate_comp.starts_with(&root.comparable))
        {
            Ok(resolved)
        } else {
            Err(format!(
                "Path '{}' is outside the configured allowed folders.",
                candidate.display()
            ))
        }
    }

    pub(crate) fn check_existing_file(&self, candidate: &Path) -> Result<PathBuf, String> {
        let safe = self.check_path(candidate)?;
        if !safe.is_file() {
            return Err(format!("File does not exist: {}", safe.display()));
        }
        Ok(safe)
    }

    pub(crate) fn check_dir(&self, candidate: &Path) -> Result<PathBuf, String> {
        let safe = self.check_path(candidate)?;
        if !safe.is_dir() {
            return Err(format!("Folder does not exist: {}", safe.display()));
        }
        Ok(safe)
    }

    pub(crate) fn is_root(&self, candidate: &Path) -> bool {
        let Ok(resolved) = resolve_for_sandbox(candidate) else {
            return false;
        };
        let comp = comparable_path(&resolved);
        self.roots.iter().any(|root| root.comparable == comp)
    }

    pub(crate) fn is_proper_descendant(parent: &Path, candidate: &Path) -> bool {
        let Ok(parent_res) = resolve_for_sandbox(parent) else {
            return false;
        };
        let Ok(cand_res) = resolve_for_sandbox(candidate) else {
            return false;
        };
        let p_comp = comparable_path(&parent_res);
        let c_comp = comparable_path(&cand_res);
        c_comp != p_comp && c_comp.starts_with(&p_comp)
    }
}

/// Resolves symlinks/junctions along the deepest existing ancestor of `path`,
/// then re-attaches any non-existent trailing segments after lexical normalization.
fn resolve_for_sandbox(path: &Path) -> Result<PathBuf, String> {
    let lexical = normalize_lexical(path)?;

    let mut current: &Path = lexical.as_path();
    let mut missing_tail: Vec<OsString> = Vec::new();
    loop {
        if current.exists() {
            match fs::canonicalize(current) {
                Ok(canonical) => {
                    let mut base = normalize_lexical(&canonical)?;
                    for seg in missing_tail.iter().rev() {
                        base.push(seg);
                    }
                    return Ok(base);
                }
                Err(_) => break,
            }
        }
        let Some(file_name) = current.file_name() else {
            break;
        };
        missing_tail.push(file_name.to_os_string());
        let Some(parent) = current.parent() else {
            break;
        };
        current = parent;
    }

    Ok(lexical)
}

/// Normalizes `.` and `..` components without touching disk, rejecting relative
/// paths, NUL bytes, and Windows device-namespace paths (`\\.\...`).
fn normalize_lexical(path: &Path) -> Result<PathBuf, String> {
    let raw = path.as_os_str().to_string_lossy();
    if raw.trim().is_empty() {
        return Err("Path cannot be empty.".into());
    }
    if raw.contains('\0') {
        return Err("Path contains invalid NUL byte.".into());
    }
    if !path.is_absolute() {
        return Err(format!("Path must be absolute: {}", path.display()));
    }

    let mut prefix_part: Option<OsString> = None;
    let mut has_root = false;
    let mut normal_segments: Vec<OsString> = Vec::new();

    for component in path.components() {
        match component {
            Component::Prefix(prefix) => match prefix.kind() {
                Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => {
                    let drive_upper = (drive as char).to_ascii_uppercase();
                    prefix_part = Some(OsString::from(format!("{drive_upper}:")));
                }
                Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                    prefix_part = Some(OsString::from(format!(
                        "\\\\{}\\{}",
                        server.to_string_lossy(),
                        share.to_string_lossy()
                    )));
                }
                Prefix::Verbatim(rest) => {
                    return Err(format!(
                        "Unsupported verbatim path prefix: {}",
                        rest.to_string_lossy()
                    ));
                }
                Prefix::DeviceNS(dev) => {
                    return Err(format!(
                        "Device namespace paths are not allowed: {}",
                        dev.to_string_lossy()
                    ));
                }
            },
            Component::RootDir => {
                has_root = true;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                normal_segments.pop();
            }
            Component::Normal(seg) => {
                normal_segments.push(seg.to_os_string());
            }
        }
    }

    if !has_root && prefix_part.is_none() {
        return Err(format!("Path must be absolute: {}", path.display()));
    }

    let mut normalized = PathBuf::new();
    match prefix_part {
        Some(prefix) => {
            let mut root_str = prefix;
            if has_root {
                root_str.push(std::path::MAIN_SEPARATOR_STR);
            }
            normalized.push(root_str);
        }
        None => {
            if has_root {
                normalized.push(std::path::MAIN_SEPARATOR_STR);
            }
        }
    }
    for seg in normal_segments {
        normalized.push(seg);
    }
    Ok(normalized)
}

#[cfg(windows)]
fn comparable_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    let mut pending_prefix: Option<String> = None;
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                pending_prefix = Some(prefix.as_os_str().to_string_lossy().to_lowercase());
            }
            Component::RootDir => {
                if let Some(mut prefix) = pending_prefix.take() {
                    prefix.push(std::path::MAIN_SEPARATOR);
                    out.push(prefix);
                } else {
                    out.push(std::path::MAIN_SEPARATOR_STR);
                }
            }
            Component::Normal(seg) => {
                if let Some(prefix) = pending_prefix.take() {
                    out.push(prefix);
                }
                out.push(seg.to_string_lossy().to_lowercase());
            }
            Component::CurDir | Component::ParentDir => {}
        }
    }
    if let Some(prefix) = pending_prefix {
        out.push(prefix);
    }
    out
}

#[cfg(not(windows))]
fn comparable_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn empty_sandbox_rejects_everything() {
        let sandbox = PathSandbox::from_strings(&[]);
        assert!(sandbox.is_empty());
        assert!(sandbox.check_path(Path::new(r"C:\Temp\file.json")).is_err());
    }

    #[test]
    fn rejects_relative_and_traversal_paths() {
        let base = std::env::temp_dir().join(format!("flowpilot-sandbox-{}", Uuid::new_v4()));
        let allowed = base.join("allowed");
        let secret = base.join("secret");
        fs::create_dir_all(allowed.join("nested")).unwrap();
        fs::create_dir_all(&secret).unwrap();
        fs::write(secret.join("key.txt"), b"secret").unwrap();
        fs::write(allowed.join("project.json"), b"{}").unwrap();

        let sandbox = PathSandbox::new([&allowed]);

        // Relative path rejected
        assert!(sandbox.check_path(Path::new("project.json")).is_err());
        assert!(sandbox.check_path(Path::new(r"..\secret\key.txt")).is_err());

        // Traversal escaping allowed root rejected
        let escaped = allowed.join("nested").join("..").join("..").join("secret").join("key.txt");
        assert!(sandbox.check_path(&escaped).is_err());

        // Traversal staying inside allowed root accepted and normalized
        let stayed_inside = allowed.join("nested").join("..").join("project.json");
        let checked = sandbox.check_existing_file(&stayed_inside).unwrap();
        let expected = fs::canonicalize(allowed.join("project.json"))
            .map(|p| normalize_lexical(&p).unwrap())
            .unwrap();
        assert_eq!(comparable_path(&checked), comparable_path(&expected));

        // Non-existent nested output path inside allowed root accepted
        let future_out = allowed.join("new_sub").join("output.mp4");
        assert!(sandbox.check_path(&future_out).is_ok());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn sibling_prefix_lookalike_directory_is_rejected() {
        let base = std::env::temp_dir().join(format!("flowpilot-sandbox-sib-{}", Uuid::new_v4()));
        let allowed = base.join("work");
        let lookalike = base.join("work-evil");
        fs::create_dir_all(&allowed).unwrap();
        fs::create_dir_all(&lookalike).unwrap();

        let sandbox = PathSandbox::new([&allowed]);
        assert!(sandbox.is_allowed(&allowed));
        assert!(sandbox.is_allowed(&allowed.join("clip.mp4")));
        assert!(!sandbox.is_allowed(&lookalike));
        assert!(!sandbox.is_allowed(&lookalike.join("clip.mp4")));

        let _ = fs::remove_dir_all(&base);
    }

    #[cfg(windows)]
    #[test]
    fn windows_case_insensitive_and_verbatim_prefix_handling() {
        let base = std::env::temp_dir().join(format!("FlowpilotSandboxCase-{}", Uuid::new_v4()));
        let allowed = base.join("Projects");
        fs::create_dir_all(&allowed).unwrap();
        let file = allowed.join("Test.json");
        fs::write(&file, b"{}").unwrap();

        let sandbox = PathSandbox::new([&allowed]);

        let lower_variant = PathBuf::from(file.to_string_lossy().to_lowercase());
        assert!(sandbox.check_existing_file(&lower_variant).is_ok());

        let verbatim = PathBuf::from(format!(r"\\?\{}", file.display()));
        assert!(sandbox.check_existing_file(&verbatim).is_ok());

        let device_ns = PathBuf::from(r"\\.\C:\Windows\System32");
        assert!(sandbox.check_path(&device_ns).is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validate_root_rejects_relative_and_normalizes_dot_segments() {
        assert!(PathSandbox::validate_root("").is_err());
        assert!(PathSandbox::validate_root("relative/folder").is_err());
        #[cfg(windows)]
        {
            let valid = PathSandbox::validate_root(r"d:\Projects\Sub\..\Final").unwrap();
            assert_eq!(valid, r"D:\Projects\Final");
        }
    }
}
