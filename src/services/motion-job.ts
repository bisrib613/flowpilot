import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useSyncExternalStore } from 'react'

export type MotionPromptMode = 'append' | 'override'
export type MotionQuality = '360p' | '720p' | '1080p'

export type MotionJobInput = {
  profileId: string
  profileOrder: string[]
  prompt: string
  promptMode?: MotionPromptMode
  aspectRatio: string
  quality?: MotionQuality
  model: string
  preserveAudio: boolean
  smartCompress?: boolean
  characterImage: string
  motionVideo: string
  outputDir?: string
}

export type UnfinishedMotionJob = {
  jobId: string
  motionVideoName: string
  characterImageName: string
  outputDir: string
  workDir: string
  clipsDone: number
  clipsTotal: number
  model: string
  aspectRatio: string
  updatedAtMs: number
  statusNote: string
}

export type MotionDraft = {
  characterImage: string
  motionVideo: string
  prompt: string
  promptMode: MotionPromptMode
  profileId: string
  aspectRatio: string
  quality: MotionQuality
  model: string
  preserveAudio: boolean
  smartCompress: boolean
  outputDir: string
  savedJobId: string
}

const MOTION_PREFS_STORAGE_KEY = 'flowpilot-motion-prefs'

function readStoredMotionDraft(): MotionDraft {
  const defaults: MotionDraft = {
    characterImage: '',
    motionVideo: '',
    prompt: '',
    promptMode: 'append',
    profileId: '',
    aspectRatio: '9:16',
    quality: '720p',
    model: 'Omni 1.2 Flash',
    preserveAudio: true,
    smartCompress: false,
    outputDir: '',
    savedJobId: '',
  }
  try {
    const raw = localStorage.getItem(MOTION_PREFS_STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as Partial<MotionDraft>) : {}
    return {
      ...defaults,
      promptMode: parsed.promptMode === 'override' ? 'override' : 'append',
      profileId: typeof parsed.profileId === 'string' ? parsed.profileId : '',
      aspectRatio: parsed.aspectRatio === '16:9' ? '16:9' : '9:16',
      quality: parsed.quality === '360p' || parsed.quality === '1080p' ? parsed.quality : '720p',
      model: 'Omni 1.2 Flash',
      preserveAudio: typeof parsed.preserveAudio === 'boolean' ? parsed.preserveAudio : true,
      smartCompress: typeof parsed.smartCompress === 'boolean' ? parsed.smartCompress : false,
      outputDir: typeof parsed.outputDir === 'string' ? parsed.outputDir : '',
    }
  } catch {
    return defaults
  }
}

function writeStoredMotionPrefs(next: MotionDraft) {
  try {
    localStorage.setItem(
      MOTION_PREFS_STORAGE_KEY,
      JSON.stringify({
        promptMode: next.promptMode,
        profileId: next.profileId,
        aspectRatio: next.aspectRatio,
        quality: next.quality,
        model: next.model,
        preserveAudio: next.preserveAudio,
        smartCompress: next.smartCompress,
        outputDir: next.outputDir,
      })
    )
  } catch {}
}

let draft: MotionDraft = readStoredMotionDraft()
const draftListeners = new Set<() => void>()

export const useMotionDraft = () =>
  useSyncExternalStore(
    listener => {
      draftListeners.add(listener)
      return () => {
        draftListeners.delete(listener)
      }
    },
    () => draft
  )

export function updateMotionDraft(patch: Partial<MotionDraft>) {
  draft = { ...draft, ...patch }
  writeStoredMotionPrefs(draft)
  draftListeners.forEach(listener => listener())
}

type Job = {
  busy: boolean
  cancelling: boolean
  status: string
  logs: string[]
  resumeJob: string | null
  outputPath: string | null
}

let job: Job = {
  busy: false,
  cancelling: false,
  status: '',
  logs: [],
  resumeJob: null,
  outputPath: null,
}

const listeners = new Set<() => void>()
const set = (next: Job) => {
  job = next
  listeners.forEach(listener => listener())
}

if (typeof listen === 'function') {
  try {
    void listen<string>('motion-progress', event => {
      if (job.busy && !job.cancelling && event.payload) {
        const nextLogs =
          job.logs[job.logs.length - 1] === event.payload
            ? job.logs
            : [...job.logs.slice(-49), event.payload]
        set({ ...job, status: event.payload, logs: nextLogs })
      }
    }).catch(() => {})
  } catch {}
}

export const useMotionJob = () =>
  useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => job
  )

export async function generateMotion(input: MotionJobInput) {
  if (job.busy) return
  const initial = 'Preparing references and generating video...'
  set({
    busy: true,
    cancelling: false,
    status: initial,
    logs: [initial],
    resumeJob: null,
    outputPath: null,
  })
  try {
    const path = await invoke<string>('generate_motion', { input })
    const done = `Saved to ${path}`
    set({
      busy: false,
      cancelling: false,
      status: done,
      logs: [...job.logs, done],
      resumeJob: null,
      outputPath: path,
    })
  } catch (error) {
    const status = String(error)
    const resumeJob = status.match(/Resume job: ([a-f0-9-]{36})/)?.[1] || null
    set({
      busy: false,
      cancelling: false,
      status,
      logs: [...job.logs, status],
      resumeJob,
      outputPath: null,
    })
  }
}

export async function resumeMotion(id: string) {
  if (job.busy) return
  const initial = 'Resuming completed segments...'
  set({
    busy: true,
    cancelling: false,
    status: initial,
    logs: [initial],
    resumeJob: id,
    outputPath: null,
  })
  try {
    const path = await invoke<string>('resume_motion', { jobId: id })
    const done = `Saved to ${path}`
    set({
      busy: false,
      cancelling: false,
      status: done,
      logs: [...job.logs, done],
      resumeJob: null,
      outputPath: path,
    })
  } catch (error) {
    const status = String(error)
    set({
      busy: false,
      cancelling: false,
      status,
      logs: [...job.logs, status],
      resumeJob: id,
      outputPath: null,
    })
  }
}

export async function cancelMotion() {
  set({ ...job, cancelling: true, status: 'Stopping at a safe boundary...' })
  try {
    await invoke('cancel_motion')
  } catch (error) {
    set({ ...job, cancelling: false, status: String(error) })
  }
}

export async function chooseMotionOutputFolder(): Promise<string | null> {
  return invoke<string | null>('choose_motion_output_folder')
}

export async function loadMotionOutputDir(): Promise<string | null> {
  return invoke<string | null>('get_motion_output_dir')
}

export async function saveMotionOutputDir(outputDir: string | null): Promise<string | null> {
  return invoke<string | null>('save_motion_output_dir', { outputDir })
}

export async function listUnfinishedMotionJobs(): Promise<UnfinishedMotionJob[]> {
  return invoke<UnfinishedMotionJob[]>('list_unfinished_motion_jobs')
}

export async function deleteUnfinishedMotionJob(jobId: string): Promise<boolean> {
  return invoke<boolean>('delete_unfinished_motion_job', { jobId })
}

export async function openMotionFolder(path: string): Promise<void> {
  await invoke('open_folder_path', { path })
}
