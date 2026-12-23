// The script stage: the text AI fills a JSON story for one product; the extension checks every line (checks.js) and
// asks for a rewrite of only the lines that failed, with the reason. Two failed rewrites leave the scene for the user.
import { factsText } from './facts.js';
import { checkScript, usedLineFindings, contradictFindings, downTalk, nearOf, sizeAdvice } from './checks.js';
import { salesPrompt } from './sales.js';
import { spokenCta, ctaScreen, CTA_ORDER } from './caption.js';
import { contextText } from './context.js';
import { timeline, speechSeconds, WORDS_PER_SECOND } from './flowprompts.js';
import { isSpoken, speakerFor } from './stage.js';
import { angleScript, angleTalent, isRotating } from './angles.js';
import { stripTags } from './voices.js';
import { captionVoice } from './postaff.js';

export const FUNCS = ['hook', 'konteks', 'reveal', 'bukti', 'poin', 'ragu', 'kesan', 'cta'];  // konteks/kesan: older scripts only

/**
 * The beats of a video by its length (the user's affiliate structure): 15 s = 5 scenes, one visual goal each, one
 * thing the viewer remembers; 20 s = 6 scenes, room for the situation and a real demonstration. A guide, never a
 * formula: the angle may set its own order, and the opening may start straight in the product's best moment.
 * fn = the function key the rest of the extension knows (checks, labels, speech mix); time = where it sits.
 */
const BEATS = {
  10: [['hook', '0-3s', 'the first shot (THE FIRST 3 SECONDS)'], ['reveal', '3-7s', 'the next shot of the form'], ['cta', '7-10s', 'the last shot, the closing said over it']],
  15: [['hook', '0-3s', 'the first shot (THE FIRST 3 SECONDS)'], ['reveal', '3-6s', 'the next shot of the form'], ['bukti', '6-10s', 'the next shot of the form'], ['poin', '10-13s', 'the next shot of the form'], ['cta', '13-15s', 'the last shot, the closing said over it']],
  20: [['hook', '0-3s', 'the first shot (THE FIRST 3 SECONDS)'], ['reveal', '3-6s', 'the next shot of the form'], ['bukti', '6-9s', 'the next shot of the form'], ['bukti', '9-13s', 'the next shot of the form'], ['poin', '13-17s', 'the next shot of the form'], ['cta', '17-20s', 'the last shot, the closing said over it']],
  30: [['hook', '0-3s', 'the first shot (THE FIRST 3 SECONDS)'], ['reveal', '3-7s', 'the next shot of the form'], ['bukti', '7-11s', 'the next shot of the form'], ['bukti', '11-16s', 'the next shot of the form'], ['poin', '16-21s', 'the next shot of the form'], ['ragu', '21-26s', 'a shot that shows the fact answering the buyer doubt'], ['cta', '26-30s', 'the last shot, the closing said over it']],
  60: [['hook', '0-3s', 'the first shot (THE FIRST 3 SECONDS)'], ['reveal', '3-8s', 'the next shot of the form'], ['bukti', '8-14s', 'the next shot of the form'], ['bukti', '14-24s', 'the next shot of the form'], ['poin', '24-34s', 'the next shot of the form'], ['ragu', '34-44s', 'a shot that shows the fact answering the buyer doubt'], ['poin', '44-54s', 'the next shot of the form'], ['cta', '54-60s', 'the last shot, the closing said over it']]
};
// the shapes of real affiliate videos (TikTok research 2026-12): the form decides what the shots show, never a fixed
// row of story jobs (hook, context, reveal, demo, impression, cta made every script sound like the same ad)
const FORMS = {
  demo: 'demo: the product used step by step in its real place, each shot one step in the order of real use, ending on the result you can see; the talk names the product, then says each step and the fact it proves as it happens',
  bongkar: 'bongkar paket: the parcel or box first, opened, the product taken out, a close look at its parts and what came in the box, then a first use; the talk names the product (and the price or brand when given) at once, then says what comes out and what it is made of',
  sebelumsesudah: 'sebelum-sesudah: the before state (the mess, the empty spot, the old way), the product brought in and set up or used, the after in the same framing; the talk invites the viewer to watch the change and names the product and its facts on the way',
  kamera: 'ngomong ke kamera: the person holds the product to the camera and talks; the shots change between the face with the product, a close-up of the part being named, and the product used on the hand or in its place; the talk is a plain opinion built on facts',
  spill: 'spill detail: close-ups of the product part by part (the front, the material, the part that matters most, the size against something), the talk runs through the facts in a row with joining words, keen and quick',
  montase: 'montase: quick shots of the product worn, used and in detail; little or no talk, the screen text carries the hook and the facts',
  tryon: 'try-on: the person holds the product up to the camera first, then wears it in the same spot, one thing per shot (a turn, one part pulled toward the camera, the fabric up close, another variant), hard cuts on the beat; the talk (when there is talk) names the product and says each part as it is shown, the music carries the rest',
  flatlay: 'flat lay: the product seen from straight above on a bed or the floor, only hands; the hands lay it out, then show it part by part (collar, sleeve, fastening, pocket, fabric, sole, strap), ending with it folded or laid out whole; the talk (when there is talk) goes part by part as the hands show each one',
  grwm: 'get ready with me: the person at the vanity doing the steps of getting ready in their real order, one step per shot, THIS product one of the steps and the longest one; the talk is casual chat to the camera about the day while doing each step',
  balas: 'balas komentar: the question first as a comment on the screen, then the answer shown on camera with the product, one proof per shot; the talk answers like replying to a friend'
};
const FORM_OF = { grwm: 'grwm', balaskomen: 'balas', spill: 'montase', tryon: 'tryon', flatlay: 'flatlay', demo: 'demo', tangan: 'demo', masalah: 'sebelumsesudah', pov: 'demo', unboxing: 'bongkar', haul: 'bongkar', beforeafter: 'sebelumsesudah', review: 'kamera', interview: 'kamera', podcast: 'kamera', seminar: 'kamera', detail: 'spill', listicle: 'spill', versus: 'sebelumsesudah', showcase: 'spill', ads: 'spill', asmr: 'montase', mirror: 'montase' };
/** The form of this video: its angle, or for UGC the lead (talking to the camera or showing the product in use). */
export function formOf(o) {
  const x = o || {};
  if (x.silent) return x.angle === 'tryon' || x.angle === 'flatlay' ? FORMS[x.angle] + ' (this video has no talk)' : FORMS.montase;
  if (x.angle === 'ugc') return x.speech === 'talk' ? FORMS.kamera : FORMS.demo;
  return FORMS[FORM_OF[x.angle] || 'demo'];
}
const beatKey = (duration) => { const d = Number(duration) || 20; return d <= 10 ? 10 : d <= 15 ? 15 : d <= 20 ? 20 : d <= 30 ? 30 : 60; };
/** The beats for a duration: [{ fn, time, goal }]. */
export const beatsFor = (duration) => BEATS[beatKey(duration)].map(([fn, time, goal]) => ({ fn, time, goal }));

/** Scenes for a duration (the closing scene included): 15 s = 5, 20 s = 6. */
export function sceneCount(duration) {
  return BEATS[beatKey(duration)].length;
}

// openings seen in affiliate videos with high views (who needs it, the problem, a surprised question, the result already
// on screen, a number from the facts); never a forced rotation through odd hooks
const HOOK_TYPES = ['sebut produk', 'ajak lihat', 'sebelum-sesudah', 'tantangan', 'tunjuk layar', 'hasil di layar', 'masalah', 'angka', 'semua varian'];

/**
 * How each market language is written. The text AI writes straight in that language, the way its speakers talk on
 * TikTok; it never drafts in English and translates (translated Indonesian or Malay comes out stiff and formal, the
 * main source of AI-sounding lines), and Malay is never Indonesian with a few words swapped.
 */
const LANGS = {
  Indonesia: {
    native: 'Think and write straight in casual spoken Indonesian, the way affiliate creators talk in their TikTok videos (aku for the speaker; the viewers are kalian or kamu, kalian more often; the product is often called dia or ini; particles tuh, sih, kan, dong, nah, aja allowed but not in every sentence). Never draft in English and translate: translated Indonesian is stiff. Say "punya" not "memiliki", "bisa" not "dapat", "buat" not "untuk" when talking, "kamu" never "Anda"; never "ini adalah", "merupakan", "adalah sebuah", "sangat" before every adjective, chains of di- passives, or English word order ("produk ini adalah sebuah rak yang dapat digunakan untuk ...").',
    everyday: 'pakai, bikin, gak, udah, cuma, kayak',
    abbr: 'yg, dgn, utk, bgt',
    speakerEx: 'a young mother talks about "si kecil", a man 25-35 talks plainly about fit and fabric',
    shopEx: '"Dilengkapi 5 susun yang kokoh dan tahan lama" -> "Lima susun, sepatu satu rumah naik semua." | "Terbuat dari bahan stainless anti karat" -> "Bahannya stainless, kata penjualnya anti karat." | "Produk ini memberikan rasa nyaman saat digunakan" -> (no feeling the facts do not state: say what the shot shows instead)',
    problemEx: 'Example, a lemon dish soap: hook "Piring bekas goreng ikan, amisnya nempel", benefit "Sekali cuci, gak licin lagi"; wrong: "Wangi jeruknya seger banget" as the hook or the result.',
    examples: '"Produk ini cocok banget buat kamu yang sering masak!" -> (say what the shot shows) "Wajannya aku angkat, tebel, gak goyang." | "Terbuat dari bahan premium berkualitas tinggi." -> "Ini stainless, kata penjualnya anti karat." | "Rak ini dapat digunakan untuk menyimpan sepatu Anda." -> "Lima susun, sepatu sekeluarga naik semua." | "Tunggu apa lagi? Langsung checkout!" -> (a closing in your own words, see "closing") | "Hasilnya? Kulit langsung glowing!" -> "Teksturnya cair, cepet nyerap, gak lengket."'
  },
  Malaysia: {
    native: 'Think and write straight in casual spoken Malaysian Malay, the way Malaysians talk in a TikTok video (aku/awak or korang; particles lah, kan, je, tau sparingly). Never Indonesian, and never drafted in English and translated. Malaysian words, not Indonesian ones: tak (not gak or nggak), betul-betul or sangat (not banget), dah (not udah), buat (not bikin), macam (not kayak), je (not aja), macam mana (not gimana), korang (not kalian), lawa or cantik (not keren), saiz, selesa, jimat, best. Never gak, nggak, banget, udah, bikin, dong, sih, kok, aja, gimana, kayak, kalian, keren, nih.',
    everyday: 'pakai, buat, tak, dah, je, macam',
    abbr: 'yg, dgn, utk, x for tak',
    speakerEx: 'a young mother talks about "anak" or "baby", a man 25-35 talks plainly about saiz and kain',
    shopEx: '"Dilengkapi dengan 5 tingkat yang kukuh" -> "Lima tingkat, kasut satu rumah naik semua, tak ada lagi atas lantai." | "Diperbuat daripada stainless steel tahan karat" -> "Stainless, penjual kata tahan karat."',
    problemEx: 'Example, a lemon dish soap: hook "Pinggan lepas goreng ikan, bau hanyir melekat", benefit "Sekali basuh, tak licin, bau terus hilang"; wrong: "Bau lemon dia segar sangat" as the hook or the result.',
    examples: '"Produk ini sangat sesuai untuk anda yang selalu memasak!" -> (say what the shot shows) "Kuali ni aku angkat, tebal, tak goyang." | "Diperbuat daripada bahan premium berkualiti tinggi." -> "Stainless, tebal, tak goyang bila aku angkat." | "Rak ini boleh digunakan untuk menyimpan kasut anda." -> "Kasut satu family muat sini, tak bersepah depan pintu dah." | "Hasilnya? Kulit terus glowing!" -> "Tekstur dia cair, cepat serap, tak melekit."'
  },
  English: {
    native: 'Write straight in casual spoken English, the way a native creator talks on TikTok (contractions, short lines). Never translated from Indonesian: no "very useful for", "this product is very", "can be used for", "practical and efficient", "suitable for all", and no Indonesian words or particles.',
    everyday: 'use, grab, stuff, just, pretty',
    abbr: 'u, ur, w/, bc',
    speakerEx: 'a young mum talks about "my little one", a man 25-35 talks plainly about fit and fabric',
    shopEx: '"Equipped with 5 sturdy tiers" -> "Five tiers, every shoe in the house is off the floor now." | "Made of rust-resistant stainless steel" -> "It\'s stainless, the seller says rust-proof."',
    problemEx: 'Example, a lemon dish soap: hook "Plates after frying fish, that smell sticks", benefit "One wash, no greasy film, the smell is gone"; wrong: "The lemon scent is so fresh" as the hook or the result.',
    examples: '"This product is perfect for anyone who loves cooking!" -> (say what the shot shows) "Lifting the pan, it\'s thick, no wobble." | "Made from premium high-quality materials." -> "It\'s stainless, thick, doesn\'t wobble when I lift it." | "This rack can be used to store your shoes." -> "All our shoes fit here, no more pile by the door." | "The result? Instantly glowing skin!" -> "Runny texture, sinks in fast, not sticky."'
  }
};

export function systemPrompt(lang) {
  const L = LANGS[lang] || LANGS.Indonesia;
  return [
    'You write short affiliate video scripts for TikTok Shop, Shopee Video, Reels and Shorts, the way affiliate creators with high views really talk. Output JSON only. The goal is a sale through the affiliate link, using facts only.',
    'THE VIDEO FORM ("form" in the user message) decides what the shots show from the first to the last. "beats" only give each shot its time and a tag (fn) the extension uses (hook = the first shot, cta = the last, ragu = a doubt answered in a long video); a tag never tells you what to say. First write "plan": one line of what the viewer sees from the first shot to the last, in the order of real use. Then write each scene action (one visible thing a single real shot can show) and the talk over it. A line from "linesUsedBefore" is never said again, nor the same sentence with a word swapped.',
    'HOW THE VO SOUNDS (the Post Aff caption voice the user likes, said out loud): the vo is ONE continuous talk from the first second until the last half second of the video, about 3 words a second, cut into the shots; a sentence may run on into the next shot and a shot\'s vo may start with a joining word (yang, jadi, terus, tapi, kalau, apalagi, juga). The speaker bought this and uses it, telling followers like a friend, NOT an ad and not a product description: an honest reaction or admission (jujur, sumpah, ga nyangka, baru sadar, awalnya ragu), what they expected vs how it really is ("kirain …, ternyata …"), and the moment they use it in their day over the shot that shows it. Each fact from FACTS is told as what it means in that moment (size, material, what is in the box, how it is used), one per shot; with clothes, shoes, bags or anything with parts they go part by part as the shot shows each one. When SALES give a price they say it once, early. Spoken words like banget, bisa, tuh, sih are normal; no chat spellings (bgt, gilaaa). Shape only, another product, never these words: "Jujur awalnya ragu beli sandal online, takut kekecilan. Ternyata pas banget, udah aku pake ke pasar juga enak." Their own use is the story: never a result, number, duration, family member or event the facts do not give, no long backstory, a purchase or discount only from SALES.',
    'THE FIRST 3 SECONDS: scene 1 shows the product from its first frame (held to the camera, already in its place, worn or in use, or its box being opened), or the "before" state the next shot turns around; never an empty room, a view or a person without the product. Something moves before second 1. The hook vo starts at once, may open with one short honest reaction (jujur, sumpah, ga nyangka) and names the product type in its first sentence, with the price or the brand when FACTS or SALES give them; never a greeting. Pick one hook type from hookTypes: sebut produk = name it plainly over the shot; ajak lihat = invite the viewer to watch what is being done; sebelum-sesudah = the before state, the after comes next; tantangan = a short challenge to the viewer about the old way; tunjuk layar = point at what the shot shows; hasil di layar = the result already on screen; masalah = the problem seen in the shot; angka = one number from FACTS; semua varian = the person holds all the variants (colours or models from FACTS) to the camera at once, then shows them one by one (only when FACTS list two or more variants). Scene 1 screen text is never empty (2-4 words: the hook for a muted viewer, a question to the viewer or a plain title).',
    'ANALYSE THE PRODUCT (fill "analysis"): buyer = who buys it and when they need it; problem = the daily problem it solves; usp = the 2-3 facts that make a buyer pick THIS one (a number, a size, a material, how it is used, what is in the box), most convincing first; doubt = the question a buyer asks before checking out; answer = the fact that settles it; reason = why click now (a price or promo reason only from SALES). The talk covers the usp in that order; the doubt is said only in a ragu shot.',
    'READ THE FACTS LIKE A BUYER: work out what the product physically is and what comes in the pack (a set is several pieces: name them; "isi 3" is three), what it is made of, its size, and the one or two details a shopper of this kind of product looks at first. A spec value only means something with its key; a spec that says no ("Plus Size: Tidak") is never said; a yes/no filter tag says who it is made for, never how it fits. Size advice (pick a bigger size, "fit-nya kecil") only when FACTS say it in words. The seller\'s title is stuffed with search words: the product is what its head noun says.',
    'FACTS ONLY: every number, material, size, function or result comes from FACTS; a seller claim is said as the seller\'s ("kata penjualnya anti air"). Never invent results, durations or ratings. PRICE AND PROMO: with a SALES block follow it exactly; without one never say the price, a discount, stock or "promo".',
    'NEVER RUN THE PRODUCT DOWN: no weakness, flaw or complaint (kurangnya, minusnya, sayangnya, jeleknya, kurang awet, gak cocok buat, nyesel). One small honest note is allowed at most once, with "agak" and weighed right away by the price or a fact in the same sentence. A buyer doubt is always answered on the product\'s side with a fact.',
    'LANGUAGE of vo, screen, caption: ' + lang + '. ' + L.native + ' Everyday spoken words (' + L.everyday + '); no chat abbreviations (' + L.abbr + '), brackets, slashes, emoji or ALL CAPS in vo and screen; numbers may stay as digits (the extension says them in words). The caption follows CAPTION VOICE below.',
    captionVoice(lang, 'FACTS', 'SALES'),
    'NEVER SAY (AI words and hard-sell lines, they are checked): memanfaatkan, mengoptimalkan, signifikan, krusial, inovatif, revolusioner, solusi praktis, berkualitas tinggi, kualitas premium, dijamin, wajib punya, tunggu apa lagi, buruan, jangan sampai ketinggalan, yuk simak, stop scroll, bayangkan, inilah solusinya, bikin hidup lebih mudah, siap menemani, teman setia, pilihan tepat, produk ini, Anda, ini adalah, merupakan, selain itu, oleh karena itu, tentunya, pada dasarnya; "bukan cuma X tapi juga Y"; a question you answer yourself ("Hasilnya? …"); a label and a colon ("Intinya: …"); em dashes.',
    'PRODUCT CONTEXT (when given): every action is real use of THIS product from its allowed actions (or holding or showing it), in its setting, at its real size, in the order of real use, in the state that step has (closed or open, off or on, empty or filled); nothing from its "never show" list. Its problem may be the opening when the form starts on a problem. SPEAKER (when CONTEXT names one): the vo is said by that typical buyer, in their words (' + L.speakerEx + '), never a word from "Never say"; CONTEXT is written in Indonesian: take its meaning, never its words, when LANGUAGE is not Indonesia.',
    'TALKING ON CAMERA (scenes with "speaker": podcast, interview, seminar): people react to a concrete word or detail of the line before and add one new thing; a bare reaction ("Oh, gitu?") is never a whole line; never repeat back what the other just said. The example lines in the angle show the shape only: never copy their words.',
    'SCREEN TEXT: 2-4 words per scene, never a copy of the vo; a label that helps a muted viewer (a number, a size, what is in the box).',
    'ACTION: one physical action a single real shot can show: no time jump, no transformation inside a shot, no object appearing, no second action ("lalu", "kemudian"); hands keep the same grip. A before/after is two shots.',
    'Return (fill the fields in this order): {"lead":"gambar|kata","plan":"","angle":"","hookType":"","hook":"","setting":"","scenes":[{"fn":"hook","action":"","shot":"close-up|medium|wide|top-down","vo":"","screen":"","showsProduct":true,"hands":true,"speaker":""}],"weakness":"","question":"","analysis":{"buyer":"","problem":"","usp":[""],"doubt":"","answer":"","reason":""},"caption":{"title":"","detail":""},"hooks":[{"type":"","vo":"","screen":""}]}',
    '"setting" = ONE concise concrete lived-in Indonesian indoor room for this video (ordinary everyday furniture/surfaces, even indoor ceiling/room light; never a list of alternatives or "or" choices, no bright glowing window or harsh backlight, no sterile empty white studio; vary naturally between videos). "lead" (LEAD in the user message): gambar = the shots lead and the talk says what is on screen; kata = a person talks to the camera and the shots follow the words (the product held up when named, the part pointed at). "hooks" = more opening lines for A/B tests, as many as hooksWanted (2 when missing), each a different hook type with a different first word, same rules. "question" = one question that invites comments about the viewer\'s own situation, not "setuju gak?". caption.title and caption.detail follow CAPTION VOICE (the strongest usp or the buyer doubt may be the moment the detail tells, in that voice). "weakness" = the buyer doubt and its answer in one short line, never a flaw. "analysis" values are short notes in Indonesian for the user.'
  ].join('\n\n');
}

/** Seconds of the whole video and the most words all vo lines may have together, the closing included (≈2.6 words/s,
 * room for pauses). */
export function lengthOf(duration) {
  const d = Number(duration) || 20;
  // real affiliate voices run about 3 words a second; the clip timeline counts 2.6, so the budget stays just under it
  const words = Math.max(6, Math.round(d * WORDS_PER_SECOND * 0.95));
  // a floor too: a video clip that speaks its own lines (Veo / Nexabot) and runs seconds past the last line gets the
  // last line said again or made-up words ("biar gak lupa, biar gak lupa")
  const least = Math.min(words - 2, Math.max(4, Math.round(d * WORDS_PER_SECOND * 0.6)));
  return { seconds: d, maxWordsAllVo: words, minWordsAllVo: least, rule: 'All vo lines together, your closing included, fit ' + d + ' seconds of talk from the first second until the last half second, about 3 words a second: between ' + least + ' and ' + words + ' words in total. Fewer leaves the video running with nobody talking, and the video AI then repeats a line.' };
}

// formats where a person speaks to the camera: the words lead; every other format is planned shot by shot
const WORDS_LEAD = ['interview', 'podcast', 'seminar'];
const EITHER = ['review', 'listicle', 'ugc'];
export function leadOf(o) {
  const x = o || {};
  if (x.silent) return 'gambar: no words at all, the shots carry the video';
  if (x.speech === 'talk' || WORDS_LEAD.includes(x.angle)) return 'kata: the person says the lines to the camera; each action is that person with the product and the gesture the words call for';
  if (EITHER.includes(x.angle)) return 'gambar or kata: kata only when the person speaks to the camera in most scenes (speech mix or talk), else gambar (voice over shots of the product in use)';
  return 'gambar: plan the shots first in the order of real use, then say what each shot shows';
}

const opening = (hook) => (hook ? String(hook).split(/\s+/).slice(0, 3).join(' ') : '');

/** Mirror Selfie: what the brain has to know to write the pose of every scene (the hook included) itself. */
export function posesBrief(o) {
  return {
    rule: 'You write the action of every scene: ONE physical action that shows THIS item, planned from what it really is (its cut, fabric, parts, how it is worn). An expression or a free-hand gesture appears only when it belongs to that same action; never an extra one added to it, and never a generic pose with no link to the item (a finger snap, a peace sign, heart hands).',
    hook: 'Scene 1 is the hook: the item is worn and seen from the first frame, already moving, and that action itself shows the hookType you picked (the problem, the result, or something that makes the viewer want the next shot). ' + (o && o.silent ? 'Nobody talks, so the action and the screen text carry the hook together.' : 'The first vo line is about what this action shows.'),
    limits: 'One hand always holds the phone at the same height, so only the other hand is free. ' + (o && o.talent === 'dna' ? 'The face shows.' : 'The face stays hidden behind the phone, so no action depends on the face.') + ' The person stays in front of the mirror and keeps the same outfit.'
  };
}

/** The sudut (what a video is about) the brain picks from. */
const sudutList = (list) => (list || []).map((f) => ({ name: f[1], about: f[2] }));

/** Several videos of one product written in one answer: what each one gets and how they differ. */
export function videosBrief(list) {
  const first = list[0];
  const made = (first.avoid || []).filter((p) => p.sibling);
  return {
    count: list.length,
    task: 'Write ' + list.length + ' different videos of this product in this ONE answer. Everything else in this message holds for each of them.',
    differ: 'Plan all of them before writing. Each video is its own idea: another sudut, another hookType, another product detail or fact in the lead, another first shot and another set of screen texts. Two videos never share an opening line, an opening action or the same order of shots.',
    sudut: sudutList(first.sudut),
    sudutRule: 'Give every video its own sudut from the list, only one the FACTS support and that fits the angle; its hook and shots come from it.',
    ...(made.length ? { alreadyMade: made.map((p) => ({ hook: p.hook, hookType: p.hookType, sudut: p.focus || '', shots: p.shots || [] })), alreadyMadeRule: 'These videos of the product exist already: the new ones differ from them the same way.' } : {}),
    each: list.map((o, i) => ({ video: i + 1, closing: o.silent ? null : closingBrief(o) })),
    return: 'Instead of one object return {"videos":[…]} with exactly ' + list.length + ' entries in the order of "each". Every entry is the WHOLE object of the Return shape, complete, plus "sudut" (the name you picked) as its first field.'
  };
}

export function userPrompt(facts, opts) {
  const o = opts || {};
  return {
    FACTS: factsText(facts),
    SALES: o.sales ? salesPrompt(o.sales, o.language) : null,
    CONTEXT: o.context ? contextText(o.context, o.voiceGender === 'male' || o.voiceGender === 'female' ? o.voiceGender : null) : null,
    product: facts.shortName,
    angle: o.angle + ': ' + angleScript(o.angle),
    // the sudut of this video (2nd, 3rd … video of a product): what this one is about, unlike the product's other videos
    focus: o.focus ? { sudut: o.focus.name, about: o.focus.about, rule: 'This video is about this sudut from hook to closing. Its hook, moment and kesan come from it, inside the format of the angle above. Facts only.' } : null,
    hookTypeAvoid: o.avoid && o.avoid.length ? [...new Set(nearOf(o.avoid).map((p) => p.hookType).filter(Boolean))] : o.prevHookType || null,
    openingAvoid: o.avoid && o.avoid.length ? o.avoid.map((p) => opening(p.hook)).filter(Boolean) : o.prevHook ? opening(o.prevHook) : null,
    // the 2nd, 3rd … video of the same product: a new hook, another hook type, the angle above
    videoOf: o.video ? { video: o.video, of: o.of, task: 'Another video of the same product. Use a hook type not in hookTypeAvoid, an opening not in openingAvoid, and tell it through the angle given above. Do not reuse lines of the earlier videos.', earlierShots: (o.avoid || []).filter((p) => p.sibling && p.shots && p.shots.length).map((p) => p.shots), shotRule: 'Every scene action differs from the shots in earlierShots: another first shot, other moves and other spots of the room. A video that opens like an earlier one looks copied.', earlierHooks: (o.avoid || []).filter((p) => p.sibling).map((p) => p.hook), earlierSudut: [...new Set((o.avoid || []).filter((p) => p.sibling && p.focus).map((p) => p.focus))] } : null,
    sceneCount: sceneCount(o.duration),
    // the structure for this length (15 s = 5 beats, 20 s = 6): a guide the angle may override
    form: formOf(o),
    beats: beatsFor(o.duration).map((b, i) => ({ scene: i + 1, fn: b.fn, time: b.time, goal: b.goal })),
    // the video length the lines must fit when said unhurried (the closing line is added by the extension)
    length: o.fitSeconds ? Object.assign(lengthOf(o.duration), { clip: o.fitSeconds, rule: 'Storyboard full: the whole video is ONE Flow clip of ' + o.fitSeconds + ' seconds, your closing included. The talk runs at about 3 words a second: at most ' + lengthOf(o.fitSeconds).maxWordsAllVo + ' and at least ' + lengthOf(o.fitSeconds).minWordsAllVo + ' words in all your vo lines together (a clip that runs on after the last line gets that line said twice): spoken sentences that may run on from one shot into the next (never a headline). Fewer ideas, not fewer verbs. Longer lines are measured and sent back to be shortened.' }) : lengthOf(o.duration),
    talent: angleTalent(o.angle, o.talent),
    // Output suara (stage.js speechOf): which scenes the saved person says to the camera, the rest is voice-over
    speech: o.silent ? 'NO WORDS: this video has no voice at all, nobody talks and there is no voice-over. Every vo is "" (the closing too). Tell it only with poses and movement; the screen text (2-4 words per scene) carries the message to a muted viewer.'
      : o.speech === 'talk' ? 'The saved person says EVERY line on camera, face shown, looking into the lens. Write each action as that person holding or using the product while talking to the camera.'
      : o.speech === 'mix' ? 'The saved person says the hook, kesan, ragu and cta lines on camera, face shown, looking into the lens; write those actions as the person talking to the camera with the product. The other scenes are voice-over over product shots: the person shows the product without talking.'
        : o.speech === 'vo' && o.talent === 'dna' ? 'Voice-over only: the saved person may be seen using the product but never talks to the camera; no line is written as said on camera.' : null,
    hooksWanted: Math.max(2, Number(o.hooks) || 0),
    ...(o.angle === 'mirror' ? { poses: posesBrief(o) } : {}),
    // one video: a few sudut to choose from, so the same product written again starts from another idea
    ...(o.sudut && o.sudut.length && !o.many ? { sudut: { choices: sudutList(o.sudut), rule: 'Pick the ONE sudut the FACTS support best and that fits the angle; the hook and the shots come from it. When none fits, use your own.' } } : {}),
    // the closing is written by the brain in the speaker's words: what to point to and where the link is
    closing: o.silent || o.many ? null : closingBrief(o),
    // lines of earlier videos (any product): never said again, nor with a word swapped
    linesUsedBefore: !o.silent && o.usedLines && o.usedLines.length ? o.usedLines.slice(-60) : null,
    // AI Studio expression tags (Pengaturan → Suara): voiced before a line, never shown in subtitles
    expressions: o.expressions && o.expressions.length ? { tags: o.expressions, rule: 'Optional "expr" on a scene: ONE tag from tags (the bare word, no < >) the voice performs right before that line, where a real person would do it: a breath before admitting something, a chuckle at a funny detail. At most 2 scenes, the rest "". Never put a tag or brackets inside vo.' } : null,
    hookTypes: HOOK_TYPES,
    // who leads this video: the picture (shots first, the voice names what is on screen) or the words (an opinion said to the camera)
    LEAD: leadOf(o),
    PHOTOS: o.images && o.images.length ? 'The attached photos are the real product: plan the shots from what it really looks like (its parts, buttons, lid, label, colours, what is in the pack); never show or name a part it does not have.' : null,
    ...(o.many ? { videos: videosBrief(o.many) } : {})
  };
}

/** More A/B opening lines for a script written with fewer hooks than Versi hook A/B asks (Hook screen → Tambah hook). */
export function moreHooksPrompt(script, facts, want) {
  const have = [{ type: script.hookType || '', vo: script.scenes[0].vo }].concat(script.hooks || []);
  return {
    FACTS: factsText(facts),
    product: facts.shortName,
    task: 'Write ' + want + ' more opening lines (hooks) for this video, for A/B tests. Same rules as the script: facts only, spoken words, the first scene\'s action and screen text style. Spread them over the hook types, unused types first; when there are more hooks than types, a type comes back with a clearly different situation. Each with a different first word. Never reuse or rephrase an existing hook.',
    existingHooks: have.map((h) => ({ type: h.type, vo: h.vo })),
    firstSceneAction: script.scenes[0].action,
    hookTypes: HOOK_TYPES,
    return: '{"hooks":[{"type":"","vo":"","screen":""}]}'
  };
}
/** Adds the new hooks (no duplicates of the main or an existing one); returns how many were added. */
export function addHooks(script, raw, max) {
  const seen = new Set([script.scenes[0].vo].concat((script.hooks || []).map((h) => h.vo)).map((v) => v.toLowerCase().trim()));
  const got = (Array.isArray(raw && raw.hooks) ? raw.hooks : []).map((h) => ({ type: String(h.type || ''), vo: String(h.vo || '').trim(), screen: String(h.screen || '').trim() })).filter((h) => h.vo && !seen.has(h.vo.toLowerCase()) && seen.add(h.vo.toLowerCase()));
  script.hooks = (script.hooks || []).concat(got).slice(0, max);
  return got.length;
}

/** Normalise the AI's JSON into the shape the panel uses; the CTA scene is written here from the market table. */
export function normaliseScript(raw, facts, opts) {
  const o = opts || {};
  const n = sceneCount(o.duration);
  const scenes = (Array.isArray(raw && raw.scenes) ? raw.scenes : []).filter((s) => s && typeof s === 'object').slice(0, n).map((s, i) => ({
    n: i + 1, fn: FUNCS.includes(s.fn) ? s.fn : (beatsFor(o.duration)[i] || { fn: 'poin' }).fn === 'cta' ? 'poin' : (beatsFor(o.duration)[i] || { fn: 'poin' }).fn, vo: stripTags(s.vo), screen: String(s.screen || '').trim(),
    action: String(s.action || '').trim(), shot: String(s.shot || 'medium').trim(), showsProduct: s.showsProduct !== false, hands: s.hands !== false,
    // expr: an allowed AI Studio expression tag voiced before the line (o.expressions), never in vo/subtitles
    ...(o.expressions && o.expressions.includes(String(s.expr || '').replace(/[<>\s]/g, '').toLowerCase()) ? { expr: String(s.expr).replace(/[<>\s]/g, '').toLowerCase() } : {}),
    // Podcast / Seminar: who says the line on camera (host | tamu | pembicara)
    ...(isSpoken(o.angle) ? { speaker: speakerFor(o.angle, s) } : {})
  }));
  if (!scenes.length) throw new Error('AI teks tidak mengembalikan scene');
  // ASMR: no voice at all, only the sounds of the product
  if (o.angle === 'asmr') scenes.forEach((s) => { s.vo = ''; delete s.expr; });
  const last = scenes[scenes.length - 1];
  if (last.fn !== 'cta') scenes.push(Object.assign({ n: scenes.length + 1, fn: 'cta', vo: '', screen: '', action: o.moves && o.moves.length ? '' : 'the product rests in frame, hands still', shot: 'medium', showsProduct: true, hands: false }, isSpoken(o.angle) ? { speaker: speakerFor(o.angle, { fn: 'cta' }) } : {}));
  const cta = scenes[scenes.length - 1];
  const question = String((raw && raw.question) || '').trim();
  // the ending follows the batch rotation (doc: not every video ends on "cek keranjang")
  const style = o.ctaStyle || 'link';
  // the brain's own closing when it says what the style asks; the market table only when it does not
  const own = ownClosing(cta.vo, style, o);
  const table = closingLines(style, question, o);
  Object.assign(cta, { vo: own || table.vo, screen: table.screen, ownClosing: !!own });
  if (o.silent) scenes.forEach((x) => { x.vo = ''; delete x.expr; });
  // Mirror Selfie: the brain's own poses; a scene it left empty gets a move that fits the item
  if (o.moves && o.moves.length) scenes.forEach((x, i) => { if (!x.action) x.action = o.moves[i % o.moves.length]; });
  if (!cta.action) cta.action = 'the product rests in frame, hands still';
  scenes.forEach((s, i) => { s.n = i + 1; });
  const t = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  const setting = String((raw && raw.setting) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return {
    ...(raw && raw.sudut ? { sudut: String(raw.sudut).trim().slice(0, 80) } : {}),
    ...(setting ? { setting } : {}),
    ...(o.silent ? { silent: true } : { lead: /kata/i.test(String((raw && raw.lead) || '')) ? 'kata' : 'gambar', plan: t(raw && raw.plan) }),
    language: o.language || 'Indonesia', ctaStyle: o.ctaStyle || 'link', angle: o.lockAngle || (o.angle && !isRotating(o.angle)) ? String(o.angle || '') : String((raw && raw.angle) || o.angle || ''), hookType: String((raw && raw.hookType) || ''), hook: scenes[0].vo,
    scenes, weakness: String((raw && raw.weakness) || '').trim(), question, analysis: analysisOf(raw && raw.analysis),
    caption: { title: String(((raw && raw.caption) || {}).title || '').trim(), detail: String(((raw && raw.caption) || {}).detail || '').trim() },
    hooks: (Array.isArray(raw && raw.hooks) ? raw.hooks : []).slice(0, Math.max(2, Number(o.hooks) || 0)).map((h) => ({ type: String(h.type || ''), vo: String(h.vo || '').trim(), screen: String(h.screen || '').trim() })).filter((h) => h.vo)
  };
}

/** The product analysis the script was written from: short notes, shown on the Naskah screen. */
/**
 * The closing scene's spoken line and screen text for one ending style (Naskah lets the user pick another one).
 * o: { platform, language, affiliate } — an affiliate link lives in the caption, so the video points there.
 */
export function closingLines(style, question, o) {
  const lang = (o && o.language) || 'Indonesia';
  let spoken = spokenCta((o && o.platform) || 'tiktok', lang, style, question);
  const AFF_SAY = { Indonesia: 'Link belinya aku taruh di caption ya.', Malaysia: 'Link beli ada kat caption tau.', English: 'The link to buy it is in the caption.' };
  if (o && o.affiliate && /keranjang|beg kuning|cart|bawah video|\bbio\b|deskripsi|description/i.test(spoken)) spoken = AFF_SAY[lang] || AFF_SAY.Indonesia;
  let screen = ctaScreen(style, lang);
  if (o && o.affiliate && /keranjang|beg|below/i.test(screen)) screen = { Indonesia: 'Link di caption', Malaysia: 'Link kat caption', English: 'Link in caption' }[lang] || 'Link di caption';
  return { vo: (style === 'tanya' || style === 'komen' ? spoken : (spoken + ' ' + (question || ''))).trim(), screen };
}

const LINK_PLACE = {
  Indonesia: { caption: 'link di caption', tiktok: 'keranjang kuning', shopee: 'produk di bawah video', reels: 'link di bio', shorts: 'link di deskripsi' },
  Malaysia: { caption: 'link kat caption', tiktok: 'beg kuning', shopee: 'produk bawah video', reels: 'link kat bio', shorts: 'link kat deskripsi' },
  English: { caption: 'the link in the caption', tiktok: 'the orange cart', shopee: 'the product under the video', reels: 'the link in bio', shorts: 'the link in the description' }
};
const linkPlace = (o) => { const L = LINK_PLACE[(o && o.language) || 'Indonesia'] || LINK_PLACE.Indonesia; return o && o.affiliate ? L.caption : L[(o && o.platform) || 'tiktok'] || L.tiktok; };
/** What the closing has to do, for the brain to say in its own words (the ending style rotates per video). */
export function closingBrief(o) {
  const style = (o && o.ctaStyle) || 'link', where = linkPlace(o);
  const want = {
    link: 'point to where they buy it: ' + where,
    tanya: 'end on your "question": one question about the viewer\'s own situation, so they answer in the comments',
    simpan: 'ask them to save this video, with a reason that fits this product or this moment',
    komen: 'invite a comment of one word to get the link',
    lembut: 'point softly to the details behind the link (' + where + '), no push',
    cek: 'ask them to check the size or fit against their own space or body first, the link is ' + where
  }[style] || 'point to where they buy it: ' + where;
  return { style, do: want, linkIs: where, rule: 'Short and plain, max 12 words; the usual way creators say it is fine.' };
}
const plainWords = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
/** The brain's closing, kept when it does what the style asks and is not a stock line; else ''. */
export function ownClosing(vo, style, o) {
  const v = stripTags(vo).replace(/\s+/g, ' ').trim();
  const n = plainWords(v).length;
  if (!v || n < 2 || n > 16) return '';
  const lang = (o && o.language) || 'Indonesia';
  // a usual closing ("cek keranjang kuning ya") is how real creators end: it is kept like any other own closing
  const link = /link|keranjang|caption|\bbio\b|deskripsi|bawah video|beg kuning|cart|description|pautan/i;
  if (o && o.affiliate && /keranjang|beg kuning|\bcart\b|\bbio\b|deskripsi|description/i.test(v)) return '';
  const ok = {
    link: link.test(v), lembut: link.test(v), cek: /cek|check|ukur|saiz|size|muat|fit/i.test(v),
    komen: /komen|comment/i.test(v), simpan: /simpan|save/i.test(v), tanya: /\?\s*$/.test(v)
  }[style];
  return ok === false ? '' : v;
}

export function analysisOf(a) {
  if (!a || typeof a !== 'object') return null;
  const t = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const out = { buyer: t(a.buyer), problem: t(a.problem), usp: (Array.isArray(a.usp) ? a.usp : [a.usp]).map(t).filter(Boolean).slice(0, 3), doubt: t(a.doubt), answer: t(a.answer), reason: t(a.reason) };
  return out.buyer || out.problem || out.usp.length || out.doubt ? out : null;
}

/** The rewrite request: only the failing lines, each with its findings. */
export function rewritePrompt(script, report) {
  const again = report.whole.some((f) => /sama dengan video/.test(f.rule));
  // a finding in the scene action (it contradicts the product context) sends the action too, to be rewritten
  const act = report.byScene.some((x) => x.findings.some((f) => f.field === 'aksi'));
  const bad = report.byScene.filter((x) => x.findings.length || (again && x.n === 1)).map((x) => ({ scene: x.n, vo: script.scenes[x.n - 1].vo, screen: script.scenes[x.n - 1].screen, ...(x.findings.some((f) => f.field === 'aksi') ? { action: script.scenes[x.n - 1].action } : {}), problems: x.findings.map((f) => (f.field === 'aksi' ? 'action: ' : '') + f.rule + (f.phrase ? ': "' + f.phrase + '"' : '')).concat(again && x.n === 1 ? ['opening repeats an earlier video: write a new opening'] : []) }));
  const frag = report.byScene.some((x) => x.findings.some((f) => /judul|daftar kata|kalimat kembar|daftar sifat|pola spesifikasi|kalimat potongan/.test(f.rule)));
  return Object.assign({ task: 'Rewrite ONLY these scenes so every problem is gone. Keep the meaning, keep facts only, same JSON shape. A line that runs the product down (menjelekkan produk) becomes the buyer doubt answered with a fact, on the product\'s side; when "whole" names menjelekkan produk (kekurangan), rewrite weakness the same way. Each line says what its scene shows (the step, the detail, the fact the shot proves) in the voice of the script: an honest reaction, what they expected vs how it is, the moment of use; never a product description, the shop\'s wording, or a result or event the facts do not give.', scenes: bad, ...(frag ? { headline_fix: 'A line sent back as a headline, a word list or a template is rewritten as ONE spoken sentence about what its shot shows, with a verb: e.g. "Lima susun, kokoh." → "Lima susun, aku taruh sepatu sekeluarga di sini." (shape only, never these words); never add an invented moment, a past day or a family member. It may be up to 4 words longer than before; to stay in time say one idea less elsewhere, never cut the verb.' } : {}), whole: report.whole.map((f) => f.rule + (f.phrase ? ': ' + f.phrase : '')), return: (again ? '{"hookType":"",' : '{') + '"scenes":[{"scene":1,"vo":"","screen":""' + (act ? ',"action":""' : '') + '}],"weakness":""}' }, again ? { hookTypeNow: script.hookType, hookTypes: HOOK_TYPES } : {});
}

export function applyRewrite(script, raw) {
  for (const r of (raw && raw.scenes) || []) {
    const s = script.scenes[Number(r.scene) - 1];
    if (!s) continue;
    if (s.fn === 'cta') { const v = r.vo && ownClosing(r.vo, script.ctaStyle || 'link', { language: script.language, affiliate: /caption/i.test(s.screen || '') }); if (v) s.vo = v; continue; }
    if (r.vo) s.vo = String(r.vo).trim();
    if (r.screen) s.screen = String(r.screen).trim();
    if (r.action) s.action = String(r.action).trim();
  }
  if (raw && raw.weakness) script.weakness = String(raw.weakness).trim();
  if (raw && raw.hookType) script.hookType = String(raw.hookType).trim();
  script.hook = script.scenes[0].vo;
  return script;
}

const wordCount = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
// formats that are mostly quiet on purpose (ASMR whispers, Mirror Selfie, Showcase): their lines are never lengthened
// to fill a speaking clip, their word limits win
const QUIET = ['asmr', 'mirror', 'showcase', 'tryon', 'flatlay', 'spill'];
const fills = (opts) => !!(opts && opts.fillVoice && !QUIET.includes(opts.angle));
const filler = (n) => Array(n).fill('x').join(' ');
/** Seconds of the whole script said unhurried (the speech-fitted timeline of the Scene screen). */
export const scriptSeconds = (script) => Math.round(timeline(script.scenes).total * 10) / 10;

/**
 * The script against one Flow clip of `clip` seconds (Storyboard full). → null when it fits, else
 * { seconds, clip, minFits, scenes: [{ n, words, target }] }: the same share cut from every spoken line (at least 3
 * words each) until the simulated timeline fits; minFits = false when even 3-word lines cannot fit.
 */
export function fitPlan(script, clip) {
  const seconds = scriptSeconds(script);
  if (!clip || seconds <= clip + 0.05) return null;
  const spoken = script.scenes.filter((s) => s.fn !== 'cta' && wordCount(s.vo));
  const sim = (t) => timeline(script.scenes.map((s) => { const k = spoken.indexOf(s); return k < 0 ? s : { n: s.n, vo: filler(t[k]) }; })).total;
  const floor = spoken.map((s) => Math.min(3, wordCount(s.vo)));
  let t = floor;
  for (let r = 0.9; r >= 0.15; r -= 0.05) {
    const x = spoken.map((s, k) => Math.max(floor[k], Math.floor(wordCount(s.vo) * r)));
    if (sim(x) <= clip + 0.05) { t = x; break; }
  }
  return { seconds, clip, minFits: sim(floor) <= clip + 0.05, scenes: spoken.map((s, k) => ({ n: s.n, words: wordCount(s.vo), target: t[k] })).filter((x) => x.target < x.words) };
}

/** Seconds of talking alone (no pauses, silent scenes count 0). */
export const talkSeconds = (script) => Math.round(script.scenes.reduce((a, s) => a + speechSeconds(s.vo), 0) * 10) / 10;
const GAP = 2;
/**
 * The other side of fitPlan, for a clip that says its own lines: when the talking ends more than GAP seconds before
 * the clip does, the video AI fills the rest by saying a line again or inventing words. → null when it is filled, else
 * { talk, clip, scenes: [{ n, words, target }] }: the missing words spread over the spoken lines (not the closing
 * line), each at most 14 words.
 */
export function fillPlan(script, clip) {
  const talk = talkSeconds(script);
  if (!clip || clip - talk <= GAP) return null;
  // the hook (the video's own opener, short on purpose, different per video of a product) and the CTA keep their words
  const spoken = script.scenes.filter((s) => s.fn !== 'cta' && s.fn !== 'hook' && wordCount(s.vo) && wordCount(s.vo) < 18);
  if (!spoken.length) return null;
  let need = Math.ceil((clip - 2.5 - talk) * WORDS_PER_SECOND);
  const target = spoken.map((s) => wordCount(s.vo));
  for (let k = 0; need > 0 && target.some((t) => t < 18); k = (k + 1) % spoken.length) if (target[k] < 18) { target[k]++; need--; }
  return { talk, clip, scenes: spoken.map((s, k) => ({ n: s.n, words: wordCount(s.vo), target: target[k] })).filter((x) => x.target > x.words) };
}

/** A clip too short for the closing question: the spoken CTA keeps its call, the question stays in the caption. */
function dropCtaQuestion(script) {
  const cta = script.scenes[script.scenes.length - 1];
  const q = String(script.question || '').trim();
  if (!cta || cta.fn !== 'cta' || !q || !cta.vo.endsWith(q) || cta.vo.trim() === q) return false;
  cta.vo = cta.vo.slice(0, cta.vo.length - q.length).trim();
  return true;
}

/**
 * Storyboard full: the script must fit its one clip. Measured with the Scene screen's timeline; when it is longer, one
 * shortening rewrite (the normal rewrite pass with a "shorten to N words" finding per line). The shorter script is kept
 * unless it breaks a check the old one passed. → { script, report }
 */
const findCount = (r) => r.byScene.reduce((a, x) => a + x.findings.length, 0) + r.whole.length;
async function fitClip(ask, script, report, facts, opts) {
  const clip = Number(opts.fitSeconds);
  let plan = fitPlan(script, clip);
  if (!plan) { ({ script, report } = await fillClip(ask, script, report, facts, opts)); script.fit = { seconds: scriptSeconds(script), clip, over: !!fitPlan(script, clip), talk: talkSeconds(script), short: !!(fills(opts) && fillPlan(script, clip)) }; return { script, report }; }
  // a closing question that keeps even the shortest lines over the clip goes first (no rewrite could fix that)
  if (!plan.minFits && dropCtaQuestion(script)) plan = fitPlan(script, clip);
  if (plan && plan.scenes.length) {
    const before = JSON.parse(JSON.stringify(script));
    const why = (x) => ({ field: 'vo', rule: 'terlalu panjang untuk klip ' + clip + ' dtk (naskah ±' + plan.seconds + ' dtk): pendekkan jadi maks ' + x.target + ' kata, tetap satu kalimat utuh yang diucapkan orang (buang satu ide, bukan kata kerjanya; jangan jadi judul atau daftar kata)', phrase: '' });
    const asked = { byScene: report.byScene.map((b) => { const x = plan.scenes.find((y) => y.n === b.n); return x ? Object.assign({}, b, { findings: b.findings.concat(why(x)) }) : b; }), whole: report.whole };
    const fix = await ask(systemPrompt(opts.language || 'Indonesia'), rewritePrompt(script, asked));
    const next = applyRewrite(script, fix);
    const rep = checkWith(next, facts, opts);
    // kept only when it breaks nothing new: a shortened script that turned lines into word lists stays out
    if (scriptSeconds(next) < plan.seconds && (rep.ok || findCount(rep) <= findCount(report))) { script = next; report = rep; }
    else script = before;
  }
  // still too long: the question goes, the call to action stays
  if (fitPlan(script, clip)) dropCtaQuestion(script);
  ({ script, report } = await fillClip(ask, script, report, facts, opts));
  script.fit = { seconds: scriptSeconds(script), clip, over: !!fitPlan(script, clip), talk: talkSeconds(script), short: !!(fills(opts) && fillPlan(script, clip)) };
  return { script, report };
}

/** A clip that speaks its own lines and would run on silent: the lines are made longer once (kept only when better). */
async function fillClip(ask, script, report, facts, opts) {
  // two tries: a first lengthening that still leaves a gap gets one more pass from where it got to
  for (let i = 0; i < 2; i++) {
    const r = await fillOnce(ask, script, report, facts, opts);
    if (r.script === script) break;
    ({ script, report } = r);
    if (!fillPlan(script, Number(opts.fitSeconds))) break;
  }
  return { script, report };
}
async function fillOnce(ask, script, report, facts, opts) {
  const clip = Number(opts.fitSeconds);
  const plan = fills(opts) ? fillPlan(script, clip) : null;
  if (!plan || !plan.scenes.length) return { script, report };
  const why = (x) => ({ field: 'vo', rule: 'terlalu pendek untuk klip ' + clip + ' dtk (bicara ±' + plan.talk + ' dtk, sisanya kosong dan AI video akan mengulang kalimat): panjangkan jadi sekitar ' + x.target + ' kata dengan hal lain yang terlihat di gambar scene ini (bagian produk, langkahnya, hasilnya) atau satu fakta dari FACTS; tanpa cerita karangan, bukan kata pengisi, bukan mengulang kalimat lain', phrase: '' });
  const asked = { byScene: report.byScene.map((b) => { const x = plan.scenes.find((y) => y.n === b.n); return x ? Object.assign({}, b, { findings: b.findings.concat(why(x)) }) : b; }), whole: report.whole };
  const fix = await ask(systemPrompt(opts.language || 'Indonesia'), rewritePrompt(script, asked));
  // applyRewrite changes the script it gets: a copy, so a lengthened script that fails is dropped whole
  const next = applyRewrite(JSON.parse(JSON.stringify(script)), fix);
  // the rewrite may touch the hook all the same: it is put back as it was written
  const h0 = script.scenes.find((x) => x.fn === 'hook'), h1 = h0 && next.scenes.find((x) => x.n === h0.n);
  if (h1) { h1.vo = h0.vo; h1.screen = h0.screen; next.hook = script.hook; }
  const rep = checkWith(next, facts, opts);
  if (talkSeconds(next) > plan.talk && !fitPlan(next, clip) && (rep.ok || findCount(rep) <= findCount(report))) return { script: next, report: rep };
  return { script, report };
}

/** The checks of a script, plus its lines against the lines of earlier videos (opts.usedLines). */
function checkWith(script, facts, opts) {
  const r = checkScript(script, facts, opts.prev, opts.context);
  if (opts.silent) {
    // a video without words: only what is not about speech is left (screen text, actions, the doubt answer)
    r.byScene.forEach((x) => { x.findings = x.findings.filter((f) => f.field === 'aksi' || /teks layar|layar/.test(f.rule)); });
    r.whole = r.whole.filter((f) => !/ritme|kalimat|kata|jawaban keraguan/.test(f.rule));
  } else usedLineFindings(script.scenes, opts.usedLines).forEach((f) => r.byScene[f.n - 1].findings.push(f));
  r.ok = r.byScene.every((x) => !x.findings.length) && !r.whole.length;
  return r;
}

/**
 * Write and check one script. ask(system, user) → parsed JSON (llm.askJSON wrapper).
 * → { script, report, state: 'ok' | 'review' }  ('review' = still failing after 2 rewrites: the user decides)
 */
export async function writeScript(ask, facts, opts) {
  // the first write sees the product photos (when there are any): the shots are planned from what it really looks like
  let raw = await ask(systemPrompt(opts.language || 'Indonesia'), userPrompt(facts, opts), opts.images && opts.images.length ? opts.images : undefined);
  // an answer without scenes (cut off, or only a part of the JSON came back): asked once more before giving up
  if (noScenes(raw)) raw = await ask(systemPrompt(opts.language || 'Indonesia'), Object.assign(userPrompt(facts, opts), { IMPORTANT: 'The last answer had no "scenes" array. Return the WHOLE JSON object of the Return shape, with every scene in "scenes", nothing cut off.' }));
  return finishScript(ask, raw, facts, opts);
}
const noScenes = (r) => !r || !Array.isArray(r.scenes) || !r.scenes.some((x) => x && typeof x === 'object');

/**
 * The scripts of several videos of one product from ONE request (list: the options of each video, same product and
 * angle). Each answer is checked on its own and only a failing one is rewritten; a video missing from the answer is
 * asked alone. done(i, { script, report, state } | { error }) is called as soon as a video is ready.
 */
export async function writeScripts(ask, facts, list, done) {
  const first = list[0];
  let got = [];
  if (list.length > 1) {
    let raw = null;
    try { raw = await ask(systemPrompt(first.language || 'Indonesia'), userPrompt(facts, Object.assign({}, first, { many: list })), first.images && first.images.length ? first.images : undefined, list.length); }
    // too long for this brain (cut off or not finished in time): the videos are written one by one instead
    catch (e) { if (!/json|terlalu lama|timeout|timed out/i.test(String(e && e.message))) throw e; }
    got = raw && Array.isArray(raw.videos) ? raw.videos : [];
  }
  const ready = [];
  for (let i = 0; i < list.length; i++) {
    // checked against the product's other videos: the ones made before and the ones of this answer
    const avoid = (list[i].avoid || []).concat(ready);
    const opts = Object.assign({}, list[i], { avoid: avoid.length ? avoid : null, prev: (list[i].prev || []).concat(avoid.filter((p) => p.sibling)) });
    let r;
    try { r = noScenes(got[i]) ? await writeScript(ask, facts, opts) : await finishScript(ask, got[i], facts, opts); }
    catch (e) { if (/dihentikan|dibatalkan/i.test(String(e && e.message))) throw e; r = { error: e }; }
    if (r.script) ready.push(videoBrief(r.script));
    done(i, r);
  }
}
/** What the next videos of the product need to know about one that is written. */
export const videoBrief = (script) => ({ hook: script.hook, angle: script.angle, hookType: script.hookType, focus: script.sudut || '', sibling: true, shots: (script.scenes || []).map((s) => s.action).filter(Boolean).slice(0, 8) });

/** The checks, rewrites and clip fit of one answer. */
async function finishScript(ask, raw, facts, opts) {
  let script = normaliseScript(raw, facts, opts);
  // the script keeps the context it was written for: later checks (Naskah screen) read it from there
  if (opts.context) script.context = opts.context;
  // a caption sentence that runs the product down is dropped right away: a rewrite only touches the scenes
  const noDown = (t) => String(t || '').split(/(?<=[.!?])\s+/).filter((x) => !downTalk(x)).join(' ').trim();
  if (script.caption) { script.caption.title = noDown(script.caption.title); script.caption.detail = noDown(script.caption.detail); }
  let report = checkWith(script, facts, opts);
  const onlyShape = (r) => !r.ok && !r.whole.length && r.byScene.every((x) => x.findings.every((f) => /judul|daftar kata|kalimat kembar|daftar sifat|pola spesifikasi|kalimat potongan/.test(f.rule)));
  for (let i = 0; i < 2 + (onlyShape(report) ? 1 : 0) && !report.ok; i++) {
    const fix = await ask(systemPrompt(opts.language || 'Indonesia'), rewritePrompt(script, report));
    script = applyRewrite(script, fix);
    report = checkWith(script, facts, opts);
  }
  // Storyboard full (opts.fitSeconds = the one clip): measured after the brain answers, shortened once when too long
  if (opts.fitSeconds && !opts.silent) ({ script, report } = await fitClip(ask, script, report, facts, opts));
  // the caption is not spoken: a made-up weakness in it ("tapi agak manis") that says the opposite of the fact sheet
  // is left out; a problem the product solves ("muka berminyak?") stays
  // and a sentence that runs the product down ("sayangnya …", "kurangnya …") never goes into a promotion caption
  // and size advice the fact sheet does not give ("fit-nya kecil, pilih size lebih besar" from a "Kecil: Iya" tag)
  const keep = (t) => String(t || '').split(/(?<=[.!?])\s+/).filter((x) => !downTalk(x)).filter((x) => !sizeAdvice(x, facts)).filter((x) => !(/\b(tapi|namun|kurangnya|sayangnya|agak|cuma|hanya|kekurangannya)\b/i.test(x) && contradictFindings(x, facts).length)).join(' ').trim();
  if (script.caption) {
    const before = script.caption.title + '|' + script.caption.detail;
    script.caption.title = keep(script.caption.title); script.caption.detail = keep(script.caption.detail);
    // a dropped caption sentence takes its finding with it
    if (before !== script.caption.title + '|' + script.caption.detail) report = checkWith(script, facts, opts);
  }
  return { script, report, state: report.ok ? 'ok' : 'review' };
}
