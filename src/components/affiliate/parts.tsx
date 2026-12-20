// Pieces shared by the video and picture project pages, in Flow Generation's layout: the action bar, the log panel,
// the Posting card and the script panel.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { DEFAULT_POSTING, platformOf, type PlatformOpts, type PostingChoice, type Project } from "../../affiliate/projects"
import { GENERAL_SOUND, PRIVACY } from "../../affiliate/knowledge/post/ttpost.js"
import { loadDests, MODE_LABEL, modesFor, type Dest, type Mode } from "../../affiliate/publish"
import { clearLog, type Run } from "../../affiliate/store"
import { angleLabel } from "./ContentTypeSelect"

const pad = (n: number) => String(n).padStart(2, "0")
export const localInput = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }

/** Bottom bar: Stop and the side buttons left, the hint and Generate right (Flow Generation's bulk-actions). */
export function RunBar({ run, left, hint, label, disabled, onGenerate, onStop }: {
  run: Run & { other: string | null }
  left?: ReactNode
  hint?: string
  label: string
  disabled?: boolean
  onGenerate: () => void
  onStop: () => void
}) {
  return (
    <div className="bulk-actions">
      <div className="bulk-actions-left">
        {run.busy && <button type="button" className="secondary" disabled={run.stopping} onClick={onStop}>{run.stopping ? "Menghentikan…" : "Stop"}</button>}
        {left}
      </div>
      <div className="bulk-actions-right">
        {run.other ? <span className="muted">Proyek lain sedang berjalan.</span> : !run.busy && hint ? <span className="muted">{hint}</span> : null}
        <button type="button" className="primary" disabled={run.busy || !!run.other || disabled} onClick={onGenerate}>
          {run.busy ? "Berjalan…" : label}
        </button>
      </div>
    </div>
  )
}

/** The log panel (Flow Generation's bulk-log-panel): what the run is doing now, then every line. */
export function RunLog({ id, run, idle }: { id: string; run: Run; idle: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [copied, setCopied] = useState(false)
  useEffect(() => { const el = ref.current; if (el && stick.current) el.scrollTop = el.scrollHeight }, [run.log])
  return (
    <section className="motion-card bulk-log-panel" aria-label="Log Affiliate">
      <div className="bulk-log-header">
        <div className="bulk-log-title">
          <h2>Log</h2>
          <span className="bulk-log-summary" role="status">{run.busy ? run.step || "berjalan…" : run.log.length ? "selesai" : "siap"}</span>
        </div>
        <div className="bulk-log-tools">
          <button type="button" className="secondary" disabled={!run.log.length} onClick={() => { void navigator.clipboard.writeText(run.log.map((l) => `${l.time} ${l.text}`).join("\n")).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) }) }}>{copied ? "Copied" : "Copy"}</button>
          <button type="button" className="secondary" disabled={run.busy || !run.log.length} onClick={() => clearLog(id)}>Clear</button>
        </div>
      </div>
      <div ref={ref} className="bulk-log-viewport" role="log" aria-live="polite" onScroll={() => { const el = ref.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28 }}>
        {run.log.length === 0 ? <p className="bulk-log-empty">{idle}</p> : (
          <ul className="bulk-log-list">
            {run.log.map((l, k) => (
              <li key={k} className="bulk-log-row level-info">
                <time className="bulk-log-time">{l.time}</time>
                <span className="bulk-log-msg">{l.text}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

/** The destinations the user has, loaded once per page. */
export function useDests(pictures: boolean): Dest[] {
  const [dests, setDests] = useState<Dest[]>([])
  useEffect(() => { loadDests(pictures).then(setDests).catch(() => setDests([])) }, [pictures])
  return dests
}

/** Posting card: where, how and when; "Posting" sends everything finished that was not sent yet. */
export function PostingCard({ project, change, dests, pictures, busy, unsent, onPost }: {
  project: Project
  change: (patch: Partial<Project>) => void
  dests: Dest[]
  pictures: boolean
  busy: boolean
  unsent: number
  onPost: (start: number) => void
}) {
  const choice: PostingChoice = { ...DEFAULT_POSTING, ...(project.posting || {}) }
  const setChoice = (patch: Partial<PostingChoice>) => change({ posting: { ...choice, ...patch } })
  const [start, setStart] = useState(() => localInput(Date.now() + 40 * 60000))
  const chosen = dests.filter((d) => choice.dests.includes(d.key))
  const modes = modesFor(chosen)
  useEffect(() => { if (chosen.length && !modes.includes(choice.mode)) setChoice({ mode: modes[0] }) }, [chosen.map((d) => d.key).join(",")]) // eslint-disable-line react-hooks/exhaustive-deps
  const noPage = dests.length > 0 && !dests.some((d) => d.kind === "page")
  const on = (key: string) => chosen.some((d) => d.key === key)
  const setOpt = <K extends keyof PlatformOpts>(key: K, patch: Partial<PlatformOpts[K]>) => setChoice({ platform: { ...(choice.platform || {}), [key]: { ...platformOf(choice, key), ...patch } } })
  const sw = <K extends keyof PlatformOpts>(key: K, field: keyof PlatformOpts[K] & string, label: string, note?: string) => (
    <label className="motion-checkbox affiliate-check">
      <input type="checkbox" checked={!!platformOf(choice, key)[field]} disabled={busy} onChange={(e) => setOpt(key, { [field]: e.target.checked } as Partial<PlatformOpts[K]>)} />
      <span>{label}{note && <small>{note}</small>}</span>
    </label>
  )
  const pace = <K extends "tiktok" | "youtube" | "pinterest">(key: K) => choice.mode === "schedule" && (
    <div className="motion-options">
      <label className="motion-field">Jarak (menit)<input type="number" min={10} max={1440} value={platformOf(choice, key).gap} disabled={busy} onChange={(e) => setOpt(key, { gap: Math.min(1440, Math.max(10, Number(e.target.value) || 180)) } as Partial<PlatformOpts[K]>)} /></label>
      <label className="motion-field">Maks per hari<input type="number" min={1} max={48} value={platformOf(choice, key).perDay} disabled={busy} onChange={(e) => setOpt(key, { perDay: Math.min(48, Math.max(1, Number(e.target.value) || 3)) } as Partial<PlatformOpts[K]>)} /></label>
    </div>
  )
  const tt = platformOf(choice, "tiktok")
  const fb = platformOf(choice, "facebook")
  return (
    <section className="motion-card">
      <h2>Posting</h2>
      <div className="motion-field">
        Tujuan
        <div className="affiliate-dests">
          {dests.map((d) => (
            <label key={d.key} className="motion-checkbox">
              <input type="checkbox" checked={choice.dests.includes(d.key)} disabled={busy} onChange={(e) => setChoice({ dests: e.target.checked ? [...choice.dests, d.key] : choice.dests.filter((k) => k !== d.key) })} />
              <span>{d.label}{pictures && d.kind === "web" ? " (video slide)" : ""}</span>
            </label>
          ))}
        </div>
        {noPage && <span>Facebook Page belum terhubung: Workspace → Facebook → profil Token.</span>}
        {pictures && !dests.some((d) => d.kind === "threads") && <span>Threads muncul setelah token Threads disimpan di Pengaturan dan satu Facebook Page terhubung.</span>}
      </div>
      <div className="motion-options">
        <label className="motion-field">
          Cara
          <select value={choice.mode} disabled={busy} onChange={(e) => setChoice({ mode: e.target.value as Mode })}>
            {(["now", "schedule", "draft"] as Mode[]).map((m) => <option key={m} value={m} disabled={chosen.length > 0 && !modes.includes(m)}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        {choice.mode === "schedule" && (
          <>
            <label className="motion-field">Mulai<input type="datetime-local" value={start} disabled={busy} onChange={(e) => setStart(e.target.value)} /></label>
            {chosen.some((d) => d.kind !== "web" || d.key === "facebook") && (
              <>
                <label className="motion-field">Jarak (menit){chosen.some((d) => d.kind === "web" && d.key !== "facebook") ? " · FB Page / Threads" : ""}<input type="number" min={10} max={1440} value={choice.gap} disabled={busy} onChange={(e) => setChoice({ gap: Math.min(1440, Math.max(10, Number(e.target.value) || 60)) })} /></label>
                <label className="motion-field">Maks per hari<input type="number" min={1} max={48} value={choice.perDay} disabled={busy} onChange={(e) => setChoice({ perDay: Math.min(48, Math.max(1, Number(e.target.value) || 6)) })} /></label>
              </>
            )}
          </>
        )}
      </div>
      {on("tiktok") && (
        <div className="motion-card affiliate-subcard">
          <strong>TikTok</strong>
          {sw("tiktok", "aiLabel", 'Label "AI-generated content" (wajib untuk video AI)', "Kalau tombolnya tidak bisa dinyalakan, video tidak diposting.")}
          {sw("tiktok", "disclose", "Disclose post content + Your brand", "Menandai post mempromosikan produk (affiliate).")}
          {sw("tiktok", "product", "Pasang keranjang kuning (link produk)", "Produk Etalase yang namanya cocok dengan produk video. Kalau tidak ada yang cocok, video itu tidak diupload.")}
          {sw("tiktok", "sound", "Tambah sound dari editor TikTok", "Edit → Sounds → cari → tambah → Save, sebelum caption ditulis. Suara video tetap ada, sound ditambahkan di atasnya.")}
          {tt.sound && sw("tiktok", "soundOwn", "Cari sound sendiri", tt.soundOwn ? "Hasil pertama yang dipakai di semua video." : `Mati: mencari "${GENERAL_SOUND}" dan memilih satu secara acak untuk tiap video.`)}
          {tt.sound && tt.soundOwn && <label className="motion-field">Nama sound<input type="text" value={tt.soundQuery} disabled={busy} placeholder="contoh: dj tiktokan fyp" onChange={(e) => setOpt("tiktok", { soundQuery: e.target.value })} /></label>}
          <label className="motion-field">Privasi
            <select value={tt.privacy} disabled={busy} onChange={(e) => setOpt("tiktok", { privacy: e.target.value })}>
              {(PRIVACY as [string, string][]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {choice.mode === "schedule" && tt.privacy === "self" && <span>TikTok tidak bisa menjadwalkan video "Hanya saya": dijadwalkan sebagai Semua orang.</span>}
          </label>
          {pace("tiktok")}
        </div>
      )}
      {on("facebook") && (
        <div className="motion-card affiliate-subcard">
          <strong>FB web</strong>
          {sw("facebook", "product", "Tambahkan produk")}
          {sw("facebook", "withLink", "Link affiliate di caption")}
          {sw("facebook", "music", "Tambah musik")}
          {fb.music && sw("facebook", "musicOwn", "Cari lagu sendiri", fb.musicOwn ? "" : "Mati: salah satu lagu yang disarankan Facebook.")}
          {fb.music && fb.musicOwn && <label className="motion-field">Nama lagu<input type="text" value={fb.musicQuery} disabled={busy} onChange={(e) => setOpt("facebook", { musicQuery: e.target.value })} /></label>}
          {fb.music && sw("facebook", "musicQuiet", "Pelankan musik", "Volume musik diturunkan supaya suara video tetap jelas.")}
        </div>
      )}
      {on("youtube") && (
        <div className="motion-card affiliate-subcard">
          <strong>YouTube</strong>
          {sw("youtube", "altered", 'Label "Altered or synthetic content"')}
          {pace("youtube")}
        </div>
      )}
      {on("pinterest") && (
        <div className="motion-card affiliate-subcard">
          <strong>Pinterest</strong>
          <label className="motion-field">Papan (board)<input type="text" value={platformOf(choice, "pinterest").board} disabled={busy} placeholder="Kosong = papan bawaan Pinterest" onChange={(e) => setOpt("pinterest", { board: e.target.value })} /></label>
          {sw("pinterest", "withLink", "Link affiliate di Pin")}
          {pace("pinterest")}
        </div>
      )}
      {chosen.some((d) => d.kind === "threads") && choice.mode === "schedule" && <p className="muted">Threads tidak punya jadwal: Flowpilot mengirimnya sendiri pada waktunya, jadi Flowpilot harus menyala.</p>}
      {!pictures && (
        <label className="motion-checkbox">
          <input type="checkbox" checked={choice.auto} disabled={busy} onChange={(e) => setChoice({ auto: e.target.checked })} />
          <span>Langsung posting setelah jadi</span>
        </label>
      )}
      <div className="motion-file">
        <div>
          <strong>{unsent} siap diposting</strong>
          <span>{chosen.length ? chosen.map((d) => d.label).join(", ") : "Pilih tujuan dulu"}</span>
        </div>
        <button type="button" className="secondary" disabled={busy || !chosen.length || !unsent} onClick={() => onPost(new Date(start).getTime())}>
          {choice.mode === "schedule" ? "Jadwalkan" : choice.mode === "draft" ? "Isi draf" : "Posting"}
        </button>
      </div>
    </section>
  )
}

const captionText = (c: unknown) => String((c && typeof c === "object" ? (c as { text?: string }).text : c) || "")

/** The script of one product, read-only and compact: hook, one line per scene, captions; findings when any. */
export function ScriptPanel({ it }: { it: any }) {
  const sc = it.script || {}
  const silent = !!sc.silent
  const findings = (it.report && (it.report.findings || it.report.issues)) || []
  const [copied, setCopied] = useState("")
  return (
    <div className="affiliate-script">
      <p className="muted">
        {angleLabel(it.angle || sc.angle || "")}{it.chosenFormat ? ` · ${it.chosenFormat}` : ""}{silent ? " · tanpa suara (hanya musik/suara klip)" : ""}
      </p>
      {!silent && sc.hook && <p><b>Hook:</b> {sc.hook}</p>}
      <ol className="affiliate-scenes">
        {(sc.scenes || []).map((s: any) => (
          <li key={s.n}>
            <b>{s.fn}</b>
            {!silent && s.vo && <span>“{s.vo}”</span>}
            {s.screen && <span className="muted">Teks layar: {s.screen}</span>}
            {s.action && <span className="muted">Aksi: {s.action}</span>}
          </li>
        ))}
      </ol>
      {findings.length > 0 && (
        <div className="affiliate-findings">
          <b>Temuan cek</b>
          <ul>{findings.slice(0, 12).map((f: any, k: number) => <li key={k}>{typeof f === "string" ? f : `${f.rule || f.kind || ""} ${f.phrase || f.text || f.why || ""}`.trim()}</li>)}</ul>
        </div>
      )}
      {Object.entries(it.captions || {}).map(([pl, c]) => (
        <div key={pl} className="motion-file affiliate-caption">
          <div>
            <strong>Caption {pl === "tiktok" ? "TikTok" : pl === "shopee" ? "Shopee" : pl}</strong>
            <pre className="affiliate-pre">{captionText(c)}</pre>
          </div>
          <button type="button" className="secondary" onClick={() => { void navigator.clipboard.writeText(captionText(c)).then(() => { setCopied(pl); window.setTimeout(() => setCopied(""), 1500) }) }}>{copied === pl ? "Tersalin" : "Salin"}</button>
        </div>
      ))}
    </div>
  )
}
