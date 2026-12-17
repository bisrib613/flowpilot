import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { useEffect, useRef, useState } from "react"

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

export default function ConsoleLog() {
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
  }, [entries])

  function handleScroll() {
    const el = viewportRef.current
    if (!el) return
    stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
  }

  async function copyLogs() {
    if (entries.length === 0) return
    setError("")
    const text = entries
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

  return (
    <section className="motion-workspace">
      <header>
        <h1>Log</h1>
      </header>
      <section className="motion-card bulk-log-panel" aria-label="Activity log">
        <div className="bulk-log-header">
          <span className="bulk-log-summary" role="status">
            {loading ? "Loading entries..." : `${entries.length} entries`}
          </span>
          <div className="bulk-log-tools">
            <button
              type="button"
              className="secondary"
              disabled={loading || entries.length === 0}
              onClick={() => void copyLogs()}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading || entries.length === 0}
              onClick={() => void clearLogs()}
            >
              Clear
            </button>
          </div>
        </div>

        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}

        <div
          ref={viewportRef}
          className="bulk-log-viewport"
          style={{ maxHeight: "calc(100vh - 220px)", minHeight: 340 }}
          role="log"
          aria-live="polite"
          onScroll={handleScroll}
        >
          {loading ? (
            <p className="bulk-log-empty" role="status">
              Loading recorded activity events...
            </p>
          ) : entries.length === 0 ? (
            <p className="bulk-log-empty">
              No activity recorded yet. Enable MCP Gateway in Settings or start a Bulk Video or Motion Control job to stream events here.
            </p>
          ) : (
            <ul className="bulk-log-list">
              {entries.map((entry) => (
                <li key={entry.id} className={`bulk-log-row level-${entry.level}`}>
                  <time className="bulk-log-time">{formatTime(entry.timestampMs)}</time>
                  <span className={`bulk-log-tag level-${entry.level}`}>
                    {entry.source.toUpperCase()}
                  </span>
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
