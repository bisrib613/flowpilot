// Adopted from Affiauto v07.1 ttpost.js: captions, titles, schedule rules and error advice. The Chrome storage /
// permission parts and the extension port upload are left out (Flowpilot drives the pages itself: src/affiliate/posting.ts).
// Posting finished videos to TikTok through the TikTok Studio web page (www.tiktok.com/tiktokstudio/upload), the
// way a person does it: the buyer's own TikTok login in this browser, no developer app, no token.
// Three ways: Jadwalkan (TikTok's own schedule, up to 10 days ahead; TikTok publishes it, the laptop may be off),
// Simpan draf (the video waits in TikTok Studio → Drafts), Posting sekarang.
// The page is driven by src/content/tiktok/tiktok-content.js; the video file goes over the port in base64 chunks.

import { planTimes as fbPlanTimes } from './fbpost.js';

export const UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload?from=webapp';
export const TT_ORIGINS = ['https://www.tiktok.com/*'];
// TikTok's schedule: at least 15 minutes ahead (a margin for the upload itself), at most 10 days
export const MIN_AHEAD_MIN = 20;
export const MAX_AHEAD_DAYS = 10;
// a pause between two uploads, so TikTok does not see a burst (seconds, random in this range)
export const PAUSE_SEC = [25, 55];
const KEY = 'ttPost';
const CHUNK = 3 * 256 * 1024; // a multiple of 3, so each base64 piece decodes on its own



/** TikTok's time picker has 5-minute steps: every planned time is rounded up to the next 5 minutes. */
export const round5 = (ms) => Math.ceil(ms / 300000) * 300000;
export function planTimes(n, start, gapMin, perDay) { return fbPlanTimes(n, round5(start), Math.max(5, Math.round((Number(gapMin) || 60) / 5) * 5), perDay).map(round5); }

export function checkTime(at, now) {
  const n = now || Date.now();
  if (at < n + MIN_AHEAD_MIN * 60000) throw new Error('Jadwal TikTok minimal ' + MIN_AHEAD_MIN + ' menit dari sekarang');
  if (at > n + MAX_AHEAD_DAYS * 86400000) throw new Error('Jadwal TikTok maksimal ' + MAX_AHEAD_DAYS + ' hari ke depan');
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

/** TikTok caption: at most 2200 characters; links are not clickable on TikTok, so they are taken out. */
const TT_DROP = /^(beli di sini|beli kat sini|get it here)\b|bawah video|under this video|keranjang oranye|beg oren|link affiliate|affiliate link|as an amazon associate/i;
const BARE_LINK = /\b(?:www\.)?(?:s\.)?(?:shopee\.[a-z.]+|shope\.ee|tokopedia\.(?:com|link)|tk\.tokopedia\.com|lazada\.[a-z.]+|amzn\.(?:to|asia)|amazon\.[a-z.]+|vt\.tiktok\.com|bit\.ly|s\.id)\/\S*/gi;
/** TikTok caption: no link at all (links in a TikTok caption cannot be clicked and can get a video limited). */
export function tiktokCaption(text) {
  const t = String(text || '').split('\n').filter((l) => !TT_DROP.test(l.trim())).join('\n').replace(/https?:\/\/\S+/g, '').replace(BARE_LINK, '').replace(/ {2,}/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > 2200 ? t.slice(0, 2200).replace(/\s+\S*$/, '') : t;
}

/** What to do about an error, for the card under the video. */
export function explainError(msg) {
  const m = String(msg || '');
  if (/Login dulu/i.test(m)) return 'Buka tab TikTok yang terbuka, login dengan akun TikTok Anda, lalu ulangi.';
  if (/Keranjang kuning tidak terpasang/i.test(m)) return 'TikTok tidak menempelkan produknya setelah Add (koneksi lambat atau produk sedang ditinjau). Ulangi upload video ini; kalau tetap gagal, cek produknya masih Active di Etalase.';
  if (/tidak ada di Etalase/i.test(m)) return 'Tambahkan produk ini ke Etalase TikTok (TikTok Shop / Affiliate → Etalase), lalu ulangi. Nama produk di Etalase harus mirip nama produk videonya.';
  if (/Etalase/i.test(m)) return 'Akun TikTok ini perlu akses TikTok Shop atau Affiliate untuk memasang keranjang kuning. Matikan "Pasang keranjang kuning" kalau belum punya.';
  if (/Sound/.test(m) && /tidak ditemukan/.test(m)) return 'Ganti kata kunci sound, atau matikan "Cari sound sendiri" supaya Affiauto memakai sound viral acak.';
  if (/tidak ketemu|tidak bisa dipilih|tidak masuk/i.test(m)) return 'Tampilan TikTok Studio mungkin berubah. Kirim log dukungan (Pengaturan → Dukungan) supaya Affiauto diperbaiki. Sementara itu video bisa diupload manual.';
  if (/menolak|terlalu sering|too many/i.test(m)) return 'TikTok membatasi upload. Tunggu beberapa jam lalu ulangi dengan lebih sedikit video.';
  if (/belum selesai/i.test(m)) return 'Internet lambat atau video besar. Ulangi saat koneksi lebih stabil.';
  return 'Cek tab TikTok Studio, lalu ulangi video ini.';
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };



/** "Rp105.595" → 105595 (0 when there is no number). */
export const priceNum = (t) => Number(String(t || '').replace(/[^\d]/g, '')) || 0;

// "Who can see this post" on TikTok; a private (Only you) video cannot be scheduled (TikTok's own rule)
export const PRIVACY = [['everyone', 'Semua orang'], ['friends', 'Teman'], ['self', 'Hanya saya']];
export const STEP_TEXT = { file: 'memasukkan video', upload: 'upload ke TikTok', sound: 'memilih sound', caption: 'menulis caption', product: 'memasang keranjang kuning', labels: 'menyalakan label AI & disclose', showcase: 'membaca Etalase', schedule: 'memilih tanggal & jam', finish: 'menyimpan' };
// the sound when "Cari sound sendiri" is off: TikTok's search for this, one of the first results at random
export const GENERAL_SOUND = 'sound viral';
/** The sound part of a job from the plan: null (off), the user's sound (first result) or "sound viral" (random). */
export function soundJob(plan) {
  if (!plan || !plan.sound) return null;
  const q = String(plan.soundQuery || '').trim();
  return plan.soundOwn && q ? { query: q, random: false } : { query: GENERAL_SOUND, random: true };
}
