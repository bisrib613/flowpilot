import { invoke } from "@tauri-apps/api/core"
import { useEffect, useRef, useState } from "react"

type McpSettingsData = {
  enabled: boolean
  port: number
  closeToTray: boolean
  requireLocalAuth: boolean
  allowedRoots: string[]
}

type McpStatus = {
  enabled: boolean
  running: boolean
  port: number
  endpoint: string
  error: string | null
}

type TailscaleStatus = {
  installed: boolean
  online: boolean
  dnsName: string | null
  funnelActive: boolean
  publicUrl: string | null
  error: string | null
}

type OAuthCredentials = {
  clientId: string
  clientSecret: string
}

type CopyTarget = "local" | "tailscale" | "token" | "clientId" | "clientSecret" | "snippet"

const DEFAULT_PORT = 48190

const DEFAULT_SETTINGS: McpSettingsData = {
  enabled: false,
  port: DEFAULT_PORT,
  closeToTray: true,
  requireLocalAuth: false,
  allowedRoots: [],
}

function parsePort(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1024 || value > 65535) return null
  return value
}

function normalizeRootForCompare(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").toLowerCase()
}

function buildMcpClientJson(
  port: number,
  tokenValue: string,
  requireLocalAuth: boolean
): string {
  const entry = requireLocalAuth
    ? {
        serverUrl: `http://127.0.0.1:${port}/mcp`,
        headers: {
          Authorization: `Bearer ${tokenValue}`,
        },
        timeoutSeconds: 600,
      }
    : {
        serverUrl: `http://127.0.0.1:${port}/mcp`,
        timeoutSeconds: 600,
      }
  return JSON.stringify(
    {
      mcpServers: {
        flowpilot: entry,
      },
    },
    null,
    2
  )
}

export default function McpSettings() {
  const [loading, setLoading] = useState(true)
  const [savedSettings, setSavedSettings] = useState<McpSettingsData>(DEFAULT_SETTINGS)
  const [portInput, setPortInput] = useState(String(DEFAULT_PORT))
  const [status, setStatus] = useState<McpStatus | null>(null)
  const [tailscale, setTailscale] = useState<TailscaleStatus | null>(null)
  const [oauthCreds, setOauthCreds] = useState<OAuthCredentials | null>(null)
  const [token, setToken] = useState("")
  const [showToken, setShowToken] = useState(false)
  const [autostart, setAutostart] = useState(false)

  const [busyServer, setBusyServer] = useState(false)
  const [busyTailscale, setBusyTailscale] = useState(false)
  const [busyAutostart, setBusyAutostart] = useState(false)
  const [busyTray, setBusyTray] = useState(false)
  const [busyLocalAuth, setBusyLocalAuth] = useState(false)
  const [busyToken, setBusyToken] = useState(false)
  const [busyFolders, setBusyFolders] = useState(false)

  const [serverError, setServerError] = useState("")
  const [serverFeedback, setServerFeedback] = useState("")
  const [authError, setAuthError] = useState("")
  const [authFeedback, setAuthFeedback] = useState("")
  const [systemError, setSystemError] = useState("")
  const [systemFeedback, setSystemFeedback] = useState("")
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget | null>(null)

  const mountedRef = useRef(true)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    mountedRef.current = true
    let active = true

    async function loadInitial() {
      setLoading(true)
      const [settingsRes, statusRes, tokenRes, autostartRes, tailscaleRes, oauthRes] =
        await Promise.allSettled([
          invoke<McpSettingsData>("mcp_get_settings"),
          invoke<McpStatus>("mcp_status"),
          invoke<string>("mcp_get_token"),
          invoke<boolean>("autostart_status"),
          invoke<TailscaleStatus>("tailscale_status"),
          invoke<OAuthCredentials>("mcp_get_oauth_credentials"),
        ])
      if (!active) return

      if (settingsRes.status === "fulfilled") {
        const loaded: McpSettingsData = {
          enabled: Boolean(settingsRes.value.enabled),
          port: settingsRes.value.port || DEFAULT_PORT,
          closeToTray: Boolean(settingsRes.value.closeToTray),
          requireLocalAuth: Boolean(settingsRes.value.requireLocalAuth),
          allowedRoots: Array.isArray(settingsRes.value.allowedRoots)
            ? settingsRes.value.allowedRoots
            : [],
        }
        setSavedSettings(loaded)
        setPortInput(String(loaded.port))
      } else {
        setServerError(`Could not load MCP settings: ${String(settingsRes.reason)}`)
      }

      if (statusRes.status === "fulfilled") setStatus(statusRes.value)
      if (tokenRes.status === "fulfilled") setToken(tokenRes.value)
      else setAuthError(`Could not load bearer token: ${String(tokenRes.reason)}`)
      if (autostartRes.status === "fulfilled") setAutostart(Boolean(autostartRes.value))
      if (tailscaleRes.status === "fulfilled") setTailscale(tailscaleRes.value)
      if (oauthRes.status === "fulfilled") setOauthCreds(oauthRes.value)

      setLoading(false)
    }

    void loadInitial()
    return () => {
      active = false
      mountedRef.current = false
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  async function copyValue(value: string, target: CopyTarget) {
    try {
      await navigator.clipboard.writeText(value)
      if (!mountedRef.current) return
      setCopiedTarget(target)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedTarget(null)
        copyTimerRef.current = null
      }, 1600)
    } catch (error) {
      if (mountedRef.current) setAuthError(`Copy failed: ${String(error)}`)
    }
  }

  async function saveGatewaySettings(nextEnabled: boolean, nextPort: number, feedback?: string) {
    if (loading || busyServer) return
    setServerError("")
    setServerFeedback("")
    const nextSettings: McpSettingsData = {
      ...savedSettings,
      enabled: nextEnabled,
      port: nextPort,
    }
    setBusyServer(true)
    try {
      const nextStatus = await invoke<McpStatus>("mcp_save_settings", { settings: nextSettings })
      const nextTailscale = await invoke<TailscaleStatus>("tailscale_status").catch(() => null)
      if (!mountedRef.current) return
      setSavedSettings(nextSettings)
      setStatus(nextStatus)
      if (nextTailscale) setTailscale(nextTailscale)
      setPortInput(String(nextStatus.port || nextPort))
      if (feedback) setServerFeedback(feedback)
    } catch (error) {
      if (mountedRef.current) setServerError(`Could not save MCP settings: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyServer(false)
    }
  }

  async function applyPort() {
    const parsed = parsePort(portInput)
    if (parsed === null) {
      setServerError("Port must be between 1024 and 65535.")
      return
    }
    await saveGatewaySettings(savedSettings.enabled, parsed, `Port updated to ${parsed}.`)
  }

  async function refreshStatus() {
    if (busyServer) return
    setBusyServer(true)
    setServerError("")
    setServerFeedback("")
    try {
      const [nextStatus, nextTailscale] = await Promise.all([
        invoke<McpStatus>("mcp_status"),
        invoke<TailscaleStatus>("tailscale_status"),
      ])
      if (!mountedRef.current) return
      setStatus(nextStatus)
      setTailscale(nextTailscale)
    } catch (error) {
      if (mountedRef.current) setServerError(`Status refresh failed: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyServer(false)
    }
  }

  async function toggleTailscaleFunnel() {
    if (loading || busyTailscale || !tailscale?.installed || !tailscale?.online) return
    setBusyTailscale(true)
    setServerError("")
    setServerFeedback("")
    try {
      const next = await invoke<TailscaleStatus>("tailscale_set_funnel", {
        enabled: !tailscale.funnelActive,
      })
      const [nextSettings, nextStatus] = await Promise.all([
        invoke<McpSettingsData>("mcp_get_settings").catch(() => null),
        invoke<McpStatus>("mcp_status").catch(() => null),
      ])
      if (!mountedRef.current) return
      setTailscale(next)
      if (nextSettings) setSavedSettings(nextSettings)
      if (nextStatus) setStatus(nextStatus)
    } catch (error) {
      if (mountedRef.current) setServerError(`Tailscale Funnel error: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyTailscale(false)
    }
  }

  async function rotateToken() {
    if (loading || busyToken) return
    setBusyToken(true)
    setAuthError("")
    setAuthFeedback("")
    try {
      const nextToken = await invoke<string>("mcp_rotate_token")
      const nextOauth = await invoke<OAuthCredentials>("mcp_get_oauth_credentials").catch(() => null)
      if (!mountedRef.current) return
      setToken(nextToken)
      if (nextOauth) setOauthCreds(nextOauth)
      setAuthFeedback("Token & OAuth credentials rotated.")
    } catch (error) {
      if (mountedRef.current) setAuthError(`Could not rotate token: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyToken(false)
    }
  }

  async function toggleAutostart(next: boolean) {
    if (loading || busyAutostart) return
    setBusyAutostart(true)
    setSystemError("")
    setSystemFeedback("")
    try {
      const actual = await invoke<boolean>("set_autostart", { enabled: next })
      if (mountedRef.current) setAutostart(Boolean(actual))
    } catch (error) {
      if (mountedRef.current) setSystemError(`Startup update failed: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyAutostart(false)
    }
  }

  async function toggleCloseToTray(next: boolean) {
    if (loading || busyTray) return
    setBusyTray(true)
    setSystemError("")
    setSystemFeedback("")
    const nextSettings: McpSettingsData = { ...savedSettings, closeToTray: next }
    try {
      const nextStatus = await invoke<McpStatus>("mcp_save_settings", { settings: nextSettings })
      if (!mountedRef.current) return
      setSavedSettings(nextSettings)
      setStatus(nextStatus)
    } catch (error) {
      if (mountedRef.current) setSystemError(`Tray update failed: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyTray(false)
    }
  }

  async function toggleRequireLocalAuth(next: boolean) {
    if (loading || busyLocalAuth) return
    setBusyLocalAuth(true)
    setAuthError("")
    setAuthFeedback("")
    const nextSettings: McpSettingsData = { ...savedSettings, requireLocalAuth: next }
    try {
      const nextStatus = await invoke<McpStatus>("mcp_save_settings", { settings: nextSettings })
      if (!mountedRef.current) return
      setSavedSettings(nextSettings)
      setStatus(nextStatus)
      setAuthFeedback(
        next
          ? "Local connections now require Bearer token."
          : "Local connections (127.0.0.1) now work without auth."
      )
    } catch (error) {
      if (mountedRef.current) setAuthError(`Local auth update failed: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyLocalAuth(false)
    }
  }

  async function saveAllowedRoots(nextRoots: string[]) {
    setBusyFolders(true)
    setSystemError("")
    setSystemFeedback("")
    const nextSettings: McpSettingsData = { ...savedSettings, allowedRoots: nextRoots }
    try {
      const nextStatus = await invoke<McpStatus>("mcp_save_settings", { settings: nextSettings })
      if (!mountedRef.current) return
      setSavedSettings(nextSettings)
      setStatus(nextStatus)
    } catch (error) {
      if (mountedRef.current) setSystemError(`Could not update folders: ${String(error)}`)
    } finally {
      if (mountedRef.current) setBusyFolders(false)
    }
  }

  async function addAllowedFolder() {
    if (loading || busyFolders) return
    try {
      const picked = await invoke<string | null>("choose_bulk_output_folder")
      if (!picked || !mountedRef.current) return
      const norm = normalizeRootForCompare(picked)
      if (savedSettings.allowedRoots.some((r) => normalizeRootForCompare(r) === norm)) return
      await saveAllowedRoots([...savedSettings.allowedRoots, picked])
    } catch (error) {
      if (mountedRef.current) setSystemError(`Could not choose folder: ${String(error)}`)
    }
  }

  const displayPort = status?.port || savedSettings.port || DEFAULT_PORT
  const displayEndpoint = status?.endpoint || `http://127.0.0.1:${displayPort}/mcp`
  const parsedPort = parsePort(portInput)
  const portDirty =
    !loading &&
    (parsedPort !== null ? parsedPort !== savedSettings.port : portInput.trim() !== String(savedSettings.port))

  const statusLabel = loading
    ? "Loading..."
    : status?.running
    ? "Running"
    : status?.error
    ? "Error"
    : status?.enabled
    ? "Stopped"
    : "Disabled"
  const statusClass = `settings-status-pill ${status?.running ? "is-on" : status?.error ? "is-error" : ""}`

  const tailscaleDisplayUrl =
    tailscale?.publicUrl ||
    (tailscale?.installed
      ? tailscale.online
        ? "Tailscale DNS unavailable"
        : "Tailscale offline"
      : "Tailscale not installed")

  const maskedToken = token ? (showToken ? token : "••••••••••••••••") : "<BEARER_TOKEN>"
  const displaySnippet = buildMcpClientJson(
    displayPort,
    maskedToken,
    savedSettings.requireLocalAuth
  )
  const copyableSnippet = buildMcpClientJson(
    displayPort,
    token || "<BEARER_TOKEN>",
    savedSettings.requireLocalAuth
  )

  return (
    <>
      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>MCP Gateway</h2>
            <p>Expose Flow, ChatGPT, and Claude tools locally or over Tailscale HTTPS.</p>
          </div>
          <span className={statusClass} role="status">
            {statusLabel}
          </span>
        </div>

        <div className="mcp-endpoint-bar">
          <span className="mcp-endpoint-label">Local</span>
          <code className="mcp-endpoint-url">{displayEndpoint}</code>
          <span className="mcp-endpoint-state">{status?.running ? "Running" : "Stopped"}</span>
          <button
            type="button"
            className="secondary"
            onClick={() => void copyValue(displayEndpoint, "local")}
          >
            {copiedTarget === "local" ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={loading || busyServer}
            onClick={() =>
              void saveGatewaySettings(
                !savedSettings.enabled,
                parsedPort ?? savedSettings.port
              )
            }
          >
            {busyServer ? "..." : savedSettings.enabled ? "Turn Off" : "Turn On"}
          </button>
        </div>

        <div className="mcp-endpoint-bar">
          <span className="mcp-endpoint-label">Tailscale</span>
          <code className="mcp-endpoint-url" title={tailscaleDisplayUrl}>
            {tailscaleDisplayUrl}
          </code>
          <span className="mcp-endpoint-state">{tailscale?.funnelActive ? "Active" : "Off"}</span>
          {tailscale?.publicUrl && (
            <button
              type="button"
              className="secondary"
              onClick={() => void copyValue(tailscale.publicUrl!, "tailscale")}
            >
              {copiedTarget === "tailscale" ? "Copied" : "Copy"}
            </button>
          )}
          {tailscale?.installed && tailscale?.online && (
            <button
              type="button"
              className="secondary"
              disabled={busyTailscale || busyServer}
              onClick={() => void toggleTailscaleFunnel()}
            >
              {busyTailscale ? "..." : tailscale.funnelActive ? "Turn Off" : "Turn On"}
            </button>
          )}
        </div>

        <div className="settings-field-row">
          <label htmlFor="mcp-gateway-port">Port</label>
          <input
            id="mcp-gateway-port"
            className="mcp-port-input"
            type="number"
            min={1024}
            max={65535}
            value={portInput}
            disabled={loading || busyServer}
            onChange={(e) => setPortInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                void applyPort()
              }
            }}
          />
          {portDirty && (
            <button
              type="button"
              className="primary"
              disabled={busyServer}
              onClick={() => void applyPort()}
            >
              Apply
            </button>
          )}
          <button
            type="button"
            className="secondary"
            style={{ marginLeft: "auto" }}
            disabled={loading || busyServer}
            onClick={() => void refreshStatus()}
          >
            Refresh
          </button>
        </div>

        {status?.error && <p className="dialog-error" role="alert">{status.error}</p>}
        {serverError && <p className="dialog-error" role="alert">{serverError}</p>}
        {serverFeedback && <p className="settings-feedback" role="status">{serverFeedback}</p>}
      </section>

      <section className="settings-card">
        <div>
          <h2>Access &amp; Auth</h2>
          <p>
            Local clients (Antigravity, OpenCode, Cursor) connect to 127.0.0.1 without auth by default.
            Remote Tailscale Funnel connections always require this Bearer Token or OAuth.
          </p>
        </div>

        <div className="mcp-toggle-list">
          <label className="mcp-checkbox-row" htmlFor="mcp-require-local-auth-toggle">
            <input
              id="mcp-require-local-auth-toggle"
              type="checkbox"
              checked={savedSettings.requireLocalAuth}
              disabled={loading || busyLocalAuth}
              onChange={(e) => void toggleRequireLocalAuth(e.target.checked)}
            />
            <span>Require Bearer token on localhost (127.0.0.1)</span>
          </label>
        </div>

        <div className="settings-field-stack">
          <label htmlFor="mcp-bearer-token">Remote / optional Bearer token</label>
          <div className="mcp-command-row">
            <input
              id="mcp-bearer-token"
              className="mcp-mono-input"
              type={showToken ? "text" : "password"}
              readOnly
              spellCheck={false}
              value={token}
              placeholder={loading ? "Loading..." : "No token"}
            />
            <button
              type="button"
              className="secondary"
              disabled={loading || !token}
              onClick={() => setShowToken((p) => !p)}
            >
              {showToken ? "Hide" : "Show"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading || !token}
              onClick={() => void copyValue(token, "token")}
            >
              {copiedTarget === "token" ? "Copied" : "Copy"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading || busyToken}
              onClick={() => void rotateToken()}
            >
              {busyToken ? "..." : "Rotate"}
            </button>
          </div>
        </div>

        {oauthCreds && (
          <details className="mcp-details">
            <summary>Google Gemini OAuth credentials (Client ID &amp; Secret)</summary>
            <div className="settings-field-stack" style={{ marginTop: 10 }}>
              <label htmlFor="mcp-oauth-client-id">OAuth Client ID</label>
              <div className="mcp-command-row">
                <input
                  id="mcp-oauth-client-id"
                  className="mcp-mono-input"
                  type="text"
                  readOnly
                  value={oauthCreds.clientId}
                />
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void copyValue(oauthCreds.clientId, "clientId")}
                >
                  {copiedTarget === "clientId" ? "Copied" : "Copy ID"}
                </button>
              </div>
              <label htmlFor="mcp-oauth-client-secret">OAuth Client Secret</label>
              <div className="mcp-command-row">
                <input
                  id="mcp-oauth-client-secret"
                  className="mcp-mono-input"
                  type={showToken ? "text" : "password"}
                  readOnly
                  value={oauthCreds.clientSecret}
                />
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void copyValue(oauthCreds.clientSecret, "clientSecret")}
                >
                  {copiedTarget === "clientSecret" ? "Copied" : "Copy Secret"}
                </button>
              </div>
            </div>
          </details>
        )}

        <details className="mcp-details">
          <summary>Local MCP client JSON config</summary>
          <div className="settings-field-stack" style={{ marginTop: 10 }}>
            <div className="mcp-snippet-head">
              <label htmlFor="mcp-client-json-preview">Client configuration JSON (Antigravity, Cursor, Claude Desktop)</label>
              <button
                type="button"
                className="secondary"
                onClick={() => void copyValue(copyableSnippet, "snippet")}
              >
                {copiedTarget === "snippet" ? "Copied" : "Copy JSON"}
              </button>
            </div>
            <textarea id="mcp-client-json-preview" className="mcp-code-preview" readOnly rows={9} value={displaySnippet} />
          </div>
        </details>

        {authError && <p className="dialog-error" role="alert">{authError}</p>}
        {authFeedback && <p className="settings-feedback" role="status">{authFeedback}</p>}
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h2>Background &amp; Sandbox</h2>
            <p>Keep Flowpilot ready in the System Tray and restrict MCP file access to approved folders.</p>
          </div>
          <button
            type="button"
            className="secondary"
            disabled={loading || busyFolders}
            onClick={() => void addAllowedFolder()}
          >
            {busyFolders ? "..." : "Add folder"}
          </button>
        </div>

        <div className="mcp-toggle-list">
          <label className="mcp-checkbox-row" htmlFor="mcp-autostart-toggle">
            <input
              id="mcp-autostart-toggle"
              type="checkbox"
              checked={autostart}
              disabled={loading || busyAutostart}
              onChange={(e) => void toggleAutostart(e.target.checked)}
            />
            <span>Start in background on Windows login</span>
          </label>
          <label className="mcp-checkbox-row" htmlFor="mcp-close-to-tray-toggle">
            <input
              id="mcp-close-to-tray-toggle"
              type="checkbox"
              checked={savedSettings.closeToTray}
              disabled={loading || busyTray}
              onChange={(e) => void toggleCloseToTray(e.target.checked)}
            />
            <span>Close window to System Tray while MCP is active</span>
          </label>
        </div>

        {savedSettings.allowedRoots.length === 0 ? (
          <p className="mcp-empty-state">No allowed folders yet. Add a folder to enable MCP file tools.</p>
        ) : (
          <ul className="mcp-folder-list">
            {savedSettings.allowedRoots.map((root) => (
              <li key={root} className="mcp-folder-row">
                <code className="mcp-folder-path" title={root}>{root}</code>
                <button
                  type="button"
                  className="secondary"
                  disabled={busyFolders}
                  onClick={() => void saveAllowedRoots(savedSettings.allowedRoots.filter((r) => r !== root))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        {systemError && <p className="dialog-error" role="alert">{systemError}</p>}
        {systemFeedback && <p className="settings-feedback" role="status">{systemFeedback}</p>}
      </section>
    </>
  )
}
