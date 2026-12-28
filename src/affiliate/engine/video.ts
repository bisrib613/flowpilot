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
import * as MEM from "./memory"
import { fetchPhotos } from "../reader"
import { getRuntime } from "../runtime"
import { wmFrom } from "../render/draw.js"
import { renderProduct } from "../render/merge"
import { join as joinAudio } from "../render/audio.js"
import { aiStudioVoice } from "../tts"
import * as VOT from "../knowledge/vo.js"
import { splitAtPauses } from "../render/audio.js"
import { saveSettings, type AffiliateSettings } from "../settings"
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
    // Clip length per part and Parts of the project's Technical tab
    flowMaxClip: input.clipMax,
    partCount: input.partCount,
    charLook: input.charLook,
    visualCheck: input.visualCheck,
    ctaStyle: input.ctaStyle,
    salesTalk: input.salesTalk,
    // "Only scripts with issues": the ones that pass are approved, Generate still makes them
    autoApprove: input.runMode === "auto",
    mirrorTalk: input.talk ?? true,
    fashionTalk: input.talk ?? false,
  }
}

// ---- adopted from batch.js -------------------------------------------------------------------------------------------
/** The longest clip one generate can make: 15 s in Flow (Pro) and on Nexabot; a Flow account without Pro ends at 10 s. */
const FLOW_MAX = 15
/** The shortest clip Flow makes. */
export const MIN_CLIP = 3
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
/** How long a video is made. Several videos of one product are one full clip each (15 s at most), like Affiauto. */
export const durOf = (s: any, item: any) => {
  const want = Math.max(MIN_CLIP, Math.min(MAX_DURATION, Math.round(Number(item.duration || s.duration) || 20)))
  return videosFor(s, item) > 1 ? Math.min(FLOW_MAX, want) : want
}
/** The longest clip of this account: learnt when Flow's slider ends earlier (flowAccountMax). */
export const flowLimit = (s: any) => (s && s.genEngine === "nexabot" ? FLOW_MAX : Math.max(MIN_CLIP, Math.min(FLOW_MAX, Number(s && s.flowAccountMax) || FLOW_MAX)))
/** The longest clip of a sequence: "Clip length per part", never longer than one generate can be. */
export const clipMaxOf = (s: any) => Math.min(Number(s && s.flowMaxClip) || 10, flowLimit(s))
/** Storyboard full while the video fits one generate; a longer one is made of parts. A chosen Sequence is also made of
 * parts when the video fits one clip but is longer than one part. */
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
  const lim = flowLimit(s)
  // the script as written is what is spoken: lines that take far longer than the one clip are made in parts instead
  let said = 0
  try { said = item.script?.scenes?.length ? W.scriptSeconds(item.script) : 0 } catch { said = 0 }
  const long = dur <= lim && said > lim + Math.max(2, lim * 0.2)
  const asked = formatForDuration(item.wantFormat || item.chosenFormat, dur, s)
  const want = long && asked === "full" ? "sequence" : asked
  if (item.chosenFormat !== want) {
    item.chosenFormat = want
    item.formatWhy = want === "full" ? `${dur} sec fits one clip` : long ? `the script takes about ${Math.round(said)} sec, longer than one clip` : `${dur} sec, made ${want === "scene" ? "per scene" : "in parts"} and merged`
  }
  return item.chosenFormat
}

export function plan(item: any, s0: any): any {
  const s = spokenSettings(s0, item)
  fitFormat(item, s)
  const sc = scenesOf(s0, item)
  // a muted video never speaks, whatever the audio setting
  const speak = audioModeOf(s) === "veo" && !mutedOf(s0, item)
  if (item.chosenFormat === "scene") {
    // a scene clip fits its line when the voice comes from Flow, else the 4 s the voice-over is laid over
    const clipOf = (scene: any) => (voSourceOf(s) === "flow" ? P.clipLen(P.sceneSeconds(scene) + 0.5, clipMaxOf(s)) : 4)
    const list = sc.map((x: any) => ({ slot: x.n, label: "Scene " + x.n, scene: x, clip: clipOf(x), photo: !!s.realPhotoReveal && x.fn === "reveal" && voSourceOf(s) !== "flow" }))
    if (!mutedOf(s0, item)) hooksToMake(item, s).forEach(({ h, k }: any) => { const scene = { ...sc[0], vo: h.vo, screen: h.screen }; list.push({ slot: 200 + k, label: "Hook " + String.fromCharCode(66 + k), scene, clip: clipOf(scene), photo: false }) })
    if (sharesFrame(item)) { const first = list.find((x: any) => !x.photo); list.forEach((x: any) => { x.photo = false; if (first && x !== first) x.frame = first.slot }) }
    return { kind: "scene", speak, list, shared: sharesFrame(item) }
  }
  const full = item.chosenFormat === "full"
  const oneSheet = full || sharesFrame(item)
  return {
    kind: "parts", full, oneSheet, speak,
    parts: P.planParts(sc, { duration: durOf(s, item), speak, ...(full ? { single: true, max: flowLimit(s) } : { max: clipMaxOf(s), count: Number(s.partCount) || 0 }) })
      .map((pt: any) => ({ ...pt, sheet: SHEET_SLOT(oneSheet ? 0 : pt.part), video: PART_SLOT(pt.part) })),
  }
}

/** The look rule on top of a prompt (JSON prompts get a look_rule key, text prompts a first line). */
const withLook = (prompt: string, rule: string) => {
  if (/^\s*\{/.test(prompt)) { try { return JSON.stringify({ look_rule: rule, ...JSON.parse(prompt) }, null, 2) } catch { /* not JSON */ } }
  return rule + "\n" + prompt
}
/** Every Flow / Nexabot prompt of a product. A person in a hijab: the wording says it stays on, no hair move is left (a
 * prompt the user wrote is left as it is). */
export function promptFor(item: any, s0: any, slot: number, kind: "image" | "video"): { prompt: string; clip?: number } {
  const r = basePrompt(item, s0, slot, kind)
  if (!ST.hijabOn(s0) || item.prompts?.[kind + ":" + slot]) return r
  return { ...r, prompt: withLook(ST.hijabText(r.prompt), ST.HIJAB_RULE) }
}
function basePrompt(item: any, s0: any, slot: number, kind: "image" | "video"): { prompt: string; clip?: number } {
  const s = spokenSettings(s0, item)
  const muted = mutedOf(s0, item)
  const sc = scenesOf(s0, item)
  const baseContext = X.contextFor(item)
  const rk = roomKeyOf(item)
  // the room of this video: the product's place as one real room and light, another one for each video of the product
  const context = baseContext ? { ...baseContext, setting: dressSet(baseContext.setting, rk.key, rk.n) } : baseContext
  const opt: any = { talent: s.talent, voiceGender: s.voiceGender, notes: item.notes, language: langOf(s, item), context, format: s.promptFormat === "text" ? "text" : "json" }
  opt.stage = ST.stageFor(angleOfItem(item), opt.context, { talent: s.talent, voiceGender: s.voiceGender, seed: item.id, roomKey: rk.key, roomN: rk.n, speech: muted ? "vo" : s.speech ? speechOf(s) : undefined })
  opt.setLock = ST.placeLock(opt.context, opt.stage)
  opt.angle = angleOfItem(item) || ""
  if (directOf(s, item)) opt.direct = true
  const own = item.prompts && item.prompts[kind + ":" + slot]
  const p = plan(item, s0)
  // the speech rule of a Nexabot clip reads the script: a muted video has none
  const ruled = muted ? { ...item, script: { ...item.script, silent: true } } : item
  if (p.kind === "scene") {
    const x = p.list.find((y: any) => y.slot === slot)
    if (!x) throw new Error("Scene " + slot + " is not in the script")
    if (kind === "image") return { prompt: own || P.imagePrompt(item.facts, (x.frame ? p.list.find((y: any) => y.slot === x.frame) : x).scene, opt) }
    const vp = P.videoPrompt(item.facts, x.scene, { speak: p.speak, sharedFrame: !!p.shared, clip: x.clip, ...opt })
    if (s.genEngine === "nexabot") vp.prompt = PR.withRule(vp.prompt, PR.speechRule(s, ruled, [x.scene], p.speak, x.clip))
    return { prompt: own || vp.prompt, clip: x.clip }
  }
  if (kind === "image") {
    const pt = p.parts.find((y: any) => y.sheet === slot)
    if (!pt) throw new Error("Storyboard sheet " + slot + " does not exist")
    const scenes = p.oneSheet ? sc : pt.scenes.map((n: number) => sc[n - 1])
    return { prompt: own || P.sheetPrompt(item.facts, scenes, { all: sc, angle: item.angle, hookType: item.script.hookType, ...(p.oneSheet ? {} : { part: pt.part, of: pt.of }), ...opt }) }
  }
  const pt = p.parts.find((y: any) => y.video === slot)
  if (!pt) throw new Error("Part " + slot + " does not exist")
  const vp = P.partVideoPrompt(item.facts, pt.scenes.map((n: number) => sc[n - 1]), { max: p.full ? flowLimit(s) : clipMaxOf(s), clip: pt.clip, speak: p.speak, ...opt })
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

/** The clean photos, in the order of the page (the photos the user left out are not clean). */
export function orderedPhotos(item: any): { list: any[]; fallback: boolean } {
  const r: any = CO.refPhotos(item.photos)
  return { list: r.list, fallback: !!r.fallback }
}
const photoDataOf = (item: any, max: number): string[] => orderedPhotos(item).list.slice(0, max).map((p: any) => (item.photoData || [])[(p.i || 1) - 1]).filter(Boolean)

/** Photos + context + angle + format (batch.js understandItem). */
export async function understand(ctx: EngineCtx, item: any, n: number, prev: any): Promise<void> {
  const s = ctx.settings
  const folder = productFolder(n, item, ctx.folders?.())
  await loadPhotos(item)
  if (!item.photoFiles || !item.photoFiles.length) {
    ctx.step(item, "downloading the product photos")
    const photos = await fetchPhotos(((item.reading && item.reading.images) || []) as string[], 4)
    if (!photos.length) throw new Error("The product photos could not be downloaded from the page")
    item.photoData = photos
    item.photoFiles = []
    for (let i = 0; i < photos.length; i++) item.photoFiles.push(await saveData(ctx, `${folder}/${RECIPE}/foto-${i + 1}.jpg`, photos[i]))
    item.photos = photos.map((_: string, i: number) => ({ i: i + 1, clean: true }))
  }
  if (s.readPhotos && item.photoData && item.photoData.length) {
    try {
      stopCheck(ctx)
      ctx.step(item, "reading the photos")
      const r: any = await V.readPhotos(s, item.photoData, ctx.log)
      for (const x of r.photos || []) { const p = item.photos[Number(x.i) - 1]; if (p) { p.clean = x.clean !== false; p.why = String(x.why || "") } }
      item.notes = r.notes
    } catch (e) { ctx.log(`the AI could not read the photos (${(e as Error).message}), all of them are used`) }
  }
  if (!item.photos.some((p: any) => p.clean)) item.photos[0].clean = true
  stopCheck(ctx)
  ctx.step(item, "understanding the product")
  item.context = await X.deriveContext(s, item.facts, item.notes, ctx.log)
  if (item.facts.sensitive && item.context.sensitive !== item.facts.sensitive) item.facts = { ...item.facts, sensitive: item.context.sensitive || null }
  const avail = F.availableAngles(item.facts, item.context)
  const want = item.angle || (s.angle && s.angle !== "auto" ? s.angle : "")
  const auto = want ? { angles: [] as string[], label: "" } : A.autoAngles(item.facts, item.context)
  item.angles = avail
  item.autoAngles = auto.angles.length ? auto.angles : undefined
  item.angle = want && avail.includes(want) ? want : auto.angles.length ? auto.angles[0] : avail.find((a: string) => A.isRotating(a) && (!prev || a !== prev.angle)) || avail[0]
  const fmt = item.format && item.format !== "auto" ? { format: item.format, why: "from the TXT line" } : s.format !== "auto" ? { format: s.format, why: "project setting" } : F.autoFormat(item.facts, item.context, { duration: durOf(s, item), max: flowLimit(s) })
  item.wantFormat = fmt.format
  item.chosenFormat = fmt.format
  item.formatWhy = fmt.why
  fitFormat(item, s)
  item.understood = true
}

/** batch.js scriptStale: the script no longer fits (talking mode, duration or format changed) → '' when it still fits. */
export function scriptStale(s: any, item: any): string {
  if (!item || !item.script || item.video || !item.scriptFor) return ""
  if (["mirror", "tryon", "flatlay", "asmr", "spill"].includes(item.angle || item.script.angle) && !!item.script.silent !== silentOf(s, item)) return silentOf(s, item) ? "a talking video (now silent)" : "a silent video (now talking)"
  // full, parts and per scene all fit a script of the same length
  const d = String(item.scriptFor).split(":")[0]
  return Number(d) !== durOf(s, item) ? d + " sec" : ""
}

const clock = (ms: number) => { const t = Math.floor(ms / 1000); return (t >= 60 ? `${Math.floor(t / 60)} min ` : "") + `${t % 60} sec` }

/** What the script stage needs to know for one video (batch.js scriptItem). sibs: the product's other videos. */
function scriptOptions(s: any, item: any, sibs: any[], prev: any): any {
  fitFormat(item, s)
  const last = sibs[sibs.length - 1]
  item.ctaStyle = last ? C.pickCtaStyle(s.ctaStyle, (item.n || 1) + (item.variant || 1) - 1, last.ctaStyle) : C.pickCtaStyle(s.ctaStyle, item.n || 1, prev && prev.ctaStyle)
  if (item.ctaStyle === "cek" && (!s.ctaStyle || s.ctaStyle === "rotate")) { const c0 = X.contextFor(item); if (!/fashion|rumah|olahraga|otomotif/.test((c0 && c0.category) || "")) item.ctaStyle = "link" }
  if (item.ctaStyle === "cek" && !item.facts.facts.some((f: any) => /ukuran|dimensi|size|kapasitas/i.test(f.k + " " + f.v))) item.ctaStyle = "lembut"
  const focusName = (x: any) => A.focusOf(x.focus)?.[1]
  const focus = A.focusOf(item.focus)
  // the shots of this product's other videos: a silent one has no hook line to tell them apart
  const brief = (x: any, sibling: boolean) => ({ hook: x.script.hook, angle: x.script.angle, hookType: x.script.hookType, focus: sibling ? focusName(x) : undefined, sibling, shots: sibling ? (x.script.scenes || []).map((sc: any) => sc.action).filter(Boolean).slice(0, 8) : undefined })
  const before = sibs.map((x) => brief(x, true)).concat(prev && prev.script && !sibs.includes(prev) ? [brief(prev, false)] : [])
  const full = item.chosenFormat === "full"
  const lim = flowLimit(s), dur = durOf(s, item)
  item.facts.sales = S.salesOf(s, item)
  // Mirror Selfie with Talking / VO off (Try-on, Flat lay unless on; ASMR always): poses only, no words
  const silent = silentOf(s, item)
  const context = X.contextFor(item)
  const hijab = ST.hijabOn(s)
  const spoken = spokenSettings(s, item)
  return {
    // another step plan, story and GRWM step than the videos made before (any product): videos stop sounding alike
    plan: W.planCount(item.angle) > 1 ? MEM.nextTurn("plan:" + item.angle) % W.planCount(item.angle) : 0,
    story: silent ? null : W.storyPick(MEM.nextTurn("story"), { sales: item.facts.sales }),
    grwm: item.angle === "grwm" ? W.grwmPick(MEM.nextTurn("grwm"), item.facts.name, { hijab }) : null,
    hijab, silent,
    images: s.readPhotos ? photoDataOf(item, 2) : [],
    // Mirror Selfie: this video's own moves, away from those of the product's other videos and of recent ones
    choreo: item.angle === "mirror" ? ST.mirrorPlan(context, item.facts.name, { seed: item.id + ":" + (item.variant || 1), avoid: sibs.flatMap((x) => (x.script && x.script.moves) || []).concat(MEM.usedMoves()), n: W.sceneCount(full ? Math.min(dur, lim) : dur), face: s.talent === "dna", hijab }).beats : null,
    usedLines: silent || s.lineMemory === false ? [] : MEM.usedLines().slice(-30), sales: item.facts.sales,
    affiliate: !!(s.captionAffiliate !== false && item.affiliate), ctaStyle: item.ctaStyle,
    duration: full ? Math.min(dur, lim) : dur, fitSeconds: full ? P.clipLen(Math.min(dur, lim), lim) : 0,
    fillVoice: full && audioModeOf(spoken) === "veo", language: langOf(s, item), platform: ctaPlatform(platformsOf(s)[0], item.url),
    angle: item.angle, talent: s.talent, voiceGender: s.voiceGender, speech: speechOf(s), expressions: voSourceOf(spoken) === "aistudio" ? expressionTags(s) : [],
    hooks: Math.min(MAX_HOOKS, Number(s.hookVariants) || 0), context,
    prev: before.length ? before : null, avoid: sibs.length ? before : null,
    video: sibs.length ? item.variant || sibs.length + 1 : 0, of: sibs.length ? videosFor(s, item) : 0, lockAngle: !!sibs.length,
    focus: focus ? { name: focus[1], about: focus[2] } : null,
    prevHook: prev?.script?.hook, prevHookType: prev?.script?.hookType,
  }
}

/** The captions of a video from its script (again when its affiliate link came later). */
export function writeCaptions(s: any, item: any): void {
  item.captions = {}
  for (const p of platformsOf(s)) item.captions[p] = captionFor(s, item, p)
}

/**
 * Scripts + captions of the videos of one product, one after the other: every video knows the ones before it, so its
 * format, point of view, hook and lines differ (batch.js nextVariant + scriptItem). `made`: the product's videos that have
 * a script already; `prev`: the last video of the product before. done(i, error) after each video.
 */
export async function writeScripts(ctx: EngineCtx, items: any[], made: any[], prev: any, done: (i: number, error: string) => void): Promise<void> {
  const s = ctx.settings
  await loadPhotos(items[0])
  const family = made.filter((x) => x.script)
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    stopCheck(ctx)
    item.photoData = items[0].photoData
    if (item.variant > 1 && !item.focus) {
      // unused formats of the product first, then the least used one; every video gets its own point of view
      const all: string[] = item.angles?.length ? item.angles : [item.angle]
      const chosen = item.autoAngles?.length ? item.autoAngles : item.angle && !A.isRotating(item.angle) ? [item.angle] : all.filter(A.isRotating)
      const next = A.nextAngle(chosen.length ? chosen : [item.angle], family.map((x) => ({ angle: x.angle, alt: x.script && x.script.angle, focus: x.focus })))
      item.angle = next.angle
      item.focus = next.focus
    }
    const what = items.length > 1 ? `writing script ${i + 1} of ${items.length}` : "writing the script"
    ctx.step(item === items[0] ? item : items[0], what)
    const t0 = Date.now()
    const timer = window.setInterval(() => ctx.tick(`${what} · ${clock(Date.now() - t0)}`), 1000)
    try {
      const ask = async (system: string, user: any, images?: string[]) => {
        stopCheck(ctx)
        return (await askJSON(s, { system, user, maxTokens: 2400, log: ctx.log, ...(images ? { images } : {}) })).data
      }
      const r: any = await W.writeScript(ask, item.facts, scriptOptions(s, item, family, prev))
      const hadScript = !!item.script
      item.script = r.script
      productFolder(item.n || 1, item, ctx.folders?.())
      item.report = r.report
      item.scriptState = r.state
      if (r.script.moves) MEM.rememberMoves(r.script.moves)
      if (!r.script.silent && s.lineMemory !== false) MEM.rememberLines(r.script.scenes.map((x: any) => x.vo))
      item.scriptFor = durOf(s, item) + ":" + item.chosenFormat
      // a script written again: the pictures, clips and voices of the old one are not used
      if (hadScript && !item.video) { item.media = {}; item.checks = {}; item.flowProject = null; item.prompts = {} }
      writeCaptions(s, item)
      item.approved = (s.runMode === "full" || !!s.autoApprove) && r.state === "ok"
      item.stage = r.state === "ok" ? "naskah" : "review"
      item.reason = r.state === "ok" ? "" : "The script still has issues after two rewrites"
      family.push(item)
      done(i, "")
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (/dihentikan/i.test(msg)) throw e
      done(i, msg)
    } finally {
      window.clearInterval(timer)
    }
  }
}

const FLOW_OUT = /credit|kredit|quota|kuota|limit|habis|exhausted|insufficient/i

/** Nexabot API (Pengaturan → Generator → Nexabot): Nano Banana Pro pictures, Omni Flash 1.2 clips (Affiauto nexabot.js). */
async function nexabotGenerate(ctx: EngineCtx, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string): Promise<string> {
  stopCheck(ctx)
  const s = ctx.settings
  ctx.log(kind === "video" ? `Nexabot ${NX.VIDEO_MODEL}: making a clip (can take a few minutes)…` : `Nexabot ${NX.IMAGE_MODEL}: making a picture…`)
  return invoke<string>("affiliate_nexabot", {
    kind, prompt: NX.promptText(prompt), refs: refs.filter(Boolean), startFrame: startFrame || null, aspect: "9:16",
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
  const wait = async (until: number, what: string) => { while (Date.now() < until) { stopCheck(ctx); ctx.step(item, `${what} · ${Math.ceil((until - Date.now()) / 1000)} sec`); await new Promise((r) => setTimeout(r, Math.min(1000, until - Date.now()))) } }
  const gap = FLOW_GAP[s.flowPace] != null ? FLOW_GAP[s.flowPace] : FLOW_GAP.normal
  const last = flowSent[flowSent.length - 1] || 0
  if (gap && last && Date.now() - last < gap) await wait(last + gap, "pause between Flow generates")
  const cap = Number(s.flowPerHour) || 0
  while (flowSent.length && Date.now() - flowSent[0] > 3600000) flowSent.shift()
  if (cap && flowSent.length >= cap) { ctx.log(`The limit of ${cap} Flow generates per hour is reached: waiting before the next one.`); await wait(flowSent[flowSent.length - cap] + 3600000, `limit of ${cap} generates per hour`) }
  flowSent.push(Date.now())
}
function count(ctx: EngineCtx): void {
  const s = ctx.settings
  if (s.budgetOn && batchUsed + 1 > s.budget) throw new Error(`The credit limit per batch is reached (${s.budget}, Settings → Generator). Raise it, then click Generate again.`)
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
    ...(duration ? { duration: Math.max(3, Math.min(FLOW_MAX, Math.round(duration))) } : {}),
  }).catch(() => null)
  return typeof r?.estimatedCreditsPerVideo === "number" && r.estimatedCreditsPerVideo > 0
    ? r.estimatedCreditsPerVideo
    : 1
}

async function flowGenerate(ctx: EngineCtx, item: any, kind: "image" | "video", prompt: string, refs: string[], filename: string, outDir: string, clip?: number, startFrame?: string, minCredits?: number): Promise<string> {
  const s = ctx.settings
  await flowPace(ctx, item)
  count(ctx)
  // Nexabot (Pengaturan → Generator): Nano Banana Pro pictures and Omni Flash clips, like Affiauto's runFlow
  if (nexabotOn(s)) return nexabotGenerate(ctx, kind, prompt, refs, filename, outDir, clip, startFrame)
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
        prompt, reference_images: refs, output_dir: outDir, filename, profile_id: profile.id, aspect_ratio: "9:16",
        min_credits: reqCredits,
        ...(item.flowProject && item.flowProject.profile === profile.id ? { project_url: item.flowProject.url } : {}),
        ...(kind === "video" ? { model, quality, ...(clip ? { duration: Math.max(3, Math.min(FLOW_MAX, Math.round(clip))) } : {}) } : {}),
      })
      if (r.projectUrl) item.flowProject = { url: r.projectUrl, profile: profile.id }
      if (!r.path) throw new Error("Flow returned no file")
      ctx.pool.clearBusy("flow")
      return r.path as string
    } catch (e) {
      const msg = String((e as Error).message || e)
      // Flow's own slider ends before the asked length (an account without Pro): learnt, and the video is planned again
      const end = kind === "video" && clip ? /duration\(\d+s\): verification mismatch \(shown=Some\((\d+)\)/.exec(msg) : null
      if (end && Number(end[1]) >= 5 && Number(end[1]) < clip!) throw Object.assign(new Error(`This Flow account makes clips of up to ${end[1]} sec, not ${clip} sec.`), { flowLimit: Number(end[1]) })
      if (FLOW_BUSY.test(msg)) {
        // another task holds this profile: the next active one, or a short wait when every profile is busy
        if (await ctx.pool.markBusy("flow", profile.id)) { ctx.log(`Flow ${profile.name} is busy with another task → next Flow profile`); item.flowProject = null; continue }
        ctx.pool.clearBusy("flow")
        ctx.log("Every Flow profile is busy with another task (Flow Generation, Motion Control or an earlier one): waiting 30 sec")
        for (let t = 30; t > 0; t--) { stopCheck(ctx); ctx.step(item, `waiting for a free Flow profile · ${t} sec`); await new Promise((r) => setTimeout(r, 1000)) }
        item.flowProject = null
        continue
      }
      if (FLOW_OUT.test(msg) && (await ctx.pool.skip("flow", profile.id))) {
        ctx.log(`Flow ${profile.name}: ${msg} → next Flow profile`)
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
async function checkedImage(ctx: EngineCtx, item: any, key: string, label: string, prompt: string, refs: string[], filename: string, outDir: string, sheet: boolean, minCredits?: number): Promise<string> {
  const s = ctx.settings
  const productUrl = photoDataOf(item, 1)[0]
  item.checks = item.checks || {}
  const tries = s.maxRetries ?? 2
  for (let attempt = 0; attempt <= tries; attempt++) {
    stopCheck(ctx)
    ctx.step(item, label + (attempt ? ` (retry ${attempt})` : ""))
    const path = await flowGenerate(ctx, item, "image", prompt, refs, attempt ? `${filename}-${attempt}` : filename, outDir, undefined, undefined, minCredits)
    if (!s.visualCheck || !productUrl) return path
    let chk: any = null
    // a check that does not run is tried once more, then the picture is used and marked as not checked
    for (let k = 0; k < 2 && !chk; k++) try {
      stopCheck(ctx)
      ctx.step(item, `checking ${label.replace(/^making the /, "")}${k ? " (again)" : ""}`)
      const made = await invoke<string>("affiliate_read_image", { path })
      chk = await V.compareScene(s, await downscaleUrl(productUrl, 768, 0.8), await downscaleUrl(made, sheet ? 1280 : 768, 0.8), ctx.log, { sheet })
    } catch (e) {
      if (ctx.stopped()) throw e
      const why = String((e as Error).message || e)
      ctx.log(`the picture check did not run (${why})${k ? ", the picture is used unchecked" : ", trying once more"}`)
      if (k) { item.checks[key] = { verdict: "belum", checks: [], why }; return path }
    }
    item.checks[key] = chk
    if (chk.verdict !== "gagal") return path
    ctx.log(`${label}: the picture check failed (${(chk.checks || []).filter((c: any) => !c.ok).map((c: any) => c.k + " " + c.note).join(", ")})`)
  }
  throw new Error(`${label}: the product in the picture still differs after ${tries + 1} tries. Turn off "Check images before making video" or try again.`)
}

/** batch.js directOf: Nexabot straight from the product photos (no storyboard sheets or scene images). */
export const directOf = (s: any, item?: any) => !!(s && s.genEngine === "nexabot" && !s.noDirect && (s.nexabotDirect || (item ? item.chosenFormat === "scene" : s.format === "scene")))

/** The product photos Flow gets: the clean ones, two at most (four when the clip is made straight from them); none when
 * every photo has promo stickers. */
function productRefs(item: any, max: number): string[] {
  const r = orderedPhotos(item)
  if (r.fallback) return []
  return r.list.slice(0, max).map((ph: any) => (item.photoFiles || [])[(ph.i || 1) - 1]).filter(Boolean)
}

/** batch.js flowKit: product refs, the saved character (Talent "Orang"), the podcast asker's sheet. */
async function flowKit(ctx: EngineCtx, item: any, n: number): Promise<{ refs: string[]; person: string | null; cast: string[]; outDir: string; folder: string }> {
  const s = ctx.settings
  const folder = productFolder(n, item, ctx.folders?.())
  const outDir = `${ctx.root}\\${folder}\\${RECIPE}`
  const refs = productRefs(item, directOf(s, item) ? 4 : 2)
  if (!refs.length) throw new Error(CO.refPhotos(item.photos).fallback ? "Every product photo has promo stickers or is skipped. Mark a clean photo as used in the Facts tab." : "There is no product photo to use")
  let person: string | null = null
  if (s.talent === "dna") {
    if (!ctx.character) throw new Error("Talent Person needs a character sheet. Choose one in the Video card, or use Hands only.")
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
    if (!item.askerWordsSaid) { item.askerWordsSaid = true; ctx.log(`${String(item.n).padStart(2, "0")} · podcast: the interviewer has no picture of their own (Nexabot straight from the photos) and is described in words`) }
    return null
  }
  ctx.step(item, "character sheet of the podcast interviewer")
  item.media = item.media || {}
  item.media[ASKER_KEY] = await flowGenerate(ctx, item, "image", ST.askerSheetPrompt(X.contextFor(item), { voiceGender: s.voiceGender, seed: item.id }), [], "karakter-penanya", outDir)
  await ctx.save()
  return item.media[ASKER_KEY]
}

const hookLetter = (k: number) => String.fromCharCode(66 + k)

/** Makes one video. When Flow's length slider ends earlier than planned, the limit is kept in the settings and the video
 * is planned again in parts (what was made for the long clip is not used). */
export async function produce(ctx: EngineCtx, item: any, n: number): Promise<void> {
  try { await produceOnce(ctx, item, n) } catch (e) {
    const limit = Number((e as { flowLimit?: number }).flowLimit)
    if (!limit) throw e
    ctx.log(`${(e as Error).message} Longer videos are made in parts from now on.`)
    ctx.settings.flowAccountMax = limit
    const rt = getRuntime()
    await saveSettings({ ...rt.settings(), flowAccountMax: limit }).then(rt.refresh).catch(() => undefined)
    item.prompts = {}
    item.media = Object.fromEntries(Object.entries(item.media || {}).filter(([k]) => /^(audio:|image:asker)/.test(k)))
    await produceOnce(ctx, item, n)
  }
}

/** Pictures + clips (batch.js produceVisuals with genImage / genVideo), then the videos (renderItemOnce). */
async function produceOnce(ctx: EngineCtx, item: any, n: number): Promise<void> {
  const s = ctx.settings
  const p = plan(item, s)
  const kit = await flowKit(ctx, item, n)
  const { refs: own, person, cast, outDir } = kit
  item.media = item.media || {}
  const m = item.media
  const imgOf = (slot: number) => m["image:" + slot] || m["sheet:" + slot]

  /** genImage: a scene image (after the first: the first scene's image as set reference) or a storyboard sheet. */
  const genImage = async (slot: number) => {
    const { prompt } = promptFor(item, s, slot, "image")
    const quality = s.flowVideoQuality === "4k" ? "1080p" : `${s.flowVideoQuality || "720"}p`
    const model = s.flowVideoModel || "Omni 1.2 Flash"
    if (p.kind === "scene") {
      const first = p.list.find((y: any) => y.slot < 200 && !y.photo) || p.list[0]
      const set = first && first.slot !== slot ? m["image:" + first.slot] : null
      const x = p.list.find((y: any) => y.slot === slot)
      const r = set ? { refs: PR.withSet(own, set, person || cast[0]), prompt: PR.withSetLine(prompt) } : { refs: PR.withCast(own, cast), prompt }
      const minCredits = await estimateFlowVideoCredits(model, quality, x ? x.clip : undefined)
      m["image:" + slot] = await checkedImage(ctx, item, "image:" + slot, `making the picture of ${String(x ? x.label : "scene " + slot).toLowerCase()}`, r.prompt, r.refs, `scene-${slot}`, outDir, false, minCredits)
      return
    }
    const pt = p.parts.find((y: any) => y.sheet === slot)
    const minCredits = await estimateFlowVideoCredits(model, quality, pt ? pt.clip : undefined)
    m["sheet:" + slot] = await checkedImage(ctx, item, "sheet:" + slot, p.full ? "making the storyboard" : `making the storyboard of part ${pt.part}`, prompt, PR.withCast(own, cast), `storyboard-${pt.part}`, outDir, true, minCredits)
  }

  /** genVideo: direct (Nexabot from photos), a scene clip from its own image, or a part clip from its sheet. */
  const genVideo = async (slot: number) => {
    const vp = promptFor(item, s, slot, "video")
    const x = p.kind === "scene" ? p.list.find((y: any) => y.slot === slot) : null
    const pt = x ? null : p.parts.find((y: any) => y.video === slot)
    const label = x ? x.label : `Part ${pt.part}`
    const file = x ? (slot >= 200 ? `klip-hook${hookLetter(slot - 200)}` : `klip-${slot}`) : `part-${pt.part}`
    if (directOf(s, item)) {
      ctx.step(item, `video ${label.toLowerCase()} from the product photo (${vp.clip} sec)`)
      m["video:" + slot] = await flowGenerate(ctx, item, "video", vp.prompt, PR.directRefs(own, cast), file, outDir, vp.clip)
      return
    }
    if (x) {
      const img = imgOf(x.frame || slot)
      if (!img) throw new Error(x.frame ? `${x.label}: the picture of scene ${x.frame} has to be made first` : `${x.label}: its picture has to be made first`)
      ctx.step(item, `video ${x.label.toLowerCase()}`)
      // Frames to Video in Affiauto: the clip starts from the scene's own picture, nothing else attached
      m["video:" + slot] = await flowGenerate(ctx, item, "video", vp.prompt, [img], file, outDir, vp.clip, img)
      return
    }
    const sh = m["sheet:" + pt.sheet]
    if (!sh) throw new Error(`Part ${pt.part}: its storyboard has to be made first`)
    ctx.step(item, `video part ${pt.part} (${vp.clip} sec, scenes ${pt.scenes.join(", ")})`)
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
    ctx.step(item, "voice-over of every scene")
    const t = VOT.oneTake(vs, item, missing)
    const full = await aiStudioVoice(ctx.pool, job(t.text, t.style), say, ctx.log)
    await saveData(ctx, `${folder}/vo/semua-scene.wav`, await blobToDataUrl(full)).catch(() => "")
    const parts: Blob[] | null = await splitAtPauses(full, missing.map((l) => VOT.words(l.text)))
    if (parts) {
      for (let k = 0; k < missing.length; k++) await keep(missing[k], parts[k])
      ctx.log(`voice-over of ${missing.length} scenes made in one take`)
      await ctx.save()
    } else ctx.log("the one-take voice-over could not be cut per scene: each scene is made alone")
  }
  for (const v of voLines(item, s)) {
    stopCheck(ctx)
    if (m["audio:" + v.slot]) continue
    ctx.step(item, "voice-over " + v.label.toLowerCase())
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
    if (!clip) throw new Error("The video clip is not there yet")
    if (wm) {
      ctx.step(item, "adding the watermark")
      const r = await renderProduct(`${outDir}\\render`, [{ n: 1, label: "Video", video: clip, vo: null, planned: 0 }], null, { platform: s.safeZone, subtitles: false, audioMode: "veo", fit: s.fit, square: false, style: { ...STYLE_A, hook: s.hookStyle, talk: s.talkStyle }, wm, screenText: false, onProgress: (t: string) => t && ctx.step(item, t) })
      item.video = await invoke<string>("affiliate_concat", { clips: [r.final], output: `${home}\\video.mp4` })
      await dropRender(outDir)
    } else {
      ctx.step(item, "saving the Flow video as it is")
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
        if (!v) throw new Error(`The clip of scene ${slot} is not there yet`)
        out.push({ n: x.n, video: v, vo: await voOf("scene " + slot, line), screen, subtitleText: line, planned: voSourceOf(s) === "flow" ? 0 : (p.list.find((y: any) => y.slot === slot) || {}).clip || 4 })
      }
      return out
    }
    const out: any[] = []
    for (const pt of p.parts) {
      const v = m["video:" + pt.video]
      if (!v) throw new Error(`The clip of part ${pt.part} is not there yet`)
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
