import { useEffect, useMemo, useRef, useState } from "react"

export type MentionSuggestion = {
  label: string
  kind: "asset" | "generated" | "column"
  detail?: string
}

type ActiveToken = {
  start: number
  end: number
  hasAt: boolean
  query: string
  hasClosingBraces: boolean
}

/**
 * Pure helper exported for unit testing: detects if the caret is currently inside
 * an open `{{...` or `@{{...` token (including when editing inside an existing `{{...}}`).
 */
export function findActiveBraceToken(value: string, caret: number): ActiveToken | null {
  const before = value.slice(0, caret)
  const lastOpen = before.lastIndexOf("{{")
  if (lastOpen < 0) return null
  const between = before.slice(lastOpen + 2)
  // Cancel if already closed before the caret or crosses a newline
  if (between.includes("}}") || between.includes("\n") || between.includes("\r")) {
    return null
  }
  const hasAt = lastOpen > 0 && before[lastOpen - 1] === "@"
  const start = hasAt ? lastOpen - 1 : lastOpen

  // Check if there is a closing `}}` after caret on the same line (edit-after-paste case)
  const after = value.slice(caret)
  const nextNewline = after.search(/[\r\n]/)
  const lineAfter = nextNewline >= 0 ? after.slice(0, nextNewline) : after
  const nextClose = lineAfter.indexOf("}}")
  const nextOpen = lineAfter.indexOf("{{")
  const hasClosingBraces = nextClose >= 0 && (nextOpen < 0 || nextClose < nextOpen)
  const end = hasClosingBraces ? caret + nextClose + 2 : caret

  return {
    start,
    end,
    hasAt,
    query: between,
    hasClosingBraces,
  }
}

export function applyBraceCompletion(
  value: string,
  token: ActiveToken,
  suggestion: MentionSuggestion
): { nextValue: string; nextCaret: number } {
  const useAt = token.hasAt || suggestion.kind === "asset" || suggestion.kind === "generated"
  const inserted = `${useAt ? "@" : ""}{{${suggestion.label}}}`
  const nextValue = value.slice(0, token.start) + inserted + value.slice(token.end)
  return { nextValue, nextCaret: token.start + inserted.length }
}

function measureCaretCoords(textarea: HTMLTextAreaElement, position: number) {
  const style = window.getComputedStyle(textarea)
  const mirror = document.createElement("div")
  const props = [
    "boxSizing",
    "width",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "fontStyle",
    "letterSpacing",
    "lineHeight",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "textTransform",
    "wordSpacing",
    "tabSize",
  ] as const
  mirror.style.position = "absolute"
  mirror.style.visibility = "hidden"
  mirror.style.whiteSpace = "pre-wrap"
  mirror.style.wordWrap = "break-word"
  mirror.style.overflow = "hidden"
  mirror.style.top = "0"
  mirror.style.left = "-9999px"
  for (const p of props) {
    mirror.style[p] = style[p]
  }
  mirror.textContent = textarea.value.slice(0, position)
  const marker = document.createElement("span")
  marker.textContent = "\u200b"
  mirror.appendChild(marker)
  document.body.appendChild(mirror)

  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4 || 20
  const top = marker.offsetTop - textarea.scrollTop + lineHeight + 2
  const left = Math.min(
    Math.max(8, marker.offsetLeft - textarea.scrollLeft),
    Math.max(8, textarea.clientWidth - 220)
  )
  document.body.removeChild(mirror)
  return { top, left }
}

type MentionTextareaProps = {
  id?: string
  value: string
  onChange: (next: string) => void
  suggestions: MentionSuggestion[]
  rows?: number
  placeholder?: string
  disabled?: boolean
  className?: string
  singleLine?: boolean
}

export default function MentionTextarea({
  id,
  value,
  onChange,
  suggestions,
  rows = 5,
  placeholder,
  disabled,
  className,
  singleLine = false,
}: MentionTextareaProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [token, setToken] = useState<ActiveToken | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 28, left: 8 })

  const filtered = useMemo(() => {
    if (!token) return []
    const q = token.query.trim().toLowerCase()
    const list = suggestions.filter((s) => !q || s.label.toLowerCase().includes(q))
    if (token.hasAt) {
      return [...list].sort((a, b) => {
        const rank = (k: MentionSuggestion["kind"]) =>
          k === "generated" ? 0 : k === "asset" ? 1 : 2
        return rank(a.kind) - rank(b.kind)
      })
    }
    return list
  }, [suggestions, token])

  useEffect(() => {
    setActiveIndex(0)
  }, [token?.query, filtered.length])

  const syncToken = (nextVal: string, el: HTMLTextAreaElement | null) => {
    if (!el || disabled) {
      setToken(null)
      return
    }
    const caret = el.selectionStart ?? nextVal.length
    const active = findActiveBraceToken(nextVal, caret)
    setToken(active)
    if (active) {
      setCoords(measureCaretCoords(el, caret))
    }
  }

  const pick = (item: MentionSuggestion) => {
    if (!token) return
    const { nextValue, nextCaret } = applyBraceCompletion(value, token, item)
    onChange(nextValue)
    setToken(null)
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      }
    })
  }

  const open = Boolean(token && filtered.length > 0 && !disabled)

  return (
    <div className="mention-field-wrap">
      <textarea
        ref={textareaRef}
        id={id}
        className={className || (singleLine ? "mention-single-line" : "mention-textarea")}
        rows={singleLine ? 1 : rows}
        spellCheck={false}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(event) => {
          const raw = singleLine
            ? event.target.value.replace(/[\r\n]+/g, " ")
            : event.target.value
          onChange(raw)
          syncToken(raw, event.target)
        }}
        onClick={(event) => syncToken(value, event.currentTarget)}
        onKeyUp={(event) => {
          if (
            event.key === "ArrowUp" ||
            event.key === "ArrowDown" ||
            event.key === "Enter" ||
            event.key === "Tab" ||
            event.key === "Escape"
          ) {
            return
          }
          syncToken(event.currentTarget.value, event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (singleLine && event.key === "Enter" && !open) {
            event.preventDefault()
            return
          }
          if (!open) return
          if (event.key === "ArrowDown") {
            event.preventDefault()
            setActiveIndex((i) => (i + 1) % filtered.length)
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length)
          } else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault()
            pick(filtered[activeIndex] || filtered[0])
          } else if (event.key === "Escape") {
            event.preventDefault()
            setToken(null)
          }
        }}
        onBlur={() => {
          setTimeout(() => setToken(null), 140)
        }}
      />
      {open && (
        <div
          className="mention-popup"
          role="listbox"
          style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
        >
          {filtered.map((item, idx) => (
            <button
              key={`${item.kind}:${item.label}`}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              className={`mention-option ${idx === activeIndex ? "is-active" : ""}`}
              onMouseDown={(event) => {
                event.preventDefault()
                pick(item)
              }}
            >
              <span className={`mention-badge kind-${item.kind}`}>
                {item.kind === "generated" ? "Gen" : item.kind === "asset" ? "Asset" : "Col"}
              </span>
              <span className="mention-label">{item.label}</span>
              {item.detail && <span className="mention-detail">{item.detail}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
