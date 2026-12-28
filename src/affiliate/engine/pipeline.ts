// One Generate for a video project: links that were not read yet are read, every product is understood and scripted,
// the approved ones are made, and (when "Langsung posting setelah jadi" is on) the new videos go to the chosen
// destinations. A Stop pauses: the next Generate goes on from what is already made.
import { facts as factsLib } from "../knowledge"
import { amazonLink, asinOf, isAmazon, validTag } from "../knowledge/amazon.js"
import { isAffShort, isShopee, productOf } from "../knowledge/shopeeaff.js"
import { DEFAULT_POSTING, type PostingChoice, type ProductItem, type Project } from "../projects"
import { loadDests, type Dest, type PostText } from "../publish"
import { readProduct } from "../reader"
import { getRuntime } from "../runtime"
import type { RunCtx } from "../store"
import { makeLinks } from "./postaff"
import { openDests, scheduleProblem, sendAll, type SendItem } from "./send"
import { itemOf, runProject, videoRows, videoTotal } from "./run"
import { affiautoSettings, writeCaptions } from "./video"

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

async function readLinks(ctx: RunCtx, only?: string[]): Promise<void> {
  const rt = getRuntime()
  const todo = ctx.get().products.filter((p) => p.status !== "read" && !p.etalase && !p.manual && (!only || only.includes(p.key)))
  for (let i = 0; i < todo.length; i++) {
    if (ctx.stopped()) throw new Error("Dihentikan")
    const item = todo[i]
    const mark = (patch: Record<string, unknown>) => ctx.set({ products: ctx.get().products.map((p) => (p.key === item.key ? { ...p, ...patch } : p)) })
    ctx.log(`reading link ${i + 1}/${todo.length}: ${hostOf(item.url)}`)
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

/**
 * The affiliate link of every product that has none, before its scripts are written (the closing and the caption point
 * to it): a pasted s.shopee.co.id link is used as it is, Shopee products get one from Custom Link (5 at a time), Amazon
 * products their tagged link. A link from the TXT column always wins. Without a link the video is made all the same.
 */
async function affiliateLinks(ctx: RunCtx): Promise<void> {
  const s = affiautoSettings(getRuntime().settings(), ctx.get().input)
  const products = ctx.get().products
  const open = (p: ProductItem) => products.some((x) => (x === p || x.root === p.key) && !(x.result as any)?.video)
  const need = products.filter((p) => !p.root && p.status === "read" && p.url && !p.affiliate && !p.affLink && open(p))
  if (!need.length) return
  const keep = (p: ProductItem, link: string) => ctx.set({
    products: ctx.get().products.map((x) => {
      if (x.key !== p.key && x.root !== p.key) return x
      const next = { ...x, affLink: link }
      const result: any = x.result
      if (!result?.script || result.video) return next
      const item = itemOf(next, 1)
      writeCaptions(s, item)
      return { ...next, result: { ...result, captions: item.captions } }
    }),
  })
  const page = (p: ProductItem) => String((p.reading as any)?.pageUrl || "")
  const shopee: { p: ProductItem; from: string }[] = []
  for (const p of need) {
    if (isAffShort(p.url)) keep(p, p.url)
    else if (isAmazon(p.url)) {
      if (!s.amazonTag) continue
      const link = amazonLink(asinOf(page(p)) ? page(p) : p.url, s.amazonTag)
      if (link) { keep(p, link); ctx.log("link Amazon Associates: " + link) }
      else ctx.log("Amazon link not made: " + (validTag(s.amazonTag) ? "the product link has no ASIN code (/dp/…)" : `Tracking ID "${s.amazonTag}" is not an Associates tag (example: yourname-20)`))
    } else if (s.affAuto !== false && isShopee(productOf(page(p)) || p.url)) shopee.push({ p, from: productOf(page(p)) || p.url })
  }
  if (shopee.length) {
    ctx.step("making Shopee affiliate links")
    try {
      const links = await makeLinks({ pool: getRuntime().pool, log: ctx.log, stopped: ctx.stopped }, shopee.map((x) => x.from))
      for (const { p, from } of shopee) if (links[from]) { keep(p, links[from]); ctx.log(`Shopee affiliate link: ${links[from]}`) }
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (/dihentikan/i.test(msg)) throw e
      ctx.log(`Shopee affiliate link not made: ${msg}. The video is made without it.`)
    }
  }
  await ctx.save()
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
  return { caption: captionOf(it, platform), title: [it.script?.hook, name].filter(Boolean).join(" | "), link: it.affiliate || it.url || "", product: it.etalase?.name || it.facts?.name || name, shortName: name }
}

/** The finished videos as posts. */
export const videoItems = (project: Project, keys?: string[]): SendItem[] => videoRows(project.products)
  .filter((x) => x.it.video && (!keys || keys.includes(x.p.key)))
  .map(({ p, it, label }) => ({ key: p.key, label, sent: it.posts || {}, can: () => true, media: () => ({ video: it.video }), text: (dest) => textFor(it, dest) }))

/** Finished videos that still have to go to one of the destinations. */
export const unsentKeys = (project: Project, dests: Dest[]): string[] => videoItems(project).filter((x) => openDests(x, dests, postingOf(project)).length).map((x) => x.key)

/** Sends the given finished videos where they are not sent yet, keeping each result. */
export const publishVideos = (ctx: RunCtx, keys: string[], dests: Dest[], choice: PostingChoice) => sendAll(ctx, {
  items: () => videoItems(ctx.get(), keys),
  keep: (key, dest, state) => ctx.set({ products: ctx.get().products.map((x) => (x.key === key ? { ...x, result: { ...x.result, posts: { ...((x.result as any)?.posts || {}), [dest.key]: state } } } : x)) }),
  dests,
  choice,
})

export const postingOf = (project: Project): PostingChoice => ({ ...DEFAULT_POSTING, ...(project.posting || {}) })

/** The whole Generate of a video project. `only`: Retry on these videos. */
export async function generateVideos(ctx: RunCtx, only?: string[]): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  // a posting that cannot start is said now, not after the videos are made
  const plan = postingOf(ctx.get())
  if (plan.auto && plan.dests.length) {
    const wrong = scheduleProblem(plan, (await loadDests(false)).filter((d) => plan.dests.includes(d.key)))
    if (wrong) throw new Error(`Post as soon as a video is done: ${wrong}`)
  }
  const before = new Set(ctx.get().products.filter((p) => (p.result as any)?.video).map((p) => p.key))
  try {
    await readLinks(ctx, only)
    await affiliateLinks(ctx)
  } finally {
    await rt.pool.closeAll()
  }
  if (!ctx.get().products.some((p) => p.status === "read")) throw new Error("No product link could be read.")
  await runProject({ get: ctx.get, set: ctx.set, save: ctx.save, log: ctx.log, step: ctx.step, stopped: ctx.stopped }, only)
  if (ctx.stopped()) throw new Error("Dihentikan")
  const open = ctx.get().products.map((p) => p.result as any).filter((r) => r?.script && !r.video && !r.error)
  const waiting = open.filter((r) => !r.approved).length, approved = open.length - waiting
  if (waiting) ctx.log(`${waiting} script(s) waiting for you: check and approve them, then click Generate.`)
  if (approved) ctx.log(`${approved} approved script(s) ready: click Generate to make the videos.`)
  const choice = postingOf(ctx.get())
  const fresh = ctx.get().products.filter((p) => (p.result as any)?.video && !before.has(p.key)).map((p) => p.key)
  if (choice.auto && choice.dests.length && fresh.length) {
    const dests = (await loadDests(false)).filter((d) => choice.dests.includes(d.key))
    ctx.log(dests.length ? `posting ${fresh.length} video(s) right away to ${dests.map((d) => d.label).join(", ")}` : "The chosen destinations are gone (not connected or excluded): nothing was posted.")
    if (dests.length) await publishVideos(ctx, fresh, dests, choice)
  }
  const done = ctx.get().products.filter((p) => (p.result as any)?.video).length
  ctx.log(`Done: ${done}/${videoTotal(ctx.get())} videos ready`)
}
