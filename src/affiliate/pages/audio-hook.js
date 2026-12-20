/**
 * Runs in AI Studio's MAIN world at document_start. AI Studio builds the generated speech as a Blob and hands it
 * to an <audio>/player through URL.createObjectURL; the DOM player can be a custom element or a preview sample,
 * so the reliable source is the Blob itself. Every audio-looking Blob is kept (last 10) and served to the
 * isolated content script over window.postMessage: {fss:'audio-list'} → {fss:'audio-list-res', items:[{id,size,type,t}]},
 * {fss:'audio-get', id} → {fss:'audio-get-res', id, dataUrl}.
 */
(function () {
  'use strict';
  if (window.__fssAudioHook) return;
  window.__fssAudioHook = true;

  const kept = [];
  let seq = 0;

  async function looksLikeAudio(blob) {
    if (/^audio\//i.test(blob.type)) return true;
    if (blob.type && !/octet-stream/i.test(blob.type)) return false;
    try {
      const h = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
      const s = String.fromCharCode.apply(null, h);
      return s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE' || s.startsWith('ID3') || s.startsWith('OggS') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0);
    } catch (e) { return false; }
  }

  const orig = URL.createObjectURL;
  URL.createObjectURL = function (obj) {
    const url = orig.apply(this, arguments);
    try {
      if (obj instanceof Blob && obj.size > 2000) {
        looksLikeAudio(obj).then((ok) => {
          if (!ok) return;
          kept.push({ id: ++seq, url, blob: obj, t: Date.now() });
          if (kept.length > 10) kept.shift();
        });
      }
    } catch (e) { /* never break the page */ }
    return url;
  };

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window || !d || !d.fss) return;
    if (d.fss === 'audio-list') {
      window.postMessage({ fss: 'audio-list-res', items: kept.map((k) => ({ id: k.id, size: k.blob.size, type: k.blob.type, t: k.t })) }, '*');
    } else if (d.fss === 'audio-get') {
      const k = kept.find((x) => x.id === d.id);
      if (!k) { window.postMessage({ fss: 'audio-get-res', id: d.id, dataUrl: null }, '*'); return; }
      const fr = new FileReader();
      fr.onload = () => window.postMessage({ fss: 'audio-get-res', id: d.id, dataUrl: fr.result }, '*');
      fr.readAsDataURL(k.blob.type ? k.blob : new Blob([k.blob], { type: 'audio/wav' }));
    }
  });
})();
