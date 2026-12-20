// Parts an AI picture model adds to a product out of habit: a raincoat "always" gets a zipper, a bag pockets, a shirt
// buttons. The photo notes (visual.js) list the parts the real product shows ("details") and the ones it does NOT have
// ("absent"); the seller text can say it too ("tanpa resleting"). An absent part goes into the product lock, the
// negatives, the "never show" list of the script and out of the allowed actions, so no step says "zip it up".

export const PARTS = [
  { en: 'zipper', re: /\bzip(?:per|pers|ped|ping|s)?\b|\b(?:r[ie]?[ts]{0,2}|s[ae]?)l[ei]ting\b/i },
  { en: 'buttons', re: /\bbuttons?\b|\bkancing\b/i },
  { en: 'pockets', re: /\bpockets?\b|\bsaku\b|\bkant[ou]ng\b/i },
  { en: 'hood', re: /\bhood(?:ed)?\b|\btudung\b|\bkupluk\b/i },
  { en: 'sleeves', re: /\bsleeves?\b|\blengan\b/i },
  { en: 'drawstring', re: /\bdrawstrings?\b|\btali serut\b/i },
  { en: 'velcro', re: /\bvelcro\b|\bperekat\b/i },
  { en: 'straps', re: /\bstraps?\b|\btali (?:bahu|selempang|pundak)\b/i },
  { en: 'handle', re: /\bhandles?\b|\bgagang\b|\bpegangan\b/i },
  { en: 'belt', re: /\bbelts?\b|\bikat pinggang\b/i },
  { en: 'collar', re: /\bcollars?\b|\bkerah\b/i }
];

const NEGATE = /\b(?:tanpa|tidak (?:ada|pakai|pake|menggunakan|memakai)|gak (?:ada|pakai|pake)|nggak (?:ada|pakai|pake)|no|without|non)[\s-]+/i;
const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;\n]|\s+(?:and|dan)\s+/)).map((x) => String(x || '').trim()).filter(Boolean);
const sellerText = (facts) => [facts && facts.name, ((facts && facts.facts) || []).map((f) => f.k + ': ' + f.v).join('. ')].join('\n');

/** Parts named right after a negation in a text ("tanpa resleting", "no zipper", "lengan: tidak ada"). */
export function negatedIn(text) {
  const out = new Set();
  const t = String(text || '');
  for (const m of t.matchAll(new RegExp(NEGATE.source + '([^.,;\\n]{1,30})', 'gi'))) for (const p of PARTS) if (p.re.test(m[1].split(/\s+/).slice(0, 2).join(' '))) out.add(p.en);
  // a spec "Resleting: Tidak" / "Saku: Tidak ada"
  for (const m of t.matchAll(/([^.:;\n]{2,30}):\s*(?:tidak(?: ada)?|tanpa|no|none|-)\s*(?:[.;\n]|$)/gi)) for (const p of PARTS) if (p.re.test(m[1])) out.add(p.en);
  return out;
}
/** Parts the seller text names without a negation in front (the product does have them). */
function namedIn(text) {
  const out = new Set();
  const t = String(text || '').replace(new RegExp(NEGATE.source + '[^.,;\\n]{1,30}', 'gi'), ' ').replace(/[^.:;\n]{2,30}:\s*(?:tidak(?: ada)?|tanpa|no|none|-)\s*(?=[.;\n]|$)/gi, ' ');
  for (const p of PARTS) if (p.re.test(t)) out.add(p.en);
  return out;
}

/**
 * The parts this product does NOT have. → { parts: ['zipper'], other: ['a hood'] }
 * parts = known part names; other = the photo reader's own words for anything else it says is missing.
 * A part the seller text names plainly stays allowed (the seller describes what is sold).
 */
export function absentParts(facts, notes) {
  const n = notes || {};
  const has = namedIn(sellerText(facts) + '\n' + list(n.details).join(', '));
  // facts.noParts: the negated parts of the whole shop text, kept by buildFacts (the description itself is not kept)
  const parts = new Set([...negatedIn(sellerText(facts)), ...(((facts && facts.noParts) || []))]);
  const other = [];
  for (const raw of list(n.absent)) {
    const x = raw.replace(/^(?:no|not|without|tanpa|tidak ada)\s+/i, '').replace(/[.]+$/, '').trim();
    if (!x || /^(none|nothing|-|n\/a)$/i.test(x)) continue;
    const p = PARTS.find((q) => q.re.test(x));
    if (p) parts.add(p.en);
    else if (x.length <= 40 && other.length < 3) other.push(x);
  }
  for (const p of [...parts]) if (has.has(p)) parts.delete(p);
  return { parts: [...parts], other };
}

/** The absent parts as plain phrases: ["a zipper", "pockets"]. */
export function absentWords(facts, notes) {
  const a = absentParts(facts, notes);
  const art = (p) => (/s$/.test(p) ? p : (/^[aeiou]/.test(p) ? 'an ' : 'a ') + p);
  return a.parts.map(art).concat(a.other);
}

/** One line for the product lock: "It has NO zipper, NO pockets: never add them." ('' when nothing is missing) */
export function absentLine(facts, notes) {
  const w = absentWords(facts, notes);
  if (!w.length) return '';
  return 'The real product has NO ' + w.map((x) => x.replace(/^(a|an) /, '')).join(', NO ') + ': never add ' + (w.length > 1 ? 'them' : 'it') + ', and never show anyone using ' + (w.length > 1 ? 'them' : 'it') + '.';
}

/** Whether a text (an action, a vo line) uses a part the product does not have. */
export function usesAbsent(text, facts, notes) {
  const a = absentParts(facts, notes);
  const t = String(text || '');
  return a.parts.some((en) => PARTS.find((p) => p.en === en).re.test(t)) || a.other.some((o) => o.length > 3 && t.toLowerCase().includes(o.toLowerCase()));
}

/** The product context with the absent parts in "never" and every action that uses one taken out. */
export function withParts(c, facts, notes) {
  if (!c || !facts) return c;
  const w = absentWords(facts, notes);
  if (!w.length) return c;
  const never = [...new Set(w.map((x) => x + ' (the real product has none)').concat(c.never || []))].slice(0, 14);
  const keep = (c.actions || []).filter((x) => !usesAbsent(x, facts, notes));
  return Object.assign({}, c, { never, actions: keep.length ? keep : ['holding it up to the camera, as it is', 'wearing or using it as it is'] });
}
