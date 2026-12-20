// One runtime for the whole Affiliate menu: the browser session pool, the settings the engine reads, and the text
// brain registered for the knowledge modules. Pages ask for it with getRuntime(); it lives while Flowpilot runs.
import { loadExcludedBulkProfiles } from "../services/bulk-job"
import { createBrain } from "./brain"
import { SessionPool } from "./browser"
import { setBrain } from "./knowledge"
import { DEFAULT_SETTINGS, loadKeyStatus, loadSettings, type AffiliateSettings, type KeyKind } from "./settings"

export type Runtime = {
  pool: SessionPool
  settings: () => AffiliateSettings
  keys: () => Partial<Record<KeyKind, boolean>>
  refresh: () => Promise<void>
  log: (line: string) => void
  onLog: (fn: (line: string) => void) => () => void
}

let runtime: Runtime | null = null

export function getRuntime(): Runtime {
  if (runtime) return runtime
  let settings: AffiliateSettings = DEFAULT_SETTINGS
  let keys: Partial<Record<KeyKind, boolean>> = {}
  let excluded: string[] = []
  const listeners = new Set<(line: string) => void>()
  const log = (line: string) => { listeners.forEach((fn) => fn(line)) }
  const pool = new SessionPool(() => settings.profiles, () => excluded)
  const refresh = async () => {
    const [s, k, e] = await Promise.all([loadSettings(), loadKeyStatus().catch(() => ({})), loadExcludedBulkProfiles().catch(() => [])])
    settings = s
    keys = k
    excluded = e
  }
  runtime = {
    pool,
    settings: () => settings,
    keys: () => keys,
    refresh,
    log,
    onLog: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
  }
  setBrain(createBrain({ settings: () => settings, keys: () => keys, pool, log }))
  void refresh().catch(() => undefined)
  return runtime
}
