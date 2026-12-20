import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useRef, useState } from "react"
import { itemOf } from "../../affiliate/engine/run"
import * as fbw from "../../affiliate/knowledge/post/fbweb.js"
import * as pin from "../../affiliate/knowledge/post/pinpost.js"
import * as tt from "../../affiliate/knowledge/post/ttpost.js"
import * as yt from "../../affiliate/knowledge/post/ytpost.js"
import { postOnWeb, type WebTarget } from "../../affiliate/posting"
import type { Project } from "../../affiliate/projects"
import { getRuntime } from "../../affiliate/runtime"

type Props = { project: Project; change: (patch: Partial<Project>) => void; save: () => Promise<void> }
type PageInfo = { id: string; name: string }
type Mode = "now" | "schedule" | "draft"
type Dest = { key: string; label: string; kind: "page"; accountId: string; pageId: string } | { key: WebTarget; label: string; kind: "web" }

const pad = (n: number) => String(n).padStart(2, "0")
const localInput = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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

const WEB: { key: WebTarget; label: string; modes: Mode[] }[] = [
  { key: "tiktok", label: "TikTok Studio", modes: ["schedule", "draft", "now"] },
  { key: "youtube", label: "YouTube Studio (Shorts)", modes: ["schedule", "draft", "now"] },
  { key: "pinterest", label: "Pinterest", modes: ["schedule", "draft", "now"] },
  { key: "facebook", label: "Facebook web (profil browser)", modes: ["now", "draft"] },
]
const MODE_LABEL: Record<Mode, string> = { now: "Posting sekarang", schedule: "Jadwalkan (platform yang menayangkan)", draft: "Draf / isi saja, tekan Posting sendiri" }
const PLANNERS: Partial<Record<WebTarget, any>> = { tiktok: tt, youtube: yt, pinterest: pin }
const PAUSE: Record<WebTarget, number[]> = { tiktok: tt.PAUSE_SEC, youtube: yt.PAUSE_SEC, pinterest: pin.PAUSE_SEC, facebook: fbw.PAUSE_SEC }

function captionOf(it: any, platform: string): string {
  const c = it.captions || {}
  const pick = c[platform] || c.tiktok || c.shopee || Object.values(c)[0]
  return String((pick && pick.text) || pick || it.script?.hook || "")
}

/** The job of each web poster, built like Affiauto's panel did. */
function jobFor(target: WebTarget, it: any, mode: Mode, at: number | null): Record<string, unknown> {
  const name = it.facts?.shortName || it.facts?.name || ""
  const link = it.affiliate || it.url || ""
  if (target === "tiktok") return { caption: tt.tiktokCaption(captionOf(it, "tiktok")), mode, at, privacy: "everyone", product: "", sound: null, aiLabel: true, disclose: false }
  if (target === "youtube") return { title: yt.ytTitle([it.script?.hook, name].filter(Boolean).join(" | "), name), description: yt.ytDescription(captionOf(it, "shopee") + (link ? "\n\n" + link : "")), mode, at, altered: true }
  if (target === "pinterest") return { title: pin.pinTitle(name, it.script?.hook), description: pin.pinDescription(captionOf(it, "shopee")), link, board: "", mode, at }
  return { caption: fbw.webCaption(captionOf(it, "shopee"), link, true), links: link ? [link] : [], product: false, autoPost: mode === "now", music: null }
}

export default function StepPost({ project, change, save }: Props) {
  const [pages, setPages] = useState<Dest[]>([])
  const [destKey, setDestKey] = useState("")
  const [mode, setMode] = useState<Mode>("schedule")
  const [start, setStart] = useState(() => localInput(Date.now() + 40 * 60000))
  const [gap, setGap] = useState(60)
  const [perDay, setPerDay] = useState(6)
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const stop = useRef(false)

  useEffect(() => {
    invoke<Record<string, PageInfo[]>>("facebook_pages_list")
      .then((index) => setPages(Object.entries(index || {}).flatMap(([accountId, ps]) => (ps || []).map((page) => ({ key: `fb:${accountId}:${page.id}`, label: `Facebook Page · ${page.name}`, kind: "page" as const, accountId, pageId: page.id })))))
      .catch(() => setPages([]))
  }, [])

  const dests: Dest[] = useMemo(() => [...pages, ...WEB.map((w) => ({ key: w.key, label: w.label, kind: "web" as const }))], [pages])
  const dest = dests.find((d) => d.key === destKey) || dests[0]
  const modes: Mode[] = !dest ? [] : dest.kind === "page" ? ["schedule", "now"] : WEB.find((w) => w.key === dest.key)!.modes
  useEffect(() => { if (dest && !modes.includes(mode)) setMode(modes[0]) }, [dest?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const ready = useMemo(() => project.products.map((p, i) => ({ p, it: itemOf(p, i + 1), n: i + 1 })).filter((x) => x.it.video), [project.products])
  const stateOf = (it: any) => (dest ? it.posts?.[dest.key] : null)
  const notPosted = ready.filter((x) => { const s = stateOf(x.it); return !s || s.state === "gagal" })

  const post = async () => {
    if (!dest) return
    const list = ready.filter((x) => picked.includes(x.p.key))
    if (!list.length) return
    const startAt = new Date(start).getTime()
    const planner = dest.kind === "web" ? PLANNERS[dest.key] : null
    const times = mode === "schedule" ? (planner ? planner.planTimes(list.length, startAt, gap, perDay) : planTimes(list.length, startAt, gap, perDay)) : []
    if (mode === "schedule") {
      const bad = planner ? planner.checkTime(times[0], Date.now()) : times[0] < Date.now() + 10 * 60000 ? "Jadwal pertama minimal 10 menit dari sekarang." : ""
      if (bad) { setError(String(bad)); return }
    }
    setError("")
    stop.current = false
    const rt = getRuntime()
    await rt.refresh()
    let products = project.products
    try {
      for (let i = 0; i < list.length; i++) {
        if (stop.current) break
        const { p, it, n } = list[i]
        setBusy(`${i + 1}/${list.length} · ${String(n).padStart(2, "0")}`)
        const at = mode === "schedule" ? times[i] : null
        let result: Record<string, unknown>
        try {
          if (dest.kind === "page") {
            const r: any = await invoke("facebook_publish", { accountId: dest.accountId, pageId: dest.pageId, message: captionOf(it, "shopee"), link: null, photos: [], video: it.video, scheduleAt: at ? Math.floor(at / 1000) : null })
            result = { state: at ? "terjadwal" : "terkirim", url: r?.url || "", at: at || Date.now() }
          } else {
            const r = await postOnWeb(rt.pool, dest.key, it.video, jobFor(dest.key, it, mode, at), (ev) => setBusy(`${i + 1}/${list.length} · ${ev?.phase || ""} ${ev?.pct ? ev.pct + "%" : ""}`.trim()))
            if (!r.ok) throw new Error(r.error || "gagal")
            result = { state: mode === "schedule" ? "terjadwal" : mode === "draft" ? "draf" : "terkirim", url: r.url || "", at: at || Date.now() }
          }
        } catch (e) {
          const msg = String((e as Error).message || e)
          const advice: any = dest.kind === "web" ? (dest.key === "tiktok" ? tt : dest.key === "youtube" ? yt : dest.key === "pinterest" ? pin : fbw).explainError(msg) : null
          result = { state: "gagal", error: msg, fix: typeof advice === "string" ? advice : (advice && advice.fix) || "", at: Date.now() }
        }
        products = products.map((x) => (x.key === p.key ? { ...x, result: { ...x.result, posts: { ...((x.result as any)?.posts || {}), [dest.key]: result } } } : x))
        change({ products })
        await save()
        // a person's pace between posts on the web pages
        if (dest.kind === "web" && i < list.length - 1) {
          const [a, b] = PAUSE[dest.key]
          await sleep((a + Math.random() * (b - a)) * 1000)
        }
      }
    } finally {
      if (dest.kind === "web") await rt.pool.close(dest.key === "facebook" ? "facebook" : dest.key).catch(() => undefined)
      setBusy("")
      setPicked([])
    }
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
              <select value={dest?.key || ""} onChange={(e) => setDestKey(e.target.value)}>
                {dests.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
              </select>
              {dest?.kind === "web" && <span>Memakai profil {dest.key === "facebook" ? "Facebook (mode normal)" : dest.label.split(" ")[0]} di Flowpilot (Pengaturan → Profil Flowpilot).</span>}
            </label>
            <label className="motion-field">
              Cara
              <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                {modes.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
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
              const st = stateOf(it)
              return (
                <li key={p.key}>
                  <label className="motion-checkbox affiliate-check">
                    <input type="checkbox" checked={picked.includes(p.key)} disabled={!!busy} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, p.key] : x.filter((k) => k !== p.key)))} />
                    <span>
                      {String(n).padStart(2, "0")} {it.facts?.shortName || p.url}
                      <small>{st ? `${st.state}${st.at ? " · " + new Date(st.at).toLocaleString("id-ID") : ""}${st.error ? " · " + st.error : ""}${st.fix ? " · " + st.fix : ""}` : "belum"}</small>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {error && <p className="dialog-error" role="alert">{error}</p>}
          <div className="affiliate-row-head">
            <button type="button" className="secondary" disabled={!!busy} onClick={() => setPicked(notPosted.map((x) => x.p.key))}>Pilih yang belum dipost</button>
            <div className="affiliate-inline-actions">
              {busy && <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti setelah post ini</button>}
              <button type="button" className="primary" disabled={!!busy || picked.length === 0 || !dest} onClick={() => void post()}>
                {busy || (mode === "schedule" ? `Jadwalkan ${picked.length} post` : mode === "draft" ? `Isi ${picked.length} post` : `Posting ${picked.length} sekarang`)}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
