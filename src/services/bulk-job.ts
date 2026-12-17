import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useSyncExternalStore } from "react"

export type BulkLogLevel = "info" | "ok" | "warn" | "error"

export type BulkLogEntry = {
  id: number
  time: string
  level: BulkLogLevel
  message: string
}

export type BulkClipSummary = {
  sceneNumber: number
  duration?: number | null
  promptPreview: string
}

export type BulkEpisodeSummary = {
  episode: number
  title?: string | null
  videoCount: number
  clips: BulkClipSummary[]
}

export type BulkProjectPreview = {
  jsonPath: string
  fileName: string
  projectName: string
  assetCount: number
  videoCount: number
  assetNames: string[]
  episodeCount?: number
  episodes?: BulkEpisodeSummary[]
  hasCustomDuration?: boolean
}

export type BulkJobInput = {
  jsonPath: string
  outputDir: string
  profileId: string
  profileOrder: string[]
  model: string
  aspectRatio: string
  quality: string
  outputMode: string
  startEpisode?: number | null
  endEpisode?: number | null
  selectedClips?: string[]
  forceRegenerate?: boolean
  excludedProfileIds?: string[]
}

export type UnfinishedBulkJob = {
  jobId: string
  projectName: string
  projectDir: string
  jsonPath: string
  model: string
  aspectRatio: string
  quality: string
  assetsDone: number
  assetsTotal: number
  videosDone: number
  videosTotal: number
  currentEpisode?: number | null
  statusNote: string
  updatedAtMs: number
}

export type BulkProgressPayload = {
  level?: string
  message: string
  phase?: string
  assetsDone?: number
  assetsTotal?: number
  videosDone?: number
  videosTotal?: number
  activeProfile?: string
}

export type BulkJobState = {
  busy: boolean
  cancelling: boolean
  phase: "idle" | "setup" | "assets" | "videos" | "merge" | "done" | "error"
  assetsDone: number
  assetsTotal: number
  videosDone: number
  videosTotal: number
  activeProfile: string
  logs: BulkLogEntry[]
  resumeJob: string | null
  outputFolder: string | null
}

export type BulkDraft = {
  preview: BulkProjectPreview | null
  outputDir: string
  profileId: string
  model: string
  aspectRatio: string
  quality: string
  outputMode: string
  savedJobId: string
  selectedClips: string[]
  forceRegenerate: boolean
}

const BULK_PREFS_STORAGE_KEY = "flowpilot-bulk-prefs"
const LEGACY_OUTPUT_DIR_KEY = "flowpilot-bulk-output-dir"
const RESERVED_WINDOWS_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
])

function readStoredBulkDraft(): BulkDraft {
  const defaults: BulkDraft = {
    preview: null,
    outputDir: "",
    profileId: "",
    model: "Veo 3.1 - Lite",
    aspectRatio: "16:9",
    quality: "720p",
    outputMode: "merge",
    savedJobId: "",
    selectedClips: [],
    forceRegenerate: false,
  }
  try {
    const legacyDir = localStorage.getItem(LEGACY_OUTPUT_DIR_KEY) || ""
    const raw = localStorage.getItem(BULK_PREFS_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<BulkDraft>) : {}
    return {
      ...defaults,
      outputDir: typeof parsed.outputDir === "string" ? parsed.outputDir : legacyDir,
      profileId: typeof parsed.profileId === "string" ? parsed.profileId : "",
      model:
        parsed.model === "Omni 1.2 Flash" || parsed.model === "Omni 1.1 Flash"
          ? "Omni 1.2 Flash"
          : defaults.model,
      aspectRatio: parsed.aspectRatio === "9:16" ? "9:16" : "16:9",
      quality:
        parsed.quality === "360p" || parsed.quality === "1080p" ? parsed.quality : "720p",
      outputMode: parsed.outputMode === "separate" ? "separate" : "merge",
    }
  } catch {
    return defaults
  }
}

function writeStoredBulkPrefs(next: BulkDraft) {
  try {
    if (next.outputDir) localStorage.setItem(LEGACY_OUTPUT_DIR_KEY, next.outputDir)
    else localStorage.removeItem(LEGACY_OUTPUT_DIR_KEY)
    localStorage.setItem(
      BULK_PREFS_STORAGE_KEY,
      JSON.stringify({
        outputDir: next.outputDir,
        profileId: next.profileId,
        model: next.model,
        aspectRatio: next.aspectRatio,
        quality: next.quality,
        outputMode: next.outputMode,
      })
    )
  } catch {}
}

let draft: BulkDraft = readStoredBulkDraft()
const draftListeners = new Set<() => void>()

export const useBulkDraft = () =>
  useSyncExternalStore(
    (listener) => {
      draftListeners.add(listener)
      return () => {
        draftListeners.delete(listener)
      }
    },
    () => draft
  )

export function updateBulkDraft(patch: Partial<BulkDraft>) {
  draft = { ...draft, ...patch }
  writeStoredBulkPrefs(draft)
  draftListeners.forEach((listener) => listener())
}

const MAX_LOG_ENTRIES = 500
let nextLogId = 1

let job: BulkJobState = {
  busy: false,
  cancelling: false,
  phase: "idle",
  assetsDone: 0,
  assetsTotal: 0,
  videosDone: 0,
  videosTotal: 0,
  activeProfile: "",
  logs: [],
  resumeJob: null,
  outputFolder: null,
}

const listeners = new Set<() => void>()
const set = (next: BulkJobState) => {
  job = next
  listeners.forEach((listener) => listener())
}

function formatTime(): string {
  const now = new Date()
  const hh = String(now.getHours()).padStart(2, "0")
  const mm = String(now.getMinutes()).padStart(2, "0")
  const ss = String(now.getSeconds()).padStart(2, "0")
  return `${hh}:${mm}:${ss}`
}

function normalizeLevel(raw?: string): BulkLogLevel {
  if (raw === "ok" || raw === "warn" || raw === "error") return raw
  return "info"
}

function normalizePhase(raw?: string): BulkJobState["phase"] {
  if (
    raw === "setup" ||
    raw === "assets" ||
    raw === "videos" ||
    raw === "merge" ||
    raw === "done" ||
    raw === "error"
  ) {
    return raw
  }
  return job.phase
}

function pushLog(entries: BulkLogEntry[], level: BulkLogLevel, message: string): BulkLogEntry[] {
  const trimmed = message.trim()
  if (!trimmed) return entries
  const last = entries[entries.length - 1]
  if (last && last.message === trimmed && last.level === level) return entries
  const next = [...entries, { id: nextLogId++, time: formatTime(), level, message: trimmed }]
  return next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next
}

export function sanitizeWindowsFolderName(raw: string): string {
  const collapsed = raw
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
  let clean = Array.from(collapsed).slice(0, 120).join("").replace(/^[.\s]+|[.\s]+$/g, "")
  if (!clean) return "Bulk Video"
  const stemUpper = clean.split(".")[0]?.toUpperCase() || ""
  if (RESERVED_WINDOWS_NAMES.has(stemUpper)) {
    clean = `${clean}_project`
  }
  return clean
}

export function resolveBulkProjectFolder(outputDir: string, projectName?: string | null): string {
  const base = outputDir.trim()
  if (!base) return ""
  const rawName = (projectName ?? "").trim()
  if (!rawName) return base
  const folderName = sanitizeWindowsFolderName(rawName)
  const sep = base.includes("/") && !base.includes("\\") ? "/" : "\\"
  const normalizedBase = /^[a-zA-Z]:[\\/]$/.test(base)
    ? base.slice(0, 2)
    : base.replace(/[\\/]+$/, "")
  return `${normalizedBase}${sep}${folderName}`
}

export function parentFolderOfResult(resultPath: string): string {
  if (!resultPath) return ""
  if (!/\.mp4$/i.test(resultPath)) return resultPath
  const sep = Math.max(resultPath.lastIndexOf("\\"), resultPath.lastIndexOf("/"))
  return sep > 0 ? resultPath.slice(0, sep) : resultPath
}

export function normalizePreviewEpisodes(preview: BulkProjectPreview | null): BulkEpisodeSummary[] {
  if (!preview) return []
  if (preview.episodes && preview.episodes.length > 0) return preview.episodes
  if (preview.videoCount <= 0) return []
  return [
    {
      episode: 1,
      title: null,
      videoCount: preview.videoCount,
      clips: Array.from({ length: preview.videoCount }, (_, idx) => ({
        sceneNumber: idx + 1,
        duration: null,
        promptPreview: "",
      })),
    },
  ]
}

export function summarizeTargetSelection(
  preview: BulkProjectPreview | null,
  selectedClips: string[],
  forceRegenerate: boolean
): string {
  if (!preview) return ""
  const isEpisodic = (preview.episodeCount ?? 0) > 0
  const episodes = normalizePreviewEpisodes(preview)
  const suffix = forceRegenerate ? " - Overwrite" : ""

  const allClipKeys: string[] = []
  for (const ep of episodes) {
    for (const clip of ep.clips) {
      allClipKeys.push(`${ep.episode}:${clip.sceneNumber}`)
    }
  }
  const validSet = new Set(allClipKeys)
  const activeClips = selectedClips.filter((key) => validSet.has(key))

  if (activeClips.length === 0 || (allClipKeys.length > 0 && activeClips.length === allClipKeys.length)) {
    if (isEpisodic) {
      const epCount = preview.episodeCount ?? episodes.length
      return `All (${epCount} ${epCount === 1 ? "episode" : "episodes"}, ${preview.videoCount} ${
        preview.videoCount === 1 ? "clip" : "clips"
      })${suffix}`
    }
    return `All (${preview.videoCount} ${preview.videoCount === 1 ? "clip" : "clips"})${suffix}`
  }

  const byEpisode = new Map<number, number[]>()
  for (const key of activeClips) {
    const [epRaw, sceneRaw] = key.split(":")
    const epNum = Number(epRaw)
    const sceneNum = Number(sceneRaw)
    if (!Number.isFinite(epNum) || !Number.isFinite(sceneNum)) continue
    const list = byEpisode.get(epNum) || []
    list.push(sceneNum)
    byEpisode.set(epNum, list)
  }

  if (!isEpisodic) {
    const scenes = byEpisode.get(1) || []
    if (scenes.length === 1) return `Clip ${scenes[0]}${suffix}`
    if (scenes.length <= 3 && scenes.length > 1) return `Clips ${scenes.join(", ")}${suffix}`
    return `${activeClips.length} ${activeClips.length === 1 ? "clip" : "clips"}${suffix}`
  }

  const epNums = Array.from(byEpisode.keys()).sort((a, b) => a - b)
  if (epNums.length === 1) {
    const epNum = epNums[0]
    const scenes = (byEpisode.get(epNum) || []).sort((a, b) => a - b)
    const epSummary = episodes.find((ep) => ep.episode === epNum)
    if (scenes.length === 1) {
      return `Ep ${epNum} (Clip ${scenes[0]})${suffix}`
    }
    if (epSummary && scenes.length === epSummary.clips.length) {
      return `Ep ${epNum} (${scenes.length} clips)${suffix}`
    }
    if (scenes.length <= 3) {
      return `Ep ${epNum} (Clips ${scenes.join(", ")})${suffix}`
    }
    return `Ep ${epNum} (${scenes.length} clips)${suffix}`
  }

  return `${epNums.length} episodes (${activeClips.length} ${
    activeClips.length === 1 ? "clip" : "clips"
  })${suffix}`
}

if (typeof listen === "function") {
  try {
    void listen<BulkProgressPayload>("bulk-progress", (event) => {
      const payload = event.payload
      if (!payload || !payload.message) return
      const level = normalizeLevel(payload.level)
      const nextLogs = pushLog(job.logs, level, payload.message)
      set({
        ...job,
        phase: job.cancelling ? job.phase : normalizePhase(payload.phase),
        assetsDone: typeof payload.assetsDone === "number" ? payload.assetsDone : job.assetsDone,
        assetsTotal: typeof payload.assetsTotal === "number" ? payload.assetsTotal : job.assetsTotal,
        videosDone: typeof payload.videosDone === "number" ? payload.videosDone : job.videosDone,
        videosTotal: typeof payload.videosTotal === "number" ? payload.videosTotal : job.videosTotal,
        activeProfile: payload.activeProfile ?? job.activeProfile,
        logs: nextLogs,
      })
    }).catch(() => {})
  } catch {}
}

export const useBulkJob = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => job
  )

export function appendBulkLog(level: BulkLogLevel, message: string) {
  set({
    ...job,
    phase: level === "error" && !job.busy ? "error" : job.phase,
    logs: pushLog(job.logs, level, message),
  })
}

export function clearBulkLogs() {
  if (job.busy) return
  set({
    ...job,
    phase: "idle",
    assetsDone: 0,
    assetsTotal: 0,
    videosDone: 0,
    videosTotal: 0,
    activeProfile: "",
    logs: [],
  })
}

export async function startBulkVideo(input: BulkJobInput, projectName?: string) {
  if (job.busy) return
  const initialFolder = resolveBulkProjectFolder(input.outputDir, projectName) || null
  set({
    ...job,
    busy: true,
    cancelling: false,
    phase: "setup",
    assetsDone: 0,
    assetsTotal: 0,
    videosDone: 0,
    videosTotal: 0,
    activeProfile: input.profileId,
    resumeJob: null,
    outputFolder: initialFolder,
    logs: pushLog(job.logs, "info", "Validating Bulk Video job configuration..."),
  })
  try {
    const result = await invoke<string>("generate_bulk_video", { input })
    const folder = parentFolderOfResult(result) || initialFolder
    set({
      ...job,
      busy: false,
      cancelling: false,
      phase: "done",
      resumeJob: null,
      outputFolder: folder,
      logs: pushLog(job.logs, "ok", `Finished: ${result}`),
    })
  } catch (error) {
    const message = String(error)
    const resumeJob = message.match(/Resume job: ([a-f0-9-]{36})/i)?.[1] || null
    set({
      ...job,
      busy: false,
      cancelling: false,
      phase: "error",
      resumeJob,
      logs: pushLog(job.logs, "error", message),
    })
  }
}

export async function resumeBulkVideo(id: string, projectDir?: string) {
  if (job.busy) return
  const initialFolder = projectDir?.trim() || job.outputFolder
  set({
    ...job,
    busy: true,
    cancelling: false,
    phase: "setup",
    resumeJob: id,
    outputFolder: initialFolder,
    logs: pushLog(job.logs, "info", `Resuming saved Bulk Video job ${id}...`),
  })
  try {
    const result = await invoke<string>("resume_bulk_video", { jobId: id })
    const folder = parentFolderOfResult(result) || initialFolder
    set({
      ...job,
      busy: false,
      cancelling: false,
      phase: "done",
      resumeJob: null,
      outputFolder: folder,
      logs: pushLog(job.logs, "ok", `Finished: ${result}`),
    })
  } catch (error) {
    const message = String(error)
    set({
      ...job,
      busy: false,
      cancelling: false,
      phase: "error",
      resumeJob: id,
      logs: pushLog(job.logs, "error", message),
    })
  }
}

export async function cancelBulkVideo() {
  if (!job.busy || job.cancelling) return
  set({
    ...job,
    cancelling: true,
    logs: pushLog(job.logs, "warn", "Stopping after current step..."),
  })
  try {
    await invoke("cancel_bulk_video")
  } catch (error) {
    set({
      ...job,
      cancelling: false,
      logs: pushLog(job.logs, "error", String(error)),
    })
  }
}

export async function loadExcludedBulkProfiles(): Promise<string[]> {
  return invoke<string[]>("get_bulk_excluded_profiles")
}

export async function saveExcludedBulkProfiles(profileIds: string[]): Promise<string[]> {
  return invoke<string[]>("save_bulk_excluded_profiles", { profileIds })
}

export async function loadBulkOutputDir(): Promise<string | null> {
  return invoke<string | null>("get_bulk_output_dir")
}

export async function saveBulkOutputDir(outputDir: string | null): Promise<string | null> {
  return invoke<string | null>("save_bulk_output_dir", { outputDir })
}

export async function setBulkStopAfterEpisode(episode: number | null): Promise<number | null> {
  return invoke<number | null>("set_bulk_stop_after_episode", { episode })
}

export async function listUnfinishedBulkJobs(): Promise<UnfinishedBulkJob[]> {
  return invoke<UnfinishedBulkJob[]>("list_unfinished_bulk_jobs")
}

export async function deleteUnfinishedBulkJob(jobId: string): Promise<boolean> {
  return invoke<boolean>("delete_unfinished_bulk_job", { jobId })
}
