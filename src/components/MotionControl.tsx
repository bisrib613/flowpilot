import {
  useMotionDraft,
  updateMotionDraft,
  useMotionJob,
  generateMotion,
  resumeMotion,
  cancelMotion,
  chooseMotionOutputFolder,
  loadMotionOutputDir,
  saveMotionOutputDir,
  listUnfinishedMotionJobs,
  deleteUnfinishedMotionJob,
  openMotionFolder,
  type MotionJobInput,
  type MotionQuality,
  type UnfinishedMotionJob,
} from "../services/motion-job"
import defaultPrompt from "../../src-tauri/src/automation/motion-default.txt?raw"
import FFmpegStatus from "./FFmpegStatus"
import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { useCallback, useEffect, useState } from "react"

type Profile = { id: string; name: string }

function FileField({ label, path, onChoose }: { label: string; path: string; onChoose: () => void }) {
  return <div className="motion-file">
    <div><strong>{label}</strong><span title={path}>{path ? path.split(/[\\/]/).pop() : "No file selected"}</span></div>
    <button type="button" className="secondary" onClick={onChoose} aria-label={`Choose ${label.toLowerCase()}`}>{path ? "Change" : "Choose file"}</button>
  </div>
}

export default function MotionControl({ profiles }: { profiles: Profile[] }) {
  const draft = useMotionDraft()
  const { characterImage, motionVideo, prompt, promptMode, aspectRatio, quality, model, preserveAudio, smartCompress, outputDir } = draft
  const isOverride = promptMode === "override"
  const missingOverridePrompt = isOverride && !prompt.trim()
  const selectedProfileId = profiles.some(p => p.id === draft.profileId)
    ? draft.profileId
    : profiles[0]?.id || ""
  const [ffmpegReady, setFfmpegReady] = useState(false)
  const [videoError, setVideoError] = useState(false)
  const { busy, cancelling, status, logs, resumeJob, outputPath } = useMotionJob()
  const [fileError, setFileError] = useState("")
  const [unfinishedJobs, setUnfinishedJobs] = useState<UnfinishedMotionJob[]>([])
  const [unfinishedOpen, setUnfinishedOpen] = useState(false)
  const [unfinishedLoading, setUnfinishedLoading] = useState(false)
  const [unfinishedError, setUnfinishedError] = useState("")
  const [removingJobId, setRemovingJobId] = useState<string | null>(null)

  const refreshUnfinishedJobs = useCallback(async () => {
    setUnfinishedLoading(true)
    setUnfinishedError("")
    try {
      const items = await listUnfinishedMotionJobs()
      setUnfinishedJobs(Array.isArray(items) ? items : [])
    } catch (error) {
      setUnfinishedError(String(error))
    } finally {
      setUnfinishedLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void loadMotionOutputDir()
      .then(saved => {
        if (!active) return
        if (saved && saved !== outputDir) {
          updateMotionDraft({ outputDir: saved })
        } else if (!saved && outputDir) {
          void saveMotionOutputDir(outputDir).catch(() => {})
        }
      })
      .catch(() => {})
    void refreshUnfinishedJobs()
    return () => {
      active = false
    }
  }, [refreshUnfinishedJobs])

  useEffect(() => {
    if (!busy) {
      void refreshUnfinishedJobs()
    }
  }, [busy, refreshUnfinishedJobs])

  async function choose(kind: string, setPath: (path: string) => void) {
    try {
      const selected = await invoke<string | null>("choose_motion_file", { kind })
      if (selected !== null) {
        setFileError("")
        setPath(selected)
      }
    } catch (error) {
      setFileError(String(error))
    }
  }

  async function pickOutputFolder() {
    try {
      const selected = await chooseMotionOutputFolder()
      if (selected) {
        setFileError("")
        updateMotionDraft({ outputDir: selected })
      }
    } catch (error) {
      setFileError(String(error))
    }
  }

  async function openOutputFolder() {
    try {
      if (outputPath) {
        const dir = outputPath.replace(/[\\/][^\\/]+$/, "")
        if (dir) {
          await openMotionFolder(dir)
          return
        }
      }
      if (outputDir) {
        await openMotionFolder(outputDir)
        return
      }
      await invoke("open_download_folder")
    } catch (error) {
      setFileError(String(error))
    }
  }

  async function handleRemoveUnfinishedJob(jobId: string) {
    setRemovingJobId(jobId)
    setUnfinishedError("")
    try {
      await deleteUnfinishedMotionJob(jobId)
      await refreshUnfinishedJobs()
    } catch (error) {
      setUnfinishedError(String(error))
    } finally {
      setRemovingJobId(null)
    }
  }

  return <section className="motion-workspace">
    <header className="motion-header-bar">
      <h1>Motion Control</h1>
      <div className="motion-header-actions">
        {!busy && (outputPath || outputDir) && <button type="button" className="secondary" onClick={() => void openOutputFolder()}>Open output folder</button>}
        {!busy && <button
          type="button"
          className="secondary"
          onClick={() => {
            setUnfinishedOpen(true)
            void refreshUnfinishedJobs()
          }}
        >
          Unfinished Jobs{unfinishedJobs.length > 0 ? ` (${unfinishedJobs.length})` : ""}
        </button>}
      </div>
    </header>
    <form onSubmit={async event => {
      event.preventDefault()
      const start = profiles.findIndex(profile => profile.id === selectedProfileId)
      if (start < 0) return
      const profileOrder = [...profiles.slice(start), ...profiles.slice(0, start)].map(profile => profile.id)
      setFileError("")
      const input: MotionJobInput = {
        profileId: selectedProfileId,
        profileOrder,
        prompt,
        promptMode,
        aspectRatio,
        quality,
        model,
        preserveAudio,
        smartCompress,
        characterImage,
        motionVideo,
        outputDir: outputDir || undefined,
      }
      await generateMotion(input)
    }}>
      <fieldset disabled={busy || profiles.length === 0}>
        <div className="motion-grid">
          <section className="motion-card">
            <h2>References</h2>
            <FileField label="Character image" path={characterImage} onChoose={() => void choose("image", path => updateMotionDraft({ characterImage: path }))} />
            {characterImage && <img className="motion-preview" src={convertFileSrc(characterImage)} alt="Selected character reference" />}
            <FileField label="Motion video" path={motionVideo} onChoose={() => void choose("video", path => { setVideoError(false); updateMotionDraft({ motionVideo: path }) })} />
            {motionVideo && <video key={motionVideo} className="motion-preview" src={convertFileSrc(motionVideo)} controls preload="metadata" aria-label="Motion reference preview" onError={() => setVideoError(true)} />}
            {videoError && <p className="dialog-error" role="status">This video format or codec could not be previewed in WebView2.</p>}
            {!isOverride && (
              <details>
                <summary>View default prompt</summary>
                <p className="motion-default-prompt">{defaultPrompt.trim()}</p>
              </details>
            )}
            <div className="motion-field">
              <div className="motion-prompt-header">
                <label htmlFor="motion-prompt-input">
                  {isOverride ? "Custom prompt (replaces default)" : "Additional instructions (optional)"}
                </label>
                <div className="motion-mode-toggle" role="group" aria-label="Prompt mode">
                  <button
                    type="button"
                    className={isOverride ? "" : "active"}
                    aria-pressed={!isOverride}
                    onClick={() => updateMotionDraft({ promptMode: "append" })}
                  >
                    Additional
                  </button>
                  <button
                    type="button"
                    className={isOverride ? "active" : ""}
                    aria-pressed={isOverride}
                    onClick={() => updateMotionDraft({ promptMode: "override" })}
                  >
                    Override
                  </button>
                </div>
              </div>
              <textarea
                id="motion-prompt-input"
                name="prompt"
                rows={5}
                value={prompt}
                onChange={event => updateMotionDraft({ prompt: event.target.value })}
                placeholder={
                  isOverride
                    ? "Write the full prompt to replace the default. @video and @image are attached automatically if omitted."
                    : "Add instructions for this video."
                }
              />
            </div>
          </section>
          <section className="motion-card">
            <h2>Output</h2>
            <div className="motion-file">
              <div>
                <strong>Output folder</strong>
                <span title={outputDir || "Download folder / Motion Control"}>
                  {outputDir || "Default (Download folder / Motion Control)"}
                </span>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() => void pickOutputFolder()}
                aria-label="Choose output folder"
              >
                {outputDir ? "Change" : "Choose folder"}
              </button>
            </div>
            <label className="motion-field">Start profile
              <select
                required
                name="profile"
                value={selectedProfileId}
                onChange={event => updateMotionDraft({ profileId: event.target.value })}
              >
                {profiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
              </select>
            </label>
            <p className="muted">Continues with the next Flow profile when credits are insufficient.</p>
            <div className="motion-options">
              <label className="motion-field">Aspect ratio
                <select
                  name="ratio"
                  value={aspectRatio}
                  onChange={event => updateMotionDraft({ aspectRatio: event.target.value })}
                >
                  <option value="9:16">9:16</option>
                  <option value="16:9">16:9</option>
                </select>
              </label>
              <label className="motion-field">Resolution
                <select
                  name="quality"
                  value={quality}
                  onChange={event => updateMotionDraft({ quality: event.target.value as MotionQuality })}
                >
                  <option value="360p">360p</option>
                  <option value="720p">720p</option>
                  <option value="1080p">1080p</option>
                </select>
              </label>
              <label className="motion-field">Model
                <select
                  name="model"
                  value={model}
                  onChange={event => updateMotionDraft({ model: event.target.value })}
                >
                  <option value="Omni 1.2 Flash">Omni 1.2 Flash</option>
                </select>
              </label>
            </div>
            <label className="motion-checkbox">
              <input
                type="checkbox"
                name="audio"
                checked={preserveAudio}
                onChange={event => updateMotionDraft({ preserveAudio: event.target.checked })}
              /> Preserve original audio
            </label>
            <label className="motion-checkbox">
              <input
                type="checkbox"
                name="smartCompress"
                checked={smartCompress}
                onChange={event => updateMotionDraft({ smartCompress: event.target.checked })}
              /> Smart compress (fit up to 1.5x to reduce segments)
            </label>
            <FFmpegStatus onReady={setFfmpegReady} />
            <div className="motion-actions">
              {!busy && (!characterImage || !motionVideo || !ffmpegReady || missingOverridePrompt) && <span className="muted">
                {!characterImage
                  ? "Choose a character image"
                  : !motionVideo
                    ? "Choose a motion video"
                    : !ffmpegReady
                      ? "FFmpeg is required"
                      : "Enter a custom prompt"}
              </span>}
              <button type="submit" className="primary" disabled={!characterImage || !motionVideo || !ffmpegReady || missingOverridePrompt}>{busy ? "Generating..." : "Generate"}</button>
            </div>
          </section>
        </div>
      </fieldset>
      {profiles.length === 0 && <p role="status">Add a Google Flow profile to start.</p>}
      {(busy || (!busy && resumeJob && !unfinishedJobs.some(item => item.jobId === resumeJob))) && <div className="motion-controls">
        {busy && <button type="button" className="secondary" disabled={cancelling} onClick={() => void cancelMotion()}>{cancelling ? "Stopping..." : "Stop generation"}</button>}
        {!busy && resumeJob && !unfinishedJobs.some(item => item.jobId === resumeJob) && <button type="button" className="secondary" onClick={() => void resumeMotion(resumeJob)}>Resume saved job</button>}
      </div>}
      {fileError && <p role="alert">{fileError}</p>}
      {status && <p className="motion-status" role="status">{status}</p>}
      {logs.length > 0 && <details className="motion-log-box" open={busy}>
        <summary>Activity log ({logs.length})</summary>
        <ul className="motion-log-list">
          {logs.map((entry, idx) => <li key={`${idx}-${entry}`}>{entry}</li>)}
        </ul>
      </details>}
    </form>

    {unfinishedOpen && (
      <div
        className="overlay dialog-backdrop"
        onClick={event => {
          if (event.target === event.currentTarget && removingJobId === null) {
            setUnfinishedOpen(false)
          }
        }}
        onKeyDown={event => {
          if (event.key === "Escape" && removingJobId === null) {
            setUnfinishedOpen(false)
          }
        }}
      >
        <div
          className="dialog bulk-share-dialog bulk-unfinished-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="motion-unfinished-dialog-title"
        >
          <h2 id="motion-unfinished-dialog-title">Unfinished Motion Jobs</h2>
          <p>
            Resume an interrupted Motion Control job from its saved clips, or remove it to delete its temporary files.
          </p>
          {unfinishedError && (
            <div className="bulk-dialog-error" role="alert">
              <p className="dialog-error">{unfinishedError}</p>
              <button
                type="button"
                className="secondary"
                disabled={unfinishedLoading}
                onClick={() => void refreshUnfinishedJobs()}
              >
                Retry
              </button>
            </div>
          )}
          {unfinishedLoading && unfinishedJobs.length === 0 ? (
            <p className="bulk-dialog-state" role="status">Loading unfinished Motion Control jobs...</p>
          ) : !unfinishedError && unfinishedJobs.length === 0 ? (
            <p className="bulk-dialog-state" role="status">No unfinished Motion Control jobs.</p>
          ) : unfinishedJobs.length > 0 ? (
            <div className="bulk-unfinished-table-wrap">
              <table className="bulk-unfinished-table" aria-label="Unfinished Motion Control jobs">
                <thead>
                  <tr>
                    <th scope="col">Job</th>
                    <th scope="col">Progress</th>
                    <th scope="col">Status</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {unfinishedJobs.map(item => (
                    <tr key={item.jobId}>
                      <td className="bulk-unfinished-col-project">
                        <strong title={item.motionVideoName}>{item.motionVideoName}</strong>
                        <span className="bulk-unfinished-path" title={item.outputDir}>
                          {item.outputDir || item.workDir}
                        </span>
                      </td>
                      <td className="bulk-unfinished-col-progress">
                        <span className="bulk-unfinished-counts">
                          Clips {item.clipsDone}/{item.clipsTotal || "?"}
                        </span>
                        <span className="bulk-unfinished-sub">
                          {item.aspectRatio} · {item.model}
                        </span>
                      </td>
                      <td className="bulk-unfinished-col-status">
                        <span className="bulk-unfinished-note" title={item.statusNote || "Saved"}>
                          {item.statusNote || "Saved"}
                        </span>
                      </td>
                      <td className="bulk-unfinished-col-actions">
                        <div className="bulk-unfinished-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={removingJobId !== null}
                            onClick={() => {
                              setUnfinishedOpen(false)
                              void resumeMotion(item.jobId)
                            }}
                          >
                            Resume
                          </button>
                          <button
                            type="button"
                            className="secondary bulk-remove-btn"
                            disabled={removingJobId !== null}
                            onClick={() => void handleRemoveUnfinishedJob(item.jobId)}
                          >
                            {removingJobId === item.jobId ? "Removing..." : "Remove"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="secondary"
              disabled={unfinishedLoading || removingJobId !== null}
              onClick={() => void refreshUnfinishedJobs()}
            >
              {unfinishedLoading ? "Refreshing..." : "Refresh"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={removingJobId !== null}
              onClick={() => setUnfinishedOpen(false)}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}
  </section>
}
