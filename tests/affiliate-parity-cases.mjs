// Parity cases for the Affiliate knowledge modules (docs/rencana-affiliate.md, 7).
// Usage: node tests/affiliate-parity-cases.mjs <folder with the knowledge modules>
// Prints one JSON object: every case's output (or its error). tests/affiliate-parity.cjs runs it on
// src/affiliate/knowledge and compares with tests/fixtures/affiliate/parity.json, the output of Flowpilot's own modules,
// adopted from Affiauto v10 with Flowpilot's wanted differences (docs/rencana-affiliate.md, 3.1). Make it again only for a
// change of the prompts that is meant: node --no-warnings tests/affiliate-parity-cases.mjs src/affiliate/knowledge > …/parity.json
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '');
const lib = (name) => import(pathToFileURL(path.join(dir, name + '.js')).href);

// deterministic runs: the same "random" numbers and clock on both sides
let seed = 20261220;
Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const FIXED_NOW = 1797700000000;
Date.now = () => FIXED_NOW;

const fixtures = new URL('./fixtures/affiliate/', import.meta.url);
const snap = JSON.parse(readFileSync(new URL('text-prompts.json', fixtures), 'utf8'));

const [txt, facts, checks, compliance, caption, script, fp, context, angles, stage, postaff, influencer, sales, partlock, speech, guard, amazon, my] =
  await Promise.all(['txt', 'facts', 'checks', 'compliance', 'caption', 'script', 'flowprompts', 'context', 'angles', 'stage', 'postaff', 'influencer', 'sales', 'partlock', 'speech', 'video-guard', 'amazon', 'bahasa-my'].map(lib));

const out = {};
const run = (key, fn) => {
  try { const v = fn(); out[key] = v === undefined ? null : JSON.parse(JSON.stringify(v)); }
  catch (e) { out[key] = { error: String(e && e.message || e) }; }
};

const products = {
  rak: snap.input.d,
  serum: { url: 'https://shopee.co.id/serum-i.1.2', site: 'shopee', name: 'Serum Wajah Niacinamide 10% Brightening 20ml BPOM', description: 'Isi 20 ml\nKandungan: niacinamide 10%, zinc 1%\nCara pakai: teteskan 2-3 tetes pada wajah bersih pagi dan malam\nMencerahkan kulit kusam dalam 7 hari', specs: [['Merek', 'Glowy'], ['Volume', '20 ml']], variants: ['20ml'], images: [], price: 'Rp49.000', features: [] },
  earbud: { url: 'https://www.tokopedia.com/x/earbud', site: 'tokopedia', name: 'TWS Earbuds Bluetooth 5.3 ANC Low Latency Gaming', description: 'Bluetooth 5.3\nBaterai 400 mAh case, 40 jam pemakaian\nANC -25 dB\nIsi paket: earbud, case, kabel USB-C, buku manual', specs: [['Merek', 'Sonik'], ['Garansi', '6 bulan']], variants: ['Hitam', 'Putih'], images: [], price: 'Rp159.000', features: ['ANC'] },
  keripik: { url: 'https://shopee.co.id/keripik-i.3.4', site: 'shopee', name: 'Keripik Singkong Pedas Daun Jeruk 250gr Halal', description: 'Berat 250 gram\nKomposisi: singkong, minyak sawit, cabai, daun jeruk, garam\nTahan 3 bulan\nSertifikat halal MUI', specs: [['Merek', 'Kriuk'], ['Berat', '250 g']], variants: ['Pedas', 'Original'], images: [], price: 'Rp18.500', features: [] },
};
const raw = snap.input.raw;
const notes = snap.input.notes;

// the snapshot itself (Affiauto core.mjs): text prompts without a context
{
  const sf = facts.buildFacts(snap.input.d);
  const ssc = script.normaliseScript(raw, sf, { duration: 20, platform: 'tiktok', language: 'Indonesia' });
  run('snapshot', () => ({
    img: fp.imagePrompt(sf, ssc.scenes[2], { notes }),
    imgDna: fp.imagePrompt(sf, ssc.scenes[0], { talent: 'dna' }),
    vid: fp.videoPrompt(sf, ssc.scenes[3], {}),
    sheet: fp.sheetPrompt(sf, ssc.scenes.slice(0, 3), { all: ssc.scenes, part: 1, of: 2, notes, angle: 'detail', hookType: 'masalah' }),
    part: fp.partVideoPrompt(sf, ssc.scenes.slice(0, 3), { max: 10, speak: true }),
  }));
}

for (const [name, d] of Object.entries(products)) {
  const f = facts.buildFacts(d);
  const k = (s) => name + '.' + s;
  run(k('facts'), () => f);
  run(k('shortName'), () => facts.shortName(d.name));
  run(k('mask'), () => facts.maskModifiers(d.name));
  run(k('sensitiveKind'), () => facts.sensitiveKind(d.name));
  run(k('numbers'), () => facts.numbersIn(d.description));
  run(k('factsText'), () => facts.factsText(f));
  const ctx = context.fallbackContext(f, notes);
  run(k('context'), () => ctx);
  run(k('contextText'), () => context.contextText(ctx));
  run(k('angles'), () => facts.availableAngles(f, ctx));
  run(k('autoAngles'), () => angles.autoAngles(f, ctx));
  run(k('autoFormat'), () => facts.autoFormat(f, ctx, {}));
  run(k('hashtags'), () => caption.hashtags(f, {}));
  run(k('absentLine'), () => partlock.absentLine(f, notes));
  run(k('realSize'), () => fp.realSize(f));
  run(k('productLock'), () => fp.productLock(f, notes));
  for (const language of ['Indonesia', 'Malaysia', 'English']) {
    run(k('userPrompt.' + language), () => script.userPrompt(f, { duration: 20, platform: 'tiktok', language, angle: 'auto', context: ctx }));
  }
  const sc = script.normaliseScript(raw, f, { duration: 20, platform: 'both', language: 'Indonesia', context: ctx });
  run(k('script'), () => sc);
  run(k('checkScript'), () => checks.checkScript(sc, f, null, ctx));
  run(k('timeline'), () => fp.timeline(sc.scenes));
  run(k('planParts'), () => fp.planParts(sc.scenes, { max: 10 }));
  run(k('cost'), () => ['scene', 'sequence', 'full'].map((format) => fp.costOf(format, sc.scenes, 1, 0, 2)));
  for (const format of ['json', 'text']) {
    for (const talent of ['hands', 'dna']) {
      run(k(`image.${format}.${talent}`), () => sc.scenes.map((s) => fp.imagePrompt(f, s, { format, talent, context: ctx, notes, language: 'Indonesia' })));
    }
    run(k('video.' + format), () => sc.scenes.map((s) => fp.videoPrompt(f, s, { format, context: ctx, notes, language: 'Indonesia' })));
    run(k('sheet.' + format), () => fp.sheetPrompt(f, sc.scenes.slice(0, 3), { all: sc.scenes, part: 1, of: 2, notes, format, context: ctx }));
    run(k('partVideo.' + format), () => fp.partVideoPrompt(f, sc.scenes.slice(0, 3), { max: 10, speak: true, format, context: ctx }));
  }
  for (const angle of ['auto', ...angles.ANGLE_KEYS]) run(k('stage.' + angle), () => stage.stageFor(angle, ctx, {}));
  run(k('caption'), () => caption.buildCaption(f, { caption: 'Rak ini bikin lorong rapi.', hashtags: ['#rakSepatu'] }, { platform: 'tiktok', language: 'Indonesia', link: 'https://s.shopee.co.id/abc', market: 'ID' }));
  run(k('captionFindings'), () => compliance.captionFindings('Dijamin 100% menyembuhkan jerawat permanen! Stok terbatas hari ini.', f, {}));
  run(k('scriptFindings'), () => compliance.scriptFindings(sc, f, 0));
  run(k('sales'), () => sales.salesOf({ salesTalk: 'auto' }, { facts: f }));
  run(k('postaffImage'), () => [0, 1, 2].map((i) => postaff.imagePrompt({ name: d.name, facts: f, photo: '' }, i, '3:4', 7)));
  run(k('postaffUser'), () => postaff.captionUser({ name: d.name, facts: f, link: 'https://s.shopee.co.id/abc' }, 3, [], {}));
  run(k('slidePlan'), () => influencer.slidePlan({ name: d.name, facts: f }, 3, 11));
  run(k('slidePrompts'), () => influencer.slidePlan({ name: d.name, facts: f }, 3, 11).map((slide, i) => influencer.slidePrompt({ name: d.name, facts: f }, slide, i, 3, '3:4', 0)));
}

run('slop', () => ['Produk ini adalah game changer yang wajib kamu punya!', 'Rak besi 5 susun, tinggi 120 cm.', 'Tidak hanya rapi, tapi juga elegan dan modern.', 'Rasakan sensasi luar biasa yang tak terlupakan.'].map((t) => checks.slopFindings(t)));
run('claims', () => ['Tahan sampai 50 kg dan anti karat.', 'Ukurannya 120 cm, muat 15 pasang.'].map((t) => checks.claimFindings(t, facts.buildFacts(products.rak))));
run('screenText', () => checks.screenTextFindings('Rak sepatu besi 5 susun paling murah sedunia', 'Akhirnya aku pasang rak ini.'));
run('rhythm', () => checks.rhythmFindings(['Ini rak.', 'Ini rak besi.', 'Ini rak besi lima susun yang bikin lorong rapi banget tiap hari.']));
run('txt', () => txt.parseTxt('# daftar\nhttps://shopee.co.id/a-i.1.2 | https://s.shopee.co.id/x | demo | 20 | en | per-scene\nhttps://shopee.co.id/a-i.1.2?utm=1\nhttps://www.tokopedia.com/toko/b, https://m.tokopedia.com/toko/b/\nbukan link\nhttps://shopee.co.id/c-i.5.6 | | unboxing | 15 | id | full | video=3'));
run('txtSummary', () => txt.summaryLine(txt.parseTxt('https://shopee.co.id/a-i.1.2\nhttps://shopee.co.id/b-i.3.4')));
run('productKey', () => ['https://m.shopee.co.id/a-i.1.2?x=1', 'https://www.tokopedia.com/toko/b/', 'https://tokopedia.com/toko/b'].map((u) => txt.productKey(u)));
run('cta', () => ['tiktok', 'shopee', 'reels', 'shorts'].flatMap((p) => ['Indonesia', 'Malaysia', 'English'].map((l) => [caption.ctaFor(p, l), ...caption.CTA_ORDER.map((s) => caption.spokenCta(p, l, s, ''))])));
run('ctaPick', () => [1, 2, 3, 4, 5, 6, 7].map((n) => caption.pickCtaStyle('rotate', n, n > 1 ? caption.CTA_ORDER[(n - 2) % 6] : null)));
run('safeAction', () => ['pour the liquid into a glass', 'fold the cloth', 'open the seal', 'apply the cream on the face', 'assemble the parts', 'spin the product in the air', 'hold it up'].map((a) => fp.safeAction(a)));
run('guard', () => fp.timeline ? guard.guardVideoPrompt('whip pan to the shelf, then a time-lapse of hours later, the text animates', {}) : null);
run('speech', () => [speech.terbilang(125), speech.terbilang(2026), speech.speakable('Harga Rp89.000, isi 5 pcs, 120 x 45 cm', 'Indonesia'), speech.speechStyle('Malaysia')]);
run('amazon', () => [amazon.asinOf('https://www.amazon.com/dp/B0ABCDEF12?ref=x'), amazon.amazonLink('https://www.amazon.com/dp/B0ABCDEF12', 'tokoku-20')]);
run('malay', () => my.toMalay('Linknya di keranjang kuning ya, cek sekarang juga.'));
run('postaffLinks', () => postaff.parseLinks('https://shopee.co.id/a-i.1.2, shope.ee/xyz https://shopee.co.id/a-i.1.2?x=1 ; id.shp.ee/abc'));
run('postaffPick', () => postaff.pickProducts([
  { name: 'Dress wanita piyama satin', url: 'https://shopee.co.id/a-i.1.2', soldText: '10RB+ terjual', ratingText: '4,9' },
  { name: 'Kemeja pria flanel', url: 'https://shopee.co.id/b-i.3.4', soldText: '2RB+ terjual', ratingText: '4,7' },
  { name: 'Rok plisket wanita', url: 'https://shopee.co.id/c-i.5.6', soldText: '500 terjual', ratingText: '4,8' },
], postaff.normalise({ cfg: { useRek: true, category: 'fashion-w' } }).cfg, [], 2));
run('postaffSystem', () => postaff.captionSystem({ language: 'Indonesia' }));
run('defaultCfg', () => postaff.DEFAULT_CFG);
run('angleInfo', () => angles.ANGLE_INFO);
run('scriptSystem', () => ['Indonesia', 'Malaysia', 'English'].map((l) => script.systemPrompt(l)));

process.stdout.write(JSON.stringify(out));
