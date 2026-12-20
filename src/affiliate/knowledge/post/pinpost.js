// Adopted from Affiauto v07.1 pinpost.js: captions, titles, schedule rules and error advice. The Chrome storage /
// permission parts and the extension port upload are left out (Flowpilot drives the pages itself: src/affiliate/posting.ts).
// Posting finished videos to Pinterest through its "Buat Pin" page (id.pinterest.com/pin-creation-tool/), the way a
// person does it: the buyer's own Pinterest login in this browser, no API key, no developer app, no token.
// Three ways: Jadwalkan ("Publikasikan nanti": Pinterest publishes it, the laptop may be off), Posting langsung
// (Terbitkan), Draf (everything filled, not published: the page keeps it under Draf, publish it there by hand).
// The Pin's link is the affiliate link (clickable on Pinterest). The board is chosen by name.
// The page is driven by src/content/pinterest/pinterest-content.js; the video file goes over the port in base64 chunks.

import { planTimes as fbPlanTimes } from './fbpost.js';

export const UPLOAD_URL = 'https://id.pinterest.com/pin-creation-tool/';
export const PIN_ORIGINS = ['https://*.pinterest.com/*'];
// "Publikasikan nanti": a margin for the upload; the time list has 30-minute steps; at most 14 days ahead
export const MIN_AHEAD_MIN = 30;
export const MAX_AHEAD_DAYS = 14;
export const PAUSE_SEC = [40, 90];
const KEY = 'pinPost';
const CHUNK = 3 * 256 * 1024;

const empty = () => ({ posts: {}, plan: null, titles: {}, captions: {}, boards: [] });


export const round30 = (ms) => Math.ceil(ms / 1800000) * 1800000;
export function planTimes(n, start, gapMin, perDay) { return fbPlanTimes(n, round30(start), Math.max(30, Math.round((Number(gapMin) || 60) / 30) * 30), perDay).map(round30); }

export function checkTime(at, now) {
  const n = now || Date.now();
  if (at < n + MIN_AHEAD_MIN * 60000) throw new Error('Jadwal Pinterest minimal ' + MIN_AHEAD_MIN + ' menit dari sekarang');
  if (at > n + MAX_AHEAD_DAYS * 86400000) throw new Error('Jadwal Pinterest maksimal ' + MAX_AHEAD_DAYS + ' hari ke depan');
  return true;
}

/** belum / proses / terjadwal / draf / tayang / gagal (a draft sits in Pinterest's Draf list: never sent twice) */
export function stateOf(p, now) {
  if (!p) return 'belum';
  if (p.state === 'gagal') return 'gagal';
  if (p.state === 'diupload') return 'proses';
  if (p.state === 'draf') return 'draf';
  if (p.state === 'diposting') return 'tayang';
  if (p.state === 'terjadwal') return p.at <= (now || Date.now()) ? 'tayang' : 'terjadwal';
  return 'belum';
}

const noLinks = (t) => String(t || '').replace(/https?:\/\/\S+/g, '');

/** Title: the caption's first line without hashtags and links, at most 100 characters (Pinterest's limit). */
export function pinTitle(text, fallback) {
  const first = String(text || '').split('\n').map((l) => noLinks(l).replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim()).find(Boolean) || String(fallback || '').trim() || 'Video';
  return first.length > 100 ? first.slice(0, 100).replace(/\s+\S*$/, '') : first;
}

/** Description: the caption without links (the link goes in the Pin's own link field), at most 500 characters. */
export function pinDescription(text) {
  const t = noLinks(text).split('\n').map((l) => l.replace(/[ \t]+$/g, '')).filter((l) => !/^(cek produknya di sini|link|beli di sini)\s*:?\s*$/i.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 500 ? t.slice(0, 500).replace(/\s+\S*$/, '') : t;
}

/** The affiliate link for the Pin's link field: the video's own link, else the first link in the caption. */
export function pinLink(item, caption) {
  const own = String((item && item.link) || '').trim();
  if (/^https?:\/\//i.test(own)) return own;
  const m = /https?:\/\/\S+/.exec(String(caption || ''));
  return m ? m[0].replace(/[),.]+$/, '') : '';
}

/** What to do about an error, for the card under the video. */
export function explainError(msg) {
  const m = String(msg || '');
  if (/Login dulu/i.test(m)) return 'Login sendiri di tab Pinterest yang terbuka (Affiauto tidak mengisi password), lalu ulangi.';
  if (/papan/i.test(m)) return 'Tulis nama papan persis seperti di Pinterest (atau klik Ambil daftar papan), lalu ulangi.';
  if (/tautan/i.test(m)) return 'Pinterest tidak menerima link ini. Coba link produk yang panjang (bukan link pendek), atau kosongkan link di kartunya.';
  if (/membatasi|batas|limit/i.test(m)) return 'Pinterest membatasi sementara. Tunggu beberapa jam lalu ulangi dengan lebih sedikit video.';
  if (/tidak ketemu|tidak bisa dipilih|tidak masuk/i.test(m)) return 'Tampilan Pinterest mungkin berubah. Klik "Salin diagnosa halaman" lalu kirim ke dukungan. Sementara itu video bisa diupload manual.';
  if (/belum selesai|gagal mengunggah|menolak videonya/i.test(m)) return 'Internet lambat atau video terlalu besar/panjang. Ulangi saat koneksi stabil.';
  return 'Cek profil Pinterest → Pin dan Draf, lalu ulangi video ini.';
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };


export const PIN_MODES = [['schedule', 'Jadwalkan'], ['now', 'Posting langsung'], ['draft', 'Draf']];
export const STEP_TEXT = { file: 'memasukkan video', details: 'judul, deskripsi & link', board: 'memilih papan', upload: 'upload ke Pinterest', schedule: 'memilih tanggal & jam', finish: 'menerbitkan' };
