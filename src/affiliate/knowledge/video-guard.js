// Last check on every video prompt before it goes to Flow (Veo). Veo makes anomalies — morphing hands and products,
// objects popping in, warped labels, jumpy time — mostly when a prompt asks one clip for things a single real shot
// cannot do. Those directives are taken out here, whatever the text AI wrote, and one physics line is added.

// sentences that ask one continuous clip for an impossible or high-risk change
const RISKY = [
  [/\b(time[- ]?jump|time[- ]?lapse|hours? later|minutes? later|next (?:day|morning)|fast[- ]?forward|beberapa jam kemudian|keesokan harinya)\b/i, 'time jump'],
  [/\b(transforms? into|morph(?:s|ing)? into|turns? into a|becomes a (?:different|new)|before[- ]and[- ]after in (?:one|the same) (?:shot|clip|frame)|split[- ]screen|side[- ]by[- ]side)\b/i, 'transformation in one clip'],
  [/\b(appears? out of nowhere|pops? (?:up|in)|materiali[sz]es?|suddenly appears?|magically)\b/i, 'object popping in'],
  [/\b(whip[- ]?pan|crash[- ]?zoom|rapid(?:ly)? zoom|snap zoom|spins? (?:360|around)|360[- ]degree|orbits? fast|drone fly[- ]?through)\b/i, 'violent camera move'],
  [/\b(text (?:appears|animates|types)|animated (?:text|title|caption)|kinetic typography|on-screen (?:text|title) (?:appears|pops))\b/i, 'animated text']
];

export const PHYSICS = 'Physics and continuity: one continuous real-time shot; every hand keeps five fingers and the same grip; objects keep their count, shape, size and printed label, nothing appears, disappears or passes through anything; faces and outfits stay identical; the camera never jumps or drifts on its own.';
// a storyboard part plays several panels as hard cuts: each shot is one take, the cuts themselves are wanted
export const PHYSICS_SHOTS = 'Physics and continuity: every shot is one continuous real-time take with hard cuts between shots; every hand keeps five fingers and the same grip inside a shot; the product keeps its count, shape, size and printed label in every shot, nothing appears, disappears or passes through anything; the camera never jumps or drifts on its own.';
export const NEG = ['tripod, phone stand or ring light visible in frame', 'morphing', 'extra fingers', 'warped hands', 'melting objects', 'objects popping in', 'warped or changing label text', 'face drift', 'sudden zoom', 'time jump', 'jitter', 'flicker'];

// formats filmed on a locked-off tripod (podcast): any camera move is an anomaly there
const MOVES = /\b(zoom(?:s|ing)?(?: in| out)?|push[- ]?in|pull[- ]?(?:back|out)|dolly|handheld|hand-held|micro-shake|camera shake|pans?\b|panning|tilts?\b|orbit|tracking|crane)\b/i;
// "presses the lid open, then closes it": the clip keeps the first action (a second one = a second scene)
const CHAIN = /^(.{12,}?)(?:,\s*|\s+)(?:and then|then|after that|followed by|lalu|kemudian|setelah itu)\s+\S/i;
const STATIC = 'Camera: a fixed view that never moves, no zoom, no push-in, no pan, no handheld movement.';

/** Split into sentences without breaking "0:00-0:04" or "f/2". */
function sentences(line) {
  return line.split(/(?<=[.!?])\s+(?=[A-Z"“])/);
}

/** One prompt line through the guard: risky sentences dropped, a chained second action cut (reasons into `removed`). */
function guardLine(line, o, removed) {
  if (/^\s*(timeline|negative|clean frame|voice over|dialogue|audio)\b/i.test(line) || /"[^"]{4,}"/.test(line) && /voice|says|speaks|dialogue|lip/i.test(line)) return line;
  const kept = sentences(line).map((s) => {
    // a static format: sentences that move the camera go, the "no movement" ones stay
    if (o.staticCamera && MOVES.test(s) && !/\bno (?:zoom|movement|camera movement|push|pan|handheld)|a fixed view that never moves, no zoom/i.test(s)) { removed.push('camera move in a static format'); return ''; }
    const hit = RISKY.find(([re]) => re.test(s));
    if (!hit) {
      const chain = !/^\s*(camera|cut|transition|handoff|last|cut-ready)\b/i.test(s) && s.match(CHAIN);
      if (!chain) return s;
      removed.push('second action in one clip');
      return chain[1].replace(/[\s,;]+$/, '') + '.';
    }
    removed.push(hit[1]);
    // "Pours the coffee, then time jump to 3 PM": keep the action, cut from the joint before the risky part
    const at = s.search(hit[0]);
    const joint = s.slice(0, at).search(/(?:,\s*(?:then|lalu|and then|kemudian)|;|\s+then|\s+—)\s*[^,;—]*$/i);
    return joint > 10 ? s.slice(0, joint).replace(/[\s,;—]+$/, '') + '.' : '';
  }).filter(Boolean);
  return kept.join(' ');
}

/**
 * → { prompt, removed: [reasons] }. Lines that are part of the format (Timeline, spoken lines in quotes, the clean-
 * frame rule) are left alone; a risky sentence inside a description line is dropped.
 */
export function guardVideoPrompt(prompt, opts) {
  const o = opts || {};
  const removed = [];
  const lines = String(prompt || '').split('\n').map((line) => guardLine(line, o, removed)).filter((l, i, all) => l.trim() || (i > 0 && all[i - 1].trim()));
  let out = lines.join('\n');
  // contradicting audio: "no voice" next to a spoken line makes Veo mumble; the spoken line wins only when lip-sync is asked
  if (/no voice|no narration|no talking/i.test(out) && /(voice over|dialogue|speaks|says)[^\n]*"[^"]{4,}"/i.test(out)) {
    if (/lip-?sync|speaks to camera|on camera/i.test(out)) out = out.replace(/^[^\n]*\bno voice\b[^\n]*\n?/im, '');
    else out = out.split('\n').filter((l) => !/(voice over|dialogue)[^\n]*"[^"]{4,}"/i.test(l)).join('\n');
    removed.push('contradicting audio');
  }
  if (o.staticCamera && !out.includes(STATIC)) out = out.trim() + '\n' + STATIC;
  if (o.staging && !out.includes(o.staging)) out = out.trim() + '\n' + o.staging;
  if (!/^Physics and continuity:/m.test(out)) {
    const at = out.search(/^\s*negative\s*:/im);
    const physics = o.shots ? PHYSICS_SHOTS : PHYSICS;
    out = at < 0 ? out.trim() + '\n' + physics : out.slice(0, at) + physics + '\n' + out.slice(at);
  }
  // the negative line names the anomalies once
  if (/^\s*negative\s*:/im.test(out)) {
    out = out.replace(/^(\s*negative\s*:\s*)([^\n]*)$/im, (m, head, list) => head + [list.replace(/[.\s]+$/, '')].concat(NEG.filter((n) => !new RegExp(n.split(' ')[0], 'i').test(list))).filter(Boolean).join(', ') + '.');
  } else out += '\nNegative: ' + NEG.join(', ') + '.';
  return { prompt: out, removed: [...new Set(removed)] };
}

/**
 * The same guard for the free-text fields of a JSON prompt (actions, moments): each field is cleaned like a
 * description line; physics and negatives are separate JSON keys there. → { fields, removed }
 */
export function guardFields(fields, opts) {
  const removed = [];
  const out = fields.map((f) => guardLine(String(f || ''), opts || {}, removed).trim());
  return { fields: out, removed: [...new Set(removed)] };
}
