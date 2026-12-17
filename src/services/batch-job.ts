import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { useSyncExternalStore } from "react"

export type BatchSpreadsheetPreview = {
  path: string
  sheetNames: string[]
  activeSheet: string
  headers: string[]
  rowCount: number
  sampleRows: Record<string, string>[]
}

export type BatchGlobalAsset = {
  id: string
  name: string
  path: string
  attachImage: boolean
  attachVideo: boolean
}

export type BatchOutputType = "video" | "image"

export type BatchDraft = {
  spreadsheet: BatchSpreadsheetPreview | null
  fromRow: number
  toRow: number
  skipExisting: boolean
  globalAssets: BatchGlobalAsset[]
  outputType: BatchOutputType
  imagePromptEnabled: boolean
  imagePrompt: string
  videoPrompt: string
  imageModel: string
  videoModel: string
  aspectRatio: string
  quality: string
  duration: number
  outputDir: string
  filenamePattern: string
  profileId: string
}

export type BatchFailedLine = {
  line: number
  reason: string
}

export type BatchSummary = {
  total: number
  succeeded: number
  skipped: number
  failed: number
  outputDir: string
  failedLines: BatchFailedLine[]
}

export type BatchLogEntry = {
  id: number
  time: string
  level: string
  message: string
}

export type BatchJobState = {
  busy: boolean
  cancelling: boolean
  phase: string
  done: number
  total: number
  succeeded: number
  skipped: number
  failed: number
  activeProfile: string
  logs: BatchLogEntry[]
  summary: BatchSummary | null
  error: string
}

type BatchProgressPayload = {
  level?: string
  message: string
  phase?: string
  done?: number
  total?: number
  succeeded?: number
  skipped?: number
  failed?: number
  activeProfile?: string
  summary?: BatchSummary | null
}

const BATCH_DRAFT_STORAGE_KEY = "flowpilot.batch.draft.v1"

const defaultDraft = (): BatchDraft => ({
  spreadsheet: null,
  fromRow: 1,
  toRow: 10,
  skipExisting: true,
  globalAssets: [],
  outputType: "video",
  imagePromptEnabled: false,
  imagePrompt: "",
  videoPrompt: "",
  imageModel: "Nano Banana 3",
  videoModel: "Veo 3.1 - Lite",
  aspectRatio: "9:16",
  quality: "720p",
  duration: 6,
  outputDir: "",
  filenamePattern: "",
  profileId: "",
})

function readStoredBatchDraft(): BatchDraft {
  const base = defaultDraft()
  try {
    const raw = localStorage.getItem(BATCH_DRAFT_STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<BatchDraft>
    return {
      ...base,
      fromRow: typeof parsed.fromRow === "number" && parsed.fromRow >= 1 ? parsed.fromRow : 1,
      toRow: typeof parsed.toRow === "number" && parsed.toRow >= 1 ? parsed.toRow : 10,
      skipExisting: typeof parsed.skipExisting === "boolean" ? parsed.skipExisting : true,
      globalAssets: Array.isArray(parsed.globalAssets) ? parsed.globalAssets : [],
      outputType: parsed.outputType === "image" ? "image" : "video",
      imagePromptEnabled: Boolean(parsed.imagePromptEnabled),
      imagePrompt: typeof parsed.imagePrompt === "string" ? parsed.imagePrompt : "",
      videoPrompt: typeof parsed.videoPrompt === "string" ? parsed.videoPrompt : "",
      imageModel:
        parsed.imageModel === "Nano Banana 2.1" || parsed.imageModel === "Nano Banana 2 Lite"
          ? parsed.imageModel
          : "Nano Banana 3",
      videoModel: parsed.videoModel === "Omni 1.2 Flash" ? "Omni 1.2 Flash" : "Veo 3.1 - Lite",
      aspectRatio:
        typeof parsed.aspectRatio === "string" && parsed.aspectRatio ? parsed.aspectRatio : "9:16",
      quality:
        parsed.quality === "360p" || parsed.quality === "1080p" ? parsed.quality : "720p",
      duration:
        typeof parsed.duration === "number" && parsed.duration >= 3 && parsed.duration <= 10
          ? Math.round(parsed.duration)
          : 6,
      outputDir: typeof parsed.outputDir === "string" ? parsed.outputDir : "",
      filenamePattern: typeof parsed.filenamePattern === "string" ? parsed.filenamePattern : "",
      profileId: typeof parsed.profileId === "string" ? parsed.profileId : "",
    }
  } catch {
    return base
  }
}

function saveBatchDraft(next: BatchDraft) {
  try {
    const { spreadsheet: _ignore, ...persistable } = next
    localStorage.setItem(BATCH_DRAFT_STORAGE_KEY, JSON.stringify(persistable))
  } catch {
    // ignore storage quota errors
  }
}

let draft: BatchDraft = readStoredBatchDraft()
let job: BatchJobState = {
  busy: false,
  cancelling: false,
  phase: "idle",
  done: 0,
  total: 0,
  succeeded: 0,
  skipped: 0,
  failed: 0,
  activeProfile: "",
  logs: [],
  summary: null,
  error: "",
}

const draftListeners = new Set<() => void>()
const jobListeners = new Set<() => void>()
let nextLogId = 1
let unlistenProgress: UnlistenFn | null = null

function emitDraft() {
  draftListeners.forEach((fn) => fn())
}

function emitJob() {
  jobListeners.forEach((fn) => fn())
}

function nowTime() {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
}

export function updateBatchDraft(patch: Partial<BatchDraft>) {
  draft = { ...draft, ...patch }
  saveBatchDraft(draft)
  emitDraft()
}

export function useBatchDraft(): BatchDraft {
  return useSyncExternalStore(
    (cb) => {
      draftListeners.add(cb)
      return () => draftListeners.delete(cb)
    },
    () => draft
  )
}

export function useBatchJob(): BatchJobState {
  return useSyncExternalStore(
    (cb) => {
      jobListeners.add(cb)
      return () => jobListeners.delete(cb)
    },
    () => job
  )
}

async function ensureProgressListener() {
  if (unlistenProgress) return
  unlistenProgress = await listen<BatchProgressPayload>("batch-progress", (event) => {
    const p = event.payload
    const nextLogs = p.message
      ? [
          ...job.logs.slice(-499),
          {
            id: nextLogId++,
            time: nowTime(),
            level: p.level || "info",
            message: p.message,
          },
        ]
      : job.logs
    job = {
      ...job,
      phase: p.phase ?? job.phase,
      done: typeof p.done === "number" ? p.done : job.done,
      total: typeof p.total === "number" ? p.total : job.total,
      succeeded: typeof p.succeeded === "number" ? p.succeeded : job.succeeded,
      skipped: typeof p.skipped === "number" ? p.skipped : job.skipped,
      failed: typeof p.failed === "number" ? p.failed : job.failed,
      activeProfile: p.activeProfile ?? job.activeProfile,
      logs: nextLogs,
      summary: p.summary !== undefined ? p.summary : job.summary,
    }
    emitJob()
  })
}

export async function startBatchJob(activeDraft: BatchDraft, startProfileId: string) {
  if (job.busy) return
  await ensureProgressListener()
  job = {
    busy: true,
    cancelling: false,
    phase: "setup",
    done: 0,
    total: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0,
    activeProfile: "",
    logs: [],
    summary: null,
    error: "",
  }
  emitJob()

  try {
    const summary = await invoke<BatchSummary>("run_batch_job", {
      input: {
        spreadsheetPath: activeDraft.spreadsheet?.path ?? null,
        sheetName: activeDraft.spreadsheet?.activeSheet ?? null,
        fromRow: activeDraft.spreadsheet ? activeDraft.fromRow : null,
        toRow: activeDraft.spreadsheet ? activeDraft.toRow : null,
        skipExisting: activeDraft.skipExisting,
        globalAssets: activeDraft.globalAssets.map((a) => ({
          name: a.name.trim(),
          path: a.path,
          attachImage: a.attachImage,
          attachVideo: a.attachVideo,
        })),
        outputType: activeDraft.outputType,
        imagePromptEnabled: activeDraft.imagePromptEnabled,
        imagePrompt: activeDraft.imagePrompt,
        videoPrompt: activeDraft.videoPrompt,
        imageModel: activeDraft.imageModel,
        videoModel: activeDraft.videoModel,
        aspectRatio: activeDraft.aspectRatio,
        quality: activeDraft.quality,
        duration: activeDraft.videoModel === "Omni 1.2 Flash" ? activeDraft.duration : null,
        outputDir: activeDraft.outputDir,
        filenamePattern: activeDraft.filenamePattern,
        startProfileId,
      },
    })
    job = {
      ...job,
      busy: false,
      cancelling: false,
      phase: "done",
      summary,
      error: "",
    }
    emitJob()
  } catch (err) {
    const message = typeof err === "string" ? err : err instanceof Error ? err.message : String(err)
    job = {
      ...job,
      busy: false,
      cancelling: false,
      phase: "error",
      error: message,
      logs: [
        ...job.logs,
        { id: nextLogId++, time: nowTime(), level: "error", message },
      ],
    }
    emitJob()
  }
}

export async function cancelBatchJob() {
  if (!job.busy || job.cancelling) return
  job = { ...job, cancelling: true }
  emitJob()
  try {
    await invoke<boolean>("cancel_batch_job")
  } catch {
    // ignore
  }
}
