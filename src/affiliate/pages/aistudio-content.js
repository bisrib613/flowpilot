/*
 * Adopted from Affiauto v07.1 content/aistudio/aistudio-content.js. Flowpilot changes (checked on the live page
 * 2026-12-21): the Speaker is picked in the "Speaker settings" panel (search "Search voices", the voice card is a button
 * named after the voice); the new audio is taken only from data:/blob: sources (a voice preview sample has an https src).
 */
/**
 * AI Studio speech automation (no API). Works with the speech Playground (speech block with "Speaker 1 - <voice>",
 * "Style", "+ Expression", Run settings → Speaker settings) and the older generate-speech layout
 * (style-instructions textarea + script textarea + voice combobox).
 * Steps: wait for the editor → type the VO → pick the voice → optional style → Run → take the NEW audio Blob
 * captured by audio-hook.js (MAIN world) → fall back to a new <audio> src. Port name "fss-aistudio".
 * job = { id, text, style, preset, voice, maxRetries } (preset: the Style menu's Whisper/Friendly/Narration/Promote/Podcast)
 */
(function (FSS) {
  'use strict';

  if (window.__fssAiStudioLoaded) return;
  window.__fssAiStudioLoaded = true;

  const C = FSS.common;
  let running = null;
  // voice names of the older generate-speech page (its voice combobox shows only the name)
  const LEGACY_VOICE = /^(Zephyr|Puck|Charon|Kore|Fenrir|Leda|Orus|Aoede|Callirrhoe|Autonoe|Enceladus|Iapetus|Umbriel|Algieba|Despina|Erinome|Algenib|Rasalgethi|Laomedeia|Achernar|Alnilam|Schedar|Gacrux|Pulcherrima|Achird|Zubenelgenubi|Vindemiatrix|Sadachbia|Sadaltager|Sulafat)\b/i;

  // ---------- page bridge to audio-hook.js ----------
  function hookCall(msg, resType, match, timeout) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { window.removeEventListener('message', on); resolve(null); }, timeout || 1500);
      function on(e) {
        if (e.source !== window || !e.data || e.data.fss !== resType || (match && !match(e.data))) return;
        clearTimeout(t);
        window.removeEventListener('message', on);
        resolve(e.data);
      }
      window.addEventListener('message', on);
      window.postMessage(msg, '*');
    });
  }
  async function hookList() { const r = await hookCall({ fss: 'audio-list' }, 'audio-list-res'); return r ? r.items : null; }
  async function hookGet(id) { const r = await hookCall({ fss: 'audio-get', id }, 'audio-get-res', (d) => d.id === id, 15000); return r && r.dataUrl; }

  // ---------- editor ----------
  function editables() {
    return Array.from(document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]'))
      .filter((el) => C.isVisible(el) && C.isEnabled(el) && !el.closest('[role="dialog"], [role="menu"], [role="listbox"]'))
      .filter((el) => !/(search|cari|system instruction|chat|message|typing a prompt|enter a prompt|ketik perintah)/i.test(C.placeholderOf(el) + ' ' + C.ariaOf(el)));
  }

  /** Style box only when the box itself says so (the Playground's "Style" is a dropdown next to the editor). */
  function findBoxes() {
    const list = editables();
    const own = (el) => C.placeholderOf(el) + ' ' + C.ariaOf(el);
    const style = list.length > 1 ? list.find((el) => /(style instruction|instruksi gaya|read aloud in|style)/i.test(own(el)) && !/(type '<'|tags|start writing|paste text|speech)/i.test(own(el))) : null;
    const area = (el) => { const r = el.getBoundingClientRect(); return r.width * Math.max(r.height, 30); };
    const script = list.filter((el) => el !== style).sort((a, b) => {
      const sa = /(type '<'|tags|start writing|paste text|speech|script|teks)/i.test(own(a)) ? 1 : 0;
      const sb = /(type '<'|tags|start writing|paste text|speech|script|teks)/i.test(own(b)) ? 1 : 0;
      return sb - sa || area(b) - area(a);
    })[0] || null;
    return { style: style || null, script };
  }

  function runButton() {
    const all = Array.from(document.querySelectorAll('button, [role="button"]')).filter((b) => C.isVisible(b));
    return all.find((b) => /^run\b|^jalankan/i.test(C.textOf(b))) || all.find((b) => /^(run|jalankan)/i.test(C.ariaOf(b))) || null;
  }

  // ---------- voices ----------
  const OPTION_SEL = '[role="option"], [role="menuitem"], [role="menuitemradio"], mat-option, li, [role="radio"]';
  function speakerTrigger() {
    const els = Array.from(document.querySelectorAll('button, [role="button"], [role="combobox"], mat-select, [aria-haspopup]')).filter((el) => C.isVisible(el) && C.textOf(el).length < 60);
    return els.find((el) => /speaker\s*1|pembicara\s*1/i.test(C.textOf(el) + ' ' + C.ariaOf(el)))
      || els.find((el) => /^voice\b|suara/i.test(C.ariaOf(el)))
      || els.find((el) => LEGACY_VOICE.test(C.textOf(el)) && /combobox|listbox|true/i.test((el.getAttribute('role') || '') + (el.getAttribute('aria-haspopup') || '')))
      || null;
  }
  function voiceOf(text) { return (String(text).replace(/speaker\s*\d+\s*[-–:]?\s*/i, '').trim().split(/[\s,·(]/)[0] || '').trim(); }

  async function openVoiceList() {
    const trig = speakerTrigger();
    if (!trig) return { trig: null, options: [] };
    C.clickEl(trig);
    let options = [];
    try {
      options = await C.waitFor(() => { const o = Array.from(document.querySelectorAll(OPTION_SEL)).filter((x) => C.isVisible(x) && !trig.contains(x) && C.textOf(x).length < 120); return o.length ? o : null; }, { timeout: 3000, interval: 150, label: 'voice list' });
    } catch (e) { options = []; }
    return { trig, options };
  }
  function closeMenus() { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }

  async function listVoices() {
    const { trig, options } = await openVoiceList();
    const names = Array.from(new Set(options.map((o) => voiceOf(C.textOf(o))).filter((n) => /^[A-Z][a-zA-Z]+$/.test(n))));
    closeMenus();
    return { current: trig ? voiceOf(C.textOf(trig)) : null, voices: names };
  }

  async function selectVoice(name) {
    if (!name) return { ok: true, detail: 'suara bawaan' };
    const want = new RegExp('(^|\\s|-)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i');
    const trig0 = speakerTrigger();
    if (trig0 && want.test(C.textOf(trig0))) return { ok: true, detail: 'sudah ' + name };
    const { trig, options } = await openVoiceList();
    if (!trig) return { ok: false, detail: 'pemilih suara tidak ditemukan (pakai suara yang sedang aktif)' };
    // 2026-12 page: Speaker 1 opens the "Speaker settings" side panel (search box + one button per voice card)
    const panel = document.querySelector('.ms-sliding-right-panel-dialog');
    if (panel && C.isVisible(panel)) {
      const card = () => Array.from(panel.querySelectorAll('button')).find((b) => C.isVisible(b) && (b.getAttribute('aria-label') || '').trim().toLowerCase() === name.toLowerCase());
      let c = card();
      if (!c) {
        const box = Array.from(panel.querySelectorAll('input')).find((i) => C.isVisible(i) && /search/i.test(C.placeholderOf(i) + ' ' + C.ariaOf(i)));
        if (box) { C.setText(box, name); c = await C.waitFor(card, { timeout: 4000, interval: 250, label: 'voice card' }).catch(() => null); }
      }
      if (c) C.clickEl(c);
      await C.sleep(600);
      const close = Array.from(panel.querySelectorAll('button')).find((b) => /close panel/i.test(C.ariaOf(b)));
      if (close) { C.clickEl(close); await C.sleep(600); } else closeMenus();
      const now = speakerTrigger();
      if (!c) return { ok: false, detail: 'suara ' + name + ' tidak ada di daftar (pakai ' + (now ? voiceOf(C.textOf(now)) : 'suara aktif') + ')' };
      return { ok: !!now && want.test(C.textOf(now)), detail: 'pilih ' + name };
    }
    const opt = options.find((o) => want.test(C.textOf(o)));
    if (!opt) { closeMenus(); return { ok: false, detail: 'suara ' + name + ' tidak ada di daftar (pakai ' + voiceOf(C.textOf(trig)) + ')' }; }
    C.clickEl(opt);
    await C.sleep(500);
    closeMenus();
    const now = speakerTrigger();
    return { ok: !!now && want.test(C.textOf(now)), detail: 'pilih ' + name };
  }

  // ---------- result ----------
  function audioSrcs() { return Array.from(document.querySelectorAll('audio, audio source')).map((a) => a.currentSrc || a.src).filter(Boolean); }

  function errorText() {
    const el = Array.from(document.querySelectorAll('[role="alert"], mat-snack-bar-container, [class*="snack" i], [class*="error-message" i]')).find((e) => C.isVisible(e) && /(error|failed|quota|limit|try again|gagal|permission|blocked|internal)/i.test(C.textOf(e)));
    return el ? C.textOf(el).slice(0, 160) : null;
  }

  /** The 2026 Playground opens on a landing page (example cards); the editor appears after "Create new dialog". */
  async function openEditor(emit) {
    if (findBoxes().script) return;
    // the "Create new dialog" card is a mat-card (no button role). Several nested elements carry the same text: the
    // handler sits on one of them, so the innermost clickable one goes first, then its "+" button, then the outer ones
    // the "+" icon's ligature text ("add") sits right against the label: "addCreate new dialog"
    const re = /^(add\s*|\+\s*)?(create new dialog|buat dialog baru)$/i;
    const all = Array.from(document.querySelectorAll('button, [role="button"], a, div[tabindex], mat-card, [class*="card" i]')).filter((el) => C.isVisible(el) && re.test(C.textOf(el).replace(/\s+/g, ' ').trim()));
    if (!all.length) return;
    const inner = all.filter((el) => !all.some((o) => o !== el && el.contains(o)));
    const plus = inner.flatMap((el) => Array.from(el.querySelectorAll('button, [role="button"], mat-icon, [class*="icon" i]')).filter((x) => C.isVisible(x)));
    const tries = inner.concat(plus, all.filter((el) => !inner.includes(el)).reverse());
    emit({ phase: 'step', message: 'buka editor baru (Create new dialog)' });
    for (const el of tries) {
      C.clickEl(el);
      const ok = await C.waitFor(() => findBoxes().script, { timeout: 2500, interval: 250, label: 'editor' }).catch(() => null);
      if (ok) return;
    }
    // a synthetic click is ignored: a real mouse click through the extension (the page shows Chrome's debugging bar)
    const r = inner[0].getBoundingClientRect();
    try { await chrome.runtime.sendMessage({ type: 'trustedClick', x: r.left + r.width / 2, y: r.top + r.height / 2 }); } catch (e) { /* worker asleep */ }
    await C.waitFor(() => findBoxes().script, { timeout: 4000, interval: 250, label: 'editor' }).catch(() => null);
  }

  /** Only the speech page makes voices; a chat prompt (aistudio.google.com/prompts/…) never gets the VO text. */
  // a dialog made from the speech page may live under /prompts/<id>: then its run settings show a TTS model
  const onSpeechPage = () => /generate-speech|tts/i.test(location.href) || !/\/prompts\//i.test(location.pathname) || /-tts\b|\bTTS\b/.test((document.body.innerText || '').slice(0, 30000));

  /** AI Studio's speech Playground needs a linked paid API key; without one Run answers HTTP 403. */
  function keyMissing() {
    return Array.from(document.querySelectorAll('button')).some((b) => C.isVisible(b) && /no api key selected/i.test(C.ariaOf(b)));
  }
  function explain(err) {
    if (/\b403\b|permission|api key/i.test(err) && keyMissing()) return 'AI Studio menolak (HTTP 403): Generate Speech sekarang butuh API key berbayar. Di tab AI Studio klik "No API key selected" → "Link a paid API key", lalu ulangi VO. Atau pakai Audio dari Flow — mode storyboard sudah memakai suara Veo.';
    return 'AI Studio: ' + err;
  }

  /** Every voice in a fresh dialog: "New chat" clears the previous text and player, then "Create new dialog". */
  async function freshDialog(emit) {
    if (findBoxes().script) {
      const fresh = Array.from(document.querySelectorAll('button')).find((x) => C.isVisible(x) && /^(new chat|chat baru)$/i.test(C.ariaOf(x)));
      if (fresh) {
        C.clickEl(fresh);
        emit({ phase: 'step', message: 'dialog baru' });
        await C.sleep(1500);
      }
    }
    await openEditor(emit);
  }

  /**
   * Style menu of a speech block: a preset (Whisper, Friendly, Narration, Promote, Podcast) and/or the free
   * description of tone, mood and pace. The older layout has a style textarea instead (handled by the caller).
   */
  async function applyStyle(preset, text) {
    if (!preset && !text) return null;
    const trig = Array.from(document.querySelectorAll('button, [role="button"]')).find((b) => C.isVisible(b) && (/^style\b/i.test(C.ariaOf(b)) || /^style(\s|$)/i.test(C.textOf(b).replace(/arrow_drop_down/g, '').trim())));
    if (!trig) return null;
    C.clickEl(trig);
    const desc = await C.waitFor(() => Array.from(document.querySelectorAll('textarea, input')).find((x) => C.isVisible(x) && /describe the voice style|tone, mood|gaya suara/i.test(C.placeholderOf(x) + ' ' + C.ariaOf(x))) || null, { timeout: 3000, interval: 150, label: 'style menu' }).catch(() => null);
    if (!desc) { closeMenus(); return { ok: false, detail: 'menu Style tidak terbuka' }; }
    const done = [];
    if (preset) {
      const item = Array.from(document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"], button, li, div[tabindex]'))
        .find((el) => C.isVisible(el) && !el.contains(desc) && String(el.innerText || '').split('\n')[0].trim().toLowerCase() === preset.toLowerCase());
      if (item) { C.clickEl(item); done.push(preset); await C.sleep(400); }
    }
    if (text) {
      // a preset click may close the menu: open it again for the description
      let box = Array.from(document.querySelectorAll('textarea, input')).find((x) => C.isVisible(x) && /describe the voice style|tone, mood|gaya suara/i.test(C.placeholderOf(x) + ' ' + C.ariaOf(x)));
      if (!box) { C.clickEl(trig); await C.sleep(500); box = Array.from(document.querySelectorAll('textarea, input')).find((x) => C.isVisible(x) && /describe the voice style|tone, mood|gaya suara/i.test(C.placeholderOf(x) + ' ' + C.ariaOf(x))); }
      if (box && C.setText(box, text)) { box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); done.push('deskripsi'); }
    }
    await C.sleep(300);
    closeMenus();
    return { ok: done.length > 0, detail: done.length ? 'Style: ' + done.join(' + ') : 'Style tidak bisa diisi' };
  }

  /** AI Studio auto-plays the new voice: stop it once the file is taken, so the next block starts at once. */
  function quiet() { for (const a of document.querySelectorAll('audio')) { try { a.pause(); } catch (e) { /* not playing */ } } }

  async function once(job, emit) {
    let b;
    if (!onSpeechPage()) throw new Error('Tab ini halaman chat AI Studio, bukan halaman speech. VO dibuat di aistudio.google.com/generate-speech');
    await freshDialog(emit);
    try { b = await C.waitFor(() => { const x = findBoxes(); return x.script ? x : null; }, { timeout: 30000, interval: 500, label: 'editor' }); }
    catch (e) { throw new Error('Kotak teks AI Studio tidak ditemukan — pastikan sudah login dan halaman speech terbuka'); }
    const v = await selectVoice(job.voice);
    emit({ phase: 'step', message: 'suara: ' + v.detail });
    b = findBoxes();
    if (b.style && job.style) { C.setText(b.style, job.style); emit({ phase: 'step', message: 'gaya bicara diisi' }); }
    else if (job.style || job.preset) { const st = await applyStyle(job.preset, job.style); if (st) emit({ phase: 'step', message: st.detail }); b = findBoxes(); }
    if (!C.setText(b.script, job.text)) throw new Error('Teks VO tidak bisa diketik ke AI Studio');
    emit({ phase: 'step', message: 'teks VO diisi' });
    await C.sleep(400);
    const before = await hookList();
    const lastId = before && before.length ? before[before.length - 1].id : 0;
    const beforeSrc = new Set(audioSrcs());
    const errBefore = errorText();
    const run = runButton();
    if (run && C.isEnabled(run)) C.clickEl(run);
    else b.script.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true }));
    emit({ phase: 'generating' });
    const start = Date.now();
    while (Date.now() - start < 180000) {
      if (running && running.aborted) throw new Error('Dihentikan');
      await C.sleep(800);
      const items = await hookList();
      const fresh = (items || []).filter((x) => x.id > lastId);
      if (fresh.length) {
        await C.sleep(700);
        const best = fresh.sort((a, c) => c.size - a.size)[0];
        const dataUrl = await hookGet(best.id);
        if (dataUrl) { quiet(); return { dataUrl, mime: best.type || 'audio/wav', size: best.size, via: 'blob' }; }
      }
      {
        // the player itself: a page opened before install has no hook, and the 2026 speech page hands the audio
        // to its <audio> as a data: URL (no Blob for the hook to catch)
        // still generating (the Run button shows Stop): the player may hold only part of the voice
        const generating = Array.from(document.querySelectorAll('button')).some((x) => C.isVisible(x) && /^stop\b/i.test(C.textOf(x)));
        const src = generating ? null : audioSrcs().filter((s) => !beforeSrc.has(s) && /^(data:audio|blob:)/i.test(s)).pop();
        // a data: URL is the whole file at once: take it now, never wait for the preview to finish playing
        if (src) { if (!/^data:/.test(src)) await C.sleep(500); const r = await C.fetchAsDataUrl(src); quiet(); return { dataUrl: r.dataUrl, mime: r.mime, size: r.size, via: 'audio-element' }; }
      }
      const err = errorText();
      if (err && err !== errBefore) { const e = new Error(explain(err)); e.fatal = /HTTP 403/.test(e.message); throw e; }
      emit({ phase: 'waiting', elapsed: Math.round((Date.now() - start) / 1000) });
    }
    throw new Error('Audio tidak muncul sampai batas waktu');
  }

  async function run(job, emit) {
    if (running) return { ok: false, error: 'Masih ada VO lain yang dibuat' };
    running = { aborted: false };
    const max = Number.isFinite(job.maxRetries) ? job.maxRetries : 2;
    let last = null;
    try {
      for (let i = 0; i <= max; i++) {
        try {
          emit({ phase: 'attempt', attempt: i + 1, of: max + 1 });
          const audio = await once(job, emit);
          return { ok: true, audio, attempts: i + 1 };
        } catch (e) {
          last = e.message;
          if (last === 'Dihentikan' || e.fatal) break; // a missing API key does not fix itself by retrying
          emit({ phase: 'retry', message: last });
          await C.sleep(4000);
        }
      }
      return { ok: false, error: last };
    } finally { running = null; }
  }

  async function report() {
    const b = findBoxes();
    const t = speakerTrigger();
    return { url: location.href, script: !!b.script, style: !!b.style, run: !!runButton(), apiKeyMissing: keyMissing(), voiceSelector: !!t, voice: t ? voiceOf(C.textOf(t)) : null, hook: (await hookList()) !== null, audios: audioSrcs().length };
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fss-aistudio') return;
    const post = (m) => { try { port.postMessage(m); } catch (e) { /* closed */ } };
    port.onMessage.addListener(async (msg) => {
      if (msg && msg.type === 'tick') { C.tick(); return; }
      try {
        if (msg.type === 'ping') post({ reqId: msg.reqId, ok: true, url: location.href });
        else if (msg.type === 'report') post({ reqId: msg.reqId, ok: true, report: await report() });
        else if (msg.type === 'voices') post(Object.assign({ reqId: msg.reqId, ok: true }, await listVoices()));
        else if (msg.type === 'abort') { if (running) running.aborted = true; post({ reqId: msg.reqId, ok: true }); }
        else if (msg.type === 'run') post(Object.assign({ reqId: msg.reqId }, await run(msg.job, (ev) => post({ event: 'progress', data: Object.assign({ jobId: msg.job.id }, ev) }))));
      } catch (e) { post({ reqId: msg.reqId, ok: false, error: e.message }); }
    });
  });

  FSS.aistudio = { report, listVoices, openEditor, onSpeechPage, findBoxes };
})(globalThis.FSS = globalThis.FSS || {});
