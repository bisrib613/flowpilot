// Adopted from Affiauto v07.1 audio.js (WebAudio helpers: duration, joining speaker segments, WAV encoding).
// Audio helpers (WebAudio): duration, joining speaker segments into one scene VO, WAV encoding.

let ctxp = null;
function ac() { if (!ctxp) ctxp = new (window.AudioContext || window.webkitAudioContext)(); return ctxp; }

export async function decode(blob) { return ac().decodeAudioData(await blob.arrayBuffer()); }

export async function duration(blob) { try { return await Promise.race([decode(blob).then((b) => b.duration), new Promise((ok) => setTimeout(() => ok(0), 30000))]); } catch (e) { return 0; } }

/**
 * When the last speech in a clip ends (seconds): the end of the last 50 ms window louder than -35 dBFS, so a clip whose
 * line finished early can be cut there instead of carrying silence. 0 when the clip has no audible sound.
 */
export async function speechEnd(blob) {
  let buf;
  try { buf = await decode(blob); } catch (e) { return 0; }
  const data = buf.getChannelData(0);
  const win = Math.round(buf.sampleRate * 0.05);
  const limit = Math.pow(10, -35 / 20);
  for (let end = data.length; end - win > 0; end -= win) {
    let sum = 0;
    for (let i = end - win; i < end; i++) sum += data[i] * data[i];
    if (Math.sqrt(sum / win) > limit) return end / buf.sampleRate;
  }
  return 0;
}

export function encodeWav(buffer) {
  const ch = Math.min(2, buffer.numberOfChannels);
  const rate = buffer.sampleRate;
  const len = buffer.length;
  const data = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true); data.setUint32(24, rate, true);
  data.setUint32(28, rate * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, len * ch * 2, true);
  const chans = []; for (let c = 0; c < ch; c++) chans.push(buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); data.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([data], { type: 'audio/wav' });
}

/** Join several audio blobs with a short pause between them (two-speaker scenes). */
export async function join(blobs, gapSec) {
  if (blobs.length === 1) return blobs[0];
  const bufs = [];
  for (const b of blobs) bufs.push(await decode(b));
  const rate = bufs[0].sampleRate;
  const gap = Math.round((gapSec || 0.18) * rate);
  const total = bufs.reduce((n, b) => n + Math.round(b.duration * rate), 0) + gap * (bufs.length - 1);
  const out = ac().createBuffer(1, total, rate);
  const dst = out.getChannelData(0);
  let pos = 0;
  for (const b of bufs) {
    // resample by offline rendering when rates differ
    let src = b;
    if (b.sampleRate !== rate) {
      const off = new OfflineAudioContext(1, Math.round(b.duration * rate), rate);
      const node = off.createBufferSource(); node.buffer = b; node.connect(off.destination); node.start();
      src = await off.startRendering();
    }
    dst.set(src.getChannelData(0).subarray(0, Math.round(src.duration * rate)), pos);
    pos += Math.round(src.duration * rate) + gap;
  }
  return encodeWav(out);
}

/**
 * Where to cut one VO that reads every scene line in a row (one AI Studio run) back into one clip per line: the
 * pauses between lines. levels = loudness per frame (RMS, frameSec each), weights = how long each line is (words).
 * Returns n-1 cut times in seconds, or null when the pauses do not match the lines (then each line is made alone).
 */
export function pickCuts(levels, frameSec, weights) {
  const n = weights.length;
  if (n < 2) return [];
  const peak = levels.reduce((m, v) => Math.max(m, v), 0);
  if (!peak) return null;
  const limit = Math.max(Math.pow(10, -42 / 20), peak * 0.05);
  const loud = (i) => levels[i] > limit;
  let first = 0; while (first < levels.length && !loud(first)) first++;
  let last = levels.length - 1; while (last > first && !loud(last)) last--;
  if (last <= first) return null;
  // silent runs inside the speech, at least 0.15 s
  const runs = [];
  for (let i = first; i <= last; i++) {
    if (loud(i)) continue;
    let j = i; while (j <= last && !loud(j)) j++;
    if ((j - i) * frameSec >= 0.15) runs.push({ mid: ((i + j) / 2) * frameSec, len: (j - i) * frameSec });
    i = j;
  }
  if (runs.length < n - 1) return null;
  const t0 = first * frameSec, t1 = (last + 1) * frameSec, span = t1 - t0;
  const total = weights.reduce((a, w) => a + Math.max(1, w), 0);
  const expect = []; let acc = 0;
  for (let k = 0; k < n - 1; k++) { acc += Math.max(1, weights[k]); expect.push(t0 + span * acc / total); }
  const fits = (cuts) => {
    const edges = [t0].concat(cuts, [t1]);
    return cuts.every((c, k) => !k || c > cuts[k - 1]) && weights.every((w, k) => { const share = span * Math.max(1, w) / total, got = edges[k + 1] - edges[k]; return got > share * 0.4 && got < share * 2.5; });
  };
  // 1) the n-1 longest pauses
  const longest = runs.slice().sort((a, b) => b.len - a.len).slice(0, n - 1).map((r) => r.mid).sort((a, b) => a - b);
  if (fits(longest)) return longest;
  // 2) for each expected cut, the clearest pause near it (length counts, distance costs)
  const used = new Set(), near = [];
  for (const e of expect) {
    let best = null, score = -Infinity;
    for (const r of runs) { if (used.has(r) || (near.length && r.mid <= near[near.length - 1])) continue; const sc = r.len - Math.abs(r.mid - e) / span * 2; if (sc > score) { score = sc; best = r; } }
    if (!best) return null;
    used.add(best); near.push(best.mid);
  }
  return fits(near) ? near : null;
}

/** One VO blob → one WAV per line (cut at the pauses, see pickCuts), or null when it cannot be cut safely. */
export async function splitAtPauses(blob, weights) {
  let buf;
  try { buf = await decode(blob); } catch (e) { return null; }
  const data = buf.getChannelData(0), frame = Math.round(buf.sampleRate * 0.02);
  const levels = new Float32Array(Math.floor(data.length / frame));
  for (let f = 0; f < levels.length; f++) { let s = 0; for (let i = f * frame; i < (f + 1) * frame; i++) s += data[i] * data[i]; levels[f] = Math.sqrt(s / frame); }
  const cuts = pickCuts(levels, frame / buf.sampleRate, weights);
  if (!cuts) return null;
  const edges = [0].concat(cuts.map((c) => Math.round(c * buf.sampleRate)), [buf.length]);
  const out = [];
  for (let k = 0; k < edges.length - 1; k++) {
    const len = edges[k + 1] - edges[k];
    const part = ac().createBuffer(buf.numberOfChannels, len, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) part.getChannelData(c).set(buf.getChannelData(c).subarray(edges[k], edges[k + 1]));
    out.push(encodeWav(part));
  }
  return out;
}
