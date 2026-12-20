// Runs one Affiliate video project: every product is understood and scripted first, then the approved ones are made
// (Affiauto's batch order). State is kept on each product's `result`, saved after every step, so a stopped project goes
// on where it stopped.
import { tool } from "../browser"
import type { Project, ProductItem } from "../projects"
import { getRuntime } from "../runtime"
import { affiautoSettings, directOf, resetBudget, scriptStale, plan, produce, understand, writeScript, type EngineCtx } from "./video"

export type RunHooks = {
  get: () => Project
  set: (patch: Partial<Project>) => void
  save: () => Promise<void>
  log: (line: string) => void
  stopped: () => boolean
}

/** The item the engine works on: the product's stored result plus what step ① read. */
export function itemOf(p: ProductItem, n: number): any {
  return { ...(p.result || {}), id: p.key, n, url: p.url, affiliate: p.affiliate, angle: (p.result as any)?.angle || p.angle, format: p.format, duration: p.duration, language: p.language, videos: p.videos, facts: (p.result as any)?.facts || p.facts, reading: p.reading, etalase: p.etalase }
}

/** The project's output folder: Download Folder\Affiliate\<project name>. */
export async function projectRoot(project: Project): Promise<string> {
  const custom = getRuntime().settings().folder.trim()
  if (custom) return custom.replace(/[\\/]+$/, "") + "\\" + safeName(project.name)
  const r: any = await tool("files_list", {})
  const base = r.download_folder || r.downloadFolder || r.default_download_folder || (r.allowed_folders && r.allowed_folders[0]) || ""
  if (!base) throw new Error("Download Folder Flowpilot belum diatur (Settings → Download).")
  return String(base).replace(/[\\/]+$/, "") + "\\Affiliate\\" + safeName(project.name)
}
const safeName = (t: string) => String(t || "Proyek").replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Proyek"

/** Flow credits the project will use (Affiauto costOf per product). */
export function creditEstimate(project: Project): { images: number; videos: number } {
  const rt = getRuntime()
  const s = affiautoSettings(rt.settings(), project.input)
  let images = 0, videos = 0
  project.products.forEach((p, i) => {
    const it = itemOf(p, i + 1)
    if (!it.script || it.video) return
    try {
      // batch.js costOf: real-photo scenes make nothing, a shared frame one image, Nexabot direct no image at all
      const pl = plan(it, s)
      const n = pl.kind === "scene" ? pl.list.filter((x: any) => !x.photo).length : pl.parts.length
      videos += n
      if (!directOf(s, it)) images += pl.kind === "parts" ? (pl.oneSheet ? 1 : n) : pl.list.filter((x: any) => !x.photo && !x.frame).length
    } catch { /* script without plan yet */ }
  })
  return { images, videos }
}

export async function runProject(h: RunHooks): Promise<void> {
  resetBudget()
  const rt = getRuntime()
  await rt.refresh()
  const project0 = h.get()
  const s = affiautoSettings(rt.settings(), project0.input)
  const root = await projectRoot(project0)
  const update = (key: string, item: any) => {
    const project = h.get()
    h.set({ products: project.products.map((p) => (p.key === key ? { ...p, result: { ...item, reading: undefined } } : p)) })
  }
  const ctxFor = (key: string, holder: { item: any }): EngineCtx => ({
    pool: rt.pool,
    settings: s,
    root,
    log: h.log,
    step: (_p, line) => { holder.item.status = line; update(key, holder.item); h.log(`${String(holder.item.n).padStart(2, "0")} · ${line}`) },
    stopped: h.stopped,
    save: async () => { update(key, holder.item); await h.save() },
  })
  try {
    // 1. understand + script every product that was read
    let prev: any = null
    const first = h.get().products
    for (let i = 0; i < first.length; i++) {
      const p = first[i]
      if (h.stopped()) return
      if (p.status !== "read") continue
      const holder = { item: itemOf(p, i + 1) }
      if (holder.item.status === "dijeda") holder.item.status = ""
      const ctx = ctxFor(p.key, holder)
      try {
        if (!holder.item.understood) { await understand(ctx, holder.item, i + 1, prev); await ctx.save() }
        // a script that no longer fits (talking mode, duration or format changed after it) is written again
        const old = scriptStale(s, holder.item)
        if (old) h.log(`${String(i + 1).padStart(2, "0")} · naskah ditulis untuk ${old} → ditulis ulang`)
        if (!holder.item.script || old) { await writeScript(ctx, holder.item, prev); await ctx.save() }
        holder.item.error = ""
      } catch (e) {
        const msg = String((e as Error).message || e)
        // Stop is a pause, not a failure: the next Generate goes on from here
        if (/dihentikan/i.test(msg)) { holder.item.status = "dijeda"; update(p.key, holder.item); await h.save(); return }
        holder.item.error = msg
        holder.item.stage = "gagal"
        h.log(`${String(i + 1).padStart(2, "0")} · gagal: ${holder.item.error}`)
      }
      holder.item.status = ""
      update(p.key, holder.item)
      await h.save()
      prev = holder.item
    }
    // 2. make the approved ones (Cek tiap langkah: only after "Setujui naskah")
    const second = h.get().products
    for (let i = 0; i < second.length; i++) {
      const p = second[i]
      if (h.stopped()) return
      const holder = { item: itemOf(p, i + 1) }
      if (!holder.item.script || holder.item.video || holder.item.stage === "gagal") continue
      if (!holder.item.approved) continue
      if (/dihentikan/i.test(holder.item.error || "")) holder.item.error = ""
      const ctx = ctxFor(p.key, holder)
      try {
        await produce(ctx, holder.item, i + 1, h.get().character)
        holder.item.error = ""
        h.log(`${String(i + 1).padStart(2, "0")} · video jadi`)
      } catch (e) {
        const msg = String((e as Error).message || e)
        if (/dihentikan/i.test(msg)) { holder.item.status = "dijeda"; holder.item.error = ""; update(p.key, holder.item); await h.save(); return }
        holder.item.error = msg
        h.log(`${String(i + 1).padStart(2, "0")} · berhenti: ${holder.item.error}`)
      }
      holder.item.status = ""
      update(p.key, holder.item)
      await h.save()
    }
  } finally {
    await rt.pool.closeAll()
  }
}
