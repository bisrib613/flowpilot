// Prompts sent to Google Flow. The product description, the locks, the physics line and the negatives are written
// here from the fact sheet; the text AI only gave the action and the shot. (doc 3.2, 3.4)
import { guardVideoPrompt, guardFields, PHYSICS, PHYSICS_SHOTS, NEG } from './video-guard.js';
import { voiceText } from './context.js';
import { stageContext, SHEET_PERSON } from './stage.js';
import { ANGLE_INFO } from './angles.js';
import { speakable, deliveryOf, speechStyle, speechNeg } from './speech.js';
import { absentLine } from './partlock.js';
import { STOCK_ROOM_NEG, ROOM_LIGHT } from './sets.js';

// stage.js pieces (opts.stage): a cast (people talking on camera), a look (set, camera, sound) or none (the usual prompt)
const hasCast = (st) => !!(st && st.cast && st.cast.length);
/**
 * A clip made straight from the product photos (Nexabot, no scene image or storyboard): the subject of the chosen look
 * goes into every shot, the way the scene image put it there in Flow (Mirror selfie: the person in the mirror with the
 * phone in front of the face; Podcast: the host and the guest at the desk). Without it the shot was only the script's
 * action ("hands hold the shirt up") and the clip came out as a plain hands video.
 */
const directWho = (st, scene, o) => {
  if (!o || !o.direct || !st) return '';
  if (hasCast(st)) return st.castLine.replace(/\.$/, '') + '; ' + (st.moment ? st.moment(scene) : '') + ': ';
  if (st.who) return st.who + (st.talks && st.moment ? st.moment(scene) + ', ' : '');
  return '';
};
const pick = (st, k, dflt) => (st && st[k] ? st[k] : dflt);
// every picture: the stock AI room is a negative, and a look without its own negatives keeps camera gear out of frame
const GEAR_NEG = 'a camera, tripod, phone stand, ring light or filming phone visible in frame';
const stNeg = (st) => (st && st.neg ? st.neg : [GEAR_NEG]).concat(st && st.lock ? [] : [STOCK_ROOM_NEG]);
const withExtra = (neg, extra) => (extra.length ? neg.replace(/\.\s*$/, '') + ', ' + extra.join(', ') + '.' : neg);
const voiceNeg = (st, lang) => (st && st.speechNeg ? st.speechNeg : speechNeg(lang));
const talkStyle = (st, lang) => (st && st.speech ? st.speech(lang) : speechStyle(lang));
const ambienceOf = (st) => pick(st, 'ambience', 'real room ambience');
const musicOf = (st) => pick(st, 'music', 'no music');
const silentAudio = (st, narration) => (st && st.ambience ? st.ambience + ', no voice, ' + musicOf(st) : 'natural room sound only, no voice, ' + (narration ? 'no narration, ' : '') + 'no music');

/**
 * The look of real affiliate videos (TikTok research 2026-12-24, ~300 creator videos with the yellow basket, AI-labelled
 * and ad-style ones left out): filmed on a phone in a lived-in home, close to the lens, ordinary people; the extension's
 * own videos came out as a model in a white showroom standing beside the product, which reads as AI at once.
 * Not for the stage types (podcast, seminar, street interview), which bring their own set.
 */
export const REAL_LOOK = 'Real look: filmed on a phone by an ordinary shopper in a lived-in home, not an ad. The room has what such a room really has (a kitchen: tiles, a stove, a rice cooker; a bedroom: a bed, a clothes rack, a door; a desk: a keyboard, a small plant), tidy and lived in, never staged clutter; ordinary things behind (a wall AC unit, a light switch, a wardrobe, a shelf of random things, a curtain), the background a little soft but recognisable; the light is simply there, soft and even, its source outside the frame, nothing glaring or flaring in the picture, normal phone colours with slight grain. Close to the lens: the product held toward the camera or used in hand. A person moves naturally, unposed, and the face changes with the words (brows, a glance away, a half smile), never one fixed smile. Never a studio, a showroom, a white seamless backdrop, a matching colour palette, a magazine model pose, hands clasped in front, or a person standing beside the product presenting it.';
const realLook = (st) => (st && st.setting ? '' : REAL_LOOK);
export const CLEAN_FRAME = 'Clean frame: no text, no captions, no title, no words written anywhere in the picture (nothing from this prompt is ever written on screen; only the real print on the product itself), no app interface, no social media logo, no watermark, no price tag, no sale sticker.';

/** Risky actions → the safe version of the same idea (doc 3.4). */
const SAFE = [
  // what is poured and where stay (water into the inner pot of a rice cooker is not a bottle into a glass): only the
  // motion is made slow and steady
  [/\b(pour(s|ing)?|tuang|menuang|tuangkan)\b[^.]*/i, (m) => (/\b(into|onto|in|ke|ke dalam)\b/i.test(m) ? m.replace(/\b(pour(s|ing)?|tuangkan|menuang|tuang)\b/i, 'slowly tilts and pours').replace(/[,;\s]+$/, '') + ', a thin steady stream' : 'the bottle tilts slowly and a thin stream flows into one glass')],
  [/\b(fold(s|ing)?|unfold(s|ing)?|melipat|membuka lipatan|lipat)\b[^.]*/i, 'the fabric is already laid flat and one hand smooths its edge'],
  // unboxing shows the parcel being opened (user 2026-12-24): a rip becomes one slow, steady opening motion
  [/\b(tear(s|ing)? open|unseal(s|ing)?|rip(s|ping)?|membuka segel|sobek)\b[^.]*/i, 'one hand slowly pulls the parcel open along its seam in one steady motion, the plastic and tape crinkle realistically'],
  [/\b(appl(y|ies|ying) (it )?(to|on) (the )?face|oles(kan)? ke wajah|mengoles wajah)\b[^.]*/i, 'one slow stroke on the cheek, the face stays still'],
  [/\b(assembl(e|es|ing)|merakit|rakit)\b[^.]*/i, 'one part clicks into another part, a single motion'],
  [/\b(spin(s|ning)? in (the )?air|melempar|throw(s|ing)?|juggl)\b[^.]*/i, 'a hand turns the product slowly on the table'],
  [/\b(transform(s|ing)?|morph|berubah jadi)\b[^.]*/i, 'the product stays the same and the camera holds still']
];

export function safeAction(action) {
  // one action: the second one goes first, so a safe rewrite never swallows it
  let a = String(action || '').trim().split(/\b(then|lalu|kemudian|setelah itu|after that|and then)\b/i)[0].trim().replace(/[,;]+$/, '');
  const changed = [];
  for (const [re, safe] of SAFE) if (re.test(a)) { changed.push(a.match(re)[0]); a = a.replace(re, safe); }
  a = a.trim().replace(/[,;]+$/, '');
  return { action: a, changed };
}

/** The product's real size from the facts: a value that IS a size (a number with a unit, or S/M/L/XL/All size),
 * never a yes/no spec whose key happens to say "size" ("Plus Size: Tidak", "Petite: Tidak"). */
export function realSize(facts) {
  const ok = (v) => /\d\s*(?:x|×|\*)\s*\d|\d+(?:[.,]\d+)?\s*(cm|mm|m|inch|inci|ml|l|liter|litre|gr|g|kg|oz)\b|\b(all ?size|free ?size|one ?size|(?:x{0,3}s|m|x{0,4}l)(?:\s*[-/,]\s*(?:x{0,3}s|m|x{0,4}l))+|\d?xl)\b/i.test(String(v || ''));
  const f = ((facts && facts.facts) || []).filter((x) => /ukuran|dimensi|size|kapasitas|volume|isi bersih|netto|berat/i.test(x.k) && ok(x.v));
  return f.length ? (f.find((x) => /ukuran|dimensi|size/i.test(x.k)) || f[0]).v : '';
}

/** PRODUCT LOCK (doc 3.2): what never changes, from the facts and the photo notes. */
function lockHead(facts, notes) {
  const n = notes || {};
  // every value carries its label: a bare "2" or "Full body fit" in the middle of the line means nothing to Flow
  const cnt = clean(n.count);
  const count = !cnt ? '' : /^\d+$/.test(cnt) ? (cnt === '1' ? 'one item' : cnt + ' items, exactly ' + cnt) : 'count: ' + cnt;
  const look = [n.shape, n.colors && 'colors: ' + clean(n.colors), n.material && 'material: ' + clean(n.material), count, n.label ? 'label text "' + n.label + '"' : '', n.scale && 'size: ' + clean(n.scale), n.details && 'parts: ' + clean(n.details)].filter(Boolean).join(', ');
  const size = realSize(facts);
  const absent = absentLine(facts, n);
  return 'PRODUCT LOCK: ' + facts.shortName + (facts.variant ? ' (' + facts.variant + ')' : '') + (look ? ': ' + look : '') + (size ? '; real size ' + size : '') + '.' + (absent ? ' ' + absent : '');
}
const LOCK_RULE = 'The attached product photo is the exact product: same shape, proportions, colors, material, cap and packaging, logo and label text, and the same parts and closure (zipper or not, buttons or snaps, pockets, hood, sleeves, straps) exactly as the photo shows. Never redesign, recolor, rename, add text, add accessories, add a part the photo does not show or change the count. One variant only. The photo is a reference for the product ONLY: somebody wearing or holding it there is a shop model, never the person of this video; nothing of that model is used (face, hair, head covering, body, other clothes, pose) and nothing of the photo\'s background.';
export function productLock(facts, notes) {
  return lockHead(facts, notes) + ' ' + LOCK_RULE;
}

// ---------- product context (context.js) in the prompts ----------
/** One text line for text-mode prompts (setting, size, allowed actions); the "never" items go to the Negative line. */
const contextLine = (c) => (c ? 'Product context: ' + (c.type ? c.type + ' (' + (c.kind || c.category) + ', ' + c.category + ')' : c.category) + ', ' + c.purpose + '. Setting: ' + c.setting + '. Real size: ' + c.scale + ' (keep it true next to hands and body). Allowed actions, in the order of real use: ' + c.actions.join('; ') + '.' + (c.body ? ' Worn or applied on: ' + c.body + '.' : '') : '');
/** Hands only, or (body-worn products) only the body part it is worn on; a face only with the saved person (dna). */
const bodyOf = (c, talent) => (talent !== 'dna' && c && c.body ? c.body : '');
const framing = (c, talent) => (bodyOf(c, talent) ? 'Only the ' + c.body + ' is in frame, the product worn or applied there, never a face' : 'Only hands are visible, never a face');
/** The spoken voice: the product's speaker (context), with the settings' manual gender when one is set. */
const voiceOf = (c, o) => (c ? 'spoken by ' + voiceText(c, o.voiceGender === 'male' || o.voiceGender === 'female' ? o.voiceGender : null) : 'warm casual voice');
const faceNeg = (c, talent) => (bodyOf(c, talent) ? ['a visible face'] : []);
const withFace = (neg, c, talent) => (bodyOf(c, talent) ? neg.replace(/\.\s*$/, '') + ', a visible face.' : neg);
const neverOf = (c) => (c && c.never ? c.never : []);
/** "Negative: a, b." with the context's "never" items added. */
const withNever = (neg, c) => (neverOf(c).length ? neg.replace(/\.\s*$/, '') + ', ' + neverOf(c).join(', ') + '.' : neg);
const negList = (neg) => neg.replace(/^Negative:\s*/, '').replace(/\.\s*$/, '').split(/,\s*/);

/** JSON pieces shared by every format. */
const lockJson = (facts, notes) => ({ summary: lockHead(facts, notes), attached_photo_rule: LOCK_RULE });
const contextJson = (c) => (c ? { product_type: c.type, category: c.category, kind: c.kind, used_for: c.purpose, setting: c.setting, user: c.user, real_size: c.scale, worn_on: c.body || null, allowed_actions: c.actions, never_show: c.never, sensitive_category: c.sensitive || null } : null);
const sizeRule = (c) => (c ? ['The product keeps its real size in every frame: ' + c.scale + '.', 'Only real use of this product, each step in the state it really has at that point of use (closed or open, off or on, empty or filled): ' + c.actions.join('; ') + '.'] : []);
const pretty = (o) => JSON.stringify(o, (k, v) => (v === null || v === undefined || v === '' ? undefined : v), 2);
/** Context actions are AI text too: in video prompts they pass the same guard. */
function guardedContext(c, removed) {
  if (!c) return c;
  const g = guardFields(c.actions, {});
  removed.push(...g.removed);
  return Object.assign({}, c, { actions: g.fields.filter(Boolean) });
}

/** The framing of a shot: a podcast keeps one fixed two-shot (stage.fixedShot), the others follow the script. */
const shotOf = (st, scene) => (st && st.fixedShot) || (scene && scene.shot) || 'medium';
/** How the camera behaves in a clip: a static stage never moves (no zoom, no pan), the others move slowly. */
const camMove = (st) => (st && st.staticCam ? 'The camera does not move at all: no zoom in, no zoom out, no pan, no push-in.' : 'Handheld point of view: small natural hand movement, never a slow cinematic glide; the device filming is never in the picture.');
/** The opening shot of real affiliate videos moves at once (a hand comes in, the product is used): never a still first second. */
const hookGo = (s) => (s && s.fn === 'hook' ? ' The action is already under way in the first second; never a still opening.' : '');
/** An action as one sentence with hookGo after it (JSON prompts have no full stop of their own). */
const withHookGo = (action, s) => (hookGo(s) ? String(action).replace(/[\s.]+$/, '') + '.' + hookGo(s) : action);
/** Podcast / Seminar: every clip starts from the same opening frame. */
/** Nexabot · Ingredients to Video without a storyboard: the product photos (and the character sheet, last) are the only references. */
export const DIRECT_REF = 'The attached images are photos of the exact product (the character sheet, when there is one, is the last image): same shape, colors, material, label text and size in every shot. Use them only as the reference for how the product looks; build the person, place, light and moments from the shot list below (a model in the product photos is never the person of this video), never show the reference photos themselves, their plain background or a collage of them.';
export const SHARED_FRAME_LINE = 'This start frame is the opening frame of every clip of this video: keep the room, the product, the people, their clothes and their seats exactly as in it; only who talks and their small natural gestures change.';
const NEG_IMG = 'Negative: redesigned product, different color, extra items, parts not on the real product, warped label, misspelled text, extra fingers, deformed hands, watermark, logo, price tag, sale sticker, text overlay.';

/** Scene image (also the start frame of its clip). */
export function imagePrompt(facts, scene, opts) {
  const o = opts || {};
  const { action } = safeAction(scene.action);
  // Podcast / Seminar (opts.stage, stage.js): the cast in the set, the speaker of the scene talking
  const st = o.stage;
  const c = st ? stageContext(o.context, st) : o.context;
  const light = pick(st, 'light', ROOM_LIGHT);
  const who0 = hasCast(st) ? st.castLine.replace(/\.$/, '') + '; ' + st.moment(scene) + ', ' : st && st.who ? st.who : o.talent === 'dna' ? 'T' + SHEET_PERSON.slice(1) + ' ' : bodyOf(c, o.talent) ? 'Only the ' + c.body + ' is in frame with the product worn or applied there, no face, ' : 'Only hands are visible, no face, ';
  // Output suara with the saved person talking (stage.js talker): on camera in its talking scenes, mouth closed in the rest
  const who = !hasCast(st) && st && st.talks ? who0 + st.moment(scene) + ', ' : who0;
  if (o.format === 'json') {
    return pretty({
      task: 'One vertical 9:16 photo of one moment of a product review video. It is also the start frame of the clip.',
      product_lock: lockJson(facts, o.notes),
      context: contextJson(c),
      scene: {
        moment: action,
        subject: who.trim().replace(/,$/, '') + (scene.showsProduct === false ? ', in the room where the product is used' : ', with ' + facts.shortName + ' clearly visible and in focus'),
        setting: o.setting || (c && c.setting) || 'a real home',
        same_set: o.setLock || null
      },
      camera: shotOf(st, scene) + ' shot, ' + pick(st, 'camera', 'real everyday-video look, shallow depth'),
      lighting: light,
      style: pick(st, 'style', 'photorealistic everyday photo, not an illustration'),
      constraints: [CLEAN_FRAME, realLook(st)].filter(Boolean).concat(sizeRule(c)),
      negative: negList(NEG_IMG).concat(neverOf(c), faceNeg(c, o.talent), stNeg(st))
    });
  }
  return [
    productLock(facts, o.notes),
    'Vertical 9:16 ' + pick(st, 'style', 'photo') + ', ' + shotOf(st, scene) + ' shot, ' + light + ', ' + pick(st, 'camera', 'real everyday-video look, shallow depth') + '. ' + who + (scene.showsProduct === false ? 'in the room where the product is used.' : 'with ' + facts.shortName + ' clearly visible and in focus.'),
    'Moment: ' + action + '.',
    o.setting ? 'Setting: ' + o.setting + '.' : st && st.setting ? 'Setting: ' + st.setting + '.' : '',
    o.setLock || '',
    contextLine(c),
    CLEAN_FRAME,
    realLook(st),
    withExtra(withFace(withNever(NEG_IMG, c), c, o.talent), stNeg(st))
  ].filter(Boolean).join('\n');
}

/**
 * The chosen Jenis konten as a short visual brief for the clip (what kind of video it is and how it looks). With a
 * storyboard image the sheet carried this; a clip made straight from the product photos only had "product review" and
 * came out as a generic review whatever was picked. Lines about the script (vo, hook, screen text) are left out.
 */
const KIND_LOOK = {
  // per-format looks from real yellow-basket videos (TikTok, 2026-12-24, frame sheets of about 20 videos): the order
  // of what is seen, the place and who is in frame; a format the picture does not read as is a wrong video
  demo: 'demo by a real buyer at the real place of use (kitchen counter by the sink with a cutting board, the stove, the bathroom shelf, the desk): the product is already in the hand and working in the first frame, or the finished result comes first and then how it was made; then one step per shot in the order of use (put in, press or turn, the result in the bowl or on the surface), then the result of normal use, and often the product rinsed or put away at the end; the same counter in every shot',
  beforeafter: 'before and after filmed by the buyer: the before state shown plainly first (bare skin up close to the front camera, the stain, the messy spot), the product used once, then the after state in exactly the same framing, place and light, joined by a hard cut; the product held to the camera at the end',
  tryon: 'try-on at home: the phone stands still at chest height facing a plain wall, door or wardrobe, the outfit fully in frame; first the item is held up to the camera, then worn in the same spot, a slow turn, one part pulled toward the camera, quick cuts about every 1.5 seconds',
  haul: 'haul at home: a pile of plain parcels in the first frame, opened one by one, this product lifted out and held to the camera, then shown worn or used in the same room',
  masalah: 'problem to solution at home: the everyday problem happening for real first, in its real place (the tangled cables, the wet floor, the cramped shelf), only then the product picked up and used in that same place, ending on the problem gone',
  review: 'honest review by a buyer: the product in use in its real situation in the first shot (in the bag, on the clothes, on the counter), then the box and what came in it, the parts up close, and repeated real use showing the result; between the shots the reviewer talks to the front camera or only the hands show',
  ugc: 'an ordinary buyer at their own home, filmed handheld and unpolished: the moment of use already happening in the first frame (the rack already standing, the bottle already in the bag), then a close-up of the part being talked about, how it is set up or used, and someone at home using it again; never a styled set or a posing model',
  showcase: 'a styled product video by an affiliate: the product on a tidy surface in one colour or theme, a macro of it first, then its parts and texture up close, then a hand touches or presses one part, then the hands use it once; only hands, never a face or a body, slow camera',
  tangan: 'hands only in one real place for the whole video: the hands meet the everyday problem first, then pick up the product, then one use or one detail per shot, the same surface and light in every shot',
  detail: 'close checking in the hands at a real table: the product whole next to an everyday object for scale (a phone, a mug, a hand), then one close-up per detail (label, seam, material pinched, button or port), turned slowly in the light',
  unboxing: 'unboxing of a parcel that just arrived, hands only at one desk: the shipping parcel (plastic mailer bag or taped box, plain label) first, then it is opened slowly (a cutter along the tape or the bag pulled open), the item lifted out of its wrapping, the product shown whole in the hand, then one close look or first use; each shot shows only its own step, the product never appears out of the parcel before the opening shot',
  listicle: 'listicle: a quick list of reasons for THIS product only, every reason one clear shot of the product showing that point, brisk hard cuts between the points',
  versus: 'comparison: the usual way (a plain generic alternative or no product at all, never a named brand) shown first, then this product doing the same job, as separate shots with a hard cut and the same framing',
  spill: 'a short spill clip of an affiliate account: the product held close to the camera in the hands at home, turned, opened or pressed once, one spot, no talking',
  interview: 'street interview: an interviewer holding a handheld microphone stops a passer-by on a real city sidewalk; the passer-by uses this product and shows it while answering; handheld camera, real street background, both faces shown'
};
// face, voice and place per kind of video, from real yellow-basket videos of that format (TikTok frame sheets and the
// voice measured in the page, 2026-12-24): talk starts within the first half second, short breaths of about 0.3 s,
// a chat-sized pitch range ending level or falling; the face moves with the words. Silent formats are left out.
const KIND_FEEL = {
  // [the face and place when a face shows, the voice]
  review: ['talks to the front camera at eye level like telling a friend, the face moving with the words (brows up on the point, a glance away while remembering, a hand counting or pointing), the product lifted beside the cheek when it is named', 'a chatty even voice'],
  listicle: ['talks to the front camera, one finger more for every point', 'a brisk even voice, one breath per point'],
  ugc: ['the buyer films it themself, handheld and a little shaky', 'casual and offhand, like a voice note to a friend'],
  demo: ['eyes on the hands, the face busy and neutral', 'names each step plainly as it happens, calm and practical'],
  unboxing: ['sitting on the floor, the bed or at the desk with the parcel, a short wide-eyed look at most when the product comes out, never a staged gasp', 'light and curious while opening, a little livelier when the product comes out'],
  haul: ['sitting on the bed or the floor among the parcels, each item lifted to the lens', 'happy and chatty, a little quicker than a review'],
  masalah: ['filmed where the problem is, often sitting or kneeling at floor level', 'a little tired or annoyed at the problem, then relieved and plain once the product fixes it'],
  beforeafter: ['the face close and calm at the front camera, no smile in the before, a small pleased look in the after', 'short plain lines'],
  versus: ['a small shrug at the old way, a nod at this product', 'plain and sure'],
  balaskomen: ['answers the comment straight into the front camera, expressive: a finger pointing up, raised brows, now and then a playful eye roll', 'quick and chatty'],
  tangan: ['', 'calm and close, naming what the hands are doing'],
  detail: ['', 'calm, naming each detail as it is shown'],
  grwm: ['getting ready in front of the mirror or the front camera, glancing at the result', 'short relaxed lines while doing it'],
  tryon: ['', 'when there is talk, short relaxed lines naming the part being shown; the music carries the rest']
};
// a talent with no face (hands only, faceless) gets the voice alone
const feelOf = (angle, who) => { const F = KIND_FEEL[angle]; if (!F) return ''; const face = /no face|hands only|faceless|no person/i.test(who || '') ? '' : F[0]; return (face ? ' Face and place: ' + face + '.' : '') + ' Voice: ' + F[1] + '.'; };
// the kind of video is described, never named in quotes: Veo and the image model wrote a quoted format name
// ("Mirror Selfie Outfit") into the picture as a title (user report 2026-12-24)
const KIND_HEAD = 'Kind of video (a description only, never written in the picture), not a generic product review: ';
export function kindOf(angle, talent) {
  const A = ANGLE_INFO[angle];
  if (!A) return null;
  if (KIND_LOOK[angle]) { const who = A.talent ? A.talent(talent) : ''; return { name: A.label, line: KIND_HEAD + KIND_LOOK[angle] + '.' + (who ? ' Talent: ' + who + '.' : '') + feelOf(angle, who) + ' Every shot must look like this kind of video.' }; }
  const head = String(A.script || '').split(/\s(?:hook|reveal|poin|bukti|ragu)\s*=/)[0];
  const parts = head.split(/(?<=[.;])\s+/).filter((x) => !/\bvo\b|screen text|teks layar|\bhook\b|\bcta\b|\bsays?\b|\bsaid\b|caption|"/i.test(x));
  let how = '';
  for (const x of parts) { if ((how + ' ' + x).length > 340) break; how = (how ? how + ' ' : '') + x; }
  how = how.replace(/[\s:;,.]+$/, '');
  const who = A.talent ? A.talent(talent) : '';
  return { name: A.label, line: KIND_HEAD + (how || A.desc) + '.' + (who ? ' Talent: ' + who + '.' : '') + feelOf(angle, who) + ' Every shot must look like this kind of video.' };
}

/** Scene clip from its start frame: one action, physics line and negatives added by guardVideoPrompt. opts.speak: Veo says scene.vo. */
export function videoPrompt(facts, scene, opts) {
  const o = opts || {};
  const secs = Math.max(3, Math.round(Number(o.clip) || 4));
  const { action, changed } = safeAction(scene.action);
  const risky = changed.map((c) => 'aksi berisiko diganti: ' + c);
  // speak: the voice comes from Flow (voSource 'flow'), Veo says the scene's VO line off-screen; in a Podcast /
  // Seminar (opts.stage) the scene's speaker says it on camera, lip-synced
  // the line as it is spoken (numbers and units in words), said in the mood of the scene (speech.js)
  const line = o.speak ? speakable(clean(scene.vo), o.language) : '';
  const st = o.stage;
  const said = (l) => (st && st.say ? st.say(scene, l) : 'Voice-over (off-screen, not lip-synced), said ' + deliveryOf(scene) + ': "' + l + '"');
  const voices = (c) => (st && st.voices ? st.voices : voiceOf(c, o));
  const startWho = (c) => (st && st.startWho ? st.startWho : o.talent === 'dna' ? ', same person' : bodyOf(c, o.talent) ? ', only the ' + c.body + ', no face' : ', only hands');
  const kind = kindOf(o.angle, o.talent);
  if (o.format === 'json') {
    const removed = [];
    const c = guardedContext(st ? stageContext(o.context, st) : o.context, removed);
    const g = guardFields([action], {});
    return {
      prompt: pretty({
        task: o.direct ? 'Create one realistic vertical 9:16 ' + (kind ? 'short-form' : 'product review') + ' clip of ' + secs + ' seconds.' : 'Animate the attached start frame into one realistic vertical 9:16 clip of ' + secs + ' seconds.',
        content_type: kind ? kind.line : undefined,
        references: o.direct ? DIRECT_REF : undefined,
        start_frame: o.direct ? undefined : 'The video starts exactly on the attached frame: same ' + facts.shortName + ', same place, same light' + startWho(c) + '.' + (o.sharedFrame ? ' ' + SHARED_FRAME_LINE : ''),
        product_lock: lockJson(facts, o.notes),
        context: contextJson(c),
        talent: st && st.talentLine ? st.talentLine : undefined,
        // one place for the whole video: a clip made from the product photos alone drew another room each time
        same_set: o.setLock || undefined,
        shots: [{ time: '0:00-' + fmt(secs), action: 'One continuous action only: ' + directWho(st, scene, o) + withHookGo(g.fields[0] || 'the product shown close up in frame', scene), camera: camMove(st), voice: line ? said(line) : 'none' }],
        audio: line ? talkStyle(st, o.language) + '; ' + voices(c) + '; ' + ambienceOf(st) + ', ' + musicOf(st) : silentAudio(st),
        physics: PHYSICS,
        constraints: [CLEAN_FRAME, realLook(st)].filter(Boolean).concat(sizeRule(c)),
        negative: NEG.concat(neverOf(c), faceNeg(c, o.talent), stNeg(st), line ? voiceNeg(st, o.language) : [])
      }),
      removed: [...new Set(removed.concat(g.removed))].concat(risky)
    };
  }
  const c = st ? stageContext(o.context, st) : o.context;
  const prompt = [
    o.direct ? DIRECT_REF + ' Create one realistic vertical 9:16 ' + (kind ? 'short-form' : 'product review') + ' clip of ' + secs + ' seconds' + startWho(c) + '.' : 'The video starts exactly on the attached frame: same ' + facts.shortName + ', same place, same light' + startWho(c) + '.',
    kind ? kind.line : '',
    o.sharedFrame && !o.direct ? SHARED_FRAME_LINE : '',
    st && st.talentLine ? st.talentLine : '',
    o.setLock || '',
    'One continuous action only: ' + directWho(st, scene, o) + action + '.' + hookGo(scene) + ' ' + camMove(st),
    line ? said(line) + '.' : '',
    line ? 'Audio: ' + talkStyle(st, o.language) + '; ' + voices(c) + '; ' + ambienceOf(st) + ', ' + musicOf(st) + '.' : 'Audio: ' + silentAudio(st) + '.',
    contextLine(c),
    CLEAN_FRAME,
    realLook(st),
    neverOf(c).length || line || stNeg(st).length ? 'Negative: ' + neverOf(c).concat(faceNeg(c, o.talent), stNeg(st), line ? voiceNeg(st, o.language) : []).join(', ') + '.' : ''
  ].filter(Boolean).join('\n');
  const g = guardVideoPrompt(prompt, { staticCamera: !!(st && st.staticCam) });
  return { prompt: g.prompt, removed: g.removed.concat(risky) };
}

// ---------- storyboard (Google Flow storyboard workflow, affiliate review only) ----------
// 1. one storyboard SHEET image in Flow with the product photo attached: title pill, product name, chip row, numbered
//    panels with "n · time · PHASE", a real photo of the moment and its VO line under it;
// 2. one clip per part (Ingredients = the sheet + the product photo) that plays the part's panels as hard cuts,
//    each shot timed to its VO line;
// 3. the part clips merged in order with the VO.
// "full" = one sheet with every scene, every part clip made from it; "sequence" = one sheet per part.

// Natural casual Indonesian review pace ≈ 2.6 words/s plus a breath.
export const WORDS_PER_SECOND = 3;
const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const words = (t, n) => clean(t).split(' ').slice(0, n).join(' ').replace(/[\s.,;:]+$/, '');
export function speechSeconds(vo) {
  // counted on the line as said ("230ML" is four spoken words), so the clip leaves room and the voice is not rushed
  const text = speakable(clean(vo), 'Indonesia');
  return text ? Math.round((text.split(' ').length / WORDS_PER_SECOND + 0.3) * 10) / 10 : 0;
}
/** A scene lasts as long as its line takes to say unhurried (at most ~1 s of silence after it); silent scenes 2.5 s. */
export function sceneSeconds(s) {
  const speech = speechSeconds(s.vo);
  return Math.round((speech ? Math.max(speech, Math.min(4, speech + 1)) : 2.5) * 10) / 10;
}
const fmt = (x) => { const s = Math.max(0, Math.round(x * 10) / 10); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') + (s % 1 ? '.' + Math.round((s % 1) * 10) : ''); };

/** Flow clip lengths; the longest one is the Scene screen setting (8, 10 or 15 s). */
// Flow's Durasi slider makes any whole length from 3 to 15 s (a 15 s video at a 10 s account: parts of 10 and 5)
const CLIPS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
export const clipLen = (sec, max) => { const m = Number(max) || 10; return CLIPS.filter((c) => c <= m).find((c) => c >= sec - 0.05) || m; };

/** Speech-fitted timeline of the whole video: scene n → { a, b } seconds. */
export function timeline(scenes) {
  const out = {};
  let t = 0;
  for (const s of scenes) { const len = sceneSeconds(s); out[s.n] = { a: t, b: t + len }; t += len; }
  out.total = t;
  return out;
}

/** The shortest clip Flow makes. */
export const MIN_CLIP = 3;
/** The clips of a video of `duration` seconds: full clips first, then the rest; a rest under 3 s borrows from the clip
 * before it (15 → 10 + 5, 12 → 9 + 3). The clips together are always exactly the duration. */
export function splitSeconds(duration, max) {
  const m = Math.max(MIN_CLIP * 2, Math.round(Number(max) || 10)), d = Math.max(MIN_CLIP, Math.round(Number(duration) || m));
  const n = Math.ceil(d / m), out = Array(n).fill(m);
  out[n - 1] = d - m * (n - 1);
  if (n > 1 && out[n - 1] < MIN_CLIP) { out[n - 2] -= MIN_CLIP - out[n - 1]; out[n - 1] = MIN_CLIP; }
  return out;
}
/** Scenes per clip: about 3 s each up to a 20 s video, a little over 4 s in longer ones (30 s = 7 scenes: 3 + 2 + 2). */
export function scenesPerClip(clips) {
  const total = clips.reduce((a, x) => a + x, 0);
  let got;
  if (total <= 20) got = clips.map((c) => Math.max(1, Math.round(c / 3)));
  else {
    const want = Math.max(clips.length, Math.round(total / 4.3));
    got = clips.map((c) => Math.max(1, Math.floor((want * c) / total)));
    while (got.reduce((a, x) => a + x, 0) < want) { let k = 0; clips.forEach((c, i) => { if ((want * c) / total - got[i] > (want * clips[k]) / total - got[k] + 1e-9) k = i; }); got[k]++; }
  }
  // the opening and the closing are two shots, also in the shortest video
  if (got.length === 1 && got[0] < 2) got[0] = 2;
  return got;
}
/** `total` whole seconds over the scenes (each scene its own clip): at least 3 s, at most `max`, longer for longer talk. */
export function sceneClips(scenes, total, max) {
  const m = Number(max) || 10, w = scenes.map(sceneSeconds);
  const out = scenes.map(() => MIN_CLIP);
  let left = Math.round(Number(total) || 0) - MIN_CLIP * scenes.length;
  while (left > 0 && out.some((x) => x < m)) { let k = -1; out.forEach((x, i) => { if (x < m && (k < 0 || w[i] / x > w[k] / out[k] + 1e-9)) k = i; }); out[k]++; left--; }
  return out;
}

/**
 * The scenes in order as clips. With opts.duration the clips are exactly that long together (splitSeconds) and every
 * clip is filled by its scenes: a scene with more words gets more of it, silent scenes share it evenly. Without it the
 * clips follow the timeline of the script.
 * opts: { max, duration, single: every scene in ONE clip }
 * → [{ part, of, scenes: [n], seconds, clip, over, from, time, shots: [{ n, a, b }] }]
 */
export function planParts(scenes, opts) {
  const o = typeof opts === 'object' && opts ? opts : {};
  const max = Number(o.max) || 10;
  if (!scenes.length) return [];
  const len = scenes.map(sceneSeconds);
  const sum = (list) => list.reduce((a, i) => a + len[i], 0);
  const all = scenes.map((_, i) => i);
  let clips, groups;
  if (o.duration) {
    clips = o.single ? [Math.max(MIN_CLIP, Math.min(max, Math.round(Number(o.duration))))] : splitSeconds(o.duration, max);
    if (clips.length > scenes.length) clips = clips.slice(0, scenes.length);
    groups = groupScenes(len, clips);
  } else if (o.single) {
    groups = [all]; clips = [clipLen(Math.min(sum(all), max), max)];
  } else {
    groups = [];
    for (const i of all) { const g = groups[groups.length - 1]; if (g && sum(g.concat(i)) <= max + 0.05) g.push(i); else groups.push([i]); }
    clips = groups.map((g) => clipLen(sum(g), max));
  }
  let from = 0;
  return groups.map((g, p) => {
    const clip = clips[p], seconds = Math.round(sum(g) * 10) / 10, k = o.duration ? clip / Math.max(0.1, sum(g)) : Math.min(1, clip / Math.max(0.1, sum(g)));
    let t = 0;
    const shots = g.map((i) => { const a = t; t += len[i] * k; return { n: scenes[i].n, a, b: t }; });
    const part = { part: p + 1, of: groups.length, scenes: g.map((i) => scenes[i].n), seconds, clip, over: seconds > clip + 0.05, from, time: fmt(from) + '-' + fmt(from + clip), shots };
    from += clip;
    return part;
  });
}
/** The scenes shared over the clips in order, each clip getting the share of the talk that fits its length. */
function groupScenes(len, clips) {
  if (clips.length === 1) return [len.map((_, i) => i)];
  const scale = clips.reduce((a, x) => a + x, 0) / len.reduce((a, x) => a + x, 0);
  const n = len.length, k = clips.length, memo = new Map();
  // best split of scenes i… over clips p…: the smallest squared miss, the longer first clip on a tie
  const best = (i, p) => {
    if (p === k - 1) { const s = len.slice(i).reduce((a, x) => a + x, 0) * scale; return { cost: (s / clips[p] - 1) ** 2, cuts: [] }; }
    const key = i * 100 + p;
    if (memo.has(key)) return memo.get(key);
    let r = null, s = 0;
    for (let j = i + 1; j <= n - (k - p - 1); j++) {
      s += len[j - 1] * scale;
      const rest = best(j, p + 1), cost = (s / clips[p] - 1) ** 2 + rest.cost;
      if (!r || cost <= r.cost + 1e-9) r = { cost, cuts: [j].concat(rest.cuts) };
    }
    memo.set(key, r);
    return r;
  };
  const cuts = [0].concat(best(0, 0).cuts, n);
  return clips.map((_, p) => len.map((_x, i) => i).slice(cuts[p], cuts[p + 1]));
}

/** The shape of a storyboard sheet by its number of panels, so every panel stays close to 9:16. */
export function sheetLayout(count) {
  const [cols, aspect] = count <= 1 ? [1, '9:16'] : count === 2 ? [2, '1:1'] : count === 3 ? [3, '16:9'] : count === 4 ? [2, '9:16'] : count <= 6 ? [3, '4:5'] : count <= 9 ? [3, '9:16'] : count <= 12 ? [4, '3:4'] : [4, '9:16'];
  return { cols, rows: Math.ceil(count / cols), aspect, canvas: aspect === '16:9' ? 'landscape 16:9 canvas' : aspect === '1:1' ? 'square 1:1 canvas' : 'portrait ' + aspect + ' canvas' };
}

// Words printed on the sheet, in the content language.
const SHEET_WORDS = {
  Indonesia: { title: 'STORYBOARD – REVIEW PRODUK', sec: 'DETIK', dur: 'DURASI', scenes: 'JUMLAH SCENE', talent: 'TALENT', hands: 'Tangan saja', noFace: 'Tanpa wajah', person: 'Orang yang sama', angle: 'ANGLE', hook: 'HOOK', screen: 'TEKS LAYAR', noVo: 'tanpa VO', phase: { hook: 'HOOK', reveal: 'REVEAL', bukti: 'BUKTI', poin: 'POIN', ragu: 'JUJUR', cta: 'PENUTUP' } },
  Malaysia: { title: 'STORYBOARD – ULASAN PRODUK', sec: 'SAAT', dur: 'TEMPOH', scenes: 'BILANGAN SCENE', talent: 'TALENT', hands: 'Tangan sahaja', noFace: 'Tanpa wajah', person: 'Orang yang sama', angle: 'ANGLE', hook: 'HOOK', screen: 'TEKS SKRIN', noVo: 'tiada VO', phase: { hook: 'HOOK', reveal: 'REVEAL', bukti: 'BUKTI', poin: 'POIN', ragu: 'JUJUR', cta: 'PENUTUP' } },
  English: { title: 'STORYBOARD – PRODUCT REVIEW', sec: 'SECONDS', dur: 'DURATION', scenes: 'SCENES', talent: 'TALENT', hands: 'Hands only', noFace: 'No face', person: 'Same person', angle: 'ANGLE', hook: 'HOOK', screen: 'SCREEN TEXT', noVo: 'no VO', phase: { hook: 'HOOK', reveal: 'REVEAL', bukti: 'PROOF', poin: 'BENEFIT', ragu: 'HONEST', cta: 'CLOSING' } }
};
const W = (language) => SHEET_WORDS[language] || SHEET_WORDS.Indonesia;
const speechLanguage = (language) => ({ Indonesia: 'Indonesian', Malaysia: 'Malaysian Malay', English: 'English' }[language] || 'Indonesian');

const CLEAN_PANELS = 'Inside the panel photos: no app interface, no social media logo, no watermark, no price tag, no sale sticker.';
const NEG_SHEET = 'Negative: redesigned product, different color, extra items, warped label, misspelled text, extra fingers, deformed hands, watermark, logo, social media handle, price tag, sale sticker, illustration, cartoon.';

/**
 * One storyboard sheet for `scenes` (every scene = full, a part = sequence) with the product photo attached.
 * opts: { talent, notes, language, all: every scene of the video (timestamps), part, of, angle, hookType }
 */
export function sheetPrompt(facts, scenes, opts) {
  const o = opts || {};
  const w = W(o.language);
  // o.times: the planned seconds of every scene (n → { a, b }, total)
  const tl = o.times || timeline(o.all || scenes);
  const dur = Math.round(tl.total);
  const dna = o.talent === 'dna';
  const st = o.stage;
  const light = pick(st, 'light', ROOM_LIGHT);
  const { cols, rows, canvas } = sheetLayout(scenes.length);
  const tag = o.part ? ' and a small tag "PART ' + o.part + '/' + o.of + ' · SCENE ' + scenes[0].n + (scenes.length > 1 ? '-' + scenes[scenes.length - 1].n : '') + '"' : '';
  const chips = [
    ['FORMAT', 'Vertical 9:16'],
    [w.dur, dur + ' ' + w.sec],
    [w.talent, st && st.chip ? st.chip : dna ? w.person : bodyOf(o.context, o.talent) ? w.noFace : w.hands],
    [w.scenes, String((o.all || scenes).length)]
  ].filter(Boolean).map(([k, v]) => k + ': ' + v).join(' | ');
  const c = st ? stageContext(o.context, st) : o.context;
  // who is in every card: the Podcast / Seminar cast, the saved person, the body part, or hands
  const inCards = st && st.inCards ? st.inCards : dna ? SHEET_PERSON + ' in every card' : bodyOf(c, o.talent) ? 'only the ' + c.body + ' with the product worn or applied there, never a face' : 'only hands, never a face';
  const momentOf = (s) => safeAction(s.action).action + (hasCast(st) || (st && st.talks) ? ', ' + st.moment(s) : '');
  if (o.format === 'json') {
    return pretty({
      task: 'Create ONE professional storyboard sheet image for a short vertical product review video, ' + canvas + '.',
      product_lock: lockJson(facts, o.notes),
      context: contextJson(c),
      layout: {
        canvas: canvas + ', warm off-white paper background (#F3EEE6), dark charcoal design accents, bold condensed sans-serif headings, everything sharp and readable',
        top: 'a compact header, at most one tenth of the height, so the panels fill the sheet: a dark rounded pill with white text "' + w.title + ' ' + dur + ' ' + w.sec + '"' + tag + '; below it the big bold title "' + clean(facts.shortName).toUpperCase() + '"',
        chips: 'a row of rounded outlined boxes, each with a small line icon, a bold label and a value: ' + chips,
        grid: rows + ' row' + (rows > 1 ? 's' : '') + ' × ' + cols + ' column' + (cols > 1 ? 's' : '') + ' of equal upright (9:16) cards with thin rounded borders; every card shows a different moment, ' + inCards + ', the same ' + facts.shortName + ' identical to the attached product photo and the same ' + (c ? c.setting : 'home location') + ' and light in every card'
      },
      panels: scenes.map((s) => {
        const r = tl[s.n] || { a: 0, b: 0 };
        const line = clean(s.vo);
        const screen = clean(s.screen);
        return {
          header: 'PANEL ' + s.n + ': dark bar on top with a white circle badge "' + s.n + '", timestamp "' + fmt(r.a) + ' – ' + fmt(r.b) + '"',
          time: fmt(r.a) + '-' + fmt(r.b),
          photo: 'a large realistic photo, portrait, ' + shotOf(st, s) + ' shot, showing ' + momentOf(s) + (s.showsProduct === false ? '' : ', the product clearly visible and in focus'),
          under_photo: 'nothing: no words under or on the photo'
        };
      }),
      camera: pick(st, 'camera', 'real everyday-video look') + ' in every panel photo',
      lighting: light + ', the same in every card',
      same_set: o.setLock ? o.setLock.replace(/ IN EVERY SHOT/, ' IN EVERY CARD') : null,
      style: 'Panel photos are real photos, not illustrations. Every visible word is printed exactly as written here, in its original language, never translated or rephrased; keep the texts short and spelled correctly.',
      constraints: [CLEAN_PANELS, 'No logo, watermark or social handle anywhere on the sheet.', realLook(st)].filter(Boolean).concat(sizeRule(c)),
      negative: negList(NEG_SHEET).concat(neverOf(c), faceNeg(c, o.talent), stNeg(st))
    });
  }
  const panels = scenes.map((s) => {
    const r = tl[s.n] || { a: 0, b: 0 };
    const line = clean(s.vo);
    const screen = clean(s.screen);
    return 'PANEL ' + s.n + ': dark bar on top with a white circle badge "' + s.n + '", timestamp "' + fmt(r.a) + ' – ' + fmt(r.b) + '"; a large realistic photo, portrait, ' + shotOf(st, s) + ' shot, showing ' + momentOf(s) + (s.showsProduct === false ? '' : ', the product clearly visible and in focus') + '; no words under or on the photo.';
  });
  return [
    productLock(facts, o.notes),
    'Create ONE professional storyboard sheet image for a short vertical product review video, ' + canvas + ', warm off-white paper background (#F3EEE6), dark charcoal design accents, bold condensed sans-serif headings, everything sharp and readable.',
    'TOP (compact, at most one tenth of the height, so the panels fill the sheet): a dark rounded pill with white text "' + w.title + ' ' + dur + ' ' + w.sec + '"' + tag + '; below it the big bold title "' + clean(facts.shortName).toUpperCase() + '".',
    'CHIP ROW of rounded outlined boxes, each with a small line icon, a bold label and a value: ' + chips + '.',
    'PANEL GRID: ' + rows + ' row' + (rows > 1 ? 's' : '') + ' × ' + cols + ' column' + (cols > 1 ? 's' : '') + ' of equal upright (9:16) cards with thin rounded borders; every card shows a different moment, ' + inCards + ', the same ' + facts.shortName + ' identical to the attached product photo and the same ' + (c ? c.setting : 'home location') + ' and light in every card.',
    panels.join('\n'),
    'Panel photos: ' + pick(st, 'camera', 'real everyday-video look') + ', ' + light + ', not illustrations. Every visible word is printed exactly as written here, in its original language, never translated or rephrased; keep the texts short and spelled correctly. No logo, watermark or social handle anywhere on the sheet.',
    o.setLock ? o.setLock.replace(/ IN EVERY SHOT/, ' IN EVERY CARD') : '',
    contextLine(c),
    CLEAN_PANELS,
    realLook(st),
    withExtra(withFace(withNever(NEG_SHEET, c), c, o.talent), stNeg(st))
  ].filter(Boolean).join('\n');
}

/**
 * One part clip (Flow · Ingredients = the part's storyboard sheet + the product photo): the panels play in order as
 * hard cuts, each shot as long as its VO line. opts: { talent, language, speak (Veo says the lines), max }
 */
export function partVideoPrompt(facts, scenes, opts) {
  const o = opts || {};
  // opts.clip: the planned clip of the part (Storyboard full: the chosen duration); a longer timeline is squeezed into it
  const clip = Number(o.clip) || clipLen(planParts(scenes, { max: 60 })[0].seconds, o.max);
  const pt = planParts(scenes, { max: 60, single: true, duration: clip })[0];
  const dna = o.talent === 'dna';
  const st = o.stage;
  const worn = hasCast(st) || (st && st.noBody) ? '' : bodyOf(o.context, o.talent);
  const said = (s, l) => (st && st.say ? st.say(s, l) : 'Voice-over (off-screen, the same voice, not lip-synced), said ' + deliveryOf(s) + ': "' + l + '"');
  const sameWho = st && st.sameWho ? st.sameWho : dna ? 'person, outfit, ' : worn ? worn + ', ' : 'hands, ';
  const talentLine = (c) => (st && st.talentLine ? st.talentLine : dna ? 'The same exact person as in ' + (o.direct ? '' : 'the storyboard and ') + 'the attached character sheet in every shot, no face drift.' : framing(c, o.talent) + '.');
  const many = scenes.length > 1;
  const kind = kindOf(o.angle, o.talent);
  const task = 'Create ONE realistic vertical 9:16 ' + (kind ? 'short-form' : 'product review') + ' video of ' + clip + ' seconds that ' + (o.direct ? (many ? 'plays the ' + scenes.length + ' shots below in order as separate shots with natural hard cuts.' : 'plays the shot below as one continuous shot.') : many ? 'plays storyboard panels ' + scenes[0].n + '-' + scenes[scenes.length - 1].n + ' in order as separate shots with natural hard cuts.' : 'brings storyboard panel ' + scenes[0].n + ' to life as one continuous shot.');
  const refLine = o.direct ? DIRECT_REF : 'Use the attached storyboard image as the shot list and the exact visual reference: same ' + sameWho + 'product, location and lighting as its panels. The attached product photo is the exact product: same shape, colors, material, label text and size; a model wearing or holding it in that photo is never copied (face, hair, head covering, other clothes).';
  const outLine = o.direct ? 'Show only real photographic scenes full-frame: no titles, captions, numbers or any text.' : 'Show only the photographic scenes full-frame: one shot at a time filling the whole vertical 9:16 frame edge to edge (never bars, borders or a wide picture, whatever the shape of the sheet); never show the storyboard sheet itself, panel borders, numbers, timestamps, titles, chips, captions or any text.';
  const camStyle = st && st.camera ? st.camera + ', ' + pick(st, 'light', ROOM_LIGHT) : 'handheld point of view, ' + ROOM_LIGHT + ', small natural hand movement';
  if (o.format === 'json') {
    const removed = [];
    const c = guardedContext(st ? stageContext(o.context, st) : o.context, removed);
    const g = guardFields(scenes.map((s) => safeAction(s.action).action), { shots: true });
    removed.push(...g.removed);
    let talk = false;
    const shotList = scenes.map((s, i) => {
      const sh = pt.shots[i];
      const last = i === scenes.length - 1;
      const line = speakable(clean(s.vo), o.language);
      if (o.speak && line) talk = true;
      return {
        time: fmt(sh.a) + '-' + fmt(last ? clip : Math.min(clip, sh.b)),
        panel: o.direct ? undefined : s.n,
        action: directWho(st, s, o) + withHookGo(g.fields[i] || 'the product shown close up in frame', s),
        camera: shotOf(st, s) + ' shot, ' + pick(st, 'camera', 'handheld point of view, small natural hand movement'),
        voice: o.speak && line ? said(s, line) : 'none'
      };
    });
    return {
      prompt: pretty({
        task,
        content_type: kind ? kind.line : undefined,
        references: refLine,
        output: outLine,
        product_lock: lockJson(facts, o.notes),
        context: contextJson(c),
        talent: talentLine(c),
        same_set: o.direct ? (o.setLock || undefined) : 'Match the exact room, furniture, walls and lighting shown in the attached storyboard panels; do not add, duplicate or redesign anything.',
        shots: shotList,
        timing: 'Each shot holds its one action until its time ends; the last shot keeps its action going or holds on the finished result until the clip ends, never a frozen still product.' + (talk ? ' Every voice line is said exactly once, clearly; after the last line nobody speaks until the clip ends (never the last line again).' : ''),
        audio: talk ? talkStyle(st, o.language) + '; ' + (st && st.voices ? st.voices : voiceOf(c, o)) + '; each line said in its own mood, a short natural pause at each cut; ' + ambienceOf(st) + ', ' + musicOf(st) : silentAudio(st, true),
        physics: PHYSICS_SHOTS,
        constraints: [CLEAN_FRAME, realLook(st)].filter(Boolean).concat(sizeRule(c)),
        negative: ['storyboard layout', 'split screen', 'panels', 'text overlay', 'subtitles', 'captions', 'speech bubbles', 'watermark', 'redesigned product', 'product morphing'].concat(NEG.filter((n) => !/^morphing$/.test(n)), neverOf(c), faceNeg(c, o.talent), stNeg(st), talk ? voiceNeg(st, o.language) : [])
      }),
      removed: [...new Set(removed)],
      clip
    };
  }
  const c = st ? stageContext(o.context, st) : o.context;
  let spoken = false;
  const shots = scenes.map((s, i) => {
    const sh = pt.shots[i];
    const last = i === scenes.length - 1;
    const line = speakable(clean(s.vo), o.language);
    if (o.speak && line) spoken = true;
    return 'SHOT ' + (i + 1) + ' (' + fmt(sh.a) + '-' + fmt(last ? clip : Math.min(clip, sh.b)) + (o.direct ? '' : ', storyboard panel ' + s.n) + '): ' + shotOf(st, s) + ' shot. Action: ' + directWho(st, s, o) + safeAction(s.action).action + '.' + hookGo(s) + (o.speak && line ? ' ' + said(s, line) + '.' : '');
  });
  const prompt = [
    refLine,
    task,
    kind ? kind.line : '',
    outLine,
    'Camera style: ' + camStyle + '.',
    talentLine(c),
    o.direct ? (o.setLock || '') : 'SAME SET AS THE ATTACHED STORYBOARD PANELS: keep the exact room, furniture, walls and lighting; do not add, duplicate or redesign anything.',
    shots.join('\n'),
    'Timing: each shot holds its one action until its time ends; the last shot keeps its action going or holds on the finished result until the clip ends, never a frozen still product.' + (spoken ? ' Every voice line is said exactly once, clearly; after the last line nobody speaks until the clip ends (never the last line again).' : ''),
    spoken ? 'Audio: ' + talkStyle(st, o.language) + '; ' + (st && st.voices ? st.voices : voiceOf(c, o)) + '; each line said in its own mood, a short natural pause at each cut; ' + ambienceOf(st) + ', ' + musicOf(st) + '. Voice negative: ' + voiceNeg(st, o.language).join(', ') + '.' : 'Audio: ' + silentAudio(st, true) + '.',
    'Product lock: ' + facts.shortName + (facts.variant ? ' (' + facts.variant + ')' : '') + ' — the same shape, color, label and size in every shot.',
    contextLine(c),
    withExtra(withFace(withNever('Negative: storyboard layout, split screen, panels, text overlay, subtitles, captions, speech bubbles, watermark, redesigned product, extra fingers, product morphing.', c), c, o.talent), stNeg(st)),
    CLEAN_FRAME,
    realLook(st)
  ].filter(Boolean).join('\n');
  return Object.assign(guardVideoPrompt(prompt, { shots: true, staticCamera: !!(st && st.staticCam) }), { clip });
}

/** Generations a product costs in each format (doc 6), for the batch estimate and the budget. */
export function costOf(format, scenes, hookVariants, realPhotoScenes, parts) {
  const p = parts || Math.ceil(scenes / 2);
  // Storyboard full is always one sheet + one video, whatever the scene count
  if (format === 'full') return 2;
  if (format === 'sequence') return p * 2;
  return (scenes - (realPhotoScenes || 0)) * 2 + (hookVariants || 0) * 2;
}
