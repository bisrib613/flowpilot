import { useState } from "react"
import type { Account } from "../../types"
import AffiliateSettings from "./AffiliateSettings"
import ProjectList from "./ProjectList"
import ProjectView from "./ProjectView"

type Tab = "projects" | "settings"

/** Affiliate menu: link produk → jadi → posting (docs/rencana-affiliate.md). */
export default function AffiliatePage({ accounts }: { accounts: Account[] }) {
  const [tab, setTab] = useState<Tab>("projects")
  const [openId, setOpenId] = useState<string | null>(null)

  const tabButton = (id: Tab, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={tab === id}
      className={`secondary ${tab === id ? "is-active" : ""}`}
      onClick={() => setTab(id)}
    >
      {label}
    </button>
  )

  return (
    <section className="motion-workspace affiliate-page">
      <header className="bulk-header-bar">
        <h1>Affiliate</h1>
        <div className="bulk-template-switch" role="tablist" aria-label="Affiliate">
          {tabButton("projects", "Proyek")}
          {tabButton("settings", "Pengaturan")}
        </div>
      </header>
      {tab === "settings" ? (
        <AffiliateSettings accounts={accounts} />
      ) : openId ? (
        <ProjectView id={openId} onBack={() => setOpenId(null)} />
      ) : (
        <ProjectList onOpen={setOpenId} />
      )}
    </section>
  )
}
