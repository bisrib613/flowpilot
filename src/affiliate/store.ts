// Open projects and their runs, outside React: a run (reading links, scripts, Flow, render, posting) keeps going when
// the user switches menu or project, and the page shows it again when it comes back. Only Stop ends a run.
import { invoke } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"
import { deleteItemFiles, loadProject, modernProject, saveProject, type Project } from "./projects"

type Listener = () => void
const projects = new Map<string, Project>()
const timers = new Map<string, number>()
const listeners = new Map<string, Set<Listener>>()
const notify = (id: string) => listeners.get(id)?.forEach((fn) => fn())
const anyListeners = new Set<Listener>()
const notifyAll = () => anyListeners.forEach((fn) => fn())

export async function openProject(id: string): Promise<Project> {
  const have = projects.get(id)
  if (have) return have
  // an old project moves its log into the project folder now; when that fails it still opens
  const read = await loadProject(id)
  const p = await modernProject(read).catch(() => read)
  if (!projects.has(id)) projects.set(id, p)
  return projects.get(id)!
}

export const getProject = (id: string): Project | undefined => projects.get(id)

/** Changes the open project; saved 600 ms after the last change (fewer SSD writes). */
export function patchProject(id: string, patch: Partial<Project>): void {
  const cur = projects.get(id)
  if (!cur) return
  projects.set(id, { ...cur, ...patch })
  notify(id)
  const t = timers.get(id)
  if (t !== undefined) window.clearTimeout(t)
  timers.set(id, window.setTimeout(() => { timers.delete(id); void saveProject(projects.get(id)!).catch(() => undefined) }, 600))
}

export async function saveNow(id: string): Promise<void> {
  const t = timers.get(id)
  if (t !== undefined) { window.clearTimeout(t); timers.delete(id) }
  const p = projects.get(id)
  if (p) await saveProject(p)
}

/** Takes videos or posts out of the open project; with `gone` their files are deleted once the project is saved. */
export async function removeItems(id: string, patch: Partial<Project>, gone?: { folders?: string[]; files?: string[] }): Promise<void> {
  const folders = gone?.folders || []
  // the folder names stay known to the project: a new product never takes one, and only known ones may be deleted
  patchProject(id, { ...patch, usedFolders: Array.from(new Set([...(projects.get(id)?.usedFolders || []), ...folders])) })
  if (!gone) return
  await saveNow(id)
  await deleteItemFiles(id, folders, gone.files)
}

/** A project closed from the list (deleted or renamed elsewhere) is read again next time. */
export function forgetProject(id: string): void {
  if (!runs.get(id)?.busy) projects.delete(id)
}

export function useProject(id: string): { project: Project | null; error: string } {
  const [project, setProject] = useState<Project | null>(() => projects.get(id) || null)
  const [error, setError] = useState("")
  useEffect(() => {
    let on = true
    const fn = () => { if (on) setProject(projects.get(id) || null) }
    const set = listeners.get(id) || new Set<Listener>()
    set.add(fn)
    listeners.set(id, set)
    openProject(id).then(fn).catch((e) => on && setError(`The project could not be opened: ${String(e)}`))
    return () => { on = false; set.delete(fn) }
  }, [id])
  return { project, error }
}

// ---- runs ------------------------------------------------------------------------------------------------------------

export type Run = { busy: boolean; step: string; log: { time: string; text: string }[]; stopping: boolean }
const runs = new Map<string, Run>()
const stops = new Map<string, boolean>()
const emptyRun: Run = { busy: false, step: "", log: [], stopping: false }

const setRun = (id: string, patch: Partial<Run>) => { runs.set(id, { ...(runs.get(id) || emptyRun), ...patch }); notify(id); notifyAll() }

export type RunCtx = {
  id: string
  get: () => Project
  set: (patch: Partial<Project>) => void
  save: () => Promise<void>
  log: (line: string) => void
  step: (line: string) => void
  stopped: () => boolean
}

/** The project that is running now, if any: one run at a time, they share the Flowpilot profiles. */
export const runningProject = (): string | null => { for (const [id, r] of Array.from(runs.entries())) if (r.busy) return id; return null }

export async function startRun(id: string, work: (ctx: RunCtx) => Promise<void>): Promise<void> {
  if (runningProject()) return
  await openProject(id)
  stops.set(id, false)
  setRun(id, { busy: true, step: "", stopping: false })
  const time = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
  const ctx: RunCtx = {
    id,
    get: () => projects.get(id)!,
    set: (patch) => patchProject(id, patch),
    save: () => saveNow(id),
    log: (text) => {
      // the same line goes to the main Log, where it stays readable from every page
      const level = /\b(failed|stopped|could not|did not run)\b/i.test(text) ? "error" : /waiting|limit|skipped|not made|paused/i.test(text) ? "warn" : "info"
      void invoke("affiliate_log", { level, message: `${projects.get(id)?.name || "Project"}: ${text}` }).catch(() => undefined)
      const r = runs.get(id) || emptyRun; setRun(id, { log: [...r.log.slice(-299), { time: time(), text }], step: text })
    },
    step: (text) => setRun(id, { step: text }),
    stopped: () => !!stops.get(id),
  }
  try {
    await work(ctx)
  } catch (e) {
    const msg = String((e as Error).message || e)
    ctx.log(/dihentikan/i.test(msg) ? "Paused. Click Generate to go on from what is already made." : `Stopped: ${msg}`)
  } finally {
    await saveNow(id).catch(() => undefined)
    setRun(id, { busy: false, step: "", stopping: false })
  }
}

export function stopRun(id: string): void {
  stops.set(id, true)
  setRun(id, { stopping: true })
}

export function clearLog(id: string): void { setRun(id, { log: [] }) }

export function useRun(id: string): Run & { other: string | null } {
  const [, tick] = useState(0)
  useEffect(() => {
    const fn = () => tick((n) => n + 1)
    const set = listeners.get(id) || new Set<Listener>()
    set.add(fn)
    listeners.set(id, set)
    anyListeners.add(fn)
    return () => { set.delete(fn); anyListeners.delete(fn) }
  }, [id])
  const other = runningProject()
  return { ...(runs.get(id) || emptyRun), other: other && other !== id ? other : null }
}
