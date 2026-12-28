// Final video of one product, adopted from Affiauto v07.1 merge.js (mergeOnce) and render.js (renderProduct): the same
// segment plan, filters, overlay windows, audio mixes and concat, run with Flowpilot's native ffmpeg in the product's
// render folder instead of ffmpeg.wasm in the browser. Overlays, stills and voice-over are written there as files.
import { invoke } from "@tauri-apps/api/core"
import { endCard, overlayPng, photoFrame, watermarkPng, W, H } from "./draw.js"

export function plannedDuration(time: unknown): number | null {
  const m = String(time || "").match(/(\d+):(\d{1,2}(?:\.\d+)?)\s*[-–]\s*(\d+):(\d{1,2}(?:\.\d+)?)/)
  if (!m) return null
  const d = (Number(m[3]) * 60 + Number(m[4])) - (Number(m[1]) * 60 + Number(m[2]))
  return d > 0 ? d : null
}

export function planScene({ videoDur, voDur, planned, fit }: { videoDur: number; voDur: number; planned: number | null; fit: string }) {
  const pad = 0.3
  if (!voDur) {
    const d = planned && planned <= videoDur ? planned : videoDur
    return { dur: d, tempo: 1, freeze: 0 }
  }
  const want = voDur + pad
  if (want <= videoDur) return { dur: Math.max(want, Math.min(planned || 0, videoDur)), tempo: 1, freeze: 0 }
  if (fit === "tempo") {
    const t = Math.min(1.1, want / videoDur)
    const left = want - videoDur * t
    return left > 0.05 ? { dur: videoDur * t + left, tempo: t, freeze: left } : { dur: videoDur * t, tempo: t, freeze: 0 }
  }
  return { dur: want, tempo: 1, freeze: want - videoDur }
}

export function overlayWindows(ovs: { a?: number | null; b?: number | null }[], { span, videoDur, tempo, dur }: { span: number | null; videoDur: number; tempo: number; dur: number }) {
  const visible = Math.min(videoDur > 0 ? videoDur * (tempo || 1) : dur, dur)
  const f = span && span > 0 && visible > 0 ? visible / span : 1
  const clamp = (x: number) => Math.max(0, Math.min(dur, x))
  return ovs.map((o) => {
    if (o.a == null) return { a: null as number | null, b: null as number | null }
    const a = clamp(o.a * f)
    const b = o.b == null ? null : Math.max(a, clamp(o.b * f))
    return { a, b }
  })
}

export function srtTime(s: number): string {
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60, r = ms % 1000
  const p = (n: number, l = 2) => String(n).padStart(l, "0")
  return p(h) + ":" + p(m) + ":" + p(sec) + "," + p(r, 3)
}

// ---- files in the render folder ----------------------------------------------------------------------------------------
const blobToDataUrl = (blob: Blob) => new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob) })
async function writeBlob(dir: string, name: string, blob: Blob): Promise<void> {
  await invoke("affiliate_save_file", { root: dir, relative: name, base64: await blobToDataUrl(blob), text: null })
}
async function writeText(dir: string, name: string, text: string): Promise<void> {
  await invoke("affiliate_save_file", { root: dir, relative: name, base64: null, text })
}
const ffmpeg = (dir: string, args: string[]) => invoke<void>("affiliate_ffmpeg", { workDir: dir, args })
const durationOf = (path: string) => invoke<number>("affiliate_media_duration", { path }).catch(() => 8)

/** WAV / audio duration (seconds) decoded in the page. */
async function audioDuration(blob: Blob): Promise<number> {
  try {
    const ctx = new AudioContext()
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer())
    void ctx.close()
    return buf.duration
  } catch { return 0 }
}

export type RenderClip = {
  n: number
  label?: string
  /** a Flow clip on disk */
  video?: string | null
  /** a still drawn here (real photo, end card): moved by a slow zoom */
  image?: Blob | null
  vo?: Blob | null
  planned?: number | null
  time?: string
  span?: number | null
  text?: string
  overlay?: Blob | null
  overlays?: { png: Blob; a?: number | null; b?: number | null }[] | null
}

/** mergeOnce with native ffmpeg → the final mp4 (and 1:1) inside `dir`. */
export async function mergeNative(dir: string, clips: RenderClip[], opts: { audioMode: string; veoVolume?: number; fit: string; square?: boolean; onProgress?: (m: string) => void }) {
  const o = { veoVolume: 0.15, ...opts }
  const say = o.onProgress || (() => undefined)
  await writeText(dir, "render.txt", "Flowpilot Affiliate render folder\n")
  const segs: string[] = []
  const srt: string[] = []
  let t = 0
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i]
    say(`${c.label || "Scene " + c.n} (${i + 1}/${clips.length})…`)
    const still = !c.video && !!c.image
    let vName: string
    if (still) { vName = `v${i}.png`; await writeBlob(dir, vName, c.image as Blob) } else vName = c.video as string
    const useVo = !!c.vo && (still || o.audioMode !== "veo")
    const voDur = useVo ? await audioDuration(c.vo as Blob) : 0
    if (useVo) await writeBlob(dir, `a${i}.wav`, c.vo as Blob)
    const vDur = still ? 0 : await durationOf(vName)
    const plan = still ? { dur: Math.max(voDur + 0.25, c.planned || 2), tempo: 1, freeze: 0 } : planScene({ videoDur: vDur, voDur, planned: c.planned ?? plannedDuration(c.time), fit: o.fit })
    let vf = still
      ? `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,zoompan=z='min(1+0.0009*on,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30[v0]`
      : `[0:v]${plan.tempo !== 1 ? `setpts=PTS*${plan.tempo.toFixed(4)},` : ""}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,setsar=1,tpad=stop_mode=clone:stop_duration=${plan.dur.toFixed(3)}[v0]`
    const out = `seg${i}.mp4`
    const base = (still ? ["-loop", "1", "-framerate", "30", "-t", String(plan.dur + 0.5), "-i", vName] : ["-i", vName])
      .concat(useVo ? ["-i", `a${i}.wav`] : [])
      .concat(["-f", "lavfi", "-t", String(plan.dur + 1), "-i", "anullsrc=r=44100:cl=stereo"])
    const silentIdx = useVo ? 2 : 1
    const ovs = c.overlay ? [{ png: c.overlay }] : c.overlays || []
    const wins = overlayWindows(ovs, { span: c.span ?? null, videoDur: vDur, tempo: plan.tempo, dur: plan.dur })
    for (let j = 0; j < ovs.length; j++) {
      const w = wins[j]
      await writeBlob(dir, `o${i}-${j}.png`, ovs[j].png)
      base.push("-i", `o${i}-${j}.png`)
      const en = w.a == null ? "" : w.b == null ? `:enable='gte(t,${w.a.toFixed(3)})'` : `:enable='between(t,${w.a.toFixed(3)},${w.b.toFixed(3)})'`
      vf += `;[${silentIdx + 1 + j}:v]scale=${W}:${H}[ov${j}];[${j ? "w" + (j - 1) : "v0"}][ov${j}]overlay=0:0:format=auto${en}[${j === ovs.length - 1 ? "v" : "w" + j}]`
    }
    if (!ovs.length) vf += ";[v0]null[v]"
    const graphs: string[] = []
    const veoTempo = plan.tempo !== 1 ? `,atempo=${(1 / plan.tempo).toFixed(4)}` : ""
    if (!still) {
      if (o.audioMode === "veo" || !useVo) graphs.push(`[0:a]aresample=44100${veoTempo},apad[a]`)
      else if (o.audioMode === "vo") graphs.push("[1:a]aresample=44100,apad[a]")
      else graphs.push(`[0:a]aresample=44100${veoTempo},volume=${o.veoVolume}[b];[1:a]aresample=44100[n];[b][n]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,apad[a]`)
    }
    graphs.push(useVo ? "[1:a]aresample=44100,apad[a]" : `[${silentIdx}:a]anull[a]`)
    let ok = false
    let lastError = ""
    for (const g of graphs) {
      try {
        await ffmpeg(dir, base.concat(["-filter_complex", vf + ";" + g, "-map", "[v]", "-map", "[a]", "-t", plan.dur.toFixed(3), "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-y", out]))
        ok = true
        break
      } catch (e) { lastError = String(e) }
    }
    if (!ok) throw new Error(`ffmpeg could not process ${c.label || "scene " + c.n}: ${lastError}`)
    segs.push(out)
    if (c.text) srt.push(`${srt.length + 1}\n${srtTime(t)} --> ${srtTime(t + (voDur || plan.dur))}\n${c.text}\n`)
    t += plan.dur
  }
  say(`Menyambung ${segs.length} bagian…`)
  await writeText(dir, "list.txt", segs.map((s) => `file '${s}'`).join("\n"))
  try {
    await ffmpeg(dir, ["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", "-y", "final.mp4"])
  } catch {
    const ins = segs.flatMap((s) => ["-i", s])
    const graph = segs.map((_, i) => `[${i}:v][${i}:a]`).join("") + `concat=n=${segs.length}:v=1:a=1[v][a]`
    await ffmpeg(dir, ins.concat(["-filter_complex", graph, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "44100", "-ac", "2", "-movflags", "+faststart", "-y", "final.mp4"]))
  }
  let square = false
  if (o.square) {
    say("Versi 1:1…")
    try { await ffmpeg(dir, ["-i", "final.mp4", "-vf", `crop=${W}:${W}:0:(ih-${W})/2`, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "22", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", "-y", "square.mp4"]); square = true } catch { /* the 9:16 video is enough */ }
  }
  return { final: `${dir}\\final.mp4`, square: square ? `${dir}\\square.mp4` : null, srt: srt.join("\n"), total: t }
}

export type Shot = { a: number; b: number | null; screen: string; subtitleText: string }
export type RenderInput = {
  n: number
  label?: string
  video?: string | null
  photo?: Blob | null
  vo?: Blob | null
  planned?: number | null
  screen?: string
  subtitleText?: string
  shots?: Shot[]
  span?: number | null
}

/** renderProduct: overlays drawn, end card added, then mergeNative. */
export async function renderProduct(dir: string, clips: RenderInput[], end: { photo: Blob; cta: string } | null, o: { platform: string; subtitles: boolean; audioMode: string; fit: string; square: boolean; style: unknown; wm: unknown; screenText: boolean; onProgress?: (m: string) => void }) {
  const list: RenderClip[] = []
  const wmPng: Blob | null = o.wm ? (await watermarkPng(o.wm, { platform: o.platform, subtitles: o.subtitles, screenText: o.screenText })).png : null
  const withWm = (overlay: Blob | null, overlays: { png: Blob; a?: number | null; b?: number | null }[] | null) => {
    if (!wmPng) return { overlay, overlays }
    return { overlay: null, overlays: (overlays || (overlay ? [{ png: overlay }] : [])).concat([{ png: wmPng }]) }
  }
  for (const c of clips) {
    let overlay: Blob | null = null
    let overlays: { png: Blob; a?: number | null; b?: number | null }[] | null = null
    if (c.shots) {
      overlays = []
      for (const sh of c.shots) if (sh.screen || (o.subtitles && sh.subtitleText)) overlays.push({ png: await overlayPng(sh.screen, o.subtitles ? sh.subtitleText : "", o.platform, o.style), a: sh.a, b: sh.b })
    } else if (c.screen || (o.subtitles && c.subtitleText)) overlay = await overlayPng(c.screen || "", o.subtitles ? c.subtitleText || "" : "", o.platform, o.style)
    const span = c.shots ? c.span ?? Math.max(0, ...c.shots.map((sh) => Number(sh.b) || 0)) : null
    list.push({ n: c.n, label: c.label || "Scene " + c.n, video: c.video || null, image: c.photo ? await photoFrame(c.photo) : null, vo: c.vo || null, planned: c.planned ?? 4, span, text: c.subtitleText || "", ...withWm(overlay, overlays) })
  }
  if (end && end.photo) list.push({ n: list.length + 1, label: "Penutup", video: null, image: await endCard(end.photo, end.cta, o.platform, o.style), vo: null, planned: 2, text: "", ...withWm(null, null) })
  return mergeNative(dir, list, { audioMode: o.audioMode, veoVolume: 0.15, fit: o.fit, square: o.square, onProgress: o.onProgress })
}

/** Mode influencer "Gambar jadi video slide" (Affiauto merge.js slideVideo, same filters) → `${dir}\slide.mp4`. */
export async function slideVideoNative(dir: string, frames: Blob[], opts: { holds?: number[]; hold?: number; slide?: number } = {}): Promise<string> {
  const slide = opts.slide || 0.35
  const n = frames.length
  if (!n) throw new Error("There is no picture for the slide video")
  const holds = Array.from({ length: n }, (_, i) => Math.max(1, Number(Array.isArray(opts.holds) ? opts.holds[i] : 0) || Number(opts.hold) || 3.5))
  const at = (i: number) => holds.slice(0, i).reduce((a, b) => a + b, 0)
  const args: string[] = []
  for (let i = 0; i < n; i++) {
    await writeBlob(dir, `s${i}.jpg`, frames[i])
    args.push("-loop", "1", "-framerate", "30", "-t", String(holds[i] + (i < n - 1 ? slide : 0)), "-i", `s${i}.jpg`)
  }
  args.push("-f", "lavfi", "-t", String(at(n)), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100")
  let chain = ""
  let last = "[p0]"
  for (let i = 0; i < n; i++) chain += `[${i}:v]scale=1080:1920,setsar=1,fps=30[p${i}];`
  for (let i = 1; i < n; i++) {
    const out = i === n - 1 ? "[vx]" : `[x${i}]`
    chain += `${last}[p${i}]xfade=transition=slideleft:duration=${slide}:offset=${at(i).toFixed(2)}${out};`
    last = out
  }
  const vout = n > 1 ? "[vx]" : "[p0]"
  args.push("-filter_complex", chain + vout + "format=yuv420p[v]", "-map", "[v]", "-map", `${n}:a`, "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "15", "-r", "30", "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", "-y", "slide.mp4")
  await ffmpeg(dir, args)
  return `${dir}\\slide.mp4`
}
