# Bakpau: tambah kasbon tukang

`POST /api/bakpau/v1/kasbon` membutuhkan token `bpk.<keyId>.<secret>` dengan izin tunggal `kasbon:create`. Izin itu tidak bisa dipakai untuk baca/tulis pembelian, edit/hapus kasbon, mencatat pelunasan, atau mengubah totalan. API mencatat transaksi yang sudah terjadi; tidak melakukan transfer.

```json
{
  "idempotencyKey": "36176d63-8321-4ea5-916c-9b56f306a70c",
  "tukangKode": "kode-tukang-yang-sudah-dikonfirmasi",
  "tanggal": "2026-11-25",
  "nominal": 100000,
  "metode": "Transfer",
  "deskripsi": "Kasbon mingguan"
}
```

Contoh di atas sintetis, bukan transaksi untuk dikirim. Gunakan kode tukang aktif dari master **Upah & Kasbon** yang dikonfirmasi operator (jangan tebak kode/deduksi dari nama). `nominal` adalah rupiah bulat positif; `metode` opsional (`Tunai`, `Transfer`, `Lainnya`); `deskripsi` dan `bukti` (URL HTTPS, tanpa kredensial) opsional. Simpan satu UUID v4 stabil per transaksi di ledger intake Bakpau. Ulangi hanya dengan UUID **dan payload** yang sama jika hasil belum diketahui; jangan membuat UUID baru untuk transaksi yang sama. Server mengembalikan `201` untuk insert, `200` untuk replay yang masih cocok, atau `409` jika payload berubah atau catatan sudah dikoreksi/dihapus. Dua UUID berbeda tidak otomatis dianggap duplikat: cek bukti sebelum mencatat.

## Aktivasi oleh operator berwenang

1. Pastikan commit deployment aktif, proyek Supabase yang digunakan, dan kolom/grant native Upah & Kasbon; uji migrasi dan API di lingkungan yang benar-benar terpisah. Jangan menguji tulis di database produksi. Migrasi draft hanya menambah ledger dan satu fungsi, tidak mengubah data yang ada.
2. Setelah review dan migrasi: tambahkan (jangan timpa token pembelian) entri `<keyId>:<sha256 dari secret>:kasbon:create` ke `BAKPAU_API_TOKENS`. Gunakan ID baru dan secret acak minimal 32 byte. Simpan nilai token utuh hanya sebagai `BAKPAU_KASBON_API_TOKEN` di profile `bakpau-finance`, bukan di chat, repo, log atau URL. Pertahankan `BAKPAU_API_TOKEN` lama. `SUPABASE_SERVICE_ROLE_KEY` tetap server-only.
3. Pada deployment yang disetujui, aktifkan `BAKPAU_API_KASBON_ENABLED=true`; default endpoint menolak semua penulisan. Verifikasi route aktif dengan permintaan tanpa token (`401`) dan permintaan autentik ber-body `{}` (`422`, tidak menyentuh DB); key kasbon harus ditolak di endpoint pembelian (`403`). Untuk menonaktifkan, matikan flag atau cabut key ID melalui `BAKPAU_API_REVOKED`, sesuai deployment yang berjalan.
4. Gunakan client dari checkout ini: `node scripts/bakpau-api-client/client.mjs kasbon --file transaksi.json`. Client memerlukan `BAKPAU_API_BASE_URL` dan `BAKPAU_KASBON_API_TOKEN` dari environment profile. Ia tidak melakukan retry otomatis. Jangan laporkan sukses tanpa `accepted: true` dan ID terkonfirmasi.

## Uji lokal

- `python3 scripts/bakpau-api-test/run.py` dengan `TMPDIR` baru: handler dan regresi pembelian.
- `npm run build` dengan konfigurasi sintetis, lalu `node scripts/bakpau-api-test/kasbon_http_smoke.mjs`: route dan client sungguhan di loopback, tanpa kredensial database.
- `psql -X -f scripts/bakpau-api-test/kasbon_db_test.sql`: **hanya** pada klaster PostgreSQL sementara yang kosong; tes memasang skema demo sendiri.
