// Text brains on the web pages (no key): Claude, ChatGPT, Gemini and AI Studio in their Flowpilot profiles.
// Selectors were checked on the live pages (docs/rencana-affiliate.md, Lampiran A). Every request starts a new chat,
// attaches the product photos, pastes the prompt, sends, waits until the answer stops growing, and reads it back.
import type { BrowserService, SessionPool } from "./browser"
import { LimitError, PAGE_LIMIT, limitReply } from "./limits"

export type WebBrain = "claudeweb" | "chatgptweb" | "geminiweb" | "aistudio"

type Driver = {
  service: BrowserService
  label: string
  newChatUrl: (temp: boolean) => string
  /** page expression: the prompt box is there */
  ready: string
  /** CSS selector of the file input for photos; null = paste into the prompt box */
  fileInput: string | null
  /** page function body: put `text` into the prompt box, return true when it is there */
  type: string
  /** page function body: press send, return true when pressed */
  send: string
  /** page expression: still answering */
  busy: string
  /** page expression: number of answers on the page */
  count: string
  /** page function body: the text of the last answer ("" when none) */
  read: string
  /** page expression: signed out */
  login: string
}

const PASTE = `
  const box = PROMPT; if (!box) return false; box.focus();
  const dt = new DataTransfer(); dt.setData('text/plain', text);
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  // the editor shows a paste a moment later: typing too early would put the prompt in twice
  for (let i = 0; i < 20 && !(box.innerText || '').trim(); i++) await new Promise((r) => setTimeout(r, 100));
  if (!(box.innerText || '').trim()) document.execCommand('insertText', false, text);
  return (box.innerText || '').trim().length > 0;`

// Claude turns a long paste into a "Pasted text" attachment and leaves the box empty: its prompt is inserted, not pasted
const INSERT = `
  const box = PROMPT; if (!box) return false; box.focus();
  document.execCommand('insertText', false, text);
  for (let i = 0; i < 30 && !(box.innerText || '').trim(); i++) await new Promise((r) => setTimeout(r, 100));
  return (box.innerText || '').trim().length > 0;`

const DRIVERS: Record<WebBrain, Driver> = {
  claudeweb: {
    service: "claude",
    label: "Claude web",
    newChatUrl: () => "https://claude.ai/new",
    ready: `document.querySelector('[data-testid="chat-input"], div.ProseMirror[aria-label="Write your prompt to Claude"]')`,
    fileInput: 'input[type="file"]',
    type: INSERT.replace("PROMPT", `document.querySelector('[data-testid="chat-input"], div.ProseMirror[aria-label="Write your prompt to Claude"]')`),
    send: `const b = document.querySelector('button[aria-label="Send message"], button[aria-label="Send Message"], button[data-testid="send-button"]') || [...document.querySelectorAll('button[aria-label]')].find((x) => /^(send|kirim)/i.test(x.getAttribute('aria-label'))); if (!b || b.disabled) return false; b.click(); return true;`,
    busy: `!!document.querySelector('button[aria-label*="Stop" i], button[data-testid="stop-button"]') || !!document.querySelector('[data-is-streaming="true"]')`,
    count: `document.querySelectorAll('[data-testid="assistant-message"]').length`,
    // the shown text turns " into curly quotes: the code block first, then the screen-reader copy
    read: `const all = document.querySelectorAll('[data-testid="assistant-message"]'); const r = all[all.length - 1]; if (!r) return '';
      const code = [...r.querySelectorAll('pre code, pre')].map((e) => e.textContent || '').filter((t) => /[{[]/.test(t));
      if (code.length) return code[code.length - 1];
      const sr = [...r.querySelectorAll('.sr-only')].map((e) => e.textContent || '').find((t) => /^Claude responded:/i.test(t));
      if (sr) return sr.replace(/^Claude responded:\\s*/i, '');
      const md = r.querySelector('.standard-markdown, .progressive-markdown, [class*="markdown"]') || r;
      return (md.innerText || '').replace(/[\\u201C\\u201D]/g, '"');`,
    login: `/\\/login|\\/signup/i.test(location.pathname)`,
  },
  chatgptweb: {
    service: "chatgpt",
    label: "ChatGPT web",
    newChatUrl: (temp) => (temp ? "https://chatgpt.com/?temporary-chat=true" : "https://chatgpt.com/"),
    ready: `document.querySelector('div.ProseMirror[contenteditable="true"]')`,
    fileInput: 'input[type="file"][accept*="image"], input[type="file"]',
    type: PASTE.replace("PROMPT", `document.querySelector('div.ProseMirror[contenteditable="true"]')`),
    send: `const b = document.querySelector('button[data-testid="send-button"], #composer-submit-button') || [...document.querySelectorAll('button[aria-label]')].find((x) => /^(send|send prompt|kirim)$/i.test(x.getAttribute('aria-label'))); if (!b || b.disabled) return false; b.click(); return true;`,
    busy: `!!document.querySelector('button[data-testid="stop-button"]') || [...document.querySelectorAll('button[aria-label]')].some((b) => /^stop/i.test(b.getAttribute('aria-label')))`,
    count: `document.querySelectorAll('[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]').length`,
    read: `const all = document.querySelectorAll('[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]'); const r = all[all.length - 1]; if (!r) return '';
      const code = [...r.querySelectorAll('pre code')].map((e) => e.textContent || '').filter((t) => /[{[]/.test(t));
      return code.length ? code[code.length - 1] : (r.innerText || '');`,
    login: `/auth\\.openai\\.com|\\/auth\\/login/i.test(location.href)`,
  },
  geminiweb: {
    service: "gemini",
    label: "Gemini web",
    newChatUrl: () => "https://gemini.google.com/app",
    ready: `document.querySelector('rich-textarea .ql-editor')`,
    fileInput: 'input[type="file"][accept*="image"], input[type="file"]',
    type: PASTE.replace("PROMPT", `document.querySelector('rich-textarea .ql-editor')`),
    send: `const b = document.querySelector('button[data-test-id="send-button"]') || [...document.querySelectorAll('button[aria-label]')].find((x) => /^(send message|kirim pesan)$/i.test(x.getAttribute('aria-label'))); if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false; b.click(); return true;`,
    busy: `[...document.querySelectorAll('button[aria-label]')].some((b) => /stop response|stop generating|hentikan/i.test(b.getAttribute('aria-label')))`,
    count: `document.querySelectorAll('model-response').length`,
    read: `const all = document.querySelectorAll('model-response'); const r = all[all.length - 1]; if (!r) return '';
      const code = [...r.querySelectorAll('pre code, code-block code')].map((e) => e.textContent || '').filter((t) => /[{[]/.test(t));
      if (code.length) return code[code.length - 1];
      const m = r.querySelector('message-content') || r; return m.innerText || '';`,
    login: `/accounts\\.google\\.com/.test(location.href) || !!document.querySelector('a[href*="ServiceLogin"]')`,
  },
  aistudio: {
    service: "aistudio",
    label: "AI Studio",
    newChatUrl: () => "https://aistudio.google.com/prompts/new_chat",
    ready: `document.querySelector('textarea[aria-label="Enter a prompt"]')`,
    fileInput: 'ms-add-media-button input[type=file], input[type="file"]',
    type: `const ta = document.querySelector('textarea[aria-label="Enter a prompt"]'); if (!ta) return false; ta.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, text);
      ta.dispatchEvent(new Event('input', { bubbles: true })); return ta.value.length > 0;`,
    send: `const b = document.querySelector('ms-run-button button'); if (!b || b.disabled) return false; b.click(); return true;`,
    busy: `[...document.querySelectorAll('ms-run-button button, button')].some((b) => /^\\s*(progress_activity\\s*)?stop\\s*$/i.test(b.innerText || ''))`,
    count: `document.querySelectorAll('ms-chat-turn').length`,
    read: `const turns = document.querySelectorAll('ms-chat-turn'); const r = turns[turns.length - 1]; if (!r) return '';
      return [...r.querySelectorAll('ms-text-chunk')].map((c) => c.innerText).join('\\n');`,
    login: `/accounts\\.google\\.com/.test(location.href)`,
  },
}

export const WEB_BRAINS = Object.keys(DRIVERS) as WebBrain[]
export const webBrainLabel = (k: WebBrain) => DRIVERS[k].label
export const webBrainService = (k: WebBrain) => DRIVERS[k].service

/** Errors after which the next profile of the same service may still answer. */
export const PROFILE_OUT = /limit|login|sign in|masuk|out of (free )?messages|too many requests|usage cap|capacity|kuota|quota|tidak ada akses|every .* profile/i
/** Page code: empties the prompt box; Claude keeps an unsent prompt as a draft and puts it back in the next new chat. */
const clearBox = (ready: string) => `const box = ${ready}; if (!box) return false;
  const text = () => (box.value ?? box.innerText ?? '').trim();
  // a long draft goes in steps: Claude only keeps the part on screen in the page
  for (let i = 0; i < 60 && text(); i++) {
    box.focus();
    if ('value' in box) { box.select(); document.execCommand('delete'); }
    else { getSelection().selectAllChildren(box); await new Promise((r) => setTimeout(r, 60)); document.execCommand('delete'); }
    await new Promise((r) => setTimeout(r, 100));
  }
  return !text();`
/** Stops before the prompt is sent when Claude says the account is out of messages (its send button still looks usable). */
async function checkLimit(pool: SessionPool, brain: WebBrain): Promise<void> {
  if (brain !== "claudeweb") return
  const said = await pool.eval<string>(DRIVERS[brain].service, `return ${PAGE_LIMIT};`)
  if (said) throw new LimitError(DRIVERS[brain].label, said)
}

/** Page code: the remove buttons of the pictures attached to the prompt box (not of anything else on the page). */
const removeButtons = (ready: string) => `(() => { const box = ${ready}; if (!box) return [];
  let root = box.closest('form, fieldset, input-area-v2, ms-prompt-box, ms-chunk-input');
  if (!root) { root = box; for (let i = 0; i < 5 && root.parentElement && root.parentElement !== document.body; i++) root = root.parentElement; }
  return [...root.querySelectorAll('button[aria-label]')].filter((b) => /^(remove|delete|hapus)(\\s+(this\\s+)?(file|image|photo|picture|attachment|media|pasted text|gambar|foto|lampiran|berkas)\\b.*|\\s+.*\\.jpe?g.*|)$/i.test((b.getAttribute('aria-label') || '').trim())); })()`

/** Leftover pictures of an earlier request are taken out, so the brain never judges another product's photo. */
async function clearAttachments(pool: SessionPool, svc: BrowserService, ready: string, label: string): Promise<void> {
  const left = await pool.eval<number>(svc, `for (let i = 0; i < 12; i++) { const b = ${removeButtons(ready)}; if (!b.length) return 0; b[0].click(); await new Promise((r) => setTimeout(r, 300)); } return ${removeButtons(ready)}.length;`, 20)
  if (left) throw new Error(`${label}: ${left} old attachments are still in the chat box, the prompt was not sent`)
}

/**
 * Waits until exactly `want` pictures are attached. A page whose attachments have no readable remove button (0 the whole
 * time) cannot be counted: false. More or fewer than wanted: an error, the prompt is not sent.
 */
async function countAttachments(pool: SessionPool, svc: BrowserService, ready: string, label: string, want: number): Promise<boolean> {
  let n = 0
  for (let i = 0; i < 20; i++) {
    n = await pool.eval<number>(svc, `return ${removeButtons(ready)}.length;`)
    if (n === want) return true
    if (n > want || (n === 0 && i >= 5)) break
    await sleep(1000)
  }
  if (n === 0) return false
  throw new Error(`${label}: ${n} images attached instead of ${want}, the prompt was not sent`)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export type WebAsk = { system?: string; user: string; images?: string[]; timeoutMs?: number; temp?: boolean; signal?: AbortSignal; log?: (s: string) => void }

/** One request to one web brain on the current profile of its service. Throws with the page's reason. */
export async function askWeb(pool: SessionPool, brain: WebBrain, ask: WebAsk): Promise<{ text: string; profile: string }> {
  const d = DRIVERS[brain]
  const svc = d.service
  const targetUrl = d.newChatUrl(ask.temp !== false)
  const hadSession = !!pool.current(svc)
  ask.log?.(`${d.label}: opening a new chat…`)
  await pool.session(svc, targetUrl)
  if (!hadSession) {
    // session() just opened targetUrl; avoid a redundant second reload
    await pool.waitReady(svc, d.ready, 45000)
  } else {
    await pool.navigate(svc, targetUrl, d.ready, 45000)
  }
  if (await pool.eval<boolean>(svc, `return !!(${d.login});`)) throw new Error(`${d.label}: sign in on this profile first`)
  if (svc === "aistudio") {
    // privacy choice on the cookie banner
    await pool.eval(svc, `const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === 'No thanks'); if (b) b.click(); return true;`).catch(() => undefined)
  }

  await checkLimit(pool, brain)
  const images = (ask.images || []).slice(0, 4)
  await clearAttachments(pool, svc, d.ready, d.label)
  if (images.length) {
    ask.log?.(`${d.label}: attaching ${images.length} images…`)
    const files = images.map((base64, i) => ({ base64, filename: `foto-${i + 1}.jpg` }))
    let attached = false
    if (d.fileInput) {
      try {
        // Ensure hidden file input exists on Gemini (sometimes mounted after opening upload menu)
        if (svc === "gemini") {
          const hasInput = await pool.eval<boolean>(svc, `return !!document.querySelector(${JSON.stringify(d.fileInput)});`).catch(() => false)
          if (!hasInput) {
            await pool.eval(svc, `const b = [...document.querySelectorAll('button[aria-label]')].find((x) => /upload|attach|add file|tambah|unggah|lampir/i.test(x.getAttribute('aria-label') || '')); if (b) b.click(); return !!b;`).catch(() => false)
            await sleep(400)
          }
        }
        await pool.uploadMany(svc, d.fileInput, files)
        attached = true
      } catch (e) {
        if (brain !== "claudeweb") throw e
        ask.log?.(`${d.label}: upload failed (${(e as Error).message}), trying to paste…`)
      }
    }
    if (!attached) {
      // Fallback for Claude: pure base64 → Uint8Array → Blob (no fetch() so CSP connect-src cannot block it)
      const pasted = await pool.eval<boolean>(svc, `const urls = ${JSON.stringify(images)};
        const box = ${d.ready}; if (!box) return false; box.focus();
        const countAttachments = () => document.querySelectorAll('button[aria-label^="Remove" i], button[aria-label*="remove" i], button[aria-label*="hapus" i], [data-testid*="thumbnail"], [data-testid*="attachment"]').length;
        const before = countAttachments();
        const dt = new DataTransfer();
        for (let i = 0; i < urls.length; i++) {
          const u = urls[i];
          const [meta, b64] = u.includes(',') ? u.split(',', 2) : ['data:image/jpeg;base64', u];
          const mimeMatch = /data:([^;]+)/.exec(meta || '');
          const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let j = 0; j < bin.length; j++) bytes[j] = bin.charCodeAt(j);
          dt.items.add(new File([bytes], 'foto-' + (i + 1) + '.jpg', { type: mime }));
        }
        box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        for (let i = 0; i < 40; i++) {
          if (countAttachments() >= before + urls.length) return true;
          await new Promise((r) => setTimeout(r, 500));
        }
        return false;`, 45)
      if (!pasted) throw new Error(`${d.label}: the photos were not attached`)
    }
    await sleep(1800)
    if (!(await countAttachments(pool, svc, d.ready, d.label, images.length))) ask.log?.(`${d.label}: the number of attachments cannot be read on this page, the brain checks it`)
  }

  ask.log?.(`${d.label}: typing and sending the prompt…`)
  const prompt = (ask.system ? "INSTRUCTIONS (follow exactly):\n" + ask.system + "\n\n---\n\nREQUEST:\n" : "") + ask.user +
    "\n\nReply with ONE JSON object only, inside a ```json code block."
  if (!(await pool.eval<boolean>(svc, clearBox(d.ready), 30))) throw new Error(`${d.label}: an old draft is still in the chat box, the prompt was not sent`)
  const typed = await pool.eval<boolean>(svc, `const text = ${JSON.stringify(prompt)};\n${d.type}`)
  if (!typed) throw new Error(`${d.label}: the prompt could not be typed`)
  await checkLimit(pool, brain)
  const n0 = await pool.eval<number>(svc, `return ${d.count};`)
  let sent = false
  for (let i = 0; i < 40 && !sent; i++) {
    sent = await pool.eval<boolean>(svc, d.send)
    if (!sent) await sleep(500)
  }
  if (!sent) throw new Error(`${d.label}: the send button could not be pressed`)
  ask.log?.(`${d.label}: waiting for the answer…`)

  const limit = ask.timeoutMs || 240000
  const t0 = Date.now()
  let text = ""
  let same = 0
  while (Date.now() - t0 < limit) {
    if (ask.signal?.aborted) throw new Error("Dibatalkan")
    await sleep(1500)
    const state = await pool.eval<{ busy: boolean; n: number; text: string; limit: string }>(svc,
      `return { busy: !!(${d.busy}), n: ${d.count}, text: (() => { ${d.read} })() || '', limit: ${PAGE_LIMIT} };`)
    if (state.limit && !state.busy && state.n <= n0) throw new LimitError(d.label, state.limit)
    if (state.n > n0 && !state.busy && state.text.trim()) {
      const said = limitReply(state.text)
      if (said) throw new LimitError(d.label, said)
      same = state.text === text ? same + 1 : 0
      text = state.text
      // stopped growing for ~3 s
      if (same >= 2) break
    }
  }
  if (!text.trim()) throw new Error(`${d.label} took too long to answer`)
  return { text, profile: pool.current(svc)?.profileName || "" }
}
