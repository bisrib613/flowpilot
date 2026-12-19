# Struktur Project & Panduan Build

Dokumen ringkas ini menjadi peta navigasi kode sumber **Flowpilot** (Tauri 2 + React/TypeScript + Rust) bagi developer maupun AI coding agent.

---

## 1. Peta Folder Utama

```text
flowpilot/
├── src/                               # Frontend Desktop (React + TypeScript + Vite)
│   ├── App.tsx                        # Shell utama, routing view, state akun & modal
│   ├── hooks/                         # Custom React hooks: useBookmarks, useProfileDragReorder, useDialogFocus
│   ├── components/                    # Halaman utama: AccountsView, BulkVideo, MotionControl, FlowShell, Sidebar, PromptLibrary, ConsoleLog
│   │   ├── modals/                    # Popup: AccountFormDialog, BulkShareDialog, DeleteAccountDialog, FlowImportLoginDialog
│   │   └── settings/                  # Tab Settings: McpSettings, DownloadSettings, GoogleReLoginSettings, UpdatesPage, dll.
│   ├── services/                      # Wrapper IPC ke Rust: service-registry, account-store, bulk-job, flow-import, motion-job
│   ├── styles/                        # workspace.css & prompts.css
│   └── types/                         # Tipe TypeScript utama (Account, ServiceBookmark, AppView)
│
├── src-tauri/                         # Backend Rust + Tauri 2 + WebView2
│   ├── build.rs                       # Daftar command yang diizinkan saat build (WAJIB sinkron dengan lib.rs)
│   ├── capabilities/default.json      # Izin command frontend (WAJIB sinkron dengan lib.rs & build.rs)
│   ├── Cargo.toml & tauri.conf.json   # Versi aplikasi & konfigurasi bundle NSIS
│   └── src/
│       ├── lib.rs                     # Entry Tauri, registrasi seluruh #[tauri::command]
│       ├── webview_manager/           # Modul manajemen WebView2 (terpecah per tanggung jawab):
│       │   ├── mod.rs                 # Lifecycle WebView2 (open/hide/resize/close/destroy)
│       │   ├── catalog.rs             # 13 SUPPORTED_SERVICES, URL, session key, sharing sesi Flow, bookmark
│       │   ├── win32.rs               # Environment WebView2, izin media/popup, sinkronisasi Z-order Win32
│       │   ├── cache.rs               # Pembersihan disk cache Chromium (termasuk guard sesi bersama)
│       │   └── background.rs          # BackgroundView tersembunyi untuk otomasi, bulk share, & cek profil Flow
│       ├── account_store.rs           # Baca/tulis atomik accounts.json + validasi
│       ├── native_downloads.rs        # Handler download native WebView2 (on_download, nama file default, tanpa JS monkey-patch)
│       ├── google_relogin.rs / .js    # Auto re-login Google + Windows Credential Manager
│       ├── flow_auto_login.rs / .js   # Parser CSV/TXT Bulk Add Account + auto fresh login & auto-pause 2FA/CAPTCHA
│       ├── automation/                # Mesin otomatisasi:
│       │   ├── browser.rs             # Jendela WebView2 otomasi (Dipakai Bulk, Motion, Chat, & MCP browser_open)
│       │   ├── bulk_project.rs        # Parser JSON Bulk Video (videos[] & episodes[])
│       │   ├── bulk_runtime/          # Runner Bulk Video (mod.rs, asset_pipeline.rs, clip_pipeline.rs, ffmpeg_merge.rs)
│       │   ├── bulk_settings.rs       # Persistensi bulk-settings.json (excludedProfileIds & outputDir)
│       │   ├── motion_runtime/        # Runner Motion Control (mod.rs, flow_driver.rs, ffmpeg_segments.rs)
│       │   ├── chat_session.rs        # Runner ChatGPT & Claude prompt sessions
│       │   └── flow.js / scripts/     # Script injeksi DOM untuk Flow, ChatGPT, Claude
│       ├── orchestrator/              # jobs.rs (JobRegistry), lease.rs (exclusive profile lock), sandbox.rs (PathSandbox)
│       └── mcp/                       # MCP Gateway HTTP+JSON-RPC:
│           ├── mod.rs & protocol.rs   # Server Axum port 48190 & handler JSON-RPC
│           ├── tools/                 # Core MCP tools (mod.rs, schemas.rs, flow_handlers.rs, chat_studio.rs)
│           ├── browser_tools.rs       # 11 tools browser_* interaktif
│           ├── file_tools.rs          # files_list, files_read, files_write, files_read_media, files_save_media, files_mkdir, files_move
│           ├── auth.rs & oauth.rs     # Localhost bypass vs Tailscale Bearer/OAuth
│           └── studio_app.html        # Bundle hasil build dari mcp-app/studio.ts
│
├── mcp-app/                           # Source UI Flowpilot Studio (studio.ts + build.mjs)
├── antigravity-plugin/                # Mirror plugin Antigravity (plugin.json, SKILL.md, AGENTS.md)
├── public/                            # Aset ikon service (*-logo.svg / .png / .webp) & font
├── tests/                             # 17 suite test Node (195 tests: permissions, antislop, bulk, flow-import, dll.)
└── docs/                              # Dokumentasi project ini
```

---

## 2. Tabel Cepat: Mau Ubah Apa -> Buka File Mana

| Ingin Mengubah | File Utama |
| :--- | :--- |
| Tampilan halaman Bulk Video / modalnya | `src/components/BulkVideo.tsx`, `src/services/bulk-job.ts`, `src/styles/workspace.css` |
| Popup Bulk Add Account & login otomatis Flow | `src/components/modals/FlowImportLoginDialog.tsx`, `src/services/flow-import.ts`, `src-tauri/src/flow_auto_login.rs`, `src-tauri/src/flow_fresh_login.js` |
| Mesin Bulk Video / skema JSON / FFmpeg merge | `src-tauri/src/automation/bulk_project.rs`, `src-tauri/src/automation/bulk_runtime/`, `src-tauri/src/automation/flow.js` |
| Unduhan file dari WebView2 atau MCP browser | `src-tauri/src/native_downloads.rs`, `src-tauri/src/automation/browser.rs` |
| Daftar service & aturan sharing sesi Flow | `src/services/service-registry.ts`, `src-tauri/src/webview_manager/catalog.rs`, `src-tauri/src/account_store.rs` |
| Tool MCP & sandbox folder | `src-tauri/src/mcp/tools/`, `src-tauri/src/mcp/browser_tools.rs`, `src-tauri/src/mcp/file_tools.rs` |
| Dashboard Flowpilot Studio | `mcp-app/studio.ts` (rebuild via `node mcp-app/build.mjs`) |

---

## 2.5. Arsitektur Lifecycle Workspace WebView2

Semua service (13 layanan: `flow`, `chatgpt`, `claude`, `gemini`, `aistudio`, `suno`, `youtube`, `pinterest`, `threads`, `shopee`, `dola`, `migoo`, `leonardo`) berbagi satu set command workspace di `src-tauri/src/lib.rs` -> `src-tauri/src/webview_manager/` (diurutkan lewat antrean `src/services/workspace-commands.ts`):

| Tauri Command | Fungsi Rust | Perilaku Nyata |
| :--- | :--- | :--- |
| `prepare_workspace` | `webview_manager::prepare_workspace` | Membuka/menampilkan profil aktif, menyembunyikan profil aktif sebelumnya secara atomik. Profil yang pernah dibuka tetap di cache sampai ditutup manual atau total lewat 16 (LRU). |
| `close_profiles` | `webview_manager::close_profiles` | Menutup beberapa profil satu service dari menu klik kanan tab profil (Close, Close left/right, Close all left/right). Profil yang sedang download atau dipakai automation dilewati. |
| `show_workspace` | `webview_manager::open` | Menampilkan kembali WebView2 aktif (mis. setelah menutup Bookmark Manager). |
| `hide_workspace` | `webview_manager::hide` | **Menyembunyikan** (`webview.hide()`) WebView2 aktif tanpa menghapusnya dari RAM; dipanggil saat `FlowShell` unmount atau membuka Bookmark Manager. |
| `resize_workspace` | `webview_manager::resize` | Menyesuaikan posisi & ukuran child WebView2 saat bounds container berubah. |
| `close_workspaces` | `webview_manager::close_workspaces` | **Menutup & menghancurkan** (`webview.close()`) WebView2 (profil aktif / 1 service / semua service) untuk membebaskan RAM. |
| `remove_workspace_account` | `webview_manager::remove` | Menghapus WebView2 dan direktori profil disk milik akun yang dihapus (dengan proteksi shared Flow session). |
| `clear_workspace_cache` | `webview_manager::begin_clear_disk_cache` | Membersihkan disk cache Chromium tanpa menghapus cookies/login. |

---

## 3. Lokasi Data Persisten di Windows

- **AppLocalData** (`%LOCALAPPDATA%\com.flowpilot.app\` atau `%LOCALAPPDATA%\Flowpilot\`):
  - `accounts.json` (daftar profil, tanpa password)
  - `bulk-settings.json` (`excludedProfileIds` & `outputDir` Bulk Video)
  - `mcp-settings.json` (port, allowed sandbox folders, toggle server)
  - `prompts.json` (Prompt Library)
  - Folder profil WebView2 terisolasi (`flow-<id>`, `chatgpt-<id>`, dll.)
- **Windows Credential Manager**:
  - `Flowpilot.GoogleFlow.ReLogin`: Shared Password untuk auto re-login & `.txt` Bulk Add Account.

---

## 4. Checklist Penting Saat Mengedit Kode

### Menambah Tauri Command Baru (Aturan 3 File)
Setiap kali menambah `#[tauri::command]`, **wajib** daftarkan nama command secara sinkron di 3 file berikut (jika tidak, `tests/command-permissions.cjs` akan gagal):
1. `src-tauri/src/lib.rs` (`tauri::generate_handler![...]`)
2. `src-tauri/build.rs` (`commands(&[...])`)
3. `src-tauri/capabilities/default.json` (`"allow-<nama-command>"`)

### Menambah Service Baru
1. Tambah ikon di `public/` dan daftarkan di `src/services/service-registry.ts` (serta `src/types/index.ts` jika butuh bookmark bar).
2. Tambah ID service di `src-tauri/src/account_store.rs` (`validate`) dan `src-tauri/src/webview_manager/catalog.rs` (`SUPPORTED_SERVICES`, `canonical_service_id`, `service_url`, `trusted_service_origin`, dan `parse_bookmark_url` bila pakai bookmark).
3. Perbarui deskripsi MCP di `src-tauri/src/mcp/browser_tools.rs` & `protocol.rs`, daftar service di `mcp-app/studio.ts`, dan dokumentasi plugin `antigravity-plugin/rules/AGENTS.md`.
4. Perbarui jumlah service di `tests/service-registry.cjs`.

---

## 5. Perintah Test & Build Rilis

```bash
# 1. Jalankan semua unit test Rust
cargo test --manifest-path src-tauri/Cargo.toml --lib -- --skip live_

# 2. Jalankan build Studio App, 195 test Node (termasuk antislop & permissions), TypeScript check, & Vite build
npm run build

# 3. Build installer Windows NSIS (.exe)
npx tauri build --bundles nsis
```

Hasil installer berada di: `src-tauri/target/release/bundle/nsis/Flowpilot_<versi>_x64-setup.exe`.
