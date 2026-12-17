import { getVersion } from "@tauri-apps/api/app"
import { useEffect, useRef, useState } from "react"
import packageJson from "../../../package.json"

function initialsFromName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase()
  }
  const single = words[0] || "FP"
  return single.slice(0, 2).toUpperCase()
}

export default function SettingsSheet({
  profile,
  onAvatarChange,
  onNameChange,
  accountCount,
  clearingAllCaches,
  onClearAllCaches,
}: {
  profile: { name: string; avatar: string | null }
  onAvatarChange: (avatar: string) => void
  onNameChange: (name: string) => void
  accountCount: number
  clearingAllCaches: boolean
  onClearAllCaches: () => void
}) {
  const [version, setVersion] = useState(packageJson.version)
  const [avatarError, setAvatarError] = useState("")
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => {})
  }, [])

  return (
    <>
      <section className="settings-card">
        <div className="settings-row-card" style={{ display: "grid" }}>
          <input
            ref={fileInputRef}
            id="profile-avatar-input"
            className="sr-only"
            type="file"
            accept="image/*"
            aria-label="Choose profile photo"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (!file) return
              setAvatarError("")
              const reader = new FileReader()
              reader.onload = () => {
                if (typeof reader.result === "string") onAvatarChange(reader.result)
              }
              reader.onerror = () => {
                setAvatarError("Could not read the selected image file. Choose another PNG, JPEG, or WebP image.")
              }
              reader.readAsDataURL(file)
            }}
          />
          <button
            type="button"
            className="profile-avatar-button"
            aria-label="Change profile photo"
            title="Change profile photo"
            onClick={() => fileInputRef.current?.click()}
          >
            {profile.avatar ? (
              <img src={profile.avatar} width="52" height="52" alt={profile.name || "Flowpilot profile"} />
            ) : (
              <span className="profile-avatar-initials">{initialsFromName(profile.name)}</span>
            )}
            <span className="profile-avatar-edit" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 20h9" strokeLinecap="round" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" strokeLinejoin="round" />
              </svg>
            </span>
          </button>
          <div>
            <h2>Flowpilot profile</h2>
            <p>Local desktop profile shown in your workspace sidebar. All profile metadata remains on this device.</p>
          </div>
        </div>
        <div className="settings-field-stack">
          <label htmlFor="flowpilot-profile-name">Display name</label>
          <input
            id="flowpilot-profile-name"
            type="text"
            maxLength={60}
            value={profile.name}
            placeholder="Flowpilot"
            onChange={(event) => onNameChange(event.target.value)}
          />
        </div>
        {avatarError && (
          <p className="dialog-error" role="alert">
            {avatarError}
          </p>
        )}
      </section>

      <section className="settings-card settings-row-card">
        <div className="setting-icon" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M21 12a9 9 0 1 1-3-6.7" strokeLinecap="round" />
            <path d="M21 3v6h-6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <h2>Clear all account caches</h2>
          <p>
            Removes WebView2 disk cache only. Cookies, login sessions, local storage, and profiles stay intact.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          disabled={clearingAllCaches || accountCount === 0}
          onClick={onClearAllCaches}
        >
          {clearingAllCaches ? "Clearing..." : "Clear all caches"}
        </button>
      </section>

      <section className="settings-card">
        <h2>About Flowpilot {version}</h2>
        <p>Multi-service desktop workspace, account manager, Motion Control, and Bulk Video automation.</p>
      </section>
    </>
  )
}
