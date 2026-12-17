import { invoke } from "@tauri-apps/api/core"
import { useEffect, useState } from "react"

export default function GoogleReLoginSettings({ onEnabled }: { onEnabled: () => void }) {
  const [enabled, setEnabled] = useState(false)
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [error, setError] = useState("")

  useEffect(() => {
    let active = true
    void invoke<boolean>("google_relogin_status")
      .then((value) => {
        if (active) setEnabled(value)
      })
      .catch((reason) => {
        if (active) setError(`Credential Manager unavailable: ${String(reason)}`)
      })
    return () => {
      active = false
    }
  }, [])

  const save = async () => {
    if (!password) return
    setBusy(true)
    setMessage("")
    setError("")
    try {
      await invoke("google_relogin_save_password", { password })
      setEnabled(true)
      setPassword("")
      setMessage("Google Flow auto re-login enabled. Checking existing profiles...")
      onEnabled()
    } catch (reason) {
      setError(`Could not save password: ${String(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    setBusy(true)
    setMessage("")
    setError("")
    try {
      await invoke("google_relogin_disable")
      setEnabled(false)
      setPassword("")
      setMessage("Google Flow auto re-login disabled.")
    } catch (reason) {
      setError(`Could not disable re-login: ${String(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-card-head">
        <div>
          <h2>Google Flow auto re-login</h2>
          <p>
            Automatically signs back in when an existing Flow session expires. Stored in Windows Credential Manager; fresh sign-ins and extra Google challenges remain manual.
          </p>
        </div>
        <span className={`settings-status-pill ${enabled ? "is-on" : ""}`}>
          {enabled ? "Enabled" : "Disabled"}
        </span>
      </div>
      <div className="settings-field-stack">
        <label htmlFor="google-relogin-password">Shared Google password</label>
        <input
          id="google-relogin-password"
          type="password"
          autoComplete="new-password"
          value={password}
          disabled={busy}
          maxLength={1024}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={enabled ? "Enter new password to replace saved one" : "Enter password to enable"}
        />
      </div>
      <div className="settings-actions">
        <button type="button" className="primary" disabled={busy || !password} onClick={() => void save()}>
          {enabled ? "Replace password" : "Enable re-login"}
        </button>
        {enabled && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void disable()}>
            Disable re-login
          </button>
        )}
      </div>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {message && <p className="settings-feedback" role="status">{message}</p>}
    </section>
  )
}
