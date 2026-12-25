// Post Aff: picture posts for Shopee affiliate products, to Facebook Pages and Threads.
// Flow of one run: products from Shopee "Rekomendasi" (filtered by category), from keywords, or from links the user
// pasted → each product page read (facts + main photo) → affiliate links made in the user's Shopee Affiliate account →
// a picture per post made in Google Flow from the product photo ("hook visual") → a caption per post written by the
// brain → the post library. From there posts are scheduled to Facebook Pages (Facebook publishes them) and Threads
// (Affiauto sends them at their time).
// This file holds the parts without browser tabs (tested in node); postaff-run.js does the tab work.
import { slopFindings, claimFindings } from './checks.js';
import { BUY_HERE } from './caption.js';
import { linkLine, LINK_LINE_RE, rolesFor, ROLE_TEXT, REAL_LOOK, slideVariety } from './influencer.js';
import { absentLine } from './partlock.js';
import { storage } from './store.js';

export const KEY = 'postAff';
export const REK_URL = 'https://shopee.co.id/list/Rekomendasi';
export const PRODUCT_COUNTS = [3, 5, 10, 20];
export const CAPTION_COUNTS = [1, 2, 3, 5, 10];
/** Only the user's own Shopee links (no Rekomendasi, no keyword): every pasted link is one product, "Jumlah produk" has no say. */
export const onlyLinks = (cfg) => !!(cfg && cfg.useLinks && !cfg.useRek && !cfg.useKw && cfg.source !== 'tiktok');
/** How many products one run makes: the pasted links when only links are used, else the "Jumlah produk" choice. */
export const productCount = (cfg) => (onlyLinks(cfg) ? Math.max(1, parseLinks(cfg.links).length) : cfg.nProducts);
export const ASPECTS = [['3:4', 'Potret 3:4 (feed)'], ['1:1', 'Kotak 1:1'], ['9:16', 'Story 9:16']];

// category → words in the product name (Shopee's Rekomendasi page has no category filter of its own)
export const CATEGORIES = [
  ['all', 'Semua kategori', null],
  ['fashion-w', 'Fashion wanita', /\b(wanita|cewek|perempuan|ladies|women|dress|gamis|rok|blouse|tunik|kulot|daster|piyama|hijab|jilbab|pashmina|khimar|cardigan|kardigan|outer|bra|legging)\b/i],
  ['fashion-p', 'Fashion pria', /\b(pria|cowok|laki|men\b|kemeja|kaos pria|celana pria|jaket pria|chino|cargo|polo pria|sarung|koko)\b/i],
  ['muslim', 'Busana muslim', /\b(gamis|hijab|jilbab|pashmina|khimar|mukena|koko|sarung|abaya|tunik|syar'?i|bergo)\b/i],
  ['beauty', 'Kecantikan & skincare', /\b(serum|toner|moisturizer|sunscreen|sunblock|facial|wash|cleanser|lipstik|lipstick|lip|cushion|foundation|bedak|maskara|mascara|eyeliner|skincare|masker|body lotion|parfum|perfume|eau de)\b/i],
  ['home', 'Rumah tangga', /\b(rak|organizer|keranjang|tempat|wadah|toples|sapu|pel|lap|gorden|sprei|bed cover|bantal|guling|karpet|keset|dapur|panci|wajan|teflon|pisau|talenan|botol|tumbler|gelas|piring|sendok|lampu|jam dinding|cermin|hanger|gantungan)\b/i],
  ['baby', 'Ibu & bayi', /\b(bayi|baby|anak|balita|popok|diapers|botol susu|dot|stroller|gendongan|mpasi|kids|toddler)\b/i],
  ['gadget', 'Gadget & aksesoris', /\b(earphone|headset|tws|earbuds|charger|kabel|powerbank|power bank|casing|case hp|tempered|holder|tripod|speaker|smartwatch|jam tangan|mouse|keyboard|flashdisk|ssd|lampu ring)\b/i],
  ['food', 'Makanan & minuman', /\b(makanan|snack|camilan|cemilan|keripik|kopi|teh|susu|cokelat|coklat|madu|sambal|bumbu|mie|frozen|minuman)\b/i],
  ['sport', 'Olahraga & outdoor', /\b(olahraga|sport|gym|yoga|matras|dumbbell|sepatu lari|running|sepeda|jersey|raket|bola|outdoor|camping|tenda)\b/i]
];
export const categoryOf = (k) => CATEGORIES.find((c) => c[0] === k) || CATEGORIES[0];

export const GPT_PROMPT = 'bertindaklah sebagai affiliator produk.\nbuatkan {N} caption hook untuk produk ini bahasa natural human sehari hari';
export const DEFAULT_CFG = {
  on: false,            // master switch: the Post Aff screen works only when on
  useRek: true,         // research from Shopee Rekomendasi
  useKw: false,         // research from keywords (Shopee search)
  useLinks: false,      // products from links the user pasted (comma separated)
  category: 'all',
  keywords: '',
  links: '',
  nProducts: 5,
  nCaptions: 3,
  imgPerPost: true,     // every post its own Flow picture (off: one picture per product for all its posts)
  aspect: '3:4',
  withLink: true,       // + link affiliate in the posted caption (off: the caption alone; the link stays in the library)
  source: 'shopee',     // where the products come from: 'shopee' (research / links) | 'tiktok' (the TikTok showcase)
  scPick: [],           // the showcase products ticked for the next run (their Product ID, or name)
  language: '',         // caption language: Indonesia | Malaysia | English ('' = the language in Pengaturan)
  influencer: false,    // Mode influencer: each post = a carousel of 1–5 pictures of the avatar with the product
  avatarId: '',         // the avatar photo (media id)
  slides: 3,            // pictures per carousel (1–5)
  slideText: true,      // a short story line written on each picture
  textFont: 'rubik',    // its font (influencer.js TEXT_FONTS)
  textStyle: 'box',     // box | boxdark | shadow | outline
  textPos: 'top',       // top | middle | bottom
  slideVideo: false,    // the pictures also become one slide video (dots like a photo post): TikTok video, Facebook Reel
  slideHold: 'auto',    // seconds each picture of the slide video stays: 'auto' (long enough to read its line) or 3–6
  toTt: false,          // TikTok photo post (carousel) through TikTok Studio
  ttDraft: false,       // save as a TikTok draft instead of posting / scheduling
  ttSound: true,        // a sound on the TikTok photo post
  ttSoundOwn: false,    // the user's own sound keyword (off = "sound viral", one of the first results at random)
  ttSoundQuery: '',
  capGpt: false,        // captions from ChatGPT web with the user's own prompt (and the product photo), like asking it by hand
  capPrompt: GPT_PROMPT,
  toFb: true,
  toTh: false,
  toFbw: false,         // Facebook Web (the logged-in browser, no token): the post as a video, posted at once
  fbwProduct: false,    // FB Web: "Tambahkan produk" with the affiliate link
  fbwMusic: false,      // FB Web: Facebook's own music on the video (Edit video → Audio)
  fbwMusicOwn: false,   // FB Web music by keyword (off = one of the first suggested songs at random)
  fbwMusicQuery: '',
  toYt: false,          // YouTube Shorts through YouTube Studio (the post as a video)
  toPin: false,         // Pinterest video Pin (title, description, affiliate link)
  pinBoard: '',         // Pinterest board name ('' = the board selected on the page)
  start: '',            // first post time (datetime-local), empty = 30 minutes from now
  gap: 60,              // minutes between posts
  perDay: 6
};

export function normalise(st) {
  const o = st && typeof st === 'object' ? st : {};
  const cfg = Object.assign({}, DEFAULT_CFG, o.cfg || {});
  cfg.nProducts = Math.max(1, Math.min(50, Number(cfg.nProducts) || 5));
  cfg.nCaptions = Math.max(1, Math.min(30, Math.round(Number(cfg.nCaptions)) || 3));
  cfg.gap = Math.max(10, Math.min(1440, Number(cfg.gap) || 60));
  cfg.slides = Math.max(1, Math.min(5, Math.round(Number(cfg.slides)) || 3));
  if (cfg.source !== 'tiktok') cfg.source = 'shopee';
  if (!['rubik', 'bricolage', 'fredoka', 'nunito', 'oswald', 'sniglet', 'lexend', 'inter'].includes(cfg.textFont)) cfg.textFont = 'rubik';
  if (!['box', 'boxdark', 'shadow', 'outline'].includes(cfg.textStyle)) cfg.textStyle = 'box';
  if (!['top', 'middle', 'bottom'].includes(cfg.textPos)) cfg.textPos = 'top';
  if (!Array.isArray(cfg.scPick)) cfg.scPick = [];
  cfg.perDay = Math.max(1, Math.min(48, Number(cfg.perDay) || 6));
  if (!ASPECTS.some((a) => a[0] === cfg.aspect)) cfg.aspect = '3:4';
  if (!String(cfg.capPrompt || '').trim()) cfg.capPrompt = GPT_PROMPT;
  return { cfg, showcase: Array.isArray(o.showcase) ? o.showcase : [], products: Array.isArray(o.products) ? o.products : [], posts: Array.isArray(o.posts) ? o.posts : [], history: Array.isArray(o.history) ? o.history.slice(-2000) : [] };
}
export async function load() { try { const r = await storage.get(KEY); return normalise(r[KEY]); } catch (e) { return normalise(null); } }
export async function save(st) { await storage.set({ [KEY]: normalise(st) }); }

/** Shopee product key ("s<shop>.<item>") of a product URL, '' when it is not one. */
export function shopeeKey(url) {
  const m = String(url || '').match(/-i\.(\d+)\.(\d+)/) || String(url || '').match(/\/product\/(\d+)\/(\d+)/);
  return m ? 's' + m[1] + '.' + m[2] : '';
}
const isShortShopee = (u) => /^https?:\/\/(s\.shopee\.(co\.id|com\.my)|shope\.ee|id\.shp\.ee)\//i.test(u);

/** Links the user pasted, separated by commas, spaces or new lines → unique Shopee product / short links. */
export function parseLinks(text) {
  const out = [], seen = new Set();
  for (let u of String(text || '').split(/[\s,;]+/)) {
    u = u.trim().replace(/[)\].]+$/, '');
    if (!u) continue;
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    const k = shopeeKey(u) || (isShortShopee(u) ? u : '');
    if (!k || seen.has(k)) continue;
    seen.add(k); out.push(u);
  }
  return out;
}
export const keywordList = (text) => [...new Set(String(text || '').split(/[,\n;]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 10);

/** Does a product name match a keyword? Every word of the keyword (3+ letters) must be in the name. */
export function kwMatch(name, kw) {
  const norm = (t) => ' ' + String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
  const n = norm(name);
  const words = norm(kw).trim().split(' ').filter((w) => w.length >= 3);
  if (!words.length) return true;
  return words.every((w) => n.includes(' ' + w) || n.includes(w + ' '));
}

/**
 * Cards read from Rekomendasi/search: only Shopee products, not posted before, best first.
 * Keyword cards (c.kw) come first, taken in turn from each keyword, and must carry the keyword's words in their name
 * (Shopee mixes ads and loosely related items into a search). The category filter is for Rekomendasi cards only.
 */
export function pickProducts(cards, cfg, history, n) {
  const re = cfg.useRek === false ? null : categoryOf(cfg.category)[2];
  const seen = new Set(history || []);
  const score = (c) => soldNum(c.soldText) * (Number(String(c.ratingText || '').replace(',', '.')) || 4.5);
  const best = (list) => list.slice().sort((a, z) => score(z) - score(a));
  const out = [], keys = new Set();
  const take = (c) => {
    const k = shopeeKey(c.url);
    // a link the user pasted is always used, even when it was posted before (the history only filters research)
    if (!k || keys.has(k) || (seen.has(k) && !c.fromLink)) return false;
    keys.add(k); out.push(Object.assign({ key: k }, c));
    return true;
  };
  // keyword cards: per keyword, the ones whose name matches; round robin so every keyword gets its share
  const kws = [...new Set(cards.filter((c) => c.kw).map((c) => c.kw))];
  const queues = kws.map((kw) => best(cards.filter((c) => c.kw === kw && kwMatch(c.name, kw))));
  for (let more = true; more && out.length < n;) {
    more = false;
    for (const q of queues) {
      while (q.length && out.length < n) { more = true; if (take(q.shift())) break; }
    }
  }
  // then Rekomendasi (and any other source) cards of the chosen category
  for (const c of best(cards.filter((x) => !x.kw))) {
    if (out.length >= n) break;
    if (re && !c.fromLink && !re.test(c.name || '')) continue;
    take(c);
  }
  return out;
}
export function soldNum(t) {
  const m = String(t || '').toLowerCase().replace(',', '.').match(/(\d+(?:\.\d+)?)\s*(rb|k|jt|ribu|juta)?/);
  if (!m) return 1;
  const n = Number(m[1]) * ({ rb: 1e3, k: 1e3, ribu: 1e3, jt: 1e6, juta: 1e6 }[m[2]] || 1);
  return Math.max(1, n);
}

// ---------- picture ("hook visual") ----------
// every post of a product gets another everyday moment, so the feed never shows the same picture twice: a photo a
// buyer took at home or outside, the product part of their day (never a product shot for an advert)
const SCENES = [
  'on the bed next to a phone and a phone charger, photographed quickly from above with the ordinary bedroom light, the sheet a bit wrinkled',
  'being used by an Indonesian person in a real home (ceramic floor, standing fan, curtains), only hands or part of the body in frame, caught mid-moment',
  'just taken out of its shipping bag on the floor or a low table, the torn grey shipping bag and receipt next to it, evening lamp light',
  'on a cluttered desk or shelf where it is actually kept, between everyday things (a glass, a notebook, cables)',
  'in a hand at a warung, minimarket or on a motorbike seat outside, daylight, an ordinary street behind',
  'worn or used by an Indonesian woman in her 20s doing something else (on the phone, tidying up), she does not look at the camera, face natural without heavy makeup',
  'on a car seat or in a tote bag on the way somewhere, quick phone photo',
  'on a terrace or by an open window in the late afternoon, a plant pot and a cup of tea nearby'
];
export function imagePrompt(product, k, aspect, seed) {
  const name = String((product.facts && product.facts.name) || product.name || 'the product').slice(0, 140);
  const scene = SCENES[(Math.abs(hash(product.key || name)) + k) % SCENES.length];
  // a different hand/body gesture and camera angle each picture (a person in the frame never stands the same way)
  const v = slideVariety([{ scene }], seed != null ? seed : Math.floor(Math.random() * 2 ** 31))[0];
  return [
    'A real photo from the camera roll of an ordinary buyer, posted to social media. The product is EXACTLY the one in the reference photo: same shape, colours, pattern, logo and packaging, and the same parts and closure (zipper or not, buttons or snaps, pockets, hood, sleeves, straps) as the photo shows. Do not redesign it and never add a part the reference photo does not show.',
    'Product: ' + name + '.',
    absentLine({ name, facts: [{ k: 'Deskripsi', v: String((product.facts && product.facts.text) || '').slice(0, 1500) }] }, product.notes),
    'Moment: the product ' + scene + '.',
    'If a person or hands are in the frame: ' + v.gesture + ' (hands: ' + v.hand + '). Camera: ' + v.camera + '.',
    REAL_LOOK,
    'The product is in focus and easy to recognise, but it is part of the scene (not centred like a catalogue photo, not glowing, not floating).',
    'No text, no captions, no price tags, no watermark, no logo that is not on the real product, no extra hands or fingers.',
    'Aspect ratio ' + (aspect || '3:4') + '.'
  ].filter(Boolean).join('\n');
}
export const hash = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0; return h; };

// ---------- caption ----------
// The voice the user asked for (their own ChatGPT example): one warm, first-person line about how the item fits into
// their day, an emoji right after it, then what the item is like in plain words, sometimes a soft "cek dulu deh".
// Each post a different mood (angle). The style examples are for ANOTHER product, so the brain copies the voice and
// never the lines.
// The voice the user asked for (their own example): an influencer typing fast about a thing they use, e.g.
// "gilaaaa parfum ini awet banget ga ekspect kirain wanginya ga tahan lama, udah di cuci juga baju tetep wangi, aku
// beli pas ada diskon". A spontaneous reaction, what they expected vs what happened, a small proof from daily use,
// how they got it. Each post a different mood (angle). The examples are ANOTHER product: the brain copies the voice only.
const ANGLES = [
  'ternyata lebih bagus dari dugaan (kirain…, ternyata…)',
  'reaksi pertama pas paketnya dateng dan dibuka',
  'udah dipake beberapa kali, ini kesan jujurnya',
  'awalnya ragu beli online, ternyata aman',
  'barang yang sekarang selalu kebawa atau kepake tiap hari',
  'momen kecil sehari-hari pas lagi pake barangnya',
  'detail kecil yang bikin seneng (dari FACTS)',
  'beli buat diri sendiri setelah lama kepengen',
  'dibandingin sama barang lama yang dulu dipake',
  'jawab pertanyaan yang sering ditanya temen soal barang ini'
];
const STYLE_EXAMPLES = [
  'gilaaa botol ini dinginnya awet banget 😭 kirain cuma tahan bentar, ternyata pas pulang kerja es batunya masih ada. aku belinya pas lagi diskon kemarin',
  'jujur awalnya ragu beli sandal online, takut kekecilan 🙈 eh pas dateng pas banget di kaki, udah kupake ke pasar sama jalan sore juga masih enak',
  'ga ekspect serum segini teksturnya ringan bgt, ga lengket pas siang. udah kupake tiap pagi sebelum kerja dan betah',
  'baru sadar tiap keluar rumah pasti bawa tas ini terus wkwk. dompet, hp, botol minum, kipas masih muat semua'
];
// the same voice in the three caption languages: typed like a real person, never shop or translated language
const VOICE = {
  Indonesia: {
    who: 'Kamu influencer/affiliator orang Indonesia yang udah beli dan pakai barang ini. Kamu ngetik caption sendiri di HP, kayak cerita ke followers atau teman, BUKAN iklan dan bukan copywriting.',
    lang: 'Bahasa: bahasa chat sehari-hari, boleh huruf kecil di awal, boleh singkatan wajar (ga, udah, bgt, kirain, tetep, pas, kayanya, wkwk) dan huruf dipanjangin sekali (gilaaa) secukupnya, kalimat boleh disambung koma kayak orang ngetik cepat. Hindari bahasa toko dan bahasa terjemahan: "produk ini", "dilengkapi", "terbuat dari", "memiliki", "sangat cocok", "berkualitas tinggi", "premium", "tampil percaya diri", "teman setia", "pilihan tepat", "solusi", "wajib punya", "dijamin", "the best", "game changer", "worth it banget", "bikin hidup lebih mudah", "yuk checkout", "buruan".',
    soft: '("kayanya masih diskon deh", "yang penasaran cek aja")',
    examples: STYLE_EXAMPLES,
    story: ['main ke pantai baiknya pake baju yang tipis?', 'aku pake baju agak tebel ini tapi nyaman, pake kerudung juga', 'sumpah ga nyesel beli baju ini sih', 'bahannya enak pas lagi terik atau pas dingin', 'untung belinya pas ada diskon']
  },
  Malaysia: {
    who: 'Kau influencer/affiliate orang Malaysia yang dah beli dan guna barang ni. Kau taip caption sendiri kat phone, macam cerita kat followers atau kawan, BUKAN iklan.',
    lang: 'Bahasa: Melayu Malaysia gaya chat harian, boleh huruf kecil, singkatan biasa (tak, dah, je, la, kan, tau, gila lah) secukupnya. Bukan bahasa Indonesia: tulis "tak" bukan "nggak", "selesa" bukan "nyaman", "kasut" bukan "sepatu", "beg" bukan "tas", "ingatkan" bukan "kirain". Elak bahasa kedai dan terjemahan: "produk ini", "dilengkapi dengan", "berkualiti tinggi", "sangat sesuai untuk", "pilihan terbaik", "wajib ada", "dijamin".',
    soft: '("rasanya masih ada diskaun", "yang nak tahu cek je")',
    examples: ['gila lah botol ni sejuk lama sangat 😭 ingatkan sekejap je, rupanya ais masih ada masa balik kerja. aku beli masa tengah diskaun hari tu', 'jujur mula-mula ragu nak beli selipar online, takut kecik 🙈 sekali sampai ngam je kat kaki, dah pakai pergi pasar pun selesa', 'tak sangka serum ni tekstur dia ringan, tak melekit langsung tengah hari. dah pakai tiap pagi sebelum kerja'],
    story: ['pergi pantai patut pakai baju nipis ke?', 'aku pakai baju tebal sikit ni tapi selesa, dengan tudung sekali', 'serius tak menyesal beli baju ni', 'kain dia sedap masa panas terik atau masa sejuk', 'untung beli masa ada diskaun']
  },
  English: {
    who: 'You are an influencer/affiliate creator who bought and uses this thing. You type the caption yourself on your phone, like telling your followers or a friend, NOT an ad and not copywriting.',
    lang: 'Language: casual texting English, lowercase is fine, contractions, a stretched word once in a while (sooo, okayyy), lines joined with commas like typing fast. Avoid shop and AI words: "this product", "features", "high-quality", "premium", "must-have", "game changer", "elevate", "seamless", "perfect for everyone", "look no further", "you won\'t regret".',
    soft: '("pretty sure it\'s still on sale", "if you\'re curious have a look")',
    examples: ['okayyy this bottle keeps stuff cold way longer than i thought 😭 figured it would last a bit, the ice was still there when i got home. grabbed it on sale too', 'was so unsure about buying sandals online, thought they\'d be too small 🙈 they fit perfectly, wore them to the market and on my evening walk already', 'did not expect a serum like this to feel so light, zero stickiness even midday. i use it every morning before work now'],
    story: ['going to the beach in thin clothes only?', 'wore this slightly thicker top and it still felt comfy, with my hijab too', 'honestly no regrets buying this', 'the fabric feels nice in the hot sun or when it gets chilly', 'so lucky i got it on sale']
  }
};
/**
 * The Post Aff voice for a caption written in two parts (title = first line, detail = the rest): the video script
 * and the own-video caption use it, so every caption of the extension sounds like the influencer typing it.
 * src = the name of the fact block in that prompt (FACTS, DESCRIPTION), sale = where a discount may come from.
 */
export function captionVoice(language, src = 'FACTS', sale = 'FACTS') {
  const V = VOICE[language] || VOICE.Indonesia;
  const slang = { Indonesia: 'chat words like ga, udah, bgt, kirain, tetep, wkwk are fine', Malaysia: 'chat words like tak, dah, je, la, kan are fine (Malaysian, never Indonesian)', English: 'lowercase, contractions, a stretched word now and then' }[language] || '';
  return [
    'CAPTION VOICE (caption.title + caption.detail): an influencer who bought and uses it, typing on their phone to followers, NOT an ad; ' + slang + ' (only in the caption, never in vo).',
    'title = a spontaneous reaction or honest admission ("gilaaa", "jujur", "ga ekspect", "baru sadar", "awalnya ragu" or the same in the caption language) with the product type in plain words, max 12 words, at most one emoji at its end, a different opening from the hook. detail = 1-3 short sentences: expected vs what happened ("kirain…, ternyata…") or an everyday moment using it; a proof from use only when ' + src + ' say it; it may end softly ' + V.soft + '; a discount only when ' + sale + ' show one. Together 18-50 words, no feature list, no shop words, nothing invented, no hashtags or links (added after).',
    'Caption style examples (other products, copy the voice, never the lines): ' + JSON.stringify(V.examples.slice(0, 2))
  ].join('\n');
}
export const langOf = (cfg, settings) => (['Indonesia', 'Malaysia', 'English'].includes(cfg && cfg.language) ? cfg.language : ['Indonesia', 'Malaysia', 'English'].includes(settings && settings.language) ? settings.language : 'Indonesia');

/** System prompt of the caption brain. o = { language, slides (number of pictures in Mode influencer, 0 = off) } */
const POST_TITLE_RULE = '"title" di TIAP post = judul post itu sendiri (dipakai di Pinterest, YouTube, dan daftar post), BUKAN nama produk: sebuah hook 4–10 kata dalam bahasa caption yang bikin orang berhenti scroll, misalnya pertanyaan yang relate, pengakuan jujur, atau situasi sehari-hari yang nyambung dengan angle post itu. Sebut jenis barangnya dengan kata biasa supaya tetap ketemu di pencarian. Tiap post judulnya beda, dengan kata pertama yang beda, dan jangan sama dengan kalimat pertama caption. Tanpa emoji, tanpa hashtag, tanpa kata jualan (promo, diskon, murah, termurah, viral, COD, ongkir), tanpa janji atau angka yang tidak ada di FACTS.';
const TITLE_RULE = '"product" = nama produk ditulis ulang: ambil KATA KUNCI UTAMA saja (jenis barangnya + 1–3 ciri utama atau merek yang tertulis di FACTS.name), 3–7 kata, bahasa sehari-hari yang rapi. Buang kata jualan dan kata kunci tambahan (COD, murah, promo, diskon, terlaris, viral, ready stok, original, premium, gratis ongkir, bisa pilih, varian, size, kode, tahun, kata yang diulang). Jangan menambah kata yang tidak ada di FACTS, tanpa emoji, tanpa tanda kurung.';
export function captionSystem(o = {}) {
  const V = VOICE[o.language] || VOICE.Indonesia;
  const n = Number(o.slides) || 0;
  const rules = [
    V.who + ' Captionnya buat Facebook, Threads dan TikTok.',
    'Tulis N post untuk SATU produk. "text" tiap post = caption 2–4 kalimat pendek, 18–50 kata, kayak status orang beneran:',
    '1) buka dengan reaksi spontan atau pengakuan jujur (contoh: "gilaaa", "jujur", "ga ekspect", "sumpah", "baru sadar", "awalnya ragu"), ganti-ganti tiap post, bukan deskripsi produk. Boleh SATU emoji di akhir kalimat pertama, total emoji maksimal 2.',
    '2) lalu dugaan vs kenyataan ("kirain…, ternyata…") atau momen pakai sehari-hari (ke kantor, di rumah, pas hujan, pas jalan).',
    '3) bukti kecil dari pemakaian HANYA kalau tertulis di FACTS (deskripsi atau ulasan pembeli). Kalau FACTS tidak menyebut hasilnya, ceritakan momen pakainya saja tanpa klaim hasil.',
    '4) boleh ditutup cerita belinya atau ajakan santai ' + V.soft + ', tidak wajib, jangan sama di tiap caption. Diskon HANYA kalau FACTS.discount = true.',
    'Jangan rapi kayak copywriting, jangan deretan fitur, jangan kata promosi. Kalau dibaca harus kedengeran kayak orang ngetik sendiri.',
    'Contoh GAYA (produk lain, jangan disalin): ' + JSON.stringify(V.examples)
  ];
  if (n) rules.push(
    'MODE INFLUENCER: tiap post adalah carousel ' + n + ' foto kamu sendiri bareng produknya, urutan peran foto ada di "slidePlan". Tambah "slides": tepat ' + n + ' kalimat, satu per foto, urut sesuai slidePlan.',
    'Tiap kalimat slide: orang pertama, obrolan sehari-hari, maks 12 kata, tanpa emoji, tanpa hashtag, tanpa link. Semua slide nyambung jadi SATU cerita: foto 1 = hook (pertanyaan atau situasi yang relate, bikin orang penasaran geser), lalu lagi pakai barangnya, kesan jujur, detail yang terasa (HANYA dari FACTS), dan penutup santai.',
    'Contoh alur cerita 5 foto (produk fashion lain, contoh gaya saja, jangan disalin): ' + JSON.stringify(V.story),
    'Soal diskon atau harga: sebut diskon HANYA kalau FACTS.discount = true. Kalau tidak, penutupnya kesan atau ajakan santai, bukan diskon.',
    'Caption "text" nyambung dengan cerita slide-nya (jangan mengulang kalimat slide persis).'
  );
  rules.push(
    'Tiap post pakai angle yang berbeda (ada di "angles"). Kata pertama tiap caption harus beda. Jangan ulang pola kalimat antar post, dan jangan mirip hooksUsedBefore.',
    V.lang,
    'Jangan mengarang: tanpa angka, ukuran, bahan, harga, atau hasil yang tidak ada di FACTS. Tanpa "termurah", "100%", "pasti", "viral".',
    'Tanpa hashtag, tanpa link, tanpa "link di bio"/"cek keranjang" (baris link affiliate ditambahkan sesudah teksmu).',
    TITLE_RULE,
    POST_TITLE_RULE,
    'Balas JSON saja: {"product":"nama produk singkat","posts":[{"angle":"label 2–4 kata","title":"judul hook post ini","text":"caption"' + (n ? ',"slides":["kalimat foto 1", "…"]' : '') + '}]}'
  );
  return rules.join('\n');
}
/** ChatGPT web mode: the user's own prompt word for word ({N} = number of captions), the product name and shop text,
 *  and only the answer format added, the way they would ask ChatGPT by hand with the product photo attached. */
export function gptCaptionAsk(product, n, prompt, used) {
  const f = product.facts || {};
  const ask = String(prompt || GPT_PROMPT).replace(/\{N\}/g, n);
  return {
    system: 'Balas dengan JSON saja, tanpa teks lain: {"product":"nama produk singkat","posts":[{"angle":"label 2-4 kata","title":"judul hook post ini","text":"caption lengkap"}]}. Tepat ' + n + ' caption. ' + TITLE_RULE + ' ' + POST_TITLE_RULE + ' Tanpa hashtag dan tanpa link (link affiliate ditambahkan sesudahnya). Jangan mengarang angka, bahan, atau hasil yang tidak ada di info produk.',
    user: ask + (/\d/.test(ask) ? '' : ' (' + n + ' caption)') + '\n\nProduk: ' + (f.name || product.name) + (product.priceText ? '\nHarga: ' + product.priceText : '') +
      '\nInfo dari toko:\n' + String(f.text || '').slice(0, 1500) + ((used || []).length ? '\n\nJangan mirip hook yang sudah pernah dipakai: ' + used.slice(-15).join(' | ') : '')
  };
}
export function captionUser(product, n, used, o = {}) {
  const f = product.facts || {};
  const r = Math.abs(hash(product.key || product.name));
  return JSON.stringify({
    N: n,
    language: o.language || 'Indonesia',
    ...(o.slides ? { slidePlan: rolesFor(o.slides).map((x) => ROLE_TEXT[x] || x) } : {}),
    angles: ANGLES.map((_, i) => ANGLES[(i + r) % ANGLES.length]).slice(0, Math.min(ANGLES.length, Math.max(n, 1) + 2)),
    FACTS: { name: f.name || product.name, discount: !!product.discount, price: f.price || product.priceText || '', sold: product.soldText || f.sold || '', rating: product.ratingText || f.rating || '', text: String(f.text || '').slice(0, 1800) },
    hooksUsedBefore: (used || []).slice(-30)
  });
}
const EMOJI = /\p{Extended_Pictographic}/gu;
const SHOP_WORDS = /(^|[^\p{L}])(produk ini|dilengkapi|terbuat dari|memiliki|sangat cocok|cocok untuk semua|anda|hadir dengan|didesain|dirancang)(?=$|[^\p{L}])/iu;
/** The first sentence (up to its emoji or . ! ?) = the hook shown in the library; the rest = body. */
export function splitCaption(text) {
  const t = clean(text);
  const m = t.match(/^(.+?(?:[.!?…]+(?:\s*\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*)?|\p{Extended_Pictographic}[\uFE0F\u200D\p{Extended_Pictographic}]*))\s+(.+)$/u);
  return m ? { hook: m[1].trim(), body: m[2].trim() } : { hook: t, body: '' };
}
/** The brain's answer → [{ angle, hook, body, text, findings }] (max n). Older answers with hook/body still read. */
export function readCaptions(data, product, n, used, slides) {
  const list = (data && (data.posts || data.captions)) || [];
  const facts = product.factsCheck || { numbers: [], text: '' };
  const before = new Set((used || []).map((h) => plainStart(h)));
  const out = [];
  const firsts = new Set();
  for (const x of list) {
    const text = clean(x && (x.text || [x.hook, x.body].filter(Boolean).join(' ')));
    if (!text) continue;
    const { hook, body } = splitCaption(text);
    const first = plainStart(text).split(' ')[0];
    const words = text.replace(EMOJI, '').split(/\s+/).filter(Boolean).length;
    const findings = [...slopFindings(text), ...safeClaims(text, facts)];
    const shop = text.match(SHOP_WORDS); if (shop) findings.push({ rule: 'bahasa toko, ceritakan pengalamanmu', phrase: shop[0].trim() });
    if (/#|https?:\/\//.test(text)) findings.push({ rule: 'hashtag atau link di caption', phrase: '#' });
    if ((text.match(EMOJI) || []).length > 2) findings.push({ rule: 'emoji kebanyakan', phrase: (text.match(EMOJI) || []).join('') });
    if (words < 12 || words > 60) findings.push({ rule: words < 12 ? 'caption terlalu pendek' : 'caption terlalu panjang', phrase: words + ' kata' });
    if (firsts.has(first)) findings.push({ rule: 'caption diawali kata yang sama', phrase: first });
    if (before.has(plainStart(hook))) findings.push({ rule: 'hook sudah dipakai di post lama', phrase: hook });
    firsts.add(first);
    let lines;
    if (slides) {
      lines = (Array.isArray(x.slides) ? x.slides : []).map((l) => clean(l).replace(EMOJI, '').replace(/#\S+/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, slides);
      if (lines.length < slides) {
        // the brain left some picture lines out: fill them from the hook and the caption sentences (short), so every
        // picture still gets its text when "Teks di gambar" is on
        const short = (t) => { const w = clean(t).replace(EMOJI, '').replace(/#\S+|https?:\/\/\S+/g, '').replace(/[.!?…]+$/, '').replace(/\s+/g, ' ').trim().split(' '); return w.length > 10 ? w.slice(0, 9).join(' ') + '…' : w.join(' '); };
        const pool = String(text).split(/(?<=[.!?…])\s+|\s+(?=\p{Extended_Pictographic})|(?<=\p{Extended_Pictographic})\s+/u).map(short).filter((t) => t && !lines.includes(t));
        while (lines.length < slides && pool.length) lines.push(pool.shift());
      }
      for (const l of lines) {
        if (l.split(' ').length > 14) findings.push({ rule: 'teks gambar terlalu panjang', phrase: l });
        for (const f of slopFindings(l)) findings.push(f);
        if (!product.discount && /diskon|diskaun|discount|on sale|promo/i.test(l)) findings.push({ rule: 'diskon disebut padahal toko tidak menampilkan diskon', phrase: l });
      }
    }
    const title = postTitle(x && (x.title || x.judul), hook, out.map((o) => o.title), product);
    out.push(Object.assign({ angle: clean(x.angle), title, hook, body, text, findings }, lines ? { slides: lines } : {}));
    if (out.length >= n) break;
  }
  return out;
}
// ---------- post title ----------
const POST_JUNK = /(^|[^\p{L}])(promo|diskon|murah|termurah|viral|cod|ongkir|gratis|terlaris|bestseller|100%|dijamin|pasti)(?=$|[^\p{L}])/iu;
const short = (t, n) => { const w = clean(t).replace(EMOJI, '').replace(/#\S+|https?:\/\/\S+/g, '').replace(/[.…,;:]+$/, '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean); return w.length > n ? w.slice(0, n).join(' ') + '…' : w.join(' '); };
/**
 * The title of ONE post: a hook (the brain's "title" of that post), different from the other posts of the product.
 * Kept when it is 3–12 words, has no sales words, links or hashtags and repeats no other post's opening; otherwise the
 * post's own first sentence (its hook), so two posts of one product never carry the same title.
 */
export function postTitle(raw, hook, others, product) {
  const t = clean(raw).replace(EMOJI, '').replace(/[#"“”]/g, '').replace(/\s+/g, ' ').trim();
  const words = t.split(' ').filter(Boolean);
  const taken = new Set((others || []).map((o) => plainStart(o)));
  const firstTaken = new Set((others || []).map((o) => plainStart(o).split(' ')[0]));
  const name = plainStart(cleanTitle(((product || {}).facts || {}).name || (product || {}).name));
  const ok = words.length >= 3 && words.length <= 12 && t.length <= 90 && !/https?:|www\./i.test(t) && !POST_JUNK.test(t) &&
    !taken.has(plainStart(t)) && !firstTaken.has(plainStart(t).split(' ')[0]) && plainStart(t) !== plainStart(hook) && plainStart(t) !== name;
  if (ok) return t.charAt(0).toUpperCase() + t.slice(1);
  const h = short(hook, 10);
  return h ? h.charAt(0).toUpperCase() + h.slice(1) : t;
}
// ---------- product title ----------
// shop titles are stuffed with sales words and search keywords: these never belong in a post title
const TITLE_JUNK = /^(cod|murah|termurah|promo|diskon|sale|flash|terlaris|best ?seller|bestseller|laris|viral|hits|kekinian|trend(y|ing)?|ready|stok|stock|readystock|original|ori|asli|100%?|premium|import|impor|grosir|ecer|gratis|ongkir|free|bonus|new|baru|terbaru|realpic|real|pic|bisa|pilih|varian|warna|size|ukuran|all|jumbo|bigsize|termurah|kualitas|high|quality|super|kekinian|mewah|elegan|simple|cantik|lucu|keren|terbaik|official|store|shop|toko|seller|garansi|resmi|kirim|hari|ini|cepat|langsung|dan|&|\+|\/|untuk|buat|dengan|yg|yang|n|x|ss|pcs|pc|20\d\d)$/i;
/** A short title from the shop's long one, without the AI: brackets and sales words out, the first 6 meaningful words. */
export function cleanTitle(name) {
  const t = String(name || '').replace(/[\[\(【{][^\]\)】}]*[\]\)】}]/g, ' ').replace(EMOJI, ' ').replace(/[|•·,;:!?"“”*#~_=]+/g, ' ').replace(/\s+/g, ' ').trim();
  const out = [], seen = new Set();
  for (const w of t.split(' ')) {
    const k = w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, '');
    if (!k || seen.has(k)) continue;
    if (TITLE_JUNK.test(k)) continue;
    seen.add(k); out.push(w.replace(/^[-.]+|[-.]+$/g, ''));
    if (out.length >= 6) break;
  }
  const s = out.filter(Boolean).join(' ').slice(0, 60).trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : String(name || '').slice(0, 60);
}
/** The brain's rewritten title, kept only when it is short, clean and made of words from the shop title/description
 *  (nothing invented); otherwise the plain cleanup of the shop title. */
export function readTitle(data, product) {
  const f = (product && product.facts) || {};
  const src = (String(f.name || product.name || '') + ' ' + String(f.text || '')).toLowerCase();
  const t = clean(data && (data.product || data.productTitle || data.title || data.judul)).replace(EMOJI, '').replace(/[#"“”]/g, '').replace(/\s+/g, ' ').trim();
  const words = t.split(' ').filter(Boolean);
  const known = words.filter((w) => src.includes(w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, ''))).length;
  const junk = words.filter((w) => /^(cod|murah|termurah|promo|diskon|terlaris|viral|ready|gratis|ongkir|bestseller)$/i.test(w.replace(/[^\p{L}]/gu, ''))).length;
  if (words.length >= 2 && words.length <= 8 && t.length <= 70 && !junk && known >= Math.ceil(words.length * 0.6)) return t;
  return cleanTitle(f.name || product.name);
}
/** The title a post shows and sends (Pinterest, YouTube, the library card). */
export const titleOf = (p) => String((p && (p.title || (p.name && cleanTitle(p.name)))) || '');

const plainStart = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 5).join(' ');
const safeClaims = (t, facts) => { try { return claimFindings(t, facts); } catch (e) { return []; } };
const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^["“]|["”]$/g, '').trim();

/** The text that goes out: the caption, with or without its affiliate link line (switch "withLink"). */
export function postText(post, withLink) {
  const t = String(post && post.caption || '');
  // with the link on, the affiliate link is always in the text that goes out (also when the caption was edited and
  // its "Beli di sini" line removed, or the link was made after the caption)
  if (withLink !== false) { const link = String(post && post.link || ''); return link && !t.includes(link) ? t.replace(/\s+$/, '') + '\n\n' + (post.language ? linkLine(post.language, post.sale, post.id) : BUY_HERE.Indonesia) + ' ' + link : t; }
  const link = String(post.link || '');
  return t.split('\n').filter((l) => !(link && l.includes(link)) && !LINK_LINE_RE.test(l) && !/https?:\/\/\S*(shopee|shope\.ee)/i.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** Caption as posted: hook, body, then the affiliate link (Facebook and Threads both allow a clickable link). */
export function finalCaption(c, link, language, sale, seed) {
  const lines = [c.text || [c.hook, c.body].filter(Boolean).join(' ')];
  // an everyday line in front of the link ("Cek diskonnya di sini:" only when the shop shows a discount)
  if (link) lines.push('', (seed != null || sale != null ? linkLine(language || 'Indonesia', sale, seed) : (BUY_HERE[language || 'Indonesia'] || BUY_HERE.Indonesia)) + ' ' + link);
  return lines.join('\n');
}

// ---------- library / schedule ----------
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
/** A post can be sent to a platform when it has a picture and was not already sent there (a failed one can retry). */
// Facebook status lives on the post (post.fb); Threads status lives in its own storage key (TH_KEY: { postId: rec })
// because the service worker writes it while the panel may be saving the library
export const TH_KEY = 'postAffTh';
export async function loadTh() { try { const r = await storage.get(TH_KEY); return r[TH_KEY] && typeof r[TH_KEY] === 'object' ? r[TH_KEY] : {}; } catch (e) { return {}; } }
/** Change Threads records in one read-modify-write. fn(map) edits the map. */
export async function editTh(fn) { const m = await loadTh(); fn(m); await storage.set({ [TH_KEY]: m }); return m; }
export function canSend(post, to, th) {
  const s = to === 'th' ? (th || {})[post.id] : ['tt', 'fbw', 'yt', 'pin'].includes(to) ? post && post[to] : post && post.fb;
  return !!(post && post.imageId) && (!s || s.state === 'gagal');
}
/** Threads posts whose time has come (sent by the service worker). th = Threads map. */
export function threadsDue(st, th, now) {
  return st.posts.filter((p) => th[p.id] && th[p.id].state === 'terjadwal' && th[p.id].at <= now);
}
export const nextThreadsAt = (th) => Math.min(...Object.values(th || {}).filter((r) => r && r.state === 'terjadwal').map((r) => r.at), Infinity);

/** Times for n posts: start, then every gap minutes, at most perDay a day (the next day restarts at the start hour). */
export function planTimes(n, startMs, gapMin, perDay) {
  const out = [];
  const start = new Date(startMs);
  let day = 0, k = 0;
  for (let i = 0; i < n; i++) {
    if (k >= perDay) { day++; k = 0; }
    const t = new Date(start.getTime());
    t.setDate(start.getDate() + day);
    out.push(t.getTime() + k * gapMin * 60000);
    k++;
  }
  return out;
}
export const STATE_TEXT = { terjadwal: 'terjadwal', diposting: 'sudah tayang', gagal: 'gagal', mengirim: 'mengirim…', draf: 'tersimpan di draf' };
