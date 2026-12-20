// Step ③ Posting, shared by the video projects, Post Aff and the automatic posting: the destinations the user has
// (Facebook Pages with a token, Threads with a token, the web pages in Flowpilot profiles), one send per destination,
// and the person's pace between posts on the web pages. The jobs are built like Affiauto's panel built them.
import { invoke } from "@tauri-apps/api/core"
import * as fbw from "./knowledge/post/fbweb.js"
import * as pin from "./knowledge/post/pinpost.js"
import * as tt from "./knowledge/post/ttpost.js"
import * as yt from "./knowledge/post/ytpost.js"
import { threadsText } from "./knowledge/post/threads.js"
import { postOnWeb, type WebTarget } from "./posting"
import type { SessionPool } from "./browser"
import { DEFAULT_POSTING, platformOf, type PostingChoice } from "./projects"
import { queueThreads } from "./threadsClock"

export type Mode = "now" | "schedule" | "draft"
export type Dest =
  | { key: string; label: string; kind: "page"; accountId: string; pageId: string }
  | { key: "threads"; label: string; kind: "threads"; accountId: string; pageId: string }
  | { key: WebTarget; label: string; kind: "web" }
export type SendState = { state: "terkirim" | "terjadwal" | "draf" | "antre" | "gagal"; at: number; url?: string; error?: string; fix?: string }

export const WEB: { key: WebTarget; label: string; modes: Mode[] }[] = [
  { key: "tiktok", label: "TikTok", modes: ["now", "schedule", "draft"] },
  { key: "youtube", label: "YouTube", modes: ["now", "schedule", "draft"] },
  { key: "pinterest", label: "Pinterest", modes: ["now", "schedule", "draft"] },
  { key: "facebook", label: "FB web", modes: ["now", "draft"] },
]
export const MODE_LABEL: Record<Mode, string> = { now: "Posting sekarang", schedule: "Jadwalkan", draft: "Draf" }
const PLANNERS: Partial<Record<WebTarget, any>> = { tiktok: tt, youtube: yt, pinterest: pin }
const ADVICE: Record<WebTarget, any> = { tiktok: tt, youtube: yt, pinterest: pin, facebook: fbw }
const PAUSE: Record<WebTarget, number[]> = { tiktok: tt.PAUSE_SEC, youtube: yt.PAUSE_SEC, pinterest: pin.PAUSE_SEC, facebook: fbw.PAUSE_SEC }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type PageInfo = { id: string; name: string }

/** Facebook Pages (token), Threads (token, pictures only: hosted on the first Page), then the web pages. */
export async function loadDests(pictures: boolean): Promise<Dest[]> {
  let pages: Dest[] = []
  try {
    const index = await invoke<Record<string, PageInfo[]>>("facebook_pages_list")
    pages = Object.entries(index || {}).flatMap(([accountId, ps]) => (ps || []).map((p) => ({ key: `fb:${accountId}:${p.id}`, label: `FB Page · ${p.name}`, kind: "page" as const, accountId, pageId: p.id })))
  } catch { /* no Pages connected */ }
  const out: Dest[] = [...pages]
  if (pictures) {
    const status = await invoke<Record<string, boolean>>("affiliate_keys_status").catch(() => ({} as Record<string, boolean>))
    const host = pages[0] as Extract<Dest, { kind: "page" }> | undefined
    if (status.threads && host) out.push({ key: "threads", label: "Threads", kind: "threads", accountId: host.accountId, pageId: host.pageId })
  }
  return [...out, ...WEB.map((w) => ({ key: w.key, label: w.label, kind: "web" as const }))]
}

/** The modes every chosen destination can do (Facebook Page and Threads have no draft; FB web no schedule). */
export function modesFor(dests: Dest[]): Mode[] {
  return (["now", "schedule", "draft"] as Mode[]).filter((m) => dests.every((d) => (d.kind === "web" ? WEB.find((w) => w.key === d.key)!.modes.includes(m) : m !== "draft")))
}

/** Post times: from `start`, `gap` minutes apart, at most `perDay` a day (the rest move to the next day). */
export function planTimes(count: number, start: number, gapMin: number, perDay: number): number[] {
  const out: number[] = []
  let t = start
  let day = new Date(start).toDateString()
  let inDay = 0
  for (let i = 0; i < count; i++) {
    if (new Date(t).toDateString() !== day) { day = new Date(t).toDateString(); inDay = 0 }
    if (inDay >= perDay) {
      const next = new Date(t)
      next.setDate(next.getDate() + 1)
      next.setHours(new Date(start).getHours(), new Date(start).getMinutes(), 0, 0)
      t = next.getTime()
      day = next.toDateString()
      inDay = 0
    }
    out.push(t)
    inDay++
    t += gapMin * 60000
  }
  return out
}

/** The times of one destination (its own planner when Affiauto had one) and a problem with the first, if any. */
export function timesFor(dest: Dest, count: number, start: number, gap0: number, perDay0: number, choice?: PostingChoice): { times: number[]; problem: string } {
  const planner = dest.kind === "web" ? PLANNERS[dest.key] : null
  // TikTok, YouTube and Pinterest keep their own pace (Affiauto: 180 min / 3, 3, 5 a day); Pages and Threads the card's
  const own = choice && dest.kind === "web" && dest.key !== "facebook" ? platformOf(choice, dest.key) : null
  const gap = own ? own.gap : gap0
  const perDay = own ? own.perDay : perDay0
  const times = planner ? planner.planTimes(count, start, gap, perDay) : planTimes(count, start, gap, perDay)
  const problem = planner ? String(planner.checkTime(times[0], Date.now()) || "") : times[0] < Date.now() + 10 * 60000 ? "Jadwal pertama minimal 10 menit dari sekarang." : ""
  return { times, problem }
}

/** What one post says, per destination kind. */
export type PostText = { caption: string; title: string; link: string; product?: string; postId?: string }

/** The job of each web poster, built from the platform options like Affiauto's panel built it. */
function webJob(target: WebTarget, t: PostText, mode: Mode, at: number | null, pictures: boolean, choice: PostingChoice): Record<string, unknown> {
  if (target === "tiktok") {
    const o = platformOf(choice, "tiktok")
    // TikTok cannot schedule a private video: Jadwalkan never keeps "Hanya saya"
    const privacy = mode === "schedule" && o.privacy === "self" ? "everyone" : o.privacy
    return { caption: tt.tiktokCaption(t.caption), mode, at, privacy, product: o.product ? t.product || "" : "", sound: tt.soundJob(o), aiLabel: o.aiLabel, disclose: o.disclose }
  }
  if (target === "youtube") return { title: yt.ytTitle(t.title, t.title), description: yt.ytDescription(t.caption + (t.link && !t.caption.includes(t.link) ? "\n\n" + t.link : "")), mode, at, altered: platformOf(choice, "youtube").altered }
  if (target === "pinterest") { const o = platformOf(choice, "pinterest"); return { title: pin.pinTitle(t.title, ""), description: pin.pinDescription(t.caption), link: o.withLink ? t.link : "", board: o.board, mode, at } }
  const o = platformOf(choice, "facebook")
  return { caption: pictures ? t.caption : fbw.webCaption(t.caption, t.link, o.withLink), links: t.link ? [t.link] : [], product: o.product, autoPost: mode === "now", music: fbw.musicJob(o.music, o.musicOwn, o.musicQuery, o.musicQuiet) }
}

/**
 * Sends one post to one destination. `video` for video posts; `images` for picture posts (Facebook Page, Threads).
 * Never throws: the result is the state to keep on the post.
 */
export async function sendOne(pool: SessionPool, dest: Dest, media: { projectId: string; video?: string; images?: string[] }, text: PostText, mode: Mode, at: number | null, onStep: (line: string) => void = () => undefined, choice: PostingChoice = DEFAULT_POSTING): Promise<SendState> {
  try {
    // files of the saved project may go to Facebook / Threads (also after a restart)
    if (dest.kind !== "web") await invoke("affiliate_allow_media", { id: media.projectId, paths: media.video ? [media.video] : (media.images || []).slice(0, 20) })
    if (dest.kind === "page") {
      const photos = media.video ? [] : (media.images || []).slice(0, 10)
      const r: any = await invoke("facebook_publish", { accountId: dest.accountId, pageId: dest.pageId, message: text.caption, link: null, photos, video: media.video || null, scheduleAt: at ? Math.floor(at / 1000) : null })
      return { state: at ? "terjadwal" : "terkirim", url: r?.url || "", at: at || Date.now() }
    }
    if (dest.kind === "threads") {
      // the Threads API has no scheduled posts: a scheduled one waits in Flowpilot's queue (threadsClock.ts)
      if (at) { queueThreads({ projectId: media.projectId, postId: text.postId || "", at, accountId: dest.accountId, pageId: dest.pageId }); return { state: "antre", at } }
      const r: any = await invoke("affiliate_threads_post", { accountId: dest.accountId, pageId: dest.pageId, images: (media.images || []).slice(0, 20), text: threadsText(text.caption) })
      return { state: "terkirim", url: r?.url || "", at: Date.now() }
    }
    const file = media.video || (media.images || [])[0]
    if (!file) throw new Error("Post ini belum punya video")
    const r = await postOnWeb(pool, dest.key, file, webJob(dest.key, text, mode, at, !media.video, choice), (ev) => onStep(`${ev?.phase || ""} ${ev?.pct ? ev.pct + "%" : ""}`.trim()))
    if (!r.ok) throw new Error(r.error || "gagal")
    return { state: mode === "schedule" ? "terjadwal" : mode === "draft" ? "draf" : "terkirim", url: r.url || "", at: at || Date.now() }
  } catch (e) {
    const msg = String((e as Error).message || e)
    const advice: any = dest.kind === "web" ? ADVICE[dest.key].explainError(msg) : null
    return { state: "gagal", error: msg, fix: typeof advice === "string" ? advice : (advice && advice.fix) || "", at: Date.now() }
  }
}

/** A person's pace between two posts on the same web page. */
export async function pauseAfter(dest: Dest): Promise<void> {
  if (dest.kind !== "web") return
  const [a, b] = PAUSE[dest.key]
  await sleep((a + Math.random() * (b - a)) * 1000)
}

export const stateText = (s?: SendState | null) => (!s ? "belum" : `${s.state}${s.at ? " " + new Date(s.at).toLocaleString("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}${s.error ? " · " + s.error : ""}${s.fix ? " · " + s.fix : ""}`)
