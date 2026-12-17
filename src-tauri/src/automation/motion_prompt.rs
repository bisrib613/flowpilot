const DEFAULT: &str = include_str!("motion-default.txt");

#[cfg(test)]
pub(super) fn compose(input: &str) -> String {
    compose_with_mode(input, false)
}

pub(super) fn compose_with_mode(input: &str, override_default: bool) -> String {
    let input = input.trim();
    if !override_default {
        return if input.is_empty() {
            DEFAULT.trim_end().to_owned()
        } else {
            format!("{}\n\nPENTING: {input}", DEFAULT.trim_end())
        };
    }
    if input.is_empty() {
        DEFAULT.trim_end().to_owned()
    } else {
        input.to_owned()
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Part<'a> {
    Text(&'a str),
    Video,
    Image,
}

pub(super) fn parts(prompt: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let mut start = 0;
    for (index, _) in prompt.match_indices('@') {
        let mention = [("@video", Part::Video), ("@image", Part::Image)]
            .into_iter()
            .find(|(token, _)| {
                prompt[index..].strip_prefix(token).is_some_and(|rest| {
                    !rest.starts_with(|c: char| c.is_alphanumeric() || c == '_')
                })
            });
        if let Some((token, part)) = mention {
            if start < index {
                parts.push(Part::Text(&prompt[start..index]));
            }
            parts.push(part);
            start = index + token.len();
        }
    }
    if start < prompt.len() {
        parts.push(Part::Text(&prompt[start..]));
    }
    parts
}

/// Extract clean prompt instructions with `@video` / `@image` tokens and newlines normalized.
pub(super) fn body_text(prompt: &str) -> String {
    let mut combined = String::new();
    for part in parts(prompt) {
        if let Part::Text(text) = part {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                if !combined.is_empty() {
                    combined.push(' ');
                }
                combined.push_str(trimmed);
            }
        }
    }
    combined.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_appends_custom_instructions_when_present() {
        let bare = compose("   ");
        assert!(bare.starts_with("@video @image"));
        assert!(!bare.contains("PENTING:"));

        let with_custom = compose("Keep lighting bright\nand camera steady");
        assert!(with_custom.starts_with("@video @image"));
        assert!(with_custom.contains("PENTING: Keep lighting bright\nand camera steady"));
    }

    #[test]
    fn compose_with_override_replaces_default_and_keeps_mentions_optional() {
        let plain = compose_with_mode("Cinematic neon dance shot", true);
        assert_eq!(plain, "Cinematic neon dance shot");

        let partial = compose_with_mode("Use @image in a sunny park", true);
        assert_eq!(partial, "Use @image in a sunny park");

        let explicit = compose_with_mode("Match @video motion using @image character", true);
        assert_eq!(explicit, "Match @video motion using @image character");
    }

    #[test]
    fn parts_splits_mentions_on_word_boundaries() {
        let parsed = parts("@video @image Create video @videos stays text");
        assert_eq!(
            parsed,
            vec![
                Part::Video,
                Part::Text(" "),
                Part::Image,
                Part::Text(" Create video @videos stays text"),
            ]
        );
    }

    #[test]
    fn body_text_strips_mentions_and_collapses_newlines() {
        let composed = compose("Make smile natural\n\nand keep @video lighting");
        let body = body_text(&composed);
        assert!(!body.contains("@video"));
        assert!(!body.contains("@image"));
        assert!(!body.contains('\n'));
        assert!(body.starts_with("Create a brand new video."));
        assert!(body.ends_with("PENTING: Make smile natural and keep lighting"));
    }
}
