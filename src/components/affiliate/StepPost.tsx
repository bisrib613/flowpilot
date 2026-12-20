import { useEffect, useMemo, useRef, useState } from "react"
import { itemOf } from "../../affiliate/engine/run"
import { DEFAULT_POSTING, type PostingChoice, type Project } from "../../affiliate/projects"
import { loadDests, MODE_LABEL, modesFor, pauseAfter, sendOne, stateText, timesFor, type Dest, type Mode, type PostText, type SendState } from "../../affiliate/publish"
import { getRuntime } from "../../affiliate/runtime"

type Props = { project: Project; change: (patch: Partial<Project>) => void; save: () => Promise<void> }

const pad = (n: number) => String(n).padStart(2, "0")
const localInput = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }

function captionOf(it: any, platform: string): string {
  const c = it.captions || {}
  const pick = c[platform] || c.tiktok || c.shopee || Object.values(c)[0]
  return String((pick && pick.text) || pick || it.script?.hook || "")
}

/** What a finished video says on each destination (TikTok caption on TikTok, Shopee caption elsewhere). */
function textFor(it: any, dest: Dest): PostText {
  const name = it.facts?.shortName || it.facts?.name || it.etalase?.name || ""
  const platform = dest.kind === "web" && dest.key === "tiktok" ? "tiktok" : "shopee"
  return { caption: captionOf(it, platform), title: [it.script?.hook, name].filter(Boolean).join(" | "), link: it.affiliate || it.url || "", product: it.etalase?.name || "" }
}

type Hooks = { get: () => Project; set: (patch: Partial<Project>) => void; save: () => Promise<void>; step: (line: string) => void; stopped: () => boolean }

/**
 * Sends the chosen finished videos to every chosen destination, one destination after another, and keeps each
 * result on the product (result.posts[destKey]). Used by the button here and by "Langsung posting setelah jadi".
 */
export async function publishVideos(h: Hooks, keys: string[], dests: Dest[], choice: PostingChoice, start: number): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  for (const dest of dests) {
    const list = h.get().products.map((p, i) => ({ p, it: itemOf(p, i + 1), n: i + 1 })).filter((x) => keys.includes(x.p.key) && x.it.video)
    if (!list.length) continue
    const { times } = choice.mode === "schedule" ? timesFor(dest, list.length, start, choice.gap, choice.perDay) : { times: [] as number[] }
    try {
      for (let i = 0; i < list.length; i++) {
        if (h.stopped()) return
        const { p, it, n } = list[i]
        h.step(`${dest.label} · ${i + 1}/${list.length} · ${pad(n)}`)
        const result = await sendOne(rt.pool, dest, { projectId: h.get().id, video: it.video }, textFor(it, dest), choice.mode, choice.mode === "schedule" ? times[i] : null, (line) => h.step(`${dest.label} · ${i + 1}/${list.length} · ${line}`))
        h.set({ products: h.get().products.map((x) => (x.key === p.key ? { ...x, result: { ...x.result, posts: { ...((x.result as any)?.posts || {}), [dest.key]: result } } } : x)) })
        await h.save()
        if (i < list.length - 1) await pauseAfter(dest)
      }
    } finally {
      if (dest.kind === "web") await rt.pool.close(dest.key).catch(() => undefined)
    }
  }
}

export default function StepPost({ project, change, save }: Props) {
  const [dests, setDests] = useState<Dest[]>([])
  const [start, setStart] = useState(() => localInput(Date.now() + 40 * 60000))
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const stop = useRef(false)
  const latest = useRef(project)
  latest.current = project
  const choice: PostingChoice = { ...DEFAULT_POSTING, ...(project.posting || {}) }
  const setChoice = (patch: Partial<PostingChoice>) => change({ posting: { ...choice, ...patch } })

  useEffect(() => { loadDests(false).then(setDests).catch(() => setDests([])) }, [])
  const chosen = dests.filter((d) => choice.dests.includes(d.key))
  const modes = modesFor(chosen)
  useEffect(() => { if (chosen.length && !modes.includes(choice.mode)) setChoice({ mode: modes[0] }) }, [chosen.map((d) => d.key).join(",")]) // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => project.products.map((p, i) => ({ p, it: itemOf(p, i + 1), n: i + 1 })), [project.products])
  const ready = rows.filter((x) => x.it.video)
  const notPosted = ready.filter((x) => chosen.some((d) => { const s: SendState | undefined = x.it.posts?.[d.key]; return !s || s.state === "gagal" }))

  const post = async () => {
    const startAt = new Date(start).getTime()
    if (choice.mode === "schedule") {
      for (const d of chosen) {
        const { problem } = timesFor(d, picked.length, startAt, choice.gap, choice.perDay)
        if (problem) { setError(`${d.label}: ${problem}`); return }
      }
    }
    setError("")
    stop.current = false
    try {
      await publishVideos({ get: () => latest.current, set: change, save, step: setBusy, stopped: () => stop.current }, picked, chosen, choice, startAt)
    } finally {
      setBusy("")
      setPicked([])
    }
  }

  const toggleDest = (key: string, on: boolean) => setChoice({ dests: on ? [...choice.dests, key] : choice.dests.filter((k) => k !== key) })

  return (
    <div className="motion-card">
      <h2>Posting</h2>
      <fieldset className="affiliate-exclude">
        <legend>Tujuan</legend>
        <div className="affiliate-dests">
          {dests.map((d) => (
            <label key={d.key} className="motion-checkbox affiliate-check">
              <input type="checkbox" checked={choice.dests.includes(d.key)} disabled={!!busy} onChange={(e) => toggleDest(d.key, e.target.checked)} />
              <span>{d.label}</span>
            </label>
          ))}
        </div>
        {dests.length > 0 && !dests.some((d) => d.kind === "page") && <span className="muted">Facebook Page belum terhubung (Workspace → Facebook → profil Token).</span>}
        {chosen.some((d) => d.kind === "web") && <span className="muted">TikTok, YouTube, Pinterest dan FB web memakai profil yang dipilih di Pengaturan → Profil Flowpilot.</span>}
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

      <ul className="affiliate-project-list">
        {rows.map(({ p, it, n }) => (
          <li key={p.key}>
            <label className="motion-checkbox affiliate-check">
              <input type="checkbox" checked={picked.includes(p.key)} disabled={!!busy || !it.video} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.key] : x.filter((k) => k !== p.key)))} />
              <span>
                {pad(n)} {it.facts?.shortName || it.etalase?.name || p.url}
                <small>
                  {!it.video ? "belum jadi" : chosen.length === 0 ? "pilih tujuan dulu" : chosen.map((d) => `${d.label}: ${stateText(it.posts?.[d.key])}`).join(" · ")}
                </small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {busy && <p className="muted" role="status">{busy}</p>}
      <div className="affiliate-row-head">
        <button type="button" className="secondary" disabled={!!busy || chosen.length === 0} onClick={() => setPicked(notPosted.map((x) => x.p.key))}>Pilih yang belum dipost</button>
        <div className="affiliate-inline-actions">
          {busy && <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti setelah post ini</button>}
          <button type="button" className="primary" disabled={!!busy || picked.length === 0 || chosen.length === 0} onClick={() => void post()}>
            {choice.mode === "schedule" ? `Jadwalkan ${picked.length} post` : choice.mode === "draft" ? `Isi ${picked.length} draf` : `Posting ${picked.length} sekarang`}
          </button>
        </div>
      </div>
      <label className="motion-checkbox affiliate-check">
        <input type="checkbox" checked={choice.auto} onChange={(e) => setChoice({ auto: e.target.checked })} />
        <span>Langsung posting setelah jadi<small>Video yang selesai di langkah Jadi langsung dikirim ke tujuan yang dicentang di atas. Jadwal dimulai 40 menit setelah video jadi.</small></span>
      </label>
      {ready.length === 0 && <p className="muted">Belum ada video jadi. Selesaikan langkah Jadi dulu.</p>}
    </div>
  )
}
