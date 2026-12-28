// Step ③ for videos and picture posts alike: which destination each post still needs, when it goes out, and the
// sending itself. The time of a post is taken right before it is sent, so a slow upload moves to the next free time
// instead of failing.
import { invoke } from "@tauri-apps/api/core"
import { listProjects, loadProject, platformOf, type PostingChoice } from "../projects"
import { pauseAfter, sendOne, type Dest, type PostText, type SendState } from "../publish"
import { getRuntime } from "../runtime"
import { dayStart, mergeTimes, nextSlot, parseTimes, pickPage, ruleProblem, type SlotRule } from "../schedule"
import type { RunCtx } from "../store"

/** One finished post: a video of a product, or a picture post. */
export type SendItem = {
  key: string
  label: string
  sent: Record<string, SendState | undefined>
  can: (dest: Dest) => boolean
  media: (dest: Dest) => { video?: string; images?: string[] }
  text: (dest: Dest) => PostText
}

const MIN = 60000, DAY = 86400000
/** How long before its time a post must be handed over (upload included), how far ahead the page takes it, its clock. */
const LIMITS: Record<string, { ahead: number; days: number; step: number }> = {
  page: { ahead: 20, days: 179, step: 1 }, threads: { ahead: 2, days: 179, step: 1 },
  tiktok: { ahead: 30, days: 10, step: 5 }, youtube: { ahead: 40, days: 179, step: 15 }, pinterest: { ahead: 40, days: 14, step: 30 },
}
const limitOf = (dest: Dest) => LIMITS[dest.kind === "web" ? dest.key : dest.kind] || LIMITS.page

/** The hours of the card; TikTok, YouTube and Pinterest keep their own gap and number a day. */
export function ruleOf(dest: Dest, choice: PostingChoice): SlotRule {
  const own = dest.kind === "web" && dest.key !== "facebook" ? platformOf(choice, dest.key) : choice
  return { from: choice.from, until: choice.until, gap: own.gap, perDay: own.perDay, step: limitOf(dest).step, ...(choice.pattern === "times" ? { times: parseTimes(choice.times), gap: null, ...(own === choice ? { perDay: null } : {}) } : {}) }
}

/** Why "Jadwalkan" cannot start with these choices ("" when it can). */
export function scheduleProblem(choice: PostingChoice, dests: Dest[]): string {
  if (choice.mode !== "schedule") return ""
  for (const d of dests) {
    const p = ruleProblem(ruleOf(d, choice))
    if (p) return d.kind === "web" ? `${d.label}: ${p}` : p
  }
  return ""
}

const done = (s?: SendState) => !!s && s.state !== "gagal"
const shares = (choice: PostingChoice, dests: Dest[]) => choice.split !== "all" && dests.filter((d) => d.kind === "page").length > 1

/** The destinations a post still needs. Bagi rata: a post that is on one Facebook Page needs no other Page. `chosen`: the
 * destinations the user picked, when some of them dropped out of this run (their schedule could not be read). */
export function openDests(item: Pick<SendItem, "sent" | "can">, dests: Dest[], choice: PostingChoice, chosen: Dest[] = dests): Dest[] {
  const onPage = shares(choice, chosen) && Object.entries(item.sent || {}).some(([k, s]) => k.startsWith("fb:") && done(s))
  return dests.filter((d) => item.can(d) && !done(item.sent?.[d.key]) && !(d.kind === "page" && onPage))
}

/** Times Flowpilot itself already gave out, per destination, from every project. */
async function ownTimes(): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>()
  const add = (sent: any) => {
    for (const [k, s] of Object.entries((sent || {}) as Record<string, SendState>)) {
      if (s && s.at && ["terjadwal", "terkirim", "antre"].includes(s.state)) out.set(k, [...(out.get(k) || []), s.at])
    }
  }
  for (const row of await listProjects()) {
    const p = await loadProject(row.id).catch(() => null)
    if (!p) continue
    p.products.forEach((x) => add((x.result as any)?.posts))
    ;(p.postAff?.posts || []).forEach((x: any) => add(x.sent))
  }
  return out
}

/** What a Facebook Page has from today on: scheduled posts, and the ones out today. */
async function pageTimes(dest: Extract<Dest, { kind: "page" }>): Promise<number[]> {
  const out: number[] = []
  const today = new Date().setHours(0, 0, 0, 0)
  const read = async (scheduled: boolean) => {
    let after: string | null = null
    for (let i = 0; i < 20; i++) {
      const r: any = await invoke("facebook_page_posts", { accountId: dest.accountId, pageId: dest.pageId, scheduled, after })
      const times: number[] = (r.posts || []).map((p: any) => (scheduled ? Number(p.scheduled_publish_time) * 1000 : Date.parse(p.created_time))).filter((t: number) => t > 0)
      out.push(...times.filter((t) => t >= today))
      after = r.next || null
      // published posts come newest first: older than today means there is nothing more to see
      if (!after || (!scheduled && times.some((t) => t < today))) return
    }
  }
  await read(true)
  await read(false)
  return out
}

/**
 * Sends every open post. Facebook Pages (and Threads) go first, in the order of their times across the Pages; then each
 * web page in its own session, with a person's pause in between.
 */
export async function sendAll(ctx: RunCtx, o: {
  items: () => SendItem[]
  keep: (key: string, dest: Dest, state: SendState) => void
  dests: Dest[]
  choice: PostingChoice
}): Promise<void> {
  const { choice } = o
  const rt = getRuntime()
  await rt.refresh()
  const problem = scheduleProblem(choice, o.dests)
  if (problem) { ctx.log(problem); return }
  const timed = choice.mode === "schedule"
  let dests = o.dests
  const taken = new Map<string, number[]>()
  if (timed) {
    ctx.step("reading the schedule already there")
    const own = await ownTimes()
    const ok: Dest[] = []
    for (const d of dests) {
      const mine = own.get(d.key) || []
      if (d.kind === "page") {
        try { taken.set(d.key, mergeTimes(await pageTimes(d), mine)) } catch (e) {
          ctx.log(`${d.label} skipped: its schedule on Facebook could not be read (${String((e as Error).message || e)})`)
          continue
        }
      } else taken.set(d.key, mine)
      ok.push(d)
    }
    dests = ok
  }
  // a post that failed is not tried again on the same destination in this run; the next click does
  const failed = new Set<string>()
  const openOf = (group: Dest[]) => o.items().map((item) => ({ item, dests: openDests(item, dests, choice, o.dests).filter((d) => group.includes(d) && !failed.has(item.key + "|" + d.key)) })).filter((x) => x.dests.length)
  const slotOf = (d: Dest): number | null => {
    const l = limitOf(d), now = Date.now()
    return nextSlot(ruleOf(d, choice), taken.get(d.key) || [], Math.max(now + l.ahead * MIN, dayStart(choice.day, now)), now + l.days * DAY)
  }
  const sentNow = new Map<string, number>()
  const full = new Set<string>()
  const send = async (item: SendItem, dest: Dest, at: number | null, left: number) => {
    if (ctx.stopped()) throw new Error("Dihentikan")
    ctx.log(`${timed ? "scheduling" : "posting"} ${item.label} → ${dest.label}${at ? " · " + new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}`)
    const state = await sendOne(rt.pool, dest, { projectId: ctx.id, ...item.media(dest) }, item.text(dest), choice.mode, at, (line) => ctx.step(`${dest.label} · ${item.label} · ${line}`), choice)
    if (state.state === "gagal") {
      // (nor on another Page when the videos are shared out: the post may be there all the same)
      const same = dest.kind === "page" && shares(choice, o.dests) ? dests.filter((d) => d.kind === "page") : [dest]
      same.forEach((d) => failed.add(item.key + "|" + d.key))
      ctx.log(`${item.label} → ${dest.label} failed: ${state.error}${state.fix ? " · " + state.fix : ""}`)
    } else {
      if (state.note) ctx.log(`${item.label} → ${dest.label}: ${state.note}`)
      sentNow.set(dest.key, (sentNow.get(dest.key) || 0) + 1)
      if (at) taken.set(dest.key, [...(taken.get(dest.key) || []), at])
    }
    o.keep(item.key, dest, state)
    await ctx.save()
    if (left > 0) await pauseAfter(dest)
  }
  const noRoom = (d: Dest) => {
    if (full.has(d.key)) return
    full.add(d.key)
    ctx.log(`${d.label}: no free time in the next ${limitOf(d).days} days. The rest is scheduled later.`)
  }

  const direct = dests.filter((d) => d.kind !== "web")
  for (;;) {
    const open = openOf(direct.filter((d) => !full.has(d.key)))
    if (!open.length) break
    const wanted = direct.filter((d) => open.some((x) => x.dests.includes(d)))
    let next: { page: Dest; at: number | null } | null
    if (timed) {
      const options = wanted.map((page) => ({ page, at: slotOf(page), taken: taken.get(page.key) || [] }))
      options.filter((x) => x.at === null).forEach((x) => noRoom(x.page))
      next = pickPage(options)
    } else {
      // the Page with the fewest posts of this run, in the order of the list
      next = { page: wanted.reduce((a, b) => ((sentNow.get(b.key) || 0) < (sentNow.get(a.key) || 0) ? b : a)), at: null }
    }
    if (!next) continue
    const dest = next.page
    await send(open.find((x) => x.dests.includes(dest))!.item, dest, next.at, 0)
  }

  for (const dest of dests.filter((d) => d.kind === "web")) {
    let list = openOf([dest])
    if (!list.length) continue
    try {
      while (list.length) {
        const at = timed ? slotOf(dest) : null
        if (timed && at === null) { noRoom(dest); break }
        await send(list[0].item, dest, at, list.length - 1)
        list = openOf([dest])
      }
    } finally {
      await rt.pool.close(dest.key as any).catch(() => undefined)
    }
  }
}
