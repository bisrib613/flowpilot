// Kepatuhan Platform: one pass over VO, teks layar, aksi and caption before Flow credits are spent and before files
// are saved, so the buyer's TikTok Shop / Shopee account does not get a strike for a claim the video makes.
// Pure functions only (no chrome, no media): batch.js gates on them, panel.js shows them on the Naskah screen.
//
// Claims outside the fact sheet reuse claimFindings() from checks.js (numbers, price, scarcity, category bans); the
// table below only adds what checks.js does not catch. Overlapping hits on the same phrase are reported once.
//
// finding = { rule, phrase, where: 'vo'|'screen'|'caption', scene, severity: 'blokir'|'peringatan', fix, field? }
// field 'aksi' marks a hit in the scene action (it goes into every Flow prompt, it is shown under "screen").
import { claimFindings } from './checks.js';
import { numbersIn } from './facts.js';
import { MARKETS } from './caption.js';

const VS = ['vo', 'screen'];
const ALL = ['vo', 'screen', 'caption'];

/**
 * The rule table. unlessFacts: 'skip' = fine when the phrase is in the fact sheet; 'warn' = in the fact sheet it is a
 * seller claim, so it drops to peringatan and the fix says how to say it. Without unlessFacts the rule always holds.
 */
export const RULES = [
  // ATURAN-AFFILIATE.md 2.2 (dijamin) + praktik umum TikTok Shop / Shopee: absolute promises draw "misleading" strikes
  { rule: 'klaim mutlak', severity: 'blokir', where: ALL, unlessFacts: 'warn',
    re: /(dijamin|garansi pasti|100\s?%|seratus persen|termurah|paling murah|\bno\.?\s?1\b|nomor (satu|1)\b|number one|nomor wahid)/i,
    fix: 'Hapus janji mutlak. Sebut yang bisa dilihat di video, misal ukuran atau bahan dari lembar fakta.' },
  // praktik umum: superlatives without proof read as overclaim; warned, the user decides
  { rule: 'kata superlatif', severity: 'peringatan', where: ALL, unlessFacts: 'skip',
    re: /\b(terbaik|pasti|permanen|selamanya|satu-satunya|paling (bagus|ampuh|efektif|aman|awet|kuat|top)|ter(ampuh|aman|awet|kuat|laris|laku)|best seller|anti gagal)\b/i,
    fix: 'Ganti dengan pengalaman sendiri ("di aku kepake tiap hari") atau angka dari lembar fakta.' },
  // ATURAN-AFFILIATE.md 1.2 (kategori sensitif) + praktik umum: cure and medical claims are blocked in every category
  { rule: 'klaim kesehatan', severity: 'blokir', where: ALL,
    re: /\b(menyembuhkan|mengobati|sembuh(kan)?|obat (ampuh|mujarab)|mencegah (penyakit|kanker|diabetes|covid|stroke)|anti ?kanker|tanpa efek samping|aman (untuk|buat) ibu hamil|menggantikan obat|detoks racun)\b/i,
    fix: 'Klaim medis dilarang. Ceritakan cara pakai atau rasa di kulit, jangan hasil pengobatan.' },
  // ATURAN-AFFILIATE.md 1.2 (skincare: memutihkan, hasil dalam X hari) + praktik umum (berat badan)
  { rule: 'klaim hasil badan', severity: 'blokir', where: ALL,
    re: /(memutihkan permanen|putih permanen|putih (seketika|instan)|(turun|menurunkan|turunin|susut) (berat )?(badan )?\d+\s?(kg|kilo)|langsing dalam \d+|hilang (total|permanen)|jerawat hilang (dalam|cuma))/i,
    fix: 'Hasil badan atau kulit dengan angka dan waktu tidak boleh. Sebut tekstur, aroma atau cara pakai.' },
  // ATURAN-AFFILIATE.md 1.1 (hanya lembar fakta) + praktik umum: registration claims must match the listing
  { rule: 'klaim izin edar', severity: 'blokir', where: ALL, unlessFacts: 'warn',
    re: /\b(bpom|terdaftar (di )?bpom|sertifikat halal|pasti halal|halal mui|sni|direkomendasikan dokter|rekomendasi dokter|teruji klinis|clinically proven|dermatologically tested)\b/i,
    fix: 'Sebut hanya kalau tertulis di halaman produk, sebagai kata penjual ("kata penjualnya sudah BPOM").' },
  // ATURAN-AFFILIATE.md 1.3: stock and time pressure only when the page said so when it was read
  { rule: 'urgensi palsu', severity: 'blokir', where: ALL, unlessFacts: 'skip',
    re: /(stok (tinggal|sisa|menipis|mau habis|hampir habis)|tinggal \d+ (pcs|biji|buah|lagi)|hari ini (saja|aja)|(cuma|hanya) hari ini|promo terbatas|detik terakhir|kesempatan terakhir|sebelum kehabisan|keburu habis|berakhir (dalam|malam ini|besok|hari ini)|\b\d+ (jam|menit) lagi\b|limited (time|edition)|hitung mundur|countdown)/i,
    fix: 'Hapus tekanan waktu dan stok. Video ditonton berminggu-minggu, stok dan promo berubah.' },
  // ATURAN-AFFILIATE.md 1.3: the price is never said in the video (it changes daily)
  { rule: 'harga di video', severity: 'blokir', where: VS,
    re: /(\b\d+([.,]\d+)?\s?(rb|ribu|jt|juta)\b|\b\d{2,}\s?k\b|gratis ongkir|free ongkir|cashback|potongan harga|harga coret|setengah harga|\bdiskon\b|murah banget|lebih murah)/i,
    fix: 'Harga dan diskon tidak disebut di VO atau teks layar. Di caption cukup "cek harga terbarunya di keranjang".' },
  // ATURAN-AFFILIATE.md 1.3 + 4.2: a caption may name a price or promo only when the page showed it
  { rule: 'harga di luar fakta', severity: 'blokir', where: ['caption'], unlessFacts: 'warn',
    re: /(\b\d+([.,]\d+)?\s?(rb|ribu|jt|juta)\b|\b\d{2,}\s?k\b|gratis ongkir|free ongkir|cashback|potongan harga|harga coret|setengah harga|\bdiskon \d+\s?%?)/i,
    fix: 'Tulis "cek harga terbarunya di keranjang" saja. Harga berubah tiap hari.' },
  // praktik umum TikTok Shop / Shopee: running down other sellers or brands is a policy strike
  { rule: 'menjelekkan merek lain', severity: 'blokir', where: ALL,
    re: /((merek|merk|brand|toko|produk|yang) (lain|sebelah)[^.!?\n]{0,30}\b(jelek|abal|kw|palsu|murahan|ampas|zonk|nipu|penipu|sampah|gak (bagus|awet)))|\b(abal[- ]abal|barang kw|produk palsu)\b/i,
    fix: 'Jangan menjelekkan merek atau toko lain. Ceritakan kelebihan produk ini sendiri.' },
  { rule: 'membandingkan merek', severity: 'peringatan', where: ALL,
    re: /\b((merek|merk|brand|toko) (lain|sebelah)|dibanding(kan)? (merek|merk|brand|toko))\b/i,
    fix: 'Perbandingan dengan merek lain rawan dilaporkan. Bandingkan dengan cara lama kamu saja.' },
  // praktik umum: platform names pull logos into Flow images and read as off-platform selling
  { rule: 'nama platform', severity: 'peringatan', where: VS,
    re: /\b(tiktok|tik tok|shopee|tokopedia|tokped|lazada|instagram|youtube|facebook|whatsapp|amazon|blibli|bukalapak|aliexpress)\b/i,
    fix: 'Ganti dengan "keranjang kuning" atau "link di bawah video". Nama platform bisa muncul jadi logo di Flow.' }
];

// claimFindings() rule → how compliance reports it (ATURAN-AFFILIATE.md 1.1, 1.2, 1.3)
const CLAIM_FIX = [
  [/angka/, 'Angka ini tidak ada di lembar fakta. Hapus, atau pakai angka yang tertulis di halaman produk.'],
  [/harga/, 'Harga tidak disebut di video. Di caption cukup "cek harga terbarunya di keranjang".'],
  [/kelangkaan/, 'Hapus kata stok atau promo. Hanya boleh kalau tertulis di halaman saat dibaca.'],
  [/terlarang/, 'Klaim ini dilarang untuk kategori produk ini. Ceritakan cara pakai atau isi kemasan.']
];

const low = (s) => String(s || '').toLowerCase();
const factsText = (facts) => low([facts && facts.name, facts && facts.variant].concat(((facts && facts.facts) || []).filter((f) => f.src !== 'halaman').map((f) => f.k + ' ' + f.v)).join(' \n '));
const priceText = (facts) => low([facts && facts.price].concat(((facts && facts.facts) || []).filter((f) => f.src === 'halaman').map((f) => f.v)).join(' '));

/** Caption text that is checked: no URLs, no hashtags, no disclosure line (those come from code tables). */
const captionBody = (t) => String(t || '').split('\n').map((l) => l.replace(/https?:\/\/\S+/g, ' ').replace(/(^|\s)#[\p{L}\p{N}_]+/gu, ' ').trim()).join('\n');

const overlaps = (a, b) => { const x = low(a), y = low(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

/**
 * Findings of one line of text. where: 'vo'|'screen'|'caption'; scene: number or label; field: optional ('aksi').
 * facts = buildFacts() result.
 */
export function lineFindings(text, facts, where, scene, field) {
  const t = String(text || '');
  if (!t.trim()) return [];
  const out = [];
  const ft = factsText(facts);
  const pt = priceText(facts);
  // one finding per phrase: a longer, more specific phrase ("59 ribu") replaces a blocking part of it ("59")
  const push = (f) => {
    const g = Object.assign({ where, scene }, field ? { field } : {}, f);
    const k = out.findIndex((o) => overlaps(o.phrase, f.phrase) && (o.rule === f.rule || o.severity === 'blokir'));
    if (k < 0) out.push(g);
    else if (low(f.phrase).length > low(out[k].phrase).length && f.severity === 'blokir') out[k] = g;
  };
  // the scene action is a visual direction: only names that would be drawn matter there
  if (field === 'aksi') {
    const r = RULES.find((x) => x.rule === 'nama platform');
    const m = t.match(r.re);
    if (m) push({ rule: r.rule, phrase: m[0], severity: 'blokir', fix: 'Hapus nama platform dari aksi scene. Flow akan menggambar logonya.' });
    return out;
  }
  // claims outside the fact sheet, from checks.js
  if (facts) {
    const sc = facts.scarcity || /(stok terbatas|promo hari ini|flash sale|limited stock)/i.test(ft);
    for (const c of claimFindings(t, Object.assign({}, facts, { scarcity: sc }))) {
      if (where === 'caption' && /harga/.test(c.rule) && c.phrase && pt.includes(low(c.phrase).replace(/^rp\s?/, ''))) continue;
      push({ rule: 'klaim di luar fakta: ' + c.rule, phrase: c.phrase, severity: 'blokir', fix: (CLAIM_FIX.find(([re]) => re.test(c.rule)) || [, 'Hapus klaim ini atau pakai isi lembar fakta.'])[1] });
    }
  }
  for (const r of RULES) {
    if (!r.where.includes(where)) continue;
    let m = t.match(r.re);
    if (!m) continue;
    // value talk ('hemat'): every price phrase is judged on its own; the first one that is not allowed is the finding
    if (r.rule === 'harga di video' && facts && facts.sales && (facts.sales.style === 'hemat' || facts.sales.style === 'harga')) {
      const okHemat = (ph) => { const nums = [...numbersIn(ph)]; if (/gratis ongkir|free ongkir|cashback/i.test(ph)) return false; return nums.length ? nums.every((n) => (facts.sales.numbers || []).includes(n)) : (!/diskon|potongan|harga coret|setengah harga/i.test(ph) || facts.sales.promo); };
      const bad = [...t.matchAll(new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g'))].find((x) => !okHemat(x[0]));
      if (!bad) continue;
      m = bad;
    }
    const phrase = m[0].trim();
    let severity = r.severity, fix = r.fix;
    const inFacts = ft.includes(low(phrase)) || (where === 'caption' && /harga/.test(r.rule) && pt && pt.includes(low(phrase)));
    // value talk ('hemat'): a price or "murah" in the VO is allowed when it is the price the page showed ("diskon"
    // only when the page showed a struck-out price); any other number stays blocked
    if (inFacts && r.unlessFacts === 'skip') continue;
    if (inFacts && r.unlessFacts === 'warn') { severity = 'peringatan'; fix = 'Tertulis di halaman produk. Sebut sebagai kata penjual ("kata penjualnya ...") dan jangan ditambah.'; }
    push({ rule: r.rule, phrase, severity, fix });
  }
  return out;
}

/** Is a disclosure required for this caption? The setting, or the market table (ATURAN-AFFILIATE.md 8). */
export const disclosureRequired = (settings, item) => !!((settings && settings.disclosure) || (MARKETS[(item && item.market) || (settings && settings.market)] || {}).disclosure);
const HAS_DISCLOSURE = /(#ad\b|#iklan\b|#affiliate\b|link affiliate|affiliate link|#sponsored\b|#paidpartnership\b)/i;

/** Findings of one caption text (caption.txt as it will be saved). */
export function captionFindings(text, facts, opts) {
  const o = opts || {};
  const out = lineFindings(captionBody(text), facts, 'caption', o.platform || 'caption');
  if (o.disclosure && !HAS_DISCLOSURE.test(String(text || ''))) out.push({ rule: 'penanda affiliate belum ada', phrase: '', where: 'caption', scene: o.platform || 'caption', severity: 'blokir', fix: 'Tambahkan "#ad · link affiliate" di caption (layar Gabung). Caption yang dibuat sebelum "Tandai sebagai link affiliate" dinyalakan belum memuatnya.' });
  return out;
}

/**
 * Photos usable as Flow references, the real-photo reveal and the end card (ATURAN-AFFILIATE.md 3.1): never a photo
 * flagged for promo stickers. When every photo is flagged the old fallback stays (all photos), with a warning.
 * photos = item.photos [{ id, clean, why }] → { list, fallback, warning }
 */
export function refPhotos(photos) {
  const all = (photos || []).filter(Boolean);
  const clean = all.filter((p) => p.clean !== false);
  if (clean.length || !all.length) return { list: clean, fallback: false, warning: '' };
  return { list: all, fallback: true, warning: 'Semua foto produk berstiker promo. End card dan reveal memakai foto berstiker. Pilih atau unggah foto bersih di layar Fakta.' };
}

/** Photo findings for the Naskah list (peringatan only: the user can still go on). */
export function photoFindings(item) {
  const r = refPhotos(item && item.photos);
  return r.fallback ? [{ rule: 'foto berstiker promo', phrase: (item.photos || []).map((p) => p.why).filter(Boolean)[0] || '', where: 'screen', scene: 'foto', severity: 'peringatan', fix: 'Pilih foto tanpa stiker di layar Fakta. Flow ikut menyalin tempelan promo.' }] : [];
}

/**
 * Every finding of a script: VO, teks layar and aksi per scene, plus the extra hook versions.
 * script = { scenes: [{ n, vo, screen, action }], hooks: [{ vo, screen }] }
 */
export function scriptFindings(script, facts, made) {
  const out = [];
  for (const s of (script && script.scenes) || []) {
    out.push(...lineFindings(s.vo, facts, 'vo', s.n), ...lineFindings(s.screen, facts, 'screen', s.n), ...lineFindings(s.action, facts, 'screen', s.n, 'aksi'));
  }
  // only the hook versions that will be produced (made = indexes; omitted = all)
  ((script && script.hooks) || []).forEach((h, k) => { if (made && !made.includes(k)) return; const l = 'Hook ' + String.fromCharCode(66 + k); out.push(...lineFindings(h.vo, facts, 'vo', l), ...lineFindings(h.screen, facts, 'screen', l)); });
  return out;
}

/** Hook versions a product will produce: the same rule as hooksToMake in batch.js (per scene format only). */
export const hooksMade = (item, settings) => (item && item.chosenFormat === 'scene' ? ((item.script && item.script.hooks) || []).map((h, k) => k).filter((k) => (item.hookOn ? !!item.hookOn[k] : k < ((settings && settings.hookVariants) || 0))) : []);

/** A short signature of the blocking findings: an override is valid only for the findings the user saw. */
export function signature(findings) {
  const s = findings.filter((f) => f.severity === 'blokir').map((f) => [f.rule, f.where, f.scene, low(f.phrase)].join('|')).sort().join('\n');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return s ? 'k' + h.toString(36) : '';
}

/**
 * The whole compliance state of one product. captions: { platform: { text } } (optional).
 * → { findings, blocked, warned, sig, overridden, ok }
 *   ok = nothing blocking, or the user pressed "Saya sudah cek, lanjutkan" for exactly these findings.
 */
export function checkItem(item, settings, opts) {
  const o = opts || {};
  const findings = item && item.script ? scriptFindings(item.script, item.facts, hooksMade(item, settings)) : [];
  if (o.captions !== false && item && item.captions) {
    const disclosure = disclosureRequired(settings, item);
    for (const [p, c] of Object.entries(item.captions)) if (c && c.text) findings.push(...captionFindings(c.text, item.facts, { platform: p, disclosure }));
  }
  findings.push(...photoFindings(item));
  const blocked = findings.filter((f) => f.severity === 'blokir');
  const sig = signature(findings);
  const overridden = !!sig && item && item.complianceOk === sig;
  return { findings, blocked, warned: findings.filter((f) => f.severity === 'peringatan'), sig, overridden, ok: !blocked.length || overridden };
}

const WHERE = { vo: 'VO', screen: 'teks layar', caption: 'caption' };
/** "scene 2 VO "dijamin"" for messages and the Naskah list. */
export function placeOf(f) {
  const sc = typeof f.scene === 'number' ? 'scene ' + f.scene : String(f.scene || '');
  return (sc ? sc + ' ' : '') + (f.field === 'aksi' ? 'aksi' : WHERE[f.where] || f.where);
}

/** The Indonesian message when a product is stopped. */
export function blockMessage(rep, stage) {
  const b = rep.blocked;
  const first = b.slice(0, 2).map((f) => placeOf(f) + (f.phrase ? ' "' + f.phrase + '"' : '') + ' (' + f.rule + ')').join('; ');
  return 'Kepatuhan Platform menahan ' + (stage || 'produk ini') + ': ' + b.length + ' temuan blokir, ' + first + (b.length > 2 ? ', dan lainnya' : '') + '. Perbaiki di layar Naskah, atau klik "Saya sudah cek, lanjutkan" kalau memang sesuai data.';
}

/** Same rule and text as context.js typeUnsure / TYPE_UNSURE (kept here so this module stays free of the brain). */
export const TYPE_UNSURE = 'Jenis produk belum pasti, cek di Fakta';
export const typeUnsure = (item) => !!(item && item.context && item.context.confidence === 'low' && !item.context.confirmed);

export class ComplianceBlock extends Error { constructor(msg, rep) { super(msg); this.compliance = true; this.report = rep; } }

/**
 * The gate. Throws ComplianceBlock when something blocking is left and the user has not overridden it.
 * stage: 'flow' (script only, before credits) | 'caption' (captions, before files are saved).
 */
export function gate(item, settings, stage) {
  // product type: a low-confidence type (context.js) waits for "Benar" or an edit on the Fakta card before Flow credits
  if (stage !== 'caption' && typeUnsure(item)) throw new ComplianceBlock(TYPE_UNSURE, { findings: [], blocked: [], warned: [], sig: '', overridden: false, ok: false, typeUnsure: true });
  const rep =stage === 'caption' ? checkItem(Object.assign({}, item, { script: null }), settings) : checkItem(item, settings, { captions: false });
  // an override on the Naskah screen covers the script and the captions together
  const full = checkItem(item, settings);
  if (rep.blocked.length && !full.overridden && !(rep.sig && item.complianceOk === rep.sig)) throw new ComplianceBlock(blockMessage(rep, stage === 'caption' ? 'caption' : 'naskah sebelum Flow'), rep);
  return rep;
}
