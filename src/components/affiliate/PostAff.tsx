import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { emptyPostAff, runPostAff, type PostAffState } from "../../affiliate/engine/postaff"
import { projectRoot } from "../../affiliate/engine/run"
import { affiautoSettings } from "../../affiliate/engine/video"
import { influencer as inf, postAff as pa } from "../../affiliate/knowledge"
import { DEFAULT_POSTING, type PostingChoice, type Project } from "../../affiliate/projects"
import { pauseAfter, sendOne, stateText, timesFor, type Dest } from "../../affiliate/publish"
import { getRuntime } from "../../affiliate/runtime"
import { startRun, stopRun, useRun, type RunCtx } from "../../affiliate/store"
import { PostingCard, RunBar, RunLog, useDests } from "./parts"

type Props = { project: Project; change: (patch: Partial<Project>) => void; head: ReactNode }

export const stateOf = (project: Project): PostAffState => {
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

function Thumb({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState("")
  useEffect(() => { let on = true; invoke<string>("affiliate_read_image", { path }).then((d) => on && setSrc(d)).catch(() => undefined); return () => { on = false } }, [path])
  return src ? <img src={src} alt={alt} width={72} height={96} className="affiliate-thumb is-post" /> : <span className="affiliate-thumb is-post" aria-hidden="true" />
}

const picturesOf = (p: any): string[] => (p.images && p.images.length ? p.images : [p.image]).filter(Boolean)
const canGo = (p: any, d: Dest) => (d.kind === "web" ? !!p.video : picturesOf(p).length > 0)
const unsentOf = (st: PostAffState, dests: Dest[]) => st.posts.filter((p) => dests.some((d) => canGo(p, d) && (!p.sent?.[d.key] || p.sent[d.key].state === "gagal")))

/** Post Aff (picture posts) on one page, in Flow Generation's layout. */
export default function PostAffProject({ project, change, head }: Props) {
  const st = stateOf(project)
  const c = st.cfg
  const run = useRun(project.id)
  const busy = run.busy
  const dests = useDests(true)
  const avatarRef = useRef<HTMLInputElement>(null)
  const set = (patch: Record<string, unknown>) => change({ postAff: { ...st, cfg: pa.normalise({ cfg: { ...c, ...patch } }).cfg } })
  const check = (k: string, label: string, hint?: string) => (
    <label className="motion-checkbox affiliate-check">
      <input type="checkbox" checked={!!c[k]} disabled={busy} onChange={(e) => set({ [k]: e.target.checked })} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  )
  const select = (k: string, label: string, options: readonly (readonly [string | number, string])[]) => (
    <label className="motion-field">
      {label}
      <select value={String(c[k])} disabled={busy} onChange={(e) => { const pick = options.find(([v]) => String(v) === e.target.value); set({ [k]: pick ? pick[0] : e.target.value }) }}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
    </label>
  )
  const links = pa.parseLinks(c.links || "").length
  const sourceOn = c.useRek || c.useKw || c.useLinks
  const choice: PostingChoice = { ...DEFAULT_POSTING, ...(project.posting || {}) }
  const chosen = dests.filter((d) => choice.dests.includes(d.key))
  const unsent = unsentOf(st, chosen)

  const generate = () => {
    void startRun(project.id, async (ctx: RunCtx) => {
      const rt = getRuntime()
      await rt.refresh()
      const live = stateOf(ctx.get())
      const root = await projectRoot(ctx.get())
      const keep = async () => { ctx.set({ postAff: { ...live, products: [...live.products], posts: [...live.posts], history: [...live.history] } }); await ctx.save() }
      try {
        const r = await runPostAff({ pool: rt.pool, settings: affiautoSettings(rt.settings(), ctx.get().input), root, st: live, avatar: ctx.get().avatar, log: ctx.log, step: ctx.step, stopped: ctx.stopped, save: keep })
        ctx.log(`selesai: ${r.products} produk, ${r.posts} post baru`)
      } finally {
        await rt.pool.closeAll()
        await keep()
      }
    })
  }

  const post = (start: number) => {
    void startRun(project.id, async (ctx: RunCtx) => {
      const rt = getRuntime()
      await rt.refresh()
      for (const dest of chosen) {
        const list = stateOf(ctx.get()).posts.filter((p) => canGo(p, dest) && (!p.sent?.[dest.key] || p.sent[dest.key].state === "gagal"))
        if (!list.length) continue
        const { times, problem } = choice.mode === "schedule" ? timesFor(dest, list.length, start, choice.gap, choice.perDay, choice) : { times: [] as number[], problem: "" }
        if (problem) { ctx.log(`${dest.label}: ${problem}`); continue }
        try {
          for (let i = 0; i < list.length; i++) {
            if (ctx.stopped()) throw new Error("Dihentikan")
            const p = list[i]
            ctx.log(`posting ${dest.label} ${i + 1}/${list.length} · ${p.name}`)
            const text = pa.postText(p, c.withLink !== false)
            const result = await sendOne(rt.pool, dest, { projectId: ctx.id, ...(dest.kind === "web" ? { video: p.video } : { images: picturesOf(p) }) }, { caption: text, title: String(p.title || p.hook || "").slice(0, 100), link: c.withLink !== false ? p.link || "" : "", postId: p.id, product: p.fullName || p.name }, choice.mode, choice.mode === "schedule" ? times[i] : null, (line) => ctx.step(`${dest.label} ${i + 1}/${list.length} · ${line}`), choice)
            if (result.state === "gagal") ctx.log(`${dest.label} gagal: ${result.error}`)
            const now = stateOf(ctx.get())
            ctx.set({ postAff: { ...now, posts: now.posts.map((x) => (x.id === p.id ? { ...x, sent: { ...(x.sent || {}), [dest.key]: result } } : x)) } })
            await ctx.save()
            if (i < list.length - 1) await pauseAfter(dest)
          }
        } finally { if (dest.kind === "web") await rt.pool.close(dest.key).catch(() => undefined) }
      }
      ctx.log("posting selesai")
    })
  }

  const editCaption = (id: string, caption: string) => change({ postAff: { ...st, posts: st.posts.map((p) => (p.id === id ? { ...p, caption } : p)) } })
  const remove = (id: string) => change({ postAff: { ...st, posts: st.posts.filter((p) => p.id !== id) } })

  return (
    <>
      <div className="motion-grid">
        <section className="motion-card">
          {head}
          <div className="motion-field">
            Sumber produk
            {check("useLinks", "Link Shopee sendiri")}
            {c.useLinks && (
              <label className="motion-field">
                <textarea rows={3} value={c.links} spellCheck={false} disabled={busy} onChange={(e) => set({ links: e.target.value })} placeholder="Banyak link sekaligus: koma, spasi atau baris baru" aria-label="Link Shopee" />
                <span>{links} link terbaca{pa.onlyLinks(c) && links ? ` · ${links} × ${c.nCaptions} post = ${links * c.nCaptions} post` : ""}</span>
              </label>
            )}
            {check("useRek", "Riset dari Shopee Rekomendasi")}
            {check("useKw", "Cari berdasarkan kata kunci")}
          </div>
          {(c.useRek || c.useKw) && (
            <div className="motion-options">
              {c.useRek && select("category", "Kategori", (pa.CATEGORIES as any[]).map((x) => [x[0], x[1]] as const))}
              {c.useKw && <label className="motion-field">Kata kunci (pisahkan koma)<input type="text" value={c.keywords} disabled={busy} onChange={(e) => set({ keywords: e.target.value })} /></label>}
              <label className="motion-field">Jumlah produk<input type="number" min={1} max={50} value={c.nProducts} disabled={busy} onChange={(e) => set({ nProducts: Number(e.target.value) })} /></label>
            </div>
          )}

          <div className="affiliate-row-head">
            <h2>Library Post</h2>
            <span className="muted">{st.posts.length} post</span>
          </div>
          {st.posts.length === 0 ? <p className="muted">Belum ada post. Klik Generate.</p> : (
            <ul className="affiliate-project-list">
              {st.posts.map((p) => (
                <li key={p.id} className="affiliate-product">
                  <div className="affiliate-post">
                    <div className="affiliate-inline-actions">{picturesOf(p).slice(0, 5).map((img) => <Thumb key={img} path={img} alt={p.name} />)}</div>
                    <label className="motion-field">
                      {p.name}
                      <textarea rows={4} value={p.caption || ""} disabled={busy} onChange={(e) => editCaption(p.id, e.target.value)} />
                    </label>
                  </div>
                  <span className="muted">
                    {[p.findings && p.findings.length ? `${p.findings.length} temuan cek` : "", p.video ? "ada video slide" : "", ...chosen.filter((d) => p.sent?.[d.key]).map((d) => `${d.label}: ${stateText(p.sent[d.key])}`)].filter(Boolean).join(" · ")}
                  </span>
                  {!busy && <div className="affiliate-inline-actions"><button type="button" className="secondary" onClick={() => remove(p.id)}>Hapus</button></div>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="motion-card">
          <h2>Gambar &amp; caption</h2>
          <div className="motion-options">
            {select("nCaptions", "Post per link", COUNTS.map((x) => [x, `${x} post`] as const))}
            {select("aspect", "Rasio", pa.ASPECTS as any)}
            {select("language", "Bahasa caption", [["", "Ikut Pengaturan"], ["Indonesia", "Indonesia"], ["Malaysia", "Malaysia"], ["English", "English"]])}
          </div>
          {check("influencer", "Mode influencer", "Carousel 1–5 foto avatarmu bersama produknya.")}
          {c.influencer && (
            <>
              <div className="motion-file">
                <div className="affiliate-inline-actions">
                  {project.avatar ? <img src={project.avatar} alt="Avatar" width={48} height={48} className="affiliate-thumb is-small" /> : null}
                  <div><strong>Avatar</strong><span>{project.avatar ? "Dipakai di semua carousel" : "Belum ada"}</span></div>
                </div>
                <button type="button" className="secondary" disabled={busy} onClick={() => avatarRef.current?.click()}>{project.avatar ? "Ganti" : "Unggah"}</button>
                <input ref={avatarRef} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; change({ avatar: await downscale(f) }); e.target.value = "" }} />
              </div>
              <div className="motion-options">{select("slides", "Gambar per carousel", [1, 2, 3, 4, 5].map((x) => [x, String(x)] as const))}</div>
              {check("slideText", "Teks hook di tiap gambar")}
              {c.slideText && <div className="motion-options">{select("textFont", "Font", FONTS)}{select("textStyle", "Gaya", STYLES)}{select("textPos", "Posisi", POSITIONS)}</div>}
              {check("slideVideo", "Gambar jadi video slide", "Untuk TikTok, YouTube Shorts, Pinterest dan FB web.")}
            </>
          )}
          {!c.influencer && check("imgPerPost", "Gambar Flow sendiri untuk tiap post", "Mati = satu gambar per produk untuk semua post-nya.")}
          {!c.influencer && check("capGpt", "Caption lewat ChatGPT web (pola prompt sendiri)")}
          {c.capGpt && !c.influencer && <label className="motion-field">Pola prompt ChatGPT<textarea rows={4} value={c.capPrompt} disabled={busy} onChange={(e) => set({ capPrompt: e.target.value })} /></label>}
          {check("withLink", "Link affiliate di caption")}
        </section>
      </div>

      <PostingCard project={project} change={change} dests={dests} pictures busy={busy || !!run.other} unsent={unsent.length} onPost={post} />

      <RunBar
        run={run}
        label="Generate"
        disabled={!sourceOn || (c.influencer && !project.avatar)}
        hint={!sourceOn ? "Pilih sumber produk dulu" : c.influencer && !project.avatar ? "Unggah avatar dulu" : `${st.posts.length} post di Library`}
        onGenerate={generate}
        onStop={() => stopRun(project.id)}
        left={st.posts.length > 0 ? <button type="button" className="secondary" onClick={() => void projectRoot(project).then((p) => invoke("open_folder_path", { path: `${p}\\postaff` })).catch(() => undefined)}>Buka folder</button> : null}
      />
      <RunLog id={project.id} run={run} idle="Pilih sumber produk lalu klik Generate: produk diriset, link affiliate dibuat, caption ditulis, lalu gambarnya dibuat di Flow." />
    </>
  )
}
