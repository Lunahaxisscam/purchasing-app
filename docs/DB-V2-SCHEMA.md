# Skema Database V2

Target: PostgreSQL 17 / Supabase. Jalankan `supabase/migrations/001`–`005` sesuai urutan pada database V2 yang bersih dan sudah memiliki Supabase Auth. Nominal dan kuantitas memakai `numeric`; `Rp (000)` adalah format tampilan, bukan satuan penyimpanan.

| Migrasi | Isi |
| --- | --- |
| `001_core_auth_audit.sql` | Profil terhubung ke `auth.users`, token Bakpau, catatan idempotensi, dan audit manusia/AI. |
| `002_master_data.sql` | Customer, proyek, vendor, dan material. `DONE` adalah Past Project. |
| `003_procurement_stock.sql` | Permintaan beli, pembelian dari PR atau langsung, serah terima, dan kartu stok gudang. |
| `004_finance_sales.sql` | Saldo awal, biaya tambahan, rekap dan snapshot proyek, upah/kasbon, BOQ, serta invoice Noir/Kabineku. |
| `005_rls_policies.sql` | RLS dan hak akses untuk Supabase Auth dan server. |

## Kontrak data

- **Bakpau:** Maksimal satu token aktif. Hanya admin manusia bisa merotasi atau mencabut token. Rotasi mencabut token lama dan membuat pengganti atomik. Token mentah hanya muncul pada respons pertama rotasi, tidak pada audit atau respons replay. DB menyimpan hash SHA-256.
- **Customer dan vendor:** Soft-delete memakai `is_active = false`, sehingga referensi historis tetap utuh. Data baru aktif secara default.
- **Proyek dan PR:** `rpc_close_project` mengunci proyek aktif, mengubah status ke `DONE`, dan mencatat snapshot biaya dalam satu transaksi. Buka kembali melalui server dengan `status = 'ACTIVE'` serta `closed_at`/`closed_by` kosong. Saat `DONE`, detail BOQ dan pengadaan terkunci. Setiap item pembelian terkait PR wajib menunjuk item PR dengan material sama. Pembelian atau void menghitung ulang status PR dari nota final yang belum di-void; PR `CANCELLED` tetap batal.
- **Stok gudang:** Pembelian gudang menambah stok saat nota difinalkan. Pembelian langsung proyek tidak masuk kartu gudang. Konfirmasi serah terima hanya sekali memposting pengeluaran gudang. Gunakan `OPENING_BALANCE` dan `ADJUSTMENT` untuk perubahan manual, bukan menulis `current_stock`. Saldo hanya berubah setelah baris kartu benar-benar masuk. Void nota gudang membalik stok; tolak jika saldo akan negatif atau barang pembelian proyek sudah diserahterimakan.
- **Finance:** `v_project_finance_summary` menjumlahkan saldo awal Excel per proyek/kategori dan biaya native sesudah cutoff kategori. Biaya material mencakup nota proyek final yang tidak di-void (termasuk ongkir/biaya tambahan) dan serah terima gudang terkonfirmasi × biaya satuan; serah terima pembelian langsung tidak dihitung lagi. Upah dihitung bruto. Saldo kasbon per tukang = kasbon dikurangi potongan dan pelunasan; saldo tidak boleh negatif. Snapshot historis tersimpan di `project_closings`.
- **Invoice:** Saat `TERBIT`, DB mengalokasikan `NL` (Noir) atau `KB` (Kabineku) + `YYMM` + urutan (minimal tiga digit), per brand dan tahun Jakarta. Sebelum penerbitan V2, role migrasi men-seed `invoice_sequences(brand, issue_year, last_number)` dengan urutan tertinggi V1 yang sudah terpakai, termasuk nomor batal; saat upsert gunakan `greatest(last_number, EXCLUDED.last_number)` agar tidak mundur. Nomor tidak berubah setelah terbit. `installments` hanya jadwal; pembayaran aktual masuk `sales_invoice_payments`, wajib memiliki `payment_ref` atau `proof_path` dan tidak melebihi sisa piutang. Pelunasan menjadi `TERBAYAR`; invoice tanpa pembayaran boleh menjadi `BATAL`. Hanya draf bisa dihapus; nilai dan detail terkunci setelah terbit.

## RPC penulisan atomik

Panggil dengan `p_actor_type`, `p_actor_id`, `p_actor_label`, `p_request_key`, dan `p_payload` (`jsonb`). Gunakan ID profil atau ID token dari autentikasi server. `p_payload.request_hash` opsional: kirim digest SHA-256 huruf kecil dari wrapper API tepercaya, bukan dari input klien. Jika tidak dikirim, DB menghitung SHA-256 dari operasi dan payload JSONB. Gunakan sumber hash yang sama saat retry: kunci dan hash yang sama mengembalikan respons tersimpan; hash berbeda ditolak (`23505`). Klaim tanpa `response_status` berumur kurang dari dua menit ditolak (`55P03`); setelah dua menit dapat diklaim ulang jika hash cocok. Klaim, penguncian, mutasi, audit, dan penyimpanan respons sukses commit atau rollback bersama.

| RPC | `p_payload` |
| --- | --- |
| `rpc_upsert_purchase_request` | `action: "create"` + `{request_ref, project_id?, vendor_id?, notes?, items}`; `action: "edit"` + `{purchase_request_id, vendor_id?, notes?, items?}`; `action: "cancel"` + `{purchase_request_id, reason?, notes?}`. Item: `{material_id, qty, notes?}`. `vendor_id` menunjuk supplier aktif ketika diisi; `null` menghapus pilihan, dan saat edit field yang tidak dikirim tetap. Edit/batal hanya untuk PR `OPEN` tanpa pembelian terkait; `items` saat edit mengganti seluruh detail. Respons berisi header dan `purchase_request_items`. |
| `rpc_create_purchase` | Kolom header pembelian dan `items: [{material_id, qty, unit_price, purchase_request_item_id?}]`. |
| `rpc_void_purchase` | `{purchase_id, reason}`; alasan wajib, disimpan sebagai `void_reason` pada nota dan audit, serta pada catatan pembalikan stok gudang jika ada. |
| `rpc_confirm_handover` | `{handover_id, proof_path?}`; bukti wajib ada saat konfirmasi. |
| `rpc_post_upah_kasbon` | `{kind: "upah", worker_id, project_id, wage_type, amount, work_date?, notes?}` atau `{kind: "kasbon", worker_id, entry_type, amount, project_id?, upah_entry_id?, entry_date?, notes?}`. |
| `rpc_post_project_cost` | `{kind: "opening_balance", project_id, balances: [{category, cutoff_date, amount, notes?}]}` mengembalikan array; `{kind: "extra_cost", project_id, description, amount, cost_date?, receipt_path?, cost_category?, bypass_cutoff?}` mengembalikan baris biaya. Keduanya hanya untuk proyek `ACTIVE`. |
| `rpc_close_project` | `{project_id, notes?}`; nilai snapshot dihitung DB. |
| `rpc_issue_or_pay_invoice` | `{invoice_id, action: "issue" \| "pay" \| "cancel"}`; `pay` membutuhkan `amount` dan setidaknya satu dari `payment_ref` atau `proof_path`, serta menerima `paid_at` dan `notes`. Jika keduanya dikirim, keduanya disimpan. |
| `rpc_rotate_api_token` | `{name}`; respons pertama bertambah `token`; replay hanya metadata. |
| `rpc_revoke_api_token` | `{token_id}`; respons hanya metadata. Token yang sudah dicabut mempertahankan waktu pencabutan awal. |

`bypass_cutoff` juga diterima oleh `rpc_post_petty_cash_expense` untuk `allocation_type: "PROJECT"`. Jika dikirim, nilainya harus boolean JSON (`true` atau `false`); jika tidak dikirim, default `false`. Biaya pada atau sebelum cutoff kategori hanya masuk ringkasan proyek dan perusahaan jika nilainya `true`. Gunakan `true` hanya untuk biaya yang belum tercakup dalam saldo awal. Petty Cash `EXTRA` disimpan sebagai `OTHER` di Finance.

## Hak akses

`authenticated` membaca sesuai RLS: admin mengakses seluruh modul (metadata saja untuk token), operator mengakses profil sendiri dan modul operasional. Keduanya tidak bisa menulis langsung ke tabel transaksi/kontrol atau mengeksekusi RPC penulisan. `anon` tidak mendapat akses tabel bisnis. Next.js API dan Bakpau memakai `service_role`; API memvalidasi identitas dan hanya meneruskan data aktor terautentikasi. Operator diizinkan pada RPC operasional; biaya proyek, upah/kasbon, closing, dan invoice menerima admin atau Bakpau; rotasi dan pencabutan token hanya admin manusia. `receipt_path` dan `proof_path` menyimpan path objek; konfigurasi bucket di luar migrasi.
