// Adopted from Affiauto v07.1 hunter.js (Pemburu Produk): search URLs, the search page reader (runs inside the
// marketplace page through browser_eval) and the ranking. Opening the page is Flowpilot's (src/affiliate/reader.ts).
import { productKey } from './txt.js';

export const MARKETS = {
  shopee: { label: 'Shopee', host: /(^|\.)shopee\.co\.id$/, url: (q) => 'https://shopee.co.id/search?keyword=' + encodeURIComponent(q), param: 'keyword' },
  // Shopee Malaysia: the same page, cards show "RM12.90" and "1.2k sold"
  shopeemy: { label: 'Shopee MY', host: /(^|\.)shopee\.com\.my$/, url: (q) => 'https://shopee.com.my/search?keyword=' + encodeURIComponent(q), param: 'keyword' },
  tokopedia: { label: 'Tokopedia', host: /(^|\.)tokopedia\.com$/, url: (q) => 'https://www.tokopedia.com/search?st=product&q=' + encodeURIComponent(q), param: 'q' },
  // Amazon US: cards show "$12.99", "4.5 out of 5 stars" and "1K+ bought in past month" (the sold count it gives)
  amazon: { label: 'Amazon', host: /(^|\.)amazon\.com$/, url: (q) => 'https://www.amazon.com/s?k=' + encodeURIComponent(q), param: 'k', path: /^\/s\/?$/ }
  // TikTok Shop: its search page needs a logged-in TikTok session and renders no readable cards for a visitor, so it
  // is not offered until a real search page has been checked.
};

export const COUNTS = [5, 10, 20];

export function searchUrl(market, keyword) {
  const m = MARKETS[market];
  if (!m) throw new Error('Marketplace belum didukung: ' + market);
  const q = String(keyword || '').trim().replace(/\s+/g, ' ');
  if (!q) throw new Error('Isi kata kunci dulu, misalnya "rak sepatu"');
  return m.url(q);
}

/** Is this tab the search page for the same marketplace and keyword (the user may have opened it to pass a wall)? */
export function sameSearch(tabUrl, market, keyword) {
  try {
    const u = new URL(tabUrl), m = MARKETS[market];
    if (!m || !m.host.test(u.hostname) || !(m.path || /\/search\b/).test(u.pathname)) return false;
    const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return norm(u.searchParams.get(m.param)) === norm(keyword);
  } catch (e) { return false; }
}

// ---------- numbers as the cards show them ----------
const MULT = { rb: 1e3, ribu: 1e3, k: 1e3, jt: 1e6, juta: 1e6 };

/** "Rp89.000" → 89000, "Rp1,2jt" → 1200000, "Rp10.000 - Rp20.000" → 10000 (the lowest), "$1,299.99" → 1299.99, '' → 0 */
export function parsePrice(text) {
  const t = String(text || '');
  // dollars, pounds, euros: "," groups thousands and "." starts the cents
  // Amazon shows "IDR 422,896.51" to a visitor from Indonesia: the same comma/dot order as dollars
  if ((/[$£€₹]|US\$|USD|GBP|EUR|\bRM\s?\d/i.test(t) && !/\bRp/i.test(t)) || /\d,\d{3}(?:,\d{3})*\.\d{1,2}(?!\d)/.test(t)) { const d = t.match(/(\d[\d,]*(?:\.\d{1,2})?)/); return d ? Number(d[1].replace(/,/g, '')) || 0 : 0; }
  const m = String(text || '').match(/(\d[\d.,]*)\s*(rb|ribu|jt|juta|k)?\b/i);
  if (!m) return 0;
  if (m[2]) return Math.round(parseFloat(m[1].replace(/\./g, '').replace(',', '.')) * MULT[m[2].toLowerCase()]) || 0;
  return Number(m[1].replace(/,\d{1,2}$/, '').replace(/[.,]/g, '')) || 0;
}

/** "10RB+" → 10000, "1,2rb" → 1200, "2jt" → 2000000, "1.234" → 1234, "250" → 250 */
export function parseCount(text) {
  const m = String(text || '').match(/(\d[\d.,]*)\s*(rb|ribu|jt|juta|k)?/i);
  if (!m) return 0;
  if (m[2]) return Math.round(parseFloat(m[1].replace(',', '.')) * MULT[m[2].toLowerCase()]) || 0;
  return Number(m[1].replace(/[.,]/g, '')) || 0;
}

/** "4,9" / "4.9" → 4.9; anything outside 0–5 → 0 */
export function parseRating(text) {
  const n = parseFloat(String(text || '').replace(',', '.'));
  return n > 0 && n <= 5 ? n : 0;
}

export const rupiah = (n) => 'Rp' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/** A price as its card wrote it: "$12.99" for a dollar card, else rupiah. */
export const moneyOf = (n, priceText) => { const c = (String(priceText || '').match(/US\$|[$£€₹]|\bRM(?=\s?\d)/) || [])[0]; return c ? c + Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : rupiah(n); };

// ---------- ranking ----------
/**
 * Score out of 100, every part shown to the user:
 *   terjual  up to 50: 12.5 × log10(sold + 1), so 10 → 13, 100 → 25, 1 rb → 38, 10 rb → 50
 *   rating   25 for ≥ 4.8, 18 for ≥ 4.5, 10 for ≥ 4.0, 0 below, 8 when the card shows no rating
 *   harga    25 within 0.5–1.5× the median price of this search, 12 within 0.25–2.5×, else 0
 * Products in `made` (store.history(): productKey → date) are dropped and counted; the same product twice keeps the first.
 * → { list: [{ ...item, key, sold, price, rating, score, parts: [{ label, pts }], why }], made: [item], median }
 */
export function rankProducts(items, made) {
  const hist = made || {};
  const seen = new Set(), list = [], dropped = [];
  for (const raw of items || []) {
    if (!raw || !/^https?:\/\//.test(raw.url || '')) continue;
    const key = productKey(raw.url);
    if (seen.has(key)) continue;
    seen.add(key);
    const it = Object.assign({}, raw, { key, price: parsePrice(raw.priceText), sold: parseCount(raw.soldText), rating: parseRating(raw.ratingText) });
    if (hist[key]) { dropped.push(it); continue; }
    list.push(it);
  }
  const prices = list.map((x) => x.price).filter((p) => p > 0).sort((a, b) => a - b);
  const median = prices.length ? (prices.length % 2 ? prices[(prices.length - 1) / 2] : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2) : 0;
  for (const it of list) {
    const parts = [];
    const soldPts = it.sold ? Math.min(50, Math.round(12.5 * Math.log10(it.sold + 1))) : 0;
    parts.push({ label: it.sold ? (it.soldText || it.sold) + ' terjual' : 'jumlah terjual tidak tampil', pts: soldPts });
    const r = it.rating;
    const ratingPts = !r ? 8 : r >= 4.8 ? 25 : r >= 4.5 ? 18 : r >= 4 ? 10 : 0;
    parts.push({ label: r ? 'rating ' + String(r).replace('.', ',') : 'rating tidak tampil', pts: ratingPts });
    let pricePts = 0, priceLabel = 'harga tidak terbaca';
    if (it.price && median) {
      const k = it.price / median;
      pricePts = k >= 0.5 && k <= 1.5 ? 25 : k >= 0.25 && k <= 2.5 ? 12 : 0;
      priceLabel = moneyOf(it.price, it.priceText) + (pricePts === 25 ? ', dekat harga tengah ' : k < 1 ? ', jauh di bawah harga tengah ' : ', jauh di atas harga tengah ') + moneyOf(median, it.priceText);
    }
    parts.push({ label: priceLabel, pts: pricePts });
    it.parts = parts;
    it.score = soldPts + ratingPts + pricePts;
    it.why = parts.map((p) => p.label + ' (+' + p.pts + ')').join(' · ');
  }
  list.sort((a, b) => b.score - a.score || b.sold - a.sold);
  return { list, made: dropped, median };
}

// ---------- TXT ----------
const day = (d) => (d || new Date()).toISOString().slice(0, 10);

/** Downloads/<folder>/pemburu-<keyword>-<date>.txt */
export function huntFileName(keyword, date) {
  const k = String(keyword || 'produk').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'produk';
  return 'pemburu-' + k + '-' + day(date) + '.txt';
}

/**
 * The picked products in the TXT format txt.js reads (link | link affiliate | angle | durasi | bahasa | format).
 * Only the link is written: the affiliate column stays empty for the user, angle stays automatic. Each product gets a
 * "#" note line above it (skipped by parseTxt) so the file still says what the product was.
 */
export function huntTxt(picked, meta) {
  const m = meta || {};
  const lines = ['# Pemburu Produk · ' + (m.keyword || '') + ' · ' + ((MARKETS[m.market] || {}).label || m.market || '') + ' · ' + day(m.date),
    '# link produk | link affiliate | angle | durasi | bahasa | format'];
  (picked || []).forEach((x, i) => {
    lines.push('# ' + String(i + 1).padStart(2, '0') + ' · ' + String(x.name || '').replace(/[\r\n|]+/g, ' ').slice(0, 90) + (x.price ? ' · ' + moneyOf(x.price, x.priceText) : '') + (x.soldText ? ' · ' + x.soldText + ' terjual' : '') + (x.score !== undefined ? ' · skor ' + x.score : ''));
    lines.push(x.url);
  });
  return lines.join('\n') + '\n';
}

// ---------- in the search page ----------
/**
 * Runs inside the marketplace search page (through browser_eval, so it must be self-contained).
 * Cards are found from links that look like product pages, not from class names: the card is the largest box around
 * a product link that holds no other product, and its text gives name, price, rating, sold count and shop.
 * → { url, wall: '' | 'login' | 'captcha', items: [{ url, name, priceText, ratingText, soldText, shop }] }
 */
export async function readSearchPage(market, want) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // runs in the page: no imports here
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const MONEY = /Rp\s?\d[\d.,]*(?:\s?(?:rb|jt))?|(?:US\$|IDR|RM|[$£€₹])\s?\d[\d,]*(?:\.\d{1,2})?/i;
  const TOKO_RESERVED = /^(search|discovery|find|p|promo|help|about|login|register|cart|checkout|top-up|tokopedia-|play|feed|hot|kategori|official-store|blog|events|campaign|edu|mitra|seller|ta|rewards|wishlist|user|people)$/i;

  // product link → { key, url } (Shopee "/Nama-i.<shop>.<item>" or "/product/<shop>/<item>", Tokopedia "/<toko>/<produk>")
  const canon = (href) => {
    let u;
    try { u = new URL(href, location.href); } catch (e) { return null; }
    const host = u.hostname.replace(/^(www|m)\./, '');
    if (/shopee\./.test(host)) {
      const m = u.pathname.match(/-i\.(\d+)\.(\d+)\/?$/) || u.pathname.match(/^\/product\/(\d+)\/(\d+)\/?$/);
      return m ? { key: 's' + m[1] + '.' + m[2], url: u.origin + u.pathname } : null;
    }
    // Amazon: "/<name>/dp/<ASIN>/…", "/dp/<ASIN>", sponsored "/sspa/click?…url=/…/dp/<ASIN>"
    if (/^amazon\.com$/.test(host)) {
      if (/\/sspa\/click/.test(u.pathname) && u.searchParams.get('url')) return canon(decodeURIComponent(u.searchParams.get('url')));
      const m = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?=[/?]|$)/i);
      return m ? { key: 'a' + m[1].toUpperCase(), url: 'https://www.amazon.com/dp/' + m[1].toUpperCase() } : null;
    }
    if (host === 'ta.tokopedia.com') { const r = u.searchParams.get('r'); return r ? canon(decodeURIComponent(r)) : null; } // sponsored card
    if (host === 'tokopedia.com') {
      const seg = u.pathname.split('/').filter(Boolean);
      if (seg.length !== 2 || TOKO_RESERVED.test(seg[0]) || !/^[\w-]+$/.test(seg[0]) || !/^[\w-]{3,}$/.test(seg[1])) return null;
      return { key: 't' + seg[0].toLowerCase() + '/' + seg[1].toLowerCase(), url: 'https://www.tokopedia.com/' + seg[0] + '/' + seg[1] };
    }
    return null;
  };
  const productLinks = () => {
    const by = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      const c = canon(a.getAttribute('href'));
      if (!c) continue;
      if (!by.has(c.key)) by.set(c.key, { c, links: [] });
      by.get(c.key).links.push(a);
    }
    return by;
  };
  const wallOf = () => {
    if (/\/(verify|captcha|login|buyer\/login|signin|sign-in)\b/i.test(location.pathname)) return /login|signin|sign-in/i.test(location.pathname) ? 'login' : 'captcha';
    const t = (document.body.innerText || '').slice(0, 4000);
    if (/captcha|verifikasi keamanan|geser untuk|slide to verify|are you a robot|unusual traffic|access denied|akses ditolak|enter the characters you see|type the characters you see|sorry, we just need to make sure/i.test(t) || /validateCaptcha/i.test(location.pathname)) return 'captcha';
    if (/masuk diperlukan|silakan (login|masuk)|masuk untuk melanjutkan|log ?in to continue|login dulu/i.test(t)) return 'login';
    return '';
  };

  // client-rendered results: wait for product links (or a wall), then scroll until enough cards are on the page
  for (let i = 0; i < 40; i++) {
    if (productLinks().size || (i > 6 && wallOf())) break;
    await sleep(500);
  }
  let last = -1, still = 0;
  for (let i = 0; i < 12; i++) {
    const n = productLinks().size;
    if (n >= want) break;
    if (n === last && ++still >= 2) break;
    if (n !== last) still = 0;
    last = n;
    window.scrollBy(0, Math.max(600, window.innerHeight * 1.5));
    await sleep(900);
  }

  const keysIn = (el) => { const s = new Set(); for (const a of el.querySelectorAll('a[href]')) { const c = canon(a.getAttribute('href')); if (c) { s.add(c.key); if (s.size > 1) break; } } return s; };
  const struck = (el) => { for (let e = el; e && e !== document.body; e = e.parentElement) { if (/^(S|DEL|STRIKE)$/.test(e.tagName)) return true; if (/line-through/.test(getComputedStyle(e).textDecorationLine || '')) return true; } return false; };
  const BADGE = /^(ad|iklan|mall|star\+?|star seller|official|cod|preferred|pilih lokal|termurah di shopee|gratis ongkir|ongkir|xtra|cashback|diskon|promo|\d+%|-\d+%|terlaris|baru|new)$/i;
  const items = [], usedBox = new Set();
  for (const { c: c0, links } of productLinks().values()) {
    let c = c0;
    // the card: climb while the box holds only this product and stays card-sized
    let card = links[0];
    // Amazon marks each result box (its colour swatches link to other ASINs, so climbing would stop at the title)
    const box = links[0].closest('[data-component-type="s-search-result"]');
    if (box) {
      // colour/size swatches are other ASINs in the same box: one product per box, named by the box's own ASIN
      if (usedBox.has(box)) continue;
      usedBox.add(box); card = box;
      const asin = String(box.getAttribute('data-asin') || '').toUpperCase();
      if (/^[A-Z0-9]{10}$/.test(asin)) c = { key: 'a' + asin, url: 'https://www.amazon.com/dp/' + asin };
    } else for (let p = card.parentElement; p && p !== document.body; p = p.parentElement) {
      if (keysIn(p).size > 1 || clean(p.innerText).length > 900) break;
      card = p;
    }
    const lines = (card.innerText || '').split('\n').map(clean).filter(Boolean);
    const joined = lines.join(' ');
    // price: the first Rp amount that is not struck through (the original price before discount is)
    let priceText = '';
    // Amazon: the screen-reader copy of the current price (the list price is the struck one, data-a-strike)
    const amz = box && box.querySelector('.a-price:not([data-a-strike]) .a-offscreen');
    if (amz) priceText = clean(amz.textContent);
    if (!priceText) for (const el of card.querySelectorAll('*')) {
      if (el.children.length > 2) continue;
      const m = clean(el.innerText).match(MONEY);
      if (m && clean(el.innerText).length < 40 && !struck(el)) { priceText = clean(m[0]); break; }
    }
    if (!priceText) priceText = clean((joined.match(MONEY) || [''])[0]);
    priceText = priceText.replace(/^Rp\s+/i, 'Rp').replace(/^RM\s+/, 'RM'); // "Rp" and the amount are often two flex items
    // rating and sold count from the separate text pieces first: adjacent spans ("4.9" + "10rb+ terjual") have no
    // space between them in innerText
    const atoms = [];
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { const t = clean(n.nodeValue).replace(/^[•·|]\s*/, ''); if (t) atoms.push(t); }
    // Amazon: "1K+ bought in past month"
    const BOUGHT = /(\d[\d.,]*\s*[kKmM]?\s*\+?)\s*bought in past month/i;
    const SOLD = /(\d[\d.,]*\s*(?:rb|jt|k|ribu|juta)?\s*\+?)\s*(?:terjual|sold)/i, SOLD2 = /(?:terjual|sold)\s*:?\s*(\d[\d.,]*\s*(?:rb|jt|k|ribu|juta)?\s*\+?)/i;
    let soldText = '';
    atoms.forEach((t, i) => { if (soldText || !/terjual|\bsold\b/i.test(t)) return; const m = t.match(SOLD) || t.match(SOLD2) || (/^(terjual|sold)/i.test(t) && i && atoms[i - 1].match(/^(\d[\d.,]*\s*(?:rb|jt|k)?\s*\+?)$/i)); if (m) soldText = clean(m[1]); });
    if (!soldText) { const m = joined.match(SOLD) || joined.match(SOLD2) || joined.match(BOUGHT); if (m) soldText = clean(m[1]); }
    const ratingLine = (atoms.map((t) => (t.match(/^([1-5][.,]\d) out of 5 stars/i) || [])[1]).find(Boolean)) || atoms.find((t) => /^[1-5][.,]\d$/.test(t)) || (joined.match(/(?:^|\s|★)([1-5][.,]\d)(?=\s|$)/) || [])[1] || '';
    // name: the image's alt text or the longest line that is not a price, count, rating or badge
    const alt = Array.from(card.querySelectorAll('img[alt]')).map((im) => clean(im.alt)).find((t) => t.length >= 8 && !/^(product|produk|gambar|image|foto|logo|icon|badge|star|rating)\b/i.test(t)) || '';
    const textName = lines.filter((t) => t.length >= 8 && !MONEY.test(t) && !/out of 5 stars|bought in past month|^(sponsored|overall pick|best seller|amazon's choice|limited time deal|free delivery|prime|options:)|delivery|ships to|terjual|\bsold\b|^[\d.,]+\s*(rb|jt|k)?\+?$/i.test(t) && !BADGE.test(t)).sort((a, b) => b.length - a.length)[0] || '';
    const name = clean(textName.length > alt.length ? textName : alt || textName).replace(/^(sponsored( ad)?|iklan)\s*[-–:·]\s*/i, '');
    // shop: an element the shop tags as shop/toko/seller, else the Tokopedia store slug
    let shop = '';
    for (const el of card.querySelectorAll('[data-testid], [class], [aria-label]')) {
      const tag = [el.getAttribute('data-testid'), typeof el.className === 'string' ? el.className : '', el.getAttribute('aria-label')].join(' ');
      const t = clean(el.innerText);
      if (/shop(?!ee)|toko(?!pedia)|seller|merchant/i.test(tag) && !/loc(ation)?|lokasi|city|kota|badge|icon|rating/i.test(tag) && t && t.length <= 40 && !MONEY.test(t) && el.children.length <= 2 && t !== name) { shop = t; break; }
    }
    if (!shop && c.key[0] === 't') shop = c.key.slice(1).split('/')[0];
    if (!name) continue;
    items.push({ url: c.url, name: name.slice(0, 160), priceText, ratingText: ratingLine, soldText, shop });
  }
  return { url: location.href, wall: items.length ? '' : wallOf(), items };
}


/** readSearchPage(market, want) as page code for browser_eval. */
export const searchPageCode = (market, want) => 'return await (' + readSearchPage.toString() + ')(' + JSON.stringify(market) + ', ' + Number(want || 40) + ');';
