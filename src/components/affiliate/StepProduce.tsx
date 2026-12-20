import { useEffect, useRef, useState } from "react"
import { creditEstimate, itemOf, runProject } from "../../affiliate/engine/run"
import { recheck } from "../../affiliate/engine/video"
import type { Project } from "../../affiliate/projects"
import { angleLabel } from "./ContentTypeSelect"

type Props = {
  project: Project
  change: (patch: Partial<Project>) => void
  save: () => Promise<void>
  getProject: () => Project
}

const STAGE: Record<string, string> = { naskah: "Naskah siap", review: "Naskah perlu dicek", jadi: "Video jadi", gagal: "Gagal" }

export default function StepProduce({ project, change, save, getProject }: Props) {
  const [running, setRunning] = useState(false)
  const [log, setLog] = useState<string[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const stop = useRef(false)
  const credits = creditEstimate(project)
  const read = project.products.filter((p) => p.status === "read")

  useEffect(() => () => { stop.current = true }, [])

  const start = async () => {
    if (credits.images + credits.videos > 0 && !window.confirm(`Generate di Google Flow: sekitar ${credits.images} gambar + ${credits.videos} video. Lanjutkan?`)) return
    stop.current = false
    setRunning(true)
    try {
      await runProject({
        get: getProject,
        set: change,
        save,
        log: (line) => setLog((l) => [...l.slice(-199), line]),
        stopped: () => stop.current,
      })
    } catch (e) {
      setLog((l) => [...l, `Berhenti: ${String((e as Error).message || e)}`])
    } finally {
      setRunning(false)
    }
  }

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
        {read.length} produk · {project.input.runMode === "review" ? "Cek tiap langkah: video dibuat setelah naskah disetujui" : "Full auto: naskah yang lolos cek langsung dibuat videonya"}
        {credits.images + credits.videos > 0 ? ` · sisa generate Flow ±${credits.images} gambar + ${credits.videos} video` : ""}
      </p>

      <ul className="affiliate-project-list">
        {project.products.map((p, i) => {
          const it = itemOf(p, i + 1)
          const name = it.facts?.shortName || it.reading?.name || p.url
          const stage = it.video ? "jadi" : it.stage || (p.status === "read" ? "" : "belum dibaca")
          const findings = (it.report && (it.report.findings || it.report.issues)) || []
          return (
            <li key={p.key} className="affiliate-product">
              <div className="affiliate-project-open">
                <strong>{String(i + 1).padStart(2, "0")} {name}</strong>
                <span>
                  {it.status || STAGE[stage] || stage || "menunggu"}
                  {it.angle ? ` · ${angleLabel(it.angle)}` : ""}
                  {it.chosenFormat ? ` · ${it.chosenFormat}` : ""}
                  {it.error ? ` · ${it.error}` : ""}
                </span>
              </div>
              <div className="affiliate-inline-actions">
                {it.script && <button type="button" className="secondary" onClick={() => setOpen(open === p.key ? null : p.key)}>{open === p.key ? "Tutup naskah" : "Lihat naskah"}</button>}
                {it.script && !it.approved && !it.video && <button type="button" className="primary" disabled={running} onClick={() => approve(p.key)}>Setujui naskah</button>}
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
              {it.video && <span className="muted affiliate-path">{it.video}</span>}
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
