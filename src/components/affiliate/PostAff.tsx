import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { emptyPostAff, runPostAff, type PostAffState } from "../../affiliate/engine/postaff"
import { affiautoSettings, } from "../../affiliate/engine/video"
import { projectRoot } from "../../affiliate/engine/run"
import { postAff as pa, influencer as inf } from "../../affiliate/knowledge"
import { loadDests, MODE_LABEL, modesFor, pauseAfter, sendOne, stateText, timesFor, type Dest, type Mode } from "../../affiliate/publish"
import { DEFAULT_POSTING, type PostingChoice, type Project } from "../../affiliate/projects"
import { getRuntime } from "../../affiliate/runtime"

type Props = { project: Project; change: (patch: Partial<Project>) => void; save: () => Promise<void>; getProject: () => Project }

const stateOf = (project: Project): PostAffState => {
  const st = project.postAff || emptyPostAff()
  return { ...st, cfg: pa.normalise({ cfg: st.cfg }).cfg }
}

async function downscale(file: File, max = 1280): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL("image/jpeg", 0.88)
}

const COUNTS = [1, 2, 3, 5, 10]
const FONTS = Object.entries(inf.TEXT_FONTS as Record<string, any[]>).map(([k, v]) => [k, v[0]] as const)
const STYLES = Object.entries(inf.TEXT_STYLES as Record<string, string>)
const POSITIONS = Object.entries(inf.TEXT_POS as Record<string, string>)

/** ① Masukkan for picture posts: Affiauto's Post Aff sections 1 and 2 (sources, pictures and captions). */
export function PostAffInput({ project, change, onStart, head }: { project: Project; change: Props["change"]; onStart: () => void; head?: ReactNode }) {
  const st = stateOf(project)
  const c = st.cfg
  const avatarRef = useRef<HTMLInputElement>(null)
  const set = (patch: Record<string, unknown>) => change({ postAff: { ...st, cfg: pa.normalise({ cfg: { ...c, ...patch } }).cfg } })
  const check = (k: string, label: string, hint?: string) => (
    <label className="motion-checkbox affiliate-check">
      <input type="checkbox" checked={!!c[k]} onChange={(e) => set({ [k]: e.target.checked })} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  )
  const select = (k: string, label: string, options: readonly (readonly [string | number, string])[]) => (
    <label className="motion-field">
      {label}
      <select value={String(c[k])} onChange={(e) => { const pick = options.find(([v]) => String(v) === e.target.value); set({ [k]: pick ? pick[0] : e.target.value }) }}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  )
  const links = pa.parseLinks(c.links || "").length
  const total = c.useLinks && pa.onlyLinks(c) ? links * c.nCaptions : null
  const sourceOn = c.useRek || c.useKw || c.useLinks
  return (
    <div className="motion-card">
      {head}
      <h2>Sumber produk</h2>
      {check("useRek", "Riset dari Shopee Rekomendasi")}
      {c.useRek && select("category", "Kategori", (pa.CATEGORIES as any[]).map((x) => [x[0], x[1]] as const))}
      {check("useKw", "Cari berdasarkan kata kunci")}
      {c.useKw && <label className="motion-field">Kata kunci (maks. 10, pisahkan koma)<input type="text" value={c.keywords} onChange={(e) => set({ keywords: e.target.value })} /></label>}
      {check("useLinks", "Pakai link Shopee sendiri")}
      {c.useLinks && (
        <label className="motion-field">
          Link Shopee (banyak sekaligus: koma, spasi atau baris baru)
          <textarea rows={4} value={c.links} spellCheck={false} onChange={(e) => set({ links: e.target.value })} placeholder="https://shopee.co.id/…, https://s.shopee.co.id/…" />
          <span>{links} link terbaca.</span>
        </label>
      )}
      {(c.useRek || c.useKw) && <label className="motion-field">Jumlah produk (1–50)<input type="number" min={1} max={50} value={c.nProducts} onChange={(e) => set({ nProducts: Number(e.target.value) })} /></label>}
      <div className="motion-field">
        Jumlah post per link (caption beda-beda)
        <div className="bulk-template-switch" role="radiogroup" aria-label="Post per link">
          {COUNTS.map((n) => <button key={n} type="button" role="radio" aria-checked={c.nCaptions === n} className={`secondary ${c.nCaptions === n ? "is-active" : ""}`} onClick={() => set({ nCaptions: n })}>{n} post</button>)}
        </div>
        <input type="number" min={1} max={30} value={c.nCaptions} aria-label="Post per link" onChange={(e) => set({ nCaptions: Number(e.target.value) })} />
        {total !== null && <span>{links} link × {c.nCaptions} post = {total} post, tiap post caption dan angle berbeda.</span>}
      </div>

      <h2>Gambar &amp; caption</h2>
      {check("influencer", "Mode influencer", "Tiap post jadi carousel 1–5 foto avatarmu bareng produknya, latar beda-beda.")}
      {c.influencer && (
        <>
          <div className="affiliate-inline-actions">
            {project.avatar ? <img src={project.avatar} alt="Avatar" width={96} height={96} className="affiliate-thumb" /> : <span className="muted">Belum ada avatar.</span>}
            <button type="button" className="secondary" onClick={() => avatarRef.current?.click()}>{project.avatar ? "Ganti avatar" : "+ Unggah avatar"}</button>
            <input ref={avatarRef} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; change({ avatar: await downscale(f) }); e.target.value = "" }} />
          </div>
          <div className="motion-options">
            {select("slides", "Gambar per carousel", [1, 2, 3, 4, 5].map((n) => [n, String(n)] as const))}
          </div>
          {check("slideText", "Teks hook di tiap gambar")}
          {c.slideText && (
            <div className="motion-options">
              {select("textFont", "Font", FONTS)}
              {select("textStyle", "Gaya", STYLES)}
              {select("textPos", "Posisi", POSITIONS)}
            </div>
          )}
          {check("slideVideo", "Gambar jadi video slide", "Untuk TikTok, YouTube Shorts, Pinterest dan Reels.")}
        </>
      )}
      {!c.influencer && check("imgPerPost", "Tiap post gambar Flow sendiri", "Mati = satu gambar per produk untuk semua post-nya.")}
      <div className="motion-options">
        {select("aspect", "Rasio", pa.ASPECTS as any)}
        {select("language", "Bahasa caption", [["", "Ikut Pengaturan"], ["Indonesia", "Indonesia"], ["Malaysia", "Malaysia"], ["English", "English"]])}
      </div>
      {!c.influencer && check("capGpt", "Caption lewat ChatGPT web (pola prompt sendiri)")}
      {c.capGpt && !c.influencer && <label className="motion-field">Pola prompt ChatGPT<textarea rows={5} value={c.capPrompt} onChange={(e) => set({ capPrompt: e.target.value })} /></label>}
      {check("withLink", "+ Link affiliate di caption")}
      <div className="affiliate-row-head">
        <span className="muted">{st.posts.length} post di Library</span>
        <button type="button" className="primary" disabled={!sourceOn || (c.influencer && !project.avatar)} onClick={onStart}>Mulai</button>
      </div>
    </div>
  )
}

function Thumb({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState("")
  useEffect(() => { let on = true; invoke<string>("affiliate_read_image", { path }).then((d) => on && setSrc(d)).catch(() => undefined); return () => { on = false } }, [path])
  return src ? <img src={src} alt={alt} width={96} height={128} className="affiliate-thumb" /> : <span className="affiliate-thumb" aria-hidden="true" />
}

/** ② Jadi for picture posts: the run and the post library. */
export function PostAffLibrary({ project, change, save, getProject, kick = 0 }: Props & { kick?: number }) {
  const [running, setRunning] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [stepText, setStepText] = useState("")
  const stop = useRef(false)
  const st = stateOf(project)

  const start = async () => {
    const rt = getRuntime()
    await rt.refresh()
    stop.current = false
    setRunning(true)
    const live = stateOf(getProject())
    try {
      const root = await projectRoot(getProject())
      await runPostAff({
        pool: rt.pool,
        settings: affiautoSettings(rt.settings(), getProject().input),
        root,
        st: live,
        avatar: getProject().avatar,
        log: (l) => setLog((x) => [...x.slice(-199), l]),
        step: setStepText,
        stopped: () => stop.current,
        save: async () => { change({ postAff: { ...live, products: [...live.products], posts: [...live.posts], history: [...live.history] } }); await save() },
      })
    } catch (e) {
      setLog((x) => [...x, "Berhenti: " + String((e as Error).message || e)])
    } finally {
      await rt.pool.closeAll()
      change({ postAff: { ...live } })
      await save()
      setRunning(false)
      setStepText("")
    }
  }

  useEffect(() => { if (kick > 0 && !running) void start() }, [kick]) // eslint-disable-line react-hooks/exhaustive-deps

  const editCaption = (id: string, caption: string) => change({ postAff: { ...st, posts: st.posts.map((p) => (p.id === id ? { ...p, caption } : p)) } })
  const remove = (id: string) => change({ postAff: { ...st, posts: st.posts.filter((p) => p.id !== id) } })

  return (
    <div className="motion-card">
      <div className="affiliate-row-head">
        <h2>Library Post</h2>
        {running
          ? <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti setelah langkah ini</button>
          : <button type="button" className="primary" onClick={() => void start()}>Mulai riset &amp; buat post</button>}
      </div>
      {stepText && <p className="muted" role="status">{stepText}</p>}
      {st.posts.length === 0 && <p className="muted">Belum ada post.</p>}
      <ul className="affiliate-project-list">
        {st.posts.map((p) => (
          <li key={p.id} className="affiliate-product">
            <div className="affiliate-inline-actions">
              {(p.images && p.images.length ? p.images : p.image ? [p.image] : []).slice(0, 5).map((img: string) => <Thumb key={img} path={img} alt={p.name} />)}
            </div>
            <label className="motion-field">
              {p.name}{p.findings && p.findings.length ? ` · ${p.findings.length} temuan cek` : ""}{p.video ? " · ada video slide" : ""}
              <textarea rows={4} value={p.caption || ""} disabled={running} onChange={(e) => editCaption(p.id, e.target.value)} />
            </label>
            <div className="affiliate-inline-actions">
              <button type="button" className="secondary" disabled={running} onClick={() => remove(p.id)}>Hapus</button>
            </div>
          </li>
        ))}
      </ul>
      {log.length > 0 && (
        <details className="motion-log-box" open={running}>
          <summary>Log ({log.length})</summary>
          <ol className="motion-log-list">{log.slice(-60).map((l, k) => <li key={k}>{l}</li>)}</ol>
        </details>
      )}
    </div>
  )
}

/** ③ Posting for picture posts: Facebook Pages and Threads (pictures or carousel), the web pages (slide video). */
export function PostAffPost({ project, change, save }: Omit<Props, "getProject">) {
  const st = stateOf(project)
  const cfg = st.cfg
  const [dests, setDests] = useState<Dest[]>([])
  const [start, setStart] = useState(() => { const d = new Date(Date.now() + 40 * 60000); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}` })
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const stop = useRef(false)
  const latest = useRef(project)
  latest.current = project
  const choice: PostingChoice = { ...DEFAULT_POSTING, ...(project.posting || {}) }
  const setChoice = (patch: Partial<PostingChoice>) => change({ posting: { ...choice, ...patch } })
  useEffect(() => { loadDests(true).then(setDests).catch(() => setDests([])) }, [])
  const chosen = dests.filter((d) => choice.dests.includes(d.key))
  const modes = modesFor(chosen)
  useEffect(() => { if (chosen.length && !modes.includes(choice.mode)) setChoice({ mode: modes[0] }) }, [chosen.map((d) => d.key).join(",")]) // eslint-disable-line react-hooks/exhaustive-deps
  const picturesOf = (p: any): string[] => (p.images && p.images.length ? p.images : [p.image]).filter(Boolean)
  const canGo = (p: any, d: Dest) => (d.kind === "web" ? !!p.video : picturesOf(p).length > 0)

  const post = async () => {
    const startAt = new Date(start).getTime()
    if (choice.mode === "schedule") {
      for (const d of chosen) { const { problem } = timesFor(d, picked.length, startAt, choice.gap, choice.perDay); if (problem) { setError(`${d.label}: ${problem}`); return } }
    }
    setError("")
    stop.current = false
    const rt = getRuntime()
    await rt.refresh()
    try {
      for (const dest of chosen) {
        const list = stateOf(latest.current).posts.filter((p) => picked.includes(p.id) && canGo(p, dest))
        if (!list.length) continue
        const { times } = choice.mode === "schedule" ? timesFor(dest, list.length, startAt, choice.gap, choice.perDay) : { times: [] as number[] }
        try {
          for (let i = 0; i < list.length; i++) {
            if (stop.current) return
            const p = list[i]
            setBusy(`${dest.label} · ${i + 1}/${list.length}`)
            const text = pa.postText(p, cfg.withLink !== false)
            const result = await sendOne(rt.pool, dest, { projectId: latest.current.id, ...(dest.kind === "web" ? { video: p.video } : { images: picturesOf(p) }) }, { caption: text, title: String(p.title || p.hook || "").slice(0, 100), link: cfg.withLink !== false ? p.link || "" : "", postId: p.id }, choice.mode, choice.mode === "schedule" ? times[i] : null, (line) => setBusy(`${dest.label} · ${i + 1}/${list.length} · ${line}`))
            const now = stateOf(latest.current)
            change({ postAff: { ...now, posts: now.posts.map((x) => (x.id === p.id ? { ...x, sent: { ...(x.sent || {}), [dest.key]: result } } : x)) } })
            await save()
            if (i < list.length - 1) await pauseAfter(dest)
          }
        } finally { if (dest.kind === "web") await rt.pool.close(dest.key).catch(() => undefined) }
      }
    } finally { setBusy(""); setPicked([]) }
  }

  return (
    <div className="motion-card">
      <h2>Posting</h2>
      <fieldset className="affiliate-exclude">
        <legend>Tujuan</legend>
        <div className="affiliate-dests">
          {dests.map((d) => (
            <label key={d.key} className="motion-checkbox affiliate-check">
              <input type="checkbox" checked={choice.dests.includes(d.key)} disabled={!!busy} onChange={(e) => setChoice({ dests: e.target.checked ? [...choice.dests, d.key] : choice.dests.filter((k) => k !== d.key) })} />
              <span>{d.label}{d.kind === "web" ? <small>video slide</small> : null}</span>
            </label>
          ))}
        </div>
        {!dests.some((d) => d.kind === "threads") && <span className="muted">Threads muncul setelah token Threads disimpan (Pengaturan → Posting) dan satu Facebook Page terhubung (gambar dititipkan di sana).</span>}
        {chosen.some((d) => d.kind === "threads") && choice.mode === "schedule" && <span className="muted">Threads tidak punya jadwal: post terjadwal dikirim Flowpilot sendiri pada waktunya, jadi Flowpilot harus menyala.</span>}
      </fieldset>
      <div className="motion-options">
        <div className="motion-field">
          Cara
          <div className="bulk-template-switch" role="radiogroup" aria-label="Cara">
            {(["now", "schedule", "draft"] as Mode[]).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={choice.mode === m} disabled={!!busy || (chosen.length > 0 && !modes.includes(m))} className={`secondary ${choice.mode === m ? "is-active" : ""}`} onClick={() => setChoice({ mode: m })}>{MODE_LABEL[m]}</button>
            ))}
          </div>
        </div>
        {choice.mode === "schedule" && (
          <>
            <label className="motion-field">Mulai<input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
            <label className="motion-field">Jarak (menit)<input type="number" min={10} max={1440} value={choice.gap} onChange={(e) => setChoice({ gap: Math.min(1440, Math.max(10, Number(e.target.value) || 60)) })} /></label>
            <label className="motion-field">Maks per hari<input type="number" min={1} max={48} value={choice.perDay} onChange={(e) => setChoice({ perDay: Math.min(48, Math.max(1, Number(e.target.value) || 6)) })} /></label>
          </>
        )}
      </div>
      {st.posts.length === 0 && <p className="muted">Belum ada post. Buat dulu di langkah Jadi.</p>}
      <ul className="affiliate-project-list">
        {st.posts.map((p) => (
          <li key={p.id}>
            <label className="motion-checkbox affiliate-check">
              <input type="checkbox" checked={picked.includes(p.id)} disabled={!!busy} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.id] : x.filter((k) => k !== p.id)))} />
              <span>{p.name}<small>{chosen.length === 0 ? "pilih tujuan dulu" : chosen.map((d) => `${d.label}: ${canGo(p, d) ? stateText(p.sent?.[d.key]) : "tidak ada video slide"}`).join(" · ")}</small></span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {busy && <p className="muted" role="status">{busy}</p>}
      <div className="affiliate-row-head">
        <button type="button" className="secondary" disabled={!!busy || chosen.length === 0} onClick={() => setPicked(st.posts.filter((p) => chosen.some((d) => canGo(p, d) && (!p.sent?.[d.key] || p.sent[d.key].state === "gagal"))).map((p) => p.id))}>Pilih yang belum dipost</button>
        <div className="affiliate-inline-actions">
          {busy && <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti setelah post ini</button>}
          <button type="button" className="primary" disabled={!!busy || picked.length === 0 || chosen.length === 0} onClick={() => void post()}>
            {choice.mode === "schedule" ? `Jadwalkan ${picked.length} post` : choice.mode === "draft" ? `Isi ${picked.length} draf` : `Posting ${picked.length} sekarang`}
          </button>
        </div>
      </div>
    </div>
  )
}
