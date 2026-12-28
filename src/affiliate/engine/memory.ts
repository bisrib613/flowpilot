// What earlier videos used, so the next one differs (Affiauto store.js usedLines, usedMoves, nextTurn). Kept in
// localStorage: a few hundred short strings.
const KEY = "flowpilot.affiliate."
const read = <T,>(key: string, fallback: T): T => { try { return (JSON.parse(localStorage.getItem(KEY + key) || "null") as T) ?? fallback } catch { return fallback } }
const list = (key: string): string[] => { const v = read<unknown>(key, []); return Array.isArray(v) ? (v as string[]) : [] }
function add(key: string, items: string[], keep: number): void {
  const fresh = Array.from(new Set(items.filter(Boolean)))
  if (fresh.length) localStorage.setItem(KEY + key, JSON.stringify(list(key).filter((x) => !fresh.includes(x)).concat(fresh).slice(-keep)))
}

/** Lines of recent videos, never said again. */
export const usedLines = () => list("usedLines")
export const rememberLines = (lines: string[]) => add("usedLines", (lines || []).map((x) => String(x || "").replace(/\s+/g, " ").trim()).filter((x) => x.split(" ").length >= 3), 400)

/** Mirror Selfie moves of recent videos. */
export const usedMoves = () => list("usedMoves")
export const rememberMoves = (moves: string[]) => add("usedMoves", moves || [], 60)

/** A counter per kind of choice (step plan, story, GRWM step); a new one starts at a random place. */
export function nextTurn(key: string): number {
  const turns = read<Record<string, number>>("turns", {})
  const n = Number.isFinite(turns[key]) ? turns[key] : Math.floor(Math.random() * 97)
  localStorage.setItem(KEY + "turns", JSON.stringify({ ...turns, [key]: n + 1 }))
  return n
}
