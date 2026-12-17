#![cfg(windows)]

use std::{
    fs,
    io,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
};

use uuid::Uuid;

use crate::automation::{
    browser::failed,
    motion_control::MotionMedia,
    AutomationError,
};

use super::check_cancelled;

#[derive(Debug, PartialEq)]
pub(crate) struct VideoProbe {
    pub(crate) duration_secs: f64,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) has_audio: bool,
}

fn parse_ffmpeg_timestamp(raw: &str) -> Option<f64> {
    let mut parts = raw.trim().split(':');
    let hours: f64 = parts.next()?.parse().ok()?;
    let mins: f64 = parts.next()?.parse().ok()?;
    let secs: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let total = hours * 3600.0 + mins * 60.0 + secs;
    (total.is_finite() && total > 0.0).then_some(total)
}

pub(crate) fn parse_ffmpeg_probe(stderr: &str) -> Result<VideoProbe, AutomationError> {
    let mut duration_secs = None;
    let mut dimensions = None;
    let mut has_audio = false;

    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Duration:") {
            let token = rest.split(',').next().unwrap_or("").trim();
            if token != "N/A" {
                duration_secs = parse_ffmpeg_timestamp(token);
            }
        }
        if trimmed.starts_with("Stream #") && trimmed.contains(" Video:") {
            for token in trimmed.split([',', ' ']) {
                let clean = token.trim();
                if let Some((w_str, h_str)) = clean.split_once('x') {
                    if !w_str.is_empty()
                        && !h_str.is_empty()
                        && w_str.chars().all(|c| c.is_ascii_digit())
                        && h_str.chars().all(|c| c.is_ascii_digit())
                    {
                        if let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>()) {
                            if w >= 16 && h >= 16 {
                                dimensions = Some((w, h));
                                break;
                            }
                        }
                    }
                }
            }
        }
        if trimmed.starts_with("Stream #") && trimmed.contains(" Audio:") {
            has_audio = true;
        }
    }

    let duration_secs = duration_secs.ok_or_else(|| failed("Could not determine video duration via FFmpeg"))?;
    let (width, height) = dimensions.ok_or_else(|| failed("Could not determine video resolution via FFmpeg"))?;
    Ok(VideoProbe {
        duration_secs,
        width,
        height,
        has_audio,
    })
}

#[cfg(test)]
pub(super) fn compute_balanced_segments(total_secs: f64) -> Result<Vec<(f64, f64)>, AutomationError> {
    compute_segments_with_mode(total_secs, false).map(|(ranges, _)| ranges)
}

pub(super) fn compute_segments_with_mode(
    total_secs: f64,
    smart_compress: bool,
) -> Result<(Vec<(f64, f64)>, f64), AutomationError> {
    if !total_secs.is_finite() || total_secs <= 0.1 {
        return Err(AutomationError::InvalidInput("Motion video duration must be greater than 0.1s"));
    }
    if !smart_compress && total_secs <= 10.0 {
        return Ok((vec![(0.0, total_secs)], 1.0));
    }
    if !smart_compress && total_secs <= 10.3 {
        let speed_factor = total_secs / 9.95;
        return Ok((vec![(0.0, total_secs)], speed_factor));
    }
    let max_per_seg = if smart_compress { 15.0 } else { 10.0 };
    let count = (total_secs / max_per_seg).ceil().max(1.0) as usize;
    let seg_dur = total_secs / count as f64;
    let speed_factor = if smart_compress && seg_dur > 10.0 {
        seg_dur / 9.95
    } else {
        1.0
    };
    let mut segments = Vec::with_capacity(count);
    for i in 0..count {
        let start = i as f64 * seg_dur;
        let end = if i + 1 == count {
            total_secs
        } else {
            (i + 1) as f64 * seg_dur
        };
        segments.push((start, end));
    }
    Ok((segments, speed_factor))
}

pub(super) fn parse_segment_csv(csv: &str, short: &str, legacy_job: &str) -> Result<Vec<(String, f64)>, AutomationError> {
    let mut out = Vec::new();
    for line in csv.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let index = out.len();
        let (name, timestamps) = trimmed
            .split_once(',')
            .ok_or_else(|| failed("Invalid reference segment list"))?;
        let name = name.trim();
        let (start, end) = timestamps
            .split_once(',')
            .ok_or_else(|| failed("Reference timestamps missing"))?;
        let duration = end.trim().parse::<f64>().map_err(failed)?
            - start.trim().parse::<f64>().map_err(failed)?;
        let expected_cur = format!("seg{:02}-{short}.mp4", index + 1);
        let expected_legacy = format!("motion-{legacy_job}-{index:05}.mp4");
        if (name != expected_cur && name != expected_legacy)
            || !duration.is_finite()
            || duration <= 0.0
            || duration > 10.001
        {
            return Err(failed("Invalid reference segment duration or order"));
        }
        out.push((name.to_string(), duration));
    }
    if out.is_empty() {
        return Err(failed("Reference segment list is empty"));
    }
    Ok(out)
}

pub(super) struct Ffmpeg<'a>(pub(super) &'a Path, pub(super) PathBuf, pub(super) Uuid, pub(super) bool);

impl Ffmpeg<'_> {
    fn short_id(&self) -> String {
        self.2.simple().to_string()[..8].to_string()
    }

    pub(super) fn run(&self, args: &[&str]) -> Result<(), AutomationError> {
        check_cancelled()?;
        let result = Command::new(&self.1)
            .args(["-nostdin", "-y", "-hide_banner", "-loglevel", "error"])
            .args(args)
            .current_dir(self.0)
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|err| {
                if err.kind() == io::ErrorKind::NotFound {
                    AutomationError::DependencyMissing("FFmpeg")
                } else {
                    failed(err)
                }
            })?;
        if !result.status.success() {
            return Err(failed(String::from_utf8_lossy(&result.stderr)));
        }
        Ok(())
    }

    pub(super) fn probe_video(&self, path: &Path) -> Result<VideoProbe, AutomationError> {
        check_cancelled()?;
        let result = Command::new(&self.1)
            .args(["-nostdin", "-hide_banner", "-i", filename(path)?])
            .current_dir(self.0)
            .creation_flags(0x0800_0000)
            .output()
            .map_err(|err| {
                if err.kind() == io::ErrorKind::NotFound {
                    AutomationError::DependencyMissing("FFmpeg")
                } else {
                    failed(err)
                }
            })?;
        let stderr = String::from_utf8_lossy(&result.stderr);
        parse_ffmpeg_probe(&stderr)
    }

    fn frame_count(&self, path: &Path) -> Result<u64, AutomationError> {
        let result = Command::new(&self.1)
            .args([
                "-nostdin",
                "-hide_banner",
                "-v",
                "error",
                "-xerror",
                "-progress",
                "pipe:1",
                "-i",
                filename(path)?,
                "-map",
                "0:v:0",
                "-an",
                "-f",
                "null",
                "-",
            ])
            .creation_flags(0x0800_0000)
            .output()
            .map_err(failed)?;
        if !result.status.success() {
            return Err(failed(String::from_utf8_lossy(&result.stderr)));
        }
        String::from_utf8_lossy(&result.stdout)
            .lines()
            .rev()
            .find_map(|line| line.strip_prefix("frame=").and_then(|count| count.trim().parse().ok()))
            .ok_or_else(|| failed("Could not count decoded video frames"))
    }
}

fn filename(path: &Path) -> Result<&str, AutomationError> {
    path.to_str()
        .ok_or(AutomationError::InvalidInput("Invalid file path"))
}

impl MotionMedia for Ffmpeg<'_> {
    fn prepare(&mut self, video: &Path, _: &str) -> Result<Vec<PathBuf>, AutomationError> {
        self.run(&["-version"])?;
        let short = self.short_id();
        let legacy = self.2.simple().to_string();
        let csv_path = self.0.join("reference-segments.csv");

        if !self.0.join("prepared").exists() {
            let probe = self.probe_video(video)?;
            let (ranges, speed_factor) = compute_segments_with_mode(probe.duration_secs, self.3)?;
            let video_path = filename(video)?.to_string();
            let mut csv = String::new();
            let vf = if speed_factor > 1.0005 {
                format!("setpts=PTS/{speed_factor:.6},fps=30")
            } else {
                "fps=30".to_string()
            };

            let mut flow_offset = 0.0f64;
            for (idx, (start, end)) in ranges.iter().enumerate() {
                check_cancelled()?;
                let name = format!("seg{:02}-{short}.mp4", idx + 1);
                let dur = end - start;
                let flow_dur = (dur / speed_factor).min(9.99);
                let start_s = format!("{start:.6}");
                let dur_s = format!("{dur:.6}");
                self.run(&[
                    "-y",
                    "-ss",
                    &start_s,
                    "-i",
                    &video_path,
                    "-t",
                    &dur_s,
                    "-map",
                    "0:v:0",
                    "-an",
                    "-vf",
                    &vf,
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-bf",
                    "0",
                    "-movflags",
                    "+faststart",
                    &name,
                ])?;
                let flow_end = flow_offset + flow_dur;
                csv.push_str(&format!("{name},{flow_offset:.6},{flow_end:.6}\n"));
                flow_offset = flow_end;
            }

            if speed_factor > 1.0005 {
                crate::atomic_store::write(
                    &self.0.join("speed-factor.txt"),
                    format!("{speed_factor:.6}").as_bytes(),
                )
                .map_err(failed)?;
            }
            crate::atomic_store::write(&csv_path, csv.as_bytes()).map_err(failed)?;
            fs::write(self.0.join("prepared"), b"ready").map_err(failed)?;
        }

        let segment_list = fs::read_to_string(&csv_path).map_err(failed)?;
        let entries = parse_segment_csv(&segment_list, &short, &legacy)?;
        let mut clips = Vec::with_capacity(entries.len());
        for (name, _) in entries {
            let path = self.0.join(&name);
            if !path.is_file() {
                return Err(failed(format!("Prepared motion segment missing: {name}")));
            }
            clips.push(path);
        }
        Ok(clips)
    }

    fn checkpoint(&mut self, clips: &[PathBuf]) -> Result<(), AutomationError> {
        crate::atomic_store::write(
            &self.0.join("completed.json"),
            &serde_json::to_vec(clips).map_err(failed)?,
        )
        .map_err(failed)
    }

    fn finish(
        &mut self,
        clips: &[PathBuf],
        audio: Option<&Path>,
        output: &Path,
    ) -> Result<(), AutomationError> {
        let short = self.short_id();
        let legacy = self.2.simple().to_string();
        let segment_list = fs::read_to_string(self.0.join("reference-segments.csv")).map_err(failed)?;
        let segments = parse_segment_csv(&segment_list, &short, &legacy)?;
        if segments.len() != clips.len() {
            return Err(failed("Generated clip count does not match the reference segments"));
        }

        let first_probe = self.probe_video(&clips[0])?;
        let target_w = (first_probe.width / 2 * 2).max(2);
        let target_h = (first_probe.height / 2 * 2).max(2);

        let mut manifest = String::new();
        let mut expected_frames: u64 = 0;

        let speed_factor = fs::read_to_string(self.0.join("speed-factor.txt"))
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 1.0005)
            .unwrap_or(1.0);

        for (index, (clip, (_, flow_duration))) in clips.iter().zip(segments).enumerate() {
            check_cancelled()?;
            let clip_probe = self.probe_video(clip)?;
            let clip_frames = self.frame_count(clip)?;
            if clip_frames == 0 {
                return Err(failed(format!("Downloaded clip {} contains zero video frames", index + 1)));
            }
            let duration = flow_duration * speed_factor;
            let frames = (duration * 30.0).round().max(1.0) as u64;
            expected_frames += frames;

            let mut vf = if speed_factor > 1.0005 {
                format!(
                    "scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts={speed_factor:.6}*PTS,fps=30"
                )
            } else {
                format!(
                    "scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30"
                )
            };
            let effective_clip_dur = clip_probe.duration_secs * speed_factor;
            if effective_clip_dur + 0.05 < duration {
                let pad = (duration - effective_clip_dur + 0.25).max(0.25);
                vf.push_str(&format!(",tpad=stop_mode=clone:stop_duration={pad:.6}"));
            }

            let dur_str = format!("{duration:.6}");
            let name = format!("trimmed-{index:05}.mp4");
            self.run(&[
                "-y",
                "-i",
                filename(clip)?,
                "-map",
                "0:v:0",
                "-an",
                "-vf",
                &vf,
                "-t",
                &dur_str,
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-preset",
                "medium",
                "-crf",
                "18",
                "-video_track_timescale",
                "30000",
                "-bf",
                "0",
                &name,
            ])?;
            let actual = self.frame_count(&self.0.join(&name))?;
            if actual == 0 || actual.abs_diff(frames) > 2 {
                return Err(failed(format!(
                    "Segment {} has {actual} frames; expected {frames}",
                    index + 1
                )));
            }
            manifest.push_str(&format!("file '{name}'\n"));
        }

        fs::write(self.0.join("clips.txt"), manifest).map_err(failed)?;

        let attach_audio = match audio {
            Some(src) => self.probe_video(src)?.has_audio,
            None => false,
        };
        let audio_path_buf = if attach_audio {
            audio.map(|p| p.to_string_lossy().into_owned())
        } else {
            None
        };

        let mut args = vec!["-y", "-f", "concat", "-safe", "0", "-i", "clips.txt"];
        if let Some(ref audio_path) = audio_path_buf {
            args.extend([
                "-i",
                audio_path.as_str(),
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-af",
                "apad",
                "-shortest",
            ]);
        } else {
            args.extend(["-map", "0:v:0", "-c:v", "copy", "-an"]);
        }
        args.extend(["-movflags", "+faststart", "assembled.mp4"]);
        self.run(&args)?;

        let assembled = self.0.join("assembled.mp4");
        let actual = self.frame_count(&assembled)?;
        if actual.abs_diff(expected_frames) > clips.len().max(2) as u64 {
            return Err(failed(format!(
                "Motion Control output has {actual} frames; expected {expected_frames}"
            )));
        }

        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent).map_err(failed)?;
        }
        let temp_output = output.with_extension(format!("{}.tmp", Uuid::new_v4()));
        let copy_res = (|| -> Result<(), AutomationError> {
            let mut source = fs::File::open(&assembled).map_err(failed)?;
            let mut destination = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temp_output)
                .map_err(failed)?;
            io::copy(&mut source, &mut destination).map_err(failed)?;
            destination.sync_all().map_err(failed)?;
            drop(destination);
            if output.exists() {
                let _ = fs::remove_file(output);
            }
            fs::rename(&temp_output, output).map_err(failed)?;
            Ok(())
        })();
        if copy_res.is_err() {
            let _ = fs::remove_file(&temp_output);
        }
        copy_res
    }
}

