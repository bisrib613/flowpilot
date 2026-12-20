import { useCallback, useEffect, useState } from "react"
import {
  createProject, deleteProject, describeProject, listProjects, loadProject, saveProject, type ProjectListItem,
} from "../../affiliate/projects"

export default function ProjectList({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ProjectListItem[] | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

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
    void run(async () => { const p = await loadProject(item.id); await saveProject({ ...p, name: name.slice(0, 120) }) })
  }
  const duplicate = (item: ProjectListItem) => run(async () => {
    const p = await loadProject(item.id)
    await saveProject(createProject(p.kind, p))
  })
  const remove = (item: ProjectListItem) => {
    if (!window.confirm(`Hapus proyek "${item.name}"? File hasil di folder tidak ikut terhapus.`)) return
    void run(() => deleteProject(item.id))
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
                <span>{describeProject(item)}</span>
              </button>
              <div className="affiliate-inline-actions">
                <button type="button" className="secondary" disabled={busy} onClick={() => rename(item)}>Ganti nama</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => void duplicate(item)}>Duplikat</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => remove(item)}>Hapus</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
