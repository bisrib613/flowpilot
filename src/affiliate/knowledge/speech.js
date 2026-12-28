// How the people in a Flow (Veo) clip talk, so the voice does not sound like a robot reading a label:
//   speakable(): the line as a person says it (numbers and units in words, no symbols or ALL CAPS that Veo spells out
//                letter by letter or reads in an English accent); the script and subtitles keep the written line;
//   deliveryOf(): how one scene is said (mood and pace from its job in the video);
//   speechStyle() / SPEECH_NEG: casual everyday speech with natural intonation and breaths, never a narrator, an
//                announcer, a TV ad voice or text-to-speech.

const ONES = ['nol', 'satu', 'dua', 'tiga', 'empat', 'lima', 'enam', 'tujuh', 'delapan', 'sembilan', 'sepuluh', 'sebelas'];

/** A whole number in Indonesian / Malay words (0 … 999 999 999 999). */
export function terbilang(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n < 12) return ONES[n];
  if (n < 20) return terbilang(n - 10) + ' belas';
  if (n < 100) return terbilang(Math.floor(n / 10)) + ' puluh' + (n % 10 ? ' ' + terbilang(n % 10) : '');
  if (n < 200) return 'seratus' + (n - 100 ? ' ' + terbilang(n - 100) : '');
  if (n < 1000) return terbilang(Math.floor(n / 100)) + ' ratus' + (n % 100 ? ' ' + terbilang(n % 100) : '');
  if (n < 2000) return 'seribu' + (n - 1000 ? ' ' + terbilang(n - 1000) : '');
  if (n < 1e6) return terbilang(Math.floor(n / 1000)) + ' ribu' + (n % 1000 ? ' ' + terbilang(n % 1000) : '');
  if (n < 1e9) return terbilang(Math.floor(n / 1e6)) + ' juta' + (n % 1e6 ? ' ' + terbilang(n % 1e6) : '');
  return terbilang(Math.floor(n / 1e9)) + ' miliar' + (n % 1e9 ? ' ' + terbilang(n % 1e9) : '');
}

// units the way people say them in a casual Indonesian / Malay video
const UNITS = [
  [/^(ml|mL)$/i, 'mili'], [/^(l|lt|ltr|liter|litre)$/i, 'liter'], [/^cm$/i, 'senti'], [/^mm$/i, 'mili'], [/^m$/i, 'meter'],
  [/^kg$/i, 'kilo'], [/^(g|gr|gram)$/i, 'gram'], [/^mg$/i, 'miligram'], [/^(pcs|pc)$/i, 'biji'], [/^mah$/i, 'em a ha'],
  [/^w$/i, 'watt'], [/^v$/i, 'volt'], [/^(rb|k)$/i, 'ribu'], [/^(jt|juta)$/i, 'juta'], [/^x$/i, 'kali'], [/^%$/, 'persen'],
  [/^inch|inci$/i, 'inci'], [/^gb$/i, 'giga'], [/^(detik|dtk|s)$/i, 'detik'], [/^(menit|mnt)$/i, 'menit'], [/^jam$/i, 'jam']
];
const unitWord = (u) => { for (const [re, w] of UNITS) if (re.test(u)) return w; return null; };

/** A number as said: "1,5" → "satu koma lima", "25.000" → "dua puluh lima ribu". */
function numberWords(raw) {
  const t = String(raw);
  // 25.000 / 1.250.000 = thousands; 1,5 = decimal (Indonesian); 1.5 = decimal when the part after the dot is not 3 digits
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) return terbilang(Number(t.replace(/\./g, '')));
  const m = t.match(/^(\d+)[.,](\d+)$/);
  if (m) return terbilang(Number(m[1])) + ' koma ' + m[2].split('').map((d) => ONES[Number(d)]).join(' ');
  return terbilang(Number(t));
}

/**
 * The line as it is spoken in the clip. Indonesian / Malay: numbers, units, Rp, %, x and symbols in words; brand or
 * product names in ALL CAPS in normal case (short acronyms such as "AC" stay). English: only symbols are cleaned.
 */
export function speakable(text, language) {
  let t = String(text || '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}️]/gu, '').replace(/[“”"«»]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  t = t.replace(/\(([^)]*)\)/g, ', $1,').replace(/\s*&\s*/g, language === 'English' ? ' and ' : ' dan ').replace(/\s*\+\s*/g, language === 'English' ? ' plus ' : ' plus ');
  t = t.replace(/\b[A-Z][A-Z0-9]{3,}\b/g, (w) => (/\d/.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase()));
  if (language === 'English') return t.replace(/\s*\/\s*/g, ' per ').replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').trim();
  // chat abbreviations Veo would spell out
  const ABBR = { yg: 'yang', dgn: 'dengan', utk: 'untuk', gk: 'gak', ga: 'gak', bgt: 'banget', tdk: 'tidak', sdh: 'sudah', udh: 'udah', krn: 'karena', jd: 'jadi', blm: 'belum', dll: 'dan lain lain', tp: 'tapi'};
  t = t.replace(/[A-Za-z0-9]+/g, (w) => ABBR[w.toLowerCase()] || w);
  // Rp 25.000 / Rp25rb → "dua puluh lima ribu rupiah" (rb/k after Rp handled by the unit pass)
  t = t.replace(/\bRp\.?\s?(\d[\d.,]*)(\s?(rb|k|jt)\b)?/gi, (_, n, s, u) => numberWords(n) + (u ? ' ' + unitWord(u) : '') + ' rupiah');
  // number + unit ("230ML", "1,5 L", "2x", "50%", "3 pcs", "20 x 30 cm")
  t = t.replace(/(\d[\d.,]*)\s?(ml|mL|ltr|lt|liter|litre|l|cm|mm|m|kg|gr|gram|g|mg|pcs|pc|mAh|w|v|rb|k|jt|x|%|inch|inci|gb|dtk|detik|mnt|menit|s)(?![a-z])/gi, (_, n, u) => numberWords(n) + ' ' + (unitWord(u) || u));
  t = t.replace(/\b\d[\d.,]*\b/g, (n) => numberWords(n));
  t = t.replace(/\s*\/\s*/g, ' per ').replace(/\s+x\s+/gi, ' kali ').replace(/\s*%/g, ' persen');
  return t.replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/^,\s*/, '').replace(/,\s*$/, '').replace(/\s+/g, ' ').trim();
}

// the mood of a scene from its job in the video (script.js FUNCS), with the face that goes with it: in real
// yellow-basket videos the face changes with the words (brows up on the key word, a glance up while remembering,
// busy and neutral while using the product), never one fixed smile (TikTok frame sheets, 2026-12-24)
const MOOD = {
  hook: 'direct and lively, starts talking in the very first second, leaning a little toward the lens, brows up on the key word, like showing something on camera right now',
  reveal: 'relaxed, a quick half smile while naming the product, then back to talking',
  bukti: 'natural and present, talking while doing it, eyes on the product, the face busy and neutral',
  poin: 'casual and matter-of-fact, like sharing a tip, one hand counts on the fingers or points at the part, a short glance up while remembering',
  ragu: 'plain and sure, a small head tilt on the doubt, then a nod with the answer, the question and its answer in one go',
  cta: 'warm and light, a small nod, a friendly suggestion, never pushy'
};

/** How one scene is said. */
export function deliveryOf(scene) {
  return MOOD[scene && scene.fn] || MOOD.poin;
}

const ACCENT = { Indonesia: 'native Indonesian accent, relaxed everyday Indonesian (casual Jakarta style, not formal textbook Bahasa)', Malaysia: 'native Malaysian accent, relaxed everyday Malay', English: 'natural conversational English' };

/** The speaking style of every voice in the clip. */
export function speechStyle(language) {
  return 'Speech: ' + (ACCENT[language] || ACCENT.Indonesia) + '; talks like a real person in a casual phone video, not reading: natural rising and falling intonation the size of a chat with a friend (never sing-song, never flat), sentence ends level or falling and rising only on a real question, a word stressed by stretching it a little rather than by getting louder, pace that varies a little, the pace of a casual phone video (about 3 words a second), starts talking right away with no slow lead-in, a breath only where a person would take one, words linked the way people really talk; says the words of each line as written, never adds or skips words; the same voice in every shot; after the last line nobody speaks again: mouth closed, the action goes on quietly with only room sound until the clip ends';
}

/** Voice faults Veo falls into, for the negative list. */
/** Voice faults Veo falls into (the accent one only for Indonesian / Malay lines). */
export const speechNeg = (language) => SPEECH_NEG.filter((x) => language !== 'English' || !/accent/.test(x));
export const SPEECH_NEG = ['robotic or text-to-speech voice', 'monotone delivery', 'sing-song advert intonation', 'narrator or announcer voice', 'TV commercial voice', 'every word stressed the same', 'over-enunciated reading tone', 'English accent on Indonesian words', 'voice changing between shots', 'echo or studio reverb', 'a line said twice', 'mumbled or garbled words', 'made-up words', 'talking after the last line', 'extra sentences that are not in the script'];
