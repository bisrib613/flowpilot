// Visual checks with the text brain's vision (AI Studio by default, or Gemini/Groq): read the shop photos once
// (shape, colors, label text, promo stickers) and compare every scene image with the product photo before it becomes
// a clip (doc 3.1, 3.3).
import { askJSON } from './brain.js';

const NOTES_SYSTEM = 'You inspect product photos from an online shop. Answer JSON only. For each photo say whether it is usable as a clean reference: false when it has a price tag, discount badge, sale sticker, shop logo overlay, big promo text or is a collage. Describe the product itself (not the background) from the clearest photo, in short English phrases: shape, exact colors, material look, how many items, the exact readable label text (or ""), size compared with a hand. details: the parts you can SEE and how it closes or fastens (e.g. "snap buttons down the front, hood with drawstring, no pockets"). absent: parts that products of this kind often have but THIS one does not, judged only from the photos (e.g. a raincoat closed with snap buttons: "zipper"; a poncho: "sleeves"); "" when you cannot tell. Never guess a part you cannot see.';

/** photos: [dataUrl] (max 4) → { photos: [{ i, clean, why }], notes: { shape, colors, material, count, label, scale, details, absent } } */
export async function readPhotos(settings, photos, log) {
  const r = await askJSON(settings, {
    system: NOTES_SYSTEM,
    user: { photos: photos.length, return: '{"photos":[{"i":1,"clean":true,"why":""}],"notes":{"shape":"","colors":"","material":"","count":"","label":"","scale":"","details":"","absent":""}}' },
    images: photos.slice(0, 4), maxTokens: 900, log
  });
  const d = r.data || {};
  if (d.error === 'missing_images') throw new Error('otak teks hanya melihat ' + (Number(d.seen) || 0) + ' dari ' + Math.min(4, photos.length) + ' foto');
  return { photos: Array.isArray(d.photos) ? d.photos : [], notes: d.notes || {} };
}

const CMP_SYSTEM = 'You compare two images. Image 1 = the real product photo from the shop. Image 2 = a generated scene that must show the SAME product. Judge only the product, not the background or hands. A part on the product in image 2 that image 1 does not have (a zipper, buttons, pockets, a hood, sleeves, straps), or a part of image 1 missing in image 2, makes it a different product. Answer JSON only.';

const CMP_SHEET = 'You compare two images. Image 1 = the real product photo from the shop. Image 2 = a storyboard sheet: a title, chips and several numbered panels, each a photo of one moment of a video about that product. Judge only the product inside the panels, not the layout, text, background or hands. Answer JSON only.';

/**
 * → { verdict: 'lolos'|'ragu'|'gagal', checks: [{ k, ok, note }] }
 * gagal = shape, color, label text or count differs; ragu = only light/angle makes it unsure.
 */
export async function compareScene(settings, productDataUrl, sceneDataUrl, log, opts) {
  // a storyboard sheet shows the product once in every panel: the count is per panel, and small panels are judged
  // by shape and color (tiny label text cannot be read there)
  const sheet = !!(opts && opts.sheet);
  const r = await askJSON(settings, {
    system: sheet ? CMP_SHEET : CMP_SYSTEM,
    user: sheet
      ? { checks: ['Bentuk', 'Warna', 'Jumlah', 'Ukuran'], rule: 'Image 2 is a storyboard sheet with several panels. verdict "gagal" only when the product in the panels has a different shape or colors than the photo, or a panel shows a different product or several copies of it; the product appearing once in each panel is correct. Small label text that cannot be read is fine. "ragu" when the panels are too small to tell; else "lolos". note: short Indonesian phrase.', return: '{"verdict":"lolos","checks":[{"k":"Bentuk","ok":true,"note":""}]}' }
      : { checks: ['Bentuk', 'Warna', 'Detail', 'Label', 'Jumlah', 'Ukuran'], rule: 'Detail = the parts and the way it closes (zipper, buttons, snaps, pockets, hood, sleeves, straps) are the same as in image 1. verdict "gagal" when the shape, colors, parts, readable label text or the number of items differ; "ragu" when only light or angle makes it hard to tell; else "lolos". note: short Indonesian phrase.', return: '{"verdict":"lolos","checks":[{"k":"Bentuk","ok":true,"note":""}]}' },
    images: [productDataUrl, sceneDataUrl], requireImages: true, maxTokens: 600, log
  });
  const d = r.data || {};
  // the brain did not get both images (ChatGPT web attaches them one by one): no verdict, the image is not made again
  if (d.error === 'missing_images') throw new Error('otak teks hanya melihat ' + (Number(d.seen) || 0) + ' dari 2 gambar');
  const verdict = ['lolos', 'ragu', 'gagal'].includes(d.verdict) ? d.verdict : 'ragu';
  const checks = Array.isArray(d.checks) ? d.checks.map((c) => ({ k: String(c.k || ''), ok: c.ok !== false, note: String(c.note || '') })) : [];
  // a failed single check is a failed scene, whatever the overall word says
  return { verdict: checks.some((c) => !c.ok) && verdict === 'lolos' ? 'gagal' : verdict, checks };
}
