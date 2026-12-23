// Affiliate knowledge: prompts, rules, checks and captions adopted from Affiauto v07.1 (docs/rencana-affiliate.md, 3.1).
// The modules keep Affiauto's logic and text (tests/affiliate-parity.cjs compares them case by case); Flowpilot code
// reaches them through this file. Their only links to the outside are brain.js (the text brain) and store.js (Post Aff
// state), which the engine wires up.
export * as links from "./txt.js"
export * as facts from "./facts.js"
export * as angles from "./angles.js"
export * as stage from "./stage.js"
export * as context from "./context.js"
export * as script from "./script.js"
export * as checks from "./checks.js"
export * as compliance from "./compliance.js"
export * as flowPrompts from "./flowprompts.js"
export * as visual from "./visual.js"
export * as caption from "./caption.js"
export * as sales from "./sales.js"
export * as postAff from "./postaff.js"
export * as influencer from "./influencer.js"
export * as voices from "./voices.js"
export * as speech from "./speech.js"
export * as amazon from "./amazon.js"
export * as malay from "./bahasa-my.js"
export { setBrain } from "./brain.js"
export { setStorage } from "./store.js"

/** One request to the text brain, as the knowledge modules make it. */
export type BrainRequest = {
  system?: string
  user: string | object
  images?: string[]
  maxTokens?: number
  /** how long a web brain may take to answer (default 4 minutes) */
  timeoutMs?: number
  signal?: AbortSignal
  log?: (line: string) => void
  onProgress?: (event: unknown) => void
}
export type BrainAnswer = { data: unknown; model?: string; provider?: string; usage?: unknown }
