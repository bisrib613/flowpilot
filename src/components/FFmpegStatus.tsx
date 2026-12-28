import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState } from "react"

type Source = "managed" | "path" | "missing" | "unsupported"

export default function FFmpegStatus({ onReady, always = false }: { onReady?: (ready: boolean) => void; always?: boolean }) {
  const [source, setSource] = useState<Source>()
  const [installing, setInstalling] = useState(false)
  const [error, setError] = useState("")
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    void invoke<Source>("ffmpeg_status").then(result => {
      if (!cancelled) setSource(result)
    }, error => {
      if (!cancelled) setError(String(error))
    })
    return () => { cancelled = true; mounted.current = false }
  }, [])
  const ready = source === "managed" || source === "path"
  useEffect(() => { onReady?.(ready) }, [onReady, ready])

  if (ready && !installing && !error && !always) {
    return null
  }

  async function install() {
    setInstalling(true)
    setError("")
    try {
      const next = await invoke<Source>("install_ffmpeg")
      if (mounted.current) setSource(next)
    } catch (error) {
      if (mounted.current) setError(String(error))
    } finally {
      if (mounted.current) setInstalling(false)
    }
  }

  return <div className="dependency-entry">
    <div className="dependency-row">
      <div><strong>FFmpeg</strong>
        <span role="status">{installing ? "Downloading and verifying FFmpeg…" : source === "managed" ? "Installed by Flowpilot" : source === "path" ? "Available on system PATH" : source === "missing" ? "Required to prepare and assemble clips" : source === "unsupported" ? "Available on Windows" : error ? "Could not check FFmpeg" : "Checking availability…"}</span>
      </div>
      {ready && <span className="settings-status-pill is-on">Ready</span>}
      {source === "missing" && <button className="secondary" type="button" disabled={installing} onClick={() => void install()}>{installing ? "Installing…" : "Install FFmpeg (115 MB)"}</button>}
    </div>
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </div>
}
