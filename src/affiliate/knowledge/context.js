// Product context: what the product is (type, category, how sure), how a person really uses it, where, by whom, at
// what size, on which body part, what a video must never show, and who speaks the VO. Derived once per product from
// the fact sheet and the photo notes (text brain), with a keyword fallback when the brain cannot answer. The script
// prompt, the script check and every Flow prompt read it, so a shoe rack is never "poured", a serum never ends up in a
// kitchen and a men's T-shirt is not voiced by a teenage girl. Prompt values are short English phrases; type,
// category and the speaker persona are Indonesian (they are shown on the Fakta card and said in the script).
import { askJSON } from './brain.js';
import { factsText, SENSITIVE, maskModifiers, sensitiveKind } from './facts.js';
import { safeAction, realSize } from './flowprompts.js';
import { withParts } from './partlock.js';

const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const cap = (t, n) => clean(t).slice(0, n).replace(/[\s,;:]+$/, '');
const re = (k) => (SENSITIVE.find(([x]) => x === k) || [null, /$^/])[1];
const either = (...rs) => new RegExp(rs.map((r) => r.source).join('|'), 'i');

/** The fixed category list (the brain must pick one of these). */
export const CATEGORIES = ['rumah & dapur', 'perawatan wajah', 'perawatan tubuh', 'makeup', 'fashion wanita', 'fashion pria', 'bayi & anak', 'elektronik', 'gadget aksesori', 'otomotif', 'olahraga', 'makanan & minuman', 'kesehatan', 'hewan peliharaan', 'alat tulis', 'mainan', 'lainnya'];
export const CONFIDENCE = ['high', 'medium', 'low'];

// ---------- the speaker ----------
// f / m: [persona (Indonesian, shown and used in the script), who (English, used in Flow and AI Studio)]
const VOICES = {
  'rumah & dapur': { f: ['ibu rumah tangga 25–40', 'an Indonesian homemaker in her 30s'], m: ['bapak muda 30–40', 'an Indonesian man in his 30s who keeps the house'], gender: 'female', tone: 'practical and warm, like telling a neighbour', pace: 'relaxed', register: 'aku/kamu, everyday talk about her own house', avoid: ['tahan seumur hidup', 'tidak akan rusak'] },
  'perawatan wajah': { f: ['perempuan 20–30', 'an Indonesian woman in her mid 20s'], m: ['pria 20–30', 'an Indonesian man in his mid 20s'], gender: 'female', tone: 'soft, calm and honest', pace: 'calm', register: 'aku/kamu, how it feels on her own skin, no medical words', avoid: ['menyembuhkan', 'mengobati', 'jerawat hilang', 'memutihkan', 'glowing instan', 'permanen', 'aman untuk semua jenis kulit', 'dokter'] },
  'perawatan tubuh': { f: ['perempuan 20–35', 'an Indonesian woman in her late 20s'], m: ['pria 20–35', 'an Indonesian man in his late 20s'], gender: 'female', tone: 'fresh and relaxed', pace: 'relaxed', register: 'aku/kamu, scent and feel on the skin or hair', avoid: ['menyembuhkan', 'mengobati', 'memutihkan', 'permanen', 'bikin langsing'] },
  makeup: { f: ['remaja putri 17–25', 'an Indonesian young woman around 20'], m: ['pria 20–30 (beli untuk pasangan)', 'an Indonesian man buying it for his partner'], gender: 'female', tone: 'bright and chatty, not loud', pace: 'lively', register: 'aku/kamu, light slang (banget, sih) at most once per line, colour and how it sits', avoid: ['anti luntur 100%', 'dijamin tahan seharian', 'memutihkan', 'menyembuhkan'] },
  'fashion wanita': { f: ['perempuan 20–35', 'an Indonesian woman in her late 20s'], m: ['pria 25–35 (beli untuk pasangan)', 'an Indonesian man buying it for his partner'], gender: 'female', tone: 'casual and friendly', pace: 'natural', register: 'aku/kamu, fit, fabric and how she wears it', avoid: ['pasti muat semua ukuran', 'bikin langsing'] },
  'fashion pria': { f: ['perempuan 25–35 (beli untuk pasangan)', 'an Indonesian woman buying it for her partner'], m: ['pria 25–35', 'an Indonesian man around 30'], gender: 'male', tone: 'relaxed and straightforward, low-key', pace: 'natural', register: 'aku/kamu or a light gue/lo, short plain sentences about fit and fabric', avoid: ['pasti muat semua ukuran', 'bikin badan kekar', 'bikin langsing'] },
  'bayi & anak': { f: ['ibu muda', 'a young Indonesian mother'], m: ['ayah muda', 'a young Indonesian father'], gender: 'female', tone: 'gentle, caring and calm', pace: 'calm', register: 'aku/kamu, talks about "si kecil", calls the viewer "Bun" at most once', avoid: ['aman 100%', 'direkomendasikan dokter', 'mencegah sakit', 'bayi pasti tenang', 'dokter'] },
  elektronik: { f: ['perempuan 25–40', 'an Indonesian woman in her 30s'], m: ['pria 25–40', 'an Indonesian man in his 30s'], gender: 'male', tone: 'clear and practical', pace: 'natural', register: 'aku/kamu, plain words for buttons and settings', avoid: ['tahan seumur hidup', 'tidak akan rusak', 'paling cepat', 'anti meledak'] },
  'gadget aksesori': { f: ['perempuan 20–35', 'an Indonesian woman in her 20s'], m: ['pria 20–35', 'an Indonesian man in his 20s'], gender: 'male', tone: 'casual, quick and practical', pace: 'brisk', register: 'aku/kamu, short lines about daily phone use', avoid: ['tahan seumur hidup', 'tidak akan rusak', 'paling cepat', 'anti meledak'] },
  otomotif: { f: ['perempuan pengendara motor 25–40', 'an Indonesian woman who rides a motorbike daily'], m: ['pria pengendara motor 25–40', 'an Indonesian motorbike rider in his 30s'], gender: 'male', tone: 'straightforward, like a riding buddy', pace: 'natural', register: 'aku/kamu, riding talk (pas berangkat kerja, pas hujan), no "bro" in every line', avoid: ['pasti aman', 'anti kecelakaan', 'ngebut', 'kebal'] },
  olahraga: { f: ['perempuan aktif 20–35', 'an active Indonesian woman in her 20s'], m: ['pria aktif 20–35', 'an active Indonesian man in his 20s'], gender: 'female', tone: 'energetic, not shouting', pace: 'brisk', register: 'aku/kamu, her own routine', avoid: ['pasti langsing', 'turun berat badan', 'membakar lemak', 'menyembuhkan'] },
  'makanan & minuman': { f: ['perempuan 18–30', 'an Indonesian young woman'], m: ['pria 18–30', 'an Indonesian young man'], gender: 'female', tone: 'cheerful and casual', pace: 'natural', register: 'aku/kamu, taste and texture words', avoid: ['menyehatkan', 'menyembuhkan', 'obat', 'pasti halal', 'tanpa pengawet', 'bikin kurus'] },
  kesehatan: { f: ['perempuan 30–50', 'an Indonesian woman in her 40s'], m: ['pria 30–50', 'an Indonesian man in his 40s'], gender: 'female', tone: 'calm, careful and plain', pace: 'calm', register: 'aku/kamu, how she uses it, never results on the body', avoid: ['menyembuhkan', 'mengobati', 'mencegah penyakit', 'pengganti obat', 'dokter', 'sembuh'] },
  'hewan peliharaan': { f: ['pemilik hewan peliharaan 20–35', 'an Indonesian pet owner in her 20s'], m: ['pemilik hewan peliharaan 20–35', 'an Indonesian pet owner in his 20s'], gender: 'female', tone: 'warm and playful', pace: 'natural', register: 'aku/kamu, talks about her own pet', avoid: ['menyembuhkan', 'pasti sehat', 'obat'] },
  'alat tulis': { f: ['pelajar atau mahasiswi', 'an Indonesian student'], m: ['pelajar atau mahasiswa', 'an Indonesian student'], gender: 'female', tone: 'light and friendly', pace: 'natural', register: 'aku/kamu, school and desk talk', avoid: [] },
  mainan: { f: ['ibu muda', 'a young Indonesian mother'], m: ['ayah muda', 'a young Indonesian father'], gender: 'female', tone: 'cheerful and gentle', pace: 'natural', register: 'aku/kamu, playing with "si kecil"', avoid: ['bikin anak pintar', 'aman 100%', 'pasti aman'] },
  lainnya: { f: ['perempuan 25–35', 'an Indonesian woman around 30'], m: ['pria 25–35', 'an Indonesian man around 30'], gender: 'female', tone: 'warm and casual', pace: 'natural', register: 'aku/kamu, everyday talk', avoid: [] }
};
// a variant of a category's speaker (key "<category>|<variant>"): car products are voiced by a driver, not a biker
const VARIANTS = {
  'makanan & minuman|susu': { f: ['ibu 35–50', 'an Indonesian woman in her 40s'], m: ['bapak 35–50', 'an Indonesian man in his 40s'], gender: 'female', tone: 'calm and warm, like telling a friend about her daily habit', pace: 'natural', register: 'aku/kamu, taste and how she drinks it, no health results', avoid: ['menyehatkan', 'menguatkan tulang', 'mencegah osteoporosis', 'menyembuhkan', 'jajanan'] },
  'otomotif|mobil': { f: ['perempuan pemilik mobil 25–40', 'an Indonesian woman in her 30s who drives her own car'], m: ['pria pemilik mobil 25–40', 'an Indonesian man in his 30s who drives his own car'], gender: 'male', tone: 'straightforward and practical', pace: 'natural', register: 'aku/kamu, driving talk (macet, parkir, AC mobil), no "bro" in every line', avoid: ['pasti aman', 'anti kecelakaan', 'ngebut', 'membunuh 99% kuman'] }
};

const MALE = /\b(pria|cowok|cowo|laki-laki|laki|lelaki|men'?s?|male|bapak|ayah)\b/i;
const FEMALE = /\b(wanita|cewek|cewe|perempuan|women'?s?|ladies|female|hijab|gamis|muslimah|kerudung|daster|ibu hamil)\b/i;
const nameGender = (name) => (MALE.test(name || '') ? 'male' : FEMALE.test(name || '') ? 'female' : null);

/** The speaker of a category: persona, English description, gender, tone, pace, register, words never to say. */
function voiceOfCategory(category, gender, variant) {
  const vk = variant && VARIANTS[category + '|' + variant] ? variant : '';
  const v = (vk && VARIANTS[category + '|' + vk]) || VOICES[category] || VOICES.lainnya;
  const g = gender === 'male' || gender === 'female' ? gender : v.gender;
  const [persona, who] = g === 'male' ? v.m : v.f;
  return Object.assign({ persona, who, gender: g, tone: v.tone, pace: v.pace, register: v.register, avoid: v.avoid.slice() }, vk ? { variant: vk } : {});
}

/** Manual voice gender from the settings ('male' | 'female'); anything else lets the product context decide. */
export const genderOverride = (settings) => (settings && (settings.voiceGender === 'male' || settings.voiceGender === 'female') ? settings.voiceGender : null);

/**
 * The speaker for one product: the context's voice, with the settings' manual gender when one is set (the persona
 * then switches to the other-gender persona of the same category, e.g. "ibu muda" → "ayah muda").
 */
export function voiceFor(c, override) {
  if (!c) return null;
  const v = c.voice || voiceOfCategory(c.category);
  if (!override || override === v.gender) return v;
  const alt = voiceOfCategory(c.category, override, v.variant);
  return Object.assign({}, v, { persona: alt.persona, who: alt.who, gender: override });
}

/** English voice description for Flow (Veo) and AI Studio. */
export function voiceText(c, override) {
  const v = voiceFor(c, override);
  if (!v) return '';
  return (v.who || 'an Indonesian speaker') + ' ("' + v.persona + '"), ' + (v.gender === 'male' ? 'male' : 'female') + ' voice, ' + v.tone + ', ' + v.pace + ' pace';
}

// ---------- the keyword table ----------
// Most specific first. Each row: [regex (its first match in the name starts the product type), sensitive kind or
// null, category or fn(name) → category, fn(text) → context]. Every row lists 2–4 single actions a hand can do in one
// 4-second shot; body = where the product is worn or applied (empty for things that are only held).
const FASHION = (name) => (nameGender(name) === 'male' ? 'fashion pria' : 'fashion wanita');
// where an odor or car-care product is used: a car only (otomotif) or the house (rumah), from the name first
const CAR = /\b(mobil|motor|car|dashboard|jok|kabin|ac mobil)\b/i;
const HOME = /\b(ruangan|ruang|kamar|toilet|wc|kamar mandi|lemari|rumah|room|kulkas|sepatu|kantor|dapur)\b/i;
const placeOf = (name) => { const car = CAR.test(name || ''), home = HOME.test(name || ''); return car && !home ? 'car' : car ? 'both' : 'home'; };
const carOnly = (name) => (placeOf(name) === 'car' ? 'otomotif' : 'rumah & dapur');
const KINDS = [
  // car care liquids before the generic "pembersih" / "sampo" rows ("Pembersih Kaca Mobil" is car care, not a soap)
  [/\b(pembersih (kaca|body|bodi|dashboard|jok|interior|velg|ban|mesin|rantai|karburator)|sampo mobil|shampo mobil|shampoo mobil|sampo motor|shampo motor|car ?(wash|shampoo|cleaner|wax)|wax mobil|poles (mobil|motor|body|bodi)|pengkilap (ban|body|bodi|dashboard)|semir ban|kit cuci mobil)\b/i, null, carOnly, (t, name) => {
    const car = placeOf(name || t) !== 'home';
    return {
      kind: car ? 'car care cleaner' : 'glass or surface cleaner (household cleaning liquid)',
      purpose: car ? 'cleans or shines a part of a car or motorbike' : 'cleans glass or surfaces at home',
      actions: car ? ['a hand sprays it once on the car window', 'a microfiber cloth wipes one stroke across the surface', 'a hand holds the bottle next to the parked car, label to camera'] : ['a hand sprays it once on the window', 'a cloth wipes one stroke across the glass', 'a hand holds the bottle, label to camera'],
      setting: car ? 'a parked car in a home carport, daylight' : 'a window or glass table at home, daylight',
      user: car ? 'an adult who washes their own car' : 'an adult cleaning at home',
      scale: 'bottle held in one hand',
      never: ['sprayed at people or pets', 'drunk, tasted or used on food', 'used while driving', 'dirt vanishing in one stroke'],
      variant: car ? 'mobil' : ''
    };
  }],
  // dish soap, laundry and floor liquids before the body-care "sabun" row
  [/\b(sabun cuci (piring|baju|pakaian)|sabun (piring|colek)|cairan pencuci piring|pencuci piring|dish ?soap|deterjen|detergen|detergent|pewangi pakaian|pelembut pakaian|softener|pembersih (lantai|kamar mandi|toilet|wc|porselen|kerak|keramik)|karbol|pemutih pakaian|penghilang noda)\b/i, null, 'rumah & dapur', (t) => {
    const dish = /piring|dish/i.test(t), laundry = /baju|pakaian|deterjen|detergen|detergent|softener|noda/i.test(t);
    return {
      kind: dish ? 'dish soap (household cleaning liquid)' : laundry ? 'laundry detergent or softener (household cleaning liquid)' : 'floor or bathroom cleaner (household cleaning liquid)',
      purpose: dish ? 'washes dishes and cookware' : laundry ? 'washes or freshens clothes' : 'cleans floors or the bathroom',
      actions: dish ? ['a hand squeezes one drop onto a sponge', 'a sponge wipes one plate once at the sink', 'a hand holds the bottle by the sink, label to camera'] : laundry ? ['a hand pours one capful into the washing machine drawer', 'a hand holds the pack next to folded clothes', 'a hand closes the cap'] : ['a hand pours one capful into a bucket', 'a mop wipes one stroke across the floor', 'a hand holds the bottle, label to camera'],
      setting: dish ? 'home kitchen sink, daylight' : laundry ? 'laundry corner at home, daylight' : 'home floor or bathroom, daylight',
      user: 'an adult doing housework',
      scale: 'bottle or pouch held in one hand',
      never: ['drunk, tasted or swallowed', 'used on skin or hair as a body soap', 'mixed with food', 'a child playing with it', 'grease or stains vanishing in one stroke']
    };
  }],
  // odor eliminators and fresheners for a car or a room; "anti bau makanan" says what it removes, it is not food
  [/\b(pembasmi bau|penghilang bau|penyerap bau|penetral bau|pengharum|pewangi (mobil|ruangan|ruang|kamar|lemari|toilet|kamar mandi|motor|sepatu)|parfum (mobil|ruangan|ruang|kamar|motor)|air ?freshener|car ?freshener|odou?r (eliminator|remover)|aromaterapi ruangan|reed diffuser|gel pengharum)\b/i, null, carOnly, (t, name) => {
    const at = placeOf(name || t);
    const hang = /gantung|hanging/i.test(name || t), spray = /spray|semprot|semprotan/i.test(t);
    const where = at === 'car' ? 'car' : at === 'both' ? 'car, toilet or room' : 'room or toilet';
    return {
      kind: (at === 'car' ? 'car' : at === 'both' ? 'car and room' : 'room') + ' air freshener or odor eliminator' + (spray ? ' spray' : ''),
      purpose: 'removes bad smells and freshens the air of a ' + where,
      actions: hang ? ['a hand hangs it on the rear-view mirror', 'a hand holds it up, label to camera', 'a hand straightens it once'] : spray ? ['a hand sprays it once into the air, away from the face', 'a hand holds the bottle, label to camera', 'a hand sets the bottle on the ' + (at === 'home' ? 'shelf' : 'dashboard')] : ['a hand sets it on the ' + (at === 'home' ? 'shelf' : 'dashboard'), 'a hand opens the cap', 'a hand holds it, label to camera'],
      setting: at === 'car' ? 'inside a parked car, dashboard and seats, daylight' : at === 'both' ? 'inside a parked car, or a clean toilet or room at home, daylight' : 'a clean room or toilet at home, daylight',
      user: at === 'home' ? 'an adult at home' : 'an adult who drives a car',
      scale: 'small bottle or pack held in one hand',
      never: ['sprayed at a face, people or pets', 'drunk, eaten or sprayed on food', 'sprayed on skin as a perfume', 'visible smoke or stink clouds', 'the smell vanishing instantly', 'kitchen cooking scenes'],
      variant: at === 'home' ? '' : 'mobil'
    };
  }],
  [/\b(botol spray|botol semprot|spray bottle|botol (kosong|refill|isi ulang)|atomizer|botol parfum kosong)\b/i, null, 'rumah & dapur', () => ({
    kind: 'empty spray bottle (container)',
    purpose: 'refilled with the buyer\'s own liquid',
    actions: ['a hand presses the trigger once, a fine mist into the air', 'a hand twists the cap', 'a hand holds the empty bottle up to the light'],
    setting: 'bathroom shelf or dressing table at home, daylight',
    user: 'an adult at home',
    scale: 'small bottle held in one hand',
    never: ['shown as already filled with a branded product', 'sprayed at faces, people or pets', 'drinking from it', 'medical or disinfecting claims']
  })],
  // ear and nose care is personal care, never a cleaning tool ("pembersih telinga" cleans an ear, not a house)
  [/\b(korek kuping|korek telinga|pembersih (telinga|kuping)|perawatan telinga|ear ?(wax|pick|picker|cleaner)|cotton ?buds?|kapas telinga|pinset hidung|gunting (bulu )?hidung|pencabut bulu hidung|nose ?trimmer|pembersih hidung)\b/i, null, 'perawatan tubuh', (t, name) => {
    const nose = /hidung|nose/i.test(name || t), buds = /cotton ?bud|kapas/i.test(name || t), kid = /\b(anak|bayi|balita|kids?)\b/i.test(name || t);
    return {
      kind: nose ? 'personal nose care tool' : buds ? 'cotton buds (personal ear care)' : 'personal ear care tool (ear pick)',
      purpose: nose ? 'trims or tidies the nose hair at home' : 'gently cleans the outer ear at home',
      actions: ['a hand holds one tool up to the light', 'a hand lays the set out on a clean tissue', 'a hand opens the case, tools in a row'],
      setting: 'bathroom sink or bedroom dressing table, soft daylight',
      user: kid ? 'a parent caring for a child (hands only)' : 'an adult caring for themselves',
      scale: 'small tool about finger length, held between the fingers',
      body: nose ? 'nose, side view, eyes out of frame' : 'outer ear, side view, face out of frame',
      never: ['pushed deep into the ear or nose', 'used on a crying or moving child', 'used to clean house surfaces, floors or dishes', 'blood, wounds or medical scenes', 'cure or health claims', 'shared between people']
    };
  }],
  // baby tableware before "makanan" ("tempat makan bayi" is a bowl, not food)
  [/\b((tempat|wadah|kotak) makan(an)? (bayi|anak|balita|mpasi)|(piring|mangkok|mangkuk|sendok|gelas) (bayi|anak|balita|mpasi|makan bayi)|feeding set|baby bowl)\b/i, 'bayi', 'bayi & anak', () => ({
    kind: 'baby feeding bowl or food container (tableware)',
    purpose: 'holds a baby\'s or child\'s meal',
    actions: ['a parent\'s hand opens the lid', 'a parent\'s hand spoons a little soft food into it', 'a parent\'s hand sets it on the high-chair tray'],
    setting: 'home dining table or high-chair tray, soft daylight',
    user: 'a parent feeding a baby or child',
    scale: 'small bowl or box held in one adult hand',
    never: ['a baby left alone with it', 'hot food or a microwave unless the facts say so', 'a baby\'s face shown', 'safety or health claims not in the facts', 'eaten as food itself']
  })],
  [/\b(rak|shelf|shelves|lemari|organi[sz]er|storage box|kotak penyimpanan|kabinet|cabinet)\b/i, null, 'rumah & dapur', (t) => ({
    kind: /sepatu|shoe/i.test(t) ? 'shoe rack (storage furniture)' : 'storage rack or shelf (furniture)',
    purpose: /sepatu|shoe/i.test(t) ? 'keeps shoes off the floor, tidy in one place' : 'keeps things tidy on tiers',
    actions: /sepatu|shoe/i.test(t) ? ['a hand places one pair of shoes on a tier', 'a hand slides a shoe onto a shelf', 'a hand rests on the top tier, the rack stands still'] : ['a hand places one item on a shelf', 'a hand slides an item onto a tier', 'a hand rests on the top tier, the rack stands still'],
    setting: /sepatu|shoe/i.test(t) ? 'home entryway or hallway floor, next to the front door' : 'a room at home, the rack against a wall',
    user: 'an adult at home tidying up',
    scale: 'floor-standing furniture, about waist to chest height next to an adult',
    never: ['eaten or drunk from', 'lifted overhead or carried while loaded', 'someone standing or climbing on it', 'used outdoors in the rain']
  })],
  [/\b(makanan kucing|makanan anjing|makanan hewan|cat food|dog food|pakan (kucing|anjing|ikan|burung)|snack kucing|pasir kucing|cat litter|kandang|tali anjing|mainan kucing|kucing|anjing|hamster|ikan hias)\b/i, null, 'hewan peliharaan', (t) => /makan|food|pakan|snack/i.test(t) ? ({
    kind: 'pet food',
    purpose: 'fed to a pet at home',
    actions: ['a hand scoops one portion into a pet bowl', 'a hand sets the bowl on the floor', 'the cat or dog eats from the bowl', 'a hand holds the pack, label to camera'],
    setting: 'home floor at the pet\'s feeding corner, daylight',
    user: 'an adult pet owner feeding their pet',
    scale: 'pack held in one hand',
    never: ['a person eating or tasting it', 'a pet hurt, sick or scared', 'health or cure claims', 'food spilled all over the floor']
  }) : ({
    kind: 'pet supply',
    purpose: 'pet care at home',
    actions: ['a hand sets it on the floor', 'the cat or dog sniffs it and starts to use it', 'a hand adjusts it once'],
    setting: 'living room or porch at home, daylight',
    user: 'an adult pet owner',
    scale: 'held in one or two hands',
    never: ['a pet hurt, trapped or scared', 'health claims not in the facts']
  })],
  [/\b(lipstik|lipstick|lip ?(tint|cream|matte|gloss|balm|serum)|maskara|mascara|eyeliner|eye ?shadow|eyeshadow|bedak|cushion|foundation|blush ?on|blush|perona pipi|pensil alis|eyebrow|concealer|primer|setting spray|make ?up)\b/i, 'skincare', 'makeup', (t) => {
    const lips = /lip|bibir/i.test(t), eyes = /maskara|mascara|eyeliner|eye ?shadow|alis|eyebrow/i.test(t);
    return {
      kind: lips ? 'lip makeup' : eyes ? 'eye makeup' : 'face makeup',
      purpose: lips ? 'colour on the lips' : eyes ? 'eye makeup' : 'even makeup base on the face',
      actions: lips ? ['a hand twists or opens the lipstick', 'one slow stroke of colour on the lower lip', 'a fingertip swatches it on the back of the hand'] : eyes ? ['a fingertip swatches it on the back of the hand', 'a hand opens the cap', 'a hand holds it, label to camera'] : ['a sponge presses once on the cheek', 'a fingertip swatches it on the back of the hand', 'a hand opens the case, mirror to camera'],
      setting: 'dressing table with a mirror, soft daylight',
      user: 'a young woman doing her own makeup',
      scale: 'small tube or compact that fits in one palm',
      body: lips ? 'lips (close crop of the lips and chin, eyes out of frame)' : eyes ? 'back of the hand (swatch)' : 'one cheek (close crop of the cheek and jaw, eyes out of frame)',
      never: ['kitchen, cooking or food', 'eaten or swallowed', 'a child using it', 'before and after comparison', 'a different shade than the photo']
    };
  }],
  [re('skincare'), 'skincare', 'perawatan wajah', () => ({
    kind: 'skincare (face care)',
    purpose: 'daily skin care, used on clean skin',
    actions: ['a hand presses the pump or dropper once onto fingertips', 'a fingertip dabs a small amount on the back of the hand', 'a hand holds the bottle beside the face, label to camera', 'one slow stroke on the cheek'],
    setting: 'bathroom sink or dressing table, soft daylight',
    user: 'an adult using it on their own skin',
    scale: 'small bottle or jar that fits in one palm',
    body: 'back of the hand or one cheek (close crop, eyes out of frame)',
    never: ['kitchen, cooking or food', 'drinking or swallowing it', 'applied into the eyes, on lips or on open wounds', 'before and after skin comparison', 'medical scenes or cure claims', 'a child using it']
  })],
  [/\b(sabun|soap|body ?wash|body ?lotion|hand ?body|handbody|lotion|deodoran|deodorant|sampo|shampo|shampoo|kondisioner|conditioner|parfum|perfume|minyak rambut|hair ?(oil|serum|tonic|mask)|body ?scrub|lulur|sikat gigi|pasta gigi|toothpaste)\b/i, null, 'perawatan tubuh', (t) => {
    const hair = /sampo|shampo|shampoo|kondisioner|conditioner|rambut|hair/i.test(t);
    return {
      kind: hair ? 'hair care' : 'body care',
      purpose: hair ? 'washing or caring for hair' : 'daily body care',
      actions: hair ? ['a hand presses the pump once into the palm', 'a hand holds the bottle, label to camera', 'fingers run once through wet hair'] : ['a hand presses the pump once into the palm', 'a hand spreads a little on the forearm', 'a hand holds the bottle, label to camera'],
      setting: 'bathroom shelf or dressing table at home, soft daylight',
      user: 'an adult using it on themselves',
      scale: 'bottle held in one hand',
      body: hair ? 'hair, seen from behind' : 'forearm or the back of the hand',
      never: ['kitchen, cooking or food', 'drinking or swallowing it', 'medical or cure claims', 'before and after comparison']
    };
  }],
  [/\b(mainan|toy|puzzle|lego|boneka|doll|balok)\b/i, null, 'mainan', () => ({
    kind: 'toy',
    purpose: 'play',
    actions: ['a hand takes the toy out of its box', 'a child, seen from behind, plays with it on the floor mat', 'a small hand presses one button on it'],
    setting: 'play mat in a living room, daylight',
    user: 'a child playing with an adult nearby (hands only)',
    scale: 'child size, held in small hands',
    never: ['small parts in a child\'s mouth', 'a child alone with it near stairs or water', 'violent play']
  })],
  [either(/\b(botol susu|botol bayi|botol minum anak|susu formula|susu pertumbuhan|susu anak|susu balita|dot bayi|empeng|teether|gendongan|stroller|popok|diaper|baju bayi)\b/, re('bayi')), 'bayi', 'bayi & anak', (t) => {
    const bottle = /botol|dot|bottle/i.test(t);
    return {
      kind: bottle ? 'baby or kid feeding bottle' : 'baby product',
      purpose: bottle ? 'feeding a baby or child with milk or water' : 'baby care used by a parent',
      actions: bottle ? ['a parent\'s hand holds the bottle up, teat or spout to camera', 'a parent\'s hand twists the bottle ring', 'a parent\'s hand places it in a baby bag'] : ['a parent\'s hand holds it up', 'a parent\'s hand places it in a baby bag', 'a parent\'s hand sets it on the changing table'],
      setting: 'nursery or bedroom at home, soft daylight',
      user: 'a parent caring for a baby',
      scale: 'small, held in one adult hand',
      never: ['a baby left alone with it', 'unsafe sleep scenes', 'small parts near a baby\'s mouth', 'medical or safety claims not in the facts', 'a baby\'s face shown']
    };
  }],
  [/\b(botol minum|botol air|water bottle|tumbler|tumblr|termos|thermos|shaker|drinking bottle|gelas|mug)\b/i, null, 'rumah & dapur', () => ({
    kind: 'drinking bottle (drinkware)',
    purpose: 'carries water or a drink to sip during the day',
    actions: ['a hand twists the cap open', 'a person takes one sip', 'a hand holds it under a running tap', 'a hand slides it into a bag side pocket'],
    setting: 'office desk, gym bench or kitchen table',
    user: 'an adult at work, school or the gym',
    scale: 'held in one hand, about forearm length',
    never: ['on a hot stove or in a microwave', 'used as a vase or for oil, soap or chemicals', 'dropped, thrown or crushed', 'keeping drinks hot or cold when the facts do not say so']
  })],
  [/\b(wajan|panci|teflon|frying pan|spatula|sutil|pisau|knife|talenan|cutting board|kotak makan|tempat makan|lunch ?box|wadah makanan|food container|saringan|parutan|cetakan)\b/i, null, 'rumah & dapur', () => ({
    kind: 'kitchen tool',
    purpose: 'cooking or keeping food at home',
    actions: ['a hand lifts it from the counter', 'a hand stirs once with a spatula', 'a hand opens or closes the lid', 'a hand sets it on the counter'],
    setting: 'home kitchen counter, daylight from a window',
    user: 'an adult cooking at home',
    scale: 'kitchen size, held with one or two hands',
    never: ['used in a bathroom or bedroom', 'an empty pan on a high flame', 'a blade near fingers or people', 'burning, smoke or fire']
  })],
  [re('suplemen'), 'suplemen', 'kesehatan', () => ({
    kind: 'supplement or health product',
    purpose: 'taken as the label says',
    actions: ['a hand takes one capsule or tablet out of the bottle', 'a hand holds the bottle with the label to camera', 'a hand sets the bottle next to a glass of water'],
    setting: 'kitchen or dining table, morning light',
    user: 'an adult',
    scale: 'small bottle or box that fits in one hand',
    never: ['doctors, hospitals or medical scenes', 'cure or prevention claims', 'a child taking it', 'a handful of pills or more than one dose', 'mixed with alcohol']
  })],
  // milk (powder or ready to drink) for grown-ups: a daily drink, not a snack; bone/calcium milk is bought by adults 40+
  [/(?<!\b(sabun|soap|masker|lotion|scrub|lulur|body|botol|krim|frother|maker|blender|pemanas|pengocok|mixer|warna|tea|pashmina|hijab|jilbab|kerudung|kaos|baju|gamis|cat|lampu)\b[^]*)\b(?![^]*\b(bayi|balita|batita|anak|formula|pertumbuhan|mpasi|sabun|soap|masker|lotion|scrub|lulur|body|botol|frother|maker|blender|pemanas|pengocok|mixer|warna|tea|pashmina|hijab|jilbab|kerudung|kaos|baju|gamis|cat|lampu)\b)(susu (bubuk|cair|uht|kalsium|tinggi kalsium|dewasa|lansia|kedelai|almond|oat|steril|full ?cream|skim|low ?fat|rendah lemak)|susu\b|milk\b)/i, 'makanan', 'makanan & minuman', (t) => {
    const bone = /kalsium|calcium|tulang|bone|lansia|dewasa|osteo|vitamin d/i.test(t), powder = /bubuk|powder|\d+\s*(gr|g|gram|kg)\b/i.test(t) && !/\b(ml|liter|uht)\b/i.test(t);
    return {
      kind: powder ? 'milk powder drink for adults' : 'ready to drink milk',
      purpose: bone ? 'a daily glass of milk for adults who look after their calcium intake' : 'a daily milk drink',
      actions: powder ? ['a hand scoops the powder into a glass', 'a hand pours warm water and stirs with a spoon', 'a person takes one sip from the glass', 'a hand holds the can, label to camera'] : ['a hand pours the milk into a glass', 'a person takes one sip', 'a hand holds the pack, label to camera'],
      setting: 'kitchen table or dining table at home, morning daylight',
      user: bone ? 'an adult around 40–55 making it for themselves or their parents' : 'an adult at home',
      scale: powder ? 'can or pouch held in one hand' : 'carton or bottle held in one hand',
      // adult milk powder and bone milk are bought by grown-ups 35–50, not the 18–30 snack buyer
      variant: bone || powder ? 'susu' : '',
      never: ['a baby or toddler drinking it', 'a baby bottle', 'health or cure claims (strong bones, prevents osteoporosis, cures)', 'medical scenes or a doctor', 'eaten as a snack']
    };
  }],
  [re('makanan'), 'makanan', 'makanan & minuman', () => ({
    kind: 'food or drink',
    purpose: 'eaten or drunk as a snack or meal',
    actions: ['a hand opens the pack', 'a hand takes one piece out', 'a person takes one bite or sip'],
    setting: 'dining table or kitchen at home',
    user: 'an adult',
    scale: 'pack size held in one hand',
    never: ['health or cure claims', 'spoiled, raw or dirty food', 'eaten in a bathroom', 'food falling on the floor']
  })],
  [/\b(sarung tangan motor|helm|helmet|jas hujan|jaket motor|masker motor|cover motor|sarung jok|spion|knalpot|oli|dashcam|aksesoris motor|aksesori motor|motor|mobil)\b/i, null, 'otomotif', (t) => {
    const glove = /sarung tangan|glove/i.test(t), helmet = /helm/i.test(t), wear = /jas hujan|jaket|masker/i.test(t);
    return {
      kind: glove ? 'motorcycle riding gloves' : helmet ? 'motorcycle helmet' : wear ? 'motorcycle riding wear' : 'motorbike or car accessory',
      purpose: glove ? 'protects and grips the hands while riding a motorbike' : helmet ? 'protects the head while riding' : wear ? 'worn while riding a motorbike' : 'fitted to or used with a motorbike or car',
      actions: glove ? ['a hand slides into the glove', 'a gloved hand grips the motorbike handlebar', 'a gloved hand tightens the wrist strap'] : helmet ? ['hands hold the helmet up, visor to camera', 'a hand clicks the chin strap buckle', 'a hand lowers the visor'] : wear ? ['hands hold it up against the body', 'a hand closes the zip once', 'it is worn while the rider sits on the parked motorbike'] : ['a hand holds it next to the parked motorbike', 'a hand fits it in place', 'a hand wipes it once with a cloth'],
      setting: 'a parked motorbike in a home carport, daylight',
      user: 'an adult motorbike rider',
      scale: glove ? 'sized for an adult hand' : helmet ? 'sized for an adult head' : wear ? 'sized for an adult body' : 'held in one or two hands',
      body: glove ? 'hands, gripping a motorbike handlebar' : helmet ? 'head, seen from behind or the side, visor down' : wear ? 'upper body of the rider, framed from the neck down' : '',
      never: ['riding fast or unsafe riding', 'riding without a helmet', 'a crash or fall', 'safety claims not in the facts']
    };
  }],
  [/\b(matras yoga|yoga mat|matras|dumbbell|dumbel|barbel|skipping|lompat tali|resistance band|raket|racket|jersey|treadmill|alat olahraga|olahraga|fitness|gym)\b/i, null, 'olahraga', () => ({
    kind: 'sports or fitness gear',
    purpose: 'exercise at home or at the gym',
    actions: ['a hand lifts it', 'a hand sets it on the mat', 'one slow repetition with it'],
    setting: 'home workout corner or gym, daylight',
    user: 'an active adult',
    scale: 'held in one or two hands, sized for an adult',
    never: ['injury or unsafe exercise', 'weight loss or body change claims', 'before and after body comparison']
  })],
  [/\b(baju|kaos|kaus(?! kaki)|kemeja|celana|gamis|dress|hijab|pashmina|bergo|kerudung|jilbab|jaket|hoodie|rok|piyama|kaus kaki|t-?shirt|blouse|sweater|cardigan|daster|kemben|tunik)\b/i, null, FASHION, (t) => ({
    kind: 'clothing',
    purpose: 'worn every day',
    actions: /celana|rok|kaus kaki/i.test(t) ? ['hands hold it up by the waistband', 'a hand runs over the fabric', 'it is worn while the person takes one step'] : ['hands hold it up against the body', 'a hand runs over the fabric', 'it is worn, framed from the neck down, the person turns once'],
    setting: 'a lived-in bedroom with a wardrobe, bed and full-length mirror, even indoor room light',
    user: 'an adult who wears it',
    scale: 'garment fitted to an adult body',
    body: /hijab|kerudung|jilbab/i.test(t) ? 'head and shoulders, seen from behind or the side, face turned away' : /kaus kaki/i.test(t) ? 'feet and ankles' : /celana|rok/i.test(t) ? 'hips and legs, framed from the waist down' : /gamis|dress|daster|piyama|tunik/i.test(t) ? 'whole body framed from the neck down' : 'upper body, framed from the neck down',
    never: ['revealing or see-through angles', 'the size or fit changing in one shot', 'ironing or washing unless the facts say so', 'a different color or pattern than the photo']
  })],
  [/\b(tas|bag|ransel|backpack|dompet|wallet|sepatu|sneakers?|sandal|jam tangan|watch|kacamata|topi|cap|ikat pinggang|belt|kalung|gelang|cincin|anting|bros|perhiasan|jewelry)\b/i, null, FASHION, (t) => ({
    kind: /kalung|gelang|cincin|anting|bros|perhiasan|jewel/i.test(t) ? 'jewelry' : 'fashion accessory',
    purpose: 'worn or carried every day',
    actions: /kalung|gelang|cincin|anting|bros|perhiasan|jewel|jam tangan|watch/i.test(t) ? ['fingers hold it up to the light', 'a hand fastens the clasp once', 'it is worn while the hand turns slowly'] : ['a hand lifts it by the handle or strap', 'a hand opens one zip or clasp', 'it is worn while the person takes one step'],
    setting: 'a lived-in room corner by a wooden door or wardrobe with a mirror, indoor ceiling light',
    user: 'an adult who wears it',
    scale: 'sized for an adult body',
    body: /sepatu|sneaker|sandal/i.test(t) ? 'feet, framed from the knees down' : /jam tangan|watch|gelang/i.test(t) ? 'wrist' : /cincin/i.test(t) ? 'fingers' : /kalung/i.test(t) ? 'neck and collarbone, framed below the chin' : /anting/i.test(t) ? 'ear, side view, face out of frame' : /topi|cap/i.test(t) ? 'head, seen from behind' : /ikat pinggang|belt/i.test(t) ? 'waist' : /tas|bag|ransel|backpack/i.test(t) ? 'shoulder or back, carried' : '',
    never: ['a different color or pattern than the photo', 'extra logos or brand names', 'worn on the wrong body part']
  })],
  [/\b(pel|mop|sapu|broom|lap|kain lap|sikat(?! gigi)|brush|pembersih(?! (telinga|kuping|wajah|muka|hidung|gigi|lidah|kuku|make ?up|komedo))|cleaner|spray|semprotan|tempat sampah|trash ?can)\b/i, null, 'rumah & dapur', () => ({
    kind: 'cleaning tool',
    purpose: 'cleans the house',
    actions: ['a hand fits the head, pad or refill onto the handle', 'it cleans one stroke across the dirty spot', 'the cleaned spot shows clearly beside the part not cleaned yet', 'a hand stands or hangs it back in its place'],
    setting: 'home floor, bathroom or kitchen, daylight',
    user: 'an adult cleaning at home',
    scale: 'held in one or two hands',
    never: ['spraying at people or pets', 'used on food', 'dirt vanishing in one stroke']
  })],
  [/\b(lampu tidur|lampu hias|night ?light|lampu proyektor|proyektor bintang|galaxy projector|dekor|hiasan|vas|tirai|gorden|karpet|bantal|sprei|bed ?cover|selimut|jam dinding)\b/i, null, 'rumah & dapur', (t) => ({
    kind: LAMP.test(t) ? 'decorative or night lamp' : 'home decor',
    purpose: 'makes a room look or feel better',
    actions: LAMP.test(t) ? ['a hand sets the lamp on the bedside table, switched off', 'a finger presses its switch, the lamp lights up', 'the room lights are off, the lamp light spreads on the wall', 'a hand turns it to another light colour once'] : ['a hand switches it on or places it', 'a hand smooths it flat', 'a hand sets it on a shelf or bed'],
    setting: LAMP.test(t) ? 'bedroom at night, room lights off, the lamp the only light' : 'living room or bedroom, warm evening light',
    user: 'an adult decorating their room',
    scale: 'room object, sized against furniture',
    never: ['near water or fire', 'the room changing around it', 'a different color than the photo']
  })],
  [/\b(power ?bank|powerbank|charger|kabel data|kabel charger|case (hp|handphone)|casing hp|softcase|hardcase|tempered glass|anti gores|earphone|earbuds|tws|headset|headphone|holder hp|phone holder|tripod|ring light|tongsis|mouse|keyboard|flashdisk|memory card|kartu memori|smartwatch)\b/i, 'elektronik', 'gadget aksesori', (t) => ({
    kind: /power ?bank/i.test(t) ? 'power bank (portable phone battery)' : /earphone|earbuds|tws|headset|headphone/i.test(t) ? 'earphones' : 'phone or computer accessory',
    purpose: /power ?bank/i.test(t) ? 'charges a phone on the go' : 'used with a phone or laptop every day',
    actions: /power ?bank/i.test(t) ? ['a hand plugs the cable into the power bank', 'a finger presses the power button once, the indicator lights up', 'a hand slides it into a bag pocket'] : ['a hand plugs in the cable', 'a finger presses the button once', 'a hand holds it next to a phone'],
    setting: 'desk at home or a bag on the go, daylight',
    user: 'an adult who uses a phone all day',
    scale: 'held in one hand, about phone size',
    body: /earphone|earbuds|tws|headset|headphone/i.test(t) ? 'ear, side view, face out of frame' : /smartwatch/i.test(t) ? 'wrist' : '',
    never: ['water, rain or a bathroom', 'opened, taken apart or charging while wet', 'sparks, smoke or fire', 'speed or battery numbers not in the facts']
  })],
  // appliances and devices: the steps of real use in order, ending on what you see or hear (affiliate videos on TikTok
  // show the rice steaming when the lid opens, the panel lighting up, the light pattern in a dark room)
  [re('elektronik'), 'elektronik', 'elektronik', (t) => {
    const k = APPLIANCES.find(([rx]) => rx.test(t));
    return {
      kind: k ? k[1] : 'small electronic device',
      purpose: k && k[5] ? 'cooking or making drinks at home' : 'used at home or on the go as its facts say',
      actions: k ? k[2] : ['a hand plugs in the cable', 'a finger presses the power button once, its light comes on', 'it works on the table, screen or light to camera'],
      setting: k ? k[3] : 'desk at home, daylight',
      user: 'an adult',
      scale: k ? k[4] : 'held in one hand',
      // a kitchen appliance is filled with water or food in its inner pot or jar: only the body and the plug stay dry
      never: (k && k[5] ? ['the body, base or plug in water or under a tap'] : ['water, rain or a bathroom']).concat(['opened, taken apart or charging while wet', 'sparks, smoke or fire', 'speed or battery numbers not in the facts'])
    };
  }],
  [/\b(pulpen|pena|pensil|buku tulis|notebook|binder|stabilo|highlighter|penghapus|rautan|penggaris|spidol|marker|sticky notes?|tempat pensil|pencil case|alat tulis|crayon|krayon)\b/i, null, 'alat tulis', () => ({
    kind: 'stationery',
    purpose: 'writing, drawing or studying',
    actions: ['a hand writes one short line', 'a hand opens the cap', 'a hand sets it on the desk'],
    setting: 'study desk at home, daylight',
    user: 'a student or an adult at a desk',
    scale: 'held between the fingers',
    never: ['eaten or put in the mouth', 'drawing on walls or skin']
  })]
];

// well-known Indonesian brands whose product name carries no product type ("MAMA LEMON 230ML"): the type a buyer
// would say, used only when the name itself matches no row. Most specific first.
const BRANDS = [
  [/\bmama ?(lemon|lime)\b|\bsunlight\b(?! ?(sabun mandi|bar))/i, 'sabun cuci piring'],
  [/\bso ?klin (lantai|pembersih lantai)\b|\b(wipol|super ?pell)\b/i, 'pembersih lantai'],
  [/\b(rinso|daia|so ?klin)\b/i, 'deterjen'],
  [/\b(molto|downy|kispray)\b/i, 'pelembut pakaian'],
  [/\b(harpic|porstex|vixal|domestos)\b/i, 'pembersih toilet'],
  [/\bbayclin\b/i, 'pemutih pakaian'],
  [/\b(glade|bayfresh|stella)\b(?! ?(artois|beer|bir))/i, 'pengharum ruangan'],
  [/\b(pepsodent|ciptadent|sensodyne)\b/i, 'pasta gigi']
];
/** The product type a brand stands for, or ''. */
export function brandHint(name) { const row = BRANDS.find(([rx]) => rx.test(String(name || ''))); return row ? row[1] : ''; }

// the everyday problem a kind of product solves and what the user notices after normal use. Taken from what the product
// DOES, never from its scent, flavour or colour: a lemon dish soap fixes greasy plates that smell of food, it does not
// "give a lemon smell". Plain words, no numbers (the script may say them without a fact row).
const PROBLEMS = [
  [/^dish soap/, 'greasy plates, oily pans and the leftover food smell that stays on dishes', 'plates and pans come out clean, not greasy, with no leftover food smell'],
  [/^laundry/, 'clothes that still smell of sweat or look dull after washing', 'clothes come out clean and fresh'],
  [/^floor or bathroom cleaner/, 'sticky floors, stains and a musty smell in the bathroom', 'the floor or bathroom looks clean and smells fresh'],
  [/^glass or surface cleaner/, 'smudges and dust on glass or surfaces', 'the glass looks clear'],
  [/^car care/, 'a dusty, dull car', 'the car part looks clean and shiny'],
  [/air freshener or odor eliminator/, 'a bad smell (cigarette, damp, food or toilet) that lingers', 'the air smells fresh again'],
  [/^shoe rack/, 'shoes piled up and scattered by the door', 'shoes stand tidy in one place'],
  [/^storage rack/, 'things scattered with no place to put them', 'things stay tidy on the shelves'],
  [/^drinking bottle/, 'buying bottled drinks every day or forgetting to drink', 'water always within reach'],
  [/^kitchen tool/, 'cooking that is slow or messy with the wrong tool', 'cooking goes easier'],
  [/^cleaning tool/, 'dirt and dust that are hard to reach or clean', 'the surface looks clean'],
  [/^empty spray bottle/, 'liquid that is hard to apply evenly or carry around', 'the liquid sprays evenly']
];
const problemOf = (kind) => (PROBLEMS.find(([rx]) => rx.test(String(kind || ''))) || [null, '', '']).slice(1);
// a scent, flavour or colour of the product: a detail of the variant, never its benefit
const VARIANT_ROW = /^(aroma|rasa|wangi|varian|variant|warna|motif)$/i;
const variantOf = (facts) => (facts.facts || []).filter((f) => VARIANT_ROW.test(String(f.k).trim())).map((f) => f.k + ': ' + f.v).join('; ');

const GENERIC = () => ({
  kind: 'everyday household item',
  purpose: 'everyday use at home',
  actions: ['a hand turns it slowly on the table', 'a hand sets it down', 'a finger points at one detail'],
  setting: 'a lived-in room at home with everyday furniture, even indoor light',
  user: 'an adult at home',
  scale: 'held in one hand',
  never: []
});

const WATERPROOF = /tahan air|anti air|waterproof|water ?resistant|\bipx ?\d|\bip ?6[5-8]\b/i;
const LAMP = /lampu tidur|lampu hias|night ?light|proyektor|projector/i;
// small appliances: [match, kind, steps of real use in order (the last one is what you see), setting, size, wet inside]
const APPLIANCES = [
  [/rice ?cooker|magic ?com|penanak nasi/i, 'rice cooker', ['a hand rinses rice in the inner pot at the sink', 'a hand sets the inner pot, water to the line, into the cooker', 'a finger presses the cook switch, its light comes on', 'the lid opens on cooked rice, steam rises, a paddle stirs it'], 'home kitchen counter by the wall socket, daylight', 'kitchen appliance, about as tall as a forearm', true],
  [/air ?fryer/i, 'air fryer', ['a hand lays the food in the basket', 'a hand slides the basket into the fryer', 'a finger taps the panel, temperature and time light up', 'the basket slides out, the food golden and crisp'], 'home kitchen counter by the wall socket, daylight', 'kitchen appliance, about as wide as two hands', true],
  [/blender|chopper|juicer/i, 'blender', ['a hand drops cut fruit into the jar', 'a hand locks the jar onto the base', 'a finger presses the switch, the blades spin', 'a hand pours the drink from the jar into a glass'], 'home kitchen counter by the wall socket, daylight', 'kitchen appliance, jar about forearm height', true],
  [/mixer/i, 'hand or stand mixer', ['a hand fits the beaters', 'a finger switches it on in a bowl of batter', 'the batter turns smooth in the bowl'], 'home kitchen counter, daylight', 'kitchen appliance, held in one hand or on the counter', true],
  [/speaker/i, 'bluetooth speaker', ['a finger presses the power button, its light comes on', 'a thumb taps the speaker name in the phone bluetooth list', 'music plays, the speaker sits on the table', 'a hand turns the volume up once'], 'living room table or desk at home, daylight', 'held in one or two hands', false],
  [/kipas|fan\b/i, 'electric fan', ['a hand sets the fan on the table, switched off', 'a finger presses its button, the blades start to spin', 'hair or a tissue moves in the breeze'], 'bedroom or desk at home, daylight', 'sized against the table', false]
];

// for every product: the AI video model invents these the most
const ALWAYS = ['used for something it is not made for', 'the product bigger or smaller than its real size', 'results or claims not in the facts'];
const NO_LIQUID = 'liquid poured on, into or out of it';
const LIQUID_OK = /drink|skincare|care|makeup|food|supplement|kitchen|cleaning|feeding/i;
// wrong places and scenes of a whole category, added to whatever the brain or the table says
const CATEGORY_NEVER = {
  'perawatan wajah': ['kitchen, cooking or food', 'medical scenes or cure claims', 'before and after skin comparison'],
  'perawatan tubuh': ['kitchen, cooking or food', 'medical scenes or cure claims'],
  makeup: ['kitchen, cooking or food', 'before and after comparison'],
  'fashion wanita': ['worn on the wrong body part'],
  'fashion pria': ['worn on the wrong body part'],
  'bayi & anak': ['a baby left alone with it', 'a baby\'s face shown'],
  elektronik: ['water, rain or a bathroom', 'sparks, smoke or fire'],
  'gadget aksesori': ['water, rain or a bathroom', 'sparks, smoke or fire'],
  otomotif: ['riding fast or unsafe riding', 'a crash or fall'],
  olahraga: ['injury or unsafe exercise'],
  'makanan & minuman': ['eaten in a bathroom', 'health or cure claims'],
  kesehatan: ['doctors, hospitals or medical scenes', 'cure or prevention claims'],
  'hewan peliharaan': ['a person eating or tasting it', 'a pet hurt, sick or scared'],
  mainan: ['small parts in a child\'s mouth']
};

// dimensions say the most about scale, then capacity, then weight
// (only values that are a size: "Plus Size: Tidak" is not one, see realSize)
const sizeFact = (facts) => realSize(facts);

const TYPE_STOP = /^(promo|murah|termurah|original|ori|premium|import|terbaru|new|ready|stock|cod|free|gratis|warna|size|ukuran|isi|untuk|buat|by|dan|with|tahan|anti|bisa|best|seller|viral|hot|sale|diskon|motif|model|bau|aroma|wangi|varian|rasa|cocok)$/i;
/** Short Indonesian product type: the matched words of the row plus the next words of the name, at most 3. */
function typeFrom(name, rx) {
  const n = clean(String(name || '').replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ')).toLowerCase();
  const m = rx ? n.match(rx) : null;
  const from = m ? n.slice(m.index) : n;
  const head = m ? m[0].split(' ').length : 0;
  const out = [];
  for (const w of from.split(/[\s,|/]+/)) {
    const x = w.replace(/[^\p{L}\p{N}&'-]/gu, '');
    if (!x) continue;
    if (out.length >= Math.max(3, head)) break;
    if (out.length >= head && (/\d/.test(x) || TYPE_STOP.test(x) || x === '-')) break;
    out.push(x);
  }
  return out.join(' ');
}

// categories that may stand for the same product (a name and a shop category one step apart are not a contradiction)
const NEAR = [['perawatan tubuh', 'kesehatan'], ['rumah & dapur', 'otomotif'], ['perawatan wajah', 'makeup'], ['perawatan wajah', 'perawatan tubuh'], ['bayi & anak', 'mainan'], ['bayi & anak', 'kesehatan'], ['elektronik', 'gadget aksesori'], ['elektronik', 'rumah & dapur'], ['fashion pria', 'fashion wanita'], ['olahraga', 'fashion pria'], ['olahraga', 'fashion wanita'], ['lainnya', 'rumah & dapur']];
/** 'same' | 'near' | 'far' between two categories. */
export const categoryDistance = (a, b) => (!a || !b || a === b ? 'same' : NEAR.some(([x, y]) => (x === a && y === b) || (x === b && y === a)) ? 'near' : 'far');

// fact rows that describe a variant (scent, flavour, colour) or a claim: never a hint of what the product is
const NOT_WHAT = /^(aroma|rasa|wangi|varian|variant|warna|motif|harga|klaim|fitur)$/i;
const sheetText = (facts) => [facts.category, (facts.facts || []).filter((f) => !NOT_WHAT.test(String(f.k).trim())).map((f) => f.k + ' ' + f.v).join(' ')].join(' ');

/** The row whose match starts earliest in the text (the head noun of a name comes first); ties keep the table order. */
function pickRow(text) {
  const t = maskModifiers(text);
  let best = null;
  KINDS.forEach((row) => { const m = t.match(row[0]); if (m && (!best || m.index < best.at)) best = { row, at: m.index }; });
  return best ? best.row : null;
}
const categoryOf = (row, name) => (typeof row[2] === 'function' ? row[2](name) : row[2]);

// a sensitive kind fits these categories; outside them a flag that only came from a phrase like "anti bau makanan" is dropped
const SENS_FITS = { skincare: ['perawatan wajah', 'makeup', 'perawatan tubuh'], suplemen: ['kesehatan'], makanan: ['makanan & minuman', 'hewan peliharaan'], bayi: ['bayi & anak', 'mainan', 'kesehatan'], elektronik: ['elektronik', 'gadget aksesori', 'rumah & dapur'] };
/** The sensitive flag of a product: the fact sheet's, unless it contradicts the category and the masked text no longer carries it. */
export function sensitiveOf(facts, category, own) {
  const s = facts && facts.sensitive;
  if (!s) return own || null;
  if (!SENS_FITS[s] || SENS_FITS[s].includes(category)) return s;
  const again = sensitiveKind([facts.name, sheetText(facts)].join(' '));
  return again === s ? s : own || again || null;
}

/** Keyword context from the fact sheet and photo notes (never fails). */
export function fallbackContext(facts, notes) {
  const text = [facts.name, facts.category, (facts.facts || []).map((f) => f.k + ' ' + f.v).join(' ')].join(' ');
  // the product NAME decides first, by its head noun (the earliest match once "anti/bau/untuk X" phrases are masked):
  // a "rak sepatu" is a rack, a "pembasmi bau ... makanan" an odor eliminator. The rest of the sheet only when the name says nothing.
  const byName = pickRow(facts.name);
  // a known brand with no type word in the name ("MAMA LEMON 230ML" = sabun cuci piring) before the shop category
  const hint = byName ? '' : brandHint(facts.name);
  const byHint = hint ? pickRow(hint) : null;
  const sheet = sheetText(facts);
  const bySheet = pickRow(sheet);
  const hit = byName || byHint || bySheet;
  const c = hit ? hit[3]([text, hint].join(' '), [facts.name, hint].join(' ')) : GENERIC();
  const category = hit ? categoryOf(hit, [facts.name, hint].join(' ')) : 'lainnya';
  // the name and the rest of the sheet point at categories far apart: a guess, the user checks it
  const sheetCat = bySheet ? categoryOf(bySheet, sheet) : null;
  const clash = !!((byName || byHint) && sheetCat && categoryDistance(category, sheetCat) === 'far');
  const feature = (facts.facts.find((f) => /fitur|fungsi|kegunaan/i.test(f.k)) || {}).v;
  const size = sizeFact(facts);
  const n = notes || {};
  const [problem, result] = problemOf(c.kind);
  return finish({
    type: (byName ? typeFrom(maskModifiers(facts.name), byName[0]) : hint) || typeFrom(facts.shortName || facts.name),
    category,
    confidence: (byName || byHint) && !clash ? 'medium' : 'low',
    kind: c.kind,
    purpose: feature ? cap(feature, 90) : c.purpose,
    problem, result,
    actions: c.actions,
    setting: c.setting,
    user: c.user,
    scale: [size, n.scale || '', size || n.scale ? '' : c.scale].filter(Boolean).join('; ') || c.scale,
    body: c.body || '',
    never: c.never,
    voice: voiceOfCategory(category, nameGender(facts.name), c.variant),
    sensitive: (hit && hit[1]) || null
  }, facts, 'kata kunci');
}

const mergeVoice = (v, category) => {
  const base = voiceOfCategory(category, v && v.gender, v && v.variant);
  const x = v || {};
  return {
    persona: cap(x.persona, 50) || base.persona, who: cap(x.who, 80) || (!clean(x.persona) || clean(x.persona) === base.persona ? base.who : ''), gender: base.gender,
    tone: cap(x.tone, 70) || base.tone, pace: cap(x.pace, 30) || base.pace, register: cap(x.register, 140) || base.register,
    avoid: [...new Set((Array.isArray(x.avoid) ? x.avoid.map((a) => cap(a, 40)).filter((a) => a.length > 2) : []).concat(base.avoid))].slice(0, 10),
    ...(base.variant ? { variant: base.variant } : {})
  };
};

/** Caps, the always-on and category "never" items, the voice, the sensitive flag from the facts. */
function finish(c, facts, source) {
  const category = CATEGORIES.includes(c.category) ? c.category : 'lainnya';
  const kind = cap(c.kind, 60);
  // a device the facts call waterproof is shown with water (the speaker by the sink): only the no-water items go
  const wet = WATERPROOF.test(sheetText(facts) + ' ' + facts.name);
  // a kitchen appliance is filled with water or food inside (rice in the pot, fruit in the jar): its own never list says what stays dry
  const inner = /rice cooker|air fryer|blender|mixer/i.test(kind);
  const dry = (x) => !((wet || inner) && /^water, rain or a bathroom$/i.test(x));
  const never = [...new Set(c.never.concat(CATEGORY_NEVER[category] || [], LIQUID_OK.test(kind + ' ' + category) || inner ? [] : [NO_LIQUID], ALWAYS).filter(dry).map((x) => cap(x, 90)).filter(Boolean))].slice(0, 12);
  return {
    type: cap(c.type, 40) || 'produk', category, confidence: CONFIDENCE.includes(c.confidence) ? c.confidence : 'low', confirmed: !!c.confirmed,
    kind, purpose: cap(c.purpose, 100),
    problem: cap(c.problem, 120), result: cap(c.result, 110), varian: cap(variantOf(facts), 90),
    moments: (c.moments || []).map((x) => cap(x, 140)).filter((x) => x.length > 8).slice(0, 3), life: (c.life || []).map((x) => cap(x, 120)).filter((x) => x.length > 6).slice(0, 4), notice: (c.notice || []).map((x) => cap(x, 90)).filter((x) => x.length > 3).slice(0, 3),
    actions: c.actions.map((a) => cap(safeAction(a).action, 90)).filter((a) => a.length > 3).slice(0, 4),
    setting: cap(c.setting, 160), user: cap(c.user, 80), scale: cap(c.scale, 120), body: cap(c.body, 90), never,
    voice: mergeVoice(c.voice, category),
    sensitive: sensitiveOf(facts, category, c.sensitive), of: facts.name, source
  };
}

// "describe how a product is really used" is matched by the fake brain of test/e2e.mjs
const SYSTEM = 'You describe how a product is really used, for a director who films a short product video with an AI video model, and who should voice it. Use only the PRODUCT_NAME, FACTS and PHOTO NOTES. Decide WHAT the product is from the PRODUCT_NAME and its head noun phrase first. Answer JSON only. type and voice.persona in Indonesian, everything else in short English phrases.';
// read first by the brain: what the product IS comes from the name's head noun, never from usage examples
const IDENTITY = 'Read PRODUCT_NAME first. Its head noun phrase (the first words that name a thing, e.g. "pembasmi bau", "pengharum mobil", "spray", "korek kuping", "cotton bud", "rak sepatu") is what the product IS; type and category come from it. Words after "anti", "bau", "aroma", "wangi", "untuk", "buat", "cocok" and the list of places, smells, flavours or users name what the product acts on or who it is for, never what it is: "anti bau makanan" is not food, "pembersih telinga" is ear care (not house cleaning), "pengharum mobil" is a car freshener. Never derive the category from usage examples, scents, variants or places in the description or the shop text. A name with only a brand ("MAMA LEMON 230ML") is identified from what that brand sells in Indonesia (Mama Lemon = sabun cuci piring, Molto = pelembut pakaian, Wipol = pembersih lantai); NAME_HEAD carries that guess. A scent, flavour or colour in the name or the facts ("lemon", "aroma jeruk", "rasa vanila") is the variant: problem and result never come from it. NAME_HEAD is a keyword guess of the head noun: use it only when the name agrees. confidence: "high" only when the head noun of the name, the facts and the photo notes agree; "medium" when they mostly do; "low" when the name and the description point at different kinds of product or you are guessing.';

/** Ask the text brain; on any failure (or a thin answer) the keyword context fills in. → context */
export async function deriveContext(settings, facts, notes, log) {
  const fb = fallbackContext(facts, notes);
  // a sensitive flag that only came from "anti bau makanan" is not shown to the brain either
  const fx = Object.assign({}, facts, { sensitive: sensitiveOf(facts, fb.category, null) });
  try {
    const r = await askJSON(settings, {
      system: SYSTEM,
      user: {
        PRODUCT_NAME: facts.name, NAME_HEAD: fb.type,
        identity: IDENTITY,
        FACTS: factsText(fx), PHOTO_NOTES: notes || {},
        categories: CATEGORIES,
        rules: 'type: the short Indonesian product type a buyer would say, taken from the head noun of PRODUCT_NAME (e.g. "rak sepatu besi", "serum wajah", "botol minum anak", "pembasmi bau mobil"). category: exactly one item of categories, from what the product IS (see identity). confidence: as in identity. kind: the product kind in English. purpose: what it is for. actions: 2-4 steps of normal use IN THE ORDER a real buyer does them, using only parts the product really has (PHOTO_NOTES.details; never a part in PHOTO_NOTES.absent: no "zip it up" for a raincoat with snap buttons), each one shot of about 4 seconds with ONE safe physical action, no "then"; name the state of the product in a step when it matters (lid open, switched on, inner pot filled to the line, basket slid in). A product used in steps (rice cooker, air fryer, blender, lamp, rack, mount, refill) goes prep -> use -> what you see after: the last step is the result or effect a viewer sees (steam when the lid opens on cooked rice, the light pattern on the wall of a dark room, shoes standing on the rack, the colour on the lips, the cat playing with it). A pet, baby or child product shows the one it is for using it (a child seen from behind or only small hands, never the face of a baby). A worn product is seen on that body part or from the own view of the wearer, not in a mirror. setting: one specific lived-in Indonesian indoor room or everyday place where a real person uses or wears it, with ordinary lived-in details (e.g. a wooden wardrobe, patterned bedsheet, desk with books or skincare, bedroom door, tiled or wood floor, or mirror corner — never a sterile empty white studio); include even everyday indoor room/ceiling lighting (avoid bright glowing windows or harsh window backlight unless the product requires daylight/outdoors), and vary the place naturally per product. user: who uses it. scale: real size compared with a hand or body (use the size fact when there is one). body: the body part it is worn or applied on, or "" when it is only held. problem: the everyday problem a buyer has that this product solves, from what the product DOES (a dish soap: greasy plates and the leftover food smell on dishes; a shoe rack: shoes scattered by the door), never from its scent, flavour or colour ("wants a lemon smell" is wrong). result: what the buyer notices after normal use, plain, no numbers (a dish soap: plates clean, not greasy, no food smell left). moments: 2-3 real moments in the life of the typical buyer when that problem shows up, each with when, where and one small concrete detail a person would mention to a friend (a dish soap: "after frying fish for dinner, the plates still smell when stacked"; a shoe rack: "coming home, kids kick their shoes off right at the door and someone trips"), never a product feature, no numbers. life: 2-4 facts from FACTS each followed by " -> " and what that fact means in a normal day, in plain words ("5 tiers -> all the family shoes off the floor", "230 ml pouch -> refills the bottle by the sink"); only facts that are in FACTS, keep their numbers, invent nothing. notice: 1-3 things a person notices with their hands, eyes, ears or nose the first time they use it, only from FACTS and PHOTO NOTES ("thick foam", "light enough to move with one hand"), never a claim. never: wrong uses an AI video model might invent for this kind of product (a shoe rack being poured, a serum in a kitchen), unsafe actions, and claims not in the facts. Water is wrong for a device only when FACTS do not call it waterproof (tahan air, IPX); a kitchen appliance keeps only its body and plug out of water. voice: the typical buyer who would review it (persona in Indonesian, e.g. "ibu muda", "pria 25–35", "remaja putri"), gender "female" or "male", tone, pace, register (pronouns and slang level), avoid = Indonesian words never to say for this product type (medical claims for skincare, safety promises for baby products). sensitive: "skincare", "suplemen", "makanan", "bayi", "elektronik" or "".',
        return: '{"type":"","category":"","confidence":"high|medium|low","kind":"","purpose":"","problem":"","result":"","moments":[""],"life":[""],"notice":[""],"actions":[""],"setting":"","user":"","scale":"","body":"","never":[""],"voice":{"persona":"","gender":"female|male","tone":"","pace":"","register":"","avoid":[""]},"sensitive":""}'
      },
      maxTokens: 1200, log
    });
    const c = normaliseContext(r.data, facts, fb);
    if (log && c.source === 'AI' && categoryDistance(c.category, fb.category) !== 'same' && fb.confidence !== 'low') log('jenis produk: AI "' + c.category + '", kata kunci "' + fb.category + '" → keyakinan ' + c.confidence);
    return c;
  } catch (e) {
    if (log) log('konteks produk dari kata kunci (' + e.message + ')');
    return fb;
  }
}

const KNOWN = SENSITIVE.map(([k]) => k);
const pickCategory = (x) => { const v = clean(x).toLowerCase(); return CATEGORIES.find((k) => k === v) || CATEGORIES.find((k) => v && (k.includes(v) || v.includes(k))) || null; };

/** The brain's JSON → context; every missing or thin field comes from the keyword context. */
export function normaliseContext(raw, facts, fb) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const f = fb || fallbackContext(facts);
  const str = (k) => (clean(d[k]).length >= 3 ? clean(d[k]) : f[k]);
  const list = (k) => (Array.isArray(d[k]) ? d[k].map(clean).filter((x) => x.length > 3) : []);
  const actions = list('actions');
  const sens = KNOWN.includes(clean(d.sensitive).toLowerCase()) ? clean(d.sensitive).toLowerCase() : null;
  const got = ['category', 'setting', 'scale'].filter((k) => clean(d[k]).length >= 3).length + (actions.length >= 2 ? 1 : 0);
  const ai = got >= 3;
  const category = pickCategory(d.category);
  // a category outside the list (or none) is a guess; a thin answer keeps the keyword confidence
  let confidence = ai ? (CONFIDENCE.includes(clean(d.confidence).toLowerCase()) ? clean(d.confidence).toLowerCase() : 'medium') : f.confidence;
  if (ai && !category && confidence === 'high') confidence = 'medium';
  const cat = (ai && category) || f.category;
  // the brain answer is kept, but a keyword reading of the NAME that disagrees lowers the confidence: far apart (food vs
  // an odor spray) → low, so the type gate asks the user; one step apart (otomotif vs rumah) → at most medium
  if (ai && f.confidence !== 'low') {
    const gap = categoryDistance(cat, f.category);
    if (gap === 'far') confidence = 'low';
    else if (gap === 'near' && confidence === 'high') confidence = 'medium';
  }
  const v = d.voice && typeof d.voice === 'object' ? d.voice : {};
  const gender = /^(male|pria|laki)/i.test(clean(v.gender)) ? 'male' : /^(female|perempuan|wanita)/i.test(clean(v.gender)) ? 'female' : null;
  return finish({
    type: clean(d.type).length >= 3 ? clean(d.type).toLowerCase() : f.type,
    category: cat, confidence,
    kind: clean(d.kind).length >= 3 ? clean(d.kind) : clean(d.category).length >= 3 && !category ? clean(d.category) : f.kind,
    purpose: str('purpose'), problem: str('problem'), result: str('result'), moments: list('moments'), life: list('life'), notice: list('notice'), actions: actions.length >= 2 ? actions : f.actions,
    setting: str('setting'), user: str('user'), scale: str('scale'),
    body: typeof d.body === 'string' ? clean(d.body) : f.body,
    // the keyword "never" items stay: the brain adds to them, it cannot take a known wrong use away
    never: list('never').concat(f.never),
    voice: clean(v.persona).length >= 3 ? Object.assign({}, v, { gender: gender || voiceOfCategory(cat).gender, avoid: (Array.isArray(v.avoid) ? v.avoid : []).concat(f.voice.avoid) }) : Object.assign({}, cat === f.category ? f.voice : voiceOfCategory(cat, nameGender(facts.name))),
    sensitive: sens || f.sensitive
  }, facts, ai ? 'AI' : 'kata kunci');
}

/** A stored context from before type/category/voice existed gets them from the keyword context. */
function upgrade(c, item) {
  const fb = () => fallbackContext(item.facts, item.notes);
  // contexts from before the problem / result fields get the keyword ones
  const plus = (x) => (x.problem === undefined ? Object.assign({}, x, (({ problem, result, varian }) => ({ problem, result, varian }))(fb())) : x);
  if (c.type && c.voice && CATEGORIES.includes(c.category)) return plus(c);
  return plus(upgradeOld(c, fb()));
}
function upgradeOld(c, fb) {
  return Object.assign({}, c, { type: c.type || fb.type, category: fb.category, kind: c.kind || c.category || fb.kind, confidence: c.confidence || fb.confidence, confirmed: !!c.confirmed, body: c.body || fb.body, voice: c.voice || fb.voice, never: [...new Set((c.never || []).concat(fb.never))].slice(0, 12) });
}

/** The context of an item: the stored one, or the keyword one for items read before contexts existed. */
// the parts the product does not have (photo notes, seller text) are always in "never" and out of the actions
export const contextFor = (item) => withParts(item && item.context ? (item.facts ? upgrade(item.context, item) : item.context) : item && item.facts ? fallbackContext(item.facts, item.notes) : null, item && item.facts, item && item.notes);

/** Low confidence and not yet confirmed or edited by the user: no Flow credits for this product. */
export const typeUnsure = (c) => !!(c && c.confidence === 'low' && !c.confirmed);
export const TYPE_UNSURE = 'Jenis produk belum pasti, cek di Fakta';

/** "Benar" on the Fakta card. */
export const confirmType = (c) => Object.assign({}, c, { confirmed: true, source: c.source === 'edit' ? 'edit' : c.source });

/** Compact text for the script prompt. */
export function contextText(c, override) {
  if (!c) return '';
  const v = voiceFor(c, override);
  return ['Product type: ' + c.type + (c.kind ? ' (' + c.kind + ')' : ''), 'Category: ' + c.category, 'For: ' + c.purpose,
    c.problem ? 'Problem it solves (the hook and the benefit scenes are about this): ' + c.problem : '',
    c.result ? 'After normal use: ' + c.result : '',
    c.moments && c.moments.length ? 'Situations where it is used (a shot or the opening may show one; never build a made-up story or a past event around it): ' + c.moments.join('; ') : '',
    c.life && c.life.length ? 'Facts in daily life (say what a fact means in a normal day, never the spec-sheet wording): ' + c.life.join('; ') : '',
    c.notice && c.notice.length ? 'What you notice in the hand: ' + c.notice.join('; ') : '',
    c.varian ? 'Variant, a detail only (never the hook, the main benefit or the result): ' + c.varian : '',
    'Real use (allowed actions): ' + c.actions.join('; '), 'Where: ' + c.setting, 'Who uses it: ' + c.user, 'Real size: ' + c.scale, c.body ? 'Worn or applied on: ' + c.body : '', 'Never show: ' + c.never.join('; '),
    v ? 'Speaker (writes and says the VO): ' + v.persona + ', ' + (v.gender === 'male' ? 'male' : 'female') + ', ' + v.tone + ', ' + v.pace + ' pace. Register: ' + v.register : '',
    v && v.avoid.length ? 'Never say: ' + v.avoid.join('; ') : '',
    c.sensitive ? 'Sensitive category: ' + c.sensitive : ''].filter(Boolean).join('\n');
}

// the editable text on the Fakta screen (labels in Indonesian, values as stored)
const LABELS = [['type', 'Jenis produk'], ['category', 'Kategori'], ['purpose', 'Untuk'], ['problem', 'Masalah'], ['result', 'Hasil'], ['moments', 'Momen'], ['life', 'Arti fakta'], ['notice', 'Terasa'], ['actions', 'Cara pakai'], ['setting', 'Tempat'], ['user', 'Pengguna'], ['scale', 'Ukuran nyata'], ['body', 'Dipakai di'], ['never', 'Jangan tampilkan'], ['voice', 'Suara'], ['avoid', 'Jangan diucapkan'], ['sensitive', 'Sensitif']];
export const CONTEXT_LABELS = LABELS;
export const CONFIDENCE_LABEL = { high: 'yakin', medium: 'cukup yakin', low: 'ragu' };

const valueOf = (c, k) => {
  if (k === 'voice') { const v = c.voice || {}; return v.persona ? v.persona + ', ' + (v.gender === 'male' ? 'pria' : 'perempuan') : ''; }
  if (k === 'avoid') return ((c.voice && c.voice.avoid) || []).join('; ');
  return Array.isArray(c[k]) ? c[k].join('; ') : c[k] || '';
};
/** [label, text] rows for the Fakta card (empty rows left out). */
export const contextRows = (c) => LABELS.map(([k, l]) => [k, l, valueOf(c, k)]).filter(([k, , v]) => v || !['sensitive', 'body', 'avoid', 'problem', 'result', 'moments', 'life', 'notice'].includes(k));

export function contextToText(c) {
  return LABELS.map(([k, l]) => l + ': ' + (valueOf(c, k) || '-')).join('\n');
}

/** Edited text → context; a line left out or emptied keeps the old value. Any edit counts as the user's check of the type. */
export function contextFromText(text, old, facts) {
  const c = Object.assign({}, old);
  c.voice = Object.assign({}, old.voice || voiceOfCategory(old.category));
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!m) continue;
    const row = LABELS.find(([, l]) => l.toLowerCase() === clean(m[1]).toLowerCase());
    const v = clean(m[2]);
    if (!row || !v) continue;
    const k = row[0];
    if (k === 'actions' || k === 'never') c[k] = v.split(/\s*;\s*/).map(clean).filter(Boolean).slice(0, k === 'actions' ? 4 : 12);
    else if (k === 'moments' || k === 'life' || k === 'notice') c[k] = v === '-' ? [] : v.split(/\s*;\s*/).map(clean).filter(Boolean).slice(0, k === 'life' ? 4 : 3);
    else if (k === 'sensitive') c[k] = v === '-' || /^(tidak|no|none)$/i.test(v) ? null : v.toLowerCase();
    else if (k === 'body') c[k] = v === '-' ? '' : v.slice(0, 90);
    else if (k === 'category') c[k] = pickCategory(v) || c[k];
    else if (k === 'avoid') c.voice.avoid = v === '-' ? [] : v.split(/\s*;\s*/).map(clean).filter(Boolean).slice(0, 10);
    else if (k === 'voice') {
      const parts = v.split(/\s*,\s*/);
      const g = parts.length > 1 && /^(pria|laki|male|perempuan|wanita|female)/i.test(parts[parts.length - 1]) ? parts.pop() : '';
      const persona = parts.join(', ');
      const gender = g ? (/^(pria|laki|male)/i.test(g) ? 'male' : 'female') : c.voice.gender;
      if (gender !== c.voice.gender) { const alt = voiceOfCategory(c.category, gender); c.voice.who = alt.who; }
      if (persona && persona !== c.voice.persona) { c.voice.persona = persona.slice(0, 50); if (!g) c.voice.who = ''; }
      c.voice.gender = gender;
    } else c[k] = v.slice(0, 120);
  }
  c.sensitive = (facts && facts.sensitive) || c.sensitive || null;
  c.source = 'edit';
  c.confirmed = true;
  return c;
}
