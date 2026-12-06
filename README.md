# Purchasing App V2 — Noir Living Indonesia

Aplikasi internal untuk pengadaan, stok, dan biaya proyek. Web dan AI Bakpau memakai satu pintu API: `/api/v2/*`.

## Pengguna dan halaman

- **Operator** masuk lewat `/login` dan bekerja di `/ops` untuk permintaan beli, pembelian, stok, dan serah terima.
- **Admin** masuk lewat `/login`, memakai `/admin` untuk administrasi, dan juga dapat membuka `/ops`.
- **AI Bakpau** memakai `/api/v2/*` tanpa login web, dengan satu token akses penuh yang dapat dicabut (`x-bakpau-token`).

## Pengembangan lokal

```bash
npm run dev
npm run build
node --test tests/v2/role-guard.test.mjs
```

Koneksi PostgreSQL (`DATABASE_URL`) memverifikasi sertifikat dan hostname untuk host selain `localhost` dan `127.0.0.1`. CA publik Supabase disertakan di bundle server. Untuk menggantinya, set `SUPABASE_DB_CA_FILE` ke path file CA (PEM) yang tersedia saat runtime.

Kontrak: [Katalog API V2](docs/API-V2-CATALOG.md) · [Skema database V2](docs/DB-V2-SCHEMA.md).
