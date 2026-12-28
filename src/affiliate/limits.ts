// Message limits of the web brains: found by the sentence the page shows, and on Claude also by its limit dialog and
// the banner's Upgrade link, which are the same in every language.

const LIMIT_TEXT = "out of (free )?messages|(hit|reached|exceeded) (your|our|the) [^.\\n]{0,40}(limit|cap)\\b|(usage|message|session|weekly|5-hour) (limit|cap) reached|usage cap|too many requests|try again later|batas (pesan|pemakaian)"

/**
 * Page expression: the sentence that says the account is out of messages, "" when there is none. The prompt box, the
 * messages and the chat list are left out: a prompt or a chat title may use the same words.
 */
export const PAGE_LIMIT = `(() => {
  const skip = '[contenteditable="true"], textarea, script, style, nav, aside, [hidden], [data-testid="user-message"], [data-testid="assistant-message"], [data-message-author-role], user-query, model-response, ms-chat-turn';
  let out = '';
  const walk = (el) => { for (const n of el.childNodes) {
    if (n.nodeType === 3) out += n.nodeValue;
    else if (n.nodeType === 1 && !n.matches(skip)) {
      const block = !/^(A|B|I|EM|STRONG|SPAN|U|TIME)$/.test(n.tagName);
      if (block) out += '\\n'; walk(n); if (block) out += '\\n';
    } } };
  if (document.body) walk(document.body);
  const line = out.replace(/\\(opens in [^)]*\\)/gi, '').replace(/\\u2019/g, "'").split('\\n').map((s) => s.replace(/\\s+/g, ' ').trim())
    .find((s) => s && new RegExp(${JSON.stringify(LIMIT_TEXT)}, 'i').test(s) && !(/approaching/i.test(s) && !/reached|exceeded/i.test(s)));
  if (line) return line.slice(0, 200);
  const mark = document.querySelector('[data-perf-overlay="message_limit_modal"], a[href*="/upgrade"][href*="from=ratelimit"]');
  if (!mark) return '';
  let near = mark;
  for (let i = 0; i < 8 && near.parentElement && near.textContent.trim().length < 30; i++) near = near.parentElement;
  const said = near.textContent.replace(/\\s+/g, ' ').trim();
  return /approaching|remaining|\\bleft\\b/i.test(said) ? '' : ('message limit reached: ' + said).slice(0, 200); })()`

/** Claude also says it as a normal answer ("You've hit your limit for Claude messages. Resets at 6:10 PM."). */
export function limitReply(answer: string): string {
  const s = answer.replace(/\u2019/g, "'").replace(/[\uE000-\uF8FF]/g, "").replace(/\s+/g, " ").trim()
  return s.length < 300 && !s.includes("{") && new RegExp(LIMIT_TEXT, "i").test(s) ? s : ""
}

const HOUR = 3600000

/** When the account can be used again: the clock time in the page's sentence (its next occurrence), else one hour. */
export function limitUntil(text: string, now = Date.now()): number {
  const m = /\b(?:until|at|after|pukul)\s+(?:[a-z]+,?\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?\.?(?:m\b)?/i.exec(text) || /(\d{1,2})[:.](\d{2})\s*([ap])?/i.exec(text)
  const half = m?.[3]?.toLowerCase()
  if (!m || (!m[2] && !half)) return now + HOUR
  let h = Number(m[1])
  if (half) h = (h % 12) + (half === "p" ? 12 : 0)
  const min = Number(m[2] || 0)
  if (h > 23 || min > 59) return now + HOUR
  const at = new Date(now)
  at.setHours(h, min, 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  // one minute more: the page's time has no seconds
  return at.getTime() + 60000
}

/** The account is out of messages: the next profile is used, this one again from `until`. */
export class LimitError extends Error {
  readonly until: number
  constructor(label: string, sentence: string) {
    super(`${label}: message limit (${sentence})`)
    this.until = limitUntil(sentence)
  }
}
