# Instruksi workflow Bakpau — pemakaian API purchasing (v1)

Dokumen ini adalah artefak yang **ditinjau**, bukan perubahan pada bot,
webhook, poller, atau skills profil. Tidak ada poller baru; Bakpau tetap
menerima file dari kanal yang sudah ada (Telegram/WhatsApp existing), lalu
memanggil API ini.

## 0. Yang sudah terpasang

Di profil `bakpau-finance` hanya dua kunci yang ditambahkan:

```
BAKPAU_API_BASE_URL=https://<host>
BAKPAU_API_TOKEN=bpk.<keyId>.<secret>
```

Tidak ada skill/plugin/memory/cron/model yang diubah. Token **bukan**
service_role, **bukan** password Novi, **bukan** token bot. Rotasi/revoke
dilakukan di server (`BAKPAU_API_REVOKED`), bukan dengan mengubah profil.

## 1. Cek koneksi (tanpa mencetak rahasia)

```bash
node scripts/bakpau-api-client/client.mjs doctor
```

Keluaran hanya: host, keyId, fingerprint 12 hex, timeout, daftar perintah.
Kalau `doctor` gagal → jangan lanjut; laporkan ke DAT.

## 2. Tarik data purchasing (baca)

```bash
# master
node client.mjs read masters/projects --limit 200
node client.mjs read masters/materials --limit 200 --offset 200
node client.mjs read masters/vendors --limit 200

# PR
node client.mjs read purchase-requests --status APPROVED --limit 100
node client.mjs read purchase-request-items --pr-id <uuid>

# pembelian + status fisik
node client.mjs read purchases --limit 100 --order created_at.desc
node client.mjs read purchase-items --receiving-id <uuid>
node client.mjs read physical-status --limit 100
```

Aturan:

* **Pagination wajib** — jangan menganggap halaman pertama adalah seluruh data.
  Baca `page.total` dan ulangi dengan `offset` sampai habis.
* Filter ID/kode bersifat **literal**. `A-12` ≠ `A12`. Jangan "menebak" kode
  yang mirip; kalau tidak ada hasil, laporkan apa adanya.
* Kalau server menjawab `400 unknown_parameter`, itu berarti filter tidak
  dikenal — jangan mengulang dengan nama lain; baca kontrak §3.

## 3. Kirim pembelian hasil ekstraksi file

Alur: file → agen mengekstrak → **payload terstruktur** → API.

```bash
node client.mjs create --file /path/nota-2026-10-20.json
# atau dari pipe
cat nota.json | node client.mjs create
```

Bentuk payload ada di `docs/bakpau-api-contract.md` §4.

Aturan yang **tidak boleh dilanggar**:

1. **Jangan mengarang.** Qty/harga/proyek/tanggal yang tidak terbaca harus
   dikirim sebagai `ambiguous: true` + `ambiguousFields`, BUKAN diisi 0, 1,
   atau nilai "kira-kira". Server akan menolak 422 dan tidak menulis apa pun.
2. **`idempotencyKey` stabil per dokumen.** Satu file = satu kunci. Retry
   memakai kunci yang SAMA.
3. **Jangan retry create otomatis.** Kalau client mengembalikan
   `code: transport_unknown`, hasil tidak diketahui: ulangi dengan kunci yang
   sama (server akan menjawab `ignored_duplicate_event` bila sudah tercatat).
4. **Raw image ref bukan OCR.** Kalau file hanya berupa gambar dan agen tidak
   bisa mengekstrak, kirim ke manusia untuk klarifikasi. API tidak melakukan OCR.
5. **Satu nota = satu vendor + satu tanggal.** Nota lintas proyek boleh (alokasi
   per baris), tetapi proyek harus eksplisit per baris.
6. **Pembelian bukan penerimaan fisik.** Jangan mengharapkan serah terima,
   invoice, atau pembayaran otomatis dari create.

## 4. Membaca hasil create

Respons sukses (`201`) memuat `receivingId`, `invoiceNo`, `totals`, `items`,
dan `readback`. **Klaim "tercatat" hanya boleh bila `status === "tercatat"` dan
`readback.ok === true`.** Untuk verifikasi ulang independen:

```bash
node client.mjs read purchases --id <receivingId>
node client.mjs read purchase-items --receiving-id <receivingId>
```

Bandingkan `items[].qty`/`harga`/`project_id` dengan payload yang dikirim.
Kalau berbeda, laporkan sebagai kegagalan — jangan dianggap sukses.

## 5. Kode hasil yang perlu ditangani berbeda

| HTTP | code | Tindakan Bakpau |
|---|---|---|
| 201 | — | sukses; simpan `receivingId`, verifikasi readback |
| 200 | `ignored_duplicate_event` | sudah tercatat sebelumnya; **jangan** kirim ulang |
| 200 | `duplicate_evidence` | nota sama sudah ada (kanal lain); tampilkan nomor lama |
| 401 | `missing_token`/`invalid_token`/`token_revoked` | hentikan, laporkan ke DAT (token perlu diperbaiki) |
| 403 | `insufficient_scope` | hentikan; token tidak berizin untuk operasi ini |
| 422 | `invalid_payload` | perbaiki payload; **tidak ada** yang tersimpan |
| 422 | `ambiguous_extraction` | minta konfirmasi manusia; **tidak ada** yang tersimpan |
| 422 | `unknown_reference` | vendor/proyek/PR tidak ada di master; jangan buat master baru |
| 429 | `rate_limited` | tunggu `Retry-After` detik |
| 503 | `create_disabled` | **tulis belum diaktifkan** (gate review). Jangan akali; laporkan ke DAT |
| 503 | `atomic_rpc_unavailable` | fungsi transaksi bersama belum ada; jangan akali, jangan pecah jadi beberapa panggilan |
| 503 | `ledger_unavailable` | jalur tulis belum aktif (DDL belum diterapkan); laporkan, jangan akali |
| 503 | `api_not_configured` | deployment belum punya token; laporkan |

**Catatan penting tentang create:** sampai gate review lulus, server menjawab
`503 create_disabled` untuk SEMUA permintaan create, termasuk payload yang
sudah valid. Itu disengaja. Bakpau boleh menyiapkan payload dan menguji
`doctor`/`read`, tetapi tidak boleh menganggap create siap produksi.

## 6. Batas yang tetap berlaku

* Endpoint Purchasing lama tidak menerima SQL, DDL, user-listing, role/password, atau operasi di luar kontraknya. Untuk izin lintas modul yang terpisah, lihat bagian 8.
* Tidak mengubah parser menjadi fuzzy project name.
* Notifikasi hasil hanya ke Telegram DM DAT (bukan WA, bukan Novi).
* File asli tidak dipindah/diarsipkan oleh API.

## 7. Stok workshop keluar → Project Finance

1. PIC konfirmasi **Serah Terima → Ambil dari Gudang**, lalu kirim **ID untuk Bakpau** dari Riwayat. Nota masuk gudang adalah stok, bukan biaya proyek. Untuk pembelian langsung proyek, pertahankan alur nota Finance yang sudah ada, tanpa syarat PR.
2. Jalankan `node scripts/bakpau-api-client/client.mjs warehouse-issue <transferId>`. API `POST /api/bakpau/v1/warehouse-issue` menerima `{ "transferId": "<uuid>" }` dan membutuhkan scope `finance:warehouse-issue:read`. Hasilnya berisi material, proyek, jumlah, total nilai FIFO, serta lot dan nota sumber. `404`: jangan pakai harga master atau Rp0 sebagai pengganti; minta PIC rekonsiliasi stok lama, bukti, atau kode proyek. `503`: cek deployment/akses dan jangan mencatat dari tebakan.
3. Di `COST ITEMS`, cari `Document Reference` yang sama dengan `data.documentRef` (`WS:<uuid>`), termasuk baris pending. Pakai baris yang sudah ada; jangan buat lagi baik sebagai biaya nota baru maupun biaya stok keluar kedua. Satu transfer = satu baris agregat, bukan satu baris per lot. Isi kode proyek, tanggal, jumlah, dan **Total Biaya** dari `projectNo`, `date`, `quantity`, dan `amount`. Jangan gunakan harga acuan atau membulatkan harga rata-rata untuk menghitung ulang total. Konfirmasi di alur Finance yang sudah ada; hanya `CONFIRMED` tampil di Project Finance setelah sinkronisasi.

**Aktivasi:** pastikan migrasi Compact Ops 24 Okt sudah aktif, terapkan migrasi `2026-11-27_project_finance_cost_items.sql`, lalu jalankan daemon Drive dengan kedua modul Python (`drive_cost_sync.py` dan `project_finance_items.py`) dan env `DRIVE_SYNC_PROJECT_FINANCE_ITEMS=1`. Verifikasi header/format aktual `COST ITEMS` dan satu sinkronisasi berhasil sebelum deploy UI. Scope Finance hanya untuk token Bakpau yang berwenang; service key tetap di server, hanya dipakai endpoint ini untuk memanggil RPC satu transfer. Endpoint baca Purchasing lama tetap tunduk pada RLS. Pada Hermes, gunakan CLI terbaru dan instruksi pencatatan di atas. Uji ulang satu ID dua kali; hanya satu biaya boleh muncul.

Tombol **Perbarui** di Project Finance membaca ulang hasil sync terakhir. Untuk meminta sync dari Google Sheets, gunakan **Finance → Cost Drive → Refresh dari Drive**. Bila suatu snapshot ditolak karena referensi ganda atau data tidak sah, snapshot terakhir tetap utuh; cek status sync dan koreksi baris di Sheet.

## 8. Operasi lintas modul atas instruksi DAT

`node scripts/bakpau-api-client/client.mjs app catalog` menampilkan resource, filter, field, dan operasi yang tersedia. Kirim payload dengan `app --file <payload.json>` atau lewat stdin. Contoh bentuk payload tambah draf:

```json
{"operation":"create","resource":"purchase-requests","data":{"title":"Pengadaan plywood"},"reason":"Instruksi DAT: siapkan draf PR plywood","idempotencyKey":"pr-plywood-001"}
```

Gunakan ID tepat dari `list`/`get`. Untuk `update` kirim `id` dan hanya field yang diubah; untuk `delete` kirim `id` tanpa `data`. Sertakan `reason` dan `idempotencyKey` untuk setiap mutasi. Saat hasil tidak pasti, ulangi payload dan key yang sama; jangan membuat transaksi kedua. `409` berarti ada konflik atau catatan terkunci: periksa status, jangan mencoba menghapus relasinya untuk memaksa.

- Master proyek, vendor, material, CRM, draf PR/baris, Budgeting, draf invoice, dan entri upah yang belum terikat totalan mendukung tambah/edit/hapus sesuai katalog. Entri dengan dependensi tidak dihapus otomatis.
  Kasbon hanya bisa dibaca lewat `/app`. Untuk mencari tukang, membaca riwayat kasbon, mencatat kasbon, atau mengoreksi kasbon yang belum masuk totalan (termasuk draf), gunakan `POST /api/bakpau/v1/kasbon` atau `client.mjs kasbon --file <payload.json>` dengan `BAKPAU_API_TOKEN` yang sama. Pelunasan, penghapusan kasbon, dan totalan tidak tersedia lewat endpoint kasbon.
- Nota lewat `/purchases` dan `/purchases/edit` (koreksi/void baris). Stok aktual berubah lewat Serah Terima FIFO, bukan lewat edit material. Serah Terima final dan snapshot closing tidak bisa ditimpa atau dihapus. Invoice terbit hanya bisa dibatalkan jika statusnya mengizinkan; penerbitan dan pembayaran tetap lewat alur Invoice.
- Finance/Project Finance membaca snapshot. Koreksi biaya di sumber `COST ITEMS` dan sinkronkan; `/app` tidak menulis ke Google Sheets. Totalan bisa dibuat sebagai draf (§10). Menu turunan dan Settings bukan resource CRUD.

## 9. Catat dan koreksi kasbon tukang

1. Cari tukang dengan `{"action":"workers"}`; gunakan kode tukang aktif yang sudah dikonfirmasi. Baca riwayat dengan `{"action":"list","tukangKode":"kode-terkonfirmasi"}`. Bisa filter `id`; lanjutkan halaman dengan `nextOffset` jika ada.
2. Untuk kasbon yang sudah dibayarkan, kirim `action: "create"`, `tukangKode`, `tanggal` (`YYYY-MM-DD`), `nominal` (rupiah bulat positif), dan `idempotencyKey` (UUID v4). Opsional: `metode` (`Tunai`, `Transfer`, `Lainnya`), `deskripsi`, `bukti` (URL HTTPS). API mencatat, bukan mengirim uang.
3. Untuk koreksi, kirim `action: "update"`, `id`, `expectedUpdatedAt` dari `updated_at` (salin persis), UUID v4 baru untuk tindakan koreksi, dan hanya field yang berubah: `tanggal`, `nominal`, `metode`, `deskripsi`, atau `bukti`. Jika `record_changed`, baca ulang sebelum memutuskan. Jika `kasbon_linked`, lanjutkan lewat operator, bukan lewat API.

Simpan UUID per tindakan. Jika hasil belum jelas, kirim ulang payload dan UUID yang sama; UUID berbeda tidak mencegah duplikat. Jangan laporkan sukses sebelum CLI mengembalikan `accepted: true` dengan ID. Untuk koreksi, baca kembali baris itu sebelum melaporkan nilai akhirnya.

## 10. Buat draf Totalan upah

Gunakan `POST /api/bakpau/v1/app` atau `client.mjs app --file <payload.json>` dengan `BAKPAU_API_TOKEN` yang sama (`app:read` dan `app:write`). Ambil ID tukang dari `upah-workers`, ID proyek dari `upah-projects` (bukan master `projects`), dan ID kasbon dari `upah-kasbon`. Gunakan hanya proyek selesai, belum diarsipkan, dan belum ditotal untuk tukang tersebut. Pilih hanya entri KASBON yang belum terpotong dengan tanggal paling lambat tanggal Totalan; kosongkan `kasbon_ids` jika tidak ada potongan.

```json
{"operation":"create","resource":"upah-totalan","data":{"tukang_id":"10000000-0000-4000-8000-000000000001","tanggal":"2026-11-30","project_ids":["10000000-0000-4000-8000-000000000002"],"kasbon_ids":[]},"reason":"Instruksi DAT: siapkan draf Totalan","idempotencyKey":"totalan-draft-001"}
```

Server menentukan nomor dan menghitung upah serta potongan dari data tersimpan. Hasil memuat ID, nomor, nilai bersih, dan `final: false`; `pembayaran_aktual` dimulai dari nol. API tidak bisa mengubah, menghapus, finalisasi, atau mencatat pembayaran dan penyesuaian Totalan. Baca ulang lewat `get` menggunakan ID hasil `create`. Jika respons tidak pasti, ulangi payload dan `idempotencyKey` yang sama.

Setelah uang benar-benar dibayarkan, operator admin membuka **Upah & Kasbon → Totalan & Slip → Daftar Riwayat Totalan** dan memilih **Catat pembayaran** pada draf yang sama. Masukkan total rupiah yang sudah dibayar untuk slip itu, bukan nominal tambahan. **Ubah pembayaran** mengoreksi total tersebut. Saldo dan status slip diperbarui tanpa mengirim uang, membuat Totalan baru, atau mengubah alokasi proyek dan kasbon. Totalan final atau yang saldonya sudah dialihkan tidak dapat diedit lewat aksi ini.

Untuk aktivasi, pasang migrasi `2026-11-30_bakpau_totalan_draft.sql` setelah skema Upah & Kasbon dan ledger `bakpau_app_events` tersedia, sebelum merilis API. Migrasi akan menolak data lama yang menautkan proyek atau kasbon yang sama ke lebih dari satu Totalan; rekonsiliasi duplikat terlebih dahulu jika ada.

