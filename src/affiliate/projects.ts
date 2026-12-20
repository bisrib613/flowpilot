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
}

/** One product of the project: a link line (Affiauto TXT columns) and what was read from its page. */
export type ProductItem = {
  key: string
  url: string
  affiliate: string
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
}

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
  if (s.done) parts.push(`${s.done} jadi`)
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
  const summary: ProjectSummaryCounts = {
    ...project.summary,
    products: products.length,
    done: products.filter((p) => p.result && (p.result as { video?: string }).video).length || project.summary.done,
  }
  await invoke("affiliate_project_save", { id: project.id, project: { ...project, summary, updatedAt: Date.now() } })
}

/** Merges parsed link rows into the product list: known products keep their reading, removed lines disappear. */
export function mergeProducts(current: ProductItem[], rows: { url: string; key: string; affiliate: string; angle: string; duration: number; language: string; format: string; videos: number }[]): ProductItem[] {
  const byKey = new Map(current.map((p) => [p.key, p]))
  return rows.map((r) => {
    const old = byKey.get(r.key)
    const line = { url: r.url, affiliate: r.affiliate, angle: r.angle, duration: r.duration, language: r.language, format: r.format, videos: r.videos }
    return old ? { ...old, ...line } : { key: r.key, ...line, status: "new" as const }
  })
}

export async function deleteProject(id: string): Promise<void> {
  await invoke("affiliate_project_delete", { id })
}
