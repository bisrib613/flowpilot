// Adopted from Affiauto v07.1 ytpost.js: captions, titles, schedule rules and error advice. The Chrome storage /
// permission parts and the extension port upload are left out (Flowpilot drives the pages itself: src/affiliate/posting.ts).
// Posting finished videos to YouTube through YouTube Studio (studio.youtube.com), the way a person does it: the
// buyer's own YouTube login in this browser, no API key, no OAuth app, no token.
// Three ways: Jadwalkan (YouTube's own schedule; YouTube publishes it, the laptop may be off), Simpan draf (saved as
// Pribadi / Private: only the owner sees it in Studio → Konten, publish it later by hand), Posting langsung (Publik).
// Every video is set "Tidak, video ini tidak dibuat untuk anak-anak". A vertical video up to 3 minutes is a Short.
// The page is driven by src/content/youtube/youtube-content.js; the video file goes over the port in base64 chunks.

import { planTimes as fbPlanTimes } from './fbpost.js';

// www.youtube.com/upload opens YouTube Studio with the upload dialog of the signed-in channel
export const UPLOAD_URL = 'https://www.youtube.com/upload';
export const YT_ORIGINS = ['https://studio.youtube.com/*', 'https://www.youtube.com/*'];
// YouTube's schedule: a margin for the upload and the checks; the time picker has 15-minute steps
export const MIN_AHEAD_MIN = 30;
export const MAX_AHEAD_DAYS = 180;
export const PAUSE_SEC = [20, 45];
const KEY = 'ytPost';
const CHUNK = 3 * 256 * 1024;



export const round15 = (ms) => Math.ceil(ms / 900000) * 900000;
export function planTimes(n, start, gapMin, perDay) { return fbPlanTimes(n, round15(start), Math.max(15, Math.round((Number(gapMin) || 60) / 15) * 15), perDay).map(round15); }

export function checkTime(at, now) {
  const n = now || Date.now();
  if (at < n + MIN_AHEAD_MIN * 60000) throw new Error('Jadwal YouTube minimal ' + MIN_AHEAD_MIN + ' menit dari sekarang');
  if (at > n + MAX_AHEAD_DAYS * 86400000) throw new Error('Jadwal YouTube maksimal ' + MAX_AHEAD_DAYS + ' hari ke depan');
  return true;
}

/** belum / proses / terjadwal / draf / tayang / gagal */
export function stateOf(p, now) {
  if (!p) return 'belum';
  if (p.state === 'gagal') return 'gagal';
  if (p.state === 'diupload') return 'proses';
  if (p.state === 'draf') return 'draf';
  if (p.state === 'diposting') return 'tayang';
  if (p.state === 'terjadwal') return p.at <= (now || Date.now()) ? 'tayang' : 'terjadwal';
  return 'belum';
}

// YouTube refuses "<" and ">" in a title or description
const noAngle = (t) => String(t || '').replace(/[<>]/g, '');

/** Title: the caption's first line without hashtags and links, at most 100 characters (YouTube's limit). */
export function ytTitle(text, fallback) {
  const first = String(text || '').split('\n').map((l) => l.replace(/https?:\/\/\S+/g, '').replace(/#[\p{L}\p{N}_]+/gu, '').replace(/\s+/g, ' ').trim()).find(Boolean) || String(fallback || '').trim() || 'Video';
  const t = noAngle(first);
  return t.length > 100 ? t.slice(0, 100).replace(/\s+\S*$/, '') : t;
}

/** Description: the whole caption (the affiliate link stays: it is clickable under a YouTube video), at most 5000. */
export function ytDescription(text) {
  const t = noAngle(text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 5000 ? t.slice(0, 5000).replace(/\s+\S*$/, '') : t;
}

/** What to do about an error, for the card under the video. */
export function explainError(msg) {
  const m = String(msg || '');
  if (/Login dulu|channel/i.test(m)) return 'Buka tab YouTube Studio yang terbuka, login dan pastikan channel sudah dibuat, lalu ulangi.';
  if (/verifikasi|verify/i.test(m)) return 'YouTube minta verifikasi akun (nomor HP) untuk fitur ini. Selesaikan di YouTube Studio, lalu ulangi.';
  if (/tidak ketemu|tidak bisa dipilih|tidak masuk/i.test(m)) return 'Tampilan YouTube Studio mungkin berubah. Kirim log dukungan (Pengaturan → Dukungan) supaya Affiauto diperbaiki. Sementara itu video bisa diupload manual.';
  if (/batas|limit|terlalu banyak|too many/i.test(m)) return 'YouTube membatasi upload harian. Tunggu sampai besok lalu ulangi dengan lebih sedikit video.';
  if (/belum selesai/i.test(m)) return 'Internet lambat atau video besar. Ulangi saat koneksi lebih stabil.';
  return 'Cek tab YouTube Studio → Konten, lalu ulangi video ini.';
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };


export const YT_MODES = [['schedule', 'Jadwalkan'], ['now', 'Posting langsung'], ['draft', 'Draf (Pribadi)']];
export const STEP_TEXT = { file: 'memasukkan video', upload: 'upload ke YouTube', details: 'judul & deskripsi', kids: 'bukan untuk anak-anak', next: 'langkah berikutnya', visibility: 'visibilitas', schedule: 'memilih tanggal & jam', finish: 'menyimpan' };
