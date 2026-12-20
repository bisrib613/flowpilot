// Adopted from Affiauto v07.1 render.js: the screen text, subtitle, watermark, moving photo and end card drawn on a
// canvas as transparent PNG / still frames (the Flowpilot render lays them over the clips with native ffmpeg,
// render/merge.ts). Only the font address changed.

export const W = 1080, H = 1920;

// areas the app's own buttons and caption cover, in px of a 1080×1920 frame (measured from screenshots of each app,
// rounded up): text never goes there
export const SAFE = {
  tiktok: { top: 160, right: 150, bottom: 430, left: 60 },
  reels: { top: 220, right: 130, bottom: 400, left: 60 },
  shorts: { top: 170, right: 130, bottom: 380, left: 60 },
  shopee: { top: 190, right: 140, bottom: 420, left: 60 }
};

let fontReady = null;
function loadFont() {
  if (!fontReady) {
    fontReady = (async () => {
      try {
        for (const [w, file] of [[800, 'rubik-latin-700-normal.woff2'], [500, 'rubik-latin-500-normal.woff2']]) {
          const face = new FontFace('AffRubik', 'url(/fonts/affiliate/' + file + ')', { weight: String(w) });
          document.fonts.add(await face.load());
        }
      } catch (e) { /* the system font draws instead */ }
    })();
  }
  return fontReady;
}

const canvas = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
const toPng = (c) => new Promise((res) => c.toBlob(res, 'image/png'));

function wrap(ctx, text, maxW) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Caption styles (Pengaturan → Caption video): caption hook (the 2–4 word label on top) and caption talking (the spoken
// words at the bottom), each drawn one of these ways. The first of each list is the default.
export const HOOK_STYLES = [['label', 'Label tebal'], ['putih', 'Kotak putih'], ['gelap', 'Kotak gelap'], ['garis', 'Teks bergaris'], ['stabilo', 'Stabilo']];
export const TALK_STYLES = [['garis', 'Putih bergaris'], ['kotak', 'Kotak hitam'], ['putih', 'Kotak putih'], ['kuning', 'Teks kuning'], ['tebal', 'Tebal besar']];
const known = (list, v) => (list.some(([k]) => k === v) ? v : list[0][0]);

/** One line box per text line (centred), for styles that sit a background behind each line. */
function lineBoxes(ctx, lines, cx, y0, step, padX, padY, r, fill) {
  ctx.fillStyle = fill;
  lines.forEach((l, i) => { const w = ctx.measureText(l).width; roundRect(ctx, cx - w / 2 - padX, y0 + i * step - padY, w + padX * 2, step - (step > 70 ? 8 : 4) + padY, r); ctx.fill(); });
}

function drawHook(ctx, text, z, maxW, st) {
  const kind = known(HOOK_STYLES, st.hook);
  const big = kind === 'garis';
  ctx.font = '800 ' + (big ? 86 : 76) + 'px AffRubik, Rubik, sans-serif';
  const step = big ? 100 : 92;
  const lines = wrap(ctx, text, maxW - 60).slice(0, 2);
  const lw = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const bw = lw + 64, bh = lines.length * step + 36;
  const cx = z.left + (W - z.left - z.right) / 2;
  const x = Math.round(cx - bw / 2), y = z.top + 90;
  ctx.textBaseline = 'top'; ctx.textAlign = 'center'; ctx.lineJoin = 'round';
  if (kind === 'label') {
    ctx.fillStyle = st.ink; roundRect(ctx, x + 10, y + 10, bw, bh, 22); ctx.fill();
    ctx.fillStyle = st.accent; roundRect(ctx, x, y, bw, bh, 22); ctx.fill();
    ctx.lineWidth = 7; ctx.strokeStyle = st.ink; ctx.stroke();
    ctx.fillStyle = st.ink;
  } else if (kind === 'putih' || kind === 'gelap') {
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.28)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8;
    ctx.fillStyle = kind === 'putih' ? '#FFFFFF' : 'rgba(12,12,12,.78)'; roundRect(ctx, x, y, bw, bh, 30); ctx.fill(); ctx.restore();
    ctx.fillStyle = kind === 'putih' ? '#111111' : '#FFFFFF';
  } else if (kind === 'stabilo') {
    lineBoxes(ctx, lines, cx, y + 18, step, 26, 10, 10, st.accent);
    ctx.fillStyle = st.ink;
  } else { // garis: no box, white letters with a thick black edge
    lines.forEach((l, i) => { ctx.lineWidth = 16; ctx.strokeStyle = '#000000'; ctx.strokeText(l, cx, y + 18 + i * step); });
    ctx.fillStyle = '#FFFFFF';
  }
  lines.forEach((l, i) => ctx.fillText(l, cx, y + (kind === 'label' || kind === 'putih' || kind === 'gelap' ? 22 : 18) + i * step));
}

function drawTalk(ctx, text, z, maxW, st) {
  const kind = known(TALK_STYLES, st.talk);
  const size = kind === 'tebal' ? 58 : 50, step = kind === 'tebal' ? 72 : 64;
  ctx.font = (kind === 'tebal' || kind === 'kuning' ? '800 ' : kind === 'garis' ? '500 ' : '600 ') + size + 'px AffRubik, Rubik, sans-serif';
  const lines = wrap(ctx, text, maxW - (kind === 'kotak' || kind === 'putih' ? 40 : 0)).slice(0, 3);
  const yb = H - z.bottom - 40 - lines.length * step;
  const cx = z.left + (W - z.left - z.right) / 2;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
  if (kind === 'kotak' || kind === 'putih') {
    lineBoxes(ctx, lines, cx, yb, step, 20, 6, 12, kind === 'kotak' ? 'rgba(0,0,0,.72)' : '#FFFFFF');
    ctx.fillStyle = kind === 'kotak' ? '#FFFFFF' : '#111111';
    lines.forEach((l, i) => ctx.fillText(l, cx, yb + i * step));
    return;
  }
  lines.forEach((l, i) => {
    ctx.lineWidth = kind === 'garis' ? 10 : 12; ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.strokeText(l, cx, yb + i * step);
    ctx.fillStyle = kind === 'kuning' ? '#FFE14D' : '#FFFFFF'; ctx.fillText(l, cx, yb + i * step);
  });
}

/**
 * Transparent PNG with the scene's screen text (big label, top third, inside the safe zone) and optionally the VO as
 * a subtitle (above the app's caption area). style: { accent, ink, hook: HOOK_STYLES key, talk: TALK_STYLES key }
 */
export async function overlayPng(screenText, subtitle, platform, style) {
  await loadFont();
  const z = SAFE[platform] || SAFE.tiktok;
  const st = Object.assign({ accent: '#FFD25A', ink: '#111111' }, style || {});
  const c = canvas(); const ctx = c.getContext('2d');
  const maxW = W - z.left - z.right - 40;
  if (screenText) drawHook(ctx, screenText, z, maxW, st);
  if (subtitle) drawTalk(ctx, subtitle, z, maxW, st);
  return toPng(c);
}

async function bitmap(blob) { return createImageBitmap(blob); }

// ---------- watermark: text and/or a PNG logo, on every frame of the final video ----------
export const WM_POS = [['tl', 'Kiri atas'], ['tc', 'Tengah atas'], ['tr', 'Kanan atas'], ['ml', 'Kiri tengah'], ['mc', 'Tengah'], ['mr', 'Kanan tengah'], ['bl', 'Kiri bawah'], ['bc', 'Tengah bawah'], ['br', 'Kanan bawah']];
export const WM_BG = [['none', 'Tanpa latar'], ['dark', 'Latar gelap'], ['light', 'Latar terang']];

/** Watermark settings → what watermarkPng draws, or null when it is off or empty. */
export function wmFrom(s) {
  if (!s || !s.wmOn) return null;
  const text = String(s.wmText || '').trim().slice(0, 40);
  if (!text && !s.wmLogo) return null;
  return {
    text, logo: s.wmLogo || '', pos: WM_POS.some((p) => p[0] === s.wmPos) ? s.wmPos : 'tr',
    size: Math.max(6, Math.min(50, Number(s.wmSize) || 18)), opacity: Math.max(10, Math.min(100, Number(s.wmOpacity) || 70)) / 100,
    bg: WM_BG.some((b) => b[0] === s.wmBg) ? s.wmBg : 'none'
  };
}

async function logoBitmap(logo) {
  if (!logo) return null;
  try { return await createImageBitmap(typeof logo === 'string' ? await (await fetch(logo)).blob() : logo); } catch (e) { return null; }
}

/**
 * Where the watermark box goes inside the app's safe zone. Top row: above the screen text (it starts 90 px under the
 * safe top), so a box there is kept low; bottom row: above the subtitles when they are on.
 */
export function wmPlace(pos, w, h, platform, o = {}) {
  const z = SAFE[platform] || SAFE.tiktok;
  const col = pos[1], row = pos[0];
  const x = col === 'l' ? z.left : col === 'r' ? W - z.right - w : Math.round(z.left + (W - z.left - z.right - w) / 2);
  const y = row === 't' ? z.top : row === 'm' ? Math.round((H - h) / 2) : H - z.bottom - (o.subtitles ? 250 : 30) - h;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * Transparent 1080×1920 PNG with the watermark. wm = wmFrom(settings); o = { platform, subtitles, screenText }
 * size = % of the frame width the widest part takes; opacity 0.1–1; bg none | dark | light (a rounded plate behind).
 * → { png: Blob, box: { x, y, w, h } }
 */
export async function watermarkPng(wm, o = {}) {
  await loadFont();
  const logo = await logoBitmap(wm.logo);
  const m = document.createElement('canvas').getContext('2d');
  let target = W * wm.size / 100;
  const layout = (tw) => {
    let fs = 0, textW = 0;
    if (wm.text) {
      fs = 100; m.font = '800 ' + fs + 'px AffRubik, Rubik, sans-serif';
      fs = Math.max(22, Math.min(140, Math.floor(fs * tw / Math.max(1, m.measureText(wm.text).width))));
      m.font = '800 ' + fs + 'px AffRubik, Rubik, sans-serif'; textW = m.measureText(wm.text).width;
    }
    let lw = 0, lh = 0;
    if (logo) { lw = tw; lh = logo.height * (lw / Math.max(1, logo.width)); if (lh > tw * 1.2) { lh = tw * 1.2; lw = logo.width * (lh / Math.max(1, logo.height)); } if (wm.text) { lw *= 0.8; lh *= 0.8; } }
    const gap = logo && wm.text ? Math.round(fs * 0.25) : 0;
    const pad = wm.bg === 'none' ? 6 : Math.round(Math.max(14, (fs || lh / 4) * 0.35));
    return { fs, textW, lw, lh, gap, pad, w: Math.max(textW, lw) + pad * 2, h: lh + gap + (wm.text ? fs * 1.15 : 0) + pad * 2 };
  };
  let L = layout(target);
  // a top-row watermark stays above the screen text (which starts 90 px under the safe top)
  if (wm.pos[0] === 't' && o.screenText && L.h > 86) { target *= 86 / L.h; L = layout(target); }
  const box = wmPlace(wm.pos, L.w, L.h, o.platform, o);
  const layer = canvas(); const ctx = layer.getContext('2d');
  if (wm.bg !== 'none') { ctx.fillStyle = wm.bg === 'dark' ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.8)'; roundRect(ctx, box.x, box.y, box.w, box.h, Math.min(28, box.h / 2)); ctx.fill(); }
  let y = box.y + L.pad;
  if (logo) { ctx.drawImage(logo, box.x + (box.w - L.lw) / 2, y, L.lw, L.lh); y += L.lh + L.gap; }
  if (wm.text) {
    ctx.font = '800 ' + L.fs + 'px AffRubik, Rubik, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
    const cx = box.x + box.w / 2;
    if (wm.bg === 'light') { ctx.fillStyle = '#111111'; ctx.fillText(wm.text, cx, y + L.fs * 0.06); }
    else { ctx.lineWidth = Math.max(4, L.fs * 0.12); ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.strokeText(wm.text, cx, y + L.fs * 0.06); ctx.fillStyle = '#FFFFFF'; ctx.fillText(wm.text, cx, y + L.fs * 0.06); }
  }
  // the whole watermark (plate included) at the chosen opacity
  const c = canvas(); const out = c.getContext('2d');
  out.globalAlpha = wm.opacity; out.drawImage(layer, 0, 0);
  return { png: await toPng(c), box };
}

/** A real product photo filling a 9:16 frame: blurred copy behind, the whole photo in front (never cropped). */
export async function photoFrame(photoBlob) {
  const img = await bitmap(photoBlob);
  const c = canvas(); const ctx = c.getContext('2d');
  const cover = Math.max(W / img.width, H / img.height);
  ctx.filter = 'blur(40px) brightness(.8)';
  ctx.drawImage(img, (W - img.width * cover) / 2, (H - img.height * cover) / 2, img.width * cover, img.height * cover);
  ctx.filter = 'none';
  const fit = Math.min((W - 120) / img.width, (H * 0.62) / img.height);
  const w = img.width * fit, h = img.height * fit;
  const x = (W - w) / 2, y = (H - h) / 2 - 80;
  ctx.fillStyle = '#FFFFFF'; roundRect(ctx, x - 14, y - 14, w + 28, h + 28, 34); ctx.fill();
  ctx.save(); roundRect(ctx, x, y, w, h, 24); ctx.clip(); ctx.drawImage(img, x, y, w, h); ctx.restore();
  return toPng(c);
}

/** End card: the real photo plus the written CTA (doc 7); the product here is always exactly the shop's photo. */
export async function endCard(photoBlob, cta, platform, style) {
  await loadFont();
  const base = await bitmap(await photoFrame(photoBlob));
  const z = SAFE[platform] || SAFE.tiktok;
  const st = Object.assign({ accent: '#FFD25A', ink: '#111111' }, style || {});
  const c = canvas(); const ctx = c.getContext('2d');
  ctx.drawImage(base, 0, 0);
  ctx.font = '800 64px AffRubik, Rubik, sans-serif';
  const lines = wrap(ctx, cta, W - z.left - z.right - 120).slice(0, 2);
  const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 70, bh = lines.length * 80 + 40;
  const x = (W - bw) / 2, y = H - z.bottom - bh - 30;
  ctx.fillStyle = st.ink; roundRect(ctx, x + 10, y + 10, bw, bh, 24); ctx.fill();
  ctx.fillStyle = st.accent; roundRect(ctx, x, y, bw, bh, 24); ctx.fill(); ctx.lineWidth = 7; ctx.strokeStyle = st.ink; ctx.stroke();
  ctx.fillStyle = st.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y + 22 + i * 80));
  return toPng(c);
}

/**
 * clips: [{ n, video|photo, vo, screen, subtitleText, planned, shots? }] in order; endCard: { photo, cta } | null
 * shots (storyboard parts): [{ a, b, screen, subtitleText }], seconds inside the clip (b null = to the end): one
 * screen text/subtitle per shot, each shown only during its own time; span = the planned part length those times refer
 * to (scaled to the real clip length in merge.js)
 * opts: { platform, subtitles, audioMode, fit, square, style, wm, screenText, onProgress } — wm = wmFrom(settings) or null
 */
