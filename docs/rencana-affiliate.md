# Rencana: menu Affiliate di Flowpilot

Status: **plan v3 di-acc, semua fase dikerjakan.** Progres:

| Fase | Status |
|---|---|
| 1 Fondasi, TikTok, Pengaturan | ✅ |
| 2 Pengetahuan + tes paritas | ✅ 273 kasus identik dengan Affiauto |
| 3 Otak | ✅ Claude/ChatGPT/Gemini/AI Studio web (sesi profil, failover per profil), API key (Claude lewat SDK resmi, Gemini, OpenAI-compatible) |
| 4 Masukkan | ✅ link/TXT, baca halaman toko → fakta, Etalase TikTok, Pemburu Produk, character sheet |
| 5 Jadi | ✅ Google Flow atau Nexabot API (Nano Banana Pro + Omni Flash 1.2), konteks, naskah + cek + persetujuan, storyboard/klip Flow (failover kredit), cek visual, VO AI Studio, render native (teks layar, subtitle, end card, watermark, 1:1), caption.txt + fakta.txt |
| 6 Posting | ✅ banyak tujuan sekaligus: Facebook Page (token), Threads API (gambar, jadwal dikirim Flowpilot), TikTok Studio, YouTube Studio, Pinterest, Facebook web; Posting sekarang / Jadwalkan / Draf; Langsung posting setelah jadi |
| 7 Post Aff (gambar) | ✅ riset, link affiliate Shopee, caption, gambar Flow / carousel influencer + teks, video slide, Library, posting |
| 8 Sisa | ✅ Nexabot API, Etalase TikTok, Threads API. Tidak diadopsi: Nexabot mode website (tanpa API key) dan hapus watermark Nexabot |

Belum ada alur yang diuji di aplikasi hasil build; posting ke halaman web memakai selector Affiauto yang belum divalidasi ulang di halaman sungguhan.

**Flowpilot adalah origin.** Affiauto (extension Chrome, v10) hanya menjadi **sumber pengetahuan**: prompt, aturan, alur, dan selector yang sudah teruji. Tidak ada file, folder, panel, shim `chrome.*`, maupun content script extension yang masuk ke Flowpilot.

Riwayat:
- Plan v1/v2 dan commit lokal `e708c74` sempat memasukkan extension apa adanya (folder `public/affiauto`, shim Chrome). Itu salah arah: sudah dibatalkan, tidak pernah di-push.
- Hasil uji halaman (Fase 0) tetap dipakai: Lampiran A.

---

## 0. Prinsip

1. **Adopt, bukan salin.** Yang diambil dari Affiauto: teks prompt, aturan anti-slop dan klaim, kategori sensitif, PRODUCT LOCK, aturan fisika, negative prompt, penggantian aksi berisiko, jenis konten, struktur naskah, CTA per pasar, format caption, zona aman, aturan jadwal per platform, dan selector halaman yang sudah teruji. Semuanya ditulis ulang sebagai **modul Flowpilot** (TypeScript di `src/affiliate/`, Rust untuk kerja di browser, file, dan ffmpeg).
2. **Hasil tetap sama.** Prompt, cek, dan caption yang dihasilkan Flowpilot dibandingkan dengan **contoh keluaran Affiauto** (data uji, bukan kode). Kalau berbeda, port-nya yang salah.
3. **Kerja di browser memakai mesin Flowpilot** yang sudah ada: profil, lease, `Browser`, `chat_session`, `flow.js` + `batch_runtime`, `publishing/`, `facebook_pages.rs`, dan ffmpeg native. Tidak ada port atau tab tiruan.
4. **UX dirancang untuk Flowpilot**, dengan style Flowpilot yang sekarang. Style brutal jadi plan terpisah.
5. **Disk**: data proyek ditulis hanya saat ada perubahan langkah. Log di memori.

---

## 1. Keputusan

| # | Keputusan |
|---|---|
| K1 | Alur utama **Masukkan → Jadi → Posting** |
| K2 | Menu sidebar **Affiliate** tepat **di bawah Flow Generation**, sebagai halaman di jendela utama. Batch adalah **job Flowpilot** (`JobKind::Affiliate`), jadi tetap jalan saat pindah menu atau halaman ditutup |
| K3 | Dua tab: **Proyek** (utama) dan **Pengaturan** (hanya config) |
| K4 | Link dan aset (character sheet / talent, avatar influencer) **di tempat yang sama**, di langkah Masukkan |
| K5 | Foto produk **dibaca dari halaman produk**, tidak diunggah manual |
| K6 | **Video / Gambar (Post Aff)** berupa toggle dua tombol. **Jenis konten** berupa dropdown berkelompok, default *Otomatis* |
| K7 | Hasil **tidak langsung diposting**. Opsi "langsung posting setelah jadi" ada tapi **mati secara default** |
| K8 | **Exclude profil Flow sama dengan Flow Generation** (`get/save_bulk_excluded_profiles`, `bulkExcluded`) |
| K9 | Otak: **Claude paling atas**, lalu ChatGPT, Gemini, AI Studio (web). API key opsional (Claude API, Gemini API, Groq, OpenAI, DeepSeek, SumoPod, Helbi). Failover per profil lalu per provider. Gemini tanpa akses langsung lompat profil |
| K10 | TTS hanya **AI Studio web** |
| K11 | Format prompt Flow **JSON atau Teks** |
| K12 | Threads mengikuti Affiauto (Threads API token). Pasar: semua yang didukung Affiauto |
| K13 | Layanan **TikTok** baru di Flowpilot |
| K14 | **Tanpa MCP** untuk Affiliate. Satu-satunya perubahan di MCP: enum `service` + `tiktok` |
| K15 | Tidak ikut: lisensi, tema, tutorial, setup wizard, mode "tanpa link" |

---

## 2. Gambaran UI

Semua memakai komponen Flowpilot yang sudah ada (kartu, `primary`/`secondary`, `seg`, select, dialog). Tidak ada style baru.

### 2.1 Sidebar

```
 Workspace
   Flow · ChatGPT · Claude · … · TikTok (baru)
 Tools
   Motion Control
   Flow Generation
   Affiliate            ← baru
   Favorites
   Prompt Library
```

### 2.2 Proyek: daftar

```
┌ Affiliate ───────────────────────────────────────────────────────────┐
│  [ Proyek ]  [ Pengaturan ]                                          │
│  Proyek                                        [ + Proyek baru ]     │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ Piyama batch 20 Des   Video · 12 produk · 9 jadi · 3 terposting │ │
│  │                                          ● berjalan  [Buka] [⋯] │ │
│  ├──────────────────────────────────────────────────────────────┤   │
│  │ Post Aff skincare     Gambar · 5 produk × 3 post · 15 terjadwal │ │
│  └──────────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────────┘
```

Menu `⋯` berisi Ganti nama, Duplikat (isian Masukkan dipakai lagi), Buka folder hasil, dan Hapus.

### 2.3 Proyek: ① Masukkan

```
┌ ← Proyek / Piyama batch 20 Des ───────────────────────────────────────┐
│  ① Masukkan ──── ② Jadi ──── ③ Posting                               │
│  Buat   [ Video ][ Gambar (Post Aff) ]                               │
│                                                                      │
│  Link produk                                                         │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ tempel banyak link: koma, spasi atau baris baru              │   │
│  └──────────────────────────────────────────────────────────────┘   │
│  [Impor TXT]  [Dari Etalase TikTok]  [Pemburu Produk]                │
│  3 link terbaca · 1 dobel dibuang                                    │
│  ┌ 01 shopee.co.id · Piyama mini dress  [jenis ▾][durasi ▾] [×] ┐   │
│  │ 02 tokopedia.com · …                 ⓘ pernah dibuat 12 Des  │   │
│  └──────────────────────────────────────────────────────────────┘   │
│  Talent        [ Tangan saja ▾ ]  character sheet [🖼 Nadia ▾] [+ Unggah] │
│  Jenis konten  [ Otomatis (sesuai kategori produk) ▾ ]               │
│                ↳ deskripsi satu baris jenis yang dipilih             │
│  Durasi [20 dtk ▾]  Platform [TikTok Shop + Shopee ▾]  Format [Otomatis ▾] │
│  Video per produk [1 ▾]   Hook [A ▾]   Bahasa [Indonesia ▾]          │
│  Cara jalan   (•) Cek tiap langkah   ( ) Full auto                   │
│  Perkiraan: 12 gambar + 12 video Flow · batas kredit 60  [ Mulai ]   │
└──────────────────────────────────────────────────────────────────────┘
```

Saat **Gambar (Post Aff)** dipilih:

```
│  Sumber  [✓] Link sendiri  [ ] Rekomendasi Shopee (kategori ▾)       │
│          [ ] Kata kunci (…)   Jumlah produk [5]                      │
│  Post per link  [1][2][3][5][10] atau [ 30 ]  → 3 link × 30 = 90 post│
│  Mode influencer [✓]  avatar 🖼 [Ganti]  slide [3 ▾]                 │
│  Teks di gambar [✓]  font [Rubik ▾] gaya [box ▾] posisi [atas ▾]     │
│  Rasio [3:4 ▾]   Jadi video slide [ ]   Caption: [Otak ▾ / ChatGPT pola sendiri] │
```

Jenis konten (dropdown berkelompok, 21 jenis Affiauto + Otomatis):
- Orang bicara: UGC, review, podcast, interview, seminar
- Demo produk: demo, unboxing, detail, tangan, ASMR, showcase
- Fashion: try-on, flat lay, mirror, POV
- Format jualan: masalah, before-after, versus, listicle, haul, ads

Saklar tambahan (misalnya "Talking / VO" untuk mirror, try-on, flat lay) hanya muncul kalau jenisnya membutuhkan.

### 2.4 Proyek: ② Jadi

```
│  ① Masukkan ──── ② Jadi ──── ③ Posting           [Jeda] [Berhenti]  │
│  4/12 · Flow: nadibeaar31 (kredit 38) · Otak: Claude (enamt1734)      │
│  ┌ 01 Piyama mini dress ───────────────────────── ● Produksi 3/5 ┐  │
│  │ Fakta ✓  Naskah ✓  Gambar ▣▣▣□□  Video ▣▣□□□  VO □  Render □   │  │
│  │ [Lihat naskah]  [Ulang scene ▾]                                │  │
│  ├ 02 Korek kuping 6pcs ─────────────────────── ⚠ Butuh tindakan ┤  │
│  │ Cek visual "ragu" di scene 2: [Lihat] [Lanjut] [Buat ulang]    │  │
│  ├ 03 Pembasmi bau mobil ───────────────────────── ✓ Jadi ───────┤  │
│  │ ▶ video 20 dtk · caption TikTok/Shopee         [Buka folder]   │  │
│  └────────────────────────────────────────────────────────────────┘  │
```

- **Cek tiap langkah**: kartu berhenti setelah naskah dengan tombol *Setujui naskah*. Panel naskah menampilkan VO dan teks layar per scene, temuan anti-slop dan klaim, plus *Tulis ulang*.
- Kartu **Butuh tindakan** dipakai untuk captcha atau login di toko, klaim di luar fakta, dan visual "ragu".
- Konfirmasi kredit muncul sekali di awal batch.

### 2.5 Proyek: ③ Posting

```
│  Tujuan  [✓] Facebook Page ▾ [✓] TikTok [ ] YouTube [ ] Pinterest [ ] Threads [ ] FB web │
│  Cara    ( ) Posting sekarang  (•) Jadwalkan  ( ) Draf               │
│  Jadwal  mulai [20 Des 21:00]  jarak [60 mnt]  maks/hari [6]         │
│  ┌ ☑ 03 Pembasmi bau mobil  ▶  caption ✎   FB: —   TikTok: —     ┐  │
│  │ ☐ 01 Piyama mini dress   (belum jadi)                          │  │
│  └────────────────────────────────────────────────────────────────┘  │
│  [ Pilih yang belum dipost ]                [ Jadwalkan 1 post ]     │
│  Langsung posting setelah jadi [ ]                                   │
```

Status per tujuan: terjadwal, terkirim (link), atau gagal (alasan dan cara memperbaiki). Jadwal Threads butuh Flowpilot menyala saat waktunya, dan ini ditulis di UI.

### 2.6 Pengaturan

```
│ ▸ Otak          [ Claude web ▾ ] urutan cadangan ↕  · Tes           │
│                 Key cadangan (Claude API, Gemini API, Groq, OpenAI…)│
│ ▸ Generator     Mesin [Google Flow ▾ / Nexabot]  Model video ▾ · kualitas ▾ │
│                 Format prompt (•) JSON ( ) Teks   Batas kredit [60] │
│                 Profil Flow ☑/☐ exclude (sama dengan Flow Generation)│
│                 Cek visual [✓]  Ulang maks [2]  Jeda generate ▾     │
│ ▸ Suara (VO)    suara ▾ · gaya · ekspresi · campuran (VO+Veo 15%) ▾ │
│ ▸ Render        teks layar · subtitle · end card · foto asli di reveal · │
│                 zona aman · 1:1 · watermark (teks/logo, posisi, ukuran) │
│ ▸ Caption & pasar  pasar ▾ · CTA ▾ · #ad · hashtag · emoji · gaya jualan │
│ ▸ Profil Flowpilot  profil per layanan (Claude, ChatGPT, Gemini,    │
│                 AI Studio, Shopee, toko lain, TikTok, YouTube, …)   │
│ ▸ Penyimpanan   folder hasil · riwayat produk                       │
```

---

## 3. Arsitektur

```
 UI React            src/components/affiliate/*          halaman, tab, langkah
      │
 Engine (TS)         src/affiliate/engine/*              urutan langkah satu proyek, cek tiap langkah,
      │                                                  failover otak, anggaran kredit
 Pengetahuan (TS)    src/affiliate/knowledge/*           prompt, aturan, cek, caption
      │ invoke
 Rust                src-tauri/src/affiliate/*           job Affiliate, penyimpanan proyek
                     + automation/* yang sudah ada       otak, Flow, TTS, baca toko, render, posting
```

### 3.1 Pengetahuan (TypeScript, ditulis ulang dari Affiauto)

| Modul Flowpilot | Diadopsi dari Affiauto | Isi |
|---|---|---|
| `knowledge/links.ts` | `txt.js` | parser link (koma, baris, kolom TXT, `video=N`), kunci produk untuk buang dobel |
| `knowledge/facts.ts` | `facts.js`, `amazon.js`, `bahasa-my.js` | lembar fakta, nama pendek, angle yang tersedia, format otomatis |
| `knowledge/angles.ts` | `angles.js`, `stage.js`, `context.js` | 21 jenis konten, tampilan per jenis, konteks pembeli per kategori |
| `knowledge/script.ts` | `script.js`, `partlock.js` | prompt naskah, normalisasi naskah, jumlah scene, tulis ulang |
| `knowledge/checks.ts` | `checks.js`, `compliance.js` | anti-slop, klaim vs fakta, teks layar, ritme, kategori sensitif |
| `knowledge/flowPrompts.ts` | `flowprompts.js`, `visual.js` | prompt gambar, video, storyboard (PRODUCT LOCK, fisika, negative, aksi aman), JSON/Teks, perkiraan kredit |
| `knowledge/caption.ts` | `caption.js`, `sales.js` | caption per platform, CTA per pasar, hashtag, penanda affiliate |
| `knowledge/postAff.ts` | `postaff.js`, `influencer.js` | pilih produk, prompt gambar/carousel, peran slide, caption Post Aff |
| `knowledge/schedule.ts` | `fbpost.js`, `ttpost.js`, `ytpost.js`, `pinpost.js` (bagian jadwal) | slot jadwal, batas waktu per platform, judul dan deskripsi |
| `knowledge/voices.ts` | `voices.js`, `speech.js` | daftar suara, teks gaya VO |

Sekitar 5.000 baris JS Affiauto menjadi TypeScript dengan tipe Flowpilot. Logika dan teks tetap sama, dibuktikan dengan tes paritas (bagian 7).

### 3.2 Rust: mesin yang dipakai dan ditambah

| Kebutuhan | Sudah ada | Ditambah |
|---|---|---|
| Otak web | `chat_session` + `claude.js`/`chatgpt.js` (satu prompt per jendela) | **sesi tetap** (banyak prompt di satu jendela, chat baru per permintaan), **upload gambar**, JSON dari blok kode (Claude); script **Gemini** dan **AI Studio chat** dengan pola yang sama |
| Otak API | — | klien HTTP Rust untuk Claude API, Gemini API, Groq dan OpenAI-compatible (key di Credential Manager) |
| TTS | — | `automation/aistudio_tts.rs` + script: buka `/generate-speech`, isi teks, suara, Run, baca `audio.src` (data WAV) |
| Flow gambar dan video | `flow.js`, `flow_single.rs`, `batch_runtime.rs` (failover kredit, project baru setiap 40, exclude) | permintaan per scene dari engine (prompt + referensi foto produk / character sheet / gambar scene sebagai frame awal), model dan kualitas video |
| Baca halaman produk | — | `automation/product_reader.rs` + `product_read.js`: JSON-LD, data embed (Shopee, Lazada, TikTok Shop, Next.js), DOM Amazon, OpenGraph, teks halaman. Diadopsi dari `linkscan.js`/`hunter.js` |
| Shopee Affiliate, Etalase TikTok, Pemburu Produk | — | script per halaman (isi form Custom Link, baca etalase, baca hasil pencarian) |
| Render | `ffmpeg.rs`, `merge_clips_ffmpeg` | `affiliate/render.rs`: samakan ukuran/fps, campur VO, sesuaikan durasi (potong / tempo ±10% / tahan frame), overlay PNG teks dan subtitle, end card dari foto asli, watermark, ekspor 1080×1920 H.264+AAC `+faststart`. PNG teks digambar di frontend (canvas + font yang dibundel) |
| Posting | `facebook_pages.rs` (foto, teks, video, jadwal), `publishing/` (Pinterest, Threads webview) | FB **Reels**, Threads **API token**, **TikTok Studio**, **YouTube Studio**, Pinterest **video**, **FB web**. Script per halaman, dengan selector yang divalidasi dulu |
| Job | `orchestrator/jobs.rs` | `JobKind::Affiliate`: satu batch proyek di latar, progres lewat event, bisa jeda, berhenti, dan lanjut |
| Penyimpanan | `atomic_store` | `affiliate/projects.rs`: log proyek di folder hasilnya (`proyek.json`, lalu `recipe/fakta.json` dan `recipe/naskah.json` per produk); app data hanya menyimpan lokasi foldernya. Ditulis saat langkah berubah, dilewati kalau isinya sama |

### 3.3 Engine (TypeScript)

- Menjalankan satu proyek langkah demi langkah: baca link → fakta → naskah (cek, tulis ulang) → [berhenti kalau *Cek tiap langkah*] → gambar Flow → cek visual → video Flow → VO → render → caption → [posting kalau opsinya nyala].
- Urutan dan aturannya diadopsi dari `batch.js`, `prod.js` dan `postaff-run.js`, tanpa ketergantungan Chrome. Langkah berat dikirim ke Rust.
- Kondisi proyek disimpan per langkah, jadi bisa dilanjutkan setelah Flowpilot ditutup.

---

## 4. Profil dan failover

| Layanan | Pilih profil | Saat gagal |
|---|---|---|
| Flow | urutan profil Flow, **melewati exclude Flow Generation** | kredit habis → profil berikutnya. Semua habis → berhenti, proyek bisa dilanjut |
| Claude / ChatGPT / Gemini / AI Studio (otak, TTS) | Pengaturan → Profil Flowpilot | limit / login / tanpa akses → profil berikutnya dari layanan yang sama → provider berikutnya |
| Shopee, toko lain, TikTok, YouTube, Pinterest, FB web | Pengaturan → Profil Flowpilot (pilihan muncul kalau profil > 1) | berhenti dengan pesan. Captcha dan login tidak pernah diselesaikan otomatis |

Siklus sesi: satu jendela per layanan, dibuka saat pertama dibutuhkan dan dipakai ulang. Ditutup saat batch selesai, ganti profil, Stop, error fatal, atau layanan itu tidak dibutuhkan lagi. Satu profil hanya dipakai satu tugas (lease).

---

## 5. Layanan TikTok

- Dipakai untuk: posting ke TikTok Studio, membaca Etalase, dan membaca link TikTok Shop yang butuh login.
- URL awal `https://www.tiktok.com/tiktokstudio`. Host: `tiktok.com`, `*.tiktok.com`, `*.tiktokcdn.com`, `*.tiktokv.com`, `*.ibytedtos.com`.
- Kategori *social*. Mendukung "Continue with Google", jadi sesi Google dari profil Flow tetap ditawarkan.

---

## 6. Dampak ke source code

### 6.1 Baru

| Path | Isi |
|---|---|
| `src/components/affiliate/*.tsx` | `AffiliatePage`, `ProjectList`, `StepInput`, `StepProduce`, `StepPost`, `ScriptPanel`, `ActionCard`, `AffiliateSettings`, `ProfilePicker`, `ContentTypeSelect` |
| `src/affiliate/knowledge/*.ts` | modul pengetahuan (3.1) |
| `src/affiliate/engine/*.ts` | engine proyek video dan Post Aff, posting, perkiraan kredit |
| `src/affiliate/render/*.ts` | gambar PNG teks layar, subtitle, end card, watermark (canvas) |
| `src/styles/affiliate.css` | tata letak, memakai variabel style Flowpilot |
| `public/fonts/affiliate/*` | font render (OFL) + lisensinya |
| `public/tiktok-logo.svg` | logo |
| `src-tauri/src/affiliate/{mod,projects,render,commands}.rs` | perintah Tauri, penyimpanan proyek, render |
| `src-tauri/src/automation/{product_reader,aistudio_tts,gemini_runtime,aistudio_chat}.rs` + script `.js` | mesin baru |
| `src-tauri/src/automation/publishing/{tiktok,youtube,facebook_web}.js` (+ Rust) | posting web baru |
| `tests/affiliate-*.cjs` | paritas pengetahuan, engine, render |
| `tests/fixtures/affiliate/*` | contoh keluaran Affiauto (prompt, fakta, caption) sebagai data pembanding |

### 6.2 Diubah

| Path | Perubahan |
|---|---|
| `src/App.tsx`, `src/types.ts`, `src/components/Sidebar.tsx` | view `affiliate`, menu di bawah Flow Generation |
| `src/services/service-registry.ts`, `src-tauri/src/webview_manager/catalog.rs`, `src-tauri/src/account_store.rs` | layanan `tiktok` |
| `src-tauri/src/automation/chat_session.rs`, `scripts/claude.js`, `scripts/chatgpt.js` | sesi tetap, upload gambar, JSON dari blok kode |
| `src-tauri/src/automation/batch_runtime.rs` / `flow_single.rs` | permintaan per scene dari engine Affiliate (referensi, frame awal, model) |
| `src-tauri/src/facebook_pages.rs` | Reels |
| `src-tauri/src/automation/publishing.rs`, `publishing/webview.rs` | Pinterest video, Threads API, publisher baru |
| `src-tauri/src/orchestrator/jobs.rs` | `JobKind::Affiliate` |
| `src-tauri/src/lib.rs`, `build.rs`, `capabilities/default.json`, `permissions/autogenerated/*` | perintah baru |
| `src-tauri/src/mcp/browser_tools.rs`, `mcp/tools/schemas.rs`, `docs/mcp.md` | enum `service` + `tiktok` |
| `tests/service-registry.cjs`, `tests/command-permissions.cjs` | 15 layanan, izin baru |

Tidak ada file, ikon, atau nama Affiauto di source Flowpilot. Pengetahuannya ditulis ulang, dan contoh keluarannya hanya ada sebagai data uji.

---

## 7. Tes

- **Paritas pengetahuan**: untuk masukan yang sama (fakta, jenis, durasi, format, bahasa), prompt Flow, prompt naskah, temuan cek, dan caption Flowpilot harus sama dengan contoh keluaran Affiauto. Contoh diambil sekali dari Affiauto asli (`text-prompts.json`, `real-products/*`, plus kasus tambahan) dan disimpan sebagai fixture.
- **Engine**: Node dengan otak, Flow, TTS, dan toko palsu. Dicek urutan langkah, berhenti di *Cek tiap langkah*, failover kredit dan profil, anggaran kredit, lanjut setelah berhenti, dan posting tidak jalan sendiri.
- **Rust**: `cargo test` di CI untuk penyimpanan proyek, rencana render (argumen ffmpeg), jadwal, dan layanan TikTok.
- **Halaman web**: setiap script baru divalidasi di halaman sungguhan sebelum dipakai (seperti Fase 0), dengan izin per uji kalau memakai kuota.

---

## 8. Fase

Setiap fase di-acc dulu, lalu dikerjakan, di-push (setelah repo privat), dan dicek CI.

| Fase | Isi | Bisa dicoba |
|---|---|---|
| 1 | Layanan TikTok. Menu Affiliate + tab Proyek/Pengaturan (kerangka). Penyimpanan proyek. **Pengaturan lengkap** (exclude Flow bersama, Profil Flowpilot) | menu muncul, config tersimpan |
| 2 | Pengetahuan: semua modul 3.1 + tes paritas | tes paritas lolos |
| 3 | Otak: sesi tetap, upload gambar, Claude/ChatGPT/Gemini/AI Studio, failover, key API | tombol *Tes* per otak |
| 4 | ① Masukkan: link, TXT, pembaca halaman produk → fakta, Etalase TikTok, Pemburu Produk, character sheet | tempel link → fakta |
| 5 | ② Jadi: naskah, cek, gambar dan video Flow, cek visual, TTS, render native, job Affiliate | link → video jadi |
| 6 | ③ Posting: FB Reels, TikTok Studio, YouTube Studio, Pinterest video, FB web, Threads; jadwal | video → terposting / terjadwal |
| 7 | Gambar (Post Aff): sumber, link affiliate Shopee, gambar dan carousel influencer, video slide, Library | link → post gambar terjadwal |
| 8 | Nexabot, unduhan besar, sisa | — |

---

## 9. Risiko dan catatan

- **Pekerjaan besar**: ±5.000 baris pengetahuan ditulis ulang ke TS, ditambah engine, UI, dan beberapa mesin Rust baru (TTS, pembaca toko, render, publisher web). Dikerjakan bertahap per fase.
- **Paritas**: menulis ulang bisa menggeser hasil. Tes paritas wajib lolos sebelum fase berikutnya.
- **Halaman pihak ketiga** (TikTok Studio, YouTube Studio, Shopee Affiliate, Gemini, AI Studio) bisa berubah. Script dipisah per layanan dan divalidasi sebelum dipakai.
- **Repo privat**: auto-updater dan link `main-build` tidak bisa diakses user lain tanpa login, dan menit Actions untuk runner Windows terbatas. *(Dengan v3 tidak ada kode Affiauto di repo, hanya pengetahuan yang ditulis ulang dan data contoh. Perlu atau tidaknya repo privat tetap keputusanmu.)*
- **Ukuran installer** hanya bertambah font. ffmpeg memakai yang native.

---

## Lampiran A. Fase 0: uji halaman otak (2026-12-20)

Setiap layanan diuji dengan satu prompt + satu gambar PNG lewat profil Flowpilot.

| Layanan | Kotak prompt | Upload gambar | Kirim | Ambil jawaban | Chat baru | Catatan |
|---|---|---|---|---|---|---|
| Claude | `[data-testid="chat-input"]` | paste ke kotak prompt (diuji), cadangan `input[data-testid="file-upload"]` | `button[aria-label="Send message"]` | `[data-testid="assistant-message"]`, JSON dari blok kode `pre code` | `/new` | Teks tampil mengubah `"` jadi `“ ”`, jadi JSON dibaca dari blok kode. Uji penuh lolos (6 dtk) |
| ChatGPT | `div.ProseMirror[aria-label="Ask ChatGPT"]` | `input[type=file][accept="image/*"][multiple]` | `button[aria-label="Send"]` | `[data-markdown-text-style="assistant-message"]` | navigasi penuh ke `/` | Klik "New chat" meninggalkan isi lama |
| Gemini | `rich-textarea .ql-editor` | `input[type=file][accept="image/*,video/*"]` | `button[aria-label="Send message"]` | `model-response message-content` | `/app` | — |
| AI Studio chat | `textarea[aria-label="Enter a prompt"]` | `ms-add-media-button input[type=file]` | `ms-run-button button` | `ms-chat-turn ms-text-chunk` | `/prompts/new_chat` | Thinking "High" bisa lebih dari 60 detik. Banner cookie → "No thanks" |
| AI Studio TTS | `textarea[aria-label="Speech block text"]` (setelah "Create new dialog") | — | tombol "Run" | `<audio src="data:audio/wav;base64,…">` | `/generate-speech` | Audio tidak lagi berupa Blob |

Profil tersedia saat uji: Claude 14, ChatGPT 9, Gemini 2, AI Studio 2, Shopee 1.
