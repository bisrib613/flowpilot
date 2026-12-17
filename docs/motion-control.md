# Motion Control

Fitur **Motion Control** memindahkan gerakan dari sebuah **video referensi** ke **gambar karakter** pilihanmu menggunakan model **Omni 1.2 Flash** di Google Flow.

---

## Cara Menggunakan

1. Buka menu **Motion Control** di sidebar kiri.
2. Pilih **Character image** (`.png`, `.jpg`, `.jpeg`, `.webp`).
3. Pilih **Motion video** referensi (`.mp4`, `.mov`, `.webm`).
4. Pilih **Output folder** tujuan (opsional; default ke `<Download Folder>/Motion Control/`). Folder yang dipilih otomatis tersimpan dan ikut terdaftar di sandbox MCP.
5. Pilih **Profile** Google Flow awal (jika kreditnya habis di tengah jalan, Flowpilot otomatis pindah ke profil Flow berikutnya).
6. Atur konfigurasi:
   - **Model**: `Omni 1.2 Flash` (default).
   - **Aspect Ratio**: `9:16` (vertikal/Shorts/Reels) atau `16:9` (horizontal).
   - **Preserve audio**: centang jika ingin mempertahankan audio asli dari video referensi.
   - **Prompt** (opsional): instruksi tambahan untuk latar atau gaya visual.
7. Klik **Generate**.

---

## Segmentasi, Temp Folder, & Unfinished Jobs

- Jika durasi video referensi lebih panjang dari batas satu klip model Omni, Flowpilot otomatis memecah video menjadi beberapa segmen seimbang (`<= 10` detik per segmen), meng-generate tiap segmen, lalu menyambungnya kembali menggunakan **FFmpeg**.
- File sementara (segmen & klip unduhan) disimpan di dalam `<Output folder>/.motion-temp/<job_id>/` dan **dihapus otomatis** segera setelah video akhir sukses digabung (beserta folder `.motion-temp` jika sudah kosong).
- Jika proses berhenti karena kredit habis atau dibatalkan, buka tombol **Unfinished Jobs** untuk:
  - **Resume**: melanjutkan hanya dari segmen yang tersisa tanpa membakar ulang kredit segmen sebelumnya.
  - **Remove**: menghapus catatan job gagal **sekaligus seluruh sisa folder temp-nya** agar disk tetap bersih.
