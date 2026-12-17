import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useState } from "react"

type LibraryPrompt = {
  id: string
  title: string
  prompt: string
  category: string
  pinned: boolean
  updatedAt: number
}

type PromptPickerModalProps = {
  open: boolean
  title: string
  onSelect: (promptText: string) => void
  onClose: () => void
}

export default function PromptPickerModal({
  open,
  title,
  onSelect,
  onClose,
}: PromptPickerModalProps) {
  const [items, setItems] = useState<LibraryPrompt[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [query, setQuery] = useState("")
  const [previewItem, setPreviewItem] = useState<LibraryPrompt | null>(null)

  useEffect(() => {
    if (!open) return
    setQuery("")
    setPreviewItem(null)
    setLoading(true)
    setError("")
    invoke<LibraryPrompt[]>("list_prompts")
      .then((list) => {
        const sorted = [...(list || [])].sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
          return (b.updatedAt || 0) - (a.updatedAt || 0)
        })
        setItems(sorted)
      })
      .catch((err) => setError(String(err)))
      .finally(() => setLoading(false))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, onClose])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items
    return items.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.prompt.toLowerCase().includes(q)
    )
  }, [items, query])

  if (!open) return null

  return (
    <div
      className="overlay dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="dialog batch-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="batch-picker-head">
          <h3>{title}</h3>
          <button type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </div>
        <input
          type="text"
          className="batch-picker-search"
          placeholder="Search prompt title, category, or text..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        {error && <p className="dialog-error">{error}</p>}
        <div className="batch-picker-table-wrap">
          {loading ? (
            <p className="muted">Loading prompt library...</p>
          ) : filtered.length === 0 ? (
            <p className="muted">No matching prompts found in Prompt Library.</p>
          ) : (
            <table className="batch-picker-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Category</th>
                  <th className="batch-picker-col-actions">Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => {
                  const isPreview = previewItem?.id === item.id
                  return (
                    <tr
                      key={item.id}
                      className={isPreview ? "is-selected" : ""}
                      onDoubleClick={() => {
                        onSelect(item.prompt)
                        onClose()
                      }}
                      title="Double-click to load prompt"
                    >
                      <td className="batch-picker-title">{item.title}</td>
                      <td className="muted">{item.category || "-"}</td>
                      <td className="batch-picker-actions">
                        <button
                          type="button"
                          className={`secondary ${isPreview ? "is-active" : ""}`}
                          onClick={() => setPreviewItem(isPreview ? null : item)}
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          className="primary"
                          onClick={() => {
                            onSelect(item.prompt)
                            onClose()
                          }}
                        >
                          Use
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        {previewItem && (
          <div className="batch-picker-preview">
            <div className="batch-picker-preview-head">
              <strong>{previewItem.title}</strong>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  onSelect(previewItem.prompt)
                  onClose()
                }}
              >
                Use this prompt
              </button>
            </div>
            <pre>{previewItem.prompt}</pre>
          </div>
        )}
      </div>
    </div>
  )
}
