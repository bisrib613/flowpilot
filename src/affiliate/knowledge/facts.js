// Lembar fakta: everything the video, the on-screen text and the caption may claim comes from here. The page scan
// (linkscan.js) is turned into labelled facts, each with its source; numbers in any later text are checked against
// the numbers found here (claims.js).
import { anglesFor } from './angles.js';
import { negatedIn } from './partlock.js';

const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();

export const SENSITIVE = [
  ['skincare', /\b(serum|toner|essence|moistur|krim wajah|cream|sunscreen|sunblock|skincare|skin care|facial|masker wajah|face mask|lip(stick| tint| balm)|bedak|cushion|foundation|retinol|niacinamide|whitening|pemutih|acne|jerawat)\b/i],
  ['suplemen', /\b(suplemen|supplement|vitamin|herbal|kapsul|capsule|collagen|kolagen|probiotik|probiotic|obat|jamu|madu murni|minyak ikan|fish oil|alat kesehatan|tensimeter|termometer)\b/i],
  ['makanan', /\b(makanan|snack|camilan|keripik|cokelat|coklat|kopi|coffee|teh |tea |sambal|frozen|minuman|drink|biskuit|mie instan|bumbu|kue)\b/i],
  ['bayi', /\b(bayi|baby|mpasi|popok|diaper|newborn|balita|dot bayi|stroller)\b/i],
  ['elektronik', /\b(charger|powerbank|power bank|earphone|earbuds|tws|headset|headphone|kabel data|speaker|smartwatch|kipas angin|blender|rice cooker|magic ?com|penanak nasi|air ?fryer|mixer|setrika|vacuum|router|lampu led|proyektor|projector)\b/i]
];

export const FORBIDDEN = {
  skincare: [/menyembuhkan|sembuh total/i, /permanen|selamanya/i, /dalam \d+ (hari|minggu|jam)/i, /memutihkan|putih (seketika|instan)/i, /tanpa efek samping/i],
  suplemen: [/menyembuhkan|sembuh/i, /mencegah (penyakit|kanker|covid|diabetes)/i, /pengganti obat|ganti obat/i, /dijamin sehat/i, /\d+\s*%\s*(efektif|ampuh)/i],
  makanan: [/menyehatkan|menyembuhkan|obat/i, /pasti halal/i, /tanpa pengawet/i],
  bayi: [/aman 100\s*%|100\s*% aman/i, /direkomendasikan dokter/i, /mencegah (sakit|penyakit)/i],
  elektronik: [/tahan seumur hidup|tidak akan rusak/i, /paling (cepat|kencang) se/i]
};

/** Things a seller writes that a creator may repeat only as the seller's claim. */
const SELLER_CLAIM = /\b(anti[- ]?(air|karat|slip|bocor|gores|pecah|bakteri|jamur)|waterproof|tahan (panas|air|lama|banting)|bpom|halal|sni|original|ori|garansi \w+|food grade|bpa free|tanpa pewarna)\b/gi;

// "Anti Bau ... Makanan", "aroma kopi", "untuk bau rokok": the words after these say what the product acts on or smells
// like, not what it is. Their food words are blanked (same length, so match positions stay) before any keyword match.
const MOD_TRIGGER = /\b(anti|bau|aroma|wangi|wewangian|harum|penghilang|pembasmi|penyerap|penetral|pengusir|menghilangkan|hilangkan|bebas|tanpa|non|untuk|buat|cocok|bagi)\b[- ]?/gi;
const MOD_FOOD = /^(makanan|makan|snack|camilan|cemilan|keripik|kripik|cokelat|coklat|kopi|coffee|teh|tea|sambal|frozen|minuman|minum|drink|biskuit|mie|bumbu|kue|amis|ikan|daging|bawang|durian|buah|rokok|asap|susu|masakan)$/i;
export function maskModifiers(text) {
  const s = String(text || '');
  let out = s;
  for (const m of s.matchAll(MOD_TRIGGER)) {
    const i = m.index + m[0].length;
    const stop = s.slice(i).search(/[,/|()[\]【】.;:\n]/);
    const end = stop < 0 ? s.length : i + stop;
    let n = 0;
    for (const w of s.slice(i, end).matchAll(/[\p{L}\p{N}'-]+/gu)) {
      if (++n > 6) break;
      if (MOD_FOOD.test(w[0])) { const a = i + w.index; out = out.slice(0, a) + ' '.repeat(w[0].length) + out.slice(a + w[0].length); }
    }
  }
  return out;
}

export function sensitiveKind(text) {
  const t = maskModifiers(text);
  const hit = SENSITIVE.find(([, re]) => re.test(t));
  return hit ? hit[0] : null;
}

/** Short spoken name: brand and marketing words out, the head noun phrase kept. */
export function shortName(name) {
  let n = clean(name).replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ');
  n = n.replace(/\b(promo|murah|terlaris|best ?seller|original|ori|ready stock|cod|gratis ongkir|free ongkir|premium|terbaru|new|hot|sale|diskon|termurah|bisa cod|100%|import|viral)\b/gi, ' ');
  n = n.split(/[|,\-–/]/)[0];
  return clean(n).split(' ').slice(0, 5).join(' ') || clean(name).split(' ').slice(0, 4).join(' ');
}

const NO_VALUE = /^(tidak|tidak ada|bukan|no|none|n\/a|na|-+|—|0|kosong|null|undefined)$/i;
const DIM_RE = /(\d+(?:[.,]\d+)?)\s*(?:x|×|\*)\s*(\d+(?:[.,]\d+)?)(?:\s*(?:x|×|\*)\s*(\d+(?:[.,]\d+)?))?\s*(cm|mm|m|inch|inci|")\b/i;
const MAT_RE = /\b(bahan|material|terbuat dari|made of)\s*[:\-]?\s*([a-z0-9 ,&/+]{3,40})/i;
const PKG_RE = /\b(isi (?:paket|dalam kotak|kemasan)|package (?:includes|contents?)|dalam paket|kelengkapan)\s*[:\-]?\s*([^\n.]{4,140})/i;

/**
 * d = linkscan result. → { name, shortName, brand, site, url, variants, category, sensitive, photos,
 *   facts: [{ k, v, src }], price, numbers: string[] }
 * src: 'spesifikasi' | 'deskripsi' | 'judul' | 'klaim penjual' | 'halaman' (price: never spoken)
 */
export function buildFacts(d) {
  if (!d || !d.name) throw new Error('Data produk kosong');
  const facts = [];
  const add = (k, v, src) => { v = clean(v); if (v && !facts.some((f) => f.k.toLowerCase() === k.toLowerCase() && f.v === v)) facts.push({ k, v, src }); };
  const desc = String(d.description || '');
  const all = [d.name, desc, (d.features || []).join('. '), (d.specs || []).map(([k, v]) => k + ': ' + v).join('. ')].join('\n');
  // a spec that only says no ("Plus Size: Tidak", "Petite: -") is not a fact about the product: it fed "real size Tidak"
  // into the Flow prompts and "tidak" into the product context
  for (const [k, v] of (d.specs || []).slice(0, 24)) if (k && v && !NO_VALUE.test(clean(v)) && !/harga|price|stok|stock|dikirim|ships? from|merek|brand/i.test(k)) add(clean(k).slice(0, 30), String(v).slice(0, 120), 'spesifikasi');
  const dim = all.match(DIM_RE);
  if (dim && !facts.some((f) => /ukuran|dimensi|size/i.test(f.k))) add('Ukuran', dim[0], dim.index < String(d.name).length ? 'judul' : 'deskripsi');
  // descriptions often arrive as one line: a value stops where the next labelled fact or sentence starts
  const cut = (v) => clean(String(v).split(/(?:[.;\n]|\s(?=(?:ukuran|dimensi|isi paket|isi dalam|berat|warna|bahan|material|kapasitas|garansi|anti[- ]?\w+|cara pakai)\b))/i)[0]);
  const mat = desc.match(MAT_RE);
  if (mat && !facts.some((f) => /bahan|material/i.test(f.k))) add('Bahan', cut(mat[2]).replace(/\s+(dan|&)\s*$/i, ''), 'deskripsi');
  const pkg = desc.match(PKG_RE);
  if (pkg) add('Isi paket', cut(pkg[2]), 'deskripsi');
  for (const f of (d.features || []).slice(0, 6)) add('Fitur', String(f).slice(0, 120), 'deskripsi');
  const claims = [...new Set((all.match(SELLER_CLAIM) || []).map((c) => c.toLowerCase()))];
  for (const c of claims.slice(0, 5)) add('Klaim', c, 'klaim penjual');
  if (d.price) add('Harga', d.price, 'halaman');
  const sensitive = sensitiveKind([d.name, d.category, desc.slice(0, 400)].join(' '));
  const numbers = numbersIn(facts.filter((f) => f.src !== 'halaman').map((f) => f.v).concat(d.name, d.variants || []).join(' '));
  return {
    url: d.url || '', site: d.site || '', name: clean(d.name), shortName: shortName(d.name), brand: d.brand || clean(((d.specs || []).find(([k]) => /^(merek|merk|brand)$/i.test(clean(k))) || [])[1]) || '',
    variants: (d.variants || []).slice(0, 12), variant: (d.variants || [])[0] || '', category: d.category || '', sensitive,
    photos: (d.images || []).slice(0, 8), facts, price: d.price || '', numbers: [...numbers],
    // parts the shop text says it does NOT have ("tanpa resleting"): never drawn on it (partlock.js)
    noParts: [...negatedIn(all)]
  };
}

/** Numbers as written in text, normalised (1,5 → 1.5; 1.000 → 1000), so claims can be matched against facts. */
export function numbersIn(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(/\d+(?:[.,]\d+)*/g)) {
    let n = m[0];
    if (/^\d{1,3}(\.\d{3})+$/.test(n)) n = n.replace(/\./g, '');
    else n = n.replace(',', '.');
    out.add(String(Number(n)));
  }
  return out;
}

/** The fact sheet as plain text for fakta.txt and for the script prompt. */
export function factsText(f) {
  return [f.name, f.variant ? 'Varian: ' + f.variant : '', f.sensitive ? 'Kategori sensitif: ' + f.sensitive : '']
    .concat(f.facts.map((x) => '- ' + x.k + ': ' + x.v + ' [' + x.src + ']')).filter(Boolean).join('\n');
}

/** Content types this product can carry (angles.js); the first is the default. c = the product context. */
export function availableAngles(f, c) {
  return anglesFor(f, c);
}

/** Format chosen per product when the batch is on "Otomatis": the Flow storyboard sequence, per scene only for sensitive
 * products (from the facts, or from the product context when the keywords of the facts missed it). A duration that
 * fits one Flow clip (opts: { duration, max }) is one part anyway: Storyboard full, the same video in 2 generations. */
export function autoFormat(f, context, opts) {
  const o = opts || {};
  if (Number(o.duration) && Number(o.max) && Number(o.duration) <= Number(o.max)) return { format: 'full', why: 'durasi ' + o.duration + ' dtk muat 1 klip Flow (maks ' + o.max + ' dtk): 1 storyboard + 1 video' };
  if (f.sensitive || (context && context.sensitive)) return { format: 'scene', why: 'kategori sensitif: tiap gambar dicek satu per satu' };
  return { format: 'sequence', why: 'storyboard per part, seperti Google Flow storyboard' };
}
