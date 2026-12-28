import { useState } from "react"
import type { Project } from "../../affiliate/projects"
import { patchProject, useProject, useRun } from "../../affiliate/store"
import { IconButton, Tabs } from "../ui"
import ImageProject from "./ImageProject"
import VideoProject from "./VideoProject"

export type ProjectTab = "create" | "posting"
export type ProjectProps = { project: Project; change: (patch: Partial<Project>) => void; tab: ProjectTab; onOpenLog: () => void }

/**
 * One project: its name, Create or Posting, and the run bar at the bottom. The project and its run live in
 * affiliate/store.ts, so a run keeps going when the page is left.
 */
export default function ProjectView({ id, onBack, onOpenLog }: { id: string; onBack: () => void; onOpenLog: () => void }) {
  const { project, error } = useProject(id)
  const run = useRun(id)
  const [tab, setTab] = useState<ProjectTab>("create")
  const change = (patch: Partial<Project>) => patchProject(id, patch)
  const Body = project?.kind === "image" ? ImageProject : VideoProject
  return (
    <section className="motion-workspace">
      <header className="page-head">
        <IconButton icon="back" label="Back to projects" onClick={onBack} />
        {project
          ? <input className="aff-title" aria-label="Project name" title="Click to rename" value={project.name} maxLength={120} disabled={run.busy} onChange={(e) => change({ name: e.target.value })} />
          : <h1>Project</h1>}
        {project && <div className="push"><Tabs label="Project" value={tab} onChange={setTab} options={[["create", "Create"], ["posting", "Posting"]]} /></div>}
      </header>
      {!project ? <p className={error ? "error-line" : "muted"}>{error || "Loading the project…"}</p> : <Body project={project} change={change} tab={tab} onOpenLog={onOpenLog} />}
    </section>
  )
}
