// Voice-over from AI Studio's speech page in a Flowpilot AI Studio profile (Pengaturan → Suara → "Suara AI Studio").
// Selectors checked on the live page 2026-12-20: "Create new dialog", textarea[aria-label="Speech block text"], Run,
// the result as <audio src="data:audio/wav;base64,…">. A limit or login wall moves to the next AI Studio profile.
import type { SessionPool } from "./browser"
import { speech as SP, voices as VO } from "./knowledge"

const SPEECH_URL = "https://aistudio.google.com/generate-speech"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const PROFILE_OUT = /limit|quota|kuota|login|too many requests|try again later/i

async function onceTts(pool: SessionPool, text: string, timeoutMs: number): Promise<string> {
  await pool.session("aistudio", SPEECH_URL)
  await pool.navigate("aistudio", SPEECH_URL, "document.body && document.body.innerText.length > 200", 45000)
  await pool.eval("aistudio", `const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === 'No thanks'); if (b) b.click(); return true;`).catch(() => undefined)
  if (await pool.eval<boolean>("aistudio", "return /accounts\\.google\\.com/.test(location.href);")) throw new Error("AI Studio: login dulu di profil ini")
  // the editor appears after "Create new dialog" on the landing page
  const ready = await pool.eval<boolean>("aistudio", `
    let ta = document.querySelector('textarea[aria-label="Speech block text"]');
    if (!ta) { const b = [...document.querySelectorAll('button,[role=button]')].find((x) => /create new dialog/i.test(x.innerText || x.getAttribute('aria-label') || '')); if (b) b.click(); }
    for (let i = 0; i < 20 && !ta; i++) { await new Promise((r) => setTimeout(r, 500)); ta = document.querySelector('textarea[aria-label="Speech block text"]'); }
    if (!ta) return false;
    ta.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    window.__fpBefore = [...document.querySelectorAll('audio')].map((a) => a.currentSrc || a.src).join('|');
    return true;`, 20)
  if (!ready) throw new Error("AI Studio: editor suara tidak ditemukan")
  const ran = await pool.eval<boolean>("aistudio", `const b = [...document.querySelectorAll('button')].find((x) => /^run\\b/i.test((x.innerText || '').trim())); if (!b || b.disabled) return false; b.click(); return true;`)
  if (!ran) throw new Error("AI Studio: tombol Run tidak bisa ditekan")
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    await sleep(1500)
    const r = await pool.eval<{ src: string; err: string }>("aistudio", `
      const before = (window.__fpBefore || '').split('|');
      const a = [...document.querySelectorAll('audio')].map((x) => x.currentSrc || x.src).filter((s) => s && !before.includes(s)).pop() || '';
      const t = document.body.innerText.slice(-3000);
      const m = t.match(/[^.\\n]*(quota|rate limit|too many requests|something went wrong|failed to generate)[^.\\n]*/i);
      return { src: a.startsWith('data:audio') ? a : '', err: m ? m[0].trim().slice(0, 200) : '' };`)
    if (r.src) return r.src
    if (r.err) throw new Error("AI Studio: " + r.err)
  }
  throw new Error("AI Studio terlalu lama membuat suara")
}

/** One spoken line → WAV blob. */
export async function speak(pool: SessionPool, line: string, language: string, opts: { expressions?: boolean; log?: (s: string) => void } = {}): Promise<Blob> {
  const clean = SP.speakable(opts.expressions ? line : VO.stripTags(line), language)
  if (!clean.trim()) throw new Error("Kalimat VO kosong")
  for (;;) {
    try {
      const dataUrl = await onceTts(pool, clean, 120000)
      return await (await fetch(dataUrl)).blob()
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (PROFILE_OUT.test(msg) && (await pool.rotate("aistudio"))) { opts.log?.(`${msg} → profil AI Studio berikutnya`); continue }
      throw e
    }
  }
}
