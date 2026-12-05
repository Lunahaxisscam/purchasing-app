# Template Freeze Excel: Purchasing V1 → V2

Jalankan `node scripts/freeze-excel/generate-template.mjs <direktori-target>` dari root `purchasing-v2`. Sembilan CSV kosong selain header, UTF-8 BOM, pemisah koma. Gunakan folder baru setiap kali membuat paket; generator tidak menimpa file yang sudah ada.

## Aturan pengisian

- Sepakati cut-off akhir hari WIB bersama DAT; simpan tanggal dan jam cut-off bersama paket. `as_of_date` dan `cutoff_date` adalah tanggal WIB yang sama. Finance V2 menghitung transaksi setelah **tanggal** cut-off, sehingga cut-off tengah hari dapat menghilangkan transaksi di hari yang sama.
- Excel → **Data > From Text/CSV** → UTF-8, delimiter koma. Atur kode/ref, nomor nota, telepon, dan rekening sebagai **Text** agar angka nol di depan tidak hilang. Jangan ubah nama atau urutan header.
- Tanggal `YYYY-MM-DD`; `closed_at` pakai ISO 8601 dengan zona waktu (mis. `2026-12-05T17:00:00+07:00`). Boolean `true`/`false`. Nilai uang dalam rupiah, tanpa `Rp` atau pemisah ribuan; desimal pakai titik (maks. 12 angka desimal). Salin sebagai nilai, bukan rumus. Kosong berarti tidak diketahui/tidak berlaku; `0` berarti sudah dikonfirmasi nihil.
- Gunakan ID/kode V1 sebagai referensi bila ada; bila tidak, tetapkan kode freeze unik. Jangan cocokkan berdasarkan nama. `*_ref` dan `project_code` menunjuk nilai persis di sheet master; pemetaan ke UUID V2 dibuat saat impor.
- Kolom wajib ditulis **tebal**; kolom lainnya opsional, kecuali syarat di bawah.

| CSV | Satu baris untuk | Kolom |
| --- | --- | --- |
| `01_customers.csv` | Satu customer | **`customer_ref`**, **`name`**; `contact_name`, `phone`, `email`, `address`, `notes`. |
| `02_projects.csv` | Satu proyek | **`project_code`**, **`name`**, `customer_ref`, **`status`** (`ACTIVE`/`DONE`), **`contract_value`**, `closed_at`, `notes`. `closed_at` wajib untuk `DONE` dan kosong untuk `ACTIVE`. Sertakan proyek lama yang masih dirujuk saldo terbuka. |
| `03_vendors.csv` | Satu vendor | **`vendor_ref`**, **`name`**, `contact_name`, `phone`, `email`, `address`, `bank_name`, `bank_account_number`, `bank_account_holder`, **`is_active`**, `notes`. |
| `04_materials_stock.csv` | Satu material | **`material_ref`**, `sku`, **`name`**, **`unit`**, `category`, `reference_price`, **`current_stock`**, **`as_of_date`**. `sku` unik bila diisi. Hitung stok fisik pada satuan `unit`; jangan pakai kuantitas PR atau barang yang belum diterima. |
| `05_workers.csv` | Satu tukang/subkon | **`worker_ref`**, **`full_name`**, `phone`, **`is_active`**, `notes`. Sertakan pekerja tidak aktif jika masih dirujuk saldo kasbon. |
| `06_finance_opening.csv` | Satu proyek pada cut-off | **`project_code`**, **`cutoff_date`**, **`material_cost`**, **`labor_cost`**, **`other_cost`**; `notes`. Tiga angka adalah total biaya kumulatif kategori `MATERIAL`, `UPAH`, `EXTRA` hingga dan termasuk cut-off; jangan masukkan kasbon atau piutang. |
| `07_open_kasbon.csv` | Satu kasbon bersaldo | **`kasbon_ref`**, **`worker_ref`**, `project_code`, **`advance_date`**, **`original_amount`**, **`remaining_amount`**, **`as_of_date`**, `evidence_ref`, `notes`. `remaining_amount` = pokok dikurangi seluruh potongan/pelunasan hingga cut-off; harus positif dan tidak melebihi pokok. |
| `08_open_invoices.csv` | Satu invoice terbit yang belum lunas | **`brand`** (`NOIR`/`KABINEKU`), **`invoice_number`**, **`customer_ref`**, `project_code`, **`issue_date`**, `due_date`, **`total_amount`**, **`paid_amount`**, **`remaining_amount`**, **`as_of_date`**, `evidence_ref`, `notes`. `evidence_ref` wajib jika `paid_amount` positif. Kunci unik `brand` + `invoice_number`; pertahankan nomor asli. `remaining_amount` = `total_amount - paid_amount` dan harus positif. Jangan sertakan draf atau invoice batal. |
| `09_invoice_sequences.csv` | Satu brand per tahun penomoran | **`brand`** (`NOIR`/`KABINEKU`), **`year`** (`YYYY`), **`last_number`** (nomor urut tertinggi yang pernah dipakai; bukan nomor berikutnya). Ambil dari buku penomoran V1, termasuk invoice lunas dan batal. Untuk `NL2612037`, isi `NOIR,2026,37`; V2 akan memakai `38` berikutnya. Isi kedua brand untuk tahun cut-off; `0` hanya jika sudah dipastikan belum pernah terbit untuk brand/tahun itu. Isi juga tahun lain yang dirujuk invoice terbuka. |

## Selama freeze dan saat impor

1. Kunci sembilan snapshot per cut-off. Catat perubahan **setelah** cut-off di tab Excel terpisah `Jurnal_Freeze`, bukan dengan menimpa saldo awal. Tab ini dibuat manual, tidak dihasilkan generator.
2. Satu baris per kejadian, dengan `txn_ref` unik, `occurred_at` (ISO 8601 + zona), `module`, `action`, `record_ref` (beserta referensi master terkait), `amount`, `quantity` + `unit` bila relevan, `evidence_ref`, dan `notes`. Kaitkan nota, penerimaan fisik, dan pembayaran ke referensi yang sama agar stok pembelian gudang hanya ditambah sekali. Pelunasan kasbon mencantumkan `kasbon_ref`. Simpan detail item jika satu transaksi punya beberapa baris barang.
3. Impor master, saldo awal stok dan Finance, kasbon terbuka, invoice terbuka, dan seed nomor invoice. Untuk proyek `DONE`, saldo dicatat sebelum snapshot closing. Kasbon memakai sisa, bukan pokok bruto. Invoice mempertahankan nomor asli dan nilai historis; jika ada pembayaran sebagian, impor satu pembayaran kumulatif per invoice pada tanggal cut-off dengan referensi bukti. CSV tidak merekonstruksi rincian item invoice lama.
4. Cocokkan stok per SKU/referensi dan satuan, total Finance per proyek/komponen, sisa kasbon per pekerja, serta piutang per brand/nomor dengan V1 dan bukti cut-off. Putar ulang jurnal setelah cut-off secara kronologis sekali per `txn_ref`, lalu cocokkan kembali sebelum beralih ke V2.

Validasi tanpa DB: `node scripts/freeze-excel/import-to-v2.mjs --dry-run [direktori]` (default `../freeze-excel-v1`). Template kosong boleh diperiksa, tetapi `--apply` memerlukan data, seed kedua brand pada tahun cut-off (atau tahun berjalan WIB untuk paket seed saja), dan DB V2 yang belum berisi data bisnis. `--apply` adalah impor satu kali, bukan mekanisme pembaruan.
