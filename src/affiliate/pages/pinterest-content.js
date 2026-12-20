/**
 * Pinterest "Buat Pin" page (id.pinterest.com/pin-creation-tool/) driven the way a person uses it: put the video in,
 * write the title, the description and the link (the affiliate link: a Pin's link is clickable), pick the board,
 * then Terbitkan now, choose "Publikasikan nanti" with a date and time, or stop there (the page keeps it as a draft).
 * The user's own Pinterest login in this browser is used as it is; no cookies or tokens are read. Port "fss-pinterest".
 *
 * Elements are found by Pinterest's own ids and data-test-id names (storyboard-*, WebsiteField, board-dropdown-*),
 * with the words a person sees (Indonesian and English) as a fallback. When a step cannot be found the error says
 * which step and lists what the page showed ("Salin diagnosa halaman" copies the same list).
 *
 * Messages: ping/status · snapshot · boards · file-begin {name,mime,size} · file-chunk {data (base64)} · post {job} · abort
 * job = { title, description, link, board, mode: 'now'|'schedule'|'draft', at (ms, schedule only) }
 */
(function (FSS) {
  'use strict';

  if (window.__fssPinterestLoaded) return;
  window.__fssPinterestLoaded = true;

  const C = FSS.common;
  const sleep = C.sleep;
  let running = null;
  let file = null; // { name, type, parts: [] }

  const qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const vis = (el) => !!el && C.isVisible(el);
  const words = (el) => (C.textOf(el) + ' ' + C.ariaOf(el)).replace(/\s+/g, ' ').trim();
  const disabled = (el) => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled');
  const buttons = (root) => qa('button, [role="button"], a[role="link"]', root).filter(vis);
  const findBtn = (re, root) => buttons(root).find((b) => re.test(C.textOf(b).trim()) || re.test(C.ariaOf(b).trim())) || null;
  const byTest = (id, root) => qa('[data-test-id="' + id + '"]', root).find(vis) || null;
  const labelOf = (el) => { const id = el.id; const l = id ? document.querySelector('label[for="' + CSS.escape(id) + '"]') : null; return (l ? C.textOf(l) : '') + ' ' + C.ariaOf(el) + ' ' + (el.getAttribute('placeholder') || ''); };

  // ---------------------------------------------------------------- page parts
  const fileInput = () => qa('#storyboard-upload-input, input[type="file"][data-test-id="storyboard-upload-input"]')[0] || qa('input[type="file"]').find((i) => /video|image|\*/i.test(i.accept || '*')) || null;
  // two layouts: the new "Buat Pin" (pin-creation-tool, storyboard-* ids) and the pin-builder Pinterest may still open
  // (title and link are textareas pin-draft-title-<id> / pin-draft-link-<id>, the description a Draft.js editor in
  // "comment-editor-container", read from the user's own page)
  const titleBox = () => qa('#storyboard-selector-title, input[data-test-id="storyboard-title-field"], textarea#storyboard-selector-title, textarea[id^="pin-draft-title-"], [data-test-id="pin-draft-title-text-area-container"] textarea').find(vis)
    || qa('input, textarea').filter(vis).find((e) => /(judul|title)/i.test(labelOf(e))) || null;
  const descBox = () => qa('[data-test-id="storyboard-description-field-container"] [contenteditable="true"], #storyboard-selector-description [contenteditable="true"], #storyboard-selector-description, [data-test-id="pin-draft-description"] [contenteditable="true"], [data-test-id="comment-editor-container"] .public-DraftEditor-content[contenteditable="true"], [data-test-id="pin-builder-draft"] .public-DraftEditor-content[contenteditable="true"]').find(vis)
    || qa('[contenteditable="true"], textarea').filter(vis).find((e) => /(deskripsi|description)/i.test(labelOf(e) + ' ' + (e.closest('[data-test-id]') ? e.closest('[data-test-id]').getAttribute('data-test-id') : ''))) || null;
  const linkBox = () => qa('#WebsiteField, input[data-test-id="website-field"], textarea[id^="pin-draft-link-"], [data-test-id="pin-draft-link"] textarea, [data-test-id="pin-draft-link"] input').find(vis) || qa('input, textarea').filter(vis).find((e) => /(tautan|link|url|situs)/i.test(labelOf(e)) && !/(title|judul|tag)/i.test(labelOf(e))) || null;
  const boardButton = () => byTest('board-dropdown-select-button') || qa('[data-test-id*="board-dropdown"] button, [data-test-id*="board-dropdown"] [role="button"]').find(vis) || findBtn(/^(pilih (sebuah )?papan|choose a board|papan|board)\b/i);
  const publishButton = () => { const nav = byTest('storyboard-creation-nav-done') || byTest('board-dropdown-save-button'); const b = nav ? (nav.matches('button, [role="button"]') ? nav : qa('button, [role="button"]', nav).find(vis)) : null; return b || findBtn(/^(terbitkan|publikasikan|publish|jadwalkan|schedule)$/i) || (/pin-builder/.test(location.pathname) ? findBtn(/^(simpan|save)$/i) : null); };

  function loginWall() {
    if (/\/login|\/signup/i.test(location.pathname)) return 'login';
    if (qa('input#email, input[name="id"][type="email"]').some(vis) && qa('input[type="password"]').some(vis)) return 'login';
    return '';
  }

  /** What the page shows now, for an error message (buttons and inputs, short). */
  function snapshot() {
    const b = qa('button, [role="button"], [role="radio"], [role="tab"], [role="combobox"]').filter(vis).map((x) => (x.getAttribute('data-test-id') ? '{' + x.getAttribute('data-test-id') + '}' : '') + (C.textOf(x) || C.ariaOf(x) || '').trim()).filter((t) => t && t.length < 60);
    const i = qa('input, textarea, [contenteditable="true"]').filter((x) => vis(x) || x.type === 'file').map((x) => (x.type || x.tagName.toLowerCase()) + (x.id ? '#' + x.id : '') + (x.getAttribute('data-test-id') ? '{' + x.getAttribute('data-test-id') + '}' : ''));
    return 'tombol: ' + [...new Set(b)].slice(0, 30).join(' | ') + ' · input: ' + i.slice(0, 14).join(', ') + ' · url: ' + location.host + location.pathname;
  }
  const stuck = (step) => new Error('Pinterest: ' + step + ' tidak ketemu. [' + snapshot() + ']');

  function status() {
    const w = loginWall();
    return { ok: true, url: location.href, login: !w, wall: w, upload: !!fileInput() || !!titleBox(), busy: !!running };
  }

  async function click(el) {
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    await sleep(150);
    C.clickEl(el);
    await sleep(400);
  }

  // ---------------------------------------------------------------- file
  async function putFile(check) {
    const input = await C.waitFor(fileInput, { timeout: 30000, label: 'upload', isAborted: check }).catch(() => { throw stuck('kotak pilih file (Buat Pin)'); });
    if (!file || (!file.blob && !file.parts.length)) throw new Error('File video belum terkirim ke tab Pinterest');
    const bin = file.blob ? [file.blob] : file.parts.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
    const f = new File(bin, file.name || 'video.mp4', { type: file.type || 'video/mp4', lastModified: Date.now() });
    const dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    file = null;
    await C.waitFor(titleBox, { timeout: 60000, label: 'detail pin', isAborted: check }).catch(() => {
      const t = document.body.innerText;
      if (/(tidak didukung|not supported|terlalu (besar|panjang)|too (large|long))/i.test(t)) throw new Error('Pinterest menolak videonya (format/ukuran/durasi)');
      throw stuck('kolom judul setelah memilih file');
    });
  }

  /** Video upload: the page shows a percentage or "Mengunggah…" while the file goes up; Terbitkan waits for it. */
  const UP_TEXT = /(mengunggah|mengupload|uploading|memproses|processing)/i;
  const UP_FAIL = /(gagal (meng)?unggah|upload failed|tidak dapat (meng)?unggah|couldn.t upload|ada yang salah)/i;
  async function waitUploaded(check, progress) {
    const t0 = Date.now();
    await C.waitFor(() => {
      const box = qa('[data-test-id*="upload"], [data-test-id*="storyboard-media"], [role="progressbar"]').filter(vis).map(C.textOf).join(' ');
      if (UP_FAIL.test(box)) throw new Error('Pinterest gagal mengunggah videonya: ' + box.slice(0, 120));
      const bar = qa('[role="progressbar"]').find(vis);
      const m = /(\d{1,3})\s?%/.exec(box) || (bar && bar.getAttribute('aria-valuenow') ? [0, bar.getAttribute('aria-valuenow')] : null);
      if ((m && Number(m[1]) < 100) || UP_TEXT.test(box)) { if (m) progress({ phase: 'upload', pct: Number(m[1]) }); return false; }
      const b = publishButton();
      return Date.now() - t0 > 1500 && !!b && !disabled(b);
    }, { timeout: 900000, interval: 1000, label: 'upload selesai', isAborted: check }).catch((e) => { if (/aborted|gagal/.test(e.message)) throw e; throw new Error('Upload ke Pinterest belum selesai setelah 15 menit. [' + snapshot() + ']'); });
  }

  // ---------------------------------------------------------------- details
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isPlain = (el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
  // a rich editor (Pinterest's description) shows its placeholder ("Describe your Pin", "Tambahkan deskripsi") while its
  // own state is empty, even when text was pushed into its DOM: that text is not saved and is gone on publish
  const PLACEHOLDER = /^(describe your pin|tambahkan deskripsi|jelaskan pin|tell everyone what your pin is about|beri tahu semua orang|ceritakan|tambahkan judul)/i;
  const richEmpty = (el) => {
    const box = el.closest('[data-test-id="storyboard-description-field-container"], [data-test-id="comment-editor-container"], .DraftEditor-root') || el.parentElement || el;
    const ph = qa('.public-DraftEditorPlaceholder-root, [class*="laceholder"]', box).filter(vis).some((x) => PLACEHOLDER.test(C.textOf(x).trim()));
    return ph || !norm(el.innerText);
  };
  const valueOf = (el) => isPlain(el) ? el.value : (richEmpty(el) ? '' : el.innerText);
  /** Put text into a rich editor the way the editor itself takes it: a paste, else an insert at the caret. */
  async function richPut(box, text) {
    box.focus();
    try { const sel = getSelection(); const r = document.createRange(); r.selectNodeContents(box); sel.removeAllRanges(); sel.addRange(r); } catch (e) { /* ok */ }
    try {
      const dt = new DataTransfer(); dt.setData('text/plain', text);
      box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) { /* no paste */ }
    await sleep(300);
    if (norm(valueOf(box)) === norm(text)) return true;
    try { box.focus(); document.execCommand('selectAll', false); document.execCommand('insertText', false, text); } catch (e) { /* no insert */ }
    await sleep(300);
    return norm(valueOf(box)) === norm(text);
  }
  // the page's own state only takes the text when the field is left (blur), like a person tabbing to the next field
  const leave = (box) => { try { box.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); box.dispatchEvent(new FocusEvent('blur')); box.blur(); } catch (e) { /* gone */ } };
  async function fill(box, text, what, typed) {
    await click(box);
    if (!typed) {
      if (isPlain(box)) { C.setText(box, text); await sleep(300); if (norm(valueOf(box)) === norm(text)) { leave(box); return; } }
      else if (await richPut(box, text)) { leave(box); return; }
    }
    // the editor kept its old text: real typing through the extension (select all, Backspace, the text)
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    if (rt) {
      await rt.sendMessage({ type: 'showTab' }).catch(() => null); // key presses only reach the tab in front
      await click(box);
      box.focus();
      const r = await rt.sendMessage({ type: 'trustedType', text: '', keys: ['all', 'back'] }).catch(() => null);
      const lines = String(text).split('\n');
      // trustedType presses its keys BEFORE the text: each line is typed first, then Enter on its own
      for (let i = 0; r && i < lines.length; i++) {
        if (lines[i]) await rt.sendMessage({ type: 'trustedType', text: lines[i], keys: [] }).catch(() => null);
        if (i < lines.length - 1) await rt.sendMessage({ type: 'trustedType', text: '', keys: ['enter'] }).catch(() => null);
      }
      await sleep(300);
    } else if (typed) { if (isPlain(box)) C.setText(box, text); else await richPut(box, text); }
    leave(box);
    if (!norm(valueOf(box))) throw new Error('Pinterest: ' + what + ' tidak masuk');
  }
  /**
   * Right before Terbitkan / Draf: the title, description and link are read again. Pinterest re-draws the form when
   * the video is processed and may drop text that was put in while it was uploading (the user saw an empty Title and
   * Description with only the Link kept). A dropped field is typed again with real key presses; still empty = stop,
   * never a Pin without its title.
   */
  async function checkDetails(job, check) {
    const want = [[titleBox, job.title || 'Video', 'judul'], [descBox, job.description, 'deskripsi'], [linkBox, job.link, 'tautan']];
    for (const [get, text, what] of want) {
      if (!text || check()) continue;
      const box = get();
      if (!box) throw stuck('kolom ' + what + ' (cek ulang)');
      if (norm(valueOf(box)) === norm(text)) continue;
      await fill(box, text, what, false);
      await sleep(400);
      const again = get();
      if (!again || !norm(valueOf(again))) throw new Error('Pinterest: ' + what + ' kosong lagi sesudah diisi ulang, Pin tidak diterbitkan. [' + snapshot() + ']');
    }
  }
  async function writeDetails(job, check) {
    const t = await C.waitFor(titleBox, { timeout: 20000, label: 'judul', isAborted: check }).catch(() => { throw stuck('kolom judul'); });
    await fill(t, job.title || 'Video', 'judul');
    if (job.description) { const d = descBox(); if (!d) throw stuck('kolom deskripsi'); await fill(d, job.description, 'deskripsi'); }
    if (job.link) {
      const l = linkBox();
      if (!l) throw stuck('kolom tautan');
      await fill(l, job.link, 'tautan');
      await sleep(600);
      if (/(tautan|url|link)[^.]{0,40}(diblokir|tidak valid|blocked|invalid)/i.test(C.textOf(l.closest('div[class]') && l.closest('div[class]').parentElement || document.body))) throw new Error('Pinterest menolak tautannya: ' + job.link);
    }
  }

  // ---------------------------------------------------------------- board
  const boardRows = () => qa('[data-test-id^="board-row-"], [data-test-id="boardWithoutSection"], [role="listbox"] [role="option"], [data-test-id="board-picker"] [role="button"]').filter(vis);
  const rowName = (r) => { const t = r.getAttribute('data-test-id') || ''; return /^board-row-/.test(t) ? t.replace(/^board-row-/, '') : C.textOf(r).split('\n')[0].trim(); };
  const closeMenu = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  async function openBoards(check) {
    const b = boardButton();
    if (!b) throw stuck('pilihan papan (board)');
    await click(b);
    await C.waitFor(() => boardRows().length || qa('#pickerSearchField').some(vis), { timeout: 8000, label: 'daftar papan', isAborted: check }).catch(() => { throw stuck('daftar papan'); });
    await sleep(500);
  }
  /** The board names the dropdown shows (for the panel's picker). */
  async function listBoards() {
    await C.waitFor(() => boardButton() || loginWall(), { timeout: 20000, label: 'halaman Buat Pin' }).catch(() => null);
    if (loginWall()) throw new Error('Login dulu ke Pinterest di tab yang terbuka, lalu coba lagi');
    if (!boardButton() || disabled(boardButton())) throw new Error('Pinterest menampilkan pilihan papan setelah ada file. Affiauto membaca papan saat posting; tulis nama papannya di kolom Papan.');
    await openBoards();
    const names = [...new Set(boardRows().map(rowName).filter((n) => n && n.length < 80))];
    closeMenu();
    return names;
  }
  async function pickBoard(name, check) {
    const b = boardButton();
    if (!b) throw stuck('pilihan papan (board)');
    const want = norm(name).toLowerCase();
    if (!want) { // no name given: the board Pinterest already shows must be a real one
      if (/^(pilih|choose|select)\b/i.test(C.textOf(b).trim())) throw new Error('Pinterest: papan belum dipilih. Tulis nama papan di layar Posting → Pinterest.');
      return C.textOf(b).trim();
    }
    if (norm(C.textOf(b)).toLowerCase() === want) return name;
    await openBoards(check);
    const all = boardRows().map(rowName).filter(Boolean);
    const search = qa('#pickerSearchField, input[data-test-id="board-picker-search"], [role="dialog"] input[type="text"], [role="listbox"] ~ * input').find(vis);
    if (search) { C.setText(search, name); await sleep(900); }
    const row = boardRows().find((r) => norm(rowName(r)).toLowerCase() === want) || boardRows().find((r) => norm(rowName(r)).toLowerCase().startsWith(want));
    if (!row) { const seen = all.slice(0, 12).join(', '); closeMenu(); throw new Error('Pinterest: papan "' + name + '" tidak ada di akun ini' + (seen ? ' (yang ada: ' + seen + ')' : '') + '. Buat papannya dulu di Pinterest atau ganti namanya.'); }
    await click(row);
    await C.waitFor(() => norm(C.textOf(boardButton())).toLowerCase().includes(want), { timeout: 5000, label: 'papan dipilih' }).catch(() => { throw new Error('Pinterest: papan "' + name + '" tidak bisa dipilih'); });
    return name;
  }

  // ---------------------------------------------------------------- schedule
  const pad = (n) => String(n).padStart(2, '0');
  const lang = () => document.documentElement.lang || navigator.language || 'id';
  const isEn = () => /^en/i.test(lang());
  /** The date the way the picker's text field is written in this language (id: 20/12/2026, en: 12/20/2026). */
  function dateText(at) { const d = new Date(at); return isEn() ? pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear() : pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear(); }
  function timeText(at) { const d = new Date(at); if (isEn()) { const h = d.getHours() % 12 || 12; return h + ':' + pad(d.getMinutes()) + ' ' + (d.getHours() < 12 ? 'AM' : 'PM'); } return pad(d.getHours()) + '.' + pad(d.getMinutes()); }
  const sameTime = (v, at) => { const d = new Date(at); const m = /(\d{1,2})[.:](\d{2})\s*(am|pm)?/i.exec(v || ''); if (!m) return false; let h = Number(m[1]) % (m[3] ? 12 : 24); if (m[3] && /pm/i.test(m[3])) h += 12; return h === d.getHours() && Number(m[2]) === d.getMinutes(); };
  const sameDate = (v, at) => { const d = new Date(at); const nums = String(v || '').match(/\d+/g) || []; return nums.includes(String(d.getFullYear())) && nums.map(Number).includes(d.getDate()) && (nums.map(Number).includes(d.getMonth() + 1) || new RegExp(new Intl.DateTimeFormat(lang(), { month: 'short' }).format(d).replace(/\./g, ''), 'i').test(v)); };

  const laterChoice = () => qa('input[type="radio"], [role="radio"]').filter((r) => vis(r) || (r.labels && r.labels[0] && vis(r.labels[0]))).find((r) => /(nanti|later|jadwal)/i.test(words(r) + ' ' + (r.labels && r.labels[0] ? C.textOf(r.labels[0]) : '') + ' ' + (r.id || '')))
    || findBtn(/(publikasikan nanti|terbitkan nanti|jadwalkan|publish at a later date|schedule)/i);
  const dateBox = () => qa('#pin-draft-schedule-date-field, input[id^="pin-draft-schedule-date"], input[data-test-id*="date"], input[name*="date" i]').find(vis) || qa('input').filter(vis).find((e) => /(tanggal|date)/i.test(labelOf(e)));
  const timeBox = () => qa('#pin-draft-schedule-time-field, input[id^="pin-draft-schedule-time"], [id^="pin-draft-schedule-time"] [role="combobox"], input[data-test-id*="time"], [data-test-id*="time"] [role="combobox"], select[name*="time" i]').find(vis) || qa('input, select, [role="combobox"]').filter(vis).find((e) => /(waktu|jam|time)/i.test(labelOf(e)));
  async function typeInto(input, text) {
    await click(input);
    C.setText(input, text);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.blur();
    await sleep(500);
  }
  async function setSchedule(at, check) {
    let r = laterChoice();
    if (!r) { // the schedule choice sits under "Opsi lainnya" / "More options" on some layouts
      const more = findBtn(/(opsi lainnya|more options|opsi lanjutan|advanced)/i);
      if (more) { await click(more); r = laterChoice(); }
    }
    if (!r) throw stuck('pilihan Publikasikan nanti (jadwal)');
    await click(r.labels && r.labels[0] && !vis(r) ? r.labels[0] : r);
    const d = await C.waitFor(dateBox, { timeout: 6000, label: 'tanggal', isAborted: check }).catch(() => { throw stuck('kolom tanggal jadwal'); });
    await typeInto(d, dateText(at));
    if (!sameDate(d.value, at)) {
      // a calendar: pick the day button carrying the date
      const want = new Date(at);
      const day = qa('[role="gridcell"] button, [role="gridcell"], button[aria-label]').filter(vis).find((b) => { const a = C.ariaOf(b) + ' ' + (b.getAttribute('data-date') || ''); return sameDate(a, at) || (Number(C.textOf(b)) === want.getDate() && !b.getAttribute('aria-disabled')); });
      if (day) await click(day);
    }
    if (!sameDate(dateBox() ? dateBox().value : '', at)) throw new Error('Pinterest: tanggal jadwal tidak bisa dipilih (' + dateText(at) + ', tertulis "' + (dateBox() ? dateBox().value : '') + '") [' + snapshot() + ']');
    const t = timeBox();
    if (!t) throw stuck('kolom jam jadwal');
    if (t.tagName === 'SELECT') {
      const o = Array.from(t.options).find((x) => sameTime(x.textContent, at) || sameTime(x.value, at));
      if (o) { t.value = o.value; t.dispatchEvent(new Event('change', { bubbles: true })); }
    } else {
      if (t.tagName === 'INPUT') await typeInto(t, timeText(at));
      const cur = () => (timeBox() && (timeBox().value || C.textOf(timeBox()))) || '';
      if (!sameTime(cur(), at)) {
        await click(t);
        const opt = qa('[role="option"], [role="listbox"] [role="button"], [data-test-id*="time"] [role="button"]').filter(vis).find((o) => sameTime(C.textOf(o), at));
        if (opt) await click(opt);
      }
    }
    const tv = timeBox() ? (timeBox().value || C.textOf(timeBox())) : '';
    if (!sameTime(tv, at)) throw new Error('Pinterest: jam jadwal tidak bisa dipilih (' + timeText(at) + ', tertulis "' + tv + '")');
  }

  // ---------------------------------------------------------------- finish
  const pinLink = () => { const a = qa('a[href*="/pin/"]').filter(vis).find((x) => /\/pin\/\d+/.test(x.href)); return a ? a.href : ''; };
  const DONE_TEXT = /(pin (anda )?(telah|sudah) (diterbitkan|dipublikasikan|dijadwalkan|disimpan)|pin (dijadwalkan|terjadwal)|your pin (has been|was) (published|scheduled)|pin (published|scheduled)|lihat pin|see (your )?pin)/i;
  async function finish(job, check) {
    const b = publishButton();
    if (!b) throw stuck('tombol Terbitkan');
    await C.waitFor(() => !disabled(publishButton()), { timeout: 30000, label: 'tombol aktif' }).catch(() => { throw new Error('Pinterest: tombol ' + C.textOf(b) + ' tidak aktif (papan belum dipilih atau video belum selesai diunggah?) [' + snapshot() + ']'); });
    await click(publishButton());
    let ok = false;
    for (let i = 0; i < 60 && !ok; i++) {
      if (check && check()) throw new Error('aborted');
      await sleep(750);
      const t = document.body.innerText;
      if (/(batas|limit|terlalu banyak|too many|spam)/i.test(t) && /(pin|unggah|upload)/i.test(t) && !titleBox()) throw new Error('Pinterest membatasi posting sementara (terlalu banyak Pin)');
      if (DONE_TEXT.test(t) || pinLink() || (!titleBox() && !fileInput() && !/pin-creation-tool|pin-builder/.test(location.pathname))) ok = true;
      else if (fileInput() && !titleBox() && i > 2) ok = true; // the page went back to an empty "Buat Pin": the Pin left
    }
    if (!ok) throw new Error('Tidak ada tanda berhasil dari Pinterest setelah menekan ' + C.textOf(b) + '. Cek profil Pinterest → Pin. [' + snapshot() + ']');
    return pinLink();
  }

  async function run(job, progress) {
    if (running) throw new Error('Tab Pinterest masih mengerjakan video lain');
    running = { aborted: false };
    const check = () => running && running.aborted;
    try {
      if (loginWall()) throw new Error('Login dulu ke Pinterest di tab yang terbuka, lalu coba lagi');
      progress({ phase: 'file' });
      await putFile(check);
      progress({ phase: 'details' });
      await writeDetails(job, check);
      progress({ phase: 'board' });
      const board = await pickBoard(job.board, check);
      progress({ phase: 'upload' });
      await waitUploaded(check, progress);
      progress({ phase: 'details' });
      await sleep(800);
      await checkDetails(job, check);
      if (job.mode === 'draft') return { ok: true, url: '', board, draft: true }; // the page keeps it in Draf; nothing published
      if (job.mode === 'schedule') { progress({ phase: 'schedule' }); await setSchedule(job.at, check); await checkDetails(job, check); }
      progress({ phase: 'finish' });
      const url = await finish(job, check);
      return { ok: true, url, board };
    } finally {
      running = null;
    }
  }

  if (globalThis.chrome && chrome.runtime && chrome.runtime.onConnect) chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fss-pinterest') return;
    const post = (m) => { try { port.postMessage(m); } catch (e) { /* closed */ } };
    port.onMessage.addListener(async (msg) => {
      if (msg && msg.type === 'tick') { C.tick(); return; }
      try {
        if (msg.type === 'ping' || msg.type === 'status') post(Object.assign({ reqId: msg.reqId }, status()));
        else if (msg.type === 'snapshot') post({ reqId: msg.reqId, ok: true, text: snapshot() });
        else if (msg.type === 'boards') post({ reqId: msg.reqId, ok: true, boards: await listBoards() });
        else if (msg.type === 'abort') { if (running) running.aborted = true; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-begin') { file = { name: msg.name, type: msg.mime, parts: [] }; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-chunk') { if (!file) throw new Error('file-begin dulu'); file.parts.push(msg.data); post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'post') post(Object.assign({ reqId: msg.reqId }, await run(msg.job, (ev) => post({ event: 'progress', data: ev }))));
      } catch (e) { post({ reqId: msg.reqId, ok: false, error: e.message === 'aborted' ? 'Dihentikan' : e.message }); }
    });
  });

  FSS.pinterest = { status, snapshot, run, listBoards, dateText, timeText, sameTime, sameDate, setFile: (f) => { file = f; }, steps: { putFile, waitUploaded, writeDetails, checkDetails, pickBoard, setSchedule, finish } };
})(globalThis.FSS = globalThis.FSS || {});
