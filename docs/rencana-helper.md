# Rencana: Helper buatan AI (self-modify tanpa kompilasi ulang)

Status: **rencana, belum dikerjakan**. Ditulis 2026-12-19.

## Tujuan

Agent (lewat konektor MCP: Claude, ChatGPT, Gemini, Antigravity, dll.) bisa:

1. **Memperbaiki** otomasi bawaan saat situs berubah (mis. selector Flow rusak) tanpa menunggu build baru.
2. **Membuat helper baru** untuk otomasi yang belum ada (mis. posting Facebook mode web, auto pin Pinterest).

Semua berjalan **tanpa kompilasi ulang**: helper dibaca dari file saat dipakai.

Di luar cakupan: mengubah kode Rust (tool MCP baru, failover profil, dsb.) tetap butuh build di GitHub Actions.

## Prinsip

- **Agent tidak menyentuh git/GitHub.** Push ke GitHub sepenuhnya keputusan user (lewat Claude Code lokal atau manual).
- **Hemat tulis SSD** (lihat bagian sendiri di bawah). Tidak ada log ke disk, tidak ada penyimpanan berkala.
- **Trust level sama dengan `browser_eval`.** Helper hanyalah JS di halaman, kemampuannya tidak melebihi tool yang sudah ada. Keamanan tetap di level auth MCP (OAuth/token). Tidak ada gerbang persetujuan manual.
- **Helper generik.** Data akun (nama Page, teks, token, board) dikirim sebagai parameter saat dijalankan, tidak ditulis di dalam helper. Jadi helper aman masuk repo public.
- **Selalu bisa kembali ke bawaan.** Override rusak tidak boleh membuat Flowpilot tidak bisa dipakai.

## Kondisi kode sekarang (titik sambung)

- Script otomasi ditanam di exe lewat `include_str!`:
  - `automation/flow.js` (1774 baris, ~142 `querySelector`), dipanggil per langkah lewat `flow_session::script(action, value)` → `({flow.js})(action, value)`.
  - `automation/scripts/chatgpt.js`, `automation/scripts/claude.js` (`script_source` di runtime masing-masing).
  - `automation/publishing/social.js` (publisher Pinterest/Threads yang belum dipakai).
  - `google_relogin.js`, `flow_fresh_login.js`, `flow_landing_relogin.js`, `bulk_shared_*.js`.
- `mcp/browser_tools.rs` sudah punya `browser_eval` dan `browser_upload` (path / base64 / url) — dipakai ulang untuk `helper_run`.
- `atomic_store.rs` ada untuk tulis atomik (temp + rename).
- Log aktivitas: `activity_log::log` = ring buffer 500 baris di memori.

## Struktur folder

Lokasi diatur di Settings (`helpersDir`). Default: `<app data>\helpers`. User bisa mengarahkan ke `D:\BOT\flowpilot\helpers` supaya perubahan langsung muncul di `git status` lokal (tetap tidak ada push otomatis).

```
helpers/
  builtin/
    flow.js            ← override flow.js bawaan (opsional)
    chatgpt.js
    claude.js
    social.js
  facebook/
    web_post.js        ← helper buatan agent
  pinterest/
    pin.js
  .versions/
    builtin/flow.js.v1 … .v5
    facebook/web_post.js.v1 … .v5
```

Nama helper: `<service>/<nama>`, karakter `[a-z0-9_-]`, maksimal 64 karakter per bagian. Path selalu dicek tetap di dalam `helpersDir` (tanpa `..`, tanpa symlink keluar).

## Format helper

Satu file JS, header metadata di komentar pertama (satu file = satu tulis, tanpa manifest terpisah):

```js
/* @helper {
  "service": "facebook",
  "description": "Posting teks + foto ke timeline/Page lewat web (mode non-token)",
  "params": { "text": "string", "action": "string" },
  "uploads": true
} */
async (action, params) => {
  // action: langkah yang diminta (mis. "open_composer", "fill", "submit")
  // params: dari helper_run
  // return: objek JSON kecil { ok, next?, data?, error? }
}
```

Bentuk `(action, params)` sengaja sama dengan `flow.js`, supaya alur multi-langkah yang melewati navigasi halaman bisa diatur agent (atau `steps` di `helper_run`) per panggilan.

## Tool MCP baru

| Tool | Fungsi |
|---|---|
| `helper_list` | daftar helper + override bawaan: nama, service, deskripsi, ukuran, jumlah versi, status di memori (aktif / dinonaktifkan otomatis, jumlah gagal beruntun) |
| `helper_read` | isi helper (atau isi bawaan untuk `builtin/*` kalau belum di-override), plus daftar versi |
| `helper_write` | buat / tulis ulang seluruh isi |
| `helper_edit` | ganti teks persis: `edits: [{old_text, new_text}]`; `old_text` harus muncul tepat 1×; semua-atau-tidak-sama-sekali |
| `helper_run` | jalankan helper di profil: `{name, profile_id, action?, params?, steps?, uploads?, timeout_s}` |
| `helper_rollback` | kembalikan ke versi `.vN` (atau hapus override `builtin/*` = kembali ke bawaan exe) |
| `helper_delete` | pindahkan ke `.versions` (bisa dikembalikan), bukan hapus permanen |

Tidak pakai regex untuk edit: pola regex mudah cocok di tempat salah.

### `helper_run`

- Memakai mekanisme lease yang sama dengan `browser_open` (profil terkunci selama jalan). Kalau agent sudah memegang sesi `browser_open` untuk profil itu, pakai sesi tersebut.
- `steps: [{action, params, wait_ms?}]` opsional untuk alur beberapa langkah dalam satu panggilan.
- `uploads: [{selector, path|base64|url}]` memakai ulang kode `browser_upload`.
- Hasil: return value helper + error JS bila ada. Snapshot/screenshot hanya dikirim di respons MCP bila diminta, tidak disimpan.
- Hanya boleh jalan di webview milik `service` yang ada di header helper.
- Durasi dibatasi (default 120 dtk, maks 600 dtk) supaya tidak memicu putus konektor.

## Override script bawaan

- Saat start dan setiap kali `helper_write/edit/rollback` pada `builtin/*`, isi override dimuat ke cache memori (`RwLock<HashMap<&str, Arc<str>>>`).
- `flow_session::script()`, `chatgpt_runtime`, `claude_runtime`, `publishing/webview.rs` mengambil sumber dari cache: override bila ada dan aktif, selain itu `include_str!` bawaan.
- **Fallback otomatis**: penghitung gagal beruntun per override di memori. 3× gagal beruntun → override dinonaktifkan **di memori saja** (tidak menulis disk), pakai bawaan, catat di log aktivitas, dan beri tahu agent di respons berikutnya. Restart aplikasi = penghitung mulai dari nol.
- Validasi saat tulis: header `@helper` harus berupa JSON valid. Sintaks JS tidak dicek di Rust; error sintaks ketahuan saat agent menguji dengan `helper_run`, dan dihitung sebagai gagal untuk fallback.

## Hemat tulis SSD (syarat wajib)

- Disk hanya ditulis saat agent memanggil `helper_write`, `helper_edit`, `helper_rollback`, `helper_delete`. Tidak ada timer, autosave, atau tulis saat `helper_run`.
- Isi sama dengan versi sekarang → tidak ditulis.
- Ukuran maksimal 256 KB per helper.
- Batas frekuensi global: 30 tulis per jam (penghitung di memori). Lewat batas → ditolak dengan pesan jelas, bukan antre.
- Versi: file lama di-**rename** ke `.versions/…​.v1` (geser v1→v2 … v4→v5, v5 dihapus). Rename = metadata saja, isi tidak disalin. Maks 5 versi.
- Tulis atomik: temp + rename (pakai `atomic_store`).
- Log jalan helper, penghitung gagal, status nonaktif: memori saja.
- Perkiraan: 10 perbaikan × 10 KB per hari ≈ 100 KB/hari.

## UI (Settings → Helpers)

- Pilih folder `helpersDir` (default app data).
- Daftar helper: nama, service, deskripsi, status (aktif / dinonaktifkan otomatis), tombol Aktifkan lagi, Rollback, Hapus.
- Tidak ada editor kode di UI (edit lewat agent atau editor biasa).
- Command Tauri baru wajib didaftarkan 3 tempat: `build.rs`, `capabilities/default.json`, `permissions/autogenerated/*.toml` (dicek `tests/command-permissions.cjs`).

## Tahapan

1. **Penyimpanan + CRUD**: modul `src-tauri/src/helpers.rs` (path, validasi nama, versi, batas tulis, cache), tool `helper_list/read/write/edit/rollback/delete`, setting `helpersDir`.
2. **`helper_run`** untuk helper custom (lease, steps, uploads, timeout).
3. **Override bawaan** untuk `flow.js`, `chatgpt.js`, `claude.js`, `social.js` + fallback otomatis.
4. **UI Settings → Helpers.**
5. **Dokumentasi**: `docs/mcp.md`, `antigravity-plugin/skills/flowpilot/SKILL.md` (alur: error → `browser_snapshot` → `helper_edit` → uji `helper_run` → rollback kalau gagal), `docs/struktur-project.md`, instruksi server di `mcp/protocol.rs`.
6. **Opsional nanti**: pisahkan selector Flow ke `builtin/flow.selectors.json` + `helper_set_selector {service, key, value}` untuk perbaikan yang lebih kecil.

Setelah tahap 2, helper pertama bisa dibuat langsung oleh agent: `facebook/web_post` (mode non-token) dan `pinterest/pin` — ini menggantikan rencana tool Rust `pinterest_pin`.

## Distribusi ke user lain (belum matang)

User biasa tidak punya source code, jadi:

- Helper selalu disimpan di folder app data masing-masing user. Itu lokasi utama, bukan folder repo.
- Perbaikan yang dibuat agent di PC user A hanya berlaku di PC user A.
- Supaya user lain ikut mendapat perbaikan, developer mengambil helper yang terbukti bagus, memasukkannya ke repo sebagai script bawaan, lalu merilis update. User cukup update aplikasi seperti biasa.
- Opsi nanti, kalau tidak mau menunggu rilis: tombol "Update helper" yang mengunduh paket helper resmi dari GitHub Releases repo ini tanpa reinstall. Perlu diputuskan: kapan paket resmi menimpa helper lokal user, dan bagaimana memverifikasi paket (checksum/tanda tangan).
- Folder repo sebagai `helpersDir` hanya kemudahan untuk developer, bukan alur utama.

## Tes (jalan di GitHub Actions, bukan lokal)

- Validasi nama/path (tolak `..`, absolut, karakter asing).
- `helper_edit`: tidak ketemu / ketemu >1× → ditolak, file tidak berubah; multi-edit atomik.
- Isi sama → tidak ada tulis (cek mtime).
- Rotasi versi maksimal 5, rollback mengembalikan isi yang benar.
- Batas 30 tulis/jam dan 256 KB.
- `helper_run` dan pemakaian override **tidak menulis apa pun** ke `helpersDir` (cek daftar file + mtime sebelum/sesudah).
- Fallback: 3 gagal beruntun → sumber kembali ke `include_str!` bawaan.
- Tool list di `protocol.rs` memuat tool baru.

## Pertanyaan terbuka

- Apakah override `flow.js` juga dipakai di Bulk/Motion (jalur `bulk_runtime`) atau hanya single/batch? Usul: semua jalur yang memanggil `flow_session::script`.
- Perlukah tombol "Salin helper ke folder repo" di UI untuk user yang tetap memakai folder default?
- Nama setting final dan lokasi default persis (`app_data_dir` Tauri).
