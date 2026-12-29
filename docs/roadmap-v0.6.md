# Brrr v0.6.0 — MCP dan workspace harian

Implementasi lokal v0.6.0 dari v0.5.2. Belum dipublikasikan. Kotak kosong mencakup pengujian yang belum lengkap dan pekerjaan lanjutan.

## Status pengujian

- Linux, 29 Desember 2026. Tes engine dan UI menggunakan SQLite, PostgreSQL 17, MySQL 8, MariaDB 10.11, dan MongoDB 7. Playwright menjalankan workspace SQLite di Chromium, Firefox, dan WebKit.
- SDK TypeScript MCP resmi berhasil terhubung melalui executable Linux dan Unix socket ke runtime uji Tauri dengan PostgreSQL. Skenario mencakup discovery, SELECT, EXPLAIN, penolakan DELETE dan penerimaan draft CREATE INDEX oleh event workspace. Persetujuan diberikan lewat perintah desktop dalam tes.
- Masih perlu uji aplikasi terpaket, pairing manual dengan client harian, dan Dock di Mac. Monitor berada di Preferences → MCP Server. Akses agent pada rilis ini terbatas pada metadata, baca, dan kontrol workspace sesuai grant. Lihat [panduan penggunaan](../README.md#brrr-06).

## Syarat selesai untuk setiap fitur

Setiap fitur baru wajib menyertakan unit test dan integration test yang relevan dalam PR yang sama. Tambah atau perluas tes untuk alur sukses, kegagalan, dan kondisi batas. Catat tes yang dilewati dan alasannya di PR.

Contoh untuk izin MCP, unit test memeriksa kombinasi izin sesi dan profil. Integration test mengirim permintaan tulis lewat bridge dengan sesi Read Only, memeriksa penolakan dari engine, lalu membaca ulang database untuk memastikan datanya tetap sama.

## Target rilis

Pengguna mengatur koneksi database sekali di Brrr. Agent lokal bisa menemukan tabel, menjalankan query yang diizinkan, dan membuka SQL di editor Brrr untuk direview. Brrr tetap mengelola login, keyring, TLS, dan SSH. Konfigurasi MCP di harness cukup berisi lokasi executable dan argumen.

**Demo utama** — Pengguna meminta agent menyelidiki endpoint order yang lambat. Agent melihat alias Staging, memeriksa struktur dan indeks orders, menjalankan query baca, lalu membuka usulan CREATE INDEX di Brrr. Pengguna melihat target dan SQL sebelum memutuskan apakah akan menjalankannya. Production yang aksesnya dimatikan tidak muncul.

**Batas privasi** — Agent menerima metadata dan hasil yang diizinkan. Harness bisa mengirimkannya ke penyedia AI. Jelaskan ini sebelum pengguna memberikan akses baca. Data dalam tabel juga bisa berisi informasi sensitif. Menyembunyikan kredensial koneksi tidak menyaring isi tabel.

| Prioritas | Cakupan | Kriteria rilis |
| --- | --- | --- |
| P0 | MCP lokal, izin, keamanan koneksi, monitor, discovery, query baca, kontrol workspace | Demo utama lulus dari instalasi bersih |
| P1 | Navigasi foreign key, Smart Data Grid, session restore, What’s New | Alur harian lulus dan ringkasan muncul sekali setelah update |
| P2 | Editor dan shortcut | Masuk sesuai kapasitas setelah P0 dan P1 |
| Tahap lanjutan | Eksekusi write dan DDL oleh agent | Hanya aktif setelah approval dan pengujian per driver lulus |

## Desain MCP

```text
Codex / Claude Code / Cursor
          │ MCP stdio
          ▼
      brrr mcp
          │ Unix domain socket atau Windows named pipe
          ▼
Brrr Desktop ── pairing, izin, aktivitas, workspace
          │
      Brrr Engine ── profil, keyring, SSH, driver ── database
```

Desktop harus aktif. Bridge menangani protokol dan meneruskan permintaan bertipe ke aplikasi. Desktop memiliki sesi dan menentukan profil yang boleh dipakai. Engine memeriksa izin operasi sebelum mengakses database. Tidak ada listener TCP.

Contoh target konfigurasi untuk harness yang memakai format berikut. Preferences menghasilkan path absolut sesuai instalasi. Perintah ini tersedia mulai v0.6.0.

```json
{
  "mcpServers": {
    "brrr": {
      "command": "/path/to/brrr",
      "args": ["mcp"]
    }
  }
}
```

### Izin per sesi agent dan profil

| Izin | Metadata | Baca data | Ubah data | DDL |
| --- | --- | --- | --- | --- |
| No Access (default) | Tidak | Tidak | Tidak | Tidak |
| Schema Only | Ya | Tidak | Tidak | Tidak |
| Read Only | Ya | Ya | Tidak | Tidak |
| Read & Write (lanjutan) | Ya | Ya | Per persetujuan | Tidak |
| Full Access (lanjutan) | Ya | Ya | Per persetujuan | Per persetujuan |

- MCP mati secara default. Brrr meminta pairing setiap sesi bridge. Nama client hanya label. Pengguna mencocokkan kode sesi dan memilih profil di Brrr.
- Akses efektif mengikuti batas paling ketat antara izin sesi, mode profil, dan kemampuan driver. Izin profil bisa mencakup beberapa database. Tampilkan cakupan itu saat pairing.
- Gunakan alias yang dipilih pengguna dan ID acak per sesi. Jangan mengembalikan konfigurasi profil, host, username login, path lokal, URI, atau rahasia lewat metadata maupun error koneksi.
- Kontrol workspace perlu izin tersendiri. Membuka SQL tidak menjalankan atau menyimpannya. Tindakan ini juga tersedia untuk usulan perubahan saat agent hanya punya hak baca.

### Kontrak tools

| Tool | Perilaku minimum | Izin |
| --- | --- | --- |
| `list_connections` | Alias, ID sesi untuk profil, driver, kemampuan yang aktif | Sesi disetujui |
| `list_databases`, `list_schemas`, `list_tables` | Daftar objek dalam cakupan profil | Schema Only |
| `describe_table`, `get_relationships`, `search_objects` | Kolom, key, indeks, relasi, pencarian nama tanpa sampel data | Schema Only |
| `get_table_data` | Filter tervalidasi, pagination dan penanda hasil terpotong | Read Only |
| `execute_query` | Satu statement baca yang bisa dibatasi oleh driver | Read Only |
| `explain_query`, `get_table_stats` | Rencana tanpa eksekusi dan statistik yang tersedia | Read Only |
| `cancel_query` | Hentikan run milik sesi pemanggil dengan requestId MCP | Pemilik run |
| `open_table`, `show_results` | Buka tabel atau jalankan query baca dan tampilkan hasil di tab baru | Read Only + workspace |
| `open_query`, `open_diagram` | Buka draft berlabel asal agent atau diagram | Schema Only + workspace |
| `preview_changes` | Tampilkan usulan perubahan di desktop | Tahap lanjutan |

## Checklist implementasi

### P0 · 12 — Satu ikon Dock setelah Update & restart di macOS

- [x] Tunggu proses lama keluar sebelum membuka kembali bundle yang sama tanpa memaksa instance baru. Uji urutan proses dan path yang mengandung spasi.
- [ ] Di Mac, pin Brrr.app dari Applications. Jalankan Update & restart **dari build yang sudah berisi perbaikan** ke versi berikutnya. Pastikan hanya ada satu proses utama, satu ikon aktif di posisi pin semula, dan versi baru terbuka.
- [ ] Quit lalu buka lagi lewat pin. Bandingkan lokasi Show in Finder jika ikon masih terpisah. Ulangi pada Apple Silicon dan Intel.

### P0 · 01 — Batas akses dan Connection Safety

- [x] Tambah label Local, Staging, Production dan warna profil di Explorer dan tab, serta identitas target dalam konfirmasi editor. Tetap tampilkan teks tanpa mengandalkan warna.
- [x] Tambah mode read-only per profil. Terapkan di engine untuk query, edit grid, import, target transfer, perubahan struktur, dan administrasi. Pisahkan label lingkungan dari izin.
- [x] Tambah peringatan di editor untuk UPDATE atau DELETE tanpa WHERE dan operasi destruktif di Production. Pertahankan konfirmasi nama persis pada aksi drop.
- [x] Definisikan tipe sesi, grant, kemampuan driver, operasi, dan error publik. Buat jalur khusus untuk tools MCP di engine. Jangan meneruskan Request internal bebas dari bridge.
- [ ] Uji matriks izin termasuk profil tersembunyi, ID sesi lain, dan profil read-only dengan grant yang lebih luas.

**Selesai ketika** operasi terlarang ditolak di backend walaupun UI tidak digunakan.

### P0 · 02 — Bridge dan pairing lokal

- [ ] Buat mode CLI `brrr mcp` sebelum startup GUI. Uji stdio pada aplikasi terpaket Windows, macOS, dan Linux. Gunakan executable pendamping bila GUI tidak menyediakan stdio.
- [x] Implementasikan inisialisasi MCP, daftar tools, pemanggilan, pembatalan, dan penutupan sesi. Pastikan stdout hanya berisi pesan protokol.
- [ ] Batasi endpoint lokal ke akun OS pengguna. Ikat persetujuan ke sesi bridge yang meminta dan batalkan permintaan pairing yang kedaluwarsa.
- [x] Buat Preferences → MCP Server dengan toggle, salin konfigurasi, pairing, grant per profil, daftar sesi, dan Revoke.
- [x] Tangani desktop tertutup, MCP mati, profil terputus, dan keyring tidak tersedia. Arahkan pengguna ke Brrr untuk koneksi ulang tanpa meminta password lewat agent.

**Selesai ketika** harness bisa terhubung dari konfigurasi tanpa kredensial dan sesi yang belum disetujui tidak melihat profil apa pun.

### P0 · 03 — Discovery dan query baca

- [x] Implementasikan discovery lewat katalog yang sudah dipakai Explorer. Saring hasil berdasarkan izin sebelum dikirim ke bridge.
- [x] Mulai dengan SQLite read-only untuk pengujian lokal dan PostgreSQL untuk demo staging. Tambahkan MySQL, MariaDB, CSV, dan MongoDB sesuai hasil pengujian kemampuan masing-masing.
- [x] Buat matriks dukungan per driver untuk metadata, browse, query, explain, dan cancel. Nonaktifkan tool yang pembatasannya belum terbukti. Untuk MongoDB mulai dari find terstruktur.
- [ ] Gunakan sesi database terisolasi dengan hak terbatas dan kontrol read-only native. Jangan mengandalkan awalan SELECT. Tolak multi-statement dan operasi yang tidak bisa dipastikan aman. Jika SQL bebas belum aman, sediakan hanya browse terstruktur.
- [x] Validasi kolom terhadap katalog, gunakan operator filter yang diizinkan dan bind nilai. Kembalikan kolom, baris, durasi, run ID, dan status hasil terpotong.
- [ ] Pertahankan batas 500 baris/dokumen per query, 1.000 per halaman tabel, dan timeout 30 detik. Tetapkan batas ukuran respons MCP dan uji nilai besar.
- [x] Uji penolakan write, perubahan mode sesi, statement campuran, fungsi berefek samping, dan EXPLAIN ANALYZE. Periksa isi database setelah setiap penolakan.

**Selesai ketika** agent bisa memeriksa orders dan menjalankan query baca pada driver yang didukung tanpa mengubah data atau sesi SQL pengguna.

### P0 · 04 — Activity Monitor dan penghentian

- [x] Tampilkan waktu, sesi agent, alias, tool, durasi, dan status di panel live. Simpan metadata di memori tanpa SQL mentah, parameter, hasil, atau pesan error mentah.
- [x] Hubungkan Stop ke run ID internal yang dibuat desktop. Agent hanya boleh membatalkan run sendiri. User bisa Stop All untuk semua agent tanpa membatalkan query manual.
- [x] Saat Revoke atau MCP dimatikan, tolak panggilan baru, batalkan approval tertunda, minta penghentian run terkait, dan jangan kirim hasil lanjutan ke sesi yang dicabut.
- [ ] Bedakan pembatalan yang dikonfirmasi server dari kondisi Brrr hanya berhenti menunggu, termasuk MongoDB. Uji dua agent dan satu query manual bersamaan.

**Selesai ketika** pengguna bisa melihat dan memutus akses agent tanpa mengganggu pekerjaan manual.

### P0 · 05 — Kontrol workspace

- [x] Tambah event desktop ke UI untuk membuka tabel, draft SQL, hasil, dan diagram. Sinkronkan tipe IPC di shared dan Rust.
- [x] Buka tab baru dengan alias, database, dan asal agent. Jangan menimpa tab aktif, mengeksekusi SQL, atau memasukkan draft ke saved queries maupun history.
- [ ] Uji demo utama dengan satu harness nyata, lalu dokumentasikan konfigurasi dan hasil uji kompatibilitas harness lain.

**Selesai ketika** pengguna bisa meninjau rekomendasi index di editor, menutupnya tanpa menyimpan, dan memastikan database tetap sama.

### P1 · 06 — Foreign Key Navigation

- [x] Gunakan metadata FK terstruktur untuk memetakan kolom sumber dan target, termasuk composite key dan relasi lintas schema.
- [x] Tambah tombol pada cell, preview record, dan Open in new tab dengan filter terikat. Tangani NULL, target hilang, dan akses ditolak.
- [ ] Tambah navigasi balik ke daftar baris yang mereferensikan record. Uji bahwa filter dan draft tab asal tetap utuh.

### P1 · 07 — Smart Data Grid

- [x] Tambah seleksi rentang cell dan baris dengan mouse serta keyboard. Dukung copy TSV, CSV, JSON, Markdown, dan SQL INSERT.
- [x] Tambah paste dari spreadsheet, duplicate row, bulk edit dan delete. Bedakan NULL, string kosong, default, dan kolom generated.
- [x] Integrasikan undo/redo dengan draft dan Review changes. Pertahankan syarat primary key, InnoDB pada MySQL, dan rollback seluruh batch saat konflik. Uji ulang data tersimpan setelah gagal atau dibatalkan.
- [x] Tambah pin, hide, reorder, dan auto-fit kolom. Pastikan edit tetap menuju kolom yang benar setelah urutan berubah.
- [x] Tambah date picker, pilihan enum, dan editor teks JSON dengan preview tree.

### P1 · 08 — Session Restore

- [x] Tambah opsi memulihkan urutan tab, tab aktif, referensi objek dan saved query, serta posisi tampilan.
- [x] Simpan hanya metadata yang diperlukan. Jangan simpan SQL belum disimpan, history, hasil, nilai filter, draft edit, atau sesi agent.
- [ ] Pertahankan startup disconnected. Pulihkan tab setelah pengguna membuka koneksi tanpa menjalankan ulang SQL editor. Uji profil, objek, dan saved query yang sudah dihapus.

### P1 · 11 — What’s New setelah update

Pada peluncuran pertama setelah upgrade, tampilkan dialog **What’s New in Brrr v0.6.0** dengan nomor versi aktual, ringkasan fitur, perbaikan penting, dan tombol **Got it**. Contoh untuk v0.6.0, **Buka pengaturan MCP** mengantar pengguna ke Preferences tanpa mengaktifkan MCP.

- [x] Sertakan catatan tiap rilis dalam paket aplikasi agar bisa dibaca offline. Saat pengguna melewati beberapa versi, tampilkan satu dialog dengan ringkasan perubahan sejak versi sebelumnya, mulai dari yang terbaru.
- [x] Ambil versi yang sedang berjalan dari `api.appVersion()` saat startup, termasuk ketika auto-check mati atau pengguna memperbarui lewat installer manual. Bandingkan versi secara semantik. Pisahkan penanda versi yang sudah ditampilkan dari `updates.skipped`.
- [x] Saat instalasi baru, catat versi awal tanpa mengganggu onboarding. Untuk migrasi dari v0.5.x yang belum punya penanda versi, gunakan profil tersimpan atau penanda onboarding lama sebagai bukti penggunaan sebelumnya. Jika keduanya kosong, perlakukan sebagai instalasi baru.
- [x] Tunggu workspace selesai dimuat dan dialog lain ditutup. Catat versi tertinggi yang sudah ditampilkan setelah dialog muncul. Jangan tampilkan otomatis saat restart biasa, downgrade, atau kembali ke versi yang sudah dilihat.
- [x] Sediakan **What’s New** di Preferences → Updates dan command palette untuk membuka ulang catatan rilis. Dukung penutupan lewat Got it, tombol tutup, dan Escape.
- [x] Uji instalasi baru, migrasi dari v0.5.2, update patch, lompatan versi, downgrade, restart, mode offline, dan buka ulang manual. Pastikan notifikasi update yang tersedia tetap berfungsi terpisah.

**Selesai ketika** pengguna lama yang membuka v0.6.0 melihat ringkasan sekali, bisa membukanya lagi kapan saja, dan mendapat ringkasan baru ketika membuka v0.6.1.

### P2 · 09 — Editor dan shortcut

- [ ] Tambah Run current statement dengan shortcut tersendiri. Uji selection, komentar, dan titik koma di string.
- [x] Tambah pin tab dan buka kembali tab tertutup dengan Ctrl/Cmd + Shift + T selama sesi berjalan.
- [x] Tambah timer query, daftar shortcut, dan akses dari command palette.

### Tahap lanjutan · 10 — Write dan DDL lewat agent

- [ ] Tambah Read & Write dan Full Access per driver. Pertahankan No Access sebagai default.
- [ ] Tampilkan agent, target, operasi, SQL dan parameter yang akan dieksekusi. Masking rahasia wajib. Sediakan Reject dan Approve once hanya di desktop.
- [ ] Ikat persetujuan sekali pakai ke sesi, target, operasi, SQL, dan parameter. Periksa ulang izin sebelum eksekusi. Perubahan permintaan membutuhkan persetujuan baru.
- [ ] Pertahankan konfirmasi nama persis untuk drop dan larangan cascade otomatis. Tolak operasi yang tidak bisa memenuhi aturan tersebut.
- [ ] Uji penolakan, kedaluwarsa, revoke, dan pemakaian ulang approval. Verifikasi state database setelah gagal atau stop dan laporkan perubahan yang sudah terlanjur commit sesuai driver.

## Peta kode

| Area | Titik awal |
| --- | --- |
| Startup, lifecycle, event desktop | `src-tauri/src/main.rs` dan modul MCP baru di `src-tauri/src/` |
| Otorisasi, eksekusi, pembatalan | `src-tauri/engine/src/server.rs`, `workspace.rs`, `stop.rs`, `sqlite.rs` dan jalur restricted di engine |
| Profil dan koneksi | `src-tauri/engine/src/profiles.rs`, `connection.rs`, `ssh.rs` |
| Kontrak IPC dan state UI | `shared/api.ts`, `ui/api.ts`, `ui/workspace/model.ts`, `ui/workspace/Preferences.tsx` |
| What’s New dan startup | `ui/workspace/Updates.tsx`, `shared/updates.ts`, `ui/workspace/model.ts`, `ui/main.tsx` |
| Grid, review, editor | `ui/results/`, `ui/editor/`, `src-tauri/engine/src/cells.rs` |

## Urutan PR dan verifikasi rilis

Mulai dari 01 → 02 → discovery di 03 → 04 → query baca di 03 → 05. Dengan urutan ini, Stop dan Revoke sudah tersedia saat query agent diaktifkan. Pekerjaan 06–09 dan 11 bisa berjalan terpisah. Pecah setiap bagian menjadi PR kecil per perilaku.

- [ ] Tambah pengujian integrasi bridge → desktop → engine dengan database fixture. Periksa stdout, stderr, log, dan file profil untuk memastikan rahasia fixture tidak bocor.
- [ ] Jalankan pengujian server nyata untuk setiap driver yang diiklankan. Catat driver, OS, harness, dan kasus yang belum diuji mengikuti [panduan testing](testing.md).
- [ ] Jalankan verifikasi berikut sebelum PR dan periksa UI desktop dengan `bun run start`.

```sh
bun run check
cargo fmt --manifest-path src-tauri/engine/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/engine/Cargo.toml --all-targets -- -D warnings
cargo check --manifest-path src-tauri/Cargo.toml
bun run e2e
```

- [ ] Perbarui README dengan setup, batas akses, data yang keluar ke agent, troubleshooting, dan cara revoke. Sertakan rekaman demo utama.
- [x] Setiap rilis, termasuk patch, tambahkan catatan What’s New yang sesuai dengan fitur yang benar-benar dirilis dan verifikasi nomor versinya terhadap paket aplikasi.
- [ ] Saat siap rilis, gunakan `bun run bump` untuk menyelaraskan versi dan cek paket instalasi di ketiga OS.
