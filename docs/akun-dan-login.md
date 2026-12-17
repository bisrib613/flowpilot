# Akun & Auto Login

Flowpilot memisahkan data login tiap akun ke dalam folder WebView2 masing-masing sehingga puluhan akun bisa aktif bersamaan tanpa saling mengeluarkan sesi.

---

## 1. Menambah Akun Satuan (`+ Add account`)

1. Pilih service di sidebar kiri (misalnya **Google Flow**, **Dola**, **ChatGPT**, dll.).
2. Klik **`+ Add account`** di pojok kanan atas.
3. Isi nama profil (untuk Google Flow kamu juga bisa mengisi *Google email* opsional untuk membantu auto re-login).
4. Klik **Open** pada kartu profil lalu login seperti biasa di browser.

---

## 2. Bulk Add Account (Khusus Google Flow)

Fitur ini dipakai untuk memasukkan banyak akun Google Flow sekaligus dari file `.csv`, `.txt`, atau *paste* langsung, lalu menjalankan **auto fresh login** satu per satu.

### Format Input yang Didukung
- **File `.txt` atau 1 kolom (`email`)**:
  ```text
  akun1@gmail.com
  tim@workspace.co.id
  ```
  Otomatis memakai **Shared Password** yang sudah disimpan di `Settings -> Google Flow auto re-login`.
- **File `.csv` atau 2 kolom (`email,password`)**:
  ```csv
  email,password
  akun1@gmail.com,PasswordRahasia123
  tim@workspace.co.id,PasswordLain456
  ```
  Header `email,password` boleh ada atau tidak ada. Mendukung pemisah koma (`,`), titik koma (`;`), maupun tab.
- **File `.csv` 3 kolom (`email,password,name`)**:
  Kolom ke-3 dipakai sebagai nama profil kustom. Jika kosong, **nama profil otomatis menggunakan alamat email penuh** (aman untuk email Google Workspace).

### Cara Menjalankan
1. Di tab **Google Flow**, klik tombol **`Bulk Add Account`**.
2. Klik **Choose CSV / TXT** atau langsung *paste* daftar akun di kotak input.
3. Periksa tabel preview (`New`, `Existing`, `Invalid`).
   - Akun yang **sudah ada** otomatis ditandai `Existing` dan dilewati secara default (ada checkbox opsional jika ingin ikut di-login-kan ulang).
4. Pastikan **Auto sign-in after adding accounts** dicentang, lalu klik **Add & sign in**.

### Perilaku Otomatis Saat Login Berjalan
- **Prompt opsional Google dilewati otomatis**: layar pasca-login seperti *"Tambahkan selfie"* (`Lain kali` / `Not now`) atau *"Pastikan Anda selalu dapat login"* (`Batal` / `Cancel`) diklik otomatis.
- **CAPTCHA / 2FA otomatis pause**: jika Google meminta CAPTCHA, kode OTP 2FA, atau verifikasi HP, Flowpilot **berhenti sementara** dan membiarkan jendela Google terbuka agar kamu menyelesaikannya secara manual. Begitu selesai dan masuk ke `flow.google.com/`, proses **otomatis lanjut** ke akun berikutnya.
- **Akun gagal tidak mengotori daftar**: jika sebuah akun gagal (`Wrong password`, `Account not found`, `Skipped`, `Timed out`), akun tersebut **tidak disimpan** ke daftar profil dan folder sementaranya langsung dibersihkan.
- **Password aman**: password dari CSV hanya berada di memori saat batch berjalan dan tidak pernah ditulis ke `accounts.json`.

---

## 3. Check & Re-login All (Google Flow)

Dipakai untuk memeriksa ulang akun Google Flow yang **sudah pernah login sebelumnya** tetapi sesinya kedaluwarsa (*session expired*).

1. Simpan sandi bersama terlebih dahulu di **Settings -> Google Flow auto re-login** (disimpan terenkripsi di **Windows Credential Manager**).
2. Di tab **Google Flow**, klik **`Check & Re-login All`**.
3. Flowpilot membuka tiap profil secara bergiliran, mengecek status login, dan mengisi ulang sandi bila akun tersebut sudah dikenali di Google Account Chooser.

---

## 4. Sharing Sesi Flow ke Service Lain

- **Gemini & Google AI Studio**: Saat menambah akun, kamu cukup memilih profil Google Flow yang sudah ada. Keduanya langsung memakai folder profil Flow tanpa menyalin data, dan menghapus kartu Gemini/AI Studio **tidak pernah** menghapus folder Flow.
- **ChatGPT, Claude, Dola, Leonardo, Migoo**: Kamu bisa klik **`Bulk Add Profile`** di header service tersebut untuk membuat banyak profil sekaligus yang meminjam sesi Google Flow, lalu otomatis mengklik *Continue with Google*.
