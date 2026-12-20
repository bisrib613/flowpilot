// Panel in Bahasa Malaysia: when the user picks Bahasa Malaysia (Pengaturan / setup "Pasar & bahasa"), every screen,
// dialog and message of the panel is shown in Malay. The panel is written in Indonesian; the words that differ are
// swapped here, just before the HTML goes on the page. What the user typed (textarea, input values) and the data
// attributes are never touched. Words that both languages share are left out on purpose (a product name like
// "mesin basuh" or "jam dinding" stays as it is).

// phrases first (longest wins), then single words. Keys are lower case.
const PHRASES = [
  ['tidak bisa', 'tidak boleh'], ['tak bisa', 'tak boleh'], ['bisa dipakai', 'boleh digunakan'], ['kirim ke hp', 'hantar ke telefon'],
  ['keranjang kuning', 'bakul kuning'], ['kata sandi', 'kata laluan'], ['mesin generate', 'enjin jana'], ['link affiliate', 'pautan affiliate'],
  ['link produk', 'pautan produk'], ['hari ini', 'hari ini'], ['coba lagi', 'cuba lagi'], ['sebentar lagi', 'sebentar lagi'],
  ['buat ulang', 'buat semula'], ['ulang gambar', 'ulang gambar'], ['sudah login', 'sudah log masuk'], ['belum login', 'belum log masuk'],
  ['log dukungan', 'log sokongan'], ['jenis video', 'jenis video'], ['tanpa api key', 'tanpa API key'], ['pakai daftar ini', 'guna senarai ini'],
  ['mulai pembuatan', 'mula penjanaan'], ['lanjutkan proses', 'teruskan proses'], ['lanjutkan proyek ini', 'teruskan projek ini'],
  ['naskah siap', 'skrip siap'], ['cari produk', 'cari produk'], ['stok video sendiri', 'stok video sendiri']
];
const WORDS = {
  bisa: 'boleh', mau: 'mahu', pribadi: 'peribadi', pencarian: 'carian', mengurutkan: 'menyusun', diurutkan: 'disusun', urutkan: 'susun', bisnis: 'perniagaan', opsional: 'pilihan', kasus: 'kes', pengelolaan: 'pengurusan', kelola: 'urus', nomor: 'nombor', pertanyaan: 'soalan', mengerti: 'faham', paham: 'faham', dipisah: 'dipisahkan', kualitasnya: 'kualitinya', tindakan: 'tindakan', persen: 'peratus', koneksi: 'sambungan', jaringan: 'rangkaian', berlangganan: 'melanggan', pembelian: 'pembelian', sebaiknya: 'lebih baik', hasilkan: 'jana', menghasilkan: 'menjana', dihasilkan: 'dijana', pengaturan: 'tetapan', setelan: 'tetapan', proyek: 'projek', proyeknya: 'projeknya', kualitas: 'kualiti', otomatis: 'automatik',
  musik: 'muzik', naskah: 'skrip', naskahnya: 'skripnya', akun: 'akaun', akunmu: 'akaun anda', akunnya: 'akaunnya', kamu: 'anda', cek: 'semak', dicek: 'disemak',
  mengecek: 'menyemak', periksa: 'semak', memeriksa: 'menyemak', diperiksa: 'disemak', unduh: 'muat turun', diunduh: 'dimuat turun', mengunduh: 'memuat turun',
  unggah: 'muat naik', diunggah: 'dimuat naik', mengunggah: 'memuat naik', upload: 'muat naik', diupload: 'dimuat naik', mengupload: 'memuat naik',
  kirim: 'hantar', dikirim: 'dihantar', mengirim: 'menghantar', terkirim: 'dihantar', pengiriman: 'penghantaran', hapus: 'padam', dihapus: 'dipadam',
  menghapus: 'memadam', terhapus: 'terpadam', tempel: 'tampal', ditempel: 'ditampal', menempel: 'menampal', jadwal: 'jadual', jadwalkan: 'jadualkan',
  dijadwalkan: 'dijadualkan', terjadwal: 'terjadual', menjadwalkan: 'menjadualkan', menit: 'minit', detik: 'saat', dtk: 'saat', layar: 'skrin',
  lanjutkan: 'teruskan', lanjut: 'seterusnya', berikutnya: 'seterusnya', mulai: 'mula', dimulai: 'dimulakan', memulai: 'memulakan', berhasil: 'berjaya',
  izin: 'kebenaran', izinkan: 'benarkan', diizinkan: 'dibenarkan', mengizinkan: 'membenarkan', hubungkan: 'sambungkan', terhubung: 'bersambung',
  menghubungkan: 'menyambungkan', dihubungkan: 'disambungkan', tampil: 'dipaparkan', tampilkan: 'paparkan', menampilkan: 'memaparkan', ditampilkan: 'dipaparkan',
  coba: 'cuba', dicoba: 'dicuba', mencoba: 'mencuba', ganti: 'tukar', diganti: 'ditukar', mengganti: 'menukar', pakai: 'guna', dipakai: 'digunakan',
  memakai: 'menggunakan', terpakai: 'digunakan', pemakaian: 'penggunaan', butuh: 'perlu', membutuhkan: 'memerlukan', saja: 'sahaja', dulu: 'dahulu',
  karena: 'kerana', ketik: 'taip', diketik: 'ditaip', mengetik: 'menaip', ketikan: 'taipan', centang: 'tanda', dicentang: 'ditanda', mencentang: 'menanda',
  nyalakan: 'hidupkan', dinyalakan: 'dihidupkan', menyala: 'hidup', nyala: 'hidup', tombol: 'butang', tayang: 'siar', ditayangkan: 'disiarkan',
  menayangkan: 'menyiarkan', diposting: 'disiarkan', postingan: 'siaran', saldo: 'baki', lisensi: 'lesen', email: 'e-mel', ekstensi: 'sambungan',
  situs: 'laman', verifikasi: 'pengesahan', konfirmasi: 'pengesahan', dukungan: 'sokongan', riwayat: 'sejarah', penyimpanan: 'storan', bicara: 'bercakap',
  berbicara: 'bercakap', judul: 'tajuk', kalimat: 'ayat', toko: 'kedai', keranjang: 'bakul', besok: 'esok', waktu: 'masa', langsung: 'terus',
  ukuran: 'saiz', misalnya: 'contohnya', perbaiki: 'betulkan', diperbaiki: 'dibetulkan', memperbaiki: 'membetulkan', benar: 'betul', hp: 'telefon',
  ponsel: 'telefon', tiap: 'setiap', tetap: 'kekal', terpisah: 'berasingan', durasi: 'tempoh', batas: 'had', riset: 'penyelidikan', tes: 'ujian',
  link: 'pautan', tautan: 'pautan', pasar: 'pasaran', paket: 'pakej', rekomendasi: 'cadangan', sarankan: 'cadangkan', acak: 'rawak',
  setelah: 'selepas', sesudah: 'selepas', sampai: 'sehingga', tanggal: 'tarikh', kemarin: 'semalam', bagikan: 'kongsi', dibagikan: 'dikongsi',
  stiker: 'pelekat', gratis: 'percuma', aman: 'selamat', peringatan: 'amaran', pesan: 'mesej', solusi: 'penyelesaian', berkas: 'fail', file: 'fail',
  karakter: 'watak', penanya: 'penyoal', dirapikan: 'dikemaskan', kurangi: 'kurangkan', antrean: 'giliran', antre: 'giliran', pelan: 'perlahan',
  mohon: 'sila', silakan: 'sila', uang: 'wang', terbaca: 'dapat dibaca', ditolak: 'ditolak', berhenti: 'berhenti', dihentikan: 'dihentikan',
  gabung: 'gabung', digabung: 'digabungkan', sekarang: 'sekarang', bulan: 'bulan', minggu: 'minggu', profil: 'profil', kustom: 'tersuai',
  kanal: 'saluran', tutup: 'tutup', jeda: 'jeda', dijeda: 'dijeda', masuk: 'masuk', keluar: 'keluar', daftar: 'senarai', bawaan: 'lalai',
  sebelumnya: 'sebelumnya', kembali: 'kembali', tersedia: 'tersedia', lengkap: 'lengkap', selesai: 'selesai', gagal: 'gagal', terlihat: 'kelihatan',
  lihat: 'lihat', ubah: 'ubah', diubah: 'diubah', sembunyikan: 'sembunyikan', mengikuti: 'mengikut', sesuai: 'mengikut', bahasa: 'bahasa',
  cepat: 'pantas', lambat: 'perlahan', jangan: 'jangan', harus: 'mesti', wajib: 'wajib', pilihan: 'pilihan', ambil: 'ambil', belakang: 'belakang',
  pembuatan: 'penjanaan', membuat: 'membuat', dibuat: 'dibuat', proses: 'proses', diproses: 'diproses', telepon: 'telefon', sedikit: 'sedikit',
  kosongkan: 'kosongkan', isian: 'isian', petunjuk: 'panduan', panduan: 'panduan', bantuan: 'bantuan', unggahan: 'muat naik', diunduhnya: 'dimuat turunnya',
  bertambah: 'bertambah', ikon: 'ikon', kolom: 'ruangan', baris: 'baris', huruf: 'huruf', dibaca: 'dibaca', membaca: 'membaca', menulis: 'menulis'
};
// identical words are dropped from the map (nothing to swap)
for (const k of Object.keys(WORDS)) if (WORDS[k] === k) delete WORDS[k];
const MAP = new Map([...PHRASES.filter(([a, b]) => a !== b), ...Object.entries(WORDS)]);
const KEYS = [...MAP.keys()].sort((a, z) => z.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
const RE = new RegExp('(?<![\\p{L}\\p{N}_-])(' + KEYS.join('|') + ')(?![\\p{L}\\p{N}_])', 'giu');

/** The same capitals as the word it replaces: ALL CAPS, First capital, or lower case. */
function caseLike(src, out) {
  if (src.length > 3 && src === src.toUpperCase() && src !== src.toLowerCase()) return out.toUpperCase();
  if (src[0] !== src[0].toLowerCase()) return out[0].toUpperCase() + out.slice(1);
  return out;
}
/** Plain text in Malay. */
export function toMalay(text) {
  return String(text).replace(RE, (m) => { const out = MAP.get(m.toLowerCase().replace(/\s+/g, ' ')); return out ? caseLike(m, out) : m; });
}
const ATTR = /\b(placeholder|title|aria-label|alt)="([^"]*)"/g;
/** HTML in Malay: text between tags and the readable attributes; textarea / script / style contents and every other
 * attribute (value, data-*) stay as they are. */
export function htmlToMalay(html) {
  return String(html).split(/(<textarea\b[\s\S]*?<\/textarea>|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<[^>]+>)/i).map((part, i) => {
    if (!(i % 2)) return toMalay(part);
    if (/^<textarea\b/i.test(part)) { const end = part.indexOf('>') + 1; return part.slice(0, end).replace(ATTR, (m, a, v) => a + '="' + toMalay(v) + '"') + part.slice(end); }
    if (/^<(script|style)\b/i.test(part)) return part;
    return part.replace(ATTR, (m, a, v) => a + '="' + toMalay(v) + '"');
  }).join('');
}
/** The panel shows Malay when the user's language is Bahasa Malaysia. */
export const isMalay = (s) => !!s && s.language === 'Malaysia';
