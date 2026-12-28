/**
 * Facebook web composer (web.facebook.com/post/create) driven the way a person uses it: put the video in, write the
 * caption, "Tambahkan produk" with the affiliate link, then press Posting. The user's own Facebook login in this
 * browser is used as it is; no cookies or tokens are read and nothing is typed into a login form. Port "fss-facebook".
 *
 * Facebook has no stable ids: every element is found by its role and the words a person sees (Indonesian and
 * English, aria-label first). When a step cannot be found the error says which step and lists what the page showed
 * (the snapshot), so a changed layout can be fixed from the support log.
 *
 * Messages: ping/status · snapshot · file-begin {name,type,size} · file-chunk {data (base64)} · post {job} · abort
 * job = { caption, links: [link to search in "Tambahkan produk", fallback…], product (bool), autoPost (bool),
 *         music: null | { query ('' = one of the first songs Facebook suggests), quiet (music volume down) } }
 */
(function (FSS) {
  'use strict';

  if (window.__fssFacebookLoaded) return;
  window.__fssFacebookLoaded = true;

  const C = FSS.common;
  const sleep = C.sleep;
  let running = null;
  let file = null; // { name, type, parts: [] }

  const qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const vis = (el) => !!el && C.isVisible(el);
  const words = (el) => (C.ariaOf(el) + ' ' + C.textOf(el)).replace(/\s+/g, ' ').trim();
  const disabled = (el) => !el || el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled');
  const BTN = 'button, [role="button"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="link"], a[role="link"]';
  /** A clickable whose aria-label or own text matches (aria first: Facebook icons have no text). */
  const findBtn = (re, root) => qa(BTN, root).filter(vis).find((b) => re.test(C.ariaOf(b)) || re.test(C.textOf(b))) || null;
  const exactBtn = (re, root) => qa(BTN, root).filter(vis).find((b) => re.test(C.ariaOf(b).trim()) || re.test(C.textOf(b).trim())) || null;

  // ---------------------------------------------------------------- where we are
  function loginWall() {
    if (/\/(login|checkpoint)/i.test(location.pathname)) return /checkpoint/i.test(location.pathname) ? 'checkpoint' : 'login';
    if (qa('input[name="email"], input[name="pass"]').some(vis) && !editor()) return 'login';
    return '';
  }
  /** The composer: a dialog (or the create page itself) that holds the text editor. */
  const dialogs = () => qa('[role="dialog"]').filter(vis);
  const composer = () => dialogs().find((d) => qa('[contenteditable="true"][role="textbox"], [contenteditable="true"]', d).some(vis)) || null;
  const scope = () => composer() || document;
  function editor() {
    const root = composer() || document;
    const all = qa('[contenteditable="true"][role="textbox"], div[contenteditable="true"]', root).filter(vis);
    // the post text box, never a comment box or the product search
    return all.find((e) => /(pikirkan|what'?s on your mind|tulis sesuatu|write something|buat postingan|create (a )?post|katakan sesuatu|say something|deskripsi|description|describe your reel|jelaskan reel|keterangan|tambahkan keterangan|add a caption)/i.test(C.ariaOf(e) + ' ' + (e.getAttribute('aria-placeholder') || '') + ' ' + C.textOf(e.parentElement || e))) || all[0] || null;
  }
  const fileInput = () => {
    const ins = qa('input[type="file"]', scope());
    return ins.find((i) => /video/i.test(i.accept || '')) || ins.find((i) => !i.accept || /\*/.test(i.accept)) || qa('input[type="file"]').find((i) => /video/i.test(i.accept || '')) || null;
  };

  /** What the page shows now, for an error message (buttons and inputs, short). */
  function snapshot() {
    const root = scope();
    const b = qa(BTN, root).filter(vis).map((x) => (C.ariaOf(x) || C.textOf(x) || '').slice(0, 40)).filter((t) => t && t.length < 41);
    const i = qa('input, [contenteditable="true"], textarea', root).filter((x) => vis(x) || x.type === 'file').map((x) => (x.type || 'editable') + (x.getAttribute('aria-label') ? '"' + x.getAttribute('aria-label').slice(0, 30) + '"' : x.placeholder ? '"' + x.placeholder.slice(0, 30) + '"' : ''));
    return 'dialog: ' + dialogs().length + ' · tombol: ' + [...new Set(b)].slice(0, 30).join(' | ') + ' · input: ' + i.slice(0, 12).join(', ') + ' · url: ' + location.host + location.pathname;
  }
  const stuck = (step) => new Error('Facebook: ' + step + ' tidak ketemu. [' + snapshot() + ']');

  async function settled() {
    if (loginWall() && !editor()) await C.waitFor(() => !loginWall() || editor(), { timeout: 8000, label: 'halaman siap' }).catch(() => {});
  }
  function status() {
    const w = loginWall();
    return { ok: true, url: location.href, login: !w, wall: w, composer: !!editor(), opener: !!findBtn(OPEN), upload: !!fileInput() || !!findBtn(/(foto\/video|photo\/video|^video$)/i, scope()), busy: !!running };
  }

  async function click(el) {
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    await sleep(200);
    C.clickEl(el);
    await sleep(500);
  }

  // ---------------------------------------------------------------- composer
  const OPEN = /(apa yang (anda|kamu) pikirkan|what'?s on your mind|buat postingan|create (a )?post|tulis sesuatu|write something)/i;
  // a profile's Reels tab: the button that opens Create reel
  const REEL_NEW = /^(\+\s*)?(buat reel|create reel|unggah reel|upload reel|tambahkan reel|add reel|buat reels|create reels)$/i;
  const onReelPage = () => /\/reels?\/create/i.test(location.pathname) || qa('h1, h2, [role="heading"]').filter(vis).some((h) => /^(create reel|buat reel)$/i.test(C.textOf(h).trim()));
  const reelHref = () => { const a = qa('a[href*="/reels/create"], a[href*="/reel/create"]').find(vis); return a ? a.href : ''; };
  const composeReady = () => editor() || findBtn(OPEN) || (onReelPage() && fileInput()) || exactBtn(REEL_NEW);
  async function openComposer(check) {
    if (editor() || (onReelPage() && fileInput())) return;
    const opener = findBtn(OPEN) || exactBtn(REEL_NEW);
    if (opener) await click(opener);
    await C.waitFor(() => editor() || (onReelPage() && fileInput()), { timeout: 20000, label: 'composer', isAborted: check }).catch(() => { throw stuck('kotak "Buat postingan" / Create reel'); });
  }

  // ---------------------------------------------------------------- file
  async function putFile(check) {
    if (!file || !file.parts.length) throw new Error('File video belum terkirim ke tab Facebook');
    let input = fileInput();
    if (!input) {
      const media = findBtn(/(foto\/video|photo\/video|tambahkan foto|add photos?|^video$)/i, scope());
      if (media) await click(media);
      input = await C.waitFor(fileInput, { timeout: 15000, label: 'pilih video', isAborted: check }).catch(() => null);
    }
    if (!input) throw stuck('tombol Foto/video');
    const bin = file.parts.map((b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
    const f = new File(bin, file.name || 'video.mp4', { type: file.type || 'video/mp4', lastModified: Date.now() });
    const dt = new DataTransfer();
    dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    file = null;
    // the preview (a video element or a thumbnail) shows in the composer
    await C.waitFor(() => qa('video, img[src^="blob:"], [aria-label*="video" i] img', scope()).some(vis) || /(mengunggah|uploading|memproses|processing)/i.test(C.textOf(scope())), { timeout: 60000, label: 'pratinjau video', isAborted: check })
      .catch(() => { throw stuck('pratinjau video setelah memilih file'); });
  }

  // ---------------------------------------------------------------- caption
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  async function writeCaption(text, check) {
    if (!String(text || '').trim()) return;
    // Create reel: the description box comes after Next (upload → edit → details)
    for (let i = 0; i < 3 && !editor(); i++) {
      const n = nextBtn(scope());
      if (!n) break;
      await C.waitFor(() => { const b = nextBtn(scope()); return b && !disabled(b) ? b : null; }, { timeout: 120000, interval: 1000, label: 'berikutnya aktif', isAborted: check }).catch(() => {});
      await click(nextBtn(scope()) || n);
      await C.waitFor(editor, { timeout: 8000, label: 'kotak deskripsi', isAborted: check }).catch(() => {});
    }
    const box = await C.waitFor(editor, { timeout: 15000, label: 'teks', isAborted: check }).catch(() => { throw stuck('kotak teks postingan'); });
    await click(box);
    box.focus();
    // Facebook's editor (Lexical) takes real typing: the extension types through the debugger (trusted keys)
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    let typed = false;
    if (rt) {
      const lines = String(text).split('\n');
      const r = await rt.sendMessage({ type: 'trustedType', text: '', keys: ['all', 'back'] }).catch(() => null);
      if (r && r.ok) {
        typed = true;
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]) await rt.sendMessage({ type: 'trustedType', text: lines[i], keys: [] }).catch(() => null);
          if (i < lines.length - 1) await rt.sendMessage({ type: 'trustedType', text: '', keys: ['shiftenter'] }).catch(() => null);
        }
      }
    }
    if (!typed) { C.setText(box, text); }
    await sleep(700);
    // the whole caption must be in the box, not only its start: a hashtag/mention suggestion or the link preview can
    // swallow the rest while it is typed. Not whole → the box is emptied and the caption pasted in one go
    if (!captionWhole(box, text)) {
      if (rt) await rt.sendMessage({ type: 'trustedType', text: '', keys: ['all', 'back'] }).catch(() => null);
      pasteText(box, text);
      await sleep(700);
    }
    if (!captionWhole(box, text)) {
      clearBox(box);
      for (const [i, l] of String(text).split('\n').entries()) { if (i) document.execCommand('insertLineBreak'); if (l) document.execCommand('insertText', false, l); }
      await sleep(500);
    }
    if (!captionWhole(box, text)) { C.setText(box, text); await sleep(400); }
    if (!norm(box.innerText)) throw new Error('Facebook: caption tidak masuk ke kotak teks');
    if (!captionWhole(box, text)) throw new Error('Facebook: caption hanya masuk sebagian (' + norm(box.innerText).length + ' dari ' + norm(text).length + ' huruf)');
  }
  // spaces and line breaks aside, the box holds the caption to its end (Facebook may shorten a link's display a little)
  const flat = (s) => String(s || '').replace(/[\s\u200b\u00a0]+/g, '');
  function captionWhole(box, text) {
    const got = flat(box.innerText), want = flat(text);
    const tail = flat(String(text).split('\n').map((l) => l.trim()).filter((l) => l && !/https?:\/\//.test(l)).pop() || '').slice(-20);
    return got.length >= want.length * 0.95 && (!tail || got.includes(tail));
  }
  function clearBox(box) { box.focus(); const sel = window.getSelection(); const r = document.createRange(); r.selectNodeContents(box); sel.removeAllRanges(); sel.addRange(r); document.execCommand('delete'); }
  /** A paste event with the caption (Facebook's editor takes pasted text whole, line breaks included). */
  function pasteText(box, text) {
    box.focus();
    try { const dt = new DataTransfer(); dt.setData('text/plain', String(text)); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); } catch (e) { /* old page */ }
  }

  // ---------------------------------------------------------------- product
  const ADD_PRODUCT = /(tambahkan produk|tambah produk|tandai produk|tag produk|add products?|tag products?)/i;
  const DONE = /^(selesai|simpan|tambahkan|tambah|terapkan|done|save|add|apply|konfirmasi|confirm)$/i;
  const searchBox = (root) => qa('input[type="search"], input[type="text"], input:not([type]), [contenteditable="true"][role="textbox"], [role="combobox"]', root).filter(vis)
    .find((i) => i !== editor() && /(cari|search|tempel|paste|link|url|produk|product)/i.test((i.placeholder || '') + ' ' + C.ariaOf(i))) || null;
  async function typeSearch(input, text) {
    input.focus();
    const rt = globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage ? chrome.runtime : null;
    // trusted typing runs its keys before its text: clear, type the link, then Enter on its own
    const r = rt ? await rt.sendMessage({ type: 'trustedType', text: '', keys: ['all', 'back'] }).catch(() => null) : null;
    if (r && r.ok) await rt.sendMessage({ type: 'trustedType', text, keys: [] }).catch(() => null);
    await sleep(300);
    const val = () => (input.value !== undefined ? input.value : C.textOf(input));
    if (!String(val()).includes(text.slice(0, 20))) C.setText(input, text);
    await sleep(200);
    const e = r && r.ok ? await rt.sendMessage({ type: 'trustedType', text: '', keys: ['enter'] }).catch(() => null) : null;
    if (!e || !e.ok) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    }
    await sleep(1500);
  }
  /** The product rows the search shows (checkbox / option / a row with a price). */
  const resultRows = (root) => qa('[role="checkbox"], [role="option"], [role="radio"], [role="listitem"], [role="row"]', root).filter(vis)
    .filter((r) => r !== editor() && !DONE.test(C.textOf(r)) && (/(rp|\$|rm)\s?[\d.,]+|shopee|terjual|sold|produk|product/i.test(C.textOf(r)) || r.querySelector('img')));
  async function addProduct(links, check) {
    const opener = await C.waitFor(() => findBtn(ADD_PRODUCT, scope()) || findBtn(ADD_PRODUCT), { timeout: 8000, label: 'tambahkan produk', isAborted: check }).catch((e) => { if (/aborted/.test(e.message)) throw e; return null; });
    if (!opener) throw stuck('tombol "Tambahkan produk" (halaman/profil ini mungkin belum ikut program affiliate Facebook)');
    await click(opener);
    const panel = () => dialogs().filter((d) => d !== composer()).pop() || dialogs().pop() || document;
    let lastErr = '';
    for (const link of links.filter(Boolean)) {
      if (check && check()) throw new Error('aborted');
      const input = await C.waitFor(() => searchBox(panel()), { timeout: 15000, label: 'cari produk', isAborted: check }).catch(() => null);
      if (!input) throw stuck('kolom cari / tempel link produk');
      await typeSearch(input, link);
      const row = await C.waitFor(() => resultRows(panel())[0], { timeout: 20000, label: 'hasil produk', isAborted: check }).catch(() => null);
      if (!row) { lastErr = 'produk dari link ' + link.slice(0, 60) + ' tidak muncul'; continue; }
      if (row.getAttribute('aria-checked') !== 'true') await click(row.querySelector('[role="checkbox"], input[type="checkbox"]') || row);
      const done = await C.waitFor(() => { const b = exactBtn(DONE, panel()); return b && !disabled(b) ? b : null; }, { timeout: 10000, label: 'tombol selesai', isAborted: check }).catch(() => null);
      if (done) await click(done);
      // back on the composer with the product attached
      await C.waitFor(() => editor() && !searchBox(panel() === composer() ? document.createElement('div') : panel()), { timeout: 10000, label: 'kembali ke postingan' }).catch(() => {});
      return true;
    }
    // close the product panel so the post can still go out without it
    const close = exactBtn(/^(tutup|close|batal|cancel|kembali|back)$/i, panel());
    if (close) await click(close);
    throw new Error('Facebook: ' + (lastErr || 'produk tidak bisa ditambahkan') + '. [' + snapshot() + ']');
  }

  // ---------------------------------------------------------------- music (video tile "Edit" → Edit reel → Audio)
  const EDIT_VIDEO = /^(edit video|edit reel|edit)$/i;
  const AUDIO_TAB = /^(audio|musik|music)$/i;
  const FINISH_EDIT = /^(selesaikan mengedit|selesai mengedit|done editing|finish editing|selesai|done)$/i;
  // the song list: named for music (Edit reel), or (Create reel) any visible list whose rows carry a play button
  const hasPlay = (el) => qa('[role="button"], button', el).some((b) => /^(putar|play|pratinjau|preview)/i.test(C.ariaOf(b)));
  const songList = () => qa('[role="list"]').filter(vis).find((l) => /(lagu|musik|music|song|audio)/i.test(C.ariaOf(l)))
    || qa('[role="list"], [role="listbox"]').filter(vis).find((l) => qa('[role="listitem"], [role="option"]', l).filter(vis).filter(hasPlay).length >= 2) || null;
  // the search box over the songs: named for audio/music, else (other accounts: "Search", "Cari lagu", "Search songs") a
  // text box in the same panel as the song list, else any visible search box
  const typable = (i) => vis(i) && !i.disabled && /^(text|search|)$/i.test(i.type || '');
  const audioSearch = () => {
    const named = qa('input').filter(typable).find((i) => /(cari audio|search audio|cari musik|search music|cari lagu|search song|cari suara|search sound)/i.test((i.placeholder || '') + ' ' + C.ariaOf(i)));
    if (named) return named;
    const l = songList();
    for (let p = l && l.parentElement, k = 0; p && k < 8; p = p.parentElement, k++) { const i = qa('input', p).find(typable); if (i) return i; }
    return qa('input[type="search"], input[role="searchbox"], input[role="combobox"]').find(typable) || qa('input').filter(typable).find((i) => /^(cari|search)\b/i.test((i.placeholder || C.ariaOf(i) || '').trim())) || null;
  };
  /** The song rows: each list item's own button (its play button sits inside it, aria "Putar atau jeda …"). */
  const songRows = () => {
    const l = songList();
    if (!l) return [];
    return qa('[role="listitem"], [role="option"]', l).filter(vis).map((li) => (li.getAttribute('role') === 'option' ? li : null) || qa('[role="button"], button', li).find((b) => !/^(putar|play|jeda|pause|pratinjau|preview)/i.test(C.ariaOf(b))) || li).filter(Boolean);
  };
  // "Create reel" page (some accounts): the video opens straight in the reel editor, its Edit list has "Audio" and the
  // timeline a "+ Add music" row; there is no "Edit video" button on a tile
  const REEL_AUDIO = /^(audio|musik|music)$/i;
  const ADD_MUSIC = /^\+?\s*(add music|tambahkan musik|tambah musik|tambahkan audio|add audio)$/i;
  const clickableOf = (el) => (el && el.closest && el.closest(BTN)) || el;
  const textEl = (re) => qa('span, div').filter(vis).find((e) => !e.children.length && re.test(C.textOf(e).trim())) || null;
  const reelAudioEntry = () => exactBtn(ADD_MUSIC) || clickableOf(textEl(ADD_MUSIC)) || exactBtn(REEL_AUDIO) || clickableOf(textEl(REEL_AUDIO));
  const REEL_DONE = /^(selesai|done|simpan|save|terapkan|apply|tambahkan|add)$/i;
  const musicSet = () => findBtn(/^(hapus audio|remove audio|ubah audio|change audio)$/i);
  async function lowerMusic(title, check) {
    // two "Ubah volume" buttons (the video's own sound and the music): the one sharing the smallest box with the
    // music's own "Ubah audio" / "Hapus audio" button
    const btns = qa('[role="button"]').filter(vis).filter((b) => /(ubah volume|change volume|adjust volume|volume)/i.test(C.ariaOf(b)));
    const anchor = musicSet();
    const depth = (b) => { let p = b.parentElement; for (let i = 1; i < 12 && p; i++, p = p.parentElement) if (anchor && p.contains(anchor)) return i; return 99; };
    const b = btns.slice().sort((x, y) => depth(x) - depth(y) || btns.indexOf(y) - btns.indexOf(x))[0];
    if (!b) return false;
    await click(b);
    const slider = await C.waitFor(() => qa('[role="slider"]').filter(vis).find((x) => /volume/i.test(C.ariaOf(x))), { timeout: 5000, label: 'volume', isAborted: check }).catch(() => null);
    const down = findBtn(/^(kurangi volume|decrease volume|turunkan volume|volume down)$/i);
    if (!slider || !down) return false;
    for (let i = 0; i < 20 && Number(slider.getAttribute('aria-valuenow')) > 0.3; i++) { C.clickEl(down); await sleep(150); }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(400);
    return Number(slider.getAttribute('aria-valuenow')) <= 0.3;
  }
  /** Picks the song in an open song list (a keyword search first). → { title } */
  async function pickSong(music, check) {
    await C.waitFor(() => songRows().length, { timeout: 20000, label: 'daftar lagu', isAborted: check }).catch(() => { throw stuck('daftar lagu Facebook'); });
    let q = String(music.query || '').trim(), note = '';
    if (q) {
      const inp = audioSearch();
      // no search box on this account's picker: a suggested song instead of no music at all
      if (!inp) { note = 'kolom cari lagu tidak ada di Facebook akun ini, dipakai lagu saran'; q = ''; }
      else {
        const first = C.textOf(songRows()[0]);
        C.setText(inp, q);
        await C.waitFor(() => songRows().length && C.textOf(songRows()[0]) !== first, { timeout: 12000, label: 'hasil cari audio', isAborted: check }).catch(() => {});
        await sleep(800);
        if (!songRows().length) throw new Error('Facebook: tidak ada lagu untuk kata kunci "' + q + '"');
      }
    }
    pickSong.note = note;
    const rows = songRows();
    const row = q ? rows[0] : rows[Math.floor(Math.random() * Math.min(5, rows.length))];
    const leaf = qa('span, div', row).find((e) => !e.children.length && C.textOf(e) && !C.ariaOf(e));
    const title = (leaf ? C.textOf(leaf) : String(row.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || C.textOf(row)).slice(0, 80);
    await click(row);
    return title;
  }
  /** Music on the "Create reel" page: Audio (or + Add music) → song list → song → Selesai/Done, back to the reel. */
  async function addReelMusic(music, check) {
    await click(reelAudioEntry());
    // "Audio" may open a small panel with its own "Add music" first
    await C.waitFor(() => songRows().length || (exactBtn(ADD_MUSIC) && !songRows().length ? 'add' : ''), { timeout: 15000, label: 'daftar lagu', isAborted: check }).catch(() => {});
    if (!songRows().length && exactBtn(ADD_MUSIC)) await click(exactBtn(ADD_MUSIC));
    let title = '';
    try {
      title = await pickSong(music, check);
      // the song is on when the music track/"Remove audio" shows, or the picker asks to confirm it
      await C.waitFor(() => musicSet() || exactBtn(REEL_DONE) || textEl(new RegExp('^' + title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$')), { timeout: 15000, label: 'musik terpasang', isAborted: check }).catch(() => { throw stuck('musik terpasang setelah memilih lagu'); });
      let quiet = false;
      if (music.quiet) quiet = await lowerMusic(title, check).catch(() => false);
      return { title, quiet, note: pickSong.note || '' };
    } finally {
      // close the picker with its own confirm button (never Next: publish() goes on from the reel page)
      await sleep(600);
      const fin = exactBtn(REEL_DONE) || exactBtn(FINISH_EDIT);
      if (fin) await click(fin);
      else if (songList()) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })); await sleep(500); }
    }
  }
  /** Facebook's own music on the video. → { title } · throws when a step is missing (the caller posts without music). */
  async function addMusic(music, check) {
    const tileEdit = () => findBtn(/^edit video$/i, scope()) || exactBtn(EDIT_VIDEO, scope());
    const edit = await C.waitFor(() => tileEdit() || (/create reel|buat reel/i.test(document.body.innerText || '') && reelAudioEntry()), { timeout: 30000, label: 'tombol Edit video / Audio', isAborted: check }).catch(() => null);
    if (!edit) throw stuck('tombol "Edit" pada video atau "Audio" di Create reel (untuk musik)');
    if (!tileEdit()) return addReelMusic(music, check);
    await click(edit);
    try {
      const tab = await C.waitFor(() => exactBtn(AUDIO_TAB), { timeout: 20000, label: 'tab Audio', isAborted: check }).catch(() => null);
      if (!tab) throw stuck('tab "Audio" di Edit reel');
      if (!songRows().length) await click(tab);
      const title = await pickSong(music, check);
      await C.waitFor(musicSet, { timeout: 15000, label: 'musik terpasang', isAborted: check }).catch(() => { throw stuck('musik terpasang setelah memilih lagu'); });
      let quiet = false;
      if (music.quiet) quiet = await lowerMusic(title, check).catch(() => false);
      return { title, quiet, note: pickSong.note || '' };
    } finally {
      // back to the post either way ("Selesaikan mengedit" keeps the music)
      const fin = exactBtn(FINISH_EDIT) || exactBtn(/^(kembali|back)$/i);
      if (fin) await click(fin);
      await C.waitFor(editor, { timeout: 15000, label: 'kembali ke postingan' }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- post
  const POST = /^(posting|post|kirim|bagikan|bagikan sekarang|share|share now|publikasikan|publish|terbitkan|bagikan reel|share reel)$/i;
  const NEXT = /^(berikutnya|selanjutnya|lanjut|next)$/i;
  // the Buat reel dialog's first step button is "Unggah" (after the video is chosen)
  const nextBtn = (root) => exactBtn(NEXT, root) || (onReelPage() ? exactBtn(/^(unggah|upload)$/i, root) : null);
  const DONE_TEXT = /(reel (anda|kamu) (diterbitkan|sedang diproses|telah dibagikan)|your reel (is|was) (now )?(published|shared|being processed)|postingan (anda|kamu) (telah|sudah) (dibagikan|diposting|dipublikasikan)|your post (is|was) (now )?(published|shared|live)|postingan sedang diproses|video (anda|kamu) sedang diproses|your video is (being )?processed|sedang memposting|posting\.\.\.)/i;
  async function publish(check) {
    for (let i = 0; i < 4; i++) {
      const n = nextBtn(scope());
      if (!n || exactBtn(POST, scope())) break;
      await C.waitFor(() => !disabled(nextBtn(scope())), { timeout: 60000, label: 'berikutnya aktif', isAborted: check }).catch(() => {});
      await click(nextBtn(scope()));
      await sleep(800);
    }
    const b = await C.waitFor(() => exactBtn(POST, scope()), { timeout: 15000, label: 'posting', isAborted: check }).catch(() => null);
    if (!b) throw stuck('tombol Posting');
    // the button stays grey while the video is still uploading
    await C.waitFor(() => !disabled(exactBtn(POST, scope())), { timeout: 900000, interval: 1000, label: 'posting aktif', isAborted: check })
      .catch((e) => { if (/aborted/.test(e.message)) throw e; throw new Error('Facebook: tombol Posting tidak aktif setelah 15 menit (video masih diupload?). [' + snapshot() + ']'); });
    // the post box (a dialog, or the Create reel details): gone after Posting
    const hadDialog = !!composer(), had = composer() || editor(), onCreate = /\/post\/create/.test(location.pathname);
    await click(exactBtn(POST, scope()));
    let ok = false;
    for (let i = 0; i < 120 && !ok; i++) {
      if (check && check()) throw new Error('aborted');
      await sleep(1000);
      const t = document.body ? document.body.innerText : '';
      if (/(tidak dapat memposting|couldn'?t post|gagal memposting|something went wrong|terjadi kesalahan)/i.test(t)) throw new Error('Facebook menolak postingan: ' + (t.match(/(tidak dapat memposting|couldn'?t post|gagal memposting|something went wrong|terjadi kesalahan)[^\n]{0,120}/i) || [''])[0]);
      if (DONE_TEXT.test(t) || (had && !document.contains(had)) || (hadDialog && !composer()) || (onCreate && !/\/post\/create/.test(location.pathname))) ok = true;
    }
    if (!ok) throw new Error('Tidak ada tanda berhasil dari Facebook setelah menekan Posting. Cek profil/halamanmu. [' + snapshot() + ']');
    return location.href;
  }

  async function run(job, progress) {
    if (running) throw new Error('Tab Facebook masih mengerjakan video lain');
    running = { aborted: false };
    const check = () => running && running.aborted;
    try {
      // a page still loading can look like the login page for a moment: wait for the composer before deciding
      let w = loginWall();
      if (w) { await C.waitFor(() => !loginWall() || editor(), { timeout: 10000, label: 'halaman siap', isAborted: check }).catch(() => {}); w = loginWall(); }
      if (w === 'login') throw new Error('Login dulu ke Facebook di tab yang terbuka, lalu coba lagi');
      if (w === 'checkpoint') throw new Error('Facebook minta verifikasi akun (checkpoint): selesaikan sendiri di tab yang terbuka, lalu coba lagi');
      progress({ phase: 'open' });
      await openComposer(check);
      progress({ phase: 'file' });
      await putFile(check);
      let music = '', musicNote = '';
      if (job.music) {
        progress({ phase: 'music' });
        try { const m = await addMusic(job.music, check); music = m.title || 'musik'; if (m.note) musicNote = 'Musik: ' + m.note; }
        catch (e) { if (/aborted/.test(e.message)) throw e; musicNote = 'Musik tidak terpasang: ' + e.message.replace(/\s*\[[^\]]*\]\s*$/, ''); }
      }
      progress({ phase: 'caption' });
      await writeCaption(job.caption, check);
      let product = false, productNote = '';
      if (job.product && (job.links || []).some(Boolean)) {
        progress({ phase: 'product' });
        // a personal profile (or a page outside Facebook's affiliate program) has no "Tambahkan produk": the post still
        // goes out, the link stays in the caption
        try { product = await addProduct(job.links, check); }
        catch (e) { if (/aborted/.test(e.message)) throw e; productNote = 'Tanpa tag produk: ' + e.message.replace(/\s*\[[^\]]*\]\s*$/, '').replace(/^Facebook:\s*/, '') + ' Link tetap ada di caption.'; }
      }
      if (job.autoPost === false) return { ok: true, posted: false, product, music, musicNote, productNote };
      progress({ phase: 'post' });
      const url = await publish(check);
      return { ok: true, posted: true, product, url, music, musicNote, productNote };
    } finally {
      running = null;
    }
  }

  if (globalThis.chrome && chrome.runtime && chrome.runtime.onConnect) chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fss-facebook') return;
    const post = (m) => { try { port.postMessage(m); } catch (e) { /* closed */ } };
    port.onMessage.addListener(async (msg) => {
      if (msg && msg.type === 'tick') { C.tick(); return; }
      try {
        if (msg.type === 'ping') post(Object.assign({ reqId: msg.reqId }, status()));
        else if (msg.type === 'status') { await settled(); post(Object.assign({ reqId: msg.reqId }, status(), { why: loginWall() ? location.pathname + ' · inputs ' + qa('input[name="email"], input[name="pass"]').length : '' })); }
        else if (msg.type === 'snapshot') post({ reqId: msg.reqId, ok: true, text: snapshot() });
        else if (msg.type === 'abort') { if (running) running.aborted = true; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'compose-ready') {
          // the post box, or the "Apa yang Anda pikirkan?" button that opens it (a login wall counts: run() explains it)
          const ok = await C.waitFor(() => composeReady() || reelHref() || loginWall(), { timeout: 12000, label: 'kotak postingan' }).catch(() => null);
          post({ reqId: msg.reqId, ok: true, ready: !!(ok && (composeReady() || loginWall())), url: location.href, reelHref: editor() || onReelPage() ? '' : reelHref(), where: location.pathname });
        }
        else if (msg.type === 'file-begin') { file = { name: msg.name, type: msg.mime, parts: [] }; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'file-chunk') { if (!file) throw new Error('file-begin dulu'); file.parts.push(msg.data); post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'post') post(Object.assign({ reqId: msg.reqId }, await run(msg.job, (ev) => post({ event: 'progress', data: ev }))));
      } catch (e) { post({ reqId: msg.reqId, ok: false, error: e.message === 'aborted' ? 'Dihentikan' : e.message }); }
    });
  });

  FSS.facebook = { status, snapshot, run, setFile: (f) => { file = f; }, steps: { openComposer, putFile, addMusic, writeCaption, addProduct, publish } };
})(globalThis.FSS = globalThis.FSS || {});
