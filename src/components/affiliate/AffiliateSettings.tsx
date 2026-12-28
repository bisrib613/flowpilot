import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { loadExcludedBulkProfiles } from "../../services/bulk-job"
import { getRuntime } from "../../affiliate/runtime"
import ExcludeProfilesDialog from "../ExcludeProfilesDialog"
import { Icon, IconButton, Seg, Select, Switch } from "../ui"
import { askJSON } from "../../affiliate/knowledge/brain.js"
import { runningProject } from "../../affiliate/store"
import * as VOICES from "../../affiliate/knowledge/voices.js"
import { serviceOf, type Account } from "../../types"
import {
  AMAZON_LANGUAGES, AUDIO_MODES, DISCLOSURE_MARKETS, FITS, FLOW_PER_HOUR,
  FLOW_PACES, FLOW_VIDEO_MODELS, GEM_MODES, GEN_ENGINES, HOOK_STYLES, KEY_KINDS, KEY_LABELS, MARKETS, NEXABOT_RES, NEXABOT_SPEECH, PROFILE_SERVICES,
  PROMPT_FORMATS, PROVIDER_KEY, SAFE_ZONES, SCREEN_TEXT_SCOPES, SHOP_READER_SERVICES, TALK_STYLES,
  TEXT_PROVIDERS, VIDEO_QUALITIES, VOICE_GENDERS, VO_SOURCES, WM_BACKGROUNDS, WM_POSITIONS,
  deleteKey, loadKeyStatus, loadSettings, saveKey, saveSettings,
  type AffiliateSettings, type KeyKind,
} from "../../affiliate/settings"

type Option = readonly [string | number, string]

const SECTIONS = [
  ["brain", "Brain", "bolt", "--yellow"], ["generator", "Generator", "video", "--pink"], ["voice", "Voice", "voice", "--teal"], ["render", "Render", "eye", "--lavender"],
  ["caption", "Caption & market", "tag", "--sky"], ["profiles", "Profiles", "user", "--pink"], ["threads", "Threads", "chat", "--teal"], ["folder", "Output folder", "folder", "--yellow"],
] as const
type SectionId = (typeof SECTIONS)[number][0]
const WEB_NAMES: string[] = ["claudeweb", "chatgptweb", "geminiweb", "aistudio"]
let lastSection: SectionId = "brain"

/** A PNG scaled down to what the watermark needs, so the settings file stays small. */
async function smallPng(file: File): Promise<string> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, 400 / Math.max(bmp.width, bmp.height))
  const c = document.createElement("canvas")
  c.width = Math.max(1, Math.round(bmp.width * k))
  c.height = Math.max(1, Math.round(bmp.height * k))
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL("image/png")
}

export default function AffiliateSettings({ accounts }: { accounts: Account[] }) {
  const [settings, setSettings] = useState<AffiliateSettings | null>(null)
  const [section, setSection] = useState<SectionId>(lastSection)
  const logoInput = useRef<HTMLInputElement>(null)
  const [keys, setKeys] = useState<Partial<Record<KeyKind, boolean>>>({})
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<KeyKind, string>>>({})
  const [excluded, setExcluded] = useState<string[]>([])
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [nexabotStatus, setNexabotStatus] = useState("")
  const [threadsStatus, setThreadsStatus] = useState("")
  const [excludeOpen, setExcludeOpen] = useState(false)
  const [defaultFolder, setDefaultFolder] = useState("")
  const excludeBtn = useRef<HTMLButtonElement>(null)
  const [testing, setTesting] = useState(false)
  const [brainNote, setBrainNote] = useState("")
  const saveTimer = useRef<number | null>(null)
  const latest = useRef<AffiliateSettings | null>(null)

  useEffect(() => {
    let active = true
    Promise.all([loadSettings(), loadKeyStatus().catch(() => ({})), loadExcludedBulkProfiles().catch(() => [])])
      .then(([loaded, keyStatus, excludedIds]) => {
        if (!active) return
        setSettings(loaded)
        latest.current = loaded
        setKeys(keyStatus)
        setExcluded(excludedIds)
      })
      .catch((e) => active && setError(`The settings could not be read: ${String(e)}`))
    return () => {
      active = false
      // leaving the tab: write what is still waiting
      if (saveTimer.current !== null && latest.current) {
        window.clearTimeout(saveTimer.current)
        void saveSettings(latest.current).catch(() => undefined)
      }
    }
  }, [])

  // one write for a burst of changes (typing a watermark text, moving a number)
  const update = <K extends keyof AffiliateSettings>(key: K, value: AffiliateSettings[K]) => {
    setSettings((current) => {
      if (!current) return current
      const next = { ...current, [key]: value }
      latest.current = next
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = null
        saveSettings(next).then(() => setError("")).catch((e) => setError(`The settings were not saved: ${String(e)}`))
      }, 700)
      return next
    })
  }

  const profilesBy = useMemo(() => {
    const map = new Map<string, Account[]>()
    for (const account of accounts) {
      const service = serviceOf(account)
      // Facebook web posting needs a browser profile, not a Graph API token profile
      if (service === "facebook" && account.facebookMode === "token") continue
      map.set(service, [...(map.get(service) || []), account])
    }
    return map
  }, [accounts])
  const flowProfiles = profilesBy.get("flow") || []
  const activeFlow = flowProfiles.filter((p) => !excluded.includes(p.id))
  useEffect(() => {
    invoke<string>("get_download_folder").then((f) => setDefaultFolder(f ? `${f.replace(/[\\/]+$/, "")}\\Affiliate` : "")).catch(() => undefined)
  }, [])

  /** One tiny question to the brain that is chosen now. */
  const testBrain = async () => {
    if (runningProject()) { setBrainNote("A project is running. Test the brain when it is done."); return }
    setTesting(true)
    setBrainNote("Asking the brain…")
    const rt = getRuntime()
    try {
      if (latest.current) await saveSettings(latest.current)
      await rt.refresh()
      const t0 = Date.now()
      const r: any = await askJSON({}, { system: "Answer with one JSON object only.", user: 'Return {"ok":true}', maxTokens: 60, log: (line: string) => setBrainNote(line) })
      setBrainNote(`${r.model || "The brain"} answered in ${Math.round((Date.now() - t0) / 1000)} sec.`)
    } catch (e) { setBrainNote(String((e as Error).message || e)) } finally { await rt.pool.closeAll(); setTesting(false) }
  }

  if (!settings) {
    return <p className="muted">{error || "Loading the settings…"}</p>
  }
  const s = settings

  const select = (key: keyof AffiliateSettings, label: string, options: readonly Option[], note?: string) => (
    <Select label={label} note={note} value={s[key] as string | number} options={options} onChange={(v) => update(key, v as never)} />
  )
  const seg = (key: keyof AffiliateSettings, label: string, options: readonly Option[]) => <Seg label={label} value={s[key] as string | number} options={options} onChange={(v) => update(key, v as never)} />
  const check = (key: keyof AffiliateSettings, label: string, note?: string) => <Switch label={label} note={note} checked={Boolean(s[key])} onChange={(on) => update(key, on as never)} />
  const number = (key: keyof AffiliateSettings, label: string, min: number, max: number) => (
    <label className="field">{label}<input type="number" min={min} max={max} value={Number(s[key])} onChange={(e) => update(key, Math.min(max, Math.max(min, Number(e.target.value) || min)) as never)} /></label>
  )
  const textField = (key: keyof AffiliateSettings, label: string, placeholder = "", note?: string) => (
    <label className="field">{label}<input type="text" value={String(s[key])} placeholder={placeholder} spellCheck={false} onChange={(e) => update(key, e.target.value as never)} />{note && <span className="hint">{note}</span>}</label>
  )
  const keyRow = (kind: KeyKind) => (
    <form key={kind} className="key-row" onSubmit={(e) => {
      e.preventDefault()
      saveKey(kind, keyDrafts[kind] || "")
        .then(() => { setKeys((k) => ({ ...k, [kind]: true })); setKeyDrafts((d) => ({ ...d, [kind]: "" })); setNotice(`${KEY_LABELS[kind]} key saved in Windows Credential Manager.`) })
        .catch((err) => setError(String(err)))
    }}>
      <span>{KEY_LABELS[kind]}</span>
      <span className="field"><input type="password" aria-label={`${KEY_LABELS[kind]} key`} autoComplete="off" spellCheck={false} placeholder={keys[kind] ? "Saved. Paste a new one to replace it" : "Paste key, several with a comma"} value={keyDrafts[kind] || ""} onChange={(e) => setKeyDrafts((d) => ({ ...d, [kind]: e.target.value }))} /></span>
      <button type="submit" className="secondary btn-sm" disabled={!(keyDrafts[kind] || "").trim()}>Save</button>
      {keys[kind] ? <IconButton icon="trash" label={`Remove the ${KEY_LABELS[kind]} key`} onClick={() => { deleteKey(kind).then(() => setKeys((k) => ({ ...k, [kind]: false }))).catch((e) => setError(String(e))) }} /> : <span />}
    </form>
  )
  const profileSelect = (service: string, label: string) => {
    const list = profilesBy.get(service) || []
    const chosen = s.profiles[service as keyof AffiliateSettings["profiles"]] || ""
    return <Select key={service} label={label} value={list.some((p) => p.id === chosen) ? chosen : ""} disabled={!list.length} options={[["", list.length ? `Auto: ${list[0].name} first` : "No profile yet"], ...list.map((p) => [p.id, p.name] as const)]} onChange={(v) => update("profiles", { ...s.profiles, [service]: v || undefined })} />
  }
  const shopOptions = SHOP_READER_SERVICES.flatMap((svc) => (profilesBy.get(svc) || []).map((p) => [`${svc}:${p.id}`, `${svc}: ${p.name}`] as const))
  const needsKey = PROVIDER_KEY[s.textProvider]
  const web = WEB_NAMES.includes(s.textProvider)

  const body: Record<SectionId, () => ReactNode> = {
    brain: () => (
      <>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="grow">{select("textProvider", "Brain", TEXT_PROVIDERS)}</div>
          <button type="button" className="secondary" disabled={testing} onClick={() => void testBrain()}>{testing ? "Testing…" : "Test"}</button>
        </div>
        <span className="hint" role="status">{brainNote || (needsKey && !keys[needsKey] ? `Needs a ${KEY_LABELS[needsKey]} key, see Backup API keys below.` : "Claude, ChatGPT, Gemini and AI Studio web only need a signed-in profile, no key.")}</span>
        {check("brainFallback", "Use another brain when this one fails")}
        {check("lineMemory", "Remember lines from older videos", "New scripts will not repeat them")}
        {check("readPhotos", "Read product photos", "For the script and the picture check")}
        <details className="fold" open={!web ? undefined : s.textProvider !== "claudeweb" && s.textProvider !== "aistudio"}>
          <summary><strong>ChatGPT and Gemini options</strong><span>Answer mode, temporary chat, switch profile on quota</span></summary>
          <div>
            {select("gemMode", "Gemini answer mode", GEM_MODES)}
            {check("gptTemp", "ChatGPT uses a temporary chat", "Not kept in the ChatGPT history")}
            {check("gemTemp", "Gemini uses a temporary chat")}
            {check("gemSwitch", "Gemini switches profile when the quota is used up")}
          </div>
        </details>
        <details className="fold" open={!!needsKey && !keys[needsKey]}>
          <summary><strong>Backup API keys</strong><span>{KEY_KINDS.filter((k) => k !== "nexabot" && k !== "threads" && keys[k]).length || "No"} key(s) saved in Windows Credential Manager</span></summary>
          <div>
            {KEY_KINDS.filter((k) => k !== "nexabot" && k !== "threads").map(keyRow)}
            <div className="two">
              {textField("geminiModel", "Gemini API model")}
              {textField("openaiModel", "OpenAI model")}
              {textField("deepseekModel", "DeepSeek model")}
              {textField("sumopodModel", "SumoPod model")}
              {textField("helbiModel", "Helbi model")}
              {textField("textModel", "Groq text model")}
              {textField("visionModel", "Groq vision model")}
            </div>
          </div>
        </details>
      </>
    ),
    generator: () => (
      <>
        {seg("genEngine", "Engine", GEN_ENGINES)}
        {s.genEngine === "flow" ? (
          <>
            <div className="two">
              {select("flowVideoModel", "Video model", FLOW_VIDEO_MODELS)}
              {select("flowVideoQuality", "Resolution", VIDEO_QUALITIES)}
              {select("flowPerHour", "Limit per hour", FLOW_PER_HOUR)}
              {select("flowPace", "Pause between generates", FLOW_PACES)}
              {select("promptFormat", "Prompt format", PROMPT_FORMATS)}
              {number("maxRetries", "Retries when the image check fails", 0, 5)}
              <Select label="Longest clip of your Flow account" value={s.flowAccountMax} options={[[15, "15 sec (Pro)"], [10, "10 sec"], [8, "8 sec"]]} note="Lowered by itself when Flow does not offer the length." onChange={(v) => update("flowAccountMax", v)} />
              <Select label="Start profile" value={activeFlow.slice(1).find((p) => p.id === s.profiles.flow)?.id || ""} disabled={!activeFlow.length} options={flowProfiles.length === 0 ? [["", "No Google Flow profiles"]] : activeFlow.length === 0 ? [["", "All Flow profiles excluded"]] : [["", `${activeFlow[0].name} (first)`], ...activeFlow.slice(1).map((p) => [p.id, p.name] as const)]} onChange={(v) => update("profiles", { ...s.profiles, flow: v || undefined })} />
            </div>
            <div className="row">
              <span className="name-block"><strong>Exclude profiles</strong><span>{activeFlow.length} active, {flowProfiles.length - activeFlow.length} excluded</span></span>
              <button ref={excludeBtn} type="button" className="secondary btn-sm" disabled={flowProfiles.length === 0} onClick={() => setExcludeOpen(true)}>Exclude</button>
            </div>
          </>
        ) : (
          <>
            <div className="two">
              {select("nexabotRes", "Resolution", NEXABOT_RES)}
              {select("nexabotSpeech", "Speech in the clip", NEXABOT_SPEECH)}
              {select("promptFormat", "Prompt format", PROMPT_FORMATS)}
              {number("maxRetries", "Retries when the image check fails", 0, 5)}
            </div>
            {check("nexabotDirect", "Straight from the product photo", "Off = a storyboard is made first. Per scene is always straight from the photo")}
            {keyRow("nexabot")}
            <div className="row wrap">
              <button type="button" className="secondary btn-sm" disabled={!keys.nexabot} onClick={() => {
                setNexabotStatus("Checking…")
                invoke<any>("affiliate_nexabot_status")
                  .then((c) => setNexabotStatus(`Balance ${Number(c?.credit || 0).toLocaleString("en-US")} API credits. A picture costs ${c?.image_credit_cost ?? 0.5}, a clip ${c?.video_credit_cost ?? 0.3}.`))
                  .catch((e) => setNexabotStatus(String(e)))
              }}>Check API status</button>
              <span className="hint">{nexabotStatus || "Balance not checked yet"}</span>
            </div>
          </>
        )}
        {check("budgetOn", "Credit limit per batch", "Counts generates; the run stops when it is reached")}
        {s.budgetOn && number("budget", "Generates per batch", 1, 100000)}
        {check("confirmGenerate", "Ask before using credits")}
      </>
    ),
    voice: () => (
      <>
        {seg("voSource", "Voice source", VO_SOURCES)}
        <div className="two">
          {s.voSource === "aistudio" && select("audioMode", "Sound mix", AUDIO_MODES)}
          {s.voSource === "aistudio" && select("fit", "When the clip is shorter than the VO", FITS)}
          {select("voiceGender", "Voice gender", VOICE_GENDERS)}
          {s.voSource === "aistudio" && (
            <label className="field">AI Studio speaker
              <select value={s.voice} onChange={(e) => update("voice", e.target.value)}>
                <option value="">Active voice in AI Studio</option>
                {(VOICES.VOICE_GROUPS as [string, [string, string][]][]).map(([group, list]) => (
                  <optgroup key={group} label={group}>{list.map(([v, d]) => <option key={v} value={v}>{v} ({d})</option>)}</optgroup>
                ))}
                {s.voice && !(VOICES.VOICES as string[]).includes(s.voice) && <option value={s.voice}>{s.voice}</option>}
              </select>
            </label>
          )}
        </div>
        {s.voSource === "aistudio" ? (
          <>
            <Seg label="Speaking style" value={s.voicePreset} options={[["", "None"], ...(VOICES.VOICE_PRESETS as [string, string][]).map(([v]) => [v, v] as const)]} onChange={(v) => update("voicePreset", v)} />
            <label className="field">Tone and pace<textarea rows={2} value={s.voiceStyle} placeholder="Empty = relaxed, like a voice note to a friend" onChange={(e) => update("voiceStyle", e.target.value)} /></label>
            {check("expressions", "Expression tags", "Only spoken, never shown in subtitles")}
            {s.expressions && textField("expressionTags", "Allowed tags", (VOICES.EXPRESSION_TAGS as string[]).join(", "))}
            {textField("voice", "Another voice", "Type a name, such as Kore")}
          </>
        ) : <p className="hint">Flow speaks the lines inside the clip. Nothing else to set.</p>}
      </>
    ),
    render: () => (
      <>
        {check("screenText", "On-screen text")}
        {s.screenText && <div className="three">{select("screenTextScope", "Show on", SCREEN_TEXT_SCOPES)}{select("hookStyle", "Hook style", HOOK_STYLES)}{select("talkStyle", "Talking style", TALK_STYLES)}</div>}
        <div className="two">
          {check("subtitles", "Subtitles from VO")}
          {check("endCard", "2-second end card")}
          {check("realPhotoReveal", "Reveal the real photo")}
          {check("square", "Also export 1:1")}
        </div>
        {select("safeZone", "Safe area", SAFE_ZONES, "Text stays clear of the app's own buttons.")}
        {check("wmOn", "Watermark")}
        {s.wmOn && (
          <>
            <div className="three">
              {textField("wmText", "Text", "@youraccount")}
              <div className="field">Logo
                <div className="row">
                  {s.wmLogo && <img src={s.wmLogo} alt="Watermark logo" width={36} height={36} className="thumb is-small" />}
                  <button type="button" className="secondary btn-sm" onClick={() => (s.wmLogo ? update("wmLogo", "") : logoInput.current?.click())}>{s.wmLogo ? "Remove" : "Choose PNG"}</button>
                </div>
                <input ref={logoInput} type="file" accept="image/png" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void smallPng(f).then((d) => (d.length < 400000 ? update("wmLogo", d) : setError("This logo is too detailed. Use a simpler PNG."))).catch(() => setError("This PNG could not be read.")) }} />
              </div>
              {select("wmPos", "Position", WM_POSITIONS)}
            </div>
            <div className="three">{number("wmSize", "Size", 8, 60)}{number("wmOpacity", "Opacity (%)", 10, 100)}{select("wmBg", "Background", WM_BACKGROUNDS)}</div>
          </>
        )}
      </>
    ),
    caption: () => (
      <>
        {select("market", "Market", MARKETS, DISCLOSURE_MARKETS.has(s.market) ? "This market requires the #ad label in captions." : undefined)}
        <div className="two">{select("amazonLanguage", "Amazon product language", AMAZON_LANGUAGES)}{textField("amazonTag", "Amazon Associates tag", "yourname-20")}</div>
        {check("disclosure", "#ad label in captions")}
        {check("captionAffiliate", "Affiliate link in captions")}
        {check("affAuto", "Create Shopee affiliate links automatically")}
        {check("extraHashtags", "Extra general hashtags")}
        {check("emoji", "Emoji in captions", "One at most")}
      </>
    ),
    profiles: () => (
      <>
        <span className="hint">On a limit or a sign-in request, the next profile of the same service takes over. The Flow profile is set in Generator.</span>
        <div className="two">
          {PROFILE_SERVICES.map(([service, label]) => profileSelect(service, label))}
          <Select label="Other stores" value={shopOptions.find(([id]) => id === s.profiles.shop)?.[0] || ""} options={[["", "Same as Shopee"], ...shopOptions]} onChange={(v) => update("profiles", { ...s.profiles, shop: v || undefined })} />
        </div>
      </>
    ),
    threads: () => (
      <>
        <span className="hint">Token from your own Meta app with threads_basic and threads_content_publish. Images are hosted, hidden, on your first connected Facebook Page. Threads then shows up in image projects.</span>
        {keyRow("threads")}
        <div className="row wrap">
          <button type="button" className="secondary btn-sm" disabled={!keys.threads} onClick={() => {
            setThreadsStatus("Checking…")
            invoke<{ username: string }>("affiliate_threads_me").then((r) => setThreadsStatus(`Connected as @${r.username}`)).catch((e) => setThreadsStatus(String(e)))
          }}>Check Threads account</button>
          <span className="hint">{threadsStatus}</span>
        </div>
      </>
    ),
    folder: () => (
      <>
        <div className="field">Output folder<span className="sel row" title={s.folder || defaultFolder}><span className="grow list-cut">{s.folder || `${defaultFolder || "Flowpilot download folder"} (default)`}</span></span></div>
        <div className="row wrap">
          <button type="button" className="secondary" onClick={() => {
            invoke<string | null>("affiliate_choose_folder", { current: s.folder || defaultFolder || null })
              .then((picked) => { if (picked) update("folder", picked) })
              .catch((e) => setError(String(e)))
          }}>Change folder</button>
          {s.folder && <button type="button" className="secondary" onClick={() => update("folder", "")}>Use default</button>}
          <button type="button" className="secondary" onClick={() => void invoke("open_folder_path", { path: s.folder || defaultFolder }).catch((e) => setError(String(e)))}><Icon name="folder" /> Open folder</button>
        </div>
        <span className="hint">One folder per project, with one folder per product inside: the video, its caption, and everything it was made from.</span>
      </>
    ),
  }

  return (
    <div className="settings-layout" style={{ paddingBottom: 20 }}>
      <div className="settings-tabs" role="tablist" aria-label="Affiliate settings" aria-orientation="vertical">
        {SECTIONS.map(([id, label, icon, tint]) => (
          <button key={id} type="button" role="tab" aria-selected={section === id} className={section === id ? "active" : ""} onClick={() => { lastSection = id; setSection(id); setNotice(""); setError("") }}>
            <span className="nav-mark" style={{ background: `var(${tint})` }}><Icon name={icon} size={14} /></span>{label}
          </button>
        ))}
      </div>
      <section className="settings-card" role="tabpanel" aria-label={SECTIONS.find(([id]) => id === section)![1]}>
        <h2>{SECTIONS.find(([id]) => id === section)![1]}</h2>
        {error && <p className="error-line" role="alert">{error}</p>}
        {notice && <p className="hint" role="status">{notice}</p>}
        {body[section]()}
      </section>
      {excludeOpen && (
        <ExcludeProfilesDialog
          profiles={flowProfiles}
          excluded={excluded}
          returnFocus={excludeBtn as React.RefObject<HTMLElement>}
          onClose={() => setExcludeOpen(false)}
          onSaved={(ids) => { setExcluded(ids); setExcludeOpen(false); void getRuntime().refresh() }}
        />
      )}
    </div>
  )
}
