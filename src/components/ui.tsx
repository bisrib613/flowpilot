// The shared controls of the shell: icons, one-of-many buttons, switches and the dialog with its coloured title strip.
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { useDialogFocus } from "./useDialogFocus"

const PATHS = {
  add: "M12 5v14M5 12h14",
  back: "M19 12H5m6-6-6 6 6 6",
  bolt: "M13 3 5 14h6l-1 7 8-11h-6l1-7Z",
  book: "M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3V4Zm12 3h2v13h-2M8 8h6M8 12h6",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4m8-4v4",
  chat: "M4 5h16v11H10l-5 4v-4H4z",
  check: "m5 13 4 4L19 7",
  close: "M6 6l12 12M18 6 6 18",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  down: "m6 9 6 6 6-6",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  folder: "M3 6h6l2 2h10v11H3z",
  full: "M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5",
  gear: "M4 7h9M19 7h1M4 17h1M11 17h9M13 7a3 3 0 1 0 6 0 3 3 0 0 0-6 0ZM5 17a3 3 0 1 0 6 0 3 3 0 0 0-6 0Z",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01",
  key: "M8 20a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM11.2 12.3 20 3.5M16 7.5l3 3",
  layers: "m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5",
  library: "M5 4v16M9 4v16M13 5l5 15",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  log: "M3 5h18v14H3zM7 9l3 3-3 3M13 15h4",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  pin: "M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7",
  play: "M8 5v14l11-7z",
  right: "m9 6 6 6-6 6",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13ZM16 16l4 4",
  send: "M4 12 20 4l-5 16-3-7-8-1Z",
  star: "m12 3.5 2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8-4.2-4.1 5.9-.9z",
  stop: "M6 6h12v12H6z",
  sync: "M20 11a8 8 0 0 0-14-5L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5l2-2M20 20v-4h-4",
  tag: "M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1l7.9 7.9a1.4 1.4 0 0 1 0 2l-6.1 6.1a1.4 1.4 0 0 1-2 0ZM8.5 8.5h.01",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0",
  video: "M3 6h12v12H3zM15 10l6-3v10l-6-3",
  voice: "M4 10v4h4l5 4V6L8 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11",
} as const
export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const dots = name === "more"
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={dots ? 3.4 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

/** A square button that is only an icon: the label is its accessible name and its tooltip. */
export function IconButton({ icon, label, onClick, disabled, active, className = "" }: { icon: IconName; label: string; onClick?: () => void; disabled?: boolean; active?: boolean; className?: string }) {
  return (
    <button type="button" className={`icon-btn ${active ? "is-active" : ""} ${className}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  )
}

export type Choice<T extends string | number> = readonly [T, string]

/** One of a few choices, all visible. */
export function Seg<T extends string | number>({ label, note, options, value, onChange, disabled }: { label: string; note?: string; options: readonly Choice<T>[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="field">
      <span className="field-head">{label}{note && <span className="hint">{note}</span>}</span>
      <div className="seg" role="radiogroup" aria-label={label}>
        {options.map(([v, l]) => (
          <button key={String(v)} type="button" role="radio" aria-checked={value === v} disabled={disabled} onClick={() => onChange(v)}>{l}</button>
        ))}
      </div>
    </div>
  )
}

export function Select<T extends string | number>({ label, note, options, value, onChange, disabled }: { label: string; note?: string; options: readonly Choice<T>[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <label className="field">
      {label}
      <select value={String(value)} disabled={disabled} onChange={(e) => { const pick = options.find(([v]) => String(v) === e.target.value); if (pick) onChange(pick[0]) }}>
        {!options.some(([v]) => v === value) && <option value={String(value)}>{String(value)}</option>}
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </select>
      {note && <span className="hint">{note}</span>}
    </label>
  )
}

export function Switch({ label, note, checked, onChange, disabled }: { label: string; note?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <div className="switch-row">
      <span>{label}{note && <small>{note}</small>}</span>
      <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />
    </div>
  )
}

export function Tabs<T extends string>({ label, options, value, onChange, disabled }: { label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={value === v} disabled={disabled} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  )
}

export type Tint = "yellow" | "pink" | "teal" | "sky" | "lavender"

/** A dialog over the whole window. Escape and the close button leave it. */
export function Dialog({ title, tint = "yellow", width = 460, onClose, children, icon }: { title: string; tint?: Tint; width?: number; onClose: () => void; children: ReactNode; icon?: ReactNode }) {
  const back = useRef<HTMLElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useDialogFocus(true, back)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close.current() } }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  return createPortal(
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} style={{ "--dialog-tint": `var(--${tint})`, width: `min(${width}px, calc(100% - 32px))` } as CSSProperties}>
        <div className="dialog-head">
          {icon}
          <h2 className="grow">{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** Asks before something that cannot be taken back or that spends credits. */
export function ConfirmDialog({ title, children, confirm, danger, onConfirm, onClose, busy }: { title: string; children?: ReactNode; confirm: string; danger?: boolean; onConfirm: () => void; onClose: () => void; busy?: boolean }) {
  return (
    <Dialog title={title} tint={danger ? "pink" : "yellow"} onClose={onClose}>
      {children}
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className={danger ? "danger" : "primary"} disabled={busy} onClick={onConfirm}>{confirm}</button>
      </div>
    </Dialog>
  )
}
