import { convertFileSrc, invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useState } from "react"
import {
  cancelBatchJob,
  startBatchJob,
  updateBatchDraft,
  useBatchDraft,
  useBatchJob,
  type BatchGlobalAsset,
  type BatchSpreadsheetPreview,
} from "../services/batch-job"
import MentionTextarea, { type MentionSuggestion } from "./MentionTextarea"
import PromptPickerModal from "./PromptPickerModal"

type FlowProfile = {
  id: string
  name: string
}

type BatchPanelProps = {
  profiles: FlowProfile[]
  activeProfiles: FlowProfile[]
  excludedCount: number
  onOpenExcludeDialog: () => void
}

const ASSET_PRESETS = ["character_sheet", "environment", "style_ref", "background"]

function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] || path
}

function defaultPlaceholderFromPath(path: string): string {
  const base = fileBaseName(path).replace(/\.[^.]+$/, "")
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return clean || "asset"
}

function joinSubfolder(dir: string, sub: string): string {
  const clean = dir.replace(/[\\/]+$/, "")
  return clean ? `${clean}\\${sub}` : ""
}

export default function BatchPanel({
  profiles,
  activeProfiles,
  excludedCount,
  onOpenExcludeDialog,
}: BatchPanelProps) {
  const draft = useBatchDraft()
  const job = useBatchJob()

  const [pickerTarget, setPickerTarget] = useState<"image" | "video" | null>(null)
  const [presetOpenId, setPresetOpenId] = useState<string | null>(null)
  const [lightboxAsset, setLightboxAsset] = useState<BatchGlobalAsset | null>(null)
  const [sheetError, setSheetError] = useState("")
  const [showFullLog, setShowFullLog] = useState(false)
  const [allowedAssetPaths, setAllowedAssetPaths] = useState<Set<string>>(() => new Set())

  // Allow restored localStorage asset paths in Tauri asset protocol scope before rendering thumbnails
  useEffect(() => {
    const paths = draft.globalAssets.map((a) => a.path).filter(Boolean)
    if (paths.length === 0) return
    let active = true
    void invoke("allow_batch_asset_files", { paths })
      .then(() => {
        if (!active) return
        setAllowedAssetPaths((prev) => {
          let changed = false
          const next = new Set(prev)
          for (const p of paths) {
            if (!next.has(p)) {
              next.add(p)
              changed = true
            }
          }
          return changed ? next : prev
        })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [draft.globalAssets])

  // Normalize video aspect ratio if stale value (e.g. 3:4 / 4:5 / 1:1) was persisted
  useEffect(() => {
    if (draft.outputType === "video" && draft.aspectRatio !== "9:16" && draft.aspectRatio !== "16:9") {
      updateBatchDraft({ aspectRatio: "9:16" })
    }
  }, [draft.outputType, draft.aspectRatio])

  // Sync default outputDir from bulk output dir if unset
  useEffect(() => {
    if (draft.outputDir) return
    void invoke<string | null>("get_bulk_output_dir")
      .then((dir) => {
        if (dir) updateBatchDraft({ outputDir: dir })
      })
      .catch(() => {})
  }, [draft.outputDir])

  useEffect(() => {
    if (!lightboxAsset) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxAsset(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [lightboxAsset])

  const selectedProfileId = useMemo(() => {
    if (activeProfiles.some((p) => p.id === draft.profileId)) return draft.profileId
    return activeProfiles[0]?.id || ""
  }, [activeProfiles, draft.profileId])

  const isVideo = draft.outputType === "video"
  const showDualTargets = isVideo && draft.imagePromptEnabled
  const useStep1Image = isVideo && draft.imagePromptEnabled && draft.imagePrompt.trim().length > 0

  // Validate Global Assets (non-empty, unique, non-reserved)
  const assetValidationError = useMemo(() => {
    const seen = new Set<string>()
    for (const a of draft.globalAssets) {
      const name = a.name.trim()
      if (!name) return "Every Global Asset must have a placeholder name."
      const low = name.toLowerCase()
      if (low === "gen_image") return "'gen_image' is reserved for generated images."
      if (seen.has(low)) return `Duplicate Global Asset name '${name}'.`
      seen.add(low)
    }
    return ""
  }, [draft.globalAssets])

  const excelHeaderSet = useMemo(() => {
    const set = new Set<string>()
    for (const h of draft.spreadsheet?.headers || []) {
      set.add(h.trim().toLowerCase())
    }
    return set
  }, [draft.spreadsheet])

  const imageSuggestions: MentionSuggestion[] = useMemo(() => {
    const list: MentionSuggestion[] = []
    for (const a of draft.globalAssets) {
      const label = a.name.trim()
      if (label) list.push({ label, kind: "asset", detail: fileBaseName(a.path) })
    }
    for (const h of draft.spreadsheet?.headers || []) {
      list.push({ label: h, kind: "column" })
    }
    return list
  }, [draft.globalAssets, draft.spreadsheet])

  const videoSuggestions: MentionSuggestion[] = useMemo(() => {
    const list: MentionSuggestion[] = []
    if (draft.imagePromptEnabled) {
      list.push({ label: "gen_image", kind: "generated", detail: "Step 1 image" })
    }
    return [...list, ...imageSuggestions]
  }, [draft.imagePromptEnabled, imageSuggestions])

  const filenameSuggestions: MentionSuggestion[] = useMemo(
    () => (draft.spreadsheet?.headers || []).map((h) => ({ label: h, kind: "column" as const })),
    [draft.spreadsheet]
  )

  const chooseSpreadsheet = async () => {
    setSheetError("")
    try {
      const preview = await invoke<BatchSpreadsheetPreview | null>("choose_batch_spreadsheet")
      if (!preview) return
      updateBatchDraft({
        spreadsheet: preview,
        fromRow: 1,
        toRow: Math.max(1, preview.rowCount),
      })
    } catch (err) {
      setSheetError(String(err))
    }
  }

  const switchSheet = async (sheetName: string) => {
    if (!draft.spreadsheet) return
    setSheetError("")
    try {
      const preview = await invoke<BatchSpreadsheetPreview>("load_batch_spreadsheet", {
        path: draft.spreadsheet.path,
        sheetName,
      })
      updateBatchDraft({
        spreadsheet: preview,
        fromRow: 1,
        toRow: Math.max(1, preview.rowCount),
      })
    } catch (err) {
      setSheetError(String(err))
    }
  }

  const addGlobalAsset = async () => {
    try {
      const path = await invoke<string | null>("choose_batch_asset_file")
      if (!path) return
      const existing = new Set(draft.globalAssets.map((a) => a.name.trim().toLowerCase()))
      let name = defaultPlaceholderFromPath(path)
      if (name === "gen_image" || existing.has(name)) {
        let idx = 2
        while (existing.has(`${name}_${idx}`)) idx++
        name = `${name}_${idx}`
      }
      const next: BatchGlobalAsset = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        path,
        attachImage: true,
        attachVideo: true,
      }
      updateBatchDraft({ globalAssets: [...draft.globalAssets, next] })
    } catch (err) {
      setSheetError(String(err))
    }
  }

  const replaceGlobalAssetFile = async (id: string) => {
    try {
      const path = await invoke<string | null>("choose_batch_asset_file")
      if (!path) return
      updateBatchDraft({
        globalAssets: draft.globalAssets.map((a) => (a.id === id ? { ...a, path } : a)),
      })
    } catch (err) {
      setSheetError(String(err))
    }
  }

  const updateAsset = (id: string, patch: Partial<BatchGlobalAsset>) => {
    updateBatchDraft({
      globalAssets: draft.globalAssets.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    })
  }

  const removeAsset = (id: string) => {
    updateBatchDraft({
      globalAssets: draft.globalAssets.filter((a) => a.id !== id),
    })
  }

  const chooseOutputFolder = async () => {
    try {
      const dir = await invoke<string | null>("choose_bulk_output_folder")
      if (dir) updateBatchDraft({ outputDir: dir })
    } catch (err) {
      setSheetError(String(err))
    }
  }

  const resolvedOutputSubfolder = joinSubfolder(
    draft.outputDir,
    isVideo ? "video" : "image"
  )

  const rowCountToRun = draft.spreadsheet
    ? Math.max(0, Math.min(draft.toRow, draft.spreadsheet.rowCount) - Math.max(1, draft.fromRow) + 1)
    : 1

  const canStart =
    !job.busy &&
    !assetValidationError &&
    activeProfiles.length > 0 &&
    Boolean(draft.outputDir.trim()) &&
    (isVideo ? Boolean(draft.videoPrompt.trim()) : Boolean(draft.imagePrompt.trim())) &&
    rowCountToRun > 0

  const progressPct = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0

  return (
    <div className="batch-panel">
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (!canStart) return
          setShowFullLog(false)
          await startBatchJob(draft, selectedProfileId)
        }}
      >
        <fieldset disabled={job.busy}>
          <div className="motion-grid">
            {/* LEFT COLUMN: Input & Prompts */}
            <section className="motion-card">
              <h2>Input</h2>

              {/* Spreadsheet (optional) */}
              <div className="motion-file">
                <div className="bulk-file-meta">
                  <strong>Spreadsheet (optional)</strong>
                  <span title={draft.spreadsheet?.path || ""}>
                    {draft.spreadsheet
                      ? `${fileBaseName(draft.spreadsheet.path)} · ${draft.spreadsheet.rowCount} rows`
                      : "No .xlsx / .csv loaded (single run)"}
                  </span>
                </div>
                <div className="bulk-file-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void chooseSpreadsheet()}
                  >
                    {draft.spreadsheet ? "Change" : "Choose file"}
                  </button>
                  {draft.spreadsheet && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => updateBatchDraft({ spreadsheet: null })}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {draft.spreadsheet && (
                <div className="batch-sheet-controls">
                  {draft.spreadsheet.sheetNames.length > 1 && (
                    <label className="motion-field">
                      Sheet
                      <select
                        value={draft.spreadsheet.activeSheet}
                        onChange={(e) => void switchSheet(e.target.value)}
                      >
                        {draft.spreadsheet.sheetNames.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="motion-field">
                    From row
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, draft.spreadsheet.rowCount)}
                      value={draft.fromRow}
                      onChange={(e) =>
                        updateBatchDraft({ fromRow: Math.max(1, Number(e.target.value) || 1) })
                      }
                    />
                  </label>
                  <label className="motion-field">
                    To row
                    <input
                      type="number"
                      min={1}
                      max={Math.max(1, draft.spreadsheet.rowCount)}
                      value={draft.toRow}
                      onChange={(e) =>
                        updateBatchDraft({
                          toRow: Math.min(
                            Math.max(1, draft.spreadsheet?.rowCount || 1),
                            Math.max(1, Number(e.target.value) || 1)
                          ),
                        })
                      }
                    />
                  </label>
                  <label className="batch-inline-check">
                    <input
                      type="checkbox"
                      checked={draft.skipExisting}
                      onChange={(e) => updateBatchDraft({ skipExisting: e.target.checked })}
                    />
                    Skip existing
                  </label>
                </div>
              )}

              {sheetError && (
                <p className="dialog-error" role="alert">
                  {sheetError}
                </p>
              )}

              {/* Global Assets */}
              <div className="batch-section-head">
                <strong>Global Assets</strong>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void addGlobalAsset()}
                >
                  + Add asset
                </button>
              </div>

              {draft.globalAssets.length > 0 && (
                <div className="batch-assets-list">
                  {draft.globalAssets.map((asset) => {
                    const collidesCol = excelHeaderSet.has(asset.name.trim().toLowerCase())
                    return (
                      <div className="motion-file batch-asset-card" key={asset.id}>
                        <div className="batch-asset-left">
                          <button
                            type="button"
                            className="batch-asset-thumb-btn"
                            title="Click to preview image"
                            onClick={() => setLightboxAsset(asset)}
                          >
                            {allowedAssetPaths.has(asset.path) ? (
                              <img
                                src={convertFileSrc(asset.path)}
                                alt={asset.name || "Asset"}
                                width={38}
                                height={38}
                                className="batch-asset-thumb"
                              />
                            ) : (
                              <span className="batch-asset-thumb" aria-hidden="true" />
                            )}
                          </button>
                          <div className="batch-asset-stack">
                            <div className="batch-asset-name-wrap">
                              <input
                                type="text"
                                className="batch-asset-name-input"
                                value={asset.name}
                                placeholder="placeholder_name"
                                onFocus={() => setPresetOpenId(asset.id)}
                                onBlur={() => setTimeout(() => setPresetOpenId((cur) => (cur === asset.id ? null : cur)), 140)}
                                onChange={(e) => updateAsset(asset.id, { name: e.target.value })}
                              />
                              {collidesCol && (
                                <span
                                  className="batch-warn-badge"
                                  title="Matches an Excel column name; Global Asset takes priority for @{{...}}"
                                >
                                  Col match
                                </span>
                              )}
                              {presetOpenId === asset.id && (
                                <div className="batch-preset-menu">
                                  {ASSET_PRESETS.map((preset) => (
                                    <button
                                      key={preset}
                                      type="button"
                                      className="batch-preset-item"
                                      onMouseDown={(e) => {
                                        e.preventDefault()
                                        updateAsset(asset.id, { name: preset })
                                        setPresetOpenId(null)
                                      }}
                                    >
                                      {preset}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                            <span className="batch-asset-filename" title={asset.path}>
                              {fileBaseName(asset.path)}
                            </span>
                            {showDualTargets && (
                              <div className="batch-asset-targets">
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={asset.attachImage}
                                    onChange={(e) =>
                                      updateAsset(asset.id, { attachImage: e.target.checked })
                                    }
                                  />
                                  Image
                                </label>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={asset.attachVideo}
                                    onChange={(e) =>
                                      updateAsset(asset.id, { attachVideo: e.target.checked })
                                    }
                                  />
                                  Video
                                </label>
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="batch-asset-right">
                          <button
                            type="button"
                            className="secondary"
                            onClick={() => void replaceGlobalAssetFile(asset.id)}
                          >
                            Change
                          </button>
                          <button
                            type="button"
                            className="secondary batch-asset-remove"
                            aria-label={`Remove ${asset.name || "asset"}`}
                            onClick={() => removeAsset(asset.id)}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {assetValidationError && (
                <p className="dialog-error" role="alert">
                  {assetValidationError}
                </p>
              )}

              {/* Prompts */}
              <div className="batch-prompts">
                {/* Image Prompt: always shown in Image mode; collapsible via Enable checkbox in Video mode */}
                <div className="batch-prompt-block">
                  <div className="batch-prompt-head">
                    <label htmlFor="batch-image-prompt">
                      <strong>Image Prompt</strong>
                    </label>
                    <div className="batch-prompt-head-actions">
                      {isVideo && (
                        <label className="batch-inline-check">
                          <input
                            type="checkbox"
                            checked={draft.imagePromptEnabled}
                            onChange={(e) =>
                              updateBatchDraft({ imagePromptEnabled: e.target.checked })
                            }
                          />
                          Enable
                        </label>
                      )}
                      {(!isVideo || draft.imagePromptEnabled) && (
                        <button
                          type="button"
                          className="secondary batch-load-btn"
                          onClick={() => setPickerTarget("image")}
                        >
                          Load prompt
                        </button>
                      )}
                    </div>
                  </div>
                  {(!isVideo || draft.imagePromptEnabled) && (
                    <MentionTextarea
                      id="batch-image-prompt"
                      rows={isVideo ? 4 : 7}
                      value={draft.imagePrompt}
                      onChange={(val) => updateBatchDraft({ imagePrompt: val })}
                      suggestions={imageSuggestions}
                      disabled={job.busy}
                      placeholder="Type {{ for columns or @{{ for assets (supports plaintext & JSON)"
                    />
                  )}
                </div>

                {/* Video Prompt: shown only in Video mode */}
                {isVideo && (
                  <div className="batch-prompt-block">
                    <div className="batch-prompt-head">
                      <label htmlFor="batch-video-prompt">
                        <strong>Video Prompt</strong>
                      </label>
                      <div className="batch-prompt-head-actions">
                        <button
                          type="button"
                          className="secondary batch-load-btn"
                          onClick={() => setPickerTarget("video")}
                        >
                          Load prompt
                        </button>
                      </div>
                    </div>
                    <MentionTextarea
                      id="batch-video-prompt"
                      rows={6}
                      value={draft.videoPrompt}
                      onChange={(val) => updateBatchDraft({ videoPrompt: val })}
                      suggestions={videoSuggestions}
                      disabled={job.busy}
                      placeholder="Type {{ for columns or @{{ for assets & @{{gen_image}}"
                    />
                  </div>
                )}
              </div>
            </section>

            {/* RIGHT COLUMN: Output & Run */}
            <section className="motion-card">
              <h2>Output</h2>

              <label className="motion-field">
                Start profile
                <select
                  required
                  disabled={activeProfiles.length === 0}
                  value={selectedProfileId}
                  onChange={(e) => updateBatchDraft({ profileId: e.target.value })}
                >
                  {profiles.length === 0 ? (
                    <option value="">No Google Flow profiles</option>
                  ) : activeProfiles.length === 0 ? (
                    <option value="">All Flow profiles excluded</option>
                  ) : (
                    activeProfiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
              </label>

              <div className="motion-file">
                <div>
                  <strong>Exclude profiles</strong>
                  <span>
                    {activeProfiles.length} active, {excludedCount} excluded
                  </span>
                </div>
                <button
                  type="button"
                  className="secondary"
                  disabled={profiles.length === 0}
                  onClick={onOpenExcludeDialog}
                >
                  Exclude
                </button>
              </div>

              <div className="batch-output-toggle">
                <span>Output</span>
                <div className="bulk-template-switch" role="group" aria-label="Output type">
                  <button
                    type="button"
                    className={`secondary ${isVideo ? "is-active" : ""}`}
                    aria-pressed={isVideo}
                    onClick={() =>
                      updateBatchDraft({
                        outputType: "video",
                        aspectRatio: draft.aspectRatio === "16:9" ? "16:9" : "9:16",
                      })
                    }
                  >
                    Video
                  </button>
                  <button
                    type="button"
                    className={`secondary ${!isVideo ? "is-active" : ""}`}
                    aria-pressed={!isVideo}
                    onClick={() => updateBatchDraft({ outputType: "image" })}
                  >
                    Image
                  </button>
                </div>
              </div>

              <div className="motion-options">
                {(!isVideo || useStep1Image) && (
                  <label className="motion-field">
                    Image model
                    <select
                      value={draft.imageModel}
                      onChange={(e) => updateBatchDraft({ imageModel: e.target.value })}
                    >
                      <option value="Nano Banana 3">Nano Banana 3</option>
                      <option value="Nano Banana 2.1">Nano Banana 2.1</option>
                      <option value="Nano Banana 2 Lite">Nano Banana 2 Lite</option>
                    </select>
                  </label>
                )}

                {isVideo && (
                  <label className="motion-field">
                    Video model
                    <select
                      value={draft.videoModel}
                      onChange={(e) => updateBatchDraft({ videoModel: e.target.value })}
                    >
                      <option value="Veo 3.1 - Lite">Veo 3.1 - Lite</option>
                      <option value="Omni 1.2 Flash">Omni 1.2 Flash</option>
                    </select>
                  </label>
                )}

                <label className="motion-field">
                  Aspect ratio
                  <select
                    value={draft.aspectRatio}
                    onChange={(e) => updateBatchDraft({ aspectRatio: e.target.value })}
                  >
                    <option value="9:16">9:16</option>
                    <option value="16:9">16:9</option>
                    {!isVideo && <option value="3:4">3:4</option>}
                    {!isVideo && <option value="4:5">4:5</option>}
                    {!isVideo && <option value="1:1">1:1</option>}
                  </select>
                </label>

                {isVideo && (
                  <label className="motion-field">
                    Quality
                    <select
                      value={draft.quality}
                      onChange={(e) => updateBatchDraft({ quality: e.target.value })}
                    >
                      <option value="720p">720p</option>
                      <option value="360p">360p</option>
                      <option value="1080p">1080p</option>
                    </select>
                  </label>
                )}

                {isVideo && draft.videoModel === "Omni 1.2 Flash" && (
                  <label className="motion-field">
                    Duration (s)
                    <select
                      value={draft.duration}
                      onChange={(e) => updateBatchDraft({ duration: Number(e.target.value) || 6 })}
                    >
                      {[3, 4, 5, 6, 7, 8, 9, 10].map((s) => (
                        <option key={s} value={s}>
                          {s}s
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="motion-file">
                <div className="bulk-file-meta">
                  <strong>Output folder</strong>
                  <span title={resolvedOutputSubfolder || draft.outputDir}>
                    {resolvedOutputSubfolder || "No folder selected"}
                  </span>
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void chooseOutputFolder()}
                >
                  {draft.outputDir ? "Change" : "Choose folder"}
                </button>
              </div>

              <div className="batch-prompt-block">
                <label htmlFor="batch-filename-pattern">
                  <strong>Filename</strong>{" "}
                  <span className="muted">(blank = default Flow download name)</span>
                </label>
                <MentionTextarea
                  id="batch-filename-pattern"
                  singleLine
                  value={draft.filenamePattern}
                  onChange={(val) => updateBatchDraft({ filenamePattern: val })}
                  suggestions={filenameSuggestions}
                  disabled={job.busy}
                  placeholder="Optional: e.g. {{Nama Produk}}"
                />
              </div>
            </section>
          </div>
        </fieldset>

        <div className="bulk-actions">
          <div className="bulk-actions-left">
            {job.busy && (
              <button
                type="button"
                className="secondary"
                disabled={job.cancelling}
                onClick={() => void cancelBatchJob()}
              >
                {job.cancelling ? "Stopping..." : "Stop"}
              </button>
            )}
          </div>
          <button type="submit" className="primary" disabled={!canStart}>
            {job.busy
              ? `Running (${job.done}/${job.total || rowCountToRun})...`
              : `Start ${isVideo ? "Video" : "Image"} (${rowCountToRun})`}
          </button>
        </div>
      </form>

      {/* Progress & Logs */}
      {(job.busy || job.logs.length > 0 || job.summary) && (
        <section className="motion-card batch-log-card">
          <div className="batch-log-head">
            <div>
              <strong>
                {job.busy
                  ? `Running · ${job.done}/${job.total} (${progressPct}%)`
                  : job.summary
                    ? `${job.phase === "cancelled" ? "Stopped" : "Done"}: ${job.summary.succeeded}/${job.summary.total} succeeded · ${job.summary.skipped} skipped · ${job.summary.failed} failed`
                    : "Batch Log"}
              </strong>
              {job.activeProfile && (
                <span className="muted"> · Profile: {job.activeProfile}</span>
              )}
            </div>
            <div className="bulk-file-actions">
              {job.summary && (
                <>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void invoke("open_folder_path", { path: job.summary!.outputDir })}
                  >
                    Open Folder
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setShowFullLog((v) => !v)}
                  >
                    {showFullLog ? "Compact summary" : "Show full log"}
                  </button>
                </>
              )}
            </div>
          </div>

          {job.busy && (
            <div className="bulk-progress-track">
              <div className="bulk-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          )}

          {/* Compact finish summary when done (unless user clicks Show full log) */}
          {!job.busy && job.summary && !showFullLog ? (
            <div className="batch-summary-box">
              {job.summary.failedLines.length === 0 ? (
                <p className="muted">All items completed without skipped/failed lines.</p>
              ) : (
                <ul className="batch-failed-list">
                  {job.summary.failedLines.map((item) => (
                    <li key={`${item.line}-${item.reason}`} className="batch-log-error">
                      Line {item.line}: {item.reason}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="batch-log-stream">
              {job.logs.map((entry) => (
                <div
                  key={entry.id}
                  className={`batch-log-line ${
                    entry.level === "error"
                      ? "batch-log-error"
                      : entry.level === "warn"
                        ? "batch-log-warn"
                        : ""
                  }`}
                >
                  <span className="muted">[{entry.time}]</span> {entry.message}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Prompt Library Picker Modal */}
      <PromptPickerModal
        open={pickerTarget !== null}
        title={pickerTarget === "image" ? "Load Image Prompt from Library" : "Load Video Prompt from Library"}
        onSelect={(promptText) => {
          if (pickerTarget === "image") {
            updateBatchDraft({ imagePrompt: promptText })
          } else if (pickerTarget === "video") {
            updateBatchDraft({ videoPrompt: promptText })
          }
        }}
        onClose={() => setPickerTarget(null)}
      />

      {/* Click-Thumbnail Lightbox Preview Modal */}
      {lightboxAsset && (
        <div
          className="overlay dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLightboxAsset(null)
          }}
        >
          <div
            className="dialog batch-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={lightboxAsset.name || "Asset preview"}
          >
            <div className="batch-picker-head">
              <strong>
                @{"{{"}
                {lightboxAsset.name}
                {"}}"} · {fileBaseName(lightboxAsset.path)}
              </strong>
              <button
                type="button"
                className="secondary"
                onClick={() => setLightboxAsset(null)}
              >
                Close
              </button>
            </div>
            <img
              src={convertFileSrc(lightboxAsset.path)}
              alt={lightboxAsset.name}
              width={640}
              height={640}
              className="batch-lightbox-img"
            />
          </div>
        </div>
      )}
    </div>
  )
}
