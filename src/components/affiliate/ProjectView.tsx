import { useEffect, useRef, useState } from "react"
import { loadProject, saveProject, type Project, type ProjectKind, type ProjectStep } from "../../affiliate/projects"
import StepInput from "./StepInput"
import { PostAffInput, PostAffLibrary, PostAffPost } from "./PostAff"
import StepPost from "./StepPost"
import StepProduce from "./StepProduce"

const STEPS: { id: ProjectStep; label: string }[] = [
  { id: "input", label: "Masukkan" },
  { id: "produce", label: "Jadi" },
  { id: "post", label: "Posting" },
]

export default function ProjectView({ id, onBack }: { id: string; onBack: () => void }) {
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState("")
  // "Mulai" in step ① opens step ② and starts it there (one click, not two)
  const [kick, setKick] = useState(0)
  const startRun = () => { change({ step: "produce" }); setKick((k) => k + 1) }
  const saveTimer = useRef<number | null>(null)
  // the engine reads and patches the project while it runs: keep the latest copy outside React's async state
  const latest = useRef<Project | null>(null)

  useEffect(() => {
    let active = true
    loadProject(id)
      .then((p) => { if (active) { latest.current = p; setProject(p) } })
      .catch((e) => active && setError(`Proyek tidak bisa dibuka: ${String(e)}`))
    return () => { active = false }
  }, [id])

  const change = (patch: Partial<Project>) => {
    const current = latest.current
    if (!current) return
    const next = { ...current, ...patch }
    latest.current = next
    setProject(next)
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      saveProject(next).catch((e) => setError(`Proyek tidak tersimpan: ${String(e)}`))
    }, 600)
  }
  const saveNow = async () => {
    if (saveTimer.current !== null) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
    if (latest.current) await saveProject(latest.current)
  }
  useEffect(() => () => { if (saveTimer.current !== null) window.clearTimeout(saveTimer.current) }, [])

  if (!project) {
    return (
      <section className="motion-card">
        <button type="button" className="secondary affiliate-back" onClick={onBack}>← Proyek</button>
        <p className={error ? "dialog-error" : "muted"}>{error || "Memuat proyek…"}</p>
      </section>
    )
  }

  const stepIndex = STEPS.findIndex((s) => s.id === project.step)
  const kindButton = (kind: ProjectKind, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={project.kind === kind}
      className={`secondary ${project.kind === kind ? "is-active" : ""}`}
      onClick={() => change({ kind })}
    >
      {label}
    </button>
  )

  const kindSwitch = (
    <div className="affiliate-kind">
      <b>Buat</b>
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
        <input
          className="affiliate-project-name"
          aria-label="Nama proyek"
          value={project.name}
          maxLength={120}
          onChange={(e) => change({ name: e.target.value })}
        />
      </div>
      {error && <p className="dialog-error" role="alert">{error}</p>}

      <ol className="affiliate-steps" aria-label="Langkah">
        {STEPS.map((step, i) => (
          <li key={step.id}>
            <button
              type="button"
              className={i === stepIndex ? "is-current" : i < stepIndex ? "is-done" : ""}
              aria-current={i === stepIndex ? "step" : undefined}
              onClick={() => { setKick(0); change({ step: step.id }) }}
            >
              <b>{i + 1}</b> {step.label}
            </button>
          </li>
        ))}
      </ol>

      {project.step === "input" && project.kind === "video" && (
        <StepInput project={project} change={change} onStart={startRun} head={kindSwitch} />
      )}
      {project.step === "input" && project.kind === "image" && (
        <PostAffInput project={project} change={change} onStart={startRun} head={kindSwitch} />
      )}
      {project.step === "produce" && project.kind === "image" && (
        <PostAffLibrary project={project} change={change} save={saveNow} getProject={() => latest.current as Project} kick={kick} />
      )}
      {project.step === "post" && project.kind === "image" && <PostAffPost project={project} change={change} save={saveNow} />}
      {project.step === "produce" && project.kind === "video" && (
        <StepProduce project={project} change={change} save={saveNow} getProject={() => latest.current as Project} kick={kick} />
      )}
      {project.step === "post" && project.kind === "video" && <StepPost project={project} change={change} save={saveNow} />}
    </section>
  )
}
