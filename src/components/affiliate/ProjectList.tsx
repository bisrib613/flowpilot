import { useCallback, useEffect, useState } from "react"
import {
  createProject, deleteProject, describeProject, listProjects, loadProject, saveProject, type ProjectListItem,
} from "../../affiliate/projects"
import { forgetProject, getProject, patchProject, runningProject, saveNow } from "../../affiliate/store"

export default function ProjectList({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ProjectListItem[] | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<{ item: ProjectListItem; files: boolean } | null>(null)

  const refresh = useCallback(() => {
    listProjects()
      .then((rows) => { setItems(rows); setError("") })
      .catch((e) => setError(`Daftar proyek tidak bisa dibaca: ${String(e)}`))
  }, [])
  useEffect(refresh, [refresh])

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    try { await work(); setError("") } catch (e) { setError(String(e)) } finally { setBusy(false); refresh() }
  }

  const createNew = () => run(async () => {
    const project = createProject("video")
    await saveProject(project)
    onOpen(project.id)
  })
  const rename = (item: ProjectListItem) => {
    const name = window.prompt("Nama proyek", item.name)?.trim()
    if (!name || name === item.name) return
    void run(async () => {
      // an open project is renamed in place, so its page and a running job keep the same copy
      if (getProject(item.id)) { patchProject(item.id, { name: name.slice(0, 120) }); await saveNow(item.id); return }
      const p = await loadProject(item.id)
      await saveProject({ ...p, name: name.slice(0, 120) })
    })
  }
  const duplicate = (item: ProjectListItem) => run(async () => {
    const p = getProject(item.id) || await loadProject(item.id)
    await saveProject(createProject(p.kind, p))
  })
  const remove = (item: ProjectListItem) => {
    if (runningProject() === item.id) { setError("Proyek ini sedang berjalan. Stop dulu, lalu hapus."); return }
    setRemoving({ item, files: false })
  }
  const confirmRemove = () => {
    if (!removing) return
    const { item, files } = removing
    setRemoving(null)
    void run(async () => { await deleteProject(item.id, files); forgetProject(item.id) })
  }

  return (
    <section className="motion-card affiliate-projects" aria-label="Daftar proyek">
      <div className="affiliate-row-head">
        <h2>Proyek</h2>
        <button type="button" className="primary" disabled={busy} onClick={() => void createNew()}>
          + Proyek baru
        </button>
      </div>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {items === null && !error && <p className="muted">Memuat…</p>}
      {items && items.length === 0 && (
        <p className="muted">Belum ada proyek. Buat proyek baru, tempel link produk, lalu Mulai.</p>
      )}
      {items && items.length > 0 && (
        <ul className="affiliate-project-list">
          {items.map((item) => (
            <li key={item.id}>
              <button type="button" className="affiliate-project-open" onClick={() => onOpen(item.id)}>
                <strong>{item.name}</strong>
                <span>{runningProject() === item.id ? "● berjalan · " : ""}{describeProject(item)}</span>
              </button>
              <div className="affiliate-inline-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => rename(item)}>Ganti nama</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => void duplicate(item)}>Duplikat</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => remove(item)}>Hapus</button>
              </div>
              {removing?.item.id === item.id && (
                <div className="motion-file">
                  <div>
                    <strong>Hapus proyek "{item.name}"?</strong>
                    <label className="motion-checkbox">
                      <input type="checkbox" checked={removing.files} onChange={(e) => setRemoving({ item, files: e.target.checked })} />
                      <span>Hapus juga file hasilnya (seluruh folder proyek, termasuk video)</span>
                    </label>
                  </div>
                  <div className="affiliate-inline-actions">
                    <button type="button" className="secondary" onClick={() => setRemoving(null)}>Batal</button>
                    <button type="button" className="primary" disabled={busy} onClick={confirmRemove}>{removing.files ? "Hapus proyek dan file" : "Hapus proyek"}</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
