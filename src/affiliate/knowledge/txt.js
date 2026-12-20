// The product list the user uploads, in either shape (both may be mixed in one file):
//   links separated by commas: link, link, link (also spaces / new lines; each becomes a product, like one pasted link)
//   one product per line with optional columns after "|": link produk | link affiliate | angle | durasi | bahasa | format | video=3
// Empty lines and lines starting with # are skipped; the same product twice is dropped (the first one stays).
import { ANGLE_KEYS, angleOf } from './angles.js';

export const ANGLES = ANGLE_KEYS;
export const LANGS = { id: 'Indonesia', ms: 'Malaysia', en: 'English', indonesia: 'Indonesia', malaysia: 'Malaysia', english: 'English', melayu: 'Malaysia' };
export const FORMATS = { auto: 'auto', otomatis: 'auto', 'per-scene': 'scene', perscene: 'scene', scene: 'scene', sequence: 'sequence', seq: 'sequence', full: 'full' };

const URL_RE = /^https?:\/\/[^\s|]+$/i;
// "video=3", "video 3", "3 video": how many videos this product gets (each with its own hook and script)
const VIDEOS_RE = /^(?:video\s*[=:]?\s*(\d{1,2})|(\d{1,2})\s*video)$/;
export const MAX_VIDEOS = 30;

/** The same product behind different link spellings (tracking query, trailing slash, m./www.). */
export function productKey(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    // Shopee/Tokopedia/Lazada ids live in the path; Amazon in /dp/<ASIN>
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (asin) return host + '/dp/' + asin[1].toUpperCase();
    const shopee = u.pathname.match(/-i\.(\d+)\.(\d+)/) || u.pathname.match(/\/product\/(\d+)\/(\d+)/);
    if (shopee) return host + '/i/' + shopee[1] + '.' + shopee[2];
    return host + u.pathname.replace(/\/+$/, '').toLowerCase();
  } catch (e) { return String(url).trim().toLowerCase(); }
}

/**
 * → { rows: [{ line, url, affiliate, angle, duration, language, format, videos, key }], dupes: [{line, url, first}],
 *     invalid: [{line, text, why}], total }
 */
export function parseTxt(text) {
  const rows = [], dupes = [], invalid = [];
  const seen = new Map();
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  let total = 0;
  lines.forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    // a line without "|": a list of links separated by commas or spaces ("link, link, link")
    if (!t.includes('|') && /https?:\/\//i.test(t)) {
      for (const tok of t.split(/[\s,;]+/).map((x) => x.replace(/^["'<(]+|["'>).]+$/g, '')).filter(Boolean)) {
        total++;
        if (!URL_RE.test(tok)) { invalid.push({ line, text: tok.slice(0, 80), why: 'bukan link' }); continue; }
        const key = productKey(tok);
        if (seen.has(key)) { dupes.push({ line, url: tok, first: seen.get(key) }); continue; }
        seen.set(key, line);
        rows.push({ line, url: tok, key, affiliate: '', angle: '', duration: 0, language: '', format: '', videos: 0 });
      }
      return;
    }
    total++;
    const cols = t.split('|').map((c) => c.trim());
    const url = cols[0];
    if (!URL_RE.test(url)) { invalid.push({ line, text: t.slice(0, 80), why: 'bukan link' }); return; }
    const key = productKey(url);
    if (seen.has(key)) { dupes.push({ line, url, first: seen.get(key) }); return; }
    seen.set(key, line);
    const row = { line, url, key, affiliate: '', angle: '', duration: 0, language: '', format: '', videos: 0 };
    for (const c of cols.slice(1)) {
      if (!c) continue;
      const lc = c.toLowerCase();
      if (URL_RE.test(c)) row.affiliate = c;
      else if (VIDEOS_RE.test(lc)) row.videos = Math.max(1, Math.min(MAX_VIDEOS, Number(lc.match(VIDEOS_RE)[1] || lc.match(VIDEOS_RE)[2])));
      else if (/^\d{1,3}$/.test(c)) row.duration = Math.max(6, Math.min(60, Number(c)));
      else if (LANGS[lc]) row.language = LANGS[lc];
      else if (FORMATS[lc]) row.format = FORMATS[lc];
      else if (angleOf(lc)) row.angle = angleOf(lc);
      else invalid.push({ line, text: c.slice(0, 40), why: 'kolom tidak dikenal (diabaikan)', soft: true });
    }
    rows.push(row);
  });
  return { rows, dupes, invalid, total };
}

export function summaryLine(p) {
  const hard = p.invalid.filter((x) => !x.soft).length;
  return p.total + ' link · ' + p.rows.length + ' siap' + (p.dupes.length ? ' · ' + p.dupes.length + ' dobel dibuang' : '') + (hard ? ' · ' + hard + ' bukan link' : '');
}
