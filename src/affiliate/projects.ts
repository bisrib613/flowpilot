// Affiliate projects: one project = one batch (Affiauto's "proyek"). Inputs of step ① live here; the steps ② and ③
// add progress, results and posts in later phases (docs/rencana-affiliate.md).
import { invoke } from "@tauri-apps/api/core"

export type ProjectKind = "video" | "image"
export type ProjectStep = "input" | "produce" | "post"

/** What step ① (Masukkan) holds. Choices are Affiauto's; filled in by the input step (Fase 4). */
export type ProjectInput = {
  links: string
  talent: "hands" | "dna"
  characterId: string
  angle: string
  duration: number
  platform: "tiktok" | "shopee" | "both"
  format: string
  videosPerProduct: number
  hookVariants: number
  language: "Indonesia" | "Malaysia" | "English"
  speech: "mix" | "vo" | "talk"
  runMode: "review" | "full"
  /** "Talking / VO" for mirror, try-on and flat lay (Affiauto mirrorTalk / fashionTalk); unset = Affiauto's default */
  talk?: boolean
}

/** One video of the project: a link line (Affiauto TXT columns) and what was read from its page. A product with several
 * videos has one item per video: the first carries the link line, the others point to it with `root`. */
export type ProductItem = {
  key: string
  url: string
  /** the affiliate link of the TXT column */
  affiliate: string
  /** the affiliate link Flowpilot made (Shopee Custom Link, Amazon tag) or the pasted short link itself */
  affLink?: string
  /** 2nd, 3rd … video of a product: the key of the product's first item */
  root?: string
  /** which video of its product this is (1, 2, 3 …) */
  variant?: number
  /** a new one every time the product is added: rooms and other picks start fresh, not from the link */
  seed?: string
  /** on the first item: how many videos the product was split into */
  made?: number
  angle: string
  duration: number
  language: string
  format: string
  videos: number
  status: "new" | "reading" | "read" | "error"
  error?: string
  /** Affiauto's page reading ({ name, description, specs, variants, images, … }) */
  reading?: Record<string, unknown>
  /** Affiauto's fact sheet (knowledge facts.buildFacts) */
  facts?: Record<string, unknown>
  /** results of step ② and ③, filled by the engine */
  result?: Record<string, unknown>
  /** a product from the TikTok showcase (no page link): its name, Product ID and price; the TikTok upload puts this
   * very product in the yellow basket */
  etalase?: { id: string; name: string; price: string }
}

/** Per-platform options of step ③, with Affiauto's defaults (panel.js ttPlan / ytPlan / pinPlan, fbweb DEFAULT_PLAN). */
export type PlatformOpts = {
  tiktok: { gap: number; perDay: number; privacy: string; product: boolean; aiLabel: boolean; disclose: boolean; sound: boolean; soundOwn: boolean; soundQuery: string }
  youtube: { gap: number; perDay: number; altered: boolean }
  pinterest: { gap: number; perDay: number; board: string; withLink: boolean }
  facebook: { product: boolean; withLink: boolean; music: boolean; musicOwn: boolean; musicQuery: string; musicQuiet: boolean }
}
export const DEFAULT_PLATFORM: PlatformOpts = {
  tiktok: { gap: 180, perDay: 3, privacy: "everyone", product: false, aiLabel: true, disclose: true, sound: false, soundOwn: false, soundQuery: "" },
  youtube: { gap: 180, perDay: 3, altered: true },
  pinterest: { gap: 180, perDay: 5, board: "", withLink: true },
  facebook: { product: true, withLink: true, music: false, musicOwn: false, musicQuery: "", musicQuiet: true },
}
export type PostingChoice = { dests: string[]; mode: "now" | "schedule" | "draft"; gap: number; perDay: number; auto: boolean; platform?: Partial<{ [K in keyof PlatformOpts]: Partial<PlatformOpts[K]> }> }
export const DEFAULT_POSTING: PostingChoice = { dests: [], mode: "schedule", gap: 60, perDay: 6, auto: false }
/** One platform's options: the saved ones over Affiauto's defaults. */
export const platformOf = <K extends keyof PlatformOpts>(choice: PostingChoice, key: K): PlatformOpts[K] => ({ ...DEFAULT_PLATFORM[key], ...((choice.platform && choice.platform[key]) || {}) }) as PlatformOpts[K]

export type ProjectSummaryCounts = { products?: number; done?: number; posted?: number; scheduled?: number }

export type Project = {
  id: string
  name: string
  kind: ProjectKind
  step: ProjectStep
  createdAt: number
  updatedAt: number
  input: ProjectInput
  products: ProductItem[]
  /** character sheet / talent photo (downscaled JPEG data URL) */
  character?: string
  /** Post Aff (picture posts): config, products, post library, history (engine/postaff.ts) */
  postAff?: { cfg: any; products: any[]; posts: any[]; history: string[] }
  /** influencer avatar for Post Aff (downscaled JPEG data URL) */
  avatar?: string
  /** step ③ choices: destinations (Dest keys), mode, schedule, and "Langsung posting setelah jadi" (off by default) */
  posting?: PostingChoice
  summary: ProjectSummaryCounts
}

export type ProjectListItem = {
  id: string
  name: string
  kind: ProjectKind
  updatedAt: number
  summary: ProjectSummaryCounts | null
}

export const DEFAULT_INPUT: ProjectInput = {
  links: "",
  talent: "hands",
  characterId: "",
  angle: "auto",
  duration: 20,
  platform: "both",
  format: "auto",
  videosPerProduct: 1,
  hookVariants: 1,
  language: "Indonesia",
  speech: "vo",
  runMode: "review",
}

export function newProjectId(now = Date.now()): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)
  return `p_${now.toString(36)}_${rand}`
}

export function defaultProjectName(now = new Date()): string {
  return `Proyek ${now.toLocaleDateString("id-ID", { day: "numeric", month: "short" })} ${now.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}`
}

export function createProject(kind: ProjectKind, from?: Pick<Project, "input" | "name">, now = Date.now()): Project {
  return {
    id: newProjectId(now),
    name: from ? `${from.name} (salinan)` : defaultProjectName(new Date(now)),
    kind,
    step: "input",
    createdAt: now,
    updatedAt: now,
    input: { ...DEFAULT_INPUT, ...(from ? from.input : {}) },
    products: [],
    summary: {},
  }
}

/** One line for the project list, e.g. "Video · 12 produk · 9 jadi · 3 terposting". */
export function describeProject(item: Pick<ProjectListItem, "kind" | "summary">): string {
  const s = item.summary || {}
  const parts = [item.kind === "image" ? "Gambar" : "Video"]
  if (s.products) parts.push(`${s.products} produk`)
  if (s.done) parts.push(item.kind === "image" ? `${s.done} post` : `${s.done} jadi`)
  if (s.scheduled) parts.push(`${s.scheduled} terjadwal`)
  if (s.posted) parts.push(`${s.posted} terposting`)
  if (parts.length === 1) parts.push("belum dimulai")
  return parts.join(" · ")
}

export async function listProjects(): Promise<ProjectListItem[]> {
  const rows = await invoke<ProjectListItem[]>("affiliate_projects_list")
  return rows.map((row) => ({ ...row, kind: row.kind === "image" ? "image" : "video" }))
}

export async function loadProject(id: string): Promise<Project> {
  const raw = await invoke<Partial<Project>>("affiliate_project_load", { id })
  return {
    ...createProject(raw.kind === "image" ? "image" : "video"),
    ...raw,
    id,
    input: { ...DEFAULT_INPUT, ...(raw.input || {}) },
    products: Array.isArray(raw.products) ? raw.products : [],
    summary: raw.summary || {},
  }
}

export async function saveProject(project: Project): Promise<void> {
  const products = project.products || []
  // what went out, per post and destination: Post Aff keeps it on post.sent, videos on result.posts
  const states: string[] = project.kind === "image"
    ? (project.postAff?.posts || []).flatMap((p: any) => Object.values(p.sent || {}).map((x: any) => String(x && x.state)))
    : products.flatMap((p) => Object.values(((p.result as any)?.posts) || {}).map((x: any) => String(x && x.state)))
  const summary: ProjectSummaryCounts = {
    ...project.summary,
    products: project.kind === "image" ? (project.postAff?.products || []).length : products.filter((p) => !p.root).length,
    done: project.kind === "image" ? (project.postAff?.posts || []).length : products.filter((p) => p.result && (p.result as { video?: string }).video).length,
    posted: states.filter((x) => x === "terkirim").length,
    scheduled: states.filter((x) => x === "terjadwal" || x === "antre").length,
  }
  await invoke("affiliate_project_save", { id: project.id, project: { ...project, summary, updatedAt: Date.now() } })
}

/** Merges parsed link rows into the product list: known products keep their reading, removed lines disappear. */
export function mergeProducts(current: ProductItem[], rows: { url: string; key: string; affiliate: string; angle: string; duration: number; language: string; format: string; videos: number }[]): ProductItem[] {
  const byKey = new Map(current.map((p) => [p.key, p]))
  const fromLinks = rows.map((r) => {
    const old = byKey.get(r.key)
    const line = { url: r.url, affiliate: r.affiliate, angle: r.angle, duration: r.duration, language: r.language, format: r.format, videos: r.videos }
    // the product's other videos stay right behind it
    return old
      ? [{ ...old, ...line }, ...current.filter((p) => p.root === r.key).map((p) => ({ ...p, ...line }))]
      : [{ key: r.key, ...line, variant: 1, seed: newSeed(), status: "new" as const }]
  }).flat()
  // showcase products have no link line: they stay until removed with their own button
  return [...fromLinks, ...current.filter((p) => p.etalase)]
}

const newSeed = () => Math.random().toString(36).slice(2, 10)

/** One video taken out of the list. When it was the product's first item, the next video carries the link line on. */
export function removeProduct(products: ProductItem[], key: string): ProductItem[] {
  const gone = products.find((p) => p.key === key)
  const rest = products.filter((p) => p.key !== key)
  const heir = gone && !gone.root ? rest.find((p) => p.root === key) : undefined
  return heir ? rest.map((p) => (p === heir ? { ...p, key, root: undefined, made: gone!.made } : p)) : rest
}

/** The link lines of the products (TXT columns), as the user can edit them again. */
export function linesOf(products: ProductItem[]): string {
  return products.filter((p) => !p.etalase && !p.root)
    .map((p) => [p.url, p.affiliate, p.angle, p.duration || "", p.language, p.format, p.videos ? `video=${p.videos}` : ""].filter((x, i) => i === 0 || x).join(" | "))
    .join("\n")
}

/** What a video inherits from the product's first one: everything read and understood, nothing made. */
const SHARED = ["understood", "photoFiles", "photos", "notes", "context", "facts", "angle", "chosenFormat", "formatWhy"]

/**
 * The product's items for `want` videos. Only a changed number adds or removes videos (one deleted by the user stays
 * deleted); a video that is already made is never removed.
 */
export function splitVideos(products: ProductItem[], rootKey: string, want: number): ProductItem[] {
  const root = products.find((p) => p.key === rootKey)
  if (!root || root.made === want) return products
  const family = products.filter((p) => p.key === rootKey || p.root === rootKey)
  const extra = family.filter((p) => p.root && !(p.result as any)?.video).slice(-Math.max(0, family.length - want))
  const drop = new Set(family.length > want ? extra.map((p) => p.key) : [])
  const result = Object.fromEntries(SHARED.filter((k) => (root.result as any)?.[k] !== undefined).map((k) => [k, (root.result as any)[k]]))
  const top = Math.max(...family.map((p) => p.variant || 1))
  const add = Array.from({ length: Math.max(0, want - (root.made ?? family.length)) }, (_, i): ProductItem => {
    const variant = top + i + 1
    return { ...root, key: `${rootKey}#v${variant}`, root: rootKey, variant, made: undefined, error: undefined, result: { ...result } }
  })
  const last = family[family.length - 1]
  return products.flatMap((p) => {
    const own = p.key === rootKey ? { ...p, made: want } : p
    return [...(drop.has(p.key) ? [] : [own]), ...(p === last ? add : [])]
  })
}

/** The list with the number of each product and the label of each video ("02", "02 · video 3"). */
export function numbered(products: ProductItem[]): { p: ProductItem; n: number; label: string }[] {
  const count = new Map<string, number>()
  for (const p of products) count.set(p.root || p.key, (count.get(p.root || p.key) || 0) + 1)
  const order = Array.from(count.keys())
  return products.map((p) => {
    const n = order.indexOf(p.root || p.key) + 1
    return { p, n, label: String(n).padStart(2, "0") + (p.root || count.get(p.key)! > 1 ? ` · video ${p.variant || 1}` : "") }
  })
}

export async function deleteProject(id: string): Promise<void> {
  await invoke("affiliate_project_delete", { id })
}

/** A TikTok showcase product as a project product: name, price and photo are its facts (Affiauto etalaseItem). */
export function etalaseProduct(p: { id: string; name: string; price: string; img: string; thumb?: string }, defaults: { angle: string; duration: number; language: string; format: string; videos: number }, facts: Record<string, unknown>): ProductItem {
  const name = String(p.name || "").trim().replace(/\s+/g, " ").slice(0, 255)
  return {
    key: `etalase:${p.id || name}`,
    url: "",
    affiliate: "",
    ...defaults,
    variant: 1,
    seed: newSeed(),
    status: "read",
    etalase: { id: String(p.id || ""), name, price: String(p.price || "") },
    reading: { site: "Etalase TikTok", host: "tiktok.com", name, price: p.price || "", images: [p.img || p.thumb].filter(Boolean), specs: p.id ? [["Product ID", String(p.id)]] : [], description: "" },
    facts,
  }
}
