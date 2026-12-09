# Katalog API V2 — Bakpau & Web UI

Kontrak target implementasi `/api/v2`. [Katalog JSON](../public/api-v2-catalog.json) tersedia di `/api-v2-catalog.json`; berisi metode, path relatif, `operationId`, filter yang diterima, field input, dan status sukses. Placeholder `{id}` adalah UUID resource V2. Endpoint di bawah berbagi kontrak yang sama untuk Web UI dan Bakpau.

## Kredensial, header, dan audit

| Header | Kontrak |
| --- | --- |
| `Authorization` | `Bearer <session-access-token>` untuk operator/admin; Bakpau boleh memakai `Bearer <token>` sebagai alternatif header di bawah. |
| `x-bakpau-token` | Token Bakpau mentah tanpa `Bearer`. Kirim hanya satu kredensial; dua header sekaligus → `400 INVALID_REQUEST`. |
| `Content-Type` | `application/json` jika ada body JSON. |
| `Idempotency-Key` | Wajib untuk `POST`, `PATCH`, `DELETE`; nilai unik per maksud penulisan, 1–255 karakter. Pakai kembali kunci yang sama saat mengulang permintaan yang sama. |

Bakpau memakai satu token aktif dengan scope `full_access`; bersama admin, token ini dapat membaca, menulis, finalisasi, batal, dan hapus sesuai aturan bisnis yang sama. Operator memakai modul pengadaan/stok (`vendors`, `materials`, `purchase-requests`, `purchases`, `handovers`) dan `projects` (baca semua, buat/ubah hanya proyek `ACTIVE`, tanpa hapus). Hanya admin manusia boleh mengelola token. Penulisan mengaudit aksi, record, dan identitas autentikasi (`human` atau `ai_agent`), tanpa kredensial. Gunakan HTTPS.

Jika pembacaan di Invoice Penjualan mendapat `401 INVALID_SESSION`, Web UI mencoba memperbarui sesi Supabase dan mengulang GET sekali dengan sesi baru milik pengguna yang sama. Web UI tidak mengirim ulang mutasi secara otomatis. Klien yang mengirim kredensial eksplisit, termasuk Bakpau, tetap memakai kredensial tersebut.

Idempotensi dicatat per aktor (`actor_type`, `actor_id`). Fingerprint mencakup metode, path, parameter query, dan body JSON kanonik. Replay permintaan identik mengembalikan status dan hasil tersimpan tanpa mutasi ulang; kunci sama untuk permintaan berbeda → `409 IDEMPOTENCY_CONFLICT`. Jika kunci identik masih diproses, ulangi dengan kunci yang sama. RPC mutasi mencatat hasil idempoten dan audit secara atomik. Untuk operasi non-RPC, `429` dan `5xx` tidak disimpan sebagai hasil replay; API mencoba melepaskan klaim agar kunci yang sama bisa dipakai saat retry. Kegagalan menyimpan hasil replay tidak mengubah respons sukses. Penerbitan token tidak menyimpan secret plaintext di hasil replay: status dan metadata dapat diulang, `token` hanya tampil pada respons awal.

## Respons dan status stabil

```json
{"ok":true,"data":{"id":"1ba5ea0c-0e5c-4d55-85d4-1334f8679789"},"error":null}
```
```json
{"ok":false,"data":null,"error":{"code":"VALIDATION_FAILED","message":"Kuantitas harus positif","details":{"field":"items.0.qty"}}}
```

List memakai `data: {items, next_cursor}`. Kirim `limit` (default 50, maksimum 200) dan `cursor` dari `next_cursor`; `null` menandai halaman terakhir. Urutan list `created_at DESC, id DESC` kecuali dicatat lain. Gunakan filter yang didaftarkan pada operasi; kursor berlaku pada filter yang sama. Nominal IDR dan kuantitas dikirim sebagai string desimal (mis. `"15000"`, `"2.5"`), tanggal `YYYY-MM-DD`, timestamp ISO 8601 dengan zona. DELETE sukses mengembalikan `data: {id, deleted: true}`. PDF sukses mengembalikan biner `application/pdf` dengan `Content-Disposition: attachment`; kesalahannya tetap JSON.

| HTTP | Kode / arti |
| --- | --- |
| `200`, `201` | Sukses / resource baru dibuat. |
| `400` | `INVALID_REQUEST` (mis. JSON rusak, query tak dikenal), `IDEMPOTENCY_KEY_REQUIRED`. |
| `401`, `403` | `UNAUTHENTICATED`, `TOKEN_REVOKED` / `FORBIDDEN`. |
| `404`, `405` | `NOT_FOUND` / `METHOD_NOT_ALLOWED` (dengan header `Allow`). |
| `409` | `CONFLICT` (mis. referensi duplikat), `INVALID_STATE` (transisi terlarang), `IDEMPOTENCY_CONFLICT`, `REQUEST_IN_PROGRESS`. |
| `415`, `422` | `UNSUPPORTED_MEDIA_TYPE` / `VALIDATION_FAILED` (field atau aturan input tidak sah). |
| `429`, `500`, `503` | `RATE_LIMITED` (ikuti `Retry-After`), `INTERNAL_ERROR`, `UNAVAILABLE`. |

Klien bercabang berdasarkan HTTP dan `error.code`, bukan `message`; `details` opsional atau `null`. Jangan retry kesalahan input tanpa koreksi.

Untuk konflik RPC yang dipetakan sebagai `409 INVALID_STATE`, `error.details[0].reason` membedakan kondisi seperti `PROJECT_DONE`, `OPEX_LINKED_TO_PETTY_CASH`, `INVOICE_NOT_PAYABLE`, `NEGATIVE_GROSS_WAGES`, dan `KASBON_UNAVAILABLE`. Gunakan `error.code` bila `reason` tidak ada.

## Endpoint per modul

Semua path di bawah diawali `/api/v2`; `/{id}` menempel pada koleksi modul yang disebut. Rincian body dan filter ada di JSON.

| Modul | Baca | Tulis dan aksi |
| --- | --- | --- |
| `projects` | `GET /projects`, `GET /projects/{id}` | `POST /projects`, `PATCH/DELETE /projects/{id}`. Proyek lama: filter `status=DONE`, bukan endpoint lain. Closing ada di Finance. |
| `customers` | `GET /customers`, `GET /customers/{id}` | `POST /customers`, `PATCH/DELETE /customers/{id}`. |
| `vendors` | `GET /vendors`, `GET /vendors/{id}` | `POST /vendors`, `PATCH/DELETE /vendors/{id}`; untuk vendor yang sudah dirujuk, nonaktifkan dengan `is_active=false`. |
| `materials` | `GET /materials`, `GET /materials/{id}`, `GET /materials/{id}/stock-movements` | `POST /materials`, `PATCH/DELETE /materials/{id}`, `POST /materials/{id}/stock-movements` untuk `OPENING_BALANCE` atau `ADJUSTMENT`. |
| `purchase-requests` | `GET /purchase-requests`, `GET /purchase-requests/{id}` | `POST /purchase-requests`, `PATCH /purchase-requests/{id}` saat belum ada pembelian terkait, `POST /purchase-requests/{id}/cancel`. |
| `purchases` | `GET /purchases`, `GET /purchases/{id}` | `POST /purchases` (dengan/tanpa PR), `PATCH /purchases/{id}` (catatan/bukti), `PATCH /purchases/{id}/payment`, `POST /purchases/{id}/void`. |
| `handovers` | `GET /handovers`, `GET /handovers/{id}` | `POST /handovers`, `POST /handovers/{id}/confirm` dengan bukti fisik. |
| `ops` | `GET /ops/summary`; `GET /ops/material-recap` dan `/ops/material-recap/{projectId}` untuk rekap pengadaan per proyek; `GET /ops/change-log` untuk riwayat perubahan yang diizinkan. | Baca saja; buat transaksi melalui endpoint PR, pembelian, atau serah terima. |
| `finance` | `GET /finance`, `GET /finance/projects/{id}`; `GET /finance/projects/{id}/opening-balance` dan `/closing` | `POST /finance/projects/{id}/opening-balance`, `POST /finance/projects/{id}/extra-costs`, `POST /finance/projects/{id}/closing`. Dashboard memakai ringkasan Finance untuk pengguna berwenang dan list operasional. |
| `upah` | `GET /upah`, `GET /upah/{id}`, `GET /upah/workers` | `POST /upah/workers`, `PATCH /upah/workers/{id}`, `POST /upah` dengan `wage_type=BORONGAN` atau `HARIAN`. |
| `kasbon` | `GET /kasbon`, `GET /kasbon/{id}`, `GET /kasbon/balances` | `POST /kasbon` dengan `entry_type=KASBON`, `POTONGAN`, atau `PELUNASAN`. |
| `boqs` | `GET /boqs`, `GET /boqs/{id}`, `GET /boqs/{id}/pdf`. PDF memakai header A4 dengan judul rata kanan dan label kolom di tengah. | `POST /boqs`, `PATCH /boqs/{id}`. Nilai BOQ bukan realisasi Finance. |
| `invoices` | `GET /invoices`, `GET /invoices/{id}`, `GET /invoices/{id}/pdf` | `POST /invoices`, `PATCH/DELETE /invoices/{id}` untuk draf; `POST /invoices/{id}/issue`, `/payments`, `/void`. Template PDF mengikuti `brand=NOIR` atau `brand=KABINEKU` yang tersimpan. |
| `api-tokens` | `GET /api-tokens` (metadata saja) | `POST /api-tokens` menerbitkan satu token; `POST /api-tokens/{id}/revoke` mencabutnya. Cabut token aktif dulu sebelum menerbitkan pengganti; penerbitan ganda → `409 CONFLICT`. |

## Aturan lintas endpoint

- **Log Perubahan:** Admin dan Operator dapat menyaring audit Operasional berdasarkan modul, akun pelaku, dan tanggal inklusif WIB. Akun Bakpau tampil sebagai pelaku, tetapi token Bakpau tidak dapat membaca log. Operator tidak melihat nilai kontrak proyek atau entri yang hanya mengubah nilai itu. Respons tidak memuat snapshot mentah, kontak, rekening, catatan bebas, atau lampiran. Dashboard dan Rekap tidak mencatat perubahan sendiri; riwayat hanya mencakup operasi yang sudah menulis audit, tanpa backfill.
- **Master:** hapus hanya bila belum dirujuk transaksi. `current_stock` hanya dibaca; saldo awal stok dicatat sekali sebagai `OPENING_BALANCE` positif (stok nol tidak memerlukan mutasi). Penyesuaian menggunakan delta bertanda dan alasan; tidak boleh menghasilkan stok negatif.
- **PR & pembelian:** `project_id=null` pada PR berarti gudang. Status PR: `OPEN`, `PARTIAL`, `FULFILLED`, `CANCELLED`; progres berasal dari pembelian yang sah. `purchase_request_id=null` atau tidak dikirim berarti pembelian langsung; `purchase_request_item_id` juga kosong. Jika terkait PR, setiap item mengacu pada item PR yang cocok dan alokasi proyek/gudang harus sama. `allocation_type=project` mewajibkan `project_id`; `warehouse_stock` mewajibkan `project_id=null`. `payment_status` (`UNPAID`, `PARTIAL`, `PAID`) terpisah dari alokasi dan status barang.
- **Rekap Material Proyek:** detail menampilkan PR, nota, dan serah terima, termasuk riwayat proyek `DONE`. Pada PR, `vendor_id` boleh kosong dan tidak menggantikan `vendor_id` pada nota pembelian. Pengadaan dan penerimaan dihitung per item dari transaksi final; draf serah terima tidak mengurangi sisa nota.
- **Stok & serah terima:** pembelian `warehouse_stock` memposting stok saat dicatat; pembelian langsung untuk proyek tidak lewat stok gudang. Item serah terima berasal dari `project_purchase_item_id` atau dari stok gudang dengan `warehouse_unit_cost`, tidak keduanya. Konfirmasi dengan `proof_path` memposting pengeluaran barang dari gudang; barang pembelian proyek tidak dibebankan dua kali. Void membalik mutasi stok yang relevan; tolak jika stok akan negatif atau nota proyek sudah dikonfirmasi diserahterimakan.
- **Replay serah terima:** `POST /handovers` memakai RPC yang sama untuk draf dan `auto_confirm: true`. Replay sukses dengan `Idempotency-Key` yang sama tetap mengembalikan `201` dengan `handover_items`. Untuk cache lama yang hanya menyimpan header, API membaca item yang sudah tersimpan tanpa mengulang konfirmasi atau mutasi stok. Replay draf yang gagal mengembalikan error tersimpan dan status HTTP aslinya jika tersedia.
- **Finance:** kirim `cutoff_date` dan tiga saldo biaya (`material_cost`, `labor_cost`, `other_cost`) bersama. Snapshot mencakup tanggal cut-off; ringkasan menambah biaya transaksi bertanggal sesudahnya. Pembelian proyek yang tidak di-void masuk biaya tanpa menunggu pembayaran. Closing menghitung ulang total di server, menyimpan snapshot, dan mengubah `ACTIVE` → `DONE` secara atomik; klien tidak mengirim total closing.
- **Upah & kasbon:** catat kasbon terpisah dari biaya upah. `POTONGAN` boleh dikaitkan ke `upah_entry_id` pekerja yang sama; `POTONGAN` maupun `PELUNASAN` tidak boleh melebihi sisa kasbon. `GET /kasbon/balances?open=true` menyaring saldo positif per pekerja.
- **BOQ:** Admin dan Bakpau Full Access dapat membuat draf dengan `project_id` kosong (`null` atau tidak dikirim) atau UUID proyek `ACTIVE`. Pada PATCH draf, tidak mengirim `project_id` mempertahankan tautan, sedangkan `null` melepas tautan yang memenuhi aturan proyek. `SENT` tetap memerlukan proyek aktif. Field draf tidak bisa diubah setelah `SENT`.
- **Invoice:** brand menentukan template, bukan endpoint. `DRAFT` belum bernomor; `issue` mengalokasikan `invoice_number` dan `issued_at` dari server dan mengubah status ke `TERBIT`. Termin opsional `installments` berisi `{label, amount, due_date?}`; jadwal bukan bukti pembayaran. Pembayaran dengan bukti tidak boleh melebihi sisa piutang; pembayaran penuh mengubah status ke `TERBAYAR`. `BATAL` dan `TERBAYAR` final. Jangan hapus invoice terbit atau gunakan ulang nomor resmi.

### BOQ: Design Fee

Admin dan Bakpau Full Access memilih metode ini lewat `metadata` pada `POST /boqs` atau `PATCH /boqs/{id}` untuk draf. Jika dikirim dalam PATCH, `metadata` mengganti objek sebelumnya; pertahankan field metadata lain yang masih diperlukan. Contoh metadata:

```json
{"marginMode":"design_fee","marginRate":"10.5","adjustmentEnabled":true,"taxEnabled":true,"taxRate":"11"}
```

- `marginRate` wajib untuk `design_fee`. Kirim persentase desimal 0–100 (inklusif), berupa angka JSON atau string desimal dengan titik. Kosong, negatif, dan di atas 100 ditolak dengan `400 INVALID_REQUEST`. `discountType` tidak memengaruhi metode ini.
- `total_amount` adalah base cost: jumlah `qty × unit_price` dalam IDR penuh. Design Fee adalah `total_amount × marginRate / 100`, atau nol jika `adjustmentEnabled: false`. `quotation_total` menambahkan Design Fee sekali. PPN dihitung dari base cost + Design Fee hanya jika `taxEnabled: true`, menggunakan `taxRate` yang tersimpan (default 0 jika tidak dikirim).
- PDF mempertahankan harga satuan dan menampilkan satu baris **Design Fee** terpisah, termasuk bila nilainya nol. Ringkasan PDF mengikuti pembulatan Rp (000) yang sudah berlaku; API tetap mengembalikan total dalam desimal IDR penuh.

### Contoh: beli langsung untuk gudang

```http
POST /api/v2/purchases
x-bakpau-token: <token>
Content-Type: application/json
Idempotency-Key: nota-gudang-20261205-01
```

```json
{
  "purchase_ref":"NOTA-20261205-01",
  "vendor_id":"7b7ade62-3bd9-4e91-8dc1-16a4bc5980c9",
  "purchase_request_id":null,
  "allocation_type":"warehouse_stock",
  "project_id":null,
  "purchase_date":"2026-12-05",
  "items":[{"material_id":"58a79d2d-49f2-47bd-8a2e-edca28582540","qty":"2","unit_price":"15000"}]
}
```
