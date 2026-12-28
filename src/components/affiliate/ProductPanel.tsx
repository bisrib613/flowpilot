import { useEffect, useState } from "react"
import { addHook, findingsOf, rewriteScenes, withScript } from "../../affiliate/engine/edit"
import { directOf, plan, promptFor, writeCaptions } from "../../affiliate/engine/video"
import { itemOf } from "../../affiliate/engine/run"
import { script as W } from "../../affiliate/knowledge"
import type { Project, ProductItem } from "../../affiliate/projects"
import { CTA_STYLES } from "../../affiliate/settings"
import { startRun } from "../../affiliate/store"
import { ConfirmDialog, Icon, IconButton, Select, Tabs } from "../ui"
import { Picture, TypeDialog, typeLabel } from "./dialogs"

type Tab = "facts" | "script" | "prompts" | "caption"
const STEP: Record<string, string> = { hook: "Hook", konteks: "Context", reveal: "Product", bukti: "Proof", poin: "Benefit", ragu: "Doubt", kesan: "Impression", cta: "Closing" }
const FACT: Record<string, string> = { Fitur: "Feature", Bahan: "Material", Ukuran: "Size", Berat: "Weight", Merek: "Brand", Warna: "Color", Volume: "Volume", Garansi: "Warranty" }
const captionText = (c: unknown) => String((c && typeof c === "object" ? (c as { text?: string }).text : c) || "")

/** A line of text that is saved when the user leaves it. */
function Line({ value, label, disabled, onSave }: { value: string; label: string; disabled: boolean; onSave: (text: string) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return <textarea rows={1} aria-label={label} value={text} disabled={disabled} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => { const next = text.replace(/\s+/g, " ").trim(); if (next && next !== value) onSave(next); else setText(value) }} />
}

/** Every Flow job of a video in order, as the engine sends it. */
type Job = { key: string; label: string; slot: number; kind: "image" | "video"; from?: number }
function jobsOf(it: any, s: any): Job[] {
  let pl: any
  try { pl = plan(it, s) } catch { return [] }
  const out: Job[] = []
  const direct = directOf(s, it)
  if (pl.kind === "scene") {
    for (const x of pl.list) {
      if (x.photo) continue
      if (!direct && !x.frame) out.push({ key: "image:" + x.slot, label: `Picture, ${x.label.toLowerCase()}`, slot: x.slot, kind: "image" })
      out.push({ key: "video:" + x.slot, label: `Clip, ${x.label.toLowerCase()} (${x.clip} sec)`, slot: x.slot, kind: "video", from: x.frame || x.slot })
    }
    return out
  }
  if (!direct) for (const pt of pl.parts) if (!out.some((j) => j.slot === pt.sheet)) out.push({ key: "sheet:" + pt.sheet, label: pl.oneSheet ? "Storyboard" : `Storyboard, part ${pt.part}`, slot: pt.sheet, kind: "image" })
  for (const pt of pl.parts) out.push({ key: "video:" + pt.video, label: `${pl.full ? "Video" : `Clip, part ${pt.part}`} (${pt.clip} sec)`, slot: pt.video, kind: "video", from: pt.sheet })
  return out
}

/** One product: what is known about it, its script, the prompts and the captions. */
export default function ProductPanel({ project, row, s, busy, change, onClose, onApprove }: {
  project: Project
  row: { p: ProductItem; label: string; it: any }
  s: any
  busy: boolean
  change: (patch: Partial<Project>) => void
  onClose: () => void
  onApprove: (key: string) => void
}) {
  const { p, it } = row
  const [tab, setTab] = useState<Tab>(it.script ? "script" : "facts")
  const [closing, setClosing] = useState(false)
  const [typing, setTyping] = useState(false)
  const [undo, setUndo] = useState<{ products: ProductItem[]; scene: number } | null>(null)
  const [editing, setEditing] = useState<{ job: Job; text: string; sure?: boolean } | null>(null)
  const [copied, setCopied] = useState("")
  useEffect(() => { setUndo(null); setEditing(null); setClosing(false) }, [p.key])
  const locked = busy || !!it.video
  const name = it.facts?.shortName || it.reading?.name || it.etalase?.name || p.url
  const setProduct = (patch: Partial<ProductItem>) => change({ products: project.products.map((x) => (x.key === p.key ? { ...x, ...patch } : x)) })
  /** The user's own change: saved at once, one step back is possible. */
  const edit = (scene: number, fn: Parameters<typeof withScript>[2]) => { setUndo({ products: project.products, scene }); change({ products: withScript(project, p.key, fn) }) }
  const issues = findingsOf(it)
  const ask = (scene: number) => { setUndo(null); void startRun(project.id, (ctx) => rewriteScenes(ctx, p.key, scene)) }

  const facts = () => {
    const list: any[] = it.facts?.facts || []
    const files: string[] = it.photoFiles || []
    return (
      <>
        {files.length > 0 && (
          <div className="photo-strip">
            {files.map((path, i) => {
              const used = it.photos?.[i]?.clean !== false
              return (
                <button key={path} type="button" className="photo-pick" aria-pressed={used} disabled={locked} title={used ? "Used. Click to skip this photo" : "Skipped. Click to use this photo"} onClick={() => setProduct({ result: { ...p.result, photos: files.map((_, k) => ({ ...(it.photos?.[k] || { i: k + 1 }), clean: k === i ? !used : it.photos?.[k]?.clean !== false })) } })}>
                  <Picture path={path} alt={`Product photo ${i + 1}`} className="" width={76} height={76} />
                  <span className={`pill ${used ? "is-done" : ""}`}>{used ? "Used" : "Skipped"}</span>
                </button>
              )
            })}
          </div>
        )}
        {it.facts?.price && <div className="fact"><span>Price</span><b>{it.facts.price}</b></div>}
        {list.slice(0, 10).map((f, i) => <div key={i} className="fact"><span>{FACT[f.k] || f.k}</span><b>{f.v}</b></div>)}
        {!list.length && <p className="hint">{p.status === "error" ? p.error : "The product page is read when you click Generate."}</p>}
        <label className="field">
          Content type for this product
          <button type="button" className="sel row" disabled={locked} onClick={() => setTyping(true)}><span className="grow" style={{ textAlign: "left" }}>{typeLabel(it.script ? it.angle : p.angle)}</span><Icon name="down" size={13} /></button>
        </label>
        {it.script && !it.video && <p className="hint">Another content type writes the script again at the next Generate.</p>}
        {p.status === "read" && p.url && !it.video && <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setProduct({ status: "new", error: undefined, reading: undefined, facts: undefined, result: undefined, made: undefined })}><Icon name="sync" size={14} /> Read page again</button>}
      </>
    )
  }

  const script = () => {
    const sc = it.script
    if (!sc) return <p className="hint">No script yet. Click Generate: the page is read and the script is written.</p>
    if (closing) return hooks(sc)
    const whole = issues.filter((x) => !x.scene)
    return (
      <>
        <span className="hint">{it.video ? "This video is finished, its script can no longer change." : "Click a sentence to edit it. Saved automatically."}</span>
        {sc.scenes.map((x: any) => {
          const wrong = issues.filter((f) => f.scene === x.n)
          return (
            <div key={x.n} className={`scene ${wrong.length ? "has-issue" : ""}`}>
              <div className="row">
                <span className="scene-num">{x.n}</span>
                <strong className="grow">{STEP[x.fn] || x.fn}</strong>
                {undo?.scene === x.n && <><span className="hint">Saved</span><button type="button" className="secondary btn-sm" onClick={() => { change({ products: undo!.products }); setUndo(null) }}>Undo</button></>}
                {x.fn !== "cta" && <IconButton icon="sync" label="Ask AI to rewrite this scene" disabled={locked} onClick={() => ask(x.n)} />}
              </div>
              {!sc.silent && <Line label={`Spoken line of scene ${x.n}`} value={x.vo || ""} disabled={locked} onSave={(text) => edit(x.n, (k) => { k.scenes[x.n - 1].vo = text; return [x.n] })} />}
              <label className="row hint" style={{ alignItems: "baseline", gap: 4 }}>On screen: <Line label={`On-screen text of scene ${x.n}`} value={x.screen || ""} disabled={locked} onSave={(text) => edit(x.n, (k) => { k.scenes[x.n - 1].screen = text; return [] })} /></label>
              {sc.silent && x.action && <span className="hint">Action: {x.action}</span>}
              {wrong.map((f, i) => <p key={i} className="issue">Issue: {f.text}</p>)}
            </div>
          )
        })}
        {whole.map((f, i) => <p key={i} className="issue">Issue: {f.text}</p>)}
        <button type="button" className="fold row" style={{ minHeight: 42, padding: "0 12px" }} onClick={() => setClosing(true)}><strong>Hook and ending</strong><span className="hint grow" style={{ textAlign: "left" }}>{(sc.hooks || []).length + 1} hook{(sc.hooks || []).length ? "s" : ""}</span><Icon name="right" size={12} /></button>
        {!it.video && (
          <div className="row panel-end">
            {issues.length > 0 && <button type="button" className="secondary" disabled={busy} onClick={() => ask(0)}>Fix {issues.length} issue{issues.length === 1 ? "" : "s"}</button>}
            {it.approved ? <span className="pill is-done push">Approved</span> : <button type="button" className="primary push" onClick={() => onApprove(p.key)}>Approve script</button>}
          </div>
        )}
      </>
    )
  }

  const hooks = (sc: any) => {
    const last = sc.scenes[sc.scenes.length - 1]
    const style = it.ctaStyle || "link"
    return (
      <>
        <div className="row"><IconButton icon="back" label="Back to script" onClick={() => setClosing(false)} /><strong>Hook and ending</strong></div>
        <span className="field">Hook</span>
        <div className="aff-row is-on"><span className="scene-num">A</span><span className="grow">{sc.scenes[0].vo || sc.scenes[0].screen}</span><span className="pill">In use</span></div>
        {(sc.hooks || []).map((h: any, i: number) => (
          <div key={i} className="aff-row"><span className="scene-num">{String.fromCharCode(66 + i)}</span><span className="grow">{h.vo}</span>
            <button type="button" className="secondary btn-sm" disabled={locked} onClick={() => edit(1, (k) => { const old = { type: k.hookType, vo: k.scenes[0].vo, screen: k.scenes[0].screen }; const next = k.hooks[i]; k.scenes[0].vo = next.vo; k.scenes[0].screen = next.screen || k.scenes[0].screen; k.hookType = next.type || k.hookType; k.hooks[i] = old; return [1] })}>Use</button>
          </div>
        ))}
        {!sc.silent && <div><button type="button" className="secondary btn-sm" disabled={locked} onClick={() => void startRun(project.id, (ctx) => addHook(ctx, p.key))}><Icon name="add" size={13} /> Add hook</button></div>}
        {!sc.silent && last?.fn === "cta" && (
          <>
            <Select label="Ending style" value={style} disabled={locked} options={CTA_STYLES.filter(([v]) => v !== "rotate")} onChange={(v) => {
              setUndo(null)
              const products = withScript(project, p.key, (k) => { const c = W.closingLines(v, k.question, { language: k.language, affiliate: !!it.affiliate && s.captionAffiliate !== false }); k.ctaStyle = v; Object.assign(k.scenes[k.scenes.length - 1], c); return [k.scenes.length] })
              // the caption ends the same way
              change({ products: products.map((x) => { if (x.key !== p.key) return x; const full = { ...itemOf(x, 1), ctaStyle: v }; writeCaptions(s, full); return { ...x, result: { ...x.result, ctaStyle: v, captions: full.captions } } }) })
            }} />
            <div className="field">Closing line<div className="scene"><Line label="Closing line" value={last.vo || ""} disabled={locked} onSave={(text) => edit(last.n, (k) => { k.scenes[k.scenes.length - 1].vo = text; return [last.n] })} /></div></div>
          </>
        )}
        {sc.analysis?.doubt && <div className="field">Buyer's doubt and the answer<span className="hint">{sc.analysis.doubt} {sc.analysis.answer}</span></div>}
      </>
    )
  }

  const prompts = () => {
    const jobs = it.script ? jobsOf(it, s) : []
    if (!jobs.length) return <p className="hint">The prompts are there once the script is written.</p>
    const textOf = (j: Job) => { try { return promptFor(it, s, j.slot, j.kind).prompt } catch (e) { return String((e as Error).message || e) } }
    const made = (j: Job) => !!it.media?.[j.key]
    const save = (j: Job, text: string | null) => {
      const own = { ...(it.prompts || {}) }
      if (text) own[`${j.kind}:${j.slot}`] = text; else delete own[`${j.kind}:${j.slot}`]
      const media = { ...(it.media || {}) }
      const again = made(j)
      if (again) { delete media[j.key]; if (j.kind === "image") jobs.filter((x) => x.kind === "video" && x.from === j.slot).forEach((x) => delete media[x.key]) }
      setProduct({ result: { ...p.result, prompts: own, media, ...(again ? { video: undefined, outputs: undefined, square: undefined, stage: undefined } : {}) } })
      setEditing(null)
    }
    return (
      <>
        {jobs.map((j) => {
          const own = !!it.prompts?.[`${j.kind}:${j.slot}`]
          const open = editing?.job.key === j.key
          return (
            <div key={j.key} className="scene">
              <div className="row">
                <strong className="grow">{j.label}{own ? ", edited" : ""}</strong>
                {made(j) && <span className="pill is-done">Done</span>}
                <IconButton icon="copy" label="Copy prompt" onClick={() => void navigator.clipboard.writeText(textOf(j)).then(() => setCopied(j.key))} active={copied === j.key} />
                <IconButton icon="edit" label="Edit prompt" disabled={busy} active={open} onClick={() => setEditing(open ? null : { job: j, text: textOf(j) })} />
              </div>
              {open ? (
                <>
                  <div className="field"><textarea rows={10} className="aff-text is-prompt" style={{ maxHeight: "none" }} aria-label={j.label} value={editing!.text} spellCheck={false} onChange={(e) => setEditing({ job: j, text: e.target.value })} /></div>
                  <div className="row">
                    {own && <button type="button" className="secondary btn-sm" onClick={() => save(j, null)}>Back to automatic</button>}
                    <button type="button" className="primary btn-sm push" disabled={!editing!.text.trim()} onClick={() => (made(j) ? setEditing({ ...editing!, sure: true }) : save(j, editing!.text.trim()))}>Save</button>
                  </div>
                </>
              ) : <pre className="aff-text is-prompt">{textOf(j)}</pre>}
            </div>
          )
        })}
        <p className="hint">Editing a prompt that is already done makes only that part again.</p>
        {editing?.sure && <ConfirmDialog title="Make this part again?" confirm="Save and make again" onClose={() => setEditing({ ...editing, sure: false })} onConfirm={() => save(editing.job, editing.text.trim())}><p>The next Generate makes {editing.job.kind === "image" ? "this picture and its clip" : "this clip"} again with your prompt. That uses credits.</p></ConfirmDialog>}
      </>
    )
  }

  const captions = () => {
    const list = Object.entries(it.captions || {})
    if (!list.length) return <p className="hint">The caption is written together with the script.</p>
    return <>{list.map(([pl, c]) => (
      <div key={pl} className="scene">
        <div className="row"><strong className="grow">{pl === "tiktok" ? "TikTok" : pl === "shopee" ? "Shopee" : pl}</strong><IconButton icon="copy" label="Copy caption" active={copied === pl} onClick={() => void navigator.clipboard.writeText(captionText(c)).then(() => setCopied(pl))} /></div>
        <p className="aff-text">{captionText(c)}</p>
      </div>
    ))}</>
  }

  return (
    <section className="motion-card aff-panel" aria-label={name}>
      <div className="row">
        <span className="name-block"><strong title={name}>{name}</strong><span>{typeLabel(it.angle || p.angle)}{it.scriptFor ? `, ${String(it.scriptFor).split(":")[0]} sec` : ""}</span></span>
        <IconButton icon="close" label="Close details" onClick={onClose} />
      </div>
      <Tabs label="Product" value={tab} onChange={setTab} options={[["facts", "Facts"], ["script", "Script"], ["prompts", "Prompts"], ["caption", "Caption"]]} />
      {tab === "facts" ? facts() : tab === "script" ? script() : tab === "prompts" ? prompts() : captions()}
      {typing && <TypeDialog value={(it.script ? it.angle : p.angle) || "auto"} onClose={() => setTyping(false)} onPick={(key) => {
        const angle = key === "auto" ? "" : key
        // a new type: the product is understood again and its script is written again; what was read stays
        const { photoFiles, photos, notes, context, folder } = it
        setProduct({ angle, result: it.photoFiles ? { photoFiles, photos, notes, context, folder, understood: false } : p.result })
      }} />}
    </section>
  )
}
