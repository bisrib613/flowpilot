// When a scheduled post goes out: between two hours of the day, spread by a gap, by a number a day, or by both.
// Pure functions (tests/affiliate-model.cjs); who sends and what is already taken comes from engine/send.ts.

const MIN = 60000

/** The rule of one destination. `gap` or `perDay` may be empty, never both. */
export type SlotRule = {
  /** "14:00" */
  from: string
  /** "20:00", the last moment a post may go out */
  until: string
  gap: number | null
  perDay: number | null
  /** the clock steps the page accepts, in minutes (TikTok 5, YouTube 15, Pinterest 30) */
  step?: number
  /** exact hours ("08:00", "19:30") instead of a gap or an even spread */
  times?: string[]
}

const minutesOf = (clock: string): number => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(clock || "").trim())
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : NaN
}
/** "08.00, 12:00 19:30" → ["08:00", "12:00", "19:30"], sorted, each once. */
export const parseTimes = (text: string): string[] => Array.from(new Set((String(text || "").match(/\d{1,2}[:.]\d{2}/g) || []).map((x) => x.replace(".", ":").padStart(5, "0")).filter((x) => !Number.isNaN(minutesOf(x))))).sort()
const positive = (n: number | null | undefined): number => (Number(n) > 0 ? Number(n) : 0)

/** What is wrong with a rule, in words the user can act on ("" when nothing is). */
export function ruleProblem(rule: SlotRule): string {
  if (rule.times) return rule.times.length ? "" : "Enter at least one hour, for example 08:00."
  const a = minutesOf(rule.from), b = minutesOf(rule.until)
  if (Number.isNaN(a) || Number.isNaN(b)) return "Fill in From and Until."
  if (b <= a) return "Until must be later than From (a schedule cannot pass midnight)."
  if (!positive(rule.gap) && !positive(rule.perDay)) return "Fill in Gap or Max per day, at least one of them."
  return ""
}

/** Minutes between two posts: the gap, or the hours shared evenly over the posts of a day (the last one at the end). */
export function spacingOf(rule: SlotRule): number {
  if (rule.times) return 0
  if (positive(rule.gap)) return positive(rule.gap)
  const n = Math.floor(positive(rule.perDay))
  return n > 1 ? (minutesOf(rule.until) - minutesOf(rule.from)) / (n - 1) : 0
}

/** The post times of a day, as minutes after midnight. 14:00–20:00 with 6 a day: 14:00, 15:12, 16:24, 17:36, 18:48, 20:00. */
export function clockSlots(rule: SlotRule): number[] {
  if (ruleProblem(rule)) return []
  if (rule.times) {
    const step = Math.max(1, rule.step || 1)
    const all = rule.times.map((t) => Math.min(1440 - step, Math.round(minutesOf(t) / step) * step))
    return Array.from(new Set(all)).slice(0, positive(rule.perDay) ? Math.floor(positive(rule.perDay)) : undefined)
  }
  const a = minutesOf(rule.from), b = minutesOf(rule.until), every = spacingOf(rule), step = Math.max(1, rule.step || 1)
  const most = positive(rule.perDay) ? Math.floor(positive(rule.perDay)) : Infinity
  const out: number[] = []
  for (let i = 0; i < most && i < 1440; i++) {
    const t = a + i * every
    if (t > b + 1e-6) break
    // on the page's own clock steps, never outside the hours
    let r = Math.round(t / step) * step
    if (r < a) r += step
    if (r > b) r -= step
    if (r >= a && !out.includes(r)) out.push(r)
    if (!every) break
  }
  return out
}

export const clockText = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`

const midnight = (t: number, plus = 0): Date => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + plus); return d }
const at = (day: Date, minutes: number): number => { const d = new Date(day); d.setMinutes(minutes); return d.getTime() }

/**
 * The next free time, or null when there is none before `latest`.
 * taken: every time this destination already has a post (out today, or scheduled), whoever made it: a post out today
 * counts for the day's number, and no new one comes closer to another than the gap.
 */
export function nextSlot(rule: SlotRule, taken: number[], earliest: number, latest: number): number | null {
  const slots = clockSlots(rule)
  if (!slots.length) return null
  const most = positive(rule.perDay) || Infinity
  // with a gap: the whole gap; with only a number a day: half the spacing, so another post in between is not hit
  const apart = rule.times ? 1 : positive(rule.gap) ? positive(rule.gap) : Math.max(1, spacingOf(rule) / 2)
  for (let k = 0; k < 400; k++) {
    const day = midnight(earliest, k)
    if (day.getTime() > latest) return null
    const next = midnight(earliest, k + 1).getTime()
    if (taken.filter((t) => t >= day.getTime() && t < next).length >= most) continue
    for (const s of slots) {
      const t = at(day, s)
      if (t < earliest) continue
      if (t > latest) return null
      if (!taken.some((x) => Math.abs(x - t) < apart * MIN - 30000)) return t
    }
  }
  return null
}

/** "2026-12-26" → that midnight; empty or past → now. */
export function dayStart(day: string, now: number): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "")
  return m ? Math.max(now, new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime()) : now
}

/** Times of one page from two sources (Flowpilot's own records, Facebook): the same post seen twice counts once. */
export function mergeTimes(first: number[], second: number[]): number[] {
  return [...first, ...second.filter((t) => !first.some((x) => Math.abs(x - t) < 3 * MIN))]
}

/** The Page a video goes to: the one with the earliest free time, then the one with fewest posts that day. */
export function pickPage<T>(pages: { page: T; at: number | null; taken: number[] }[]): { page: T; at: number } | null {
  let best: { page: T; at: number; load: number } | null = null
  for (const p of pages) {
    if (p.at === null) continue
    const day = midnight(p.at).getTime(), end = midnight(p.at, 1).getTime()
    const load = p.taken.filter((t) => t >= day && t < end).length
    if (!best || p.at < best.at || (p.at === best.at && load < best.load)) best = { page: p.page, at: p.at, load }
  }
  return best ? { page: best.page, at: best.at } : null
}
