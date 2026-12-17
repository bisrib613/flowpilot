use std::{
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use super::AutomationError;

static ENTROPY_COUNTER: AtomicU64 = AtomicU64::new(0x9E37_79B9_7F4A_7C15);

/// Human-like delay presets tuned for stability over raw speed on modest CPUs and variable networks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Pace {
    /// Settle after UI clicks, toggles, popovers, or tab transitions (450-850 ms).
    ActionSettle,
    /// Brief pause after focusing an editor or search box before typing (280-520 ms).
    TypingPreFocus,
    /// Natural pause between typed text chunks (120-260 ms).
    ChunkTyping,
    /// Wait after typing `@` for Flow's mention popover search input to mount (550-900 ms).
    MentionTrigger,
    /// Let filtered mention results settle before clicking an asset item (550-900 ms).
    MentionFilterSettle,
    /// Wait after hovering a canvas tile so action hotbar icons render cleanly (550-900 ms).
    HoverReveal,
    /// Wait after opening Material menus, submenus, or dialogs (480-820 ms).
    MenuOpen,
    /// Calm pause right before clicking Generate / Submit (1000-1800 ms).
    PreSubmit,
    /// Cooldown between sequential asset or video jobs (3000-5500 ms).
    BetweenItems,
}

impl Pace {
    pub(crate) fn range_ms(self) -> (u64, u64) {
        match self {
            Self::ActionSettle => (450, 850),
            Self::TypingPreFocus => (280, 520),
            Self::ChunkTyping => (120, 260),
            Self::MentionTrigger => (550, 900),
            Self::MentionFilterSettle => (550, 900),
            Self::HoverReveal => (550, 900),
            Self::MenuOpen => (480, 820),
            Self::PreSubmit => (1000, 1800),
            Self::BetweenItems => (3000, 5500),
        }
    }
}

/// Returns a pseudo-random integer uniformly distributed over `[min_ms, max_ms]`.
pub(crate) fn jitter_ms(min_ms: u64, max_ms: u64) -> u64 {
    let (low, high) = if min_ms <= max_ms {
        (min_ms, max_ms)
    } else {
        (max_ms, min_ms)
    };
    let span = high - low;
    if span == 0 {
        return low;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0_u64, |d| d.subsec_nanos() as u64 ^ d.as_secs().rotate_left(17));
    let seq = ENTROPY_COUNTER.fetch_add(0x9E37_79B9_7F4A_7C15, Ordering::Relaxed);
    let mut x = nanos ^ seq.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 30;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^= x >> 31;
    low + (x % (span + 1))
}

/// Sleeps for `total_ms` in <=100 ms ticks, returning early on cancellation.
pub(crate) fn sleep_ms_cancellable<F>(
    total_ms: u64,
    mut check_cancel: F,
) -> Result<(), AutomationError>
where
    F: FnMut() -> Result<(), AutomationError>,
{
    check_cancel()?;
    if total_ms == 0 {
        return Ok(());
    }
    let deadline = Instant::now() + Duration::from_millis(total_ms);
    loop {
        check_cancel()?;
        let now = Instant::now();
        if now >= deadline {
            return Ok(());
        }
        let step = (deadline - now).min(Duration::from_millis(100));
        thread::sleep(step);
    }
}

/// Sleeps for a jittered human interval defined by `pace`, checking cancellation frequently.
pub(crate) fn pause<F>(pace: Pace, check_cancel: F) -> Result<(), AutomationError>
where
    F: FnMut() -> Result<(), AutomationError>,
{
    let (min_ms, max_ms) = pace.range_ms();
    sleep_ms_cancellable(jitter_ms(min_ms, max_ms), check_cancel)
}

/// Splits long prompt text at clean UTF-8 boundaries (~`max_chars`) while preserving every byte verbatim.
pub(crate) fn split_human_chunks(text: &str, max_chars: usize) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let limit = max_chars.max(1);
    let mut chunks = Vec::new();
    let mut start = 0;

    while start < text.len() {
        let remaining = &text[start..];
        let mut char_count = 0usize;
        let mut hard_end = remaining.len();
        let mut last_newline_end = None;
        let mut last_sentence_end = None;
        let mut last_space_end = None;
        let mut prev_was_sentence_punct = false;

        for (idx, ch) in remaining.char_indices() {
            let next_byte = idx + ch.len_utf8();
            char_count += 1;

            if ch == '\n' {
                last_newline_end = Some(next_byte);
            }
            if ch.is_whitespace() {
                last_space_end = Some(next_byte);
                if prev_was_sentence_punct {
                    last_sentence_end = Some(next_byte);
                }
            }
            prev_was_sentence_punct = matches!(ch, '.' | '!' | '?' | ';' | ':');

            if char_count >= limit {
                hard_end = next_byte;
                break;
            }
        }

        let cut = if hard_end == remaining.len() {
            hard_end
        } else {
            last_newline_end
                .filter(|&pos| pos >= hard_end / 3)
                .or_else(|| last_sentence_end.filter(|&pos| pos >= hard_end / 3))
                .or_else(|| last_space_end.filter(|&pos| pos >= hard_end / 4))
                .unwrap_or(hard_end)
        };

        chunks.push(remaining[..cut].to_string());
        start += cut;
    }

    chunks
}

/// Retries transient `AutomationError::Failed` operations with exponential backoff + jitter.
pub(crate) fn retry_with_backoff<T, F, C>(
    attempts: usize,
    base_delay_ms: u64,
    mut check_cancel: C,
    mut op: F,
) -> Result<T, AutomationError>
where
    C: FnMut() -> Result<(), AutomationError>,
    F: FnMut(usize) -> Result<T, AutomationError>,
{
    let max_attempts = attempts.max(1);
    let mut attempt = 0usize;
    loop {
        check_cancel()?;
        match op(attempt) {
            Ok(val) => return Ok(val),
            Err(AutomationError::Failed(_)) if attempt + 1 < max_attempts => {
                let shift = (attempt as u32).min(5);
                let base = base_delay_ms.saturating_mul(1_u64 << shift);
                let jitter = jitter_ms(0, (base / 3).max(50));
                sleep_ms_cancellable(base.saturating_add(jitter), &mut check_cancel)?;
                attempt += 1;
            }
            Err(err) => return Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jitter_stays_within_requested_bounds() {
        for _ in 0..200 {
            let val = jitter_ms(350, 650);
            assert!((350..=650).contains(&val), "jitter out of bounds: {val}");
        }
        assert_eq!(jitter_ms(500, 500), 500);
        let reversed = jitter_ms(700, 400);
        assert!((400..=700).contains(&reversed));
    }

    #[test]
    fn split_human_chunks_preserves_utf8_and_roundtrips_verbatim() {
        let sample = "Output specification: Scene Number 1 — retaining 0:00–0:10 with accents & emoji 🎬.\n\nCast on screen:\n- Grog: short stocky caveman holding spear.\n- Bram: taller slim caveman carrying woven sling bag.";
        let chunks = split_human_chunks(sample, 45);
        assert!(chunks.len() >= 3);
        assert_eq!(chunks.concat(), sample);
        assert!(chunks.iter().all(|c| !c.is_empty() && c.chars().count() <= 45));
        assert!(split_human_chunks("", 40).is_empty());
    }

    #[test]
    fn retry_with_backoff_stops_immediately_on_non_transient_errors() {
        let mut calls = 0usize;
        let err = retry_with_backoff(
            4,
            1,
            || Ok(()),
            |_| {
                calls += 1;
                Err::<(), _>(AutomationError::InsufficientCredits {
                    remaining: 5,
                    required: 20,
                })
            },
        )
        .unwrap_err();
        assert_eq!(calls, 1);
        assert_eq!(
            err,
            AutomationError::InsufficientCredits {
                remaining: 5,
                required: 20,
            }
        );

        let mut transient_calls = 0usize;
        let ok = retry_with_backoff(
            3,
            1,
            || Ok(()),
            |idx| {
                transient_calls += 1;
                if idx < 2 {
                    Err(AutomationError::Failed("temporary glitch".into()))
                } else {
                    Ok("done")
                }
            },
        )
        .unwrap();
        assert_eq!(transient_calls, 3);
        assert_eq!(ok, "done");
    }
}
