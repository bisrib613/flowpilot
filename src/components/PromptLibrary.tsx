import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { invoke } from "@tauri-apps/api/core"
import { Icon, IconButton } from "./ui"
import { useDialogFocus } from "./useDialogFocus"
import "../styles/prompts.css"

type Prompt = { id: string; title: string; prompt: string; category: string; pinned: boolean; color: string; createdAt: number; updatedAt: number }
type PromptForm = { title: string; category: string; prompt: string }
type Modal = { kind: "edit" | "detail" | "delete"; item?: Prompt } | null
const COLORS = ["default", "blue", "purple", "green", "orange", "red"]
const EMPTY: PromptForm = { title: "", category: "", prompt: "" }

type PromptDraftState = {
  query: string
  category: string
  newDraft: PromptForm
}

let promptDraft: PromptDraftState = { query: "", category: "", newDraft: { ...EMPTY } }
const promptDraftListeners = new Set<() => void>()

function usePromptDraft() {
  return useSyncExternalStore(
    (listener) => {
      promptDraftListeners.add(listener)
      return () => {
        promptDraftListeners.delete(listener)
      }
    },
    () => promptDraft
  )
}

function updatePromptDraft(patch: Partial<PromptDraftState>) {
  promptDraft = { ...promptDraft, ...patch }
  promptDraftListeners.forEach((listener) => listener())
}

/** The colour of a card: a click takes the next one. */
function ColorDot({ item, disabled, onPick }: { item: Prompt; disabled: boolean; onPick: (color: string) => void }) {
  const next = COLORS[(COLORS.indexOf(item.color) + 1) % COLORS.length]
  return <button type="button" className="prompt-dot" disabled={disabled} aria-label={`Color of ${item.title}: ${item.color}. Change to ${next}`} title={`Change color to ${next}`} onClick={() => onPick(next)} />
}

export default function PromptLibrary() {
  const { query, category, newDraft } = usePromptDraft()
  const [items, setItems] = useState<Prompt[]>([])
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [modal, setModal] = useState<Modal>(null)
  const [form, setForm] = useState<PromptForm>(EMPTY)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  useDialogFocus(modal !== null, returnFocus)
  useEffect(() => {
    let cancelled = false
    setReady(false); setError("")
    void invoke<Prompt[]>("list_prompts").then(rows => { if (!cancelled) { setItems(rows); setReady(true) } }).catch(() => { if (!cancelled) setError("Unable to load prompts. Existing data has not been overwritten.") })
    return () => { cancelled = true }
  }, [attempt])
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !lock.current) setModal(null) }
    if (modal) window.addEventListener("keydown", close)
    return () => window.removeEventListener("keydown", close)
  }, [modal])
  function open(next: NonNullable<Modal>) {
    returnFocus.current = document.activeElement as HTMLElement | null
    setError(""); setNotice("")
    setForm(next.item ? { title: next.item.title, category: next.item.category, prompt: next.item.prompt } : { ...newDraft })
    setModal(next)
  }
  function updateForm(next: PromptForm) {
    setForm(next)
    if (modal?.kind === "edit" && !modal.item) {
      updatePromptDraft({ newDraft: next })
    }
  }
  async function mutate(mutation: object, close = false, clearNewDraft = false) {
    if (!ready || lock.current) return
    lock.current = true; setBusy(true); setError(""); setNotice("")
    try {
      setItems(await invoke<Prompt[]>("mutate_prompt", { mutation }))
      if (clearNewDraft) updatePromptDraft({ newDraft: { ...EMPTY } })
      if (close) setModal(null)
      setNotice("Saved")
    } catch { setError("Unable to save this change. Your previous library is preserved; try again.") }
    finally { lock.current = false; setBusy(false) }
  }
  async function copy(item: Prompt) {
    setError(""); setNotice("")
    try { await navigator.clipboard.writeText(item.prompt); setNotice(`Copied ${item.title}`) }
    catch { setError("Copy failed. Clipboard access was not available.") }
  }
  const categories = Array.from(new Set(items.map(p => p.category).filter(Boolean))).sort()
  const selectedCategory = categories.includes(category) ? category : ""
  const shown = items.filter(p => (!selectedCategory || p.category === selectedCategory) && `${p.title} ${p.prompt} ${p.category}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned))
  return <section className="prompt-library" aria-labelledby="prompt-heading">
    <header><h1 id="prompt-heading">Prompt Library</h1><button className="primary" disabled={!ready || busy} onClick={() => open({ kind: "edit" })}><Icon name="add" /> New prompt</button></header>
    <div className="prompt-filters">
      <input aria-label="Search prompts" placeholder="Search prompts…" value={query} onChange={e => updatePromptDraft({ query: e.target.value })} />
      <select aria-label="Filter prompt category" value={selectedCategory} onChange={e => updatePromptDraft({ category: e.target.value })}><option value="">All categories</option>{categories.map(c => <option key={c}>{c}</option>)}</select>
      <span>{shown.length} {shown.length === 1 ? "prompt" : "prompts"}</span>
    </div>
    {!modal && error && <p role="alert" className="dialog-error">{error}</p>}
    {!modal && notice && <p role="status">{notice}</p>}
    {!ready ? error ? <button type="button" className="secondary" onClick={() => setAttempt(n => n + 1)}>Retry loading</button> : <p role="status">Loading prompts…</p> : shown.length === 0 ? <p>{items.length ? "No matching prompts. Adjust the search or category." : "Save your first prompt to reuse it across services."}</p> :
      <div className="prompt-grid">{shown.map(item => <article key={item.id} className={`prompt-card prompt-color-${item.color}`}>
        <div className="row">
          <ColorDot item={item} disabled={busy} onPick={color => void mutate({ op: "color", id: item.id, color })} />
          <button type="button" className="prompt-title" onClick={() => open({ kind: "detail", item })}>{item.title}<small>{item.category || "Uncategorized"}</small></button>
          <IconButton icon="pin" label={item.pinned ? "Unpin" : "Pin"} active={item.pinned} disabled={busy} onClick={() => void mutate({ op: "pin", id: item.id, pinned: !item.pinned })} />
        </div>
        <p className="prompt-preview">{item.prompt}</p>
        <div className="prompt-actions">
          <button type="button" className="secondary btn-sm" onClick={() => void copy(item)}><Icon name="copy" size={14} /> Copy</button>
          <span className="push row">
            <IconButton icon="edit" label={`Edit ${item.title}`} disabled={busy} onClick={() => open({ kind: "edit", item })} />
            <IconButton icon="trash" label={`Delete ${item.title}`} disabled={busy} onClick={() => open({ kind: "delete", item })} />
          </span>
        </div>
      </article>)}</div>}
    {modal && <div className="overlay"><div className="dialog prompt-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-dialog-title" aria-busy={busy}>
      <h2 id="prompt-dialog-title">{modal.kind === "edit" ? modal.item ? "Edit prompt" : "New prompt" : modal.kind === "delete" ? "Delete prompt?" : modal.item!.title}</h2>
      {modal.kind === "edit" ? <form onSubmit={e => { e.preventDefault(); void mutate({ op: "save", id: modal.item?.id ?? null, ...form }, true, !modal.item) }}>
        <label>Title<input required maxLength={200} value={form.title} disabled={busy} onChange={e => updateForm({ ...form, title: e.target.value })} /></label>
        <label>Category<input maxLength={100} value={form.category} disabled={busy} onChange={e => updateForm({ ...form, category: e.target.value })} /></label>
        <label>Prompt<textarea aria-label="Prompt" required maxLength={100000} rows={10} value={form.prompt} disabled={busy} onChange={e => updateForm({ ...form, prompt: e.target.value })} /></label>
        {error && <p role="alert" className="dialog-error">{error}</p>}
        <div className="dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={() => setModal(null)}>Cancel</button><button type="submit" className="primary" disabled={busy || !form.title.trim() || !form.prompt.trim()}>{busy ? "Saving…" : "Save"}</button></div>
      </form> : <>
        {modal.kind === "detail" ? <><small>{modal.item!.category || "Uncategorized"}</small><div className="prompt-detail">{modal.item!.prompt}</div></> : <p>This permanently removes "{modal.item!.title}" from your saved prompt library.</p>}
        {error && <p role="alert" className="dialog-error">{error}</p>}{notice && <p role="status">{notice}</p>}
        <div className="dialog-actions"><button type="button" className="secondary" disabled={busy} onClick={() => setModal(null)}>{modal.kind === "delete" ? "Cancel" : "Close"}</button>
          {modal.kind === "detail" ? <button type="button" className="primary" onClick={() => void copy(modal.item!)}>Copy</button> : <button type="button" className="danger" disabled={busy} onClick={() => void mutate({ op: "delete", id: modal.item!.id }, true)}>Delete prompt</button>}
        </div>
      </>}
    </div></div>}
  </section>
}
