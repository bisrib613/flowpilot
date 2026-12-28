// Posting on the web pages (TikTok Studio, YouTube Studio, Pinterest, Facebook web) in Flowpilot profiles.
// The page automation is Affiauto's (src/affiliate/pages/*: the upload, caption, schedule and publish steps with their
// selectors). Flowpilot runs it in the profile's session: the video goes in through a hidden file input filled with
// real CDP file input, the page's requests for real clicks / keys are answered with Flowpilot's CDP input, and the job's
// progress and result are read back. The page code's `chrome` argument is only that request channel.
import type { BrowserService, SessionPool } from "./browser"
import { tool } from "./browser"
import COMMON from "./pages/common.js?raw"
import TIKTOK from "./pages/tiktok-content.js?raw"
import YOUTUBE from "./pages/youtube-content.js?raw"
import PINTEREST from "./pages/pinterest-content.js?raw"
import FACEBOOK from "./pages/facebook-content.js?raw"
import { UPLOAD_URL as TT_URL } from "./knowledge/post/ttpost.js"
import { UPLOAD_URL as YT_URL } from "./knowledge/post/ytpost.js"
import { UPLOAD_URL as PIN_URL } from "./knowledge/post/pinpost.js"
import { COMPOSE_URL as FB_URL, HOME_URL as FB_HOME, reelsUrl } from "./knowledge/post/fbweb.js"

export type WebTarget = "tiktok" | "youtube" | "pinterest" | "facebook"

const TARGETS: Record<WebTarget, { service: BrowserService; url: string; source: string; ns: string }> = {
  tiktok: { service: "tiktok", url: TT_URL, source: TIKTOK, ns: "tiktok" },
  youtube: { service: "youtube", url: YT_URL, source: YOUTUBE, ns: "youtube" },
  pinterest: { service: "pinterest", url: PIN_URL, source: PINTEREST, ns: "pinterest" },
  facebook: { service: "facebook", url: FB_URL, source: FACEBOOK, ns: "facebook" },
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Page side: the request channel the page code uses for real input, then Affiauto's common + page script. */
export function bootstrap(source: string): string {
  return `
    if (!window.__fpPost) {
      const reqs = []; const waits = {}; let id = 0;
      window.__fpPost = { reqs, waits, events: [], done: null, connect: [] };
      window.__fpPost.rt = {
        runtime: {
          // a page script listening for its panel port (AI Studio): kept, then given a port by portCall()
          onConnect: { addListener(fn) { window.__fpPost.connect.push(fn); } },
          sendMessage: (m) => new Promise((res) => { const k = ++id; waits[k] = res; reqs.push({ id: k, m: JSON.parse(JSON.stringify(m)) }); }),
        },
      };
    }
    (function (chrome) {
      ${COMMON}
      ;
      ${source}
    }).call(window, window.__fpPost.rt);
    return true;`
}

const NAMED_KEYS: Record<string, { key: string; modifiers?: string[] }> = {
  all: { key: "a", modifiers: ["ctrl"] }, back: { key: "Backspace" }, enter: { key: "Enter" }, shiftenter: { key: "Enter", modifiers: ["shift"] },
}

async function answer(pool: SessionPool, svc: BrowserService, sessionId: string, req: { id: number; m: any }): Promise<void> {
  const m = req.m || {}
  let value: any = { ok: true }
  try {
    if (m.type === "trustedClick") await tool("browser_click", { session_id: sessionId, x: m.x, y: m.y })
    else if (m.type === "trustedEnter") await tool("browser_press_key", { session_id: sessionId, key: "Enter" })
    else if (m.type === "trustedType") {
      for (const k0 of m.keys || []) {
        const k = typeof k0 === "string" ? NAMED_KEYS[k0] : k0 && { key: k0.key, modifiers: k0.mod === 2 ? ["ctrl"] : k0.mod === 4 ? ["meta"] : k0.mod === 8 ? ["shift"] : undefined }
        if (k) await tool("browser_press_key", { session_id: sessionId, key: k.key, ...(k.modifiers ? { modifiers: k.modifiers } : {}) })
      }
      if (m.text) await tool("browser_type", { session_id: sessionId, text: m.text })
    } else if (m.type === "showTab") { /* a Flowpilot window takes input in the background too */ }
    else value = { ok: false, error: "unknown " + m.type }
  } catch (e) { value = { ok: false, error: String((e as Error).message || e) } }
  await pool.eval(svc, `const w = window.__fpPost && window.__fpPost.waits[${req.id}]; if (w) { delete window.__fpPost.waits[${req.id}]; w(${JSON.stringify(value)}); } return true;`).catch(() => undefined)
}

export type PostResult = { ok: boolean; error?: string; url?: string; [k: string]: unknown }

/** Opens `url` in the page's session with the page code in it. */
async function openPage(pool: SessionPool, target: WebTarget, url: string): Promise<void> {
  const t = TARGETS[target]
  await pool.navigate(t.service, url, "document.body && document.body.innerText.length > 50", 60000)
  await pool.eval(t.service, bootstrap(t.source), 30)
}

/**
 * Facebook shows its post box in different places: post/create for a Page, a personal profile's Reels tab ("Buat
 * reel", when the username is filled in) or the home feed. The first one that has it is used; Facebook may also move
 * the tab away while it is checked, which counts as "not here".
 */
async function openFacebook(pool: SessionPool, user: string): Promise<void> {
  const reels = reelsUrl(user)
  const ask = async () => { try { return (await portCall(pool, "facebook", "fss-facebook", { type: "compose-ready" }, undefined, 30000)) as any } catch { return null } }
  for (const url of [reels, FB_URL, FB_HOME].filter(Boolean)) {
    await openPage(pool, "facebook", url)
    let r = await ask()
    if (r?.reelHref && !r.ready) { await openPage(pool, "facebook", r.reelHref); r = await ask() }
    if (r?.ready) return
  }
  // none has it: the page script says what it sees
}

/** Puts `filePath` (a video or picture on disk) into the page and runs Affiauto's post job there. */
export async function postOnWeb(pool: SessionPool, target: WebTarget, filePath: string, job: Record<string, unknown>, onStep: (ev: any) => void = () => undefined, timeoutMs = 15 * 60000): Promise<PostResult> {
  const t = TARGETS[target]
  const svc = t.service
  await pool.session(svc, t.url)
  if (target === "facebook") await openFacebook(pool, String(job.fbUser || ""))
  else await openPage(pool, target, t.url)
  // the file: real CDP file input on a hidden input, then handed to the page script as a Blob
  await pool.eval(svc, `let i = document.getElementById('__fpFile'); if (!i) { i = document.createElement('input'); i.type = 'file'; i.id = '__fpFile'; i.style.display = 'none'; document.body.appendChild(i); } return true;`)
  const s = pool.current(svc)!
  await tool("browser_upload", { session_id: s.id, selector: "#__fpFile", path: filePath })
  const staged = await pool.eval<boolean>(svc, `const f = document.getElementById('__fpFile').files[0]; if (!f) return false;
    FSS.${t.ns}.setFile({ name: f.name, type: f.type || 'video/mp4', blob: f, parts: [] }); return true;`)
  if (!staged) throw new Error("The file did not get into the page")
  return drive(pool, svc, s.id, `FSS.${t.ns}.run(${JSON.stringify(job)}, (ev) => window.__fpPost.events.push(ev))`, onStep, timeoutMs)
}

/** Starts `start` (a page expression giving a Promise) and answers its requests until it settles. */
export async function drive(pool: SessionPool, svc: BrowserService, sessionId: string, start: string, onStep: (ev: any) => void, timeoutMs: number): Promise<PostResult> {
  await pool.eval(svc, `window.__fpPost.done = null; window.__fpPost.events = [];
    (${start})
      .then((r) => { window.__fpPost.done = { r }; }, (e) => { window.__fpPost.done = { r: { ok: false, error: String(e && e.message || e) } }; });
    return true;`)
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    await sleep(700)
    const st = await pool.eval<{ gone?: boolean; done: any; events: any[]; reqs: any[] }>(svc,
      `if (!window.__fpPost) return { gone: true, done: null, events: [], reqs: [] };
       return { done: window.__fpPost.done, events: window.__fpPost.events.splice(0), reqs: window.__fpPost.reqs.splice(0) };`)
    if (st.gone) throw new Error("The page moved on before the post was finished. Check the result on that page.")
    for (const ev of st.events) onStep(ev)
    for (const req of st.reqs) await answer(pool, svc, sessionId, req)
    if (st.done) return st.done.r as PostResult
  }
  throw new Error("Posting took too long")
}

export type ShowcaseProduct = { name: string; id: string; price: string; status: string; img: string; thumb?: string }

/**
 * Etalase TikTok (Affiauto "Keranjang kuning"): TikTok Studio shows the showcase only in the upload form, so the page
 * script puts in a 3 s blank bait clip, reads Add link → Products page by page, then cancels and discards the upload.
 * Nothing is posted.
 */
export async function readShowcase(pool: SessionPool, onStep: (ev: any) => void = () => undefined): Promise<ShowcaseProduct[]> {
  const t = TARGETS.tiktok
  await pool.session(t.service, t.url)
  await pool.navigate(t.service, t.url, "document.body && document.body.innerText.length > 50", 60000)
  await pool.eval(t.service, bootstrap(t.source), 30)
  const s = pool.current(t.service)!
  const r = await drive(pool, t.service, s.id, `FSS.tiktok.steps.readShowcase(() => false, (ev) => window.__fpPost.events.push(ev))`, onStep, 5 * 60000)
  if (!r.ok) throw new Error(r.error || "The TikTok Showcase could not be read")
  return ((r as any).products || []) as ShowcaseProduct[]
}

/**
 * One request to a page script that talks over a panel port (Affiauto's chrome.runtime.onConnect, e.g. AI Studio's
 * "fss-aistudio"): a port is made in the page, the message is sent, progress events and the answer are read back
 * like a posting job. The script must be loaded with bootstrap() first.
 */
export async function portCall(pool: SessionPool, svc: BrowserService, portName: string, msg: Record<string, unknown>, onStep: (ev: any) => void = () => undefined, timeoutMs = 5 * 60000): Promise<PostResult> {
  const s = pool.current(svc)
  if (!s) throw new Error("The " + svc + " session is not open")
  const start = `new Promise((resolve) => {
    const id = Date.now();
    const port = { name: ${JSON.stringify(portName)}, onMessage: { addListener(h) { port.h = h; } }, postMessage(m) {
      if (m && m.event === 'progress') window.__fpPost.events.push(m.data);
      else if (m && m.reqId === id) resolve(m);
    } };
    window.__fpPost.connect.forEach((fn) => fn(port));
    if (!port.h) { resolve({ ok: false, error: 'the page script is not ready' }); return; }
    port.h(Object.assign({}, ${JSON.stringify(msg)}, { reqId: id }));
  })`
  return drive(pool, svc, s.id, start, onStep, timeoutMs)
}
