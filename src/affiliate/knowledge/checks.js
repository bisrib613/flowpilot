// Text checks run by the extension (doc 2.2, 2.3, 4.2): AI slop patterns, claims outside the fact sheet, category
// rules, rhythm, and repetition across a batch. Every finding names the rule and the phrase, so the rewrite request
// to the text AI can say exactly what to change.
import { numbersIn, FORBIDDEN } from './facts.js';

const SLOP = [
  ['kosakata iklan', /\b(berkualitas tinggi|kualitas premium|terbuat dari bahan pilihan|bahan pilihan|cocok untuk semua kalangan|longgar buat semua|cocok buat semua(nya| orang)?|bahan \w+ premium|\w+ premium|harga terjangkau|wajib punya|wajib banget punya|recommended banget|dijamin|terbaik di kelasnya|must have|game ?changer|life ?saver)\b/i],
  ['kosakata AI', /\b(memanfaatkan|mengoptimalkan|optimal|signifikan|krusial|inovatif|solusi praktis|sangat membantu|tidak dapat dipungkiri|tak dapat dipungkiri|esensial|komprehensif|holistik|revolusioner|menghadirkan|menyoroti|menggarisbawahi|memfasilitasi|mewujudkan|mengakselerasi|mengimplementasikan|transformatif|substansial|sinergi|sinergis|ekosistem|lanskap|merupakan|elevate|seamless|effortless|unlock|elevating)\b/i],
  // written-Indonesian connectors and padding nobody says in a voice note (anti-ai-slop standard, Indonesian tells)
  ['penghubung pengisi', /\b(selain itu|di sisi lain|lebih lanjut|dengan demikian|oleh karena itu|sehubungan dengan|adapun|yang mana)\b/i],
  ['kata pengembung', /\b(sangat penting|tentunya|pada dasarnya|sejatinya|pada hakikatnya|secara signifikan|kelas dunia|tak terelakkan|sudah sepatutnya)\b/i],
  ['CTA klise', /(yuk simak|tunggu apa lagi|jangan sampai ketinggalan|buruan sebelum kehabisan|langsung checkout sekarang juga|checkout sekarang juga|segera dapatkan|dapatkan sekarang|don'?t miss out|what are you waiting for)/i],
  ['keaslian dipamerkan', /(^|[\s,.!?])(jujur aja|jujur ya|jujur banget|terus terang|no debat|honestly|to be honest|not sponsored)(?=[\s,.!?]|$)/i],
  ['contrast framing', /(bukan (cuma|hanya|sekadar) [^.,!?]{1,40},? (tapi|tetapi|melainkan)|ini bukan sekadar|bukan [^.,!?]{1,30}, (tapi|melainkan) |bukan soal [^.,!?]{1,30}, (tapi|melainkan|ini soal)|pertanyaannya bukan|not just [^.,!?]{1,30}, (it'?s|but))/i],
  ['tanya-jawab sendiri', /(^|[.!?]\s+)(hasilnya|solusinya|jawabannya|rahasianya|kenapa|alasannya|the result|the answer|why)\?\s+\S/i],
  ['hook generik', /(stop scroll|kamu harus tahu ini|siapa yang relate|wait for it|tunggu sampai akhir|you need this|guys,? lihat ini)/i],
  // talking on camera (podcast, interview, seminar, UGC/Review with a face): the tells of a dialogue an AI wrote
  ['basa-basi dialog', /(wah,? (menarik|keren|mantap)( banget| sekali)?|pertanyaan (yang )?bagus|betul sekali|tepat sekali|benar sekali|setuju banget|setuju sekali|great question|good question|that'?s a great point|absolutely right|nah,? itu dia|makasih (udah|sudah) nanya|terima kasih atas pertanyaannya|kamu (bener|benar) banget)/i],
  ['pembuka acara', /(selamat (pagi|siang|sore|malam),? (semuanya|semua|teman-teman|bapak|ibu)|(hari ini|pada kesempatan (ini|kali ini)),? (kita|saya|aku) (akan|mau) (membahas|bahas|ngebahas|ngobrolin)|bapak ibu sekalian|terima kasih atas waktunya|boleh minta waktunya|apa pendapat (kamu|anda|kakak) (tentang|soal|mengenai)|bisa (ceritakan|diceritakan|cerita) sedikit|welcome back to|today we('| a)re (going to )?talk)/i],
  // the stock lines of affiliate copy an AI reaches for when it has nothing concrete to say (any product, any video)
  ['klise jualan', /(^|[^\p{L}])(siap menemani|menemani (hari|hari-hari|aktivitas|harimu|tidurmu)|teman setia|sahabat (terbaik|setia)|pilihan (yang )?(tepat|terbaik|cerdas)|solusi (yang )?(tepat|terbaik|cerdas)|tampil (lebih )?(percaya diri|pede|stylish|kece|maksimal|menawan)|makin (kece|stylish|pede|percaya diri|menawan)|kece badai|auto (cakep|cantik|ganteng|rapi|kece|glowing|wangi|pede)|level up|upgrade (penampilan|gaya|outfit|look)|outfit andalan|item andalan|nyaman banget dipakai|nyaman dipakai seharian|bikin betah|the best banget|juara banget|kualitas (juara|sultan|bintang lima)|sekelas (mall|butik|branded)|gak bakal nyesel|dijamin puas|tidak akan menyesal|serasa (sultan|di hotel)|bikin (hari|harimu) (makin|lebih))(?=$|[^\p{L}])/iu],
  // the stock line of a format step (GRWM scripts all said these): rewritten from the product and the story
  ['kalimat template', /(^|[^\p{L}])(rapi(kan|in) rambut( dulu)?|rambut (aku |ku)?(kurapikan|dirapikan|dirapiin|rapiin|aku ikat|kuikat|diikat) dulu|kurapikan dulu|look-?nya jadi( nih)?|look jadi|kelihatan rapi|keliatan rapi|temenin aku (siap|siap-siap|prepare)|simpan buat ide( outfit)?|pas dipakai ngikutin badan|bikin tampilan (kelihatan |keliatan |jadi )?(rapi|fresh|kece))(?=$|[^\p{L}])/iu],
  ['elaborasi titik dua', /(^|[.!?]\s+|^\s*)(intinya|hasilnya|kesimpulannya|singkatnya|pokoknya|faktanya|rahasianya|kuncinya|the point|bottom line|the result)\s*:/i],
  ['frasa template AI',/(^|[^\p{L}])(bayangkan( kalau| jika)?|nah,? ini dia|inilah (dia|jawabannya|solusinya)|ini dia solusinya|bikin hidup( jadi)? lebih (mudah|praktis|gampang)|hidup jadi lebih (mudah|praktis)|ternyata eh ternyata|worth it banget|beneran (ngebantu|membantu) banget|si produk ini|produk satu ini|imagine (if|a))(?=$|[^\p{L}])/iu]
];

// a whole line that is only a reaction ("Oh, gitu?", "Terus gimana?", "Wah, serius?"): a 4-second clip that says nothing
const FILLER = new Set(['oh', 'wah', 'hmm', 'iya', 'ya', 'oke', 'ok', 'masa', 'sih', 'serius', 'terus', 'gimana', 'gitu', 'begitu', 'beneran', 'kok', 'ah', 'eh', 'nah', 'loh', 'lho', 'bener', 'tuh', 'lalu', 'trus', 'jadi', 'wow', 'really', 'okay', 'so', 'then', 'what', 'how', 'right', 'seriously']);
const PARTICLE = /(^|[^\p{L}])(sih|kan|dong|nah|loh|lho|deh|tuh)(?=$|[^\p{L}])/iu;
// the example lines of the angle prompts (angles.js) show a shape; copied word for word they are the same in every video
const EXAMPLE_COPY = /(air garam sama air panas|banyak laundry yang gitu|noda kuning di kerah gimana|aslinya segede apa sih|dibantu gimana maksudnya|makanya aku bantu pakai|masa tumbuh anak itu ngaruh|itu yang kamu bawa apa|siapa yang di rumah sering|dua kali sehari\? itu rutin banget|yang kamu pegang itu buat apa|ada yang tiap pagi|hujan turun pas aku masih di jalan|badanku nggak kedinginan sama sekali)/i;
const plain = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Lines that read as translated, or as the wrong language for the market (script.language). → [{ rule, phrase }] */
const LANG_RULES = {
  Indonesia: [['gaya deskripsi toko, ucapkan seperti orang ngomong', /(^|[^\p{L}])(produk ini|hadir dengan|dirancang (untuk|khusus|dengan)|diformulasikan|memberikan (rasa|kesan|hasil|perlindungan|kenyamanan)|menjadikan(nya)? (lebih|semakin)|sangat (cocok|pas) (untuk|buat|bagi)|cocok (untuk|bagi) (anda|kamu yang))(?=$|[^\p{L}])/iu],
    ['bahasa terjemahan (kaku)', /(^|[^\p{L}])(anda|ini adalah|adalah sebuah|merupakan sebuah|dapat digunakan|dapat membantu|di mana kamu)(?=$|[^\p{L}])/iu]],
  Malaysia: [['gaya deskripsi kedai, cerita pengalaman sendiri', /(^|[^\p{L}])(produk ini|dilengkapi dengan|hadir dengan|direka (khas )?(untuk|dengan)|diformulasikan|memberikan (rasa|keselesaan|perlindungan|hasil))(?=$|[^\p{L}])/iu],
    ['kata Indonesia di naskah Malaysia', /(^|[^\p{L}])(gak|nggak|ngga|banget|udah|bikin|dong|sih|kok|aja|gimana|kayak|kalian|keren|nih|cuman)(?=$|[^\p{L}])/iu],
    ['bahasa terjemahan (kaku)', /(^|[^\p{L}])(anda|ini adalah|adalah sebuah|diperbuat daripada|boleh digunakan untuk|sangat sesuai untuk)(?=$|[^\p{L}])/iu]],
  English: [['shop-listing wording, tell your own experience', /(this product|is (specially )?designed (to|for)|is equipped with|features an? |made (from|of) high|crafted (from|with)|provides? (you with|comfort|protection)|perfect for (anyone|those|people) who)/i],
    ['Indonesian word in an English script', /(^|[^\p{L}])(banget|sih|dong|aja|gak|nggak|nih|loh|kok|yuk|kak)(?=$|[^\p{L}])/iu],
    ['translated English (stiff)', /(very useful (for|to)|this product is very|can be used (for|to)|practical and efficient|suitable for all|very suitable|make your life easier)/i]]
};
export function langFindings(text, language) {
  const out = [];
  for (const [rule, re] of LANG_RULES[language] || []) { const m = String(text || '').match(re); if (m) out.push({ rule, phrase: m[0].replace(/^[^\p{L}]+/u, '').trim() }); }
  return out;
}

/**
 * Lines copied from the shop listing: 5 or more words in a row that also stand in the fact sheet (the product name
 * itself is not a copy). The seller's copy read aloud is the stiff, written voice of a listing. → [{ rule, phrase }]
 */
const COPY_RUN = 5;
const grams = (t, n) => { const w = plain(t).split(' ').filter(Boolean); const out = []; for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(' ')); return out; };
export function copyFindings(text, facts) {
  if (!facts || !text) return [];
  const name = new Set([facts.name, facts.shortName].flatMap((x) => grams(x, COPY_RUN)));
  const sheet = new Set((facts.facts || []).flatMap((f) => grams(f.v, COPY_RUN)).filter((g) => !name.has(g)));
  if (!sheet.size) return [];
  const hit = grams(text, COPY_RUN).find((g) => sheet.has(g));
  return hit ? [{ rule: 'kalimat toko disalin, ucapkan dengan kata sendiri', phrase: hit }] : [];
}

/**
 * How the spoken lines of one script sound together → [{ n, rule, phrase }]: a line that is only a reaction, a line
 * said twice, the same first word on 3+ lines, a particle on every line, a question that repeats the other speaker,
 * an example line of the prompt copied word for word.
 */
export function talkFindings(scenes) {
  const out = [];
  const list = (scenes || []).map((s, i) => ({ n: i + 1, s, t: plain(s.vo) })).filter((x) => x.t && x.s.fn !== 'cta');
  const seen = new Map(), firsts = new Map();
  list.forEach((x, k) => {
    const w = x.t.split(' ');
    if (w.length <= 3 && w.every((y) => FILLER.has(y))) out.push({ n: x.n, rule: 'reaksi kosong: tambah hal konkret dari kalimat sebelumnya', phrase: x.s.vo });
    if (seen.has(x.t)) out.push({ n: x.n, rule: 'baris sama dengan scene ' + seen.get(x.t), phrase: x.s.vo });
    else seen.set(x.t, x.n);
    const f = w[0];
    firsts.set(f, (firsts.get(f) || 0) + 1);
    const ask = /\?\s*$/.test(String(x.s.vo).trim());
    if (k > 0 && ask && x.s.speaker && x.s.speaker !== list[k - 1].s.speaker) {
      if (/^(oh |jadi |maksudnya )/.test(x.t) && /( ya| gitu| kan)$/.test(x.t)) out.push({ n: x.n, rule: 'gema: mengulang kalimat lawan bicara, tanya hal baru', phrase: x.s.vo });
    }
    const m = String(x.s.vo).match(EXAMPLE_COPY);
    if (m) out.push({ n: x.n, rule: 'contoh dari prompt disalin, tulis dengan kata sendiri', phrase: m[0] });
  });
  if (false) out.push({ n: list[list.length - 1].n, rule: 'partikel (sih/kan/dong/nah) di setiap baris, pakai di separuh baris saja', phrase: (String(list[list.length - 1].s.vo).match(PARTICLE) || [''])[0].trim() });
  return out;
}

const sentences = (t) => String(t || '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
const words = (s) => s.split(/\s+/).filter(Boolean);

/** Three short sentences in a row with the same opening word or shape ("Gak ribet. Gak mahal. Gak makan tempat."). */
function staccato(text) {
  const ss = sentences(text);
  for (let i = 0; i + 2 < ss.length; i++) {
    const a = ss.slice(i, i + 3);
    if (a.every((s) => words(s).length <= 4)) {
      const first = a.map((s) => words(s)[0].toLowerCase());
      if (first[0] === first[1] && first[1] === first[2]) return a.join(' ');
    }
  }
  return null;
}

/** → [{ rule, phrase }] */
export function slopFindings(text) {
  const out = [];
  for (const [rule, re] of SLOP) { const m = String(text || '').match(re); if (m) out.push({ rule, phrase: m[0].trim() }); }
  const st = staccato(text);
  if (st) out.push({ rule: 'triplet staccato', phrase: st });
  if (/—/.test(text || '')) out.push({ rule: 'em-dash', phrase: '—' });
  return out;
}

/**
 * Claims the fact sheet does not carry: numbers that are not in the facts, the price, scarcity words, and the
 * category's forbidden phrases. facts = buildFacts() result. → [{ rule, phrase }]
 */
export function claimFindings(text, facts) {
  const out = [];
  const t = String(text || '');
  // value talk ('hemat'): the price, the price before the discount and the sold count read from the page count as facts
  const hemat = !!(facts.sales && (facts.sales.style === 'hemat' || facts.sales.style === 'harga'));
  const known = new Set((facts.numbers || []).concat(hemat ? facts.sales.numbers || [] : []));
  for (const m of t.matchAll(/\d+(?:[.,]\d+)*\s*(%|cm|mm|m\b|ml|l\b|liter|gram|gr|g\b|kg|watt|w\b|mah|jam|menit|hari|tahun|pcs|x\b|susun|lapis|in 1|inci|inch)?/gi)) {
    const n = [...numbersIn(m[0])][0];
    if (n === undefined) continue;
    // small counts spoken as part of a sentence ("satu", "2 kali") are fine; measured values must be in the facts
    if (!m[1] && Number(n) <= 3) continue;
    if (!known.has(n)) out.push({ rule: 'angka di luar fakta', phrase: m[0].trim() });
  }
  if (!hemat && /\b(rp\s?\d|\$\s?\d|rm\s?\d|harga(nya)? (cuma|hanya|cuman)|diskon \d+|cuma \d+ ?(rb|ribu|k)\b)/i.test(t)) out.push({ rule: 'harga disebut', phrase: (t.match(/\b(rp\s?[\d.,]+|\$\s?[\d.,]+|rm\s?[\d.,]+|harga(nya)? (cuma|hanya|cuman)|diskon \d+%?|cuma \d+ ?(rb|ribu|k))/i) || [''])[0] });
  if (!facts.scarcity && /\b(stok terbatas|promo hari ini|flash sale|limited stock|sisa \d+)\b/i.test(t)) out.push({ rule: 'kelangkaan dibuat-buat', phrase: t.match(/\b(stok terbatas|promo hari ini|flash sale|limited stock|sisa \d+)\b/i)[0] });
  for (const re of FORBIDDEN[facts.sensitive] || []) { const m = t.match(re); if (m) out.push({ rule: 'klaim terlarang (' + facts.sensitive + ')', phrase: m[0] }); }
  return out;
}

// a line that says the opposite of the fact sheet (the "honest weakness" made up: "agak manis" for a low-sugar milk)
const OPPOSITE = [
  [/\b(manis|kemanisan)\b/i, /rendah gula|less sugar|low sugar|tanpa (tambahan )?gula|no (added )?sugar|sugar ?free|bebas gula/i, 'rendah gula'],
  [/\bberminyak\b/i, /oil.?free|bebas minyak|tidak berminyak|non.?comedogenic|matte/i, 'tidak berminyak'],
  [/\blengket\b/i, /tidak lengket|non.?sticky|anti.?lengket|cepat meresap/i, 'tidak lengket'],
  [/\b(bau|amis|apek)\b/i, /tidak bau|tanpa bau|odou?rless|anti.?bau|\bwangi\b/i, 'tidak bau'],
  [/\b(perih|panas di kulit|bikin iritasi)\b/i, /tidak perih|non.?irritating|hypoallergenic|untuk kulit sensitif|sensitive skin/i, 'tidak perih / kulit sensitif'],
  [/\b(berat|bikin berat)\b(?! ?(badan|\d))/i, /\bringan\b|lightweight|\blight ?weight\b/i, 'ringan'],
  [/\b(berisik|bising)\b/i, /senyap|silent|tidak berisik|low noise|quiet/i, 'senyap'],
  [/\bmudah (rusak|patah|robek)\b/i, /anti (pecah|patah)|kuat|tahan (lama|banting)|durable/i, 'kuat']
];
export function contradictFindings(text, facts) {
  const t = String(text || '');
  const sheet = [facts.name, ...(facts.facts || []).map((f) => f.k + ' ' + f.v)].join(' ');
  const out = [];
  for (const [said, fact, label] of OPPOSITE) {
    const m = t.match(said);
    if (!m || !fact.test(sheet)) continue;
    // "tidak lengket", "nggak manis", "anti bau" agree with the sheet
    if (new RegExp('\\b(tidak|nggak|ngga|gak|enggak|bukan|anti|tanpa|kurang|rendah)\\s+(\\S+\\s+)?' + m[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(t)) continue;
    out.push({ rule: 'bertentangan dengan fakta (' + label + ')', phrase: m[0] });
  }
  return out;
}

/** Rhythm of a whole VO: max 16 words per scene line, and at least one short and one longer sentence. */
export function rhythmFindings(lines) {
  const out = [];
  lines.forEach((l, i) => { const n = words(l || '').length; if (n > 16) out.push({ rule: 'terlalu panjang (' + n + ' kata)', phrase: 'scene ' + (i + 1) }); });
  const lens = lines.flatMap((l) => sentences(l).map((s) => words(s).length));
  if (lens.length >= 4 && !lens.some((n) => n <= 6)) out.push({ rule: 'ritme seragam', phrase: 'tidak ada kalimat pendek' });
  return out;
}

/** Screen text: 2–4 words and not a copy of the scene's VO. */
export function screenTextFindings(text, vo) {
  const n = words(text || '').length;
  const out = [];
  if (n < 2 || n > 4) out.push({ rule: 'teks layar ' + n + ' kata', phrase: text || '(kosong)' });
  const a = String(text || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (a && String(vo || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').includes(a) && n > 2) out.push({ rule: 'teks layar sama dengan VO', phrase: text });
  return out;
}

/** Opening and closing must differ from the previous video in the batch (doc 2.2). prev = one earlier script or a list;
 * an earlier video of the SAME product (sibling: true) must also use another hook type. */
/**
 * There are 5 hook types: with 6–30 videos of one product they cycle. A hook type only has to differ from the last
 * HOOK_WINDOW videos of the product (never two neighbours alike); the opening words still differ from every video.
 */
export const HOOK_WINDOW = 4;
export const nearOf = (list) => list.filter((p) => !p.sibling).concat(list.filter((p) => p.sibling).slice(-HOOK_WINDOW));
/**
 * Lines said in earlier videos (any product, kept in storage): a scene line that is the same sentence again, or the
 * same sentence with a word or two swapped, is sent back. → [{ n, rule, phrase }]
 */
const lineWords = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
export function usedLineFindings(scenes, used) {
  if (!used || !used.length) return [];
  const old = used.map((u) => { const w = lineWords(u); return { key: w.join(' '), set: new Set(w), n: w.length }; }).filter((x) => x.n >= 3);
  const out = [];
  (scenes || []).forEach((sc, i) => {
    const w = lineWords(sc.vo);
    if (w.length < 3) return;
    const key = w.join(' '), set = new Set(w);
    const hit = old.find((o) => {
      if (o.key === key) return true;
      if (w.length < 5 || o.n < 5) return false;
      let both = 0; for (const x of set) if (o.set.has(x)) both++;
      return both / (set.size + o.set.size - both) >= 0.7;
    });
    if (hit) out.push({ n: i + 1, rule: 'kalimat sudah dipakai di video sebelumnya, tulis kalimat baru dari yang tampil di scene ini', phrase: sc.vo });
  });
  return out;
}

// ---------- videos with no voice (ASMR, spill, Try-on / Flat lay / Mirror Selfie with Talking / VO off) ----------
const TALKING = /(^|[^\p{L}])(talk(s|ing)?|speak(s|ing)?|says?|saying|lip ?sync\w*|mouth(s|ing)?|narrat\w*|bicara|berbicara|ngomong|mengucap\w*|menjelaskan|sambil bilang)(?=$|[^\p{L}])/iu;
const STILL = /(^|[^\p{L}])(holding|holds|hold|standing|stands|sitting|sits|posing still|diam|memegang|pegang|berdiri|duduk|menghadap)(?=$|[^\p{L}])/iu;
const MOVE = /(^|[^\p{L}])(turn\w*|spin\w*|twirl\w*|step\w*|walk\w*|lift\w*|rais\w*|pull\w*|slid\w*|glid\w*|open\w*|unfold\w*|fold\w*|press\w*|tap\w*|smooth\w*|brush\w*|run\w*|swing\w*|bounc\w*|lean\w*|reach\w*|zip\w*|button\w*|ti(e|es|ed|ing)|roll\w*|pour\w*|shak\w*|drop\w*|plac\w*|put\w*|sets?|tuck\w*|adjust\w*|flip\w*|rotat\w*|tilt\w*|push\w*|zoom\w*|pan(s|ning)?|dolly|mov\w*|cut\w*|peel\w*|tear\w*|unbox\w*|sway\w*|wip\w*|spray\w*|dab\w*|pat(s|ted|ting)?|swip\w*|bring\w*|clos\w*|show\w*|reveal\w*|lower\w*|draw\w*|squeez\w*|stretch\w*|wav\w*|nod\w*|point\w*|touch\w*|stroke\w*|sweep\w*|half turn|putar\w*|berputar|memutar|melangkah|langkah|mengangkat|angkat|diangkat|menarik|tarik|ditarik|membuka|buka|dibuka|melipat|lipat|dilipat|menekan|tekan|merapikan|rapikan|mengusap|usap|mengayun\w*|membungkuk|meraih|memasang|pasang|menyemprot\w*|menepuk|menunjuk\w*|tunjuk|mendekat\w*|menjauh|menggeser|geser|menuang|mengocok|menaruh|taruh|meletakkan|membalik|balik|dibalik|mengibas\w*|bergoyang|berjalan|menyentuh|sentuh|mengancing\w*|menutup|tutup|memotong|merobek|menyusuri|mengeluarkan|keluarkan|memasukkan|mengikat|menyibak|melepas|menggulung|menurunkan|mengelus|menyisipkan|menjentik\w*)(?=$|[^\p{L}])/iu;
const wordSet = (t) => new Set(String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter((w) => w.length > 2));
/**
 * A video with no voice sells by movement: no scene where somebody talks, no still shot ("holding the product") with
 * no move in it, no move used twice. The closing shot is
 * left to its own rules. → findings on the scene action (field aksi).
 */
export function motionFindings(scenes) {
  const out = [];
  const list = (scenes || []).map((s, i) => ({ s, n: i + 1, w: wordSet(s.action) }));
  list.forEach(({ s, n, w }) => {
    const a = String(s.action || '');
    if (!a.trim()) { if (s.fn !== 'cta') out.push({ n, field: 'aksi', rule: 'video tanpa suara: aksi kosong, tulis satu gerakan', phrase: '' }); return; }
    const talk = a.match(TALKING);
    if (talk) out.push({ n, field: 'aksi', rule: 'video tanpa suara: orangnya tidak bicara, ganti dengan gerakan', phrase: talk[2] });
    if (s.fn !== 'cta' && STILL.test(a) && !MOVE.test(a)) out.push({ n, field: 'aksi', rule: 'video tanpa suara: aksi diam, tulis gerakan (dari mana ke mana, cepat atau pelan, bagian produk yang terlihat)', phrase: a.slice(0, 80) });
    if (s.fn === 'cta' || w.size < 3) return;
    const twin = list.find((x) => x.n < n && x.s.fn !== 'cta' && x.w.size >= 3 && (() => { let both = 0; for (const t of w) if (x.w.has(t)) both++; return both / (w.size + x.w.size - both) >= 0.75; })());
    if (twin) out.push({ n, field: 'aksi', rule: 'video tanpa suara: gerakan sama dengan scene ' + twin.n + ', pakai gerakan lain', phrase: a.slice(0, 80) });
  });
  return out;
}

// Mirror Selfie: the hand on the garment, told apart from a hand on the hip or in the air
const PART = '(neckline|collar|hem|sleeves?|cuffs?|waistband|fabric|knit|cloth|garment|top|blouse|shirt|dress|skirt|jacket|cardigan|sweater|trousers|pants|jeans|buttons?|zip(per)?|ruching|pleats?|seam)';
const GRIP = [
  new RegExp('\\b(smooth|tug|pinch|tuck|adjust|touch|strok|brush|fix|trac|pull|slid)(e|es|ed|ing|s|ging|ching|ches)?\\b(\\s+[\\w-]+){0,6}?\\s+' + PART + '\\b', 'i'),
  new RegExp('\\b(hand|fingers?|fingertips|palm)\\b[^.;,]{0,60}?\\b(along|over|down|across|on|at|under|onto|against|beside)\\s+([\\w-]+\\s+){0,3}?' + PART + '\\b', 'i')
];
export const gripsGarment = (action) => { const a = String(action || '').replace(/\b(without|never|not|no)\b[^,.;]{0,50}/gi, ' '); return GRIP.some((re) => re.test(a)); };
/** The scenes of a Mirror Selfie that put the hand on the garment where their beat does not. choreo: stage.js mirrorPlan. */
export function choreoFindings(scenes, choreo) {
  if (!choreo || !choreo.garment) return [];
  return (scenes || []).map((s, i) => ({ n: i + 1, b: choreo.beats[i], a: s.action })).filter((x) => x.b && !x.b.grip && gripsGarment(x.a))
    .map((x) => ({ n: x.n, field: 'aksi', rule: 'tangan memegang baju, padahal gerakan scene ini: ' + x.b.move, phrase: String(x.a).slice(0, 80) }));
}

export function repeatFindings(script, prev) {
  if (!prev) return [];
  const all = Array.isArray(prev) ? prev.filter(Boolean) : [prev];
  const list = nearOf(all);
  const out = [];
  const first3 = (s) => words(String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '')).slice(0, 3).join(' ');
  const own = first3(script.hook);
  if (own && all.some((p) => first3(p.hook) === own)) out.push({ rule: 'pembuka sama dengan video sebelumnya', phrase: own });
  const sib = list.find((p) => p.sibling && script.hookType && p.hookType === script.hookType);
  if (sib) out.push({ rule: 'jenis hook sama dengan video lain produk ini', phrase: script.hookType });
  return out;
}

// ---------- the script against the product context (context.js) ----------
// A "never show" item of the context → what it looks like in a VO line or a scene action. never: tests the context's
// never item (English from the brain or the table, Indonesian when the user edited it); said: the line or the action.
const NEVER_SAID = [
  { never: /liquid|pour|tuang|siram|cairan/i, said: /\b(dituang(kan)?|tuang(kan)?|menuang(kan)?|disiram|menyiram|siram(in)?|pour(s|ed|ing)?)\b/i },
  { never: /eaten|\beat\b|drunk from|drinking|swallow|dimakan|diminum|ditelan/i, said: /\b(dimakan|ditelan|menelan|diminum|meminum|eat(s|en|ing)? it|swallow(s|ed|ing)?|drink(s|ing)? from it)\b/i },
  { never: /kitchen|cooking|dapur|masak/i, said: /\b(dapur|kitchen|masak|memasak|dimasak|cooking|kompor|stove)\b/i },
  { never: /bathroom|kamar mandi/i, said: /\b(kamar mandi|bathroom|shower|toilet)\b/i },
  { never: /\bwater\b|\brain\b|\bwet\b|hujan|basah/i, said: /\b(hujan|kehujanan|rain|kecebur|direndam|dicelup|kena air|basah|wet|underwater)\b/i },
  { never: /standing|climbing|stand on|climb|dinaiki|diinjak/i, said: /\b(dinaiki|naik ke atasnya|berdiri di atasnya|diinjak|menginjak|(someone|a person|people|he|she|they|kid|child) (is |are )?(standing|stands|climbing|climbs) on|stand(s|ing)? on (it|top of it)|climb(s|ing)? (on|onto|up) (it|the))\b/i },  // "the rack stands on the floor" is placement, not a person on it
  { never: /^(?!.*rain).*(outdoor|luar ruangan)/i, said: /\b(luar ruangan|outdoors?|di taman|garden|backyard)\b/i },
  { never: /medical|doctor|hospital|medis|dokter/i, said: /\b(dokter|rumah sakit|hospital|doctor|medis|klinik|clinic)\b/i },
  { never: /\ba child (using|taking|eating|drinking)|anak (memakai|pakai|minum)/i, said: /\b(anak(ku|mu)?|balita|child|kids?|toddler)\b/i },
  { never: /before and after|before\/after|sebelum.*sesudah/i, said: /(before\s*(and|&|\/)?\s*after|sebelum (dan|&|vs) sesudah|sebelum-sesudah)/i },
  { never: /stove|microwave|kompor/i, said: /\b(microwave|kompor|stove|oven|dipanaskan)\b/i },
  { never: /fire|smoke|spark|burning|\bapi\b|asap/i, said: /\b(api|terbakar|dibakar|asap|fire|smoke|sparks?|percikan)\b/i },
  { never: /\beyes?\b|\bmata\b/i, said: /\b(ke mata|kena mata|di mata|into the eyes?)\b/i },
  { never: /\blips\b|bibir/i, said: /\b(bibir|lips?)\b/i },
  { never: /wound|luka/i, said: /\b(luka|wounds?)\b/i },
  { never: /dropped|thrown|crushed|dilempar|dibanting/i, said: /\b(dilempar|dibanting|dijatuhkan|thrown|throw(s|ing)?|dropped|smash(ed)?)\b/i },
  { never: /lifted overhead|carried while loaded/i, said: /\b(diangkat (ke atas|tinggi)|di atas kepala|overhead)\b/i },
  { never: /baby left alone/i, said: /\b(ditinggal sendiri|sendirian)\b/i },
  { never: /person eating|tasting it/i, said: /\b(aku (ikut )?(makan|cobain|nyobain|icip)|ikut (makan|nyobain)|dimakan orang|i (ate|tasted))\b/i },
  { never: /unsafe riding|riding fast|speeding/i, said: /\b(ngebut|kebut|speeding)\b/i }
];

// a use the line or action describes → the context words that allow it (type, kind, category, purpose, actions, setting)
const USES = [
  { rule: 'dioles ke kulit', said: /\b(dioles(kan)?|mengoles(kan)?|oles(in)?|diaplikasikan|dibalur|appl(y|ies|ied) (it )?(on|to) (the )?(skin|face|cheek))\b/i, ok: /skin|face|wajah|kulit|lip|bibir|makeup|cream|krim|serum|lotion|body|tubuh|hair|rambut|care|cosmetic|balm|salep|cat\b|paint|lem|glue/i },
  { rule: 'dipakai memasak', said: /\b(digoreng|menggoreng|direbus|merebus|dimasak|memasak|tumis|fry(ing)?|boil(s|ing)?|cook(s|ing)? with it)\b/i, ok: /kitchen|dapur|cook|masak|food|makanan|pan\b|wajan|panci|kompor|stove|blender|fryer/i },
  { rule: 'dicas', said: /\b(cas|dicas|ngecas|ngecharge|dicharge|charging|charges? it|dicolok)\b/i, ok: /electr|elektronik|device|gadget|power|baterai|battery|charger|usb|lamp|lampu|kipas|\bfan\b|cable|kabel|phone/i },
  { rule: 'dimakan', said: /\b(dimakan|ngemil|dikunyah|eat(s|ing)? it)\b/i, ok: /food|makanan|snack|camilan|edible|pet food|pakan|kue|cokelat|coklat|minuman|drink/i },
  { rule: 'diminum', said: /\b(diminum|meminum|sip(s|ping)? from|drink(s|ing)? from it)\b/i, ok: /drink|minum|bottle|botol|tumbler|mug|gelas|cup|beverage|minuman|feeding|susu|milk|supplement|suplemen/i },
  { rule: 'dipakai di badan', said: /\b(dikenakan|dipakai di (badan|kepala|kaki|leher|pergelangan)|wears? it|worn on)\b/i, ok: /wear|worn|cloth|fashion|garment|body|accessor|jewel|shoe|sepatu|helm|glove|sarung tangan|watch|jam|tas|bag|hat|topi|kacamata|makeup|lip/i }
];

const SMALL_WORDS = /\b(mungil|seukuran (telapak|genggaman|jempol|saku|kartu)|segenggam(an)?|muat di (saku|kantong)|masuk (saku|kantong)|pocket.?size[d]?|palm.?size[d]?|tiny|fits in (a |one |the |your )?(palm|pocket))\b/i;
const BIG_WORDS = /\b(segede (lemari|kulkas|meja|badan|orang)|sebesar (lemari|kulkas|meja|badan)|setinggi (pinggang|dada|badan|orang)|raksasa|jumbo|huge|giant)\b/i;
/** 'big' (floor furniture, 60 cm or more), 'small' (palm or pocket size, 15 cm or less) or '' */
function sizeClass(scale) {
  const t = String(scale || '');
  const cm = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:x|×)\s*(\d+(?:[.,]\d+)?)(?:\s*(?:x|×)\s*(\d+(?:[.,]\d+)?))?\s*(cm|mm|m)\b/gi)].flatMap((m) => [m[1], m[2], m[3]].filter(Boolean).map((v) => Number(v.replace(',', '.')) * (m[4].toLowerCase() === 'mm' ? 0.1 : m[4].toLowerCase() === 'm' ? 100 : 1)));
  const max = cm.length ? Math.max(...cm) : 0;
  if (/floor|furniture|waist|chest|tall\b|setinggi/i.test(t) || max >= 60) return 'big';
  if ((max && max <= 15) || (!max && /palm|pocket|small bottle|fits in one hand|between the fingers|small tube/i.test(t))) return 'small';
  return '';
}

/**
 * VO lines, screen text and actions that contradict the product context: a "never show" item, a use the product is not
 * made for, the wrong scale, a word the speaker must never say for this product type. → [{ rule, phrase, field? }]
 */
export function contextFindings(scene, c, facts) {
  if (!c) return [];
  const out = [];
  const seen = new Set();
  const push = (f) => { const k = f.rule + '|' + String(f.phrase).toLowerCase() + '|' + (f.field || ''); if (!seen.has(k)) { seen.add(k); out.push(f); } };
  const never = c.never || [];
  const allowed = [c.type, c.kind, c.category, c.purpose, (c.actions || []).join(' '), c.setting, c.body].join(' ');
  const known = String(facts ? [facts.name, (facts.facts || []).map((f) => f.k + ' ' + f.v).join(' ')].join(' ') : '').toLowerCase();
  const avoid = (c.voice && c.voice.avoid) || [];
  const size = sizeClass(c.scale);
  for (const [text, field] of [[scene.vo, null], [scene.screen, null], [scene.action, 'aksi']]) {
    const t = String(text || '');
    if (!t.trim()) continue;
    const extra = field ? { field } : {};
    for (const n of never) {
      const row = NEVER_SAID.find((r) => r.never.test(n) && r.said.test(t));
      if (row) push(Object.assign({ rule: 'bertentangan dengan konteks (' + n + ')', phrase: t.match(row.said)[0] }, extra));
    }
    for (const u of USES) { const m = t.match(u.said); if (m && !u.ok.test(allowed)) push(Object.assign({ rule: 'cara pakai di luar konteks (' + u.rule + ')', phrase: m[0] }, extra)); }
    const sm = size === 'big' ? t.match(SMALL_WORDS) : size === 'small' ? t.match(BIG_WORDS) : null;
    if (sm && !known.includes(sm[0].toLowerCase())) push(Object.assign({ rule: 'skala salah (ukuran nyata: ' + c.scale + ')', phrase: sm[0] }, extra));
    if (!field) for (const a of avoid) { const w = String(a || '').trim(); if (w.length > 2 && new RegExp('(^|[^\\p{L}])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}])', 'iu').test(t)) push({ rule: 'kata terlarang untuk ' + (c.type || 'produk ini'), phrase: w }); }
  }
  return out;
}

const SCENT = /\b(wangi|wanginya|aroma|aromanya|harum|harumnya|seger aroma|bau (lemon|jeruk|lime|vanila|vanilla|stroberi|mawar|lavender|apel|melon|kopi))\b/i;
/**
 * The variant (scent, flavour, colour) sold as the point of the video: in the hook, or in more than one scene, while the
 * context names the problem the product solves. The brand name ("Mama Lemon") is not a mention. → [{ n, rule, phrase }]
 */
export function variantFindings(scenes, c, facts) {
  if (!c || !c.problem || !c.varian) return [];
  // the scent or taste IS the benefit of a freshener, perfume, softener or food: no check there
  if (c.category === 'makanan & minuman' || /freshener|odou?r|perfume|parfum|fragrance|softener|pewangi|pengharum|parfum/i.test([c.kind, c.type].join(' '))) return [];
  const words = String(c.varian).split(/[;:,]/).slice(1).join(',').split(',').map((w) => w.trim().toLowerCase()).filter((w) => w.length > 2 && !/^(aroma|rasa|wangi|warna|varian)$/.test(w));
  const name = String((facts && (facts.shortName || facts.name)) || '').toLowerCase().replace(/\d+\s*(ml|l|gr|g|kg|pcs)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const brand = name.split(' ').slice(0, 2).join(' ');
  const said = (t) => {
    let x = ' ' + String(t || '').toLowerCase() + ' ';
    for (const b of [name, brand]) if (b.length > 3) x = x.split(b).join(' ');
    const w = words.find((v) => new RegExp('(^|[^\\p{L}])' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^\\p{L}])', 'iu').test(x));
    const m = w || (x.match(SCENT) || [])[0];
    return m || '';
  };
  const out = [];
  let seen = 0;
  (scenes || []).forEach((s, i) => {
    if (s.fn === 'cta') return;
    const m = said(s.vo) || said(s.screen);
    if (!m) return;
    seen++;
    if (s.fn === 'hook' || i === 0) out.push({ n: i + 1, rule: 'hook soal varian, buka dengan masalah (' + cap60(c.problem) + ')', phrase: m });
    else if (seen > 1) out.push({ n: i + 1, rule: 'varian disebut lebih dari sekali, pakai manfaatnya (' + cap60(c.result || c.problem) + ')', phrase: m });
  });
  return out;
}
const cap60 = (t) => String(t || '').slice(0, 60);

const sameText = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// a CTA label ("Link di keranjang", "Link kat beg", "Link below", "Detail di link", "Cek keranjang" …)
const CTA_LIKE = /\b(link\w*|keranjang|beg kuning|checkout|check ?out|bio|deskripsi|description|tulis "?(mau|nak)"?|comment "?link"?)\b/i;
/**
 * Screen text that repeats: two scenes in a row with the same label, or a scene before the closing one carrying a CTA
 * label (the CTA belongs to the cta scene only). The finding goes on the scene that can be rewritten (never the cta
 * scene, which the extension writes). → [{ n, rule, phrase }]
 */
export function screenRepeatFindings(scenes) {
  const out = [];
  const cta = scenes.find((s) => s.fn === 'cta');
  const ctaText = cta ? sameText(cta.screen) : '';
  scenes.forEach((s, i) => {
    const t = sameText(s.screen);
    if (!t || s.fn === 'cta') return;
    if ((ctaText && t === ctaText) || CTA_LIKE.test(s.screen)) out.push({ n: i + 1, rule: 'teks layar CTA hanya di scene penutup', phrase: s.screen });
    else if (i > 0 && t === sameText(scenes[i - 1].screen)) out.push({ n: i + 1, rule: 'teks layar sama dengan scene sebelumnya', phrase: s.screen });
  });
  return out;
}

/**
 * Rules of the content type (angles.js) the AI must keep: Showcase has no hands or people, ASMR whispers are short,
 * Listicle and Ads never rank or use superlatives, Before / After never changes inside one shot, the asker of a
 * Podcast / Street interview keeps questions short, a Review has its honest-weakness scene. → [{ n, rule, phrase, field }]
 */
/** Words that name the product, to see where it is first said. */
// the brand only: the other words of a product name (susu, rak, tumbuh) are the topic the podcast talks about first
const nameWords = (facts) => [...new Set(String((facts && facts.brand) || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !/^(untuk|dengan|original|ukuran|paket|isi|varian|warna|new|baru|murah|premium)$/.test(w)))];
export function angleFindings(scenes, angle, facts) {
  const out = [];
  const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
  (scenes || []).forEach((s, i) => {
    const n = i + 1;
    // reply to a comment: the question is shown without a made-up account
    if (angle === 'balaskomen' && n === 1) {
      const t = String(s.screen || '') + ' ' + String(s.vo || '');
      const at = t.match(/@[\w.]+/);
      if (at) out.push({ n, rule: 'balas komentar: tanpa nama akun atau @ buatan', phrase: at[0] });
      if (!/\?/.test(t)) out.push({ n, rule: 'balas komentar: scene 1 berisi pertanyaan pembeli', phrase: s.screen || s.vo || '' });
    }
    // spill singkat: music only, one short reaction line on the hook
    if (angle === 'spill' && words(s.vo) > 0) out.push({ n, rule: 'spill singkat: tanpa VO, musik saja', phrase: s.vo });
    if (angle === 'spill' && n === 1 && words(s.screen) > 9) out.push({ n, rule: 'spill singkat: teks reaksi maksimal 9 kata', phrase: s.screen });
    if (angle === 'spill' && n > 1 && words(s.screen) > 0) out.push({ n, rule: 'spill singkat: teks layar hanya di pembuka', phrase: s.screen });
    if (angle === 'showcase') {
      const m = String(s.action || '').match(/\b(face|wajah|muka|person|people|woman|man|girl|boy|orang|wanita|pria|smiles?|tersenyum|model)\b/i);
      if (m) out.push({ n, rule: 'showcase: hanya tangan, tanpa wajah atau orang', phrase: m[0], field: 'aksi' });
    }
    if (angle === 'asmr' && words(s.vo) > 0) out.push({ n, rule: 'ASMR: tanpa voice, tanpa bicara atau bisikan', phrase: s.vo });
    if (angle === 'mirror') {
      if (s.fn !== 'cta' && words(s.vo) > 10) out.push({ n, rule: 'mirror selfie: VO santai maksimal 10 kata', phrase: s.vo });
      const m = String(s.action || '').match(/\b(ganti baju|berganti pakaian|changes? (clothes|outfit)|changing|undress\w*|takes? off|melepas baju|two people|dua orang|another person)\b/i);
      if (m) out.push({ n, rule: 'mirror selfie: satu orang, satu outfit, tanpa ganti baju di kamera', phrase: m[0], field: 'aksi' });
    }
    if ((angle === 'listicle' || angle === 'ads') && s.fn !== 'cta') {
      const m = (String(s.vo || '') + ' ' + String(s.screen || '')).match(/\b(terbaik|nomor 1|nomor satu|no\.? ?1|top \d+|paling (bagus|ampuh|murah|laris)|best)\b/i);
      if (m) out.push({ n, rule: angle === 'ads' ? 'iklan: tanpa klaim superlatif' : 'listicle: tanpa ranking atau "terbaik", hanya tentang produk ini', phrase: m[0] });
    }
    if (angle === 'beforeafter') {
      const m = String(s.action || '').match(/\b(berubah|transforms?|transforming|turns? into|becomes?|seketika|instantly|langsung bersih|jadi bersih)\b/i);
      if (m) out.push({ n, rule: 'before/after: satu kondisi per scene, perubahan lewat potongan, bukan di dalam satu shot', phrase: m[0], field: 'aksi' });
    }
    if ((angle === 'podcast' && s.speaker === 'penanya') || (angle === 'interview' && s.speaker === 'pewawancara')) {
      // the podcast asker may open with one longer question (a belief people hold); every other question stays short
      const max = angle === 'podcast' && n === 1 ? 16 : 10;
      if (s.fn !== 'cta' && words(s.vo) > max) out.push({ n, rule: angle === 'podcast' && n === 1 ? 'pertanyaan pembuka penanya maksimal 16 kata' : 'pertanyaan ' + (angle === 'podcast' ? 'penanya' : 'pewawancara') + ' maksimal 8 kata', phrase: s.vo });
    }
    // podcast: the asker opens with a question, the host answers; the asker never sells or recommends
    if (angle === 'podcast' && n === 1 && s.speaker !== 'penanya') out.push({ n, rule: 'podcast: dibuka penanya dengan pertanyaan, host yang menjawab', phrase: s.vo || '' });
    if (angle === 'podcast' && n === 1 && s.speaker === 'penanya' && !/\?|\b(katanya|emang|bener|beneran|kenapa|gimana|apa|kok|boleh|bisa)\b/i.test(String(s.vo || ''))) out.push({ n, rule: 'podcast: pembuka penanya berupa pertanyaan atau "katanya …" yang ditanyakan', phrase: s.vo || '' });
    if (angle === 'podcast' && s.speaker === 'penanya' && s.fn !== 'hook') {
      const said = nameWords(facts).find((w) => new RegExp('(^|[^\\p{L}])' + w + '($|[^\\p{L}])', 'iu').test(String(s.vo || '')));
      if (said && !/\?/.test(String(s.vo || ''))) out.push({ n, rule: 'podcast: penanya bertanya, yang menyebut dan menyarankan produk hanya host', phrase: said });
    }
    // a podcast talks about the topic first: the product is named from scene 3 (5+ scenes) or scene 2 (3-4 scenes)
    if (angle === 'podcast' && n < ((scenes || []).length >= 5 ? 3 : 2)) {
      const said = nameWords(facts).find((w) => new RegExp('(^|[^\\p{L}])' + w + '($|[^\\p{L}])', 'iu').test(String(s.vo || '')));
      if (said) out.push({ n, rule: 'podcast: ngobrol topiknya dulu, produk baru disebut mulai scene ' + ((scenes || []).length >= 5 ? 3 : 2), phrase: said });
    }
  });
  return out;
}

/**
 * Words that put the product down: a weakness, a minus, a complaint ("kurangnya", "sayangnya", "gak cocok buat").
 * A doubt asked as a question and answered ("Takut ribet? Pasangnya 20 menit.") is fine. → the phrase found, or ''.
 */
const DOWN = /\b(kekurangan(?:nya)?|kurangnya|minus(?:nya)?|sayangnya|sayang (?:cuma|banget)|jelek(?:nya)?|kelemahan(?:nya)?|nyesel|menyesal|kecewa|zonk|gak (?:cocok|recommended|worth)|nggak (?:cocok|recommended|worth)|tidak (?:cocok|direkomendasikan|worth)|tak (?:sesuai|berbaloi|sesuai untuk)|agak (?:ribet|susah|mahal|berat|lama|kurang)|kurang (?:awet|bagus|kuat|enak|nyaman|rapi|tahan)|downside|the (?:only )?(?:con|catch|downside)|not (?:great|worth|for everyone))\b/i;
export function downTalk(text) {
  const t = String(text || '');
  for (const part of t.split(/(?<=[.!])\s+/)) {
    const m = part.match(DOWN);
    if (!m) continue;
    // asked as a buyer doubt ("takut ribet?", "cocok gak buat …?") is not running it down
    if (/\?/.test(part) && !/kekurangan|kurangnya|minus|sayangnya|jelek|kelemahan|nyesel|kecewa/i.test(m[0])) continue;
    // one small honest note weighed right away ("harganya agak mahal, tapi isinya dua kali") is how real creators sound
    if (/^agak /i.test(m[0]) && /\b(tapi|tp|but|cuma|namun)\b/i.test(part.slice(part.indexOf(m[0]) + m[0].length))) continue;
    return m[0];
  }
  return '';
}

/** All text checks of one script. script = { hook, hookType, angle, scenes:[{vo, screen, action}], weakness, cta, question }.
 * context: the product context (context.js); without it the one the script was written for (script.context). */
/**
 * A vo that is not a spoken sentence: a headline, a list of adjectives or a label with symbols ("Hangat, stylish, malam
 * dingin", "Boxy hoodie + sweatpants"). It is screen text; read out loud it sounds like a machine.
 */
const SPOKEN_ID = /\b(aku|saya|gue|kamu|awak|korang|kita|ini|itu|udah|dah|sudah|gak|nggak|tak|bisa|boleh|pas|kalau|kalo|jadi|buat|pakai|pake|aja|je|lagi|sih|kan|dong|nih|ada|mau|bikin|dipakai|kepake|kerasa|terasa)\b|nya\b|\w{3,}(ku|mu)\b|\b(me|mem|men|meng|ber|ter)\w{3,}|\bdi\w{5,}|\?/i;
// a person telling a friend: a subject or a verb in the sentence (negations and "-nya" alone do not make one)
const STORY_ID = /\b(aku|saya|gue|kamu|awak|korang|kita|dia|anak|suami|istri|ibu|mama|ini|itu|pas|kalau|kalo|jadi|buat|pakai|pake|dipake|dipakai|bikin|ambil|taruh|taro|geser|cuci|lipat|simpen|simpan|beli|coba|liat|lihat|pegang|bawa|masuk|keluar|pulang|udah|lagi|mau|bisa|tinggal|tiap|sekarang|tadi|semalem|kemarin)\b|\b(me|mem|men|meng|ber|ter)\w{3,}|\bdi\w{5,}|\?/i;
/**
 * Spec talk read out as a list ("Plastik ringan, beroda, gampang aku geser.", "Ukurannya jumbo, longgar nyaman.",
 * "Sejuk nggak lengket."): the shop's feature list in a voice, the clearest AI tell in a VO. → [{ rule, phrase }]
 */
export function listFindings(vo, language) {
  if (language && language !== 'Indonesia' && language !== 'Malaysia') return [];
  const out = [];
  for (const s of sentences(vo)) {
    const chunks = s.replace(/[.!?]+$/, '').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
    const short = chunks.filter((c) => c.split(/\s+/).length <= 2).length;
    const n = s.split(/\s+/).length;
    if (chunks.length >= 4 || (chunks.length === 3 && short >= 2)) out.push({ field: 'vo', rule: 'daftar sifat produk dibacakan sekaligus: satu fakta per kalimat, sebut yang tampil di gambar scene ini', phrase: s });
    else if (chunks.length === 2 && /^\S+nya\s+\S+(\s+banget)?$/i.test(chunks[0]) && chunks[1].split(/\s+/).length <= 3 && !STORY_ID.test(chunks[1])) out.push({ field: 'vo', rule: 'pola spesifikasi "…nya A, B" (kedengaran seperti AI): satu hal saja, dengan kata kerja atau yang tampil di gambar', phrase: s });
    else if (n <= 3 && !STORY_ID.test(s) && sentences(vo).length > 1) out.push({ field: 'vo', rule: 'kalimat potongan tanpa pelaku atau kata kerja: sambung jadi kalimat utuh', phrase: s });
  }
  return out;
}

export function fragmentFindings(vo, language) {
  const t = String(vo || '').trim();
  if (!t) return [];
  const out = [];
  const sym = t.match(/\s[+&/=|]\s|[+&=|]/);
  if (sym) out.push({ field: 'vo', rule: 'simbol di VO (dibaca aneh): tulis sebagai kalimat yang diucapkan', phrase: sym[0].trim() });
  const words = t.split(/\s+/).filter(Boolean);
  const spoken = language === 'English' ? /\b(i|i'm|my|you|your|it|it's|this|is|are|was|have|has|just|so)\b/i : SPOKEN_ID;
  if (words.length <= 4 && !spoken.test(t)) out.push({ field: 'vo', rule: 'terlalu pendek, kedengaran seperti judul: tulis satu kalimat yang diucapkan orang', phrase: t });
  else {
    const chunks = t.split(/[,.;!?]/).map((x) => x.trim()).filter(Boolean);
    if (chunks.length >= 2 && chunks.every((x) => x.split(/\s+/).length <= 3) && !spoken.test(t)) out.push({ field: 'vo', rule: 'daftar kata seperti teks layar, bukan kalimat ngobrol: satu kalimat utuh yang diucapkan orang', phrase: t });
  }
  return out;
}

/**
 * Lines built on one template ("Angin kencang, tetap sejuk." / "Hujan gerimis, tetap kering."): read one after another
 * they sound like a slide deck an AI wrote, not a person talking. Two or more → every one of them is sent back.
 */
const TWIN = /^[^,]{2,32},\s*(tetap|tetep|masih|tetap aja|tetep aja|langsung|auto|anti)\s+[^,]{1,20}[.!]?$/i;
const TWIN_SPEC = /^\S+nya\s+\S+(\s+banget)?,/i;
export function twinFindings(scenes) {
  const all = (scenes || []).map((s, i) => ({ n: i + 1, vo: String(s.vo || '').trim(), fn: s.fn })).filter((x) => x.fn !== 'cta');
  const hit = all.filter((x) => TWIN.test(x.vo));
  const out = hit.length >= 2 ? hit.map((x) => ({ n: x.n, field: 'vo', rule: 'pola kalimat kembar ("…, tetap …" berulang): tiap kalimat bentuknya beda, sebut yang tampil di gambar', phrase: x.vo })) : [];
  // "Kenitnya lembut, …" / "Ukurannya jumbo, …": the same spec opening in two lines reads like a feature list
  const spec = all.filter((x) => TWIN_SPEC.test(x.vo) && !out.some((o) => o.n === x.n));
  return spec.length >= 2 ? out.concat(spec.map((x) => ({ n: x.n, field: 'vo', rule: 'pola kalimat kembar ("…nya A, …" berulang, seperti daftar spesifikasi): tiap kalimat bentuknya beda, sebut yang tampil di gambar', phrase: x.vo }))) : out;
}

// size advice ("pilih size lebih besar", "fit-nya kecil", "kekecilan") is only said when the fact sheet says it in words;
// a yes/no shop tag such as "Kecil: Iya" (cut for petite women) is no ground for it
const SIZE_ADVICE = /\b(pilih|ambil|naik(in|kan)?|order|pesan|beli)\s+(aja\s+)?((satu|1)\s+)?(size|ukuran|nomor)\s+(yang\s+)?(lebih\s+)?(besar|gede|kecil|di ?atas(nya)?|di ?bawah(nya)?)|\b(fit|potongan)(-?nya)?\s+(agak\s+|lebih\s+|cenderung\s+)?(kecil|besar|kekecilan|kebesaran|sempit)\b|\b(ukuran|size)(-?nya)?\s+(agak|cenderung)\s+(kecil|besar|sempit)\b|\b(kekecilan|kebesaran)\b|\bruns?\s+(small|large)\b|\bsize\s+up\b/i;
const SIZE_FACT = /(pilih|ambil|naik(kan)?)\s+((satu|1)\s+)?(size|ukuran)|lebih (kecil|besar) dari (ukuran|size)|size ?chart|tabel ukuran|panduan ukuran|fit (kecil|besar)|small fit|runs? (small|large)|ukuran(nya)? (kecil|besar) dari/i;
/** The size advice phrase in text that the facts do not back, or ''. */
export function sizeAdvice(text, facts) {
  const m = String(text || '').match(SIZE_ADVICE);
  if (!m) return '';
  const sheet = [facts && facts.name, ...((facts && facts.facts) || []).map((f) => f.k + ' ' + f.v)].join(' ');
  return SIZE_FACT.test(sheet) ? '' : m[0];
}

export function checkScript(script, facts, prev, context) {
  const vos = (script.scenes || []).map((s) => s.vo || '');
  const c = context || script.context || null;
  // before the product is shown (hook / talk about the old way) a "gak direkomendasikan" is about that way, not the product
  // formats without a reveal scene (versus, masalah...) show the product from the first scene after the hook
  const revealAt = (script.scenes || []).findIndex((s) => s.fn === 'reveal');
  const firstReveal = revealAt >= 0 ? revealAt : Math.max(0, (script.scenes || []).findIndex((s) => s.fn !== 'hook'));
  const names = nameWords(facts);
  const aboutOther = (s, i) => firstReveal > i && !names.some((w) => new RegExp('(^|[^\\p{L}])' + w + '($|[^\\p{L}])', 'iu').test(String(s.vo || '')));
  const byScene = (script.scenes || []).map((s, i) => ({ n: i + 1, findings: [...(s.fn === 'ragu' || s.fn === 'kesan' || s.fn === 'poin' ? contradictFindings(s.vo, facts || {}) : []), ...(downTalk(s.vo) && !aboutOther(s, i) ? [{ rule: 'menjelekkan produk', phrase: downTalk(s.vo) }] : []), ...(downTalk(s.screen) ? [{ rule: 'menjelekkan produk', phrase: downTalk(s.screen), field: 'teks layar' }] : []), ...slopFindings(s.vo), ...claimFindings(s.vo, facts), ...screenTextFindings(s.screen, s.vo), ...slopFindings(s.screen), ...claimFindings(s.screen, facts), ...(s.fn === 'cta' ? [] : contextFindings(s, c, facts))] }));
  screenRepeatFindings(script.scenes || []).forEach((f) => byScene[f.n - 1].findings.push(f));
  variantFindings(script.scenes || [], c, facts).forEach((f) => byScene[f.n - 1].findings.push(f));
  angleFindings(script.scenes || [], script.angle, facts).forEach((f) => byScene[f.n - 1].findings.push(f));
  talkFindings(script.scenes || []).forEach((f) => byScene[f.n - 1].findings.push(f));
  // style checks (copied shop words, fragments, fact lists, twin lines, rhythm) are left out: real affiliate creators
  // read facts in a row with joining words, and rewriting those lines made them sound invented
  // a script written for a market language: no translated lines, no words of the other language (old scripts carry none)
  if (script.language) (script.scenes || []).forEach((sc, i) => { if (sc.fn !== 'cta') langFindings(sc.vo, script.language).concat(langFindings(sc.screen, script.language)).forEach((f) => byScene[i].findings.push(f)); });
  const whole = [...repeatFindings(script, prev)];
  // short videos (10-20 s) have no doubt scene: real affiliate videos that size never stop for a doubt
  const hasRagu = (script.scenes || []).some((s) => s.fn === 'ragu');
  if (hasRagu && !String(script.weakness || '').trim()) whole.push({ rule: 'jawaban keraguan pembeli belum ada', phrase: '' });
  // a promotion never puts the product down (a weakness, a minus, "sayangnya"): every such line is rewritten
  for (const [field, text] of [['kekurangan', script.weakness], ['caption', script.caption && script.caption.detail], ['caption', script.caption && script.caption.title]]) { const m = downTalk(text); if (m) whole.push({ rule: 'menjelekkan produk (' + field + ')', phrase: m }); }
  // the doubt answer must not contradict the facts either ("agak manis" for a low-sugar milk)
  if (facts) contradictFindings(script.weakness, facts).forEach((f) => whole.push(Object.assign({}, f, { rule: f.rule.replace('fakta', 'fakta di kekurangan') })));
  // size advice the fact sheet does not give, in a scene line or the doubt answer
  if (facts) {
    (script.scenes || []).forEach((sc, i) => { for (const [field, t] of [['vo', sc.vo], ['teks layar', sc.screen]]) { const m = sizeAdvice(t, facts); if (m) byScene[i].findings.push({ rule: 'saran ukuran di luar fakta', phrase: m, ...(field === 'vo' ? {} : { field }) }); } });
    const w = sizeAdvice(script.weakness, facts);
    if (w) whole.push({ rule: 'saran ukuran di luar fakta (kekurangan)', phrase: w });
  }
  return { byScene, whole, ok: byScene.every((x) => !x.findings.length) && !whole.length };
}
