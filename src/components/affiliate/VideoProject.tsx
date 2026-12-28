import { invoke } from "@tauri-apps/api/core"
import { useMemo, useRef, useState } from "react"
import { generateVideos } from "../../affiliate/engine/pipeline"
import { creditEstimate, projectRoot, videoRows, videoTotal } from "../../affiliate/engine/run"
import { affiautoSettings, clipMaxOf, durOf, flowLimit, formatForDuration, MAX_DURATION, MIN_CLIP, scriptStale } from "../../affiliate/engine/video"
import { facts as factsLib, links } from "../../affiliate/knowledge"
import type { ShowcaseProduct } from "../../affiliate/posting"
import { etalaseProduct, mergeProducts, removeProduct, type ProductItem, type ProjectInput } from "../../affiliate/projects"
import { getRuntime } from "../../affiliate/runtime"
import { CLIP_SECONDS, CTA_STYLES, SALES_TALKS } from "../../affiliate/settings"
import { startRun, useRun } from "../../affiliate/store"
import { ConfirmDialog, Icon, IconButton, Seg, Select, Switch, Tabs, type Choice } from "../ui"
import { CharacterDialog, FindDialog, OwnProductDialog, ShowcaseDialog, TypeDialog, typeLabel } from "./dialogs"
import { VideoPosting } from "./Posting"
import ProductPanel from "./ProductPanel"
import type { ProjectProps } from "./ProjectView"
import RunBar from "./RunBar"

const PLATFORMS = [["both", "TikTok + Shopee"], ["tiktok", "TikTok Shop"], ["shopee", "Shopee Video"]] as const
const LANGUAGES = [["Indonesia", "Indonesian"], ["Malaysia", "Malay"], ["English", "English"]] as const
const SPEECH = [["vo", "Voice over only"], ["mix", "Voice over + talking"], ["talk", "Talking: the person speaks"]] as const
const MODES: [ProjectInput["runMode"], string, string][] = [
  ["review", "Check every script", "You approve each one, then click Generate"],
  ["auto", "Only scripts with issues", "The rest are approved, then click Generate"],
  ["full", "Full auto", "Runs to the finished video"],
]
/** Content types where the people may talk or stay silent. */
const TALK_ANGLES = ["mirror", "tryon", "flatlay"]
const OTHER = -1
/** A name for a link that was not read yet: the words in its address, else the shop. */
const nameOfLink = (u: string) => {
  try {
    const url = new URL(u)
    const words = decodeURIComponent(url.pathname).replace(/-i\.\d+\.\d+.*$/, "").split("/").filter((x) => /[a-z]{3}/i.test(x) && x.includes("-")).sort((a, b) => b.length - a.length)[0]
    return words ? words.replace(/[-_]+/g, " ").trim().slice(0, 80) : url.hostname.replace(/^www\./, "") + url.pathname.slice(0, 24)
  } catch { return u }
}

/** A few common numbers and "Other" with a box to type one. */
function Count({ label, note, list, value, min, max, disabled, onChange }: { label: string; note?: string; list: readonly number[]; value: number; min: number; max: number; disabled: boolean; onChange: (n: number) => void }) {
  const [own, setOwn] = useState(!list.includes(value))
  const [text, setText] = useState(String(value))
  const options: Choice<number>[] = [...list.map((n) => [n, String(n)] as const), [OTHER, "Other"]]
  return (
    <>
      <Seg label={label} note={note} options={options} value={own ? OTHER : value} disabled={disabled} onChange={(v) => { if (v === OTHER) { setOwn(true); setText(String(value)) } else { setOwn(false); onChange(v) } }} />
      {own && <label className="field"><span className="hint">{label}, {min} to {max}</span><input type="number" min={min} max={max} value={text} disabled={disabled} onChange={(e) => { setText(e.target.value); const n = Math.round(Number(e.target.value)); if (n >= min && n <= max) onChange(n) }} onBlur={() => setText(String(value))} /></label>}
    </>
  )
}

type Status = { text: string; tone: string; error?: string }
function statusOf(p: ProductItem, it: any, running: boolean): Status {
  if (it.video) return { text: "Done", tone: "is-done" }
  if (running && p.status === "reading") return { text: "Reading page", tone: "is-run" }
  if (running && it.status && it.status !== "dijeda") return { text: /script/.test(it.status) ? "Writing script" : /storyboard|picture/.test(it.status) ? "Making image" : /video|clip/.test(it.status) ? "Making video" : /voice/.test(it.status) ? "Making voice" : "Working", tone: "is-run" }
  const error = p.status === "error" ? p.error : it.error
  if (error) return { text: "Failed", tone: "is-fail", error }
  if (it.script && it.approved) return { text: "Approved", tone: "is-wait" }
  return { text: "Queued", tone: "" }
}

export default function VideoProject({ project, change, tab, onOpenLog }: ProjectProps) {
  const input = project.input
  const run = useRun(project.id)
  const busy = run.busy
  const s = affiautoSettings(getRuntime().settings(), input)
  const setInput = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => change({ input: { ...input, [k]: v } })

  const [text, setText] = useState("")
  const [report, setReport] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const [card, setCard] = useState<"main" | "script" | "technical">("main")
  const [dialog, setDialog] = useState<"" | "find" | "showcase" | "own" | "type" | "character">("")
  const [ask, setAsk] = useState<{ only?: string[]; what: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const rows = useMemo(() => videoRows(project.products), [project.products])
  const done = rows.filter((x) => x.it.video).length
  const total = videoTotal(project)
  const waiting = rows.filter((x) => x.it.script && !x.it.approved && !x.it.video)
  const credits = creditEstimate(project)
  const openRow = rows.find((x) => x.p.key === open)

  /** Links are added to the end of the list; the products already there are not touched. */
  const addLinks = (value: string) => {
    const parsed = links.parseTxt(value) as { rows: any[]; dupes: any[]; invalid: any[] }
    if (!parsed.rows.length) { setReport(value.trim() ? "No product link found in this text." : ""); return }
    const fresh = parsed.rows.filter((r) => !project.products.some((p) => p.key === r.key || p.url === r.url))
    change({ products: [...project.products, ...mergeProducts([], fresh)] })
    setText("")
    setReport([`${fresh.length} added`, parsed.rows.length - fresh.length ? `${parsed.rows.length - fresh.length} already in the list` : "", parsed.invalid.length ? `${parsed.invalid.length} lines without a link` : ""].filter(Boolean).join(", "))
  }
  const addShowcase = (list: ShowcaseProduct[]) => {
    const have = new Set(project.products.map((p) => p.key))
    const added = list.map((x) => etalaseProduct(x, { angle: "", duration: 0, language: "", format: "", videos: 0 }, factsLib.buildFacts({ url: "", site: "TikTok Shop (Etalase)", name: x.name, price: x.price, description: x.name, features: [], images: [] }))).filter((p) => !have.has(p.key))
    change({ products: [...project.products, ...added] })
    setDialog("")
  }
  const approve = (keys: string[]) => change({ products: project.products.map((p) => (keys.includes(p.key) && (p.result as any)?.script ? { ...p, result: { ...p.result, approved: true } } : p)) })
  const start = (only?: string[]) => { setAsk(null); void startRun(project.id, (ctx) => generateVideos(ctx, only)) }
  const generate = (only?: string[]) => {
    const next = creditEstimate(project, true)
    const n = next.images + next.videos
    if (s.confirmGenerate !== false && (n > 0 || s.runMode === "full")) {
      const made = only ? "" : n > 0 ? `About ${next.images ? `${next.images} image${next.images === 1 ? "" : "s"} and ` : ""}${next.videos} clip${next.videos === 1 ? "" : "s"} for the approved scripts. ` : ""
      setAsk({ only, what: `${made}${s.runMode === "full" ? "Full auto also makes the videos of scripts written now. " : ""}This uses ${s.genEngine === "nexabot" ? "Nexabot API credits" : "Google Flow credits"}.` })
      return
    }
    start(only)
  }
  const retry = (p: ProductItem) => {
    const r: any = p.result
    change({ products: project.products.map((x) => (x.key === p.key ? { ...x, ...(x.status === "error" && !x.etalase && !x.manual ? { status: "new" as const, error: undefined } : {}), ...(r ? { result: { ...r, error: "", stage: r.script ? "naskah" : "" } } : {}) } : x)) })
    generate([p.key])
  }
  const openFolder = () => void projectRoot(project).then((path) => invoke("open_folder_path", { path })).catch((e) => setReport(String(e)))

  // what the chosen length becomes
  const several = input.videosPerProduct > 1
  const seconds = durOf(s, {})
  const format = formatForDuration(input.format, seconds, s)
  const part = clipMaxOf(s)
  const clipNote = format === "full" ? `${several && seconds < input.duration ? "several videos: " : ""}${seconds} sec = 1 clip` : format === "scene" ? "one clip per scene" : `about ${Math.max(Math.ceil(seconds / part), Number(input.partCount) || 0)} clips, merged`
  const partOptions = CLIP_SECONDS.filter(([n]) => n <= flowLimit(s))
  const showTalk = TALK_ANGLES.includes(input.angle) || project.products.some((p) => TALK_ANGLES.includes(p.angle))
  const hooksWork = format === "scene"
  const needPerson = input.talent === "dna" && !project.characterPath

  if (tab === "posting") return <VideoPosting project={project} change={change} onOpenLog={onOpenLog} />

  const settings = (
    <section className="motion-card" aria-label="Video settings">
      <div className="row wrap"><h2 className="grow">Video</h2><Tabs label="Video settings" value={card} onChange={setCard} options={[["main", "Main"], ["script", "Script"], ["technical", "Technical"]]} /></div>
      {card === "main" && (
        <>
          <div className="two">
            <div className="field">Content type<button type="button" className="sel row" disabled={busy} onClick={() => setDialog("type")}><span className="grow" style={{ textAlign: "left" }}>{typeLabel(input.angle)}</span><Icon name="down" size={13} /></button></div>
            <Select label="Video ending" value={input.ctaStyle} options={CTA_STYLES} disabled={busy} onChange={(v) => setInput("ctaStyle", v)} />
          </div>
          <Count label="Duration (seconds)" note={clipNote} list={[10, 15, 20, 30]} value={input.duration} min={MIN_CLIP} max={MAX_DURATION} disabled={busy} onChange={(v) => setInput("duration", v)} />
          <Count label="Videos per product" note={several ? "up to 15 sec each" : undefined} list={[1, 2, 3, 5, 10]} value={input.videosPerProduct} min={1} max={30} disabled={busy} onChange={(v) => setInput("videosPerProduct", v)} />
          <div className="two">
            <Select label="Platform" value={input.platform} options={PLATFORMS} disabled={busy} onChange={(v) => setInput("platform", v)} />
            <Select label="Language" value={input.language} options={LANGUAGES} disabled={busy} onChange={(v) => setInput("language", v)} />
          </div>
          <Seg label="Talent" value={input.talent} options={[["hands", "Hands only"], ["dna", "Person"]] as const} disabled={busy} onChange={(v) => { setInput("talent", v); if (v === "dna" && !project.characterPath) setDialog("character") }} />
          {input.talent === "dna" && (
            <div className="row">
              <span className="kind-dot" style={{ background: "var(--lavender)" }}><Icon name="user" /></span>
              <span className="name-block"><strong>Character sheet</strong><span>{project.characterPath ? `${project.characterPath.split(/[\\/]/).pop()}${input.charLook === "hijab" ? ", hijab" : ""}` : "Not chosen yet"}</span></span>
              <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setDialog("character")}>{project.characterPath ? "Change" : "Choose"}</button>
            </div>
          )}
        </>
      )}
      {card === "script" && (
        <>
          <div className="field" role="radiogroup" aria-label="Script check">
            Script check
            {MODES.map(([v, title, note]) => <button key={v} type="button" role="radio" className="radio-card" aria-checked={input.runMode === v} disabled={busy} onClick={() => setInput("runMode", v)}><span className="name-block"><strong>{title}</strong><span>{note}</span></span></button>)}
            <span className="hint">A script with issues always waits for you.</span>
          </div>
          <Seg label="Selling style" value={input.salesTalk} options={SALES_TALKS} disabled={busy} onChange={(v) => setInput("salesTalk", v)} />
          <Seg label="Extra hook versions" note={hooksWork ? undefined : "only with Per scene"} value={input.hookVariants} options={[[0, "None"], [1, "+1"], [2, "+2"], [3, "+3"], [5, "+5"], [10, "+10"]]} disabled={busy} onChange={(v) => setInput("hookVariants", v)} />
          <Select label="Who speaks" value={input.speech} options={input.talent === "dna" ? SPEECH : SPEECH.slice(0, 1)} disabled={busy || input.talent !== "dna"} note={input.talent === "dna" ? undefined : "Talking needs Talent: Person."} onChange={(v) => setInput("speech", v)} />
          {showTalk && <Switch label="Talking / VO for mirror, try-on, flat lay" note="Off = poses and movement only, the message is on-screen text" checked={input.talk ?? input.angle === "mirror"} disabled={busy} onChange={(v) => setInput("talk", v)} />}
        </>
      )}
      {card === "technical" && (
        <>
          <Seg label="Storyboard format" value={input.format} options={[["auto", "Auto"], ["scene", "Per scene"], ["sequence", "Sequence"], ["full", "Full"]]} disabled={busy} onChange={(v) => setInput("format", v)} />
          {(input.format === "sequence" || format === "sequence") && (
            <div className="soft-box">
              <Seg label="Clip length per part" value={part} options={partOptions} disabled={busy} onChange={(v) => setInput("clipMax", v)} />
              <span className="hint">{flowLimit(s) < 15 ? `This Flow account makes clips of up to ${flowLimit(s)} sec.` : "15 sec needs Flow Pro or the Nexabot API."}</span>
              <Seg label="Parts" value={input.partCount} options={[["auto", "Auto"], ["2", "2"], ["3", "3"]] as const} disabled={busy} onChange={(v) => setInput("partCount", v)} />
              <span className="hint">Only for Sequence: one storyboard and one clip per part, then merged.</span>
            </div>
          )}
          <p className="hint">{input.format === "auto" ? "Auto: one clip while the video fits, a sequence when it is longer." : input.format === "full" && format !== "full" ? "This video is longer than one clip, so it is made as a sequence." : input.format === "scene" && format === "full" ? "This video fits one clip, so it is made as Full." : ""}</p>
          <Switch label="Check images before making video" note="The product in every picture is compared with its photo" checked={input.visualCheck} disabled={busy} onChange={(v) => setInput("visualCheck", v)} />
        </>
      )}
    </section>
  )

  return (
    <>
      <div className="aff-cols">
        <div className="aff-left">
          <section className="motion-card" aria-label="Add products">
            <div className="field">
              <textarea rows={2} aria-label="Product links" value={text} spellCheck={false} disabled={busy} placeholder="Paste product links, as many as you like" onChange={(e) => setText(e.target.value)}
                onPaste={(e) => { const v = e.clipboardData.getData("text"); if (/https?:\/\//.test(v) && !text.trim()) { e.preventDefault(); addLinks(v) } }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addLinks(text) } }} onBlur={() => text.trim() && addLinks(text)} />
              {report && <span className="hint" role="status">{report}</span>}
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setDialog("find")}>Find products</button>
              <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setDialog("showcase")}>TikTok Showcase</button>
              <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setDialog("own")}>Own product</button>
              <button type="button" className="secondary btn-sm" disabled={busy} title="Import a TXT file, one product per line: link | affiliate link | type | duration | language | format" onClick={() => fileRef.current?.click()}>TXT</button>
              <input ref={fileRef} type="file" accept=".txt,text/plain" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) addLinks(await f.text()) }} />
            </div>
          </section>
          <div className="aff-list">
            {rows.map(({ p, it, label }) => {
              const name = it.facts?.shortName || it.reading?.name || it.etalase?.name || p.manual?.name || nameOfLink(p.url)
              const status = statusOf(p, it, busy)
              const check = it.script && !it.approved && !it.video && !status.error && status.tone !== "is-run"
              const old = scriptStale(s, it)
              const on = open === p.key
              const toggle = () => setOpen(on ? null : p.key)
              return (
                <div key={p.key} className={`aff-row ${on ? "is-on" : ""}`}>
                  <button type="button" className="open-area" aria-expanded={on} onClick={toggle} title={`${label} ${name}`}>
                    <span className="aff-num">{label.slice(0, 2)}</span>
                    <span className="name-block"><strong>{name}{p.variant && label.length > 2 ? `, video ${p.variant}` : ""}</strong>{(status.error || old) && <span title={status.error}>{status.error || `Script written for ${old}, it is written again`}</span>}</span>
                  </button>
                  {check ? <button type="button" className={`${on ? "secondary is-active" : "primary"} btn-sm`} onClick={() => setOpen(p.key)}>Check script</button> : <span className={`pill ${status.tone}`}>{status.text}</span>}
                  {status.error && !busy && <button type="button" className="secondary btn-sm" disabled={!!run.other} onClick={() => retry(p)}><Icon name="sync" size={14} /> Retry</button>}
                  {it.video && <IconButton icon="folder" label="Open folder" onClick={() => void invoke("open_folder_path", { path: String(it.video).replace(/[\\/][^\\/]+$/, "") }).catch((e) => setReport(String(e)))} />}
                  <IconButton icon="trash" label={it.video ? "Remove from the list (the video file stays)" : "Remove from the list"} disabled={busy} onClick={() => { if (on) setOpen(null); change({ products: removeProduct(project.products, p.key) }) }} />
                  <IconButton icon="right" label={on ? "Close details" : "Open details"} active={on} onClick={toggle} />
                </div>
              )
            })}
          </div>
        </div>
        {openRow ? <ProductPanel key={openRow.p.key} project={project} row={openRow} s={s} busy={busy || !!run.other} change={change} onClose={() => setOpen(null)} onApprove={(key) => approve([key])} /> : settings}
      </div>

      <RunBar id={project.id} run={run} onOpenLog={onOpenLog} progress={total ? done / total : null}
        hint={!rows.length ? "Add a product to start" : needPerson ? "Choose a character sheet first" : waiting.length ? `${waiting.length} script${waiting.length === 1 ? "" : "s"} waiting for approval` : [`${done} of ${total} videos done`, credits.images + credits.videos ? `about ${credits.images} images and ${credits.videos} clips to go` : ""].filter(Boolean).join(", ")}>
        {waiting.length > 0 && <button type="button" className="secondary" onClick={() => approve(waiting.map((x) => x.p.key))}>Approve all</button>}
        {done > 0 && <button type="button" className="secondary" onClick={openFolder}><Icon name="folder" /> Open folder</button>}
        <button type="button" className="primary" disabled={!!run.other || !rows.length || needPerson} onClick={() => generate()}>Generate</button>
      </RunBar>

      {dialog === "find" && <FindDialog project={project} onClose={() => setDialog("")} onOpenLog={onOpenLog} onAdd={(urls) => { addLinks(urls.join("\n")); setDialog("") }} />}
      {dialog === "showcase" && <ShowcaseDialog projectId={project.id} onClose={() => setDialog("")} onAdd={addShowcase} />}
      {dialog === "own" && <OwnProductDialog project={project} onClose={() => setDialog("")} onAdd={(p) => { change({ products: [...project.products, p] }); setDialog("") }} />}
      {dialog === "type" && <TypeDialog value={input.angle} onClose={() => setDialog("")} onPick={(v) => setInput("angle", v)} />}
      {dialog === "character" && <CharacterDialog path={project.characterPath || ""} look={input.charLook} onClose={() => setDialog("")} onSave={(characterPath, charLook) => { change({ characterPath, input: { ...input, talent: "dna", charLook } }); setDialog("") }} />}
      {ask && <ConfirmDialog title="Use credits?" confirm={ask.only ? "Retry" : "Generate"} onClose={() => setAsk(null)} onConfirm={() => start(ask.only)}><p>{ask.what}</p></ConfirmDialog>}
    </>
  )
}
