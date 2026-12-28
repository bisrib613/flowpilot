// Posting: which posts go out, where, and when. The same page for videos and for picture posts.
import { useEffect, useMemo, useState } from "react"
import { postingOf, publishVideos, videoItems } from "../../affiliate/engine/pipeline"
import { videoRows } from "../../affiliate/engine/run"
import { openDests, ruleOf, scheduleProblem, type SendItem } from "../../affiliate/engine/send"
import { platformOf, type PlatformOpts, type PostingChoice, type Project } from "../../affiliate/projects"
import { loadDests, MODE_LABEL, modesFor, STATE_LABEL, stateText, WEB, type Dest, type Mode } from "../../affiliate/publish"
import { clockSlots, clockText } from "../../affiliate/schedule"
import { startRun, useRun, type RunCtx } from "../../affiliate/store"
import { SERVICES } from "../../services/service-registry"
import { Icon, IconButton, Seg, Select, Switch } from "../ui"
import RunBar from "./RunBar"

type Target = "page" | "threads" | "tiktok" | "youtube" | "pinterest" | "facebook"
const LOGO: Record<Target, string> = { page: SERVICES.facebook.logo, threads: SERVICES.threads.logo, tiktok: SERVICES.tiktok.logo, youtube: "/youtube-logo.svg", pinterest: SERVICES.pinterest.logo, facebook: SERVICES.facebook.logo }

function Num({ label, value, min, max, disabled, onChange }: { label: string; value: number | null; min: number; max: number; disabled: boolean; onChange: (n: number | null) => void }) {
  return (
    <label className="field">{label}
      <input type="number" min={min} max={max} value={value ?? ""} disabled={disabled} placeholder="no limit"
        onChange={(e) => onChange(e.target.value === "" ? null : Math.min(max, Math.max(0, Math.round(Number(e.target.value)) || 0)))}
        onBlur={() => { if (value !== null && value < min) onChange(value > 0 ? min : null) }} />
    </label>
  )
}

/** Where one post stands over the chosen destinations. */
function stateOf(item: SendItem, dests: Dest[], choice: PostingChoice): { text: string; tone: string; note: string; failed: boolean; ready: boolean } {
  const sent = Object.entries(item.sent || {}).filter(([, x]) => x) as [string, NonNullable<SendItem["sent"][string]>][]
  const failed = sent.filter(([, x]) => x.state === "gagal")
  const open = openDests(item, dests, choice)
  const note = sent.map(([k, x]) => `${dests.find((d) => d.key === k)?.label || WEB.find((w) => w.key === k)?.label || "Facebook Page"}: ${stateText(x)}`).join("\n")
  if (failed.length) return { text: "Failed", tone: "is-fail", note: failed[0][1].error || "", failed: true, ready: open.length > 0 }
  const ok = sent.map(([, x]) => x)
  if (!ok.length) return { text: "Ready", tone: "", note: "Not sent yet", failed: false, ready: open.length > 0 || !dests.length }
  const wait = ok.filter((x) => x.state === "terjadwal" || x.state === "antre")
  const last = (wait[0] || ok[ok.length - 1])
  return { text: open.length ? `${ok.length} of ${ok.length + open.length} sent` : wait.length ? "Scheduled" : STATE_LABEL[last.state], tone: open.length ? "is-run" : wait.length ? "is-wait" : "is-done", note: note.split("\n")[0], failed: false, ready: open.length > 0 }
}

/** The page itself. `items`: every finished post; `send` posts the given ones. */
export function PostingPage({ project, change, pictures, title, items, names, send, onOpenLog }: {
  project: Project
  change: (patch: Partial<Project>) => void
  pictures: boolean
  title: string
  items: SendItem[]
  names: Record<string, string>
  send: (ctx: RunCtx, keys: string[], dests: Dest[], choice: PostingChoice) => Promise<void>
  onOpenLog: () => void
}) {
  const run = useRun(project.id)
  const busy = run.busy || !!run.other
  const [dests, setDests] = useState<Dest[]>([])
  const [loaded, setLoaded] = useState(false)
  const [option, setOption] = useState<Target | "">("")
  const [off, setOff] = useState<string[]>([])
  useEffect(() => { let on = true; loadDests(pictures).then((d) => on && setDests(d)).catch(() => undefined).finally(() => on && setLoaded(true)); return () => { on = false } }, [pictures])

  const choice = postingOf(project)
  const set = (patch: Partial<PostingChoice>) => change({ posting: { ...choice, ...patch } })
  const chosen = dests.filter((d) => choice.dests.includes(d.key))
  const pages = dests.filter((d) => d.kind === "page")
  const chosenPages = chosen.filter((d) => d.kind === "page")
  const modes = modesFor(chosen)
  useEffect(() => { if (chosen.length && !modes.includes(choice.mode)) set({ mode: modes[0] }) }, [chosen.map((d) => d.key).join(",")]) // eslint-disable-line react-hooks/exhaustive-deps
  const opt = <K extends keyof PlatformOpts>(key: K) => platformOf(choice, key)
  const setOpt = <K extends keyof PlatformOpts>(key: K, patch: Partial<PlatformOpts[K]>) => set({ platform: { ...(choice.platform || {}), [key]: { ...opt(key), ...patch } } })
  const sw = <K extends keyof PlatformOpts>(key: K, field: keyof PlatformOpts[K] & string, label: string, note?: string) => (
    <Switch label={label} note={note} checked={!!opt(key)[field]} disabled={busy} onChange={(on) => setOpt(key, { [field]: on } as Partial<PlatformOpts[K]>)} />
  )
  const toggle = (keys: string[], on: boolean) => set({ dests: [...choice.dests.filter((k) => !keys.includes(k)), ...(on ? keys : [])] })

  const states = useMemo(() => new Map(items.map((x) => [x.key, stateOf(x, chosen, choice)])), [items, chosen, choice])
  const picked = items.filter((x) => states.get(x.key)!.ready && !states.get(x.key)!.failed && !off.includes(x.key)).map((x) => x.key)
  const timed = choice.mode === "schedule"
  const wrong = chosen.length ? scheduleProblem(choice, chosen) : ""
  const slots = (d: Dest) => { const list = clockSlots(ruleOf(d, choice)).map(clockText); return list.length ? `Posts at ${list.slice(0, 6).join(", ")}${list.length > 6 ? ` and ${list.length - 6} more a day` : ""}.` : "" }
  const what = pictures ? "post" : "video"
  const count = `${picked.length} ${what}${picked.length === 1 ? "" : "s"}`
  const go = (keys: string[]) => void startRun(project.id, async (ctx) => { await send(ctx, keys, chosen, choice); ctx.log("posting finished") })

  const row = (t: Target, label: string, note: string, on: boolean, flip: (on: boolean) => void, options = true, disabled = false) => (
    <div key={t} className="aff-row">
      <img className="dest-logo" src={LOGO[t]} width={24} height={24} alt="" />
      <span className="name-block"><strong>{label}</strong><span>{note}</span></span>
      {options && on && <IconButton icon="gear" label={`${label} options`} active={option === t} onClick={() => setOption(option === t ? "" : t)} />}
      <button type="button" role="switch" className="switch" aria-label={label} aria-checked={on} disabled={busy || disabled} onClick={() => { flip(!on); if (on && option === t) setOption(""); if (!on && options) setOption(t) }} />
    </div>
  )
  const has = (key: string) => choice.dests.includes(key)
  const threads = dests.find((d) => d.kind === "threads")
  const pace = (key: "tiktok" | "youtube" | "pinterest", label: string) => timed && (
    <>
      <div className="two">
        {choice.pattern === "gap" && <Num label={`${label} gap (minutes)`} min={10} max={1440} value={opt(key).gap} disabled={busy} onChange={(gap) => setOpt(key, { gap } as never)} />}
        <Num label={`${label} max per day`} min={1} max={48} value={opt(key).perDay} disabled={busy} onChange={(perDay) => setOpt(key, { perDay } as never)} />
      </div>
      <span className="hint">{chosen.filter((d) => d.key === key).map(slots)}</span>
    </>
  )

  const optionCard = () => {
    const tt = opt("tiktok"), fb = opt("facebook")
    if (option === "page") return (
      <>
        {pages.map((d) => <label key={d.key} className="row" style={{ minHeight: 32 }}><input type="checkbox" className="tick" checked={has(d.key)} disabled={busy} onChange={(e) => toggle([d.key], e.target.checked)} /> {d.label}</label>)}
        <span className="hint">Pages on Exclude Pages in the Facebook menu are not listed here.</span>
      </>
    )
    if (option === "threads") return <p className="hint">Threads has no schedule of its own: Flowpilot sends these posts at their time, so Flowpilot has to be running.</p>
    if (option === "tiktok") return (
      <>
        {sw("tiktok", "aiLabel", "AI-generated content label", "Required for AI videos")}
        {sw("tiktok", "disclose", "Disclose + Your brand", "Says the post promotes a product")}
        {sw("tiktok", "product", "Add product link (yellow basket)", "From your Showcase, matched by name. No match = that video is not posted")}
        {tt.product && <Select label="Product link title" value={tt.linkTitle} options={[["tiktok", "As TikTok fills it in"], ["short", "Short product name"]] as const} disabled={busy} onChange={(linkTitle) => setOpt("tiktok", { linkTitle })} />}
        {sw("tiktok", "sound", "Add a TikTok sound", "The video's own sound stays")}
        {tt.sound && sw("tiktok", "soundOwn", "Search for the sound myself", "Off = a popular sound, another one per video")}
        {tt.sound && tt.soundOwn && <label className="field">Sound name<input value={tt.soundQuery} disabled={busy} placeholder="dj tiktokan fyp" onChange={(e) => setOpt("tiktok", { soundQuery: e.target.value })} /></label>}
        <Select label="Privacy" value={tt.privacy} options={[["everyone", "Everyone"], ["friends", "Friends"], ["self", "Only me"]]} note={timed && tt.privacy === "self" ? "TikTok cannot schedule a private video: it is scheduled for everyone." : undefined} disabled={busy} onChange={(privacy) => setOpt("tiktok", { privacy })} />
        {pace("tiktok", "TikTok")}
      </>
    )
    if (option === "youtube") return <>{sw("youtube", "altered", "Altered or synthetic content label")}{pace("youtube", "YouTube")}</>
    if (option === "pinterest") return (
      <>
        <label className="field">Board<input value={opt("pinterest").board} disabled={busy} placeholder="Empty = default board" onChange={(e) => setOpt("pinterest", { board: e.target.value })} /></label>
        {sw("pinterest", "withLink", "Affiliate link on the Pin")}
        {pace("pinterest", "Pinterest")}
      </>
    )
    return (
      <>
        <label className="field">Personal profile username (optional)<input value={fb.fbUser} disabled={busy} placeholder="your.name" onChange={(e) => setOpt("facebook", { fbUser: e.target.value })} /></label>
        {sw("facebook", "product", "Add product")}
        {sw("facebook", "music", "Add music")}
        {fb.music && sw("facebook", "musicOwn", "Search for the song myself", "Off = a song Facebook suggests")}
        {fb.music && fb.musicOwn && <label className="field">Song name<input value={fb.musicQuery} disabled={busy} onChange={(e) => setOpt("facebook", { musicQuery: e.target.value })} /></label>}
        {fb.music && sw("facebook", "musicQuiet", "Lower the music", "Keeps the video's own voice clear")}
        <span className="hint">FB web cannot schedule: post now or save as draft only.</span>
      </>
    )
  }
  const OPTION_TITLE: Record<Target, string> = { page: "Facebook Pages", threads: "Threads", tiktok: "TikTok options", youtube: "YouTube options", pinterest: "Pinterest options", facebook: "FB web options" }

  return (
    <>
      <div className="aff-cols">
        <div className="aff-left">
          <div className="aff-list">
            <div className="row"><h2 className="grow list-title">{title}</h2><span className="hint">{items.length ? `${picked.length} selected` : ""}</span></div>
            {!items.length && <p className="hint">{pictures ? "No post yet. Make them in Create first." : "No finished video yet. Make them in Create first."}</p>}
            {items.map((x) => {
              const st = states.get(x.key)!
              return (
                <div key={x.key} className="aff-row">
                  <input type="checkbox" className="tick" aria-label={`Post ${names[x.key]}`} checked={picked.includes(x.key)} disabled={busy || !st.ready || st.failed} onChange={(e) => setOff((o) => (e.target.checked ? o.filter((k) => k !== x.key) : [...o, x.key]))} />
                  <span className="name-block"><strong title={names[x.key]}>{names[x.key]}</strong><span title={st.note}>{st.note}</span></span>
                  <span className={`pill ${st.tone}`}>{st.text}</span>
                  {st.failed && <button type="button" className="secondary btn-sm" disabled={busy || !chosen.length || !!wrong} onClick={() => go([x.key])}><Icon name="sync" size={14} /> Retry</button>}
                </div>
              )
            })}
          </div>
          <div className="aff-list">
            <h2 className="list-title">Post to</h2>
            {row("page", "Facebook Page", pages.length ? `${chosenPages.length} of ${pages.length} Pages` : loaded ? "No Page yet: add a Facebook account with a token" : "Loading…", chosenPages.length > 0, (on) => toggle(pages.map((d) => d.key), on), true, !pages.length)}
            {pictures && threads && row("threads", "Threads", "Sent by Flowpilot at its time", has("threads"), (on) => toggle(["threads"], on))}
            {row("tiktok", "TikTok", pictures ? "The slide video" : "AI label, everyone", has("tiktok"), (on) => toggle(["tiktok"], on))}
            {row("youtube", "YouTube", pictures ? "The slide video" : "Altered content label", has("youtube"), (on) => toggle(["youtube"], on))}
            {row("pinterest", "Pinterest", pictures ? "The slide video" : opt("pinterest").board || "Default board", has("pinterest"), (on) => toggle(["pinterest"], on))}
            {row("facebook", "FB web", "Through the browser, no schedule", has("facebook"), (on) => toggle(["facebook"], on))}
          </div>
        </div>
        {option ? (
          <section className="motion-card" aria-label={OPTION_TITLE[option]}>
            <div className="row"><span className="name-block"><strong style={{ fontSize: 17 }}>{OPTION_TITLE[option]}</strong><span>Only for this project</span></span><IconButton icon="close" label="Close options" onClick={() => setOption("")} /></div>
            {optionCard()}
          </section>
        ) : (
          <section className="motion-card" aria-label="Time">
            <h2>Time</h2>
            <Seg label="When" value={choice.mode} options={(["now", "schedule", "draft"] as Mode[]).filter((m) => !chosen.length || modes.includes(m)).map((m) => [m, MODE_LABEL[m]] as const)} disabled={busy} onChange={(mode) => set({ mode })} />
            {timed && (
              <>
                <label className="field">Start date<input type="date" value={choice.day} disabled={busy} onChange={(e) => set({ day: e.target.value })} /></label>
                <Seg label="Pattern" value={choice.pattern} options={[["gap", "Fixed gap"], ["times", "Set hours"]] as const} disabled={busy} onChange={(pattern) => set({ pattern })} />
                {choice.pattern === "times"
                  ? <label className="field">Hours, every day<input value={choice.times} disabled={busy} placeholder="08:00, 12:00, 19:00" onChange={(e) => set({ times: e.target.value })} /></label>
                  : (
                    <>
                      <div className="two">
                        <label className="field">From<input type="time" value={choice.from} disabled={busy} onChange={(e) => set({ from: e.target.value })} /></label>
                        <label className="field">Until<input type="time" value={choice.until} disabled={busy} onChange={(e) => set({ until: e.target.value })} /></label>
                      </div>
                      <div className="two">
                        <Num label="Gap (minutes)" min={10} max={1440} value={choice.gap} disabled={busy} onChange={(gap) => set({ gap })} />
                        <Num label="Max per day" min={1} max={48} value={choice.perDay} disabled={busy} onChange={(perDay) => set({ perDay })} />
                      </div>
                      <span className="hint">For all destinations. TikTok, YouTube and Pinterest have their own gap in their options.</span>
                    </>
                  )}
                {wrong ? <p className="error-line" role="alert">{wrong}</p> : chosen[0] && <span className="hint">{slots(chosenPages[0] || chosen[0])} The rest goes on the next day.</span>}
              </>
            )}
            {chosenPages.length > 1 && <Select label="Split across Pages" value={choice.split} options={[["share", `Evenly: each ${what} to one Page`], ["all", `Every ${what} to all ${chosenPages.length} Pages`]] as const} disabled={busy} onChange={(split) => set({ split })} />}
            {!pictures && <Switch label="Post as soon as a video is done" checked={choice.auto} disabled={busy} onChange={(auto) => set({ auto })} />}
          </section>
        )}
      </div>
      <RunBar id={project.id} run={run} progress={null} onOpenLog={onOpenLog} hint={!items.length ? "" : !chosen.length ? "Turn on at least one destination" : has("facebook") && !timed ? `${count} selected. FB web is on, so scheduling is not available` : `${count} selected, ${chosen.length} destination${chosen.length === 1 ? "" : "s"}`}>
        <button type="button" className="primary" disabled={busy || !chosen.length || !picked.length || !!wrong} onClick={() => go(picked)}><Icon name="send" /> {timed ? "Schedule" : choice.mode === "draft" ? "Save as draft:" : "Post"} {picked.length ? count : ""}</button>
      </RunBar>
    </>
  )
}

export function VideoPosting({ project, change, onOpenLog }: { project: Project; change: (patch: Partial<Project>) => void; onOpenLog: () => void }) {
  const items = useMemo(() => videoItems(project), [project])
  const names = useMemo(() => Object.fromEntries(videoRows(project.products).map(({ p, it, label }) => [p.key, `${it.facts?.shortName || it.etalase?.name || p.url}${label.length > 2 ? `, video ${p.variant || 1}` : ""}`])), [project.products])
  return <PostingPage project={project} change={change} pictures={false} title="Videos" items={items} names={names} send={publishVideos} onOpenLog={onOpenLog} />
}
