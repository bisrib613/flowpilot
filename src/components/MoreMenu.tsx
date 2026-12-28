import { useEffect, useRef, useState } from "react"
import { Icon } from "./ui"

export type MenuItem = { label: string; note?: string; disabled?: boolean; danger?: boolean; run: () => void }

/** The "More" button of a page header: the actions that are not needed every day. Nothing to show = no button. */
export default function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    wrap.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus()
    const out = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); button.current?.focus(); return }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
      e.preventDefault()
      const list = Array.from(wrap.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || [])
      const at = list.indexOf(document.activeElement as HTMLButtonElement)
      list[(at + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus()
    }
    document.addEventListener("mousedown", out)
    document.addEventListener("keydown", key)
    return () => { document.removeEventListener("mousedown", out); document.removeEventListener("keydown", key) }
  }, [open])
  if (!items.length) return null
  return (
    <div className="menu-wrap" ref={wrap}>
      <button ref={button} type="button" className="secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="down" size={14} /> More
      </button>
      {open && (
        <div className="drop-menu" role="menu" aria-label="More actions">
          {items.map((x) => (
            <button key={x.label} type="button" role="menuitem" className={x.danger ? "menu-danger" : ""} disabled={x.disabled} onClick={() => { setOpen(false); x.run() }}>
              <strong>{x.label}</strong>
              {x.note && <span>{x.note}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
