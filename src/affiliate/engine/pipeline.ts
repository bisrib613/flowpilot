// One Generate for a video project: links that were not read yet are read, every product is understood and scripted,
// the approved ones are made, and (when "Langsung posting setelah jadi" is on) the new videos go to the chosen
// destinations. A Stop pauses: the next Generate goes on from what is already made.
import { facts as factsLib } from "../knowledge"
import { DEFAULT_POSTING, type PostingChoice, type Project } from "../projects"
import { loadDests, pauseAfter, sendOne, timesFor, type Dest, type PostText } from "../publish"
import { readProduct } from "../reader"
import { getRuntime } from "../runtime"
import type { RunCtx } from "../store"
import { itemOf, runProject } from "./run"

const pad = (n: number) => String(n).padStart(2, "0")
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

async function readLinks(ctx: RunCtx): Promise<void> {
  const rt = getRuntime()
  const todo = ctx.get().products.filter((p) => p.status !== "read" && !p.etalase)
  for (let i = 0; i < todo.length; i++) {
    if (ctx.stopped()) throw new Error("Dihentikan")
    const item = todo[i]
    const mark = (patch: Record<string, unknown>) => ctx.set({ products: ctx.get().products.map((p) => (p.key === item.key ? { ...p, ...patch } : p)) })
    ctx.log(`membaca link ${i + 1}/${todo.length}: ${hostOf(item.url)}`)
    mark({ status: "reading", error: undefined })
    try {
      const reading = await readProduct(rt.pool, item.url, (line) => ctx.step(`${hostOf(item.url)}: ${line}`))
      mark({ status: "read", reading, facts: factsLib.buildFacts(reading) })
    } catch (e) {
      const msg = String((e as Error).message || e)
      mark({ status: "error", error: msg })
      ctx.log(`${hostOf(item.url)}: ${msg}`)
    }
    await ctx.save()
  }
}

function captionOf(it: any, platform: string): string {
  const c = it.captions || {}
  const pick = c[platform] || c.tiktok || c.shopee || Object.values(c)[0]
  return String((pick && pick.text) || pick || it.script?.hook || "")
}

/** What a finished video says on a destination (TikTok caption on TikTok, the Shopee one elsewhere). */
function textFor(it: any, dest: Dest): PostText {
  const name = it.facts?.shortName || it.facts?.name || it.etalase?.name || ""
  const platform = dest.kind === "web" && dest.key === "tiktok" ? "tiktok" : "shopee"
  return { caption: captionOf(it, platform), title: [it.script?.hook, name].filter(Boolean).join(" | "), link: it.affiliate || it.url || "", product: it.etalase?.name || it.facts?.name || name }
}

/** Finished videos not sent yet (or failed) to at least one of the destinations. */
export function unsentKeys(project: Project, dests: Dest[]): string[] {
  return project.products
    .map((p, i) => ({ p, it: itemOf(p, i + 1) }))
    .filter((x) => x.it.video && dests.some((d) => { const s = x.it.posts?.[d.key]; return !s || s.state === "gagal" }))
    .map((x) => x.p.key)
}

/** Sends the given finished videos to every destination where they are not sent yet, keeping each result. */
export async function publishVideos(ctx: RunCtx, keys: string[], dests: Dest[], choice: PostingChoice, start: number): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  for (const dest of dests) {
    const list = ctx.get().products.map((p, i) => ({ p, it: itemOf(p, i + 1), n: i + 1 }))
      .filter((x) => keys.includes(x.p.key) && x.it.video && (!x.it.posts?.[dest.key] || x.it.posts[dest.key].state === "gagal"))
    if (!list.length) continue
    const { times, problem } = choice.mode === "schedule" ? timesFor(dest, list.length, start, choice.gap, choice.perDay, choice) : { times: [] as number[], problem: "" }
    if (problem) { ctx.log(`${dest.label}: ${problem}`); continue }
    try {
      for (let i = 0; i < list.length; i++) {
        if (ctx.stopped()) throw new Error("Dihentikan")
        const { p, it, n } = list[i]
        ctx.log(`posting ${dest.label} ${i + 1}/${list.length} · ${pad(n)}`)
        const result = await sendOne(rt.pool, dest, { projectId: ctx.id, video: it.video }, textFor(it, dest), choice.mode, choice.mode === "schedule" ? times[i] : null, (line) => ctx.step(`${dest.label} ${i + 1}/${list.length} · ${line}`), choice)
        if (result.state === "gagal") ctx.log(`${dest.label} · ${pad(n)} gagal: ${result.error}${result.fix ? " · " + result.fix : ""}`)
        ctx.set({ products: ctx.get().products.map((x) => (x.key === p.key ? { ...x, result: { ...x.result, posts: { ...((x.result as any)?.posts || {}), [dest.key]: result } } } : x)) })
        await ctx.save()
        if (i < list.length - 1) await pauseAfter(dest)
      }
    } finally {
      if (dest.kind === "web") await rt.pool.close(dest.key).catch(() => undefined)
    }
  }
}

export const postingOf = (project: Project): PostingChoice => ({ ...DEFAULT_POSTING, ...(project.posting || {}) })

/** The whole Generate of a video project. */
export async function generateVideos(ctx: RunCtx): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  const before = new Set(ctx.get().products.filter((p) => (p.result as any)?.video).map((p) => p.key))
  try {
    await readLinks(ctx)
  } finally {
    await rt.pool.closeAll()
  }
  if (!ctx.get().products.some((p) => p.status === "read")) throw new Error("Belum ada link yang terbaca.")
  await runProject({ get: ctx.get, set: ctx.set, save: ctx.save, log: ctx.log, stopped: ctx.stopped })
  if (ctx.stopped()) throw new Error("Dihentikan")
  const waiting = ctx.get().products.filter((p) => (p.result as any)?.script && !(p.result as any)?.approved && !(p.result as any)?.video).length
  if (waiting) ctx.log(`${waiting} naskah menunggu persetujuan: klik Setujui di produknya, video langsung dibuat.`)
  const choice = postingOf(ctx.get())
  const fresh = ctx.get().products.filter((p) => (p.result as any)?.video && !before.has(p.key)).map((p) => p.key)
  if (choice.auto && choice.dests.length && fresh.length) {
    const dests = (await loadDests(false)).filter((d) => choice.dests.includes(d.key))
    ctx.log(`langsung posting ${fresh.length} video ke ${dests.map((d) => d.label).join(", ")}`)
    await publishVideos(ctx, fresh, dests, choice, Date.now() + 40 * 60000)
  }
  const done = ctx.get().products.filter((p) => (p.result as any)?.video).length
  ctx.log(`selesai: ${done}/${ctx.get().products.length} video jadi`)
}
