/**
 * TikTok Studio upload page (www.tiktok.com/tiktokstudio/upload) driven the way a person uses it: pick the video file,
 * write the caption, choose "Schedule" (date + time) or keep "Now", then press Post / Schedule / Save draft.
 * The user's own TikTok login in this browser is used as it is; no cookies or tokens are read. Port "fss-tiktok".
 *
 * The page is found by what a person sees (button words in Indonesian and English, roles, input types), never by
 * hashed class names. When a step cannot be found the error says which step and lists what the page showed, so the
 * selectors can be fixed from the support log.
 *
 * Messages: ping/status · file-begin {name,type,size} · file-chunk {data (base64)} · post {job} · abort
 * job = { caption, mode: 'schedule'|'draft'|'now', at (ms, schedule only), privacy, aiLabel (switch "AI-generated content" on),
 *         disclose (switch "Disclose post content" on with "Your brand"),
 *         product (the product name: its showcase product is linked, the yellow basket), sound ({ query, random }),
 *         photos (true: a photo post, the files sent with file-begin {photo: true}), title (photo post title, max 90) }
 */
(function (FSS) {
  'use strict';

  if (window.__fssTiktokLoaded) return;
  window.__fssTiktokLoaded = true;

  const C = FSS.common;
  const sleep = C.sleep;
  let running = null;
  let file = null; // { name, type, parts: [] }
  let photos = []; // the pictures of a photo post, in order (each like file)

  const qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const vis = (el) => C.isVisible(el);
  const words = (el) => (C.textOf(el) + ' ' + C.ariaOf(el)).trim();
  const clickable = () => qa('button, [role="button"], [role="radio"], [role="tab"], label, a').filter(vis);
  const findBtn = (re, root) => qa('button, [role="button"]', root).filter(vis).find((b) => re.test(C.textOf(b)) || re.test(C.ariaOf(b))) || null;

  const loginWall = () => /\/login\b/.test(location.pathname) || (!qa('input[type="file"]').length && !!findBtn(/^(log ?in|masuk)$/i));
  const fileInput = () => qa('input[type="file"]').find((i) => /video|mp4|\*/i.test(i.accept || '*')) || qa('input[type="file"]')[0] || null;
  const photoInput = () => qa('input[type="file"]').find((i) => /image/i.test(i.accept || '')) || null;
  const titleInput = () => qa('[data-e2e="caption_container"] input[type="text"], input').filter(vis).find((i) => /catchy title|judul/i.test(i.placeholder || '')) || null;
  const captionBox = () => {
    const eds = qa('[contenteditable="true"]').filter(vis);
    return eds.find((e) => e.closest('[data-e2e*="caption" i], [class*="caption" i]')) || eds.find((e) => /DraftEditor|notranslate/.test(e.className)) || eds[0] || null;
  };
  const postButton = () => qa('button[data-e2e="post_video_button"]').find(vis) || findBtn(/^(post|posting|unggah|kirim|schedule|jadwalkan)$/i);
  const draftButton = () => qa('button[data-e2e="save_draft_button"]').find(vis) || findBtn(/^(save draft|simpan draf|simpan sebagai draf|save as draft)$/i)
    // still fading in or hidden by the layout: the button exists in the page, it can be clicked
    || qa('button[data-e2e="save_draft_button"]').find((b) => b.getClientRects().length) || qa('button[data-e2e="save_draft_button"]')[0] || null;

  /** What the page shows now, for an error message (buttons and inputs, short). */
  function snapshot() {
    const b = clickable().map((x) => C.textOf(x) || C.ariaOf(x)).filter((t) => t && t.length < 40);
    const i = qa('input').filter((x) => vis(x) || x.type === 'file').map((x) => x.type + (x.value ? '=' + String(x.value).slice(0, 20) : '') + (x.placeholder ? '(' + x.placeholder.slice(0, 20) + ')' : ''));
    return 'tombol: ' + [...new Set(b)].slice(0, 25).join(' | ') + ' · input: ' + i.slice(0, 10).join(', ') + ' · url: ' + location.pathname;
  }
  const stuck = (step) => new Error('TikTok Studio: ' + step + ' tidak ketemu. [' + snapshot() + ']');

  function status() {
    return { ok: true, url: location.href, login: !loginWall(), upload: !!fileInput(), busy: !!running };
  }

  /** A real click from the extension (Chrome debugger) for buttons the page ignores synthetic clicks on. */
  /** A real click (chrome.debugger) on el. It checks where the click landed: when it missed (a zoomed tab puts the
   * debugger's pixels off), it clicks again at a corrected point, and falls back to a plain click. */
  async function trusted(el) {
    el.scrollIntoView({ block: 'center' });
    await sleep(250);
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    if (!rt) { C.clickEl(el); return; }
    try { await rt.sendMessage({ type: 'showTab' }); } catch (e) { /* ok */ }
    let fix = lastFix || [1, 1];
    for (let t = 0; t < 3; t++) {
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      let got = null;
      const spy = (e) => { if (e.isTrusted) got = { target: e.target, x: e.clientX, y: e.clientY }; };
      document.addEventListener('pointerdown', spy, true);
      document.addEventListener('mousedown', spy, true);
      const res = await rt.sendMessage({ type: 'trustedClick', x: x * fix[0], y: y * fix[1] }).catch((e) => ({ ok: false, error: e.message }));
      await sleep(200);
      document.removeEventListener('pointerdown', spy, true);
      document.removeEventListener('mousedown', spy, true);
      if (!res || !res.ok) break;
      if (got && (got.target === el || el.contains(got.target))) return;
      if (!got || !got.x || !got.y) break;
      // landed elsewhere: scale the point so the next click lands on the button
      fix = [fix[0] * x / got.x, fix[1] * y / got.y];
      lastFix = fix;
    }
    C.clickEl(el);
  }
  let lastFix = null;

  // ---------------------------------------------------------------- file
  async function putFile(job, check) {
    const input = await C.waitFor(fileInput, { timeout: 30000, label: 'upload', isAborted: check }).catch(() => { throw stuck('kotak pilih video'); });
    if (!file || (!file.blob && !file.parts.length)) throw new Error('File video belum terkirim ke tab TikTok');
    const bin = file.blob ? [file.blob] : file.parts.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
    const f = new File(bin, file.name || 'video.mp4', { type: file.type || 'video/mp4', lastModified: Date.now() });
    const dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    file = null;
  }

  /** The upload is done when the post button is enabled and no percentage / "uploading" text is left. */
  async function waitUploaded(check, progress) {
    const t0 = Date.now();
    await C.waitFor(() => captionBox() && postButton(), { timeout: 90000, label: 'editor', isAborted: check }).catch(() => { throw stuck('editor caption setelah upload'); });
    await C.waitFor(() => {
      const txt = document.body.innerText;
      const pct = /(\d{1,3})\s?%/.exec(qa('[class*="progress" i], [data-e2e*="upload" i]').map(C.textOf).join(' '));
      if (pct && Date.now() - t0 > 5000) progress({ phase: 'upload', pct: Number(pct[1]) });
      const failed = /(upload failed|gagal mengunggah|unggahan gagal|couldn.t upload)/i.test(txt);
      if (failed) throw new Error('TikTok menolak uploadnya (upload gagal). Coba lagi atau cek ukuran/format video.');
      const stat = C.textOf(document.querySelector('[data-e2e="upload_status_container"]') || document.body);
      const uploading = !/(uploaded|diunggah|terunggah|selesai)/i.test(stat) || /(uploading|mengunggah|sedang diunggah)/i.test(stat);
      const btn = postButton();
      return btn && C.isEnabled(btn) && !uploading;
    }, { timeout: 600000, interval: 1000, label: 'upload selesai', isAborted: check }).catch((e) => { if (/aborted|menolak/.test(e.message)) throw e; throw new Error('Upload ke TikTok belum selesai setelah 10 menit. [' + snapshot() + ']'); });
  }

  // ---------------------------------------------------------------- photo post
  // TikTok Studio (live page, Dec 2026): the upload page has tabs Videos / Photos; Photos holds an
  // input[type=file][multiple] accept "image/jpg,image/jpeg,image/png,image/webp" (up to 35 photos, 50 MB each).
  // After the pictures go in the form is /upload/post/photo: a title input "Add a catchy title" (90), the same
  // Draft.js description, "Add sound", the photo row, schedule, privacy, Post / Save draft / Discard. No product link.
  const toBytes = (x) => (x.blob ? [x.blob] : x.parts.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }));
  async function putPhotos(check) {
    if (!photos.length) throw new Error('Gambar belum terkirim ke tab TikTok');
    if (!photoInput()) {
      const tab = await C.waitFor(() => qa('[role="tab"], button').filter(vis).find((t) => /^(photos?|foto)$/i.test(C.textOf(t))) || null, { timeout: 30000, label: 'tab photos', isAborted: check }).catch(() => { throw stuck('tab "Photos"'); });
      C.clickEl(tab);
    }
    const input = await C.waitFor(photoInput, { timeout: 20000, label: 'upload foto', isAborted: check }).catch(() => { throw stuck('kotak pilih foto'); });
    const dt = new DataTransfer();
    photos.forEach((p, i) => dt.items.add(new File(toBytes(p), p.name || 'foto-' + (i + 1) + '.jpg', { type: p.type || 'image/jpeg', lastModified: Date.now() })));
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const n = photos.length;
    photos = []; file = null;
    return n;
  }
  async function writeTitle(text, check) {
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const box = titleInput();
    if (!t || !box) return;
    await trusted(box);
    box.focus();
    await type('', [KEYS.all, KEYS.back]);
    await type(t);
    await sleep(400);
    if (check()) throw new Error('aborted');
  }

  // ---------------------------------------------------------------- caption
  // TikTok's caption box (Draft.js) drops or scrambles text put in by execCommand / paste events (checked on the
  // live page: the editor state broke, a paste crashed the page). Real typing through the extension (Chrome debugger:
  // select all + Backspace, Input.insertText per line, Enter between lines) lands exactly, hashtags included.
  const MAC = /Mac/i.test(navigator.platform || '');
  const KEYS = {
    all: { key: 'a', code: 'KeyA', vk: 65, mod: MAC ? 4 : 2, commands: ['selectAll'] },
    back: { key: 'Backspace', code: 'Backspace', vk: 8 },
    enter: { key: 'Enter', code: 'Enter', vk: 13, char: String.fromCharCode(13) }
  };
  async function type(text, keys) {
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    if (!rt) throw new Error('no extension');
    const r = await rt.sendMessage({ type: 'trustedType', text: text || '', keys: keys || [] }).catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) throw new Error('Mengetik caption gagal: ' + ((r && r.error) || 'tanpa jawaban'));
  }
  // A hashtag is only a real (clickable) TikTok hashtag when it is picked from the suggestion list TikTok opens after
  // "#": pasted or typed-at-once text stays plain. So each #tag is typed on its own ("#" then the word), the list's
  // entry for exactly that tag is clicked, and the rest of the line is typed as text.
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  function tagOption(tag) {
    const re = new RegExp('^#' + esc(tag) + '(?![\\p{L}\\p{N}_])', 'iu');
    const box = captionBox();
    return qa('[role="option"], [role="listbox"] > *, [class*="hashtag" i], [class*="hash-tag" i], [class*="suggest" i] > *, [class*="mention" i] [class*="item" i], li')
      .filter(vis).filter((o) => !(box && box.contains(o))).find((o) => re.test(C.textOf(o))) || null;
  }
  async function writeTag(tag, box, check) {
    await type('#'); await sleep(250);
    await type(tag);
    let opt = null;
    for (let k = 0; k < 12 && !opt; k++) { if (check()) throw new Error('aborted'); await sleep(250); opt = tagOption(tag); }
    if (opt) {
      await trusted(opt); await sleep(500);
      // the click can take focus away from the caption: back to its end
      if (!box.contains(document.activeElement) && document.activeElement !== box) { box.focus(); const r = document.createRange(); r.selectNodeContents(box); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
      tagsLinked++;
    } else tagsPlain.push('#' + tag);
    // TikTok puts a space after a picked tag; a plain one gets it typed (it also closes the list, so Enter makes a new line)
    if (!/\s$/.test(box.innerText.replace(/\n$/, ''))) await type(' ');
    await sleep(200);
  }
  let tagsLinked = 0, tagsPlain = [];
  async function writeLine(line, box, check) {
    const parts = line.split(/(#[\p{L}\p{N}_]+)/u);
    for (const part of parts) {
      if (!part) continue;
      if (/^#[\p{L}\p{N}_]+$/u.test(part)) await writeTag(part.slice(1), box, check);
      else { const txt = part.replace(/^ +/, (m) => (/\s$/.test(box.innerText.replace(/\n$/, '')) ? '' : m)); if (txt) await type(txt); }
    }
  }
  async function writeCaption(text, check) {
    tagsLinked = 0; tagsPlain = [];
    const box = await C.waitFor(captionBox, { timeout: 20000, label: 'caption', isAborted: check }).catch(() => { throw stuck('kotak caption'); });
    await trusted(box);
    await sleep(300);
    box.focus();
    await type('', [KEYS.all, KEYS.back]);
    await sleep(300);
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (check()) throw new Error('aborted');
      if (i) { await type('', [KEYS.enter]); await sleep(150); }
      if (lines[i]) await writeLine(lines[i], box, check);
      await sleep(250);
    }
    await sleep(600);
    const got = C.textOf(box).replace(/\s+/g, ' ');
    const want = String(text || '').replace(/\s+/g, ' ').trim();
    if (want && !got.includes(want.slice(0, Math.min(30, want.length)))) throw new Error('Caption tidak masuk ke kotak TikTok. [' + snapshot() + ']');
    return { tags: tagsLinked, plain: tagsPlain };
  }

  // ---------------------------------------------------------------- schedule
  const pad = (n) => String(n).padStart(2, '0');
  const MONTHS = [['jan', 'januari', 'january'], ['feb', 'februari', 'february'], ['mar', 'maret', 'march'], ['apr', 'april'], ['mei', 'may'], ['jun', 'juni', 'june'], ['jul', 'juli', 'july'], ['agu', 'agt', 'agustus', 'aug', 'august'], ['sep', 'september'], ['okt', 'oktober', 'oct', 'october'], ['nov', 'november'], ['des', 'desember', 'dec', 'december']];
  const monthIn = (t) => { const s = String(t).toLowerCase(); for (let m = 0; m < 12; m++) if (MONTHS[m].some((w) => new RegExp('\\b' + w + '\\b').test(s))) return m; const n = /\b(\d{4})[-/.](\d{1,2})\b/.exec(s); return n ? Number(n[2]) - 1 : -1; };

  // TikTok Studio (checked on the live page): radio input[name=postSchedule] value post_now / schedule; in
  // [data-e2e=schedule_container] two comboboxes, the date ("Dec 6, 2026", a DatePicker grid with "Previous month" /
  // "Next month" and day buttons carrying data-outside / data-disabled) and the time ("08:00", a TimePicker with two
  // listbox columns, hours 00-23 and minutes in steps of 5).
  const schedBox = () => document.querySelector('[data-e2e="schedule_container"]') || document;
  async function chooseSchedule(check) {
    const radio = document.querySelector('input[name="postSchedule"][value="schedule"]')
      || qa('input[type="radio"]').find((r) => /schedule|jadwal/i.test((r.value || '') + ' ' + words(r.closest('label') || r.parentElement || r)));
    const opt = radio ? (radio.closest('label') || radio) : clickable().find((el) => /^(schedule|jadwalkan|jadwal)$/i.test(C.textOf(el)));
    if (!opt) throw stuck('pilihan "Jadwalkan" (Schedule)');
    if (radio && radio.disabled) throw new Error('TikTok tidak mengizinkan jadwal untuk video ini: ' + (C.textOf(schedBox()).replace(/^.*?Schedule\s*|^.*?Jadwalkan\s*/i, '').slice(0, 120) || 'pilihan Jadwalkan terkunci') + '. Video privat (Hanya kamu) tidak bisa dijadwalkan.');
    if (!radio || !radio.checked) { C.clickEl(opt); await sleep(900); }
    // TikTok may ask once to allow scheduling (a dialog with Allow / Izinkan)
    const allow = qa('[role="dialog"] button, [class*="modal" i] button').filter(vis).find((b) => /^(allow|izinkan|ok|oke|mengerti|got it|continue|lanjutkan)$/i.test(C.textOf(b)));
    if (allow) { C.clickEl(allow); await sleep(800); }
    return C.waitFor(() => pickerInputs(), { timeout: 8000, label: 'jadwal', isAborted: check }).catch(() => { throw stuck('kotak tanggal dan jam jadwal'); });
  }

  /** The schedule's date and time boxes (comboboxes on TikTok Studio; plain inputs as a fallback). */
  function pickerInputs() {
    const cbs = qa('[role="combobox"]', schedBox()).filter(vis);
    const val = (el) => (el.value != null && el.tagName === 'INPUT' ? el.value : C.textOf(el)).trim();
    const time = cbs.find((c) => /^\d{1,2}[:.]\d{2}$/.test(val(c))) || qa('input', schedBox()).find((i) => vis(i) && /^\s*\d{1,2}[:.]\d{2}\s*$/.test(i.value));
    const date = cbs.find((c) => c !== time && /\d/.test(val(c)) && (monthIn(val(c)) >= 0 || /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(val(c))));
    return time && date ? { time, date, val } : null;
  }
  const valOf = (el) => (el.tagName === 'INPUT' ? el.value : C.textOf(el)).trim();

  /** Close an open picker the way a click elsewhere does (Escape is ignored by TikTok's pickers). */
  async function closePicker() {
    const h = document.body;
    for (const ty of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) h.dispatchEvent(new (ty.startsWith('pointer') ? PointerEvent : MouseEvent)(ty, { bubbles: true, cancelable: true, clientX: 2, clientY: 2 }));
    await sleep(300);
  }
  async function openPicker(box, ready) {
    if (box.getAttribute('aria-expanded') !== 'true') C.clickEl(box);
    await sleep(500);
    if (!ready()) { await trusted(box); await sleep(600); }
    return ready();
  }

  async function setDate(box, at) {
    const d = new Date(at), day = d.getDate(), month = d.getMonth(), year = d.getFullYear();
    const ok = () => { const v = valOf(box); const nums = (v.match(/\d+/g) || []).map(Number); const m = monthIn(v); return nums.includes(day) && (m === month || (m < 0 && nums.includes(month + 1))); };
    if (ok()) return;
    const grid = () => qa('[role="grid"]').filter(vis).pop();
    if (!(await openPicker(box, grid))) throw stuck('kalender tanggal');
    for (let step = 0; step < 3 && grid(); step++) {
      const g = grid();
      const root = g.closest('[role="dialog"]') || g.parentElement.parentElement;
      const mEl = root.querySelector('[class*="titleMonth" i]'), yEl = root.querySelector('[class*="titleYear" i]');
      const shownM = mEl ? monthIn(C.textOf(mEl)) : month, shownY = yEl ? Number(C.textOf(yEl)) || year : year;
      if (shownY * 12 + shownM !== year * 12 + month) {
        const navs = qa('button', root).filter((b) => /nav/i.test(String(b.className)) || /month|bulan/i.test(b.getAttribute('aria-label') || ''));
        const fwd = shownY * 12 + shownM < year * 12 + month;
        const btn = navs.find((b) => (fwd ? /next|berikut|selanjut/i : /prev|sebelum/i).test(b.getAttribute('aria-label') || '')) || (fwd ? navs[navs.length - 1] : navs[0]);
        if (!btn) break;
        C.clickEl(btn); await sleep(500);
        continue;
      }
      const cell = qa('button', g).find((b) => C.textOf(b) === String(day) && b.getAttribute('data-outside') !== 'true' && !b.disabled && b.getAttribute('data-disabled') !== 'true');
      if (!cell) throw new Error('Tanggal ' + day + '/' + (month + 1) + ' tidak bisa dipilih di TikTok (jadwal maksimal ±10 hari ke depan).');
      C.clickEl(cell); await sleep(600);
      break;
    }
    if (grid()) await closePicker();
    if (!ok()) throw new Error('Tanggal jadwal ' + day + '/' + (month + 1) + ' tidak bisa dipilih di TikTok. Kotak tanggal berisi "' + valOf(box) + '". [' + snapshot() + ']');
  }

  async function setTime(box, at) {
    const d = new Date(at), hh = pad(d.getHours()), mm = pad(d.getMinutes());
    const want = hh + ':' + mm;
    const cols = () => qa('[role="listbox"]').filter((l) => vis(l) && qa('[role="option"]', l).length >= 10);
    for (let attempt = 0; attempt < 2 && valOf(box).replace('.', ':') !== want; attempt++) {
      if (!(await openPicker(box, () => cols().length >= 2))) continue;
      const [hc, mc] = cols();
      const pick = async (col, v) => { const o = qa('[role="option"]', col).find((x) => C.textOf(x) === v); if (!o) return false; o.scrollIntoView({ block: 'center' }); await sleep(150); C.clickEl(o); await sleep(450); return true; };
      if (!(await pick(hc, hh))) break;
      if (!cols().length) await openPicker(box, () => cols().length >= 2);
      if (cols().length >= 2) await pick(cols()[1], mm); else if (!(await pick(mc, mm))) break;
      if (cols().length) await closePicker();
    }
    if (valOf(box).replace('.', ':') !== want) throw new Error('Jam jadwal ' + want + ' tidak bisa dipilih di TikTok (menit kelipatan 5). Kotak jam berisi "' + valOf(box) + '". [' + snapshot() + ']');
  }

  /** "Who can see this post": everyone (left as TikTok has it), friends, or only you. Checked on the live page: a
   * Select combobox in [data-e2e=video_visibility_container] with options Everyone / Friends / Only you. */
  async function setPrivacy(privacy) {
    if (!privacy || privacy === 'everyone') return;
    const box = qa('[data-e2e="video_visibility_container"] [role="combobox"]').find(vis);
    if (!box) throw stuck('pilihan "Siapa yang bisa melihat"');
    const re = privacy === 'self' ? /^(only you|only me|hanya (kamu|anda|saya))/i : /^(friends|teman)/i;
    if (re.test(C.textOf(box))) return;
    C.clickEl(box); await sleep(600);
    const opt = qa('[role="option"]').filter(vis).find((o) => re.test(C.textOf(o)));
    if (!opt) throw stuck(privacy === 'self' ? 'pilihan "Hanya kamu"' : 'pilihan "Teman"');
    C.clickEl(opt); await sleep(500);
    if (!re.test(C.textOf(box))) throw new Error('Pilihan siapa yang bisa melihat tidak berubah di TikTok. [' + snapshot() + ']');
  }

  /** Small TikTok tips ("Got it") cover buttons: closed first. */
  function dismissTips() { qa('button').filter(vis).filter((b) => /^(got it|mengerti|oke|ok)$/i.test(C.textOf(b)) && !b.closest('[data-e2e]')).forEach((b) => C.clickEl(b)); }

  // ---------------------------------------------------------------- product link (keranjang kuning)
  // TikTok Studio (checked on the live page, Dec 2026): [data-e2e=anchor_container] "Add link" → "+ Add" opens the
  // "Add link" dialog (Link type combobox = Products, Next) → "Add product links" (.product-selector-modal: tab
  // Showcase products, input "Search products" searched on Enter, rows tbody tr with a radio and span.product-name,
  // pages ul.tiktok-pagination) → Next → "Product name" (max 30, filled in by TikTok) → Add.
  const STOP = new Set(['dan', 'yang', 'untuk', 'dengan', 'the', 'and', 'for', 'set', 'pcs', 'isi', 'new', 'baru', 'murah', 'original', 'ori', 'premium', 'free', 'gratis', 'size', 'ukuran', 'bisa', 'cod', 'promo', 'termurah', 'terlaris', 'viral', 'best', 'seller', 'ready', 'stock', 'readystock', 'sale', 'hot', 'ongkir', 'grosir', 'terbaru', 'diskon', 'flash', 'official', 'store', 'mall', 'bayar', 'ditempat']);
  const toks = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
  /** How well a showcase product name matches the video's product: the share of the video name's words (first 8)
   * found in it (a word also counts when one is the start of the other, 4+ letters: "piyama"/"piyamas"; a model code
   * with digits only when it is the same). 0 when the first words (the brand, mostly) are on neither side: "TUTA
   * PIYAMA004 Baju Tidur Set Piyama…" is not "Emily Piyama … Baju Tidur", however many words they share. */
  function matchScore(want, have) {
    const w = [...new Set(toks(want))].slice(0, 8), h = [...new Set(toks(have))];
    if (!w.length || !h.length) return 0;
    const same = (x, y) => x === y || (!/\d/.test(x + y) && x.length >= 4 && y.length >= 4 && (y.startsWith(x) || x.startsWith(y)));
    if (!h.some((y) => same(w[0], y)) && !w.some((x) => same(x, h[0]))) return 0;
    const hit = w.filter((x) => h.some((y) => same(x, y))).length;
    // a short showcase listing ("Botol Minum 1 Liter") is measured on its own words too, when 3+ of them match
    const score = Math.max(hit / w.length, hit >= 3 ? hit / Math.min(h.length, 8) : 0);
    // the same model code (letters and digits, "piyama004") on both sides: the same product, however short the listing
    const isCode = (x) => /\d/.test(x) && /[a-z]/.test(x);
    const code = w.filter(isCode), hcode = h.filter(isCode);
    if (code.length && code.every((c) => h.includes(c))) return Math.max(score, 0.9);
    // both names carry a model code and none is the same ("piyama004" / "piyama005"): another model
    if (code.length && hcode.length && !code.some((c) => hcode.includes(c))) return 0;
    return score;
  }
  const GOOD = 0.6;
  const queryOf = (name) => [...new Set(toks(name))].slice(0, 3).join(' ');
  /** Search words for the showcase, most exact first. TikTok's search wants EVERY word in the listing name (any
   * order, checked on the live page: "piyama satin kancing depan" finds one row, "tuta piyama" none), so a brand or a
   * code the showcase listing does not carry empties it: the name is tried whole, without codes and the first word
   * (often the brand), then two and one of its main words. */
  function queriesOf(name) {
    const t = [...new Set(toks(name))], plain = t.filter((w) => !/\d/.test(w));
    const q = [t.slice(0, 3), plain.slice(0, 3), plain.slice(1, 4), plain.slice(0, 2), plain.slice(1, 3), plain.slice(0, 1), plain.slice(1, 2)].map((x) => x.join(' ')).filter(Boolean);
    return [...new Set(q)].slice(0, 7);
  }
  const dialogs = () => qa('[role="dialog"]').filter(vis);
  const nextBtn = (root) => findBtn(/^(next|berikutnya|lanjut|selanjutnya)$/i, root);
  const selModal = () => qa('.product-selector-modal').find(vis) || dialogs().find((d) => qa('input', d).some((i) => /search products|cari produk/i.test(i.placeholder || ''))) || null;
  const rowsOf = (m) => qa('tbody tr', m).filter(vis).map((tr) => ({ tr, name: C.textOf(tr.querySelector('.product-name') || tr.querySelector('td') || tr), radio: tr.querySelector('input[type="radio"]') }));

  async function searchProducts(m, q, check) {
    // the list is drawn again after the tab switch (React): the box is looked up in the modal shown now, and waited for
    const findInput = () => qa('input', selModal() || m).filter(vis).find((i) => /search|cari/i.test(i.placeholder || '')) || qa('input').filter(vis).find((i) => /search products|cari produk/i.test(i.placeholder || '')) || null;
    let input = await C.waitFor(findInput, { timeout: 8000, label: 'kotak Search products', isAborted: check }).catch(() => null);
    // still on "My shop" (no search box there when it is empty): the showcase tab once more
    if (!input && !check()) { await toShowcaseTab(selModal() || m, check).catch(() => false); input = await C.waitFor(findInput, { timeout: 8000, label: 'kotak Search products', isAborted: check }).catch(() => null); }
    if (!input) throw stuck('kotak "Search products"');
    await trusted(input);
    input.focus();
    await type('', [KEYS.all, KEYS.back]);
    if (q) await type(q);
    await type('', [KEYS.enter]);
    await sleep(1800);
    if (check()) throw new Error('aborted');
  }
  function bestRow(m, name) {
    let best = null;
    for (const r of rowsOf(m)) { const s = matchScore(name, r.name); if (!best || s > best.s) best = Object.assign({ s }, r); }
    return best;
  }
  /** The showcase row whose name matches the video's product: TikTok's search first, then every showcase page. */
  async function findProduct(m, name, check) {
    let best = null;
    const good = () => { const b = bestRow(selModal() || m, name); if (b && (!best || b.s > best.s)) best = b; return !!(b && b.s >= GOOD && b === best); };
    for (const q of queriesOf(name)) {
      await searchProducts(m, q, check);
      if (good()) return best;
    }
    await searchProducts(m, '', check);
    for (let p = 0; p < 30; p++) {
      if (check()) throw new Error('aborted');
      if (good()) return best;
      const mm = selModal() || m;
      const act = C.textOf(mm.querySelector('[class*="pagination-item-is-active"]'));
      const nxt = mm.querySelector('[class*="pagination-item-right-arrow"]');
      if (!nxt || /disabled/i.test(String(nxt.className)) || nxt.getAttribute('aria-disabled') === 'true') break;
      C.clickEl(nxt); await sleep(1500);
      if (C.textOf((selModal() || m).querySelector('[class*="pagination-item-is-active"]')) === act) break;
    }
    return null;
  }
  async function cancelDialogs() {
    for (let i = 0; i < 3; i++) { const d = dialogs().pop(); const c = d && findBtn(/^(cancel|batal)$/i, d); if (!c) return; C.clickEl(c); await sleep(500); }
  }
  /** An account with its own TikTok Shop opens the list on the "Toko saya" / "My shop" tab: the affiliate showcase is
   * the "Produk etalase" / "Showcase products" tab next to it. → true when that tab was clicked (false: no tabs, or
   * already on it). */
  const SHOWCASE_TAB = /^(produk etalase|etalase( produk)?|showcase products?|showcase)$/i, SHOP_TAB = /^(toko saya|my shop|produk toko( saya)?|shop products?)$/i;
  const tabOn = (t) => t.getAttribute('aria-selected') === 'true' || /(^|[-_\s])(active|selected|checked)(\b|$)|is-active|--active|_active/i.test(String(t.className || ''));
  function tabsOf(m) {
    const all = qa('[role="tab"], button, [class*="tab" i], div, span', m).filter(vis);
    const pick = (re) => all.filter((e) => re.test(C.textOf(e))).filter((e, _, arr) => !arr.some((o) => o !== e && e.contains(o)))[0] || null;
    return { shop: pick(SHOP_TAB), show: pick(SHOWCASE_TAB) };
  }
  async function toShowcaseTab(m, check) {
    // an empty list ("No products in your shop"): the tab bar may come a moment later, so it is waited for a little
    if (!rowsOf(selModal() || m).length) await C.waitFor(() => { const t = tabsOf(selModal() || m); return (t.show && t.shop) || null; }, { timeout: 4000, label: 'tab etalase', isAborted: check }).catch(() => null);
    // live page (Dec 2026): BUTTON.TUXTabBar-itemTitle(--active) "My shop" / "Showcase products", the text in a DIV inside.
    // The tab's own button decides (never the whole tab bar, whose class may say active for either tab)
    // the tab item of a label: its button, else the largest box around it that does not hold the other tab
    const own = (el, other) => {
      const b = el.closest('button, [role="tab"]');
      if (b && !(other && b.contains(other))) return b;
      let x = el;
      while (x.parentElement && x.parentElement !== document.body && !(other && x.parentElement.contains(other)) && qa('button, [role="tab"], div, span', x.parentElement).length < 12) x = x.parentElement;
      return x;
    };
    const fresh = () => tabsOf(selModal() || m);
    let { shop, show } = fresh();
    const on = (el, other) => !!el && (tabOn(el) || tabOn(own(el, other)));
    const btn = (el, other) => el.closest('button, [role="tab"]') || own(el, other);
    if (!show) return false;
    if (on(show, shop) && !(shop && on(shop, show))) return false;
    // React may draw the list again after a click: every try looks the tabs up again, the later tries click as a person
    for (let i = 0; i < 4; i++) {
      ({ shop, show } = fresh());
      if (!show) break;
      if (i === 0) C.clickEl(btn(show, shop)); else await trusted(btn(show, shop));
      const ok = await C.waitFor(() => { const t = fresh(); return (t.show && on(t.show, t.shop) && !(t.shop && on(t.shop, t.show))) || null; }, { timeout: 5000, label: 'tab Produk etalase', isAborted: check }).catch(() => null);
      if (ok) break;
      if (check()) throw new Error('aborted');
    }
    if (check()) throw new Error('aborted');
    const t = fresh();
    if (t.shop && t.show && on(t.shop, t.show) && !on(t.show, t.shop)) { await cancelDialogs(); throw new Error('TikTok tetap di tab "My shop" / "Toko saya" (kosong); tab "Showcase products" / "Produk etalase" tidak mau terbuka. Coba lagi, atau pasang produknya sendiri di TikTok Studio. [' + snapshot() + ']'); }
    await sleep(800);
    return true;
  }

  /** Add link → Products → the "Add product links" list (the showcase). → the list's modal */
  async function openShowcase(check) {
    const box = document.querySelector('[data-e2e="anchor_container"]') || qa('div').filter(vis).find((d) => /^add link|^tambah(kan)? link/i.test(C.textOf(d)) && qa('button', d).length === 1);
    if (!box) throw stuck('bagian "Add link" (keranjang kuning)');
    const add = qa('button, [role="button"]', box).find(vis);
    if (!add) throw stuck('tombol "+ Add" di Add link');
    await trusted(add);
    const d1 = await C.waitFor(() => selModal() || dialogs().find((d) => nextBtn(d)), { timeout: 10000, label: 'add link', isAborted: check }).catch(() => { throw stuck('jendela "Add link"'); });
    if (d1 !== selModal()) {
      const cb = qa('[role="combobox"]', d1).find(vis);
      if (cb && !/product|produk/i.test(C.textOf(cb))) {
        C.clickEl(cb); await sleep(500);
        const o = qa('[role="option"]').filter(vis).find((x) => /^(products?|produk)$/i.test(C.textOf(x)));
        if (!o) { await cancelDialogs(); throw stuck('pilihan "Products" di Link type'); }
        C.clickEl(o); await sleep(500);
      }
      await trusted(nextBtn(d1));
    }
    const m = await C.waitFor(selModal, { timeout: 15000, label: 'etalase', isAborted: check }).catch(async () => { await cancelDialogs(); throw new Error('TikTok tidak membuka daftar produk Etalase. Akun ini mungkin belum bisa memasang link produk (perlu TikTok Shop atau Affiliate). [' + snapshot() + ']'); });
    await C.waitFor(() => rowsOf(m).length || tabsOf(m).show || null, { timeout: 15000, label: 'produk', isAborted: check }).catch(() => {});
    // "Toko saya" open first (accounts with their own shop): go to "Produk etalase", where the affiliate products are
    if (await toShowcaseTab(m, check)) await C.waitFor(() => rowsOf(selModal() || m).length || null, { timeout: 15000, label: 'produk etalase', isAborted: check }).catch(() => {});
    return selModal() || m;
  }
  /** Add link → Products → the showcase product matching `name` → Next → Add. → the showcase name chosen */
  async function addProduct(name, check, ownTitle) {
    const m = await openShowcase(check);
    const best = await findProduct(m, name, check);
    if (!best) { await cancelDialogs(); throw new Error('Produk "' + String(name).slice(0, 70) + '" tidak ada di Etalase TikTok (tidak ada nama produk yang cocok). Tambahkan produknya ke Etalase dulu, atau matikan "Pasang keranjang kuning".'); }
    await trusted(best.radio && vis(best.radio) ? best.radio : best.tr);
    await sleep(500);
    const next = await C.waitFor(() => { const b = nextBtn(m); return b && C.isEnabled(b) ? b : null; }, { timeout: 8000, label: 'next', isAborted: check }).catch(async () => { await cancelDialogs(); throw stuck('tombol Next setelah memilih produk'); });
    await trusted(next);
    const addBtn = (d) => findBtn(/^(add|tambah|tambahkan)$/i, d);
    // live page: the first "Add link" dialog stays open behind (no-mask) while "Product name" shows; Add closes both
    const nameDlg = () => dialogs().find((d) => !d.classList.contains('product-selector-modal') && addBtn(d) && (qa('input', d).length || /product name|nama produk/i.test(C.textOf(d))));
    const d3 = await C.waitFor(nameDlg, { timeout: 10000, label: 'nama produk', isAborted: check }).catch(async () => { await cancelDialogs(); throw stuck('jendela nama produk (tombol Add)'); });
    // the title on the yellow basket: TikTok fills in the product name; the user's own text (max 30) when set
    const inp = qa('input', d3)[0];
    const own = String(ownTitle || '').trim().slice(0, 30);
    if (own && inp) { C.setText(inp, own); await sleep(400); if (inp.value.trim() !== own) { await cancelDialogs(); throw new Error('Judul keranjang kuning "' + own + '" tidak bisa diisi di kolom Product name. Video tidak diposting.'); } }
    const title = ((inp || {}).value || best.name).trim();
    // the product shows under Add link (and on the preview) once TikTok took it: that, not a closed dialog, is success
    const anchor = () => document.querySelector('[data-e2e="anchor_container"]');
    const chips0 = C.textOf(anchor());
    const linked = () => { const t = C.textOf(anchor()); return t !== chips0 && t.toLowerCase().includes(title.slice(0, 12).toLowerCase()); };
    for (let tryN = 0; tryN < 2; tryN++) {
      const b = addBtn(nameDlg() || d3);
      if (!b) break;
      if (tryN) C.clickEl(b); else await trusted(b);
      const ok = await C.waitFor(() => (linked() && !nameDlg()) || null, { timeout: 8000, label: 'keranjang', isAborted: check }).catch(() => null);
      if (ok) break;
    }
    if (!linked()) { await cancelDialogs(); throw new Error('Keranjang kuning tidak terpasang: setelah Add, produk "' + title + '" tidak muncul di bawah Add link. Video tidak diposting. [' + snapshot() + ']'); }
    await C.waitFor(() => !dialogs().some((d) => /add product links|add link|tambah(kan)? link/i.test(C.textOf(d))) || null, { timeout: 5000, label: 'tertutup', isAborted: check }).catch(() => cancelDialogs());
    await sleep(600);
    return best.name;
  }

  // ---------------------------------------------------------------- read the showcase (sumber "Keranjang kuning")
  // TikTok shows the showcase only in the upload form, after a video is in: a 3 s blank clip made here (canvas) goes in
  // as bait, Add link → Products is read page by page (name, Product ID, price, stock, status, photo), then the dialogs
  // are cancelled and the upload is discarded (Discard → Discard). Nothing is posted. Checked on the live page, Dec 2026.
  const bigImg = (u) => String(u || '').replace(/resize-jpeg:\d+:\d+/, 'resize-jpeg:800:800');
  function showcaseRows(m) {
    return rowsOf(m).map((r) => {
      const td = qa('td', r.tr).map((t) => C.textOf(t).trim());
      const img = r.tr.querySelector('img');
      return { name: r.name, id: (td.find((t) => /^\d{8,}$/.test(t)) || ''), price: td.find((t) => /^(rp|\$|€|£|rm|₱|฿|₫)\s?[\d.,]+/i.test(t)) || '', stock: '', status: td[td.length - 1] || '', img: bigImg(img && img.src), thumb: (img && img.src) || '' };
    }).filter((p) => p.name);
  }
  async function baitVideo() {
    const c = document.createElement('canvas'); c.width = 720; c.height = 1280;
    const g = c.getContext('2d'), rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' }), parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.start();
    for (const t0 = Date.now(); Date.now() - t0 < 3200;) { g.fillStyle = (Date.now() / 300 | 0) % 2 ? '#111' : '#222'; g.fillRect(0, 0, 720, 1280); await sleep(40); }
    rec.stop();
    await new Promise((r) => { rec.onstop = r; });
    return new File(parts, 'etalase.webm', { type: 'video/webm', lastModified: Date.now() });
  }
  async function discardUpload() {
    const b = document.querySelector('[data-e2e="discard_post_button"]') || findBtn(/^(discard|buang|hapus)$/i);
    if (!b) return;
    C.clickEl(b); await sleep(800);
    const ok = await C.waitFor(() => { const d = dialogs().find((x) => /discard|buang/i.test(C.textOf(x))); return d && qa('button', d).filter(vis).filter((x) => /^(discard|buang|hapus)$/i.test(C.textOf(x))).pop(); }, { timeout: 5000, label: 'discard' }).catch(() => null);
    if (ok) { C.clickEl(ok); await sleep(1200); }
  }
  async function readShowcase(check, progress) {
    if (loginWall()) throw new Error('Login dulu ke TikTok di tab yang terbuka, lalu coba lagi');
    progress({ phase: 'file' });
    const input = await C.waitFor(fileInput, { timeout: 30000, label: 'upload', isAborted: check }).catch(() => { throw stuck('kotak pilih video'); });
    const dt = new DataTransfer();
    dt.items.add(await baitVideo());
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    try {
      progress({ phase: 'upload' });
      await waitUploaded(check, progress);
      dismissTips();
      progress({ phase: 'showcase', n: 0 });
      const m = await openShowcase(check);
      await C.waitFor(() => rowsOf(m).length || null, { timeout: 15000, label: 'produk', isAborted: check }).catch(() => {});
      const out = new Map();
      for (let p = 0; p < 60; p++) {
        if (check()) throw new Error('aborted');
        for (const r of showcaseRows(m)) if (!out.has(r.id || r.name)) out.set(r.id || r.name, r);
        progress({ phase: 'showcase', n: out.size });
        const act = C.textOf(m.querySelector('[class*="pagination-item-is-active"]'));
        const nxt = m.querySelector('[class*="pagination-item-right-arrow"]');
        if (!nxt || /disabled/i.test(String(nxt.className)) || nxt.getAttribute('aria-disabled') === 'true') break;
        C.clickEl(nxt); await sleep(1500);
        if (C.textOf(m.querySelector('[class*="pagination-item-is-active"]')) === act) break;
      }
      return { ok: true, products: [...out.values()] };
    } finally {
      await cancelDialogs().catch(() => {});
      await discardUpload().catch(() => {});
    }
  }
  /** A showcase photo as a data URL (the panel cannot read TikTok's image host itself). */
  async function imageData(url) {
    if (!/^https:\/\/[^/]+\.(ibyteimg|tiktokcdn|tiktokcdn-us|byteimg)\.com\//i.test(String(url || ''))) throw new Error('Alamat foto bukan dari TikTok');
    const b = await (await fetch(url)).blob();
    return await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); });
  }

  // ---------------------------------------------------------------- sound
  // TikTok Studio (live page): "Sounds" under the preview (.editor-entrance) opens the editor; its music panel has an
  // input "Search sounds", results .MusicPanelMusicItem__content (title ...__infoBasicTitle, a round "+" button);
  // "Save" in the top bar keeps the edit and goes back to the upload form ("Cancel" drops it).
  const soundEntry = () => qa('[class*="editor-entrance" i], button, [role="button"]').filter(vis).find((b) => /^(sounds?|suara|musik)$/i.test(C.textOf(b))) || null;
  const soundSearch = () => qa('input').filter(vis).find((i) => /search sounds|cari (suara|sound|musik)/i.test(i.placeholder || '')) || null;
  const soundItems = () => qa('[class*="MusicPanelMusicItem__content"]').filter(vis).map((el) => ({ el, title: C.textOf(el.querySelector('[class*="infoBasicTitle"]') || el), add: qa('button, [role="button"]', el).find(vis) })).filter((x) => x.add);
  /** Sounds → search `query` → "+" on the first result (random: one of the first 10) → Save. → the sound title */
  async function addSound(query, random, check) {
    const entry = await C.waitFor(soundEntry, { timeout: 15000, label: 'sounds', isAborted: check }).catch(() => { throw stuck('tombol "Sounds"'); });
    await trusted(entry);
    const box = await C.waitFor(soundSearch, { timeout: 30000, label: 'search sounds', isAborted: check }).catch(() => { throw stuck('kotak "Search sounds" di editor'); });
    await C.waitFor(() => soundItems().length || null, { timeout: 15000, label: 'sound list', isAborted: check }).catch(() => {});
    const before = soundItems().map((x) => x.title).join('|');
    await trusted(box);
    box.focus();
    await type('', [KEYS.all, KEYS.back]);
    await type(query);
    await type('', [KEYS.enter]);
    await C.waitFor(() => { const l = soundItems(); return l.length && l.map((x) => x.title).join('|') !== before ? l : null; }, { timeout: 20000, label: 'hasil sound', isAborted: check }).catch(() => {});
    await sleep(800);
    const list = soundItems();
    const cancelEd = async () => { const c = findBtn(/^(cancel|batal)$/i); if (c) { C.clickEl(c); await sleep(800); const ok = qa('[role="dialog"] button').filter(vis).find((b) => /^(discard|buang|ok|confirm|konfirmasi|yes|ya)$/i.test(C.textOf(b))); if (ok) C.clickEl(ok); } };
    if (!list.length || list.map((x) => x.title).join('|') === before) { await cancelEd(); throw new Error('Sound "' + query + '" tidak ditemukan di TikTok. Ganti kata kunci sound atau matikan saklar Sound.'); }
    const pick = random ? list[Math.floor(Math.random() * Math.min(10, list.length))] : list[0];
    await trusted(pick.add);
    await sleep(2500);
    const save = await C.waitFor(() => findBtn(/^(save|simpan)$/i), { timeout: 10000, label: 'save', isAborted: check }).catch(() => { throw stuck('tombol "Save" di editor'); });
    await trusted(save);
    await C.waitFor(() => (!soundSearch() && captionBox() && postButton()) || null, { timeout: 60000, label: 'editor tutup', isAborted: check }).catch(() => { throw new Error('Editor TikTok tidak tertutup setelah Save. [' + snapshot() + ']'); });
    await sleep(1000);
    return pick.title;
  }

  // Photo post (live page, Dec 2026): "Add sound" opens a "Sounds" dialog (For You / Favorites / Recent, "Search
  // sounds", the same .MusicPanelMusicItem__content rows) where each sound has a "Use" button.
  const photoSoundEntry = () => qa('button, [role="button"]').filter(vis).find((b) => /^\+?\s*(add sound|tambah(kan)? (sound|suara|musik))$/i.test(C.textOf(b))) || null;
  async function addPhotoSound(query, random, check) {
    const entry = await C.waitFor(photoSoundEntry, { timeout: 15000, label: 'add sound', isAborted: check }).catch(() => { throw stuck('tombol "Add sound"'); });
    await trusted(entry);
    const box = await C.waitFor(soundSearch, { timeout: 20000, label: 'search sounds', isAborted: check }).catch(() => { throw stuck('kotak "Search sounds"'); });
    await C.waitFor(() => soundItems().length || null, { timeout: 15000, label: 'sound list', isAborted: check }).catch(() => {});
    const before = soundItems().map((x) => x.title).join('|');
    await trusted(box);
    box.focus();
    await type('', [KEYS.all, KEYS.back]);
    await type(query);
    await type('', [KEYS.enter]);
    await C.waitFor(() => { const l = soundItems(); return l.length && l.map((x) => x.title).join('|') !== before ? l : null; }, { timeout: 20000, label: 'hasil sound', isAborted: check }).catch(() => {});
    await sleep(800);
    const list = soundItems();
    const close = async () => { const d = qa('[role="dialog"]').filter(vis).pop(); const x = d && qa('button', d).filter(vis).find((b) => !C.textOf(b) || /^(close|tutup|cancel|batal)$/i.test(C.textOf(b) || C.ariaOf(b))); if (x) { C.clickEl(x); await sleep(600); } };
    if (!list.length || list.map((x) => x.title).join('|') === before) { await close(); throw new Error('Sound "' + query + '" tidak ditemukan di TikTok. Ganti kata kunci sound atau matikan saklar Sound.'); }
    const pick = random ? list[Math.floor(Math.random() * Math.min(10, list.length))] : list[0];
    await trusted(pick.add);
    await sleep(2000);
    // "Use" closes the dialog; when it stays open the sound is already chosen, close it
    if (soundSearch()) await close();
    await C.waitFor(() => (!soundSearch() && postButton()) || null, { timeout: 15000, label: 'dialog sound tutup', isAborted: check }).catch(() => { throw new Error('Dialog sound TikTok tidak tertutup. [' + snapshot() + ']'); });
    await sleep(600);
    return pick.title;
  }

  // ---------------------------------------------------------------- labels (Disclose post content, AI-generated content)
  // Settings → "Show more": "Disclose post content" (switch) with "Your brand" / "Branded content" (checkboxes) and
  // "AI-generated content" (switch). Found by their words (English and Indonesian); each is switched on and read back,
  // and the post stops when a label cannot be confirmed on: an AI video is never posted without its label.
  const MORE_RE = /^(show more|tampilkan (lebih banyak|selengkapnya)|lihat (lebih banyak|selengkapnya)|more options|opsi lain(nya)?)$/i;
  const DISCLOSE_RE = /^(disclose (post )?content|ungkapkan konten|pengungkapan konten|konten (postingan|unggahan) yang diungkapkan)/i;
  const AI_RE = /^(ai[- ]generated content|konten (yang )?(dibuat|dihasilkan|buatan|hasil) (oleh |dengan )?ai|konten ai\b|label konten ai)/i;
  const BRAND_RE = /^(your brand|merek (anda|kamu|sendiri)|brand (anda|kamu|sendiri))/i;
  const BRANDED_RE = /^(branded content|konten bermerek|konten berbayar)/i;
  const OTHER_RE = /^(comment|komentar|duet|stitch|reuse|gunakan ulang|high-quality|kualitas tinggi|audience|kontrol (penonton|audiens)|allow|izinkan)/i;
  /** The smallest visible element whose own text starts with re (a setting title). */
  function titleOf(re) {
    return qa('div, span, p, label, h2, h3, h4, strong').filter(vis).filter((e) => { const t = C.textOf(e); return t.length < 70 && re.test(t); })
      .find((e) => ![...e.children].some((c) => re.test(C.textOf(c)))) || null;
  }
  const labelText = (el) => C.textOf(el.closest('label') || el.parentElement || el) || C.ariaOf(el);
  /** The switch next to a title: the nearest switch-like control around it that is not another option's checkbox. */
  function switchOf(title) {
    let anc = title;
    for (let k = 0; k < 5 && anc; k++, anc = anc.parentElement) {
      const c = qa('[role="switch"], input[type="checkbox"], [aria-checked]', anc).filter((x) => { const t = labelText(x); return !BRAND_RE.test(t) && !BRANDED_RE.test(t) && !OTHER_RE.test(t); });
      if (c.length) return c[0];
    }
    return null;
  }
  function isOn(el) {
    if (!el) return false;
    if (el.matches('input')) return !!el.checked;
    const a = el.getAttribute('aria-checked'); if (a != null) return a === 'true';
    const i = el.querySelector('input[type="checkbox"]'); if (i) return !!i.checked;
    return /(^|[-_ ])(checked|on|active|selected)\b/i.test(String(el.className));
  }
  /** Clicks a control on and answers TikTok's confirm dialog ("Turn on"). → read back on. */
  async function turnOn(get) {
    for (let t = 0; t < 3; t++) {
      const el = get(); if (!el) return false;
      if (isOn(el)) return true;
      const shown = el.matches('input') ? (el.closest('label') || (vis(el) ? el : el.parentElement)) : el;
      shown.scrollIntoView({ block: 'center' }); await sleep(250);
      if (t === 0) { if (el.matches('input')) el.click(); else C.clickEl(el); } else if (t === 1) C.clickEl(shown); else await trusted(shown);
      await sleep(700);
      const dlg = qa('[role="dialog"], [class*="modal" i]').filter(vis).pop();
      const go = dlg && qa('button', dlg).filter(vis).find((b) => /^(turn on|aktifkan|nyalakan|confirm|konfirmasi|ok|oke|got it|mengerti|continue|lanjutkan|agree|setuju)$/i.test(C.textOf(b)));
      if (go) { C.clickEl(go); await sleep(600); }
    }
    return isOn(get());
  }
  async function setLabels(job, check) {
    if (!job.aiLabel && !job.disclose) return { ai: false, disclose: false };
    if (!titleOf(job.aiLabel ? AI_RE : DISCLOSE_RE)) { const more = findBtn(MORE_RE) || qa('div, span').filter(vis).find((e) => MORE_RE.test(C.textOf(e)) && !e.children.length); if (more) { more.scrollIntoView({ block: 'center' }); C.clickEl(more); await sleep(800); } }
    if (check()) throw new Error('aborted');
    const out = { ai: false, disclose: false };
    if (job.disclose) {
      const sw = () => { const t = titleOf(DISCLOSE_RE); return t && switchOf(t); };
      if (!titleOf(DISCLOSE_RE)) throw stuck('pengaturan "Disclose post content" (Ungkapkan konten)');
      if (!(await turnOn(sw))) throw new Error('Tombol "Disclose post content" tidak bisa dinyalakan, video tidak diposting. [' + snapshot() + ']');
      await sleep(500);
      const box = () => { const t = titleOf(BRAND_RE); if (!t) return null; const l = t.closest('label'); return (l && l.querySelector('input[type="checkbox"], [role="checkbox"]')) || switchOfBrand(t); };
      if (!titleOf(BRAND_RE)) throw stuck('centang "Your brand" (Merek Anda)');
      if (!(await turnOn(box))) throw new Error('Centang "Your brand" tidak bisa dipasang, video tidak diposting. [' + snapshot() + ']');
      out.disclose = true;
    }
    if (job.aiLabel) {
      const sw = () => { const t = titleOf(AI_RE); return t && switchOf(t); };
      if (!titleOf(AI_RE)) throw stuck('pengaturan "AI-generated content" (Konten buatan AI)');
      if (!(await turnOn(sw))) throw new Error('Tombol "AI-generated content" tidak bisa dinyalakan, video tidak diposting. [' + snapshot() + ']');
      out.ai = true;
    }
    return out;
  }
  /** The checkbox of "Your brand" when it is not inside a <label>: the nearest checkbox around its words. */
  function switchOfBrand(t) {
    let anc = t;
    for (let k = 0; k < 4 && anc; k++, anc = anc.parentElement) {
      const c = qa('input[type="checkbox"], [role="checkbox"], [aria-checked]', anc).filter((x) => !BRANDED_RE.test(labelText(x)) && !DISCLOSE_RE.test(labelText(x)));
      if (c.length) return c[0];
    }
    return null;
  }

  // ---------------------------------------------------------------- finish
  /** Texts TikTok shows briefly (toasts, inline errors under the schedule or the buttons). */
  function notices() {
    return [...new Set(qa('[role="alert"], [class*="toast" i], [class*="Toast"], [class*="error" i], [class*="warn" i], [class*="tip-text" i]').filter(vis).map((el) => C.textOf(el).replace(/\s+/g, ' ').trim()).filter((t) => t && t.length > 3 && t.length < 200))].slice(0, 4);
  }

  /** Make sure nothing covers the button (an open date/time/timezone picker, a tip), then click it for real. */
  async function press(btn) {
    for (let t = 0; t < 3; t++) {
      btn.scrollIntoView({ block: 'center' }); await sleep(300);
      const r = btn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (hit && (hit === btn || btn.contains(hit))) break;
      await closePicker(); dismissTips(); await sleep(400);
    }
    await trusted(btn);
  }
  const busyOf = (btn) => !C.isEnabled(btn) || btn.getAttribute('aria-busy') === 'true' || /loading|spin/i.test(String(btn.className)) || !!btn.querySelector('[class*="loading" i], [class*="spin" i]');

  async function finish(mode, check) {
    const pick = () => (mode === 'draft' ? draftButton() : postButton());
    // TikTok can show the buttons a moment after the rest of the form
    const btn = pick() || await C.waitFor(pick, { timeout: 20000, label: 'tombol', isAborted: check }).catch(() => null);
    if (!btn && mode === 'draft') throw new Error('TikTok Studio tidak menampilkan tombol "Save draft" (Simpan draf) di halaman upload. Biasanya karena draf sudah penuh (maksimal 30): hapus beberapa di TikTok Studio → Postingan → Drafts, lalu ulangi. Atau pilih Jadwalkan. [' + snapshot() + ']');
    if (!btn) throw stuck('tombol Posting/Jadwalkan');
    if (!C.isEnabled(btn)) throw new Error('Tombol ' + C.textOf(btn) + ' di TikTok belum bisa diklik. [' + snapshot() + ']');
    const label = C.textOf(btn), startUrl = location.href;
    await press(btn);
    let reacted = false, seen = [], tries = 1;
    // a confirm dialog may follow ("Continue to post?", the content check notice)
    for (let i = 0; i < 75; i++) {
      if (check()) throw new Error('aborted');
      await sleep(1000);
      const txt = document.body.innerText;
      if (location.href !== startUrl && !/\/upload/.test(location.pathname)) return 'done';
      if (/((video|post|photos?) (has been|have been|was) (posted|scheduled|uploaded|saved)|post(ed)? scheduled|dijadwalkan|telah diposting|berhasil (diposting|dijadwalkan|disimpan)|draf (tersimpan|disimpan)|saved to drafts|draft saved|manage your posts|kelola postingan)/i.test(txt)) return 'done';
      for (const n of notices()) if (!seen.includes(n)) seen.push(n);
      const dlg = qa('[role="dialog"], [class*="modal" i]').filter(vis).pop();
      if (dlg) {
        reacted = true;
        const go = qa('button', dlg).filter(vis).find((b) => /^(post now|posting sekarang|post|posting|schedule|jadwalkan|continue|lanjutkan|confirm|konfirmasi|save|simpan|save draft|simpan draf)$/i.test(C.textOf(b)));
        if (go) { await press(go); continue; }
      }
      const b = pick();
      if (!b || busyOf(b) || C.textOf(b) !== label) reacted = true;
      if (/(something went wrong|terjadi kesalahan|coba lagi nanti|try again later|too many|terlalu sering)/i.test(txt)) throw new Error('TikTok menolak: ' + ((txt.match(/[^\n]*(something went wrong|terjadi kesalahan|coba lagi nanti|try again later|too many|terlalu sering)[^\n]*/i) || [''])[0]).slice(0, 140));
      // nothing happened after the click: the real click missed. Try a plain click, then Enter on the focused button
      if (!reacted && b && (i === 6 || i === 14)) {
        tries++;
        if (i === 6) C.clickEl(b);
        else { b.focus(); try { await chrome.runtime.sendMessage({ type: 'trustedEnter' }); } catch (e) { C.clickEl(b); } }
      }
    }
    throw new Error('Tidak ada tanda berhasil dari TikTok setelah menekan ' + label + ' (' + tries + 'x' + (reacted ? ', TikTok sempat merespons' : ', TikTok tidak merespons klik') + ')' + (seen.length ? '. Pesan TikTok: "' + seen.join('" / "') + '"' : '') + '. Cek di TikTok Studio → Postingan / Draf. [' + snapshot() + ']');
  }

  async function run(job, progress) {
    if (running) throw new Error('Tab TikTok masih mengerjakan video lain');
    running = { aborted: false };
    const check = () => running && running.aborted;
    try {
      if (loginWall()) throw new Error('Login dulu ke TikTok di tab yang terbuka, lalu coba lagi');
      progress({ phase: 'file' });
      if (job.photos) await putPhotos(check); else await putFile(job, check);
      progress({ phase: 'upload' });
      await waitUploaded(check, progress);
      dismissTips();
      let sound = '', product = '';
      if (job.sound) { progress({ phase: 'sound' }); sound = await (job.photos ? addPhotoSound : addSound)(job.sound.query || 'sound viral', !!job.sound.random, check); dismissTips(); }
      if (job.photos && job.title) { progress({ phase: 'caption' }); await writeTitle(job.title, check); }
      progress({ phase: 'caption' });
      const tags = await writeCaption(job.caption, check);
      if (job.product && !job.photos) { progress({ phase: 'product' }); product = await addProduct(job.product, check, job.anchor); }
      await setPrivacy(job.privacy);
      let labels = { ai: false, disclose: false };
      if (job.aiLabel || job.disclose) { progress({ phase: 'labels' }); labels = await setLabels(job, check); }
      if (job.mode === 'schedule') {
        progress({ phase: 'schedule' });
        const p = await chooseSchedule(check);
        await setDate(p.date, job.at);
        await setTime(p.time, job.at);
      }
      progress({ phase: 'finish' });
      await finish(job.mode, check);
      return { ok: true, sound, product, labels, tags };
    } finally {
      running = null;
    }
  }

  if (globalThis.chrome && chrome.runtime && chrome.runtime.onConnect) chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fss-tiktok') return;
    const post = (m) => { try { port.postMessage(m); } catch (e) { /* closed */ } };
    port.onMessage.addListener(async (msg) => {
      if (msg && msg.type === 'tick') { C.tick(); return; }
      try {
        if (msg.type === 'ping' || msg.type === 'status') post(Object.assign({ reqId: msg.reqId }, status()));
        else if (msg.type === 'abort') { if (running) running.aborted = true; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-begin') { file = { name: msg.name, type: msg.mime, parts: [] }; if (msg.photo) { if (msg.first) photos = []; photos.push(file); } post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-chunk') { if (!file) throw new Error('file-begin dulu'); file.parts.push(msg.data); post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'showcase') {
          if (running) throw new Error('Tab TikTok masih mengerjakan video lain');
          running = { aborted: false };
          try { post(Object.assign({ reqId: msg.reqId }, await readShowcase(() => running && running.aborted, (ev) => post({ event: 'progress', data: ev })))); } finally { running = null; }
        }
        else if (msg.type === 'image') post({ reqId: msg.reqId, ok: true, data: await imageData(msg.url) });
        else if (msg.type === 'post') post(Object.assign({ reqId: msg.reqId }, await run(msg.job, (ev) => post({ event: 'progress', data: ev }))));
      } catch (e) { post({ reqId: msg.reqId, ok: false, error: e.message === 'aborted' ? 'Dihentikan' : e.message }); }
    });
  });

  FSS.tiktok = { status, snapshot, pickerInputs, monthIn, matchScore, queryOf, queriesOf, run, setFile: (f) => { file = f; }, setPhotos: (list) => { photos = list; }, steps: { setLabels, writeCaption, putPhotos, writeTitle, addPhotoSound, readShowcase, showcaseRows, putFile, waitUploaded, writeCaption, addSound, addProduct, chooseSchedule, setDate, setTime, setPrivacy, finish, dismissTips } };
})(globalThis.FSS = globalThis.FSS || {});
