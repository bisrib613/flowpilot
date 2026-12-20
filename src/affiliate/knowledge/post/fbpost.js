// Adopted from Affiauto v07.1 fbpost.js: captions, titles, schedule rules and error advice. The Chrome storage /
// permission parts and the extension port upload are left out (Flowpilot drives the pages itself: src/affiliate/posting.ts).
// Posting finished videos to a Facebook Page (fanspage) as Reels through the official Graph API.
// A personal profile cannot be posted to by any app (Meta closed it in 2018): only Pages.
// The user brings an access token from their own Meta app (Development mode is enough for their own Pages):
// Graph API Explorer → permissions pages_show_list, pages_read_engagement, pages_manage_posts → user token.
// With the app's ID and secret the token is made long-lived once (the secret is used for that one call and never
// stored); a Page token taken from a long-lived user token does not expire.
// Reels upload (3 steps): start → binary upload to rupload.facebook.com → finish (PUBLISHED or SCHEDULED).
// Facebook itself publishes a scheduled Reel at its time: the browser does not need to stay open.

export const GRAPH_VERSION = 'v23.0';
const GRAPH = 'https://graph.facebook.com/' + GRAPH_VERSION;
const RUPLOAD = 'https://rupload.facebook.com/video-upload/' + GRAPH_VERSION;
export const FB_ORIGINS = ['https://graph.facebook.com/*', 'https://rupload.facebook.com/*'];
export const PERMISSIONS = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];
// a scheduled time must be some minutes ahead and not too far away (Facebook refuses both)
export const MIN_AHEAD_MIN = 15;
export const MAX_AHEAD_DAYS = 29;
const KEY = 'fbPost';

const fetchFn = (...a) => (globalThis.__fbFetch || fetch)(...a);

async function call(url, init) {
  let res;
  try { res = await fetchFn(url, init); } catch (e) { throw new Error('Facebook tidak bisa dihubungi: ' + e.message); }
  const text = await res.text();
  let j = null;
  try { j = JSON.parse(text); } catch (e) { /* not JSON */ }
  if (!res.ok || (j && j.error)) {
    const err = (j && j.error) || {};
    const msg = err.message || text.slice(0, 200) || ('HTTP ' + res.status);
    const e = new Error(/expired|session has expired/i.test(msg) ? 'Token Facebook sudah kedaluwarsa. Ambil token baru lalu hubungkan lagi.' : /permission|not authorized|\(#200\)|\(#10\)/i.test(msg) ? 'Izin kurang: token harus punya ' + PERMISSIONS.join(', ') + '. (' + msg + ')' : 'Facebook: ' + msg);
    e.code = err.code; e.status = res.status;
    throw e;
  }
  return j || {};
}
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
const get = (path, params) => call(GRAPH + path + '?' + qs(params), { method: 'GET' });
const post = (path, params) => call(GRAPH + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: qs(params) });





/**
 * Where a post stands now, for the screen: 'belum' (never sent), 'terjadwal' (waiting for its time), 'tayang' (live:
 * posted now, or its scheduled time has passed, or Facebook said so), 'gagal', 'proses' (being uploaded).
 */
export function stateOf(p, now) {
  if (!p) return 'belum';
  if (p.state === 'gagal') return 'gagal';
  if (p.state === 'diupload') return 'proses';
  if (p.live || p.state === 'diposting') return 'tayang';
  if (p.state === 'terjadwal') return p.at <= (now || Date.now()) ? 'tayang' : 'terjadwal';
  return 'belum';
}
/** The Reel's public link. */
export const reelUrl = (videoId) => (videoId ? 'https://www.facebook.com/reel/' + videoId : '');
/** "dalam 2 jam 5 mnt" / "5 mnt lalu" */
export function untilText(at, now) {
  const d = Math.round((at - (now || Date.now())) / 60000);
  const a = Math.abs(d);
  const t = a >= 1440 ? Math.floor(a / 1440) + ' hari' + (a % 1440 >= 60 ? ' ' + Math.floor((a % 1440) / 60) + ' jam' : '') : a >= 60 ? Math.floor(a / 60) + ' jam' + (a % 60 ? ' ' + (a % 60) + ' mnt' : '') : a + ' mnt';
  return d >= 0 ? 'dalam ' + t : t + ' lalu';
}


/** A Graph error in plain words with what to do about it (codes from Meta's error reference). */
export function explainError(e) {
  const code = Number(e && e.code), msg = String((e && e.message) || '');
  if (/tidak bisa dihubungi/.test(msg)) return { why: 'Facebook tidak bisa dihubungi dari browser ini.', fix: 'Cek internet, matikan VPN/pemblokir iklan untuk facebook.com, lalu cek lagi.' };
  if (code === 190 || /kedaluwarsa|expired|session|invalid oauth|access token/i.test(msg)) return { why: 'Token tidak berlaku lagi (kedaluwarsa, dicabut, atau password/keamanan akun berubah).', fix: 'Ambil token baru di Graph API Explorer (tutorial langkah 11–14), lalu Putuskan dan hubungkan ulang. Isi App ID + App Secret supaya token tahan lama.' };
  if (code === 10 || code === 200 || code === 283 || /permission|izin kurang|not authorized/i.test(msg)) return { why: 'Izin app kurang: ' + PERMISSIONS.join(', ') + ' harus dicentang saat Generate Access Token.', fix: 'Di app: Kasus penggunaan → Kelola segala sesuatu di Halaman Anda → Sesuaikan → tambahkan izinnya. Lalu Generate Access Token lagi, pilih halamannya, dan hubungkan ulang.' };
  if (code === 368 || /temporarily blocked|checkpoint|locked|dikunci/i.test(msg)) return { why: 'Akun atau halaman sedang dibatasi Facebook (keamanan atau pelanggaran kebijakan).', fix: 'Buka facebook.com di perangkat yang biasa Anda pakai dan selesaikan pemberitahuan keamanannya. Setelah normal, ambil token baru.' };
  if ([4, 17, 32, 613].includes(code) || /rate|too many|limit/i.test(msg)) return { why: 'Terlalu banyak permintaan ke Facebook dalam waktu singkat.', fix: 'Tunggu 15–60 menit lalu cek lagi. Kurangi jumlah video per sekali posting.' };
  if (code === 100 || /unsupported get request|does not exist|cannot be loaded/i.test(msg)) return { why: 'Halaman tidak ditemukan atau token bukan milik halaman ini.', fix: 'Putuskan, lalu Ambil daftar halaman lagi dan pilih halaman yang benar.' };
  return { why: msg || 'Kesalahan tidak dikenal dari Facebook.', fix: 'Coba lagi beberapa menit lagi. Kalau tetap gagal, ambil token baru dan hubungkan ulang.' };
}


/** A scheduled time Facebook accepts, else a plain reason. */
export function checkTime(at, now) {
  const n = now || Date.now();
  if (at < n + MIN_AHEAD_MIN * 60000) throw new Error('Jadwal minimal ' + MIN_AHEAD_MIN + ' menit dari sekarang');
  if (at > n + MAX_AHEAD_DAYS * 86400000) throw new Error('Jadwal maksimal ' + MAX_AHEAD_DAYS + ' hari ke depan');
  return true;
}

/**
 * The next time a new video can be scheduled: after the last Reel already waiting (plus the gap), never before the plan's
 * start or 20 minutes from now, at most perDay a day (the rest moves to the next day, at the start's hour).
 */
export function nextSlot(posts, plan, now) {
  const n = now || Date.now();
  const gap = Math.max(1, Number(plan.gap) || 180) * 60000;
  const ahead = Object.values(posts || {}).filter((p) => p && p.state === 'terjadwal' && p.at > n).map((p) => p.at).sort((a, b) => a - b);
  let t = Math.max(Number(plan.start) || 0, n + 20 * 60000, ahead.length ? ahead[ahead.length - 1] + gap : 0);
  const perDay = Math.max(1, Number(plan.perDay) || 9999);
  const startH = new Date(Number(plan.start) || t);
  // past midnight after the last waiting Reel: the next day starts at the plan's start hour (no 01:00 posts)
  if (ahead.length && new Date(t).toDateString() !== new Date(ahead[ahead.length - 1]).toDateString()) { const d = new Date(t); d.setHours(startH.getHours(), startH.getMinutes(), 0, 0); if (d.getTime() > t) t = d.getTime(); }
  for (let i = 0; i < 60; i++) {
    const day = new Date(t).toDateString();
    if (ahead.filter((a) => new Date(a).toDateString() === day).length < perDay) return t;
    const d = new Date(t); d.setDate(d.getDate() + 1); d.setHours(startH.getHours(), startH.getMinutes(), 0, 0); t = d.getTime();
  }
  return t;
}

/** Times for n videos: start, then every gap minutes; at most perDay a day (the rest moves to the next day, same hour). */
export function planTimes(n, start, gapMin, perDay) {
  const out = [];
  const gap = Math.max(1, Number(gapMin) || 60) * 60000;
  const cap = Math.max(1, Number(perDay) || 9999);
  let day = 0, k = 0;
  for (let i = 0; i < n; i++) {
    if (k >= cap) { day++; k = 0; }
    out.push(start + day * 86400000 + k * gap);
    k++;
  }
  return out;
}

/**
 * The caption for Facebook from the video's TikTok/Shopee caption: lines about the yellow/orange cart (TikTok/Shopee
 * only) are left out and the affiliate link is added as a line of its own.
 */
export function fbCaption(text, link) {
  const lines = String(text || '').split('\n').filter((l) => !/keranjang (kuning|oranye|orange)|link di bio|klik keranjang|cek keranjang|di keranjang/i.test(l));
  let t = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (link && !t.includes(link)) t = t.replace(/(\n\n#[^\n]*)?$/, (m) => '\n\nCek produknya di sini: ' + link + (m || ''));
  return t.trim();
}

// ---------- saved state: the Page and what was posted ----------
// Several Pages can be connected: st.pages (in order); st.page is always the first one (the "main" Page whose Reel
// link and status the list shows). An older save with only st.page becomes a list of one.
export function normalise(st) {
  const o = Object.assign({ page: null, pages: [], posts: {}, plan: null }, st || {});
  if (!Array.isArray(o.pages) || !o.pages.length) o.pages = o.page ? [o.page] : [];
  o.pages = o.pages.filter((p, i, all) => p && p.id && all.findIndex((q) => q && q.id === p.id) === i);
  o.page = o.pages[0] || null;
  return o;
}

/** Add or remove one Page (toggle). → true when it is connected afterwards. */
export function togglePage(st, p) {
  const o = normalise(st);
  const i = o.pages.findIndex((q) => q.id === p.id);
  if (i >= 0) o.pages.splice(i, 1);
  else o.pages.push({ id: p.id, name: p.name, token: p.token, long: !!p.long, at: Date.now() });
  st.pages = o.pages; st.page = o.pages[0] || null;
  return i < 0;
}
export function dropPage(st, id) { st.pages = normalise(st).pages.filter((q) => q.id !== id); st.page = st.pages[0] || null; }
/** "Toko A" / "Toko A + Toko B" / "Toko A + 2 halaman lain" */
export function pagesLabel(st) {
  const ps = normalise(st).pages;
  return !ps.length ? '' : ps.length === 1 ? ps[0].name : ps.length === 2 ? ps[0].name + ' + ' + ps[1].name : ps[0].name + ' + ' + (ps.length - 1) + ' halaman lain';
}
/** The token of the Page a post went to (the main Page when the post does not say). */
export function tokenFor(st, pageId) { const ps = normalise(st).pages; return ((pageId && ps.find((q) => q.id === pageId)) || ps[0] || {}).token || ''; }

/**
 * One video to every connected Page (each its own Reel, same time). A retry (prev = the earlier record) skips the
 * Pages that already took it. → the record for st.posts[id]: state/at/videoId of the first Page that took it, and
 * pages: [{ id, name, state, at, videoId, error }]; state 'gagal' (with the Pages that failed) when any Page failed.
 */
export async function postToPages(opts) {
  const pages = opts.pages || [];
  const prevPages = ((opts.prev && opts.prev.pages) || (opts.prev && opts.prev.videoId && opts.prev.state !== 'gagal' ? [{ id: opts.prev.page, name: '', state: opts.prev.state, at: opts.prev.at, videoId: opts.prev.videoId }] : [])).filter((q) => q.state !== 'gagal');
  const out = prevPages.slice();
  let firstErr = null;
  for (const p of pages) {
    if (out.some((q) => q.id === p.id)) continue;
    try {
      const r = await postReel({ pageId: p.id, token: p.token, blob: opts.blob, description: opts.description, at: opts.at, onStep: (m) => (opts.onStep || (() => {}))((pages.length > 1 ? p.name + ' · ' : '') + m) });
      out.push({ id: p.id, name: p.name, state: r.state, at: r.at, videoId: r.videoId });
    } catch (e) {
      out.push({ id: p.id, name: p.name, state: 'gagal', error: e.message });
      firstErr = firstErr || e;
      if (/kedaluwarsa|Izin kurang/.test(e.message) && pages.length === 1) break;
    }
  }
  const ok = out.filter((q) => q.state !== 'gagal');
  const fail = out.filter((q) => q.state === 'gagal');
  const main = ok[0];
  const rec = { pages: out, caption: opts.description };
  if (main) Object.assign(rec, { at: main.at, videoId: main.videoId, page: main.id });
  if (fail.length) return Object.assign(rec, { state: 'gagal', at: Date.now(), error: (pages.length > 1 ? 'Gagal di ' + fail.map((q) => q.name).join(', ') + (ok.length ? ' (sudah masuk di ' + ok.map((q) => q.name || 'halaman utama').join(', ') + ', tidak dikirim ulang)' : '') + ': ' : '') + fail[0].error, fix: explainError(firstErr || { message: fail[0].error }).fix, okCount: ok.length });
  return Object.assign(rec, { state: main.state });
}


// ---------- pictures (Post Aff) ----------
/**
 * One picture on a Page. opts: { pageId, token, blob, caption, at (ms, null = now), hidden }
 * hidden = an unpublished, temporary photo nobody sees: only its address is used (Threads takes pictures from an address).
 * A scheduled photo is published by Facebook itself at its time. → { photoId, postId, state, at }
 */
export async function postPhoto(opts) {
  const fd = new FormData();
  fd.append('source', opts.blob, /png/.test(opts.blob.type || '') ? 'post.png' : 'post.jpg');
  fd.append('access_token', opts.token);
  if (opts.caption && !opts.hidden) fd.append('caption', opts.caption);
  if (opts.hidden) { fd.append('published', 'false'); fd.append('temporary', 'true'); }
  else if (opts.at) { fd.append('published', 'false'); fd.append('scheduled_publish_time', String(Math.floor(opts.at / 1000))); }
  const r = await call(GRAPH + '/' + opts.pageId + '/photos', { method: 'POST', body: fd });
  if (!r.id) throw new Error('Facebook tidak menerima gambar');
  return { photoId: String(r.id), postId: String(r.post_id || ''), state: opts.hidden ? 'tersembunyi' : opts.at ? 'terjadwal' : 'diposting', at: opts.at || Date.now() };
}


/** The public address of a photo (largest size). */
export async function photoUrl(photoId, token) {
  const r = await get('/' + photoId, { fields: 'images', access_token: token });
  const best = (r.images || []).slice().sort((a, z) => (z.width || 0) - (a.width || 0))[0];
  if (!best || !best.source) throw new Error('Alamat gambar dari Facebook tidak terbaca');
  return best.source;
}
export const photoPostUrl = (rec) => (rec && (rec.postId || rec.photoId) ? 'https://www.facebook.com/' + (rec.postId || rec.photoId) : '');

/** One picture to every chosen Page (a retry skips the Pages that already took it). → { state, at, pages:[…], error } */
export async function postPhotoToPages(opts) {
  const pages = opts.pages || [];
  const out = ((opts.prev && opts.prev.pages) || []).filter((q) => q.state !== 'gagal');
  for (const p of pages) {
    if (out.some((q) => q.id === p.id)) continue;
    try {
      const r = opts.video ? await postReel({ pageId: p.id, token: p.token, blob: opts.video, description: opts.caption, at: opts.at }).then((x) => Object.assign(x, { postId: x.videoId, reel: true }))
        : opts.blobs && opts.blobs.length > 1 ? await postCarousel({ pageId: p.id, token: p.token, blobs: opts.blobs, caption: opts.caption, at: opts.at })
        : await postPhoto({ pageId: p.id, token: p.token, blob: opts.blob || opts.blobs[0], caption: opts.caption, at: opts.at });
      out.push({ id: p.id, name: p.name, state: r.state, at: r.at, photoId: r.photoId, postId: r.postId });
    } catch (e) { out.push({ id: p.id, name: p.name, state: 'gagal', error: e.message }); }
  }
  const ok = out.filter((q) => q.state !== 'gagal'), fail = out.filter((q) => q.state === 'gagal');
  const rec = { pages: out, at: ok[0] ? ok[0].at : Date.now(), postId: ok[0] ? ok[0].postId : '', photoId: ok[0] ? ok[0].photoId : '', reel: !!opts.video };
  if (fail.length) return Object.assign(rec, { state: 'gagal', error: (pages.length > 1 ? 'Gagal di ' + fail.map((q) => q.name).join(', ') + ': ' : '') + fail[0].error });
  return Object.assign(rec, { state: ok[0] ? ok[0].state : 'gagal' });
}
