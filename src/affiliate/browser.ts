// Browser sessions of the Affiliate menu on Flowpilot profiles (docs/rencana-affiliate.md, 4 and session cycle):
// one session per service, opened when first needed and reused; closed when the batch ends, on Stop, on an
// unrecoverable error, or when a limit / login wall moves the service to its next profile.
import { invoke } from "@tauri-apps/api/core"

export type BrowserService = "flow" | "claude" | "chatgpt" | "gemini" | "aistudio" | "shopee" | "tiktok" | "youtube" | "pinterest" | "facebook" | "threads"
export type ProfileRow = { id: string; name: string; service: string }

export function tool<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  return invoke<T>("affiliate_browser", { tool: name, args })
}

const BRAINS: BrowserService[] = ["claude", "chatgpt", "gemini", "aistudio"]
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Session = { id: string; service: BrowserService; profileId: string; profileName: string }

/** Which profile each service prefers (Pengaturan → Profil Flowpilot); "" = the first one. */
export type ProfilePrefs = Partial<Record<string, string>>

export class SessionPool {
  private sessions = new Map<BrowserService, Session>()
  /** profiles that are used up, and until when (Infinity: until Flowpilot restarts) */
  private skipped = new Map<BrowserService, Map<string, number>>()
  /** profiles held by another automation task right now (not used up: tried again after a wait) */
  private busy = new Map<BrowserService, Set<string>>()
  private profiles = new Map<BrowserService, Promise<ProfileRow[]>>()

  constructor(private prefs: () => ProfilePrefs, private excluded: () => string[] = () => []) {}

  private skippedNow(service: BrowserService): Map<string, number> {
    const skip = this.skipped.get(service) || new Map<string, number>()
    skip.forEach((until, id) => { if (until <= Date.now()) skip.delete(id) })
    this.skipped.set(service, skip)
    return skip
  }

  async profilesOf(service: BrowserService): Promise<ProfileRow[]> {
    if (!this.profiles.has(service)) {
      this.profiles.set(service, tool<{ profiles?: ProfileRow[] }>("service_list_profiles", { service }).then((r) => r.profiles || []).catch(() => []))
    }
    const list = await this.profiles.get(service)!
    // Flow follows Flow Generation's exclude list
    return service === "flow" ? list.filter((p) => !this.excluded().includes(p.id)) : list
  }

  /** The profile to use now: the chosen one first, then the others; ones that hit a limit are skipped. */
  async nextProfile(service: BrowserService): Promise<ProfileRow> {
    const list = await this.profilesOf(service)
    const skip = this.skippedNow(service)
    const busy = this.busy.get(service) || new Set<string>()
    const open = list.filter((p) => !skip.has(p.id) && !busy.has(p.id))
    if (!list.length) throw new Error(`No ${service} profile in Flowpilot yet.`)
    if (!open.length) throw new Error(`Every ${service} profile was tried (limit, no credits, or sign in needed).`)
    const want = this.prefs()[service]
    return open.find((p) => p.id === want) || open[0]
  }

  /** A text brain moves on from a profile another task holds. A shop or posting account is never swapped for another. */
  private async open(service: BrowserService, url?: string): Promise<{ profile: ProfileRow; r: { session_id: string } }> {
    for (;;) {
      const profile = await this.nextProfile(service)
      try {
        const r = await tool<{ session_id: string }>("browser_open", { service, profile_id: profile.id, ...(url ? { url } : {}) })
        this.clearBusy(service)
        return { profile, r }
      } catch (e) {
        if (!BRAINS.includes(service) || !/already (has an automation task|busy with another automation task)/i.test(String((e as Error).message || e))) throw e
        if (await this.markBusy(service, profile.id)) continue
        this.clearBusy(service)
        // not "Every … profile": that means used up, and would be tried again at once
        throw new Error(`All ${service} accounts are in use by other tasks`)
      }
    }
  }

  /** The service's session, opened on the next usable profile when there is none. */
  async session(service: BrowserService, url?: string): Promise<Session> {
    const have = this.sessions.get(service)
    if (have) return have
    const { profile, r } = await this.open(service, url)
    const s = { id: r.session_id, service, profileId: profile.id, profileName: profile.name }
    this.sessions.set(service, s)
    return s
  }

  current(service: BrowserService): Session | undefined {
    return this.sessions.get(service)
  }

  /** Preferred profile setting for a key (e.g. "shop" stored as "service:profileId"). */
  pref(key: string): string | undefined {
    return this.prefs()[key]
  }

  /** The current profile hit a limit / needs login: close it and mark it (until its limit resets); returns whether another profile is left. */
  async rotate(service: BrowserService, until = Infinity): Promise<boolean> {
    const s = this.sessions.get(service)
    if (s) {
      this.skippedNow(service).set(s.profileId, until)
      await this.close(service)
    }
    const list = await this.profilesOf(service)
    const skip = this.skippedNow(service)
    return list.some((p) => !skip.has(p.id))
  }

  /** Marks a profile as used up for this run (Flow credits gone); returns whether another profile is left. */
  async skip(service: BrowserService, profileId: string): Promise<boolean> {
    const skip = this.skippedNow(service)
    skip.set(profileId, Infinity)
    const list = await this.profilesOf(service)
    return list.some((p) => !skip.has(p.id))
  }

  /** Marks a profile as busy with another task; returns whether a free, not used-up profile is left. */
  async markBusy(service: BrowserService, profileId: string): Promise<boolean> {
    const busy = this.busy.get(service) || new Set<string>()
    busy.add(profileId)
    this.busy.set(service, busy)
    const skip = this.skippedNow(service)
    return (await this.profilesOf(service)).some((p) => !skip.has(p.id) && !busy.has(p.id))
  }

  /** Busy profiles may be tried again (after a wait). */
  clearBusy(service: BrowserService): void { this.busy.delete(service) }

  async close(service: BrowserService): Promise<void> {
    const s = this.sessions.get(service)
    this.sessions.delete(service)
    if (s) await tool("browser_close", { session_id: s.id }).catch(() => undefined)
  }

  async closeAll(): Promise<void> {
    await Promise.all(Array.from(this.sessions.keys()).map((svc) => this.close(svc)))
  }

  /** Runs page code in the service's session; a session that expired is reopened once. */
  async eval<T = any>(service: BrowserService, expression: string, timeoutSecs = 30): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const s = await this.session(service)
      try {
        const r = await tool<{ result: T }>("browser_eval", { session_id: s.id, expression, timeout_secs: Math.min(60, Math.max(1, timeoutSecs)) })
        return r.result
      } catch (e) {
        if (attempt === 0 && /not found or expired/i.test(String(e))) { this.sessions.delete(service); continue }
        throw e
      }
    }
  }

  async waitReady(service: BrowserService, ready: string, timeoutMs = 30000): Promise<void> {
    const end = Date.now() + timeoutMs
    while (Date.now() < end) {
      const ok = await this.eval<boolean>(service, `return document.readyState !== "loading" && !!(${ready});`).catch(() => false)
      if (ok) return
      await sleep(500)
    }
    throw new Error(`The ${service} page is not ready`)
  }

  async navigate(service: BrowserService, url: string, ready: string, timeoutMs = 30000): Promise<void> {
    await this.eval(service, `location.assign(${JSON.stringify(url)}); return true;`)
    await sleep(600)
    await this.waitReady(service, ready, timeoutMs)
  }

  async upload(service: BrowserService, selector: string, base64: string, filename: string): Promise<void> {
    const s = await this.session(service)
    await tool("browser_upload", { session_id: s.id, selector, base64, filename })
  }

  async uploadMany(service: BrowserService, selector: string, files: Array<{ base64: string; filename: string }>): Promise<void> {
    if (!files.length) return
    const s = await this.session(service)
    if (files.length === 1) {
      await tool("browser_upload", { session_id: s.id, selector, base64: files[0].base64, filename: files[0].filename })
      return
    }
    await tool("browser_upload", { session_id: s.id, selector, files })
  }

  async click(service: BrowserService, x: number, y: number): Promise<void> {
    const s = await this.session(service)
    await tool("browser_click", { session_id: s.id, x, y })
  }
}
