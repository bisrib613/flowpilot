import { createPortal } from "react-dom"
import { useEffect, useRef, useState } from "react"
import { saveExcludedBulkProfiles } from "../services/bulk-job"
import { useDialogFocus } from "./useDialogFocus"

type Profile = { id: string; name: string }

/**
 * The Google Flow profiles skipped in start selection and automatic credit failover. One list, shared by Motion
 * Control, Flow Generation and the Affiliate menu (saveExcludedBulkProfiles). With `texts` and `save` the same dialog keeps another
 * list (the Facebook Pages left out of automation).
 */
const FLOW_TEXTS = {
  title: "Exclude Flow Profiles",
  note: "Checked profiles are skipped, also when another one runs out of credits. Applies to Motion Control, Flow Generation and Affiliate.",
  group: "Google Flow profiles",
  empty: "No Google Flow profiles available.",
}

export default function ExcludeProfilesDialog({ profiles, excluded, onClose, onSaved, returnFocus, texts = FLOW_TEXTS, save: store = saveExcludedBulkProfiles }: {
  profiles: Profile[]
  excluded: string[]
  onClose: () => void
  onSaved: (ids: string[]) => void
  returnFocus: React.RefObject<HTMLElement>
  texts?: typeof FLOW_TEXTS
  save?: (ids: string[]) => Promise<string[]>
}) {
  const [draft, setDraft] = useState<string[]>(() => profiles.filter((p) => excluded.includes(p.id)).map((p) => p.id))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const savingRef = useRef(false)
  savingRef.current = saving
  useDialogFocus(true, returnFocus)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || savingRef.current) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])

  const save = async () => {
    setSaving(true)
    setError("")
    try {
      const cleaned = profiles.filter((p) => draft.includes(p.id)).map((p) => p.id)
      const saved = await store(cleaned)
      onSaved(Array.isArray(saved) ? saved : cleaned)
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }

  // drawn on the page itself: inside a narrow scrolling column the dialog would be cut off
  return createPortal(
    <div className="overlay dialog-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !saving) onClose() }}>
      <div className="dialog bulk-share-dialog" role="dialog" aria-modal="true" aria-labelledby="exclude-profiles-title">
        <h2 id="exclude-profiles-title">{texts.title}</h2>
        <p>{texts.note}</p>
        <div className="bulk-share-actions">
          <button type="button" className="secondary" onClick={() => setDraft(profiles.map((p) => p.id))}>Select all</button>
          <button type="button" className="secondary" onClick={() => setDraft([])}>Clear</button>
          <span>{draft.length} excluded / {profiles.length} total</span>
        </div>
        <div className="bulk-share-source-list" role="group" aria-label={texts.group}>
          {profiles.length === 0 ? (
            <p className="bulk-dialog-state">{texts.empty}</p>
          ) : (
            profiles.map((profile) => (
              <label key={profile.id} className="bulk-share-source">
                <input
                  type="checkbox"
                  checked={draft.includes(profile.id)}
                  onChange={(event) => setDraft((current) => (event.target.checked ? [...current, profile.id] : current.filter((id) => id !== profile.id)))}
                />
                <span>{profile.name}</span>
              </label>
            ))
          )}
        </div>
        {error && <p className="dialog-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>Cancel</button>
          <button type="button" className="primary" disabled={saving} onClick={() => void save()}>{saving ? "Saving..." : "Save"}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
