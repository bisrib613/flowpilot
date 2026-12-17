# Dokumentasi Flowpilot v1.7.2

Flowpilot adalah workspace desktop Windows untuk menjalankan banyak akun AI & sosial media secara terisolasi, memproduksi video massal lewat Google Flow, dan menghubungkan semua profil tersebut ke AI melalui **MCP (Model Context Protocol)**.

---

## Daftar Isi

### Memulai
- [Quick Start](quick-start.md): Syarat sistem, instalasi, setup Download Folder & FFmpeg, dan langkah pertama
- [Layanan & Tools](layanan-dan-tools.md): Matriks lengkap 11 service (mana yang chatbot, gambar, video, voice, musik, dan sosmed)

### Panduan Fitur Utama
- [Akun & Auto Login](akun-dan-login.md): Multi-profil WebView2, sharing folder Flow (Gemini & AI Studio), Bulk Add Account CSV/TXT, & Check Re-login All
- [Bulk Video & Short Drama](bulk-video.md): Produksi Single Video & Multi-Episode dari JSON, revisi klip presisi, Exclude Profile, Stop after Ep, & Unfinished Jobs
- [Motion Control](motion-control.md): Generate video gerak berbasis gambar karakter + video referensi + resume otomatis

### Integrasi AI (MCP)
- [MCP Server & Flowpilot Studio](mcp.md): Setup di Antigravity / Claude Code / Gemini CLI, daftar 26 tools, sandbox folder otomatis, dan contoh perintah ke AI

### Lainnya
- [FAQ & Solusi Cepat](faq.md): Penanganan CAPTCHA/2FA, kredit habis, FFmpeg, dan lokasi file hasil
- [Struktur Project & Build](struktur-project.md): Peta folder kode sumber, lokasi data di disk, cara tambah service/command, & build `.exe`

---

## Ringkasan Fitur Flowpilot

| Fitur | Keterangan |
| :--- | :--- |
| **11 Service Terintegrasi** | Google Flow, Dola, Migoo, Leonardo AI, ChatGPT, Claude, Gemini, Google AI Studio, Suno, Pinterest, Threads |
| **Profil Terisolasi** | Setiap akun memakai folder WebView2 sendiri (cookie, login, dan cache tidak saling bentrok) |
| **Sharing Sesi Flow** | Gemini & AI Studio langsung memakai folder profil Flow; ChatGPT, Claude, Dola, Leonardo, Migoo mendukung *Bulk Add Profile* |
| **Bulk Add Account (Flow)** | Import daftar akun dari `.csv` atau `.txt` (paste/pilih file), nama profil otomatis sesuai email, auto-pause 2FA/CAPTCHA |
| **Bulk Video & Short Drama** | Satu JSON untuk Single Video (`videos[]`) atau Multi-Episode (`episodes[]`), merge FFmpeg per episode, revisi klip tanpa ulang semua |
| **Credit Failover Otomatis** | Saat kredit satu akun Flow habis, otomatis pindah ke akun Flow berikutnya (kecuali akun yang di-exclude) |
| **MCP Gateway + Studio** | Endpoint lokal `http://127.0.0.1:48190/mcp` (26 tools, 3 template/app), opsional akses remote via Tailscale Funnel |
| **Download Terpadu** | Semua hasil unduhan web (termasuk `.wav` AI Studio, gambar, video, dokumen) masuk otomatis ke Download Folder |
