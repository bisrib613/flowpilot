import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useRef, useState } from "react"
import { Icon, Tabs } from "./ui"

type ActivityLogEntry = {
  id: number
  timestampMs: number
  source: string
  level: string
  message: string
}

function formatTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** Where a line came from, as the user knows it. */
const SOURCES = [["all", "All"], ["affiliate", "Affiliate"], ["bulk", "Flow Generation"], ["motion", "Motion Control"], ["profile", "Profiles"], ["mcp", "MCP"]] as const
type Source = (typeof SOURCES)[number][0]
const LEVELS = [["all", "All levels"], ["info", "Info"], ["ok", "OK"], ["warn", "Warning"], ["error", "Error"]] as const
const groupOf = (source: string): Source => (["affiliate", "bulk", "motion", "profile"].includes(source) ? (source as Source) : "mcp")

/** Log. `initial`: the source shown first ("View log" of a running Affiliate project). */
export default function ConsoleLog({ initial = "all" }: { initial?: Source }) {
  const [source, setSource] = useState<Source>(initial)
  const [level, setLevel] = useState<string>("all")
  const [entries, setEntries] = useState<ActivityLogEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const stickBottomRef = useRef(true)

  useEffect(() => {
    let active = true
    let unlisten: (() => void) | null = null

    setLoading(true)
    setError("")
    void invoke<ActivityLogEntry[]>("get_activity_logs")
      .then((initial) => {
        if (active && Array.isArray(initial)) setEntries(initial)
      })
      .catch((reason) => {
        if (active) setError(`Could not load activity log: ${String(reason)}`)
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    void listen<ActivityLogEntry>("activity-log", (event) => {
      if (!active || !event.payload) return
      setEntries((prev) => {
        if (prev.some((e) => e.id === event.payload.id)) return prev
        const next = [...prev, event.payload]
        return next.length > 500 ? next.slice(next.length - 500) : next
      })
    })
      .then((fn) => {
        if (active) unlisten = fn
        else fn()
      })
      .catch((reason) => {
        if (active) setError(`Live log stream unavailable: ${String(reason)}`)
      })

    return () => {
      active = false
      if (unlisten) unlisten()
    }
  }, [])

  useEffect(() => {
    const el = viewportRef.current
    if (!el || !stickBottomRef.current) return
    el.scrollTop = el.scrollHeight
  }, [entries, source, level])

  function handleScroll() {
    const el = viewportRef.current
    if (!el) return
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
  }

  async function copyLogs(rows: ActivityLogEntry[]) {
    if (rows.length === 0) return
    setError("")
    const text = rows
      .map(
        (e) =>
          `${formatTime(e.timestampMs)}  ${e.source.toUpperCase().padEnd(6, " ")}  ${e.level.toUpperCase().padEnd(5, " ")}  ${e.message}`
      )
      .join("\n")
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch (reason) {
      setError(`Could not copy activity log: ${String(reason)}`)
    }
  }

  async function clearLogs() {
    setError("")
    try {
      await invoke("clear_activity_logs")
      setEntries([])
    } catch (reason) {
      setError(`Could not clear activity log: ${String(reason)}`)
    }
  }

  const shown = entries.filter((e) => (source === "all" || groupOf(e.source) === source) && (level === "all" || e.level === level))

  return (
    <section className="motion-workspace">
      <header className="page-head">
        <h1>Log</h1>
        <div className="push">
          <button type="button" className="secondary" disabled={loading || shown.length === 0} onClick={() => void copyLogs(shown)}>
            <Icon name="copy" /> {copied ? "Copied" : "Copy"}
          </button>
          <button type="button" className="secondary" disabled={loading || entries.length === 0} onClick={() => void clearLogs()}>Clear</button>
        </div>
      </header>
      <div className="page-head">
        <Tabs label="Source" value={source} onChange={setSource} options={SOURCES} />
        <label className="push field log-level">
          <span className="sr-only">Level</span>
          <select value={level} onChange={(e) => setLevel(e.target.value)}>
            {LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="error-line" role="alert">{error}</p>}
      <section className="motion-card bulk-log-panel log-page" aria-label="Activity log">
        <div ref={viewportRef} className="bulk-log-viewport" role="log" aria-live="polite" onScroll={handleScroll}>
          {loading ? (
            <p className="bulk-log-empty" role="status">Loading the log...</p>
          ) : shown.length === 0 ? (
            <p className="bulk-log-empty">{entries.length === 0 ? "Nothing recorded yet. What Affiliate, Flow Generation, Motion Control and the MCP Gateway do shows up here." : "No entry for this filter."}</p>
          ) : (
            <ul className="bulk-log-list">
              {shown.map((entry) => (
                <li key={entry.id} className={`bulk-log-row has-source level-${entry.level}`}>
                  <time className="bulk-log-time">{formatTime(entry.timestampMs)}</time>
                  <span className={`bulk-log-tag level-${entry.level}`}>{entry.level.toUpperCase()}</span>
                  <span className="bulk-log-source">{SOURCES.find(([v]) => v === groupOf(entry.source))?.[1]}</span>
                  <span className="bulk-log-msg">{entry.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </section>
  )
}
