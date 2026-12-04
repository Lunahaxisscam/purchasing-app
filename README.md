# Internal Purchasing App — Noir Living Indonesia

Aplikasi internal web terpadu untuk pengadaan barang (*procurement*), kontrol biaya proyek (*cost control*), upah & kasbon mandor, serta rekonsiliasi keuangan workshop & lapangan.

Dokumentasi cetak biru lengkap sistem & saran pengembangan masa depan dapat dibaca di:
👉 **`../INTERNAL_PURCHASING_APP.md`**

## Ringkasan Fitur
- **Procurement Flow**: Purchase Request (PR) ➔ Approval ➔ Purchase/Receiving ➔ Handover ke Tukang.
- **Master Data**: Projects, Vendors, Materials Catalog (prefix otomatis `PLY`, `HPL`, `WPC`, `HWF`, `KEL`, `ALM`, `BHP`).
- **Admin & Finance**: Budgeting, Project Finance (ledger baru), Finance & Closing Proyek (Google Sheets `REKAP COST 2026`), Upah Tukang (folder `BAKSO - ACCOUNTING`), User Settings (RBAC).
- **Security**: PostgreSQL Row Level Security (RLS) & Token-Gated Sync RPCs.

## Menjalankan Aplikasi
```bash
npm install
npm run dev
```
Produksi dideploy via Vercel & Supabase.

## Project Finance — aktivasi database baru

1. Siapkan **database PostgreSQL terpisah**. Jangan gunakan database Supabase utama aplikasi. Sebagai pemilik schema, jalankan [`001_ledger.sql`](database/project-finance/001_ledger.sql) lalu [`002_labor_estimate.sql`](database/project-finance/002_labor_estimate.sql). Migrasi pertama mencatat tanggal mulai (WIB); sesuaikan `project_finance.settings.starts_on` sebelum membuka pencatatan jika jadwal aktivasi berbeda.
2. Buat login PostgreSQL khusus aplikasi, bukan pemilik schema. Beri `CONNECT` ke database, `USAGE` pada schema `project_finance`, `SELECT` pada `settings`, serta `SELECT, INSERT` pada `entries` dan `USAGE` pada sequence schema tersebut. Jangan beri `UPDATE`, `DELETE`, `TRUNCATE`, atau DDL. Pastikan database mewajibkan TLS.
3. Set `PROJECT_FINANCE_DATABASE_URL` sebagai secret server di Vercel, bukan `NEXT_PUBLIC_*`. Gunakan URI PostgreSQL yang valid dengan endpoint yang mendukung TLS tepercaya; jangan tambahkan opsi `ssl*` ke URI. Deploy setelah database siap dan verifikasi dengan sesi admin.

Tidak ada impor, saldo awal, sinkronisasi Drive, atau posting dari Pengadaan. Master proyek dan login admin tetap memakai Supabase utama. Admin mencatat transaksi dengan referensi bukti; koreksi melalui transaksi pembalik dengan alasan. Menu Finance & Closing dan data historisnya tidak diubah oleh aktivasi ini.

Ringkasan per proyek: **Revenue − Actual Material − Estimasi Upah = Project Margin (Gross Profit)**. Estimasi Upah dicatat manual sebagai kategori tersendiri. Upah Aktual dan Biaya Lain tetap ada di riwayat, tetapi tidak mengurangi Project Margin.
