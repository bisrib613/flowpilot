import type { ReactNode } from "react"
import { stopRun, type Run } from "../../affiliate/store"
import { Icon } from "../ui"

/** The bottom bar: what is ready and the one main action; while it runs, the step, the progress and Stop. */
export default function RunBar({ id, run, hint, progress, error, children, onOpenLog }: {
  id: string
  run: Run & { other: string | null }
  hint: string
  /** 0 to 1, or null when it is not known */
  progress: number | null
  error?: string
  children: ReactNode
  onOpenLog: () => void
}) {
  const last = run.log[run.log.length - 1]?.text || ""
  const stopped = /^(Stopped|Paused)/.test(last) ? last : ""
  return (
    <div className="bulk-actions">
      {run.busy ? (
        <>
          <div className="grow" role="status">
            <strong className="run-step" title={run.step}>{run.stopping ? "Stopping…" : run.step || "Working…"}</strong>
            <div className="progress" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress === null ? undefined : Math.round(progress * 100)}><i style={{ width: `${Math.round((progress ?? 0.05) * 100)}%` }} /></div>
          </div>
          <div className="row">
            <button type="button" className="secondary" onClick={onOpenLog}><Icon name="log" /> View log</button>
            <button type="button" className="secondary" disabled={run.stopping} onClick={() => stopRun(id)}><Icon name="stop" size={13} /> Stop</button>
          </div>
        </>
      ) : (
        <>
          <span className={`grow ${error || stopped.startsWith("Stopped") ? "issue" : "hint"}`} role="status">{error || (run.other ? "Another project is running." : stopped || hint)}</span>
          <div className="row wrap">
            {(stopped || error) && <button type="button" className="secondary" onClick={onOpenLog}><Icon name="log" /> View log</button>}
            {children}
          </div>
        </>
      )}
    </div>
  )
}
