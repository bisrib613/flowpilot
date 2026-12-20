// Adopted from Affiauto v07.1 batch.js (verbatim): how the references of a Flow / Nexabot job are put together
// (withCast, directRefs, withSet + SET_LINE) and the speech rule a Nexabot clip prompt starts with (speechRule).
// The engine (src/affiliate/engine/video.ts) calls these exactly where batch.js did.
import { isAmazon } from './amazon.js';
import { contextFor } from './context.js';
import { speechSeconds } from './flowprompts.js';
import { speakable } from './speech.js';
import { stageFor, speechOf, talksIn, isSpoken } from './stage.js';

const langOf = (s, item) => item.language || (isAmazon(item.url) && s.amazonLanguage) || s.language || 'Indonesia';
const LANG_NAME = { Indonesia: 'Indonesian', Malaysia: 'Malaysian Malay', English: 'English' };
export function speechRule(s, item, scenes, speak, clip) {
  const lang = LANG_NAME[langOf(s, item)] || 'Indonesian';
  if (item && item.script && item.script.silent) return 'NO SPEECH (most important rule): nobody talks in this video, there is no voice-over either. Every mouth stays closed or softly smiling, no lip movement, no narration, no singing, no greeting. The person only poses and moves; only real room ambience.';
  if (!speak) return 'NO SPEECH (most important rule): nobody talks in this video. Every mouth stays closed or softly smiling, no lip movement, no voice-over, no narration, no singing, no greeting. Only real room ambience. The voice is added later.';
  // the clip's real length: the seconds after the talking get a silent action, so the model has something to do there
  // other than talking (an empty tail is where it said the last line again or made up words)
  const tail = (t) => (Number(clip) > t + 1.5 ? ' This video is ' + Number(clip) + ' seconds long: the talking is over by about second ' + Math.min(Number(clip), t + 1) + '; from then to the end the person only smiles, nods or turns the product to the camera, lips closed, no word, no humming.' : '');
  const sp = speechOf(s);
  const cam = scenes.some((x) => talksIn(sp, x));
  const lines = scenes.map((x) => speakable(String(x.vo || '').replace(/<[^>]*>/g, '').trim(), langOf(s, item))).filter(Boolean);
  // podcast / interview / seminar: the people in frame say their own lines on camera, each line by its speaker
  const angle = item.angle || (item.script && item.script.angle) || '';
  if (isSpoken(angle)) {
    const st = stageFor(angle, contextFor(item), { talent: s.talent, voiceGender: s.voiceGender, seed: item.id });
    const tagged = scenes.map((x) => ({ who: st.speakerOf(x).label, l: speakable(String(x.vo || '').replace(/<[^>]*>/g, '').trim(), langOf(s, item)) })).filter((x) => x.l);
    const secs = Math.max(1, Math.round(tagged.reduce((a, x) => a + speechSeconds(x.l), 0)));
    const people = st.cast.filter((x) => x.voice).map((x) => 'the ' + x.label).join(' and ');
    if (tagged.length) return 'SPEECH (most important rule): only ' + people + ' talk, on camera, lip-synced, each saying ONLY their own line below, in this order, word for word in ' + lang + ': ' + tagged.map((x, i) => (i + 1) + ') the ' + x.who + ': "' + x.l + '"').join(' ') + '. The one who is not talking listens with the mouth closed and never repeats, echoes or answers with the other one\'s words. Nothing else is said: no greeting, no added sentence, never English' + (lang === 'English' ? ' slang' : '') + '. Each line is said exactly ONCE, clearly, every word complete; the talking takes about ' + secs + ' seconds, then nobody speaks until the video ends.' + tail(secs);
  }
  const who = cam ? 'The person on screen, talking to the camera lip-synced,' : 'An off-screen voice-over (the person on screen never talks: mouth closed or a soft smile, no lip movement)';
  // a clip longer than its lines was filled by the model saying the last line again, garbled ("Detail lengkapnya aku
  // taruh di link" twice): every line once, clear, then silence until the clip ends
  const talk = Math.max(1, Math.round(lines.reduce((a, l) => a + speechSeconds(l), 0)));
  const once = ' Each line is said exactly ONCE, clearly, every word complete: no repeated line, no mumbling, no made-up or half words. The talking takes about ' + talk + ' seconds; after the last line the voice stops for good and the rest of the video is only quiet room sound, never the last line again.' + tail(talk);
  if (s.nexabotSpeech === 'bebas' || !lines.length) return 'SPEECH (most important rule): ' + who + ' talks in casual everyday ' + lang + ' in their own words about what is on screen right then, short natural sentences, like an influencer telling followers about a thing they use (an honest reaction, what they expected vs how it really is, the moment of using it on screen), no invented result, number or family member, no greeting (no "halo teman-teman", no "hari ini aku mau review"), no sales phrases (wajib punya, pokoknya, recommended banget, worth it, premium, cocok buat semua), never a list of features strung with commas (one quality per sentence, told through what the person does or notices while using it), about: ' + (lines.length ? lines.join(' / ') : 'the product') + '. Every word in ' + lang + ', never English' + (lang === 'English' ? ' slang' : '') + '. Every sentence said once, clearly; when it is said, the voice stops and the rest is quiet room sound.';
  return 'SPEECH (most important rule): ' + who + ' says ONLY these ' + lines.length + ' line' + (lines.length > 1 ? 's' : '') + ', in this order, one per shot, word for word in ' + lang + ': ' + lines.map((l, i) => (i + 1) + ') "' + l + '"').join(' ') + '. Nothing else is said: no greeting (no "halo teman-teman"), no added sentence, no product name that is not in these lines, never English' + (lang === 'English' ? ' slang' : '') + '.' + once;
}
export const withRule = (prompt, rule) => { if (/^\s*\{/.test(prompt)) { try { return JSON.stringify(Object.assign({ speech_rule: rule }, JSON.parse(prompt)), null, 2); } catch (e) { /* not JSON */ } } return rule + '\n' + prompt; };

export const withCast = (list, cast, keep) => { const k = keep || 1; const room = Math.max(0, 3 - k); const c = (cast || []).filter(Boolean).slice(0, room); return list.slice(0, Math.max(k, 3 - c.length)).concat(c).slice(0, 3); };
/** Ingredients to Video on Nexabot takes 5 images: product photos, the character sheets last. */
export const directRefs = (list, cast) => { const c = (Array.isArray(cast) ? cast : [cast]).filter(Boolean).slice(0, 2); return list.slice(0, 5 - c.length).concat(c); };
export const withSet = (own, set, person) => [own[0], set].concat(person ? [person] : []);
export const SET_LINE = 'SET REFERENCE: the second attached image is the first shot of this same video. Keep its room exactly: the same walls, furniture, lamps, shelves, desk or table, props and the same people in the same clothes and seats. Only the moment, the pose and the framing change; the product still follows the first attached product photo.';
export function withSetLine(prompt) {
  if (/^\s*\{/.test(prompt)) { try { const j = JSON.parse(prompt); j.set_reference = SET_LINE; return JSON.stringify(j, null, 2); } catch (e) { /* not JSON */ } }
  return prompt + '\n' + SET_LINE;
}

