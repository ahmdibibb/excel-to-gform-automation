# Input rekap apartemen dari Excel

Python menyiapkan data di WSL. Extension Manifest V3 di Google Chrome Windows memeriksa akun dan form, menampilkan preview, serta mengirim data hanya setelah konfirmasi operator. `setup_login.py` adalah skrip lama dan tidak diperlukan untuk alur ini.

## 1. Siapkan data di WSL

Gunakan `.venv` yang sudah ada. Excel dibuka hanya untuk dibaca.

```bash
cd ~/gform-automation
.venv/bin/python main.py "data buat ibib.xlsx" --list-sheets
.venv/bin/python main.py "data buat ibib.xlsx" --sheet Sheet1 --header-row 1 --rows 2:11 --export-json
```

`--rows` mencakup kedua batas. `--header-row` memakai baris 1 secara default. Untuk memvalidasi tanpa membuat JSON, hilangkan `--export-json`. Ganti nama file, sheet, dan rentang jika workbook berubah.

| Kolom pada file saat ini | Header saat ini | Pertanyaan Google Form |
|---|---|---|
| B | Norek / Nomen Meter Induk | NOREK / NOMEN Induk Apartemen |
| C | Nama Calon Pelanggan | Nama Unit Apartemen yang Di-input |
| D | ORDER 1 | ORDER 1 / CASE ID |
| E | PERSON ID | PERSON ID |
| F | NOREK | NOMEN / NOREK Unit Apartemen |

Python mencari header berdasarkan namanya, tidak berdasarkan posisi kolom. Kapitalisasi dan tanda baca umum diabaikan. Header yang hilang atau cocok di lebih dari satu kolom membuat proses berhenti. Jika kolom bergeser, kunci B–F di JSON tetap menunjukkan lima field di atas.

- Simpan ID panjang dan ID berawalan nol sebagai teks. ID numerik dengan format `General` atau deretan nol seperti `000000` diterima jika berupa bilangan bulat nonnegatif dengan maksimal 15 digit angka tersimpan. Digit yang sudah dibulatkan atau hilang di Excel tidak bisa dipulihkan.
- Kelima field wajib terisi. Gunakan `0` secara eksplisit jika PERSON ID atau NOREK unit belum tersedia. Formula, error Excel, format angka yang tidak didukung, dan notasi ilmiah untuk ID ditolak.
- `results.csv` adalah laporan validasi (`ready`, `duplicate`, `invalid`, `blank`). `prepared_data.json` berisi nilai asli dari baris siap saja. Jika ada baris tidak valid, ekspor gagal dan JSON sebelumnya tetap ada. Impor hanya JSON yang baru berhasil diekspor untuk rentang yang dipilih.

## 2. Pasang extension di Chrome Windows

1. Buka Windows File Explorer dan tempel path ini di bilah alamat:
   ```text
   \\wsl.localhost\Ubuntu-22.04\home\ahmad\gform-automation\chrome-extension
   ```
   Dari terminal WSL di folder proyek, `explorer.exe .` juga membuka folder induknya. Jika pemilih folder Chrome tidak dapat membuka path WSL, salin folder `chrome-extension` ke folder lokal Windows dan gunakan salinan itu.
2. Buka `chrome://extensions`, aktifkan **Developer mode**, lalu klik **Load unpacked**. Pilih folder `chrome-extension` yang langsung berisi `manifest.json`.
3. Buka `FORM_URL` dari `chrome-extension/config.local.mjs` di Chrome. Jika file lokal tersebut belum ada, salin `chrome-extension/config.example.mjs` menjadi `chrome-extension/config.local.mjs`, lalu isi `FORM_ID` dan `FORM_URL` dengan form target. Login atau ganti akun lewat antarmuka Google, lalu pastikan akun yang benar muncul di form.
4. Saat tab form aktif, klik ikon extension di toolbar untuk membuka panel. Impor `prepared_data.json` dari folder induk proyek. Jika Anda mengganti akun, kembali ke tab form dan buka panel lagi untuk memeriksa izin tab dan akun.

Extension meminta `activeTab`, `scripting`, dan `storage`. Akses tab diberikan oleh tindakan klik pada toolbar. Extension membaca alamat email yang ditampilkan di form; extension tidak membaca password, cookie, atau token autentikasi. File impor dan preview berada di memori panel. Catatan hasil dan penanda duplikat tersimpan di `chrome.storage.local`, tidak disinkronkan ke layanan lain. Simpan JSON lokal karena file itu berisi ID utuh.

## 3. Dry Run, pengiriman, dan Resume

1. Pilih rentang di panel. **Dry Run** memeriksa URL, akun, dan locator tanpa mengisi kolom, mencentang pilihan di form, atau mengirim respons.
2. Setelah pengguna menyetujui pengiriman dan izin pemilik form dipastikan, coba satu baris terlebih dahulu. Pilih baris awal dan akhir yang sama, jalankan Dry Run lagi, centang izin, lalu klik **Start** dan ketik konfirmasi yang menampilkan akun serta jumlah respons. Untuk pengiriman bulk, pilih rentang baru dan lakukan konfirmasi terpisah.
3. Extension mengisi lima jawaban, memilih **Tidak**, mengosongkan kedua keterangan error, dan memakai email akun Google yang aktif di form. Sebelum mengisi atau mengirim, extension mengaktifkan tab form agar Google Forms langsung memproses perubahan DOM yang ditunda `requestAnimationFrame` selama tab background, lalu mengembalikan fokus ke tab panel setelah selesai, dijeda, atau gagal. **Stop** menghentikan batch sebelum baris berikutnya dan tetap memeriksa hasil respons yang sedang dikirim.
4. Untuk **Resume**, buka lagi tab form, pakai akun yang sama, impor ulang JSON yang sama jika panel ditutup, dan pilih rentang yang sama. Jalankan Dry Run dan konfirmasi lagi. Respons dengan kombinasi lima nilai identik yang sudah terkonfirmasi dilewati dalam profil Chrome yang sama.
5. Jika Google meminta verifikasi, mencabut akses, atau tidak menampilkan halaman penerimaan yang dikenali, batch berhenti. Status `pending` memblokir kombinasi lima nilai yang sama, meskipun nomor barisnya berbeda. Untuk memproses data lain, pilih rentang baru, jalankan Dry Run, dan konfirmasi lagi. Hanya satu batch dapat berjalan pada satu waktu di profil Chrome yang sama. Periksa bukti penerimaan atau catatan pemilik form sebelum memilih **Tandai terkirim** atau **Tandai belum terkirim**.

**Ekspor hasil CSV** mengunduh `submission_results.csv` dengan nomor baris, sheet, waktu, status, dan sidik data, tanpa isi ID. Catatan duplikat berlaku untuk respons yang dicatat extension ini. Penghapusan penyimpanan, pemindahan ke profil Chrome lain, atau pemasangan sebagai extension dengan ID baru tidak membawa catatan lama.

Untuk investigasi, cari `[gform-submit]` di Console DevTools pada tab form dan panel extension. Aktifkan **Preserve log** pada tab form jika perlu mengikuti navigasi. Log membedakan validasi yang berhenti sebelum klik, klik yang teramati, perpindahan halaman, dan konfirmasi penerimaan. Log tidak berisi alamat email, ID, atau isi jawaban. Klik yang teramati belum membuktikan respons diterima. Untuk percobaan lama berstatus `pending`, gunakan catatan respons pemilik form untuk memastikan hasil sebelum mencoba lagi.

`field-check` di tab form menunjukkan field, nomor upaya, jenis interaksi, `elapsedMs`, `interactions`, `reverted`, dan hasil pembacaan sebelum serta sesudah pengisian. Untuk checkbox dan radio, log juga menunjukkan `ariaCheckedBefore`, `ariaCheckedAfter`, dan `transitions` (waktu, state, `ariaChecked`, `sameControl`, `replaced`). Setiap upaya memakai polling terbatas 3 detik sebelum dinyatakan gagal; tidak ada atribut `aria-checked` yang diubah paksa. Extension memeriksa ulang semua field dan mencoba memperbaiki field yang belum sesuai: klik kontrol, aktivasi label terkait, lalu tombol Spasi sebagai jalur keyboard, masing-masing terverifikasi. Field yang sudah terpilih tidak diklik lagi. `field-validation-failed` menunjukkan field yang masih bermasalah; dalam kondisi itu, Submit tidak diklik.

Untuk mendiagnosis satu baris pada form asli tanpa mengirim, pilih nomor yang sama di **Baris awal** dan **Baris akhir**, jalankan **Dry Run**, lalu klik **Test Auto-fill**. Tab form diaktifkan sementara selama pengisian dan fokus dikembalikan ke panel sesudahnya. Panel menampilkan hasil verifikasi. Di Console DevTools **tab form**, filter `[gform-autofill]`: `form-settled` mencatat jeda DOM tenang sebelum pengisian, `option-click` mencatat tiap event klik yang teramati (`target`, `detail`, `forwarded`) untuk satu aktivasi, `option-transition` mencatat perubahan state/waktu/`ariaChecked`/`sameControl`/`replaced` selama polling, `field-result` merangkum satu field (termasuk `elapsedMs` dan `interactions`), dan `final` mencatat hasil tiap field tanpa nilai jawaban. Mode ini tidak menjalankan Submit atau menulis riwayat pengiriman. Google dapat menyimpan isian sebagai draf, jadi gunakan hanya data yang memang boleh dipakai pada form tersebut. Muat ulang tab form sebelum menjalankan Dry Run lagi; mode pengujian memblokir interaksi Submit pada dokumen yang dipakai untuk tes.

Bagian **4. Diagnostic Mode (sementara)** menyediakan alat bantu tanpa Console. Tombol **Probe Sekarang** membandingkan pembacaan checkbox di isolated world dan MAIN world serta memverifikasi `tabId`, `documentId`, `frameId`, dan execution context. **Bandingkan Aktif vs Background** memindahkan fokus antara tab form dan panel, mengambil probe read-only pada kedua kondisi, lalu mengembalikan fokus semula. **Mulai Rekam Diagnostik** memasang `MutationObserver` pasif di kedua world; jalankan **Test Auto-fill** saat rekaman aktif agar snapshot sebelum, perubahan selama, dan snapshot sesudah tercatat, lalu klik **Hentikan Rekam** untuk mengambil timeline perubahan DOM. Tanpa rekaman aktif, alur Test Auto-fill tidak berubah. **Ekspor Diagnostic JSON** mengunduh `gform-diagnostic.json`. Mode ini hanya membaca DOM, tidak mengisi form, tidak menekan Submit, tidak menulis `chrome.storage.local`, dan menyaring email, data pelanggan, cookie, token, serta kredensial dari JSON. Setelah Test Auto-fill, muat ulang tab form sebelum menjalankan Dry Run lagi; Diagnostic Mode tetap dapat membaca dokumen yang sama.

Status `failed_before_submit` berarti extension dapat memastikan tombol Submit belum dipanggil. Setelah penyebabnya diperbaiki, jalankan Dry Run dan gunakan **Resume** untuk memproses ulang rentang yang dijeda. Jika klik mungkin sudah terjadi dan penerimaan belum terkonfirmasi, status tetap `pending` dan extension tidak mencoba ulang. Pembaruan extension tidak mereklasifikasi catatan `pending` dari versi sebelumnya.

Saat berpindah ke respons berikutnya, extension menunggu navigasi dan memeriksa akun serta kontrol pada dokumen baru hingga batas 12 detik. Setelah **Reload** extension di Chrome Windows, buka lagi panel dari tab form, impor JSON, dan ulangi Dry Run pada rentang yang sama. Baris terkonfirmasi akan dilewati. Jika pengiriman sudah disetujui, gunakan **Resume** dan pantau `[gform-submit]` di Console panel: `next-row-start`, `navigation-start`, `navigation-complete`, `content-script-ready`, `account-check`, `form-controls-check`, lalu `form-ready` atau `readiness-timeout`.

Extension mengikuti tautan **Submit another response** dari halaman konfirmasi pada tab yang sama. Jika tautan yang valid tidak tersedia, buka respons baru secara manual. Jika Google meminta login lagi, batch berhenti. Selesaikan login sendiri di Google dengan akun yang sama, kembali ke form, lalu buka kembali panel dari toolbar jika izin tab sebelumnya hilang. Impor kembali JSON yang sama bila perlu, pilih rentang yang sama, lalu jalankan **Dry Run → Resume** dan konfirmasi lagi. Resume memerlukan akun awal dan melewati baris yang sudah terkonfirmasi.

## 4. Pengujian lokal

```bash
.venv/bin/python -m unittest discover -v
```

Tes Python membuat workbook sintetis. Tes browser menjalankan extension pada form sintetis dengan jaringan HTTP/HTTPS diarahkan ke fixture lokal atau diblokir. Chromium Playwright dipakai sebagai alat pengujian lokal saja.

Tes JavaScript bisa dijalankan dengan Node.js 22+:

```text
node --test test_extension.mjs
```

Jalankan dari folder proyek jika tersedia Node di WSL. Jika Node Windows tidak menerima path WSL, salin `test_extension.mjs` dan folder `chrome-extension` ke satu folder lokal Windows, lalu jalankan perintah dari sana.
