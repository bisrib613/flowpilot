import type { Project, ProjectKind } from "../../affiliate/projects"
import { patchProject, useProject, useRun } from "../../affiliate/store"
import PostAffProject from "./PostAff"
import VideoProject from "./VideoProject"

/**
 * One project on one page (Flow Generation's layout): inputs and products, options, Posting, the action bar and the
 * log. The project and its run live in affiliate/store.ts, so a run keeps going when the page is left.
 */
export default function ProjectView({ id, onBack }: { id: string; onBack: () => void }) {
  const { project, error } = useProject(id)
  const run = useRun(id)

  if (!project) {
    return (
      <section className="motion-card">
        <button type="button" className="secondary affiliate-back" onClick={onBack}>← Proyek</button>
        <p className={error ? "dialog-error" : "muted"}>{error || "Memuat proyek…"}</p>
      </section>
    )
  }

  const change = (patch: Partial<Project>) => patchProject(id, patch)
  const kindButton = (kind: ProjectKind, label: string) => (
    <button type="button" role="radio" aria-checked={project.kind === kind} disabled={run.busy} className={`secondary ${project.kind === kind ? "is-active" : ""}`} onClick={() => change({ kind })}>
      {label}
    </button>
  )
  const head = (
    <div className="affiliate-row-head">
      <h2>{project.kind === "image" ? "Post Aff" : "Produk"}</h2>
      <div className="bulk-template-switch" role="radiogroup" aria-label="Buat">
        {kindButton("video", "Video")}
        {kindButton("image", "Gambar (Post Aff)")}
      </div>
    </div>
  )

  return (
    <section className="affiliate-project">
      <div className="affiliate-row-head">
        <button type="button" className="secondary affiliate-back" onClick={onBack}>← Proyek</button>
        <input className="affiliate-project-name" aria-label="Nama proyek" value={project.name} maxLength={120} disabled={run.busy} onChange={(e) => change({ name: e.target.value })} />
      </div>
      {project.kind === "image"
        ? <PostAffProject project={project} change={change} head={head} />
        : <VideoProject project={project} change={change} head={head} />}
    </section>
  )
}
