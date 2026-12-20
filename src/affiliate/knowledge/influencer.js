// Post Aff "Mode influencer": one post = a carousel of 1–5 pictures of the user's own avatar with the product, like a
// creator's photo post. The carousel tells one story (TikTok Shop's own carousel guide: hook in the first photo, the
// product shown clearly with a real person using it, then a close that helps the sale):
//   1 hook    the full look / the product clearly visible, the scene that stops the scroll
//   2 hero    closer to the product, being worn or used
//   3 detail  close-up of material, texture or the part that matters
//   4 use     another place, the product in an everyday moment
//   5 close   a relaxed shot that suits the caption's call to buy
// Fewer pictures keep the most useful roles first. The backgrounds change from photo to photo but stay one day of the
// same person (room → street → cafe), never random places. Every picture is made in Google Flow with two references:
// the avatar and the product photo from the shop.

import { absentLine } from './partlock.js';
export const ROLES = ['hook', 'hero', 'detail', 'use', 'close'];
export const ROLE_TEXT = { hook: 'hook', hero: 'produk dipakai', detail: 'detail', use: 'dipakai sehari-hari', close: 'penutup' };
const ORDER = { 1: ['hook'], 2: ['hook', 'detail'], 3: ['hook', 'detail', 'use'], 4: ['hook', 'hero', 'detail', 'use'], 5: ROLES };
export const rolesFor = (n) => ORDER[Math.max(1, Math.min(5, Math.round(Number(n)) || 3))];

// what kind of product it is decides how the person shows it
const KINDS = [
  ['fashion', /\b(baju|kaos|kemeja|blouse|blus|gamis|dress|rok|celana|jaket|hoodie|sweater|cardigan|piyama|pajamas?|hijab|kerudung|jilbab|pashmina|bergo|tunik|outer|kulot|legging|setelan|abaya|mukena|kebaya|t-?shirt|shirt|jacket|pants|skirt|tudung|kurung|jubah|overall|jumpsuit|tracksuit|crop ?top|tank ?top)\b/i],
  ['wear', /\b(sepatu|sandal|sneakers?|heels|flat ?shoes|slip ?on|tas|ransel|dompet|backpack|bag|wallet|slipper|kasut|beg|selempang|tote|topi|cap)\b/i],
  ['beauty', /\b(serum|toner|sunscreen|sunblock|skincare|moisturi[sz]er|pelembab|facial ?wash|sabun muka|cleanser|lipstik|lipstick|lip ?(tint|cream|matte|balm)|cushion|bedak|foundation|maskara|mascara|eyeliner|blush|parfum|perfume|body ?lotion|lotion|masker|sheet ?mask|shampo|shampoo|conditioner|hair ?(oil|serum|mask)|deodoran)\b/i],
  ['accessory', /\b(jam tangan|kalung|gelang|anting|cincin|kacamata|watch|necklace|bracelet|earrings?|bros|jepit rambut|scrunchie)\b/i],
  ['gadget', /\b(hp|handphone|smartphone|earphone|earbuds?|tws|headset|headphone|power ?bank|charger|kabel|casing|case hp|softcase|speaker|smart ?watch|mouse|keyboard|laptop|tablet|kamera|camera|tripod|ring ?light|holder|stand hp|mic|microphone)\b/i],
  ['home', /\b(panci|wajan|teflon|pisau|blender|rice ?cooker|magic ?com|dispenser|rak|organizer|lampu|sprei|seprai|bantal|guling|karpet|gorden|botol|tumbler|toples|sapu|pel|lemari|meja|kursi|kotak|keranjang|gantungan|hanger|vacuum|setrika|kipas|humidifier|diffuser|gelas|piring|mangkok)\b/i],
  ['food', /\b(kopi|coffee|teh|tea|snack|keripik|kerupuk|makanan|minuman|cokelat|coklat|biskuit|mie|mi instan|sambal|madu|granola|oat|sereal|cemilan|camilan|jajanan|kurma|frozen)\b/i]
];
export function kindOf(product) {
  const t = String((product && ((product.facts && product.facts.name) || product.name)) || '');
  for (const [k, re] of KINDS) if (re.test(t)) return k;
  return 'general';
}

// the scene of each role, per kind (English: Flow reads it). "THE PERSON" = the avatar, "THE PRODUCT" = the shop photo.
// Real influencer carousels are a "photo dump": different kinds of shots from one day (a POV of their own hands, a
// photo a friend took, a front-camera selfie in the car, a flash photo at night, the product on their lap…), not five
// posed portraits and not five mirror selfies. Every role has several shot types; one is picked per carousel, with at
// most one selfie (mirror or front camera) in the whole carousel.
const SHOTS = {
  povHands: 'first-person POV photo looking down at THE PRODUCT in their own hands, their lap or legs and the floor or seat below, no face',
  friendFit: 'full-body photo a friend took of THE PERSON on an ordinary street, sidewalk or in front of a shop, a few steps away, people and motorbikes in the background',
  frontSelfie: 'front-camera selfie at arm length, phone not visible, slightly high angle, only head, shoulders and THE PRODUCT in frame',
  carSelfie: 'front-camera selfie in the passenger seat of a car, seatbelt on, daylight through the window',
  mirror: 'quick mirror selfie in an ordinary bedroom or a lift, the phone covering part of the face, slightly tilted framing',
  flash: 'photo with the phone flash at night at a street food stall or cafe terrace, slightly harsh flash light, dark background',
  backWalk: 'photo from behind or the side while THE PERSON walks away, face mostly turned away',
  unbox: 'THE PRODUCT just taken out of the grey shipping bag on their lap or on the floor, torn bag and the receipt next to it, their hands in frame, no face',
  dump: 'THE PRODUCT on a table among everyday things (iced coffee, keys, phone, receipt), their hand reaching for it, no face',
  stairs: 'THE PERSON sitting on outdoor steps or a low wall, a drink next to them, candid',
  wallSun: 'THE PERSON standing by a plain painted wall outside in strong afternoon sun, hard shadows, candid',
  bedGrwm: 'THE PERSON getting ready in the bedroom, half dressed for going out, bag and clothes on the bed, caught mid-moment'
};
const SCENES = {
  fashion: {
    hook: [SHOTS.friendFit + ', wearing THE PRODUCT', SHOTS.mirror + ', THE PERSON wearing THE PRODUCT', SHOTS.wallSun + ', wearing THE PRODUCT', SHOTS.carSelfie + ', wearing THE PRODUCT'],
    hero: [SHOTS.backWalk + ', wearing THE PRODUCT', SHOTS.stairs + ', wearing THE PRODUCT', SHOTS.flash + ', wearing THE PRODUCT', SHOTS.friendFit + ', wearing THE PRODUCT'],
    detail: ['close phone shot of the fabric of THE PRODUCT while THE PERSON adjusts a sleeve or the hem, only hands and part of the garment in frame, real wrinkles', 'first-person POV looking down at THE PRODUCT worn on their own body, their legs and shoes and the floor below, no face', SHOTS.unbox],
    use: ['at a small warung or cafe with an iced tea on the table, people and plastic chairs in the background, wearing THE PRODUCT', SHOTS.carSelfie + ', wearing THE PRODUCT', 'on a motorbike seat or waiting by the road for an online ride, wearing THE PRODUCT', SHOTS.flash + ', wearing THE PRODUCT'],
    close: ['back home in the late afternoon, in the bedroom or living room, wearing THE PRODUCT', SHOTS.frontSelfie + ', wearing THE PRODUCT', SHOTS.bedGrwm + ', THE PRODUCT on', SHOTS.stairs + ', wearing THE PRODUCT']
  },
  wear: {
    hook: [SHOTS.povHands.replace('in their own hands', 'worn on their own feet or carried'), SHOTS.friendFit + ', THE PRODUCT clearly worn or carried', SHOTS.mirror + ', THE PRODUCT worn or carried'],
    hero: [SHOTS.backWalk + ', THE PRODUCT clearly visible', 'photo from a friend on a pavement or in a mall corridor, THE PRODUCT clearly worn or carried', SHOTS.stairs + ', THE PRODUCT visible'],
    detail: ['phone close-up looking down at THE PRODUCT (feet, strap, zipper or inside of the bag) in ordinary light, a bit of floor or table visible', SHOTS.unbox],
    use: ['somewhere ordinary (bus stop, campus bench, queue at a minimarket) with THE PRODUCT', SHOTS.flash + ', THE PRODUCT visible', SHOTS.carSelfie + ', THE PRODUCT visible'],
    close: ['THE PRODUCT put down at home after the day (by the door, on a chair), THE PERSON partly in frame', SHOTS.dump]
  },
  beauty: {
    hook: [SHOTS.frontSelfie + ', THE PRODUCT held next to the face, no makeup look', 'bathroom mirror selfie in a normal small bathroom (tiles, toothbrush cup, towel on a hook), THE PRODUCT in hand, no makeup look', SHOTS.unbox, SHOTS.carSelfie + ', THE PRODUCT in hand'],
    hero: ['THE PERSON putting on THE PRODUCT in front of a small mirror, concentrating, hair tied up, caught in the middle of applying it', 'THE PERSON applying THE PRODUCT in the car using the sun visor mirror', SHOTS.bedGrwm + ', applying THE PRODUCT'],
    detail: ['phone close-up of a little of THE PRODUCT on the back of the hand next to the open bottle or tube, on a cluttered vanity or sink', SHOTS.povHands],
    use: ['morning routine at a dresser with other everyday bottles, THE PRODUCT among them in use', SHOTS.dump, 'THE PRODUCT taken out of a bag at the office desk, THE PERSON partly in frame'],
    close: [SHOTS.frontSelfie + ', fresh face with real skin texture, THE PRODUCT held loosely', SHOTS.flash + ', THE PRODUCT in hand', SHOTS.stairs + ', THE PRODUCT in hand']
  },
  accessory: {
    hook: [SHOTS.povHands.replace('in their own hands', 'worn on their own wrist, hand or neck'), SHOTS.frontSelfie + ', THE PRODUCT visible where it is worn', SHOTS.mirror + ', THE PRODUCT visible where it is worn'],
    hero: ['candid photo from a friend at a cafe or on the street, THE PRODUCT visible on THE PERSON', SHOTS.flash + ', THE PRODUCT visible', SHOTS.wallSun + ', THE PRODUCT visible'],
    detail: ['phone close-up of THE PRODUCT on the wrist, neck, ear or hand while typing, holding a drink or on a steering wheel', SHOTS.unbox],
    use: ['ordinary moment at a desk or table (laptop, notebook, a glass of water), THE PRODUCT worn, not posed', SHOTS.carSelfie + ', THE PRODUCT visible'],
    close: ['outdoors in the late afternoon, THE PRODUCT visible', SHOTS.backWalk + ', THE PRODUCT visible']
  },
  gadget: {
    hook: [SHOTS.povHands, SHOTS.unbox, 'THE PERSON using THE PRODUCT on a sofa or bed at home, cables and a charger lying around, shot from a slightly high angle'],
    hero: ['over-the-shoulder phone photo of THE PERSON using THE PRODUCT, their screen or hands in focus', 'THE PERSON using THE PRODUCT on the commute or in a car, candid'],
    detail: ['phone close-up of THE PRODUCT in hand (buttons, ports, case) with fingerprints and a normal desk behind', SHOTS.povHands],
    use: ['THE PRODUCT used in a real situation: on the commute, at a work desk, in a car, candid', SHOTS.flash + ', THE PRODUCT in use'],
    close: [SHOTS.dump, 'THE PRODUCT left on a table next to a coffee cup and keys, THE PERSON partly in frame']
  },
  home: {
    hook: [SHOTS.unbox, 'THE PERSON in the room where THE PRODUCT belongs (a real Indonesian home: ceramic floor, standing fan, curtains), THE PRODUCT in use', SHOTS.povHands],
    hero: ['THE PERSON busy cooking, tidying or cleaning with THE PRODUCT, caught mid-task, not looking at the camera', 'over-the-shoulder photo of THE PERSON using THE PRODUCT at home'],
    detail: ['phone close-up of THE PRODUCT in hands during use, real kitchen or room surfaces with small stains or crumbs', SHOTS.povHands],
    use: ['the room after using THE PRODUCT, tidy but lived in, THE PERSON in the corner of the frame doing something else', 'THE PRODUCT in use while a kid or a cat walks through the frame'],
    close: ['evening at home, THE PERSON resting on the sofa or floor mat, THE PRODUCT in the frame', SHOTS.dump]
  },
  food: {
    hook: [SHOTS.povHands + ', THE PRODUCT pack opened', 'THE PERSON holding THE PRODUCT pack at a kitchen counter or on a motorbike seat, quick phone photo', SHOTS.unbox],
    hero: ['opening or pouring THE PRODUCT, hands in focus, ordinary table', SHOTS.flash + ', eating or drinking THE PRODUCT'],
    detail: ['phone close-up of the food or drink itself from THE PRODUCT, on a normal plate or glass, a bit of mess', SHOTS.povHands],
    use: ['THE PERSON eating or drinking THE PRODUCT while chatting or watching something, candid', SHOTS.carSelfie + ', THE PRODUCT in hand'],
    close: ['the half finished pack of THE PRODUCT on a table, THE PERSON relaxed behind it', SHOTS.dump]
  },
  general: {
    hook: [SHOTS.povHands, SHOTS.unbox, SHOTS.frontSelfie + ', THE PRODUCT in hand'],
    hero: ['THE PERSON using THE PRODUCT at home, caught mid-moment, not posing', SHOTS.friendFit + ', THE PRODUCT in hand'],
    detail: ['phone close-up of THE PRODUCT in hand, normal surface behind', SHOTS.povHands],
    use: ['ordinary moment somewhere else with THE PRODUCT, candid', SHOTS.flash + ', THE PRODUCT visible', SHOTS.carSelfie + ', THE PRODUCT in hand'],
    close: [SHOTS.dump, 'THE PRODUCT left in its place at home, THE PERSON partly in frame']
  }
};
const isSelfie = (t) => /selfie/i.test(t);
// each gesture with where it fits: o = outside (street, parking, mall), s = seated at a table, h = at home, a = anywhere
export const GESTURES = [
  ['tucking hair or the edge of the hijab behind the ear, looking down', 'a'],
  ['laughing at something off camera, eyes half closed', 'a'],
  ['looking at the phone screen, thumb scrolling', 'a'],
  ['mid-step while walking, one foot lifted, arms moving naturally', 'o'],
  ['sitting cross-legged on the floor mat, leaning back on one hand', 'h'],
  ['leaning a shoulder against a wall or a pillar, weight on one leg', 'o'],
  ['holding a drink with both hands near the chest, about to sip', 's'],
  ['adjusting a sleeve or the collar, head tilted', 'a'],
  ['glancing back over the shoulder', 'o'],
  ['one hand in a pocket or resting on the hip, relaxed, not posing', 'o'],
  ['resting the chin on one hand at the table, thinking', 's'],
  ['crouching down to fix a shoe', 'o'],
  ['stretching the arms up after sitting for a long time', 'h'],
  ['covering the mouth while laughing', 'a'],
  ['talking to someone out of frame, mid-sentence', 'a'],
  ['sitting sideways on the chair with one leg folded up', 's'],
  ['carrying a shopping bag or a helmet in one hand', 'o'],
  ['lying on the bed on the stomach, chin propped on the hands', 'h'],
  ['stirring a drink with a straw, looking away', 's'],
  ['folding laundry or putting things away', 'h']
];
const placeOf = (scene) => /\b(street|parking|pavement|corridor|mall|outdoors|bus stop|campus|minimarket|motorbike)\b/i.test(scene) ? 'o'
  : /\b(warung|cafe|table|desk|dresser|car|stall|terrace|steps|seat)\b/i.test(scene) ? 's' : /home|bedroom|living room|kitchen|sofa|bed\b|room/i.test(scene) ? 'h' : 'a';
// mirror selfies: the phone is the camera, so only the body changes
const SELFIE = [
  'body turned three-quarters, looking at the phone screen instead of the mirror',
  'free hand fixing the hair or the hijab',
  'one knee slightly bent, free hand holding a bag strap',
  'sitting on the edge of the bed for the mirror shot',
  'checking the outfit from the side, looking down at it',
  'free hand tugging the hem or the sleeve',
  'leaning a little toward the mirror, half the face behind the phone',
  'standing loosely with the weight on one leg, a small natural smile'
];
// front-camera selfies: what the face and the free hand do
const FRONT = [
  'half smile, eyes on the screen not the lens, head tilted a little',
  'mid-laugh, eyes squinting',
  'pulling a funny face, one eyebrow up',
  'free hand fixing the hair or the edge of the hijab',
  'looking out of frame as if someone called them',
  'chin slightly down, relaxed tired-after-work face',
  'cheek resting on the free hand',
  'sipping from a straw while taking the photo'
];
const HANDS = [
  'fingers rubbing the material between thumb and index finger',
  'turning it over to look at the back',
  'holding it loosely in a relaxed hand, wrist bent naturally',
  'one hand holding it, the other hand pointing at a small detail',
  'pulling it slightly to show how it stretches or moves',
  'resting it on the knee or lap'
];
export const CAMERAS = [
  'shot from slightly above, as if the phone is held at arm length',
  'shot from a low angle by a friend sitting down',
  'shot from the side, the person in profile',
  'shot through a doorway, a bit of the door frame in the foreground',
  'over-the-shoulder angle',
  'framed a little off-centre with empty space on one side',
  'shot from across a table, a glass or bag slightly out of focus in front',
  'shot from a few steps away, the whole room or street visible around the person'
];
const TASK = /\b(using|putting on|applying|cooking|tidying|cleaning|eating|drinking|opening|pouring|holding THE PRODUCT pack|busy)\b/i;
/** A random generator from a number (the same seed gives the same picks). */
function rng(seed) { let x = (Number(seed) >>> 0) || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
/** n different picks from list, in a seeded order. */
export function picks(list, n, seed) {
  const r = rng(seed), a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return Array.from({ length: n }, (_, i) => a[i % a.length]);
}
/**
 * The gesture and camera of every slide of one carousel: none repeats inside it, and each gesture fits the place of
 * its scene. slides = [{ scene }] (or a number: no place known).
 */
export function slideVariety(slides, seed) {
  const list = typeof slides === 'number' ? Array.from({ length: slides }, () => ({ scene: '' })) : slides;
  const n = list.length, order = picks(GESTURES, GESTURES.length, seed), used = new Set();
  const h = picks(HANDS, n, seed + 7), c = picks(CAMERAS, n, seed + 13), m = picks(SELFIE, n, seed + 19), fr = picks(FRONT, n, seed + 23);
  return list.map((sl, i) => {
    const pl = placeOf(sl.scene || '');
    const g = order.find(([t, p]) => !used.has(t) && (p === 'a' || pl === 'a' || p === pl)) || order.find(([t]) => !used.has(t)) || order[0];
    used.add(g[0]);
    return { gesture: g[0], hand: h[i], camera: c[i], selfie: m[i], front: fr[i] };
  });
}

/** How the picture must look, shared by every Post Aff picture: a real snapshot, never an advert. */
export const REAL_LOOK = [
  'Look: a casual snapshot taken with an ordinary Android phone, the kind people post without editing. Slightly imperfect framing (a bit off-centre or tilted), natural mixed light from a window or ceiling lamp, a little noise and normal phone sharpness.',
  'Real life: ordinary people, a lived-in place with small clutter, nothing staged, nobody posing for an advert, nobody holding the product up to the camera or pointing at it.',
  'Realistic skin with pores, small blemishes and natural colour, normal hair, ordinary everyday clothes. Real proportions and hands.',
  'Avoid: studio lighting, glossy commercial look, perfect symmetry, product-catalogue composition, rim light, heavy background blur, HDR, oversaturated colours, plastic or airbrushed skin, model poses, big advertising smiles, showroom-clean rooms, floating products, cinematic colour grading.'
].join('\n');

/** The slides of one carousel: [{ role, scene }] for n pictures. */
/**
 * The slides of one carousel: a shot type per role, picked by seed (no seed: the first of each list), never two
 * selfies and never the same shot twice in one carousel.
 */
export function slidePlan(product, n, seed) {
  const sc = SCENES[kindOf(product)] || SCENES.general;
  let selfie = false; const used = new Set();
  return rolesFor(n).map((role, i) => {
    const list = [].concat(sc[role]);
    const order = seed == null ? list : picks(list, list.length, Number(seed) + i * 101);
    const pick = order.find((t) => !used.has(t) && !(selfie && isSelfie(t))) || order.find((t) => !(selfie && isSelfie(t))) || order[0];
    used.add(pick); if (isSelfie(pick)) selfie = true;
    return { role, scene: pick };
  });
}

/** Flow prompt of one carousel picture (refs: avatar.jpg, produk.jpg). */
export function slidePrompt(product, slide, k, n, aspect, vary) {
  const name = String((product.facts && product.facts.name) || product.name || 'the product').slice(0, 140);
  const kind = kindOf(product);
  return [
    'A real photo from the camera roll of an ordinary person (a small everyday influencer), one slide of their "photo dump" carousel: a mix of different shots from one day, not every photo shows the face, not a photo shoot. Two reference photos:',
    '- avatar.jpg is THE PERSON: keep the same face, face shape, skin tone, hair or hijab style and body. Do not change who they are, do not make them look like someone else.',
    '- produk.jpg is THE PRODUCT: exactly this product, same shape, colours, pattern, logo and packaging, and the same parts and closure (zipper or not, buttons or snaps, pockets, hood, sleeves, straps) as produk.jpg shows. Do not redesign it and never add a part produk.jpg does not show.',
    'Product: ' + name + '.',
    absentLine({ name, facts: [{ k: 'Deskripsi', v: String((product.facts && product.facts.text) || '').slice(0, 1500) }] }, product.notes),
    'Photo ' + k + ' of ' + n + ' (' + slide.role + '): ' + slide.scene + '.',
    ...(!vary ? [] : /mirror/i.test(slide.scene) ? ['Body: ' + vary.selfie + '. Not a stiff front-facing pose.']
      : /selfie/i.test(slide.scene) ? ['Face: ' + vary.front + '. Not a posed model smile.']
      : /close-up|close phone shot|close shot|POV|no face/i.test(slide.scene) ? ['Hands: ' + vary.hand + '.', 'Not a selfie, not a mirror photo.']
      // the scene is already an activity (applying, cooking, eating, using it): only the camera changes
      : TASK.test(slide.scene) ? ['Camera: ' + vary.camera + '.']
      : ['Body: THE PERSON is ' + vary.gesture + '. A different pose from the other photos of this post.', 'Camera: ' + vary.camera + '.']),
    kind === 'fashion' ? 'THE PERSON wears THE PRODUCT itself, the exact garment from produk.jpg (same colour, pattern, cut and closure), worn the way people really wear it (natural creases, not ironed flat). Modest, everyday styling.'
      : 'THE PERSON wears simple everyday clothes that fit the place; nothing in the outfit competes with THE PRODUCT.',
    'The background is a different place from the other photos of this post, but the same day of the same person.',
    ...(isSelfie(slide.scene) ? [] : ['This is NOT a selfie and NOT a mirror photo: someone else took it, or it is the person\'s own point of view.']),
    REAL_LOOK,
    'THE PRODUCT is in focus and recognisable, but it is part of the moment, not presented to the camera.',
    'No text, no captions, no price tags, no watermark, no logo that is not on the real product, no extra hands or fingers.',
    'Aspect ratio ' + (aspect || '3:4') + '.'
  ].filter(Boolean).join('\n');
}

// ---------- text on the picture ----------
// the fonts that ship with the extension (assets/fonts, OFL licence): key → [label, family, weight, file, case]
export const TEXT_FONTS = {
  rubik: ['Rubik', 'AffTxtRubik', 700, 'rubik-latin-700-normal.woff2'],
  bricolage: ['Bricolage', 'AffTxtBricolage', 800, 'bricolage-grotesque-latin-800-normal.woff2'],
  fredoka: ['Fredoka', 'AffTxtFredoka', 700, 'fredoka-latin-700-normal.woff2'],
  nunito: ['Nunito', 'AffTxtNunito', 900, 'nunito-latin-900-normal.woff2'],
  oswald: ['Oswald', 'AffTxtOswald', 700, 'oswald-latin-700-normal.woff2', 'upper'],
  sniglet: ['Sniglet', 'AffTxtSniglet', 800, 'sniglet-latin-800-normal.woff2'],
  lexend: ['Lexend', 'AffTxtLexend', 700, 'lexend-latin-700-normal.woff2'],
  inter: ['Inter', 'AffTxtInter', 700, 'inter-latin-700-normal.woff2']
};
// how the text sits on the picture
export const TEXT_STYLES = { box: 'Kotak putih', boxdark: 'Kotak gelap', shadow: 'Bayangan', outline: 'Garis tepi' };
export const TEXT_POS = { top: 'Atas', middle: 'Tengah', bottom: 'Bawah' };
export const TEXT_DEFAULT = { font: 'rubik', style: 'box', pos: 'top' };
const loaded = new Map();
async function textFont(key) {
  const f = TEXT_FONTS[key] || TEXT_FONTS.rubik;
  if (!loaded.has(f[1])) {
    loaded.set(f[1], (async () => {
      try {
        const url = '/fonts/affiliate/' + f[3];
        const face = new FontFace(f[1], 'url(' + url + ')', { weight: String(f[2]) });
        (typeof document !== 'undefined' ? document.fonts : self.fonts).add(await face.load());
        return true;
      } catch (e) { return false; }
    })());
  }
  const ok = await loaded.get(f[1]);
  return { family: ok ? '"' + f[1] + '", "Segoe UI", Arial, sans-serif' : '"Segoe UI", Arial, sans-serif', weight: f[2], upper: f[4] === 'upper' };
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/**
 * Writes a short line on the picture → a new JPEG Blob. look = { font, style, pos } (TEXT_FONTS / TEXT_STYLES /
 * TEXT_POS keys). "box" is the TikTok text look: each line on its own rounded white box, dark text.
 */
export async function drawSlideText(blob, text, look) {
  const o = Object.assign({}, TEXT_DEFAULT, look || {});
  // Flow pictures are about 900–1000 px wide; TikTok and Facebook show them bigger, so the text written at that size
  // looked soft and the JPEG saved again smeared its edges. The picture is enlarged (high-quality resampling) to a
  // long side of TEXT_SIDE first, the text is drawn at that size, and it is saved at a high JPEG quality.
  const probe = await createImageBitmap(blob);
  const k = Math.max(1, TEXT_SIDE / Math.max(probe.width, probe.height));
  const W = Math.round(probe.width * k), H = Math.round(probe.height * k);
  let bmp = probe;
  if (k > 1) {
    try { bmp = await createImageBitmap(blob, { resizeWidth: W, resizeHeight: H, resizeQuality: 'high' }); if (probe.close) probe.close(); } catch (e) { bmp = probe; }
  }
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
  const g = cv.getContext('2d');
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, W, H);
  // an enlarged picture looks soft: its edges are sharpened back (unsharp mask) before the text goes on
  if (k > 1.15) sharpen(g, W, H, Math.min(0.9, 0.35 + (k - 1) * 0.5), Math.max(1, Math.round(k * 1.2)));
  if (bmp.close) bmp.close();
  const f = await textFont(o.font);
  let line = String(text || '').replace(/\s+/g, ' ').trim();
  if (f.upper) line = line.toUpperCase();
  if (line) {
    const boxed = o.style === 'box' || o.style === 'boxdark';
    let size = Math.round(W * (boxed ? 0.064 : 0.07));
    const maxW = W * (boxed ? 0.78 : 0.84);
    let lines = [];
    for (let tries = 0; tries < 6; tries++) {
      g.font = f.weight + ' ' + size + 'px ' + f.family;
      lines = wrap(g, line, maxW);
      if (lines.length <= 3) break;
      size = Math.round(size * 0.88);
    }
    g.font = f.weight + ' ' + size + 'px ' + f.family;
    const lh = Math.round(size * (boxed ? 1.42 : 1.2)), block = lines.length * lh;
    // bottom stays above the dots / the app buttons of a TikTok or Reels screen
    const top = o.pos === 'middle' ? Math.round(H / 2 - block / 2) : o.pos === 'bottom' ? Math.round(H * 0.74 - block) : Math.round(H * 0.12);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
    lines.forEach((l, i) => {
      const cy = top + i * lh + lh / 2;
      if (boxed) {
        const w = g.measureText(l).width, px = size * 0.42, bh = lh * 0.92;
        g.fillStyle = o.style === 'box' ? 'rgba(255,255,255,0.96)' : 'rgba(0,0,0,0.72)';
        roundRect(g, W / 2 - w / 2 - px, cy - bh / 2, w + px * 2, bh, size * 0.28); g.fill();
        g.fillStyle = o.style === 'box' ? '#161616' : '#ffffff'; g.fillText(l, W / 2, cy + size * 0.04);
      } else if (o.style === 'shadow') {
        g.save(); g.shadowColor = 'rgba(0,0,0,0.75)'; g.shadowBlur = size * 0.35; g.shadowOffsetY = size * 0.06;
        g.fillStyle = '#ffffff'; g.fillText(l, W / 2, cy); g.restore();
        g.fillStyle = '#ffffff'; g.fillText(l, W / 2, cy);
      } else {
        g.lineWidth = Math.max(3, size * 0.14); g.strokeStyle = 'rgba(0,0,0,0.9)'; g.strokeText(l, W / 2, cy);
        g.fillStyle = '#ffffff'; g.fillText(l, W / 2, cy);
      }
    });
  }
  return cv.convertToBlob ? cv.convertToBlob({ type: 'image/jpeg', quality: TEXT_JPEG }) : new Promise((res) => cv.toBlob(res, 'image/jpeg', TEXT_JPEG));
}
/** Long side (px) of a picture with text on it, and its JPEG quality. */
// 2048 = the long side Facebook keeps a photo at: a bigger one is shrunk again by Facebook, a smaller one is shown
// enlarged (both soften the text)
export const TEXT_SIDE = 2048, TEXT_JPEG = 0.96;
/** Unsharp mask on the whole canvas: picture + amount × (picture − its slight blur). Text is drawn after it. */
export function sharpen(g, W, H, amount, radius) {
  try {
    const src = g.getImageData(0, 0, W, H);
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const b = cv.getContext('2d');
    b.filter = 'blur(' + Math.max(1, Math.round(radius || 1)) + 'px)';
    b.drawImage(g.canvas, 0, 0);
    const bl = b.getImageData(0, 0, W, H).data, d = src.data;
    for (let i = 0; i < d.length; i += 4) {
      for (let c = 0; c < 3; c++) { const v = d[i + c] + amount * (d[i + c] - bl[i + c]); d[i + c] = v < 0 ? 0 : v > 255 ? 255 : v; }
    }
    g.putImageData(src, 0, 0);
    return true;
  } catch (e) { return false; }
}
function wrap(g, text, maxW) {
  const out = []; let cur = '';
  for (const w of text.split(' ')) {
    const t = cur ? cur + ' ' + w : w;
    if (g.measureText(t).width <= maxW || !cur) cur = t; else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out;
}

// ---------- slide video frames ----------
/**
 * One 1080×1920 frame per picture for the slide video: the picture fitted whole on a blurred copy of itself, and the
 * white dots of a photo post near the bottom (the current one solid, the others faint). → JPEG Blobs
 */
export async function slideFrames(blobs) {
  const W = 1080, H = 1920, n = blobs.length, out = [];
  for (let k = 0; k < n; k++) {
    const bmp = await createImageBitmap(blobs[k]);
    const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : Object.assign(document.createElement('canvas'), { width: W, height: H });
    const g = cv.getContext('2d');
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    // blurred cover behind
    const cover = Math.max(W / bmp.width, H / bmp.height);
    g.filter = 'blur(40px) brightness(0.6)';
    g.drawImage(bmp, (W - bmp.width * cover) / 2, (H - bmp.height * cover) / 2, bmp.width * cover, bmp.height * cover);
    g.filter = 'none';
    // the picture whole
    const fit = Math.min(W / bmp.width, H / bmp.height);
    const w = bmp.width * fit, h = bmp.height * fit;
    g.drawImage(bmp, (W - w) / 2, (H - h) / 2, w, h);
    if (bmp.close) bmp.close();
    // the dots
    if (n > 1) {
      const r = 9, gap = 34, y = Math.round(H * 0.835), x0 = W / 2 - (gap * (n - 1)) / 2;
      for (let i = 0; i < n; i++) {
        g.beginPath(); g.arc(x0 + i * gap, y, r, 0, Math.PI * 2);
        g.fillStyle = i === k ? 'rgba(255,255,255,1)' : 'rgba(255,255,255,0.45)';
        g.shadowColor = 'rgba(0,0,0,0.45)'; g.shadowBlur = 6; g.fill(); g.shadowBlur = 0;
      }
    }
    out.push(cv.convertToBlob ? await cv.convertToBlob({ type: 'image/jpeg', quality: 0.95 }) : await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.95)));
  }
  return out;
}

// ---------- the line in front of the affiliate link ----------
// everyday words, never "Beli sekarang juga!": "cek diskonnya di sini" only when the shop shows a discount
const LINK_LINES = {
  Indonesia: { sale: ['kayanya hari ini masih ada diskon juga, cek disini ya', 'mumpung masih diskon, cek disini ya'], plain: ['yang penasaran cek disini ya', 'aku belinya disini', 'cek disini ya'] },
  Malaysia: { sale: ['rasanya hari ni masih ada diskaun, cek kat sini tau', 'tengah ada diskaun lagi, cek kat sini'], plain: ['yang nak tahu cek kat sini', 'aku beli kat sini', 'cek kat sini tau'] },
  English: { sale: ["pretty sure it's still on sale today, check it here", "it's on sale right now, check it here"], plain: ["if you're curious it's here", 'i got mine here', 'check it here'] }
};
export function linkLine(language, sale, seed) {
  const L = LINK_LINES[language] || LINK_LINES.Indonesia;
  const list = sale ? L.sale : L.plain;
  let h = 0; for (const ch of String(seed || '')) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return list[Math.abs(h) % list.length];
}
// every link line ever used (also the old "Beli di sini:") so an edited caption can drop it when the link is off
export const LINK_LINE_RE = /^\s*(beli di sini|beli kat sini|get it here|cek (diskonnya|diskaun dia|harganya|harga dia|di ?sini|kat sini)|mumpung (lagi|masih) diskon|tengah ada diskaun|aku beli(nya)? (di ?|kat )sini|check (the (discount|price) |it )here|i got mine here|here it is|it's on sale right now|kayanya hari ini masih|rasanya hari ni masih|yang penasaran cek|yang nak tahu cek|pretty sure it's still on sale|if you're curious it's here)/i;
