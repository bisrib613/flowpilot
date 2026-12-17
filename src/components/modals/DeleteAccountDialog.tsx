import { SERVICES } from "../../services/service-registry"
import { serviceOf, type Account } from "../../types"

export default function DeleteAccountDialog({
  dialog,
  accounts,
  deleting,
  deleteError,
  onCancel,
  onConfirm,
}: {
  dialog: Account | null
  accounts: Account[]
  deleting: boolean
  deleteError: string
  onCancel: () => void
  onConfirm: () => void
}) {
  if (!dialog) return null

  const sharedSessionAccounts = accounts.filter(
    (a) =>
      a.id !== dialog.id &&
      (a.flowSessionId || (serviceOf(a) === "flow" ? a.id : null)) ===
        (dialog.flowSessionId || (serviceOf(dialog) === "flow" ? dialog.id : ""))
  )

  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title">
        <h2 id="delete-title">Delete {dialog.name}?</h2>
        <p>
          This removes this profile from Flowpilot. Browser data is deleted only when this profile owns the session folder and no other profile uses it. It does not delete your account with the service.
        </p>
        {sharedSessionAccounts.length > 0 && (
          <p className="session-note">
            This session is also used by{" "}
            {sharedSessionAccounts
              .map((a) => `${SERVICES[serviceOf(a)].shortName}: ${a.name}`)
              .join(", ")}
            . Their browser data and saved logins will be kept.
          </p>
        )}
        {dialog.flowSessionId && (
          <p className="session-note">
            The borrowed Flow session will be kept, including this platform's login stored in that shared session.
          </p>
        )}
        {deleteError && <p className="dialog-error" role="alert">{deleteError}</p>}
        <div className="dialog-actions">
          <button autoFocus className="secondary" disabled={deleting} onClick={onCancel}>
            Cancel
          </button>
          <button className="danger" disabled={deleting} onClick={onConfirm}>
            {deleting ? "Deleting…" : "Delete account"}
          </button>
        </div>
      </div>
    </div>
  )
}
