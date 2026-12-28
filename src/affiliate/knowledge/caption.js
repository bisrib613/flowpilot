// caption.txt per product and semua-caption.txt per batch (doc 4). The CTA, the disclosure and the hashtag count come
// from tables here, never from the text AI; the AI only gives the first line and the detail sentences, which pass the
// same checks as the VO.
import { slopFindings, claimFindings, langFindings, copyFindings } from './checks.js';
import { ASSOCIATE_DISCLOSURE, isAmazon } from './amazon.js';

export const MARKETS = {
  ID: { label: 'Indonesia', lang: 'Indonesia', disclosure: false },
  MY: { label: 'Malaysia', lang: 'Malaysia', disclosure: false },
  PH: { label: 'Filipina', lang: 'English', disclosure: false },
  US: { label: 'Amerika Serikat', lang: 'English', disclosure: true },
  UK: { label: 'Inggris', lang: 'English', disclosure: true },
  EU: { label: 'Uni Eropa', lang: 'English', disclosure: true },
  GLOBAL: { label: 'Global', lang: 'English', disclosure: true }
};

export const PLATFORMS = { tiktok: 'TikTok Shop', shopee: 'Shopee Video', reels: 'Reels', shorts: 'Shorts' };

// spoken CTA (end of the VO) and written CTA (caption), per platform and market language
const CTA = {
  tiktok: { Indonesia: ['Linknya di keranjang kuning.', 'Linknya di keranjang kuning ya.'], Malaysia: ['Link ada kat beg kuning.', 'Link ada kat beg kuning tau.'], English: ['Link is in the orange cart.', 'Tap the orange cart for the link.'] },
  shopee: { Indonesia: ['Linknya di bawah video ini.', 'Klik produk di bawah video ya.'], Malaysia: ['Link ada bawah video ni.', 'Tekan produk bawah video ni.'], English: ['The link is under this video.', 'Tap the product under this video.'] },
  reels: { Indonesia: ['Link ada di bio.', 'Linknya di bio ya.'], Malaysia: ['Link ada kat bio.', 'Link ada kat bio tau.'], English: ['Link in bio.', 'The link is in my bio.'] },
  shorts: { Indonesia: ['Link ada di deskripsi.', 'Linknya di deskripsi ya.'], Malaysia: ['Link ada kat deskripsi.', 'Link ada kat deskripsi tau.'], English: ['Link in the description.', 'The link is in the description.'] }
};

/** The caption line in front of the affiliate link. */
export const BUY_HERE = { Indonesia: 'Beli di sini:', Malaysia: 'Beli kat sini:', English: 'Get it here:' };

export function ctaFor(platform, language) {
  const p = CTA[platform] || CTA.tiktok;
  return (p[language] || p.Indonesia)[1];
}
const where = (platform, language) => (CTA[platform] || CTA.tiktok)[language] || (CTA[platform] || CTA.tiktok).Indonesia;

/**
 * How a video ends: not every affiliate video says "cek keranjang". A batch rotates these so two videos in a row never
 * end the same way. spoken(platform, lang, question) → last VO line; screen → end card / last screen text;
 * caption(platform, lang) → the CTA line of caption.txt.
 */
export const CTA_STYLES = {
  link: { label: 'Link langsung', spoken: (p, l) => where(p, l)[0], screen: { Indonesia: 'Link di keranjang', Malaysia: 'Link kat beg', English: 'Link below' }, caption: (p, l) => where(p, l)[1] },
  tanya: { label: 'Pertanyaan', spoken: (p, l, q) => q || ({ Indonesia: 'Kamu tim yang mana?', Malaysia: 'Korang pilih yang mana?', English: 'Which one would you pick?' }[l] || ''), screen: { Indonesia: 'Kamu pilih mana?', Malaysia: 'Korang pilih mana?', English: 'Your pick?' }, caption: (p, l) => where(p, l)[1] },
  simpan: { label: 'Simpan dulu', spoken: (p, l) => ({ Indonesia: 'Simpan video ini dulu, biar gak lupa pas butuh.', Malaysia: 'Simpan video ni dulu, nanti senang cari.', English: 'Save this so you find it when you need it.' }[l]), screen: { Indonesia: 'Simpan dulu', Malaysia: 'Simpan dulu', English: 'Save this' }, caption: (p, l) => ({ Indonesia: 'Simpan dulu. ', Malaysia: 'Simpan dulu. ', English: 'Save it for later. ' }[l] || '') + where(p, l)[0] },
  komen: { label: 'Ajak komentar', spoken: (p, l) => ({ Indonesia: 'Mau linknya? Tulis "mau" di komentar.', Malaysia: 'Nak link? Tulis "nak" kat komen.', English: 'Want the link? Comment "link".' }[l]), screen: { Indonesia: 'Tulis "mau"', Malaysia: 'Tulis "nak"', English: 'Comment "link"' }, caption: (p, l) => where(p, l)[1] },
  lembut: { label: 'Soft selling', spoken: (p, l) => ({ Indonesia: 'Detail lengkapnya aku taruh di link.', Malaysia: 'Detail penuh ada kat link.', English: 'All the details are in the link.' }[l]), screen: { Indonesia: 'Detail di link', Malaysia: 'Detail kat link', English: 'Details in link' }, caption: (p, l) => where(p, l)[0] },
  cek: { label: 'Cek dulu cocok', spoken: (p, l) => ({ Indonesia: 'Cek dulu ukurannya, cocok gak sama tempat kamu.', Malaysia: 'Cek dulu saiz dia, sesuai tak dengan tempat korang.', English: 'Check the size first, see if it fits your space.' }[l]), screen: { Indonesia: 'Cek ukurannya', Malaysia: 'Cek saiz', English: 'Check the size' }, caption: (p, l) => where(p, l)[1] }
};
export const CTA_ORDER = ['link', 'tanya', 'simpan', 'lembut', 'komen', 'cek'];

/** The CTA style of product n in a batch: the setting, or the next one in the rotation that differs from the last. */
export function pickCtaStyle(setting, n, prevStyle) {
  if (setting && setting !== 'rotate' && CTA_STYLES[setting]) return setting;
  let k = CTA_ORDER[(Math.max(1, n) - 1) % CTA_ORDER.length];
  if (k === prevStyle) k = CTA_ORDER[(CTA_ORDER.indexOf(k) + 1) % CTA_ORDER.length];
  return k;
}

export function spokenCta(platform, language, style, question) {
  const st = CTA_STYLES[style] || CTA_STYLES.link;
  return st.spoken(platform, language, question) || where(platform, language)[0];
}
export const ctaScreen = (style, language) => ((CTA_STYLES[style] || CTA_STYLES.link).screen[language] || (CTA_STYLES[style] || CTA_STYLES.link).screen.Indonesia);
export const ctaCaption = (style, platform, language) => (CTA_STYLES[style] || CTA_STYLES.link).caption(platform, language);

export const DISCLOSURE = { Indonesia: '#ad · link affiliate', Malaysia: '#ad · link affiliate', English: '#ad · affiliate link' };

const tag = (s) => '#' + String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');

/** 4 hashtags by default: 2 about the product, 1 niche, 1 general (doc 4.2). */
export function hashtags(facts, opts) {
  const o = opts || {};
  const words = facts.shortName.split(/\s+/).filter((w) => w.length > 2 && !/^\d/.test(w));
  const t1 = tag(words.slice(0, 2).join(''));
  const t2 = tag(words.slice(0, 3).join('')) !== t1 ? tag(words.slice(0, 3).join('')) : tag(words[0] + (o.angle || 'review'));
  // food and drink: #jajanan only for snacks (a milk powder or coffee is not "jajanan")
  const food = /\bsusu\b|\bmilk\b/i.test(facts.name) ? '#susu' : /\b(kopi|coffee)\b/i.test(facts.name) ? '#kopi' : /\b(teh|tea)\b/i.test(facts.name) ? '#teh' : /\b(minuman|drink|sirup|jus)\b/i.test(facts.name) ? '#minuman' : /\b(snack|camilan|cemilan|keripik|kerupuk|cokelat|coklat|biskuit|kue|permen|wafer)\b/i.test(facts.name) ? '#jajanan' : '#kuliner';
  const niche = { skincare: '#skincareroutine', suplemen: '#hidupsehat', makanan: food, bayi: '#perlengkapanbayi', elektronik: '#gadget' }[facts.sensitive] || (/rak|organizer|laci|lemari|dapur|rumah|lampu|dekor/i.test(facts.name) ? '#rumahminimalis' : /baju|kaos|celana|gamis|dress|hijab|tas|sepatu/i.test(facts.name) ? '#ootd' : '#barangberguna');
  // own videos: only the words of the user's description (no niche guess, no shop tag)
  if (o.own) return [...new Set([t1, t2])].filter((x) => x.length > 2).concat(o.extraGeneral ? ['#fyp'] : []);
  const general = (o.language === 'English') ? '#founditonline' : o.platform === 'shopee' ? '#racunshopee' : '#racuntiktok';
  const list = [...new Set([t1, t2, niche, general])].filter((x) => x.length > 2);
  if (o.extraGeneral) list.push('#fyp');
  return list;
}

/**
 * ai = { title, detail } from the text AI (detail: the strongest selling point and the buyer doubt answered). → { text, findings }
 * opts: { platform, language, market, affiliate, emoji, extraGeneral, angle }
 */
export function buildCaption(facts, ai, opts) {
  const o = Object.assign({ platform: 'tiktok', language: 'Indonesia', market: 'ID' }, opts || {});
  const title = String(ai.title || facts.shortName).trim().replace(/[.!]+$/, '');
  const detail = String(ai.detail || '').trim();
  let cta = o.ctaStyle ? ctaCaption(o.ctaStyle, o.platform, o.language) : ctaFor(o.platform, o.language);
  // cta: false = no closing line at all (own videos without the yellow basket)
  if (o.cta === false) cta = '';
  // with an affiliate link the caption points to that link: no "keranjang kuning" / "di bawah video" / "di bio" line
  if (o.affiliate && /keranjang|beg kuning|cart|bawah video|\bbio\b|deskripsi|description|link/i.test(cta)) cta = '';
  const lines = [title, detail, cta];
  if (o.affiliate) lines.push((BUY_HERE[o.language] || BUY_HERE.Indonesia) + ' ' + o.affiliate);
  if ((MARKETS[o.market] || {}).disclosure || o.disclosure) lines.push(DISCLOSURE[o.language] || DISCLOSURE.English);
  // Amazon Associates: the required statement goes wherever the Amazon link is shared
  if (o.affiliate && (o.amazon || isAmazon(o.affiliate))) lines.push(ASSOCIATE_DISCLOSURE[o.language] || ASSOCIATE_DISCLOSURE.English);
  lines.push('', (Array.isArray(ai.tags) && ownTags(ai.tags, o).length ? ownTags(ai.tags, o) : hashtags(facts, o)).join(' '));
  let text = lines.filter((l, i) => l || i === lines.length - 2).join('\n');
  if (!o.emoji) text = text.replace(/\p{Extended_Pictographic}/gu, '').replace(/ {2,}/g, ' ');
  const findings = [...slopFindings(title + '\n' + detail), ...langFindings(title + '\n' + detail, o.language), ...copyFindings(detail, facts), ...claimFindings(title + '\n' + detail, facts)];
  if (ai.hook && title.toLowerCase().split(' ').slice(0, 3).join(' ') === String(ai.hook).toLowerCase().split(' ').slice(0, 3).join(' ')) findings.push({ rule: 'kalimat pertama sama dengan hook VO', phrase: title });
  return { text, findings };
}

/** Hashtags the text AI chose from the description (own videos): 3-5, cleaned, no generic shop tags. */
const SHOP_TAGS = /^#(racuntiktok|racunshopee|racun|fyp|fypシ|foryou|foryoupage|viral|xyzbca|trending|tiktokshop|shopee|shopeehaul|founditonline|tiktokmademebuyit)$/;
export function ownTags(tags, o) {
  const list = [...new Set(tags.map((x) => tag(String(x || '').replace(/^#+/, ''))))].filter((x) => x.length > 3 && x.length <= 31 && !SHOP_TAGS.test(x)).slice(0, 5);
  return list.length && (o || {}).extraGeneral ? list.concat('#fyp') : list;
}

/** semua-caption.txt: every caption of the batch with a separator line. items = [{ n, name, text }] */
export function batchCaptions(items) {
  return items.map((x) => '=== ' + String(x.n).padStart(2, '0') + ' ' + x.name + ' ===\n' + x.text.trim()).join('\n\n') + '\n';
}
