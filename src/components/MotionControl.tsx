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
import { useCallback, useEffect, useRef, useState } from "react"
import { loadExcludedBulkProfiles } from "../services/bulk-job"
import ExcludeProfilesDialog from "./ExcludeProfilesDialog"
import { Icon, Seg, Select, Switch } from "./ui"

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
  // one exclude list for Motion Control, Flow Generation and Affiliate: an excluded profile cannot be the start
  const [excluded, setExcluded] = useState<string[]>([])
  const [excludeOpen, setExcludeOpen] = useState(false)
  const excludeBtn = useRef<HTMLButtonElement>(null)
  const activeProfiles = profiles.filter(p => !excluded.includes(p.id))
  const selectedProfileId = activeProfiles.some(p => p.id === draft.profileId)
    ? draft.profileId
    : activeProfiles[0]?.id || ""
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
    void loadExcludedBulkProfiles().then(ids => { if (active && Array.isArray(ids)) setExcluded(ids) }).catch(() => {})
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

  const hint = profiles.length === 0
    ? "Add a Google Flow profile to start"
    : activeProfiles.length === 0
      ? "Uncheck at least one excluded profile"
      : !characterImage
        ? "Choose a character image"
        : !motionVideo
          ? "Choose a motion video"
          : !ffmpegReady
            ? "FFmpeg is required"
            : missingOverridePrompt
              ? "Enter a custom prompt"
              : ""

  return <section className="motion-workspace">
    <header className="motion-header-bar">
      <h1>Motion Control</h1>
    </header>
    <form onSubmit={async event => {
      event.preventDefault()
      const start = activeProfiles.findIndex(profile => profile.id === selectedProfileId)
      if (start < 0) return
      const profileOrder = [...activeProfiles.slice(start), ...activeProfiles.slice(0, start)].map(profile => profile.id)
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
          <div className="aff-left">
          <div className="two-shots">
            <section className="motion-card">
              {characterImage ? <img className="motion-preview" src={convertFileSrc(characterImage)} alt="Selected character reference" /> : <span className="shot-empty"><Icon name="user" size={34} /></span>}
              <FileField label="Character image" path={characterImage} onChoose={() => void choose("image", path => updateMotionDraft({ characterImage: path }))} />
            </section>
            <section className="motion-card">
              {motionVideo ? <video key={motionVideo} className="motion-preview" src={convertFileSrc(motionVideo)} controls preload="metadata" aria-label="Motion reference preview" onError={() => setVideoError(true)} /> : <span className="shot-empty is-video"><Icon name="play" size={34} /></span>}
              <FileField label="Motion video" path={motionVideo} onChoose={() => void choose("video", path => { setVideoError(false); updateMotionDraft({ motionVideo: path }) })} />
              {videoError && <p className="dialog-error" role="status">This video cannot be previewed here. It can still be used.</p>}
            </section>
          </div>
          <section className="motion-card">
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
            {!isOverride && (
              <details>
                <summary>View default prompt</summary>
                <p className="motion-default-prompt">{defaultPrompt.trim()}</p>
              </details>
            )}
          </section>
          </div>
          <section className="motion-card">
            <h2>Output</h2>
            <label className="motion-field">Start profile
              <select
                required
                name="profile"
                value={selectedProfileId}
                onChange={event => updateMotionDraft({ profileId: event.target.value })}
              >
                {activeProfiles.length === 0 && <option value="">{profiles.length === 0 ? "No Google Flow profiles" : "All Flow profiles excluded"}</option>}
                {activeProfiles.map(profile => <option value={profile.id} key={profile.id}>{profile.name}</option>)}
              </select>
            </label>
            <div className="motion-file">
              <div>
                <strong>Exclude profiles</strong>
                <span>{activeProfiles.length} active, {profiles.length - activeProfiles.length} excluded</span>
              </div>
              <button ref={excludeBtn} type="button" className="secondary" disabled={profiles.length === 0} onClick={() => setExcludeOpen(true)}>Exclude</button>
            </div>
            <p className="muted">Continues with the next active Flow profile when credits are insufficient.</p>
            <Seg label="Aspect ratio" value={aspectRatio} onChange={v => updateMotionDraft({ aspectRatio: v })} options={[["9:16", "9:16"], ["16:9", "16:9"]]} />
            <Seg label="Resolution" value={quality} onChange={v => updateMotionDraft({ quality: v })} options={[["360p", "360p"], ["720p", "720p"], ["1080p", "1080p"]] as const} />
            <Select label="Model" value={model} onChange={v => updateMotionDraft({ model: v })} options={[["Omni 1.2 Flash", "Omni 1.2 Flash"]]} />
            <Switch label="Preserve original audio" checked={preserveAudio} onChange={on => updateMotionDraft({ preserveAudio: on })} />
            <Switch label="Smart compress" note="Fit up to 1.5x to reduce segments" checked={smartCompress} onChange={on => updateMotionDraft({ smartCompress: on })} />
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
            <FFmpegStatus onReady={setFfmpegReady} />
          </section>
        </div>
      </fieldset>
      {fileError && <p className="error-line" role="alert">{fileError}</p>}
      {status && <p className="motion-status" role="status">{status}</p>}
      {logs.length > 0 && <details className="motion-log-box" open={busy}>
        <summary>Activity log ({logs.length})</summary>
        <ul className="motion-log-list">
          {logs.map((entry, idx) => <li key={`${idx}-${entry}`}>{entry}</li>)}
        </ul>
      </details>}
      <div className="motion-actions">
        <div className="row wrap">
          {busy ? (
            <button type="button" className="secondary" disabled={cancelling} onClick={() => void cancelMotion()}><Icon name="stop" size={13} /> {cancelling ? "Stopping..." : "Stop"}</button>
          ) : (
            <button type="button" className="secondary" onClick={() => { setUnfinishedOpen(true); void refreshUnfinishedJobs() }}>
              Unfinished jobs{unfinishedJobs.length > 0 ? ` (${unfinishedJobs.length})` : ""}
            </button>
          )}
          {!busy && resumeJob && !unfinishedJobs.some(item => item.jobId === resumeJob) && <button type="button" className="secondary" onClick={() => void resumeMotion(resumeJob)}>Resume saved job</button>}
          {!busy && (outputPath || outputDir) && <button type="button" className="secondary" onClick={() => void openOutputFolder()}><Icon name="folder" /> Open folder</button>}
        </div>
        <div className="row">
          {!busy && hint && <span className="muted">{hint}</span>}
          <button type="submit" className="primary" disabled={busy || !!hint}>{busy ? "Generating..." : "Generate"}</button>
        </div>
      </div>
    </form>
    {excludeOpen && (
      <ExcludeProfilesDialog
        profiles={profiles}
        excluded={excluded}
        returnFocus={excludeBtn as React.RefObject<HTMLElement>}
        onClose={() => setExcludeOpen(false)}
        onSaved={ids => { setExcluded(ids); setExcludeOpen(false) }}
      />
    )}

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
                          {item.aspectRatio}, {item.model}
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
