// Pieces shared by the video and picture project pages, in Flow Generation's layout: the action bar, the log panel,
// the Posting card and the script panel.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { DEFAULT_POSTING, platformOf, type PlatformOpts, type PostingChoice, type Project } from "../../affiliate/projects"
import { GENERAL_SOUND, PRIVACY } from "../../affiliate/knowledge/post/ttpost.js"
import { ruleOf, scheduleProblem } from "../../affiliate/engine/send"
import { clockSlots, clockText } from "../../affiliate/schedule"
import { loadDests, MODE_LABEL, modesFor, type Dest, type Mode } from "../../affiliate/publish"
import { clearLog, type Run } from "../../affiliate/store"
import ExcludePages from "../ExcludePages"
import { angleLabel } from "./ContentTypeSelect"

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

/** The destinations the user has, loaded once per page (again after a Page was excluded or included). */
export function useDests(pictures: boolean): { dests: Dest[]; reload: () => void } {
  const [dests, setDests] = useState<Dest[]>([])
  const [n, setN] = useState(0)
  useEffect(() => { loadDests(pictures).then(setDests).catch(() => setDests([])) }, [pictures, n])
  return { dests, reload: () => setN((x) => x + 1) }
}

/** A number that may be left empty. */
function OptionalNumber({ value, min, max, disabled, onChange }: { value: number | null; min: number; max: number; disabled: boolean; onChange: (n: number | null) => void }) {
  return (
    <input type="number" min={min} max={max} value={value ?? ""} disabled={disabled} placeholder="kosong"
      onChange={(e) => onChange(e.target.value === "" ? null : Math.min(max, Math.max(0, Math.round(Number(e.target.value)) || 0)))}
      onBlur={() => { if (value !== null && value < min) onChange(value > 0 ? min : null) }} />
  )
}

/** Posting card: where, how and when; "Posting" sends everything finished that was not sent yet. */
export function PostingCard({ project, change, dests, onPages, pictures, busy, unsent, onPost }: {
  project: Project
  change: (patch: Partial<Project>) => void
  dests: Dest[]
  /** the excluded Pages changed: the destinations are read again */
  onPages: () => void
  pictures: boolean
  busy: boolean
  unsent: number
  onPost: () => void
}) {
  const choice: PostingChoice = { ...DEFAULT_POSTING, ...(project.posting || {}) }
  const setChoice = (patch: Partial<PostingChoice>) => change({ posting: { ...choice, ...patch } })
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
  const timed = choice.mode === "schedule"
  const slotsText = (d: Dest) => { const s = clockSlots(ruleOf(d, choice)); return s.length ? `Jam posting: ${s.slice(0, 8).map(clockText).join(", ")}${s.length > 8 ? ` … (${s.length} per hari)` : ""}` : "" }
  const pace = (key: "tiktok" | "youtube" | "pinterest") => timed && (
    <>
      <div className="motion-options">
        <label className="motion-field">Jarak (menit)<OptionalNumber min={10} max={1440} value={platformOf(choice, key).gap} disabled={busy} onChange={(gap) => setOpt(key, { gap })} /></label>
        <label className="motion-field">Maks per hari<OptionalNumber min={1} max={48} value={platformOf(choice, key).perDay} disabled={busy} onChange={(perDay) => setOpt(key, { perDay })} /></label>
      </div>
      {chosen.filter((d) => d.key === key).map((d) => <p key={d.key} className="muted">{slotsText(d)}</p>)}
    </>
  )
  // Pages, Threads: the card's own gap and number a day
  const common = chosen.filter((d) => d.kind !== "web" || d.key === "facebook")
  const pageCount = chosen.filter((d) => d.kind === "page").length
  const wrong = scheduleProblem(choice, chosen)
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
        <ExcludePages disabled={busy} onChange={onPages} />
        {noPage && <span>Tidak ada Facebook Page: belum terhubung (Workspace → Facebook → profil Token) atau semuanya di-exclude.</span>}
        {pictures && !dests.some((d) => d.kind === "threads") && <span>Threads muncul setelah token Threads disimpan di Pengaturan dan satu Facebook Page terhubung.</span>}
      </div>
      <div className="motion-options">
        <label className="motion-field">
          Cara
          <select value={choice.mode} disabled={busy} onChange={(e) => setChoice({ mode: e.target.value as Mode })}>
            {(["now", "schedule", "draft"] as Mode[]).map((m) => <option key={m} value={m} disabled={chosen.length > 0 && !modes.includes(m)}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        {timed && (
          <>
            <label className="motion-field">Tanggal mulai<input type="date" value={choice.day} disabled={busy} onChange={(e) => setChoice({ day: e.target.value })} /></label>
            <label className="motion-field">Dari jam<input type="time" value={choice.from} disabled={busy} onChange={(e) => setChoice({ from: e.target.value })} /></label>
            <label className="motion-field">Sampai jam<input type="time" value={choice.until} disabled={busy} onChange={(e) => setChoice({ until: e.target.value })} /></label>
            {common.length > 0 && (
              <>
                <label className="motion-field">Jarak (menit)<OptionalNumber min={10} max={1440} value={choice.gap} disabled={busy} onChange={(gap) => setChoice({ gap })} /></label>
                <label className="motion-field">Maks per hari (tiap Page)<OptionalNumber min={1} max={48} value={choice.perDay} disabled={busy} onChange={(perDay) => setChoice({ perDay })} /></label>
              </>
            )}
          </>
        )}
      </div>
      {timed && (
        wrong
          ? <p className="dialog-error" role="alert">{wrong}</p>
          : <p className="muted">{[common.length ? slotsText(common[0]) : "", `Sisanya lanjut hari berikutnya mulai ${choice.from}. Tanggal mulai kosong = hari ini.`].filter(Boolean).join(". ")}</p>
      )}
      {pageCount > 1 && (
        <label className="motion-field">
          Pembagian Page
          <select value={choice.split} disabled={busy} onChange={(e) => setChoice({ split: e.target.value as PostingChoice["split"] })}>
            <option value="share">Bagi rata: tiap {pictures ? "post" : "video"} ke satu Page</option>
            <option value="all">Semua ke semua: tiap {pictures ? "post" : "video"} ke {pageCount} Page</option>
          </select>
          <span>Hanya untuk FB Page. Tujuan lain tetap mendapat semuanya.</span>
        </label>
      )}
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
          <label className="motion-field">Username profil pribadi (opsional)<input type="text" value={fb.fbUser} disabled={busy} placeholder="contoh: nama.kamu" onChange={(e) => setOpt("facebook", { fbUser: e.target.value })} /><span>Diisi: diposting lewat tab Reels profil itu. Kosong: lewat halaman Buat postingan.</span></label>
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
        <button type="button" className="secondary" disabled={busy || !chosen.length || !unsent || !!wrong} onClick={onPost}>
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
            <b>{s.step || s.fn}</b>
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
