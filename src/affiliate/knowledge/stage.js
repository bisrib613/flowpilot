// The look of the clips per content type (angles.js has the story): set, light, camera, who is in frame, how the lines
// are voiced and what is heard. stageFor() returns null for the visual types the prompts always made (masalah, demo,
// unboxing, detail, pov, tangan): those prompts stay as they were.
//
// Two kinds of stage:
//   cast  : people on camera who say the lines lip-synced (podcast, seminar, street interview; UGC and Review with the
//           saved person). The voice always comes from the Flow clip (spokenSettings in batch.js).
//   look  : no cast, the usual talent (hands, the body part, or the saved person) in a different set, camera, light or
//           sound (UGC/Review with hands, haul, listicle, VS, before/after, ASMR, ads, showcase). A look may fill
//           who / startWho / inCards / sameWho / talentLine (showcase: no people, no hands) and say (the voice-over).
// The product context keeps its "never show" list; a set may move the place and turn the actions into ones that fit it.
import { voiceFor } from './context.js';
import { deliveryOf } from './speech.js';
import { dressSet, ROOM_LIGHT } from './sets.js';

/** The saved person, said the same way in every prompt: the sheet decides the whole person, the product photo nothing of it. */
export const SHEET_PERSON = 'the same person as in the attached character sheet (the face, the head and the body exactly as the sheet shows them, the clothes of the sheet except where the product is worn; the sheet is only a reference, never shown)';

/**
 * How big the product really is, from the product context (scale, type, setting): decides where it stands in a set.
 *   small : held in one hand (bottle, tube, pack) → on the desk / table, in one hand;
 *   medium: held with both hands (box, appliance, folded garment) → on the desk / table, both hands;
 *   large : furniture or a floor item (rack, cabinet, chair, fan, mattress, anything 45 cm or more) → it stands on the
 *           floor at its real size, nobody lifts it up, people gesture at it or touch it.
 */
export function sizeOf(c) {
  if (!c) return 'small';
  const t = [c.scale, c.type, c.kind, c.setting].join(' ').toLowerCase();
  // "120 x 45 x 30 cm": every number of a dimension group counts, the unit is at its end
  const cm = [...t.matchAll(/((?:\d+(?:[.,]\d+)?\s*[x×]\s*)*\d+(?:[.,]\d+)?)\s*(cm|m)\b/g)].flatMap((m) => m[1].split(/\s*[x×]\s*/).map((n) => parseFloat(n.replace(',', '.')) * (m[2] === 'm' ? 100 : 1)));
  const big = cm.length ? Math.max(...cm) : 0;
  if (/floor-standing|furniture|room object|\b(rak|lemari|kursi|meja|kasur|sofa|stroller|sepeda|kipas angin berdiri|standing fan|galon|cabinet|shelf|rack|wardrobe|mattress|chair|table)\b/.test(t) || big >= 45) return 'large';
  if (/two hands|dua tangan|kitchen size|appliance|box held|\b(blender|mixer|rice cooker|magic ?com|air fryer|oven|dispenser|kettle|teko listrik|setrika|vacuum|helm|helmet|speaker|toolbox)\b/.test(t) || big >= 25) return 'medium';
  return 'small';
}
/** Where the product stands in a set with a desk or table. */
const placeOn = (size, surface) => (size === 'large' ? 'the product stands on the floor beside the ' + surface + ' at its real full size (as tall as it really is next to the people), never on the ' + surface + ', never shrunk' : 'the product stands on the ' + surface + (size === 'medium' ? ', at its real size, big enough to need both hands' : ''));
/** Actions with the product in a set, by size. */
const showActs = (size, surface) => (size === 'large'
  ? ['gestures with an open hand toward the product standing beside the ' + surface, 'rests one hand on top of the product', 'points at one detail of the product']
  : ['holds the product up' + (size === 'medium' ? ' with both hands' : '') + ', label to camera', 'turns the product to show the label and its size', 'sets the product down on the ' + surface]);
/** A set that moves the product keeps it exactly as it is: same shape, parts and proportions, real size. */
const keepShape = (setting, c) => (setting ? setting + '; the product keeps the exact shape, parts and proportions of the attached product photo' + (c && c.scale ? ', real size: ' + c.scale : '') : setting);
/** Every stage: the camera is a point of view, never a thing in the picture; the product keeps its size and shape. */
const STAGE_NEG = ['a camera, tripod, phone, ring light or filming equipment visible in frame', 'the product shrunk like a toy or miniature', 'the product enlarged beyond its real size', 'a different shape, number of parts or proportions than the attached product photo'];

/**
 * One place, never a choice: "kitchen or bathroom", "meja / kasur", "dapur atau kamar mandi" let every scene image pick
 * another room. The first option is the place of the whole video.
 */
export const onePlace = (setting) => String(setting || '').split(/\s*(?:,\s*)?\b(?:or|atau)\b\s*|\s+\/\s+|\s*;\s*/i)[0].trim();
/** A stable number from the project id: the same studio for every scene of one video, another one for the next video. */
export const seedOf = (id) => { let h = 7; for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const LOCK_HEAD = 'SAME SET IN EVERY SHOT (one place, never redesigned between shots; only the moment and the framing change): ';
/**
 * The place lock of a scene prompt: the stage's own set (podcast studio, seminar room, street) or, for any other type,
 * the one place of the product context with the same furniture, walls, light and props in every shot.
 */
export function placeLock(c, st) {
  if (st && st.lock) return st.lock;
  if (st && st.noPlace) return '';
  const where = onePlace((st && st.setting) || (c && c.setting)) || 'one real room at home';
  return LOCK_HEAD + where + '; the same furniture, surfaces, wall colour, light direction and props in every shot.';
}

/** Several people on camera, one speaker per scene. */
export const SPOKEN = ['podcast', 'seminar', 'interview'];
export const isSpoken = (angle) => SPOKEN.includes(angle);
/**
 * Output suara (settings.speech): 'vo' voice-over only, 'mix' voice-over + the saved person talking on camera in the
 * hook, weakness and closing scenes, 'talk' the saved person (avatar) says every line on camera. Talking needs a face,
 * so without Talent "Orang (wajah)" it is always 'vo'. A missing value keeps the old rule (UGC/Review talk on camera).
 */
export const SPEECH_MODES = ['mix', 'vo', 'talk'];
export const TALK_FNS = ['hook', 'ragu', 'kesan', 'poin', 'cta'];
export const speechOf = (s) => (s && s.talent === 'dna' && (s.speech === 'talk' || s.speech === 'mix') ? s.speech : 'vo');
/** Whether the person says this scene's line on camera. */
export const talksIn = (speech, scene) => speech === 'talk' || (speech === 'mix' && TALK_FNS.includes(scene && scene.fn));
/** The people on camera say the lines lip-synced (a separate VO could not match the mouths). */
export const onCamera = (angle, talent, speech) => isSpoken(angle) || (talent === 'dna' && (speech === 'talk' || speech === 'mix' || (!speech && (angle === 'ugc' || angle === 'review'))));
/** Speakers a scene may have, per angle (the first is the default). */
// Podcast: the HOST is the main character (the saved person with Talent "Orang (wajah)") who ANSWERS and recommends;
// the PENANYA is the second person, drawn once per video as a character sheet (askerSheetPrompt) and attached to every
// image and clip, so both faces stay the same in every shot.
export const SPEAKERS = { podcast: ['host', 'penanya'], seminar: ['pembicara'], interview: ['narasumber', 'pewawancara'] };
export const SPEAKER_LABEL = { host: 'Host', penanya: 'Penanya', tamu: 'Host', pembicara: 'Pembicara', pewawancara: 'Pewawancara', narasumber: 'Narasumber' };
/** Who asks the opening question. */
const ASKER = { podcast: 'penanya', interview: 'pewawancara' };
/** Who says the closing line: the podcast host recommends, the interviewer thanks. */
const CLOSER = { podcast: 'host', interview: 'pewawancara' };
/** Scripts written before the podcast roles changed: "tamu" answered, so it is the host now. */
const LEGACY = { tamu: 'host' };

/**
 * The podcast asker: one fixed look per video (seedOf the project), the opposite gender of the host's voice. The same
 * words go into the character sheet image and into every clip prompt.
 */
const ASKERS = {
  female: ['an Indonesian woman in her late 20s with shoulder-length straight black hair, a round face and small silver stud earrings', 'an Indonesian woman in her late 20s wearing a plain dusty-rose hijab, an oval face, no glasses', 'an Indonesian woman in her early 30s with a low black ponytail, a heart-shaped face and thin gold-framed glasses'],
  male: ['an Indonesian man in his late 20s with short neat black hair, light stubble and thin black-framed glasses', 'an Indonesian man in his early 30s with short wavy black hair, clean-shaven, a round face', 'an Indonesian man in his late 20s with a short undercut, a neat thin moustache, no glasses']
};
export function askerOf(c, o) {
  const opt = o || {};
  const v = voiceFor(c, opt.voiceGender === 'male' || opt.voiceGender === 'female' ? opt.voiceGender : null) || { gender: 'female' };
  const gender = v.gender === 'male' ? 'female' : 'male';
  const seed = seedOf(opt.seed);
  const studio = STUDIOS[seed % STUDIOS.length];
  const list = ASKERS[gender];
  return { gender, look: list[Math.floor(seed / STUDIOS.length) % list.length], outfit: studio.guest };
}
/** The image prompt of the asker's character sheet (made once per video, before the first scene). */
export function askerSheetPrompt(c, o) {
  const a = askerOf(c, o);
  return 'Character reference sheet of ONE person: ' + a.look + ', wearing ' + a.outfit + '. Four views of the same person side by side on a plain light grey background: front view head and shoulders, three-quarter view head and shoulders, side profile, and a half-body view seated with relaxed hands. The same face, hair, outfit and skin tone in every view, natural friendly expression, soft even studio light, photorealistic, real photo look. No text, no labels, no logos, no other people, no props.';
}

/**
 * Podcast studios, each described down to the props: a short "small podcast studio" let Flow draw another room in every
 * scene (other wall, other lamps, other shelf, papers and laptops appearing). One studio per video (seedOf the project).
 */
export const STUDIOS = [
  { wall: 'charcoal grey acoustic foam panels covering the back wall', back: 'a tall walnut bookshelf behind the guest with a few books, two small potted plants and warm fairy lights along its top', lamp: 'one brass desk lamp at the host end of the desk', desk: 'a long light-oak desk', chairs: 'two black mesh office chairs', props: 'two clear glasses of water', host: 'a dark green flannel shirt over a white t-shirt', guest: 'a cream knit sweater' },
  { wall: 'a deep navy wall with square grey acoustic panels', back: 'a low white cabinet behind them with a warm light strip under it and one tall snake plant in the corner', lamp: 'two warm round pendant lamps hanging above the desk', desk: 'a dark walnut desk', chairs: 'two tan leather chairs', props: 'two white ceramic mugs', host: 'a navy polo shirt', guest: 'a light grey hoodie' },
  { wall: 'a light grey wall with beige hexagon acoustic panels', back: 'open white shelves behind them with a few books, a small round clock and a trailing plant', lamp: 'soft light from outside the frame', desk: 'a white desk with a light wood top', chairs: 'two light grey fabric chairs', props: 'two matte black tumblers', host: 'a beige overshirt over a black t-shirt', guest: 'a soft pink blouse' }
];
const studioLock = (k, size) => LOCK_HEAD + 'the podcast studio: ' + [k.wall, k.back, k.lamp, k.desk, k.chairs, 'two black podcast microphones on black boom arms clamped to the desk', 'on the desk only ' + k.props + (size === 'large' ? '' : ' and the product'), 'nothing else on the desk (no laptop, no papers, no notebooks, no snacks)'].join('; ') + '. The host (who answers) sits on the left and the asker on the right in every shot, both always in the same seats and the same clothes, and the camera always looks from the front of the desk, so the same back wall is behind them.';

const SETS = {
  podcast: {
    setting: (size, k) => 'the podcast studio described in the set line: two people seated at ' + k.desk + ', angled toward each other, each with a podcast microphone on a boom arm; ' + (size === 'large' ? placeOn(size, 'desk') + ', between the two chairs' : placeOn(size, 'desk') + ' between them'),
    light: 'warm soft studio light from the lamps of the set',
    // a real podcast camera stands still: one fixed two-shot, never a zoom or a push-in (Veo added them on its own)
    camera: 'podcast video look, a locked-off static view from the same eye-level point in front of the desk, both people and the same back wall always in frame, the frame never moves',
    fixedShot: 'medium two-person', staticCam: true,
    neg: ['zoom in or zoom out', 'camera push-in or pull-back', 'camera pan or shake', 'a cut to a different room'],
    chip: 'Podcast 2 orang', surface: 'desk'
  },
  seminar: {
    setting: (size) => 'a bright small workshop room: the presenter stands beside a demo table, ' + placeOn(size, 'demo table') + ', a blank presentation screen behind (nothing written on it), a few rows of seated audience seen from behind',
    lock: () => LOCK_HEAD + 'the workshop room: white walls, light wood floor, a blank white presentation screen on the back wall with nothing on it, a demo table covered with a plain dark grey cloth, two rows of black folding chairs; the presenter always stands on the left of the demo table.',
    light: 'bright even indoor light',
    camera: 'event video look, a static view from the audience side: the presenter and the demo table in a medium shot, the frame never moves',
    fixedShot: 'medium', staticCam: true, neg: ['zoom in or zoom out', 'camera pan or shake'],
    chip: 'Seminar produk', surface: 'demo table'
  },
  interview: {
    // a product nobody carries around (a rack, a chair) is asked about at the passer-by's front door, standing there
    setting: (size) => (size === 'large' ? 'a quiet Indonesian residential street in daytime, in front of a house: the product stands at its real full size by the open front door, the passer-by standing next to it' : 'a busy Indonesian city sidewalk in daytime: shop fronts and passers-by softly blurred behind'),
    lock: (size) => LOCK_HEAD + (size === 'large' ? 'one white house front with a dark wooden door, a small potted plant beside the door and a grey paved street' : 'one stretch of sidewalk with a row of shop fronts under plain awnings (no readable signs), softly blurred') + ', the same daylight direction in every shot; the interviewer always stands on the left.',
    light: 'natural daylight, slightly overcast',
    camera: 'street-interview look, seen handheld at eye level: a medium two-shot; the interviewer holds a handheld microphone with a plain foam windscreen, no logo',
    chip: 'Street interview', surface: '',
    ambience: 'street ambience (distant traffic, people passing) kept low under the voices'
  }
};

// looks without a cast; fields left out keep what the prompts always used
const LOOKS = {
  ugc: { camera: 'handheld everyday video look from the buyer\'s own point of view, slightly shaky and unpolished, as if filmed at home', chip: 'UGC santai' },
  review: { camera: 'a steady eye-level view, close-ups of the product', chip: 'Review jujur' },
  haul: {
    camera: 'handheld point of view at eye level', chip: 'Haul',
    settingFor: (c, size, k, room) => (size === 'large' ? room('living room') + ', on the floor: the product standing at its real full size next to its opened plain shipping box and a few plain unbranded parcels with no readable labels' : room('bedroom') + ', on the made bed: the product beside a few plain unbranded shopping bags and parcels with no readable labels'),
    actionsFor: (c, size) => (size === 'large' ? ['a hand opens the flaps of the plain shipping box beside the product', 'a hand rests on top of the product standing next to the box'] : ['a hand lifts the product out of a plain shopping bag', 'a hand sets the product beside the other parcels, label to camera']).concat((c.actions || []).slice(0, 2)),
    neg: ['other brand logos', 'other products with readable labels']
  },
  listicle: { camera: 'clean vertical framing with empty space at the top of the frame', chip: 'Listicle' },
  versus: { camera: 'the same framing for the old-way shot and the product shot', chip: 'VS cara lama', neg: ['a named competitor brand', 'another branded product'] },
  beforeafter: {
    camera: 'a fixed viewpoint, the same position and framing in the before shot and the after shot', chip: 'Sebelum / sesudah',
    neg: ['a change happening inside one shot', 'morphing between states', 'an instant or exaggerated result']
  },
  asmr: {
    light: ROOM_LIGHT + ', calm neutral tones', camera: 'top-down or over-the-shoulder POV close to the hands, steady, shallow depth of field, slow and calm', chip: 'ASMR',
    speech: () => 'No speech: no voice, no whisper, no voice-over, only the sounds of the product',
    ambience: 'crisp close-mic ASMR sounds only (tape, cardboard, plastic mailer, bubble wrap rustle, and the product being handled: a cap, a click, a zip, a press or fabric, whichever the action makes), every small sound clear, no music',
    say: () => 'No voice: only the close-mic sounds of the product',
    neg: ['voice', 'talking', 'whisper', 'narration', 'background music', 'fast cuts']
  },
  ads: {
    light: 'cinematic soft key light with a gentle rim light', camera: 'cinematic commercial look: a slow gliding point of view, shallow depth of field', chip: 'Iklan sinematik',
    style: 'high-end commercial photograph, art-directed, not an illustration',
    settingFor: (c) => (onePlace(c.setting) || 'a real home') + ', art-directed: tidy, styled, colors that match the product',
    speech: (lang) => 'Speech: a warm confident narrator, ' + (lang === 'English' ? 'natural English' : lang === 'Malaysia' ? 'native Malaysian accent' : 'native Indonesian accent') + ', natural intonation, unhurried, never shouting or hard-sell',
    say: (scene, line) => 'Narrator (off-screen, not lip-synced), warm and confident: "' + line + '"',
    music: 'a soft cinematic music bed kept low under the voice',
    speechNeg: ['robotic or text-to-speech voice', 'monotone delivery', 'shouting hard-sell voice', 'over-enunciated reading tone', 'English accent on Indonesian words', 'voice changing between shots'],
    neg: ['made-up slogan text', 'superlative claim text', 'fake award badge']
  },
  // Mirror Selfie (fashion and accessories): the phone in the reflection IS the camera, so it is in frame by design
  mirror: {
    chip: 'Mirror selfie',
    camera: 'a mirror-selfie view: the frame is the phone screen pointed at a tall full-length mirror, the reflection shows the person from head to shoes or to the knees, holding the phone; the edge of the mirror may show at the side of the picture; the phone stays at the same height, no zoom, no pan',
    style: 'real phone photo of a mirror reflection, not an illustration',
    settingFor: (c, size, k, room) => room('bedroom') + ', seen in a mirror; the person stands about two steps in front of it',
    // the poses of the script itself (promptFor puts them on the context), the table only for a video without them
    actionsFor: (c, size, kindOf) => (c && c._poses && c._poses.length ? c._poses : MIRROR_ACTS[kindOf].concat(MIRROR_ACTS.all)),
    personFor: (talent) => (talent === 'dna'
      ? { who: 'The same person as in the attached character sheet, seen in the mirror, the phone held beside the face so the face shows, wearing the product as part of the outfit, ', startWho: ', the same person in the mirror, the same outfit', inCards: 'the same person in the mirror in every card, the phone beside the face, the same outfit', sameWho: 'person, outfit, ', talentLine: 'One person in every shot, the saved character, seen in the mirror with the phone beside the face, the same outfit.' }
      : { who: 'One person seen in the mirror, the phone held in front of the face so the face is hidden, the whole outfit visible, wearing the product, ', startWho: ', the same person in the mirror, face hidden behind the phone, the same outfit', inCards: 'the same person in the mirror in every card, face hidden behind the phone, the same outfit', sameWho: 'person, outfit, ', talentLine: 'One person in every shot, seen in the mirror, the phone always in front of the face (the face never shows), the same outfit.' }),
    say: (scene, line) => 'Voice-over (off-screen, not lip-synced), relaxed and light: "' + line + '"',
    music: 'an upbeat trendy music bed kept low under the voice',
    dropNeg: /^a camera, tripod, phone/,
    neg: ['a tripod, ring light or second camera visible', 'the reflection not matching the person', 'two people', 'changing clothes on camera', 'a distorted face or hands', 'zoom in or zoom out', 'other brand logos'], noBody: true
  },
  // Try-on (fashion): a phone on a stand facing the person, the same spot in every shot, the outfit changes on the cut
  tryon: {
    chip: 'Try-on',
    camera: 'front view at chest height, as if the viewer stands two steps in front of the person, the same spot and framing in every shot, hard cuts between shots, no zoom, no pan',
    style: 'real everyday video frame, not an illustration, not a studio shot',
    settingFor: (c, size, k, room) => room('bedroom') + ', a free spot of floor in front of a wall where the person stands',
    actionsFor: (c, size, kindOf) => TRYON_ACTS[kindOf] || TRYON_ACTS.clothes,
    personFor: (talent) => (talent === 'dna'
      ? { who: 'The same person as in the attached character sheet, facing the camera, face shown, ', startWho: ', the same person in the same spot', inCards: 'the same person in the same spot in every card, facing the camera', sameWho: 'person, spot, ', talentLine: 'One person in every shot, the saved character, facing the camera view, the same spot.' }
      : { who: 'One person facing the camera, framed from the neck down so the face is out of frame, ', startWho: ', the same person framed from the neck down, the same spot', inCards: 'the same person framed from the neck down in every card, the same spot', sameWho: 'person, spot, ', talentLine: 'One person in every shot, framed from the neck down (the face never shows), the same spot.' }),
    say: (scene, line) => 'Voice-over (off-screen, not lip-synced), relaxed and light: "' + line + '"',
    music: 'an upbeat trendy music bed kept low under the voice',
    neg: ['changing clothes on camera (the change happens on the cut)', 'a mirror', 'two people', 'a distorted face or hands', 'zoom in or zoom out', 'other brand logos'], noBody: true
  },
  // Flat lay (fashion): straight above on a bed or the floor, only hands, part by part
  flatlay: {
    chip: 'Flat lay',
    camera: 'top-down view straight above the product, the view stays flat at the same height in every shot, the hands reach in from the bottom edge of the frame',
    style: 'real everyday video frame, not an illustration, not a studio shot',
    settingFor: (c, size, kindOf, room) => (/shoes|bag/.test(String(kindOf || '')) ? room('entry') + ', the product lying on the floor, nothing else around but its plain box' : room('bedroom') + ', the product lying flat on the made bed'),
    actionsFor: (c, size, kindOf) => FLATLAY_ACTS[kindOf === 'shoes' || kindOf === 'bag' ? kindOf : 'clothes'],
    who: 'Only hands in frame, seen from straight above, no face, ', startWho: ', only the hands, seen from above', inCards: 'only hands, seen from straight above',
    sameWho: 'surface, ', talentLine: 'Only hands in every shot, seen from straight above, never a face.',
    say: (scene, line) => 'Voice-over (off-screen, not lip-synced), relaxed and light: "' + line + '"',
    music: 'an upbeat trendy music bed kept low under the voice',
    neg: ['a face', 'a person standing', 'the camera tilting away from the top-down view', 'other brand logos'], noBody: true
  },
  // GRWM: a front view across the vanity, the same spot in every step
  grwm: {
    chip: 'GRWM',
    camera: 'front view at eye level across the vanity, the same spot and framing in every shot, hard cuts between the steps, no zoom',
    style: 'real everyday video frame, not an illustration, not a studio shot',
    settingFor: (c, size, k, room) => room('dressing table') + ', a few plain unbranded items on the table',
    personFor: (talent) => (talent === 'dna'
      ? { who: 'The same person as in the attached character sheet, seated at the vanity facing the camera, face shown, ', startWho: ', the same person at the same vanity', inCards: 'the same person at the same vanity in every card, facing the camera', sameWho: 'person, vanity, ', talentLine: 'One person in every shot, the saved character, seated at the vanity facing the camera view, the same spot.' }
      : { who: 'One person seated at the vanity, framed from the chin down so the face is out of frame, the hands doing the step, ', startWho: ', the same person framed from the chin down at the same vanity', inCards: 'the same person framed from the chin down in every card, the same vanity', sameWho: 'person, vanity, ', talentLine: 'One person in every shot, framed from the chin down (the face never shows), the same vanity.' }),
    say: (scene, line) => 'Voice-over (off-screen, not lip-synced), casual and chatty: "' + line + '"',
    neg: ['other brand logos', 'readable labels on the other items', 'two people', 'a distorted face or hands', 'zoom in or zoom out'], noBody: true
  },
  balaskomen: { camera: 'handheld point of view at eye level, close to the product while it is shown', chip: 'Balas komentar' },
  // Spill singkat: one close loop in the hands, music only (the white caption bar is drawn by render.js)
  spill: {
    camera: 'handheld point of view close to the product, small natural movement', chip: 'Spill singkat',
    style: 'real everyday video frame, not an illustration, not a studio shot',
    speech: () => 'No speech: no voice, no voice-over, music only',
    say: () => 'No voice: music only',
    neg: ['voice', 'talking', 'narration', 'other brand logos']
  },
  showcase: {
    camera: 'handheld point of view, close-ups, slow small movement', chip: 'Tangan saja',
    style: 'real everyday photo, not an illustration, not a studio shot',
    settingFor: (c, size, k, room) => (size === 'large' ? room(c.setting) + ', the product standing on the floor at its real full size' : room(c.setting) + ', the product on a table with a few everyday things around'),
    actionsFor: (c, size) => (size === 'large' ? ['the view moves in close to one part of the product', 'the view moves along the product from top to bottom', 'a hand touches one part of the product', 'a hand uses the product once'] : ['the view moves in close to the product', 'the view comes close to the label and the texture', 'a hand touches or presses one part of the product', 'the hands use the product once']),
    who: 'Only hands in frame (no face, no body), the product is the subject, ', startWho: ', only hands, no face', inCards: 'only hands, no face and no body, the product is the subject',
    sameWho: 'styling, ', talentLine: 'Only hands in any shot, never a face or a body; the product is the subject.',
    say: (scene, line) => 'Voice-over (off-screen, not lip-synced), soft and calm: "' + line + '"',
    neg: ['a face', 'a person standing', 'a body', 'a messy room', 'a shaky camera'], noBody: true
  }
};

/** Mirror Selfie poses per kind of fashion item (from real mirror-selfie outfit videos), one pose per clip. */
/** Try-on moves per kind of item (from real try-on videos): first held up to the camera, then worn. */
const TRYON_ACTS = {
  clothes: ['holds the product up to the camera with both hands before wearing it', 'wearing it, a half turn to the side and back to the front', 'wearing it, pulls one part (collar, sleeve, hem or pocket) toward the camera', 'wearing it, steps close to the camera so the fabric shows', 'wearing it, sits down and stands up again so the fit shows'],
  hijab: ['holds the hijab up to the camera, the fabric hanging loose', 'wearing it, smooths the drape at the shoulder', 'wearing it, a slow half turn so the fall shows', 'wearing it, pinches the edge toward the camera to show the fabric'],
  shoes: ['holds the pair up to the camera', 'wearing them, one foot forward, the ankle turned to show the side', 'wearing them, takes two steps toward the camera', 'wearing them, lifts one heel to show the sole'],
  bag: ['holds the bag up to the camera by its handle', 'the bag on the shoulder, a half turn to the side', 'opens the bag toward the camera to show the inside', 'swings the bag to the front with the free hand'],
  head: ['holds it up to the camera', 'wearing it, tilts the head to show the side'],
  jewel: ['holds it up to the camera between two fingers', 'wearing it, raises the hand or chin so it shows']
};
/** Flat lay moves: hands only, seen from above, part by part. */
const FLATLAY_ACTS = {
  clothes: ['the hands drop and unfold the product flat onto the surface', 'a finger traces the collar or neckline', 'the hands lift one sleeve to show the cuff', 'a hand opens the front fastening partway', 'two fingers slip into the pocket', 'the hands pinch and stretch the fabric a little', 'the hands fold the product neatly'],
  shoes: ['the hands set the pair side by side', 'a hand turns one shoe over to show the sole', 'a finger presses into the insole', 'a hand bends the strap or the upper a little', 'the hands put the pair back in their box'],
  bag: ['the hands set the bag down flat', 'a hand opens the zipper to show the inside', 'a finger traces the stitching', 'a hand lifts the strap to show its length', 'the hands set the bag upright']
};
const MIRROR_ACTS = {
  shoes: ['stands with one knee bent and the toe pointed (flamingo pose), the shoes in view', 'puts one foot forward and turns the ankle slightly to show the side of the shoe'],
  bag: ['the bag strap on the shoulder, the free hand swings the bag to the front', 'the free hand holds the bag handle at the hip'],
  head: ['the free hand adjusts the brim or the frame', 'tilts the head slightly to show the side'],
  jewel: ['steps closer to the mirror, the free hand raised near the phone so the piece shows', 'the free hand rests at the collarbone or the wrist turns toward the mirror'],
  hijab: ['the free hand smooths the drape of the hijab at the shoulder', 'a slow half turn so the fall of the hijab shows'],
  clothes: ['sits on the edge of the bed, then stands up', 'looks down at the outfit for a moment, then back to the phone'],
  all: ['weight on one leg, the free hand on the hip', 'the free hand smooths the front of the outfit', 'a half turn to the side to show the silhouette, then back to the front', 'steps closer to the mirror to show one detail of the product at waist height']
};
const mirrorKind = (c) => {
  const t = [c && c.type, c && c.kind, c && c.category].filter(Boolean).join(' ').toLowerCase();
  return /sepatu|sneaker|sandal|heels|loafer|boot|shoe|footwear/.test(t) ? 'shoes' : /\btas\b|bag|tote|ransel|backpack|dompet|wallet/.test(t) ? 'bag'
    : /topi|cap\b|hat|kacamata|glasses|eyewear/.test(t) ? 'head' : /kalung|gelang|anting|cincin|perhiasan|jewel|necklace|bracelet|earring|\bring\b|jam tangan|watch/.test(t) ? 'jewel'
      : /hijab|kerudung|jilbab|pashmina|khimar|scarf|syal/.test(t) ? 'hijab' : 'clothes';
};

// ---------- Mirror Selfie choreography: drawn here, written down by the brain (script.js choreoBrief) ----------
// Affiauto v10's moves per kind of item. One hand always holds the phone, so every entry says what it leaves of the other:
//   b  : the body moves, the free hand has nothing to do (a gesture may go with it)
//   bh : the body moves and the free hand is busy
//   h  : the free hand is busy, not on the garment
//   g  : the free hand is on the garment
const MOVES = {
  dress: [['a slow twirl so the skirt of the dress flares out, ending facing the mirror', 'b'], ['takes two small steps toward the mirror, the hem swaying', 'b'], ['pinches the side of the skirt and lifts it a little to show how it falls', 'g'], ['sways the hips side to side once so the fabric moves', 'b'], ['a half turn to show the back of the dress over the shoulder', 'b'], ['stands on tiptoe for a moment, the dress hanging straight', 'b']],
  bottom: [['one leg forward, the knee bent, to show the cut of the pants from hip to ankle', 'b'], ['a side step to show the leg width and back', 'b'], ['turns to the side and slides the free hand down the thigh to show the fit', 'g'], ['squats down halfway and stands up again, the fabric stretching with the move', 'b'], ['lifts one heel and turns the ankle to show the hem length', 'b'], ['walks two slow steps in place so the legs of the pants move', 'b']],
  outer: [['opens the front of the jacket with the free hand and lets it fall closed', 'g'], ['pulls the collar up and lets it go', 'g'], ['shrugs the shoulders so the jacket settles, turning a quarter to the side', 'b'], ['puts the free hand in the jacket pocket and shifts the weight to one leg', 'bh'], ['turns the back to the mirror and looks over the shoulder at the phone', 'b'], ['rolls one sleeve up a little to show the lining', 'g'], ['shifts the weight slowly from one hip to the other', 'b'], ['takes one easy step toward the mirror', 'b']],
  top: [['tucks the front of the top into the waistband and smooths it flat', 'g'], ['tugs the hem down once so the top sits right', 'g'], ['turns a quarter to show the sleeve and the shoulder line', 'b'], ['touches the neckline with two fingers to show its shape', 'g'], ['leans one shoulder toward the mirror, the free hand on the waist', 'bh'], ['lifts the free arm slowly to show the top does not ride up', 'bh'], ['turns the back to the mirror and looks over the shoulder at the phone', 'b'], ['shifts the weight slowly from one hip to the other', 'b'], ['takes one easy step toward the mirror', 'b']],
  sleep: [['stretches the free arm up after a yawn, the fabric moving loose', 'bh'], ['sits down on the edge of the bed and gets up again', 'b'], ['hugs a pillow against the chest with the free arm, swaying a little', 'bh'], ['rubs the end of the sleeve against the cheek', 'g'], ['stands with the feet crossed, leaning on the wardrobe door', 'b'], ['spins slowly once, the loose pajama legs moving', 'b'], ['shifts the weight slowly from one hip to the other', 'b']],
  shoes: [['stands with one knee bent and the toe pointed (flamingo pose), the shoes in view', 'b'], ['puts one foot forward and turns the ankle slightly to show the side of the shoe', 'b'], ['taps the toe of one shoe on the floor twice', 'b'], ['crosses one foot over the other, the soles side by side', 'b'], ['takes a slow step forward, heel first, toe after', 'b'], ['lifts one foot back to show the sole', 'b']],
  bag: [['the bag strap on the shoulder, the free hand swings the bag to the front', 'h'], ['the free hand holds the bag handle at the hip', 'h'], ['opens the bag flap and peeks inside', 'h'], ['slides the strap from the shoulder to the crook of the arm', 'h'], ['holds the bag up beside the face toward the mirror', 'h'], ['walks one step and lets the bag swing at the side', 'b'], ['turns a quarter so the bag at the side faces the mirror', 'b']],
  head: [['the free hand adjusts the brim or the frame', 'h'], ['tilts the head slightly to show the side', 'b'], ['takes the piece off, looks at it and puts it back on', 'h'], ['turns the head left and right, slowly', 'b'], ['pushes the frame up with one finger', 'h'], ['leans toward the mirror so the piece fills more of the reflection', 'b']],
  jewel: [['steps closer to the mirror, the free hand raised near the phone so the piece shows', 'bh'], ['the free hand rests at the collarbone or the wrist turns toward the mirror', 'h'], ['runs a finger along the piece', 'h'], ['a slow quarter turn so the piece catches the light', 'b'], ['turns the wrist slowly so the piece catches the light', 'h'], ['brings the hand up beside the phone, fingers spread', 'h']],
  hijab: [['the free hand smooths the drape of the hijab at the shoulder', 'h'], ['a slow half turn so the fall of the hijab shows', 'b'], ['adjusts the front of the hijab under the chin with two fingers', 'h'], ['lifts the end of the hijab and lets it fall over the shoulder', 'h'], ['tilts the head so the side of the drape shows', 'b'], ['steps back one step so the whole length shows', 'b']],
  clothes: [['sits on the edge of the bed and stands up', 'b'], ['looks down at the outfit for a moment and back to the phone', 'b'], ['a half turn to the side to show the silhouette and back to the front', 'b'], ['steps closer to the mirror to show one detail of the product at waist height', 'b'], ['walks two steps toward the mirror and stops', 'b'], ['shifts the weight slowly from one hip to the other', 'b']]
};
// poses of any item: at most one per video, never the first shot (it does not show the item by itself)
const COMMON_MOVES = [['weight on one leg, the free hand on the hip', 'bh'], ['a small bounce on the toes to the beat', 'b'], ['leans one shoulder against the edge of the mirror', 'b']];
const EXPR_FACE = ['a soft closed-mouth smile', 'a wide happy grin', 'a playful raised eyebrow', 'a calm confident look into the lens', 'a little laugh at the reflection', 'a pleased nod with the lips pressed together', 'a surprised "oh" face that turns into a smile', 'a shy smile with the eyes down', 'a cheeky wink', 'a relaxed sleepy smile', 'a proud chin-up look', 'a dreamy look to the side'];
const EXPR_BODY = ['the shoulders bounce as if laughing', 'a playful tilt of the head', 'a confident chin-up stance', 'a shy shrug of one shoulder', 'a happy little sway', 'the head nods to the beat', 'a relaxed exhale, the shoulders dropping', 'a proud straight-back stance', 'a cheeky hip pop', 'a calm unhurried stance'];
// one free hand only, and nothing about hair: the person of the character sheet may wear a hijab
const GESTURES = [['a peace sign beside the phone', 'h'], ['a thumbs-up toward the mirror', 'h'], ['a hand on the chest', 'h'], ['smooths the fabric with the palm', 'g'], ['a small wave with the fingers', 'h'], ['snaps the fingers once', 'h'], ['brushes a speck off the shoulder', 'g'], ['a finger heart near the phone', 'h'], ['fixes the cuff of the sleeve', 'g'], ['taps the hip twice to the beat', 'h']];
/** Items that are worn like clothes: the hand stays off them most of the time. A bag, a hat or a ring needs the hand. */
const GARMENT = ['dress', 'bottom', 'outer', 'top', 'sleep', 'clothes'];

/** Which way a fashion item is shown in a mirror selfie (its kind of moves). */
export const mirrorMoveKind = (c, name) => {
  const t = [c && c.type, c && c.kind, c && c.category, name].filter(Boolean).join(' ').toLowerCase();
  const k = mirrorKind({ type: t });
  if (k !== 'clothes') return k;
  return /piyama|pajama|piama|sleepwear|baju tidur|daster|duster|kimono|lingerie|night/.test(t) ? 'sleep'
    : /dress|gaun|gamis|rok|skirt|tunik/.test(t) ? 'dress' : /celana|pants|jeans|kulot|legging|jogger|sweatpants|trouser|short/.test(t) ? 'bottom'
      : /jaket|jacket|hoodie|sweater|cardigan|kardigan|blazer|outer|coat|vest|rompi/.test(t) ? 'outer' : /kaos|kaus|t-?shirt|kemeja|blouse|blus|atasan|crop|top\b|polo/.test(t) ? 'top' : 'clothes';
};
const seeded = (seed) => { let h = 2166136261; for (const ch of String(seed || 'x')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 100000) / 100000; }; };
const shuffled = (list, rnd) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
/**
 * The choreography of one Mirror Selfie video: n beats { move, expression, gesture?, grip } and one spare move. opts:
 * { seed, n, face (the face shows) }. Always a body move, the hand on the garment in at most one beat (two from four
 * scenes on), at most one pose of any item, at most one gesture and only where the free hand is free.
 */
export function mirrorPlan(c, name, opts) {
  const o = opts || {};
  const rnd = seeded(o.seed);
  const kind = mirrorMoveKind(c, name);
  const n = Math.max(1, Number(o.n) || 5);
  const clothes = GARMENT.includes(kind);
  const gripMax = clothes ? (n > 3 ? 2 : 1) : n;
  const own = shuffled(MOVES[kind], rnd);
  const isBody = (m) => m[1][0] === 'b';
  const picked = [own.find(isBody)];
  const count = (test) => picked.filter(test).length;
  const isCommon = (m) => COMMON_MOVES.includes(m);
  const fits = (m) => !picked.includes(m) && !(m[1] === 'g' && count((x) => x[1] === 'g') >= gripMax) && !(isCommon(m) && count(isCommon));
  for (const m of shuffled(own.concat(COMMON_MOVES), rnd)) if (picked.length < n && fits(m)) picked.push(m);
  // more scenes than moves: body moves come back, never next to themselves
  const again = own.filter(isBody);
  for (let i = 0; picked.length < n; i++) picked.push(again[i % again.length]);
  const moves = picked.length > MOVES[kind].length ? picked : shuffled(picked, rnd);
  if (isCommon(moves[0]) && moves.length > 1) { const k = moves.findIndex((m) => !isCommon(m)); if (k > 0) [moves[0], moves[k]] = [moves[k], moves[0]]; }
  const ex = shuffled(o.face ? EXPR_FACE : EXPR_BODY, rnd);
  const beats = moves.map(([move, tag], i) => ({ move, expression: ex[i % ex.length], grip: clothes && tag === 'g' }));
  const open = moves.map((m, i) => (m[1] === 'b' ? i : -1)).filter((i) => i >= 0);
  const mayGrip = !clothes || moves.filter((m) => m[1] === 'g').length < gripMax;
  if (open.length && rnd() < 0.6) {
    const [gesture, tag] = shuffled(GESTURES.filter((x) => x[1] !== 'g' || (mayGrip && clothes)), rnd)[0];
    const b = beats[open[Math.floor(rnd() * open.length)]];
    b.gesture = gesture;
    if (tag === 'g') b.grip = true;
  }
  const spare = own.find((m) => isBody(m) && !picked.includes(m)) || COMMON_MOVES.find((m) => !picked.includes(m));
  return { kind, garment: clothes, gripMax, beats, spare: spare ? spare[0] : '' };
}
/** One beat as the action of a scene, for a scene the brain left empty or kept writing wrong. */
export const mirrorAction = (b) => [b.move, b.expression, b.gesture].filter(Boolean).join(', ');

const g = (gender) => (gender === 'male' ? 'man' : 'woman');
const pron = (gender) => (gender === 'male' ? 'his' : 'her');

/**
 * The stage of one content type for one product, or null for the visual types that keep the usual prompts.
 * opts: { talent ('dna' = the saved person plays the user), voiceGender (manual override) }
 */
export function stageFor(angle, c, opts) {
  const o = opts || {};
  if (isSpoken(angle)) return castStage(angle, c, o);
  const sp = o.speech;
  if (o.talent === 'dna' && (sp === 'talk' || sp === 'mix')) return talker((angle === 'ugc' || angle === 'review') ? castStage(angle, c, o) : lookStage(angle, c, o) || { angle, cast: [], castLine: '', voices: null, moment: () => '', speech: null, say: null, neg: [] }, sp, c, o);
  if (!sp && onCamera(angle, o.talent)) return castStage(angle, c, o);
  return lookStage(angle, c, o);
}

/** The saved person talking on camera in the scenes of the chosen output (talksIn); the other scenes are voice-over. */
function talker(base, sp, c, o) {
  const v = voiceFor(c, o.voiceGender === 'male' || o.voiceGender === 'female' ? o.voiceGender : null) || { who: 'an Indonesian adult', gender: 'female', tone: 'warm and casual', pace: 'natural' };
  const cast = !!(base.cast && base.cast.length);
  const onCam = (scene, line) => (cast ? base.say(scene, line) : 'The person says it on camera, lip-synced, ' + deliveryOf(scene) + ', looking straight into the lens like talking to a friend (the phone itself is never in frame), natural small head and hand movements while talking, the face changing with the words, never a fixed smile: "' + line + '"');
  const voOff = (scene, line) => (!cast && base.say ? base.say(scene, line) : 'Voice-over (off-screen, the same voice as the person, not lip-synced), the person shows the product with the mouth closed, said ' + deliveryOf(scene).replace(/,?\s*talking while doing it/, '') + ': "' + line + '"');
  return Object.assign({}, base, {
    talks: (scene) => talksIn(sp, scene),
    voices: base.voices || 'voice: the person: ' + (v.who || 'an Indonesian adult') + ', ' + (v.gender === 'male' ? 'male' : 'female') + ' voice, ' + (v.tone || 'warm') + ', ' + (v.pace || 'natural') + ' pace',
    moment: (scene) => (talksIn(sp, scene) ? (cast ? base.moment(scene) : 'the person faces the camera and talks') : 'the person shows the product, mouth closed, not talking'),
    say(scene, line) { return talksIn(sp, scene) ? onCam(scene, line) : voOff(scene, line); }
  });
}

function lookStage(angle, c, o) {
  const L = LOOKS[angle];
  if (!L) return null;
  const size = sizeOf(c);
  return Object.assign({ angle, cast: [], castLine: '', voices: null, moment: () => '' }, L, L.personFor ? L.personFor(o.talent) : {}, {
    size, setting: L.settingFor && c ? keepShape(L.settingFor(c, size, mirrorKind(c), (place) => (c._fromScript && onePlace(c.setting) ? onePlace(c.setting) : dressSet(place, o.roomKey || o.seed || '', o.roomN || 0))), c) : null,
    actionsFor: L.actionsFor ? (cc) => L.actionsFor(cc, size, mirrorKind(cc)) : null,
    speech: L.speech || null, say: L.say || null, neg: (L.neg || []).concat(STAGE_NEG.filter((n) => !(L.dropNeg && L.dropNeg.test(n))))
  });
}

function castStage(angle, c, o) {
  const v = voiceFor(c, o.voiceGender === 'male' || o.voiceGender === 'female' ? o.voiceGender : null) || { who: 'an Indonesian adult', gender: 'female', persona: 'pengguna', tone: 'warm and casual', pace: 'natural' };
  const dna = o.talent === 'dna';
  const saved = SHEET_PERSON;
  const userLook = dna ? saved : (v.who || 'an Indonesian adult') + ', everyday clothes';
  const userVoice = (v.who || 'an Indonesian adult') + ', ' + (v.gender === 'male' ? 'male' : 'female') + ' voice, ' + (v.tone || 'warm') + ', ' + (v.pace || 'natural') + ' pace';
  const other = v.gender === 'male' ? 'female' : 'male';
  const size = sizeOf(c);
  // what the user does with the product in the frame: a large one stands next to them, a small one is in their hand
  const withIt = size === 'large' ? 'standing next to the product' : size === 'medium' ? 'holding the product with both hands' : 'holding the product they brought';
  // the people wear the same clothes in every shot (a loose "casual shirt" changed between scenes)
  const wear = (outfit) => (dna ? saved : (v.who || 'an Indonesian adult') + ', wearing ' + outfit);
  let set, cast, lock = '', studio = null;
  if (angle === 'podcast') {
    studio = STUDIOS[seedOf(o.seed) % STUDIOS.length];
    set = SETS.podcast;
    lock = studioLock(studio, size);
    const a = askerOf(c, o);
    cast = [
      { role: 'host', label: 'host', look: 'the host (the one who answers): ' + wear(studio.host) + ', seated on the left at ' + pron(v.gender) + ' microphone', voice: 'the host: ' + userVoice + ', calm and sure, like explaining to a friend' },
      { role: 'penanya', label: 'asker', look: 'the asker (the one who asks): ' + a.look + ', wearing ' + a.outfit + ' (the same person as in the asker character sheet), seated on the right at ' + pron(a.gender) + ' microphone', voice: 'the asker: ' + (a.gender === 'male' ? 'a young Indonesian man, male' : 'a young Indonesian woman, female') + ' voice, curious and relaxed, natural pace' }
    ];
  } else if (angle === 'seminar') {
    set = SETS.seminar;
    lock = set.lock(size);
    cast = [
      { role: 'pembicara', label: 'presenter', look: 'the presenter: ' + wear('a light blue button-up shirt and dark trousers') + ', standing at the demo table, facing the audience', voice: 'the presenter: ' + userVoice + ', speaking clearly to a room' },
      { role: 'peserta', label: 'audience', look: 'the audience: a few seated people seen from behind, out of focus, listening', voice: '' }
    ];
  } else if (angle === 'interview') {
    set = SETS.interview;
    lock = set.lock(size);
    cast = [
      { role: 'narasumber', label: 'passer-by', look: 'the passer-by: ' + wear('a white t-shirt and a denim jacket') + ', ' + withIt, voice: 'the passer-by: ' + userVoice },
      { role: 'pewawancara', label: 'interviewer', look: 'the interviewer: an Indonesian ' + g(other) + ' in their early 20s, wearing a mustard t-shirt and a black cap, holding the handheld microphone toward the speaker', voice: 'the interviewer: a friendly Indonesian street interviewer, ' + other + ' voice, lively and curious, natural pace' }
    ];
  } else {
    // UGC / Review with the saved person: they talk to their own phone camera in the product's real place
    const L = LOOKS[angle];
    set = { setting: null, light: L.light, camera: L.camera, chip: L.chip, surface: '' };
    cast = [{ role: 'kreator', label: angle === 'review' ? 'reviewer' : 'creator', look: 'the ' + (angle === 'review' ? 'reviewer' : 'creator') + ': ' + saved, voice: 'the ' + (angle === 'review' ? 'reviewer' : 'creator') + ': ' + userVoice }];
  }
  const by = (role) => cast.find((x) => x.role === (LEGACY[role] && angle === 'podcast' ? LEGACY[role] : role)) || cast[0];
  const roles = SPEAKERS[angle] || [cast[0].role];
  const castLine = (cast.length > 1 ? 'People in frame, the same in every shot: ' : 'Person in frame, the same in every shot: ') + cast.map((x) => x.look).join('; ') + '.';
  return {
    angle, size, surface: set.surface, setting: keepShape(typeof set.setting === 'function' ? set.setting(size, studio) : set.setting, c), lock, studio, light: set.light, camera: set.camera, fixedShot: set.fixedShot || null, staticCam: !!set.staticCam, chip: set.chip, ambience: set.ambience || null, cast, castLine, neg: (set.neg || []).concat(STAGE_NEG),
    voices: 'voices: ' + cast.filter((x) => x.voice).map((x) => x.voice).join('; '),
    who: castLine.replace(/\.$/, '') + '; ', startWho: ', the same people',
    inCards: castLine.replace(/^(People|Person) in frame, the same in every shot: /, 'the same people in every card: ').replace(/\.$/, ''),
    sameWho: 'people, outfits, ', talentLine: castLine, speech: null,
    /** Who speaks in a scene (its speaker field, or the default of the angle). */
    speakerOf: (scene) => by(roles.includes(scene && scene.speaker) || (angle === 'podcast' && LEGACY[scene && scene.speaker]) ? scene.speaker : roles[0]),
    /** The spoken line of a scene, said on camera and lip-synced by its speaker. */
    say(scene, line) {
      const sp = this.speakerOf(scene);
      const look = angle === 'podcast' ? 'the other person, now and then at the camera' : angle === 'seminar' ? 'the audience' : angle === 'interview' ? (sp.role === 'pewawancara' ? 'the passer-by' : 'the interviewer, now and then at the camera') : 'straight into the lens, like talking to a friend (the phone itself is never in frame)';
      const listener = angle === 'podcast' ? (sp.role === 'host' ? 'the asker listens and reacts silently (a nod, a small smile), no talking over each other' : 'the host listens and reacts silently (a nod, a small smile), no talking over each other')
        : angle === 'seminar' ? 'the audience listens quietly'
          : angle === 'interview' ? (sp.role === 'pewawancara' ? 'the passer-by listens' : 'the interviewer keeps the microphone toward the speaker and nods') : '';
      return 'The ' + sp.label + ' says it on camera, lip-synced, ' + deliveryOf(scene) + ', looking at ' + look + ', natural small head and hand movements while talking' + (listener ? '; ' + listener : '') + ': "' + line + '"';
    },
    /** The moment in one image: who is speaking. */
    moment(scene) { return 'the ' + this.speakerOf(scene).label + ' is speaking'; }
  };
}

/** The product context inside the stage: the set's place (if it has one) and actions that fit it. */
export function stageContext(c, st) {
  if (!c || !st) return c;
  const out = Object.assign({}, c);
  if (st.noBody) out.body = '';
  if (st.actionsFor) out.actions = st.actionsFor(c);
  if (!st.setting) {
    // UGC / Review with the saved person: same place and actions, plus talking to the phone camera
    if (st.cast && st.cast.length) out.actions = (c.actions || []).concat([st.size === 'large' ? 'gestures toward the product while talking into the lens' : 'holds the product toward the lens while talking']);
    return out;
  }
  out.setting = st.setting;
  if (st.actionsFor || !(st.cast && st.cast.length)) return out;
  // a cast in a set: the product's own actions happen somewhere else (at the sink, on the floor), so they become holding
  // and showing it; in a seminar one real use is shown on the demo table, without naming the old place
  out.body = '';
  const away = /\b(at|by|in|on|over|under) (the )?(sink|bathroom|shower|floor|stove|bed|car|toilet|garden|kitchen counter|table)\b/gi;
  const place = st.surface;
  const show = place ? showActs(st.size, place) : st.size === 'large' ? ['rests one hand on top of the product standing beside them', 'gestures with an open hand toward the product'] : ['holds the product up' + (st.size === 'medium' ? ' with both hands' : '') + ', label to camera', 'turns the product to show the label and its size', 'takes the product out of a tote bag'];
  // seminar: one real use shown at the demo table (on the floor beside it for a large product)
  const demo = st.angle === 'seminar' ? (c.actions || []).slice(0, 2).map((a) => String(a).replace(away, '').replace(/\s+/g, ' ').trim() + (st.size === 'large' ? ' beside the demo table' : ' on the demo table')) : [];
  out.actions = show.concat(demo);
  return out;
}

/** A script scene's speaker for an angle: the AI's when it is one of the angle's, else the asker opens; the closing is
 * the podcast host (who recommends) or the interviewer; the host / passer-by carries the facts. */
export function speakerFor(angle, scene) {
  if (!isSpoken(angle)) return undefined;
  const ok = SPEAKERS[angle];
  const asker = ASKER[angle];
  if (CLOSER[angle] && scene.fn === 'cta') return CLOSER[angle];
  const sp = angle === 'podcast' && LEGACY[scene.speaker] ? LEGACY[scene.speaker] : scene.speaker;
  if (ok.includes(sp)) return sp;
  if (asker) return scene.fn === 'hook' ? asker : ok[0];
  return ok[0];
}
