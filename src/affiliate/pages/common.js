/**
 * FSS.common — helpers shared by the Flow and AI Studio content scripts (classic script, no imports).
 */
(function (FSS) {
  'use strict';

  // a hidden tab (the user is in another window or browser) runs its timers once a minute at worst: the panel sends a
  // tick over the port every 250 ms while it waits on this tab, and every sleep also wakes on those ticks
  const sleepers = new Set();
  function tick() { const now = Date.now(); for (const s of [...sleepers]) if (now >= s.due) { sleepers.delete(s); s.wake(); } }
  const sleep = (ms) => new Promise((r) => {
    const s = { due: Date.now() + ms, wake: () => { clearTimeout(t); r(); } };
    const t = setTimeout(() => { sleepers.delete(s); r(); }, ms);
    sleepers.add(s);
  });

  /** Poll fn() until it returns a truthy value or the timeout passes. Rejects on timeout/abort. */
  async function waitFor(fn, opts) {
    const o = Object.assign({ timeout: 5000, interval: 200, label: 'condition', isAborted: null }, opts || {});
    const start = Date.now();
    while (Date.now() - start < o.timeout) {
      if (o.isAborted && o.isAborted()) throw new Error('aborted');
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      await sleep(o.interval);
    }
    throw new Error('timeout waiting for ' + o.label);
  }

  async function withRetry(fn, opts) {
    const o = Object.assign({ retries: 3, delays: [500, 1000, 2000], isAborted: null }, opts || {});
    let last;
    for (let i = 0; i <= o.retries; i++) {
      if (o.isAborted && o.isAborted()) throw new Error('aborted');
      try { return await fn(i); } catch (e) { last = e; }
      if (i < o.retries) await sleep(o.delays[Math.min(i, o.delays.length - 1)]);
    }
    throw last || new Error('retry failed');
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const cs = getComputedStyle(el);
    return !(cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0);
  }

  function isEnabled(el) {
    if (!el) return false;
    if (el.disabled) return false;
    return !(el.getAttribute && (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('disabled') !== null));
  }

  function textOf(el) {
    return ((el.innerText !== undefined ? el.innerText : el.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function ariaOf(el) {
    return (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-tooltip') || '').trim();
  }

  function placeholderOf(el) {
    return (el.getAttribute('placeholder') || el.getAttribute('aria-placeholder') || el.getAttribute('data-placeholder') || '').trim();
  }

  function clickEl(el) {
    try {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
      el.dispatchEvent(new PointerEvent('pointerdown', init));
      el.dispatchEvent(new MouseEvent('mousedown', init));
      el.dispatchEvent(new PointerEvent('pointerup', init));
      el.dispatchEvent(new MouseEvent('mouseup', init));
      el.click();
      return true;
    } catch (e) { return false; }
  }

  function describe(el) {
    if (!el) return null;
    return {
      tag: el.tagName ? el.tagName.toLowerCase() : null,
      text: textOf(el).slice(0, 60),
      aria: ariaOf(el).slice(0, 60),
      placeholder: placeholderOf(el).slice(0, 60),
      visible: isVisible(el),
      enabled: isEnabled(el)
    };
  }

  function dataUrlToFile(dataUrl, filename) {
    const m = String(dataUrl).match(/^data:([^;]+);base64,(.*)$/);
    if (!m) throw new Error('Invalid data URL');
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], filename || 'reference.jpg', { type: m[1], lastModified: Date.now() });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  /** Fetch a media URL from the page context (works for blob:, data: and same-origin URLs with cookies). */
  async function fetchAsDataUrl(url) {
    // signed CDN links (flow-content.google) reject credentialed CORS requests; same-origin/blob work either way
    let res;
    try { res = await fetch(url, { credentials: 'omit' }); } catch (e) { res = await fetch(url, { credentials: 'include' }); }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    return { dataUrl: await blobToDataUrl(blob), mime: blob.type, size: blob.size };
  }

  /** React/Angular-safe text setter for textarea / input / contenteditable. Returns true when the box shows the text. */
  function setText(el, text) {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const read = () => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? el.value : (el.innerText || el.textContent || '');
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, '');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      setter.call(el, text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      let ok = false;
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        ok = document.execCommand('insertText', false, text);
      } catch (e) { ok = false; }
      if (!ok || norm(read()) !== norm(text)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
    }
    el.dispatchEvent(new Event('keyup', { bubbles: true }));
    const got = norm(read());
    const want = norm(text);
    return got === want || got.includes(want) || got.startsWith(want.slice(0, Math.floor(want.length * 0.9)));
  }

  FSS.common = { sleep, tick, waitFor, withRetry, isVisible, isEnabled, textOf, ariaOf, placeholderOf, clickEl, describe, dataUrlToFile, blobToDataUrl, fetchAsDataUrl, setText };
})(globalThis.FSS = globalThis.FSS || {});
