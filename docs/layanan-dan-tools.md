# Layanan & Tools

Halaman ini menjelaskan fungsi masing-masing dari **13 service** di Flowpilot supaya tidak bingung harus memakai service yang mana untuk kebutuhan tertentu.

---

## Matriks Kemampuan Semua Service

Satu service bisa punya lebih dari satu peran (misalnya Dola, Migoo, Gemini, dan ChatGPT bisa dipakai sebagai chatbot sekaligus generator media).

| Service | Chatbot / Riset / Script | Gambar | Video | Voice / Musik | Sosmed | Catatan Utama |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Google Flow** | - | Ya | Ya (Veo 3.1, Omni) | - | - | Mendukung Bulk Video, Short Drama, & Motion Control otomatis |
| **Dola** | Ya | Ya | Ya (Seedance 2.5) | - | - | Chatbot + generate gambar + video berbasis Seedance 2.5 |
| **Migoo** | Ya | Ya | Ya (Seedance 2.5) | - | - | Chatbot + generate gambar + video berbasis Seedance 2.5 |
| **ChatGPT** | Ya | Ya | - | - | - | Chatbot utama + MCP `chatgpt_prompt` langsung |
| **Claude** | Ya | - | - | - | - | Chatbot script/coding + MCP `claude_prompt` langsung |
| **Gemini** | Ya | Ya | - | Ya (TTS) | - | Chatbot + gambar + shortcut Gemini TTS, pakai folder Flow |
| **Google AI Studio** | Ya | - | - | Ya (TTS `.wav`) | - | Generate Speech/Voice `.wav` & playground, pakai folder Flow |
| **Leonardo AI** | - | Ya | Ya | - | - | Fokus generate gambar & aset visual |
| **Suno** | - | - | - | Ya (Musik / Lagu) | - | Generate lagu, vokal, & BGM |
| **Pinterest** | - | - | - | - | Ya | Profil sosmed / riset referensi visual |
| **Threads** | - | - | - | - | Ya | Profil sosmed |
| **Shopee** | - | - | - | - | Ya | Start URL `shopee.co.id`, bookmark cepat Shopee / Affiliate / Seller Centre, tanpa preload |
| **YouTube** | - | - | - | - | Ya | Langsung buka YouTube Studio (`studio.youtube.com`), pakai folder Flow |

---

## Rekomendasi Berdasarkan Kebutuhan

### 1. Generate Gambar & Aset Karakter (Prioritas Utama: Google Flow / Nano Banana)
- **Google Flow (Nano Banana)** (**Prioritas Utama**): Pilihan default untuk generate gambar maupun *Assets / Ingredients* di Flowpilot (baik satuan maupun otomatis di Bulk Video).
- **Gemini** & **ChatGPT**: Alternatif cepat jika sedang riset/chat di sana.
- **Leonardo AI, Dola, Migoo** (**Prioritas Rendah**): Hanya dipakai jika kamu memang secara eksplisit meminta memakai service tersebut.

### 2. Generate Video (Prioritas Utama: Google Flow)
- **Google Flow** (**Prioritas Utama**, `https://flow.google.com/`): Mendukung model image **Nano Banana** (`3`, `2.1`, `2 Lite`) dan model video **Veo 3.1 - Lite** serta **Omni 1.2 Flash**. Pilihan default untuk produksi video karena terhubung langsung ke **Flow Generation**, **Short Drama Multi-Episode**, dan **Motion Control**.
- **Dola** (`https://www.dola.com/`) & **Migoo** (`https://migoo.ai/home`) (**Prioritas Rendah**): Keduanya berbasis **Seedance 2.5** (sekaligus chatbot & gambar). Hanya dipakai saat kamu memang meminta memakai Dola, Migoo, atau Seedance 2.5.
- **Leonardo AI** (`https://app.leonardo.ai/`) (**Prioritas Rendah**): Hanya dipakai saat diminta secara eksplisit.

### 3. Generate Voice (Narasi) & Musik
- **Google AI Studio** (`https://aistudio.google.com/generate-speech`): Paling rapi untuk generate narasi/voiceover **Gemini TTS**. File `.wav` yang diunduh (baik klik manual maupun lewat MCP `browser_click`) otomatis masuk ke Download Folder Flowpilot.
- **Gemini** (`https://gemini.google.com/app`): Punya shortcut bawaan **Gemini TTS** di toolbar bookmark.
- **Suno** (`https://suno.com/`): Untuk membuat musik latar (BGM) atau lagu penuh.

### 4. Chatbot, Riset, & Pembuatan Script / JSON
- **ChatGPT** & **Claude**: Paling cepat dipakai bersama AI/MCP karena punya tool khusus (`chatgpt_prompt` dan `claude_prompt`) dengan *auto-failover* antar-profil jika kena *rate limit*.
- **Gemini**, **Google AI Studio**, **Dola**, & **Migoo**: Bisa dipakai langsung di tab workspace maupun via MCP `browser_open`.
- **Prompt Library** (menu samping): Simpan template prompt favorit dengan penanda warna agar mudah disalin ulang kapan saja.

---

## Ringkasan Sesi & Sharing Profil

| Kelompok Service | Cara Penyimpanan Profil |
| :--- | :--- |
| **Google Flow** | Profil utama (folder `flow-<id>`). Menjadi sumber sesi Google bagi service lain. |
| **Gemini**, **Google AI Studio**, & **YouTube** | **Langsung memakai folder Flow**. Tidak membuat folder baru; menghapus kartu Gemini/AI Studio/YouTube tidak pernah menghapus folder Flow. |
| **ChatGPT, Claude, Dola, Leonardo, Migoo** | Bisa buat profil terpisah **atau** meminjam sesi Google Flow (mendukung **Bulk Add Profile** otomatis). |
| **Suno, Pinterest, Threads, Shopee** | Profil manual; login dilakukan langsung di jendela WebView2 masing-masing. |
