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

export type ProjectSummaryCounts = { products?: number; done?: number; posted?: number; scheduled?: number }

export type Project = {
  id: string
  name: string
  kind: ProjectKind
  step: ProjectStep
  createdAt: number
  updatedAt: number
  input: ProjectInput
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
    summary: raw.summary || {},
  }
}

export async function saveProject(project: Project): Promise<void> {
  await invoke("affiliate_project_save", { id: project.id, project: { ...project, updatedAt: Date.now() } })
}

export async function deleteProject(id: string): Promise<void> {
  await invoke("affiliate_project_delete", { id })
}
