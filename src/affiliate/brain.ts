// Flowpilot's text brain for the Affiliate knowledge modules (knowledge/brain.js → setBrain(askJSON)).
// Order: the brain chosen in Pengaturan (Claude web by default), then : when "pakai otak lain" is on : the other
// web brains and every API brain with a saved key. A web brain moves to the next profile of its service on a limit
// or login wall before the next brain is tried (docs/rencana-affiliate.md, 4).
import { invoke } from "@tauri-apps/api/core"
import type { SessionPool } from "./browser"
import { extractJson } from "./json"
import { LimitError } from "./limits"
import type { BrainAnswer, BrainRequest } from "./knowledge"
import type { AffiliateSettings, KeyKind, TextProvider } from "./settings"
import { PROVIDER_KEY, TEXT_PROVIDERS } from "./settings"
import { PROFILE_OUT, WEB_BRAINS, askWeb, webBrainService, type WebBrain } from "./webBrains"

const isWeb = (k: string): k is WebBrain => (WEB_BRAINS as string[]).includes(k)
export const providerName = (k: string) => (TEXT_PROVIDERS.find(([v]) => v === k) || [k, k])[1]

/** Brains to try, in order. */
export function providerOrder(s: Pick<AffiliateSettings, "textProvider" | "brainFallback">, keys: Partial<Record<KeyKind, boolean>>): TextProvider[] {
  const first = s.textProvider
  if (!s.brainFallback) return [first]
  const web: TextProvider[] = ["claudeweb", "aistudio", "geminiweb", "chatgptweb"]
  const api = (Object.keys(PROVIDER_KEY) as TextProvider[]).filter((k) => keys[PROVIDER_KEY[k]!])
  return [first, ...web.filter((k) => k !== first), ...api.filter((k) => k !== first)]
}

/** Errors where another brain can still help; a cancel is not one of them. */
const SWITCHABLE = /json|kuota|quota|limit|login|jaringan|network|terputus|timeout|terlalu lama|tidak memberi jawaban|belum diisi|failed to fetch|5\d\d|semua profil|belum ada profil|tidak siap|tidak bisa|tidak ditemukan|refusal|kosong|sign in|too long|no answer|not set|every .* profile|no .* profile|not ready|cannot|could not|not found|empty|in use by/i
const BAD_JSON = /not valid json|unexpected token|json/i

export type BrainDeps = {
  settings: () => AffiliateSettings
  keys: () => Partial<Record<KeyKind, boolean>>
  pool: SessionPool
  log?: (line: string) => void
}

function modelFor(kind: TextProvider, s: AffiliateSettings): string {
  switch (kind) {
    case "gemini": return s.geminiModel
    case "openai": return s.openaiModel
    case "deepseek": return s.deepseekModel
    case "sumopod": return s.sumopodModel
    case "helbi": return s.helbiModel
    case "groq": return s.textModel
    default: return ""
  }
}

async function askOnce(deps: BrainDeps, kind: TextProvider, req: BrainRequest & { requireImages?: boolean }): Promise<string> {
  const s = deps.settings()
  const user = typeof req.user === "string" ? req.user : JSON.stringify(req.user)
  const images = s.readPhotos || req.requireImages ? (req.images || []).slice(0, 4) : []
  if (isWeb(kind)) {
    const svc = webBrainService(kind)
    // same service, next profile on a limit or login wall
    for (;;) {
      try {
        const r = await askWeb(deps.pool, kind, { system: req.system, user, images, temp: kind === "chatgptweb" ? s.gptTemp : kind === "geminiweb" ? s.gemTemp : true, signal: req.signal, log: req.log, timeoutMs: req.timeoutMs })
        return r.text
      } catch (e) {
        const msg = String((e as Error).message || e)
        const rotateOk = kind !== "geminiweb" || s.gemSwitch
        if (rotateOk && PROFILE_OUT.test(msg) && (await deps.pool.rotate(svc, e instanceof LimitError ? e.until : undefined))) {
          deps.log?.(`${msg} → next profile`)
          continue
        }
        throw e
      }
    }
  }
  return invoke<string>("affiliate_api_ask", {
    ask: { kind, model: modelFor(kind, s), system: req.system || "", user, images, maxTokens: req.maxTokens || null },
  })
}

/** askJSON(settings, request) → { data, model, provider } : what the knowledge modules call. */
export function createBrain(deps: BrainDeps) {
  return async function askJSON(_settings: unknown, req: BrainRequest): Promise<BrainAnswer> {
    const s = deps.settings()
    const order = providerOrder(s, deps.keys())
    const log = req.log || deps.log
    let last: Error | null = null
    for (const kind of order) {
      try {
        if (kind !== order[0] && last) log?.(`Brain ${providerName(order[0])} failed (${last.message}) → using ${providerName(kind)}`)
        // a bad JSON answer is asked again once on the same brain
        for (let again = 0; ; again++) {
          const text = await askOnce(deps, kind, req)
          try {
            return { data: extractJson(text), model: providerName(kind), provider: kind }
          } catch (e) {
            if (again >= 1) throw new Error(`${providerName(kind)}: the answer is not valid JSON`)
            req = { ...req, user: (typeof req.user === "string" ? req.user : JSON.stringify(req.user)) + "\n\nIMPORTANT: answer with ONE valid JSON object only : no prose." }
            log?.(`${providerName(kind)}: ${String((e as Error).message)} → asked again`)
          }
        }
      } catch (e) {
        if (/dibatalkan/i.test(String((e as Error).message)) || req.signal?.aborted) throw e
        last = e as Error
        if (!SWITCHABLE.test(last.message) && !BAD_JSON.test(last.message)) throw last
      }
    }
    throw last || new Error("No text brain is available")
  }
}
