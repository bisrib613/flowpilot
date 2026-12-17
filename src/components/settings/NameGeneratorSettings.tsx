import { invoke } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"

export default function NameGeneratorSettings() {
  const [enabled, setEnabled] = useState(false)
  const [apiKey, setApiKey] = useState("")
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    void invoke<boolean>("name_generator_status")
      .then((value) => {
        if (active) setEnabled(value)
      })
      .catch(() => {
        if (active) setError("Could not read the saved API key setting.")
      })
    return () => {
      active = false
    }
  }, [])

  const save = async () => {
    setBusy(true)
    setMessage("")
    setError("")
    try {
      await invoke("name_generator_save_key", { apiKey })
      setEnabled(true)
      setApiKey("")
      setMessage("API key saved. Signup adapters will use the shared name generator.")
    } catch {
      setError("Could not save API key. Check Windows Credential Manager and try again.")
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    setBusy(true)
    setMessage("")
    setError("")
    try {
      await invoke("name_generator_disable")
      setEnabled(false)
      setApiKey("")
      setMessage("Name generator disabled and saved API key removed.")
    } catch {
      setError("Could not remove the saved API key.")
    } finally {
      setBusy(false)
    }
  }

  const useLocalNames = async () => {
    setBusy(true)
    setMessage("")
    setError("")
    try {
      await invoke("name_generator_save_key", { apiKey: "__FLOWPILOT_LOCAL_NAMES__" })
      setEnabled(true)
      setApiKey("")
      setMessage("Local Indonesian names enabled offline.")
    } catch {
      setError("Could not save the name generator setting.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-card-head">
        <div>
          <h2>Indonesian signup names</h2>
          <p>
            Generates Indonesian display names offline with Faker, or connects to Behind the Name when an optional API key is saved in Windows Credential Manager. Existing accounts keep their names.
          </p>
        </div>
        <span className={`settings-status-pill ${enabled ? "is-on" : ""}`}>
          {enabled ? "Enabled" : "Disabled"}
        </span>
      </div>
      <div className="settings-field-stack">
        <label htmlFor="behind-the-name-key">Behind the Name API key (optional)</label>
        <input
          id="behind-the-name-key"
          type="password"
          autoComplete="new-password"
          value={apiKey}
          disabled={busy}
          maxLength={512}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder="Optional API key"
        />
      </div>
      <div className="settings-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => void useLocalNames()}>
          Use local names
        </button>
        <button type="button" className="primary" disabled={busy || !apiKey.trim()} onClick={() => void save()}>
          Save API key
        </button>
        {enabled && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void disable()}>
            Disable
          </button>
        )}
      </div>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {message && <p className="settings-feedback" role="status">{message}</p>}
    </section>
  )
}
