import { invoke } from "@tauri-apps/api/core"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { loadExcludedBulkProfiles } from "../../services/bulk-job"
import { getRuntime } from "../../affiliate/runtime"
import ExcludeProfilesDialog from "../ExcludeProfilesDialog"
import * as VOICES from "../../affiliate/knowledge/voices.js"
import { serviceOf, type Account } from "../../types"
import {
  AMAZON_LANGUAGES, AUDIO_MODES, CLIP_SECONDS, CTA_STYLES, DEFAULT_SETTINGS, DISCLOSURE_MARKETS, FITS, FLOW_PER_HOUR,
  FLOW_PACES, FLOW_VIDEO_MODELS, GEM_MODES, GEN_ENGINES, HOOK_STYLES, KEY_KINDS, KEY_LABELS, MARKETS, NEXABOT_RES, NEXABOT_SPEECH, PROFILE_SERVICES,
  PROMPT_FORMATS, PROVIDER_KEY, SAFE_ZONES, SALES_TALKS, SCREEN_TEXT_SCOPES, SHOP_READER_SERVICES, TALK_STYLES,
  TEXT_PROVIDERS, VIDEO_QUALITIES, VOICE_GENDERS, VO_SOURCES, WM_BACKGROUNDS, WM_POSITIONS,
  deleteKey, loadKeyStatus, loadSettings, saveKey, saveSettings,
  type AffiliateSettings, type KeyKind,
} from "../../affiliate/settings"

type Option = readonly [string | number, string]

function Section({ title, hint, children, open = false }: { title: string; hint: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="motion-card affiliate-section" open={open}>
      <summary>
        <strong>{title}</strong>
        <span>{hint}</span>
      </summary>
      <div className="affiliate-section-body">{children}</div>
    </details>
  )
}

export default function AffiliateSettings({ accounts }: { accounts: Account[] }) {
  const [settings, setSettings] = useState<AffiliateSettings | null>(null)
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
      .catch((e) => active && setError(`Pengaturan tidak bisa dibaca: ${String(e)}`))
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
        saveSettings(next).then(() => setError("")).catch((e) => setError(`Pengaturan tidak tersimpan: ${String(e)}`))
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

  if (!settings) {
    return <p className="muted">{error || "Memuat pengaturan…"}</p>
  }
  const s = settings

  const select = (key: keyof AffiliateSettings, label: string, options: readonly Option[], hint?: string) => (
    <label className="motion-field">
      {label}
      <select
        value={String(s[key])}
        onChange={(e) => {
          const raw = e.target.value
          const pick = options.find(([v]) => String(v) === raw)
          update(key, (pick ? pick[0] : raw) as never)
        }}
      >
        {options.map(([v, l]) => (
          <option key={String(v)} value={String(v)}>{l}</option>
        ))}
      </select>
      {hint && <span>{hint}</span>}
    </label>
  )
  const check = (key: keyof AffiliateSettings, label: string, hint?: string) => (
    <label className="motion-checkbox affiliate-check">
      <input type="checkbox" checked={Boolean(s[key])} onChange={(e) => update(key, e.target.checked as never)} />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  )
  const number = (key: keyof AffiliateSettings, label: string, min: number, max: number, hint?: string) => (
    <label className="motion-field">
      {label}
      <input type="number" min={min} max={max} value={Number(s[key])} onChange={(e) => update(key, Math.min(max, Math.max(min, Number(e.target.value) || min)) as never)} />
      {hint && <span>{hint}</span>}
    </label>
  )
  const textField = (key: keyof AffiliateSettings, label: string, placeholder = "", hint?: string) => (
    <label className="motion-field">
      {label}
      <input type="text" value={String(s[key])} placeholder={placeholder} spellCheck={false} onChange={(e) => update(key, e.target.value as never)} />
      {hint && <span>{hint}</span>}
    </label>
  )

  const keyRow = (kind: KeyKind) => (
    <div className="affiliate-key-row" key={kind}>
      <label className="motion-field">
        {KEY_LABELS[kind]} {keys[kind] ? <em className="affiliate-badge">tersimpan</em> : <em className="affiliate-badge muted">belum diisi</em>}
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={keys[kind] ? "Isi lagi untuk mengganti" : "Tempel key (boleh beberapa, pisahkan koma)"}
          value={keyDrafts[kind] || ""}
          onChange={(e) => setKeyDrafts((d) => ({ ...d, [kind]: e.target.value }))}
        />
      </label>
      <div className="affiliate-inline-actions">
        <button
          type="button"
          className="secondary"
          disabled={!(keyDrafts[kind] || "").trim()}
          onClick={() => {
            saveKey(kind, keyDrafts[kind] || "")
              .then(() => {
                setKeys((k) => ({ ...k, [kind]: true }))
                setKeyDrafts((d) => ({ ...d, [kind]: "" }))
                setNotice(`${KEY_LABELS[kind]} disimpan di Windows Credential Manager.`)
              })
              .catch((e) => setError(String(e)))
          }}
        >
          Simpan
        </button>
        {keys[kind] && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              deleteKey(kind)
                .then(() => setKeys((k) => ({ ...k, [kind]: false })))
                .catch((e) => setError(String(e)))
            }}
          >
            Hapus
          </button>
        )}
      </div>
    </div>
  )

  const profileSelect = (service: string, label: string) => {
    const list = profilesBy.get(service) || []
    const chosen = s.profiles[service as keyof AffiliateSettings["profiles"]] || ""
    return (
      <label className="motion-field" key={service}>
        {label}
        {list.length === 0 ? (
          <span>Belum ada profil {label} di Flowpilot.</span>
        ) : (
          <select
            value={list.some((p) => p.id === chosen) ? chosen : ""}
            onChange={(e) => update("profiles", { ...s.profiles, [service]: e.target.value || undefined })}
          >
            <option value="">Otomatis: {list[0].name} dulu, lalu berikutnya</option>
            {list.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </label>
    )
  }

  const shopOptions = SHOP_READER_SERVICES.flatMap((svc) => (profilesBy.get(svc) || []).map((p) => [`${svc}:${p.id}`, `${svc} · ${p.name}`] as const))
  const needsKey = PROVIDER_KEY[s.textProvider]

  return (
    <div className="affiliate-settings">
      {error && <p className="dialog-error" role="alert">{error}</p>}
      {notice && <p className="muted" role="status">{notice}</p>}

      <Section title="Otak" hint="Yang menulis naskah, caption, dan cek visual" open>
        <div className="motion-options">
          {select("textProvider", "Otak yang dipakai", TEXT_PROVIDERS, needsKey && !keys[needsKey] ? `Butuh key ${KEY_LABELS[needsKey]} di bawah.` : "Claude, ChatGPT, Gemini dan AI Studio web tidak butuh key, cukup login di profilnya.")}
          {select("gemMode", "Mode jawaban Gemini web", GEM_MODES)}
        </div>
        {check("brainFallback", "Jika gagal, pakai otak lain yang sudah siap", "Mati = selalu otak pilihan, berhenti kalau gagal.")}
        {check("lineMemory", "Ingat kalimat video lama", "Kalimat dari video sebelumnya tidak dipakai lagi di naskah baru.")}
        {check("readPhotos", "Baca foto produk", "Otak melihat foto produk saat menulis naskah dan memeriksa gambar.")}
        {check("gptTemp", "ChatGPT web memakai chat sementara", "Tidak masuk riwayat ChatGPT.")}
        {check("gemTemp", "Gemini web memakai chat sementara")}
        {check("gemSwitch", "Gemini web pindah profil saat tidak ada akses atau kuota habis")}
        <details className="affiliate-sub">
          <summary>API key cadangan (opsional)</summary>
          <p className="muted">Disimpan di Windows Credential Manager, tidak di file setelan.</p>
          {KEY_KINDS.filter((k) => k !== "nexabot" && k !== "threads").map(keyRow)}
          <div className="motion-options">
            {textField("geminiModel", "Model Gemini API")}
            {textField("openaiModel", "Model OpenAI")}
            {textField("deepseekModel", "Model DeepSeek")}
            {textField("sumopodModel", "Model SumoPod")}
            {textField("helbiModel", "Model Helbi")}
            {textField("textModel", "Model teks Groq")}
            {textField("visionModel", "Model baca foto Groq")}
          </div>
        </details>
      </Section>

      <Section title="Generator" hint="Gambar dan video: Google Flow atau Nexabot">
        <div className="motion-options">
          {select("genEngine", "Mesin", GEN_ENGINES)}
          {select("promptFormat", "Format prompt Flow", PROMPT_FORMATS, "JSON memisah produk, konteks, kamera, larangan dan negatif ke kunci masing-masing.")}
        </div>
        {s.genEngine === "flow" ? (
          <>
            <div className="motion-options">
              {select("flowVideoModel", "Model video di Flow", FLOW_VIDEO_MODELS)}
              {select("flowVideoQuality", "Resolusi video yang diambil", VIDEO_QUALITIES)}
              {select("flowAccountMax", "Durasi maks per generate di akun Flow", CLIP_SECONDS)}
              {select("flowMaxClip", "Panjang klip maks", CLIP_SECONDS)}
              {select("flowPerHour", "Batas generate per jam", FLOW_PER_HOUR)}
              {select("flowPace", "Jeda antar generate", FLOW_PACES, "Supaya Flow tidak memblokir karena aktivitas tidak biasa.")}
              {number("maxRetries", "Ulang otomatis bila cek visual gagal", 0, 5)}
            </div>
            <label className="motion-field">
              Start profile
              <select value={activeFlow.some((p) => p.id === s.profiles.flow) ? s.profiles.flow : ""} disabled={activeFlow.length === 0} onChange={(e) => update("profiles", { ...s.profiles, flow: e.target.value || undefined })}>
                {flowProfiles.length === 0 ? <option value="">No Google Flow profiles</option> : activeFlow.length === 0 ? <option value="">All Flow profiles excluded</option> : (
                  <>
                    <option value="">{activeFlow[0].name} (pertama)</option>
                    {activeFlow.slice(1).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </>
                )}
              </select>
              <span>Kredit habis: pindah ke profil Flow aktif berikutnya.</span>
            </label>
            <div className="motion-file">
              <div>
                <strong>Exclude profiles</strong>
                <span>{activeFlow.length} active, {flowProfiles.length - activeFlow.length} excluded · daftar yang sama dengan Flow Generation</span>
              </div>
              <button ref={excludeBtn} type="button" className="secondary" disabled={flowProfiles.length === 0} onClick={() => setExcludeOpen(true)}>Exclude</button>
            </div>
          </>
        ) : (
          <>
            <div className="motion-options">
              {select("nexabotRes", "Resolusi Nexabot", NEXABOT_RES)}
              {select("nexabotSpeech", "Ucapan di klip", NEXABOT_SPEECH)}
            </div>
            {check("nexabotDirect", "Langsung dari foto produk", "Tanpa storyboard: klip dibuat dari foto produk. Mati = storyboard / gambar scene dibuat Nano Banana Pro dulu. Format Per scene selalu langsung dari foto.")}
            {keyRow("nexabot")}
            <div className="affiliate-inline-actions">
              <button type="button" className="secondary" disabled={!keys.nexabot} onClick={() => {
                setNexabotStatus("Mengecek…")
                invoke<any>("affiliate_nexabot_status")
                  .then((c) => setNexabotStatus(`Saldo ${Number(c?.credit || 0).toLocaleString("id-ID")} kredit API (Rp${Math.round(Number(c?.credit || 0) * 1000).toLocaleString("id-ID")}) · gambar ${c?.image_credit_cost ?? 0.5} kredit · klip Omni ${c?.video_credit_cost ?? 0.3} kredit. Paket Unlimited website tidak berlaku untuk API.`))
                  .catch((e) => setNexabotStatus(String(e)))
              }}>Cek status API</button>
              {nexabotStatus && <span className="muted">{nexabotStatus}</span>}
            </div>
          </>
        )}
        {check("budgetOn", "Batas kredit per batch")}
        {s.budgetOn && number("budget", "Batas kredit", 1, 100000)}
        {check("visualCheck", "Cek gambar sebelum jadi video", "Bentuk, warna, label dan jumlah dibandingkan dengan foto produk.")}
        {check("confirmGenerate", "Tanya dulu sebelum memakai kredit")}
      </Section>

      <Section title="Suara (VO)" hint="AI Studio web">
        <div className="motion-options">
          {select("voSource", "Sumber suara", VO_SOURCES)}
          {select("audioMode", "Campuran suara", AUDIO_MODES)}
          {select("fit", "Klip lebih pendek dari VO", FITS)}
          {select("voiceGender", "Pengisi suara", VOICE_GENDERS)}
        </div>
        {s.voSource === "aistudio" && (
          <div className="motion-card affiliate-subcard">
            <strong>Suara AI Studio</strong>
            <label className="motion-field">
              Speaker (suara)
              <select value={s.voice} onChange={(e) => update("voice", e.target.value)}>
                <option value="">(suara aktif di AI Studio)</option>
                {(VOICES.VOICE_GROUPS as [string, [string, string][]][]).map(([group, list]) => (
                  <optgroup key={group} label={group}>
                    {list.map(([v, d]) => <option key={v} value={v}>{v} · {d}</option>)}
                  </optgroup>
                ))}
                {s.voice && !(VOICES.VOICES as string[]).includes(s.voice) && <optgroup label="Lainnya"><option value={s.voice}>{s.voice}</option></optgroup>}
              </select>
              <span>Nama suara dari Speaker settings di AI Studio (model {VOICES.AISTUDIO_TTS_MODEL}). Suara lain bisa diketik di bawah.</span>
            </label>
            <div className="motion-field">
              Style (preset)
              <div className="bulk-template-switch" role="radiogroup" aria-label="Style preset">
                {([["", "Tanpa"], ...(VOICES.VOICE_PRESETS as [string, string][])] as [string, string][]).map(([v, d]) => (
                  <button key={v || "none"} type="button" role="radio" aria-checked={s.voicePreset === v} title={v ? d : "hanya deskripsi di bawah"} className={`secondary ${s.voicePreset === v ? "is-active" : ""}`} onClick={() => update("voicePreset", v)}>{v || "Tanpa"}</button>
                ))}
              </div>
              {s.voicePreset && <span>{s.voicePreset}: {((VOICES.VOICE_PRESETS as [string, string][]).find((x) => x[0] === s.voicePreset) || [])[1]}</span>}
            </div>
            <label className="motion-field">
              Style (deskripsi nada, suasana, tempo)
              <textarea rows={2} value={s.voiceStyle} placeholder="Kosong = gaya pembeli produk: santai, seperti voice note ke teman" onChange={(e) => update("voiceStyle", e.target.value)} />
            </label>
            {check("expressions", "Expression: tag di kalimat yang cocok", "Tag hanya diucapkan, tidak muncul di subtitle dan teks layar.")}
            {s.expressions && textField("expressionTags", "Tag ekspresi yang boleh dipakai", (VOICES.EXPRESSION_TAGS as string[]).join(", "), "Dari tombol \"+ Expression\" di AI Studio, dipisah koma. Naskah menaruh paling banyak 2 tag.")}
            {textField("voice", "Suara lain (ketik nama dari Speaker settings)", "mis. Fola, Riko, Kore (ada 2.000+ suara)")}
            <p className="muted">Alurnya: video Flow dibuat tanpa suara, lalu VO semua scene dibuat sekali jalan di AI Studio dan dipotong per scene, lalu digabung saat render.</p>
          </div>
        )}
      </Section>

      <Section title="Render" hint="Teks layar, subtitle, end card, watermark">
        {check("screenText", "Teks layar")}
        {s.screenText && (
          <div className="motion-options">
            {select("screenTextScope", "Caption hook tampil di", SCREEN_TEXT_SCOPES)}
            {select("hookStyle", "Style caption hook", HOOK_STYLES)}
            {select("talkStyle", "Style caption talking", TALK_STYLES)}
          </div>
        )}
        {check("subtitles", "Subtitle dari VO")}
        {check("endCard", "End card 2 detik dari foto asli")}
        {check("realPhotoReveal", "Scene reveal memakai foto asli")}
        {check("square", "Ekspor juga versi 1:1")}
        {check("finalOnly", "Simpan video akhir saja", "Klip per scene tidak disimpan di folder hasil.")}
        {select("safeZone", "Zona aman", SAFE_ZONES, "Teks tidak ditaruh di area tombol dan caption aplikasi.")}
        {check("wmOn", "Watermark")}
        {s.wmOn && (
          <div className="motion-options">
            {textField("wmText", "Teks watermark", "@akunmu")}
            {select("wmPos", "Posisi", WM_POSITIONS)}
            {number("wmSize", "Ukuran", 8, 60)}
            {number("wmOpacity", "Opasitas (%)", 10, 100)}
            {select("wmBg", "Latar", WM_BACKGROUNDS)}
          </div>
        )}
      </Section>

      <Section title="Caption & pasar" hint="CTA, penanda affiliate, hashtag">
        <div className="motion-options">
          {select("market", "Pasar", MARKETS, DISCLOSURE_MARKETS.has(s.market) ? "Pasar ini mewajibkan penanda #ad di caption." : undefined)}
          {select("ctaStyle", "Penutup video", CTA_STYLES)}
          {select("salesTalk", "Gaya jualan di VO", SALES_TALKS)}
          {select("amazonLanguage", "Bahasa produk Amazon", AMAZON_LANGUAGES)}
          {textField("amazonTag", "Tag Amazon Associates", "namamu-20")}
        </div>
        {check("disclosure", "Penanda #ad / affiliate link di caption")}
        {check("captionAffiliate", "Link affiliate ikut di caption")}
        {check("affAuto", "Buat link affiliate Shopee otomatis")}
        {check("extraHashtags", "Hashtag umum tambahan")}
        {check("emoji", "Emoji di caption", "Maksimal satu.")}
      </Section>

      <Section title="Profil Flowpilot" hint="Profil yang dipakai tiap situs">
        <p className="muted">Kena limit atau minta login: pindah ke profil berikutnya dari layanan yang sama. Satu profil hanya dipakai satu tugas sekaligus.</p>
        <div className="motion-options">
          {PROFILE_SERVICES.map(([service, label]) => profileSelect(service, label))}
          <label className="motion-field">
            Toko lain (Tokopedia, Lazada, Amazon…)
            <select value={s.profiles.shop || ""} onChange={(e) => update("profiles", { ...s.profiles, shop: e.target.value || undefined })}>
              <option value="">Sama dengan Shopee</option>
              {shopOptions.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
        </div>
      </Section>

      <Section title="Threads" hint="Posting gambar Post Aff lewat Threads API">
        <p className="muted">Token Threads dari app Meta-mu sendiri (izin threads_basic dan threads_content_publish). Gambar dititipkan sebagai foto tersembunyi di Facebook Page pertama yang terhubung, karena Threads hanya menerima gambar dari alamat publik. Post terjadwal dikirim Flowpilot sendiri pada waktunya.</p>
        {keyRow("threads")}
        <div className="affiliate-inline-actions">
          <button type="button" className="secondary" disabled={!keys.threads} onClick={() => {
            setThreadsStatus("Mengecek…")
            invoke<{ username: string }>("affiliate_threads_me").then((r) => setThreadsStatus(`Terhubung sebagai @${r.username}`)).catch((e) => setThreadsStatus(String(e)))
          }}>Cek akun Threads</button>
          {threadsStatus && <span className="muted">{threadsStatus}</span>}
        </div>
      </Section>

      <Section title="Penyimpanan" hint="Folder hasil">
        <div className="motion-file">
          <div>
            <strong>Folder hasil</strong>
            <span title={s.folder || defaultFolder}>{s.folder || `${defaultFolder || "Download Folder Flowpilot"} (bawaan)`}</span>
          </div>
          <div className="affiliate-inline-actions">
            <button type="button" className="secondary" onClick={() => {
              invoke<string | null>("affiliate_choose_folder", { current: s.folder || defaultFolder || null })
                .then((picked) => { if (picked) update("folder", picked) })
                .catch((e) => setError(String(e)))
            }}>Ganti folder</button>
            {s.folder && <button type="button" className="secondary" onClick={() => update("folder", "")}>Pakai bawaan</button>}
            <button type="button" className="secondary" onClick={() => void invoke("open_folder_path", { path: s.folder || defaultFolder }).catch((e) => setError(String(e)))}>Buka folder</button>
          </div>
        </div>
        <p className="muted">Satu subfolder per proyek, di dalamnya satu folder per produk: video, gambar scene, caption.txt, fakta.txt.</p>
      </Section>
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
