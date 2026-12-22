# Excel to Google Form Automation

Python menyiapkan data dari workbook Excel menjadi JSON lokal berdasarkan skema. Extension Manifest V3 di Google Chrome memeriksa akun dan struktur Google Form, menampilkan preview, lalu mengisi dan mengirim hanya setelah konfirmasi operator. Alur ini generik: dataset Excel, pertanyaan form, tipe kontrol, dan aturan field diatur melalui file skema.

## Quick Start

### 1. Siapkan Python

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

Untuk menjalankan tes browser, pasang dependensi pengembangan:

```bash
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m playwright install chromium
```

### 2. Buat skema form

Salin contoh skema lalu sesuaikan dengan Excel dan Google Form Anda:

```bash
cp form_schema.example.json form_schema.local.json
```

File skema memiliki struktur:

- `version`: harus `1`.
- `name`: nama template (opsional).
- `collect_email`: boolean, default `true`. Jika `true`, extension wajib memeriksa dan mencentang checkbox rekam email. Jika `false`, checkbox tersebut dilewati dan akun tidak wajib dikumpulkan.
- `require_exact_question_count`: boolean, default `true`. Jika `true`, jumlah pertanyaan di Google Form harus sama dengan `fields.length`.
- `fields`: daftar field, masing-masing berisi:
  - `key`: identifier unik untuk nilai di JSON.
  - `label`: label singkat untuk preview dan log.
  - `question`: judul pertanyaan persis di Google Form.
  - `question_aliases`: variasi judul pertanyaan (opsional).
  - `headers`: alias header Excel (opsional bila `fixed_value` diisi).
  - `control`: `text`, `textarea`, `radio`, atau `checkbox`.
  - `value_type`: `text` (default) atau `identifier`.
  - `required`: boolean, default `true`; jika `false`, nilai kosong `""` diperbolehkan.
  - `fixed_value`: nilai tetap (opsional); field tidak dibaca dari Excel.

`form_schema.local.json` dan file `*.local.*` lain diabaikan Git.

### 3. Buat konfigurasi form lokal

```bash
cp chrome-extension/config.example.mjs chrome-extension/config.local.mjs
```

Isi `FORM_ID` dan `FORM_URL` dengan ID dan URL Google Form target. File ini juga diabaikan Git.

### 4. Validasi Excel dan ekspor JSON

```bash
.venv/bin/python main.py data.xlsx --list-sheets
.venv/bin/python main.py data.xlsx --schema form_schema.local.json \
  --sheet Sheet1 --header-row 1 --rows 2:100 --export-json
```

`--schema` memakai `form_schema.local.json` secara default. Jika file skema tidak ditemukan atau tidak valid, perintah berhenti dan menampilkan arahan untuk menyalin `form_schema.example.json`. `--rows` mencakup kedua batas dan `--header-row` default `1`. Hilangkan `--export-json` untuk validasi saja.

Python mencocokkan header Excel berdasarkan nama, bukan posisi kolom. Kapitalisasi dan tanda baca umum dinormalisasi. Header dicocokkan terhadap `headers`, `label`, dan `question` setiap field yang tidak memiliki `fixed_value`. Header yang hilang atau ambigu menghentikan proses. Field dengan `fixed_value` tidak memerlukan header Excel.

Aturan nilai:

- `value_type: "identifier"`: nilai teks tidak boleh memakai notasi ilmiah. Nilai numerik Excel diterima hanya jika bilangan bulat nonnegatif maksimal 15 digit dengan format `General` atau format nol seperti `000000`.
- `value_type: "text"`: nilai harus berupa teks, bukan angka, formula, atau error Excel.
- `required: false`: sel kosong menjadi string kosong.
- Formula, error Excel, karakter kontrol, dan format angka yang tidak didukung ditolak.

Keluaran:

- `results.csv`: laporan validasi berisi status `ready`, `duplicate`, `invalid`, atau `blank`.
- `prepared_data.json`: hanya baris siap, dengan `version: 3`, `sheet`, `range`, `schema` (metadata bersih untuk extension), dan `rows` berisi `row` serta `values` per `key`. Jika ada baris tidak valid, ekspor dibatalkan dan file JSON sebelumnya tidak berubah.

### 5. Pasang extension di Chrome

1. Buka `chrome://extensions`, aktifkan **Developer mode**, lalu klik **Load unpacked** dan pilih folder `chrome-extension` yang berisi `manifest.json`.
2. Jika Chrome di Windows tidak dapat membuka folder proyek di WSL, salin folder `chrome-extension` ke folder lokal Windows lalu pilih salinan tersebut. Dari terminal WSL di folder proyek, `explorer.exe .` dapat membuka folder induk.
3. Buka `FORM_URL` di Chrome, login dengan akun yang sesuai, lalu pastikan akun yang benar tampil di form.
4. Saat tab form aktif, klik ikon extension di toolbar. Panel terbuka dan siap menerima `prepared_data.json`.

Extension hanya meminta izin `activeTab`, `scripting`, dan `storage`. Akses tab diberikan oleh klik toolbar. Extension tidak membaca password, cookie, atau token autentikasi. File impor dan preview berada di memori panel; catatan hasil dan penanda duplikat tersimpan di `chrome.storage.local` dan tidak disinkronkan. Simpan JSON lokal karena berisi nilai ID utuh.

## Dry Run, Test Auto-fill, Start, dan Resume

1. Impor `prepared_data.json`, pilih rentang baris, lalu klik **Dry Run**. Dry Run memeriksa URL form, akun (jika diwajibkan), pertanyaan, dan kontrol sesuai skema tanpa mengisi atau mengirim.
2. Untuk mencoba satu baris tanpa mengirim, pilih baris awal dan akhir yang sama, jalankan **Dry Run**, lalu klik **Test Auto-fill**. Tab form diaktifkan sementara selama pengisian agar perubahan opsi yang ditunda `requestAnimationFrame` langsung diproses Google Forms, lalu fokus dikembalikan ke panel. Muat ulang tab form sebelum menjalankan Dry Run lagi.
3. Untuk pengiriman, pastikan izin pemilik form, centang konfirmasi, klik **Start**, lalu ketik `KIRIM N` sesuai jumlah respons. Untuk percobaan pertama, gunakan satu baris.
4. **Stop** menghentikan batch sebelum baris berikutnya dan tetap memeriksa respons yang sedang dikirim.
5. Untuk **Resume**, buka lagi tab form dengan akun yang sama, impor ulang JSON yang sama bila panel ditutup, pilih rentang yang sama, jalankan **Dry Run**, lalu konfirmasi lagi. Baris dengan kombinasi nilai yang sudah terkonfirmasi dilewati dalam profil Chrome yang sama.
6. **Ekspor hasil CSV** mengunduh `submission_results.csv` berisi nomor baris, sheet, waktu, status, dan sidik data tanpa nilai jawaban.

Extension mengisi semua field sesuai skema:

- `text` dan `textarea` diisi nilainya; textarea opsional kosong dipastikan tidak berstatus wajib.
- `radio` dan `checkbox` dicari berdasarkan label atau teks opsi yang cocok dengan nilai target.
- Checkbox rekam email hanya diperiksa jika `collect_email` bernilai `true`.
- Jumlah pertanyaan diperiksa hanya jika `require_exact_question_count` bernilai `true`.

Reliabilitas yang dipertahankan:

- Tidak ada pemaksaan atribut `aria-checked` dan tidak ada blind retry.
- Setiap interaksi diverifikasi dengan polling terbatas 3 detik. Untuk opsi radio/checkbox ada jendela konfirmasi 300 ms agar toggle yang dibatalkan re-render terdeteksi.
- Field yang belum sesuai diperbaiki berurutan: klik kontrol, aktivasi label terkait, lalu tombol Spasi sebagai jalur keyboard. Opsi yang sudah terpilih tidak diklik lagi.
- Validasi ketat dilakukan sebelum tombol Submit diklik. Jika gagal sebelum klik, status baris menjadi `failed_before_submit`.
- Jika klik mungkin terjadi tetapi penerimaan tidak dapat dipastikan, status menjadi `pending` dan baris tidak dikirim ulang otomatis. Periksa bukti penerimaan atau catatan pemilik form sebelum memilih **Tandai terkirim** atau **Tandai belum terkirim**.
- Hanya satu batch dapat berjalan pada satu waktu per profil Chrome (`navigator.locks`).
- Setelah respons terkirim, extension mengikuti tautan **Submit another response** bila tersedia dan memverifikasi akun serta kontrol pada dokumen baru. Jika tautan tidak valid, verifikasi/login diperlukan, atau halaman penerimaan tidak dikenali, batch berhenti.

Untuk investigasi, cari `[gform-submit]` di Console DevTools tab form dan panel, dan `[gform-autofill]` untuk Test Auto-fill. Log tidak memuat alamat email, ID, atau isi jawaban. Status `pending` dari sesi lama tidak direklasifikasi otomatis.

## Pengujian Lokal

```bash
.venv/bin/python -m unittest discover -v
```

Tes Python membuat workbook sintetis dan menjalankan extension pada Google Form sintetis dengan jaringan HTTP/HTTPS diarahkan ke fixture lokal atau diblokir. Chromium Playwright hanya dipakai untuk tes browser lokal. `form_config.py` membaca `chrome-extension/config.local.mjs` untuk tes browser.

Tes JavaScript membutuhkan Node.js 22+:

```text
node --test test_extension.mjs
```

Jika Node Windows tidak dapat membaca path WSL, salin `test_extension.mjs` dan folder `chrome-extension` ke satu folder lokal Windows lalu jalankan perintah dari sana. Tes browser dan JavaScript mencakup `collect_email` `true`/`false`, kontrol `text`/`textarea`/`radio`/`checkbox`, validasi skema, dan regresi fokus tab.
