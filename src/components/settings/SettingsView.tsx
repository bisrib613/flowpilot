import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import FFmpegStatus from "../FFmpegStatus"
import { Icon } from "../ui"
import DownloadSettings from "./DownloadSettings"
import GoogleReLoginSettings from "./GoogleReLoginSettings"
import InfoPage from "./InfoPage"
import McpSettings from "./McpSettings"
import NameGeneratorSettings from "./NameGeneratorSettings"
import SettingsSheet from "./SettingsSheet"
import UpdatesPage from "./UpdatesPage"

const SETTINGS_TABS = [
  { id: "general", label: "General", icon: "gear", tint: "--pink" },
  { id: "dependencies", label: "Dependencies", icon: "layers", tint: "--teal" },
  { id: "mcp", label: "MCP Gateway", icon: "link", tint: "--yellow" },
  { id: "updates", label: "Updates", icon: "sync", tint: "--lavender" },
  { id: "help", label: "Help & info", icon: "book", tint: "--sky" },
] as const

export default function SettingsView({
  settingsTab,
  setSettingsTab,
  profile,
  onAvatarChange,
  onNameChange,
  accountCount,
  clearingAllCaches,
  onClearAllCaches,
  onCheckFlowProfiles,
}: {
  settingsTab: string
  setSettingsTab: (tab: string) => void
  profile: { name: string; avatar: string | null }
  onAvatarChange: (avatar: string) => void
  onNameChange: (name: string) => void
  accountCount: number
  clearingAllCaches: boolean
  onClearAllCaches: () => void
  onCheckFlowProfiles: () => void
}) {
  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const currentIndex = SETTINGS_TABS.findIndex((tab) => tab.id === settingsTab)
    if (currentIndex < 0) return
    let nextIndex = -1
    if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (currentIndex + 1) % SETTINGS_TABS.length
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length
    else if (event.key === "Home") nextIndex = 0
    else if (event.key === "End") nextIndex = SETTINGS_TABS.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const nextTab = SETTINGS_TABS[nextIndex]
    setSettingsTab(nextTab.id)
    document.getElementById(`settings-tab-${nextTab.id}`)?.focus()
  }

  return (
    <div className="settings-layout">
      <div className="settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={handleTabKeyDown}>
        {SETTINGS_TABS.map((tab) => (
          <button
            key={tab.id}
            id={`settings-tab-${tab.id}`}
            type="button"
            role="tab"
            tabIndex={settingsTab === tab.id ? 0 : -1}
            aria-selected={settingsTab === tab.id}
            aria-controls={`settings-panel-${tab.id}`}
            className={settingsTab === tab.id ? "active" : ""}
            onClick={() => setSettingsTab(tab.id)}
          >
            <span className="nav-mark" style={{ background: `var(${tab.tint})` }}><Icon name={tab.icon} size={14} /></span>
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`settings-panel-${settingsTab}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${settingsTab}`}
        className="settings-stack settings-container"
      >
        {settingsTab === "general" ? (
          <>
            <SettingsSheet part="profile"
              profile={profile}
              onAvatarChange={onAvatarChange}
              onNameChange={onNameChange}
              accountCount={accountCount}
              clearingAllCaches={clearingAllCaches}
              onClearAllCaches={onClearAllCaches}
            />
            <DownloadSettings />
            <GoogleReLoginSettings onEnabled={onCheckFlowProfiles} />
            <NameGeneratorSettings />
            <SettingsSheet part="cache"
              profile={profile}
              onAvatarChange={onAvatarChange}
              onNameChange={onNameChange}
              accountCount={accountCount}
              clearingAllCaches={clearingAllCaches}
              onClearAllCaches={onClearAllCaches}
            />
          </>
        ) : settingsTab === "dependencies" ? (
          <section className="settings-card">
            <h2>Dependencies</h2>
            <FFmpegStatus always />
          </section>
        ) : settingsTab === "mcp" ? (
          <McpSettings />
        ) : settingsTab === "updates" ? (
          <UpdatesPage />
        ) : (
          <InfoPage />
        )}
      </div>
    </div>
  )
}
