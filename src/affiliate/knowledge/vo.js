// Adopted from Affiauto v07.1 prod.js (verbatim): what AI Studio reads for a voice-over (voText, voStyle, styleFor) and
// the one-take text of every scene line. The AI Studio tab itself is driven by pages/aistudio-content.js (src/affiliate/tts.ts).
import { expressionTags, stripTags } from './voices.js';
import { contextFor, voiceFor, genderOverride } from './context.js';

const langName = (language) => (language === 'English' ? 'English' : language === 'Malaysia' ? 'Malaysian Malay' : 'Indonesian');

/** What AI Studio reads: the line, with its expression tag in front when Expression is on and the tag is allowed. */
export function voText(text, expr, settings) {
  const t = stripTags(text);
  const tag = String(expr || '').replace(/[<>\s]/g, '').toLowerCase();
  return tag && expressionTags(settings).includes(tag) ? '<' + tag + '> ' + t : t;
}

export function voStyle(language, gender, context) {
  const lang = langName(language);
  const v = context ? voiceFor(context, gender === 'male' || gender === 'female' ? gender : null) : null;
  if (v) return 'Read this as ' + (v.who || 'an Indonesian speaker') + ' ("' + v.persona + '", ' + (v.gender === 'male' ? 'male' : 'female') + ' voice) talking over a phone video while showing the product on screen: ' + v.tone + ', the pace of a casual phone video (about 3 words a second), starting right away, no announcer tone, no sales pitch. Language: ' + lang + '.';
  const who = gender === 'male' ? 'a man' : 'a woman';
  return 'Read this as ' + who + ' talking over a phone video while showing the product on screen: relaxed, warm, the pace of a casual phone video (about 3 words a second), starting right away, no announcer tone, no sales pitch. Language: ' + lang + '.';
}

/** The AI Studio Style text for this batch: the user's description, nothing for a preset alone, else the product's speaker. */
export function styleFor(settings, item) {
  const own = String(settings.voiceStyle || '').trim();
  return own ? own.replace(/[.\s]*$/, '.') + ' Language: ' + langName(settings.language) + '.' : settings.voicePreset ? '' : voStyle(settings.language, genderOverride(settings), contextFor(item));
}

export const endStop = (t) => (/[.!?…]$/.test(t) ? t : t + '.');
export const words = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
/** The one-take text (runVoAll): every line closed with a stop, a blank line between them, and the pause asked for. */
export const oneTake = (settings, item, lines) => ({ text: lines.map((l) => endStop(voText(l.text, l.expr, settings))).join('\n\n'), style: [styleFor(settings, item), 'Leave a clear pause of about one second between paragraphs.'].filter(Boolean).join(' ') });
