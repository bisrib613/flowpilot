/**
 * YouTube Studio upload dialog (studio.youtube.com, opened by www.youtube.com/upload) driven the way a person uses it:
 * pick the video file, write the title and the description, answer "Tidak, video ini tidak dibuat untuk anak-anak",
 * step through Berikutnya to Visibilitas, choose Publik / Pribadi / Jadwalkan (date + time), then press the last
 * button (Publikasikan / Simpan / Jadwalkan). The user's own YouTube login in this browser is used as it is; no
 * cookies or tokens are read. Port "fss-youtube".
 *
 * Elements are found by YouTube Studio's own element names and ids (ytcp-*, #title-textarea, #next-button, radio
 * names such as VIDEO_MADE_FOR_KIDS_NOT_MFK and PRIVATE), with the words a person sees (Indonesian and English) as a
 * fallback. When a step cannot be found the error says which step and lists what the page showed.
 *
 * Messages: ping/status · file-begin {name,type,size} · file-chunk {data (base64)} · post {job} · abort
 * job = { title, description, mode: 'schedule'|'draft'|'now', at (ms, schedule only), altered (bool) }
 */
(function (FSS) {
  'use strict';

  if (window.__fssYoutubeLoaded) return;
  window.__fssYoutubeLoaded = true;

  const C = FSS.common;
  const sleep = C.sleep;
  let running = null;
  let file = null; // { name, type, parts: [] }

  const qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const vis = (el) => !!el && C.isVisible(el);
  const words = (el) => (C.textOf(el) + ' ' + C.ariaOf(el)).replace(/\s+/g, ' ').trim();
  const dialog = () => qa('ytcp-uploads-dialog').find((d) => vis(d) || d.querySelector('[id="dialog"]')) || null;
  const scope = () => dialog() || document;
  const disabled = (el) => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled');
  const findBtn = (re, root) => qa('ytcp-button, button, [role="button"], tp-yt-paper-button', root).filter(vis).find((b) => re.test(C.textOf(b)) || re.test(C.ariaOf(b))) || null;
  const byIdOrWords = (ids, re, root) => ids.map((s) => qa(s, root || scope()).find(vis)).find(Boolean) || (re ? findBtn(re, root || scope()) : null);

  /** A radio by its YouTube name, else by the words on it. */
  function radio(name, re) {
    const all = qa('tp-yt-paper-radio-button, [role="radio"]', scope());
    return all.find((r) => r.getAttribute('name') === name && vis(r)) || (re ? all.filter(vis).find((r) => re.test(words(r))) : null) || null;
  }
  const checked = (r) => !!r && (r.getAttribute('aria-checked') === 'true' || r.hasAttribute('checked') || r.checked === true);

  function loginWall() {
    if (/accounts\.google\.com/.test(location.host)) return 'login';
    const t = document.body ? document.body.innerText : '';
    if (/youtube\.com$/.test(location.host) && !/studio\./.test(location.host) && /(sign in|login|masuk)/i.test(t) && !qa('input[type="file"]').length) return 'login';
    if (/(create (a |your )?channel|buat channel|membuat channel)/i.test(t) && !dialog()) return 'channel';
    return '';
  }
  const fileInput = () => qa('ytcp-uploads-file-picker input[type="file"], input[type="file"][name="Filedata"]')[0] || qa('input[type="file"]').find((i) => /video|\*/i.test(i.accept || '*')) || null;
  const titleBox = () => qa('#title-textarea #textbox, ytcp-social-suggestions-textbox#title-textarea [contenteditable="true"]', scope()).find(vis) || qa('[contenteditable="true"]', scope()).filter(vis).find((e) => /(judul|title)/i.test(C.ariaOf(e) + ' ' + (e.closest('[label]') ? e.closest('[label]').getAttribute('label') : ''))) || null;
  const descBox = () => qa('#description-textarea #textbox, ytcp-social-suggestions-textbox#description-textarea [contenteditable="true"]', scope()).find(vis) || qa('[contenteditable="true"]', scope()).filter(vis).find((e) => /(deskripsi|description|tell viewers|beri tahu penonton)/i.test(C.ariaOf(e))) || null;
  const nextButton = () => byIdOrWords(['#next-button'], /^(next|berikutnya|selanjutnya)$/i);
  const doneButton = () => byIdOrWords(['#done-button'], /^(publish|publikasikan|save|simpan|schedule|jadwalkan)$/i);

  /** What the page shows now, for an error message (buttons and inputs, short). */
  function snapshot() {
    const b = qa('ytcp-button, button, tp-yt-paper-radio-button, [role="radio"], [role="tab"]').filter(vis).map((x) => C.textOf(x) || C.ariaOf(x) || x.getAttribute('name') || '').filter((t) => t && t.length < 50);
    const i = qa('input, [contenteditable="true"]').filter((x) => vis(x) || x.type === 'file').map((x) => (x.type || 'editable') + (x.id ? '#' + x.id : ''));
    return 'tombol: ' + [...new Set(b)].slice(0, 25).join(' | ') + ' · input: ' + i.slice(0, 10).join(', ') + ' · url: ' + location.host + location.pathname;
  }
  const stuck = (step) => new Error('YouTube Studio: ' + step + ' tidak ketemu. [' + snapshot() + ']');

  function status() {
    const w = loginWall();
    return { ok: true, url: location.href, login: !w, wall: w, upload: !!fileInput() || !!dialog(), busy: !!running };
  }

  async function click(el) {
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    await sleep(150);
    C.clickEl(el);
    await sleep(350);
  }

  // ---------------------------------------------------------------- file
  /** The upload dialog: www.youtube.com/upload opens it; otherwise Buat → Upload video. */
  async function openUpload(check) {
    if (fileInput() || dialog()) return;
    const create = qa('#create-icon, ytcp-button#create-icon').find(vis) || findBtn(/^(create|buat)$/i);
    if (create) {
      await click(create);
      const item = await C.waitFor(() => qa('#text-item-0, tp-yt-paper-item, [role="menuitem"]').filter(vis).find((x) => /(upload video|upload videos|upload video|unggah video)/i.test(C.textOf(x))), { timeout: 5000, label: 'menu upload', isAborted: check }).catch(() => null);
      if (item) await click(item);
    }
  }
  async function putFile(job, check) {
    await openUpload(check);
    const input = await C.waitFor(fileInput, { timeout: 40000, label: 'upload', isAborted: check }).catch(() => { throw stuck('kotak pilih video'); });
    if (!file || (!file.blob && !file.parts.length)) throw new Error('File video belum terkirim ke tab YouTube');
    const bin = file.blob ? [file.blob] : file.parts.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
    const f = new File(bin, file.name || 'video.mp4', { type: file.type || 'video/mp4', lastModified: Date.now() });
    const dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    file = null;
    await C.waitFor(titleBox, { timeout: 60000, label: 'detail', isAborted: check }).catch(() => {
      const t = document.body.innerText;
      if (/(daily upload limit|batas upload harian|upload limit|batas upload)/i.test(t)) throw new Error('YouTube: batas upload harian tercapai');
      if (/(verify|verifikasi)/i.test(t) && /(phone|telepon|nomor)/i.test(t)) throw new Error('YouTube minta verifikasi akun (nomor HP)');
      throw stuck('halaman detail video setelah memilih file');
    });
  }

  /** Upload progress at the bottom of the dialog: "Mengupload 45%" / "Uploading 45% … " → done when no % is left. */
  const progressText = () => qa('ytcp-video-upload-progress .progress-label, ytcp-video-upload-progress, .progress-label', scope()).map(C.textOf).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const UPLOADING = /(upload\w*|unggah\w*|mengupload|mengunggah)[^%]{0,12}?\d{1,3}\s?%|\d{1,3}\s?%[^.]{0,20}(upload|unggah)/i;
  const UP_FAIL = /(upload failed|upload gagal|gagal (meng)?upload|gagal (meng)?unggah|couldn.t upload|processing abandoned|pemrosesan dibatalkan|duplicate|duplikat)/i;
  async function waitUploaded(check, progress) {
    const t0 = Date.now();
    await C.waitFor(() => {
      const p = progressText();
      if (UP_FAIL.test(p)) throw new Error('YouTube menolak uploadnya: ' + p.slice(0, 140));
      const m = /(\d{1,3})\s?%/.exec(p);
      if (m && UPLOADING.test(p)) { progress({ phase: 'upload', pct: Number(m[1]) }); return false; }
      // "Upload selesai", "Memproses…", "Pemeriksaan selesai", "Processing up to SD": the file is on YouTube
      return !!p && Date.now() - t0 > 1500 && !/(menunggu|waiting|starting|memulai)/i.test(p);
    }, { timeout: 900000, interval: 1000, label: 'upload selesai', isAborted: check }).catch((e) => { if (/aborted|menolak/.test(e.message)) throw e; throw new Error('Upload ke YouTube belum selesai setelah 15 menit. [' + snapshot() + ']'); });
  }

  // ---------------------------------------------------------------- details
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  async function fill(box, text, what) {
    await click(box);
    C.setText(box, text);
    await sleep(300);
    if (norm(box.innerText) === norm(text)) return;
    // the editor kept its old text: real typing through the extension (select all, Backspace, the text)
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    if (rt) {
      box.focus();
      const r = await rt.sendMessage({ type: 'trustedType', text: '', keys: ['all', 'back'] }).catch(() => null);
      const lines = String(text).split('\n');
      for (let i = 0; r && i < lines.length; i++) await rt.sendMessage({ type: 'trustedType', text: lines[i], keys: i < lines.length - 1 ? ['enter'] : [] }).catch(() => null);
      await sleep(300);
    }
    if (!norm(box.innerText)) throw new Error('YouTube Studio: ' + what + ' tidak masuk');
  }
  async function writeDetails(job, check) {
    const t = await C.waitFor(titleBox, { timeout: 20000, label: 'judul', isAborted: check }).catch(() => { throw stuck('kotak judul'); });
    await fill(t, job.title || 'Video', 'judul');
    if (job.description) { const d = descBox(); if (d) await fill(d, job.description, 'deskripsi'); }
  }

  /** "Tidak, video ini tidak dibuat untuk anak-anak" (always). */
  async function notForKids(check) {
    const NOT = /(not made for kids|tidak dibuat untuk anak|bukan untuk anak)/i;
    let r = radio('VIDEO_MADE_FOR_KIDS_NOT_MFK', NOT);
    if (!r) {
      // further down the details page
      const s = qa('#audience, ytkc-made-for-kids-select, ytcp-video-metadata-editor-basics', scope())[0];
      if (s) s.scrollIntoView({ block: 'center' });
      r = await C.waitFor(() => radio('VIDEO_MADE_FOR_KIDS_NOT_MFK', NOT), { timeout: 8000, label: 'anak-anak', isAborted: check }).catch(() => null);
    }
    if (!r) throw stuck('pilihan "Tidak, video ini tidak dibuat untuk anak-anak"');
    if (!checked(r)) await click(r);
    await C.waitFor(() => checked(radio('VIDEO_MADE_FOR_KIDS_NOT_MFK', NOT)), { timeout: 4000, label: 'anak-anak dipilih' }).catch(() => { throw new Error('YouTube Studio: "Tidak, video ini tidak dibuat untuk anak-anak" tidak bisa dipilih'); });
  }

  /** "Konten yang diubah / sintetis": Ya for videos made with AI (YouTube's own rule for realistic AI video). */
  async function alteredContent(yes) {
    const YES = /^(ya|yes)\b/i, NO = /^(tidak|no)\b/i;
    const find = () => radio(yes ? 'VIDEO_HAS_ALTERED_CONTENT_YES' : 'VIDEO_HAS_ALTERED_CONTENT_NO', null)
      || qa('tp-yt-paper-radio-group, [role="radiogroup"]', scope()).filter((g) => /(altered|sintetis|diubah|synthetic)/i.test(C.textOf(g.closest('section, div') || g))).map((g) => qa('tp-yt-paper-radio-button, [role="radio"]', g).find((r) => (yes ? YES : NO).test(C.textOf(r)))).find(Boolean);
    let r = find();
    if (!r) { const more = qa('#toggle-button', scope()).find((b) => vis(b) && /(show more|tampilkan lainnya|selengkapnya)/i.test(C.textOf(b))); if (more) { await click(more); r = find(); } }
    if (r && !checked(r)) await click(r);
    return !!r;
  }

  // ---------------------------------------------------------------- steps → visibility
  const visibilityShown = () => !!radio('PRIVATE', /^(pribadi|private)\b/i) || !!radio('PUBLIC', /^(publik|public)\b/i);
  async function toVisibility(check) {
    for (let i = 0; i < 6 && !visibilityShown(); i++) {
      if (check && check()) throw new Error('aborted');
      const n = nextButton();
      if (!n) throw stuck('tombol Berikutnya');
      await C.waitFor(() => !disabled(nextButton()), { timeout: 15000, label: 'berikutnya aktif' }).catch(() => { throw new Error('YouTube Studio: tombol Berikutnya tidak aktif (judul kosong atau pilihan anak-anak belum dipilih?) [' + snapshot() + ']'); });
      await click(nextButton());
      await sleep(900);
    }
    if (!visibilityShown()) throw stuck('langkah Visibilitas');
  }

  // ---------------------------------------------------------------- schedule
  const pad = (n) => String(n).padStart(2, '0');
  const lang = () => document.documentElement.lang || navigator.language || 'en-US';
  /** The date the way the Studio's own picker writes it in this language ("8 Des 2026", "Dec 8, 2026"). */
  function dateText(at) {
    const d = new Date(at), l = lang();
    try { return new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short', year: 'numeric' }).format(d).replace(/\./g, ''); } catch (e) { return d.getDate() + ' ' + (d.getMonth() + 1) + ' ' + d.getFullYear(); }
  }
  function timeText(at) {
    const d = new Date(at);
    if (/^en/i.test(lang())) { const h = d.getHours() % 12 || 12; return h + ':' + pad(d.getMinutes()) + ' ' + (d.getHours() < 12 ? 'AM' : 'PM'); }
    return pad(d.getHours()) + '.' + pad(d.getMinutes());
  }
  const sameTime = (v, at) => { const d = new Date(at); const m = /(\d{1,2})[.:](\d{2})\s*(am|pm|pagi|sore|malam)?/i.exec(v || ''); if (!m) return false; let h = Number(m[1]) % (m[3] ? 12 : 24); if (m[3] && /pm|sore|malam/i.test(m[3])) h += 12; return h === d.getHours() && Number(m[2]) === d.getMinutes(); };

  async function typeInto(input, text) {
    input.focus();
    C.setText(input, text);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    await sleep(500);
  }
  async function setSchedule(at, check) {
    const opener = radio('SCHEDULE', /^(schedule|jadwalkan|jadwal)\b/i) || byIdOrWords(['#second-container-expand-button', '#schedule-radio-button'], /^(schedule|jadwalkan)$/i);
    if (!opener) throw stuck('pilihan Jadwalkan');
    await click(opener);
    const trig = await C.waitFor(() => qa('#datepicker-trigger, ytcp-date-picker ytcp-dropdown-trigger, ytcp-text-dropdown-trigger#datepicker-trigger', scope()).find(vis), { timeout: 8000, label: 'tanggal', isAborted: check }).catch(() => { throw stuck('kotak tanggal jadwal'); });
    // date: the picker has a text field; typing the date + Enter sets it
    await click(trig);
    const dIn = await C.waitFor(() => qa('ytcp-date-picker input, tp-yt-paper-dialog ytcp-date-picker input, #input-1 input').find(vis), { timeout: 5000, label: 'isi tanggal' }).catch(() => null);
    if (!dIn) throw stuck('isian tanggal');
    await typeInto(dIn, dateText(at));
    const want = new Date(at);
    const dateOk = () => { const t = C.textOf(qa('#datepicker-trigger', scope()).find(vis) || trig); return t.includes(String(want.getFullYear())) && new RegExp('(^|\\D)' + want.getDate() + '(\\D|$)').test(t); };
    if (!dateOk()) { const esc = qa('tp-yt-paper-dialog').find(vis); if (esc) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })); throw new Error('YouTube Studio: tanggal jadwal tidak bisa dipilih (' + dateText(at) + ') [' + snapshot() + ']'); }
    // time: a text field with a 15-minute list; typing the time + Enter keeps it
    const tIn = qa('#time-of-day-container input, ytcp-datetime-picker #time-of-day-container input, ytcp-form-input-container#time-of-day-container input', scope()).find(vis);
    if (!tIn) throw stuck('isian jam jadwal');
    await typeInto(tIn, timeText(at));
    if (!sameTime(tIn.value, at)) {
      // pick from the list the field opens
      await click(tIn);
      const opt = qa('tp-yt-paper-item, [role="option"]').filter(vis).find((o) => sameTime(C.textOf(o), at));
      if (opt) await click(opt);
    }
    if (!sameTime(tIn.value, at)) throw new Error('YouTube Studio: jam jadwal tidak bisa dipilih (' + timeText(at) + ', tertulis "' + tIn.value + '")');
  }

  async function setVisibility(job, check) {
    if (job.mode === 'schedule') return setSchedule(job.at, check);
    const r = job.mode === 'draft' ? radio('PRIVATE', /^(pribadi|private)\b/i) : radio('PUBLIC', /^(publik|public)\b/i);
    if (!r) throw stuck(job.mode === 'draft' ? 'pilihan Pribadi' : 'pilihan Publik');
    if (!checked(r)) await click(r);
    await C.waitFor(() => checked(r), { timeout: 4000, label: 'visibilitas' }).catch(() => { throw new Error('YouTube Studio: visibilitas ' + (job.mode === 'draft' ? 'Pribadi' : 'Publik') + ' tidak bisa dipilih'); });
  }

  // ---------------------------------------------------------------- finish
  const videoLink = () => { const a = qa('a[href*="youtu.be/"], a[href*="youtube.com/shorts/"], a[href*="youtube.com/watch"]').find((x) => x.closest('ytcp-video-info, ytcp-uploads-dialog, ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog')); return a ? a.href : ''; };
  const DONE_TEXT = /(video (published|scheduled|saved|dipublikasikan|dijadwalkan|disimpan)|telah (dipublikasikan|dijadwalkan|disimpan)|published|dipublikasikan|scheduled|dijadwalkan|still processing|masih (di)?proses)/i;
  async function finish(job, check) {
    const link = videoLink();
    const b = doneButton();
    if (!b) throw stuck('tombol Publikasikan / Simpan / Jadwalkan');
    await C.waitFor(() => !disabled(doneButton()), { timeout: 30000, label: 'tombol simpan aktif' }).catch(() => { throw new Error('YouTube Studio: tombol ' + C.textOf(b) + ' tidak aktif [' + snapshot() + ']'); });
    await click(doneButton());
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) {
      if (check && check()) throw new Error('aborted');
      await sleep(750);
      // "Tetap publikasikan" when the copyright checks are still running
      const anyway = qa('ytcp-button, button').filter(vis).find((x) => /^(publish anyway|tetap publikasikan|publikasikan saja)$/i.test(C.textOf(x)));
      if (anyway) { await click(anyway); continue; }
      const share = qa('ytcp-video-share-dialog, ytcp-uploads-still-processing-dialog, ytcp-prechecks-warning-dialog').find(vis);
      const t = share ? C.textOf(share) : '';
      if (share || !dialog() || DONE_TEXT.test(t)) ok = true;
      if (/(daily upload limit|batas upload harian)/i.test(document.body.innerText)) throw new Error('YouTube: batas upload harian tercapai');
    }
    if (!ok) throw new Error('Tidak ada tanda berhasil dari YouTube setelah menekan ' + C.textOf(b) + '. Cek YouTube Studio → Konten. [' + snapshot() + ']');
    const url = videoLink() || link;
    // close the "video published" card so the next upload starts clean
    const close = qa('ytcp-video-share-dialog #close-button, ytcp-uploads-still-processing-dialog #close-button, ytcp-button#close-button').find(vis) || findBtn(/^(close|tutup)$/i);
    if (close) await click(close);
    return url;
  }

  async function run(job, progress) {
    if (running) throw new Error('Tab YouTube masih mengerjakan video lain');
    running = { aborted: false };
    const check = () => running && running.aborted;
    try {
      const w = loginWall();
      if (w === 'login') throw new Error('Login dulu ke YouTube di tab yang terbuka, lalu coba lagi');
      if (w === 'channel') throw new Error('Akun ini belum punya channel YouTube: buat channel dulu di tab yang terbuka, lalu coba lagi');
      progress({ phase: 'file' });
      await putFile(job, check);
      progress({ phase: 'details' });
      await writeDetails(job, check);
      progress({ phase: 'kids' });
      await notForKids(check);
      const altered = await alteredContent(job.altered !== false);
      progress({ phase: 'upload' });
      await waitUploaded(check, progress);
      progress({ phase: 'next' });
      await toVisibility(check);
      progress({ phase: job.mode === 'schedule' ? 'schedule' : 'visibility' });
      await setVisibility(job, check);
      progress({ phase: 'finish' });
      const url = await finish(job, check);
      return { ok: true, url, altered };
    } finally {
      running = null;
    }
  }

  if (globalThis.chrome && chrome.runtime && chrome.runtime.onConnect) chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fss-youtube') return;
    const post = (m) => { try { port.postMessage(m); } catch (e) { /* closed */ } };
    port.onMessage.addListener(async (msg) => {
      if (msg && msg.type === 'tick') { C.tick(); return; }
      try {
        if (msg.type === 'ping' || msg.type === 'status') post(Object.assign({ reqId: msg.reqId }, status()));
        else if (msg.type === 'abort') { if (running) running.aborted = true; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-begin') { file = { name: msg.name, type: msg.mime, parts: [] }; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-chunk') { if (!file) throw new Error('file-begin dulu'); file.parts.push(msg.data); post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'post') post(Object.assign({ reqId: msg.reqId }, await run(msg.job, (ev) => post({ event: 'progress', data: ev }))));
      } catch (e) { post({ reqId: msg.reqId, ok: false, error: e.message === 'aborted' ? 'Dihentikan' : e.message }); }
    });
  });

  FSS.youtube = { status, snapshot, run, dateText, timeText, sameTime, setFile: (f) => { file = f; }, steps: { putFile, waitUploaded, writeDetails, notForKids, alteredContent, toVisibility, setVisibility, setSchedule, finish } };
})(globalThis.FSS = globalThis.FSS || {});
