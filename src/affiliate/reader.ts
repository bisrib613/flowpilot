// Step ① Masukkan: read product pages in a shop profile (docs/rencana-affiliate.md, 3.2 "Baca halaman produk").
// The page reader itself is Affiauto's (knowledge/linkscan.js READ_PRODUCT_PAGE); Flowpilot opens the page in the
// profile's session, reads it until two readings agree, and downloads the photos through Rust.
import { invoke } from "@tauri-apps/api/core"
import type { BrowserService, SessionPool } from "./browser"
import { READ_PRODUCT_PAGE, readingSig } from "./knowledge/linkscan.js"
import { searchPageCode, searchUrl } from "./knowledge/hunter.js"
import { isShort, productOf } from "./knowledge/shopeeaff.js"

export type PageReading = {
  url?: string
  pageUrl?: string
  site?: string
  name?: string
  brand?: string
  price?: string
  description?: string
  specs?: [string, string][]
  variants?: string[]
  images?: string[]
  blocked?: boolean
  [k: string]: unknown
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const FALLBACK_READERS: BrowserService[] = ["shopee", "flow", "gemini", "chatgpt", "claude"]

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return "" }
}

const isShopeeHost = (host: string) => /(^|\.)shopee\.[a-z.]+$/.test(host) || /(^|\.)(shope\.ee|shp\.ee)$/.test(host)
const isTiktokHost = (host: string) => /(^|\.)tiktok\.com$/.test(host)

/** The Flowpilot service whose profile reads a shop page. */
export function readerService(url: string): BrowserService {
  const host = hostOf(url)
  if (isTiktokHost(host)) return "tiktok"
  return "shopee" // Shopee itself and every other shop (Tokopedia, Lazada, Amazon…): the shop profile
}

/**
 * Picks the browser service to read `url`:
 * - Shopee always requires a `shopee` profile.
 * - TikTok (`*.tiktok.com`) uses `tiktok` when available, otherwise falls back to the configured `shop` reader
 *   or any available browser profile so public product pages can be read without forcing a TikTok profile.
 * - Other shops (Tokopedia, Lazada, Amazon, …) honor Pengaturan → Profil Flowpilot → "Toko lain" (`shop`),
 *   then fall back to `shopee` and other available browser profiles.
 */
async function resolveReaderService(pool: SessionPool, url: string): Promise<BrowserService> {
  const host = hostOf(url)
  if (isShopeeHost(host)) return "shopee"

  const candidates: BrowserService[] = []
  const push = (svc: string | undefined) => {
    if (!svc) return
    const cast = svc as BrowserService
    if (!candidates.includes(cast)) candidates.push(cast)
  }

  const shopPref = pool.pref("shop")
  const shopSvc = shopPref && shopPref.includes(":") ? shopPref.split(":", 1)[0] : undefined

  if (isTiktokHost(host)) {
    push("tiktok")
    push(shopSvc)
  } else {
    push(shopSvc)
    push("shopee")
  }
  for (const svc of FALLBACK_READERS) push(svc)

  for (const svc of candidates) {
    const list = await pool.profilesOf(svc)
    if (list.length > 0) return svc
  }
  return isTiktokHost(host) ? "tiktok" : "shopee"
}

async function settle(pool: SessionPool, svc: BrowserService, signal?: AbortSignal): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (signal?.aborted) throw new Error("Dihentikan")
    const ok = await pool.eval<boolean>(svc, `return document.readyState !== 'loading' && !!document.body && document.body.innerText.length > 200;`).catch(() => false)
    if (ok && i >= 2) return
    await sleep(500)
  }
}

/** The product page behind a Shopee short link, read from its redirect header (the link itself is not opened, so no
 * page loads with an affiliate code); a link whose redirect does not name a product is opened as it is. */
async function productUrl(url: string): Promise<string> {
  if (!isShort(url)) return url
  const to = await invoke<string>("affiliate_resolve_link", { url }).catch(() => "")
  if (productOf(to)) return productOf(to)
  // a redirect that carries the product address in its query
  let inner = ""
  try { inner = (decodeURIComponent(to.split("?").slice(1).join("?")).match(/https?:\/\/[^\s"'&]+/) || [""])[0] } catch { /* not encoded text */ }
  return productOf(inner) || url
}

/** Reads the product behind `url` → Affiauto's reading shape ({ name, description, specs, variants, images, … }). */
export async function readProduct(pool: SessionPool, url: string, log: (s: string) => void = () => undefined, signal?: AbortSignal): Promise<PageReading> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Link produk harus diawali https://")
  const svc = await resolveReaderService(pool, url)
  log("membuka halaman produk…")
  const page = await productUrl(url)
  // a new session opens on the page itself; opening it again would load (and count) the link twice
  const had = !!pool.current(svc)
  await pool.session(svc, page)
  if (had) await pool.eval(svc, `location.assign(${JSON.stringify(page)}); return true;`)
  await sleep(1200)
  await settle(pool, svc, signal)
  log("membaca data produk…")
  const readOnce = async () => {
    const data = await pool.eval<PageReading | null>(svc, READ_PRODUCT_PAGE, 50)
    if (!data) throw new Error("Halaman produk tidak bisa dibaca")
    return data
  }
  // a page that switched product without reloading still shows parts of the old one: read until two readings agree
  let last = await readOnce()
  for (let i = 0; i < 3; i++) {
    await sleep(1200)
    const next = await readOnce()
    if (readingSig(next) === readingSig(last)) { last = next; break }
    last = next
  }
  if (last.blocked) {
    throw new Error(`Marketplace meminta login/verifikasi. Buka profil ${svc} di Flowpilot, login atau selesaikan verifikasinya di halaman itu, lalu ambil data lagi.`)
  }
  if (!last.name && !last.description) throw new Error("Data produk tidak ditemukan di halaman ini")
  last.pageUrl = await pool.eval<string>(svc, "return location.href;").catch(() => url)
  last.url = url
  return last
}

/** The product photos as data URLs (largest first on the page), at most `n`. */
export async function fetchPhotos(urls: string[], n = 3): Promise<string[]> {
  const out: string[] = []
  for (const u of urls.slice(0, 12)) {
    if (out.length >= n) break
    try {
      const data = await invoke<string>("affiliate_fetch_image", { url: u })
      // tiny images are icons and badges
      if (data.length > 11000) out.push(data)
    } catch { /* next photo */ }
  }
  return out
}

/** Pemburu Produk: one marketplace search → result cards (Affiauto hunter.js readSearchPage). */
export async function huntProducts(pool: SessionPool, market: string, keyword: string, log: (s: string) => void = () => undefined): Promise<any[]> {
  const url = searchUrl(market, keyword)
  const svc = await resolveReaderService(pool, url)
  log("membuka pencarian…")
  await pool.session(svc, url)
  await pool.eval(svc, `location.assign(${JSON.stringify(url)}); return true;`)
  await sleep(1500)
  await settle(pool, svc)
  const data = await pool.eval<{ items: any[]; wall?: string } | null>(svc, searchPageCode(market, 40), 55)
  if (!data) throw new Error("Halaman pencarian tidak bisa dibaca")
  if (data.wall) throw new Error(`Marketplace ${data.wall === "login" ? "minta login" : "minta verifikasi"} sebelum menampilkan hasil. Buka profil ${svc} di Flowpilot dan selesaikan dulu.`)
  if (!data.items.length) throw new Error("Tidak ada produk yang terbaca di hasil pencarian. Coba kata kunci lain.")
  return data.items
}
