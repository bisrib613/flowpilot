import { useEffect, useMemo, useRef, useState } from "react"
import { listen } from "@tauri-apps/api/event"
import { SERVICES } from "../../services/service-registry"
import { serviceOf, type Account } from "../../types"
import {
  cancelFlowFreshLogin,
  chooseFlowImportFile,
  loadGoogleReloginStatus,
  parseFlowImportText,
  runFlowFreshLogin,
  skipFlowFreshLogin,
  type FlowLoginStepStatus,
} from "../../services/flow-import"

type QueueItem = {
  accountId: string
  email: string
  profileName: string
  password: string
  isNew: boolean
  accountDraft?: Account
  status: FlowLoginStepStatus
  detail?: string
}

const STATUS_LABELS: Record<FlowLoginStepStatus, string> = {
  queued: "Queued",
  signing_in: "Signing in",
  verification_required: "Needs 2FA / CAPTCHA",
  signed_in: "Signed in",
  wrong_password: "Wrong password",
  account_not_found: "Account not found",
  password_missing: "No password",
  skipped: "Skipped",
  cancelled: "Stopped",
  window_closed: "Window closed",
  verification_timeout: "Verification timed out",
  timeout: "Timed out",
  error: "Error",
}

export default function FlowImportLoginDialog({
  isOpen,
  accounts,
  onClose,
  onSaveNewAccounts,
}: {
  isOpen: boolean
  accounts: Account[]
  onClose: () => void
  onSaveNewAccounts: (additions: Account[]) => Promise<boolean>
}) {
  const [rawText, setRawText] = useState("")
  const [fileName, setFileName] = useState("")
  const [autoSignIn, setAutoSignIn] = useState(true)
  const [includeExisting, setIncludeExisting] = useState(false)
  const [sharedPasswordReady, setSharedPasswordReady] = useState(false)
  const [running, setRunning] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")
  const [queue, setQueue] = useState<QueueItem[]>([])
  const cancelRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const existingFlowByEmail = useMemo(() => {
    const map = new Map<string, Account>()
    for (const acc of accounts) {
      if (serviceOf(acc) !== "flow") continue
      const key = (acc.email || acc.name || "").trim().toLowerCase()
      if (key) map.set(key, acc)
    }
    return map
  }, [accounts])

  const parsedRows = useMemo(
    () => parseFlowImportText(rawText, new Set(existingFlowByEmail.keys())),
    [rawText, existingFlowByEmail]
  )

  const readyRows = useMemo(() => parsedRows.filter((r) => r.status === "ready"), [parsedRows])
  const duplicateRows = useMemo(
    () => parsedRows.filter((r) => r.status === "duplicate"),
    [parsedRows]
  )
  const invalidRows = useMemo(() => parsedRows.filter((r) => r.status === "invalid"), [parsedRows])
  const missingPasswordCount = useMemo(
    () =>
      (includeExisting ? [...readyRows, ...duplicateRows] : readyRows).filter(
        (r) => !r.password && !sharedPasswordReady
      ).length,
    [readyRows, duplicateRows, includeExisting, sharedPasswordReady]
  )

  useEffect(() => {
    if (!isOpen) return
    setErrorMessage("")
    void loadGoogleReloginStatus()
      .then((ok) => setSharedPasswordReady(Boolean(ok)))
      .catch(() => setSharedPasswordReady(false))
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    let active = true
    let unlisten: (() => void) | null = null
    void listen<{ accountId: string; status: FlowLoginStepStatus }>(
      "flowpilot-flow-login-status",
      (event) => {
        if (!active) return
        const { accountId, status } = event.payload || {}
        if (!accountId || !status) return
        setQueue((current) =>
          current.map((item) => (item.accountId === accountId ? { ...item, status } : item))
        )
      }
    )
      .then((fn) => {
        if (!active) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      active = false
      if (unlisten) unlisten()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !running) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isOpen, running, onClose])

  if (!isOpen) return null

  const activeVerificationItem = queue.find((item) => item.status === "verification_required")
  const doneCount = queue.filter((item) =>
    !["queued", "signing_in", "verification_required"].includes(item.status)
  ).length
  const totalTargetCount = readyRows.length + (includeExisting ? duplicateRows.length : 0)

  async function handleChooseFile() {
    setErrorMessage("")
    try {
      const picked = await chooseFlowImportFile()
      if (!picked) return
      setFileName(picked.fileName)
      setRawText(picked.rawText)
      setQueue([])
    } catch (error) {
      setErrorMessage(String(error))
    }
  }

  async function handleStart() {
    setErrorMessage("")
    if (totalTargetCount === 0) {
      setErrorMessage("Add at least one valid email address first.")
      return
    }

    const flowAccounts = accounts.filter((a) => serviceOf(a) === "flow")
    const startOrder = Math.max(-1, ...flowAccounts.map((a) => a.order)) + 1
    const now = Date.now()

    const newAccounts: Account[] = readyRows.map((row, index) => ({
      id: crypto.randomUUID(),
      name: row.profileName,
      email: row.email,
      avatarUrl: SERVICES.flow.logo,
      avatar: "NF",
      favorite: false,
      order: startOrder + index,
      addedAt: now + index,
      service: "flow",
    }))

    if (!autoSignIn) {
      if (newAccounts.length > 0) {
        const saved = await onSaveNewAccounts(newAccounts)
        if (!saved) {
          setErrorMessage("Could not save new Flow accounts.")
          return
        }
      }
      setRawText("")
      setFileName("")
      setQueue([])
      onClose()
      return
    }

    const loginQueue: QueueItem[] = newAccounts.map((acc, idx) => ({
      accountId: acc.id,
      email: readyRows[idx].email,
      profileName: acc.name,
      password: readyRows[idx].password,
      isNew: true,
      accountDraft: acc,
      status: "queued",
    }))

    if (includeExisting) {
      for (const dup of duplicateRows) {
        const existing = existingFlowByEmail.get(dup.email)
        if (!existing || loginQueue.some((item) => item.accountId === existing.id)) continue
        loginQueue.push({
          accountId: existing.id,
          email: dup.email,
          profileName: existing.name,
          password: dup.password,
          isNew: false,
          status: "queued",
        })
      }
    }

    setQueue(loginQueue)
    setRunning(true)
    cancelRef.current = false

    for (let i = 0; i < loginQueue.length; i += 1) {
      const target = loginQueue[i]
      if (cancelRef.current) {
        setQueue((current) =>
          current.map((item, idx) => (idx >= i ? { ...item, status: "cancelled" } : item))
        )
        break
      }

      setQueue((current) =>
        current.map((item) =>
          item.accountId === target.accountId ? { ...item, status: "signing_in" } : item
        )
      )

      try {
        const result = await runFlowFreshLogin({
          accountId: target.accountId,
          email: target.email,
          password: target.password || null,
          useSharedPassword: sharedPasswordReady,
          cleanupOnFailure: target.isNew,
        })
        if (result === "signed_in" && target.isNew && target.accountDraft) {
          const saved = await onSaveNewAccounts([target.accountDraft])
          if (!saved) {
            setQueue((current) =>
              current.map((item) =>
                item.accountId === target.accountId
                  ? { ...item, status: "error", detail: "Signed in, but failed to save account." }
                  : item
              )
            )
            continue
          }
        }
        setQueue((current) =>
          current.map((item) =>
            item.accountId === target.accountId ? { ...item, status: result } : item
          )
        )
        if (result === "cancelled") {
          cancelRef.current = true
        }
      } catch (error) {
        setQueue((current) =>
          current.map((item) =>
            item.accountId === target.accountId
              ? { ...item, status: "error", detail: String(error) }
              : item
          )
        )
      }
    }

    setRunning(false)
  }

  async function handleStopBatch() {
    cancelRef.current = true
    try {
      await cancelFlowFreshLogin()
    } catch {
      // Ignore cleanup errors when no window is open.
    }
  }

  return (
    <div
      className="overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget && !running) onClose()
      }}
    >
      <div
        className="dialog flow-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="flow-import-title"
      >
        <div className="flow-import-head">
          <h2 id="flow-import-title">Bulk Add Account · Google Flow</h2>
          {fileName && <span className="flow-import-file-pill">{fileName}</span>}
        </div>
        <p className="session-note">
          Paste or choose a .csv (email,password) or .txt (one email per line using Settings shared
          password). Profile names use the full email by default.
        </p>

        {queue.length === 0 ? (
          <>
            <div className="flow-import-toolbar">
              <button
                type="button"
                className="secondary"
                disabled={running}
                onClick={() => void handleChooseFile()}
              >
                Choose CSV / TXT
              </button>
              <button
                type="button"
                className="secondary"
                disabled={running || (!rawText && !fileName)}
                onClick={() => {
                  setRawText("")
                  setFileName("")
                  setErrorMessage("")
                }}
              >
                Clear
              </button>
              <span className="flow-import-counts">
                {readyRows.length} ready
                {duplicateRows.length > 0 ? ` · ${duplicateRows.length} existing` : ""}
                {invalidRows.length > 0 ? ` · ${invalidRows.length} invalid` : ""}
              </span>
            </div>

            <textarea
              ref={textareaRef}
              className="flow-import-textarea"
              rows={4}
              value={rawText}
              onChange={(event) => {
                setRawText(event.target.value)
                setErrorMessage("")
              }}
              placeholder={"email,password\nuser1@gmail.com,myPassword123\nteam@workspace.com"}
              aria-label="Paste emails or CSV rows"
              spellCheck={false}
            />

            {parsedRows.length > 0 && (
              <div className="flow-import-table-wrap">
                <table className="flow-import-table">
                  <thead>
                    <tr>
                      <th>Email</th>
                      <th>Profile Name</th>
                      <th>Password</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedRows.map((row) => (
                      <tr key={`${row.lineNumber}-${row.email}`}>
                        <td className="flow-import-mono">{row.email || "(empty)"}</td>
                        <td>{row.profileName || "-"}</td>
                        <td>
                          {row.password
                            ? "CSV"
                            : sharedPasswordReady
                              ? "Shared"
                              : "None"}
                        </td>
                        <td>
                          <span className={`flow-import-badge is-${row.status}`}>
                            {row.status === "ready"
                              ? "New"
                              : row.status === "duplicate"
                                ? "Existing"
                                : "Invalid"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flow-import-options">
              <label className="mcp-checkbox-row">
                <input
                  type="checkbox"
                  checked={autoSignIn}
                  onChange={(event) => setAutoSignIn(event.target.checked)}
                />
                <span>Auto sign-in after adding accounts (pauses automatically on 2FA / CAPTCHA)</span>
              </label>
              {duplicateRows.length > 0 && autoSignIn && (
                <label className="mcp-checkbox-row">
                  <input
                    type="checkbox"
                    checked={includeExisting}
                    onChange={(event) => setIncludeExisting(event.target.checked)}
                  />
                  <span>Also sign in existing Flow accounts ({duplicateRows.length})</span>
                </label>
              )}
              {autoSignIn && missingPasswordCount > 0 && (
                <p className="session-note">
                  {missingPasswordCount} account(s) have no CSV password and no Shared Password saved
                  in Settings. Google will prompt you to enter the password manually.
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="flow-import-queue">
            <div className="flow-import-progress-bar">
              <span>
                Progress: {doneCount} / {queue.length}
              </span>
              {running && (
                <div className="flow-import-live-controls">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void skipFlowFreshLogin()}
                  >
                    Skip current
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void handleStopBatch()}
                  >
                    Stop
                  </button>
                </div>
              )}
            </div>

            {activeVerificationItem && (
              <p className="flow-import-verify-banner" role="status">
                Complete CAPTCHA or 2FA for <strong>{activeVerificationItem.email}</strong> in the
                open Google sign-in window. Flowpilot continues automatically once signed in.
              </p>
            )}

            <div className="flow-import-table-wrap">
              <table className="flow-import-table">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Profile Name</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.map((item) => (
                    <tr key={item.accountId}>
                      <td className="flow-import-mono">{item.email}</td>
                      <td>{item.profileName}</td>
                      <td>
                        <span
                          className={`flow-import-badge is-${
                            item.status === "signed_in"
                              ? "ready"
                              : item.status === "verification_required" || item.status === "signing_in"
                                ? "warn"
                                : item.status === "queued"
                                  ? "neutral"
                                  : "invalid"
                          }`}
                          title={item.detail}
                        >
                          {STATUS_LABELS[item.status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {errorMessage && (
          <p className="dialog-error" role="alert">
            {errorMessage}
          </p>
        )}

        <div className="dialog-actions">
          {queue.length > 0 && !running ? (
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setQueue([])
                  setRawText("")
                  setFileName("")
                }}
              >
                Import more
              </button>
              <button type="button" className="primary" onClick={onClose}>
                Done
              </button>
            </>
          ) : (
            <>
              <button type="button" className="secondary" disabled={running} onClick={onClose}>
                Cancel
              </button>
              {queue.length === 0 && (
                <button
                  type="button"
                  className="primary"
                  disabled={running || totalTargetCount === 0}
                  onClick={() => void handleStart()}
                >
                  {autoSignIn
                    ? `Add & sign in (${totalTargetCount})`
                    : `Add ${readyRows.length} accounts`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
