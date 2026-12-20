// Scheduled Threads posts (Affiauto postaff-send.js runDueThreads): the Threads API has no scheduling, so Flowpilot
// sends them itself at their time, while it is running. The queue lives in localStorage (a few small rows, read once a
// minute: no project file is opened until a post is due). Each row is removed before it is sent: never sent twice.
import { invoke } from "@tauri-apps/api/core"
import { threadsText } from "./knowledge/post/threads.js"
import { postAff as pa } from "./knowledge"
import { getProject, patchProject, saveNow } from "./store"

type Row = { projectId: string; postId: string; at: number; accountId: string; pageId: string }
const KEY = "flowpilot.affiliate.threadsQueue"

const read = (): Row[] => { try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : [] } catch { return [] } }
const write = (rows: Row[]) => localStorage.setItem(KEY, JSON.stringify(rows))

export function queueThreads(row: Row): void {
  if (!row.projectId || !row.postId) return
  write([...read().filter((r) => !(r.projectId === row.projectId && r.postId === row.postId)), row])
}

async function sendDue(): Promise<void> {
  const now = Date.now()
  const rows = read()
  const due = rows.filter((r) => r.at <= now)
  if (!due.length) return
  write(rows.filter((r) => r.at > now))
  for (const r of due) {
    let state: Record<string, unknown>
    let project: any
    try { project = getProject(r.projectId) || await invoke<any>("affiliate_project_load", { id: r.projectId }) } catch { continue }
    const post = (project.postAff?.posts || []).find((p: any) => p.id === r.postId)
    if (!post) continue
    try {
      const images = (post.images && post.images.length ? post.images : [post.image]).filter(Boolean)
      await invoke("affiliate_allow_media", { id: r.projectId, paths: images })
      const res: any = await invoke("affiliate_threads_post", { accountId: r.accountId, pageId: r.pageId, images, text: threadsText(pa.postText(post, project.postAff?.cfg?.withLink !== false)) })
      state = { state: "terkirim", url: res?.url || "", at: Date.now() }
    } catch (e) { state = { state: "gagal", error: String((e as Error).message || e), at: Date.now() } }
    // the project as it is now (the user may have edited it meanwhile), only this post's Threads state changes
    // an open project is changed in place (its page would otherwise save its older copy over this)
    const open = getProject(r.projectId)
    if (open && open.postAff) {
      patchProject(r.projectId, { postAff: { ...open.postAff, posts: open.postAff.posts.map((p: any) => (p.id === r.postId ? { ...p, sent: { ...(p.sent || {}), threads: state } } : p)) } })
      await saveNow(r.projectId).catch(() => undefined)
      continue
    }
    try {
      const fresh = await invoke<any>("affiliate_project_load", { id: r.projectId })
      fresh.postAff.posts = fresh.postAff.posts.map((p: any) => (p.id === r.postId ? { ...p, sent: { ...(p.sent || {}), threads: state } } : p))
      await invoke("affiliate_project_save", { id: r.projectId, project: fresh })
    } catch { /* project deleted meanwhile */ }
  }
}

let started = false
/** Started once when the app opens. */
export function startThreadsClock(): void {
  if (started) return
  started = true
  window.setInterval(() => { void sendDue() }, 60000)
  void sendDue()
}

export const threadsQueued = (projectId: string) => read().filter((r) => r.projectId === projectId).length
