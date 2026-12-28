// How a product is sold in the voice-over. Everyday consumables (tissue, soap, detergent, diapers, coffee sachets…)
// are bought on value, the way real affiliates talk: "daripada beli satu-satu di minimarket, di sini Rp24.900 dapet
// 6 pack". Other products keep the calm, experience-first talk without prices.
//
// Guard rails for the value talk ('hemat'):
// - the price is only the one the shop page showed when it was read (it is said that way: "pas aku cek …");
// - "promo" / "diskon" only when the page showed a struck-out price, never invented;
// - "laris" only from the real sold count ("udah kejual 10rb lebih"), never "pasti cepat habis";
// - fake stock or time pressure ("stok tinggal 3", "hari ini aja") stays blocked by the checks.
import { numbersIn } from './facts.js';

const VALUE = /\b(tisu|tissue|sabun|deterjen|detergen|pewangi|pelembut|softener|pemutih|popok|pampers|diapers?|pembalut|pantyliner|sikat gigi|pasta gigi|odol|shampo|sampo|shampoo|refill|isi ulang|kantong sampah|kantong plastik|trash bag|plastik wrap|aluminium foil|sedotan|masker medis|masker 3 ply|kapas|cotton bud|baterai|batre|korek|kopi|teh celup|mie instan|minyak goreng|beras|gula|garam|kecap|saus|susu uht|camilan|keripik|snack|permen|air mineral|lap|spons|sponge|kain pel|hand ?soap|cuci piring|pembersih lantai|karbol|obat nyamuk|kapur barus|lakban|selotip)\b/i;
const PACK = /\b(isi\s*\d+|\d+\s*(pcs|pc|pack|packs|lembar|sheet|sheets|roll|rolls|sachet|saset|bks|bungkus|pouch|botol|btl|box|dus|lusin|rim|ply))\b/i;

/** A product people buy again and compare on price per piece. */
export function isValueProduct(item) {
  const f = (item && item.facts) || {};
  const text = [f.name, f.shortName, (f.facts || []).map((x) => x.k + ' ' + x.v).join(' ')].join(' ');
  // the product NAME decides (a gadget whose spec says "baterai" or a coffee machine is not an everyday consumable)
  const name = [f.name, f.shortName].join(' ');
  void text;
  return (VALUE.test(name) && !/\b(mesin|machine|maker|blender|dispenser|charger|earphone|earbuds|tws|speaker|powerbank|power bank|kipas|lampu led)\b/i.test(name)) || (PACK.test(f.name || '') && /rumah|dapur|makanan|minuman|tubuh|bayi/.test(String((item && item.context && item.context.category) || '')));
}

// "Rp24.900", "IDR 24900", "24900", "RM12.90", "MYR 12.90" → "Rp24.900" / "RM12.90" (how it is said)
const money = (t) => {
  const s = String(t || '').trim();
  let m = s.match(/(Rp|IDR)\s?([\d.,]+)/i);
  if (!m && /^[\d.,]{4,}$/.test(s)) m = [s, 'Rp', s];
  if (m) { const n = Number(String(m[2]).replace(/[.,](?=\d{3}(\D|$))/g, '').replace(/,\d{1,2}$/, '').replace(/[^\d]/g, '')); return n ? 'Rp' + n.toLocaleString('id-ID') : ''; }
  m = s.match(/(RM|MYR|\$|PHP|₱)\s?([\d.,]+)/i);
  return m ? (/MYR/i.test(m[1]) ? 'RM' : /PHP/i.test(m[1]) ? '₱' : m[1]) + m[2] : '';
};
const value = (t) => Number(String(money(t) || '').replace(/[^\d]/g, '')) || 0;

/**
 * How a person says a price out loud (TikTok research 2026-12-24: creators round it, "30 ribuan", "di bawah 50",
 * never "tiga puluh sembilan ribu tiga ratus tiga puluh delapan rupiah"): Rp39.338 → "39 ribuan", Rp73.000 →
 * "73 ribu", Rp1.250.000 → "1,2 jutaan". Other currencies stay as written.
 */
export function spokenPrice(price) {
  const p = String(price || '');
  if (!/^Rp/.test(p)) return p;
  const n = value(p);
  if (!n) return '';
  if (n < 1000) return n + ' rupiah';
  if (n < 1000000) return Math.floor(n / 1000) + (n % 1000 ? ' ribuan' : ' ribu');
  const j = Math.floor(n / 100000) / 10;
  return String(j).replace('.', ',') + (n % 1000000 ? ' jutaan' : ' juta');
}

/**
 * The sales talk for one product: { style: 'hemat'|'halus', price, original, promo, sold, numbers }.
 * settings.salesTalk: 'auto' (default: value products get 'hemat'), 'hemat' or 'halus'.
 */
export function salesOf(s, item) {
  const pick = (s && s.salesTalk) || 'auto';
  const scan = (item && item.scan) || {};
  const price = money(scan.price || (item && item.facts && item.facts.price) || '');
  // affordable products: real affiliates say the price early ("cuma ... ribuan"); TikTok research 2026-12
  const cheap = /^Rp/.test(price) ? value(price) > 0 && value(price) <= 150000 : /^RM/.test(price) ? parseFloat(price.slice(2)) > 0 && parseFloat(price.slice(2)) <= 50 : false;
  const style = pick === 'hemat' || pick === 'halus' ? pick : isValueProduct(item) ? 'hemat' : cheap ? 'harga' : 'halus';
  const all = (scan.priceAll || []).map(money).filter(Boolean);
  const original = value(price) > 0 ? all.find((p) => value(p) > value(price)) || '' : '';
  const sold = String(scan.sold || '').trim();
  // Amazon: Associates may not show a price that is not refreshed from Amazon (and a video keeps it for months), so
  // the VO never says one; the value talk stays without numbers
  const amz = !!(item && /(^|\.)amazon\.|amzn\.|\/\/a\.co\//i.test(String(item.url || '')));
  const says = style === 'hemat' || style === 'harga';
  const out = { style, price: says && !amz ? price : '', original: says && !amz ? original : '', promo: says && !amz && !!original, sold: says ? sold : '' };
  out.spoken = spokenPrice(out.price);
  out.spokenBefore = spokenPrice(out.original);
  out.numbers = says ? [...numbersIn(out.price), ...numbersIn(out.original), ...numbersIn(out.sold), ...numbersIn(out.spoken), ...numbersIn(out.spokenBefore)] : [];
  return out;
}

/** The SALES block of the script prompt (only for 'hemat'). */
export function salesPrompt(sales, lang) {
  if (!sales || (sales.style !== 'hemat' && sales.style !== 'harga')) return null;
  if (sales.style === 'harga') {
    return {
      style: 'the price said early, the way affiliates do with affordable things',
      price: sales.price || null,
      priceSpoken: sales.spoken || null,
      priceBefore: sales.original || null,
      promoOnPage: sales.promo,
      soldOnPage: sales.sold || null,
      rules: [
        'PRICE: say it once, in scene 1 or 2, right after naming the product, the way a person says it: "' + (sales.spoken || 'priceSpoken') + '" (priceSpoken), never the exact digits with hundreds (if price is null, say no price). Never a price per piece, never a comparison with a shop or a minimarket.',
        sales.promo ? 'The page shows a struck-out price (priceBefore): you may say it is on promo now, without saying until when.' : 'The page shows no discount: never say promo, diskon, sale or flash sale.',
        sales.sold ? 'You may say the sold count from soldOnPage once. Never "pasti cepat habis", "stok tinggal", "hari ini aja".' : 'No sold count: never say laris, cepat habis or best seller.'
      ].filter(Boolean)
    };
  }
  const id = !lang || lang === 'Indonesia';
  return {
    style: 'value talk of a real affiliate who buys this every month',
    price: sales.price || null,
    priceSpoken: sales.spoken || null,
    priceBefore: sales.original || null,
    promoOnPage: sales.promo,
    soldOnPage: sales.sold || null,
    rules: [
      'Sell it the way people buy everyday goods: compare with buying it one by one at a minimarket or warung, then the value: the price (PRICE) and how much you get (count, size, sheets, packs from FACTS).',
      'PRICE: say it the way a person says it, rounded as in priceSpoken ("pas aku cek ' + (sales.spoken || 'priceSpoken') + '"), never the exact digits with hundreds; if price is null, do not say any price. Never compute a price per piece unless both numbers are in FACTS/price.',
      sales.promo ? 'The page shows a struck-out price (priceBefore): you may say it is on promo/diskon now ("lagi promo"), without saying until when.' : 'The page shows no discount: never say promo, diskon, sale or flash sale.',
      sales.sold ? 'Social proof: you may say the sold count from soldOnPage ("udah kejual ' + sales.sold + '"). Never "pasti cepat habis", "stok tinggal", "hari ini aja".' : 'No sold count: never say laris, cepat habis or best seller.',
      'Keep it a person talking, not an ad: sentences that run on the way people speak, one thought at a time.' + (id ? ' Words like "mending", "lumayan", "sekalian stok", "nggak bolak-balik" fit; "harga terjangkau", "kualitas terbaik", "wajib punya" do not.' : ''),
      null
    ].filter(Boolean)
  };
}
