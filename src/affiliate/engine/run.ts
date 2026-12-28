// Runs one Affiliate video project, like Affiauto's Generate. Full auto: one product goes from script to finished video
// before the next one starts. Otherwise the missing scripts are written and only the videos approved BEFORE this click are
// made: an approval marks a product as ready, the next Generate makes it. State is kept on each product's `result`,
// saved after every step, so a stopped project goes on where it stopped.
import { invoke } from "@tauri-apps/api/core"
import { numbered, projectFolder, splitVideos, type Project, type ProductItem } from "../projects"
import { getRuntime } from "../runtime"
import { affiautoSettings, directOf, downscaleUrl, loadPhotos, resetBudget, scriptStale, plan, produce, understand, videosFor, writeScripts, type EngineCtx } from "./video"

export type RunHooks = {
  get: () => Project
  set: (patch: Partial<Project>) => void
  save: () => Promise<void>
  log: (line: string) => void
  /** a line for the run bar only: not logged, not saved */
  step: (line: string) => void
  stopped: () => boolean
}

/** The item the engine works on: the product's stored result plus what step ① read. */
export function itemOf(p: ProductItem, n: number): any {
  const seed = p.seed || p.key
  return { ...(p.result || {}), id: p.root ? `${seed}#v${p.variant}` : seed, variantOf: seed, variant: p.variant, n, url: p.url, affiliate: p.affiliate || p.affLink || "", angle: (p.result as any)?.angle || p.angle, format: p.format, duration: p.duration, language: p.language, videos: p.videos, facts: (p.result as any)?.facts || p.facts, reading: p.reading, etalase: p.etalase }
}

/** Every video of the list as the engine sees it, with its product number and label. */
export const videoRows = (products: ProductItem[]) => numbered(products).map((x) => ({ ...x, it: itemOf(x.p, x.n) }))

/** How many videos a product that is not split yet will get. */
export const videosOf = (project: Project, p: ProductItem): number => videosFor({ videosPerProduct: project.input.videosPerProduct }, p)

/** How many videos the project makes in all: products not split yet count with the videos they will get. */
export function videoTotal(project: Project): number {
  const s = { videosPerProduct: project.input.videosPerProduct }
  return project.products.reduce((a, p) => a + (p.root || p.made ? 1 : videosFor(s, p)), 0)
}

/** The project's output folder (Pengaturan → folder hasil, or Download Folder\Affiliate; then the project). */
export const projectRoot = (project: Project): Promise<string> => projectFolder(project)

/** Pictures and clips still to make for the written scripts. `approved`: only what the next Generate makes. */
export function creditEstimate(project: Project, approved = false): { images: number; videos: number } {
  const rt = getRuntime()
  const s = affiautoSettings(rt.settings(), project.input)
  let images = 0, videos = 0
  videoRows(project.products).forEach(({ it }) => {
    if (!it.script || it.video || (approved && !it.approved && !(s.runMode !== "review" && it.scriptState === "ok"))) return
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

/** The character sheet of Talent "Orang": the user's own file. Checked before anything is made. */
async function characterOf(project: Project): Promise<EngineCtx["character"]> {
  if (project.input.talent !== "dna") return undefined
  const path = project.characterPath || ""
  const missing = new Error("The character sheet file was not found. Choose it again in the Video card.")
  if (!path) throw missing
  const data = await invoke<string>("affiliate_read_image", { path }).catch(() => { throw missing })
  return { path, url: await downscaleUrl(data, 768, 0.85) }
}

/** `only`: just these videos (Retry on a failed one). */
export async function runProject(h: RunHooks, only?: string[]): Promise<void> {
  resetBudget()
  const rt = getRuntime()
  await rt.refresh()
  const project0 = h.get()
  const s = affiautoSettings(rt.settings(), project0.input)
  const character = await characterOf(project0)
  const root = await projectRoot(project0)
  const rows = () => videoRows(h.get().products)
  const rowOf = (key: string) => rows().find((x) => x.p.key === key)
  // photoData is read from the saved photos when it is needed: five videos of a product do not store it five times
  const kept = (item: any) => ({ ...item, reading: undefined, photoData: (item.photoFiles || []).length ? undefined : item.photoData })
  const update = (key: string, item: any) => {
    const { products, usedFolders = [] } = h.get()
    h.set({
      products: products.map((p) => (p.key === key ? { ...p, result: kept(item) } : p)),
      ...(item.folder && !usedFolders.includes(item.folder) ? { usedFolders: [...usedFolders, item.folder] } : {}),
    })
  }
  const ctxFor = (key: string, holder: { item: any }): EngineCtx => {
    const label = rowOf(key)?.label || ""
    return {
      pool: rt.pool,
      settings: s,
      root,
      character,
      log: h.log,
      step: (_p, line) => { holder.item.status = line; update(key, holder.item); h.log(`${label} · ${line}`) },
      tick: (line) => h.step(`${label.slice(0, 2)} · ${line}`),
      stopped: h.stopped,
      save: async () => { update(key, holder.item); await h.save() },
      folders: () => [...(h.get().usedFolders || []), ...h.get().products.filter((p) => p.key !== key).map((p) => (p.result as any)?.folder).filter(Boolean)],
    }
  }
  // a script that passed its checks needs no click in the two automatic modes (also one written before the mode changed)
  if (s.runMode === "full" || s.autoApprove) for (const { p, it } of rows()) if (it.script && !it.approved && !it.video && it.scriptState === "ok") update(p.key, { ...it, approved: true })
  const ready = new Set(rows().filter((x) => x.it.approved && !x.it.video).map((x) => x.p.key))
  const paused = (msg: string) => /dihentikan/i.test(msg)
  let prev: any = null
  /** Understands one product that was read, splits it into its videos and writes their scripts in one request. false = stopped. */
  const write = async (key: string): Promise<boolean> => {
    const first = rowOf(key)
    if (!first) return true
    const holder = { item: first.it }
    if (holder.item.status === "dijeda") holder.item.status = ""
    const fail = async (item: any, itemKey: string, label: string, msg: string) => {
      item.error = msg
      item.stage = "gagal"
      item.status = ""
      update(itemKey, item)
      h.log(`${label} · failed: ${msg}`)
    }
    try {
      if (!holder.item.understood) await understand(ctxFor(key, holder), holder.item, first.n, prev)
      holder.item.status = ""
      update(key, holder.item)
      h.set({ products: splitVideos(h.get().products, key, videosFor(s, first.p)) })
      await h.save()
    } catch (e) {
      const msg = String((e as Error).message || e)
      // Stop is a pause, not a failure: the next Generate goes on from here
      if (paused(msg)) { holder.item.status = "dijeda"; update(key, holder.item); await h.save(); return false }
      await fail(holder.item, key, first.label, msg)
      await h.save()
      prev = holder.item
      return true
    }
    const family = rows().filter((x) => x.p.key === key || x.p.root === key)
    // a script that no longer fits (talking mode, duration or format changed after it) is written again
    const old = family.map((x) => scriptStale(s, x.it))
    family.forEach((x, i) => { if (old[i]) h.log(`${x.label} · the script was written for ${old[i]}, writing it again`) })
    const todo = family.filter((x, i) => (!x.it.script || old[i]) && (!only || only.includes(x.p.key)))
    if (todo.length) {
      const lead = { item: todo[0].it }
      const ctx = ctxFor(todo[0].p.key, lead)
      const ready = new Set<string>()
      try {
        await writeScripts(ctx, todo.map((x) => x.it), family.filter((x) => !todo.includes(x)).map((x) => x.it), prev, (i, error) => {
          const x = todo[i]
          ready.add(x.p.key)
          if (error) { void fail(x.it, x.p.key, x.label, error); return }
          x.it.error = ""
          x.it.status = ""
          update(x.p.key, x.it)
        })
      } catch (e) {
        const msg = String((e as Error).message || e)
        const left = todo.filter((x) => !ready.has(x.p.key))
        if (paused(msg)) { for (const x of left) { x.it.status = "dijeda"; update(x.p.key, x.it) } await h.save(); return false }
        for (const x of left) await fail(x.it, x.p.key, x.label, msg)
      }
      await h.save()
    }
    prev = family[family.length - 1].it
    return true
  }
  /** Makes one approved video. false = stopped. */
  const make = async (key: string): Promise<boolean> => {
    const row = rowOf(key)
    if (!row) return true
    const holder = { item: row.it }
    if (!holder.item.script || holder.item.video) return true
    if (!holder.item.approved) return true
    if (paused(holder.item.error || "")) holder.item.error = ""
    const ctx = ctxFor(key, holder)
    try {
      await loadPhotos(holder.item)
      await produce(ctx, holder.item, row.n)
      holder.item.error = ""
      h.log(`${row.label} · video ready`)
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (paused(msg)) { holder.item.status = "dijeda"; holder.item.error = ""; update(key, holder.item); await h.save(); return false }
      holder.item.error = msg
      h.log(`${row.label} · stopped: ${holder.item.error}`)
    }
    holder.item.status = ""
    update(key, holder.item)
    await h.save()
    return true
  }
  try {
    const wanted = (p: ProductItem) => !only || only.includes(p.key)
    const keysToWrite = h.get().products.filter((p) => !p.root && p.status === "read" && (!only || h.get().products.some((x) => (x === p || x.root === p.key) && wanted(x)))).map((p) => p.key)
    const tried = new Set<string>()
    const makeAll = async (keys: string[]) => {
      for (const key of keys) {
        if (h.stopped()) return false
        if (tried.has(key)) continue
        tried.add(key)
        if (!(await make(key))) return false
      }
      return true
    }
    for (const key of keysToWrite) {
      if (h.stopped() || !(await write(key))) return
      if (s.runMode === "full" && !(await makeAll(h.get().products.filter((p) => (p.key === key || p.root === key) && wanted(p)).map((p) => p.key)))) return
    }
    if (s.runMode !== "full") await makeAll(h.get().products.filter((p) => wanted(p) && ready.has(p.key)).map((p) => p.key))
  } finally {
    await rt.pool.closeAll()
  }
}
