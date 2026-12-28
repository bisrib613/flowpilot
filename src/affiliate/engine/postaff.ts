// Post Aff (picture posts), adopted from Affiauto v07.1 postaff-run.js: research → product pages → Shopee affiliate links
// → captions → a Flow picture per post (or an influencer carousel with the line on each picture, and a slide video) →
// the post library. Pages are read in Flowpilot profiles, pictures come from Flowpilot's `flow` tool, files go to the
// project folder.
import { invoke } from "@tauri-apps/api/core"
import { tool, type SessionPool } from "../browser"
import { postAff as pa, influencer as inf, visual as V } from "../knowledge"
import { askJSON } from "../knowledge/brain.js"
import { searchPageCode } from "../knowledge/hunter.js"
import { describeProduct } from "../knowledge/linkscan.js"
import { buildFacts } from "../knowledge/facts.js"
import { affUrl, cleanProduct, countryOf, COUNTRIES, fillAndReadCode, isLogin, onAff } from "../knowledge/shopeeaff.js"
import { fetchPhotos, huntProducts, readProduct } from "../reader"
import { slideVideoNative } from "../render/merge"

export type PostAffState = { cfg: any; products: any[]; posts: any[]; history: string[] }
export const emptyPostAff = (): PostAffState => ({ cfg: pa.normalise({}).cfg, products: [], posts: [], history: [] })

export type PaCtx = {
  pool: SessionPool
  settings: any
  root: string
  st: PostAffState
  log: (line: string) => void
  step: (line: string) => void
  stopped: () => boolean
  save: () => Promise<void>
  /** the influencer avatar (data URL) */
  avatar?: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const stopCheck = (ctx: Pick<PaCtx, "stopped">) => { if (ctx.stopped()) throw new Error("Dihentikan") }
const saveData = (root: string, relative: string, dataUrl: string) => invoke<string>("affiliate_save_file", { root, relative, base64: dataUrl, text: null })
const blobToDataUrl = (blob: Blob) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob) })
const keyDir = (p: any) => "postaff\\" + String(p.key || p.id).replace(/[^\w.-]+/g, "_").slice(0, 60)

/** Shopee "Rekomendasi" → product cards (the hunter's reader). */
async function readRekomendasi(ctx: PaCtx): Promise<any[]> {
  ctx.log("opening Shopee suggestions…")
  await ctx.pool.session("shopee", pa.REK_URL)
  await ctx.pool.navigate("shopee", pa.REK_URL, "document.body && document.body.innerText.length > 200", 60000)
  await sleep(2000)
  const data = await ctx.pool.eval<{ items: any[]; wall?: string } | null>("shopee", searchPageCode("shopee", 60), 55)
  if (!data) throw new Error("The Shopee suggestions page could not be read")
  if (data.wall) throw new Error(`Shopee asks you to ${data.wall === "login" ? "sign in" : "verify"} first. Open the Shopee profile in Flowpilot, finish it, then try again.`)
  return data.items
}

export async function research(ctx: PaCtx): Promise<any[]> {
  const cfg = ctx.st.cfg
  const cards: any[] = []
  if (cfg.useLinks) for (const u of pa.parseLinks(cfg.links)) cards.push({ url: u, name: "", fromLink: true })
  // products of the TikTok Showcase the user picked: name, price and photo are all there is to read
  const shelf: any[] = cfg.useShowcase ? (cfg.shelf || []).filter((x: any) => !ctx.st.history.includes("sc:" + (x.id || x.name))).map((x: any) => ({ url: "", name: x.name, key: "sc:" + (x.id || x.name), showcase: x })) : []
  if (cfg.useRek) { try { cards.push(...await readRekomendasi(ctx)) } catch (e) { if (!cfg.useKw && !cards.length && !shelf.length) throw e; ctx.log("Suggestions: " + (e as Error).message) } }
  if (cfg.useKw) for (const k of pa.keywordList(cfg.keywords)) {
    try {
      ctx.log(`searching "${k}" on Shopee…`)
      const got = (await huntProducts(ctx.pool, "shopee", k, ctx.log)).map((c) => ({ ...c, kw: k }))
      ctx.log(`"${k}": ${got.length} products read, ${got.filter((c) => pa.kwMatch(c.name, k)).length} match by name`)
      cards.push(...got)
    } catch (e) { ctx.log(`keyword "${k}": ${(e as Error).message}`) }
  }
  if (!cards.length) return shelf
  const short = cards.filter((c) => c.fromLink && !pa.shopeeKey(c.url)).map((c) => ({ key: "l" + c.url, ...c }))
  const want = pa.onlyLinks(cfg) ? Math.max(1, cards.length) : cfg.nProducts
  const picked = short.concat(pa.pickProducts(cards, cfg, ctx.st.history, want))
  return shelf.concat(picked.slice(0, Math.max(want, short.length)))
}

async function readProductAff(ctx: PaCtx, card: any): Promise<any> {
  const x = card.showcase
  const d: any = x ? { name: x.name, price: x.price || "", description: x.name, images: [x.img || x.thumb].filter(Boolean) } : await readProduct(ctx.pool, card.url, ctx.log, undefined)
  const url = d.pageUrl && pa.shopeeKey(d.pageUrl) ? String(d.pageUrl).split("?")[0] : card.url
  const key = x ? card.key : pa.shopeeKey(url) || card.key
  const product: any = { id: pa.newId(), key, url, name: d.name || card.name, priceText: d.price || card.priceText || "", soldText: d.sold || card.soldText || "", ratingText: d.rating || card.ratingText || "", at: Date.now() }
  product.facts = { name: d.name, price: d.price || "", sold: d.sold || "", rating: d.rating || "", text: describeProduct(d) }
  const num = (x: unknown) => Number(String(x || "").split(/\s[-–]\s/)[0].replace(/[^\d]/g, "")) || 0
  product.discount = !!d.priceOld && num(d.priceOld) > num(d.price) && num(d.price) > 0
  try { const f: any = buildFacts({ url, ...d }); product.factsCheck = { numbers: f.numbers || [], sales: f.sales, category: f.category, text: f.text || "" } } catch { product.factsCheck = { numbers: [] } }
  const pics = await fetchPhotos(d.images || [], 1)
  if (!pics.length) throw new Error("The product photo could not be downloaded")
  product.photoData = pics[0]
  product.photo = await saveData(ctx.root, `${keyDir(product)}\\produk.jpg`, pics[0])
  return product
}

/** Opens Custom Link in the Shopee profile. The profile is logged in; Shopee may pass through its login page for a
 * moment, so only the page it ends on counts. */
async function openCustomLink(ctx: LinkCtx, c: string): Promise<void> {
  const site = (COUNTRIES as any)[c].aff as string
  await ctx.pool.session("shopee", affUrl(c))
  let here = ""
  for (let i = 0; i < 2; i++) {
    stopCheck(ctx)
    const ok = await ctx.pool.navigate("shopee", affUrl(c), `location.host === ${JSON.stringify(site)} && /custom_link/.test(location.pathname) && document.querySelector("textarea")`, 25000).then(() => true, () => false)
    if (ok) return
    here = await ctx.pool.eval<string>("shopee", "return location.href;").catch(() => "")
    // logged in, but Shopee landed on another page of the affiliate site: once more
    if (!onAff(here, c) || isLogin(here, c)) break
  }
  throw new Error(isLogin(here, c) ? `the Shopee profile has to sign in again at ${site}` : `the Custom Link page of ${site} did not open`)
}

type LinkCtx = Pick<PaCtx, "pool" | "log" | "stopped">

/** Shopee Affiliate "Custom Link" in the Shopee profile, 5 links at a time (Affiauto shopeeaff.makeLinks). A round that
 * fails is logged and the others go on; it throws only when no link was made at all. */
export async function makeLinks(ctx: LinkCtx, urls: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  let failed = ""
  for (const c of Object.keys(COUNTRIES)) {
    const want = Array.from(new Set(urls.filter((u) => countryOf(u) === c).map(cleanProduct)))
    if (!want.length) continue
    try { await openCustomLink(ctx, c) }
    catch (e) { stopCheck(ctx); failed = (e as Error).message; ctx.log("Shopee affiliate link: " + failed); continue }
    for (let i = 0; i < want.length; i += 5) {
      stopCheck(ctx)
      const part = want.slice(i, i + 5)
      const which = `${i + 1}–${i + part.length} of ${want.length}`
      ctx.log("Shopee affiliate link: " + which)
      const r = await ctx.pool.eval<any>("shopee", fillAndReadCode(part), 60).catch((e) => ({ error: String((e as Error).message || e) }))
      const links: string[] = (r && r.links) || []
      // the page gives one link per line in the order of the input: another number cannot be matched to the products
      if (links.length === part.length) part.forEach((u, k) => { out[u] = links[k] })
      else {
        failed = r && r.login ? "the Shopee profile has to sign in again" : r && r.error ? String(r.error) : `${links.length} links for ${part.length} products`
        ctx.log(`Shopee affiliate link ${which} failed: ${failed}`)
        if (r && r.login) break
      }
      await sleep(800)
    }
  }
  if (failed && !Object.keys(out).length) throw new Error(failed)
  for (const u of urls) { const l = out[cleanProduct(u)]; if (l) { out[u] = out[u] || l; out[u.split("?")[0]] = out[u.split("?")[0]] || l } }
  return out
}

/** N captions for one product (one brain call, a rewrite when most fail the checks). */
export async function captionsFor(ctx: PaCtx, product: any, n: number, usedHooks: string[]): Promise<any[]> {
  const cfg = ctx.st.cfg
  const s = ctx.settings
  let best: any[] = []
  const language = pa.langOf(cfg, s)
  const slides = cfg.influencer ? Math.max(1, Math.min(5, Number(cfg.slides) || 3)) : 0
  let gpt = !!cfg.capGpt && !slides
  const images = gpt && product.photoData ? [product.photoData] : []
  for (let k = 0; k < 2; k++) {
    const again = k ? `\nJawaban tadi melanggar (${best.flatMap((c) => c.findings.map((f: any) => f.rule + ": " + f.phrase)).slice(0, 8).join("; ")}). Tulis ulang semua caption.` : ""
    let r: any = null
    if (gpt) {
      const q = pa.gptCaptionAsk(product, n, cfg.capPrompt, usedHooks)
      try { r = await askJSON({ ...s, textProvider: "chatgptweb", brainFallback: false }, { system: q.system, user: q.user + again, images, maxTokens: Math.max(1600, 400 + n * 220), log: ctx.log }) }
      catch (e) { if (/dibatalkan/i.test((e as Error).message)) throw e; ctx.log(`ChatGPT web failed (${(e as Error).message}), captions come from the usual brain`); gpt = false }
    }
    if (!r) r = await askJSON(s, { system: pa.captionSystem({ language, slides }), user: pa.captionUser(product, n, usedHooks, { language, slides }) + again, maxTokens: slides ? Math.max(2400, 600 + n * 380) : Math.max(1600, 400 + n * 220), log: ctx.log })
    const got: any[] = pa.readCaptions(r.data, product, n, usedHooks, slides)
    if (!product.titleAi) { const t = pa.readTitle(r.data, product); product.title = t; if (r.data && (r.data.product || r.data.title || r.data.productTitle) && t !== pa.cleanTitle((product.facts || {}).name || product.name)) product.titleAi = true }
    if (!best.length || got.filter((c) => !c.findings.length).length > best.filter((c) => !c.findings.length).length) best = got
    if (best.length >= n && best.filter((c) => c.findings.length).length <= Math.floor(n / 3)) break
  }
  if (!best.length) throw new Error("The brain returned no caption")
  return best
}

async function ensureNotes(ctx: PaCtx, product: any): Promise<void> {
  if (product.notes || ctx.settings.readPhotos === false) return
  try { const r: any = await V.readPhotos(ctx.settings, [product.photoData], ctx.log); product.notes = r.notes || {} }
  catch (e) { ctx.log(`the AI could not read the product photo (${(e as Error).message}), the picture is made from the photo alone`); product.notes = {} }
}

const FLOW_OUT = /credit|kredit|quota|kuota|habis|exhausted|insufficient/i
async function flowPicture(ctx: PaCtx, product: any, prompt: string, refs: string[], filename: string): Promise<string> {
  for (;;) {
    stopCheck(ctx)
    const profile = await ctx.pool.nextProfile("flow")
    try {
      const r: any = await tool("flow", {
        action: "generate_image", prompt, reference_images: refs, output_dir: `${ctx.root}\\${keyDir(product)}`, filename, profile_id: profile.id,
        aspect_ratio: ctx.st.cfg.aspect || "3:4",
        ...(product.flowProject && product.flowProject.profile === profile.id ? { project_url: product.flowProject.url } : {}),
      })
      if (r.projectUrl) product.flowProject = { url: r.projectUrl, profile: profile.id }
      if (!r.path) throw new Error("Flow returned no picture")
      ctx.pool.clearBusy("flow")
      return r.path
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (/already has an automation task/i.test(msg)) {
        // another task holds this profile: the next free one, or a short wait when every profile is busy
        if (await ctx.pool.markBusy("flow", profile.id)) { ctx.log(`Flow ${profile.name} is busy with another task → next Flow profile`); product.flowProject = null; continue }
        ctx.pool.clearBusy("flow")
        ctx.log("Every Flow profile is busy with another task: waiting 30 sec")
        for (let t = 30; t > 0; t--) { stopCheck(ctx); ctx.step(`waiting for a free Flow profile · ${t} sec`); await sleep(1000) }
        product.flowProject = null
        continue
      }
      if (FLOW_OUT.test(msg) && (await ctx.pool.skip("flow", profile.id))) { ctx.log(`Flow ${profile.name}: ${msg} → next Flow profile`); product.flowProject = null; continue }
      throw e
    }
  }
}

/** The influencer carousel of one post: avatar + product, one Flow picture per slide, the line written on each. */
async function carouselFor(ctx: PaCtx, product: any, lines: string[], base: number): Promise<{ raw: string[]; images: string[]; roles: string[] }> {
  const cfg = ctx.st.cfg
  if (!ctx.avatar) throw new Error("No character sheet yet. Choose one in the Influencer tab.")
  const avatarFile = await saveData(ctx.root, "postaff\\avatar.jpg", ctx.avatar)
  await ensureNotes(ctx, product)
  const seed = Math.floor(Math.random() * 2 ** 31)
  const plan: any[] = inf.slidePlan(product, cfg.slides, seed)
  const vary: any[] = inf.slideVariety(plan, seed)
  const raw: string[] = []
  const images: string[] = []
  for (let k = 0; k < plan.length; k++) {
    stopCheck(ctx)
    ctx.step(`carousel picture ${k + 1}/${plan.length} · ${String(product.name).slice(0, 32)}`)
    let path = ""
    try { path = await flowPicture(ctx, product, inf.slidePrompt(product, plan[k], k + 1, plan.length, cfg.aspect, vary[k]), [avatarFile, product.photo], `slide-${base}-${k + 1}`) }
    catch (e) { if (FLOW_OUT.test(String(e)) || /every flow profile/i.test(String(e))) throw e; ctx.log(`picture ${k + 1} failed (${String(product.name).slice(0, 40)}): ${(e as Error).message}`) }
    raw[k] = path
    const line = cfg.slideText ? (lines || [])[k] : ""
    if (path && String(line || "").trim()) {
      const blob = await (await fetch(await invoke<string>("affiliate_read_image", { path }))).blob()
      const drawn: Blob = await inf.drawSlideText(blob, line, { font: cfg.textFont, style: cfg.textStyle, pos: cfg.textPos })
      images[k] = await saveData(ctx.root, `${keyDir(product)}\\slide-${base}-${k + 1}-teks.jpg`, await blobToDataUrl(drawn))
    } else images[k] = path
  }
  return { raw, images: images.filter(Boolean), roles: plan.map((x) => x.role) }
}

/** Seconds each picture of the slide video stays (Affiauto slideHolds). */
export function slideHolds(post: any, cfg: any): number[] {
  const n = (post.images || []).filter(Boolean).length
  const fixed = Number(cfg && cfg.slideHold)
  return Array.from({ length: n }, (_, i) => {
    if (fixed >= 2 && fixed <= 10) return fixed
    const words = String((post.slides || [])[i] || "").trim().split(/\s+/).filter(Boolean).length
    return Math.round(Math.max(3.5, Math.min(7, 1.6 + words * 0.4)) * 10) / 10
  })
}

async function slideVideoFor(ctx: PaCtx, post: any): Promise<void> {
  const blobs: Blob[] = []
  for (const p of post.images.filter(Boolean)) blobs.push(await (await fetch(await invoke<string>("affiliate_read_image", { path: p }))).blob())
  const frames: Blob[] = await inf.slideFrames(blobs)
  const dir = `${ctx.root}\\postaff\\video-${post.id}`
  const out = await slideVideoNative(dir, frames, { holds: slideHolds(post, ctx.st.cfg) })
  post.video = await invoke<string>("affiliate_concat", { clips: [out], output: `${ctx.root}\\postaff\\video-${post.id}.mp4` })
}

/** The whole run: products and posts are added as they are made (saved after each), so a stop keeps them. */
export async function runPostAff(ctx: PaCtx): Promise<{ products: number; posts: number }> {
  const st = ctx.st
  const cfg = st.cfg
  ctx.step("finding products")
  const cards = await research(ctx)
  if (!cards.length) throw new Error("No new product fits. Change the category or keyword, or paste your own links.")
  ctx.log(`${cards.length} products picked`)
  const products: any[] = []
  for (let i = 0; i < cards.length; i++) {
    stopCheck(ctx)
    ctx.step(`reading product ${i + 1}/${cards.length}`)
    try { const p = await readProductAff(ctx, cards[i]); products.push(p); st.products.push(p); await ctx.save() }
    catch (e) { ctx.log(`product skipped (${String(cards[i].name || cards[i].url).slice(0, 60)}): ${(e as Error).message}`) }
  }
  if (!products.length) throw new Error("No product page could be read")
  if (ctx.settings.affAuto !== false && products.some((p) => p.url)) {
    ctx.step("making Shopee affiliate links")
    try {
      const links = await makeLinks(ctx, products.map((p) => p.url).filter(Boolean))
      for (const p of products) { p.affiliate = links[p.url] || links[p.url.split("?")[0]] || ""; if (!p.affiliate && p.url) ctx.log("no affiliate link for: " + p.name) }
    } catch (e) { ctx.log("Shopee affiliate links not made: " + (e as Error).message) }
    await ctx.save()
  }
  const usedHooks: string[] = st.posts.map((x) => x.hook).filter(Boolean)
  let done = 0
  const slideLater: any[] = []
  for (const p of products) {
    stopCheck(ctx)
    ctx.step("caption " + String(p.name).slice(0, 40))
    let caps: any[]
    try { caps = await captionsFor(ctx, p, cfg.nCaptions, usedHooks) } catch (e) { ctx.log(`caption failed (${String(p.name).slice(0, 40)}): ${(e as Error).message}`); continue }
    const language = pa.langOf(cfg, ctx.settings)
    let shared = ""
    for (let k = 0; k < caps.length; k++) {
      stopCheck(ctx)
      const c = caps[k]
      const id = pa.newId()
      const base = { id, productId: p.id, key: p.key, name: p.title || pa.cleanTitle(p.name), title: c.title || p.title || pa.cleanTitle(p.name), fullName: p.name, hook: c.hook, body: c.body, angle: c.angle, findings: c.findings, language, sale: !!p.discount, caption: pa.finalCaption(c, p.affiliate, language, !!p.discount, id), link: p.affiliate || "", at: Date.now() }
      if (cfg.influencer) {
        let car = { raw: [] as string[], images: [] as string[], roles: [] as string[] }
        try { car = await carouselFor(ctx, p, c.slides, k + 1) } catch (e) { ctx.log(`carousel failed (${String(p.name).slice(0, 40)}): ${(e as Error).message}`); if (/character sheet|every flow profile/i.test((e as Error).message)) throw e }
        const post = { ...base, mode: "influencer", slides: c.slides || [], roles: car.roles, raw: car.raw, images: car.images, image: car.images[0] || "" }
        st.posts.push(post)
        if (cfg.slideVideo && car.images.length) slideLater.push(post)
      } else {
        ctx.step(`Flow picture ${k + 1}/${caps.length} · ${String(p.name).slice(0, 40)}`)
        let image = !cfg.imgPerPost && shared ? shared : ""
        if (!image) {
          try { await ensureNotes(ctx, p); image = await flowPicture(ctx, p, pa.imagePrompt(p, k + 1, cfg.aspect), [p.photo], `post-${k + 1}`); shared = image }
          catch (e) { ctx.log(`Flow picture failed (${String(p.name).slice(0, 40)}): ${(e as Error).message}`); if (/every flow profile/i.test((e as Error).message)) throw e }
        }
        st.posts.push({ ...base, image })
      }
      usedHooks.push(c.hook)
      done++
      await ctx.save()
    }
    if (!st.history.includes(p.key)) st.history.push(p.key)
    delete p.photoData
    await ctx.save()
  }
  for (let i = 0; i < slideLater.length; i++) {
    stopCheck(ctx)
    ctx.step(`slide video ${i + 1}/${slideLater.length}`)
    try { await slideVideoFor(ctx, slideLater[i]); await ctx.save() } catch (e) { ctx.log("slide video failed: " + (e as Error).message) }
  }
  ctx.step("done")
  return { products: products.length, posts: done }
}
