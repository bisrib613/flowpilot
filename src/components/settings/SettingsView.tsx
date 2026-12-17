import type { KeyboardEvent as ReactKeyboardEvent } from "react"
import FFmpegStatus from "../FFmpegStatus"
import DownloadSettings from "./DownloadSettings"
import GoogleReLoginSettings from "./GoogleReLoginSettings"
import InfoPage from "./InfoPage"
import McpSettings from "./McpSettings"
import NameGeneratorSettings from "./NameGeneratorSettings"
import SettingsSheet from "./SettingsSheet"
import UpdatesPage from "./UpdatesPage"

const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "dependencies", label: "Dependencies" },
  { id: "mcp", label: "MCP Gateway" },
  { id: "updates", label: "Updates" },
  { id: "help", label: "Help & info" },
] as const

export default function SettingsView({
  settingsTab,
  setSettingsTab,
  preloadSides,
  setPreloadSides,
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
  preloadSides: number
  setPreloadSides: (sides: number) => void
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
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % SETTINGS_TABS.length
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length
    else if (event.key === "Home") nextIndex = 0
    else if (event.key === "End") nextIndex = SETTINGS_TABS.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const nextTab = SETTINGS_TABS[nextIndex]
    setSettingsTab(nextTab.id)
    document.getElementById(`settings-tab-${nextTab.id}`)?.focus()
  }

  return (
    <div className="settings-container">
      <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={handleTabKeyDown}>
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
            {tab.label}
          </button>
        ))}
      </div>
      <div
        id={`settings-panel-${settingsTab}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${settingsTab}`}
        className="settings-stack"
      >
        {settingsTab === "general" ? (
          <>
            <DownloadSettings />
            <GoogleReLoginSettings onEnabled={onCheckFlowProfiles} />
            <NameGeneratorSettings />
            <section className="settings-card">
              <div>
                <h2>Account preload</h2>
                <p>
                  Keep nearby profiles ready on each side of the current profile per service. Higher values use more memory.
                </p>
              </div>
              <div className="settings-field-row">
                <label htmlFor="preload-sides">Accounts per side</label>
                <select
                  id="preload-sides"
                  value={preloadSides}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    setPreloadSides(value)
                    localStorage.setItem("flowpilot-preload-sides", String(value))
                  }}
                >
                  {[0, 1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>
                      {value === 0 ? "Off" : value}
                    </option>
                  ))}
                </select>
              </div>
              <p>
                Preloads {2 * preloadSides} nearby profiles on each profile open. Opened profiles stay ready until 16 are open in total, then the least recently used close. Shortcut tabs stay unaffected.
              </p>
            </section>
            <SettingsSheet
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
            <p>Required external runtime tools managed locally by Flowpilot.</p>
            <FFmpegStatus />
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
