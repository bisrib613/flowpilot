# MCP Server & Flowpilot Studio

Flowpilot menyediakan **MCP (Model Context Protocol) Server** lokal agar AI seperti **Antigravity**, **Claude Code**, dan **Gemini CLI** bisa langsung mengontrol profil, menjalankan Bulk Video / Motion Control, mengirim prompt ke ChatGPT/Claude, mengotomasi browser di 11 service, hingga membaca file hasil produksi.

---

## 1. Endpoint & Keamanan

- **Alamat lokal**: `http://127.0.0.1:48190/mcp` (status kesehatan: `http://127.0.0.1:48190/health`).
- **Akses lokal (`localhost`)**: Langsung jalan tanpa token/OAuth (aman karena hanya menerima request langsung dari mesin lokal, menolak request browser lintas-origin).
- **Akses remote (Tailscale Funnel)**: Jika kamu mengaktifkan **Tailscale Funnel** di `Settings -> MCP Gateway`, seluruh request eksternal otomatis diwajibkan memakai Bearer Token atau OAuth.

---

## 2. Cara Pasang di AI Client

### Antigravity (Plugin Bawaan)
Plugin Flowpilot sudah tersedia di `~/.gemini/config/plugins/flowpilot/` (dan mirror di folder `antigravity-plugin/`). Pastikan **MCP Server** aktif di `Settings -> MCP Gateway`, lalu refresh MCP server jika perlu.

### Claude Code / Gemini CLI / Client MCP Lain
Gunakan URL Streamable HTTP:

```json
{
  "mcpServers": {
    "flowpilot": {
      "url": "http://127.0.0.1:48190/mcp"
    }
  }
}
```

---

## 3. Sandbox Folder Otomatis

AI hanya diizinkan membaca/menulis file di folder yang aman:
1. **Download Folder Flowpilot** (otomatis masuk tanpa setting manual).
2. **Output Folder Bulk Video** yang sedang aktif di tab Bulk Video (otomatis masuk dan ikut berubah dinamis saat folder diganti).
3. **Allowed Sandbox Folders** tambahan (opsional, bisa ditambah di `Settings -> MCP Gateway` jika kamu ingin AI mengakses folder kustom lain).

---

## 4. Daftar Lengkap MCP Tools

### Profil, Status Job, & Studio
| Tool | Fungsi |
| :--- | :--- |
| `flowpilot_studio` | Membuka dashboard interaktif **Flowpilot Studio** di side pane / sidebar |
| `app_studio_state` | Endpoint internal sinkronisasi live dashboard Studio |
| `service_list_profiles` | Melihat daftar profil yang tersedia di 11 service (termasuk flag `bulkExcluded`) |
| `job_status` | Memantau progres job Bulk Video / Motion Control (`outputDir`, `outputPaths`, `outputPath`) |
| `job_cancel` | Membatalkan job yang sedang berjalan |

### Google Flow (Bulk Video & Motion Control)
| Tool | Fungsi |
| :--- | :--- |
| `flow_estimate_cost` | Menghitung estimasi kredit Google Flow sebelum generate |
| `flow_run_bulk` | Menjalankan Bulk Video (Single `videos[]` atau Short Drama `episodes[]`), revisi klip (`selected_clips` + `force_regenerate`), & filter profil |
| `bulk_set_excluded_profiles` | Menambah (`mode: "add"`, default) atau mengeluarkan (`mode: "remove"`) profil Flow dari daftar exclude Bulk Video, Flow Generation, Motion Control & failover; profil lain di daftar tetap tersimpan |
| `bulk_set_stop_episode` | Mengatur berhenti rapi setelah Episode N selesai digabung |
| `flow` | Generate satuan Google Flow (`generate_image`, `generate_video`) atau `accept_cookies` tanpa membuat folder temp Bulk; mendukung `model` (`Nano Banana 3` / `2.1` / `2 Lite`, `Veo 3.1`, `Omni 1.2 Flash`), `project_url` opsional & `reference_images[]` (full path di folder mana pun, tidak perlu `allowed_folders`; `@mention` bersifat opsional). `aspect_ratio` gambar: `9:16`, `16:9`, `3:4`, `4:5`, `1:1` (video hanya `9:16`/`16:9`). `filename` ditulis tanpa ekstensi |
| `flow_run_batch` | Generate banyak gambar dalam satu job background: `items[]` berisi `prompt`, `reference_images[]` (full path), dan `filename` (tanpa ekstensi). Satu browser dan satu project Flow dipakai bersama, referensi yang sama di-upload sekali, profil pindah otomatis kalau kredit habis. Pilihan `model` (`Nano Banana 3` / `2.1` / `2 Lite`) dan `aspect_ratio`. Hasil di subfolder `image` dari `output_dir`; pantau dengan `job_status`, hentikan dengan `job_cancel` |
| `flow_run_motion` | Menjalankan job Motion Control (gambar + video referensi; mendukung `quality` `360p`/`720p`/`1080p`, `smart_compress` opsional, dan `@video`/`@image` inline opsional) |

### Chat Langsung (ChatGPT & Claude)
| Tool | Fungsi |
| :--- | :--- |
| `chatgpt_prompt` | Mengirim prompt ke profil ChatGPT dan mengambil balasan Markdown + blok kode (auto-failover) |
| `claude_prompt` | Mengirim prompt ke profil Claude dan mengambil balasan Markdown + blok kode (auto-failover) |

### Otomasi Browser Interaktif (Semua 11 Service)
| Tool | Fungsi |
| :--- | :--- |
| `browser_open` | Membuka sesi browser WebView2 terautentikasi (wajib isi `service` secara eksplisit) |
| `browser_navigate` | Navigasi ke URL tertentu dalam sesi aktif, atau `close_popup` untuk menutup jendela popup |
| `browser_snapshot` | Mengambil struktur DOM/elemen interaktif halaman, daftar iframe (`frames`), dan jendela aktif (`window`: `main`/`popup`). Popup seperti "Continue with Google" otomatis diikuti sampai tertutup |
| `browser_screenshot` | Mengambil screenshot PNG halaman aktif |
| `browser_click` | Klik elemen berdasarkan selector atau teks |
| `browser_type` | Mengetik teks ke input/textarea |
| `browser_press_key` | Menekan tombol keyboard (`Enter`, `Escape`, dll.) |
| `browser_scroll` | Menggulir halaman |
| `browser_wait` | Menunggu elemen atau durasi tertentu |
| `browser_eval` | Menjalankan ekspresi JavaScript di halaman |
| `browser_upload` | Mengunggah satu atau beberapa file sekaligus ke `<input type="file">` (dari `path`/`paths` lokal, `base64`, `https://` URL, atau `files[]` tanpa simpan permanen) |
| `browser_close` | Menutup sesi dan melepaskan *profile lease* (selalu panggil setelah selesai) |

### File & Media
| Tool | Fungsi |
| :--- | :--- |
| `files_list` | Melihat isi Download Folder, `bulk_output_dir`, dan `allowed_folders` |
| `files_read` | Membaca file teks/JSON/log di dalam folder yang diizinkan |
| `files_write` | Menulis file teks UTF-8 (`.json`, `.srt`, `.txt`, `.md`, `.csv`, `.vtt`, `.ass`, `.xml`, `.yaml`, `.yml`, `.log`, maks 10 MB) langsung ke lokal tanpa encode base64 (otomatis membuat subfolder yang belum ada di dalam `allowed_folders`) |
| `files_read_media` | Membaca media (gambar/video/audio hingga 20 MB) langsung lewat MCP |
| `files_save_media` | Menyimpan file media (`base64` maks 25 MB atau `https://` URL maks 200 MB yang diunduh langsung oleh PC lokal) ke Workspace / Bulk Output / Download Folder (otomatis membuat subfolder yang belum ada di dalam `allowed_folders`) |
| `files_mkdir` | Membuat folder baru (termasuk subfolder bertingkat) di dalam `allowed_folders` |
| `files_move` | Memindahkan atau me-rename file maupun folder di dalam `allowed_folders` (otomatis memindahkan ke dalam folder jika tujuan adalah direktori yang sudah ada) |

### Facebook Page (Graph API, tanpa browser)
| Tool | Fungsi |
| :--- | :--- |
| `facebook_pages` | Melihat Page Facebook yang sudah terhubung per profil Facebook (id, nama, masa berlaku token). Token tidak pernah dikirim ke MCP |
| `facebook_post` | Posting atau menjadwalkan (`schedule_at`, minimal 10 menit ke depan) ke Page: teks, `link`, 1–10 foto (satu postingan multi-foto, maks 10 MB per foto) atau satu video (maks 1 GB). File harus berada di `allowed_folders` |
| `facebook_posts` | Melihat post terbaru (atau terjadwal dengan `scheduled: true`) dari sebuah Page: id, teks, waktu, gambar, url, jumlah reaksi/komentar/share. Mendukung paging lewat `after` |
| `facebook_post_update` | Mengedit teks post, menayangkan post terjadwal sekarang (`publish_now`), atau memindah jadwal (`schedule_at`) |
| `facebook_post_delete` | Menghapus post secara permanen |

### Pinterest Auto Pin (WebView2)
| Tool | Fungsi |
| :--- | :--- |
| `pinterest_pin` | Membuat, menjadwalkan (`mode: "schedule"` + `schedule_at`), atau menyimpan draf (`mode: "draft"`) Pin di `https://id.pinterest.com/pin-creation-tool/` (otomatis mampir ke `/business/hub/` 3,5 dtk jika halaman awal blank >20 dtk). Mendukung `media_path` (dalam `allowed_folders`), `title`, `description`, `link`, `alt_text` (maks 500 karakter), `board`, dan multiple `topics` (maks 10) |

Cara menghubungkan: di service **Facebook** klik **Add account**, pilih mode **Token**, lalu tempel access token (Page token atau user token) yang dibuat di Graph API Explorer dengan izin `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`. Perpanjang token di Access Token Debugger supaya tidak kedaluwarsa. Token disimpan di Windows Credential Manager. Membuka profil Token menampilkan daftar Page dengan tab **Recent posts**, **Scheduled**, dan **Add post** (edit, hapus, tayangkan sekarang, ubah jadwal, buka di browser); token bisa diganti lewat **Replace token**. Facebook bisa menolak edit pada post yang tidak dibuat lewat API. API resmi Facebook tidak mendukung posting ke profil pribadi atau Grup; untuk itu gunakan `browser_open` dengan service `facebook`.

### MCP Resources (Template & App)
- `flowpilot://templates/bulk-project.json`: Kerangka JSON Single Video (`videos[]`)
- `flowpilot://templates/bulk-drama.json`: Kerangka JSON Short Drama (`episodes[]`)
- `ui://flowpilot/studio.html`: Aplikasi web interaktif **Flowpilot Studio**

---

## 5. Contoh Perintah Natural Language ke AI

- *"Cek profil Flow yang aktif, lalu jalankan Bulk Video dari file `wrong number.json` dengan rasio 9:16."*
- *"Revisi cuma Episode 3 Klip 2 dari proyek THE WRONG NUMBER, jangan ubah klip lain."*
- *"Buka AI Studio pakai profil Flow pertama, generate voice narasi ini lalu download file .wav-nya."*
- *"Minta Claude bikinkan script 5 episode short drama lalu langsung jalankan di Bulk Video."*
- *"Posting 3 foto produk dari folder `promo` ke Page Toko Satu dengan caption ini, jadwalkan besok jam 19.00 WIB."*
