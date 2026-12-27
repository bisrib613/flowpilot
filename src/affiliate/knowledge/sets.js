// The room of one video. A product context names one plain place ("kitchen table at home, morning daylight") and the
// looks of stage.js had fixed sets ("white wall, light wood floor, a small plant"): every video of every product came
// out in the same stock AI room. Here every kind of place has several real Indonesian homes, each described down to
// the walls, the floor, the furniture and the things lying around, plus a light of the day. A video picks one by its
// product and its number among that product's videos, so the videos of one product walk through different rooms and
// light, and every scene of one video stays in the same room.

/** Real home rooms per kind of place. No brand, no readable label; only commas inside a room (onePlace splits on "or", ";", "/"). */
export const ROOMS = {
  kitchen: [
    'a narrow kitchen with white square wall tiles up to shoulder height, a grey granite counter, a two-burner gas stove, a dish rack beside the sink, a small window with an iron grille',
    'a kitchen with mint green painted walls, a light blue tiled counter, wooden upper cabinets with brass handles, a few jars of spices, a hanging rack of ladles',
    'a kitchen with cream walls, a terrazzo counter, open steel shelves with plates and plastic containers, a rice cooker in the corner, a patterned floor tile',
    'a semi-open kitchen at the back of the house, a long concrete counter finished in small grey mosaic tiles, a fluorescent tube light, a plastic water jug, a jalousie window',
    'a compact apartment kitchen with a black counter, white cabinets, a stainless sink with a tall faucet, a cutting board leaning on the backsplash, a small hanging plant',
    'a warm kitchen with brick-red floor tiles, a white counter with a wooden edge, a shelf of glass jars, a wall calendar without readable text, a woven basket of onions'
  ],
  dining: [
    'a dining corner with a round teak table, four rattan chairs, a cream wall with a plain wall clock, a tudung saji food cover on the table',
    'a small dining table with a checkered plastic tablecloth, plastic stools, a pale yellow wall, a fan on a stand in the corner',
    'a long wooden dining table by a glass sliding door to a small garden, a light grey wall, a fruit bowl and a water jug',
    'a dining area with a glass-top table on dark wood legs, a sage green wall, a low cabinet with plates behind glass doors'
  ],
  bathroom: [
    'a bathroom with small light blue wall tiles, a grey non-slip floor, a plastic bucket and dipper, a shelf with plain bottles, a frosted window',
    'a modern bathroom with large white marble-look tiles, a glass shower panel, a wooden bath mat, a round mirror',
    'a bathroom with green patterned tiles from the 90s, a white sink with a chrome tap, a towel on a hook, a small ventilation window',
    'a bathroom with dark grey wall tiles, a terrazzo floor, a floating wooden shelf with folded towels, warm light above the mirror'
  ],
  dressing: [
    'a dressing table of white wood with a large oval mirror, a small tray of plain jars, a pastel pink wall, a fairy light string on the mirror',
    'a dressing corner with a rattan-framed mirror, a light oak table, a ceramic cup of brushes, a beige curtain beside it',
    'a simple dressing shelf under a square mirror on a mint wall, a plastic drawer organiser, a hair tie and a comb',
    'a vintage dark wood dressing table with a tri-fold mirror, a crocheted doily, a lace curtain, warm room light'
  ],
  bedroom: [
    'a bedroom with a pale grey wall, a bed with a floral cotton sheet, a stacked plastic drawer cabinet, a standing fan, a batik curtain',
    'a small kos room with a single bed, a light green wall, a folding desk, clothes on a rail, a rolled-up prayer mat on a shelf',
    'a bedroom with a navy accent wall behind the bed, white sheets, a wooden bedside table with a small lamp, a woven rug',
    'a bedroom with cream walls, a teak wardrobe with a mirror door, a striped bedsheet, a stack of folded clothes at the foot of the bed',
    'a bright bedroom with peach walls, a low bed on a wooden platform, a rattan pendant lamp, a few books on the floor beside the bed',
    'a bedroom with light wood floor vinyl, a grey bed cover, a white pegboard with hanging bags, a sheer white curtain'
  ],
  living: [
    'a living room with a dark grey fabric sofa, a woven rug, a teak coffee table, a cream wall with framed family photos (faces too small to see), a standing fan',
    'a living room with white floor tiles, a long low TV cabinet, a green sofa, batik cushions, a jalousie window',
    'a compact apartment living room with a light grey sofa, a round black side table, a tall floor lamp, a beige curtain',
    'a living room with a carved wooden sofa set, a glass-top table, light yellow walls, a display cabinet with plates',
    'a living room with a terrazzo floor, a rattan armchair, a low plant shelf by a glass door to the terrace, a jute rug'
  ],
  porch: [
    'a front terrace with patterned cement tiles, a wooden bench, potted plants along a low wall, an iron gate behind',
    'a covered carport with a grey concrete floor, a rolled garden hose on the wall, a motorbike parked at the side',
    'a small back yard with a cemented floor, a clothes line, a few potted chillies, a plastic chair',
    'a terrace with terracotta floor tiles, two rattan chairs and a small round table, hanging plants under the roof'
  ],
  desk: [
    'a work desk of light oak against a white brick wall, a desk lamp, a mug of pens, a cork board with blank notes',
    'a study desk by a window with a blue curtain, a plastic file holder, a small cactus, a laptop closed at the side',
    'a black metal desk in a small room with a sage green wall, a pegboard with tools, a warm desk lamp',
    'a folding desk in a kos room, a plastic drawer beside it, a reading lamp, a stack of notebooks with blank covers'
  ],
  laundry: [
    'a laundry corner at the back of the house, a top-loading washing machine, a plastic basket of clothes, a grey tiled wall, a clothes line above',
    'a laundry area on a semi-open balcony, a concrete sink, a drying rack, buckets in two colours',
    'a laundry nook with white tiles, a wall shelf of plain bottles, a folded ironing board, a small window'
  ],
  entry: [
    'a front door entry with a wooden door, a woven doormat, white floor tiles, a low shoe bench along the wall',
    'a narrow hallway with a cream wall, a tall wooden rack by the door, terrazzo floor, umbrellas on a hook',
    'an entry inside a small house with a sliding glass door, grey floor tiles, a plant in a clay pot, slippers on the floor'
  ],
  kids: [
    'a children room with a soft blue wall, a foam play mat with letters, a low shelf of toys in baskets, a small bed with a cartoon-free sheet',
    'a nursery corner with a white crib, a pale yellow wall, a rocking chair, a stack of folded cloth diapers',
    'a play corner in a living room with a puzzle mat, a plastic toy box, a window with a white curtain'
  ],
  car: [
    'inside a parked car with grey fabric seats, a black dashboard, daylight through the windscreen',
    'inside a parked car with beige seats, a light dashboard, a shaded parking spot outside',
    'inside a parked car with black leather seats, a dark dashboard, a bright sunny street outside'
  ]
};

/** The light of the day, picked apart from the room. */
export const LIGHTS = [
  'soft even room light, a little cool',
  'soft even room light, natural colours',
  'soft even evening room light, a little warm',
  'plain indoor light with a soft shadow to one side',
  'soft light from behind the camera, natural colours'
];

/** Where the light of a video comes from (also the light of a look that names none): never a thing to look at. */
export const ROOM_LIGHT = 'soft even light that fits this place, natural colours, its source outside the frame';
// a window, a lamp or the sun is never a must of a room: those parts of the list above are left out of the set
const LIGHT_PART = /\b(window|windscreen|lamp|tube light|fairy light|warm light|room light|sunny|daylight|glass (sliding )?door)\b/i;
const plainRoom = (room) => room.split(', ').filter((x) => !LIGHT_PART.test(x)).join(', ');

/** What the brain has to know to write the place of a video itself: the spot, what is seen from it, the light. No example rooms, no palette: they get copied. */
export const PLACE_RULE = 'THE PLACE ("setting"): a room somebody already lives in, as the phone finds it, not a set arranged for this video. Decide whose home it is and the spot where they would film this product. Write three things in one line of English, at most 60 words, separated by commas: (1) where in that home the camera is; (2) what it sees from there, behind and around the subject: first the fixed parts of the house and the furniture, each with its own material and colour, not matched to each other or to the product, then only belongings that are there because this person uses them, some cut off by the edge of the frame (there may be none); (3) the light of that room and its tone: ordinary soft indoor light, no hard shadows, no light source and no bright window in the picture; soft reflections on smooth surfaces are fine. The place is the same in every scene; the scene actions never name another room. A product that is really used outdoors keeps its own place, and a product that is itself a light keeps its own light.';
/** Added for a Mirror Selfie (script.js). */
export const MIRROR_PLACE = 'In this video "setting" says: (1) where in the home the large mirror is; (2) what is seen in that mirror, behind and around the person; (3) the light.';

/** The same look of a room for the picture and video AI, in full: the brain's one line cannot carry the surfaces. */
export const ROOM_LOOK = 'The room is a real home somebody lives in, exactly as the setting describes it: its own materials and colours, nothing added as decoration, nothing recoloured to match the product. Small details are real: grout lines, joints between surfaces and furniture, the grain or pattern of each material, the sheen of smooth surfaces with soft reflections of the room light. Soft indoor light, no hard shadows, no glaring light source or bright window in frame. Natural colours of an ordinary phone photo, the background clear; fine indoor noise is allowed. The same room in every shot of this video.';
export const MIRROR_LOOK = 'The reflection always matches the room in front of the mirror; what stands at the sides is cut off by the edge of the frame, as in any phone photo.';
const OUTSIDE = /\b(outdoors?|street|sidewalk|road|beach|park|garden|yard|field|forest|camping|terrace|porch|carport|garage|motorbike|inside a (parked )?car|car interior|halaman|teras|jalan|pantai|taman)\b/i;
const A_LIGHT = /\b(lamp|lampu|light bulb|night light|fairy lights?|flashlight|senter|lantern|projector|proyektor)\b/i;
/** A room in the dark (the brain names the light itself: "evening" or "night" with the lights on is still a room). */
const LIGHTS_OFF = /\b(lights? off|the only light|gelap)\b/i;
/** Whether the room look holds for a product context: not outdoors, not a product that is itself a light. */
export const isRoom = (c) => !(c && (OUTSIDE.test(c.setting || '') || A_LIGHT.test([c.type, c.kind].filter(Boolean).join(' ')) || LIGHTS_OFF.test(c.setting || '')));

const KIND = [
  ['car', /\b(inside a (parked )?car|car interior|dashboard|jok mobil|dalam mobil)\b/i],
  ['dressing', /\b(dressing table|vanity|meja rias)\b/i],
  ['bathroom', /\b(bathroom|kamar mandi|toilet|shower|wastafel)\b/i],
  ['laundry', /\b(laundry|washing machine|jemur|cucian)\b/i],
  ['kitchen', /\b(kitchen|dapur|stove|kompor|sink|counter)\b/i],
  ['dining', /\b(dining|meja makan|high-chair)\b/i],
  ['kids', /\b(nursery|play ?mat|kamar anak|children|kids? room)\b/i],
  ['entry', /\b(entry|entryway|hallway|front door|pintu depan)\b/i],
  ['porch', /\b(porch|teras|terrace|carport|garage|garasi|yard|halaman|motorbike)\b/i],
  ['desk', /\b(desk|meja kerja|study|office)\b/i],
  ['bedroom', /\b(bedroom|kamar|bed|kasur|kos|mirror)\b/i],
  ['living', /\b(living room|ruang tamu|sofa|lounge)\b/i]
];
/** The kind of place a setting names (the first match wins), or 'living' for "a room at home". */
export const kindOfPlace = (setting) => { const t = String(setting || ''); const k = KIND.find(([, re]) => re.test(t)); return k ? k[0] : 'living'; };

const hash = (s) => { let h = 7; for (const ch of String(s || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
/** Light a setting already fixes (a lamp at night, lights off): kept, never replaced. */
const OWN_LIGHT = /\b(night|lights? off|the only light|malam|gelap)\b/i;

/**
 * The room of one video: the kind of place of the setting, one real room of that kind and a light of the day.
 * key: the product (all its videos share it); n: the number of the video among them (0, 1, 2 …), so consecutive videos
 * of one product never get the same room or light until every room of the kind was used. → a setting text.
 */
export function dressSet(setting, key, n) {
  const base = String(setting || '').trim();
  const kind = kindOfPlace(base);
  const rooms = ROOMS[kind];
  const i = hash(key) + (Number(n) || 0);
  const room = plainRoom(rooms[i % rooms.length]);
  // the light walks with a different step, so room and light do not repeat as one pair
  const light = OWN_LIGHT.test(base) ? base.replace(/^.*?,\s*/, '') : LIGHTS[(hash(key + '#') + (Number(n) || 0) * 2) % LIGHTS.length];
  return room + ', ' + light.trim();
}

/** The key and the number of a video: its product (variants share the root id) and its variant number. */
export const roomKeyOf = (item) => ({ key: (item && (item.variantOf || item.id)) || '', n: (item && item.variant) || 0 });
