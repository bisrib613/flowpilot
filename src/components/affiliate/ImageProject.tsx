import { invoke } from "@tauri-apps/api/core"
import { useMemo, useState } from "react"
import { emptyPostAff, runPostAff, type PostAffState } from "../../affiliate/engine/postaff"
import { projectRoot } from "../../affiliate/engine/run"
import { sendAll, type SendItem } from "../../affiliate/engine/send"
import { affiautoSettings, downscaleUrl } from "../../affiliate/engine/video"
import { influencer as inf, postAff as pa } from "../../affiliate/knowledge"
import type { Project } from "../../affiliate/projects"
import { STATE_LABEL, type Dest } from "../../affiliate/publish"
import { getRuntime } from "../../affiliate/runtime"
import { removeItems, startRun, useRun, type RunCtx } from "../../affiliate/store"
import { Icon, IconButton, Seg, Select, Switch, Tabs, type Choice } from "../ui"
import { DeleteFilesDialog, Picture, ShowcaseDialog } from "./dialogs"
import { PostingPage } from "./Posting"
import type { ProjectProps } from "./ProjectView"
import RunBar from "./RunBar"

const stateOf = (project: Project): PostAffState => {
  const st = project.postAff || emptyPostAff()
  return { ...st, cfg: pa.normalise({ cfg: st.cfg }).cfg }
}
const FONTS = Object.entries(inf.TEXT_FONTS as Record<string, any[]>).map(([k, v]) => [k, String(v[0])] as const)
const CATEGORY: Record<string, string> = { all: "All categories", "fashion-w": "Women's fashion", "fashion-p": "Men's fashion", muslim: "Muslim wear", beauty: "Beauty and skincare", home: "Household", baby: "Mother and baby", gadget: "Gadgets", food: "Food and drinks", sport: "Sport and outdoor" }
const picturesOf = (p: any): string[] => (p.images && p.images.length ? p.images : [p.image]).filter(Boolean)

/** What a post sends: web pages take the slide video; a Facebook Page takes the pictures, or the video when chosen. */
const mediaOf = (p: any, d: Dest, video: boolean) => (d.kind === "web" || (d.kind === "page" && video && p.video) ? { video: p.video as string } : { images: picturesOf(p) })
const postItems = (st: PostAffState): SendItem[] => st.posts.map((p) => {
  const video = st.cfg.slideVideo && st.cfg.slideUpload !== "image"
  const withLink = getRuntime().settings().captionAffiliate !== false
  return {
    key: p.id, label: p.name, sent: p.sent || {},
    can: (d) => (d.kind === "web" ? !!p.video : picturesOf(p).length > 0),
    media: (d) => mediaOf(p, d, video),
    text: () => ({ caption: pa.postText(p, withLink), title: String(p.title || p.hook || "").slice(0, 100), link: withLink ? p.link || "" : "", postId: p.id, product: p.fullName || p.name, shortName: p.name }),
  }
})
const pill = (p: any): { text: string; tone: string } | null => {
  const s = Object.values(p.sent || {}) as { state: keyof typeof STATE_LABEL }[]
  if (!s.length) return p.findings?.length ? { text: "Check caption", tone: "is-run" } : null
  const pick = s.find((x) => x.state === "gagal") || s.find((x) => x.state === "terjadwal" || x.state === "antre") || s[0]
  return { text: STATE_LABEL[pick.state], tone: pick.state === "gagal" ? "is-fail" : pick.state === "terkirim" ? "is-done" : "is-wait" }
}

/** Picture posts: products from links, the Showcase, Shopee's suggestions or keywords, a caption and pictures for each. */
export default function ImageProject({ project, change, tab, onOpenLog }: ProjectProps) {
  const st = stateOf(project)
  const c = st.cfg
  const run = useRun(project.id)
  const busy = run.busy
  const [card, setCard] = useState<"main" | "influencer" | "caption">("main")
  const [openId, setOpenId] = useState<string | null>(null)
  const [shelf, setShelf] = useState(false)
  const [error, setError] = useState("")
  const [removing, setRemoving] = useState<any>(null)
  const items = useMemo(() => postItems(st), [project.postAff]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Record<string, unknown>) => change({ postAff: { ...st, cfg: pa.normalise({ cfg: { ...c, ...patch } }).cfg } })
  const setPost = (id: string, patch: Record<string, unknown>) => change({ postAff: { ...st, posts: st.posts.map((p) => (p.id === id ? { ...p, ...patch } : p)) } })
  const filesOf = (p: any): string[] => Array.from(new Set([p.image, ...(p.images || []), ...(p.raw || []), p.video].filter(Boolean)))
  const remove = (files: boolean) => {
    const p = removing
    setRemoving(null)
    if (openId === p.id) setOpenId(null)
    void removeItems(project.id, { postAff: { ...st, posts: st.posts.filter((x) => x.id !== p.id) } }, files ? { files: filesOf(p) } : undefined).catch((e) => setError(`Removed from the list, but its files could not all be deleted: ${String(e?.message || e)}`))
  }
  const sw = (k: string, label: string, note?: string) => <Switch label={label} note={note} checked={!!c[k]} disabled={busy} onChange={(on) => set({ [k]: on })} />
  const seg = <T extends string | number>(k: string, label: string, options: readonly Choice<T>[], note?: string) => <Seg label={label} note={note} value={c[k] as T} options={options} disabled={busy} onChange={(v) => set({ [k]: v })} />
  const select = (k: string, label: string, options: readonly Choice<string>[]) => <Select label={label} value={String(c[k])} options={options} disabled={busy} onChange={(v) => set({ [k]: v })} />

  const openPost = st.posts.find((p) => p.id === openId)
  const links = pa.parseLinks(c.links || "").length
  const sources: [string, string][] = [["useLinks", "Link"], ["useShowcase", "Showcase"], ["useRek", "Suggested"], ["useKw", "Keyword"]]
  const missing = !sources.some(([k]) => c[k]) ? "Choose a source" : c.influencer && !project.characterPath && !project.avatar ? "Choose a character sheet in Influencer"
    : c.useLinks && !links && !c.useRek && !c.useKw && !(c.useShowcase && c.shelf?.length) ? "Paste a Shopee link" : c.useShowcase && !c.shelf?.length && !c.useLinks && !c.useRek && !c.useKw ? "Pick products from your Showcase" : c.useKw && !String(c.keywords || "").trim() && !c.useLinks && !c.useRek ? "Enter a keyword" : ""

  const generate = () => {
    setError("")
    void startRun(project.id, async (ctx: RunCtx) => {
      const rt = getRuntime()
      await rt.refresh()
      const p = ctx.get()
      const live = stateOf(p)
      const root = await projectRoot(p)
      // the character sheet is the influencer; an avatar uploaded in an older project still works
      const avatar = live.cfg.influencer && p.characterPath ? await downscaleUrl(await invoke<string>("affiliate_read_image", { path: p.characterPath }), 1280, 0.88) : p.avatar
      const keep = async () => { ctx.set({ postAff: { ...live, products: [...live.products], posts: [...live.posts], history: [...live.history] } }); await ctx.save() }
      try {
        const r = await runPostAff({ pool: rt.pool, settings: affiautoSettings(rt.settings(), p.input), root, st: live, avatar, log: ctx.log, step: ctx.step, stopped: ctx.stopped, save: keep })
        ctx.log(`Done: ${r.products} products, ${r.posts} new posts`)
      } finally {
        await rt.pool.closeAll()
        await keep()
      }
    })
  }
  const send = (ctx: RunCtx, keys: string[], dests: Dest[], choice: Parameters<typeof sendAll>[1]["choice"]) => sendAll(ctx, {
    items: () => postItems(stateOf(ctx.get())).filter((x) => keys.includes(x.key)),
    keep: (key, dest, state) => { const now = stateOf(ctx.get()); ctx.set({ postAff: { ...now, posts: now.posts.map((x) => (x.id === key ? { ...x, sent: { ...(x.sent || {}), [dest.key]: state } } : x)) } }) },
    dests,
    choice,
  })

  if (tab === "posting") return <PostingPage project={project} change={change} pictures title="Posts" items={items} names={Object.fromEntries(st.posts.map((p) => [p.id, p.name]))} send={send} onOpenLog={onOpenLog} />

  const settings = (
    <section className="motion-card" aria-label="Image settings">
      <div className="row wrap"><h2 className="grow">Image</h2><Tabs label="Image settings" value={card} onChange={setCard} options={[["main", "Main"], ["influencer", "Influencer"], ["caption", "Caption"]]} /></div>
      {card === "main" && (
        <>
          {seg("nCaptions", "Posts per product", [[1, "1"], [2, "2"], [3, "3"], [5, "5"], [10, "10"]])}
          {select("aspect", "Image shape", [["3:4", "Portrait 3:4 (feed)"], ["1:1", "Square 1:1"], ["9:16", "Story 9:16"]])}
          {!c.influencer && sw("imgPerPost", "New image for each post", "Off = all posts of a product share one image")}
          <span className="hint">Pictures are made in Google Flow from the product photo and saved in the project folder.</span>
        </>
      )}
      {card === "influencer" && (
        <>
          {sw("influencer", "Influencer mode", "Carousel of your character with the product")}
          {c.influencer && (
            <>
              <div className="row">
                <span className="kind-dot" style={{ background: "var(--lavender)" }}><Icon name="user" /></span>
                <span className="name-block"><strong>Character sheet</strong><span>{project.characterPath ? project.characterPath.split(/[\\/]/).pop() : project.avatar ? "Used in every carousel" : "Not chosen yet"}</span></span>
                <button type="button" className="secondary btn-sm" disabled={busy} onClick={() => invoke<string | null>("affiliate_choose_image").then((path) => path && change({ characterPath: path })).catch((e) => setError(String(e)))}>{project.characterPath || project.avatar ? "Change" : "Choose"}</button>
              </div>
              {seg("slides", "Images per carousel", [[1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"]])}
              {sw("slideText", "Hook text on each image")}
              {c.slideText && <div className="three">{select("textFont", "Font", FONTS)}{select("textStyle", "Style", [["box", "White box"], ["boxdark", "Dark box"], ["shadow", "Shadow"], ["outline", "Outline"]])}{select("textPos", "Position", [["top", "Top"], ["middle", "Middle"], ["bottom", "Bottom"]])}</div>}
              {sw("slideVideo", "Turn into a slide video", "TikTok, YouTube, Pinterest and FB web need it")}
              {c.slideVideo && (
                <>
                  <Seg label="Seconds per image" value={String(c.slideHold)} options={[["auto", "Auto"], ["3", "3"], ["4", "4"], ["5", "5"], ["6", "6"]]} disabled={busy} onChange={(v) => set({ slideHold: v })} />
                  <Seg label="Upload to Facebook Page" value={c.slideUpload === "image" ? "image" : "video"} options={[["video", "Slide video"], ["image", "Images"]]} disabled={busy} onChange={(v) => set({ slideUpload: v })} />
                </>
              )}
            </>
          )}
        </>
      )}
      {card === "caption" && (
        <>
          {seg("language", "Caption language", [["", "Auto"], ["Indonesia", "Indonesian"], ["Malaysia", "Malay"], ["English", "English"]])}
          {c.influencer ? <span className="hint">In influencer mode the caption and the line on each picture are written together.</span> : sw("capGpt", "Write captions with ChatGPT web", "Uses your own prompt")}
          {c.capGpt && !c.influencer && <label className="field">ChatGPT prompt<textarea rows={6} value={c.capPrompt} disabled={busy} onChange={(e) => set({ capPrompt: e.target.value })} /><span className="hint">{"{N}"} is the number of captions.</span></label>}
        </>
      )}
    </section>
  )

  return (
    <>
      <div className="aff-cols">
        <div className="aff-left">
          <section className="motion-card" aria-label="Products">
            <div className="field">Source, one or more
              <div className="seg" role="group" aria-label="Source">
                {sources.map(([k, l]) => <button key={k} type="button" aria-pressed={!!c[k]} disabled={busy} onClick={() => set({ [k]: !c[k] })}>{l}</button>)}
              </div>
            </div>
            {c.useLinks && <label className="field"><textarea rows={2} aria-label="Shopee links" value={c.links} spellCheck={false} disabled={busy} placeholder="Paste Shopee links, as many as you like" onChange={(e) => set({ links: e.target.value })} />{links > 0 && <span className="hint">{links} link{links === 1 ? "" : "s"}</span>}</label>}
            {c.useShowcase && <div className="row"><span className="hint grow">{c.shelf?.length ? `${c.shelf.length} products from your TikTok Showcase` : "No Showcase product picked yet"}</span><button type="button" className="secondary btn-sm" disabled={busy} onClick={() => setShelf(true)}>Pick products</button></div>}
            {(c.useRek || c.useKw) && (
              <div className="two" style={{ gridTemplateColumns: "minmax(0, 1fr) 110px" }}>
                <div className="aff-list">
                  {c.useKw && <label className="field">Keyword<input value={c.keywords} disabled={busy} placeholder="pashmina, bergo" onChange={(e) => set({ keywords: e.target.value })} /></label>}
                  {c.useRek && select("category", "Category", (pa.CATEGORIES as any[]).map((x) => [x[0], CATEGORY[x[0]] || x[1]] as const))}
                </div>
                <label className="field">Products<input type="number" min={1} max={50} value={c.nProducts} disabled={busy} onChange={(e) => set({ nProducts: Number(e.target.value) })} /></label>
              </div>
            )}
          </section>
          <div className="aff-list">
            <div className="row"><h2 className="grow list-title">Posts</h2><span className="hint">{st.posts.length} post{st.posts.length === 1 ? "" : "s"}</span></div>
            {!st.posts.length && <p className="hint">No post yet. Click Generate.</p>}
            {st.posts.map((p) => {
              const s = pill(p), on = openId === p.id
              return (
                <div key={p.id} className={`aff-row ${on ? "is-on" : ""}`} style={{ minHeight: 56 }}>
                  <button type="button" className="open-area" aria-expanded={on} onClick={() => setOpenId(on ? null : p.id)}>
                    {picturesOf(p)[0] ? <Picture path={picturesOf(p)[0]} alt="" className="thumb is-post" width={34} height={42} /> : <span className="thumb is-post" aria-hidden="true" />}
                    <span className="name-block"><strong>{p.name}</strong><span>{p.caption}</span></span>
                  </button>
                  {s && <span className={`pill ${s.tone}`}>{s.text}</span>}
                  <IconButton icon="edit" label="Edit post" active={on} onClick={() => setOpenId(on ? null : p.id)} />
                  <IconButton icon="trash" label="Delete post" disabled={busy} onClick={() => setRemoving(p)} />
                </div>
              )
            })}
          </div>
        </div>
        {openPost ? (
          <section className="motion-card aff-panel" aria-label={openPost.name}>
            <div className="row"><h2 className="grow">{openPost.name}</h2><IconButton icon="close" label="Close post" onClick={() => setOpenId(null)} /></div>
            <div className="photo-strip">{picturesOf(openPost).map((path, i) => <Picture key={path} path={path} alt={`Picture ${i + 1}`} className="thumb" width={76} height={76} />)}</div>
            {!picturesOf(openPost).length && <p className="hint">This post has no picture yet: Flow did not make one. Delete it and click Generate again.</p>}
            <label className="field">Title<input value={openPost.title || ""} maxLength={100} disabled={busy} onChange={(e) => setPost(openPost.id, { title: e.target.value })} /></label>
            <label className="field">Caption<textarea rows={8} value={openPost.caption || ""} disabled={busy} onChange={(e) => setPost(openPost.id, { caption: e.target.value })} /><span className="hint">Saved automatically.</span></label>
            {openPost.findings?.length > 0 ? openPost.findings.map((f: any, i: number) => <p key={i} className="issue">Issue: {f.rule}{f.phrase ? `: "${f.phrase}"` : ""}</p>) : <span className="hint">Caption check: no issues.</span>}
            <div><button type="button" className="secondary btn-sm" onClick={() => void navigator.clipboard.writeText(pa.postText(openPost, getRuntime().settings().captionAffiliate !== false))}><Icon name="copy" size={14} /> Copy caption</button></div>
          </section>
        ) : settings}
      </div>
      <RunBar id={project.id} run={run} error={error} onOpenLog={onOpenLog} progress={null} hint={missing || `${st.posts.length} post${st.posts.length === 1 ? "" : "s"} ready, up to 50 Flow images per run`}>
        {st.posts.length > 0 && <button type="button" className="secondary" onClick={() => void projectRoot(project).then((p) => invoke("open_folder_path", { path: `${p}\\postaff` })).catch((e) => setError(String(e)))}><Icon name="folder" /> Open folder</button>}
        <button type="button" className="primary" disabled={!!run.other || !!missing} onClick={generate}>Generate</button>
      </RunBar>
      {shelf && <ShowcaseDialog projectId={project.id} onClose={() => setShelf(false)} onAdd={(list) => { set({ shelf: list.map((x) => ({ id: x.id, name: x.name, price: x.price, img: x.img || x.thumb || "" })) }); setShelf(false) }} />}
      {removing && <DeleteFilesDialog title={`Delete "${removing.name}"?`} what="pictures" hasFiles={filesOf(removing).length > 0} confirm="Delete post" note={removing.sent?.threads?.state === "antre" ? "Its scheduled Threads post will not be sent." : undefined} onClose={() => setRemoving(null)} onConfirm={remove} />}
    </>
  )
}
