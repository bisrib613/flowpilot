import { useState } from "react"
import { Icon, type IconName } from "./ui"
import { SERVICES, SERVICE_IDS, type ServiceId } from "../services/service-registry"
import { serviceOf, type Account, type AppView } from "../types"

function initialsFromName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase()
  }
  const single = words[0] || "FP"
  return single.slice(0, 2).toUpperCase()
}

function Brand() {
  return (
    <div className="brand">
      <img className="brand-image" src="/foursquare.png" width="32" height="32" alt="Flowpilot logo" />
      <span>flowpilot</span>
    </div>
  )
}

const TOOLS: [AppView, string, IconName, string][] = [
  ["affiliate", "Affiliate", "tag", "--pink"],
  ["bulk", "Flow Generation", "layers", "--teal"],
  ["motion", "Motion Control", "video", "--yellow"],
  ["prompts", "Prompt Library", "library", "--lavender"],
  ["favorites", "Favorites", "star", "--sky"],
]
/** Platforms shown while the list is folded: the ones with the most profiles, and the open one. */
const SHOWN = 4

export default function Sidebar({
  view,
  setView,
  accounts,
  activeService,
  onService,
  profile,
  disabled = false,
}: {
  accounts: Account[]
  activeService: ServiceId
  onService: (service: ServiceId) => void
  profile: { name: string; avatar: string | null }
  disabled?: boolean
  view: AppView
  setView: (view: AppView) => void
}) {
  const displayName = profile.name.trim() || "Flowpilot"

  const [all, setAll] = useState(false)
  const onPlatform = view === "accounts" || view === "flow"
  const count = (id: ServiceId) => accounts.filter((a) => serviceOf(a) === id).length
  const top = SERVICE_IDS.slice().sort((a, b) => count(b) - count(a)).slice(0, SHOWN)

  return (
    <aside aria-label="Primary sidebar">
      <Brand />
      <div className="side-label"><span>tools</span></div>
      <nav className="utility-nav" aria-label="Tools">
        {TOOLS.map(([id, label, icon, tint]) => (
          <button type="button" key={id} disabled={disabled} className={`nav-card ${view === id ? "active" : ""}`} aria-current={view === id ? "page" : undefined} title={label} aria-label={label} onClick={() => setView(id)}>
            <span className="nav-mark" style={{ background: `var(${tint})` }}><Icon name={icon} size={15} /></span>
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <button type="button" className="side-label" aria-expanded={all} onClick={() => setAll(!all)} title={all ? "Show fewer platforms" : "Show all platforms"}>
        <span className="grow">{all ? "all platforms" : "platforms"}</span>
        <span>{SERVICE_IDS.length}</span>
        <Icon name={all ? "down" : "right"} size={12} />
      </button>
      <nav className="service-list" aria-label="Platforms">
        {SERVICE_IDS.map((id) => {
          const active = onPlatform && activeService === id
          if (!all && !active && !top.includes(id)) return null
          return (
            <button type="button" key={id} className={`nav-card ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} disabled={disabled} title={SERVICES[id].name} aria-label={SERVICES[id].name} onClick={() => onService(id)}>
              <span className="nav-mark"><img className="sidebar-service-logo" src={SERVICES[id].logo} width="17" height="17" alt="" /></span>
              <span>{SERVICES[id].shortName}</span>
              <b className="service-count">{count(id)}</b>
            </button>
          )
        })}
      </nav>
      <footer className="side-bottom" aria-label="System">
        {([["settings", "Settings", "gear"], ["logs", "Log", "log"]] as [AppView, string, IconName][]).map(([id, label, icon]) => (
          <button type="button" key={id} disabled={disabled} className={`side-tool ${view === id ? "active" : ""}`} aria-current={view === id ? "page" : undefined} title={label} aria-label={label} onClick={() => setView(id)}>
            <Icon name={icon} />
          </button>
        ))}
        {profile.avatar ? (
          <img className="owner-avatar" src={profile.avatar} width="30" height="30" alt="" aria-hidden="true" />
        ) : (
          <span className="owner-avatar-initials" aria-hidden="true">
            {initialsFromName(displayName)}
          </span>
        )}
        <span className="owner-label" title={displayName}>
          {displayName}
        </span>
      </footer>
    </aside>
  )
}
