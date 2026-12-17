# Flowpilot

Flowpilot adalah aplikasi desktop Windows untuk mengelola banyak akun AI dan sosial media dalam satu tempat, lengkap dengan profil WebView2 terisolasi, otomatisasi **Bulk Video** (Single Video & Short Drama Multi-Episode), **Motion Control**, **Bulk Add Account**, serta **MCP Server** agar AI (Antigravity, Claude Code, Gemini CLI) bisa mengoperasikan Flowpilot secara langsung.

---

## Dokumentasi Lengkap

Buka [docs/README.md](docs/README.md) untuk daftar isi lengkap, atau langsung lompat ke topik yang kamu cari:

- [Quick Start](docs/quick-start.md): Instalasi, setup awal, dan alur pakai pertama kali
- [Layanan & Tools](docs/layanan-dan-tools.md): Tabel lengkap 11 service (Chatbot, Gambar, Video, Voice/Musik, Sosmed)
- [Akun & Auto Login](docs/akun-dan-login.md): Profil terisolasi, sharing sesi Flow, Bulk Add Account (CSV/TXT), & Check Re-login
- [Bulk Video & Short Drama](docs/bulk-video.md): Generate video massal, multi-episode, revisi klip, Exclude Profile, & resume
- [Motion Control](docs/motion-control.md): Pindahkan gerakan video ke karakter referensi + auto failover kredit
- [MCP Server & Studio](docs/mcp.md): Hubungkan Flowpilot ke AI CLI/IDE, daftar 26 tools, & Flowpilot Studio
- [FAQ & Solusi Cepat](docs/faq.md): Jawaban masalah yang paling sering muncul
- [Struktur Project & Build](docs/struktur-project.md): Peta folder kode (`src/`, `src-tauri/`, `mcp-app/`, `tests/`) dan cara build `.exe`

---

## Perintah Cepat (Developer)

```bash
# Jalankan mode development
npm run dev

# Jalankan seluruh test frontend + build Studio App & Vite
npm run build

# Jalankan seluruh unit test Rust
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --skip live_

# Build installer Windows (.exe NSIS)
npx tauri build --bundles nsis
```
