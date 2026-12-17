# Bulk Video & Short Drama

Fitur **Bulk Video** mengotomatisasi pembuatan aset gambar (*Ingredients*), generate klip video satu per satu di Google Flow, *credit failover* otomatis antar-profil, sampai penggabungan video akhir menggunakan FFmpeg.

---

## 1. Dua Format JSON yang Didukung

Kamu bisa memilih file `.json`, menempel (*Paste JSON*), atau menyalin kerangka kosong langsung dari tombol **JSON Generator** di halaman Bulk Video.

### A. Single Video (`videos[]`)
Menghasilkan 1 file video gabungan (`<project_name>.mp4`):

```json
{
  "project_name": "Cerita Pendek",
  "assets": [
    { "filename": "tokoh_a", "prompt": "Ilustrasi karakter tokoh A, latar putih polos" }
  ],
  "videos": [
    { "scene": 1, "assets": ["tokoh_a"], "duration": null, "prompt": "@tokoh_a berjalan di taman pagi hari" },
    { "scene": 2, "assets": ["tokoh_a"], "duration": null, "prompt": "@tokoh_a tersenyum melihat matahari terbit" }
  ]
}
```

### B. Short Drama Multi-Episode (`episodes[]`)
Satu file JSON untuk banyak episode dengan karakter (`assets[]`) bersama. Setiap episode otomatis digabung begitu klip episode tersebut selesai menjadi `Episode 01 - <Judul>.mp4`, `Episode 02 - <Judul>.mp4`, dst.:

```json
{
  "project_name": "THE WRONG NUMBER",
  "assets": [
    { "filename": "tokoh_a", "prompt": "Potret karakter A" }
  ],
  "episodes": [
    {
      "episode": 1,
      "title": "Panggilan Tengah Malam",
      "videos": [
        { "scene": 1, "assets": ["tokoh_a"], "duration": null, "prompt": "@tokoh_a mengangkat telepon di kamar gelap" }
      ]
    }
  ]
}
```

> **Catatan `duration`**: Biarkan `"duration": null` saat memakai model **Veo 3.1**. Isi angka detik (`3` sampai `10`) hanya jika memakai model **Omni 1.2 Flash**. Field tambahan di JSON (seperti `clip`, `scene_number`, atau metadata lain) didukung otomatis.

---

## 2. Struktur Folder Output

Semua hasil disimpan di `<Output folder>/<project_name>/`:

```text
<Output folder>/<project_name>/
├── Episode 01 - Panggilan Tengah Malam.mp4   # Hasil akhir per episode (langsung muncul saat ep selesai)
├── Episode 02 - Rahasia Lama.mp4
└── temp/
    ├── image/                                # Aset karakter (.png) yang sudah di-generate / ditaruh manual
    └── videos/
        ├── ep-01/scene-01.mp4                # Klip mentah per scene per episode
        └── ep-02/scene-01.mp4
```

- **Otomatis kebaca MCP**: Output folder yang kamu pilih di UI Bulk Video otomatis ikut masuk ke sandbox MCP (sama seperti Download Folder), dan selalu berubah dinamis mengikuti folder yang sedang dipilih.
- **Mulai dari awal**: Jika kamu mengganti **Output folder** ke folder baru dengan JSON yang sama, proses otomatis dimulai dari awal di folder baru tersebut.

---

## 3. Revisi Klip Tanpa Mengulang Semua (0 Kredit untuk Klip Lain)

Misalnya Episode 3 Klip 2 hasilnya kurang bagus dan ingin kamu perbaiki tanpa membakar kredit klip atau episode lainnya:

1. Muat JSON yang sama dan pastikan **Output folder** mengarah ke folder proyek yang sama.
2. Klik tombol **`Select`** pada baris target -> buka akordeon **Episode 3** -> centang **hanya Klip 2**.
3. Centang opsi **`Overwrite existing files for selected clips (Revision)`**.
4. Klik **Generate**. Flowpilot **hanya** meng-generate ulang Episode 3 Klip 2, lalu otomatis menggabungkan ulang `Episode 03.mp4` memakai klip lain yang sudah ada di disk (`0` kredit untuk klip lain).

*Cara alternatif*: hapus saja file `temp/videos/ep-03/scene-02.mp4` di Explorer lalu jalankan **Generate** ulang; semua klip lain yang masih ada di disk akan dilewati otomatis.

---

## 4. Fitur Kontrol Tambahan

- **Exclude Profile (`Exclude`)**: Pilih profil Google Flow yang ingin dilewati dari antrean utama maupun *credit failover*. Pengaturan ini tersinkron dua arah dengan MCP (`bulk_set_excluded_profiles`).
- **Stop after Ep N**: Saat drama sedang berjalan (`Generating...`), kamu bisa memilih berhenti rapi tepat setelah episode tertentu selesai digabung tanpa memutus klip di tengah jalan.
- **Open folder saat berjalan**: Tombol **Open folder** tetap aktif saat proses berjalan sehingga kamu bisa langsung mengecek episode yang sudah selesai.
- **Unfinished Jobs**: Jika aplikasi sempat ditutup atau pekerjaan berhenti di tengah jalan, klik tombol **`Unfinished jobs`** untuk membuka tabel riwayat pekerjaan tertunda, lalu klik **Resume** atau **Remove**.
