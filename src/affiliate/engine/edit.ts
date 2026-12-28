// Changes to one written script from its panel: the user's own wording, another hook or closing, and the brain's rewrite
// of one scene or of every scene with an issue. Every change checks the script again, cancels its approval (Affiauto) and
// drops what was made from the changed lines.
import { askJSON } from "../knowledge/brain.js"
import { checks as K, script as W } from "../knowledge"
import { itemOf } from "./run"
import type { Project, ProductItem } from "../projects"
import { getRuntime } from "../runtime"
import type { RunCtx } from "../store"
import { affiautoSettings, plan, writeCaptions } from "./video"

export type Finding = { scene: number; text: string }

/** The findings of a script, one line each. scene 0 = about the whole script. */
export function findingsOf(it: any): Finding[] {
  const r = it?.report
  if (!r) return []
  const text = (f: any) => (typeof f === "string" ? f : `${f.rule || ""}${f.phrase ? `: "${f.phrase}"` : ""}`)
  return (r.byScene || []).flatMap((x: any) => (x.findings || []).map((f: any) => ({ scene: Number(x.n), text: text(f) }))).concat((r.whole || []).map((f: any) => ({ scene: 0, text: text(f) })))
}

function checked(it: any): void {
  const r: any = K.checkScript(it.script, it.facts, null, it.context)
  if (it.script.silent) {
    // a video without words: only what is not about speech is left
    r.byScene.forEach((x: any) => { x.findings = x.findings.filter((f: any) => f.field === "aksi" || /layar/.test(f.rule)) })
    r.whole = r.whole.filter((f: any) => !/ritme|kalimat|kata|jawaban keraguan/.test(f.rule))
  }
  r.ok = r.byScene.every((x: any) => !x.findings.length) && !r.whole.length
  it.report = r
  it.scriptState = r.ok ? "ok" : "review"
}

/** What the scenes `ns` were made into is not used any more. */
function dropMade(it: any, s: any, ns: number[]): void {
  if (!it.media || !Object.keys(it.media).length) return
  const gone = new Set<string>()
  try {
    const p = plan(it, s)
    if (p.kind === "scene") for (const n of ns) ["image:", "video:", "audio:"].forEach((k) => gone.add(k + n))
    else for (const pt of p.parts) if (p.oneSheet || pt.scenes.some((n: number) => ns.includes(n))) { gone.add("sheet:" + pt.sheet); gone.add("video:" + pt.video) }
    ns.forEach((n) => gone.add("audio:" + n))
  } catch { Object.keys(it.media).forEach((k) => gone.add(k)) }
  it.media = Object.fromEntries(Object.entries(it.media).filter(([k]) => !gone.has(k)))
}

/** The project's products with one script changed by `edit`, which returns the numbers of the scenes it touched. */
export function withScript(project: Project, key: string, edit: (script: any, it: any) => number[]): ProductItem[] {
  const s = affiautoSettings(getRuntime().settings(), project.input)
  return project.products.map((p) => {
    if (p.key !== key || !(p.result as any)?.script) return p
    const it = itemOf(p, 1)
    it.script = JSON.parse(JSON.stringify(it.script))
    const touched = edit(it.script, it)
    it.script.hook = it.script.scenes[0]?.vo || it.script.hook
    checked(it)
    dropMade(it, s, touched)
    writeCaptions(s, it)
    const { script, report, scriptState, media, captions } = it
    return { ...p, result: { ...p.result, script, report, scriptState, media, captions, approved: false, error: "", stage: scriptState === "ok" ? "naskah" : "review" } }
  })
}

/** The brain writes scenes again: one the user picked, or (scene 0) every scene with an issue. */
export async function rewriteScenes(ctx: RunCtx, key: string, scene: number): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  const row = ctx.get().products.find((p) => p.key === key)
  if (!row || !(row.result as any)?.script) return
  const it = itemOf(row, 1)
  const s = affiautoSettings(rt.settings(), ctx.get().input)
  const script = JSON.parse(JSON.stringify(it.script))
  const base = it.report?.byScene || script.scenes.map((x: any) => ({ n: x.n, findings: [] }))
  const again = { field: script.silent ? "aksi" : "vo", rule: "pengguna minta versi lain: tulis dengan cara yang berbeda, isi dan faktanya tetap", phrase: "" }
  const report = scene
    ? { byScene: base.map((x: any) => ({ ...x, findings: x.n === scene ? [...x.findings, again] : [] })), whole: [] }
    : { byScene: base, whole: it.report?.whole || [] }
  const label = scene ? `scene ${scene}` : "the scenes with issues"
  ctx.log(`rewriting ${label}`)
  try {
    const answer = await askJSON(s, { system: W.systemPrompt(it.language || s.language || "Indonesia", script.silent), user: W.rewritePrompt(script, report), maxTokens: 2400, log: ctx.log })
    if (ctx.stopped()) throw new Error("Dihentikan")
    const next: any = W.applyRewrite(script, (answer as any).data)
    const before = it.script.scenes
    const touched = next.scenes.filter((x: any, i: number) => JSON.stringify([x.vo, x.screen, x.action]) !== JSON.stringify([before[i]?.vo, before[i]?.screen, before[i]?.action])).map((x: any) => x.n)
    if (!touched.length) { ctx.log(`the brain returned ${label} unchanged`); return }
    ctx.set({ products: withScript(ctx.get(), key, (sc) => { sc.scenes = next.scenes; return touched }) })
    ctx.log(`${label} rewritten: check it, then approve`)
  } finally { await rt.pool.closeAll() }
}

/** One more opening line from the brain, kept next to the others. */
export async function addHook(ctx: RunCtx, key: string): Promise<void> {
  const rt = getRuntime()
  await rt.refresh()
  const row = ctx.get().products.find((p) => p.key === key)
  if (!row || !(row.result as any)?.script) return
  const it = itemOf(row, 1)
  const s = affiautoSettings(rt.settings(), ctx.get().input)
  ctx.log("writing another hook")
  try {
    const answer = await askJSON(s, { system: W.systemPrompt(it.language || s.language || "Indonesia"), user: W.moreHooksPrompt(it.script, it.facts, 1), maxTokens: 900, log: ctx.log })
    const script = JSON.parse(JSON.stringify(it.script))
    const n = W.addHooks(script, (answer as any).data, 11)
    // a hook that is not in use changes nothing of the video: the approval stays
    ctx.set({ products: ctx.get().products.map((p) => (p.key === key ? { ...p, result: { ...p.result, script } } : p)) })
    ctx.log(n ? "new hook added" : "the brain returned no new hook")
  } finally { await rt.pool.closeAll() }
}
