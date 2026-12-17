import { SERVICES, requiresManualSharedSignIn, type ServiceId } from "../../services/service-registry"
import type { Account } from "../../types"

export default function BulkShareDialog({
  isOpen,
  activeService,
  shareableSources,
  bulkShareSelected,
  setBulkShareSelected,
  bulkShareRunning,
  addAccountError,
  onClose,
  onSubmit,
}: {
  isOpen: boolean
  activeService: ServiceId
  shareableSources: Account[]
  bulkShareSelected: string[]
  setBulkShareSelected: React.Dispatch<React.SetStateAction<string[]>>
  bulkShareRunning: boolean
  addAccountError: string
  onClose: () => void
  onSubmit: () => void
}) {
  if (!isOpen || activeService === "flow") return null

  return (
    <div className="overlay">
      <div className="dialog bulk-share-dialog" role="dialog" aria-modal="true" aria-labelledby="bulk-share-title">
        <h2 id="bulk-share-title">Bulk Add Profile · {SERVICES[activeService].name}</h2>
        <p>
          Select existing Google Flow profiles. Each source creates one linked{" "}
          {SERVICES[activeService].shortName} profile without copying or deleting login data.
        </p>
        <div className="bulk-share-actions">
          <button className="secondary" type="button" onClick={() => setBulkShareSelected(shareableSources.map((a) => a.id))}>
            Select all
          </button>
          <button className="secondary" type="button" onClick={() => setBulkShareSelected([])}>
            Clear
          </button>
          <span>
            {bulkShareSelected.length} selected / {shareableSources.length} available
          </span>
        </div>
        <div className="bulk-share-source-list" role="group" aria-label="Google Flow source profiles">
          {shareableSources.length === 0 ? (
            <p>No unlinked Flow profiles available for this service.</p>
          ) : (
            shareableSources.map((source) => (
              <label key={source.id} className="bulk-share-source">
                <input
                  type="checkbox"
                  checked={bulkShareSelected.includes(source.id)}
                  onChange={(event) =>
                    setBulkShareSelected((current) =>
                      event.target.checked
                        ? [...current, source.id]
                        : current.filter((id) => id !== source.id)
                    )
                  }
                />
                <span>{source.name}</span>
              </label>
            ))
          )}
        </div>
        <p className="session-note">
          {requiresManualSharedSignIn(activeService)
            ? "Existing links are excluded. Profiles are added using the selected Flow session. Open each profile to complete sign-in; automatic sign-in is not yet verified for this service."
            : "Existing links are excluded. After adding, Flowpilot opens each service, selects Google sign-in, and checks the result using its shared Flow session. No fresh Google password login is attempted."}
        </p>
        {addAccountError && <p className="dialog-error" role="alert">{addAccountError}</p>}
        <div className="dialog-actions">
          <button className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={!bulkShareSelected.length || bulkShareRunning}
            onClick={onSubmit}
          >
            {bulkShareRunning
              ? "Saving…"
              : `${requiresManualSharedSignIn(activeService) ? "Add" : "Add & sign in"} ${bulkShareSelected.length} profiles`}
          </button>
        </div>
      </div>
    </div>
  )
}
