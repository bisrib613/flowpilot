import { useMemo, useRef, useState } from "react"
import { facts as factsLib, links } from "../../affiliate/knowledge"
import { mergeProducts, type Project, type ProductItem, type ProjectInput } from "../../affiliate/projects"
import { huntProducts, readProduct } from "../../affiliate/reader"
import { MARKETS as HUNT_MARKETS, rankProducts } from "../../affiliate/knowledge/hunter.js"
import { getRuntime } from "../../affiliate/runtime"
import ContentTypeSelect, { angleLabel } from "./ContentTypeSelect"

type Props = {
  project: Project
  change: (patch: Partial<Project>) => void
  onStart: () => void
}

const DURATIONS = [[10, "10 dtk"], [15, "15 dtk"], [20, "20 dtk"], [30, "30 dtk"]] as const
const PLATFORMS = [["tiktok", "TikTok Shop"], ["shopee", "Shopee Video"], ["both", "TikTok Shop + Shopee"]] as const
const FORMATS = [["auto", "Otomatis"], ["scene", "Per scene"], ["sequence", "Storyboard sequence"], ["full", "Storyboard full"]] as const
const LANGUAGES = [["Indonesia", "Indonesia"], ["Malaysia", "Malaysia"], ["English", "English"]] as const
const SPEECH = [["vo", "Voice over saja"], ["mix", "Voice over + talking"], ["talk", "Talking: avatar bicara"]] as const
const COUNTS = [1, 2, 3, 5, 10] as const
const HOOKS = [[0, "Tidak"], [1, "+1"], [2, "+2"], [3, "+3"], [5, "+5"]] as const

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

/** Downscales a picture to a JPEG data URL (character sheets stay small inside the project file). */
async function downscale(file: File, max = 1280): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL("image/jpeg", 0.86)
}

export default function StepInput({ project, change, onStart }: Props) {
  const input = project.input
  const [text, setText] = useState(() => project.products.map((p) => [p.url, p.affiliate, p.angle, p.duration || "", p.language, p.format].filter((x, i) => i === 0 || x).join(" | ")).join("\n"))
  const [busy, setBusy] = useState("")
  const [report, setReport] = useState("")
  const [hunt, setHunt] = useState<{ open: boolean; market: string; keyword: string; list: any[] }>({ open: false, market: "shopee", keyword: "", list: [] })
  const stop = useRef(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const charRef = useRef<HTMLInputElement>(null)

  const setInput = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => change({ input: { ...input, [k]: v } })
  const setProduct = (key: string, patch: Partial<ProductItem>) =>
    change({ products: project.products.map((p) => (p.key === key ? { ...p, ...patch } : p)) })

  const applyText = (value: string) => {
    const parsed = links.parseTxt(value) as { rows: any[]; dupes: any[]; invalid: any[] }
    change({ products: mergeProducts(project.products, parsed.rows) })
    const notes = [
      `${parsed.rows.length} link terbaca`,
      parsed.dupes.length ? `${parsed.dupes.length} dobel dibuang` : "",
      parsed.invalid.length ? `${parsed.invalid.length} baris bukan link` : "",
    ].filter(Boolean)
    setReport(notes.join(" · "))
  }

  const readAll = async () => {
    const rt = getRuntime()
    stop.current = false
    let products = project.products
    const todo = products.filter((p) => p.status !== "read")
    for (let i = 0; i < todo.length; i++) {
      const item = todo[i]
      if (stop.current) break
      setBusy(`Membaca ${i + 1}/${todo.length}: ${hostOf(item.url)}`)
      products = products.map((p) => (p.key === item.key ? { ...p, status: "reading" as const, error: undefined } : p))
      change({ products })
      try {
        const reading = await readProduct(rt.pool, item.url, (line) => setBusy(`${hostOf(item.url)}: ${line}`))
        const facts = factsLib.buildFacts(reading)
        products = products.map((p) => (p.key === item.key ? { ...p, status: "read" as const, reading, facts } : p))
      } catch (e) {
        products = products.map((p) => (p.key === item.key ? { ...p, status: "error" as const, error: String((e as Error).message || e) } : p))
      }
      change({ products })
    }
    setBusy("")
  }

  const runHunt = async () => {
    if (!hunt.keyword.trim()) return
    setBusy(`Mencari "${hunt.keyword}"…`)
    try {
      const items = await huntProducts(getRuntime().pool, hunt.market, hunt.keyword.trim(), (l) => setBusy(l))
      const made = Object.fromEntries(project.products.map((p) => [p.key, true]))
      setHunt((h) => ({ ...h, list: (rankProducts(items, made) as any).list.slice(0, 10) }))
      setReport("")
    } catch (e) { setReport(String((e as Error).message || e)) }
    finally { await getRuntime().pool.closeAll(); setBusy("") }
  }
  const addHunted = () => {
    const next = [text.trim(), ...hunt.list.map((x: any) => x.url)].filter(Boolean).join("\n")
    setText(next)
    applyText(next)
    setHunt((h) => ({ ...h, open: false, list: [] }))
  }

  const readCount = project.products.filter((p) => p.status === "read").length
  const estimate = useMemo(() => {
    const videos = project.products.reduce((n, p) => n + Math.max(1, p.videos || input.videosPerProduct), 0)
    return videos
  }, [project.products, input.videosPerProduct])

  const select = <K extends keyof ProjectInput>(k: K, label: string, options: readonly (readonly [string | number, string])[]) => (
    <label className="motion-field">
      {label}
      <select value={String(input[k])} onChange={(e) => {
        const pick = options.find(([v]) => String(v) === e.target.value)
        setInput(k, (pick ? pick[0] : e.target.value) as ProjectInput[K])
      }}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  )

  return (
    <div className="motion-card">
      <h2>Link produk</h2>
      <label className="motion-field">
        Tempel link (banyak sekaligus: koma, spasi, atau baris baru; kolom TXT: link | link affiliate | jenis | durasi | bahasa | format | video=N)
        <textarea
          rows={5}
          value={text}
          spellCheck={false}
          placeholder="https://shopee.co.id/…, https://www.tokopedia.com/…"
          onChange={(e) => setText(e.target.value)}
          onBlur={() => applyText(text)}
        />
      </label>
      <div className="affiliate-inline-actions">
        <button type="button" className="secondary" onClick={() => fileRef.current?.click()}>Impor TXT</button>
        <input ref={fileRef} type="file" accept=".txt,text/plain" hidden onChange={async (e) => {
          const f = e.target.files?.[0]; if (!f) return
          const t = await f.text(); setText(t); applyText(t); e.target.value = ""
        }} />
        <button type="button" className="secondary" onClick={() => setHunt((h) => ({ ...h, open: !h.open }))}>Pemburu Produk</button>
        <button type="button" className="primary" disabled={!!busy || project.products.length === 0 || readCount === project.products.length} onClick={() => void readAll()}>
          Ambil data ({project.products.length - readCount})
        </button>
        {busy && <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti</button>}
      </div>
      {(report || busy) && <p className="muted" role="status">{busy || report}</p>}
      {hunt.open && (
        <div className="affiliate-sub">
          <div className="motion-options">
            <label className="motion-field">Marketplace
              <select value={hunt.market} onChange={(e) => setHunt((h) => ({ ...h, market: e.target.value }))}>
                {Object.entries(HUNT_MARKETS as Record<string, { label: string }>).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
              </select>
            </label>
            <label className="motion-field">Kata kunci<input type="text" value={hunt.keyword} onChange={(e) => setHunt((h) => ({ ...h, keyword: e.target.value }))} placeholder="rak sepatu" /></label>
          </div>
          <div className="affiliate-inline-actions">
            <button type="button" className="secondary" disabled={!!busy || !hunt.keyword.trim()} onClick={() => void runHunt()}>Cari</button>
            {hunt.list.length > 0 && <button type="button" className="primary" onClick={addHunted}>Tambahkan {hunt.list.length} produk</button>}
          </div>
          {hunt.list.length > 0 && (
            <ol className="affiliate-hunt">
              {hunt.list.map((x: any) => <li key={x.url}><b>{x.name}</b> <span className="muted">{x.priceText} · {x.soldText} · {x.why}</span></li>)}
            </ol>
          )}
        </div>
      )}

      {project.products.length > 0 && (
        <ul className="affiliate-project-list">
          {project.products.map((p, i) => {
            const name = (p.facts as { shortName?: string } | undefined)?.shortName || (p.reading as { name?: string } | undefined)?.name
            return (
              <li key={p.key}>
                <div className="affiliate-project-open" role="group" aria-label={`Produk ${i + 1}`}>
                  <strong>{String(i + 1).padStart(2, "0")} {name || hostOf(p.url)}</strong>
                  <span>
                    {p.status === "read" ? "fakta terbaca" : p.status === "reading" ? "membaca…" : p.status === "error" ? `gagal: ${p.error}` : "belum dibaca"}
                    {p.affiliate ? " · link affiliate" : ""}
                    {p.videos ? ` · ${p.videos} video` : ""}
                  </span>
                </div>
                <div className="affiliate-inline-actions">
                  <label className="motion-field affiliate-compact">
                    <ContentTypeSelect compact value={p.angle || "auto"} onChange={(v) => setProduct(p.key, { angle: v === "auto" ? "" : v })} />
                  </label>
                  <button type="button" className="secondary" onClick={() => {
                    const products = project.products.filter((x) => x.key !== p.key)
                    change({ products })
                    setText(products.map((x) => x.url).join("\n"))
                  }}>Hapus</button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <h2>Talent</h2>
      <div className="motion-options">
        {select("talent", "Talent", [["hands", "Tangan saja"], ["dna", "Orang (wajah) dari character sheet"]])}
        {select("speech", "Output suara", SPEECH)}
      </div>
      {input.talent === "dna" && (
        <div className="affiliate-inline-actions">
          {project.character ? (
            <img src={project.character} alt="Character sheet" width={96} height={96} className="affiliate-thumb" />
          ) : (
            <span className="muted">Belum ada character sheet.</span>
          )}
          <button type="button" className="secondary" onClick={() => charRef.current?.click()}>{project.character ? "Ganti" : "+ Unggah"} character sheet</button>
          <input ref={charRef} type="file" accept="image/*" hidden onChange={async (e) => {
            const f = e.target.files?.[0]; if (!f) return
            change({ character: await downscale(f) }); e.target.value = ""
          }} />
        </div>
      )}

      <h2>Video</h2>
      <label className="motion-field">
        Jenis konten
        <ContentTypeSelect value={input.angle} onChange={(v) => setInput("angle", v)} />
      </label>
      <div className="motion-options">
        {select("duration", "Durasi", DURATIONS)}
        {select("platform", "Platform", PLATFORMS)}
        {select("format", "Format gambar → video", FORMATS)}
        {select("language", "Bahasa", LANGUAGES)}
        {select("videosPerProduct", "Video per produk", COUNTS.map((n) => [n, String(n)] as const))}
        {select("hookVariants", "Versi hook tambahan", HOOKS)}
      </div>
      <fieldset className="affiliate-exclude">
        <legend>Cara jalan</legend>
        {([["review", "Cek tiap langkah", "Berhenti setelah naskah untuk dicek."], ["full", "Full auto", "Langsung sampai video jadi; berhenti hanya untuk hal yang butuh kamu."]] as const).map(([v, l, h]) => (
          <label key={v} className="motion-checkbox affiliate-check">
            <input type="radio" name="runMode" checked={input.runMode === v} onChange={() => setInput("runMode", v)} />
            <span>{l}<small>{h}</small></span>
          </label>
        ))}
      </fieldset>
      <div className="affiliate-row-head">
        <span className="muted">
          {project.products.length} produk · {estimate} video · {readCount}/{project.products.length} fakta terbaca · jenis {angleLabel(input.angle)}
        </span>
        <button type="button" className="primary" disabled={readCount === 0 || !!busy || (input.talent === "dna" && !project.character)} onClick={onStart}>
          Mulai
        </button>
      </div>
    </div>
  )
}
