// Voice-over from AI Studio's speech page in a Flowpilot AI Studio profile (Pengaturan → Suara → "Suara AI Studio").
// The page automation is Affiauto's (pages/aistudio-content.js + audio-hook.js: fresh dialog, Speaker, Style preset and
// description, the text, Run, the new audio), run in the profile's session through its panel port. A limit or a login
// wall moves to the next AI Studio profile.
import type { SessionPool } from "./browser"
import AISTUDIO from "./pages/aistudio-content.js?raw"
import AUDIO_HOOK from "./pages/audio-hook.js?raw"
import { bootstrap, portCall } from "./posting"

const SPEECH_URL = "https://aistudio.google.com/generate-speech"
const PROFILE_OUT = /limit|quota|kuota|login|sign in|too many requests|try again later/i

export type TtsJob = { text: string; style: string; preset: string; voice: string; maxRetries?: number }

async function once(pool: SessionPool, job: TtsJob, onStep: (line: string) => void): Promise<Blob> {
  await pool.session("aistudio", SPEECH_URL)
  const here = await pool.eval<string>("aistudio", "return location.href;").catch(() => "")
  if (!/aistudio\.google\.com\/(generate-speech|prompts)/.test(here)) await pool.navigate("aistudio", SPEECH_URL, "document.body && document.body.innerText.length > 200", 45000)
  if (await pool.eval<boolean>("aistudio", "return /accounts\\.google\\.com/.test(location.href);")) throw new Error("AI Studio: sign in on this profile first")
  // the audio hook first (it catches the voice Blob), then Affiauto's speech script with its port
  await pool.eval("aistudio", AUDIO_HOOK + "\nreturn true;", 20)
  await pool.eval("aistudio", bootstrap(AISTUDIO), 30)
  const r: any = await portCall(pool, "aistudio", "fss-aistudio", { type: "run", job: { id: "vo-" + Date.now(), maxRetries: 2, ...job } }, (ev) => {
    if (ev?.message) onStep(String(ev.message))
    else if (ev?.phase === "generating") onStep("AI Studio is making the voice…")
    else if (ev?.phase === "waiting") onStep(`waiting for the voice · ${ev.elapsed || 0} sec`)
  }, 8 * 60000)
  if (!r.ok || !r.audio || !r.audio.dataUrl) throw new Error(r.error || "AI Studio returned no voice")
  return (await fetch(r.audio.dataUrl)).blob()
}

/** One AI Studio run → audio blob (WAV). Moves to the next AI Studio profile on a limit or login wall. */
export async function aiStudioVoice(pool: SessionPool, job: TtsJob, onStep: (line: string) => void = () => undefined, log: (line: string) => void = () => undefined): Promise<Blob> {
  for (;;) {
    try {
      const b = await once(pool, job, onStep)
      if (b.size < 2000) throw new Error("AI Studio returned empty audio")
      return b
    } catch (e) {
      const msg = String((e as Error).message || e)
      if (PROFILE_OUT.test(msg) && (await pool.rotate("aistudio"))) { log(`${msg} → next AI Studio profile`); continue }
      throw e
    }
  }
}
