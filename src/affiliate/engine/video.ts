// Step ② Jadi for videos: one product from facts to a finished video (docs/rencana-affiliate.md, 3.3).
// The order and rules are Affiauto's batch.js (understandItem, scriptItem, plan, promptFor, captionFor), adopted
// without Chrome: pictures and clips come from Google Flow through Flowpilot's `flow` tool (lease, references,
// output folder), files go to the project folder, clips are joined with Flowpilot's ffmpeg.
import { invoke } from "@tauri-apps/api/core"
import { tool, type SessionPool } from "../browser"
import { angles as A, caption as C, checks as K, compliance as CO, context as X, facts as F, flowPrompts as P, sales as S, script as W, stage as ST, visual as V } from "../knowledge"
import * as PR from "../knowledge/produce.js"
import { askJSON } from "../knowledge/brain.js"
import { ctaPlatform, isAmazon } from "../knowledge/amazon.js"
import { expressionTags } from "../knowledge/voices.js"
import * as NX from "../knowledge/nexabot.js"
import { dressSet, roomKeyOf } from "../knowledge/sets.js"
import { fetchPhotos } from "../reader"
import { wmFrom } from "../render/draw.js"
import { renderProduct } from "../render/merge"
import { join as joinAudio } from "../render/audio.js"
import { aiStudioVoice } from "../tts"
import * as VOT from "../knowledge/vo.js"
import { splitAtPauses } from "../render/audio.js"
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
    // Panjang klip maks of the Video card
    flowMaxClip: input.clipMax,
    mirrorTalk: input.talk ?? true,
    fashionTalk: input.talk ?? false,
  }
}

// ---- adopted from batch.js -------------------------------------------------------------------------------------------
/** The longest clip one generate can make: Flow's Durasi slider ends at 10 s, Nexabot's at 15 s. */
const FLOW_MAX = 10
const NEXABOT_MAX = 15
const MAX_HOOKS = 10
const MAX_VIDEOS = 30
const SHEET_SLOT = (k: number) => -10 - k
const PART_SLOT = (k: number) => 100 + k
export const voSourceOf = (s: any) => (s && s.voSource === "aistudio" ? "aistudio" : "flow")
export const audioModeOf = (s: any) => (voSourceOf(s) === "flow" ? "veo" : (s && s.audioMode) || "mix")
const speechOf = (s: any) => ST.speechOf(s)
export const videosFor = (s: any, item: any) => Math.max(1, Math.min(MAX_VIDEOS, Number(item.videos) || Number(s.videosPerProduct) || 1))
export const platformsOf = (s: any): string[] => (s.platform === "both" ? ["tiktok", "shopee"] : [s.platform || "tiktok"])
export const langOf = (s: any, item: any) => item.language || (isAmazon(item.url) && s.amazonLanguage) || s.language || "Indonesia"
export const MAX_DURATION = 60
export const durOf = (s: any, item: any) => Math.max(P.MIN_CLIP, Math.min(MAX_DURATION, Math.round(Number(item.duration || s.duration) || 20)))
export const flowLimit = (s: any) => (s && s.genEngine === "nexabot" ? NEXABOT_MAX : FLOW_MAX)
/** The longest clip of a sequence: "Panjang klip maks", never longer than one generate can be. */
export const clipMaxOf = (s: any) => Math.min(Number(s && s.flowMaxClip) || 10, flowLimit(s))
/** Storyboard full while the video fits one generate; a longer one is made of parts (15 s = 10 + 5). */
export const formatForDuration = (fmt: string, dur: number, s: any) => (dur <= (fmt === "sequence" ? clipMaxOf(s) : flowLimit(s)) ? "full" : fmt === "scene" ? "scene" : "sequence")
const angleOfItem = (item: any) => item && (item.angle || (item.script && item.script.angle))
const SHARED_FRAME = ["podcast", "seminar"]
const sharesFrame = (item: any) => SHARED_FRAME.includes(angleOfItem(item) || "")
export const silentOf = (s: any, item: any) => !!(s && (["asmr", "spill"].includes(angleOfItem(item) || "") || (s.mirrorTalk === false && angleOfItem(item) === "mirror") || (s.fashionTalk !== true && (angleOfItem(item) === "tryon" || angleOfItem(item) === "flatlay"))))
export const spokenSettings = (s: any, item: any) => (item && s && s.voSource === "aistudio" && ST.onCamera(angleOfItem(item), s.talent, s.speech ? speechOf(s) : undefined) ? { ...s, voSource: "flow" } : s)
/** The people of this video never talk and there is no voice-over (Talking / VO off, ASMR, spill, or a script without
 * words). The switch decides also for a script written while it was on: its lines are not used. */
export const mutedOf = (s: any, item: any): boolean => !!(item && ((item.script && item.script.silent) || silentOf(s, item)))
const unvoiced = (scenes: any[]) => scenes.map((x) => ({ ...x, vo: "", expr: undefined }))
const scenesOf = (s: any, item: any): any[] => (mutedOf(s, item) ? unvoiced(item.script.scenes) : item.script.scenes)
const hooksToMake = (item: any, s: any) => ((item.script && item.script.hooks) || []).map((h: any, k: number) => ({ h, k })).filter((x: any) => (item.hookOn ? !!item.hookOn[x.k] : x.k < (s.hookVariants || 0)))

export function fitFormat(item: any, s: any): string {
  const dur = durOf(s, item)
  const want = formatForDuration(item.wantFormat || item.chosenFormat, dur, s)
  if (item.chosenFormat !== want) {
    item.chosenFormat = want
    item.formatWhy = want === "full" ? `durasi ${dur} dtk muat 1 klip: 1 storyboard + 1 video` : `durasi ${dur} dtk dibuat ${want === "scene" ? "per scene" : P.splitSeconds(dur, clipMaxOf(s)).join(" + ") + " dtk"} lalu digabung`
  }
  return item.chosenFormat
}

export function plan(item: any, s0: any): any {
  const s = spokenSettings(s0, item)
  fitFormat(item, s)
  const sc = scenesOf(s0, item)
  // a muted video never speaks, whatever the audio setting
  const speak = audioModeOf(s) === "veo" && !mutedOf(s0, item)
  const dur = durOf(s, item)
  if (item.chosenFormat === "scene") {
    const clips: number[] = P.sceneClips(sc, dur, clipMaxOf(s))
    const list = sc.map((x: any, i: number) => ({ slot: x.n, label: "Scene " + x.n, scene: x, clip: clips[i], photo: false }))
    if (!mutedOf(s0, item)) hooksToMake(item, s).forEach(({ h, k }: any) => { const scene = { ...sc[0], vo: h.vo, screen: h.screen }; list.push({ slot: 200 + k, label: "Hook " + String.fromCharCode(66 + k), scene, clip: clips[0], photo: false }) })
    if (sharesFrame(item)) { const first = list[0]; list.forEach((x: any) => { if (first && x !== first) x.frame = first.slot }) }
    return { kind: "scene", speak, list, shared: sharesFrame(item) }
  }
  const full = item.chosenFormat === "full"
  const oneSheet = full || sharesFrame(item)
  return {
    kind: "parts", full, oneSheet, speak,
    parts: P.planParts(sc, { duration: dur, ...(full ? { single: true, max: flowLimit(s) } : { max: clipMaxOf(s) }) })
      .map((pt: any) => ({ ...pt, sheet: SHEET_SLOT(oneSheet ? 0 : pt.part), video: PART_SLOT(pt.part) })),
  }
}

export function promptFor(item: any, s0: any, slot: number, kind: "image" | "video"): { prompt: string; clip?: number; aspect?: string } {
  const s = spokenSettings(s0, item)
  const muted = mutedOf(s0, item)
  const sc = scenesOf(s0, item)
  const baseContext = X.contextFor(item)
  const scriptSetting = String((item.script && item.script.setting) || "").trim()
  const rk = roomKeyOf(item)
  // the place the brain chose for this video; a script without one gets a real room of the product's kind of place
  const context = baseContext ? (scriptSetting ? { ...baseContext, setting: scriptSetting, _fromScript: true } : { ...baseContext, setting: dressSet(baseContext.setting, rk.key, rk.n) }) : baseContext
  const opt: any = { talent: s.talent, voiceGender: s.voiceGender, notes: item.notes, language: langOf(s, item), context, format: s.promptFormat === "text" ? "text" : "json" }
  opt.stage = ST.stageFor(angleOfItem(item), opt.context, { talent: s.talent, voiceGender: s.voiceGender, seed: item.id, roomKey: rk.key, roomN: rk.n, speech: muted ? "vo" : s.speech ? speechOf(s) : undefined })
  opt.setLock = ST.placeLock(opt.context, opt.stage)
  opt.angle = angleOfItem(item) || ""
  if (directOf(s, item)) opt.direct = true
  const own = item.prompts && item.prompts[kind + ":" + slot]
  const p = plan(item, s0)
  // the speech rule of a Nexabot clip reads the script: a muted video has none
  const ruled = muted ? { ...item, script: { ...item.script, silent: true } } : item
  // Mirror Selfie: the actions this prompt allows are the poses of its own scenes, not a fixed list
  const poses = (scenes: any[]) => { if (opt.angle === "mirror" && opt.context) opt.context = { ...opt.context, _poses: scenes.map((x: any) => P.safeAction(x.action).action).filter(Boolean) } }
  if (p.kind === "scene") {
    const x = p.list.find((y: any) => y.slot === slot)
    if (!x) throw new Error("Scene " + slot + " tidak ada di naskah")
    poses([x.scene])
    if (kind === "image") return { prompt: own || P.imagePrompt(item.facts, (x.frame ? p.list.find((y: any) => y.slot === x.frame) : x).scene, opt) }
    const vp = P.videoPrompt(item.facts, x.scene, { speak: p.speak, sharedFrame: !!p.shared, clip: x.clip, ...opt })
    if (s.genEngine === "nexabot") vp.prompt = PR.withRule(vp.prompt, PR.speechRule(s, ruled, [x.scene], p.speak, x.clip))
    return { prompt: own || vp.prompt, clip: x.clip }
  }
  if (kind === "image") {
    const pt = p.parts.find((y: any) => y.sheet === slot)
    if (!pt) throw new Error("Lembar storyboard " + slot + " tidak ada")
    const scenes = p.oneSheet ? sc : pt.scenes.map((n: number) => sc[n - 1])
    poses(scenes)
    // the planned seconds of every scene, printed on the panels
    const times: any = { total: p.parts.reduce((a: number, x: any) => a + x.clip, 0) }
    for (const x of p.parts) for (const sh of x.shots) times[sh.n] = { a: x.from + sh.a, b: x.from + sh.b }
    return { aspect: P.sheetLayout(scenes.length).aspect, prompt: own || P.sheetPrompt(item.facts, scenes, { all: sc, times, angle: item.angle, hookType: item.script.hookType, ...(p.oneSheet ? {} : { part: pt.part, of: pt.of }), ...opt }) }
  }
  const pt = p.parts.find((y: any) => y.video === slot)
  if (!pt) throw new Error("Part " + slot + " tidak ada")
  poses(pt.scenes.map((n: number) => sc[n - 1]))
  const vp = P.partVideoPrompt(item.facts, pt.scenes.map((n: number) => sc[n - 1]), { max: flowLimit(s), clip: pt.clip, speak: p.speak, ...opt })
  if (s.genEngine === "nexabot") vp.prompt = PR.withRule(vp.prompt, PR.speechRule(s, ruled, pt.scenes.map((n: number) => sc[n - 1]), p.speak, pt.clip))
  return { prompt: own || vp.prompt, clip: pt.clip }
}

export const captionFor = (s: any, item: any, p: string) =>
  C.buildCaption(item.facts, Object.assign({ hook: item.script.hook }, item.script.caption), { ctaStyle: item.ctaStyle, platform: ctaPlatform(p, item.url), language: langOf(s, item), market: s.market, amazon: isAmazon(item.url), affiliate: s.captionAffiliate && p !== "tiktok" ? item.affiliate : "", disclosure: s.disclosure, emoji: s.emoji, extraGeneral: s.extraHashtags, angle: item.angle })

// ---- Flowpilot side ------------------------------------------------------------------------------------------------------
export type EngineCtx = {
  pool: SessionPool
  settings: any
  root: string
  /** the character sheet of Talent "Orang": its own file for Flow, a smaller copy in memory for the brain */
  character?: { path: string; url: string }
  log: (line: string) => void
  step: (item: ProductItem, line: string) => void
  /** a running line (a counter) for the run bar: not logged, not saved */
  tick: (line: string) => void
  stopped: () => boolean
  save: () => Promise<void>
  /** the product folders this project has given out already (also of products removed since) */
  folders?: () => string[]
}

const slug = (t: string) => String(t || "produk").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "produk"
const folderName = (n: number, item: any) => String(n).padStart(2, "0") + "-" + slug(item.facts?.shortName || item.facts?.name || "produk") + (item.variant > 1 ? `-v${item.variant}` : "")
/** The product's folder in the project; given once, so it stays the same when other products are removed. */
export function productFolder(n: number, item: any, taken: string[] = []): string {
  if (item.folder) return item.folder
  const name = folderName(n, item), used = new Set(taken.map((x) => x.toLowerCase()))
  let free = name
  for (let i = 2; used.has(free.toLowerCase()); i++) free = `${name}-${i}`
  return (item.folder = free)
}
/** Everything a video is made from (photos, storyboard, clips, voices, fakta.json, naskah.json) is in here; the
 * product folder itself holds only the finished video and its caption. */
export const RECIPE = "recipe"
const stopCheck = (ctx: EngineCtx) => { if (ctx.stopped()) throw new Error("Dihentikan") }

async function saveData(ctx: EngineCtx, relative: string, dataUrl: string): Promise<string> {
  return invoke<string>("affiliate_save_file", { root: ctx.root, relative, base64: dataUrl, text: null })
}
async function saveText(ctx: EngineCtx, relative: string, text: string): Promise<string> {
  return invoke<string>("affiliate_save_file", { root: ctx.root, relative, base64: null, text })
}

/** The product photos as data URLs again, from the files saved when the product was understood. */
export async function loadPhotos(item: any): Promise<void> {
  if ((item.photoData && item.photoData.length) || !item.photoFiles || !item.photoFiles.length) return
  item.photoData = await Promise.all(item.photoFiles.map((path: string) => invoke<string>("affiliate_read_image", { path })))
}

/** The clean photos: the main one first (the photo the notes describe), then the ones that show only the product. */
export function orderedPhotos(item: any): { list: any[]; fallback: boolean } {
  const r: any = CO.refPhotos(item.photos)
  const rank = (p: any) => (p.main ? 0 : p.person ? 2 : 1)
  return { list: r.list.slice().sort((a: any, b: any) => rank(a) - rank(b)), fallback: !!r.fallback }
}
const photoDataOf = (item: any, max: number): string[] => orderedPhotos(item).list.slice(0, max).map((p: any) => (item.photoData || [])[(p.i || 1) - 1]).filter(Boolean)

/** Photos + context + angle + format (batch.js understandItem). */
export async function understand(ctx: EngineCtx, item: any, n: number, prev: any): Promise<void> {
  const s = ctx.settings
  const folder = productFolder(n, item, ctx.folders?.())
  await loadPhotos(item)
  if (!item.photoFiles || !item.photoFiles.length) {
    ctx.step(item, "mengunduh foto produk")
    const photos = await fetchPhotos(((item.reading && item.reading.images) || []) as string[], 4)
    if (!photos.length) throw new Error("Foto produk tidak bisa diunduh dari halaman")
    item.photoData = photos
    item.photoFiles = []
    for (let i = 0; i < photos.length; i++) item.photoFiles.push(await saveData(ctx, `${folder}/${RECIPE}/foto-${i + 1}.jpg`, photos[i]))
    item.photos = photos.map((_: string, i: number) => ({ i: i + 1, clean: true }))
  }
  if (s.readPhotos && item.photoData && item.photoData.length) {
    try {
      stopCheck(ctx)
      ctx.step(item, "membaca foto (stiker promo, label, warna)")
      const r: any = await V.readPhotos(s, item.photoData, ctx.log)
      for (const x of r.photos || []) { const p = item.photos[Number(x.i) - 1]; if (p) { p.clean = x.clean !== false; p.why = String(x.why || ""); p.person = x.person === true } }
      item.photos.forEach((p: any, i: number) => { p.main = i + 1 === r.main && p.clean })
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
  item.wantFormat = fmt.format
  item.chosenFormat = fmt.format
  item.formatWhy = fmt.why
  fitFormat(item, s)
  item.understood = true
}

// ---- store.js usedLines: lines of recent videos, never said again ---------------------------------------------------------
// (kept in localStorage like Affiauto's chrome.storage: a few hundred short strings)
const memRead = (key: string): string[] => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : [] } catch { return [] } }
const usedLines = () => memRead("flowpilot.affiliate.usedLines")
function rememberLines(lines: string[]): void {
  const add = Array.from(new Set((lines || []).map((x) => String(x || "").replace(/\s+/g, " ").trim()).filter((x) => x.split(" ").length >= 3)))
  if (!add.length) return
  const have = usedLines().filter((x) => !add.includes(x))
  localStorage.setItem("flowpilot.affiliate.usedLines", JSON.stringify(have.concat(add).slice(-400)))
}
/** batch.js scriptStale: the script no longer fits (talking mode, duration or format changed) → '' when it still fits. */
export function scriptStale(s: any, item: any): string {
  if (!item || !item.script || item.video || !item.scriptFor) return ""
  if (["mirror", "tryon", "flatlay", "asmr", "spill"].includes(item.angle || item.script.angle) && !!item.script.silent !== silentOf(s, item)) return silentOf(s, item) ? "mode bicara (sekarang tanpa bicara)" : "mode tanpa bicara (sekarang bicara)"
  const [d, f, c] = String(item.scriptFor).split(":")
  const now = scriptKey(s, item).split(":")
  if (d !== now[0]) return d + " dtk"
  if ((f === "full") !== (now[1] === "full")) return "format " + f
  return c && c !== now[2] ? "klip " + c + " dtk" : ""
}
/** What a script was written for: the duration, the format and the clips its scenes were spread over. */
function scriptKey(s: any, item: any): string {
  const dur = durOf(s, item)
  const fmt = formatForDuration(item.wantFormat || item.chosenFormat, dur, s)
  return `${dur}:${fmt}:${fmt === "sequence" ? P.splitSeconds(dur, clipMaxOf(s)).join("+") : dur}`
}

const shuffle = <T,>(list: readonly T[]): T[] => {
  const a = list.slice()
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}
const clock = (ms: number) => { const t = Math.floor(ms / 1000); return (t >= 60 ? `${Math.floor(t / 60)} mnt ` : "") + `${t % 60} dtk` }

/** What the script stage needs to know for one video (batch.js scriptItem). */
function scriptOptions(s: any, item: any, prevStyle: string | undefined, character: string): any {
  fitFormat(item, s)
  item.ctaStyle = C.pickCtaStyle(s.ctaStyle, (item.n || 1) + (item.variant || 1) - 1, prevStyle)
  if (item.ctaStyle === "cek" && (!s.ctaStyle || s.ctaStyle === "rotate")) { const c0 = X.contextFor(item); if (!/fashion|rumah|olahraga|otomotif/.test((c0 && c0.category) || "")) item.ctaStyle = "link" }
  if (item.ctaStyle === "cek" && !item.facts.facts.some((f: any) => /ukuran|dimensi|size|kapasitas/i.test(f.k + " " + f.v))) item.ctaStyle = "lembut"
  const full = item.chosenFormat === "full"
  const duration = durOf(s, item)
  item.facts.sales = S.salesOf(s, item)
  // Mirror Selfie with Talking / VO off (Try-on, Flat lay unless on; ASMR always): poses only, no words
  const silent = silentOf(s, item)
  const context = X.contextFor(item)
  return {
    images: (s.readPhotos ? photoDataOf(item, 1) : []).concat(character ? [character] : []), character: !!character,
    silent, usedLines: silent || s.lineMemory === false ? [] : usedLines().slice(-30), sales: item.facts.sales,
    // Mirror Selfie: the moves of this video, drawn anew every time a script is written; nothing of it is remembered
    choreo: item.angle === "mirror" ? ST.mirrorPlan(context, item.facts.name, { seed: Math.random(), face: s.talent === "dna", n: W.sceneCount(duration, { clipMax: full ? flowLimit(s) : clipMaxOf(s), perScene: item.chosenFormat === "scene" }) }) : null,
    affiliate: !!(s.captionAffiliate !== false && item.affiliate), ctaStyle: item.ctaStyle,
    duration, fitSeconds: duration, multiClip: !full,
    clipMax: full ? flowLimit(s) : clipMaxOf(s), perScene: item.chosenFormat === "scene",
    fillVoice: !silent && audioModeOf(spokenSettings(s, item)) === "veo", language: langOf(s, item), platform: ctaPlatform(platformsOf(s)[0], item.url),
    angle: item.angle, talent: s.talent, voiceGender: s.voiceGender, speech: speechOf(s), expressions: voSourceOf(spokenSettings(s, item)) === "aistudio" ? expressionTags(s) : [],
    hooks: Math.min(MAX_HOOKS, Number(s.hookVariants) || 0), context,
  }
}

/** The captions of a video from its script (again when its affiliate link came later). */
export function writeCaptions(s: any, item: any): void {
  item.captions = {}
  for (const p of platformsOf(s)) item.captions[p] = captionFor(s, item, p)
}

/**
 * Scripts + captions of the videos of one product, all written in ONE request to the brain. `made`: the product's
 * videos that have a script already; `prev`: the last video of the product before. done(i, error) after each video.
 */
export async function writeScripts(ctx: EngineCtx, items: any[], made: any[], prev: any, done: (i: number, error: string) => void): Promise<void> {
  const s = ctx.settings
  await loadPhotos(items[0])
  const siblings = made.filter((x) => x.script).map((x) => W.videoBrief(x.script))
  const taken = new Set(siblings.map((x: any) => x.focus))
  // a handful of sudut in a new order every time: written again, the same product starts from other ideas
  const sudut = shuffle(A.FOCUS.filter((f: any) => !taken.has(f[1]))).slice(0, Math.max(8, items.length * 2))
  const before = prev && prev.script ? [{ hook: prev.script.hook, angle: prev.script.angle, hookType: prev.script.hookType, sibling: false }] : []
  let style: string | undefined = prev && prev.ctaStyle
  // the story, the order of the shots and the GRWM day of each video: by chance, different ones inside one request
  const turn = Math.floor(Math.random() * 1e6)
  const list = items.map((item, i) => {
    item.photoData = items[0].photoData
    const o = scriptOptions(s, item, style, s.talent === "dna" ? ctx.character?.url || "" : "")
    style = item.ctaStyle
    return {
      ...o, story: W.storyPick(turn + i, { sales: !!o.sales }), plan: turn + i,
      grwm: item.angle === "grwm" ? W.grwmPick(turn + i, item.facts.name) : null, sudut, prev: before.length ? before : null, avoid: siblings.length ? before.concat(siblings) : null, prevHook: before[0] && before[0].hook, prevHookType: before[0] && before[0].hookType,
    }
  })
  const what = items.length > 1 ? `menulis ${items.length} konsep` : "menulis naskah"
  ctx.step(items[0], what)
  const t0 = Date.now()
  const timer = window.setInterval(() => ctx.tick(`${what} · ${clock(Date.now() - t0)}`), 1000)
  // several scripts in one answer: more room and more time for it
  const ask = async (system: string, user: any, images?: string[], count = 1) => {
    stopCheck(ctx)
    return (await askJSON(s, { system, user, maxTokens: 2400 * count, timeoutMs: 240000 + (count - 1) * 90000, log: ctx.log, ...(images ? { images } : {}) })).data
  }
  try {
    await W.writeScripts(ask, items[0].facts, list, (i: number, r: any) => {
      const item = items[i]
      if (r.error) { done(i, String((r.error as Error).message || r.error)); return }
      const hadScript = !!item.script
      item.script = r.script
      productFolder(item.n || 1, item, ctx.folders?.())
      item.report = r.report
      item.scriptState = r.state
      if (!r.script.silent && s.lineMemory !== false) rememberLines(r.script.scenes.map((x: any) => x.vo))
      item.scriptFor = scriptKey(s, item)
      // a script written again: the pictures, clips and voices of the old one are not used
      if (hadScript && !item.video) { item.media = {}; item.checks = {}; item.flowProject = null; item.prompts = {} }
      writeCaptions(s, item)
      item.approved = s.runMode === "full" && r.state === "ok"
      item.stage = r.state === "ok" ? "naskah" : "review"
      item.reason = r.state === "ok" ? "" : "Naskah masih ada temuan setelah 2 kali tulis ulang"
      done(i, "")
    })
  } finally {
    window.clearInterval(timer)
  }
}

const FLOW_OUT = /credit|kredit|quota|kuota|limit|habis|exhausted|insufficient/i

/** Nexabot API (Pengaturan → Generator → Nexabot): Nano Banana Pro pictures, Omni Flash 1.2 clips (Affiauto nexabot.js). */
async function nexabotGenerate(ctx: EngineCtx, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string, aspect = "9:16"): Promise<string> {
  stopCheck(ctx)
  const s = ctx.settings
  ctx.log(kind === "video" ? `Nexabot ${NX.VIDEO_MODEL}: membuat klip (bisa beberapa menit)…` : `Nexabot ${NX.IMAGE_MODEL}: membuat gambar…`)
  return invoke<string>("affiliate_nexabot", {
    kind, prompt: NX.promptText(prompt), refs: refs.filter(Boolean), startFrame: startFrame || null, aspect: aspect === "4:5" ? "3:4" : aspect,
    clip: clip ? Math.round(clip) : null, resolution: Number(s.nexabotRes) === 1080 ? 1080 : 720,
    output: `${outDir}\\${filename}.${kind === "video" ? "mp4" : "png"}`,
  })
}
const nexabotOn = (s: any) => s && s.genEngine === "nexabot"

// ---- batch.js flowPace + count: a pause between generates, a cap per hour, the batch credit budget -------------------
const FLOW_GAP: Record<string, number> = { off: 0, normal: 30000, pelan: 90000 }
const flowSent: number[] = []
let batchUsed = 0
/** Called when a run starts: the budget counts the generates of one batch. */
export const resetBudget = () => { batchUsed = 0 }
async function flowPace(ctx: EngineCtx, item: any): Promise<void> {
  const s = ctx.settings || {}
  if (s.genEngine === "nexabot") return
  const wait = async (until: number, what: string) => { while (Date.now() < until) { stopCheck(ctx); ctx.step(item, `${what} · ${Math.ceil((until - Date.now()) / 1000)} dtk`); await new Promise((r) => setTimeout(r, Math.min(1000, until - Date.now()))) } }
  const gap = FLOW_GAP[s.flowPace] != null ? FLOW_GAP[s.flowPace] : FLOW_GAP.normal
  const last = flowSent[flowSent.length - 1] || 0
  if (gap && last && Date.now() - last < gap) await wait(last + gap, "jeda antar generate Flow")
  const cap = Number(s.flowPerHour) || 0
  while (flowSent.length && Date.now() - flowSent[0] > 3600000) flowSent.shift()
  if (cap && flowSent.length >= cap) { ctx.log(`Batas ${cap} generate Flow per jam tercapai: menunggu sebelum generate berikutnya.`); await wait(flowSent[flowSent.length - cap] + 3600000, `batas ${cap} generate per jam`) }
  flowSent.push(Date.now())
}
function count(ctx: EngineCtx): void {
  const s = ctx.settings
  if (s.budgetOn && batchUsed + 1 > s.budget) throw new Error(`Anggaran generate batch habis (batas ${s.budget}, Pengaturan → Generator). Naikkan batasnya lalu Generate lagi.`)
  batchUsed += 1
}

/** A Flow profile that is busy with another automation task (Flow Generation, Motion Control, an earlier job). */
const FLOW_BUSY = /already has an automation task/i

/** Reuse Rust's shared flow_estimate_cost (bulk_project::estimate_bulk_video_credits) with no duplicate formula in TS. */
async function estimateFlowVideoCredits(model: string, quality: string, duration?: number): Promise<number> {
  const r = await tool<{ estimatedCreditsPerVideo?: number }>("flow_estimate_cost", {
    model,
    quality,
    video_count: 1,
    ...(duration ? { duration: Math.max(3, Math.min(10, Math.round(duration))) } : {}),
  }).catch(() => null)
  return typeof r?.estimatedCreditsPerVideo === "number" && r.estimatedCreditsPerVideo > 0
    ? r.estimatedCreditsPerVideo
    : 1
}

async function flowGenerate(ctx: EngineCtx, item: any, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string, minCredits?: number, aspect = "9:16"): Promise<string> {
  const s = ctx.settings
  await flowPace(ctx, item)
  count(ctx)
  // Nexabot (Pengaturan → Generator): Nano Banana Pro pictures and Omni Flash clips, like Affiauto's runFlow
  if (nexabotOn(s)) return nexabotGenerate(ctx, kind, prompt, refs, filename, outDir, clip, startFrame, aspect)
  for (;;) {
    stopCheck(ctx)
    const profile = await ctx.pool.nextProfile("flow")
    const quality = s.flowVideoQuality === "4k" ? "1080p" : `${s.flowVideoQuality || "720"}p`
    const model = s.flowVideoModel || "Omni 1.2 Flash"
    const reqCredits = minCredits != null
      ? minCredits
      : kind === "video"
        ? await estimateFlowVideoCredits(model, quality, clip)
        : 1
    try {
      const r: any = await tool("flow", {
        action: kind === "image" ? "generate_image" : "generate_video",
        prompt, reference_images: refs, output_dir: outDir, filename, profile_id: profile.id, aspect_ratio: aspect,
        min_credits: reqCredits,
        ...(item.flowProject && item.flowProject.profile === profile.id ? { project_url: item.flowProject.url } : {}),
        ...(kind === "video" ? { model, quality, ...(clip ? { duration: Math.max(3, Math.min(10, Math.round(clip))) } : {}) } : {}),
      })
      if (r.projectUrl) item.flowProject = { url: r.projectUrl, profile: profile.id }
      if (!r.path) throw new Error("Flow tidak mengembalikan file")
      ctx.pool.clearBusy("flow")
      return r.path as string
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (FLOW_BUSY.test(msg)) {
        // another task holds this profile: the next active one, or a short wait when every profile is busy
        if (await ctx.pool.markBusy("flow", profile.id)) { ctx.log(`Flow ${profile.name} sedang dipakai tugas lain → profil Flow berikutnya`); item.flowProject = null; continue }
        ctx.pool.clearBusy("flow")
        ctx.log("Semua profil Flow sedang dipakai tugas lain (Flow Generation, Motion Control atau tugas sebelumnya): menunggu 30 dtk")
        for (let t = 30; t > 0; t--) { stopCheck(ctx); ctx.step(item, `menunggu profil Flow kosong · ${t} dtk`); await new Promise((r) => setTimeout(r, 1000)) }
        item.flowProject = null
        continue
      }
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
export async function downscaleUrl(dataUrl: string, max: number, quality: number): Promise<string> {
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const c = document.createElement("canvas")
  c.width = Math.round(bmp.width * k)
  c.height = Math.round(bmp.height * k)
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL("image/jpeg", quality)
}

/** One picture + its visual check, made again while the check fails (batch.js checkedImage, max Pengaturan retries). */
async function checkedImage(ctx: EngineCtx, item: any, key: string, label: string, prompt: string, refs: string[], filename: string, outDir: string, sheet: boolean, minCredits?: number, aspect?: string): Promise<string> {
  const s = ctx.settings
  const productUrl = photoDataOf(item, 1)[0]
  // the saved person is compared too, where a person is in the picture at all
  const character = s.talent === "dna" && !["showcase", "flatlay"].includes(angleOfItem(item) || "") ? ctx.character?.url : undefined
  item.checks = item.checks || {}
  const tries = s.maxRetries ?? 2
  for (let attempt = 0; attempt <= tries; attempt++) {
    stopCheck(ctx)
    ctx.step(item, label + (attempt ? ` (ulang ${attempt})` : ""))
    const path = await flowGenerate(ctx, item, "image", prompt, refs, attempt ? `${filename}-${attempt}` : filename, outDir, undefined, undefined, minCredits, aspect)
    if (!s.visualCheck || !productUrl) return path
    let chk: any = null
    // a check that does not run is tried once more, then the picture is used and marked as not checked
    for (let k = 0; k < 2 && !chk; k++) try {
      stopCheck(ctx)
      ctx.step(item, `cek visual ${label.replace(/^membuat /, "")}${k ? " (ulang)" : ""}`)
      const made = await invoke<string>("affiliate_read_image", { path })
      chk = await V.compareScene(s, await downscaleUrl(productUrl, 768, 0.8), await downscaleUrl(made, sheet ? 1280 : 768, 0.8), ctx.log, { sheet, character })
    } catch (e) {
      if (ctx.stopped()) throw e
      const why = String((e as Error).message || e)
      ctx.log(`cek visual tidak jalan (${why})${k ? ", gambar dipakai dengan tanda belum dicek" : ", dicoba sekali lagi"}`)
      if (k) { item.checks[key] = { verdict: "belum", checks: [], why }; return path }
    }
    item.checks[key] = chk
    if (chk.verdict !== "gagal") return path
    ctx.log(`${label}: cek visual gagal (${(chk.checks || []).filter((c: any) => !c.ok).map((c: any) => c.k + " " + c.note).join(", ")})`)
  }
  throw new Error(`${label}: produk atau orang di gambar tetap berbeda setelah ${tries + 1} kali. Cek gambarnya, lalu matikan cek visual atau ulangi.`)
}

/** batch.js directOf: Nexabot straight from the product photos (no storyboard sheets or scene images). */
export const directOf = (s: any, item?: any) => !!(s && s.genEngine === "nexabot" && !s.noDirect && (s.nexabotDirect || (item ? item.chosenFormat === "scene" : s.format === "scene")))

/** The main product photo: one photo, one colour, the same one the script and the visual check use; none when every
 * photo has promo stickers. */
function productRefs(item: any): string[] {
  const r = orderedPhotos(item)
  if (r.fallback) return []
  return r.list.slice(0, 1).map((ph: any) => (item.photoFiles || [])[(ph.i || 1) - 1]).filter(Boolean)
}

/** batch.js flowKit: product refs, the saved character (Talent "Orang"), the podcast asker's sheet. */
async function flowKit(ctx: EngineCtx, item: any, n: number): Promise<{ refs: string[]; person: string | null; cast: string[]; outDir: string; folder: string }> {
  const s = ctx.settings
  const folder = productFolder(n, item, ctx.folders?.())
  const outDir = `${ctx.root}\\${folder}\\${RECIPE}`
  const refs = productRefs(item)
  if (!refs.length) throw new Error(CO.refPhotos(item.photos).fallback ? "Semua foto produk berstiker promo, jadi tidak dikirim ke Flow. Pakai link dengan foto bersih." : "Tidak ada foto produk untuk referensi")
  let person: string | null = null
  if (s.talent === "dna") {
    if (!ctx.character) throw new Error('Talent "Orang dari character sheet" butuh character sheet. Pilih di kartu Video, atau pakai Talent "Tangan saja".')
    // Flow gets the user's own file; nothing is copied
    person = ctx.character.path
  }
  const asker = await askerSheet(ctx, item, outDir)
  return { refs, person, cast: [person, asker].filter(Boolean) as string[], outDir, folder }
}

/** batch.js askerSheet: Podcast gets the asker's own character sheet, made once, attached to every image and clip. */
const ASKER_KEY = "image:asker"
async function askerSheet(ctx: EngineCtx, item: any, outDir: string): Promise<string | null> {
  const s = ctx.settings
  if (angleOfItem(item) !== "podcast") return null
  if (item.media && item.media[ASKER_KEY]) return item.media[ASKER_KEY]
  if (directOf(s, item)) {
    if (!item.askerWordsSaid) { item.askerWordsSaid = true; ctx.log(`${String(item.n).padStart(2, "0")} · podcast: karakter penanya tanpa gambar (Nexabot langsung dari foto), dijelaskan lewat kata di prompt video`) }
    return null
  }
  ctx.step(item, "character sheet penanya podcast")
  item.media = item.media || {}
  item.media[ASKER_KEY] = await flowGenerate(ctx, item, "image", ST.askerSheetPrompt(X.contextFor(item), { voiceGender: s.voiceGender, seed: item.id }), [], "karakter-penanya", outDir)
  await ctx.save()
  return item.media[ASKER_KEY]
}

const hookLetter = (k: number) => String.fromCharCode(66 + k)

/** Pictures + clips (batch.js produceVisuals with genImage / genVideo), then the videos (renderItemOnce). */
export async function produce(ctx: EngineCtx, item: any, n: number): Promise<void> {
  const s = ctx.settings
  const p = plan(item, s)
  const kit = await flowKit(ctx, item, n)
  const { refs: own, person, cast, outDir } = kit
  item.media = item.media || {}
  const m = item.media
  const imgOf = (slot: number) => m["image:" + slot] || m["sheet:" + slot]

  /** genImage: a scene image (after the first: the first scene's image as set reference) or a storyboard sheet. */
  const genImage = async (slot: number) => {
    const { prompt, aspect } = promptFor(item, s, slot, "image")
    const quality = s.flowVideoQuality === "4k" ? "1080p" : `${s.flowVideoQuality || "720"}p`
    const model = s.flowVideoModel || "Omni 1.2 Flash"
    if (p.kind === "scene") {
      const first = p.list.find((y: any) => y.slot < 200 && !y.photo) || p.list[0]
      const set = first && first.slot !== slot ? m["image:" + first.slot] : null
      const x = p.list.find((y: any) => y.slot === slot)
      const r = set ? { refs: PR.withSet(own, set, person || cast[0]), prompt: PR.withSetLine(prompt) } : { refs: PR.withCast(own, cast), prompt }
      const minCredits = await estimateFlowVideoCredits(model, quality, x ? x.clip : undefined)
      m["image:" + slot] = await checkedImage(ctx, item, "image:" + slot, `membuat gambar ${String(x ? x.label : "scene " + slot).toLowerCase()}`, r.prompt, r.refs, `scene-${slot}`, outDir, false, minCredits)
      return
    }
    const pt = p.parts.find((y: any) => y.sheet === slot)
    const minCredits = await estimateFlowVideoCredits(model, quality, pt ? pt.clip : undefined)
    m["sheet:" + slot] = await checkedImage(ctx, item, "sheet:" + slot, p.full ? "membuat storyboard full" : `membuat storyboard part ${pt.part}`, prompt, PR.withCast(own, cast), `storyboard-${pt.part}`, outDir, true, minCredits, aspect)
  }

  /** genVideo: direct (Nexabot from photos), a scene clip from its own image, or a part clip from its sheet. */
  const genVideo = async (slot: number) => {
    const vp = promptFor(item, s, slot, "video")
    const x = p.kind === "scene" ? p.list.find((y: any) => y.slot === slot) : null
    const pt = x ? null : p.parts.find((y: any) => y.video === slot)
    const label = x ? x.label : `Part ${pt.part}`
    const file = x ? (slot >= 200 ? `klip-hook${hookLetter(slot - 200)}` : `klip-${slot}`) : `part-${pt.part}`
    if (directOf(s, item)) {
      ctx.step(item, `video ${label.toLowerCase()} dari foto produk (${vp.clip} dtk)`)
      m["video:" + slot] = await flowGenerate(ctx, item, "video", vp.prompt, PR.directRefs(own, cast), file, outDir, vp.clip)
      return
    }
    if (x) {
      const img = imgOf(x.frame || slot)
      if (!img) throw new Error(x.frame ? `${x.label}: buat dulu gambar Scene ${x.frame} (frame awal semua klip)` : `${x.label}: buat gambarnya dulu`)
      ctx.step(item, `video ${x.label.toLowerCase()}`)
      // Frames to Video in Affiauto: the clip starts from the scene's own picture, nothing else attached
      m["video:" + slot] = await flowGenerate(ctx, item, "video", vp.prompt, [img], file, outDir, vp.clip, img)
      return
    }
    const sh = m["sheet:" + pt.sheet]
    if (!sh) throw new Error(`Part ${pt.part}: buat ${p.full ? "storyboard full" : "storyboard part-nya"} dulu`)
    ctx.step(item, `video part ${pt.part} (${vp.clip} dtk, scene ${pt.scenes.join(", ")})`)
    // Ingredients: the storyboard, the product photo, then the character sheet while there is room (3 at most)
    m["video:" + slot] = await flowGenerate(ctx, item, "video", vp.prompt, PR.withCast([sh, own[0]], cast, 2), file, outDir, vp.clip)
  }

  if (directOf(s, item)) {
    if (p.kind === "scene") {
      for (const x of p.list) {
        stopCheck(ctx)
        if (x.photo || m["video:" + x.slot]) continue
        await genVideo(x.slot); await ctx.save()
      }
    } else {
      for (const pt of p.parts) {
        stopCheck(ctx)
        if (m["video:" + pt.video]) continue
        await genVideo(pt.video); await ctx.save()
      }
    }
  } else if (p.kind === "scene") {
    for (const x of p.list) {
      stopCheck(ctx)
      if (x.photo || m["video:" + x.slot]) continue
      const fs = x.frame || x.slot
      // podcast / seminar: only scene 1 gets an image, every other clip starts from it
      if (!m["image:" + fs]) { await genImage(fs); await ctx.save() }
      await genVideo(x.slot); await ctx.save()
    }
  } else {
    // like the Flow storyboard workflow: every storyboard image first, then the part videos
    for (const pt of p.parts) {
      stopCheck(ctx)
      if (m["video:" + pt.video] || m["sheet:" + pt.sheet]) continue
      await genImage(pt.sheet); await ctx.save()
    }
    for (const pt of p.parts) {
      stopCheck(ctx)
      if (m["video:" + pt.video]) continue
      await genVideo(pt.video); await ctx.save()
    }
  }
  await produceVo(ctx, item, `${kit.folder}/${RECIPE}`)
  await renderVideo(ctx, item, p, outDir, `${ctx.root}\\${kit.folder}`)
  const plats = Object.keys(item.captions || {})
  for (const p0 of plats) {
    const c = item.captions[p0]
    await saveText(ctx, `${kit.folder}/${plats.length > 1 ? `caption-${p0}` : "caption"}.txt`, String((c && c.text) || c || "") + "\n")
  }
  item.stage = "jadi"
}

// ---- voice-over (batch.js voLines / genVo / produceVo, prod.js runVo / runVoAll) ------------------------------------
/** VO lines of a product: one per scene plus one per extra hook version; none when Veo speaks or the script is silent. */
export const voLines = (item: any, s0: any): { slot: number; label: string; text: string; expr: string }[] => {
  const s = spokenSettings(s0, item)
  if (voSourceOf(s) === "flow" || mutedOf(s0, item)) return []
  return item.script.scenes.map((x: any) => ({ slot: x.n, label: "Scene " + x.n, text: x.vo, expr: x.expr || "" }))
    .concat(item.chosenFormat === "scene" ? hooksToMake(item, s).map(({ h, k }: any) => ({ slot: 200 + k, label: "Hook " + hookLetter(k), text: h.vo, expr: "" })) : [])
    .filter((v: any) => String(v.text || "").trim())
}
const blobToDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b) })
const voFile = (v: { label: string }) => "vo/" + v.label.toLowerCase().replace(/\s+/g, "-").replace(/scene-(\d)$/, "scene-0$1") + ".wav"

/** Every VO clip of one product that is still missing: the scene lines in ONE AI Studio run, cut per scene at the
 * pauses; when that take cannot be cut, or for extra hooks and a single missing line, each line is made alone. */
async function produceVo(ctx: EngineCtx, item: any, folder: string): Promise<void> {
  const s = spokenSettings(ctx.settings, item)
  const vs = { ...s, language: langOf(s, item) }
  const m = item.media
  const job = (text: string, style: string) => ({ text, style, preset: s.voicePreset || "", voice: s.voice || "", maxRetries: s.maxRetries ?? 2 })
  const say = (t: string) => ctx.step(item, t)
  const keep = async (v: { slot: number; label: string }, blob: Blob) => { m["audio:" + v.slot] = await saveData(ctx, `${folder}/${voFile(v)}`, await blobToDataUrl(blob)) }
  const missing = voLines(item, s).filter((v) => v.slot < 200 && !m["audio:" + v.slot])
  if (missing.length >= 2) {
    stopCheck(ctx)
    ctx.step(item, "VO semua scene (1x AI Studio)")
    const t = VOT.oneTake(vs, item, missing)
    const full = await aiStudioVoice(ctx.pool, job(t.text, t.style), say, ctx.log)
    await saveData(ctx, `${folder}/vo/semua-scene.wav`, await blobToDataUrl(full)).catch(() => "")
    const parts: Blob[] | null = await splitAtPauses(full, missing.map((l) => VOT.words(l.text)))
    if (parts) {
      for (let k = 0; k < missing.length; k++) await keep(missing[k], parts[k])
      ctx.log(`VO ${missing.length} scene dibuat sekali jalan di AI Studio, dipotong per scene`)
      await ctx.save()
    } else ctx.log("VO sekali jalan tidak bisa dipotong per scene (jeda antar kalimat tidak jelas): tiap scene dibuat sendiri")
  }
  for (const v of voLines(item, s)) {
    stopCheck(ctx)
    if (m["audio:" + v.slot]) continue
    ctx.step(item, "VO " + v.label.toLowerCase())
    await keep(v, await aiStudioVoice(ctx.pool, job(VOT.voText(v.text, v.expr, vs), VOT.styleFor(vs, item)), say, ctx.log))
    await ctx.save()
  }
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

async function renderVideo(ctx: EngineCtx, item: any, p: any, outDir: string, home: string): Promise<void> {
  const s = spokenSettings(ctx.settings, item)
  const sc = scenesOf(ctx.settings, item)
  const m = item.media || {}
  const photos = orderedPhotos(item)
  const photoAt = async (i: number) => { const ph = photos.list[i]; const d = ph && item.photoData && item.photoData[(ph.i || 1) - 1]; return d ? toBlob(d) : null }
  const photo0 = await photoAt(0)
  const endOn = !!(s.endCard && photo0)
  const wm = wmFrom(s)
  // Storyboard full with Flow's own voice: kept whole when nothing is laid over it but a watermark
  if (item.chosenFormat === "full" && voSourceOf(s) === "flow" && !s.screenText && !s.subtitles) {
    const clip = m["video:" + p.parts[0].video]
    if (!clip) throw new Error("Video storyboard full belum ada")
    if (wm) {
      ctx.step(item, "memasang watermark")
      const r = await renderProduct(`${outDir}\\render`, [{ n: 1, label: "Video", video: clip, vo: null, planned: 0 }], null, { platform: s.safeZone, subtitles: false, audioMode: "veo", fit: s.fit, square: false, style: { ...STYLE_A, hook: s.hookStyle, talk: s.talkStyle }, wm, screenText: false, onProgress: (t: string) => t && ctx.step(item, t) })
      item.video = await invoke<string>("affiliate_concat", { clips: [r.final], output: `${home}\\video.mp4` })
      await dropRender(outDir)
    } else {
      ctx.step(item, "menyimpan video Flow apa adanya (tanpa render)")
      // the one clip IS the video: moved, not kept twice
      item.video = await invoke<string>("affiliate_move_file", { from: clip, to: `${home}\\video.mp4` })
      m["video:" + p.parts[0].video] = item.video
    }
    return
  }
  // voice-over from AI Studio (Pengaturan → Suara), unless the voice comes from the Flow clips or the video is silent
  const voOf = async (key: string, _text: string): Promise<Blob | null> => {
    if (voSourceOf(s) === "flow") return null
    const file = m["audio:" + key.replace(/^scene /, "")]
    return file ? toBlob(await invoke<string>("affiliate_read_audio", { path: file })) : null
  }
  const baseClips = async (hookSlot: number): Promise<any[]> => {
    if (p.kind === "scene") {
      const out: any[] = []
      for (const x of sc) {
        const slot = x.n === 1 && hookSlot ? hookSlot : x.n
        const v = m["video:" + slot]
        const hook = hookSlot && x.n === 1 ? item.script.hooks[hookSlot - 200] : null
        const screen = hookCaption(s, x, endOn, hook ? hook.screen : undefined)
        const line = hook ? hook.vo : x.vo
        if (!v && x.fn === "reveal" && s.realPhotoReveal && voSourceOf(s) !== "flow") { out.push({ n: x.n, photo: photo0, vo: await voOf("scene " + slot, line), screen, subtitleText: line, planned: 3 }); continue }
        if (!v) throw new Error(`Video scene ${slot} belum ada`)
        out.push({ n: x.n, video: v, vo: await voOf("scene " + slot, line), screen, subtitleText: line, planned: voSourceOf(s) === "flow" ? 0 : (p.list.find((y: any) => y.slot === slot) || {}).clip || 4 })
      }
      return out
    }
    const out: any[] = []
    for (const pt of p.parts) {
      const v = m["video:" + pt.video]
      if (!v) throw new Error(`Video part ${pt.part} belum ada`)
      const blobs: Blob[] = []
      for (const n of pt.scenes) { const b = await voOf("scene " + n, sc[n - 1].vo); if (b) blobs.push(b) }
      const { shots, span } = partShots(pt, sc, { screenText: s.screenText, scope: s.screenTextScope, endCard: endOn })
      out.push({ n: pt.part, label: p.full ? "Video" : `Part ${pt.part}/${pt.of}`, video: v, vo: blobs.length > 1 ? await joinAudio(blobs, 0.15) : blobs[0] || null, shots, span, subtitleText: pt.scenes.map((k: number) => sc[k - 1].vo).join(" "), planned: voSourceOf(s) === "flow" ? 0 : pt.clip })
    }
    return out
  }
  // Per scene with hook versions: video-hookA (the main hook), then video-hookB, C … (batch.js versions)
  const versions = [{ name: "video", hook: 0 }]
  if (item.chosenFormat === "scene" && !mutedOf(ctx.settings, item)) hooksToMake(item, s).forEach(({ k }: any) => versions.push({ name: "video-hook" + hookLetter(k), hook: 200 + k }))
  if (versions.length > 1) versions[0].name = "video-hookA"
  const cta = sc[sc.length - 1].screen || "Detail di link"
  item.outputs = []
  for (const ver of versions) {
    stopCheck(ctx)
    ctx.step(item, "render " + ver.name)
    const r = await renderProduct(`${outDir}\\render-${ver.name}`, await baseClips(ver.hook), endOn && photo0 ? { photo: photo0, cta } : null, {
      platform: s.safeZone, subtitles: !!s.subtitles, audioMode: audioModeOf(s), fit: s.fit, square: !!s.square,
      style: { ...STYLE_A, hook: s.hookStyle, talk: s.talkStyle }, wm, screenText: !!s.screenText,
      onProgress: (t: string) => t && ctx.step(item, t),
    })
    const out = await invoke<string>("affiliate_concat", { clips: [r.final], output: `${home}\\${ver.name}.mp4` })
    item.outputs.push(out)
    if (r.square) { const sq = await invoke<string>("affiliate_concat", { clips: [r.square], output: `${home}\\${ver.name}-1x1.mp4` }); if (!item.square) item.square = sq }
  }
  // the main version is what step Posting sends
  item.video = item.outputs[0]
  await dropRender(outDir)
}

/** The render's working files (up to twice the size of the video) are not needed once the video is there. */
const dropRender = (dir: string) => invoke("affiliate_drop_render", { dir }).catch(() => undefined)

/** Findings of the current script again (after the user edits a line in the review panel). */
export function recheck(item: any): any {
  if (!item.script) return null
  item.report = K.checkScript(item.script, item.facts, null, item.context)
  return item.report
}
