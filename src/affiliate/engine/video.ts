// Step ② Jadi for videos: one product from facts to a finished video (docs/rencana-affiliate.md, 3.3).
// The order and rules are Affiauto's batch.js (understandItem, scriptItem, plan, promptFor, captionFor), adopted
// without Chrome: pictures and clips come from Google Flow through Flowpilot's `flow` tool (lease, references,
// output folder), files go to the project folder, clips are joined with Flowpilot's ffmpeg.
import { invoke } from "@tauri-apps/api/core"
import { tool, type SessionPool } from "../browser"
import { angles as A, caption as C, checks as K, context as X, facts as F, flowPrompts as P, sales as S, script as W, stage as ST, visual as V } from "../knowledge"
import { askJSON } from "../knowledge/brain.js"
import { isAmazon, ctaPlatform } from "../knowledge/amazon.js"
import * as NX from "../knowledge/nexabot.js"
import { fetchPhotos } from "../reader"
import { wmFrom } from "../render/draw.js"
import { renderProduct } from "../render/merge"
import { join as joinAudio } from "../render/audio.js"
import { speak } from "../tts"
import type { AffiliateSettings } from "../settings"
import type { ProductItem, Project, ProjectInput } from "../projects"

/** Affiauto's settings object: Pengaturan + this project's inputs (the knowledge modules read these names). */
export function affiautoSettings(s: AffiliateSettings, input: ProjectInput): any {
  return {
    ...s,
    platform: input.platform,
    talent: input.talent,
    speech: input.speech,
    duration: input.duration,
    angle: input.angle,
    format: input.format,
    videosPerProduct: input.videosPerProduct,
    hookVariants: input.hookVariants,
    language: input.language,
    runMode: input.runMode,
    partCount: "auto",
    mirrorTalk: input.talk ?? true,
    fashionTalk: input.talk ?? false,
  }
}

// ---- adopted from batch.js -------------------------------------------------------------------------------------------
const FLOW_MAX = 15
const MAX_HOOKS = 10
const MAX_VIDEOS = 30
const SHEET_SLOT = (k: number) => -10 - k
const PART_SLOT = (k: number) => 100 + k
export const voSourceOf = (s: any) => (s && s.voSource === "aistudio" ? "aistudio" : "flow")
export const audioModeOf = (s: any) => (voSourceOf(s) === "flow" ? "veo" : (s && s.audioMode) || "mix")
const speechOf = (s: any) => (s.speech === "talk" || s.speech === "mix" ? s.speech : "vo")
export const videosFor = (s: any, item: any) => Math.max(1, Math.min(MAX_VIDEOS, Number(item.videos) || Number(s.videosPerProduct) || 1))
export const platformsOf = (s: any): string[] => (s.platform === "both" ? ["tiktok", "shopee"] : [s.platform || "tiktok"])
export const langOf = (s: any, item: any) => item.language || (isAmazon(item.url) && s.amazonLanguage) || s.language || "Indonesia"
export const durOf = (s: any, item: any) => (videosFor(s, item) > 1 ? FLOW_MAX : item.duration || s.duration || 20)
export const flowLimit = (s: any) => Math.max(3, Math.min(FLOW_MAX, s && s.genEngine === "nexabot" ? FLOW_MAX : Number(s && s.flowAccountMax) || FLOW_MAX))
export const partOpts = (s: any, item?: any) => Object.assign({ max: Math.min(Number(s.flowMaxClip) || 10, flowLimit(s)), count: s.partCount === "auto" ? 0 : Number(s.partCount) || 0 }, item ? { duration: durOf(s, item) } : {})
export const formatForDuration = (fmt: string, dur: number, lim: number) => (dur <= (lim || FLOW_MAX) ? "full" : fmt === "full" || !fmt || fmt === "auto" ? "sequence" : fmt)
const angleOfItem = (item: any) => item && (item.angle || (item.script && item.script.angle))
const SHARED_FRAME = ["podcast", "seminar"]
const sharesFrame = (item: any) => SHARED_FRAME.includes(angleOfItem(item) || "")
export const silentOf = (s: any, item: any) => !!(s && (angleOfItem(item) === "asmr" || (s.mirrorTalk === false && angleOfItem(item) === "mirror") || (s.fashionTalk !== true && (angleOfItem(item) === "tryon" || angleOfItem(item) === "flatlay"))))
export const spokenSettings = (s: any, item: any) => (item && s && s.voSource === "aistudio" && ST.onCamera(angleOfItem(item), s.talent, s.speech ? speechOf(s) : undefined) ? { ...s, voSource: "flow" } : s)
const hooksToMake = (item: any, s: any) => ((item.script && item.script.hooks) || []).map((h: any, k: number) => ({ h, k })).filter((x: any) => (item.hookOn ? !!item.hookOn[x.k] : x.k < (s.hookVariants || 0)))

export function fitFormat(item: any, s: any): string {
  const dur = durOf(s, item)
  const lim = flowLimit(s)
  let said = 0
  try { said = item.script && item.script.scenes && item.script.scenes.length ? W.scriptSeconds(item.script) : 0 } catch { said = 0 }
  const long = dur <= lim && said > lim + Math.max(2, lim * 0.2)
  const want = long ? (item.chosenFormat === "scene" ? "scene" : "sequence") : formatForDuration(item.chosenFormat, dur, lim)
  if (item.chosenFormat !== want) {
    item.chosenFormat = want
    item.formatWhy = long ? `naskah ±${Math.round(said)} dtk lebih panjang dari 1 klip (${lim} dtk): dibuat per part lalu digabung` : dur <= lim ? `durasi ${dur} dtk muat 1 klip Flow: 1 storyboard + 1 video` : `durasi ${dur} dtk lebih dari 1 klip: dibuat per part`
  }
  return item.chosenFormat
}

export function plan(item: any, s0: any): any {
  const s = spokenSettings(s0, item)
  fitFormat(item, s)
  const sc = item.script.scenes
  const speak = audioModeOf(s) === "veo"
  if (item.chosenFormat === "scene") {
    const clipOf = (scene: any) => (voSourceOf(s) === "flow" ? P.clipLen(P.sceneSeconds(scene) + 0.5, partOpts(s).max) : 4)
    const list = sc.map((x: any) => ({ slot: x.n, label: "Scene " + x.n, scene: x, clip: clipOf(x), photo: false }))
    hooksToMake(item, s).forEach(({ h, k }: any) => { const scene = { ...sc[0], vo: h.vo, screen: h.screen }; list.push({ slot: 200 + k, label: "Hook " + String.fromCharCode(66 + k), scene, clip: clipOf(scene), photo: false }) })
    if (sharesFrame(item)) { const first = list[0]; list.forEach((x: any) => { if (first && x !== first) x.frame = first.slot }) }
    return { kind: "scene", speak, list, shared: sharesFrame(item) }
  }
  const full = item.chosenFormat === "full"
  const oneSheet = full || sharesFrame(item)
  return {
    kind: "parts", full, oneSheet, speak,
    parts: P.planParts(sc, Object.assign(partOpts(s, item), { speak }, full ? { single: true, max: flowLimit(s) } : { single: false }))
      .map((pt: any) => ({ ...pt, sheet: SHEET_SLOT(oneSheet ? 0 : pt.part), video: PART_SLOT(pt.part) })),
  }
}

export function promptFor(item: any, s0: any, slot: number, kind: "image" | "video"): { prompt: string; clip?: number } {
  const s = spokenSettings(s0, item)
  const sc = item.script.scenes
  const opt: any = { talent: s.talent, voiceGender: s.voiceGender, notes: item.notes, language: langOf(s, item), context: item.context, format: s.promptFormat === "text" ? "text" : "json" }
  opt.stage = ST.stageFor(angleOfItem(item), opt.context, { talent: s.talent, voiceGender: s.voiceGender, seed: item.id, speech: s.speech ? speechOf(s) : undefined })
  opt.setLock = ST.placeLock(opt.context, opt.stage)
  opt.angle = angleOfItem(item) || ""
  const own = item.prompts && item.prompts[kind + ":" + slot]
  const p = plan(item, s)
  if (p.kind === "scene") {
    const x = p.list.find((y: any) => y.slot === slot)
    if (!x) throw new Error("Scene " + slot + " tidak ada di naskah")
    if (kind === "image") return { prompt: own || P.imagePrompt(item.facts, (x.frame ? p.list.find((y: any) => y.slot === x.frame) : x).scene, opt) }
    const vp = P.videoPrompt(item.facts, x.scene, { speak: p.speak, sharedFrame: !!p.shared, clip: x.clip, ...opt })
    return { prompt: own || vp.prompt, clip: x.clip }
  }
  if (kind === "image") {
    const pt = p.parts.find((y: any) => y.sheet === slot)
    if (!pt) throw new Error("Lembar storyboard " + slot + " tidak ada")
    const scenes = p.oneSheet ? sc : pt.scenes.map((n: number) => sc[n - 1])
    return { prompt: own || P.sheetPrompt(item.facts, scenes, { all: sc, angle: item.angle, hookType: item.script.hookType, ...(p.oneSheet ? {} : { part: pt.part, of: pt.of }), ...opt }) }
  }
  const pt = p.parts.find((y: any) => y.video === slot)
  if (!pt) throw new Error("Part " + slot + " tidak ada")
  const vp = P.partVideoPrompt(item.facts, pt.scenes.map((n: number) => sc[n - 1]), { max: p.full ? flowLimit(s) : partOpts(s).max, clip: pt.clip, speak: p.speak, ...opt })
  return { prompt: own || vp.prompt, clip: pt.clip }
}

export const captionFor = (s: any, item: any, p: string) =>
  C.buildCaption(item.facts, Object.assign({ hook: item.script.hook }, item.script.caption), { ctaStyle: item.ctaStyle, platform: ctaPlatform(p, item.url), language: langOf(s, item), market: s.market, amazon: isAmazon(item.url), affiliate: s.captionAffiliate && p !== "tiktok" ? item.affiliate : "", disclosure: s.disclosure, emoji: s.emoji, extraGeneral: s.extraHashtags, angle: item.angle })

// ---- Flowpilot side ------------------------------------------------------------------------------------------------------
export type EngineCtx = {
  pool: SessionPool
  settings: any
  root: string
  log: (line: string) => void
  step: (item: ProductItem, line: string) => void
  stopped: () => boolean
  save: () => Promise<void>
}

const slug = (t: string) => String(t || "produk").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "produk"
export const productFolder = (n: number, item: any) => String(n).padStart(2, "0") + "-" + slug(item.facts?.shortName || item.facts?.name || "produk")
const stopCheck = (ctx: EngineCtx) => { if (ctx.stopped()) throw new Error("Dihentikan") }

async function saveData(ctx: EngineCtx, relative: string, dataUrl: string): Promise<string> {
  return invoke<string>("affiliate_save_file", { root: ctx.root, relative, base64: dataUrl, text: null })
}
async function saveText(ctx: EngineCtx, relative: string, text: string): Promise<string> {
  return invoke<string>("affiliate_save_file", { root: ctx.root, relative, base64: null, text })
}

/** Photos + context + angle + format (batch.js understandItem). */
export async function understand(ctx: EngineCtx, item: any, n: number, prev: any): Promise<void> {
  const s = ctx.settings
  const folder = productFolder(n, item)
  if (!item.photoFiles || !item.photoFiles.length) {
    ctx.step(item, "mengunduh foto produk")
    const photos = await fetchPhotos(((item.reading && item.reading.images) || []) as string[], 3)
    if (!photos.length) throw new Error("Foto produk tidak bisa diunduh dari halaman")
    item.photoData = photos
    item.photoFiles = []
    for (let i = 0; i < photos.length; i++) item.photoFiles.push(await saveData(ctx, `${folder}/foto-${i + 1}.jpg`, photos[i]))
    item.photos = photos.map((_: string, i: number) => ({ i: i + 1, clean: true }))
  }
  if (s.readPhotos && item.photoData && item.photoData.length) {
    try {
      stopCheck(ctx)
      ctx.step(item, "membaca foto (stiker promo, label, warna)")
      const r: any = await V.readPhotos(s, item.photoData, ctx.log)
      for (const x of r.photos || []) { const p = item.photos[Number(x.i) - 1]; if (p) { p.clean = x.clean !== false; p.why = String(x.why || "") } }
      item.notes = r.notes
    } catch (e) { ctx.log(`foto tidak bisa dibaca AI (${(e as Error).message}), semua foto dipakai`) }
  }
  if (!item.photos.some((p: any) => p.clean)) item.photos[0].clean = true
  stopCheck(ctx)
  ctx.step(item, "memahami produk (cara pakai, tempat, ukuran)")
  item.context = await X.deriveContext(s, item.facts, item.notes, ctx.log)
  if (item.facts.sensitive && item.context.sensitive !== item.facts.sensitive) item.facts = { ...item.facts, sensitive: item.context.sensitive || null }
  const avail = F.availableAngles(item.facts, item.context)
  const want = item.angle || (s.angle && s.angle !== "auto" ? s.angle : "")
  const auto = want ? { angles: [] as string[], label: "" } : A.autoAngles(item.facts, item.context)
  item.angle = want && avail.includes(want) ? want : auto.angles.length ? auto.angles[0] : avail.find((a: string) => A.isRotating(a) && (!prev || a !== prev.angle)) || avail[0]
  const fmt = item.format && item.format !== "auto" ? { format: item.format, why: "dari TXT" } : s.format !== "auto" ? { format: s.format, why: "setelan" } : F.autoFormat(item.facts, item.context, { duration: durOf(s, item), max: flowLimit(s) })
  item.chosenFormat = fmt.format
  item.formatWhy = fmt.why
  fitFormat(item, s)
  item.understood = true
}

/** Script + captions (batch.js scriptItem, without the sibling videos and line memory of Affiauto's batch). */
export async function writeScript(ctx: EngineCtx, item: any, prev: any): Promise<void> {
  const s = ctx.settings
  fitFormat(item, s)
  const language = langOf(s, item)
  const plats = platformsOf(s)
  ctx.step(item, "menulis naskah")
  const ask = async (system: string, user: string, images?: string[]) => (await askJSON(s, { system, user, maxTokens: 2400, log: ctx.log, ...(images ? { images } : {}) })).data
  const scriptPhotos = s.readPhotos ? (item.photoData || []).filter((_: string, i: number) => item.photos[i]?.clean).slice(0, 2) : []
  item.ctaStyle = C.pickCtaStyle(s.ctaStyle, item.n || 1, prev && prev.ctaStyle)
  if (item.ctaStyle === "cek" && (!s.ctaStyle || s.ctaStyle === "rotate")) { const c0 = item.context; if (!/fashion|rumah|olahraga|otomotif/.test((c0 && c0.category) || "")) item.ctaStyle = "link" }
  if (item.ctaStyle === "cek" && !item.facts.facts.some((f: any) => /ukuran|dimensi|size|kapasitas/i.test(f.k + " " + f.v))) item.ctaStyle = "lembut"
  const full = item.chosenFormat === "full"
  const lim = flowLimit(s)
  const fitSeconds = full ? P.clipLen(Math.min(durOf(s, item), lim), lim) : 0
  item.facts.sales = S.salesOf(s, item)
  const silent = silentOf(s, item)
  const prevList = prev && prev.script ? [{ hook: prev.script.hook, angle: prev.script.angle, hookType: prev.script.hookType, sibling: false }] : []
  const r: any = await W.writeScript(ask, item.facts, {
    images: scriptPhotos, silent, choreo: null, usedLines: [], sales: item.facts.sales,
    affiliate: !!(s.captionAffiliate !== false && item.affiliate), ctaStyle: item.ctaStyle,
    duration: full ? Math.min(durOf(s, item), lim) : durOf(s, item), fitSeconds,
    fillVoice: full && audioModeOf(spokenSettings(s, item)) === "veo", language, platform: ctaPlatform(plats[0], item.url),
    angle: item.angle, talent: s.talent, voiceGender: s.voiceGender, speech: speechOf(s), expressions: [],
    hooks: Math.min(MAX_HOOKS, Number(s.hookVariants) || 0), context: item.context,
    prev: prevList.length ? prevList : null, avoid: null, video: 0, of: 0, lockAngle: false, focus: null,
    prevHook: prev && prev.script && prev.script.hook, prevHookType: prev && prev.script && prev.script.hookType,
  })
  item.script = r.script
  item.report = r.report
  item.scriptState = r.state
  item.captions = {}
  for (const p of plats) item.captions[p] = captionFor(s, item, p)
  item.approved = s.runMode === "full" && r.state === "ok"
  item.stage = r.state === "ok" ? "naskah" : "review"
  item.reason = r.state === "ok" ? "" : "Naskah masih ada temuan setelah 2 kali tulis ulang"
}

const FLOW_OUT = /credit|kredit|quota|kuota|limit|habis|exhausted|insufficient/i

/** Nexabot API (Pengaturan → Generator → Nexabot): Nano Banana Pro pictures, Omni Flash 1.2 clips (Affiauto nexabot.js). */
async function nexabotGenerate(ctx: EngineCtx, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string): Promise<string> {
  stopCheck(ctx)
  const s = ctx.settings
  ctx.log(kind === "video" ? `Nexabot ${NX.VIDEO_MODEL}: membuat klip (bisa beberapa menit)…` : `Nexabot ${NX.IMAGE_MODEL}: membuat gambar…`)
  return invoke<string>("affiliate_nexabot", {
    kind, prompt: NX.promptText(prompt), refs: refs.filter(Boolean), startFrame: startFrame || null, aspect: "9:16",
    clip: clip ? Math.round(clip) : null, resolution: Number(s.nexabotRes) === 1080 ? 1080 : 720,
    output: `${outDir}\\${filename}.${kind === "video" ? "mp4" : "png"}`,
  })
}
const nexabotOn = (s: any) => s && s.genEngine === "nexabot"
/** Nexabot "Langsung dari foto produk": no storyboard pictures, every clip from the product photo (and character). */
const nexabotDirect = (s: any) => nexabotOn(s) && s.nexabotDirect !== false

async function flowGenerate(ctx: EngineCtx, item: any, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string): Promise<string> {
  const s = ctx.settings
  // Nexabot makes the clips; its pictures too unless "storyboard dulu di Google Flow" is chosen
  if (nexabotOn(s) && kind === "video") return nexabotGenerate(ctx, kind, prompt, refs, filename, outDir, clip, startFrame)
  for (;;) {
    stopCheck(ctx)
    const profile = await ctx.pool.nextProfile("flow")
    const quality = s.flowVideoQuality === "4k" ? "1080p" : `${s.flowVideoQuality || "720"}p`
    try {
      const r: any = await tool("flow", {
        action: kind === "image" ? "generate_image" : "generate_video",
        prompt, reference_images: refs, output_dir: outDir, filename, profile_id: profile.id, aspect_ratio: "9:16",
        ...(item.flowProject && item.flowProject.profile === profile.id ? { project_url: item.flowProject.url } : {}),
        ...(kind === "video" ? { model: s.flowVideoModel || "Omni 1.2 Flash", quality, ...(clip ? { duration: Math.max(3, Math.min(10, Math.round(clip))) } : {}) } : {}),
      })
      if (r.projectUrl) item.flowProject = { url: r.projectUrl, profile: profile.id }
      if (!r.path) throw new Error("Flow tidak mengembalikan file")
      return r.path as string
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (FLOW_OUT.test(msg) && (await ctx.pool.skip("flow", profile.id))) {
        ctx.log(`Flow ${profile.name}: ${msg} → profil Flow berikutnya`)
        item.flowProject = null
        continue
      }
      throw e
    }
  }
}

/** A picture scaled down for the visual check (Affiauto image.js downscale). */
async function downscaleUrl(dataUrl: string, max: number, quality: number): Promise<string> {
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const c = document.createElement("canvas")
  c.width = Math.round(bmp.width * k)
  c.height = Math.round(bmp.height * k)
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL("image/jpeg", quality)
}

/** One picture + its visual check, made again while the check fails (batch.js checkedImage, max Pengaturan retries). */
async function checkedImage(ctx: EngineCtx, item: any, key: string, label: string, prompt: string, refs: string[], filename: string, outDir: string, sheet: boolean): Promise<string> {
  const s = ctx.settings
  const cleanIdx = Math.max(0, (item.photos || []).findIndex((x: any) => x.clean))
  const productUrl = item.photoData && item.photoData[cleanIdx]
  item.checks = item.checks || {}
  const tries = s.maxRetries ?? 2
  for (let attempt = 0; attempt <= tries; attempt++) {
    stopCheck(ctx)
    ctx.step(item, label + (attempt ? ` (ulang ${attempt})` : ""))
    const path = await flowGenerate(ctx, item, "image", prompt, refs, attempt ? `${filename}-${attempt}` : filename, outDir)
    if (!s.visualCheck || !productUrl) return path
    try {
      const made = await invoke<string>("affiliate_read_image", { path })
      const chk: any = await V.compareScene(s, await downscaleUrl(productUrl, 768, 0.8), await downscaleUrl(made, sheet ? 1280 : 768, 0.8), ctx.log, { sheet })
      item.checks[key] = chk
      if (chk.verdict !== "gagal") return path
      ctx.log(`${label}: cek visual gagal (${(chk.checks || []).filter((c: any) => !c.ok).map((c: any) => c.k + " " + c.note).join(", ")})`)
    } catch (e) {
      ctx.log(`cek visual tidak jalan (${(e as Error).message}), gambar dipakai`)
      return path
    }
  }
  throw new Error(`${label}: produk di gambar tetap berbeda dari foto setelah ${tries + 1} kali. Cek gambarnya, lalu matikan cek visual atau ulangi.`)
}

/** Pictures + clips in Google Flow, then one video (batch.js produceVisuals + renderItem for the Flow voice). */
export async function produce(ctx: EngineCtx, item: any, n: number, character?: string): Promise<void> {
  const s = ctx.settings
  const folder = productFolder(n, item)
  const outDir = `${ctx.root}\\${folder}`
  const productRef = (item.photoFiles || [])[item.photos.findIndex((p: any) => p.clean)] || (item.photoFiles || [])[0]
  const refs: string[] = [productRef].filter(Boolean)
  if (character && s.talent === "dna") {
    if (!item.characterFile) item.characterFile = await saveData(ctx, `${folder}/karakter.jpg`, character)
    refs.push(item.characterFile)
  }
  const p = plan(item, s)
  item.media = item.media || {}
  const clips: string[] = []
  if (p.kind === "parts") {
    for (const pt of p.parts) {
      const sheetKey = "sheet:" + pt.sheet
      if (!item.media[sheetKey] && !nexabotDirect(s)) {
        const label = p.oneSheet ? "membuat storyboard" : `membuat storyboard part ${pt.part}`
        item.media[sheetKey] = await checkedImage(ctx, item, sheetKey, label, promptFor(item, s, pt.sheet, "image").prompt, refs, `storyboard-${pt.part}`, outDir, true)
        await ctx.save()
      }
      const clipKey = "video:" + pt.video
      if (!item.media[clipKey]) {
        ctx.step(item, `membuat video part ${pt.part}`)
        const vp = promptFor(item, s, pt.video, "video")
        item.media[clipKey] = await flowGenerate(ctx, item, "video", vp.prompt, nexabotDirect(s) ? refs : [item.media[sheetKey], ...refs.slice(0, 1)], `part-${pt.part}`, outDir, vp.clip)
        await ctx.save()
      }
      clips.push(item.media[clipKey])
    }
  } else {
    for (const x of p.list.filter((y: any) => y.slot < 200)) {
      const imgKey = "image:" + (x.frame || x.slot)
      if (!item.media[imgKey] && !nexabotDirect(s)) {
        item.media[imgKey] = await checkedImage(ctx, item, imgKey, `membuat gambar scene ${x.slot}`, promptFor(item, s, x.frame || x.slot, "image").prompt, refs, `scene-${x.frame || x.slot}`, outDir, false)
        await ctx.save()
      }
      const clipKey = "video:" + x.slot
      if (!item.media[clipKey]) {
        ctx.step(item, `membuat video scene ${x.slot}`)
        const vp = promptFor(item, s, x.slot, "video")
        item.media[clipKey] = await flowGenerate(ctx, item, "video", vp.prompt, nexabotDirect(s) ? refs : [item.media[imgKey], ...refs.slice(0, 1)], `klip-${x.slot}`, outDir, vp.clip, nexabotDirect(s) ? undefined : item.media[imgKey])
        await ctx.save()
      }
      clips.push(item.media[clipKey])
    }
  }
  await renderVideo(ctx, item, p, clips, outDir)
  const plats = Object.keys(item.captions || {})
  for (const p0 of plats) {
    const c = item.captions[p0]
    await saveText(ctx, `${folder}/${plats.length > 1 ? `caption-${p0}` : "caption"}.txt`, String((c && c.text) || c || "") + "\n")
  }
  await saveText(ctx, `${folder}/fakta.txt`, F.factsText(item.facts) + "\n\nSumber: " + item.url + "\n")
  item.stage = "jadi"
}

// ---- render (batch.js renderItemOnce) -------------------------------------------------------------------------------------
const STYLE_A = { accent: "#FF8A3D", ink: "#141414" }
export const sceneScreen = (scene: any, endCard: boolean) => (scene.fn === "cta" && endCard ? "" : scene.screen || "")
export const hookCaption = (s: any, scene: any, endCard: boolean, text?: string) => (!s || !s.screenText || (s.screenTextScope !== "all" && scene.n !== 1) ? "" : text !== undefined ? text || "" : sceneScreen(scene, endCard))
export function partShots(pt: any, sc: any[], o: { screenText: boolean; scope: string; endCard: boolean }) {
  const last = pt.shots.length - 1
  const shots = pt.shots.map((sh: any, i: number) => ({ a: sh.a, b: i === last ? null : sh.b, screen: hookCaption({ screenText: o.screenText, screenTextScope: o.scope || "all" }, sc[sh.n - 1], o.endCard), subtitleText: sc[sh.n - 1].vo }))
  return { shots, span: last >= 0 ? pt.shots[last].b : 0 }
}
const toBlob = async (dataUrl: string) => (await fetch(dataUrl)).blob()

async function renderVideo(ctx: EngineCtx, item: any, p: any, clips: string[], outDir: string): Promise<void> {
  const s = spokenSettings(ctx.settings, item)
  const sc = item.script.scenes
  const cleanIdx = Math.max(0, (item.photos || []).findIndex((x: any) => x.clean))
  const photo0 = item.photoData && item.photoData[cleanIdx] ? await toBlob(item.photoData[cleanIdx]) : null
  const endOn = !!(s.endCard && photo0)
  const wm = wmFrom(s)
  // Storyboard full with Flow's own voice and nothing laid over it: the clip is kept whole
  if (item.chosenFormat === "full" && voSourceOf(s) === "flow" && !s.screenText && !s.subtitles && !wm) {
    ctx.step(item, "menyimpan video Flow apa adanya (tanpa render)")
    item.video = await invoke<string>("affiliate_concat", { clips, output: `${outDir}\\video.mp4` })
    return
  }
  // voice-over from AI Studio (Pengaturan → Suara), unless the voice comes from the Flow clips or the video is silent
  const voOn = voSourceOf(s) === "aistudio" && !(item.script && item.script.silent)
  const voOf = async (n: number): Promise<Blob | null> => {
    if (!voOn) return null
    ctx.step(item, `membuat suara scene ${n}`)
    return speak(ctx.pool, sc[n - 1].vo, langOf(s, item), { expressions: !!s.expressions, log: ctx.log })
  }
  const inputs: any[] = []
  if (p.kind === "parts") {
    for (let i = 0; i < p.parts.length; i++) {
      const pt = p.parts[i]
      const { shots, span } = partShots(pt, sc, { screenText: s.screenText, scope: s.screenTextScope, endCard: endOn })
      const blobs: Blob[] = []
      for (const n of pt.scenes) { const b = await voOf(n); if (b) blobs.push(b) }
      const vo = blobs.length > 1 ? await joinAudio(blobs, 0.15) : blobs[0] || null
      inputs.push({ n: pt.part, label: p.full ? "Video" : `Part ${pt.part}/${pt.of}`, video: clips[i], vo, shots, span, subtitleText: pt.scenes.map((n: number) => sc[n - 1].vo).join(" "), planned: voSourceOf(s) === "flow" ? 0 : null })
    }
  } else {
    const list = p.list.filter((y: any) => y.slot < 200)
    for (let i = 0; i < list.length; i++) {
      const x = list[i]
      inputs.push({ n: x.scene.n, video: clips[i], vo: await voOf(x.scene.n), screen: hookCaption(s, x.scene, endOn), subtitleText: x.scene.vo, planned: voSourceOf(s) === "flow" ? 0 : 4 })
    }
  }
  ctx.step(item, "render video (teks layar, end card, watermark)")
  const cta = sc[sc.length - 1].screen || "Detail di link"
  const r = await renderProduct(`${outDir}\\render`, inputs, endOn && photo0 ? { photo: photo0, cta } : null, {
    platform: s.safeZone, subtitles: !!s.subtitles, audioMode: audioModeOf(s), fit: s.fit, square: !!s.square,
    style: { ...STYLE_A, hook: s.hookStyle, talk: s.talkStyle }, wm, screenText: !!s.screenText,
    onProgress: (m: string) => m && ctx.step(item, m),
  })
  item.video = await invoke<string>("affiliate_concat", { clips: [r.final], output: `${outDir}\\video.mp4` })
  if (r.square) item.square = await invoke<string>("affiliate_concat", { clips: [r.square], output: `${outDir}\\video-1x1.mp4` })
}

/** Findings of the current script again (after the user edits a line in the review panel). */
export function recheck(item: any): any {
  if (!item.script) return null
  item.report = K.checkScript(item.script, item.facts, null, item.context)
  return item.report
}
