import { invoke } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"

export default function DownloadSettings() {
  const [folder, setFolder] = useState("")
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState("")

  useEffect(() => {
    let disposed = false
    void invoke<string>("get_download_folder")
      .then((path) => {
        if (!disposed) setFolder(path)
      })
      .catch((reason) => {
        if (!disposed) setError(String(reason))
      })
      .finally(() => {
        if (!disposed) setBusy(false)
      })
    return () => {
      disposed = true
    }
  }, [])

  const changeFolder = async () => {
    setBusy(true)
    setError("")
    try {
      const selected = await invoke<string | null>("choose_download_folder")
      if (selected) setFolder(selected)
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  const openFolder = async () => {
    setBusy(true)
    setError("")
    try {
      await invoke("open_download_folder")
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-card download-settings">
      <div>
        <h2>Downloads</h2>
        <p>Files downloaded inside workspaces and Motion Control save directly here without Save As prompts.</p>
      </div>
      <div className="settings-field-stack">
        <label htmlFor="download-folder">Download folder</label>
        <input
          id="download-folder"
          readOnly
          value={folder}
          title={folder}
          placeholder={busy ? "Loading..." : "Choose a folder"}
        />
      </div>
      <div className="settings-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void changeFolder()}>
          Change folder
        </button>
        <button type="button" className="secondary" disabled={busy || !folder} onClick={() => void openFolder()}>
          Open folder
        </button>
      </div>
      <p>Changes apply to new downloads. Existing files stay in their original location.</p>
      {error && <p className="dialog-error" role="alert">{error}</p>}
    </section>
  )
}
