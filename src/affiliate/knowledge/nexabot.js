// Adopted from Affiauto v07.1 nexabot.js: the prompt as Nexabot gets it (a JSON prompt flattened into lines, the language
// rule first) and the price table. The API calls themselves are Flowpilot's Rust command affiliate_nexabot.
export const COST = { image: 0.5, omni: 0.3, veo: 0.05 }; // credits per job from the docs (Rp1.000 per credit)
export const VIDEO_MODELS = [['omni', 'Omni Flash 1.2', '3–15 dtk per klip · 720p/1080p · frame awal atau 1–5 gambar acuan']];
export const IMAGE_MODEL = 'Nano Banana Pro 2.1';
export const VIDEO_MODEL = 'Omni Flash 1.2';
export const rupiahOf = (credits) => 'Rp' + Math.round(credits * 1000).toLocaleString('id-ID');
/**
 * The prompt as Nexabot gets it, whole (never cut: a cut JSON prompt lost the language rule and the script lines, and
 * Omni made up its own English lines). A JSON prompt is flattened into compact lines, most important first: the
 * language of the speech, the task, the shots with their exact lines, then references, lock, place and negatives.
 */
const FIRST = ['speech_rule', 'task', 'content_type', 'audio', 'shots', 'references', 'start_frame', 'output', 'talent', 'product_lock', 'set_reference', 'context', 'timing', 'constraints', 'negative', 'physics'];
const flatVal = (v) => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(flatVal).filter(Boolean).join(', ') : typeof v === 'object' ? Object.entries(v).filter(([, x]) => x != null && x !== '').map(([k, x]) => k.replace(/_/g, ' ') + ': ' + flatVal(x)).join('; ') : String(v));
export function promptText(p) {
  let j = p;
  if (typeof p === 'string') { if (!/^\s*\{/.test(p)) return p; try { j = JSON.parse(p); } catch (e) { return p; } }
  if (!j || typeof j !== 'object') return String(p || '');
  const keys = FIRST.filter((k) => k in j).concat(Object.keys(j).filter((k) => !FIRST.includes(k)));
  const out = [];
  const audio = typeof j.audio === 'string' ? j.audio : '';
  const lang = (audio.match(/native (\w+) accent/) || [])[1];
  const talks = Array.isArray(j.shots) && j.shots.some((s) => s && s.voice && s.voice !== 'none');
  if (lang && talks && !j.speech_rule) out.push('LANGUAGE: every spoken word is ' + lang + ', said word for word exactly as written in quotes in the shots below. Never English' + (lang === 'English' ? ' slang' : '') + ', never translated, never new lines.');
  for (const k of keys) {
    const v = j[k];
    if (v == null || v === '') continue;
    if (k === 'shots' && Array.isArray(v)) { v.forEach((s, i) => out.push('SHOT ' + (i + 1) + (s.time ? ' (' + s.time + ')' : '') + ': ' + flatVal(s.action) + '. Camera: ' + flatVal(s.camera) + '.' + (s.voice && s.voice !== 'none' ? ' ' + flatVal(s.voice) : ' No speech.'))); continue; }
    out.push(k === 'speech_rule' ? flatVal(v) : k.replace(/_/g, ' ').toUpperCase() + ': ' + flatVal(v));
  }
  return out.join('\n');
}
