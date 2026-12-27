// The script stage: the text AI fills a JSON story for one product; the extension checks every line (checks.js) and
// asks for a rewrite of only the lines that failed, with the reason. Two failed rewrites leave the scene for the user.
import { factsText } from './facts.js';
import { checkScript, usedLineFindings, contradictFindings, downTalk, nearOf, sizeAdvice, motionFindings, choreoFindings } from './checks.js';
import { salesPrompt } from './sales.js';
import { spokenCta, ctaScreen, CTA_ORDER } from './caption.js';
import { contextText } from './context.js';
import { timeline, speechSeconds, splitSeconds, scenesPerClip, MIN_CLIP, WORDS_PER_SECOND } from './flowprompts.js';
import { isSpoken, speakerFor, mirrorAction } from './stage.js';
import { angleScript, angleTalent, isRotating, ANGLE_INFO } from './angles.js';
import { stripTags } from './voices.js';
import { PLACE_RULE, MIRROR_PLACE } from './sets.js';

export const FUNCS = ['hook', 'konteks', 'reveal', 'bukti', 'poin', 'ragu', 'kesan', 'cta'];  // konteks/kesan: older scripts only

/**
 * The beats of a video by its length: about 3 s a scene up to 20 s (10 s = 3 scenes, 15 s = 5, 20 s = 6), a little over
 * 4 s in longer videos (30 s = 7). They are counted per clip (o.clipMax), so no scene runs across two clips. A guide,
 * never a formula: the angle may set its own order.
 * fn = the function key the rest of the app knows (checks, labels, speech mix); time = where it sits.
 */
const BEAT_GOAL = { hook: 'the first shot (THE FIRST 3 SECONDS)', ragu: 'a shot that shows the fact answering the buyer doubt', cta: 'the last shot, the closing said over it' };
/** The clips of a video and the scenes of each. opts: { clipMax, perScene: every scene is its own clip } */
export function clipPlan(duration, opts) {
  const o = opts || {}, d = Math.max(MIN_CLIP, Math.round(Number(duration) || 20));
  const clips = splitSeconds(d, o.clipMax || 10);
  let per = scenesPerClip(clips);
  if (o.perScene) {
    const n = Math.max(2, Math.min(per.reduce((a, x) => a + x, 0), Math.floor(d / MIN_CLIP)));
    return { clips: [d], per: [n] };
  }
  return { clips, per };
}
/** [[fn, time, goal]] */
function baseBeats(duration, opts) {
  const { clips, per } = clipPlan(duration, opts), n = per.reduce((a, x) => a + x, 0), d = clips.reduce((a, x) => a + x, 0);
  const mid = n <= 2 ? [] : n === 3 ? ['reveal'] : n === 4 ? ['reveal', 'poin'] : d >= 30 && n >= 6 ? ['reveal', ...Array(n - 5).fill('bukti'), 'poin', 'ragu'] : ['reveal', ...Array(n - 4).fill('bukti'), 'poin'];
  const fns = ['hook', ...mid, 'cta'], sec = (x) => Math.round(x * 10) / 10;
  let i = 0, from = 0;
  const out = [];
  clips.forEach((c, p) => { for (let k = 0; k < per[p]; k++, i++) out.push([fns[i], sec(from + (c * k) / per[p]) + '-' + sec(from + (c * (k + 1)) / per[p]) + 's', BEAT_GOAL[fns[i]] || 'the next shot of the form']); from += c; });
  return out;
}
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
// how real videos of a category are filmed (scene-by-scene cuts of ~30 TikTok videos with the yellow basket,
// 2026-12-24, AI-labelled and seller/ad-style ones left out): a guide inside the form, never a fixed shot list
const HOME_SHOTS = 'the product already in its place in a real, tidy kitchen or room from the first shot (the tiles, the stove, the shelf or wall it sits on), then mostly hands with a bit of sleeve showing, one movement per shot (pulled out, filled, folded, hung, switched on), a close-up of the part the talk names (a lock, a wheel, a hook), ending on the spot full and neat';
const FASHION_SHOTS = 'the item held up toward the camera first, then worn in a real room (a door, a clothes rack or a bed behind), full body with a slow turn; close-ups of the fabric, the print, the tag, a hand squeezing the fabric; quick hard cuts; the talk says each part as it is shown and what it goes with';
const FACE_SHOTS = 'close to the face on the front camera in a plain bedroom: the bare skin first, the product taken from its pack, a drop or swatch on the face or the back of the hand, a macro of the texture; each shot one step of putting it on';
const GADGET_SHOTS = 'hands only at a real desk (wood, a keyboard, a small plant): the box, the seal, the item lifted out, a close-up of the case, buttons or ports, then in use (in the ear, plugged in, switched on); one short screen label per shot';
const SHOTS = {
  'rumah & dapur': HOME_SHOTS,
  'fashion wanita': FASHION_SHOTS,
  'fashion pria': FASHION_SHOTS,
  'perawatan wajah': FACE_SHOTS,
  makeup: FACE_SHOTS,
  'perawatan tubuh': 'the bottle or pack held close toward the lens at a desk or in a parked car, the shots calm and close while the talk carries where and when it is used; lotion-like products: the texture on the hand, then on the skin',
  elektronik: GADGET_SHOTS,
  'gadget aksesori': GADGET_SHOTS,
  'makanan & minuman': 'the pack held to the lens on the front camera, opened, a bite or a sip in the next shot, the face while chewing; two or three shots per item, the talk names the flavour from FACTS as it is eaten'
};
/** How real creators film this category, or null when it was not researched. */
export function shotsOf(category) {
  const seen = SHOTS[String(category || '').toLowerCase()];
  return seen ? { seen, rule: 'Real videos of this category are filmed like this: plan the shots this way inside the form and the beats, and the talk names what is on screen in that same shot.' } : null;
}
// The order of shots per format, as affiliate creators film it (TikTok frame sheets of each format, 2026-12-24;
// AI-made and seller ads left out). Each step: [fn, label shown in the panel, what the shot is]. fn stays one of FUNCS
// (the extension uses it for the voice and the checks); the label and the shot come from the format, so a try-on is
// never cut into "kenalan produk / poin" like an advert. mid: '?' = left out first when the video is short,
// '+' = repeated when the video is long, '!' = kept to the last, '#' in a label = its number.
const STEPS = {
  ugc: { open: ['hook', 'Lagi dipakai', 'the buyer already using it at its real place, the moment of use in the first frame, one offhand line on why'], mid: [['bukti', 'Dipakai', 'still using it, one more thing it does, filmed by the buyer themself', '+'], ['poin', 'Yang kerasa', 'a close look at what the buyer noticed'], ['ragu', 'Kurangnya', 'an honest small minus or a doubt answered', '?']], end: ['Penutup', 'still with the product in use, a casual last word', 'the product still in use where it belongs, a hand on it'] },
  demo: { open: ['hook', 'Hasil dulu', 'the finished result or the problem first, the product already in the hand at its real place'], mid: [['reveal', 'Disiapkan', 'the product picked up or set up, its name said', '?'], ['bukti', 'Langkah #', 'one step of real use, said as it happens', '+'], ['poin', 'Hasilnya', 'the result up close in the same place']], end: ['Dibereskan', 'the product rinsed, folded or put back in its place', 'the product put back in its place after use'] },
  tangan: { open: ['hook', 'Dipegang dekat', 'hands only at a desk, the product held up close to the lens, the line on why it matters'], mid: [['bukti', 'Dibuka', 'the hands open it (the cap, the pump, the lid)', '?'], ['poin', 'Bagian #', 'hands only, one part turned toward the lens', '+'], ['bukti', 'Dipakai', 'hands only, used once on the hand or in its place']], end: ['Ditaruh', 'the hands set it down, the front to the lens', 'the hands set the product down, its front to the lens'] },
  review: { open: ['hook', 'Pendapat dulu', 'face close to the front camera, the product beside the cheek, the honest opinion or the reason it was bought first'], mid: [['reveal', 'Sebut produk', 'the product named, turned to show the front, the pack or what came with it', '?'], ['bukti', 'Dicoba', 'used on the hand or in its place while still talking'], ['poin', 'Kelebihan #', 'one plus per shot, a finger more for each, the part held to the lens', '+'], ['ragu', 'Kurangnya', 'an honest minus or the doubt buyers have, answered', '?']], end: ['Penutup', 'back to the face with the product, who it suits', 'face to the camera with the product held up, a small nod'] },
  unboxing: { open: ['hook', 'Paketnya', 'the parcel in hand or on the floor, the bed or the desk, the label or the tape in view'], mid: [['bukti', 'Dibuka', 'the tape cut and the box opened by hand'], ['reveal', 'Isi keluar', 'the product lifted out, the first look at it', '!'], ['poin', 'Dilihat dekat #', 'a close look at one part or at what came in the box', '?+'], ['bukti', 'Coba pertama', 'the first use, right there']], end: ['Kesan pertama', 'the first impression with the product in hand, the opened box beside it', 'the product held up beside the opened box'] },
  haul: { open: ['hook', 'Tumpukan paket', 'sitting on the bed or the floor among the parcels, the pile in view'], mid: [['reveal', 'Yang ini', 'THIS product lifted to the lens and named'], ['bukti', 'Dibuka', 'it is opened or tried on the spot'], ['poin', 'Detail', 'a close look at one part', '?+']], end: ['Favorit', 'why this one is the favourite of the haul', 'this product held up with the other parcels behind'] },
  listicle: { open: ['hook', 'Pembuka', 'the number of points said, the first point already on screen'], mid: [['poin', 'Poin #', 'one point per shot shown on the product, a finger more each time', '+']], end: ['Penutup', 'the last word, the product in hand', 'the product in hand, the fingers still up from the count'] },
  versus: { open: ['hook', 'Cara lama', 'the old way struggling at its real place (what the product replaces), a "still doing it like this?" moment'], mid: [['bukti', 'Pakai ini', 'this product doing the same job in the same place'], ['poin', 'Bedanya #', 'one difference per shot, the old way and this one', '+']], end: ['Penutup', 'the old thing set aside, this product in use', 'the old thing set aside, this product in its place'] },
  masalah: { open: ['hook', 'Masalahnya', 'the everyday problem happening for real in its place'], mid: [['reveal', 'Diambil', 'the product picked up and named', '?'], ['bukti', 'Dipakai di situ', 'used in that same place on that problem', '+'], ['poin', 'Beres', 'the same place, the problem gone']], end: ['Penutup', 'relief, the place fixed', 'the fixed place in view, the product beside it'] },
  beforeafter: { open: ['hook', 'Before', 'the before state up close, the product held next to it'], mid: [['bukti', 'Pemakaian', 'the product used or applied, said how and how long', '+'], ['poin', 'After', 'the after in the same framing and light'], ['ragu', 'Catatan jujur', 'how long it took, an honest note', '?']], end: ['Before–after', 'the before and the after compared', 'the after in the same framing, the product held up'] },
  asmr: { open: ['hook', 'Paket', 'the parcel or the pack close to the mic'], mid: [['bukti', 'Dibuka', 'opened slowly, every sound clear'], ['reveal', 'Isi', 'the product taken out'], ['poin', 'Suara produk', 'one sound of the product per shot (a click, a pour, a press)', '+'], ['bukti', 'Dipakai', 'used or worn once (on the feet, the hand, the table)', '?']], end: ['Ditata', 'the product set down in its place', 'the product set down neatly in its place'] },
  interview: { open: ['hook', 'Ditanya', 'on a busy sidewalk the host with a mic stops a passer-by who uses the product, the question first'], mid: [['poin', 'Jawaban #', 'the passer-by answers, the product held up close between the answers', '+'], ['ragu', 'Tanya lanjut', 'a follow-up question and its answer', '?']], end: ['Penutup', 'a last word to the camera', 'the person holds the product up to the camera'] },
  podcast: { open: ['hook', 'Pertanyaan', 'two people at a table with mics, the product on the table, the asker puts the question'], mid: [['poin', 'Jawaban', 'the host answers and tries the product right there at the table'], ['ragu', 'Tanya lagi', 'the asker doubts or asks more', '?'], ['poin', 'Dicoba #', 'the product tried or passed across the table while talking', '+']], end: ['Penutup', 'the host sums up', 'both at the table, the host holds the product up'] },
  showcase: { open: ['hook', 'Makro', 'a macro of the product, styled, hands only'], mid: [['poin', 'Bagian', 'one part or texture up close, slow camera', '+'], ['bukti', 'Disentuh', 'a hand touches or presses one part'], ['bukti', 'Dipakai sekali', 'used once by the hands']], end: ['Utuh', 'the product whole, styled', 'the product whole in its styled place, hands leaving'] },
  detail: { open: ['hook', 'Lihat detailnya', 'the item held up to the camera, one line about what to look at'], mid: [['poin', 'Detail #', 'one part, the material or a size up close', '+'], ['bukti', 'Dicoba', 'tried by the hands to show how it works']], end: ['Penutup', 'the product whole', 'the product whole, a hand beside it for scale'] },
  pov: { open: ['hook', 'Situasinya', 'seen from the user\'s own eyes in the real room: the situation of the POV line (said as screen text), the product within reach'], mid: [['bukti', 'Dipakai #', 'the user\'s hands use it, seen from their eyes', '+'], ['poin', 'Hasilnya', 'the result seen from the user\'s eyes']], end: ['Penutup', 'the product put down', 'seen from the user\'s eyes, the product put down in its place'] },
  mirror: { open: ['hook', 'Pose 1', 'the outfit in the mirror, the phone covering part of the face'], mid: [['poin', 'Pose #', 'another pose, one move', '+']], end: ['Pose akhir', 'the last pose', 'the last pose in the mirror'] },
  tryon: { open: ['hook', 'Diangkat ke kamera', 'the person in their own clothes holds the item up to the camera'], mid: [['bukti', 'Dipakai', 'worn in the same spot, the whole look'], ['poin', 'Putar', 'a slow turn to the side and the back'], ['poin', 'Detail #', 'one part pulled toward the camera or the fabric up close', '+'], ['reveal', 'Varian lain', 'another colour or way to wear it', '?']], end: ['Look lengkap', 'the whole look, a step toward the camera', 'the whole look, a step toward the camera'] },
  flatlay: { open: ['hook', 'Digelar', 'the item laid out from straight above, hands only'], mid: [['poin', 'Detail #', 'the hands show one part', '+']], end: ['Dilipat', 'the item folded or laid out whole', 'the hands fold the item or lay it out whole'] },
  seminar: { open: ['hook', 'Pembicara', 'the speaker in front of the room holds up the product'], mid: [['bukti', 'Demo #', 'one step shown to the room', '+'], ['ragu', 'Tanya peserta', 'a question from the room answered', '?']], end: ['Penutup', 'the speaker sums up', 'the speaker holds the product up to the room'] },
  grwm: { open: ['hook', 'Muka polos', 'at the mirror or the front camera, the bare face and the products of today held to the lens'], mid: [['bukti', 'Langkah lain', '{other}', '?'], ['bukti', 'Pakai produk ini', 'THIS product held to the lens and named, then put on, the longest step', '+'], ['poin', 'Hasilnya', 'the result close to the camera, a turn of the head']], end: ['Look jadi', 'the finished look, THIS product held up beside the face', 'the finished look, THIS product held up beside the face, a small smile'] },
  balaskomen: { open: ['hook', 'Komentarnya', 'the comment on screen, read out to the camera'], mid: [['bukti', 'Jawab', 'the answer shown with the product'], ['poin', 'Buktinya', 'one proof per shot', '+']], end: ['Penutup', 'a last word to the person who asked', 'face to the camera with the product, pointing at it'] },
  spill: { open: ['hook', 'Dipegang', 'the product held in one hand against a plain wall, its front to the lens, the reaction as screen text'], mid: [['poin', 'Diputar #', 'the same hand turns it to show the side, the back or the label', '+']], end: ['Depan lagi', 'the front to the lens again', 'the front of the product to the lens again, the hand still'] },
};
// More step plans of a format: the same tags in the same order (the checks and the voice read the tags), other
// shots and labels. Every video takes one of them by chance (nothing is remembered); the videos of one
// request take different ones. '{other}' = the GRWM step chosen for the video (grwmPick).
const ALT_STEPS = {
  grwm: [
    { open: ['hook', 'Masih baju rumah', 'still in home clothes at the mirror or the front camera, THIS product held up (on its hanger, in its pack), where they are going said at once'], mid: [['bukti', 'Siapin yang lain', '{other}', '?'], ['bukti', 'Produk ini', 'THIS product put on or used and named, the longest step, one fact from FACTS said while doing it', '+'], ['poin', 'Dicek di cermin', 'one part of THIS product checked close in the mirror (a part, a material or a size from FACTS)']], end: ['Siap jalan', 'bag or keys picked up, one last look, THIS product in view', 'bag on the shoulder, one last look in the mirror, THIS product in view'] },
    { open: ['hook', 'Mau ke mana', 'the plan of the day said first to the camera (where, what time), THIS product already in the hand'], mid: [['bukti', 'Persiapan', '{other}', '?'], ['bukti', 'Pakai ini', 'THIS product put on or used, what it is made of or how it works said while doing it', '+'], ['poin', 'Detail kecil', 'the one detail noticed while putting it on, close to the lens']], end: ['Berangkat', 'at the door in the finished look, a last word', 'at the door in the finished look, THIS product in view, a small wave'] }
  ],
  ugc: [
    { open: ['hook', 'Kejadiannya', 'the small everyday moment that made them reach for it, the product already in the hand at its real place'], mid: [['bukti', 'Pas dipakai', 'used right there for that moment, filmed by the buyer', '+'], ['poin', 'Yang bikin beda', 'the one part or fact that made the moment easier, close up'], ['ragu', 'Yang ditanya orang', 'the question people ask about it, answered with a fact', '?']], end: ['Penutup', 'back to what they were doing, the product still at hand', 'the product back in its place, the buyer carrying on'] }
  ],
  review: [
    { open: ['hook', 'Udah dipakai', 'how long they have used it said first (from what they would really know), the product held beside the face'], mid: [['reveal', 'Ini dia', 'the product turned to the lens, its name and what came with it', '?'], ['bukti', 'Cara pakainya', 'used once on camera, the way they really use it'], ['poin', 'Yang disuka #', 'one thing they like per shot, the part shown', '+'], ['ragu', 'Pertanyaan pembeli', 'the doubt buyers have, answered with a fact', '?']], end: ['Cocok buat siapa', 'who it suits, said to the camera', 'face to the camera, the product held at chest height'] }
  ],
  tryon: [
    { open: ['hook', 'Baru datang', 'the item just out of its plastic, held up to the camera in their home clothes'], mid: [['bukti', 'Langsung coba', 'worn in the same spot, a first look down at it'], ['poin', 'Gerak', 'a move the clothes are made for (sit, reach, walk two steps)'], ['poin', 'Dekat #', 'one part up close (a seam, a button, the fabric)', '+'], ['reveal', 'Dipadu', 'another way to wear it with what they own', '?']], end: ['Fit-nya', 'the whole fit, a step back from the camera', 'the whole fit, a step back from the camera'] }
  ],
  demo: [
    { open: ['hook', 'Masalah dulu', 'the job it does still undone at its real place, the product in the hand'], mid: [['reveal', 'Kenalan', 'the product named, the part that does the job shown', '?'], ['bukti', 'Cara #', 'one step of real use, said as it happens', '+'], ['poin', 'Selesai', 'the job done, the same place up close']], end: ['Disimpan', 'the product put away', 'the product put away in its place'] }
  ],
  masalah: [
    { open: ['hook', 'Kejadian lagi', 'the problem caught as it happens again, a real reaction'], mid: [['reveal', 'Yang dipakai', 'the product picked up from where it is kept, named', '?'], ['bukti', 'Dicoba', 'used on that same problem, said how', '+'], ['poin', 'Sekarang', 'the same spot after, close up']], end: ['Penutup', 'the fixed place, the product kept within reach', 'the fixed place in view, the product within reach'] }
  ],
  unboxing: [
    { open: ['hook', 'Akhirnya datang', 'the parcel just arrived, held up at the door or on the table'], mid: [['bukti', 'Buka', 'opened by hand, the packing in view'], ['reveal', 'Pertama lihat', 'the product lifted out, the first reaction', '!'], ['poin', 'Isi paket #', 'what came in the box or one part up close', '?+'], ['bukti', 'Langsung coba', 'tried right there']], end: ['Kesan', 'the first impression, the box beside it', 'the product held up beside the opened box'] }
  ]
};
/** How many step plans a format has (1 = only its own). */
export const planCount = (angle) => (STEPS[angle] ? 1 + ((ALT_STEPS[angle] || []).length) : 1);
const stepsOf = (angle, plan) => { const n = planCount(angle), k = ((Number(plan) || 0) % n + n) % n; return k ? ALT_STEPS[angle][k - 1] : STEPS[angle]; };

// The story of one video: picked by chance, another one for each video of a request, so the same format and the same
// product type are told from another real situation each time, not the template of the format.
export const STORIES = [
  ['buru-buru', 'running late: told in a hurry, what the product saves in that hurry'],
  ['dipuji', 'someone close (a coworker, a sister, a friend) noticed it or asked about it; retold to the camera'],
  ['pertama', 'the first time trying it, today: the reactions as they happen'],
  ['ganti', 'it replaced the old one they had; one thing that annoyed them about the old one, then how this one is'],
  ['ditanya', 'followers asked about it in the comments; this video answers one of them'],
  ['kebiasaan', 'part of a fixed habit at a fixed time of day (said: what time, where)'],
  ['acara', 'a specific occasion coming up (kondangan, interview, arisan, mudik, liburan, acara kantor): getting it done for that'],
  ['seminggu', 'after a week of use: the one small thing they only noticed after using it a while (only what FACTS support)'],
  ['hampir', 'they almost bought another one; the one fact that made them pick this'],
  ['rumah', 'someone else at home uses it too (a partner, a kid, a parent): how it goes in that house'],
  ['harga', 'the price surprised them for what it is (only with the SALES block)', 'sales']
];
/** The story of a video: turn = any number; a price story only with SALES. → [key, how] */
export function storyPick(turn, o) {
  const list = STORIES.filter((s) => s[2] !== 'sales' || (o && o.sales));
  return list[((Number(turn) || 0) % list.length + list.length) % list.length];
}
// GRWM: where the person is going and the other getting-ready step of this video (never hair: it was the step every
// GRWM script wrote)
const GRWM_PLACES = ['kerja ke kantor', 'kondangan teman', 'kuliah pagi', 'meeting online', 'jalan ke mall', 'arisan', 'jemput anak sekolah', 'interview kerja', 'nongkrong sore', 'acara keluarga', 'presentasi di kantor', 'nonton bioskop'];
const GRWM_STEPS = [
  ['parfum', /parfum|perfume|eau de|body mist|cologne/i, 'a spray of perfume on the wrist and the neck, the bottle held to the lens first'],
  ['jam', /jam tangan|watch|gelang|bracelet/i, 'a watch or a bracelet put on, held to the lens first'],
  ['tas', /\btas\b|bag|dompet|wallet/i, 'the bag packed (wallet, phone, keys), each item dropped in'],
  ['sepatu', /sepatu|sandal|sneakers?|heels|flat ?shoes/i, 'the shoes of today picked and put on'],
  ['lip', /lip|lipstik|lipstick/i, 'a lip tint dabbed on in the front camera'],
  ['cushion', /cushion|bedak|foundation|powder/i, 'a cushion patted on the cheeks'],
  ['sunscreen', /sunscreen|sunblock|spf|tabir surya/i, 'sunscreen spread on the face and the neck'],
  ['outfit', /baju|kemeja|blouse|atasan|dress|gamis|kaos|outer|cardigan|rok|celana/i, 'the outfit of today held up on its hanger, then put on'],
  ['anting', /anting|earring|kalung|necklace|bros|brooch/i, 'small earrings or a brooch put on'],
  ['kacamata', /kacamata|glasses|eyewear/i, 'glasses wiped and put on']
];
/** The place and the other step of a GRWM video: turn = any number; name = the product (its own kind is skipped). */
export function grwmPick(turn, name) {
  const t = Number(turn) || 0;
  const steps = GRWM_STEPS.filter((s) => !s[1].test(String(name || '')));
  const st = steps[(t * 7 + 3) % steps.length];
  return { place: GRWM_PLACES[t % GRWM_PLACES.length], key: st[0], step: st[2] + ', then on' };
}

/** The middle steps fitted to k shots: '?' dropped first (from the end), '+' repeated (or the last one). */
function fitSteps(mid, k) {
  const out = mid.slice();
  const last = (re) => { for (let j = out.length - 1; j >= 0; j--) if (re.test(String(out[j][3] || ''))) return j; return -1; };
  while (out.length > k) { const i = last(/\?/); const j = i >= 0 ? i : last(/^[^!]*$/); out.splice(j >= 0 ? j : out.length - 1, 1); }
  let r = out.findIndex((x) => String(x[3] || '').includes('+')); if (r < 0) r = out.length - 1;
  while (out.length < k && out.length) { out.splice(r + 1, 0, out[r]); r++; }
  const nth = {}, all = {};
  out.forEach((x) => { all[x[1]] = (all[x[1]] || 0) + 1; });
  return out.map((x) => { const n = (nth[x[1]] = (nth[x[1]] || 0) + 1); return [x[0], all[x[1]] > 1 ? x[1].replace('#', n) : x[1].replace(/\s*#/, ''), x[2]]; });
}
/** The beats for a duration: [{ fn, time, goal }], with the format's own steps when the angle has them (+ step label). */
export const beatsFor = (duration, angle, plan, other, clip) => {
  const base = baseBeats(duration, clip), S = STEPS[angle] ? stepsOf(angle, plan) : null;
  if (!S) return base.map(([fn, time, goal]) => ({ fn, time, goal }));
  const mid = fitSteps(S.mid, base.length - 2);
  const all = [S.open, ...mid, ['cta', S.end[0], S.end[1]]];
  const fill = (g) => String(g).replace('{other}', other || 'another product of the getting-ready routine (not the hair), held to the lens, then on');
  return base.map(([, time], i) => ({ fn: all[i][0], time, goal: fill(all[i][2]), step: all[i][1] }));
};
/** The closing shot of a format, when the extension adds the closing scene itself. */
export const endShotOf = (angle, plan) => (STEPS[angle] ? stepsOf(angle, plan).end[2] : 'the product rests in frame, hands still');

/** Scenes for a duration (the closing scene included): 15 s = 5, 20 s = 6. */
export function sceneCount(duration, clip) {
  return baseBeats(duration, clip).length;
}

// openings seen in affiliate videos with high views (who needs it, the problem, a surprised question, the result already
// on screen, a number from the facts); never a forced rotation through odd hooks
// + the openers counted most in the 2026-12-24 research (who it is for, the old way, a find, a wrong guess put right, a rating)
const HOOK_TYPES = ['sebut produk', 'ajak lihat', 'sebelum-sesudah', 'tantangan', 'tunjuk layar', 'hasil di layar', 'masalah', 'angka', 'buat yang cari', 'kebiasaan lama', 'temuan', 'salah kira', 'nilai', 'semua varian'];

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

/**
 * The caption of the video post. TikTok research 2026-12-24 (about 300 creator videos with the yellow basket): captions
 * are short (median 13 words without hashtags), the product and one reason to stop, or a question to the viewers; the
 * reaction openers of the Post Aff voice (gilaaa, baru sadar, kirain … ternyata) were in about 3 of 100, so a caption
 * built on them reads as a template.
 */
function videoCaptionVoice(lang) {
  const casual = { Indonesia: 'casual typing is fine (a lowercase start, short words like udah, ga, bgt)', Malaysia: 'casual Malaysian typing is fine (tak, dah, je), never Indonesian', English: 'casual typing is fine (lowercase, contractions)' }[lang] || '';
  return 'CAPTION VOICE (caption.title + caption.detail, the text posted under the video): short, about 8-20 words without hashtags. title = the product in plain words plus the one thing a buyer stops for (a fact from FACTS, the rounded price from SALES, or who it is for), or one short question to the viewers. detail = at most two short sentences: one more fact with what it means, or a question that invites a comment. ' + casual + ', at most one emoji. Never the hook\'s opening, never a stock reaction opener (gilaaa, jujur, sumpah, baru sadar, awalnya ragu, kirain … ternyata), no ad words, no row of features, no price or promo without SALES.';
}

export function systemPrompt(lang, silent) {
  // no voice: the movement brain (moves and screen text, not lines)
  if (silent) return silentSystemPrompt(lang);
  const L = LANGS[lang] || LANGS.Indonesia;
  return [
    'You write short affiliate video scripts for TikTok Shop, Shopee Video, Reels and Shorts, the way affiliate creators with high views really talk. Output JSON only. The goal is a sale through the affiliate link, using facts only.',
    'THE VIDEO FORM ("form" in the user message) decides what the shots show from the first to the last. "beats" give each shot its time, a tag (fn) and maybe a "step": that shot as creators of this format film it (keep the order); a tag never tells you what to say. First write "plan": one line of what the viewer sees from the first shot to the last, in the order of real use. Then write each scene action (one visible thing a single real shot can show) and the talk over it. A line from "linesUsedBefore" is never said again, nor the same sentence with a word swapped.',
    'HOW THE VO SOUNDS (TikTok research 2026-12-24, about 300 creator videos with the yellow basket, AI-labelled and ad-style ones left out): ONE continuous talk from the first quarter second to the last half second, about 3 words a second, cut into the shots; a sentence may run on into the next shot and start with a joining word (yang, jadi, terus, tapi). The speaker bought this and tells followers like a friend. It sounds real when: every fact comes with what it means for the viewer in the same breath, never a fact alone like a spec sheet and never two specs in a row; the talk points at the picture (what the viewer sees now, the part shown, what the hand does); spoken particles (tuh, ya, aja, banget, nih) fall where a person breathes, not in every sentence; the speaker\'s own situation shows once (why they got it, where it sits, what they used before); numbers sound like speech (the price as SALES priceSpoken, a size with its unit, never a model code or a long digit string). Never an ad or a product description: no slogan, no row of benefits, no line that could sit on the shop page. Stock turns (jujur, sumpah, baru sadar, ga nyangka, kirain … ternyata, awalnya ragu) at most once in a video, only when the facts make it true. With clothes, shoes, bags or anything with parts, go part by part as the shot shows each one. A SALES price is said once, early. Their own use is the story: never a result, number, duration, family member or event the facts do not give, no long backstory, a purchase or discount only from SALES.',
    'THE FIRST 3 SECONDS: scene 1 shows the product from its first frame (held to the camera, already in its place, worn or in use, or its box being opened), or the "before" state the next shot turns around; never an empty room, a view or a person without the product. Something moves before second 1. The hook vo starts at once (real videos speak within the first quarter second) and names the product type in its first sentence, with the price or the brand when FACTS or SALES give them; never a greeting. Pick one hook type from hookTypes: sebut produk = name it plainly over the shot; ajak lihat = invite the viewer to watch what is being done; sebelum-sesudah = the before state, the after comes next; tantangan = a short challenge to the viewer about the old way; tunjuk layar = point at what the shot shows; hasil di layar = the result already on screen; masalah = the problem seen in the shot; angka = one number from FACTS; buat yang cari = speak to the buyer looking for this kind of thing; kebiasaan lama = the old way still used, then this; temuan = a find, with the SALES price or an unusual fact; salah kira = a common guess set right by a fact; nilai = a 1-10 rating on one thing the shots show; semua varian = the person holds all the variants (colours or models from FACTS) to the camera at once, then shows them one by one (only when FACTS list two or more variants). Scene 1 screen text is never empty (2-4 words: the hook for a muted viewer, a question to the viewer or a plain title).',
    'ANALYSE THE PRODUCT (fill "analysis"): buyer = who buys it and when they need it; problem = the daily problem it solves; usp = the 2-3 facts that make a buyer pick THIS one (a number, a size, a material, how it is used, what is in the box), most convincing first; doubt = the question a buyer asks before checking out; answer = the fact that settles it; reason = why click now (a price or promo reason only from SALES). The talk covers the usp in that order; the doubt is said only in a ragu shot.',
    'READ THE FACTS LIKE A BUYER: work out what the product physically is and what comes in the pack (a set is several pieces: name them; "isi 3" is three), what it is made of, its size, and the one or two details a shopper of this kind of product looks at first. A spec value only means something with its key; a spec that says no ("Plus Size: Tidak") is never said; a yes/no filter tag says who it is made for, never how it fits. Size advice (pick a bigger size, "fit-nya kecil") only when FACTS say it in words. The seller\'s title is stuffed with search words: the product is what its head noun says.',
    'FACTS ONLY: every number, material, size, function or result comes from FACTS; a seller claim is said as the seller\'s ("kata penjualnya anti air"). Never invent results, durations or ratings. PRICE AND PROMO: with a SALES block follow it exactly; without one never say the price, a discount, stock or "promo".',
    'NEVER RUN THE PRODUCT DOWN: no weakness, flaw or complaint (kurangnya, minusnya, sayangnya, jeleknya, kurang awet, gak cocok buat, nyesel). One small honest note is allowed at most once, with "agak" and weighed right away by the price or a fact in the same sentence. A buyer doubt is always answered on the product\'s side with a fact.',
    'LANGUAGE of vo, screen, caption: ' + lang + '. ' + L.native + ' Everyday spoken words (' + L.everyday + '); no chat abbreviations (' + L.abbr + '), brackets, slashes, emoji or ALL CAPS in vo and screen; numbers may stay as digits (the extension says them in words). The caption follows CAPTION VOICE below.',
    videoCaptionVoice(lang),
    'NEVER SAY (AI words and hard-sell lines, they are checked): memanfaatkan, mengoptimalkan, signifikan, krusial, inovatif, revolusioner, solusi praktis, berkualitas tinggi, kualitas premium, dijamin, wajib punya, tunggu apa lagi, buruan, jangan sampai ketinggalan, yuk simak, stop scroll, bayangkan, inilah solusinya, bikin hidup lebih mudah, siap menemani, teman setia, pilihan tepat, produk ini, Anda, ini adalah, merupakan, selain itu, oleh karena itu, tentunya, pada dasarnya; "bukan cuma X tapi juga Y"; a question you answer yourself ("Hasilnya? …"); a label and a colon ("Intinya: …"); em dashes.',
    'PRODUCT CONTEXT (when given): every action is real use of THIS product from its allowed actions (or holding or showing it), in its setting, at its real size, in the order of real use, in the state that step has (closed or open, off or on, empty or filled); nothing from its "never show" list. Its problem may be the opening when the form starts on a problem. SPEAKER (when CONTEXT names one): the vo is said by that typical buyer, in their words (' + L.speakerEx + '), never a word from "Never say"; CONTEXT is written in Indonesian: take its meaning, never its words, when LANGUAGE is not Indonesia.',
    PLACE_RULE,
    'TALKING ON CAMERA (scenes with "speaker": podcast, interview, seminar): people react to a concrete word or detail of the line before and add one new thing; a bare reaction ("Oh, gitu?") is never a whole line; never repeat back what the other just said. The example lines in the angle show the shape only: never copy their words.',
    'SCREEN TEXT: 2-4 words per scene, never a copy of the vo; a label that helps a muted viewer (a number, a size, what is in the box).',
    'ACTION: one physical action a single real shot can show: no time jump, no transformation inside a shot, no object appearing, no second action ("lalu", "kemudian"); hands keep the same grip. A before/after is two shots.',
    'Return (fill the fields in this order): {"lead":"gambar|kata","plan":"","angle":"","hookType":"","hook":"","setting":"","scenes":[{"fn":"hook","action":"","shot":"close-up|medium|wide|top-down","vo":"","screen":"","showsProduct":true,"hands":true,"speaker":""}],"weakness":"","question":"","analysis":{"buyer":"","problem":"","usp":[""],"doubt":"","answer":"","reason":""},"caption":{"title":"","detail":""},"hooks":[{"type":"","vo":"","screen":""}]}',
    '"lead" (LEAD in the user message): gambar = the shots lead and the talk says what is on screen; kata = a person talks to the camera and the shots follow the words (the product held up when named, the part pointed at). "hooks" = more opening lines for A/B tests, as many as hooksWanted (2 when missing), each a different hook type with a different first word, same rules. "question" = one question that invites comments about the viewer\'s own situation, not "setuju gak?". caption.title and caption.detail follow CAPTION VOICE (the strongest usp or the buyer doubt may be the moment the detail tells, in that voice). "weakness" = the buyer doubt and its answer in one short line, never a flaw. "analysis" values are short notes in Indonesian for the user.'
  ].join('\n\n');
}

// ---------- videos with no voice: the brain plans movement, not lines ----------
// The kinds of first move of a silent video (the hook of a video nobody talks in is what moves first).
const MOTION_HOOKS = ['muncul ke lensa', 'langsung dipakai', 'dekat ke tekstur', 'putar badan', 'dibuka dari kemasan', 'sebelum-sesudah', 'jatuh ke tangan', 'masuk frame', 'tarik bagian', 'tekan atau klik'];
// What carries each silent format (TikTok patterns of these formats): the moves the brain plans every scene around.
const MOTION_FOCUS = {
  asmr: 'ASMR: hands only, slow and close; every move makes one clear sound of the product or its pack (the cutter along the tape, the plastic peeled, the lid clicked, the cap twisted, the product set down on the table). Name the sound in the action.',
  spill: 'Spill singkat: one hand, one short loop close to the lens against a plain wall: the product raised into frame, turned to show the side, the back or the label, the front back to the lens. Small steady moves, never a cut to another place.',
  mirror: 'Mirror Selfie: one pose per scene in the mirror, the moves of "choreo"; the whole outfit stays in frame, the phone in one hand.',
  tryon: 'Try-on: the person in front of the phone (not a mirror) shows how it fits: held up to the lens, put on in the same spot, then moves the clothes are made for (a slow turn, sitting down, reaching up, two steps toward the camera) and one part pulled toward the lens.',
  flatlay: 'Flat lay: hands only from straight above on a bed or the floor: the item unfolded, smoothed flat, then one part per scene shown by the hands (the collar folded back, the zip pulled, the hem lifted, the tag flipped), and folded at the end.',
  def: 'Every scene is one move of the hands or the body that shows the product working, fitting or opening.'
};
/** The system prompt of a video with no voice: a movement director, not a copywriter. */
export function silentSystemPrompt(lang) {
  const L = LANGS[lang] || LANGS.Indonesia;
  return [
    'You plan short affiliate videos for TikTok Shop, Shopee Video, Reels and Shorts that have NO VOICE: no voice-over, nobody talks, only music (ASMR: only the sounds of the product). Output JSON only. The video sells by MOVEMENT and screen text alone, so think like a movement director, not a copywriter. Every "vo" is "" (the closing too).',
    'MOVEMENT FIRST ("motion" in the user message says what carries this format): every scene action is ONE continuous move a single real shot can show: who moves what, from where to where, how fast (slow, a quick snap, a steady glide), and what of the product it shows at the end of the move (a part, the fabric, the fit, the label, what is in the pack, from FACTS and the photos). Also fill "move": the move in 2-5 words. Never a still pose alone ("holding the product", "standing"), never talking, moving lips or looking as if speaking, never a time jump, a transformation inside one shot or a second action ("lalu", "kemudian"). When the user message has "choreo", the moves are already chosen there: write those, and what the product shows comes from the move itself, not from a hand on the product.',
    'FLOW: the end of one move leads into the next (a turn that ends side-on, the next shot starts side-on); the moves follow the beats and their step order. No move twice in a video, no move from "earlierShots". Scene 1 shows the product from its first frame and something moves in its first half second: that first move is the hook (pick hookType from hookTypes).',
    'SCREEN TEXT carries the message for a muted viewer: 2-4 words per scene in ' + lang + ', a concrete thing (a size, the material, a number, a part, a short reaction), never the name of the format or the step, never the same words twice. "hook" = the screen text of scene 1. "hooks" = other first moves for A/B tests, each {"type","vo":"","screen"}.',
    'FACTS ONLY: every size, material or function shown or written comes from FACTS; never invent results. PRICE AND PROMO only with a SALES block. Never run the product down. PRODUCT CONTEXT (when given): only its allowed actions, in its setting, at its real size, nothing from its "never show" list.',
    PLACE_RULE,
    'LANGUAGE of screen and caption: ' + lang + '. ' + L.native + ' No emoji or ALL CAPS in screen text.',
    videoCaptionVoice(lang),
    'Return (fill the fields in this order): {"plan":"","angle":"","hookType":"","hook":"","setting":"","scenes":[{"fn":"hook","action":"","move":"","shot":"close-up|medium|wide|top-down","vo":"","screen":"","showsProduct":true,"hands":true}],"question":"","analysis":{"buyer":"","problem":"","usp":[""],"doubt":"","answer":"","reason":""},"caption":{"title":"","detail":""},"hooks":[{"type":"","vo":"","screen":""}]}',
    '"plan" = one line of the moves from the first shot to the last. "question" = one question for the caption that invites comments about the viewer\'s own situation.'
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

/** Mirror Selfie: the beats drawn for this video (stage.js mirrorPlan) and how the brain writes them down. */
export function choreoBrief(o) {
  const beats = o.choreo.beats;
  const needs = [['bed', /\bbed\b/], ['wardrobe', /wardrobe/], ['pillow', /pillow/]].filter(([, re]) => beats.some((b) => re.test(b.move))).map((x) => x[0]);
  return {
    beats: beats.map((b, i) => ({ scene: i + 1, move: b.move, expression: b.expression, ...(b.gesture ? { gesture: b.gesture } : {}) })),
    spare: o.choreo.spare,
    ...(needs.length ? { place: 'The setting has what a beat uses: ' + needs.join(', ') + '.' } : {})
  };
}
const CHOREO_RULE = (dna) => [
  'The body work of this video is already cast; you write it down for THIS item.',
  '1. MAIN MOVE. "action" of scene n is the move of beat n, in one sentence of 20 to 35 words. Keep that move: same body part, same direction. Do not replace it with touching the garment.',
  '2. BODY FIRST. Say which leg carries the weight and which way the hips and shoulders face, then the move, then where the body ends. The next scene starts from that end position.',
  '3. HANDS. One hand holds the phone for the whole video. The other hand does only what the beat says; when the beat gives it nothing to do, the arm hangs loose at the side.',
  dna ? "4. FACE. The beat's expression builds up during the move; it is not held from the first frame to the last." : "4. EXPRESSION. The face is hidden behind the phone: the beat's expression is body language that comes in during the move, never a face.",
  '5. ITEM. Name the one real part of the item that this move makes visible, taken from the photos or FACTS. The move shows it by itself; no hand points at it.',
  '6. SPARE. Use the spare move only when the item does not have the part the beat needs (a sleeve, a collar, a hem that can be tucked).',
  '7. NOTHING EXTRA. No second move, gesture or touch of the garment that is not in the beat.'
].join('\n');

/** The sudut (what a video is about) the brain picks from. */
const sudutList = (list) => (list || []).map((f) => ({ name: f[1], about: f[2] }));

const STORY_RULE = (o) => 'Tell THIS video through its story' + (o.grwm ? ' and where the person is going' : '') + ': every line belongs to that situation and this product, with the concrete things a real person would say (a time, a place, a person, a part or a number from FACTS). The step labels and goals only order the shots: never say a label or the stock line of a step. A line that could be said unchanged in a video of another product of this category is rewritten. Never a stock line ("rapikan rambut dulu", "temenin aku siap-siap", "look-nya jadi", "kelihatan rapi", "simpan buat ide outfit"), never the same sentence shape scene after scene, and the closing points to the link in its own words.';
/** The story of one video, for the brain. */
const storyBrief = (o) => (o.silent || !o.story ? null : Object.assign({ story: o.story[1] }, o.grwm ? { goingTo: o.grwm.place } : {}, { rule: STORY_RULE(o) }));
/** The step order of one video of several (beats give the times). */
const stepBrief = (o) => (STEPS[o.angle] ? beatsFor(o.duration, o.angle, o.plan, o.grwm && o.grwm.step, clipOf(o)).map((b, i) => (i + 1) + '. ' + b.step + ': ' + b.goal) : null);
const clipOf = (o) => ({ clipMax: o.clipMax, perScene: o.perScene });

/** Several videos of one product written in one answer: what each one gets and how they differ. */
export function videosBrief(list) {
  const first = list[0];
  const made = (first.avoid || []).filter((p) => p.sibling);
  return {
    count: list.length,
    task: 'Write ' + list.length + ' different videos of this product in this ONE answer. Everything else in this message holds for each of them.',
    differ: 'Plan all of them before writing; each one gets its own "setting", another place or another corner of it, never the same room twice. Each video is its own idea: another sudut, another hookType, another product detail or fact in the lead, another first shot and another set of screen texts. Two videos never share an opening line, an opening action or the same order of shots.',
    sudut: sudutList(first.sudut),
    sudutRule: 'Give every video its own sudut from the list, only one the FACTS support and that fits the angle; its hook and shots come from it.',
    ...(made.length ? { alreadyMade: made.map((p) => ({ hook: p.hook, hookType: p.hookType, sudut: p.focus || '', shots: p.shots || [] })), alreadyMadeRule: 'These videos of the product exist already: the new ones differ from them the same way.' } : {}),
    each: list.map((o, i) => ({ video: i + 1, thisVideo: storyBrief(o), steps: stepBrief(o), ...(o.choreo ? { choreo: choreoBrief(o) } : {}), closing: o.silent ? null : closingBrief(o) })),
    return: 'Instead of one object return {"videos":[…]} with exactly ' + list.length + ' entries in the order of "each". Every entry is the WHOLE object of the Return shape, complete, plus "sudut" (the name you picked) as its first field.'
  };
}

const opening = (hook) => (hook ? String(hook).split(/\s+/).slice(0, 3).join(' ') : '');

/** A video longer than one clip: which scenes are filmed together, so the talk of a clip fits its seconds. */
function clipsBrief(o) {
  const { clips, per } = clipPlan(o.duration, clipOf(o));
  if (o.perScene || clips.length < 2) return null;
  let n = 0;
  return { list: clips.map((c, i) => ({ clip: i + 1, seconds: c, scenes: Array.from({ length: per[i] }, () => ++n) })), rule: 'The video is filmed as these clips and joined with hard cuts: ' + (o.silent ? 'no move runs from one clip into the next.' : 'the vo of the scenes of one clip fits its seconds (about 3 words a second) and no sentence runs from one clip into the next.') };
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
    sceneCount: sceneCount(o.duration, clipOf(o)),
    clips: clipsBrief(o),
    // the structure for this length (15 s = 5 beats, 20 s = 6): a guide the angle may override
    form: formOf(o),
    shots: o.context && !o.silent ? shotsOf(o.context.category) : null,
    // no voice: what carries this format and the rule of the moves (the talk fields below are left out)
    motion: o.silent ? { focus: MOTION_FOCUS[o.angle] || MOTION_FOCUS.def, rule: o.choreo ? 'Each scene is its beat of "choreo", at everyday speed, within its beat time. Screen text 2-4 words.' : 'Each scene: one move, its speed, and what of the product shows at the end of it; the next scene starts where this move ended. No two scenes with the same move. Screen text 2-4 words.' } : null,
    beats: beatsFor(o.duration, o.angle, o.plan, o.grwm && o.grwm.step, clipOf(o)).map((b, i) => Object.assign({ scene: i + 1, fn: b.fn, time: b.time, goal: b.goal }, b.step && !o.many ? { step: b.step } : {}, o.many && b.step ? { goal: 'the shot of this number in "steps" of the video' } : {})),
    // the video length the lines must fit when said unhurried (the closing line is added by the extension)
    length: o.silent ? { seconds: Number(o.duration) || 15, rule: 'No words at all: each beat time is the length of its move.' } : o.fitSeconds && !o.multiClip ? Object.assign(lengthOf(o.duration), { clip: o.fitSeconds, rule: 'Storyboard full: the whole video is ONE Flow clip of ' + o.fitSeconds + ' seconds, your closing included. The talk runs at about 3 words a second: at most ' + lengthOf(o.fitSeconds).maxWordsAllVo + ' and at least ' + lengthOf(o.fitSeconds).minWordsAllVo + ' words in all your vo lines together (a clip that runs on after the last line gets that line said twice): spoken sentences that may run on from one shot into the next (never a headline). Fewer ideas, not fewer verbs. Longer lines are measured and sent back to be shortened.' }) : lengthOf(o.duration),
    talent: angleTalent(o.angle, o.talent),
    // the saved person, seen by the brain itself: the actions fit who they are
    CHARACTER: o.character ? 'The LAST attached image is the character sheet: the person of this video. Every action fits this person as the sheet shows them (face, head, body); nothing they do not have is touched or named. A model in the product photos is NOT the person of this video: never write anything from that model (hair, head covering, other clothes, accessories, pose) unless it is the product itself.' : null,
    // this video's own story (and GRWM: where to), another one every video: the lines come from it, not from the format
    thisVideo: o.many ? null : storyBrief(o),
    // Output suara (stage.js speechOf): which scenes the saved person says to the camera, the rest is voice-over
    speech: o.silent ? 'NO WORDS: this video has no voice at all, nobody talks and there is no voice-over. Every vo is "" (the closing too). Tell it only with poses and movement; the screen text (2-4 words per scene) carries the message to a muted viewer.'
      : o.speech === 'talk' ? 'The saved person says EVERY line on camera, face shown, looking into the lens. Write each action as that person holding or using the product while talking to the camera.'
      : o.speech === 'mix' ? 'The saved person says the hook, kesan, ragu and cta lines on camera, face shown, looking into the lens; write those actions as the person talking to the camera with the product. The other scenes are voice-over over product shots: the person shows the product without talking.'
        : o.speech === 'vo' && o.talent === 'dna' ? 'Voice-over only: the saved person may be seen using the product but never talks to the camera; no line is written as said on camera.' : null,
    hooksWanted: Math.max(2, Number(o.hooks) || 0),
    ...(o.choreo ? { choreo: { ...(o.many ? {} : choreoBrief(o)), rule: CHOREO_RULE(o.talent === 'dna') + (o.many ? '\nThe beats of every video are in videos.each.' : ''), mirror: MIRROR_PLACE } } : {}),
    // one video: a few sudut to choose from, so the same product written again starts from another idea
    ...(o.sudut && o.sudut.length && !o.many ? { sudut: { choices: sudutList(o.sudut), rule: 'Pick the ONE sudut the FACTS support best and that fits the angle; the hook and the shots come from it. When none fits, use your own.' } } : {}),
    // the closing is written by the brain in the speaker's words: what to point to and where the link is
    closing: o.silent || o.many ? null : closingBrief(o),
    // lines of earlier videos (any product): never said again, nor with a word swapped
    linesUsedBefore: !o.silent && o.usedLines && o.usedLines.length ? o.usedLines.slice(-60) : null,
    // AI Studio expression tags (Pengaturan → Suara): voiced before a line, never shown in subtitles
    expressions: o.expressions && o.expressions.length ? { tags: o.expressions, rule: 'Optional "expr" on a scene: ONE tag from tags (the bare word, no < >) the voice performs right before that line, where a real person would do it: a breath before admitting something, a chuckle at a funny detail. At most 2 scenes, the rest "". Never put a tag or brackets inside vo.' } : null,
    hookTypes: o.silent ? MOTION_HOOKS : HOOK_TYPES,
    // who leads this video: the picture (shots first, the voice names what is on screen) or the words (an opinion said to the camera)
    LEAD: o.silent ? null : leadOf(o),
    PHOTOS: o.images && o.images.length ? 'The attached photos are the real product: plan the shots from what it really looks like (its parts, buttons, lid, label, colours, what is in the pack); never show or name a part it does not have. The colour in the photo is the colour of this video, also when FACTS list other variants. Take only the product from them: a person wearing it there, their other clothes and the background are not part of it.' : null,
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
  const got = (Array.isArray(raw && raw.hooks) ? raw.hooks : []).map((h) => ({ type: String(h.type || ''), vo: String(h.vo || '').trim(), screen: notFormatName(h.screen) })).filter((h) => h.vo && !seen.has(h.vo.toLowerCase()) && seen.add(h.vo.toLowerCase()));
  script.hooks = (script.hooks || []).concat(got).slice(0, max);
  return got.length;
}

/** Screen text that is only the name of a video format ("Mirror Selfie Outfit", "Mirror Selfie") says nothing to a viewer: ''. */
const FORMAT_NAMES = Object.values(ANGLE_INFO).flatMap((A) => [A.label, String(A.label || '').split(/\s+/).slice(0, 2).join(' ')]).map((x) => String(x || '').toLowerCase().trim()).filter((x) => x.length > 3);
export function notFormatName(t) {
  const k = String(t || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
  return k && FORMAT_NAMES.includes(k) ? '' : String(t || '').trim();
}
/** Normalise the AI's JSON into the shape the panel uses; the CTA scene is written here from the market table. */
export function normaliseScript(raw, facts, opts) {
  const o = opts || {};
  const n = sceneCount(o.duration, clipOf(o));
  // a format with its own steps: each scene keeps the step of its place (label and fn), whatever tag the AI wrote
  const steps = STEPS[o.angle] ? beatsFor(o.duration, o.angle, o.plan, null, clipOf(o)) : [];
  const base = beatsFor(o.duration, '', 0, null, clipOf(o));
  const scenes = (Array.isArray(raw && raw.scenes) ? raw.scenes : []).filter((s) => s && typeof s === 'object').slice(0, n).map((s, i) => ({
    n: i + 1, fn: i === n - 1 ? 'cta' : s.fn !== 'cta' && steps[i] && steps[i].fn !== 'cta' ? steps[i].fn : FUNCS.includes(s.fn) ? s.fn : (base[i] || { fn: 'poin' }).fn === 'cta' ? 'poin' : (base[i] || { fn: 'poin' }).fn, ...(steps.length ? { step: s.fn === 'cta' || i === n - 1 ? steps[steps.length - 1].step : (steps[i] || steps[steps.length - 2] || {}).step } : {}), vo: stripTags(s.vo), screen: notFormatName(s.screen),
    action: String(s.action || '').trim(), shot: String(s.shot || 'medium').trim(), showsProduct: s.showsProduct !== false, hands: s.hands !== false,
    // expr: an allowed AI Studio expression tag voiced before the line (o.expressions), never in vo/subtitles
    ...(o.expressions && o.expressions.includes(String(s.expr || '').replace(/[<>\s]/g, '').toLowerCase()) ? { expr: String(s.expr).replace(/[<>\s]/g, '').toLowerCase() } : {}),
    // Podcast / Seminar: who says the line on camera (host | tamu | pembicara)
    ...(isSpoken(o.angle) ? { speaker: speakerFor(o.angle, s) } : {})
  }));
  if (!scenes.length) throw new Error('AI teks tidak mengembalikan scene');
  // the step plan, the story and the GRWM step this script was written with (the next video takes other ones)
  const keepOn = Object.assign({}, Number(o.plan) ? { stepPlan: Number(o.plan) } : {}, o.story ? { story: o.story[0] } : {}, o.grwm ? { grwm: o.grwm.key + ' · ' + o.grwm.place } : {});
  // ASMR: no voice at all, only the sounds of the product
  if (o.angle === 'asmr') scenes.forEach((s) => { s.vo = ''; delete s.expr; });
  const last = scenes[scenes.length - 1];
  if (last.fn !== 'cta') scenes.push(Object.assign({ n: scenes.length + 1, fn: 'cta', vo: '', screen: '', action: o.choreo ? '' : endShotOf(o.angle, o.plan), ...(steps.length ? { step: steps[steps.length - 1].step } : {}), shot: 'medium', showsProduct: true, hands: false }, isSpoken(o.angle) ? { speaker: speakerFor(o.angle, { fn: 'cta' }) } : {}));
  const cta = scenes[scenes.length - 1];
  const question = String((raw && raw.question) || '').trim();
  // the ending follows the batch rotation (doc: not every video ends on "cek keranjang")
  const style = o.ctaStyle || 'link';
  // the brain's own closing when it says what the style asks; the market table only when it does not
  const own = ownClosing(cta.vo, style, o);
  const table = closingLines(style, question, o);
  Object.assign(cta, { vo: own || table.vo, screen: table.screen, ownClosing: !!own });
  if (o.silent) scenes.forEach((x) => { x.vo = ''; delete x.expr; });
  // Mirror Selfie: a scene the brain left empty gets its beat as it was drawn
  if (o.choreo) scenes.forEach((x, i) => { const b = o.choreo.beats[i]; if (!x.action && b) x.action = mirrorAction(b); });
  if (!cta.action) cta.action = 'the product rests in frame, hands still';
  scenes.forEach((s, i) => { s.n = i + 1; });
  const t = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  // onePlace (stage.js) keeps what stands before a ";": the light at the end of the line would be lost
  const setting = t(raw && raw.setting).replace(/\s*;\s*/g, ', ').slice(0, 480).replace(/[\s.]+$/, '');
  return {
    ...keepOn,
    ...(raw && raw.sudut ? { sudut: String(raw.sudut).trim().slice(0, 80) } : {}),
    ...(setting ? { setting } : {}),
    ...(o.silent ? { silent: true } : { lead: /kata/i.test(String((raw && raw.lead) || '')) ? 'kata' : 'gambar', plan: t(raw && raw.plan) }),
    language: o.language || 'Indonesia', ctaStyle: o.ctaStyle || 'link', angle: o.lockAngle || (o.angle && !isRotating(o.angle)) ? String(o.angle || '') : String((raw && raw.angle) || o.angle || ''), hookType: String((raw && raw.hookType) || ''), hook: scenes[0].vo,
    scenes, weakness: String((raw && raw.weakness) || '').trim(), question, analysis: analysisOf(raw && raw.analysis),
    caption: { title: String(((raw && raw.caption) || {}).title || '').trim(), detail: String(((raw && raw.caption) || {}).detail || '').trim() },
    hooks: (Array.isArray(raw && raw.hooks) ? raw.hooks : []).slice(0, Math.max(2, Number(o.hooks) || 0)).map((h) => ({ type: String(h.type || ''), vo: String(h.vo || '').trim(), screen: notFormatName(h.screen) })).filter((h) => h.vo)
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
  if (affCap(o) && /keranjang|beg kuning|cart|bawah video|\bbio\b|deskripsi|description/i.test(spoken)) spoken = AFF_SAY[lang] || AFF_SAY.Indonesia;
  let screen = ctaScreen(style, lang);
  if (affCap(o) && /keranjang|beg|below/i.test(screen)) screen = { Indonesia: 'Link di caption', Malaysia: 'Link kat caption', English: 'Link in caption' }[lang] || 'Link di caption';
  return { vo: (style === 'tanya' || style === 'komen' ? spoken : (spoken + ' ' + (question || ''))).trim(), screen };
}

// TikTok and Shopee Video: a link in the caption cannot be clicked (the TikTok caption leaves it out), the buyer goes
// through the yellow basket / the product under the video, so the talk points there even when an affiliate link is set
function affCap(o) { return !!(o && o.affiliate) && !['tiktok', 'shopee'].includes((o && o.platform) || 'tiktok'); }
const LINK_PLACE = {
  Indonesia: { caption: 'link di caption', tiktok: 'keranjang kuning', shopee: 'produk di bawah video', reels: 'link di bio', shorts: 'link di deskripsi' },
  Malaysia: { caption: 'link kat caption', tiktok: 'beg kuning', shopee: 'produk bawah video', reels: 'link kat bio', shorts: 'link kat deskripsi' },
  English: { caption: 'the link in the caption', tiktok: 'the orange cart', shopee: 'the product under the video', reels: 'the link in bio', shorts: 'the link in the description' }
};
const linkPlace = (o) => { const L = LINK_PLACE[(o && o.language) || 'Indonesia'] || LINK_PLACE.Indonesia; return affCap(o) ? L.caption : L[(o && o.platform) || 'tiktok'] || L.tiktok; };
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
  if (affCap(o) && /keranjang|beg kuning|\bcart\b|\bbio\b|deskripsi|description/i.test(v)) return '';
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
export function rewritePrompt(script, report, opts) {
  const choreo = opts && opts.choreo;
  // Mirror Selfie: a scene goes back with its beat, not with the rule for free moves
  const beatOf = (n) => (choreo && choreo.beats[n - 1] ? { beat: { move: choreo.beats[n - 1].move, expression: choreo.beats[n - 1].expression, ...(choreo.beats[n - 1].gesture ? { gesture: choreo.beats[n - 1].gesture } : {}) } } : {});
  const again = report.whole.some((f) => /sama dengan video/.test(f.rule));
  // a finding in the scene action (it contradicts the product context) sends the action too, to be rewritten
  const act = report.byScene.some((x) => x.findings.some((f) => f.field === 'aksi'));
  const bad = report.byScene.filter((x) => x.findings.length || (again && x.n === 1)).map((x) => ({ scene: x.n, vo: script.scenes[x.n - 1].vo, screen: script.scenes[x.n - 1].screen, ...(x.findings.some((f) => f.field === 'aksi') ? { action: script.scenes[x.n - 1].action, ...beatOf(x.n) } : {}), problems: x.findings.map((f) => (f.field === 'aksi' ? 'action: ' : '') + f.rule + (f.phrase ? ': "' + f.phrase + '"' : '')).concat(again && x.n === 1 ? ['opening repeats an earlier video: write a new opening'] : []) }));
  const frag = report.byScene.some((x) => x.findings.some((f) => /judul|daftar kata|kalimat kembar|daftar sifat|pola spesifikasi|kalimat potongan/.test(f.rule)));
  if (script.silent) return { task: 'This video has NO VOICE: rewrite ONLY these scenes so every problem is gone. ' + (choreo ? 'Each action is its "beat", written down by this rule, nobody talks.\n' + CHOREO_RULE(opts.talent === 'dna') + '\n' : 'Each action becomes one continuous move (from where to where, how fast, what of the product shows at the end), nobody talks, no move used twice. ') + ' vo stays "". Same JSON shape: {"scenes":[{"scene":n,"action":"","screen":""}]}', scenes: report.byScene.filter((x) => x.findings.length).map((x) => ({ scene: x.n, action: script.scenes[x.n - 1].action, ...beatOf(x.n), screen: script.scenes[x.n - 1].screen, problems: x.findings.map((f) => f.rule + (f.phrase ? ': ' + f.phrase : '')) })), allActions: script.scenes.map((x) => x.action) };
  return Object.assign({ task: 'Rewrite ONLY these scenes so every problem is gone. Keep the meaning, keep facts only, same JSON shape. A line that runs the product down (menjelekkan produk) becomes the buyer doubt answered with a fact, on the product\'s side; when "whole" names menjelekkan produk (kekurangan), rewrite weakness the same way. Each line says what its scene shows (the step, the detail, the fact the shot proves) in the voice of the script: an honest reaction, what they expected vs how it is, the moment of use; never a product description, the shop\'s wording, or a result or event the facts do not give.', scenes: bad, ...(frag ? { headline_fix: 'A line sent back as a headline, a word list or a template is rewritten as ONE spoken sentence about what its shot shows, with a verb: e.g. "Lima susun, kokoh." → "Lima susun, aku taruh sepatu sekeluarga di sini." (shape only, never these words); never add an invented moment, a past day or a family member. It may be up to 4 words longer than before; to stay in time say one idea less elsewhere, never cut the verb.' } : {}), whole: report.whole.map((f) => f.rule + (f.phrase ? ': ' + f.phrase : '')), return: (again ? '{"hookType":"",' : '{') + '"scenes":[{"scene":1,"vo":"","screen":""' + (act ? ',"action":""' : '') + '}],"weakness":""}' }, again ? { hookTypeNow: script.hookType, hookTypes: HOOK_TYPES } : {});
}

export function applyRewrite(script, raw) {
  for (const r of (raw && raw.scenes) || []) {
    const s = script.scenes[Number(r.scene) - 1];
    if (!s) continue;
    // the last pose of a Mirror Selfie is a beat like the others
    if (s.fn === 'cta') { if (r.action && script.angle === 'mirror') s.action = String(r.action).trim(); const v = r.vo && ownClosing(r.vo, script.ctaStyle || 'link', { language: script.language, affiliate: /caption/i.test(s.screen || '') }); if (v) s.vo = v; continue; }
    if (r.vo && !script.silent) s.vo = String(r.vo).trim();
    if (r.screen) s.screen = notFormatName(r.screen);
    if (r.action) s.action = String(r.action).trim();
  }
  if (raw && raw.weakness) script.weakness = String(raw.weakness).trim();
  if (raw && raw.hookType) script.hookType = String(raw.hookType).trim();
  script.hook = script.silent ? (script.scenes[0].screen || script.hook || '') : script.scenes[0].vo;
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
    const fix = await ask(systemPrompt(opts.language || 'Indonesia', opts.silent), rewritePrompt(script, asked, opts));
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
  const fix = await ask(systemPrompt(opts.language || 'Indonesia', opts.silent), rewritePrompt(script, asked, opts));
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
    // what a silent video is judged on: its moves (no talking, no still shot, no move twice)
    motionFindings(script.scenes, script.angle || opts.angle).forEach((f) => { if (opts.choreo && !/bicara/.test(f.rule)) return; if (r.byScene[f.n - 1]) r.byScene[f.n - 1].findings.push(f); });
  } else usedLineFindings(script.scenes, opts.usedLines).forEach((f) => r.byScene[f.n - 1].findings.push(f));
  choreoFindings(script.scenes, opts.choreo).forEach((f) => { if (r.byScene[f.n - 1]) r.byScene[f.n - 1].findings.push(f); });
  r.ok = r.byScene.every((x) => !x.findings.length) && !r.whole.length;
  return r;
}

/**
 * Write and check one script. ask(system, user) → parsed JSON (llm.askJSON wrapper).
 * → { script, report, state: 'ok' | 'review' }  ('review' = still failing after 2 rewrites: the user decides)
 */
export async function writeScript(ask, facts, opts) {
  // the first write sees the product photos (when there are any): the shots are planned from what it really looks like
  let raw = await ask(systemPrompt(opts.language || 'Indonesia', opts.silent), userPrompt(facts, opts), opts.images && opts.images.length ? opts.images : undefined);
  // an answer without scenes (cut off, or only a part of the JSON came back): asked once more before giving up
  if (noScenes(raw)) raw = await ask(systemPrompt(opts.language || 'Indonesia', opts.silent), Object.assign(userPrompt(facts, opts), { IMPORTANT: 'The last answer had no "scenes" array. Return the WHOLE JSON object of the Return shape, with every scene in "scenes", nothing cut off.' }));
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
    try { raw = await ask(systemPrompt(first.language || 'Indonesia', first.silent), userPrompt(facts, Object.assign({}, first, { many: list })), first.images && first.images.length ? first.images : undefined, list.length); }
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
    const fix = await ask(systemPrompt(opts.language || 'Indonesia', opts.silent), rewritePrompt(script, report, opts));
    script = applyRewrite(script, fix);
    report = checkWith(script, facts, opts);
  }
  // Mirror Selfie: an action still wrong after the rewrites becomes its beat as it was drawn; the video goes on
  if (opts.choreo && !report.ok) {
    const wrong = report.byScene.filter((x) => x.findings.some((f) => f.field === 'aksi') && opts.choreo.beats[x.n - 1]);
    wrong.forEach((x) => { script.scenes[x.n - 1].action = mirrorAction(opts.choreo.beats[x.n - 1]); });
    if (wrong.length) report = checkWith(script, facts, opts);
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
