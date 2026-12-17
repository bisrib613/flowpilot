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
    flow_session::validate_video_file,
    motion_runtime::{parse_ffmpeg_probe, VideoProbe},
    AutomationError,
};

use super::check_cancelled;

pub(super) fn run_ffmpeg(ffmpeg_bin: &Path, work_dir: &Path, args: &[&str]) -> Result<(), AutomationError> {
    check_cancelled()?;
    let output = Command::new(ffmpeg_bin)
        .args(["-nostdin", "-y", "-hide_banner", "-loglevel", "error"])
        .args(args)
        .current_dir(work_dir)
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|err| {
            if err.kind() == io::ErrorKind::NotFound {
                AutomationError::DependencyMissing("FFmpeg")
            } else {
                failed(err)
            }
        })?;
    if !output.status.success() {
        return Err(failed(String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

pub(super) fn probe_clip(ffmpeg_bin: &Path, work_dir: &Path, clip: &Path) -> Result<VideoProbe, AutomationError> {
    check_cancelled()?;
    let path_str = clip
        .to_str()
        .ok_or(AutomationError::InvalidInput("Invalid clip path"))?;
    let out = Command::new(ffmpeg_bin)
        .args(["-nostdin", "-hide_banner", "-i", path_str])
        .current_dir(work_dir)
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|err| {
            if err.kind() == io::ErrorKind::NotFound {
                AutomationError::DependencyMissing("FFmpeg")
            } else {
                failed(err)
            }
        })?;
    parse_ffmpeg_probe(&String::from_utf8_lossy(&out.stderr))
}

fn frame_count(ffmpeg_bin: &Path, clip: &Path) -> Result<u64, AutomationError> {
    let path_str = clip
        .to_str()
        .ok_or(AutomationError::InvalidInput("Invalid clip path"))?;
    let out = Command::new(ffmpeg_bin)
        .args([
            "-nostdin",
            "-hide_banner",
            "-v",
            "error",
            "-xerror",
            "-progress",
            "pipe:1",
            "-i",
            path_str,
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
    if !out.status.success() {
        return Err(failed(String::from_utf8_lossy(&out.stderr)));
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix("frame=").and_then(|c| c.trim().parse().ok()))
        .ok_or_else(|| failed("Could not count decoded video frames"))
}

fn atomic_replace_file(source: &Path, target: &Path) -> Result<(), AutomationError> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let tmp = target.with_extension(format!("mp4.{}.tmp", Uuid::new_v4().simple()));
    let copy_res = (|| -> Result<(), AutomationError> {
        let mut src = fs::File::open(source).map_err(failed)?;
        let mut dst = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(failed)?;
        io::copy(&mut src, &mut dst).map_err(failed)?;
        dst.sync_all().map_err(failed)?;
        drop(dst);
        if target.exists() {
            let _ = fs::remove_file(target);
        }
        fs::rename(&tmp, target).map_err(failed)?;
        Ok(())
    })();
    if copy_res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    copy_res
}

/// Concatenates full clips in playback order, preserving Flow's native audio with zero trimming.
pub(crate) fn merge_clips_ffmpeg(
    ffmpeg_bin: &Path,
    work_dir: &Path,
    clips: &[PathBuf],
    final_output: &Path,
) -> Result<(), AutomationError> {
    if clips.is_empty() {
        return Err(AutomationError::InvalidInput("No clips available to merge"));
    }
    fs::create_dir_all(work_dir).map_err(failed)?;

    let mut probes = Vec::with_capacity(clips.len());
    for (idx, clip) in clips.iter().enumerate() {
        validate_video_file(clip)?;
        let probe = probe_clip(ffmpeg_bin, work_dir, clip)?;
        let frames = frame_count(ffmpeg_bin, clip)?;
        if frames == 0 {
            return Err(failed(format!("Scene clip #{} contains zero frames", idx + 1)));
        }
        probes.push(probe);
    }

    let assembled = work_dir.join("merged-output.mp4");
    let _ = fs::remove_file(&assembled);

    let uniform = probes.iter().all(|p| {
        p.width == probes[0].width && p.height == probes[0].height && p.has_audio == probes[0].has_audio
    });

    let mut copied_ok = false;
    if uniform {
        let mut list = String::new();
        for clip in clips {
            let abs = std::path::absolute(clip).map_err(failed)?;
            let normalized = abs.to_string_lossy().replace('\\', "/").replace('\'', "'\\''");
            list.push_str(&format!("file '{normalized}'\n"));
        }
        fs::write(work_dir.join("merge-list.txt"), list).map_err(failed)?;
        if run_ffmpeg(
            ffmpeg_bin,
            work_dir,
            &[
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                "merge-list.txt",
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                "merged-output.mp4",
            ],
        )
        .is_ok()
            && assembled.is_file()
            && frame_count(ffmpeg_bin, &assembled).is_ok_and(|f| f > 0)
        {
            copied_ok = true;
        }
    }

    if !copied_ok {
        let _ = fs::remove_file(&assembled);
        let target_w = (probes[0].width / 2 * 2).max(2);
        let target_h = (probes[0].height / 2 * 2).max(2);
        let any_audio = probes.iter().any(|p| p.has_audio);

        let mut args: Vec<String> = Vec::new();
        let mut filter = String::new();
        let mut concat_inputs = String::new();

        for (i, clip) in clips.iter().enumerate() {
            args.push("-i".into());
            args.push(clip.to_string_lossy().into_owned());
            filter.push_str(&format!(
                "[{i}:v]scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v{i}];"
            ));
            if any_audio {
                if probes[i].has_audio {
                    filter.push_str(&format!(
                        "[{i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,aresample=async=1:first_pts=0[a{i}];"
                    ));
                } else {
                    filter.push_str(&format!(
                        "anullsrc=r=48000:cl=stereo:d={:.6}[a{i}];",
                        probes[i].duration_secs
                    ));
                }
                concat_inputs.push_str(&format!("[v{i}][a{i}]"));
            } else {
                concat_inputs.push_str(&format!("[v{i}]"));
            }
        }

        if any_audio {
            filter.push_str(&format!(
                "{concat_inputs}concat=n={}:v=1:a=1[outv][outa]",
                clips.len()
            ));
        } else {
            filter.push_str(&format!(
                "{concat_inputs}concat=n={}:v=1:a=0[outv]",
                clips.len()
            ));
        }

        args.extend(["-filter_complex".into(), filter, "-map".into(), "[outv]".into()]);
        if any_audio {
            args.extend(["-map".into(), "[outa]".into()]);
        }
        args.extend([
            "-c:v".into(),
            "libx264".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-preset".into(),
            "medium".into(),
            "-crf".into(),
            "18".into(),
        ]);
        if any_audio {
            args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
        } else {
            args.push("-an".into());
        }
        args.extend(["-movflags".into(), "+faststart".into(), "merged-output.mp4".into()]);

        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_ffmpeg(ffmpeg_bin, work_dir, &arg_refs)?;
    }

    let merged_frames = frame_count(ffmpeg_bin, &assembled)?;
    if merged_frames == 0 {
        return Err(failed("FFmpeg merged output has zero frames"));
    }
    let res = atomic_replace_file(&assembled, final_output);
    let _ = fs::remove_file(&assembled);
    let _ = fs::remove_file(work_dir.join("merge-list.txt"));
    res
}