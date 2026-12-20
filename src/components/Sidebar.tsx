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
      <img className="brand-image" src="/foursquare.png" width="24" height="24" alt="Flowpilot logo" />
      <span>Flowpilot</span>
    </div>
  )
}

function NavIcon({ name }: { name: "motion" | "bulk" | "affiliate" | "favorites" | "prompts" | "settings" | "logs" }) {
  if (name === "affiliate") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1l7.9 7.9a1.4 1.4 0 0 1 0 2l-6.1 6.1a1.4 1.4 0 0 1-2 0Z" strokeLinejoin="round" />
        <circle cx="8.5" cy="8.5" r="1.6" />
      </svg>
    )
  }
  if (name === "motion") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="3" />
        <path d="m10 9 5 3-5 3Z" strokeLinejoin="round" />
      </svg>
    )
  }
  if (name === "bulk") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <rect x="4" y="4" width="13" height="10" rx="2" />
        <path d="M8 18h10a2 2 0 0 0 2-2V8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (name === "favorites") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="m12 3.2 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17.1 6.6 20l1-6.1-4.4-4.3 6.1-.9L12 3.2Z" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (name === "prompts") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <rect x="5" y="3" width="14" height="18" rx="2" />
        <path d="M8.5 8h7M8.5 12h7M8.5 16h4.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (name === "settings") {
    return (
      <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M9.4 3h5.2l.8 2.7 2.6 1.1 2.5-1.1 2.5 4.3-1.9 2 .1 2 1.9 2-2.5 4.3-2.5-1.1-2.6 1.1-.8 2.7H9.4l-.8-2.7-2.6-1.1-2.5 1.1L1 16l1.9-2-.1-2L1 10l2.5-4.3L6 6.8l2.6-1.1L9.4 3Z" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="12" cy="13" r="3.2" />
      </svg>
    )
  }
  return (
    <svg className="sidebar-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="m7 9 3 3-3 3" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M13 15h4" strokeLinecap="round" />
    </svg>
  )
}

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

  return (
    <aside aria-label="Primary sidebar">
      <Brand />
      <div className="side-label">Workspace</div>
      <nav className="service-list" aria-label="Platforms">
        {SERVICE_IDS.map((id) => (
          <button
            type="button"
            key={id}
            className={(view === "accounts" || view === "flow") && activeService === id ? "active" : ""}
            aria-current={(view === "accounts" || view === "flow") && activeService === id ? "page" : undefined}
            disabled={disabled}
            title={SERVICES[id].name}
            aria-label={SERVICES[id].name}
            onClick={() => onService(id)}
          >
            <img className="sidebar-service-logo" src={SERVICES[id].logo} width="20" height="20" alt="" />
            <span>{SERVICES[id].shortName}</span>
            <b className="service-count">{accounts.filter((a) => serviceOf(a) === id).length}</b>
          </button>
        ))}
      </nav>
      <nav className="utility-nav" aria-label="Tools">
        <button
          type="button"
          disabled={disabled}
          className={view === "motion" ? "active" : ""}
          aria-current={view === "motion" ? "page" : undefined}
          title="Motion Control"
          aria-label="Motion Control"
          onClick={() => setView("motion")}
        >
          <NavIcon name="motion" />
          <span>Motion Control</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          className={view === "bulk" ? "active" : ""}
          aria-current={view === "bulk" ? "page" : undefined}
          title="Flow Generation"
          aria-label="Flow Generation"
          onClick={() => setView("bulk")}
        >
          <NavIcon name="bulk" />
          <span>Flow Generation</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          className={view === "affiliate" ? "active" : ""}
          aria-current={view === "affiliate" ? "page" : undefined}
          title="Affiliate"
          aria-label="Affiliate"
          onClick={() => setView("affiliate")}
        >
          <NavIcon name="affiliate" />
          <span>Affiliate</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          className={view === "favorites" ? "active" : ""}
          aria-current={view === "favorites" ? "page" : undefined}
          title="Favorites"
          aria-label="Favorites"
          onClick={() => setView("favorites")}
        >
          <NavIcon name="favorites" />
          <span>Favorites</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          className={view === "prompts" ? "active" : ""}
          aria-current={view === "prompts" ? "page" : undefined}
          title="Prompt Library"
          aria-label="Prompt Library"
          onClick={() => setView("prompts")}
        >
          <NavIcon name="prompts" />
          <span>Prompt Library</span>
        </button>
      </nav>
      <div className="sidebar-spacer" />
      <nav className="utility-nav" aria-label="System">
        <button
          type="button"
          disabled={disabled}
          className={view === "settings" ? "active" : ""}
          aria-current={view === "settings" ? "page" : undefined}
          title="Settings"
          aria-label="Settings"
          onClick={() => setView("settings")}
        >
          <NavIcon name="settings" />
          <span>Settings</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          className={view === "logs" ? "active" : ""}
          aria-current={view === "logs" ? "page" : undefined}
          title="Log"
          aria-label="Log"
          onClick={() => setView("logs")}
        >
          <NavIcon name="logs" />
          <span>Log</span>
        </button>
      </nav>
      <footer className="side-bottom" aria-label="Local desktop profile">
        {profile.avatar ? (
          <img className="owner-avatar" src={profile.avatar} width="32" height="32" alt="" aria-hidden="true" />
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
