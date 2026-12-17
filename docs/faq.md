# FAQ & Solusi Cepat

Kumpulan pertanyaan yang paling sering muncul beserta solusi singkatnya.

---

### 1. Saat Bulk Add Account muncul CAPTCHA atau 2FA, apa yang harus dilakukan?
Biarkan jendela Google tetap terbuka. Flowpilot otomatis **pause** (status berubah menjadi `Needs 2FA / CAPTCHA`) dan menunggu sampai 5 menit. Selesaikan CAPTCHA/2FA secara manual di jendela tersebut; begitu masuk ke `flow.google.com/`, Flowpilot **otomatis lanjut** ke akun berikutnya. Jika ingin melewati akun tersebut, klik **Skip current**.

### 2. Bagaimana jika ada akun yang salah password saat Bulk Add Account?
Akun yang gagal (`Wrong password`, `Account not found`, `Skipped`, `Timed out`) **tidak akan dimasukkan** ke daftar profil Flow dan folder profil sementaranya otomatis dibersihkan.

### 3. Di mana file `.wav` hasil unduhan dari Google AI Studio atau file lain tersimpan?
Semua unduhan web dari tab workspace maupun dari MCP `browser_open` (termasuk audio `.wav`/`.mp3`, gambar, video, JSON, ZIP) otomatis disimpan ke **Download Folder Flowpilot** (default `C:\Users\Admin\Downloads\Flowpilot`, bisa dicek/diubah di `Settings -> Downloads`).

### 4. Kredit satu akun Google Flow habis di tengah Bulk Video, apakah harus ulang dari awal?
Tidak. Flowpilot otomatis melakukan **credit failover** ke akun Flow berikutnya yang tidak masuk daftar **Exclude**. Jika semua akun habis kreditnya, progres klip yang sudah jadi tetap tersimpan di `temp/videos/`, dan kamu bisa melanjutkannya nanti lewat tombol **Unfinished jobs -> Resume**.

### 5. Bagaimana cara mengulang proyek Bulk Video benar-benar dari nol dengan JSON yang sama?
Cukup ubah **Output folder** ke folder baru, lalu klik **Generate**. Karena semua pengecekan klip dan aset dilakukan relatif terhadap `<Output folder>/<project_name>/`, folder baru otomatis memulai produksi dari awal.

### 6. FFmpeg berstatus "Missing", apakah harus download manual?
Tidak perlu. Buka `Settings -> Dependencies` lalu klik **Install FFmpeg** (Flowpilot otomatis mengunduh dan memasang FFmpeg terkelola untuk Windows).

### 7. Mengapa MCP tidak bisa membaca folder kustom di drive D:?
Download Folder dan **Output folder Bulk Video** otomatis bisa dibaca MCP tanpa setting apa pun. Jika kamu ingin AI membaca folder lain di luar kedua folder tersebut, tambahkan folder itu ke **Allowed Sandbox Folders** di `Settings -> MCP Gateway`.

### 8. Apakah menghapus kartu akun Gemini atau AI Studio akan menghapus akun Google Flow saya?
**Tidak.** Gemini dan Google AI Studio hanya meminjam folder profil Flow. Menghapus kartu Gemini/AI Studio hanya menghapus entri dari daftar akun dan tidak pernah menyentuh folder profil Flow.
