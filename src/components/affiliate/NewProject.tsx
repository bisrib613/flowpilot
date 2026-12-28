import { useState } from "react"
import { createProject, saveProject, type ProjectKind } from "../../affiliate/projects"
import { Dialog, Icon } from "../ui"

/** What the project makes is chosen once, here: a click opens it. */
export default function NewProject({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const create = async (kind: ProjectKind) => {
    setBusy(true)
    try {
      const project = createProject(kind)
      await saveProject(project)
      onOpen(project.id)
    } catch (e) { setError(String(e)); setBusy(false) }
  }
  return (
    <Dialog title="New project" width={560} onClose={onClose}>
      <div className="kind-cards">
        <button type="button" className="kind-card" disabled={busy} onClick={() => void create("video")}>
          <span className="nav-mark"><Icon name="video" size={20} /></span>
          <strong>Video</strong>
          <span>Paste product links, get promo videos ready to post.</span>
        </button>
        <button type="button" className="kind-card is-image" disabled={busy} onClick={() => void create("image")}>
          <span className="nav-mark"><Icon name="image" size={20} /></span>
          <strong>Image</strong>
          <span>Product photos with captions, as a post or a carousel.</span>
        </button>
      </div>
      <p className="hint" style={{ marginTop: 14 }}>Click one and the project opens. You can rename it later.</p>
      {error && <p className="error-line" role="alert">{error}</p>}
    </Dialog>
  )
}
