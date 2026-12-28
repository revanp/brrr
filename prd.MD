# PRD: Brrr

| | |
| --- | --- |
| Produk | Brrr, klien database desktop untuk PostgreSQL, MySQL, MongoDB, SQLite, dan berkas CSV |
| Versi acuan | 0.4.0 |
| Tanggal | 24 Desember 2026 |
| Status | Draf, disusun dari kode dan README |

**Cara membaca.** Bagian 4–7 menjelaskan perilaku yang ada di kode v0.4.0. Bagian 13 merangkum perubahan sejak v0.2.0. Bagian yang ditandai **[Usulan]** adalah tafsiran atau rekomendasi yang belum disetujui pemilik produk.

## 1. Ringkasan

Brrr adalah aplikasi desktop untuk menjelajah, menanyakan, dan mengubah data di PostgreSQL, MySQL, MongoDB, dan SQLite dari satu workspace, serta menanyakan berkas CSV dengan SQL. Aplikasi berjalan di macOS, Windows, dan Linux, dan terhubung langsung ke database (atau lewat SSH) tanpa server perantara.

Interaksi dan cakupan fiturnya mengikuti Navicat Premium, dengan DBx sebagai acuan tambahan. Bila perilaku suatu fitur belum diputuskan, Navicat menjadi acuan pertama, dan aksi langsung di explorer lebih diutamakan daripada dialog.

Edit data dan perubahan pada tabel yang sudah ada ditinjau sebelum dijalankan. Pembuatan tabel dan dialog lain menyediakan pratinjau SQL atau command yang bisa dibuka. Untuk edit data SQL, seluruh batch dibatalkan jika satu baris saja tidak cocok dengan nilai aslinya.

### Masalah yang diselesaikan [Usulan]

- Developer yang memakai beberapa jenis database harus berpindah alat dan kebiasaan kerja.
- Mengubah data langsung di database berisiko: salah baris, menimpa perubahan orang lain, atau menghapus objek yang keliru.
- Database privat memerlukan SSH atau TLS, yang merepotkan bila diatur terpisah dari klien.

### Pengguna sasaran [Usulan]

| Pengguna | Kebutuhan utama |
| --- | --- |
| Developer backend/full-stack | Menulis query, memeriksa skema, memperbaiki data uji |
| Engineer yang menangani operasional | Akses aman ke database privat, perubahan kecil yang terkontrol |
| Analis teknis | Query baca, membandingkan hasil, ekspor CSV |

## 2. Tujuan dan non-tujuan [Usulan]

**Tujuan**

1. Satu alur kerja yang konsisten untuk semua engine.
2. Edit data dan perubahan pada tabel yang sudah ada selalu ditinjau sebelum dijalankan. Untuk aksi lain, pratinjau SQL tersedia tetapi opsional.
3. Kredensial tidak pernah tersimpan sebagai teks biasa di disk atau muncul di log.

**Non-tujuan untuk saat ini**

- Kolaborasi tim, akun, atau sinkronisasi cloud.
- Replikasi dan administrasi server tingkat lanjut. Pengguna, hak akses, dan backup masuk Tahap 4 di bagian 9.
- Migrasi skema berversi.
- ETL atau impor data besar.
- Versi web atau mobile.

## 3. Alur pengguna utama

1. **Pertama kali membuka:** layar sambutan → pilih tema → pilih jenis koneksi → isi koneksi → panduan "Getting started" di sidebar (hubungkan database, buka tabel, jalankan query). Langkah database bisa dilewati; aplikasi lalu menampilkan halaman "No connections yet". Setelah ada koneksi tersimpan, aplikasi langsung membuka dashboard dengan semua koneksi dalam keadaan terputus.
2. **Menghubungkan:** New connection → pilih engine → isi host atau connection string, plus SSH/TLS bila perlu (SQLite dan CSV cukup memilih berkas) → Test connection → Save & connect → pilih database di explorer.
3. **Menjelajah:** klik database (atau skema di PostgreSQL) → isinya tampil di tab Objects → pilih objek untuk menyunting atau menghapus, atau klik ganda untuk membukanya. Membuka database tidak membuat tab query.
4. **Query:** New query di title bar → tulis di tab → `Ctrl/⌘ + Enter` untuk seleksi atau seluruh isi → lihat hasil → filter, periksa, bandingkan, atau ekspor → `Ctrl/⌘ + S` untuk menyimpan query. Tab baru memakai database yang sedang disorot.
5. **Mengubah data SQL:** buka tabel → klik ganda sel atau Add row → Review changes → periksa nilai lama/baru dan SQL → centang konfirmasi → Commit.
6. **Membuat atau mengubah tabel:** Create table atau Edit table → isi perancang tabel di tab → SQL preview → Create table, atau Save changes dan tinjau SQL-nya. Setiap bagian yang dihapus meminta nama persis.

## 4. Kebutuhan fungsional

### 4.1 Koneksi

| ID | Kebutuhan |
| --- | --- |
| KON-1 | Membuat, menguji, menyunting, menghapus, menghubungkan, dan memutus profil. Menyimpan profil selalu didahului uji koneksi. Menghapus profil juga menghapus rahasianya dan tidak menyentuh server. |
| KON-2 | Input lewat host & kredensial atau connection string. MongoDB juga menerima database autentikasi. Engine dikenali dari connection string, dan nama koneksi disarankan otomatis. |
| KON-3 | SSH tunnel dengan kata sandi atau private key (passphrase opsional). Host key wajib cocok dengan fingerprint `SHA256:` yang diisi atau `~/.ssh/known_hosts`. |
| KON-4 | TLS terverifikasi dengan CA kustom, nama server, dan sertifikat klien. |
| KON-5 | Timeout koneksi 1–30 detik (default 10) dan batas koneksi 1–100 (default 4). |
| KON-6 | Rahasia disimpan di keyring OS. Bila keyring tidak tersedia, rahasia hanya bertahan selama sesi dan pengguna diberi tahu. |
| KON-7 | Menyunting, memutus, atau menghapus koneksi yang memiliki tab terbuka meminta konfirmasi. |
| KON-8 | Folder untuk mengelompokkan koneksi: dibuat dan diganti namanya langsung di explorer, diisi lewat seret-lepas, menu, atau formulir koneksi. Membubarkan folder tidak menghapus koneksinya. |
| KON-9 | Kegagalan koneksi yang dikenali dijelaskan dengan bahasa sederhana, dengan pesan asli di "Technical details". |
| KON-10 | SQLite: membuka berkas yang sudah ada. Berkas baru tidak pernah dibuat dari path yang salah ketik. |
| KON-11 | CSV: satu berkas, atau satu folder berisi `.csv` dan `.tsv`; setiap berkas menjadi satu tabel. Pemisah, header, dan tipe angka dideteksi per berkas dan bisa diatur. Koneksi ini baca-saja. |

### 4.2 Explorer dan workspace

| ID | Kebutuhan |
| --- | --- |
| WRK-1 | Pohon folder → koneksi → database → skema/grup → objek, dengan filter, menu konteks, dan penanda koneksi aktif. Skema PostgreSQL yang kosong juga tampil. |
| WRK-2 | Banyak tab. Setiap tab menyimpan koneksi dan database sendiri. |
| WRK-3 | Command palette untuk tab, objek, dan aksi. |
| WRK-4 | Riwayat 100 eksekusi manual terakhir, hanya di memori. Bisa dicari, disalin, dibuka di tab baru tanpa dijalankan, dan dihapus. |
| WRK-5 | Nama tampilan lokal untuk database, tanpa mengubah nama di server. |
| WRK-6 | Preferensi tema (Light/Dark/System), font, ukuran editor, kepadatan baris, sorotan baris aktif, garis grid, dan pengurangan gerak. |
| WRK-7 | *Dihapus di v0.3.0.* Aplikasi selalu dibuka ke dashboard, tanpa pilihan halaman awal. |
| WRK-8 | Tab Objects yang selalu ada di urutan pertama: daftar objek pada database atau skema terpilih, dengan pencarian serta tombol buka, sunting, buat, dan hapus. |
| WRK-9 | Database yang disorot di explorer menjadi tujuan query baru. Menutup database menutup tabnya tanpa memutus koneksi. |
| WRK-10 | Panduan "Getting started" berisi tiga langkah dan bisa ditutup. |
| WRK-11 | Keadaan kosong, pencarian tanpa hasil, dan kegagalan memuat dijelaskan beserta langkah berikutnya. |

### 4.3 Editor dan query

| ID | Kebutuhan |
| --- | --- |
| QRY-1 | Editor SQL dan JSON dengan syntax highlighting, format, serta buka/simpan berkas. |
| QRY-2 | Menjalankan seleksi atau seluruh isi editor. Setiap eksekusi SQL berdiri sendiri; transaksi dan tabel sementara tidak berlanjut antar-eksekusi. |
| QRY-3 | Tombol Explain (SQL) membuka tab baru berisi `EXPLAIN` tanpa menjalankannya. |
| QRY-4 | MongoDB mendukung mode find (filter, sort, limit 1–500) dan database command. Command meminta konfirmasi. |
| QRY-5 | Kesalahan PostgreSQL menampilkan pesan, detail, dan petunjuk dari server. |
| QRY-6 | Stop menghentikan query SQL di server. PostgreSQL membatalkan seluruh eksekusi; di MySQL dan SQLite, pernyataan yang sudah selesai tetap tersimpan. Database command MongoDB hanya berhenti ditunggu. |
| QRY-7 | Menyimpan query dengan nama di bawah database-nya, lalu membuka, mengganti nama, dan menghapusnya. Menutup tab atau aplikasi dengan teks yang belum disimpan menawarkan Save, Don't save, atau Cancel. |
| QRY-8 | Autocomplete kata kunci, tabel, dan kolom di editor SQL, termasuk lewat alias. Nama yang perlu tanda kutip dikutip otomatis. |

### 4.4 Hasil

| ID | Kebutuhan |
| --- | --- |
| HSL-1 | Grid hasil dengan jumlah baris, durasi, penanda data lanjutan, dan filter atas baris yang sudah dimuat. |
| HSL-2 | Tab tabel menampilkan 50 baris per halaman, dengan pilihan 5–1.000, sort lewat header, dan filter di server. |
| HSL-3 | Inspector untuk field dan JSON, serta tampilan tree untuk MongoDB. |
| HSL-4 | Checkpoint hasil dan perbandingan dengan hasil terbaru (ditambah, dihapus, diubah) berdasarkan kolom unik. |
| HSL-5 | Ekspor CSV untuk baris yang sedang dimuat. |
| HSL-6 | Setiap `SELECT` dalam satu eksekusi tampil di tab hasil sendiri, dan tipe kolom tampil di header. |

### 4.5 Edit data

| ID | Kebutuhan |
| --- | --- |
| EDT-1 | Mengubah sel dan menambah baris pada base table SQL. Bisa juga menghapus baris dan mengisi `NULL`. Tidak berlaku untuk CSV. Perubahan ditampung sebagai draf. |
| EDT-2 | Tinjauan menampilkan nilai sebelum/sesudah dan pratinjau SQL, lalu meminta konfirmasi eksplisit. |
| EDT-3 | Update memerlukan primary key. Edit dan impor di MySQL memerlukan InnoDB. |
| EDT-4 | Semua perubahan berjalan dalam satu transaksi. Bila satu pernyataan tidak mengubah tepat satu baris, seluruh batch di-rollback. |
| EDT-5 | Tambah/ubah dokumen MongoDB menyiapkan command di tab baru untuk ditinjau dan dijalankan pengguna. Perubahan ditolak bila dokumen aslinya sudah berubah. |

### 4.6 Struktur dan pemeliharaan tabel

Untuk SQLite baru tersedia TBL-1, TBL-2, dan melihat definisi view. CSV hanya mendukung TBL-1 dan TBL-2.

| ID | Kebutuhan | SQL | MongoDB |
| --- | --- | :---: | :---: |
| TBL-1 | Melihat kolom, indeks, dan foreign key | Ya | – |
| TBL-2 | Diagram skema dan relasi | Ya | – |
| TBL-3 | Membuat dan mengganti nama tabel/collection | Ya | Ya |
| TBL-4 | Menambah, mengubah, mengganti nama, dan menghapus kolom, termasuk tipe, default, primary key, auto increment, dan komentar. Urutan kolom tabel yang sudah ada hanya bisa diubah di MySQL | Ya | – |
| TBL-5 | Menduplikasi struktur, atau kolom beserta barisnya | Ya | – |
| TBL-6 | Mengelola indeks, foreign key (multi-kolom, lintas skema di PostgreSQL), unique, dan check | Ya | – |
| TBL-7 | Menghapus tabel/collection | Ya | Ya |
| TBL-8 | Impor CSV: pemetaan kolom, opsi kosong menjadi NULL, pratinjau 10 baris, hanya menambah data | Ya | – |
| TBL-9 | *Dipindahkan ke DBS-5.* | | |
| TBL-10 | Mengelola trigger dan opsi tabel, serta exclude dan rule khusus PostgreSQL | Ya | – |
| TBL-11 | Mengosongkan tabel dengan `TRUNCATE`. Di PostgreSQL penomoran otomatis bisa diulang; di MySQL selalu diulang | Ya | – |
| TBL-12 | Membuka definisi view di tab untuk disunting, dan menghapus view. Materialized view PostgreSQL hanya bisa dilihat dan dihapus | Ya | Ya |

**Perancang tabel.** TBL-3 (untuk SQL), TBL-4, TBL-6, dan TBL-10 dikerjakan di satu perancang yang terbuka sebagai tab, untuk tabel baru maupun yang sudah ada:

- Hanya perbedaan dari definisi asli yang dijalankan, setelah SQL-nya ditinjau.
- PostgreSQL menerapkan semuanya atau tidak sama sekali. MySQL menyimpan tiap pernyataan sendiri-sendiri: bila trigger gagal saat membuat tabel, tabelnya tetap ada dan hanya trigger yang diulang; bila penggantian trigger gagal, Brrr mencoba memasang kembali yang lama.
- Bila tabel berubah di server sejak dibuka, penyimpanan ditolak dan pengguna diminta memuat ulang.
- Definisi yang tidak bisa diwakili formulir, misalnya indeks atas ekspresi, ditampilkan apa adanya dan hanya bisa diganti nama atau dihapus.

### 4.7 Database dan skema

| ID | Kebutuhan | PostgreSQL | MySQL | MongoDB |
| --- | --- | :---: | :---: | :---: |
| DBS-1 | Membuat database. PostgreSQL: owner, encoding, dan locale. MySQL: character set dan collation. MongoDB: wajib dengan collection pertama | Ya | Ya | Ya |
| DBS-2 | Mengganti nama database di server | Ya | – | – |
| DBS-3 | Menghapus database, kecuali database sistem MySQL dan MongoDB | Ya | Ya | Ya |
| DBS-4 | Membuat (dengan owner opsional), mengganti nama, dan menghapus skema. Hanya skema kosong yang bisa dihapus | Ya | – | – |
| DBS-5 | Mengubah batas koneksi database (PostgreSQL) atau character set default (MySQL) | Ya | Ya | – |

Di PostgreSQL dan MySQL, database yang dipakai profil untuk masuk tidak bisa dihapus atau diganti namanya dari Brrr.

**Aturan aksi destruktif (4.6 dan 4.7).** Aksi drop dan Empty table selalu meminta nama persis dan tidak pernah menambahkan `CASCADE`.

### 4.8 Pembaruan

| ID | Kebutuhan |
| --- | --- |
| UPD-1 | Pemeriksaan pembaruan otomatis (bisa dimatikan) dan manual, dengan catatan rilis, progres unduhan, serta opsi lewati versi. |
| UPD-2 | Pembaruan ditandatangani dan diambil dari GitHub Releases stabil. Pemasangan hanya dimulai oleh pengguna. |
| UPD-3 | Paket pembaruan mengikuti cara aplikasi dipasang: AppImage, deb, atau rpm di Linux; NSIS atau MSI di Windows. |

## 5. Kebutuhan nonfungsional

**Keamanan dan privasi**

- `connections.json` hanya berisi metadata profil, dengan izin `0600` di sistem Unix.
- URI dan kata sandi disamarkan dari pesan kesalahan koneksi.
- Host key SSH yang tidak dikenal ditolak.
- Hanya nama, driver, dan folder profil yang disimpan di luar keyring; host dan nama pengguna ikut disimpan sebagai rahasia.
- Query yang disimpan pengguna ditulis sebagai teks biasa dengan izin `0600` di sistem Unix.
- Riwayat query dapat memuat nilai sensitif, sehingga tidak ditulis ke disk.

**Batas operasi**

| Batas | Nilai |
| --- | --- |
| Baris/dokumen per eksekusi | 500 |
| Baris per halaman tab tabel | 1.000 |
| Waktu operasi database | 30 detik |
| Ukuran permintaan dari UI | Sekitar 8 MiB |
| Impor CSV | 5 MiB, 5.000 baris, 256 kolom |
| Memuat koneksi CSV | 25 detik, 2.000 kolom per berkas |

**Platform dan distribusi**

- macOS Apple Silicon dan Intel (DMG), Windows x64 (NSIS, MSI), Linux x64 (deb, rpm, AppImage).
- Aplikasi macOS ditandatangani secara ad hoc, belum dengan sertifikat Developer ID.
- Rilis stabil dari tag `v*`, serta prarilis `nightly` dari `main`.
- Ukuran jendela minimum 850 × 620.

**Kegunaan.** Aksi yang sering dipakai tersedia lewat keyboard, dan preferensi pengurangan gerak dihormati.

## 6. Arsitektur

```text
ui/ (React, MobX, CodeMirror)
  │  tipe bersama: shared/
  ▼  Tauri IPC
src-tauri/src/ (shell desktop, dialog berkas, updater)
  ▼
src-tauri/engine/ (koneksi, SSH/TLS, query, edit, profil)
  ▼
PostgreSQL · MySQL · MongoDB · SQLite · berkas CSV
```

Dependensi mengalir satu arah. Driver database dan penyimpanan profil hanya berada di engine. Aturan kontribusi lengkap ada di [AGENTS.md](AGENTS.md).

## 7. Data yang disimpan

| Data | Lokasi | Masa simpan |
| --- | --- | --- |
| ID, nama, driver, dan folder profil | `connections.json` | Sampai dihapus |
| Kredensial dan pengaturan koneksi | Keyring OS, atau memori | Sampai dihapus, atau sesi |
| Query yang disimpan pengguna | `queries/<koneksi>/<database>/*.sql` atau `.json` | Sampai dihapus, atau koneksinya dihapus |
| Salinan berkas CSV | SQLite sementara di folder sementara sistem | Sampai koneksi diputus |
| Preferensi, alias database, daftar folder, status panduan, pilihan pembaruan | `localStorage` | Sampai diubah |
| Tab, isi editor, draf, rancangan tabel, checkpoint, riwayat | Memori | Sesi |

## 8. Celah di v0.4.0

"Kode" berarti disimpulkan dari pembacaan kode dan belum direproduksi.

| Prioritas | Celah | Dampak | Bukti |
| --- | --- | --- | --- |
| P2 | Database command MongoDB tidak bisa dihentikan di server. | Stop hanya membuat Brrr berhenti menunggu. | Kode |
| P2 | MongoDB lewat SSH dengan TLS, atau dengan Server name, hanya terhubung ke satu server. | Anggota replica set lain tidak dipakai. | Kode |
| P2 | Isian **Client private key** tidak dipakai untuk MongoDB. | Mutual TLS hanya berjalan bila berkas sertifikat klien juga memuat kuncinya. | Kode |
| P2 | Aplikasi macOS belum dinotarisasi. | macOS dapat memblokir aplikasi saat pertama kali dibuka. | Kode |

**Celah v0.3.1 yang ditutup di v0.4.0**

- Hasil query SQL dibatasi 500 baris tanpa memuat sisanya ke memori. Satu `SELECT` polos dihentikan di server; query lain berjalan sampai selesai agar perubahan datanya tidak batal.
- Beberapa `SELECT` dalam satu eksekusi tampil sebagai hasil terpisah.
- Tipe kolom tampil di header. Di PostgreSQL, hanya untuk eksekusi berisi satu pernyataan.
- Query bisa dihentikan di server, dan query yang melewati 30 detik ikut dihentikan. Database command MongoDB belum bisa dihentikan.
- Tes integrasi untuk ketiga engine dan perancang tabel tersedia di CI.
- **Server name** dipakai di ketiga engine. Lewat SSH, nama bawaannya adalah host database, bukan `127.0.0.1`.
- **Max connections** berlaku di MySQL.
- **Edit document** MongoDB menolak menyimpan bila dokumen sudah berubah, dan tipe angka tetap utuh. Angka di atas 2^53 juga tampil utuh.
- Baris SQL bisa dihapus dan sel bisa diisi `NULL`, lewat tinjauan yang sama dengan edit.
- Teks query yang belum disimpan tidak dibuang tanpa konfirmasi saat tab atau aplikasi ditutup.
- Tab tabel diurutkan berdasarkan primary key, jadi baris tidak terulang atau terlewat saat berpindah halaman.

**Celah v0.2.0 yang sudah ditutup** (semuanya dirilis di v0.3.0)

| Prioritas awal | Celah | Perbaikan |
| --- | --- | --- |
| P0 | Update, Add row, dan Impor CSV PostgreSQL gagal pada kolom non-teks. | Nilai dikirim dalam format teks dan diurai server sesuai tipe kolom. |
| P0 | Mode "Require TLS and verify" PostgreSQL dapat jatuh ke koneksi tanpa enkripsi. | Koneksi ditolak bila server tidak mendukung TLS. |
| P1 | Kesalahan PostgreSQL hanya tampil sebagai `db error`. | Pesan, detail, dan petunjuk server ditampilkan. |


## 9. Peta jalan [Usulan]

### Cakupan v0.5

Disetujui pemilik produk pada 28 Desember 2026. Dikerjakan berurutan; User access bisa digeser ke rilis berikutnya bila perlu.

**1. View.** Perancang view dengan Definition, Advanced, SQL preview, dan Preview 50 baris untuk PostgreSQL, MySQL, SQLite, dan MongoDB. View punya folder sendiri di explorer. Materialized view PostgreSQL bisa dibuat, diubah, dan di-refresh; mengubah query-nya berarti drop lalu create dalam satu transaksi, setelah pengguna mengetik namanya. View Builder visual tidak termasuk.

**2. Transfer data antar koneksi.** Wizard mengikuti Data Transfer di Navicat Premium: pilih sumber dan target, pilih objek (nama target, kolom, `WHERE`), atur opsi, lalu progres per tabel dengan log dan Stop.

- PostgreSQL, MySQL, dan SQLite saling silang; CSV hanya sebagai sumber; MongoDB hanya ke MongoDB.
- Antar-engine, tipe kolom dikonversi, sedangkan trigger dan view dilewati dan dicatat di log.
- Batas 30 detik berlaku per batch. Batas query biasa tidak berubah.
- Drop target mati secara bawaan, tanpa `CASCADE`, dan meminta nama target diketik.

**3. User access.** Pengelolaan pengguna dan hak akses di server database, seperti menu User di Navicat: MySQL, role PostgreSQL, dan pengguna MongoDB, dengan hak akses per database, schema, dan tabel. Tampilan sebaliknya, yaitu Privilege Manager per objek, belum dibuat. Kata sandi disamarkan di pratinjau dan tidak masuk riwayat atau log. SQLite dan CSV tidak punya pengguna.

### Cakupan v0.4

Tema: nyaman dipakai tiap hari. Isinya seluruh Tahap 1 dan Tahap 2, termasuk koneksi SQLite dan CSV, dan semuanya sudah dikerjakan. Butir Tahap 3 tidak masuk v0.4.

**Tab tabel.** Pilihan jumlah baris, sort lewat header, dan perbaikan filter diminta pemilik produk. Rinciannya:

- Tabel dibuka dengan 50 baris. Pilihannya 5, 10, 50, 100, 500, dan 1.000 baris per halaman. Batas 500 baris di editor query tidak berubah.
- Klik header mengurutkan naik, lalu turun, lalu kembali ke urutan awal. Pengurutan dijalankan server atas seluruh tabel. Primary key ditambahkan sebagai pengurut terakhir agar halaman stabil.
- Filter berupa baris kondisi: kolom, operator, nilai. Kondisi digabung dengan AND atau OR, dan operator mengikuti tipe kolom (`=`, `≠`, `<`, `>`, antara, berisi, diawali, salah satu dari, kosong, tidak kosong).
- Nilai filter dikirim sebagai parameter, tidak disambung ke teks SQL. Nama kolom dicocokkan dengan struktur tabel dan operator dengan daftar tetap.
- Kolom tidak dibungkus fungsi bila tidak perlu, supaya indeks tetap bisa dipakai. Filter dijalankan saat Apply atau Enter, bukan setiap ketikan.
- Halaman berikutnya dideteksi dengan mengambil satu baris lebih, tanpa `COUNT(*)` otomatis.
- Mengubah sort, filter, atau jumlah baris kembali ke halaman pertama, dan terkunci selama ada draf edit.

**SQLite.** Koneksi berupa berkas, tanpa host, SSH, TLS, atau kata sandi. Cakupan v0.4: membuka berkas yang ada, menjelajah, query, edit data dengan tinjauan, dan melihat struktur. Perancang tabel untuk SQLite menyusul, karena `ALTER TABLE` SQLite terbatas.

**CSV.** Koneksi berupa satu berkas atau satu folder; setiap berkas menjadi satu tabel. Isinya dimuat ke SQLite sementara, sehingga bisa di-query dengan SQL, termasuk `JOIN` antarberkas. Pemisah, header, dan tipe kolom dideteksi dan bisa diubah. Koneksi ini baca-saja (diputuskan 24 Desember 2026): berkas asli tidak pernah diubah, dan Refresh memuat ulang isinya.

**Query tersimpan.** Kebutuhan menyimpan query berulang, misalnya untuk laporan, sebagai berkas `.sql` sudah diputuskan pemilik produk. Rinciannya:

- `Ctrl/⌘ + S` menyimpan query dengan nama. Menyimpan lagi memperbarui berkas yang sama.
- Query tampil dalam grup **Queries** di bawah database-nya, seperti di Navicat. Dari sana query bisa dibuka, diganti namanya, dan dihapus.
- Membuka query tersimpan tidak langsung menjalankannya.
- Setiap query adalah berkas teks biasa di folder data aplikasi (`.sql`, atau `.json` untuk MongoDB), dengan izin `0600` di sistem Unix. Berkas bisa dibuka dengan aplikasi lain.
- Hanya teks yang disimpan pengguna yang ditulis ke disk. Hasil query dan riwayat tidak ikut disimpan.
- Menutup tab atau aplikasi dengan teks yang belum disimpan menawarkan Save, Don't save, atau Cancel.

**Tahap 1: perbaiki yang dijanjikan** (selesai di v0.4.0)

- Tutup semua celah P1 di bagian 8. Celah P0 sudah selesai di v0.3.0.
- Tambahkan tes integrasi PostgreSQL, MySQL, dan MongoDB di CI, termasuk untuk perancang tabel.

**Tahap 2: lengkapi alur harian** (selesai di v0.4.0)

- Batalkan query yang sedang berjalan.
- Hapus baris dan set `NULL`, melalui tinjauan yang sama.
- Tampilkan beberapa hasil query secara terpisah, beserta tipe kolomnya.
- Autocomplete tabel dan kolom di editor.
- Query tersimpan, termasuk peringatan sebelum membuang teks yang belum disimpan.
- Pilihan jumlah baris, filter, dan sort di server pada tab tabel, bukan hanya pada baris yang sudah dimuat.
- Koneksi SQLite dan CSV.
- Urutan baris yang stabil pada pratinjau tabel.

**Tahap 3: perluas**

- Mode baca-saja per koneksi, misalnya untuk produksi. Pembatasan ditegakkan di engine.
- Salin baris sebagai INSERT, JSON, atau CSV.
- Pulihkan tab setelah aplikasi dibuka ulang.
- Ekspor JSON dan ekspor hasil penuh.

**Tahap 4: mendekati cakupan Navicat Premium**

Urutan dan rinciannya belum ditetapkan.

- Pengelolaan pengguna dan hak akses (masuk v0.5).
- Backup dan restore.
- Sinkronisasi struktur dan data antar-database.

## 10. Kriteria penerimaan Tahap 1 [Usulan]

- [ ] Update, insert, dan impor CSV di PostgreSQL berhasil untuk setiap tipe yang disarankan perancang tabel, termasuk nilai `NULL`.
- [x] Bila baris berubah sejak dimuat, commit gagal dan tidak ada perubahan yang tersimpan.
- [x] Mode TLS wajib menolak server tanpa TLS dan sertifikat yang tidak cocok, di ketiga engine.
- [x] TLS lewat SSH memverifikasi nama server yang diisi pengguna.
- [x] Batas koneksi berlaku di ketiga engine.
- [x] Edit dokumen MongoDB tidak menimpa perubahan orang lain dan tidak mengubah tipe angka yang tidak disentuh.
- [ ] Perancang tabel dapat membuat dan mengubah tabel di PostgreSQL dan MySQL; perubahan yang gagal di PostgreSQL tidak meninggalkan sisa.
- [ ] Contoh connection string di formulir dapat dipakai setelah nilainya diganti.
- [ ] `SELECT` pada tabel berisi satu juta baris mengembalikan 500 baris tanpa memuat seluruh hasil ke memori.
- [ ] Tes integrasi untuk skenario di atas berjalan di CI.

**Tab tabel, SQLite, dan CSV (v0.4)**

- [x] Tabel dibuka dengan 50 baris, dan setiap pilihan jumlah baris mengembalikan jumlah yang benar.
- [x] Sort dan filter berlaku atas seluruh tabel, dan berpindah halaman tidak mengulang atau melewatkan baris selama data tidak berubah dan tabel memiliki primary key.
- [x] Nilai filter berisi tanda kutip atau potongan SQL diperlakukan sebagai data biasa.
- [x] Berkas SQLite bisa dibuka, di-query, dan diedit dengan jaminan transaksi yang sama seperti EDT-4.
- [x] Berkas CSV bisa di-query dan digabung dengan `JOIN`, dan berkas aslinya tidak berubah.

**Query tersimpan (v0.4)**

- [x] Query yang disimpan muncul lagi di bawah database yang sama setelah aplikasi dibuka ulang.
- [x] Menyimpan ulang memperbarui berkas yang sama, dan nama yang sudah dipakai tidak tertimpa tanpa konfirmasi.
- [x] Menutup tab atau aplikasi tidak membuang teks yang belum disimpan tanpa konfirmasi.

## 11. Ukuran keberhasilan [Usulan]

Kode tidak memuat telemetri, jadi ukuran berikut memakai sumber yang sudah ada:

- Tidak ada laporan kehilangan data atau kebocoran kredensial.
- Semua skenario edit dan koneksi lolos tes integrasi sebelum rilis.
- Tren unduhan per rilis dan jumlah isu terbuka di GitHub.

Target angka perlu ditetapkan pemilik produk.

## 12. Pertanyaan terbuka

1. Siapa pengguna utama: developer individu, atau tim yang mengakses produksi? Jawabannya menentukan prioritas mode baca-saja.
2. Query yang disimpan pengguna boleh ditulis ke disk (diputuskan 24 Desember 2026). Apakah riwayat dan tab yang belum disimpan juga boleh, mengingat isinya bisa sensitif?
3. Apakah batas 500 baris tetap berlaku untuk ekspor?
4. Apakah MongoDB perlu setara dengan SQL untuk edit, indeks, dan impor?
5. Apakah telemetri opt-in dapat diterima?
6. Apakah notarisasi macOS (memerlukan akun Apple Developer berbayar) masuk rencana rilis?

## 13. Perubahan sejak v0.2.0

| Versi | Tanggal | Perubahan utama |
| --- | --- | --- |
| 0.2.1 | 23 Desember 2026 | Perbaikan penerbitan installer di GitHub Releases. |
| 0.3.0 | 23 Desember 2026 | Layar sambutan dan panduan awal, data demo dihapus, perancang tabel, pengelolaan database/skema/view, Empty table, dashboard sebagai halaman awal, serta perbaikan edit, TLS, dan pesan kesalahan PostgreSQL. |
| 0.3.1 | 23 Desember 2026 | Folder koneksi dengan seret-lepas, tab Objects permanen, membuka database tanpa tab query, dan pembaruan untuk instalasi deb, rpm, dan MSI. |
| 0.4.0 | 24 Desember 2026 | Koneksi SQLite dan CSV, query tersimpan, autocomplete, tab tabel dengan sort dan filter di server, hapus baris dan isi `NULL`, Stop, beberapa hasil per eksekusi, serta perbaikan Server name, batas koneksi MySQL, dan edit dokumen MongoDB. |
