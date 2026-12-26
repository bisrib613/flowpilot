import { useEffect, useRef, useState } from "react"
import { loadExcludedPages, loadPages, saveExcludedPages } from "../affiliate/publish"
import ExcludeProfilesDialog from "./ExcludeProfilesDialog"

const TEXTS = {
  title: "Exclude Facebook Pages",
  note: "Checked Pages are left out of automation: not shown as a destination in Affiliate and not used by MCP posting. Their tokens stay saved, and scheduled posts still go out.",
  group: "Facebook Pages",
  empty: "No Facebook Page connected.",
}

/** "5 active, 2 excluded" with the Exclude button: one list for the Facebook menu and the Affiliate Posting card. */
export default function ExcludePages({ refresh, disabled, onChange }: { refresh?: unknown; disabled?: boolean; onChange?: () => void }) {
  const [pages, setPages] = useState<{ id: string; name: string }[]>([])
  const [excluded, setExcluded] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let on = true
    Promise.all([loadPages(), loadExcludedPages()])
      .then(([all, ids]) => {
        if (!on) return
        setPages(all.filter((p, i) => all.findIndex((x) => x.id === p.id) === i))
        setExcluded(ids)
      })
      .catch(() => undefined)
    return () => { on = false }
  }, [refresh])

  if (!pages.length) return null
  const out = pages.filter((p) => excluded.includes(p.id)).length
  return (
    <div className="exclude-pages">
      <div>
        <strong>Exclude Pages</strong>
        <span>{pages.length - out} active, {out} excluded</span>
      </div>
      <button ref={button} type="button" className="secondary" disabled={disabled} onClick={() => setOpen(true)}>Exclude</button>
      {open && (
        <ExcludeProfilesDialog
          profiles={pages}
          excluded={excluded}
          texts={TEXTS}
          // a Page that is not connected right now is not in the list: its exclusion is kept
          save={(ids) => saveExcludedPages([...excluded.filter((id) => !pages.some((p) => p.id === id)), ...ids])}
          returnFocus={button as React.RefObject<HTMLElement>}
          onClose={() => setOpen(false)}
          onSaved={(ids) => { setExcluded(ids); setOpen(false); onChange?.() }}
        />
      )}
    </div>
  )
}
