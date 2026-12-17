import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react"
import { SERVICES } from "../services/service-registry"
import { workspaceCommand, WorkspaceCommandCancelled } from "../services/workspace-commands"
import { neighborIndices, type WorkspaceCloseScope } from "../services/workspace-policy"
import {
  BUILTIN_TOOLS,
  bookmarkUrlExample,
  serviceOf,
  supportsBookmarks,
  type Account,
  type ServiceBookmark,
} from "../types"
import DownloadNotice from "./DownloadNotice"
import ProfileSwitcher from "./ProfileSwitcher"

export default function FlowShell({
  downloadNotice,
  onDismissDownload,
  preloadSides,
  onClosed,
  onOpened,
  onClosingChange,
  account,
  accounts,
  bookmarks,
  fullView,
  onToggleFullView,
  onSelectAccount,
  onSaveBookmark,
  onDeleteBookmark,
  onBack,
  onAddAccount,
}: {
  downloadNotice: string
  onDismissDownload: () => void
  preloadSides: number
  onClosed: (scope: WorkspaceCloseScope) => void
  onOpened: (account: Account) => void
  onClosingChange: (closing: boolean) => void
  account: Account
  accounts: Account[]
  bookmarks: ServiceBookmark[]
  fullView: boolean
  onToggleFullView: () => void
  onSelectAccount: (account: Account) => void
  onSaveBookmark: (id: string | null, name: string, url: string) => string | null
  onDeleteBookmark: (id: string) => void
  onBack: () => void
  onAddAccount: () => void
}) {
  const serviceId = serviceOf(account)
  const service = SERVICES[serviceId]
  const bookmarkService = supportsBookmarks(serviceId) ? serviceId : null
  const [status, setStatus] = useState(`Loading ${service.name}...`)
  const [openError, setOpenError] = useState("")
  const [bookmarkManagerOpen, setBookmarkManagerOpen] = useState(false)
  const [bookmarkName, setBookmarkName] = useState("")
  const [bookmarkUrl, setBookmarkUrl] = useState("")
  const [bookmarkError, setBookmarkError] = useState("")
  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null)
  const [bookmarkMenu, setBookmarkMenu] = useState<{ id: string; left: number; top: number } | null>(null)
  const bookmarkMenuRef = useRef<HTMLDivElement>(null)
  const bookmarkTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [closing, setClosing] = useState(false)
  const stopped = useRef(false)
  const workspaceVersion = useRef(0)
  const lastBoundsRef = useRef("")
  const activeTargetRef = useRef({ accountId: account.id, service: serviceId })
  activeTargetRef.current = { accountId: account.id, service: serviceId }

  // Hide the native child WebView only when FlowShell unmounts (returning to Accounts,
  // Settings, Motion, Bulk, etc.). Switching profiles inside FlowShell hands off
  // visibility atomically inside prepare_workspace -> open_view without a 0-view gap.
  useEffect(() => {
    return () => {
      stopped.current = true
      workspaceVersion.current++
      const { accountId, service: activeService } = activeTargetRef.current
      void workspaceCommand("hide_workspace", { accountId, service: activeService }).catch((error) =>
        console.error("Workspace hide failed", error)
      )
    }
  }, [])

  const currentWorkspace = () => {
    const version = workspaceVersion.current
    return () => !stopped.current && workspaceVersion.current === version
  }

  const currentIndex = accounts.findIndex((candidate) => candidate.id === account.id)
  const effectivePreloadSides = serviceId === "youtube" || serviceId === "shopee" ? 0 : preloadSides
  const neighborIds = neighborIndices(accounts.length, currentIndex, effectivePreloadSides).map((index) => accounts[index].id)
  const neighborKey = neighborIds.join(",")
  const containerRef = useRef<HTMLDivElement>(null)

  const clearBookmarkForm = () => {
    setEditingBookmarkId(null)
    setBookmarkName("")
    setBookmarkUrl("")
    setBookmarkError("")
  }

  useEffect(() => {
    setBookmarkManagerOpen(false)
    setBookmarkMenu(null)
    clearBookmarkForm()
    let cancelled = false
    workspaceVersion.current++
    stopped.current = false
    const current = () => !cancelled && !stopped.current
    setOpenError("")
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    lastBoundsRef.current = `${account.id}|${serviceId}|${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`

    workspaceCommand<number>(
      "prepare_workspace",
      {
        neighbors: neighborIds,
        accountId: account.id,
        service: serviceId,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      },
      current
    )
      .then(async (epoch) => {
        if (cancelled || stopped.current) return
        onOpened(account)
        setStatus(`${service.name} workspace`)
        containerRef.current?.dispatchEvent(new Event("flowpilot-webview-ready"))
        // Debounce neighbor preloads so rapid profile switching never churns WebView2 children.
        if (neighborIds.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 800))
        }
        for (const id of neighborIds) {
          if (cancelled || stopped.current) break
          try {
            await workspaceCommand(
              "preload_workspace",
              { accountId: id, service: serviceId, epoch, width: rect.width, height: rect.height },
              current
            )
          } catch (error) {
            if (error instanceof WorkspaceCommandCancelled) break
            if (!cancelled && !stopped.current) setStatus("Workspace open. Some nearby accounts could not preload.")
            console.warn("Account preload failed", error)
          }
          if (!cancelled && !stopped.current) {
            await new Promise((resolve) => setTimeout(resolve, 400))
          }
        }
      })
      .catch((error) => {
        if (error instanceof WorkspaceCommandCancelled) return
        console.error(`${service.name} WebView failed`, error)
        if (!cancelled) {
          setStatus(`Unable to open ${service.name}`)
          setOpenError(String(error))
        }
      })

    return () => {
      cancelled = true
      workspaceVersion.current++
    }
  }, [account.id, serviceId, preloadSides, neighborKey])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let disposed = false
    let frame = 0
    let resizing = false
    let dirty = false
    const current = () => !disposed && !stopped.current

    const syncBounds = () => {
      dirty = true
      if (frame || resizing || !current()) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!current()) return
        dirty = false
        const rect = container.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const boundsKey = `${account.id}|${serviceId}|${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`
        if (boundsKey === lastBoundsRef.current) return
        lastBoundsRef.current = boundsKey
        resizing = true
        void workspaceCommand(
          "resize_workspace",
          {
            accountId: account.id,
            service: serviceId,
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          },
          current
        )
          .catch((error) => {
            if (current() && !(error instanceof WorkspaceCommandCancelled)) {
              console.error("Workspace resize failed", error)
              setStatus("Workspace size could not update. Return to Accounts and reopen the profile.")
            }
          })
          .finally(() => {
            resizing = false
            if (dirty && current()) syncBounds()
          })
      })
    }

    container.addEventListener("flowpilot-webview-ready", syncBounds)
    window.addEventListener("resize", syncBounds)
    const observer = new ResizeObserver(syncBounds)
    observer.observe(container)
    syncBounds()

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener("resize", syncBounds)
      container.removeEventListener("flowpilot-webview-ready", syncBounds)
    }
  }, [fullView, account.id, serviceId])

  useEffect(() => {
    if (!bookmarkMenu) return
    const dismiss = () => setBookmarkMenu(null)
    window.addEventListener("pointerdown", dismiss)
    window.addEventListener("resize", dismiss)
    return () => {
      window.removeEventListener("pointerdown", dismiss)
      window.removeEventListener("resize", dismiss)
    }
  }, [bookmarkMenu])

  const closeWorkspaces = async (scope: WorkspaceCloseScope) => {
    if (stopped.current) return
    const version = workspaceVersion.current
    stopped.current = true
    setClosing(true)
    onClosingChange(true)
    try {
      await workspaceCommand(
        "close_workspaces",
        {
          service: scope === "all" ? null : serviceId,
          accountId: scope === "profile" ? account.id : null,
        },
        () => workspaceVersion.current === version
      )
      if (workspaceVersion.current !== version) return
      onClosed(scope)
    } catch (error) {
      if (workspaceVersion.current !== version) return
      setStatus(`Unable to close workspaces: ${String(error)}`)
      stopped.current = false
      setClosing(false)
    } finally {
      onClosingChange(false)
    }
  }

  const showWebview = async () => {
    const current = currentWorkspace()
    if (!current()) return
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    setBookmarkManagerOpen(false)
    setBookmarkMenu(null)
    clearBookmarkForm()
    setStatus(`Loading ${service.name}...`)
    setOpenError("")
    try {
      await workspaceCommand(
        "show_workspace",
        {
          accountId: account.id,
          service: serviceId,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        },
        current
      )
      if (!current()) return
      setStatus(`${service.name} workspace`)
    } catch (error) {
      if (!current() || error instanceof WorkspaceCommandCancelled) return
      console.error(`${service.name} WebView failed`, error)
      setStatus(`Unable to open ${service.name}`)
      setOpenError(String(error))
    }
  }

  const navigateBookmark = async (url: string, name: string) => {
    const current = currentWorkspace()
    if (!bookmarkService || !current()) return
    try {
      setBookmarkMenu(null)
      if (bookmarkManagerOpen) await showWebview()
      if (!current()) return
      setStatus(`Opening ${name}...`)
      await workspaceCommand(
        "navigate_service_bookmark",
        { accountId: account.id, service: bookmarkService, url },
        current
      )
      if (!current()) return
      setStatus(`Opened ${name}`)
    } catch (error) {
      if (!current() || error instanceof WorkspaceCommandCancelled) return
      console.error(`${service.name} bookmark failed`, error)
      setStatus(`Unable to open ${name}. Please check the bookmark URL.`)
    }
  }

  const openBookmarkManager = async () => {
    const current = currentWorkspace()
    if (!bookmarkService || !current()) return
    try {
      await workspaceCommand("hide_workspace", { accountId: account.id, service: serviceId }, current)
      if (!current()) return
      setBookmarkManagerOpen(true)
      setBookmarkMenu(null)
      clearBookmarkForm()
      setStatus(`Manage ${service.shortName} bookmarks`)
    } catch (error) {
      if (!current() || error instanceof WorkspaceCommandCancelled) return
      console.error("Unable to open bookmark manager", error)
      setStatus("Unable to open bookmark manager. Please try again.")
    }
  }

  const submitBookmark = () => {
    const error = onSaveBookmark(editingBookmarkId, bookmarkName, bookmarkUrl)
    if (error) {
      setBookmarkError(error)
      return
    }
    clearBookmarkForm()
  }

  const editBookmark = async (bookmark: ServiceBookmark) => {
    const current = currentWorkspace()
    if (!current()) return
    try {
      if (!bookmarkManagerOpen) {
        await workspaceCommand("hide_workspace", { accountId: account.id, service: serviceId }, current)
      }
      if (!current()) return
      setBookmarkManagerOpen(true)
      setBookmarkMenu(null)
      setEditingBookmarkId(bookmark.id)
      setBookmarkName(bookmark.name)
      setBookmarkUrl(bookmark.url)
      setBookmarkError("")
      setStatus(`Edit ${bookmark.name}`)
    } catch (error) {
      if (!current() || error instanceof WorkspaceCommandCancelled) return
      console.error("Unable to edit bookmark", error)
      setStatus("Unable to open bookmark editor. Please try again.")
    }
  }

  const removeBookmark = (bookmark: ServiceBookmark) => {
    setBookmarkMenu(null)
    if (!window.confirm(`Remove bookmark "${bookmark.name}"?`)) return
    onDeleteBookmark(bookmark.id)
    if (editingBookmarkId === bookmark.id) clearBookmarkForm()
  }

  const openBookmarkContextMenu = (event: ReactMouseEvent<HTMLButtonElement>, bookmark: ServiceBookmark) => {
    event.preventDefault()
    bookmarkTriggerRef.current = event.currentTarget
    setBookmarkMenu({
      id: bookmark.id,
      left: Math.min(event.clientX, window.innerWidth - 192),
      top: Math.max(8, event.clientY - 84),
    })
  }

  const openBookmarkContextMenuByKey = (event: ReactKeyboardEvent<HTMLButtonElement>, bookmark: ServiceBookmark) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
    event.preventDefault()
    bookmarkTriggerRef.current = event.currentTarget
    const rect = event.currentTarget.getBoundingClientRect()
    setBookmarkMenu({
      id: bookmark.id,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 192)),
      top: Math.max(8, rect.bottom + 4),
    })
  }

  useLayoutEffect(() => {
    if (!bookmarkMenu) return
    bookmarkMenuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus()
  }, [bookmarkMenu])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (stopped.current) return
      if (event.key !== "Escape") return
      if (bookmarkMenu) {
        setBookmarkMenu(null)
        bookmarkTriggerRef.current?.focus()
      } else if (bookmarkManagerOpen) {
        void showWebview()
      } else if (fullView) {
        onToggleFullView()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [bookmarkMenu, bookmarkManagerOpen, fullView, onToggleFullView])

  const menuBookmark = bookmarkMenu
    ? bookmarks.find((bookmark) => bookmark.id === bookmarkMenu.id) || null
    : null

  return (
    <div className={`flow-shell ${bookmarkService ? "has-bookmarks" : ""}`}>
      <header className="flow-bar">
        <button type="button" className="back" disabled={closing} onClick={onBack}>
          ‹ Accounts
        </button>
        <h1 className="sr-only">{service.name} workspace</h1>
        <span
          className={`flow-status ${status === `${service.name} workspace` ? "is-ready" : ""}`}
          role="status"
        >
          {status}
        </span>
        <div className="flow-controls">
          <button type="button" className="back" disabled={closing} onClick={onAddAccount}>
            Add account
          </button>
          <select
            className="close-workspaces"
            aria-label="Close workspaces"
            value=""
            disabled={closing}
            onChange={(event) => {
              const scope = event.target.value
              if (scope === "profile" || scope === "service" || scope === "all") void closeWorkspaces(scope)
            }}
          >
            <option value="" disabled>
              {closing ? "Closing..." : "Close current"}
            </option>
            <option value="profile">Close current profile</option>
            <option value="service">Close {service.shortName}</option>
            <option value="all">Close all services</option>
          </select>
          <button type="button" className="fullscreen" disabled={closing} onClick={onToggleFullView}>
            {fullView ? "Exit Full View" : "Full View"}
          </button>
        </div>
      </header>
      <DownloadNotice message={downloadNotice} onDismiss={onDismissDownload} />
      <ProfileSwitcher accounts={accounts} activeId={account.id} disabled={closing} onSelect={onSelectAccount} />
      {bookmarkService && (
        <nav className="flow-bookmark-bar" aria-label={`${service.name} bookmarks`}>
          {(BUILTIN_TOOLS[serviceId] || []).map((tool) => (
            <button
              type="button"
              className="flow-bookmark"
              key={tool.id}
              title={`${tool.name}: ${tool.url}`}
              disabled={closing}
              onClick={() => {
                void navigateBookmark(tool.url, tool.name)
              }}
            >
              {tool.name}
            </button>
          ))}
          {bookmarks.map((bookmark) => (
            <button
              type="button"
              className="flow-bookmark"
              key={bookmark.id}
              title={`${bookmark.name}: ${bookmark.url}`}
              aria-haspopup="menu"
              onClick={() => void navigateBookmark(bookmark.url, bookmark.name)}
              onContextMenu={(event) => openBookmarkContextMenu(event, bookmark)}
              onKeyDown={(event) => openBookmarkContextMenuByKey(event, bookmark)}
            >
              {bookmark.name}
            </button>
          ))}
          <button
            type="button"
            className="flow-bookmark-add"
            title={`Manage ${service.shortName} bookmarks`}
            aria-label={`Manage ${service.shortName} bookmarks`}
            onClick={() => void openBookmarkManager()}
          >
            +
          </button>
        </nav>
      )}
      {menuBookmark && bookmarkMenu && (
        <div
          ref={bookmarkMenuRef}
          className="bookmark-context-menu"
          role="menu"
          aria-label={`Bookmark actions for ${menuBookmark.name}`}
          style={{ left: bookmarkMenu.left, top: bookmarkMenu.top }}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
            const idx = items.indexOf(document.activeElement as HTMLButtonElement)
            if (event.key === "ArrowDown") {
              event.preventDefault()
              items[(idx + 1) % items.length]?.focus()
            } else if (event.key === "ArrowUp") {
              event.preventDefault()
              items[(idx - 1 + items.length) % items.length]?.focus()
            } else if (event.key === "Home") {
              event.preventDefault()
              items[0]?.focus()
            } else if (event.key === "End") {
              event.preventDefault()
              items[items.length - 1]?.focus()
            }
          }}
        >
          <button type="button" role="menuitem" onClick={() => void editBookmark(menuBookmark)}>
            Edit bookmark
          </button>
          <button
            type="button"
            role="menuitem"
            className="danger-item"
            onClick={() => removeBookmark(menuBookmark)}
          >
            Remove bookmark
          </button>
        </div>
      )}
      <div className="workspace-sheet">
        <div ref={containerRef} className="webview-host" aria-label={`${service.name} WebView`}>
          {openError && (
            <div className="workspace-error" role="alert">
              <h2>Unable to open {service.name}</h2>
              <p>{openError}</p>
              <button className="secondary" onClick={onBack}>
                Back to accounts
              </button>
            </div>
          )}
          {bookmarkManagerOpen && bookmarkService && (
            <section className="bookmark-manager" aria-labelledby="bookmark-manager-title">
              <div className="bookmark-manager-heading">
                <div>
                  <h2 id="bookmark-manager-title">{service.shortName} bookmarks</h2>
                  <p>Add shortcuts for pages you use in {service.name}.</p>
                </div>
                <button
                  type="button"
                  className="bookmark-close"
                  onClick={() => void showWebview()}
                  aria-label="Close bookmark manager"
                >
                  ×
                </button>
              </div>
              <div className="bookmark-form">
                <label>
                  <span>Name</span>
                  <input
                    value={bookmarkName}
                    maxLength={50}
                    onChange={(event) => setBookmarkName(event.target.value)}
                    placeholder="Bookmark name"
                  />
                </label>
                <label>
                  <span>{service.shortName} URL</span>
                  <input
                    value={bookmarkUrl}
                    onChange={(event) => setBookmarkUrl(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && submitBookmark()}
                    placeholder={bookmarkUrlExample(bookmarkService)}
                  />
                </label>
                <div className="bookmark-form-actions">
                  {editingBookmarkId && (
                    <button type="button" className="secondary" onClick={clearBookmarkForm}>
                      Cancel
                    </button>
                  )}
                  <button type="button" className="primary" onClick={submitBookmark}>
                    {editingBookmarkId ? "Save changes" : "Add bookmark"}
                  </button>
                </div>
              </div>
              {bookmarkError && (
                <p className="bookmark-error" role="alert">
                  {bookmarkError}
                </p>
              )}
              <div className="bookmark-list">
                {bookmarks.length === 0 ? (
                  <p className="bookmark-empty">No bookmarks saved for {service.shortName}.</p>
                ) : (
                  bookmarks.map((bookmark) => (
                    <div
                      className={`bookmark-row ${editingBookmarkId === bookmark.id ? "is-editing" : ""}`}
                      key={bookmark.id}
                    >
                      <div>
                        <strong>{bookmark.name}</strong>
                        <span>{bookmark.url}</span>
                      </div>
                      <div className="bookmark-row-actions">
                        <button type="button" onClick={() => void editBookmark(bookmark)}>
                          Edit
                        </button>
                        <button type="button" className="remove" onClick={() => removeBookmark(bookmark)}>
                          Remove
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
