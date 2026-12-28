<p align="center">🌐 <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.de.md">Deutsch</a> · <b>Bahasa Indonesia</b> · <a href="README.ja.md">日本語</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.ru.md">Русский</a></p>

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/readme/hero-dark.webp"><img src="docs/readme/hero-light.webp" alt="Halaman utama FileHop: judul 'Konversi apa saja, dan tidak ada yang keluar dari perangkat ini' di samping area lepas berkas" width="100%"></picture></p>

<p align="center"><b>Berkas apa pun, format apa pun, di perangkatmu.</b><br>FileHop mengonversi gambar, PDF, tabel, teks, dan arsip di browsermu. Tidak ada yang diunggah, kecuali satu hal opsional yang kamu mulai sendiri (lihat di bawah).</p>

<p align="center">
  <a href="https://file.hel.ink"><b>Coba online</b></a> ·
  <a href="#jalankan-sendiri">Jalankan sendiri</a> ·
  <a href="#apa-yang-bisa-dikonversi">Apa yang bisa dikonversi</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="docs/DEPLOY.md">Deploy</a> ·
  <a href="docs/TESTING.md">Pengujian</a> ·
  <a href="CHANGELOG.md">Catatan perubahan</a>
</p>

<p align="center"><sub>Satu binary Go · konversi berjalan di tab browser · 9 bahasa · tanpa iklan, tanpa pelacak · gratis dan open source (MIT)</sub></p>

> [!IMPORTANT]
> FileHop tidak punya tombol unggah karena memang tidak ada unggahan. Berkas dibuka lewat File API browser, dikonversi di dalam tab dengan CPU-mu sendiri, lalu dikembalikan sebagai unduhan. Server hanya mengirim aplikasinya dan, kalau kamu masuk, menyimpan sesi HOP ID-mu. Server tidak pernah menerima berkas, dengan satu pengecualian: kalau pemilik server mengaktifkan "Simpan ke PixelHop" dan kamu sudah masuk, sebuah tombol di gambar atau PDF yang sudah jadi mengirim satu hasil itu lewat server ke pustaka PixelHop-mu setelah kamu menyetujuinya (halamannya menjelaskan ini di tempat yang sama). FileHop tidak menyimpannya.

FileHop adalah pengonversi berkas yang bisa kamu jalankan sendiri. Taruh berkas di halaman, pilih format di setiap kartu (atau satu untuk seluruh grup), tekan Konversi, lalu unduh. Cocok untuk kamu yang:

- butuh PNG jadi WebP, hasil pindaian jadi PDF, atau PDF dipecah per halaman, tanpa harus menyerahkan berkasnya ke situs web,
- ingin mengubah CSV jadi JSON atau YAML (dan sebaliknya) tanpa membuka spreadsheet,
- ingin melihat isi ZIP, atau mengecek SHA-256 sebuah berkas, di komputer yang tidak boleh dipasangi software,
- ingin memindahkan berkas dari satu perangkat ke perangkat lain tanpa mengunggahnya: buka "Kirim ke perangkat lain", lalu ketik kode enam angkanya di perangkat satunya.

Pasang dengan satu perintah. Skripnya memeriksa komputermu, mengajukan beberapa pertanyaan, dan bisa menghubungkan FileHop ke hub akun HOP ID:

```bash
curl -fsSL https://raw.githubusercontent.com/navi-crwn/FileHop/main/install.sh | bash
```

Dari hasil clone: `./install.sh`. Perbarui dengan `./update.sh` dan hapus dengan `./uninstall.sh`. Tambahkan `--yes` untuk menerima semua pilihan bawaan; `--help` menampilkan daftar opsinya. Kamu bisa menjalankan `install.sh` lagi kapan saja: hub, port, alamat, database, dan cara menjalankannya tetap sama, dan skrip bertanya dulu sebelum memulai dengan database kosong.

## Apa yang bisa dikonversi

| Kategori | Masuk | Keluar |
|---|---|---|
| Gambar | PNG, JPEG, WebP, AVIF\*, GIF, BMP, TIFF, ICO, SVG, HEIC, JPEG XL, RAW† | WebP, AVIF\*, JPEG, PNG, JPEG XL, GIF, PDF |
| PDF | PDF | digabung, dipecah (ZIP), diputar, pilih halaman; halaman → PNG/JPEG (ZIP) dan info dokumen (JSON), juga dari PDF yang memakai kata sandi |
| Data | CSV, TSV, JSON, YAML, XLSX | CSV, TSV, JSON, YAML |
| Teks | Markdown, HTML, teks biasa | HTML, Markdown, teks biasa |
| Arsip | ZIP, TAR, GZIP | ZIP (dikemas ulang), GZIP, daftar isi (JSON) |
| Apa saja | berkas apa pun | ZIP, GZIP, SHA-256, BLAKE3, MD5 |

\* Keluaran AVIF hanya ditawarkan jika encoder bawaan browser bisa menulisnya. Canvas diam-diam mengembalikan PNG kalau tidak bisa, jadi FileHop memeriksa hasilnya dan menyembunyikan format tujuan itu daripada memberimu berkas dengan label yang salah.

† RAW kamera (CR2, CR3, NEF, ARW, DNG, ORF, RW2, RAF, PEF, SRW) dikonversi dari pratinjau JPEG yang disimpan kamera di dalam berkas, bukan "dikembangkan" dari data sensor. HEIC dan JPEG XL dibaca mesin WebAssembly (libheif, libjxl) yang baru dimuat saat berkas seperti itu dijatuhkan; HEIC hanya dibaca, tidak pernah ditulis. Keluaran GIF hanya satu bingkai, maksimal 256 warna.

**Belum tersedia:** berkas Word, PowerPoint, dan OpenDocument, LaTeX, arsip RAR dan 7z, video dan audio.

Diuji pada 2026-12-28 di Chromium 159, Firefox 161, dan mesin WebKit 27.2 (masing-masing 36 konversi, semuanya lulus). Safari di Mac atau iPhone belum diuji. Rinciannya: [docs/TESTING.md](docs/TESTING.md).

## Apa yang dilihat server

- Berkas milik aplikasi itu sendiri (HTML, skrip, font). Setiap permintaan bersifat same-origin; halaman tidak memuat apa pun dari situs lain.
- Kalau kamu masuk dengan HOP ID: nomor HOP ID, nama, dan email-mu, serta satu cookie sesi. Keluar, atau dikeluarkan oleh hub, akan menghapus sesi tersebut.
- Tidak pernah berkas, nama berkas, atau hasil konversi, kecuali satu berkas yang kamu kirim sendiri dengan "Simpan ke PixelHop" (hanya kalau fitur itu aktif dan kamu sudah masuk): berkas itu ada di memori selama proses pengiriman, ditandatangani atas namamu, diteruskan ke PixelHop, lalu dilupakan. FileHop tidak pernah menulisnya ke disk atau ke log. (Baris permintaan ke PixelHop memuat nama berkas, karena nama itu bagian dari path yang ditandatangani; permintaan ke FileHop sendiri membawanya di header, bukan di alamat.)
- Di `/send` (berkas langsung dari satu perangkat ke perangkat lain): kode ruang enam angka yang berlaku sebentar, deskripsi sesi kedua perangkat selama beberapa detik saat mereka terhubung, dan alamat IP keduanya. Setelah itu kedua perangkat berbicara langsung tanpa server; berkas, nama, dan ukurannya tidak pernah sampai ke server. Berkas berjalan terenkripsi di antara kedua browser, dan FileHop tidak memindainya. Kamu bisa mengirim berkas sampai 2 GB, atau 4 GB kalau sudah masuk.

Halaman berjalan dalam mode cross-origin isolated (`Cross-Origin-Embedder-Policy: require-corp`) dengan Content Security Policy yang ketat: tanpa skrip inline, tanpa `eval`, tanpa host pihak ketiga.

## Jalankan sendiri

**Dengan installer** (lihat di atas): installer membangun aplikasi browser dengan Node 20.19+ dan server dengan Go 1.27+, atau memakai Docker, lalu menuliskan `.env`, `start.sh`, dan unit systemd untukmu.

**Secara manual:**

```bash
npm ci && npm run build        # aplikasi browser → web/dist
go build -o filehop ./cmd/filehop
FILEHOP_ADDR=127.0.0.1:8095 ./filehop
```

Pengaturan berupa variabel lingkungan, tercantum di [`deploy/filehop.env.example`](deploy/filehop.env.example). Tanpa `FILEHOP_SSO_URL`, FileHop berjalan tanpa akun sama sekali, dan itu sudah merupakan pengonversi yang lengkap. Dengan variabel itu, orang bisa masuk dengan HOP ID dari hub-mu (HEL.ink). [docs/DEPLOY.md](docs/DEPLOY.md) membahas nginx, systemd, dan hub.

**Untuk pengembangan:**

```bash
npm run dev          # http://localhost:5179, aplikasi browser saja (Vite)
npm run local        # http://localhost:8095, server Go + hub pengganti di :8097
```

`npm run local` menjalankan server sungguhan bersama `tools/hubstub`, pengganti kecil untuk hub HOP ID dan panel kontrol Imperium dengan format komunikasi yang sama, sehingga masuk, keluar, dan event akun bisa dicoba di satu mesin.

## FAQ

**Apakah berkasku dikirim ke mana-mana?** Tidak. Buka tab Network di developer tools browsermu saat konversi berjalan: yang terlihat hanya bagian aplikasi yang dimuat dari situs ini, tidak ada berkas yang keluar. Hanya "Simpan ke PixelHop" dan "Kirim ke perangkat lain" yang memindahkan berkas, itu pun hanya kalau kamu memakainya.

**Apakah aku perlu akun?** Tidak. Semua konversi berfungsi tanpa akun. HOP ID menambahkan dasbor, pengiriman berkas sampai 4 GB (tanpa akun 2 GB), dan "Simpan ke PixelHop" kalau fitur itu aktif.

**Seberapa besar berkas yang bisa diproses?** Sebesar yang diizinkan memori browsermu. FileHop memperkirakan memori yang dibutuhkan sebelum konversi dimulai. Kalau berkasnya terlalu besar, kartunya menyebutkan sampai ukuran berapa konversi itu bisa berjalan di browser ini. Checksum bisa dibuat untuk berkas berukuran berapa pun. Satu daftar memuat paling banyak 50 berkas.

**Kenapa AVIF tidak muncul di komputerku?** Browsermu tidak bisa menulis AVIF. FileHop hanya menawarkan format yang benar-benar bisa dihasilkannya.

**Apakah konversi aman untuk berkas yang tidak tepercaya?** FileHop menganggap setiap berkas berbahaya: arsip diukur sebelum atau selama dibongkar (zip bomb dan path `../` ditolak), SVG digambar lewat elemen gambar yang tidak pernah menjalankan skrip, dan PDF dibaca dengan pdf.js, yang tidak menjalankan JavaScript di dalam dokumen.

## Di balik layar

```
web/src/App.svelte (queue UI)
   └── Queue (web/src/lib/store/queue.svelte.ts)   $state array of $state jobs
         └── Pool (web/src/lib/core/pool.ts)       one Worker per slot, sized by the machine
               └── convert.worker.ts              runJob() → engines
                     ├── run/image.ts              canvas + createImageBitmap + pdf-lib, plus libheif / libjxl / UTIF (WebAssembly, on demand) and gifenc
                     ├── run/pdf.ts                pdf.js (read) + pdf-lib (write)
                     ├── run/data.ts               papaparse / yaml / read-excel-file, one table model
                     ├── run/text.ts               marked, and a DOM-free HTML → Markdown rule set
                     ├── run/archive.ts            fflate, with our own reader and writer for the ZIP directory and TAR (core/zip.ts)
                     └── run/hash.ts               hash-wasm, 8 MB chunks

cmd/filehop          the server: web/dist embedded, headers, HOP ID sign-in, /hop/*
internal/app         routes, sign-in, the HOP App Protocol handlers
internal/db          SQLite: accounts, sessions, handled event ids (no files)
internal/hop         HOP App Protocol v1, the same as NoteHop's
```

- **Jenis berkas ditentukan dari isinya.** Magic bytes dulu, ekstensi belakangan. JPEG yang diganti namanya menjadi `.txt` tetap bisa dibuka, dan kartunya menampilkan "Jenis tidak sesuai nama".
- **Satu tugas, satu worker.** Pool menyisakan satu core untuk halaman, turun ke 2 worker di ponsel dan perangkat bermemori kecil, dan bisa dikunci ke 1 di pengaturan.
- **Pekerjaan canvas pindah ke halaman kalau terpaksa.** SVG butuh `<img>`, dan browser tanpa `OffscreenCanvas` (Safari sebelum 16.4) tidak bisa menggambar di worker, jadi tugas-tugas itu memakai satu slot di main thread.
- **Tidak ada yang datang dari situs lain.** Konverternya sekitar 240 KB gzip dan halamannya 72 KB. Mesin yang lebih besar (PDF, HEIC, JPEG XL) dimuat dari server ini saat pertama kali ada berkas yang membutuhkannya.
- **`/send` bersifat peer to peer.** WebRTC data channel, satu kanal andal dan berurutan, pesan 16 KB dengan dua lapis backpressure, SHA-256 diperiksa sebelum berkas ditawarkan untuk disimpan, dan satu angka enam digit yang dibandingkan kedua orang (sudah dikunci sebelum handshake, jadi server perantara tidak bisa memilih sertifikat setelah melihat angka yang asli). Variabel lingkungan opsional: `FILEHOP_TRUST_PROXY=1` di belakang nginx, `FILEHOP_STUN_URLS` untuk STUN. Tanpa TURN: pasangan yang tidak bisa terhubung akan diberi tahu.
- **Untuk keluarga HOP:** `/hop/health`, `/hop/manifest`, `/hop/stats`, `/hop/users/{sub}`, dan `/hop/events` menjawab panggilan bertanda tangan dari panel kontrol Imperium dan hub.

Tipografi: Inter untuk teks, Instrument Serif miring untuk frasa aksen, JetBrains Mono untuk nama berkas dan hash, semuanya disertakan di `web/public/hop-fonts/`. Bahasa: `en, zh-CN, de, id, ja, pt-BR, es, fr, ru` di `web/src/lib/i18n/`; `npm run lint:i18n` menjaga semuanya tetap selaras.

## Keamanan, lisensi, dan riwayat

Laporkan kerentanan secara pribadi: [SECURITY.md](SECURITY.md). FileHop berlisensi MIT ([LICENSE](LICENSE)). Pustaka yang dipakai: `pdfjs-dist` Apache-2.0 (PDFium JBIG2 BSD-3-Clause, OpenJPEG BSD-2-Clause, `qcms` MIT) · `pdf-lib` MIT · `fflate` MIT · `hash-wasm` MIT · `marked` MIT · `papaparse` MIT · `yaml` ISC · `libheif` LGPL-3.0 · `libjxl` BSD-3-Clause (lewat jSquash, Apache-2.0) · `utif2` MIT · `gifenc` MIT · `read-excel-file` MIT · Svelte MIT · font SIL OFL 1.1. Tidak ada mesin GPL atau AGPL di dalamnya; libheif (LGPL) dikirim sebagai file tersendiri yang tidak diubah, sehingga bisa diganti. Apa yang berubah dan kapan: [CHANGELOG.md](CHANGELOG.md).

## Hosting sendiri

<!-- self-hosting:start -->
Semua yang dibutuhkan FileHop ada di repositori publik: tanpa repositori privat, tanpa token, dan tanpa akun hel.ink. Rinciannya ada di panduan keluarga: [docs/self-hosting.md](https://github.com/navi-crwn/HEL.ink/blob/main/docs/self-hosting.md) (bahasa Inggris).

| Komponen | Untuk FileHop | Fungsinya |
| --- | --- | --- |
| [HEL.ink](https://github.com/navi-crwn/HEL.ink) (hub, HOP ID) | Opsional: menambahkan “Masuk dengan HOP ID” | Akun dan proses masuk untuk semua aplikasi |
| [Imperium](https://github.com/navi-crwn/Imperium) | Opsional | Panel admin untuk seluruh keluarga; butuh hub |
| Font dan ubin keluarga | Tidak perlu dipasang: sudah menjadi bagian dari FileHop | Sama saja tanpa hel.ink |

- **Urutan pemasangan**: `./install.sh` menanyakan apakah FileHop bergabung ke hub HOP yang sudah berjalan (`--hub existing`) atau memasang [hub](https://github.com/navi-crwn/HEL.ink) bersama FileHop (`--hub new`). Memasang FileHop saja tanpa hub tidak ditawarkan lagi.
- **Pengaturan minimum**: `FILEHOP_BASE_URL`; dengan hub: `FILEHOP_SSO_URL`, `FILEHOP_SSO_CLIENT=filehop`, `FILEHOP_SSO_SECRET`.
- **Sendiri atau dalam keluarga**: FileHop berjalan sendiri tanpa akun sama sekali, dan itu sudah konverter yang lengkap. Dengan hub, orang bisa masuk dengan HOP ID.
- **Tanpa Imperium**: tidak ada yang hilang: FileHop tidak menyimpan berkas, dan Imperium hanya menampilkan kesehatan serta angkanya.
<!-- self-hosting:end -->

## Keluarga HOP

FileHop adalah bagian dari keluarga HOP, kumpulan aplikasi open source yang menghormati privasi dan bisa di-host sendiri.

<!-- hop-family:start -->
<!-- Generated from HEL.ink resources/hop-assets/apps.source.json; edit there, then run scripts/hop_assets.py build. -->
| App | Address | Repository | What it does |
| --- | --- | --- | --- |
| **HOP ID** | [hel.ink](https://hel.ink) · accounts at `hub.hel.ink` | [navi-crwn/HEL.ink](https://github.com/navi-crwn/HEL.ink) | One account for every HOP app. |
| **LinkHop** | [link.hel.ink](https://link.hel.ink) · `hel.ink/l/…` | [navi-crwn/LinkHop](https://github.com/navi-crwn/LinkHop) | Short links, QR codes and click analytics. |
| **BioHop** | [bio.hel.ink](https://bio.hel.ink) · `hel.ink/b/…` | [navi-crwn/BioHop](https://github.com/navi-crwn/BioHop) | One link-in-bio page for everything you do. |
| **PixelHop** | [pixel.hel.ink](https://pixel.hel.ink) · `p.hel.ink/…` | [navi-crwn/PixelHop](https://github.com/navi-crwn/PixelHop) | Image hosting with albums and direct links. |
| **NoteHop** | [note.hel.ink](https://note.hel.ink) · `n.hel.ink/…` | [navi-crwn/NoteHop](https://github.com/navi-crwn/NoteHop) | Encrypted notes you share with a link. |
| **FileHop** | [file.hel.ink](https://file.hel.ink) | [navi-crwn/FileHop](https://github.com/navi-crwn/FileHop) | Convert files in your browser; nothing is uploaded. |
| **PayHop** | [pay.hel.ink](https://pay.hel.ink) | [navi-crwn/PayHop](https://github.com/navi-crwn/PayHop) | Make a payment QR and split a bill; nothing leaves your browser. |
| **Imperium** | not public-facing: optional, for admins | [navi-crwn/Imperium](https://github.com/navi-crwn/Imperium) | The HOP control panel. |
<!-- hop-family:end -->
