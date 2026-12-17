import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react"
import { SERVICES } from "../services/service-registry"
import { serviceOf, type Account } from "../types"

export default function ProfileCard({
  a,
  resumable,
  sessionSource,
  menuOpen,
  onMenu,
  onOpen,
  onClose,
  onFavorite,
  onDelete,
  onRename,
  onClearCache,
  cacheBusy,
  dragEnabled,
  canMoveUp = false,
  canMoveDown = false,
  onMoveOffset,
  isDragging,
  dropPosition,
  onPointerDown,
}: {
  a: Account
  resumable: boolean
  sessionSource?: string
  menuOpen: boolean
  onMenu: () => void
  onOpen: () => void
  onClose?: () => void
  onFavorite: () => void
  onDelete: () => void
  onRename: () => void
  onClearCache: () => void
  cacheBusy: boolean
  dragEnabled: boolean
  canMoveUp?: boolean
  canMoveDown?: boolean
  onMoveOffset?: (delta: -1 | 1) => void
  isDragging: boolean
  dropPosition: "before" | "after" | null
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
}) {
  const service = SERVICES[serviceOf(a)]
  const dragButtonRef = useRef<HTMLButtonElement>(null)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const wasMenuOpenRef = useRef(false)
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 })
  const [keyboardGrabbed, setKeyboardGrabbed] = useState(false)

  useEffect(() => {
    if (!dragEnabled && keyboardGrabbed) setKeyboardGrabbed(false)
  }, [dragEnabled, keyboardGrabbed])

  useLayoutEffect(() => {
    if (!menuOpen) {
      if (wasMenuOpenRef.current) {
        wasMenuOpenRef.current = false
      }
      return
    }
    wasMenuOpenRef.current = true
    const placeMenu = () => {
      const anchor = menuButtonRef.current?.getBoundingClientRect()
      const menu = menuRef.current
      if (!anchor || !menu) return
      const below = anchor.bottom + 4
      setMenuPosition({
        top: Math.max(8, below + menu.offsetHeight <= window.innerHeight - 8 ? below : anchor.top - menu.offsetHeight - 4),
        left: Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, anchor.right - menu.offsetWidth)),
      })
    }
    placeMenu()
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
    firstItem?.focus()
    window.addEventListener("resize", placeMenu)
    window.addEventListener("scroll", placeMenu, true)
    return () => {
      window.removeEventListener("resize", placeMenu)
      window.removeEventListener("scroll", placeMenu, true)
    }
  }, [menuOpen])

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'))
    if (items.length === 0) return
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === "ArrowDown") {
      event.preventDefault()
      items[(currentIndex + 1) % items.length]?.focus()
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      items[(currentIndex - 1 + items.length) % items.length]?.focus()
    } else if (event.key === "Home") {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === "End") {
      event.preventDefault()
      items[items.length - 1]?.focus()
    } else if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      onMenu()
      menuButtonRef.current?.focus()
    }
  }

  const handleReorderKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!dragEnabled || !onMoveOffset) return
    if (event.key === "ArrowUp") {
      event.preventDefault()
      if (canMoveUp) {
        onMoveOffset(-1)
        requestAnimationFrame(() => dragButtonRef.current?.focus())
      }
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      if (canMoveDown) {
        onMoveOffset(1)
        requestAnimationFrame(() => dragButtonRef.current?.focus())
      }
    } else if (event.key === "Escape" && keyboardGrabbed) {
      event.preventDefault()
      event.stopPropagation()
      setKeyboardGrabbed(false)
    }
  }

  return (
    <article
      data-account-id={a.id}
      className={`card ${resumable ? "is-resumable" : ""} ${isDragging || keyboardGrabbed ? "is-dragging" : ""} ${dropPosition ? `is-drop-${dropPosition}` : ""}`}
    >
      <button
        ref={dragButtonRef}
        type="button"
        className="drag-handle"
        disabled={!dragEnabled}
        aria-pressed={dragEnabled ? keyboardGrabbed : undefined}
        aria-keyshortcuts="ArrowUp ArrowDown"
        onPointerDown={onPointerDown}
        onClick={() => {
          if (dragEnabled) setKeyboardGrabbed((prev) => !prev)
        }}
        onBlur={() => setKeyboardGrabbed(false)}
        onKeyDown={handleReorderKeyDown}
        aria-label={`Reorder ${a.name} (use Up and Down arrow keys)`}
        title={dragEnabled ? "Drag or use Up/Down arrow keys to reorder" : undefined}
      >
        <img src="/icons/grip.svg" width="16" height="16" alt="" />
      </button>
      <div className="card-top">
        <div className="card-actions">
          <button
            type="button"
            className={`star ${a.favorite ? "fav" : ""}`}
            onClick={onFavorite}
            aria-label={a.favorite ? "Remove from favorites" : "Add to favorites"}
            aria-pressed={a.favorite}
          >
            {a.favorite ? "★" : <img src="/icons/star.svg" width="16" height="16" alt="" />}
          </button>
          <div className="menu-wrap">
            <button
              ref={menuButtonRef}
              type="button"
              className="more"
              onClick={onMenu}
              aria-label={`Options for ${a.name}`}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <img src="/icons/more.svg" width="16" height="16" alt="" />
            </button>
            {menuOpen && (
              <div
                ref={menuRef}
                role="menu"
                aria-label={`Options for ${a.name}`}
                className="account-menu"
                style={menuPosition}
                onKeyDown={handleMenuKeyDown}
              >
                <button type="button" role="menuitem" onClick={onRename}>
                  Rename
                </button>
                <button type="button" role="menuitem" onClick={onFavorite}>
                  {a.favorite ? "Remove from Favorites" : "Add to Favorites"}
                </button>
                {dragEnabled && onMoveOffset && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canMoveUp}
                      onClick={() => {
                        onMoveOffset(-1)
                        onMenu()
                        menuButtonRef.current?.focus()
                      }}
                    >
                      Move Up
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!canMoveDown}
                      onClick={() => {
                        onMoveOffset(1)
                        onMenu()
                        menuButtonRef.current?.focus()
                      }}
                    >
                      Move Down
                    </button>
                  </>
                )}
                <button type="button" role="menuitem" disabled={cacheBusy} onClick={onClearCache}>
                  {cacheBusy ? "Clearing Cache…" : "Clear Cache"}
                </button>
                <div className="menu-rule" role="separator" />
                <button type="button" role="menuitem" className="menu-danger" onClick={onDelete}>
                  Delete Account
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="account-identity">
        <div className="avatar large">
          <img
            src={a.avatarUrl || service.logo}
            width="24"
            height="24"
            alt={`${service.name} account`}
            draggable={false}
          />
        </div>
        <div className="account-name">
          <h2 title={a.name}>{a.name}</h2>
          <p>
            {a.flowSessionId ? (
              <>
                <img src={SERVICES.flow.logo} width="12" height="12" alt="" />
                Flow session · {sessionSource || "Source profile not in list"}
              </>
            ) : (
              service.name
            )}
          </p>
        </div>
      </div>
      {resumable && onClose ? (
        <button type="button" className="danger wide" onClick={onClose}>
          Close
        </button>
      ) : (
        <button type="button" className="primary wide" onClick={onOpen}>
          {`Open ${service.shortName}`}
        </button>
      )}
    </article>
  )
}
