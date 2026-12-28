// Adopted from Affiauto v07.1 fbweb.js: captions, titles, schedule rules and error advice. The Chrome storage /
// permission parts and the extension port upload are left out (Flowpilot drives the pages itself: src/affiliate/posting.ts).
// Posting finished videos to Facebook through the web composer (web.facebook.com/post/create), the way a person does
// it: the user's own Facebook login in this browser (the profile or Page they are acting as), no developer app, no
// token. Each video: put in the video, write the caption, "Tambahkan produk" with the product's affiliate link (for
// accounts in Facebook's affiliate program), then Posting. One video after another with a pause between them.
// The page is driven by src/content/facebook/facebook-content.js; the video file goes over the port in base64 chunks.

export const COMPOSE_URL = 'https://web.facebook.com/post/create';
export const HOME_URL = 'https://web.facebook.com/';
/** The Reels tab of a personal profile from its username (also a pasted profile link, @name or a numeric id). */
export function reelsUrl(user) {
  let u = String(user || '').trim().replace(/^@/, '');
  const m = u.match(/facebook\.com\/(?:profile\.php\?id=(\d+)|([^/?#\s]+))/i);
  if (m) u = m[1] || m[2];
  u = u.replace(/[/?#].*$/, '');
  if (!u || /^(reels?|watch|post|home\.php|profile\.php)$/i.test(u)) return '';
  return /^\d{6,}$/.test(u) ? 'https://web.facebook.com/profile.php?id=' + u + '&sk=reels_tab' : 'https://web.facebook.com/' + encodeURIComponent(u) + '/reels/';
}
export const FBW_ORIGINS = ['https://web.facebook.com/*', 'https://www.facebook.com/*'];
// a pause between two posts, so Facebook does not see a burst (seconds, random in this range)
export const PAUSE_SEC = [45, 95];
const KEY = 'fbwPost';
const CHUNK = 3 * 256 * 1024; // a multiple of 3, so each base64 piece decodes on its own

export const DEFAULT_PLAN = { product: true, withLink: true, autoPost: true, music: false, musicOwn: false, musicQuery: '', musicQuiet: true };
/** The music part of a job: null (off), or the keyword ('' = one of Facebook's suggested songs) and the volume. */
export const musicJob = (on, own, query, quiet) => (on ? { query: own ? String(query || '').trim().slice(0, 60) : '', quiet: quiet !== false } : null);


/** belum / proses / tayang / siap (filled, not posted) / gagal */
export function stateOf(p) {
  if (!p) return 'belum';
  if (p.state === 'gagal') return 'gagal';
  if (p.state === 'diupload') return 'proses';
  if (p.state === 'diposting') return 'tayang';
  if (p.state === 'siap') return 'siap';
  return 'belum';
}

/** The caption that goes out: with or without the "Cek produknya di sini: <link>" line. */
export function webCaption(text, link, withLink) {
  const t = String(text || '');
  if (withLink !== false) return t.trim();
  return t.split('\n').filter((l) => !(link && l.includes(link)) && !/^\s*(cek produknya di sini|beli di sini|beli kat sini|get it here)\b/i.test(l) && !/https?:\/\/\S*(shopee|shope\.ee|tokopedia|lazada|amzn|amazon)/i.test(l))
    .join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The links to try in "Tambahkan produk": the affiliate link first, then the product page. */
export const productLinks = (x) => [...new Set([x.link, x.url].filter((u) => /^https?:\/\//.test(u || '')))];

/** What to do about an error, for the card under the video. */
export function explainError(msg) {
  const m = String(msg || '');
  if (/Login dulu/i.test(m)) return 'Buka tab Facebook yang terbuka, login sendiri, lalu ulangi.';
  if (/checkpoint|verifikasi/i.test(m)) return 'Facebook minta verifikasi akun. Selesaikan sendiri di tab Facebook, lalu ulangi.';
  if (/Tambahkan produk|affiliate/i.test(m)) return 'Akun/halaman yang aktif belum punya tombol "Tambahkan produk" (belum ikut program affiliate Facebook), atau produk tidak ditemukan. Matikan "Tambahkan produk" untuk posting tanpa produk.';
  if (/tidak ketemu|tidak muncul|tidak masuk/i.test(m)) return 'Tampilan Facebook mungkin berubah. Kirim log dukungan (Pengaturan → Dukungan) supaya Affiauto diperbaiki. Sementara itu video bisa diposting manual.';
  if (/menolak|terlalu sering|too many|batas/i.test(m)) return 'Facebook membatasi posting. Tunggu beberapa jam lalu ulangi dengan lebih sedikit video.';
  if (/tidak aktif|belum selesai/i.test(m)) return 'Internet lambat atau video besar. Ulangi saat koneksi lebih stabil.';
  return 'Cek tab Facebook, lalu ulangi video ini.';
}

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };


export const STEP_TEXT = { open: 'membuka Buat postingan', file: 'memasukkan video', music: 'menambah musik', caption: 'menulis caption', product: 'Tambahkan produk', post: 'menekan Posting' };
