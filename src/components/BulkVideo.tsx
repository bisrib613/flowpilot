import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useRef, useState } from "react"
import BatchPanel from "./BatchPanel"
import { useDialogFocus } from "./useDialogFocus"
import {
  appendBulkLog,
  cancelBulkVideo,
  clearBulkLogs,
  deleteUnfinishedBulkJob,
  listUnfinishedBulkJobs,
  loadBulkOutputDir,
  loadExcludedBulkProfiles,
  normalizePreviewEpisodes,
  resolveBulkProjectFolder,
  resumeBulkVideo,
  saveBulkOutputDir,
  saveExcludedBulkProfiles,
  setBulkStopAfterEpisode,
  startBulkVideo,
  summarizeTargetSelection,
  updateBulkDraft,
  useBulkDraft,
  useBulkJob,
  type BulkJobInput,
  type BulkJobState,
  type BulkProjectPreview,
  type UnfinishedBulkJob,
} from "../services/bulk-job"

type Profile = { id: string; name: string }
type ActiveModal = "target" | "exclude" | "unfinished" | null
type TemplateFormat = "single" | "drama"

function summarizeState(state: BulkJobState, profileName: string): string {
  if (state.cancelling) return "Stopping..."
  const parts: string[] = []
  if (
    state.phase === "assets" ||
    state.phase === "videos" ||
    state.phase === "merge" ||
    state.phase === "setup"
  ) {
    parts.push("Running")
  } else if (state.phase === "done") {
    parts.push("Completed")
  } else if (state.phase === "error") {
    parts.push("Stopped with error")
  } else {
    return "Idle"
  }
  if (state.assetsTotal > 0) {
    parts.push(`Assets ${state.assetsDone}/${state.assetsTotal}`)
  }
  if (state.videosTotal > 0) {
    parts.push(`Videos ${state.videosDone}/${state.videosTotal}`)
  }
  if (state.busy && profileName) {
    parts.push(profileName)
  }
  return parts.join(" · ")
}

export default function BulkVideo({ profiles }: { profiles: Profile[] }) {
  const draft = useBulkDraft()
  const {
    preview,
    outputDir,
    model,
    aspectRatio,
    quality,
    outputMode,
    selectedClips,
    forceRegenerate,
  } = draft

  const [activeTab, setActiveTab] = useState<"json" | "batch">("json")
  const [excludedProfileIds, setExcludedProfileIds] = useState<string[]>([])
  const [excludeDraftIds, setExcludeDraftIds] = useState<string[]>([])
  const [savingExcluded, setSavingExcluded] = useState(false)
  const [excludeError, setExcludeError] = useState("")

  const [activeModal, setActiveModal] = useState<ActiveModal>(null)
  const [targetDraftClips, setTargetDraftClips] = useState<string[]>([])
  const [targetDraftOverwrite, setTargetDraftOverwrite] = useState(false)
  const [expandedEpisodes, setExpandedEpisodes] = useState<number[]>([])

  const [unfinishedJobs, setUnfinishedJobs] = useState<UnfinishedBulkJob[]>([])
  const [unfinishedLoading, setUnfinishedLoading] = useState(false)
  const [unfinishedError, setUnfinishedError] = useState("")
  const [removingJobId, setRemovingJobId] = useState<string | null>(null)

  const [stopAfterEpisode, setStopAfterEpisode] = useState("")

  const [copied, setCopied] = useState(false)
  const [projectTool, setProjectTool] = useState<"paste" | "generator" | null>(null)
  const [rawJson, setRawJson] = useState("")
  const [loadingRaw, setLoadingRaw] = useState(false)
  const [pasteError, setPasteError] = useState("")
  const [templateFormat, setTemplateFormat] = useState<TemplateFormat>("single")
  const [templateProjectName, setTemplateProjectName] = useState("")
  const [templateCopied, setTemplateCopied] = useState(false)
  const [templateCopyError, setTemplateCopyError] = useState("")
  const [creatingProject, setCreatingProject] = useState(false)
  const [createdProjectDir, setCreatedProjectDir] = useState("")

  const state = useBulkJob()
  const { busy, cancelling, logs, resumeJob, outputFolder } = state

  const logViewportRef = useRef<HTMLDivElement | null>(null)
  const stickBottomRef = useRef(true)
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const projectNameInputRef = useRef<HTMLInputElement | null>(null)
  const copyLogsTimerRef = useRef<number | null>(null)
  const copyTemplateTimerRef = useRef<number | null>(null)
  const prevBusyRef = useRef(busy)

  const dialogReturnFocusRef = useRef<HTMLElement | null>(null)
  const selectTargetBtnRef = useRef<HTMLButtonElement | null>(null)
  const excludeProfilesBtnRef = useRef<HTMLButtonElement | null>(null)
  const unfinishedJobsBtnRef = useRef<HTMLButtonElement | null>(null)

  useDialogFocus(activeModal !== null, dialogReturnFocusRef)

  const excludedSet = useMemo(() => new Set(excludedProfileIds), [excludedProfileIds])
  const activeProfiles = useMemo(
    () => profiles.filter((p) => !excludedSet.has(p.id)),
    [profiles, excludedSet]
  )
  const excludedCount = profiles.length - activeProfiles.length

  const selectedProfileId = activeProfiles.some((p) => p.id === draft.profileId)
    ? draft.profileId
    : activeProfiles[0]?.id || ""

  const activeProfileName =
    profiles.find((p) => p.id === state.activeProfile)?.name || state.activeProfile

  const normalizedEpisodes = useMemo(() => normalizePreviewEpisodes(preview), [preview])
  const allClipKeys = useMemo(() => {
    const keys: string[] = []
    for (const ep of normalizedEpisodes) {
      for (const clip of ep.clips) {
        keys.push(`${ep.episode}:${clip.sceneNumber}`)
      }
    }
    return keys
  }, [normalizedEpisodes])

  const targetDraftSet = useMemo(() => new Set(targetDraftClips), [targetDraftClips])
  const isEpisodic = (preview?.episodeCount ?? 0) > 0
  const resolvedProjectOutputDir =
    preview && outputDir ? resolveBulkProjectFolder(outputDir, preview.projectName) : ""
  const targetSummaryText = useMemo(
    () => summarizeTargetSelection(preview, selectedClips, forceRegenerate),
    [preview, selectedClips, forceRegenerate]
  )

  const episodeNumbers = useMemo(() => {
    if (preview?.episodes && preview.episodes.length > 0) {
      return preview.episodes.map((ep) => ep.episode)
    }
    return Array.from({ length: preview?.episodeCount ?? 0 }, (_, idx) => idx + 1)
  }, [preview])

  async function refreshUnfinishedJobs() {
    setUnfinishedLoading(true)
    setUnfinishedError("")
    try {
      const items = await listUnfinishedBulkJobs()
      setUnfinishedJobs(Array.isArray(items) ? items : [])
    } catch (error) {
      setUnfinishedError(String(error))
    } finally {
      setUnfinishedLoading(false)
    }
  }

  useEffect(() => {
    void loadExcludedBulkProfiles()
      .then((saved) => {
        if (Array.isArray(saved)) setExcludedProfileIds(saved)
      })
      .catch(() => {})
    if (outputDir.trim()) {
      void saveBulkOutputDir(outputDir.trim()).catch(() => {})
    } else {
      void loadBulkOutputDir()
        .then((savedDir) => {
          if (savedDir && savedDir.trim()) updateBulkDraft({ outputDir: savedDir.trim() })
        })
        .catch(() => {})
    }
    void refreshUnfinishedJobs()
  }, [])

  useEffect(() => {
    if (prevBusyRef.current && !busy) {
      setStopAfterEpisode("")
      void refreshUnfinishedJobs()
    } else if (!prevBusyRef.current && busy) {
      setStopAfterEpisode("")
    }
    prevBusyRef.current = busy
  }, [busy])

  useEffect(() => {
    if (!activeModal) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      if (savingExcluded || removingJobId !== null) return
      event.preventDefault()
      setActiveModal(null)
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [activeModal, savingExcluded, removingJobId])

  useEffect(() => {
    const el = logViewportRef.current
    if (!el || !stickBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [logs])

  useEffect(() => {
    if (projectTool === "paste") {
      rawTextareaRef.current?.focus()
    } else if (projectTool === "generator") {
      projectNameInputRef.current?.focus()
    }
  }, [projectTool])

  useEffect(() => {
    return () => {
      if (copyLogsTimerRef.current !== null) window.clearTimeout(copyLogsTimerRef.current)
      if (copyTemplateTimerRef.current !== null) window.clearTimeout(copyTemplateTimerRef.current)
    }
  }, [])

  function closeActiveModal() {
    if (savingExcluded || removingJobId !== null) return
    setActiveModal(null)
  }

  function handleLogScroll() {
    const el = logViewportRef.current
    if (!el) return
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
  }

  function applyLoadedPreview(picked: BulkProjectPreview) {
    updateBulkDraft({
      preview: picked,
      selectedClips: [],
      forceRegenerate: false,
    })
    stickBottomRef.current = true
    const parts = [
      picked.assetCount > 0
        ? `${picked.assetCount} ${picked.assetCount === 1 ? "asset" : "assets"}`
        : null,
      (picked.episodeCount ?? 0) > 0
        ? `${picked.episodeCount} ${picked.episodeCount === 1 ? "episode" : "episodes"}`
        : null,
      `${picked.videoCount} ${picked.videoCount === 1 ? "video" : "videos"}`,
    ].filter(Boolean)
    appendBulkLog(
      "info",
      `Loaded "${picked.projectName}" (${parts.join(", ")}) from ${picked.fileName}`
    )
  }

  async function chooseJson() {
    try {
      const picked = await invoke<BulkProjectPreview | null>("choose_bulk_json")
      if (!picked) return
      applyLoadedPreview(picked)
    } catch (error) {
      appendBulkLog("error", String(error))
    }
  }

  function toggleProjectTool(tool: "paste" | "generator") {
    setPasteError("")
    setTemplateCopyError("")
    setCreatedProjectDir("")
    setProjectTool((current) => (current === tool ? null : tool))
  }

  async function pasteFromClipboard() {
    setPasteError("")
    try {
      const text = await invoke<string>("read_clipboard_text")
      if (!text.trim()) {
        setPasteError("Clipboard is empty or does not contain text.")
        return
      }
      setRawJson(text)
    } catch (error) {
      setPasteError(`Could not read clipboard: ${String(error)}`)
    }
  }

  async function loadRawJson() {
    if (!rawJson.trim()) {
      setPasteError("Paste project JSON before loading.")
      return
    }
    setLoadingRaw(true)
    setPasteError("")
    try {
      const picked = await invoke<BulkProjectPreview>("load_bulk_json_raw", { rawJson })
      applyLoadedPreview(picked)
      setRawJson("")
      setProjectTool(null)
    } catch (error) {
      const message = String(error)
      setPasteError(message)
      appendBulkLog("error", message)
    } finally {
      setLoadingRaw(false)
    }
  }

  const generatedTemplateJson = useMemo(() => {
    if (templateFormat === "drama") {
      return JSON.stringify(
        {
          project_name: templateProjectName.trim(),
          assets: [
            {
              filename: "",
              prompt: "",
            },
          ],
          episodes: [
            {
              episode: 1,
              title: "",
              videos: [
                {
                  scene: 1,
                  assets: [],
                  duration: null,
                  prompt: "",
                },
              ],
            },
          ],
        },
        null,
        2
      )
    }
    return JSON.stringify(
      {
        project_name: templateProjectName.trim(),
        assets: [
          {
            filename: "",
            prompt: "",
          },
        ],
        videos: [
          {
            scene: 1,
            assets: [],
            duration: null,
            prompt: "",
          },
        ],
      },
      null,
      2
    )
  }, [templateFormat, templateProjectName])

  async function copyTemplateJson() {
    setTemplateCopyError("")
    try {
      await navigator.clipboard.writeText(generatedTemplateJson)
      setTemplateCopied(true)
      if (copyTemplateTimerRef.current !== null) window.clearTimeout(copyTemplateTimerRef.current)
      copyTemplateTimerRef.current = window.setTimeout(() => {
        setTemplateCopied(false)
        copyTemplateTimerRef.current = null
      }, 1600)
    } catch (error) {
      const message = `Copy failed: ${String(error)}`
      setTemplateCopyError(message)
      appendBulkLog("error", message)
    }
  }

  async function createProjectFolders() {
    setTemplateCopyError("")
    setCreatedProjectDir("")
    if (!templateProjectName.trim()) {
      setTemplateCopyError("Enter a Project name first.")
      return
    }
    if (!outputDir.trim()) {
      setTemplateCopyError("Choose an Output folder first.")
      return
    }
    setCreatingProject(true)
    try {
      const result = await invoke<{
        projectDir: string
        tempImageDir: string
        tempVideosDir: string
      }>("prepare_bulk_project_folders", {
        outputDir,
        projectName: templateProjectName,
      })
      setCreatedProjectDir(result.projectDir)
      appendBulkLog(
        "ok",
        `Created project folders at ${result.projectDir} (temp/image & temp/videos)`
      )
    } catch (error) {
      const message = String(error)
      setTemplateCopyError(message)
      appendBulkLog("error", message)
    } finally {
      setCreatingProject(false)
    }
  }

  async function openCreatedProjectFolder() {
    if (!createdProjectDir) return
    try {
      await invoke("open_folder_path", { path: createdProjectDir })
    } catch (error) {
      const message = String(error)
      setTemplateCopyError(message)
      appendBulkLog("error", message)
    }
  }

  async function chooseFolder() {
    try {
      const picked = await invoke<string | null>("choose_bulk_output_folder")
      if (!picked) return
      updateBulkDraft({ outputDir: picked })
      void saveBulkOutputDir(picked).catch(() => {})
      stickBottomRef.current = true
      appendBulkLog("info", `Output folder set to ${picked}`)
    } catch (error) {
      appendBulkLog("error", String(error))
    }
  }

  async function openFolder() {
    const primary = outputFolder || resolvedProjectOutputDir || outputDir
    if (!primary) return
    const fallback = outputDir && outputDir !== primary ? outputDir : ""
    try {
      await invoke("open_folder_path", { path: primary })
    } catch (error) {
      // Fall back to base outputDir if the project subfolder has not been created on disk yet.
      if (fallback) {
        try {
          await invoke("open_folder_path", { path: fallback })
          return
        } catch (fallbackError) {
          appendBulkLog("error", String(fallbackError))
          return
        }
      }
      appendBulkLog("error", String(error))
    }
  }

  async function copyLogs() {
    if (logs.length === 0) return
    const formatted = logs
      .map(
        (entry) => `${entry.time}  ${entry.level.toUpperCase().padEnd(5, " ")}  ${entry.message}`
      )
      .join("\n")
    try {
      await navigator.clipboard.writeText(formatted)
      setCopied(true)
      if (copyLogsTimerRef.current !== null) window.clearTimeout(copyLogsTimerRef.current)
      copyLogsTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyLogsTimerRef.current = null
      }, 1600)
    } catch (error) {
      appendBulkLog("error", `Copy failed: ${String(error)}`)
    }
  }

  function openTargetDialog() {
    if (!preview) return
    dialogReturnFocusRef.current = selectTargetBtnRef.current
    const validSet = new Set(allClipKeys)
    const initialClips = selectedClips.filter((key) => validSet.has(key))
    setTargetDraftClips(initialClips)
    setTargetDraftOverwrite(forceRegenerate)
    if (!isEpisodic && normalizedEpisodes.length === 1) {
      setExpandedEpisodes([normalizedEpisodes[0].episode])
    } else {
      const selectedEpNums = new Set<number>()
      for (const key of initialClips) {
        const epNum = Number(key.split(":")[0])
        if (Number.isFinite(epNum)) selectedEpNums.add(epNum)
      }
      setExpandedEpisodes(Array.from(selectedEpNums))
    }
    setActiveModal("target")
  }

  function toggleEpisodeExpanded(epNum: number) {
    setExpandedEpisodes((current) =>
      current.includes(epNum) ? current.filter((n) => n !== epNum) : [...current, epNum]
    )
  }

  function toggleEpisodeClips(epClipKeys: string[], currentlyAllSelected: boolean) {
    setTargetDraftClips((current) => {
      const nextSet = new Set(current)
      if (currentlyAllSelected) {
        for (const key of epClipKeys) nextSet.delete(key)
      } else {
        for (const key of epClipKeys) nextSet.add(key)
      }
      return allClipKeys.filter((key) => nextSet.has(key))
    })
  }

  function toggleSingleClip(clipKey: string) {
    setTargetDraftClips((current) => {
      const nextSet = new Set(current)
      if (nextSet.has(clipKey)) nextSet.delete(clipKey)
      else nextSet.add(clipKey)
      return allClipKeys.filter((key) => nextSet.has(key))
    })
  }

  function applyTargetDialog() {
    const normalizedSelection =
      targetDraftClips.length === 0 || targetDraftClips.length === allClipKeys.length
        ? []
        : allClipKeys.filter((key) => targetDraftSet.has(key))
    updateBulkDraft({
      selectedClips: normalizedSelection,
      forceRegenerate: targetDraftOverwrite,
    })
    setActiveModal(null)
  }

  function openExcludeDialog() {
    dialogReturnFocusRef.current = excludeProfilesBtnRef.current
    setExcludeError("")
    setExcludeDraftIds(
      profiles.filter((profile) => excludedSet.has(profile.id)).map((profile) => profile.id)
    )
    setActiveModal("exclude")
  }

  async function saveExcludeDialog() {
    setSavingExcluded(true)
    setExcludeError("")
    try {
      const cleaned = profiles
        .filter((profile) => excludeDraftIds.includes(profile.id))
        .map((profile) => profile.id)
      const saved = await saveExcludedBulkProfiles(cleaned)
      setExcludedProfileIds(Array.isArray(saved) ? saved : cleaned)
      setActiveModal(null)
    } catch (error) {
      setExcludeError(String(error))
    } finally {
      setSavingExcluded(false)
    }
  }

  function openUnfinishedDialog() {
    dialogReturnFocusRef.current = unfinishedJobsBtnRef.current
    setActiveModal("unfinished")
    void refreshUnfinishedJobs()
  }

  function handleResumeFromDialog(item: UnfinishedBulkJob) {
    setActiveModal(null)
    stickBottomRef.current = true
    void resumeBulkVideo(item.jobId, item.projectDir)
  }

  async function handleRemoveUnfinishedJob(jobId: string) {
    setRemovingJobId(jobId)
    setUnfinishedError("")
    try {
      await deleteUnfinishedBulkJob(jobId)
      await refreshUnfinishedJobs()
    } catch (error) {
      setUnfinishedError(String(error))
    } finally {
      setRemovingJobId(null)
    }
  }

  async function handleStopAfterChange(rawValue: string) {
    setStopAfterEpisode(rawValue)
    const episode = rawValue ? Number(rawValue) : null
    try {
      await setBulkStopAfterEpisode(episode)
      appendBulkLog(
        "info",
        episode
          ? `Will stop after Episode ${episode} finishes.`
          : "Cleared early episode stop (running until end)."
      )
    } catch (error) {
      appendBulkLog("error", String(error))
    }
  }

  const allProfilesExcluded = profiles.length > 0 && activeProfiles.length === 0
  const canStart = Boolean(preview && outputDir && activeProfiles.length > 0)
  const hintText = !preview
    ? "Choose a project JSON"
    : !outputDir
    ? "Choose an output folder"
    : profiles.length === 0
    ? "Add a Flow profile"
    : allProfilesExcluded
    ? "Uncheck at least one excluded profile"
    : ""

  return (
    <section className="motion-workspace">
      <header className="bulk-header-bar">
        <h1>Flow Generation</h1>
        <div className="bulk-template-switch" role="tablist" aria-label="Flow Generation mode">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "json"}
            className={`secondary ${activeTab === "json" ? "is-active" : ""}`}
            onClick={() => setActiveTab("json")}
          >
            JSON Project
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "batch"}
            className={`secondary ${activeTab === "batch" ? "is-active" : ""}`}
            onClick={() => setActiveTab("batch")}
          >
            Batch
          </button>
        </div>
      </header>
      {activeTab === "batch" ? (
        <BatchPanel
          profiles={profiles}
          activeProfiles={activeProfiles}
          excludedCount={excludedCount}
          onOpenExcludeDialog={openExcludeDialog}
        />
      ) : (
        <>
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (!preview || !outputDir || activeProfiles.length === 0) return
          const start = activeProfiles.findIndex((p) => p.id === selectedProfileId)
          if (start < 0) return
          const profileOrder = [
            ...activeProfiles.slice(start),
            ...activeProfiles.slice(0, start),
          ].map((p) => p.id)

          const validSet = new Set(allClipKeys)
          const validSelectedClips = selectedClips.filter((key) => validSet.has(key))
          const activeExcludedIds = profiles
            .filter((p) => excludedSet.has(p.id))
            .map((p) => p.id)

          const input: BulkJobInput = {
            jsonPath: preview.jsonPath,
            outputDir,
            profileId: selectedProfileId,
            profileOrder,
            model,
            aspectRatio,
            quality,
            outputMode,
            startEpisode: null,
            endEpisode: null,
            selectedClips: validSelectedClips,
            forceRegenerate,
            excludedProfileIds: activeExcludedIds,
          }
          stickBottomRef.current = true
          await startBulkVideo(input, preview.projectName)
        }}
      >
        <fieldset disabled={busy}>
          <div className="motion-grid">
            <section className="motion-card">
              <h2>Project</h2>
              <div className="motion-file bulk-project-file">
                <div className="bulk-file-meta">
                  <strong>Project JSON</strong>
                  <span title={preview?.jsonPath || ""}>
                    {preview ? preview.fileName : "No file selected"}
                  </span>
                </div>
                <div className="bulk-file-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void chooseJson()}
                  >
                    {preview ? "Change" : "Choose file"}
                  </button>
                  <button
                    type="button"
                    className={`secondary ${projectTool === "paste" ? "is-active" : ""}`}
                    aria-expanded={projectTool === "paste"}
                    onClick={() => toggleProjectTool("paste")}
                  >
                    Paste JSON
                  </button>
                  <button
                    type="button"
                    className={`secondary ${projectTool === "generator" ? "is-active" : ""}`}
                    aria-expanded={projectTool === "generator"}
                    onClick={() => toggleProjectTool("generator")}
                  >
                    JSON Generator
                  </button>
                </div>
              </div>
              {projectTool === "paste" && (
                <div
                  className="bulk-inline-panel"
                  role="region"
                  aria-label="Paste project JSON"
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !loadingRaw) {
                      event.stopPropagation()
                      setPasteError("")
                      setProjectTool(null)
                    }
                  }}
                >
                  <div className="bulk-inline-head">
                    <h3>Paste JSON</h3>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy || loadingRaw}
                      onClick={() => void pasteFromClipboard()}
                    >
                      Paste from clipboard
                    </button>
                  </div>
                  <label className="motion-field" htmlFor="bulk-raw-json">
                    Raw project JSON
                    <textarea
                      ref={rawTextareaRef}
                      id="bulk-raw-json"
                      className="bulk-json-textarea"
                      rows={8}
                      spellCheck={false}
                      value={rawJson}
                      disabled={busy || loadingRaw}
                      onChange={(event) => {
                        setRawJson(event.target.value)
                        if (pasteError) setPasteError("")
                      }}
                      placeholder="Paste Bulk Video JSON here..."
                    />
                  </label>
                  {pasteError && (
                    <p className="dialog-error" role="alert">
                      {pasteError}
                    </p>
                  )}
                  <div className="bulk-inline-actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || loadingRaw || !rawJson.trim()}
                      onClick={() => void loadRawJson()}
                    >
                      {loadingRaw ? "Loading..." : "Load JSON"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loadingRaw}
                      onClick={() => {
                        setPasteError("")
                        setProjectTool(null)
                      }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              )}
              {projectTool === "generator" && (
                <div
                  className="bulk-inline-panel"
                  role="region"
                  aria-label="Project JSON generator"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation()
                      setTemplateCopyError("")
                      setProjectTool(null)
                    }
                  }}
                >
                  <div className="bulk-inline-head">
                    <h3>JSON Generator</h3>
                  </div>
                  <div className="motion-field">
                    <span className="bulk-format-label">Format</span>
                    <div className="bulk-format-switch" role="group" aria-label="Template format">
                      <button
                        type="button"
                        className={`secondary ${templateFormat === "single" ? "is-active" : ""}`}
                        aria-pressed={templateFormat === "single"}
                        onClick={() => setTemplateFormat("single")}
                      >
                        Single Video
                      </button>
                      <button
                        type="button"
                        className={`secondary ${templateFormat === "drama" ? "is-active" : ""}`}
                        aria-pressed={templateFormat === "drama"}
                        onClick={() => setTemplateFormat("drama")}
                      >
                        Short Drama (Episodes)
                      </button>
                    </div>
                  </div>
                  <label className="motion-field" htmlFor="bulk-template-project-name">
                    Project name
                    <span>Overrides output subfolder and merged file name</span>
                    <input
                      ref={projectNameInputRef}
                      id="bulk-template-project-name"
                      type="text"
                      value={templateProjectName}
                      onChange={(event) => {
                        setTemplateProjectName(event.target.value)
                        setCreatedProjectDir("")
                        setTemplateCopyError("")
                      }}
                      placeholder="Optional project name"
                    />
                  </label>
                  <label className="motion-field" htmlFor="bulk-template-json-preview">
                    Template preview
                    <textarea
                      id="bulk-template-json-preview"
                      className="bulk-json-textarea"
                      readOnly
                      rows={15}
                      spellCheck={false}
                      value={generatedTemplateJson}
                    />
                  </label>
                  {templateCopyError && (
                    <p className="dialog-error" role="alert">
                      {templateCopyError}
                    </p>
                  )}
                  {createdProjectDir && (
                    <div className="bulk-inline-actions" role="status">
                      <span className="muted bulk-created-path">Created: {createdProjectDir}</span>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void openCreatedProjectFolder()}
                      >
                        Open Folder
                      </button>
                    </div>
                  )}
                  <div className="bulk-inline-actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() => void copyTemplateJson()}
                    >
                      {templateCopied ? "Copied" : "Copy JSON"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={creatingProject}
                      onClick={() => void createProjectFolders()}
                    >
                      {creatingProject ? "Creating..." : "Create Project"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setTemplateCopyError("")
                        setCreatedProjectDir("")
                        setProjectTool(null)
                      }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              )}
              <div className="motion-file">
                <div>
                  <strong>Output folder</strong>
                  <span title={outputDir}>{outputDir || "No folder selected"}</span>
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void chooseFolder()}
                >
                  {outputDir ? "Change" : "Choose folder"}
                </button>
              </div>
              {preview && (
                <>
                  <div className="bulk-summary">
                    <div className="bulk-summary-row">
                      <strong>{preview.projectName}</strong>
                      <span>
                        {[
                          `${preview.assetCount} ${preview.assetCount === 1 ? "asset" : "assets"}`,
                          isEpisodic
                            ? `${preview.episodeCount} ${
                                preview.episodeCount === 1 ? "episode" : "episodes"
                              }`
                            : null,
                          `${preview.videoCount} ${preview.videoCount === 1 ? "video" : "videos"}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    {resolvedProjectOutputDir && (
                      <span className="bulk-summary-path" title={resolvedProjectOutputDir}>
                        {resolvedProjectOutputDir}
                      </span>
                    )}
                  </div>
                  <div className="motion-file">
                    <div>
                      <strong>Target</strong>
                      <span title={targetSummaryText}>{targetSummaryText}</span>
                    </div>
                    <button
                      ref={selectTargetBtnRef}
                      type="button"
                      className="secondary"
                      onClick={openTargetDialog}
                    >
                      Select
                    </button>
                  </div>
                </>
              )}
            </section>

            <section className="motion-card">
              <h2>Output</h2>
              <label className="motion-field">
                Start profile
                <select
                  required
                  name="profile"
                  disabled={activeProfiles.length === 0}
                  value={selectedProfileId}
                  onChange={(event) => updateBulkDraft({ profileId: event.target.value })}
                >
                  {profiles.length === 0 ? (
                    <option value="">No Google Flow profiles</option>
                  ) : activeProfiles.length === 0 ? (
                    <option value="">All Flow profiles excluded</option>
                  ) : (
                    activeProfiles.map((profile) => (
                      <option value={profile.id} key={profile.id}>
                        {profile.name}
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
                  ref={excludeProfilesBtnRef}
                  type="button"
                  className="secondary"
                  disabled={profiles.length === 0}
                  onClick={openExcludeDialog}
                >
                  Exclude
                </button>
              </div>
              <p className="muted">
                Continues with the next active Flow profile when credits are insufficient.
              </p>
              <div className="motion-options">
                <label className="motion-field">
                  Model
                  <select
                    name="model"
                    value={model}
                    onChange={(event) => updateBulkDraft({ model: event.target.value })}
                  >
                    <option value="Veo 3.1 - Lite">Veo 3.1 - Lite</option>
                    <option value="Omni 1.2 Flash">Omni 1.2 Flash</option>
                  </select>
                </label>
                <label className="motion-field">
                  Aspect ratio
                  <select
                    name="aspectRatio"
                    value={aspectRatio}
                    onChange={(event) => updateBulkDraft({ aspectRatio: event.target.value })}
                  >
                    <option value="16:9">16:9</option>
                    <option value="9:16">9:16</option>
                  </select>
                </label>
                <label className="motion-field">
                  Quality
                  <select
                    name="quality"
                    value={quality}
                    onChange={(event) => updateBulkDraft({ quality: event.target.value })}
                  >
                    <option value="720p">720p</option>
                    <option value="360p">360p</option>
                    <option value="1080p">1080p</option>
                  </select>
                </label>
                <label className="motion-field">
                  Output mode
                  <select
                    name="outputMode"
                    value={outputMode}
                    onChange={(event) => updateBulkDraft({ outputMode: event.target.value })}
                  >
                    <option value="merge">Merge Video</option>
                    <option value="separate">Separate Clips</option>
                  </select>
                </label>
              </div>
              {preview?.hasCustomDuration && model.startsWith("Veo") && (
                <p className="muted bulk-duration-notice" role="status">
                  Custom clip durations in this JSON require Omni 1.2 Flash (Veo 3.1 uses fixed clip length).
                </p>
              )}
            </section>
          </div>
        </fieldset>

        <div className="bulk-actions">
          <div className="bulk-actions-left">
            {busy && (
              <>
                <button
                  type="button"
                  className="secondary"
                  disabled={cancelling}
                  onClick={() => void cancelBulkVideo()}
                >
                  {cancelling ? "Stopping..." : "Stop"}
                </button>
                {(preview?.episodeCount ?? 0) > 1 && (
                  <label className="bulk-stop-after" htmlFor="bulk-stop-after-select">
                    <span>Stop after</span>
                    <select
                      id="bulk-stop-after-select"
                      aria-label="Stop after episode"
                      value={stopAfterEpisode}
                      disabled={cancelling}
                      onChange={(event) => void handleStopAfterChange(event.target.value)}
                    >
                      <option value="">Run until end</option>
                      {episodeNumbers.map((epNum) => (
                        <option key={epNum} value={String(epNum)}>
                          Stop after Ep {epNum}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {!busy && (
              <button
                ref={unfinishedJobsBtnRef}
                type="button"
                className="secondary"
                onClick={openUnfinishedDialog}
              >
                {unfinishedJobs.length > 0
                  ? `Unfinished jobs (${unfinishedJobs.length})`
                  : "Unfinished jobs"}
              </button>
            )}
            {!busy && resumeJob && !unfinishedJobs.some((item) => item.jobId === resumeJob) && (
              <button
                type="button"
                className="secondary"
                onClick={() => void resumeBulkVideo(resumeJob)}
              >
                Resume saved job
              </button>
            )}
            {(outputFolder || outputDir) && (
              <button
                type="button"
                className="secondary"
                onClick={() => void openFolder()}
              >
                Open folder
              </button>
            )}
          </div>
          <div className="bulk-actions-right">
            {!busy && hintText && <span className="muted">{hintText}</span>}
            <button type="submit" className="primary" disabled={busy || !canStart}>
              {busy ? "Generating..." : "Generate"}
            </button>
          </div>
        </div>
      </form>

      <section className="motion-card bulk-log-panel" aria-label="Bulk Video Log">
        <div className="bulk-log-header">
          <div className="bulk-log-title">
            <h2>Log</h2>
            <span className="bulk-log-summary" role="status">
              {summarizeState(state, activeProfileName)}
            </span>
          </div>
          <div className="bulk-log-tools">
            <button
              type="button"
              className="secondary"
              disabled={logs.length === 0}
              onClick={() => void copyLogs()}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || logs.length === 0}
              onClick={clearBulkLogs}
            >
              Clear
            </button>
          </div>
        </div>
        <div
          ref={logViewportRef}
          className="bulk-log-viewport"
          role="log"
          aria-live="polite"
          onScroll={handleLogScroll}
        >
          {logs.length === 0 ? (
            <p className="bulk-log-empty">
              Select a project JSON and output folder to inspect progress and errors here.
            </p>
          ) : (
            <ul className="bulk-log-list">
              {logs.map((entry) => (
                <li key={entry.id} className={`bulk-log-row level-${entry.level}`}>
                  <time className="bulk-log-time">{entry.time}</time>
                  <span className={`bulk-log-tag level-${entry.level}`}>
                    {entry.level.toUpperCase()}
                  </span>
                  <span className="bulk-log-msg">{entry.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
        </>
      )}

      {activeModal === "target" && preview && (
        <div
          className="overlay dialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeActiveModal()
          }}
        >
          <div
            className="dialog bulk-share-dialog bulk-target-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-target-dialog-title"
          >
            <h2 id="bulk-target-dialog-title">Select Episodes &amp; Clips</h2>
            <p>
              Choose specific episodes or clips to generate. Leave cleared or select all to run the full project.
            </p>
            <div className="bulk-share-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setTargetDraftClips(allClipKeys)}
              >
                Select all
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setTargetDraftClips([])}
              >
                Clear
              </button>
              <span>
                {targetDraftClips.length === 0
                  ? `All ${allClipKeys.length} ${allClipKeys.length === 1 ? "clip" : "clips"} (default)`
                  : `${targetDraftClips.length} / ${allClipKeys.length} clips selected`}
              </span>
            </div>
            <div className="bulk-episode-list" role="group" aria-label="Episodes and clips">
              {normalizedEpisodes.length === 0 ? (
                <p className="bulk-dialog-state">No clips found in this project.</p>
              ) : (
                normalizedEpisodes.map((ep) => {
                  const epClipKeys = ep.clips.map((clip) => `${ep.episode}:${clip.sceneNumber}`)
                  const selectedInEp = epClipKeys.filter((key) => targetDraftSet.has(key)).length
                  const allInEp = epClipKeys.length > 0 && selectedInEp === epClipKeys.length
                  const someInEp = selectedInEp > 0 && !allInEp
                  const isExpanded = expandedEpisodes.includes(ep.episode)
                  const epHeading = isEpisodic
                    ? `Episode ${ep.episode}${ep.title ? `: ${ep.title}` : ""}`
                    : `Project Clips${ep.title ? `: ${ep.title}` : ""}`
                  const epActionLabel = isEpisodic ? `Episode ${ep.episode}` : "project clips"
                  return (
                    <div key={ep.episode} className="bulk-episode-item">
                      <div className="bulk-episode-head">
                        <label className="bulk-episode-check">
                          <input
                            type="checkbox"
                            checked={allInEp}
                            ref={(el) => {
                              if (el) el.indeterminate = someInEp
                            }}
                            onChange={() => toggleEpisodeClips(epClipKeys, allInEp)}
                          />
                          <span className="bulk-episode-title" title={epHeading}>
                            {epHeading}
                          </span>
                        </label>
                        <span className="bulk-episode-badge">
                          {selectedInEp > 0 ? `${selectedInEp}/${ep.videoCount}` : ep.videoCount}{" "}
                          {ep.videoCount === 1 ? "clip" : "clips"}
                        </span>
                        <button
                          type="button"
                          className="bulk-episode-toggle"
                          aria-expanded={isExpanded}
                          aria-label={`${isExpanded ? "Collapse" : "Expand"} ${epActionLabel}`}
                          onClick={() => toggleEpisodeExpanded(ep.episode)}
                        >
                          <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
                        </button>
                      </div>
                      {isExpanded && (
                        <div className="bulk-clip-list">
                          {ep.clips.map((clip) => {
                            const clipKey = `${ep.episode}:${clip.sceneNumber}`
                            const checked = targetDraftSet.has(clipKey)
                            return (
                              <label key={clipKey} className="bulk-clip-row">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSingleClip(clipKey)}
                                />
                                <span className="bulk-clip-label">
                                  Clip {clip.sceneNumber}
                                  {clip.duration ? ` (${clip.duration}s)` : ""}
                                </span>
                                {clip.promptPreview && (
                                  <span className="bulk-clip-prompt" title={clip.promptPreview}>
                                    {clip.promptPreview}
                                  </span>
                                )}
                              </label>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>
            <label className="bulk-share-source bulk-revision-check">
              <input
                type="checkbox"
                checked={targetDraftOverwrite}
                onChange={(event) => setTargetDraftOverwrite(event.target.checked)}
              />
              <span>Overwrite existing files for selected clips (Revision)</span>
            </label>
            <div className="dialog-actions">
              <button type="button" className="secondary" onClick={closeActiveModal}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={applyTargetDialog}>
                Apply
              </button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "exclude" && (
        <div
          className="overlay dialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeActiveModal()
          }}
        >
          <div
            className="dialog bulk-share-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-exclude-dialog-title"
          >
            <h2 id="bulk-exclude-dialog-title">Exclude Flow Profiles</h2>
            <p>
              Checked Google Flow profiles are skipped in Bulk Video start selection and automatic credit failover.
            </p>
            <div className="bulk-share-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setExcludeDraftIds(profiles.map((p) => p.id))}
              >
                Select all
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setExcludeDraftIds([])}
              >
                Clear
              </button>
              <span>
                {excludeDraftIds.length} excluded / {profiles.length} total
              </span>
            </div>
            <div className="bulk-share-source-list" role="group" aria-label="Google Flow profiles">
              {profiles.length === 0 ? (
                <p className="bulk-dialog-state">No Google Flow profiles available.</p>
              ) : (
                profiles.map((profile) => (
                  <label key={profile.id} className="bulk-share-source">
                    <input
                      type="checkbox"
                      checked={excludeDraftIds.includes(profile.id)}
                      onChange={(event) =>
                        setExcludeDraftIds((current) =>
                          event.target.checked
                            ? [...current, profile.id]
                            : current.filter((id) => id !== profile.id)
                        )
                      }
                    />
                    <span>{profile.name}</span>
                  </label>
                ))
              )}
            </div>
            {excludeError && (
              <p className="dialog-error" role="alert">
                {excludeError}
              </p>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="secondary"
                disabled={savingExcluded}
                onClick={closeActiveModal}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={savingExcluded}
                onClick={() => void saveExcludeDialog()}
              >
                {savingExcluded ? "Saving..." : "Save"}
              </button>
            </div>
          </div>
        </div>
      )}

      {activeModal === "unfinished" && (
        <div
          className="overlay dialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeActiveModal()
          }}
        >
          <div
            className="dialog bulk-share-dialog bulk-unfinished-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-unfinished-dialog-title"
          >
            <h2 id="bulk-unfinished-dialog-title">Unfinished Jobs</h2>
            <p>
              Resume an interrupted or failed Bulk Video job from its saved progress, or remove jobs you no longer need.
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
              <p className="bulk-dialog-state" role="status">
                Loading unfinished Bulk Video jobs...
              </p>
            ) : !unfinishedError && unfinishedJobs.length === 0 ? (
              <p className="bulk-dialog-state" role="status">
                No unfinished Bulk Video jobs.
              </p>
            ) : unfinishedJobs.length > 0 ? (
              <div className="bulk-unfinished-table-wrap">
                <table className="bulk-unfinished-table" aria-label="Unfinished Bulk Video jobs">
                  <thead>
                    <tr>
                      <th scope="col">Project</th>
                      <th scope="col">Progress</th>
                      <th scope="col">Status</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unfinishedJobs.map((item) => (
                      <tr key={item.jobId}>
                        <td className="bulk-unfinished-col-project">
                          <strong title={item.projectName}>{item.projectName}</strong>
                          <span className="bulk-unfinished-path" title={item.projectDir}>
                            {item.projectDir}
                          </span>
                        </td>
                        <td className="bulk-unfinished-col-progress">
                          <span className="bulk-unfinished-counts">
                            {item.currentEpisode ? `Ep ${item.currentEpisode} · ` : ""}Videos{" "}
                            {item.videosDone}/{item.videosTotal} · Assets {item.assetsDone}/
                            {item.assetsTotal}
                          </span>
                          <span className="bulk-unfinished-sub">
                            {item.aspectRatio} · {item.model}
                          </span>
                        </td>
                        <td className="bulk-unfinished-col-status">
                          <span
                            className="bulk-unfinished-note"
                            title={item.statusNote || "Saved"}
                          >
                            {item.statusNote || "Saved"}
                          </span>
                        </td>
                        <td className="bulk-unfinished-col-actions">
                          <div className="bulk-unfinished-actions">
                            <button
                              type="button"
                              className="primary"
                              disabled={removingJobId !== null}
                              onClick={() => handleResumeFromDialog(item)}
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
                onClick={closeActiveModal}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
