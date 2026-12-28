import { useState } from "react"
import type { Account } from "../../types"
import { Icon, Tabs } from "../ui"
import AffiliateSettings from "./AffiliateSettings"
import NewProject from "./NewProject"
import ProjectList from "./ProjectList"
import ProjectView from "./ProjectView"

type Tab = "projects" | "settings"
// where the user was, kept while another menu is open
let last: { tab: Tab; openId: string | null } = { tab: "projects", openId: null }

/** Affiliate menu: the project list, one project, or the settings. */
export default function AffiliatePage({ accounts, onOpenLog }: { accounts: Account[]; onOpenLog: () => void }) {
  const [at, setAt] = useState(last)
  const [adding, setAdding] = useState(false)
  const go = (patch: Partial<typeof last>) => { last = { ...at, ...patch }; setAt(last) }

  if (at.tab === "projects" && at.openId) return <ProjectView key={at.openId} id={at.openId} onBack={() => go({ openId: null })} onOpenLog={onOpenLog} />
  return (
    <section className="motion-workspace affiliate-page">
      <header className="page-head">
        <h1>Affiliate</h1>
        <div className="push">
          <Tabs label="Affiliate" value={at.tab} onChange={(tab) => go({ tab })} options={[["projects", "Projects"], ["settings", "Settings"]]} />
          {at.tab === "projects" && <button type="button" className="primary" onClick={() => setAdding(true)}><Icon name="add" /> New project</button>}
        </div>
      </header>
      {at.tab === "settings" ? <AffiliateSettings accounts={accounts} /> : <ProjectList onOpen={(openId) => go({ openId })} />}
      {adding && <NewProject onClose={() => setAdding(false)} onOpen={(openId) => { setAdding(false); go({ openId }) }} />}
    </section>
  )
}
