import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useRef, useState } from "react"
import { generateVideos, postingOf, publishVideos, unsentKeys } from "../../affiliate/engine/pipeline"
import { creditEstimate, projectRoot, videoRows, videoTotal } from "../../affiliate/engine/run"
import { affiautoSettings, clipMaxOf, directOf, flowLimit, formatForDuration, MAX_DURATION, mutedOf, plan, promptFor, scriptStale, silentOf } from "../../affiliate/engine/video"
import { facts as factsLib, flowPrompts, links } from "../../affiliate/knowledge"
import { MARKETS as HUNT_MARKETS, rankProducts } from "../../affiliate/knowledge/hunter.js"
import { readShowcase, type ShowcaseProduct } from "../../affiliate/posting"
import { etalaseProduct, linesOf, mergeProducts, removeProduct, type Project, type ProductItem, type ProjectInput } from "../../affiliate/projects"
import { stateText } from "../../affiliate/publish"
import { huntProducts } from "../../affiliate/reader"
import { getRuntime } from "../../affiliate/runtime"
import { CLIP_SECONDS } from "../../affiliate/settings"
import { startRun, stopRun, useRun, type RunCtx } from "../../affiliate/store"
import ContentTypeSelect from "./ContentTypeSelect"
import { PostingCard, RunBar, RunLog, ScriptPanel, useDests } from "./parts"

type Props = { project: Project; change: (patch: Partial<Project>) => void; head: React.ReactNode }

const DURATIONS = [[10, "10 dtk"], [15, "15 dtk"], [20, "20 dtk"], [30, "30 dtk"]] as const
const PLATFORMS = [["tiktok", "TikTok Shop"], ["shopee", "Shopee Video"], ["both", "TikTok Shop + Shopee"]] as const
const FORMATS = [["auto", "Otomatis"], ["scene", "Per scene"], ["sequence", "Storyboard sequence"], ["full", "Storyboard full"]] as const
const LANGUAGES = [["Indonesia", "Indonesia"], ["Malaysia", "Malaysia"], ["English", "English"]] as const
const SPEECH = [["vo", "Voice over saja"], ["mix", "Voice over + talking"], ["talk", "Talking: avatar bicara"]] as const
const COUNTS = [1, 2, 3, 5, 10] as const
const HOOKS = [[0, "Tidak"], [1, "+1"], [2, "+2"], [3, "+3"], [5, "+5"]] as const
const RUN_MODES = [["full", "Full auto"], ["review", "Cek naskah dulu"]] as const
/** Content types where the people may talk or stay silent (Affiauto's "Talking / VO" switch). */
const TALK_ANGLES = ["mirror", "tryon", "flatlay"]
const CUSTOM = "custom"

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

/** A picture on disk, small: the character sheet. "" while it loads, null when the file is gone. */
function usePicture(path: string | undefined): string | null {
  const [src, setSrc] = useState<string | null>("")
  useEffect(() => {
    let on = true
    setSrc("")
    if (path) invoke<string>("affiliate_read_image", { path }).then((d) => on && setSrc(d)).catch(() => on && setSrc(null))
    return () => { on = false }
  }, [path])
  return src
}

/** Pictures and clips made out of the plan's total. */
function progressOf(it: any, s: any): { images: [number, number]; videos: [number, number] } {
  const media = it.media || {}
  const made = (prefix: string) => Object.keys(media).filter((k) => k.startsWith(prefix) && media[k]).length
  let images = 0
  let videos = 0
  // a finished video: what it was made of, whatever today's choices would plan
  if (it.video) { images = made("sheet:") + made("image:"); videos = made("video:"); return { images: [images, images], videos: [videos, videos] } }
  try {
    const pl = plan(it, s)
    if (pl.kind === "parts") { images = pl.oneSheet ? 1 : pl.parts.length; videos = pl.parts.length }
    else { images = pl.list.filter((x: any) => x.slot < 200 && !x.frame).length; videos = pl.list.filter((x: any) => x.slot < 200).length }
  } catch { /* no script yet */ }
  if (directOf(s, it)) images = 0
  return { images: [Math.min(images, made("sheet:") + made("image:")), images], videos: [Math.min(videos, made("video:")), videos] }
}

type Badge = { text: string; tone: "run" | "need" | "done" | "fail" | "wait" }
function badgeOf(p: ProductItem, it: any, running: boolean): Badge {
  if (it.video) return { text: "Jadi", tone: "done" }
  if (running && (it.status || p.status === "reading") && it.status !== "dijeda") return { text: "Berjalan", tone: "run" }
  if (it.status === "dijeda" || /dihentikan/i.test(it.error || "")) return { text: "Dijeda", tone: "wait" }
  if (p.status === "error") return { text: "Link gagal dibaca", tone: "fail" }
  if (it.stage === "gagal" || it.error) return { text: "Gagal", tone: "fail" }
  if (it.script && !it.approved) return { text: "Naskah perlu disetujui", tone: "need" }
  if (p.status !== "read") return { text: "Antre", tone: "wait" }
  return { text: it.script ? "Menunggu video" : "Menunggu naskah", tone: "wait" }
}

/** Every Flow job of a product in order, as the engine sends it (batch.js plan): label, key, slot, kind. */
type FlowJob = { key: string; label: string; slot: number; kind: "image" | "video"; from?: number }
function jobsOf(it: any, s: any): FlowJob[] {
  let pl: any
  try { pl = plan(it, s) } catch { return [] }
  const out: FlowJob[] = []
  const direct = directOf(s, it)
  if (pl.kind === "scene") {
    for (const x of pl.list) {
      if (x.photo) continue
      if (!direct && !x.frame) out.push({ key: "image:" + x.slot, label: `Gambar ${x.label}`, slot: x.slot, kind: "image" })
      out.push({ key: "video:" + x.slot, label: `Video ${x.label}`, slot: x.slot, kind: "video", from: x.frame || x.slot })
    }
  } else {
    if (!direct) for (const pt of pl.parts) if (!out.some((j) => j.key === "image:" + pt.sheet)) out.push({ key: "image:" + pt.sheet, label: pl.full ? "Storyboard full" : `Storyboard part ${pt.part}`, slot: pt.sheet, kind: "image" })
    for (const pt of pl.parts) out.push({ key: "video:" + pt.video, label: pl.full ? "Video" : `Video part ${pt.part}`, slot: pt.video, kind: "video", from: pt.sheet })
  }
  return out
}

/** Scene screen → Prompt (Affiauto): the prompt each Flow job gets, editable; an edit drops what that job made. */
function PromptList({ it, s, busy, onSave }: { it: any; s: any; busy: boolean; onSave: (key: string, prompt: string | null, drop: string[]) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const jobs = jobsOf(it, s)
  if (!jobs.length) return null
  const textOf = (j: { slot: number; kind: "image" | "video" }) => { try { return promptFor(it, s, j.slot, j.kind).prompt } catch (e) { return String((e as Error).message || e) } }
  // the media keys a job made: an image drops its own clip too (the clip started from it)
  const dropOf = (j: { key: string; slot: number; kind: string }) => {
    const media = Object.keys(it.media || {})
    if (j.kind === "video") return [j.key]
    const own = media.filter((k) => k === j.key || k === "sheet:" + j.slot)
    // the clips that started from this picture (a shared frame or one storyboard feeds several)
    const clips = jobs.filter((x) => x.kind === "video" && x.from === j.slot).map((x) => x.key)
    return own.concat(clips)
  }
  return (
    <div className="affiliate-prompts">
      <b>Prompt Flow</b>
      {jobs.map((j) => {
        const own = it.prompts && it.prompts[`${j.kind}:${j.slot}`]
        const made = !!(it.media && (it.media[j.key] || it.media["sheet:" + j.slot]))
        return (
          <div key={j.key} className="motion-file affiliate-caption">
            <div>
              <strong>{j.label}{own ? " · diedit" : ""}{made ? " · sudah jadi" : ""}</strong>
              {open === j.key
                ? <textarea rows={10} value={draft} disabled={busy} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
                : <pre className="affiliate-pre affiliate-prompt">{textOf(j)}</pre>}
            </div>
            <div className="affiliate-inline-actions">
              {open === j.key ? (
                <>
                  <button type="button" className="primary" disabled={busy} onClick={() => { onSave(`${j.kind}:${j.slot}`, draft.trim() || null, made ? dropOf(j) : []); setOpen(null) }}>Simpan{made ? " & buat ulang" : ""}</button>
                  {own && <button type="button" className="secondary" disabled={busy} onClick={() => { onSave(`${j.kind}:${j.slot}`, null, made ? dropOf(j) : []); setOpen(null) }}>Pakai otomatis</button>}
                  <button type="button" className="secondary" onClick={() => setOpen(null)}>Batal</button>
                </>
              ) : <button type="button" className="secondary" disabled={busy} onClick={() => { setDraft(textOf(j)); setOpen(j.key) }}>Edit</button>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

const chip = (label: string, state: "ok" | "part" | "no", detail = "") => (
  <span className={`affiliate-chip is-${state}`}>{label}{detail ? ` ${detail}` : state === "ok" ? " ✓" : ""}</span>
)

export default function VideoProject({ project, change, head }: Props) {
  const input = project.input
  const run = useRun(project.id)
  const busy = run.busy
  const { dests, reload: reloadDests } = useDests(false)
  const character = usePicture(project.characterPath)
  // Durasi "Custom": also shown while the typed number happens to be one of the list
  const [custom, setCustom] = useState(() => !DURATIONS.some(([v]) => v === input.duration))
  const [seconds, setSeconds] = useState(String(input.duration))
  const [text, setText] = useState(() => linesOf(project.products))
  const [report, setReport] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const [panel, setPanel] = useState<"" | "hunt" | "showcase">("")
  const [hunt, setHunt] = useState<{ market: string; keyword: string; list: any[] }>({ market: "shopee", keyword: "", list: [] })
  const [showcase, setShowcase] = useState<{ list: ShowcaseProduct[]; pick: Record<string, boolean> }>({ list: [], pick: {} })
  const fileRef = useRef<HTMLInputElement>(null)

  const s = affiautoSettings(getRuntime().settings(), input)
  const setInput = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => change({ input: { ...input, [k]: v } })
  const setProduct = (key: string, patch: Partial<ProductItem>) => change({ products: project.products.map((p) => (p.key === key ? { ...p, ...patch } : p)) })

  const applyText = (value: string) => {
    const parsed = links.parseTxt(value) as { rows: any[]; dupes: any[]; invalid: any[] }
    change({ products: mergeProducts(project.products, parsed.rows) })
    setReport([`${parsed.rows.length} link terbaca`, parsed.dupes.length ? `${parsed.dupes.length} dobel dibuang` : "", parsed.invalid.length ? `${parsed.invalid.length} baris bukan link` : ""].filter(Boolean).join(" · "))
  }

  const rows = useMemo(() => videoRows(project.products), [project.products])
  const credits = creditEstimate(project)
  const unread = project.products.filter((p) => p.status !== "read" && !p.etalase).length
  const waiting = rows.filter((x) => x.it.script && !x.it.approved && !x.it.video).length
  const done = rows.filter((x) => x.it.video).length
  const chosenDests = dests.filter((d) => postingOf(project).dests.includes(d.key))
  const unsent = unsentKeys(project, chosenDests).length
  const showTalk = TALK_ANGLES.includes(input.angle) || project.products.some((p) => TALK_ANGLES.includes(p.angle))

  const generate = () => {
    if (s.confirmGenerate !== false && credits.images + credits.videos > 0) {
      const what = s.genEngine === "nexabot"
        ? `±${credits.videos} klip${s.nexabotDirect ? "" : ` + ±${credits.images} gambar`} di Nexabot (kredit API Nexabot)`
        : `±${credits.images} gambar + ${credits.videos} video di Google Flow`
      if (!window.confirm(`Generate memakai kredit: ${what}. Lanjutkan?`)) return
    }
    void startRun(project.id, generateVideos)
  }
  const approve = (keys: string[]) => {
    change({ products: project.products.map((p) => (keys.includes(p.key) && (p.result as any)?.script ? { ...p, result: { ...p.result, approved: true } } : p)) })
    // approving goes straight on: the video is made without another click
    if (!busy && !run.other) void startRun(project.id, generateVideos)
  }
  const post = () => {
    const choice = postingOf(project)
    void startRun(project.id, async (ctx: RunCtx) => {
      await publishVideos(ctx, unsentKeys(ctx.get(), chosenDests), chosenDests, choice)
      ctx.log("posting selesai")
    })
  }
  const pickCharacter = async () => {
    try { const path = await invoke<string | null>("affiliate_choose_image"); if (path) change({ characterPath: path }) } catch (e) { setReport(String(e)) }
  }
  // the clips of a video with these choices ("15 dtk = 2 klip: 10 + 5")
  const format = formatForDuration(input.format, input.duration, s)
  const clips: number[] = flowPrompts.splitSeconds(input.duration, clipMaxOf(s))
  const clipChoice = input.format === "sequence" || input.duration > flowLimit(s)
  const clipNote = format === "full" ? `${input.duration} dtk = 1 klip` : format === "scene" ? `${input.duration} dtk, dibagi ke klip per scene` : `${input.duration} dtk = ${clips.length} klip: ${clips.join(" + ")}`
  const setDuration = (value: string) => {
    setSeconds(value)
    const n = Math.round(Number(value))
    if (n >= flowPrompts.MIN_CLIP && n <= MAX_DURATION) setInput("duration", n)
  }
  // extra openings are only made from single scenes, and never for a video without a voice
  const hooksWork = (format === "scene" || (input.format === "auto" && input.duration > flowLimit(s))) && !mutedOf(s, { angle: input.angle })
  const openFolder = async () => {
    try { await invoke("open_folder_path", { path: await projectRoot(project) }) } catch (e) { setReport(String(e)) }
  }

  const readEtalase = () => {
    setPanel("showcase")
    void startRun(project.id, async (ctx) => {
      ctx.log("membaca Etalase TikTok (video pancingan diunggah lalu dibuang, tidak diposting)…")
      try {
        const list = await readShowcase(getRuntime().pool, (ev) => ctx.step(ev?.phase === "showcase" ? `Membaca Etalase · ${ev.n || 0} produk` : ev?.phase === "upload" ? `Upload video pancingan${ev.pct ? " " + ev.pct + "%" : ""}` : "Memasukkan video pancingan"))
        setShowcase({ list, pick: {} })
        ctx.log(list.length ? `${list.length} produk Etalase terbaca: centang yang mau dibuatkan video` : "Etalase kosong")
      } finally { await getRuntime().pool.closeAll() }
    })
  }
  const addShowcase = () => {
    const have = new Set(project.products.map((p) => p.key))
    const defaults = { angle: "", duration: 0, language: "", format: "", videos: 0 }
    const added = showcase.list.filter((x) => showcase.pick[x.id || x.name])
      .map((x) => etalaseProduct(x, defaults, factsLib.buildFacts({ url: "", site: "TikTok Shop (Etalase)", name: x.name, price: x.price, description: x.name, features: [], images: [] })))
      .filter((p) => !have.has(p.key))
    change({ products: [...project.products, ...added] })
    setReport(`${added.length} produk Etalase masuk. Keranjang kuning saat upload TikTok memakai produk ini.`)
    setShowcase({ list: [], pick: {} })
    setPanel("")
  }
  const runHunt = () => {
    if (!hunt.keyword.trim()) return
    void startRun(project.id, async (ctx) => {
      ctx.log(`Pemburu Produk: mencari "${hunt.keyword}"…`)
      try {
        const items = await huntProducts(getRuntime().pool, hunt.market, hunt.keyword.trim(), ctx.step)
        const made = Object.fromEntries(project.products.map((p) => [p.key, true]))
        const list = (rankProducts(items, made) as any).list.slice(0, 10)
        setHunt((h) => ({ ...h, list }))
        ctx.log(`${list.length} produk terbaik ditemukan`)
      } finally { await getRuntime().pool.closeAll() }
    })
  }
  const addHunted = () => {
    const next = [text.trim(), ...hunt.list.map((x: any) => x.url)].filter(Boolean).join("\n")
    setText(next)
    applyText(next)
    setHunt((h) => ({ ...h, list: [] }))
    setPanel("")
  }

  const select = <K extends keyof ProjectInput>(k: K, label: string, options: readonly (readonly [string | number, string])[]) => (
    <label className="motion-field">
      {label}
      <select value={String(input[k])} disabled={busy} onChange={(e) => { const pick = options.find(([v]) => String(v) === e.target.value); setInput(k, (pick ? pick[0] : e.target.value) as ProjectInput[K]) }}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  )

  return (
    <>
      <div className="motion-grid">
        <section className="motion-card">
          {head}
          <label className="motion-field">
            Link produk
            <textarea rows={4} value={text} spellCheck={false} disabled={busy} placeholder="Tempel banyak link sekaligus: koma, spasi atau baris baru" onChange={(e) => setText(e.target.value)} onBlur={() => applyText(text)} />
            <span>{report || "Kolom TXT: link | link affiliate | jenis | durasi | bahasa | format"}</span>
          </label>
          <div className="affiliate-inline-actions">
            <button type="button" className="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>Impor TXT</button>
            <input ref={fileRef} type="file" accept=".txt,text/plain" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const t = await f.text(); setText(t); applyText(t); e.target.value = "" }} />
            <button type="button" className="secondary" disabled={busy || !!run.other} onClick={readEtalase}>Dari Etalase TikTok</button>
            <button type="button" className={`secondary ${panel === "hunt" ? "is-active" : ""}`} disabled={busy} onClick={() => setPanel(panel === "hunt" ? "" : "hunt")}>Pemburu Produk</button>
          </div>

          {panel === "hunt" && (
            <div className="bulk-inline-panel">
              <div className="motion-options">
                <label className="motion-field">Marketplace
                  <select value={hunt.market} onChange={(e) => setHunt((h) => ({ ...h, market: e.target.value }))}>
                    {Object.entries(HUNT_MARKETS as Record<string, { label: string }>).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
                  </select>
                </label>
                <label className="motion-field">Kata kunci<input type="text" value={hunt.keyword} onChange={(e) => setHunt((h) => ({ ...h, keyword: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") runHunt() }} placeholder="rak sepatu" /></label>
              </div>
              <div className="affiliate-inline-actions">
                <button type="button" className="secondary" disabled={busy || !!run.other || !hunt.keyword.trim()} onClick={runHunt}>Cari</button>
                {hunt.list.length > 0 && <button type="button" className="primary" onClick={addHunted}>Tambahkan {hunt.list.length} produk</button>}
              </div>
              {hunt.list.length > 0 && <ol className="affiliate-hunt">{hunt.list.map((x: any) => <li key={x.url}><b>{x.name}</b> <span className="muted">{x.priceText} · {x.soldText} · {x.why}</span></li>)}</ol>}
            </div>
          )}
          {panel === "showcase" && showcase.list.length > 0 && (
            <div className="bulk-inline-panel">
              <div className="affiliate-inline-actions">
                <button type="button" className="secondary" onClick={() => { const all = showcase.list.every((x) => showcase.pick[x.id || x.name]); setShowcase((v) => ({ ...v, pick: Object.fromEntries(v.list.map((x) => [x.id || x.name, !all])) })) }}>Pilih semua</button>
                <button type="button" className="primary" disabled={!Object.values(showcase.pick).some(Boolean)} onClick={addShowcase}>Tambahkan {Object.values(showcase.pick).filter(Boolean).length} produk</button>
                <button type="button" className="secondary" onClick={() => { setShowcase({ list: [], pick: {} }); setPanel("") }}>Tutup</button>
              </div>
              <div className="bulk-share-source-list">
                {showcase.list.map((x) => (
                  <label key={x.id || x.name} className="bulk-share-source">
                    <input type="checkbox" checked={!!showcase.pick[x.id || x.name]} onChange={(e) => setShowcase((v) => ({ ...v, pick: { ...v.pick, [x.id || x.name]: e.target.checked } }))} />
                    <span>{x.name}{x.price ? ` · ${x.price}` : ""}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <ul className="affiliate-project-list">
              {rows.map(({ p, it, label }) => {
                const name = it.facts?.shortName || it.reading?.name || it.etalase?.name || hostOf(p.url)
                const badge = badgeOf(p, it, busy)
                const pr = progressOf(it, s)
                const posted = chosenDests.filter((d) => it.posts?.[d.key])
                return (
                  <li key={p.key} className="affiliate-product">
                    <div className="affiliate-row-head">
                      <strong className="affiliate-name">{label} {name}</strong>
                      <span className={`affiliate-state is-${badge.tone}`}>{badge.text}</span>
                    </div>
                    <div className="affiliate-chips">
                      {chip("Fakta", p.status === "read" ? "ok" : p.status === "reading" ? "part" : "no")}
                      {chip("Naskah", it.script ? (it.approved ? "ok" : "part") : "no")}
                      {pr.images[1] > 0 && chip("Gambar", pr.images[0] === pr.images[1] ? "ok" : pr.images[0] ? "part" : "no", `${pr.images[0]}/${pr.images[1]}`)}
                      {pr.videos[1] > 0 && chip("Video", pr.videos[0] === pr.videos[1] ? "ok" : pr.videos[0] ? "part" : "no", `${pr.videos[0]}/${pr.videos[1]}`)}
                      {Object.values(it.checks || {}).some((c: any) => c?.verdict === "belum") && chip("Cek visual", "part", "belum dicek")}
                      {chip("Render", it.video ? "ok" : "no")}
                    </div>
                    {(it.error || p.error || (busy && it.status && it.status !== "dijeda")) && (
                      <span className={it.error || p.error ? "affiliate-error" : "muted"}>{it.error || p.error || it.status}</span>
                    )}
                    {it.script && scriptStale(s, it) && <span className="affiliate-error">Naskah ditulis untuk {scriptStale(s, it)}: ditulis ulang saat Generate.</span>}
                    {it.script && it.script.silent && !scriptStale(s, it) && <span className="muted">Tanpa bicara: video hanya pose dan gerakan, pesan lewat teks layar. Suara ditambahkan lewat Sound TikTok atau Musik FB (kartu Posting).</span>}
                    {!it.script && silentOf(s, it) && <span className="muted">Akan dibuat tanpa bicara (tanpa VO, tanpa AI Studio).</span>}
                    {posted.length > 0 && <span className="muted">{posted.map((d) => `${d.label}: ${stateText(it.posts[d.key])}`).join(" · ")}</span>}
                    <div className="affiliate-inline-actions">
                      {it.script && !it.approved && !it.video && <button type="button" className="primary" disabled={!!run.other} onClick={() => approve([p.key])}>Setujui naskah</button>}
                      {it.script && <button type="button" className="secondary" onClick={() => setOpen(open === p.key ? null : p.key)}>{open === p.key ? "Tutup naskah" : "Lihat naskah"}</button>}
                      {it.video && <button type="button" className="secondary" onClick={() => void invoke("open_folder_path", { path: String(it.video).replace(/[\\/][^\\/]+$/, "") }).catch((e) => setReport(String(e)))}>Buka folder</button>}
                      {!it.script && !busy && (
                        <label className="motion-field affiliate-compact">
                          <ContentTypeSelect compact value={p.angle || "auto"} onChange={(v) => setProduct(p.key, { angle: v === "auto" ? "" : v })} />
                        </label>
                      )}
                      {!busy && <button type="button" className="secondary" onClick={() => {
                        const products = removeProduct(project.products, p.key)
                        change({ products })
                        setText(linesOf(products))
                      }}>Hapus</button>}
                    </div>
                    {open === p.key && it.script && <ScriptPanel it={it} />}
                    {open === p.key && it.script && (
                      <PromptList it={it} s={s} busy={busy} onSave={(key, prompt, drop) => {
                        const r: any = { ...(p.result || {}) }
                        const prompts = { ...(r.prompts || {}) }
                        if (prompt) prompts[key] = prompt; else delete prompts[key]
                        const media = { ...(r.media || {}) }
                        drop.forEach((k) => delete media[k])
                        // a new picture or clip means a new render
                        const again = drop.length ? { video: undefined, outputs: undefined, square: undefined, stage: undefined } : {}
                        setProduct(p.key, { result: { ...r, prompts, media, ...again } })
                      }} />
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="motion-card">
          <h2>Video</h2>
          <label className="motion-field">
            Jenis konten
            <ContentTypeSelect value={input.angle} onChange={(v) => setInput("angle", v)} />
          </label>
          {showTalk && (
            <label className="motion-checkbox affiliate-check">
              <input type="checkbox" checked={input.talk ?? (input.angle === "mirror")} disabled={busy} onChange={(e) => setInput("talk", e.target.checked)} />
              <span>Talking / VO (mirror, try-on, flat lay)
                <small>{(input.talk ?? (input.angle === "mirror"))
                  ? "On: ada VO / orang bicara sesuai pilihan Suara."
                  : "Off: video hanya pose dan gerakan. Tanpa VO, tanpa orang bicara, tanpa AI Studio, pesan lewat teks layar. Tambahkan suaranya lewat Sound TikTok atau Musik FB di kartu Posting."}</small>
              </span>
            </label>
          )}
          <div className="motion-options">
            <label className="motion-field">
              Durasi
              <select value={custom ? CUSTOM : String(input.duration)} disabled={busy} onChange={(e) => { const own = e.target.value === CUSTOM; setCustom(own); if (own) setSeconds(String(input.duration)); else setInput("duration", Number(e.target.value)) }}>
                {DURATIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                <option value={CUSTOM}>Custom</option>
              </select>
            </label>
            {custom && (
              <label className="motion-field">
                Durasi custom (detik)
                <input type="number" min={flowPrompts.MIN_CLIP} max={MAX_DURATION} value={seconds} disabled={busy} onChange={(e) => setDuration(e.target.value)} onBlur={() => setSeconds(String(input.duration))} />
              </label>
            )}
            {clipChoice && select("clipMax", "Panjang klip maks", s.genEngine === "nexabot" ? [...CLIP_SECONDS, [15, "15 dtk"]] : CLIP_SECONDS)}
            {select("platform", "Platform", PLATFORMS)}
            {select("format", "Format", FORMATS)}
            {select("language", "Bahasa", LANGUAGES)}
            {select("videosPerProduct", "Video per produk", COUNTS.map((x) => [x, String(x)] as const))}
            {hooksWork && select("hookVariants", "Versi hook tambahan", HOOKS)}
            {select("speech", "Suara", SPEECH)}
            {select("runMode", "Cara jalan", RUN_MODES)}
          </div>
          <p className="muted">{clipNote}</p>
          {select("talent", "Talent", [["hands", "Tangan saja"], ["dna", "Orang dari character sheet"]])}
          {input.talent === "dna" && (
            <div className="motion-file">
              <div className="affiliate-inline-actions">
                {character ? <img src={character} alt="Character sheet" width={48} height={48} className="affiliate-thumb is-small" /> : null}
                <div><strong>Character sheet</strong><span title={project.characterPath}>{!project.characterPath ? "Belum ada" : character === null ? "File character sheet tidak ditemukan, pilih ulang." : project.characterPath.split(/[\\/]/).pop()}</span></div>
              </div>
              <button type="button" className="secondary" disabled={busy} onClick={() => void pickCharacter()}>{project.characterPath ? "Ganti" : "Pilih"}</button>
            </div>
          )}
          <p className="muted">Generator: {s.genEngine === "nexabot" ? "Nexabot" : "Google Flow"} · ganti di Pengaturan → Generator.</p>
        </section>
      </div>

      <PostingCard project={project} change={change} dests={dests} onPages={reloadDests} pictures={false} busy={busy || !!run.other} unsent={unsent} onPost={post} />

      <RunBar
        run={run}
        label="Generate"
        disabled={project.products.length === 0 || (input.talent === "dna" && (!project.characterPath || character === null))}
        hint={[`${done}/${videoTotal(project)} video jadi`, unread ? `${unread} link belum dibaca` : "", credits.images + credits.videos > 0 ? `±${credits.images} gambar + ${credits.videos} klip` : ""].filter(Boolean).join(" · ")}
        onGenerate={generate}
        onStop={() => stopRun(project.id)}
        left={
          <>
            {waiting > 0 && !busy && <button type="button" className="secondary" disabled={!!run.other} onClick={() => approve(rows.filter((x) => x.it.script && !x.it.approved).map((x) => x.p.key))}>Setujui semua naskah ({waiting})</button>}
            {done > 0 && <button type="button" className="secondary" onClick={() => void openFolder()}>Buka folder</button>}
          </>
        }
      />
      <RunLog id={project.id} run={run} idle="Tempel link produk lalu klik Generate: link dibaca, naskah ditulis, lalu video dibuat. Progres dan error tampil di sini." />
    </>
  )
}
