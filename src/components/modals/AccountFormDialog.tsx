import { SERVICES, supportsGoogleSession, usesFlowSessionDirectly, type ServiceId } from "../../services/service-registry"
import { serviceOf, type Account } from "../../types"

export default function AccountFormDialog({
  isOpen,
  renamingAccount,
  activeService,
  accounts,
  flowSessionId,
  setFlowSessionId,
  newAccountName,
  setNewAccountName,
  setAccountNameEdited,
  accountNameEdited,
  googleAccountEmail,
  setGoogleAccountEmail,
  addAccountError,
  setAddAccountError,
  facebookMode,
  setFacebookMode,
  facebookToken,
  setFacebookToken,
  submitting,
  onClose,
  onSubmit,
}: {
  isOpen: boolean
  renamingAccount: Account | null
  activeService: ServiceId
  accounts: Account[]
  flowSessionId: string
  setFlowSessionId: (id: string) => void
  newAccountName: string
  setNewAccountName: (name: string) => void
  setAccountNameEdited: (edited: boolean) => void
  accountNameEdited: boolean
  googleAccountEmail: string
  setGoogleAccountEmail: (email: string) => void
  addAccountError: string
  setAddAccountError: (err: string) => void
  facebookMode: "normal" | "token"
  setFacebookMode: (mode: "normal" | "token") => void
  facebookToken: string
  setFacebookToken: (token: string) => void
  submitting: boolean
  onClose: () => void
  onSubmit: () => void
}) {
  if (!isOpen) return null

  const targetService = renamingAccount ? serviceOf(renamingAccount) : activeService
  const isFlowLinkedOnlyAdd = !renamingAccount && usesFlowSessionDirectly(activeService)
  const flowAccounts = accounts.filter((a) => serviceOf(a) === "flow")
  const linkedFlowIds = new Set(
    accounts
      .filter((a) => serviceOf(a) === activeService && a.flowSessionId)
      .map((a) => a.flowSessionId as string)
  )
  const availableFlowAccounts = flowAccounts.filter((a) => !linkedFlowIds.has(a.id))
  const serviceLabel = SERVICES[activeService].shortName
  const facebookChoice = !renamingAccount && activeService === "facebook"
  const tokenMode = facebookChoice && facebookMode === "token"

  return (
    <div className="overlay">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-account-title">
        <h2 id="add-account-title">{renamingAccount ? "Rename account" : "Add account"}</h2>
        <p>
          {renamingAccount
            ? "Choose a name you can recognize in your account list."
            : isFlowLinkedOnlyAdd
              ? `Select a Flow profile to show in ${serviceLabel}. It reuses the Flow profile folder directly without creating a new folder.`
              : `Create a profile for ${SERVICES[activeService].name}. You can sign in after opening it.`}
        </p>
        {isFlowLinkedOnlyAdd ? (
          <>
            <label className="field-label" htmlFor="flow-session">
              Flow profile
            </label>
            {availableFlowAccounts.length === 0 ? (
              <p className="session-note">
                {flowAccounts.length === 0
                  ? "No Flow profiles yet. Add a Flow account first, then link it here."
                  : `All Flow profiles are already added to ${serviceLabel}.`}
              </p>
            ) : (
              <>
                <select
                  aria-describedby="session-help"
                  id="flow-session"
                  className="session-select"
                  value={flowSessionId}
                  onChange={(event) => {
                    const id = event.target.value
                    setFlowSessionId(id)
                    setAddAccountError("")
                    if (!accountNameEdited) {
                      setNewAccountName(flowAccounts.find((a) => a.id === id)?.name || "")
                    }
                  }}
                >
                  {availableFlowAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <p id="session-help" className="session-note">
                  Synced directly with the selected Flow profile folder. Deleting this {serviceLabel} card will never delete the Flow profile folder.
                </p>
              </>
            )}
          </>
        ) : (
          !renamingAccount && !tokenMode && supportsGoogleSession(activeService) && availableFlowAccounts.length > 0 && (
            <>
              <label className="field-label" htmlFor="flow-session">
                Session (optional)
              </label>
              <p id="session-help" className="session-note">
                Choose a Flow profile to use its Google session, or keep normal login for a separate profile.
              </p>
              <select
                aria-describedby="session-help"
                id="flow-session"
                className="session-select"
                value={flowSessionId}
                onChange={(event) => {
                  const id = event.target.value
                  setFlowSessionId(id)
                  setAddAccountError("")
                  if (!accountNameEdited) {
                    setNewAccountName(availableFlowAccounts.find((a) => a.id === id)?.name || "")
                  }
                }}
              >
                <option value="">Normal login · Separate profile</option>
                {availableFlowAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {flowSessionId && (
                <p className="session-note">
                  Open the account, then choose Continue with Google. This uses the selected Flow profile's browser session. Removing a linked profile keeps the source session and saved logins.
                </p>
              )}
            </>
          )
        )}
        {facebookChoice && (
          <fieldset className="mode-choice">
            <legend className="field-label">Mode</legend>
            <label>
              <input
                type="radio"
                name="facebook-mode"
                checked={facebookMode === "normal"}
                onChange={() => {
                  setFacebookMode("normal")
                  setAddAccountError("")
                }}
              />
              Normal · sign in with the browser
            </label>
            <label>
              <input
                type="radio"
                name="facebook-mode"
                checked={facebookMode === "token"}
                onChange={() => {
                  setFacebookMode("token")
                  setFlowSessionId("")
                  setAddAccountError("")
                }}
              />
              Token · manage Pages through the Graph API
            </label>
          </fieldset>
        )}
        {tokenMode && (
          <>
            <label className="field-label" htmlFor="facebook-token">
              Access token
            </label>
            <input
              id="facebook-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={facebookToken}
              onChange={(event) => {
                setFacebookToken(event.target.value)
                setAddAccountError("")
              }}
              placeholder="Paste a Page or user access token"
            />
            <p className="session-note">
              Needs pages_show_list, pages_manage_posts and pages_read_engagement. A user token adds every Page it manages. The token is kept in Windows Credential Manager.
            </p>
          </>
        )}
        <label className="field-label" htmlFor="account-name">
          Profile name
        </label>
        <input
          id="account-name"
          aria-invalid={Boolean(addAccountError)}
          aria-describedby={addAccountError ? "account-error" : undefined}
          autoFocus
          value={newAccountName}
          onChange={(event) => {
            setAccountNameEdited(true)
            setNewAccountName(event.target.value)
            setAddAccountError("")
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") onSubmit()
          }}
          placeholder="Enter account name"
          maxLength={80}
        />
        {targetService === "flow" && (
          <>
            <label className="field-label" htmlFor="google-account-email">
              Google email (optional)
            </label>
            <input
              id="google-account-email"
              type="email"
              value={googleAccountEmail}
              onChange={(event) => setGoogleAccountEmail(event.target.value)}
              placeholder="email@gmail.com"
              maxLength={254}
            />
            <p className="session-note">
              For matching an already-recognized account when Google shows multiple identities. If blank, auto re-login chooses only when exactly one is shown.
            </p>
          </>
        )}
        {addAccountError && (
          <p id="account-error" className="dialog-error" role="alert">
            {addAccountError}
          </p>
        )}
        <div className="dialog-actions">
          <button className="secondary" disabled={submitting} onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={submitting} onClick={onSubmit}>
            {renamingAccount ? "Save name" : submitting ? "Connecting…" : "Add account"}
          </button>
        </div>
      </div>
    </div>
  )
}
