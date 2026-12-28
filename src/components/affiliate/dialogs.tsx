// The dialogs of a project: content type, character sheet, own product, Find products and the TikTok Showcase.
import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState } from "react"
import { angles, facts as factsLib } from "../../affiliate/knowledge"
import { MARKETS as HUNT_MARKETS, rankProducts } from "../../affiliate/knowledge/hunter.js"
import { findOffers, offerLinks, type Offer } from "../../affiliate/offers"
import { readShowcase, type ShowcaseProduct } from "../../affiliate/posting"
import { ownProduct, projectFolder, type Project, type ProductItem } from "../../affiliate/projects"
import { huntProducts } from "../../affiliate/reader"
import { getRuntime } from "../../affiliate/runtime"
import { startRun, stopRun, useRun } from "../../affiliate/store"
import { ConfirmDialog, Dialog, Icon, Seg, Select } from "../ui"

/** Deleting from a project: out of the list, and its files too when the box is ticked (off at first). */
export function DeleteFilesDialog({ title, what, hasFiles, confirm, note, onConfirm, onClose }: { title: string; what: string; hasFiles: boolean; confirm: string; note?: string; onConfirm: (files: boolean) => void; onClose: () => void }) {
  const [files, setFiles] = useState(false)
  return (
    <ConfirmDialog title={title} confirm={confirm} danger onClose={onClose} onConfirm={() => onConfirm(files)}>
      {hasFiles && <label className="row"><input type="checkbox" className="tick" checked={files} onChange={(e) => setFiles(e.target.checked)} /> Also delete the {what} from this computer</label>}
      <p className="hint" style={{ marginTop: 10 }}>{!hasFiles ? "Nothing was made for it yet." : files ? "The files are deleted. This cannot be undone. What is already posted or scheduled stays online." : "The files stay in the project folder."}</p>
      {note && <p className="hint">{note}</p>}
    </ConfirmDialog>
  )
}

// ---- content types ---------------------------------------------------------------------------------------------------
const LABELS: Record<string, string> = {
  ugc: "UGC", demo: "Product Demo", review: "Review", unboxing: "Unboxing", haul: "Haul", listicle: "Listicle", versus: "Comparison / VS", masalah: "Problem to Solution",
  beforeafter: "Before / After", asmr: "ASMR", interview: "Street Interview", ads: "Ads Commercial", showcase: "Aesthetic Showcase", detail: "Size Detail", pov: "POV", tangan: "Hands Only",
  podcast: "Podcast", mirror: "Mirror Selfie", tryon: "Try-on", flatlay: "Flat Lay", seminar: "Seminar", grwm: "GRWM", balaskomen: "Reply to Comment", spill: "Quick Spill",
}
export const typeLabel = (key: string) => (!key || key === "auto" ? "Auto" : LABELS[key] || key)

export function TypeDialog({ value, onPick, onClose }: { value: string; onPick: (key: string) => void; onClose: () => void }) {
  // "Hands Only" is a choice of Talent, not a content type
  const keys = (angles.ANGLE_KEYS as string[]).filter((k) => k !== "tangan")
  const item = (key: string, label: string, wide = false) => (
    <button key={key} type="button" className={wide ? "is-wide" : ""} aria-pressed={(value || "auto") === key} onClick={() => { onPick(key); onClose() }}>{label}</button>
  )
  return (
    <Dialog title="Content type" tint="pink" width={740} onClose={onClose}>
      <div className="type-grid">
        {item("auto", "Auto, matches the product category", true)}
        {keys.map((k) => item(k, typeLabel(k)))}
      </div>
    </Dialog>
  )
}

/** A picture on disk. "" while it loads, null when the file is gone. */
export function usePicture(path: string | undefined): string | null {
  const [src, setSrc] = useState<string | null>("")
  useEffect(() => {
    let on = true
    setSrc("")
    if (path) invoke<string>("affiliate_read_image", { path }).then((d) => on && setSrc(d)).catch(() => on && setSrc(null))
    return () => { on = false }
  }, [path])
  return src
}
export function Picture({ path, alt, className, width, height }: { path: string; alt: string; className: string; width: number; height: number }) {
  const src = usePicture(path)
  return src ? <img src={src} alt={alt} width={width} height={height} className={className} /> : <span className={className} aria-hidden="true" />
}

// ---- character sheet -------------------------------------------------------------------------------------------------
export function CharacterDialog({ path, look, onSave, onClose }: { path: string; look: Project["input"]["charLook"]; onSave: (path: string, look: Project["input"]["charLook"]) => void; onClose: () => void }) {
  const [file, setFile] = useState(path)
  const [person, setPerson] = useState(look)
  const [error, setError] = useState("")
  const src = usePicture(file || undefined)
  const choose = () => { setError(""); invoke<string | null>("affiliate_choose_image").then((p) => p && setFile(p)).catch((e) => setError(String(e))) }
  return (
    <Dialog title="Character sheet" tint="lavender" width={520} onClose={onClose}>
      <div className="row" style={{ alignItems: "flex-start", gap: 16, marginBottom: 14 }}>
        {src ? <img src={src} alt="Character sheet" width={130} height={150} className="thumb is-tall" /> : <span className="thumb is-tall" aria-hidden="true" />}
        <div className="aff-list grow">
          <strong>{file ? file.split(/[\\/]/).pop() : "No image yet"}</strong>
          <span className="hint">{file && src === null ? "This file is gone. Choose it again." : "One image of the person: face, hair or hijab, and clothes clearly visible."}</span>
          <button type="button" className="secondary btn-sm" onClick={choose}><Icon name="image" /> {file ? "Choose another image" : "Choose image"}</button>
        </div>
      </div>
      <Seg label="This person" value={person} onChange={setPerson} options={[["hijab", "Wears a hijab"], ["hair", "Hair visible"]]} />
      <p className="hint" style={{ marginTop: 10 }}>With a hijab, scripts and videos never include hair scenes, such as combing.</p>
      {error && <p className="error-line" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={!file || src === null || !person} onClick={() => onSave(file, person)}>Save</button>
      </div>
    </Dialog>
  )
}

// ---- own product -----------------------------------------------------------------------------------------------------
const MAX_PHOTOS = 5
async function asJpeg(file: File): Promise<string> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, 1536 / Math.max(bmp.width, bmp.height))
  const c = document.createElement("canvas")
  c.width = Math.round(bmp.width * k)
  c.height = Math.round(bmp.height * k)
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL("image/jpeg", 0.9)
}
/** A product without a page: its photos and description are the facts, nothing is read from the web. */
export function OwnProductDialog({ project, onAdd, onClose }: { project: Project; onAdd: (p: ProductItem) => void; onClose: () => void }) {
  const [photos, setPhotos] = useState<string[]>([])
  const [name, setName] = useState("")
  const [desc, setDesc] = useState("")
  const [link, setLink] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const missing = !photos.length ? "Add at least one photo." : name.trim().length < 3 ? "Enter the product name." : desc.trim().split(/\s+/).filter(Boolean).length < 5 ? "Describe the product in at least five words." : link.trim() && !/^https?:\/\/\S+$/i.test(link.trim()) ? "The affiliate link starts with https://" : ""
  const add = async (files: FileList | null) => {
    setError("")
    try {
      const made: string[] = []
      for (const f of Array.from(files || []).slice(0, MAX_PHOTOS - photos.length)) made.push(await asJpeg(f))
      setPhotos((p) => [...p, ...made])
    } catch { setError("This image could not be read. Use JPG, PNG or WebP.") }
  }
  const save = async () => {
    setBusy(true)
    try {
      const root = await projectFolder(project)
      const stamp = Date.now().toString(36)
      const files: string[] = []
      for (let i = 0; i < photos.length; i++) files.push(await invoke<string>("affiliate_save_file", { root, relative: `own-products/${stamp}-${i + 1}.jpg`, base64: photos[i], text: null }))
      const title = name.trim().replace(/\s+/g, " ").slice(0, 160), text = desc.trim().slice(0, 4000)
      const lines = text.split(/\n+|(?<=[.!?])\s+/).map((x) => x.replace(/^[-•*\d.)\s]+/, "").trim()).filter((x) => x.split(/\s+/).length >= 2).slice(0, 10)
      onAdd(ownProduct({ name: title, desc: text, affiliate: link.trim() }, files, factsLib.buildFacts({ url: "", site: "produk sendiri", name: title, description: text, features: lines, images: [] })))
    } catch (e) { setError(String(e)); setBusy(false) }
  }
  return (
    <Dialog title="Own product" tint="teal" width={600} onClose={onClose}>
      <div className="aff-list" style={{ gap: 14 }}>
        <div className="field">
          <span className="field-head">Product photos <span className="hint">The first one is the main photo</span></span>
          <div className="photo-strip">
            {photos.map((src, i) => (
              <button key={i} type="button" className="photo-pick" title="Remove this photo" onClick={() => setPhotos((p) => p.filter((_, k) => k !== i))}><img src={src} alt={`Photo ${i + 1}, click to remove`} width={76} height={76} /></button>
            ))}
            {photos.length < MAX_PHOTOS && <button type="button" className="photo-pick" aria-label="Add photos" onClick={() => input.current?.click()}><span className="kind-dot is-image" style={{ borderRadius: 10 }}><Icon name="add" /></span></button>}
            <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => { void add(e.target.files); e.target.value = "" }} />
          </div>
        </div>
        <label className="field">Product name<input value={name} maxLength={160} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span className="field-head">Description <span className="hint">Material, size, what is included. One per line.</span></span><textarea rows={4} value={desc} maxLength={4000} onChange={(e) => setDesc(e.target.value)} /></label>
        <label className="field">Affiliate link (optional)<input value={link} placeholder="https://…" spellCheck={false} onChange={(e) => setLink(e.target.value)} /></label>
      </div>
      {error && <p className="error-line" role="alert">{error}</p>}
      <div className="dialog-actions">
        <span className="hint grow">{missing}</span>
        <button type="button" className="primary" disabled={busy || !!missing} onClick={() => void save()}>{busy ? "Saving…" : "Add product"}</button>
      </div>
    </Dialog>
  )
}

// ---- Find products ---------------------------------------------------------------------------------------------------
type Found = { url: string; name: string; note: string; offer?: Offer }
type FindState = { source: "search" | "offers"; market: string; keyword: string; count: number; list: Found[]; pick: string[] }
let find: FindState = { source: "search", market: "shopee", keyword: "", count: 10, list: [], pick: [] }

/** Two sources: a marketplace search, or the user's own Shopee Affiliate offers with their commission. */
export function FindDialog({ project, onAdd, onClose, onOpenLog }: { project: Project; onAdd: (urls: string[]) => void; onClose: () => void; onOpenLog: () => void }) {
  const [state, setState] = useState(find)
  const set = (patch: Partial<FindState>) => { find = { ...find, ...patch }; setState(find) }
  const run = useRun(project.id)
  const [note, setNote] = useState("")
  const offers = state.source === "offers"
  const busy = run.busy || !!run.other
  const known = new Set(project.products.map((p) => p.url))
  const search = () => {
    if (!offers && !state.keyword.trim()) return
    setNote("")
    set({ list: [], pick: [] })
    void startRun(project.id, async (ctx) => {
      const { pool, refresh } = getRuntime()
      await refresh()
      try {
        let list: Found[]
        if (find.source === "offers") {
          const rows = await findOffers({ pool, ...ctx }, find.keyword, find.count)
          list = rows.map((x) => ({ url: x.url, name: x.name, offer: x, note: [x.com !== null ? `Commission ${x.com}%` : "", x.rpCom !== null ? `Rp${x.rpCom.toLocaleString("id-ID")} per sale` : "", x.priceText, x.soldText ? `${x.soldText} sold` : ""].filter(Boolean).join(", ") }))
        } else {
          ctx.step(`Searching "${find.keyword}"`)
          const items = await huntProducts(pool, find.market, find.keyword.trim(), ctx.step)
          const ranked = (rankProducts(items, Object.fromEntries(project.products.map((p) => [p.key, true]))) as { list: any[] }).list.slice(0, find.count)
          list = ranked.map((x) => ({ url: x.url, name: x.name, note: [x.priceText, x.soldText ? `${x.soldText} sold` : "", x.rating ? `rated ${x.rating}` : ""].filter(Boolean).join(", ") }))
        }
        set({ list })
        setNote(list.length ? "" : "Nothing found. Try another keyword.")
      } catch (e) {
        const msg = String((e as Error).message || e)
        setNote(/dihentikan/i.test(msg) ? "" : msg)
        throw e
      } finally { await pool.closeAll() }
    })
  }
  const add = () => {
    const picked = state.list.filter((x) => state.pick.includes(x.url))
    if (!picked.some((x) => x.offer?.needLink)) { onAdd(picked.map((x) => x.url)); set({ pick: [] }); return }
    void startRun(project.id, async (ctx) => {
      const { pool } = getRuntime()
      try {
        const rows = await offerLinks({ pool, ...ctx }, picked.map((x) => x.offer!))
        if (rows.length) onAdd(rows.map((x) => x.url))
        else setNote("The shop links of these offers could not be read.")
      } catch (e) { setNote(String((e as Error).message || e)); throw e } finally { await pool.closeAll() }
    })
  }
  const toggle = (url: string) => set({ pick: state.pick.includes(url) ? state.pick.filter((x) => x !== url) : [...state.pick, url] })
  return (
    <Dialog title="Find products" tint="sky" width={640} onClose={onClose}>
      <div className="aff-list" style={{ gap: 14 }}>
        <div className="seg" role="radiogroup" aria-label="Source">
          {([["search", "Marketplace search"], ["offers", "Shopee product offers"]] as const).map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={state.source === v} disabled={busy} onClick={() => set({ source: v, list: [], pick: [] })}>{l}</button>)}
        </div>
        <form className="row" style={{ alignItems: "flex-end", gap: 12 }} onSubmit={(e) => { e.preventDefault(); if (!busy) search() }}>
          {!offers && <div style={{ width: 150 }}><Select label="Marketplace" value={state.market} disabled={busy} onChange={(market) => set({ market })} options={Object.entries(HUNT_MARKETS as Record<string, { label: string }>).map(([k, m]) => [k, m.label] as const)} /></div>}
          <label className="field grow">{offers ? "Keyword (optional)" : "Keyword"}<input autoFocus value={state.keyword} disabled={busy} placeholder="rak sepatu" onChange={(e) => set({ keyword: e.target.value })} /></label>
          <div style={{ width: 84 }}><Select label="Results" value={state.count} disabled={busy} onChange={(count) => set({ count })} options={[[5, "5"], [10, "10"], [20, "20"]]} /></div>
          <button type="submit" className="secondary" disabled={busy || (!offers && !state.keyword.trim())}><Icon name="search" /> Search</button>
        </form>
        {run.busy && <div className="row"><span className="hint grow" role="status">{run.step || "Working…"}</span><button type="button" className="secondary btn-sm" onClick={() => stopRun(project.id)}>Stop</button></div>}
        {!run.busy && run.other && <p className="hint">Another project is running. Search when it is done.</p>}
        {note && !run.busy && <p className="error-line" role="alert">{note}</p>}
        {state.list.length > 0 && (
          <div className="find-list">
            {state.list.map((x) => (
              <label key={x.url} className="find-row">
                <input type="checkbox" className="tick" checked={state.pick.includes(x.url)} disabled={busy || known.has(x.url)} onChange={() => toggle(x.url)} />
                <span className="name-block"><strong title={x.name}>{x.name}</strong><span>{known.has(x.url) ? "Already in this project" : x.note}</span></span>
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="dialog-actions">
        <span className="hint grow">{offers ? "From your Shopee Affiliate account, highest commission first." : "Sorted by sales, rating and price."}</span>
        {note && <button type="button" className="secondary" onClick={onOpenLog}>View log</button>}
        <button type="button" className="primary" disabled={busy || !state.pick.length} onClick={add}>Add {state.pick.length || ""} product{state.pick.length === 1 ? "" : "s"}</button>
      </div>
    </Dialog>
  )
}

// ---- TikTok Showcase -------------------------------------------------------------------------------------------------
let shelf: ShowcaseProduct[] = []
export function ShowcaseDialog({ projectId, onAdd, onClose }: { projectId: string; onAdd: (list: ShowcaseProduct[]) => void; onClose: () => void }) {
  const [list, setList] = useState(shelf)
  const [pick, setPick] = useState<string[]>([])
  const [note, setNote] = useState("")
  const run = useRun(projectId)
  const idOf = (x: ShowcaseProduct) => x.id || x.name
  const read = () => {
    setNote("")
    void startRun(projectId, async (ctx) => {
      const rt = getRuntime()
      ctx.log("reading the TikTok Showcase (a blank test clip is uploaded and thrown away, nothing is posted)")
      try {
        shelf = await readShowcase(rt.pool, (ev) => ctx.step(ev?.phase === "showcase" ? `Reading the Showcase, ${ev.n || 0} products` : `Opening the Showcase${ev?.pct ? ` ${ev.pct}%` : ""}`))
        setList(shelf)
        setPick([])
        if (!shelf.length) setNote("Your Showcase is empty.")
      } catch (e) { setNote(String((e as Error).message || e)); throw e } finally { await rt.pool.closeAll() }
    })
  }
  const all = list.length > 0 && pick.length === list.length
  const busy = run.busy || !!run.other
  return (
    <Dialog title="TikTok Showcase" tint="pink" width={600} onClose={onClose} icon={<img src="/tiktok-logo.svg" width={26} height={26} alt="" />}>
      <div className="row" style={{ marginBottom: 12 }}>
        <span className="hint grow" role="status">{run.busy ? run.step || "Working…" : run.other ? "Another project is running." : list.length ? `${list.length} products in your Showcase.` : "Read the products of your yellow basket. Takes about a minute."}</span>
        {run.busy ? <button type="button" className="secondary btn-sm" onClick={() => stopRun(projectId)}>Stop</button> : <button type="button" className={`${list.length ? "secondary" : "primary"} btn-sm`} disabled={busy} onClick={read}><Icon name="sync" size={14} /> {list.length ? "Read again" : "Read Showcase"}</button>}
        {list.length > 0 && <button type="button" className="secondary btn-sm" onClick={() => setPick(all ? [] : list.map(idOf))}>{all ? "Clear" : "Select all"}</button>}
      </div>
      {note && !run.busy && <p className="error-line" role="alert">{note}</p>}
      {list.length > 0 && (
        <div className="find-list">
          {list.map((x) => (
            <label key={idOf(x)} className="find-row">
              <input type="checkbox" className="tick" checked={pick.includes(idOf(x))} onChange={(e) => setPick((p) => (e.target.checked ? [...p, idOf(x)] : p.filter((k) => k !== idOf(x))))} />
              <span className="name-block"><strong title={x.name}>{x.name}</strong><span>{x.price}</span></span>
            </label>
          ))}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="primary" disabled={!pick.length || run.busy} onClick={() => onAdd(list.filter((x) => pick.includes(idOf(x))))}>Add {pick.length || ""} product{pick.length === 1 ? "" : "s"}</button>
      </div>
    </Dialog>
  )
}


