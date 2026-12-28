// Adopted from Affiauto v10 riset.js + hunt-aff.js: the products of the user's own Shopee Affiliate "Penawaran Produk"
// page (affiliate.shopee.co.id/offer/product_offer, signed in by the user) with their commission. The page functions
// run inside that page; opening it and paging through it is Flowpilot's (src/affiliate/offers.ts).
import { rupiah } from './hunter.js';

export const OFFER_URL = 'https://affiliate.shopee.co.id/offer/product_offer';
const normQ = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** "1,2RB" → 1200, "10RB+" → 10000, "2,5JT" → 2500000, "1.234" → 1234, "Rp45.900" → 45900. → number | null */
export function num(s) {
  if (s == null) return null;
  const t = String(s).toLowerCase().replace(/rp|\s|\+/g, '');
  const m = t.match(/^(\d+(?:[.,]\d+)*)(rb|k|jt|m)?$/);
  if (!m) return null;
  let v = m[1];
  const mult = m[2] === 'rb' || m[2] === 'k' ? 1e3 : m[2] === 'jt' || m[2] === 'm' ? 1e6 : 1;
  // with a unit "1,2" / "1.2" is a decimal; without one "." and "," group thousands (Indonesian 45.900)
  if (mult > 1) v = v.replace(',', '.');
  else v = /^\d{1,3}([.,]\d{3})+$/.test(v) ? v.replace(/[.,]/g, '') : v.replace(',', '.');
  const n = Number(v) * mult;
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** The card's own words → { price, com, sold, rating, reviews, fav, creators } (null where the card does not show it). */
export function parseCardText(text) {
  const t = String(text || '').replace(/\u00a0/g, ' ');
  const pick = (re) => { const m = t.match(re); return m ? m[1] : null; };
  const price = num(pick(/Rp\s?([\d.,]+(?:\s?(?:rb|jt))?)/i));
  const comRaw = pick(/komisi[^\d%]{0,24}(\d{1,2}(?:[.,]\d{1,2})?)\s?%/i) || pick(/commission[^\d%]{0,24}(\d{1,2}(?:[.,]\d{1,2})?)\s?%/i);
  const com = comRaw != null ? Number(comRaw.replace(',', '.')) : null;
  const sold = num(pick(/([\d.,]+\s?(?:rb|jt|k)?)\+?\s*terjual/i) || pick(/terjual\s*([\d.,]+\s?(?:rb|jt|k)?)\+?/i) || pick(/([\d.,]+\s?(?:rb|jt|k)?)\+?\s*sold/i));
  const ratingRaw = pick(/(?:★|⭐|rating\s*:?)\s*([1-5][.,]\d)/i) || pick(/\b([1-5][.,]\d)\s*(?:★|⭐|\/\s*5)/);
  const rating = ratingRaw != null ? Number(ratingRaw.replace(',', '.')) : null;
  const reviews = num(pick(/([\d.,]+\s?(?:rb|jt|k)?)\s*(?:ulasan|penilaian|reviews?)/i));
  const fav = num(pick(/(?:favorit|disukai|suka)\s*\(?\s*([\d.,]+\s?(?:rb|jt|k)?)\)?/i) || pick(/([\d.,]+\s?(?:rb|jt|k)?)\s*(?:favorit|disukai)/i));
  const creators = num(pick(/([\d.,]+[ \t]?(?:rb|jt|k)?)\+?[ \t]*(?:kreator|creators?|affiliators?|afiliator|afiliasi|affiliate)\b/i) || pick(/(?:kreator|creators?|affiliators?|afiliator|dipromosikan(?: oleh)?)[ \t]*:?[ \t]*([\d.,]+[ \t]?(?:rb|jt|k)?)\+?/i));
  return { price, com: com > 0 && com < 100 ? com : null, sold, rating: rating >= 1 && rating <= 5 ? rating : null, reviews, fav, creators };
}

const cnt = (n) => (n == null ? '–' : n >= 1e6 ? (n / 1e6).toFixed(1).replace('.0', '').replace('.', ',') + 'jt' : n >= 1e3 ? (n / 1e3).toFixed(1).replace('.0', '').replace('.', ',') + 'rb' : String(n));

/** The product cards on the open Penawaran Produk page. → { cards: [{id,name,text,img,link}], hasNext, page, url } | { wall } */
export function readOfferCards() {
  const href = location.href;
  const seen0 = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  if (/verify\/(traffic|captcha)|\/captcha/i.test(href) || [...document.querySelectorAll('iframe[src*="captcha"], [class*="captcha" i]')].some(seen0)) return { wall: 'verify', url: href };
  if (/\/(login|signin|buyer\/login)/i.test(location.pathname) || /accounts?\.shopee/i.test(location.host)) return { wall: 'login', url: href };
  if (!/\/offer\/product_offer/.test(location.pathname)) return { wall: 'page', url: href };
  const seen = new Set(), cards = [];
  for (const a of document.querySelectorAll('a[href*="/offer/product_offer/"]')) {
    const m = (a.getAttribute('href') || '').match(/\/offer\/product_offer\/(\d+)/);
    if (!m || seen.has(m[1])) continue;
    const card = a.closest('.product-offer-item') || a.closest('[class*="ItemCard" i]') || a.closest('li') || a;
    seen.add(m[1]);
    const text = (card.innerText || '').trim();
    const nameEl = card.querySelector('.ItemCard__name, [class*="ItemCard__name"], [class*="name" i]');
    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
    const name = (nameEl && nameEl.innerText.trim()) || lines.find((s) => s.length > 12 && !/^(rp|komisi|terjual|\d)/i.test(s)) || '';
    const img = card.querySelector('img');
    const prod = card.querySelector('a[href*="-i."], a[href*="/product/"]');
    cards.push({ id: m[1], name, text: text.slice(0, 800), img: img ? img.currentSrc || img.src || '' : '', link: prod ? prod.href : '' });
  }

  // the pager: Ant Design (li.ant-pagination-next), else Shopee's own (< 1 2 3 4 5 … >): the active number, then the
  // number after it, else the arrow after the numbers
  const pager = () => {
    const ant = document.querySelector('li.ant-pagination-next');
    if (ant) { const cur = document.querySelector('li.ant-pagination-item-active'); return { next: ant.classList.contains('ant-pagination-disabled') || ant.getAttribute('aria-disabled') === 'true' ? null : (ant.querySelector('button, a') || ant), page: cur ? Number(cur.getAttribute('title') || cur.innerText) || 1 : 1 }; }
    const shown = (e) => e.getClientRects().length > 0;
    const numOf = (e) => { const t = (e.textContent || '').trim(); return /^\d{1,3}$/.test(t) ? Number(t) : null; };
    const onCls = (e) => !!e && (e.getAttribute('aria-current') === 'page' || e.getAttribute('aria-selected') === 'true' || /active|current|selected/i.test(String(e.className && e.className.baseVal != null ? e.className.baseVal : e.className || '')));
    const off = (e) => !!e && (e.disabled || e.getAttribute('aria-disabled') === 'true' || /disabled/i.test(String(e.className || '')));
    const nums = [...document.querySelectorAll('li, button, a, span, div')].filter((e) => numOf(e) != null && e.children.length <= 1 && shown(e) && !e.closest('#affiauto-overlay, .product-offer-item, [class*="ItemCard" i]'));
    const leaf = nums.filter((e) => !nums.some((o) => o !== e && e.contains(o)));
    const act = leaf.find((e) => onCls(e) || onCls(e.parentElement) || onCls(e.closest('li, button, a')));
    const near = (a) => { let box = a.parentElement; while (box && box !== document.body && !leaf.some((c) => c !== a && box.contains(c) && numOf(c) !== numOf(a))) box = box.parentElement; return box && box !== document.body ? box : null; };
    let box = act ? near(act) : null, page = act ? numOf(act) : 1;
    if (!box) { const one = leaf.find((e) => numOf(e) === 1); box = one ? near(one) : null; if (!box || !leaf.some((c) => box.contains(c) && numOf(c) === 2)) return { next: null, page: 1 }; }
    const click = (e) => { const c = e.closest('button, a, li, [role="button"]'); return c && box.contains(c) ? c : e; };
    const want = leaf.find((c) => box.contains(c) && numOf(c) === page + 1);
    if (want && act) return { next: click(want), page };
    // the arrow: the last clickable thing in the pager that is not a number
    const arrows = [...box.querySelectorAll('button, a, li, [role="button"], span, div')].filter((e) => shown(e) && numOf(e) == null && !/^[.…]+$/.test((e.textContent || '').trim()) && (e.querySelector('svg, i') || /^[›>»→]$/.test((e.textContent || '').trim())));
    const arrow = arrows.length ? arrows[arrows.length - 1] : null;
    if (arrow && !off(arrow) && !off(arrow.closest('button, a, li'))) return { next: click(arrow), page };
    return { next: want ? click(want) : null, page };
  };
  const pg = pager();
  return { cards, hasNext: !!pg.next, page: pg.page, url: href };
}
/** Share of product names holding a word of `q` (0–1). */
export function nameShare(names, q) {
  const words = normQ(q).split(' ').filter((w) => w.length > 2);
  const list = (names || []).slice(0, 20).map((n) => normQ(n));
  return list.length && words.length ? list.filter((n) => words.some((w) => n.includes(w))).length / list.length : 0;
}
/**
 * Does the open list show the search for `q`? Its own search box holds the word, or most product names have it.
 * (Runs inside the tab, reads only.) → { box, share, n }
 */
export function searchShown(q) {
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const want = norm(q);
  const seen0 = (el) => !!el && el.getClientRects().length > 0;
  const box = [...document.querySelectorAll('input')].some((el) => seen0(el) && norm(el.value) === want);
  const words = want.split(' ').filter((w) => w.length > 2);
  const names = [...document.querySelectorAll('a[href*="/offer/product_offer/"]')].slice(0, 20).map((a) => norm(a.innerText));
  const hit = names.filter((n) => words.some((w) => n.includes(w))).length;
  return { box, share: names.length ? hit / names.length : 0, n: names.length };
}
/**
 * Types `q` into the search box of the open Penawaran Produk list and starts the search (Enter, and the box's own
 * search button when it has one), the way the user searches there. Runs in the page's world so its own key handler
 * sees the Enter. No human-like timing tricks: one plain input, one Enter. → { ok, why }
 */
export function typeSearch(q) {
  const shown = (el) => !!el && el.getClientRects().length > 0 && !el.disabled && !el.readOnly;
  const all = [...document.querySelectorAll('input')].filter((el) => shown(el) && /^(text|search|)$/i.test(el.getAttribute('type') || ''));
  const hint = (el) => [el.placeholder, el.getAttribute('aria-label'), el.name, el.id, el.className].join(' ');
  const pager = (el) => !!el.closest('.ant-pagination, [class*="pagination"], [class*="pager"]');
  const box = all.find((el) => !pager(el) && /cari|search|nama produk|kata kunci|keyword|produk/i.test(hint(el))) || all.find((el) => !pager(el));
  if (!box) return { ok: false, why: 'kotak cari tidak ketemu' };
  box.scrollIntoView({ block: 'center' });
  box.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(box, '');
  box.dispatchEvent(new Event('input', { bubbles: true }));
  set.call(box, q);
  box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: q }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
  const key = (type) => { const e = new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }); for (const k of ['keyCode', 'which', 'charCode']) Object.defineProperty(e, k, { get: () => (k === 'charCode' && type !== 'keypress' ? 0 : 13) }); box.dispatchEvent(e); };
  key('keydown'); key('keypress'); key('keyup');
  // the box's own search button (Ant Design Input.Search, a magnifier next to the box, a "Cari" button)
  const wrap = box.closest('.ant-input-search, .ant-input-group-wrapper, .ant-input-affix-wrapper, form, [class*="search"]') || box.parentElement;
  const cands = wrap ? [...wrap.querySelectorAll('button, [role="button"], .ant-input-search-button, [class*="search-icon"], [class*="searchIcon"]')].filter((b) => shown(b) && b !== box) : [];
  const named = (b) => /search|cari/i.test([b.className && String(b.className.baseVal != null ? b.className.baseVal : b.className), b.getAttribute('aria-label'), b.textContent].join(' '));
  // only a button that says it searches, or the single button that sits with the box (never a filter or another control)
  const btn = cands.find(named) || (cands.length === 1 ? cands[0] : null);
  if (btn) btn.click();
  else if (box.form && box.form.requestSubmit) box.form.requestSubmit();
  return { ok: true, why: btn ? 'tombol cari' : 'Enter' };
}
/** Presses the page's own "next page" button. → true when it was there. */
export function clickNextPage() {
  // the pager: Ant Design (li.ant-pagination-next), else Shopee's own (< 1 2 3 4 5 … >): the active number, then the
  // number after it, else the arrow after the numbers
  const pager = () => {
    const ant = document.querySelector('li.ant-pagination-next');
    if (ant) { const cur = document.querySelector('li.ant-pagination-item-active'); return { next: ant.classList.contains('ant-pagination-disabled') || ant.getAttribute('aria-disabled') === 'true' ? null : (ant.querySelector('button, a') || ant), page: cur ? Number(cur.getAttribute('title') || cur.innerText) || 1 : 1 }; }
    const shown = (e) => e.getClientRects().length > 0;
    const numOf = (e) => { const t = (e.textContent || '').trim(); return /^\d{1,3}$/.test(t) ? Number(t) : null; };
    const onCls = (e) => !!e && (e.getAttribute('aria-current') === 'page' || e.getAttribute('aria-selected') === 'true' || /active|current|selected/i.test(String(e.className && e.className.baseVal != null ? e.className.baseVal : e.className || '')));
    const off = (e) => !!e && (e.disabled || e.getAttribute('aria-disabled') === 'true' || /disabled/i.test(String(e.className || '')));
    const nums = [...document.querySelectorAll('li, button, a, span, div')].filter((e) => numOf(e) != null && e.children.length <= 1 && shown(e) && !e.closest('#affiauto-overlay, .product-offer-item, [class*="ItemCard" i]'));
    const leaf = nums.filter((e) => !nums.some((o) => o !== e && e.contains(o)));
    const act = leaf.find((e) => onCls(e) || onCls(e.parentElement) || onCls(e.closest('li, button, a')));
    const near = (a) => { let box = a.parentElement; while (box && box !== document.body && !leaf.some((c) => c !== a && box.contains(c) && numOf(c) !== numOf(a))) box = box.parentElement; return box && box !== document.body ? box : null; };
    let box = act ? near(act) : null, page = act ? numOf(act) : 1;
    if (!box) { const one = leaf.find((e) => numOf(e) === 1); box = one ? near(one) : null; if (!box || !leaf.some((c) => box.contains(c) && numOf(c) === 2)) return { next: null, page: 1 }; }
    const click = (e) => { const c = e.closest('button, a, li, [role="button"]'); return c && box.contains(c) ? c : e; };
    const want = leaf.find((c) => box.contains(c) && numOf(c) === page + 1);
    if (want && act) return { next: click(want), page };
    // the arrow: the last clickable thing in the pager that is not a number
    const arrows = [...box.querySelectorAll('button, a, li, [role="button"], span, div')].filter((e) => shown(e) && numOf(e) == null && !/^[.…]+$/.test((e.textContent || '').trim()) && (e.querySelector('svg, i') || /^[›>»→]$/.test((e.textContent || '').trim())));
    const arrow = arrows.length ? arrows[arrows.length - 1] : null;
    if (arrow && !off(arrow) && !off(arrow.closest('button, a, li'))) return { next: click(arrow), page };
    return { next: want ? click(want) : null, page };
  };
  const b = pager().next;
  if (!b) return false;
  b.click();
  window.scrollTo(0, 0);
  return true;
}
/** On a product's own offer page: the Shopee product link (shop id + item id), when the page has it. */
export function readOfferDetail() {
  const href = location.href;
  if (/verify\/(traffic|captcha)|\/captcha/i.test(href)) return { wall: 'verify' };
  if (/\/(login|signin)/i.test(location.pathname)) return { wall: 'login' };
  for (const a of document.querySelectorAll('a[href]')) {
    const h = a.href || '';
    if (/shopee\.(co\.id|com\.my)\/.*-i\.\d+\.\d+/.test(h) || /shopee\.(co\.id|com\.my)\/product\/\d+\/\d+/.test(h)) return { link: h.split('?')[0] };
  }
  const html = document.documentElement.innerHTML;
  const m = html.match(/shopee\.co\.id\/[^"'\s<>]*?-i\.(\d+)\.(\d+)/) || html.match(/shopee\.co\.id\/product\/(\d+)\/(\d+)/);
  if (m) return { link: 'https://shopee.co.id/product/' + m[1] + '/' + m[2] };
  const item = (location.pathname.match(/product_offer\/(\d+)/) || [])[1];
  const shop = html.match(/["']?shop_?id["']?\s*[:=]\s*["']?(\d{3,})/i);
  if (item && shop) return { link: 'https://shopee.co.id/product/' + shop[1] + '/' + item };
  return { link: '' };
}

/** One read card → a row of the Find products list. url = the shop link, or the offer page until it is known. */
export function itemOfCard(c) {
  const d = parseCardText(c.text);
  const offer = OFFER_URL + '/' + c.id;
  return {
    id: String(c.id), url: c.link || offer, offer, needLink: !c.link, name: String(c.name || '').trim().slice(0, 200), img: c.img || '',
    priceText: d.price != null ? rupiah(d.price) : '', soldText: d.sold != null ? cnt(d.sold) : '', ratingText: d.rating != null ? String(d.rating) : '',
    com: d.com, rpCom: d.com != null && d.price != null ? Math.round(d.price * d.com / 100) : null
  };
}
/** A page function as code for browser_eval. */
export const codeOf = (fn, ...args) => 'return (' + fn.toString() + ')(' + args.map((a) => JSON.stringify(a)).join(',') + ');';
