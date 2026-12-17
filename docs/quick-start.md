# Quick Start

Panduan singkat dari instalasi sampai Flowpilot siap dipakai untuk produksi konten maupun dikendalikan lewat MCP.

---

## 1. Syarat Sistem

- **Windows 10 / 11 (64-bit)** dengan **Microsoft Edge WebView2 Runtime** (sudah terpasang bawaan di Windows 11).
- **FFmpeg** (dibutuhkan untuk menggabungkan klip di Bulk Video & Motion Control). Tidak perlu install manual: cukup klik **Install FFmpeg** di menu `Settings -> Dependencies`.

---

## 2. Instalasi

1. Jalankan file installer `Flowpilot_1.7.2_x64-setup.exe`.
2. Setelah selesai, buka **Flowpilot**. Aplikasi juga dapat berjalan di *system tray* (`--background`) agar MCP Server tetap aktif.

---

## 3. Setup Awal (5 Menit)

### A. Atur Download Folder
1. Buka menu **Settings -> Downloads**.
2. Pastikan folder unduhan sudah sesuai (default: `C:\Users\Admin\Downloads\Flowpilot`).
3. Folder ini otomatis dipakai oleh semua service di Flowpilot dan otomatis terbaca oleh MCP tanpa perlu setting sandbox manual.

### B. Pasang FFmpeg
1. Buka **Settings -> Dependencies** (atau cek badge status FFmpeg di halaman **Bulk Video** / **Motion Control**).
2. Jika statusnya *Missing*, klik **Install FFmpeg** dan tunggu sampai status berubah menjadi *Ready*.

### C. Tambah Akun Google Flow Pertama
Kamu punya 2 cara di tab **Google Flow**:
- **Satuan**: klik **`+ Add account`**, beri nama profil, klik **Open Flow**, lalu login ke akun Google-mu.
- **Banyak sekaligus**: klik **`Bulk Add Account`**, tempel daftar `email,password` atau pilih file `.csv`/`.txt`, lalu klik **Add & sign in**. Detail lengkap ada di [Akun & Auto Login](akun-dan-login.md).

### D. Aktifkan MCP Server (Opsional, untuk AI)
1. Buka **Settings -> MCP Gateway**.
2. Pastikan **Enable MCP Server** aktif (port default `48190`).
3. Di `localhost` (`127.0.0.1:48190/mcp`), koneksi langsung jalan tanpa perlu token. Lihat panduan lengkap di [MCP Server & Studio](mcp.md).

---

## Langkah Selanjutnya

- Bingung mau pakai service yang mana untuk gambar, video, voice, atau script? Baca [Layanan & Tools](layanan-dan-tools.md).
- Siap bikin video massal atau short drama? Lanjut ke [Bulk Video & Short Drama](bulk-video.md).
