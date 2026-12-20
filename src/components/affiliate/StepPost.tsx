import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useState } from "react"
import { itemOf } from "../../affiliate/engine/run"
import type { Project } from "../../affiliate/projects"

type Props = { project: Project; change: (patch: Partial<Project>) => void; save: () => Promise<void> }
type PageInfo = { id: string; name: string }
type Mode = "now" | "schedule"

const pad = (n: number) => String(n).padStart(2, "0")
const localInput = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }

/** Post times: from `start`, `gap` minutes apart, at most `perDay` a day (the rest move to the next day). */
export function planTimes(count: number, start: number, gapMin: number, perDay: number): number[] {
  const out: number[] = []
  let t = start
  let day = new Date(start).toDateString()
  let inDay = 0
  for (let i = 0; i < count; i++) {
    if (new Date(t).toDateString() !== day) { day = new Date(t).toDateString(); inDay = 0 }
    if (inDay >= perDay) {
      const next = new Date(t)
      next.setDate(next.getDate() + 1)
      next.setHours(new Date(start).getHours(), new Date(start).getMinutes(), 0, 0)
      t = next.getTime()
      day = next.toDateString()
      inDay = 0
    }
    out.push(t)
    inDay++
    t += gapMin * 60000
  }
  return out
}

export default function StepPost({ project, change, save }: Props) {
  const [pages, setPages] = useState<{ accountId: string; page: PageInfo }[]>([])
  const [target, setTarget] = useState("")
  const [mode, setMode] = useState<Mode>("schedule")
  const [start, setStart] = useState(() => localInput(Date.now() + 30 * 60000))
  const [gap, setGap] = useState(60)
  const [perDay, setPerDay] = useState(6)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    invoke<Record<string, PageInfo[]>>("facebook_pages_list")
      .then((index) => {
        const list = Object.entries(index || {}).flatMap(([accountId, ps]) => (ps || []).map((page) => ({ accountId, page })))
        setPages(list)
        if (list.length) setTarget(`${list[0].accountId}:${list[0].page.id}`)
      })
      .catch(() => setPages([]))
  }, [])

  const ready = useMemo(() => project.products.map((p, i) => ({ p, it: itemOf(p, i + 1), n: i + 1 })).filter((x) => x.it.video), [project.products])
  const notPosted = ready.filter((x) => !x.it.posts?.facebook || x.it.posts.facebook.state === "gagal")

  const post = async () => {
    const [accountId, pageId] = target.split(":")
    const list = ready.filter((x) => picked.includes(x.p.key))
    if (!list.length || !accountId) return
    const times = mode === "schedule" ? planTimes(list.length, new Date(start).getTime(), gap, perDay) : []
    if (mode === "schedule" && times[0] < Date.now() + 10 * 60000) { setError("Jadwal pertama minimal 10 menit dari sekarang."); return }
    setError("")
    let products = project.products
    for (let i = 0; i < list.length; i++) {
      const { p, it, n } = list[i]
      setBusy(`${i + 1}/${list.length} · ${String(n).padStart(2, "0")}`)
      const captions = it.captions || {}
      const message = String(captions.shopee || captions.tiktok || Object.values(captions)[0] || it.script?.hook || "")
      let result: Record<string, unknown>
      try {
        const r: any = await invoke("facebook_publish", {
          accountId, pageId, message, link: null, photos: [], video: it.video,
          scheduleAt: mode === "schedule" ? Math.floor(times[i] / 1000) : null,
        })
        result = { state: mode === "schedule" ? "terjadwal" : "terkirim", url: r?.url || "", id: r?.post_id || r?.id || "", at: mode === "schedule" ? times[i] : Date.now() }
      } catch (e) {
        result = { state: "gagal", error: String(e), at: Date.now() }
      }
      products = products.map((x) => (x.key === p.key ? { ...x, result: { ...x.result, posts: { ...((x.result as any)?.posts || {}), facebook: result } } } : x))
      change({ products })
      await save()
    }
    setBusy("")
    setPicked([])
  }

  return (
    <div className="motion-card">
      <h2>Posting</h2>
      {ready.length === 0 ? (
        <p className="muted">Belum ada video jadi. Selesaikan langkah Jadi dulu.</p>
      ) : (
        <>
          <div className="motion-options">
            <label className="motion-field">
              Tujuan
              {pages.length === 0 ? (
                <span>Belum ada Facebook Page. Tambah akun Facebook mode Token di daftar profil Facebook.</span>
              ) : (
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  {pages.map(({ accountId, page }) => <option key={`${accountId}:${page.id}`} value={`${accountId}:${page.id}`}>Facebook Page · {page.name}</option>)}
                </select>
              )}
            </label>
            <label className="motion-field">
              Cara
              <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                <option value="schedule">Jadwalkan (Facebook yang menayangkan)</option>
                <option value="now">Posting sekarang</option>
              </select>
            </label>
            {mode === "schedule" && (
              <>
                <label className="motion-field">Post pertama<input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
                <label className="motion-field">Jarak (menit)<input type="number" min={10} max={1440} value={gap} onChange={(e) => setGap(Math.min(1440, Math.max(10, Number(e.target.value) || 60)))} /></label>
                <label className="motion-field">Maks per hari<input type="number" min={1} max={48} value={perDay} onChange={(e) => setPerDay(Math.min(48, Math.max(1, Number(e.target.value) || 6)))} /></label>
              </>
            )}
          </div>
          <ul className="affiliate-project-list">
            {ready.map(({ p, it, n }) => {
              const fb = it.posts?.facebook
              return (
                <li key={p.key}>
                  <label className="motion-checkbox affiliate-check">
                    <input type="checkbox" checked={picked.includes(p.key)} disabled={!!busy} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.key] : x.filter((k) => k !== p.key)))} />
                    <span>
                      {String(n).padStart(2, "0")} {it.facts?.shortName || p.url}
                      <small>{fb ? `Facebook: ${fb.state}${fb.at ? " · " + new Date(fb.at).toLocaleString("id-ID") : ""}${fb.error ? " · " + fb.error : ""}` : "Facebook: belum"}</small>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {error && <p className="dialog-error" role="alert">{error}</p>}
          <div className="affiliate-row-head">
            <button type="button" className="secondary" disabled={!!busy} onClick={() => setPicked(notPosted.map((x) => x.p.key))}>Pilih yang belum dipost</button>
            <button type="button" className="primary" disabled={!!busy || picked.length === 0 || !target} onClick={() => void post()}>
              {busy || (mode === "schedule" ? `Jadwalkan ${picked.length} post` : `Posting ${picked.length} sekarang`)}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
