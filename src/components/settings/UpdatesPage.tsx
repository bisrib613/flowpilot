import { getVersion } from "@tauri-apps/api/app"
import { relaunch } from "@tauri-apps/plugin-process"
import { check, type Update } from "@tauri-apps/plugin-updater"
import { useEffect, useRef, useState } from "react"

export default function UpdatesPage() {
  type UpdatePhase = "checking" | "upToDate" | "available" | "downloading" | "installing" | "relaunching" | "error"
  const [phase, setPhase] = useState<UpdatePhase>("checking")
  const [currentVersion, setCurrentVersion] = useState("...")
  const [latestVersion, setLatestVersion] = useState("...")
  const [releaseNotes, setReleaseNotes] = useState<string[]>([])
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null)
  const [downloaded, setDownloaded] = useState(0)
  const [contentLength, setContentLength] = useState<number | null>(null)
  const [errorDetail, setErrorDetail] = useState("")
  const checking = useRef(false)
  const mounted = useRef(true)
  const updateHandleRef = useRef<Update | null>(null)

  const replaceUpdateHandle = (next: Update | null) => {
    const prev = updateHandleRef.current
    if (prev && prev !== next) {
      void prev.close().catch(() => {})
    }
    updateHandleRef.current = next
    if (mounted.current) setAvailableUpdate(next)
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const handle = updateHandleRef.current
      updateHandleRef.current = null
      if (handle) void handle.close().catch(() => {})
    }
  }, [])

  const checkForUpdates = async () => {
    if (checking.current) return
    checking.current = true
    setPhase("checking")
    setErrorDetail("")
    try {
      const installedVersion = await getVersion()
      if (!mounted.current) return
      setCurrentVersion(installedVersion)
      const update = await check()
      if (!mounted.current) {
        if (update) void update.close().catch(() => {})
        return
      }
      replaceUpdateHandle(update)
      if (!update) {
        setLatestVersion(installedVersion)
        setReleaseNotes([])
        setPhase("upToDate")
        return
      }
      setLatestVersion(update.version)
      setReleaseNotes(update.body ? update.body.split(/\r?\n/).filter(Boolean) : [])
      setPhase("available")
    } catch (reason) {
      if (!mounted.current) return
      replaceUpdateHandle(null)
      setLatestVersion("Unavailable")
      setErrorDetail(`Could not check for updates (${String(reason)}). Verify your network connection and click Retry check.`)
      setPhase("error")
    } finally {
      checking.current = false
    }
  }

  useEffect(() => {
    void checkForUpdates()
  }, [])

  const installUpdate = async () => {
    if (!availableUpdate) return
    setDownloaded(0)
    setContentLength(null)
    setErrorDetail("")
    setPhase("downloading")
    try {
      await availableUpdate.downloadAndInstall((event) => {
        if (!mounted.current) return
        if (event.event === "Started") {
          setContentLength(event.data.contentLength ?? null)
          setDownloaded(0)
        } else if (event.event === "Progress") {
          setDownloaded((value) => value + event.data.chunkLength)
        } else if (event.event === "Finished") {
          setPhase("installing")
        }
      })
      if (!mounted.current) return
      setPhase("relaunching")
      await relaunch()
    } catch (reason) {
      if (mounted.current) {
        setErrorDetail(`Update installation failed (${String(reason)}). Retry the check or install manually.`)
        setPhase("error")
      }
    }
  }

  const status: Record<UpdatePhase, string> = {
    checking: "Checking for updates",
    upToDate: "Up to date",
    available: "Update available",
    downloading: "Downloading",
    installing: "Installing",
    relaunching: "Relaunching",
    error: "Update check failed",
  }
  const progress = contentLength ? Math.min(100, Math.round((downloaded / contentLength) * 100)) : null
  const busy = phase === "checking" || phase === "downloading" || phase === "installing" || phase === "relaunching"

  return (
    <>
      <section className="settings-card">
        <div className="updates-summary">
          <div className="updates-version">
            <span>Current version</span>
            <strong>{currentVersion}</strong>
          </div>
          <div className="updates-version">
            <span>Latest version</span>
            <strong>{latestVersion}</strong>
          </div>
          <span
            role="status"
            className={`settings-status-pill ${phase === "upToDate" || phase === "available" ? "is-on" : phase === "error" ? "is-error" : ""}`}
          >
            {status[phase]}
          </span>
        </div>
        <div className="settings-actions">
          {availableUpdate && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void installUpdate()}
            >
              {phase === "downloading"
                ? "Downloading..."
                : phase === "installing"
                ? "Installing..."
                : phase === "relaunching"
                ? "Relaunching..."
                : "Update now"}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void checkForUpdates()}
          >
            {phase === "error" ? "Retry check" : "Check for updates"}
          </button>
        </div>
        {phase === "downloading" && (
          <div className="update-progress" role="status">
            {progress === null ? `${Math.round(downloaded / 1024)} KB downloaded` : `${progress}% downloaded`}
          </div>
        )}
        {phase === "error" && errorDetail && (
          <p className="dialog-error" role="alert">
            {errorDetail}
          </p>
        )}
      </section>
      <section className="settings-card">
        <h2>Release notes</h2>
        {releaseNotes.length === 0 ? (
          <p>{phase === "upToDate" ? "You are using the latest version." : "No release notes available."}</p>
        ) : (
          <ul className="release-notes-list">
            {releaseNotes.map((note, idx) => (
              <li key={`${idx}-${note}`}>{note}</li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}
