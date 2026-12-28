// Affiliate → Pengaturan: config that rarely changes per project (docs/rencana-affiliate.md, 2.6).
// Names, choices and defaults are adopted from Affiauto's settings so the knowledge modules read them as they are;
// the brain defaults to Claude web (Flowpilot decision K9). Saved to affiliate/settings.json, only after a change.
import { invoke } from "@tauri-apps/api/core"

export type Choice<T extends string | number = string> = readonly [T, string]

export const TEXT_PROVIDERS = [
  ["claudeweb", "Claude web"],
  ["chatgptweb", "ChatGPT web"],
  ["geminiweb", "Gemini web"],
  ["aistudio", "AI Studio"],
  ["claude", "Claude API"],
  ["gemini", "Gemini API"],
  ["groq", "Groq"],
  ["openai", "OpenAI"],
  ["deepseek", "DeepSeek"],
  ["sumopod", "SumoPod"],
  ["helbi", "Helbi"],
] as const satisfies readonly Choice[]
export type TextProvider = (typeof TEXT_PROVIDERS)[number][0]
/** Brains that need an API key, and which key. */
export const PROVIDER_KEY: Partial<Record<TextProvider, KeyKind>> = {
  claude: "claude", gemini: "gemini", groq: "groq", openai: "openai", deepseek: "deepseek", sumopod: "sumopod", helbi: "helbi",
}

export const KEY_KINDS = ["claude", "gemini", "groq", "openai", "deepseek", "sumopod", "helbi", "nexabot", "threads"] as const
export type KeyKind = (typeof KEY_KINDS)[number]
export const KEY_LABELS: Record<KeyKind, string> = {
  claude: "Claude API", gemini: "Gemini API", groq: "Groq", openai: "OpenAI", deepseek: "DeepSeek",
  sumopod: "SumoPod", helbi: "Helbi", nexabot: "Nexabot", threads: "Threads (token)",
}

export const GEM_MODES = [["thinking", "Thinking"], ["pro", "Pro"], ["off", "As set in Gemini"]] as const satisfies readonly Choice[]
export const FLOW_VIDEO_MODELS = [["Omni 1.2 Flash", "Omni 1.2 Flash"], ["Veo 3.1 - Lite", "Veo 3.1 - Lite"]] as const satisfies readonly Choice[]
export const FLOW_PACES = [["off", "None"], ["normal", "Normal (30 sec)"], ["pelan", "Slow (90 sec)"]] as const satisfies readonly Choice[]
export const GEN_ENGINES = [["flow", "Google Flow"], ["nexabot", "Nexabot API"]] as const satisfies readonly Choice[]
export const VIDEO_QUALITIES = [["360", "360p"], ["720", "720p"], ["1080", "1080p"], ["4k", "4K"]] as const satisfies readonly Choice[]
export const PROMPT_FORMATS = [["json", "JSON"], ["text", "Text"]] as const satisfies readonly Choice[]
/** Clip length per part of a Storyboard sequence. 15 s needs Flow Pro or the Nexabot API. */
export const CLIP_SECONDS = [[6, "6 sec"], [8, "8 sec"], [10, "10 sec"], [15, "15 sec"]] as const satisfies readonly Choice<number>[]
export const FLOW_PER_HOUR = [[0, "No limit"], [20, "20/hour"], [30, "30/hour"], [50, "50/hour"]] as const satisfies readonly Choice<number>[]
export const NEXABOT_RES = [["720", "720p"], ["1080", "1080p"]] as const satisfies readonly Choice[]
export const NEXABOT_SPEECH = [["naskah", "Exactly the script"], ["bebas", "Free (own words)"]] as const satisfies readonly Choice[]
export const NEXABOT_DIRECT = [[true, "Straight from the product photo"], [false, "Storyboard first"]] as const
export const VO_SOURCES = [["flow", "From the Flow video"], ["aistudio", "AI Studio voice"]] as const satisfies readonly Choice[]
export const AUDIO_MODES = [["mix", "VO + clip sound 15%"], ["vo", "VO only"], ["veo", "Clip sound only"]] as const satisfies readonly Choice[]
export const FITS = [["cut", "Trim"], ["tempo", "Tempo ±10%"], ["freeze", "Hold the last frame"]] as const satisfies readonly Choice[]
export const VOICE_GENDERS = [["auto", "Match the product"], ["female", "Female"], ["male", "Male"]] as const satisfies readonly Choice[]
export const SCREEN_TEXT_SCOPES = [["hook", "Hook only"], ["all", "Every scene"]] as const satisfies readonly Choice[]
export const HOOK_STYLES = [["label", "Bold label"], ["putih", "White box"], ["gelap", "Dark box"], ["garis", "Outlined"], ["stabilo", "Highlighter"]] as const satisfies readonly Choice[]
export const TALK_STYLES = [["garis", "White outline"], ["kotak", "Black box"], ["putih", "White box"], ["kuning", "Yellow text"], ["tebal", "Big and bold"]] as const satisfies readonly Choice[]
export const SAFE_ZONES = [["tiktok", "TikTok"], ["reels", "Reels"], ["shorts", "Shorts"], ["shopee", "Shopee Video"]] as const satisfies readonly Choice[]
export const WM_POSITIONS = [["tl", "Top left"], ["tc", "Top center"], ["tr", "Top right"], ["ml", "Middle left"], ["mc", "Center"], ["mr", "Middle right"], ["bl", "Bottom left"], ["bc", "Bottom center"], ["br", "Bottom right"]] as const satisfies readonly Choice[]
export const WM_BACKGROUNDS = [["none", "None"], ["dark", "Dark"], ["light", "Light"]] as const satisfies readonly Choice[]
export const MARKETS = [["ID", "Indonesia"], ["MY", "Malaysia"], ["PH", "Philippines"], ["US", "United States"], ["UK", "United Kingdom"], ["EU", "European Union"], ["GLOBAL", "Global"]] as const satisfies readonly Choice[]
/** Markets whose ads law asks for #ad / "affiliate link" (Affiauto caption.js). */
export const DISCLOSURE_MARKETS = new Set(["US", "UK", "EU", "GLOBAL"])
export const CTA_STYLES = [["rotate", "Rotate"], ["link", "Straight to the link"], ["tanya", "Question"], ["simpan", "Save for later"], ["lembut", "Soft selling"], ["komen", "Invite comments"], ["cek", "Check it fits first"]] as const satisfies readonly Choice[]
export const SALES_TALKS = [["auto", "Auto"], ["hemat", "Savings + price"], ["halus", "Soft"]] as const satisfies readonly Choice[]
export const AMAZON_LANGUAGES = [["English", "English"], ["Indonesia", "Indonesian"], ["Malaysia", "Malay"]] as const satisfies readonly Choice[]

/** Which Flowpilot profile each site uses (plan 4). "shop" = other marketplaces: "service:profileId". */
export const PROFILE_SERVICES = [
  ["claude", "Claude web"],
  ["chatgpt", "ChatGPT web"],
  ["gemini", "Gemini web"],
  ["aistudio", "AI Studio (brain and voice)"],
  ["shopee", "Shopee & Shopee Affiliate"],
  ["tiktok", "TikTok Studio"],
  ["youtube", "YouTube Studio"],
  ["pinterest", "Pinterest"],
  ["facebook", "Facebook web"],
  ["threads", "Threads"],
] as const
export type ProfileService = (typeof PROFILE_SERVICES)[number][0]
/** Services whose profiles can read other shops' pages. */
export const SHOP_READER_SERVICES = ["shopee", "tiktok", "chatgpt", "claude", "gemini", "flow"] as const

export type AffiliateSettings = {
  // Otak
  textProvider: TextProvider
  brainFallback: boolean
  lineMemory: boolean
  gptTemp: boolean
  gemTemp: boolean
  gemSwitch: boolean
  gemMode: string
  geminiModel: string
  openaiModel: string
  deepseekModel: string
  helbiModel: string
  sumopodModel: string
  textModel: string
  visionModel: string
  readPhotos: boolean
  // Generator
  genEngine: string
  flowVideoModel: string
  flowVideoQuality: string
  promptFormat: string
  budgetOn: boolean
  budget: number
  visualCheck: boolean
  maxRetries: number
  flowPerHour: number
  /** the longest clip this Flow account makes (15 on Pro); lowered by itself when Flow's slider ends earlier */
  flowAccountMax: number
  /** Affiauto FLOW_GAP: pause between two Flow generates */
  flowPace: string
  confirmGenerate: boolean
  nexabotRes: string
  nexabotSpeech: string
  nexabotDirect: boolean
  nexabotParallel: number
  nexabotWm: boolean
  // Suara
  voSource: string
  audioMode: string
  fit: string
  voiceGender: string
  voice: string
  voiceStyle: string
  /** AI Studio Style preset: "" (Tanpa) | Whisper | Friendly | Narration | Promote | Podcast */
  voicePreset: string
  expressions: boolean
  expressionTags: string
  // Render
  screenText: boolean
  screenTextScope: string
  hookStyle: string
  talkStyle: string
  subtitles: boolean
  endCard: boolean
  realPhotoReveal: boolean
  square: boolean
  safeZone: string
  wmOn: boolean
  wmText: string
  /** the watermark logo as a small PNG data URL ("" = none) */
  wmLogo: string
  wmPos: string
  wmSize: number
  wmOpacity: number
  wmBg: string
  // Caption & pasar
  market: string
  disclosure: boolean
  captionAffiliate: boolean
  extraHashtags: boolean
  emoji: boolean
  ctaStyle: string
  salesTalk: string
  affAuto: boolean
  amazonTag: string
  amazonLanguage: string
  // Profil Flowpilot
  profiles: Partial<Record<ProfileService | "shop" | "flow", string>>
  // Penyimpanan
  folder: string
  finalOnly: boolean
}

export const DEFAULT_SETTINGS: AffiliateSettings = {
  textProvider: "claudeweb",
  brainFallback: true,
  lineMemory: true,
  gptTemp: true,
  gemTemp: true,
  gemSwitch: true,
  gemMode: "thinking",
  geminiModel: "gemini-3.8-flash",
  openaiModel: "gpt-5-mini",
  deepseekModel: "deepseek-chat",
  helbiModel: "deepseek-v4.1-flash",
  sumopodModel: "gpt-6-luna",
  textModel: "openai/gpt-oss-120b",
  visionModel: "qwen/qwen3.8-27b",
  readPhotos: true,
  genEngine: "flow",
  flowVideoModel: "Omni 1.2 Flash",
  flowVideoQuality: "360",
  promptFormat: "json",
  budgetOn: true,
  budget: 60,
  visualCheck: true,
  maxRetries: 2,
  flowPerHour: 30,
  flowAccountMax: 15,
  flowPace: "normal",
  confirmGenerate: true,
  nexabotRes: "720",
  nexabotSpeech: "naskah",
  nexabotDirect: true,
  nexabotParallel: 1,
  nexabotWm: true,
  voSource: "flow",
  audioMode: "mix",
  fit: "cut",
  voiceGender: "auto",
  voice: "",
  voiceStyle: "",
  voicePreset: "",
  expressions: false,
  expressionTags: "breath, chuckle, cheer",
  screenText: true,
  screenTextScope: "hook",
  hookStyle: "label",
  talkStyle: "garis",
  subtitles: false,
  endCard: true,
  realPhotoReveal: true,
  square: false,
  safeZone: "tiktok",
  wmOn: false,
  wmText: "",
  wmLogo: "",
  wmPos: "tr",
  wmSize: 18,
  wmOpacity: 70,
  wmBg: "none",
  market: "ID",
  disclosure: false,
  captionAffiliate: true,
  extraHashtags: false,
  emoji: false,
  ctaStyle: "rotate",
  salesTalk: "auto",
  affAuto: true,
  amazonTag: "",
  amazonLanguage: "English",
  profiles: {},
  folder: "",
  finalOnly: false,
}

const inChoices = <T extends string | number | boolean>(value: unknown, list: readonly (readonly [T, string])[], fallback: T): T =>
  list.some(([v]) => v === value) ? (value as T) : fallback
const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(value))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}
const text = (value: unknown, fallback: string, max = 200) => (typeof value === "string" ? value.slice(0, max) : fallback)
const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback)

/** Saved data → complete, valid settings (unknown or broken fields fall back to the default). */
export function normalizeSettings(raw: unknown): AffiliateSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_SETTINGS
  const out = { ...d } as Record<string, unknown>
  for (const [key, def] of Object.entries(d)) {
    if (key === "profiles") continue
    const v = r[key]
    if (typeof def === "boolean") out[key] = bool(v, def)
    else if (typeof def === "string") out[key] = text(v, def)
  }
  const profiles: AffiliateSettings["profiles"] = {}
  if (r.profiles && typeof r.profiles === "object") {
    for (const [k, v] of Object.entries(r.profiles as Record<string, unknown>)) {
      if (typeof v === "string" && v.length <= 200 && (k === "shop" || k === "flow" || PROFILE_SERVICES.some(([s]) => s === k))) {
        profiles[k as ProfileService | "shop"] = v
      }
    }
  }
  return {
    ...(out as AffiliateSettings),
    textProvider: inChoices(r.textProvider, TEXT_PROVIDERS, d.textProvider),
    gemMode: inChoices(r.gemMode, GEM_MODES, d.gemMode),
    genEngine: inChoices(r.genEngine, GEN_ENGINES, d.genEngine),
    flowVideoQuality: inChoices(r.flowVideoQuality, VIDEO_QUALITIES, d.flowVideoQuality),
    promptFormat: inChoices(r.promptFormat, PROMPT_FORMATS, d.promptFormat),
    budget: clampInt(r.budget, 1, 100000, d.budget),
    maxRetries: clampInt(r.maxRetries, 0, 5, d.maxRetries),
    flowPerHour: inChoices(Number(r.flowPerHour), FLOW_PER_HOUR, d.flowPerHour),
    flowAccountMax: clampInt(r.flowAccountMax, 5, 15, d.flowAccountMax),
    flowPace: inChoices(r.flowPace, FLOW_PACES, d.flowPace),
    nexabotRes: inChoices(r.nexabotRes, NEXABOT_RES, d.nexabotRes),
    nexabotSpeech: inChoices(r.nexabotSpeech, NEXABOT_SPEECH, d.nexabotSpeech),
    nexabotParallel: clampInt(r.nexabotParallel, 1, 4, d.nexabotParallel),
    voSource: inChoices(r.voSource, VO_SOURCES, d.voSource),
    audioMode: inChoices(r.audioMode, AUDIO_MODES, d.audioMode),
    fit: inChoices(r.fit, FITS, d.fit),
    voiceGender: inChoices(r.voiceGender, VOICE_GENDERS, d.voiceGender),
    screenTextScope: inChoices(r.screenTextScope, SCREEN_TEXT_SCOPES, d.screenTextScope),
    hookStyle: inChoices(r.hookStyle, HOOK_STYLES, d.hookStyle),
    talkStyle: inChoices(r.talkStyle, TALK_STYLES, d.talkStyle),
    safeZone: inChoices(r.safeZone, SAFE_ZONES, d.safeZone),
    wmPos: inChoices(r.wmPos, WM_POSITIONS, d.wmPos),
    wmSize: clampInt(r.wmSize, 8, 60, d.wmSize),
    wmOpacity: clampInt(r.wmOpacity, 10, 100, d.wmOpacity),
    wmBg: inChoices(r.wmBg, WM_BACKGROUNDS, d.wmBg),
    market: inChoices(r.market, MARKETS, d.market),
    ctaStyle: inChoices(r.ctaStyle, CTA_STYLES, d.ctaStyle),
    salesTalk: inChoices(r.salesTalk, SALES_TALKS, d.salesTalk),
    amazonLanguage: inChoices(r.amazonLanguage, AMAZON_LANGUAGES, d.amazonLanguage),
    flowVideoModel: text(r.flowVideoModel, d.flowVideoModel, 80) || d.flowVideoModel,
    folder: text(r.folder, d.folder, 1000),
    wmLogo: /^data:image\/png;base64,/.test(String(r.wmLogo || "")) ? text(r.wmLogo, "", 400000) : "",
    profiles,
  }
}

export async function loadSettings(): Promise<AffiliateSettings> {
  return normalizeSettings(await invoke<unknown>("affiliate_settings_load"))
}

export async function saveSettings(settings: AffiliateSettings): Promise<void> {
  await invoke("affiliate_settings_save", { settings: normalizeSettings(settings) })
}

export async function loadKeyStatus(): Promise<Record<KeyKind, boolean>> {
  return invoke<Record<KeyKind, boolean>>("affiliate_keys_status")
}

export async function saveKey(kind: KeyKind, key: string): Promise<void> {
  await invoke("affiliate_key_save", { kind, key })
}

export async function deleteKey(kind: KeyKind): Promise<void> {
  await invoke("affiliate_key_delete", { kind })
}
