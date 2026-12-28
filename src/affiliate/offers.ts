// Find products → "Shopee product offers": the keyword is typed into the search box of the user's own Shopee Affiliate
// offer list and the cards are read with their commission (Affiauto hunt-aff.js). A sign-in or verification page stops
// the search with a message; it is never answered by Flowpilot.
import type { SessionPool } from "./browser"
import { OFFER_URL, clickNextPage, codeOf, itemOfCard, nameShare, readOfferCards, readOfferDetail, searchShown, typeSearch } from "./knowledge/offers.js"

export type Offer = { id: string; url: string; offer: string; needLink: boolean; name: string; img: string; priceText: string; soldText: string; ratingText: string; com: number | null; rpCom: number | null }
type Cards = { cards?: { id: string; name: string; text: string }[]; hasNext?: boolean; wall?: string } | null
type Run = { pool: SessionPool; log: (line: string) => void; step: (line: string) => void; stopped: () => boolean }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const WALL: Record<string, string> = {
  login: "Shopee Affiliate asks you to sign in. Open the Shopee profile in Flowpilot, sign in at affiliate.shopee.co.id, then search again.",
  verify: "Shopee Affiliate shows a verification. Open the Shopee profile in Flowpilot, finish it, then search again.",
}

export async function findOffers(run: Run, keyword: string, want: number): Promise<Offer[]> {
  const { pool } = run
  const q = keyword.trim()
  const check = () => { if (run.stopped()) throw new Error("Dihentikan") }
  const page = <T,>(code: string) => pool.eval<T>("shopee", code, 40)
  const cards = () => page<Cards>(codeOf(readOfferCards)).catch(() => null)
  /** The list draws its cards after the page loads. */
  const settle = async (ready: (c: NonNullable<Cards>) => boolean, tries: number): Promise<Cards> => {
    let last: Cards = null
    for (let i = 0; i < tries; i++) {
      check()
      last = await cards()
      if (last && (last.wall || ready(last))) return last
      await sleep(700)
    }
    return last
  }
  const open = (c: Cards) => {
    if (!c) throw new Error("The Shopee Affiliate page could not be read.")
    if (c.wall) throw new Error(WALL[c.wall] || "The Shopee product offers page did not open.")
    return c.cards || []
  }
  run.step("Opening Shopee product offers")
  await pool.session("shopee", OFFER_URL)
  await pool.navigate("shopee", OFFER_URL, "document.body && document.body.innerText.length > 100", 45000)
  let read = await settle((c) => !!c.cards?.length, 30)
  const before = open(read)
  if (q) {
    run.step(`Searching "${q}"`)
    const typed = await page<{ ok: boolean; why?: string } | null>(codeOf(typeSearch, q))
    if (!typed?.ok) throw new Error("The search box of Shopee product offers was not found. Leave the keyword empty to read the offers shown first.")
    await sleep(1200)
    const first = before[0]?.id
    let shown = false
    read = await settle((c) => c.cards!.length > 0 && c.cards![0].id !== first, 28)
    const now = open(read)
    const seen = await page<{ box: boolean; share: number } | null>(codeOf(searchShown, q)).catch(() => null)
    shown = (!!seen?.box && now[0]?.id !== first) || Math.max(seen?.share || 0, nameShare(now.map((x) => x.name), q)) >= 0.5
    // never read the old list as this search
    if (!shown) throw new Error(`Shopee product offers did not show results for "${q}". Try another keyword.`)
  }
  const rows = new Map<string, Offer>()
  for (let n = 1; ; n++) {
    const list = open(read)
    for (const c of list) if (!rows.has(String(c.id))) rows.set(String(c.id), itemOfCard(c) as Offer)
    if (rows.size >= want || !read!.hasNext || n >= 5) break
    check()
    run.step(`Reading offers, page ${n + 1}`)
    if (!(await page<boolean>(codeOf(clickNextPage)).catch(() => false))) break
    const first = list[0]?.id
    await sleep(2500)
    read = await settle((c) => !!c.cards?.length && c.cards[0].id !== first, 25)
  }
  // the best commission per sale first
  return Array.from(rows.values()).sort((a, b) => (b.rpCom || 0) - (a.rpCom || 0)).slice(0, want)
}

/** The shop links of picked offers, each read from its own offer page. An offer without one is left out. */
export async function offerLinks(run: Run, picked: Offer[]): Promise<Offer[]> {
  const out: Offer[] = []
  for (let i = 0; i < picked.length; i++) {
    const x = picked[i]
    if (!x.needLink) { out.push(x); continue }
    if (run.stopped()) throw new Error("Dihentikan")
    run.step(`Reading product link ${i + 1} of ${picked.length}`)
    await run.pool.session("shopee", x.offer)
    await run.pool.navigate("shopee", x.offer, "document.body && document.body.innerText.length > 100", 30000).catch(() => undefined)
    let r: { link?: string; wall?: string } | null = null
    for (let k = 0; k < 5 && !r?.link && !r?.wall; k++) { await sleep(1500); r = await run.pool.eval<{ link?: string; wall?: string }>("shopee", codeOf(readOfferDetail), 30).catch(() => null) }
    if (r?.wall) throw new Error(WALL[r.wall] || WALL.verify)
    if (r?.link) out.push({ ...x, url: r.link, needLink: false })
    else run.log(`No shop link on the offer page: ${x.name}`)
    await sleep(1500)
  }
  return out
}
