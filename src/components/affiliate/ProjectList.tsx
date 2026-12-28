import { invoke } from "@tauri-apps/api/core"
import { useCallback, useEffect, useState } from "react"
import {
  createProject, deleteProject, describeProject, listProjects, loadProject, projectFolder, saveProject, type ProjectListItem,
} from "../../affiliate/projects"
import { forgetProject, getProject, patchProject, runningProject, saveNow } from "../../affiliate/store"
import { ConfirmDialog, Dialog, Icon, IconButton } from "../ui"

type Ask = { kind: "delete" | "edit"; item: ProjectListItem }

function stateOf(item: ProjectListItem): { text: string; tone: string } | null {
  const s = item.summary || {}
  if (runningProject() === item.id) return { text: "Running", tone: "is-run" }
  if (s.scheduled) return { text: `${s.scheduled} scheduled`, tone: "is-wait" }
  if (s.products && s.done && (item.kind === "image" || s.done >= s.products)) return { text: "Done", tone: "is-done" }
  return null
}

export default function ProjectList({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ProjectListItem[] | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [files, setFiles] = useState(false)
  const [name, setName] = useState("")

  const refresh = useCallback(() => {
    listProjects()
      .then((rows) => { setItems(rows); setError("") })
      .catch((e) => setError(`The project list could not be read: ${String(e)}`))
  }, [])
  useEffect(refresh, [refresh])

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true)
    let wrong = ""
    try { await work() } catch (e) { wrong = String(e) }
    setBusy(false)
    refresh()
    if (wrong) setError(wrong)
  }

  const rename = (item: ProjectListItem) => {
    const next = name.trim().slice(0, 120)
    setAsk(null)
    if (!next || next === item.name) return
    void run(async () => {
      // an open project is renamed in place, so its page and a running job keep the same copy
      if (getProject(item.id)) { patchProject(item.id, { name: next }); await saveNow(item.id); return }
      await saveProject({ ...(await loadProject(item.id)), name: next })
    })
  }
  const duplicate = (item: ProjectListItem) => {
    setAsk(null)
    void run(async () => { const p = getProject(item.id) || await loadProject(item.id); await saveProject(createProject(p.kind, p)) })
  }
  const remove = (item: ProjectListItem) => {
    if (runningProject() === item.id) { setError("This project is running. Stop it first, then delete it."); return }
    setFiles(false)
    setAsk({ kind: "delete", item })
  }

  return (
    <>
      {error && <p className="error-line" role="alert">{error}</p>}
      {items === null && !error && <p className="muted">Loading…</p>}
      {items && items.length === 0 && (
        <div className="account-empty"><h2>No project yet</h2><p>Click New project, choose Video or Image, then paste your product links.</p></div>
      )}
      {items && items.length > 0 && (
        <ul className="aff-projects" aria-label="Projects">
          {items.map((item) => {
            const state = stateOf(item)
            return (
              <li key={item.id} className="aff-row">
                <button type="button" className="open-area" onClick={() => onOpen(item.id)} title={`Open ${item.name}`}>
                  <span className={`kind-dot ${item.kind === "image" ? "is-image" : ""}`}><Icon name={item.kind === "image" ? "image" : "video"} /></span>
                  <span className="name-block"><strong>{item.name}</strong><span>{describeProject(item)}</span></span>
                  {state && <span className={`pill ${state.tone}`}>{state.text}</span>}
                </button>
                <IconButton icon="folder" label="Open folder" disabled={busy} onClick={() => void projectFolder(item).then((path) => invoke("open_folder_path", { path })).catch((e) => setError(String(e)))} />
                <IconButton icon="trash" label="Delete project" disabled={busy} onClick={() => remove(item)} />
                <IconButton icon="more" label="Rename or duplicate" disabled={busy} onClick={() => { setName(item.name); setAsk({ kind: "edit", item }) }} />
              </li>
            )
          })}
        </ul>
      )}
      {ask?.kind === "delete" && (
        <ConfirmDialog title={`Delete "${ask.item.name}"?`} confirm="Delete project" danger onClose={() => setAsk(null)}
          onConfirm={() => { const { item } = ask; setAsk(null); void run(async () => { await deleteProject(item.id, files); forgetProject(item.id) }) }}>
          <label className="row"><input type="checkbox" className="tick" checked={files} onChange={(e) => setFiles(e.target.checked)} /> Also delete its output files, videos included</label>
          <p className="hint" style={{ marginTop: 10 }}>{files ? "The whole project folder goes. This cannot be undone." : "The folder and its videos stay on this computer."}</p>
        </ConfirmDialog>
      )}
      {ask?.kind === "edit" && (
        <Dialog title="Rename or duplicate" tint="lavender" onClose={() => setAsk(null)}>
          <form onSubmit={(e) => { e.preventDefault(); rename(ask.item) }}>
            <label className="field">Project name<input autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></label>
            <div className="dialog-actions">
              <button type="button" className="secondary" onClick={() => duplicate(ask.item)}><Icon name="copy" /> Duplicate settings</button>
              <button type="submit" className="primary" disabled={!name.trim()}>Save name</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  )
}
