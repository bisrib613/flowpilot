import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState } from "react"
import { creditEstimate, itemOf, runProject } from "../../affiliate/engine/run"
import { affiautoSettings, plan, recheck } from "../../affiliate/engine/video"
import { DEFAULT_POSTING, type Project } from "../../affiliate/projects"
import { loadDests } from "../../affiliate/publish"
import { getRuntime } from "../../affiliate/runtime"
import { angleLabel } from "./ContentTypeSelect"
import { publishVideos } from "./StepPost"

type Props = {
  project: Project
  change: (patch: Partial<Project>) => void
  save: () => Promise<void>
  getProject: () => Project
  /** bumped by "Mulai" in step ①: start at once */
  kick?: number
}

/** How far one product is: pictures and clips made out of the plan's total (Affiauto's stage dots). */
function progressOf(it: any, s: any): { images: [number, number]; videos: [number, number] } {
  const media = it.media || {}
  const made = (prefix: string) => Object.keys(media).filter((k) => k.startsWith(prefix) && media[k]).length
  let images = 0
  let videos = 0
  try {
    const pl = plan(it, s)
    if (pl.kind === "parts") { images = pl.oneSheet ? 1 : pl.parts.length; videos = pl.parts.length }
    else { images = pl.list.filter((x: any) => x.slot < 200 && !x.frame).length; videos = pl.list.filter((x: any) => x.slot < 200).length }
  } catch { /* no script yet */ }
  if (s.genEngine === "nexabot" && s.nexabotDirect !== false) images = 0
  return { images: [Math.min(images, made("sheet:") + made("image:")), images], videos: [Math.min(videos, made("video:")), videos] }
}

type Badge = { text: string; tone: "run" | "need" | "done" | "fail" | "wait" }
function badgeOf(it: any, read: boolean, current: boolean): Badge {
  if (it.video) return { text: "✓ Jadi", tone: "done" }
  if (it.stage === "gagal" || (it.error && !current)) return { text: "Gagal", tone: "fail" }
  if (current) return { text: "● Berjalan", tone: "run" }
  if (it.script && !it.approved) return { text: "⚠ Butuh tindakan", tone: "need" }
  if (!read) return { text: "Belum dibaca", tone: "wait" }
  return { text: it.script ? "Menunggu produksi" : "Menunggu naskah", tone: "wait" }
}

const chip = (label: string, state: "ok" | "part" | "no", detail = "") => (
  <span className={`affiliate-chip is-${state}`}>{label}{detail ? ` ${detail}` : state === "ok" ? " ✓" : ""}</span>
)

export default function StepProduce({ project, change, save, getProject, kick = 0 }: Props) {
  const [running, setRunning] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [stepText, setStepText] = useState("")
  const stop = useRef(false)
  const credits = creditEstimate(project)
  const read = project.products.filter((p) => p.status === "read")
  const s = affiautoSettings(getRuntime().settings(), project.input)
  const nexabot = s.genEngine === "nexabot"
  const done = project.products.filter((p) => (p.result as any)?.video).length

  useEffect(() => () => { stop.current = true }, [])

  const start = async () => {
    const what = nexabot
      ? `Generate: ${s.nexabotDirect !== false ? "" : `±${credits.images} gambar di Google Flow + `}±${credits.videos} klip di Nexabot (kredit API Nexabot). Lanjutkan?`
      : `Generate di Google Flow: sekitar ${credits.images} gambar + ${credits.videos} video. Lanjutkan?`
    if (credits.images + credits.videos > 0 && !window.confirm(what)) return
    stop.current = false
    setRunning(true)
    const before = new Set(getProject().products.filter((p) => (p.result as any)?.video).map((p) => p.key))
    try {
      await runProject({
        get: getProject,
        set: change,
        save,
        log: (line) => { setLog((l) => [...l.slice(-199), line]); setStepText(line) },
        stopped: () => stop.current,
      })
      // "Langsung posting setelah jadi" (step ③, off by default): the videos made in this run go out now
      const choice = { ...DEFAULT_POSTING, ...(getProject().posting || {}) }
      const fresh = getProject().products.filter((p) => (p.result as any)?.video && !before.has(p.key)).map((p) => p.key)
      if (choice.auto && choice.dests.length && fresh.length && !stop.current) {
        const dests = (await loadDests(false)).filter((d) => choice.dests.includes(d.key))
        setLog((l) => [...l, `Langsung posting ${fresh.length} video ke ${dests.map((d) => d.label).join(", ")}`])
        await publishVideos({ get: getProject, set: change, save, step: setStepText, stopped: () => stop.current }, fresh, dests, choice, Date.now() + 40 * 60000)
      }
    } catch (e) {
      setLog((l) => [...l, `Berhenti: ${String((e as Error).message || e)}`])
    } finally {
      setRunning(false)
      setStepText("")
    }
  }

  useEffect(() => { if (kick > 0 && !running) void start() }, [kick]) // eslint-disable-line react-hooks/exhaustive-deps

  const approve = (key: string, all = false) => {
    change({
      products: project.products.map((p) => {
        if (!p.result || !(p.result as any).script) return p
        if (!all && p.key !== key) return p
        return { ...p, result: { ...p.result, approved: true } }
      }),
    })
  }

  const pending = project.products.filter((p) => (p.result as any)?.script && !(p.result as any)?.approved && !(p.result as any)?.video).length

  return (
    <div className="motion-card">
      <div className="affiliate-row-head">
        <h2>Jadi</h2>
        <div className="affiliate-inline-actions">
          {pending > 0 && <button type="button" className="secondary" disabled={running} onClick={() => approve("", true)}>Setujui semua naskah ({pending})</button>}
          {running
            ? <button type="button" className="secondary" onClick={() => { stop.current = true }}>Berhenti setelah langkah ini</button>
            : <button type="button" className="primary" disabled={read.length === 0} onClick={() => void start()}>Mulai / lanjutkan</button>}
        </div>
      </div>
      <p className="muted">
        {done}/{project.products.length} jadi · {nexabot ? "Generator: Nexabot" : "Generator: Google Flow"} · {project.input.runMode === "review" ? "Cek tiap langkah: video dibuat setelah naskah disetujui" : "Full auto"}
        {credits.images + credits.videos > 0 ? ` · sisa ±${credits.images} gambar + ${credits.videos} klip` : ""}
      </p>
      {running && stepText && <p className="affiliate-now" role="status">{stepText}</p>}

      <ul className="affiliate-project-list">
        {project.products.map((p, i) => {
          const it = itemOf(p, i + 1)
          const name = it.facts?.shortName || it.reading?.name || p.url
          const findings = (it.report && (it.report.findings || it.report.issues)) || []
          const badge = badgeOf(it, p.status === "read", running && !!it.status)
          const pr = progressOf(it, s)
          return (
            <li key={p.key} className="affiliate-product">
              <div className="affiliate-row-head">
                <strong>{String(i + 1).padStart(2, "0")} {name || it.etalase?.name}</strong>
                <span className={`affiliate-state is-${badge.tone}`}>{badge.text}</span>
              </div>
              <div className="affiliate-chips">
                {chip("Fakta", p.status === "read" ? "ok" : "no")}
                {chip("Naskah", it.script ? (it.approved || project.input.runMode === "full" ? "ok" : "part") : "no", it.script && !it.approved && project.input.runMode !== "full" ? "perlu dicek" : "")}
                {pr.images[1] > 0 && chip("Gambar", pr.images[0] === pr.images[1] ? "ok" : pr.images[0] ? "part" : "no", `${pr.images[0]}/${pr.images[1]}`)}
                {pr.videos[1] > 0 && chip("Video", pr.videos[0] === pr.videos[1] ? "ok" : pr.videos[0] ? "part" : "no", `${pr.videos[0]}/${pr.videos[1]}`)}
                {chip("Render", it.video ? "ok" : "no")}
              </div>
              <span className="muted">
                {it.status ? it.status : ""}
                {it.angle ? `${it.status ? " · " : ""}${angleLabel(it.angle)}` : ""}
                {it.chosenFormat ? ` · ${it.chosenFormat}` : ""}
                {it.error ? ` · ${it.error}` : ""}
              </span>
              <div className="affiliate-inline-actions">
                {it.script && <button type="button" className="secondary" onClick={() => setOpen(open === p.key ? null : p.key)}>{open === p.key ? "Tutup naskah" : "Lihat naskah"}</button>}
                {it.script && !it.approved && !it.video && <button type="button" className="primary" disabled={running} onClick={() => approve(p.key)}>Setujui naskah</button>}
                {it.video && <button type="button" className="secondary" onClick={() => void invoke("open_folder_path", { path: String(it.video).replace(/[\\/][^\\/]+$/, "") }).catch(() => undefined)}>Buka folder</button>}
              </div>
              {open === p.key && it.script && (
                <div className="affiliate-script">
                  <p><b>Hook:</b> {it.script.hook}</p>
                  <ol>
                    {(it.script.scenes || []).map((sc: any) => (
                      <li key={sc.n}>
                        <label className="motion-field">
                          VO scene {sc.n} ({sc.fn})
                          <textarea rows={2} value={sc.vo || ""} disabled={running || !!it.video} onChange={(e) => {
                            const script = { ...it.script, scenes: it.script.scenes.map((x: any) => (x.n === sc.n ? { ...x, vo: e.target.value } : x)) }
                            const next = { ...it, script }
                            recheck(next)
                            change({ products: project.products.map((x) => (x.key === p.key ? { ...x, result: { ...x.result, script, report: next.report } } : x)) })
                          }} />
                          <span>Teks layar: {sc.screen || "-"} · Aksi: {sc.action || "-"}</span>
                        </label>
                      </li>
                    ))}
                  </ol>
                  {findings.length > 0 && (
                    <div className="affiliate-findings">
                      <b>Temuan cek</b>
                      <ul>{findings.slice(0, 12).map((f: any, k: number) => <li key={k}>{typeof f === "string" ? f : `${f.rule || f.kind || ""} ${f.phrase || f.text || f.why || ""}`.trim()}</li>)}</ul>
                    </div>
                  )}
                  {it.captions && Object.entries(it.captions).map(([pl, text]) => (
                    <details key={pl}><summary>Caption {pl}</summary><pre className="affiliate-pre">{String(text)}</pre></details>
                  ))}
                </div>
              )}
              {it.video && <span className="muted affiliate-path">{it.video}{it.square ? ` · versi 1:1 ada` : ""}</span>}
            </li>
          )
        })}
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
