// ============================================================
// modules/registry.js — MANIFEST MODUL (Fase 1 + Fase 2 modularisasi)
// ============================================================
// Ini adalah "satu pintu" daftar modul aplikasi. Setiap modul punya folder
// sendiri di modules/<id>/ dan boleh dikerjakan oleh agent berbeda TANPA
// menyentuh file modul lain.
//
// KONTRAK MODUL (semua field wajib diisi bila menambah modul baru):
//   id        : kunci unik modul; sama dengan `page` di sidebar & labels
//   label     : judul modul (dipakai header & tombol tambah)
//   adminOnly : true bila modul hanya untuk role admin
//   source    : lokasi komponen
//                 'core'      -> dirender langsung oleh pages/index.js
//                 'module'    -> dirender oleh components/ModuleView.js
//                 'dashboard' -> halaman dashboard
//   files     : daftar file yang menjadi tanggung jawab modul (dokumentasi
//               kepemilikan; dipakai docs/owners.md & review PR)
//
// ATURAN (lihat docs/owners.md):
//   1. 1 file = 1 owner. File di modules/<id>/ hanya boleh diubah agent pemilik
//      modul itu. File core (pages/index.js, lib/*, modules/registry.js,
//      modules/shared/*) hanya boleh diubah Tech Lead.
//   2. Data ownership: tiap modul punya tabel + RLS sendiri; modul lain hanya
//      membaca via view/RPC read-only.
//   3. Migrasi yang sudah merge TIDAK BOLEH diedit.
// ============================================================

export const modules = [
  // --- Modul inti (dirender oleh ModuleView) ---
  // CATATAN: `files` HANYA berisi file kepemilikan modul (folder modules/<id>/).
  // File CORE (ModuleView.js, CreateModal.js, registry.js, modules/shared/*)
  // tidak dicantumkan di sini — file itu milik Tech Lead (lihat docs/owners.md).
  {
    id: 'projects',
    label: 'Project',
    adminOnly: false,
    source: 'module',
    files: ['modules/projects/view.jsx', 'modules/projects/form.jsx', 'modules/projects/save.js']
  },
  {
    id: 'vendors',
    label: 'Vendor',
    adminOnly: false,
    source: 'module',
    files: ['modules/vendors/view.jsx', 'modules/vendors/form.jsx', 'modules/vendors/save.js']
  },
  {
    id: 'materials',
    label: 'Material',
    adminOnly: false,
    source: 'module',
    files: ['modules/materials/view.jsx', 'modules/materials/form.jsx', 'modules/materials/save.js']
  },
  {
    id: 'requests',
    label: 'Purchase Request',
    adminOnly: false,
    source: 'module',
    files: ['modules/requests/view.jsx', 'modules/requests/form.jsx', 'modules/requests/save.js']
  },
  {
    id: 'receivings',
    // t_31871b64 (Sprint 1, arahan DAT): label terlihat 'Purchase' ->
    // 'Pembelian'. id modul, permission, source, files TIDAK berubah.
    label: 'Pembelian',
    adminOnly: false,
    // t_9109cf5e (arahan DAT): Purchase punya HALAMAN SENDIRI (dua tab: Siap
    // Dibeli & Riwayat Pembelian + dialog Proses Pembelian), dirender langsung
    // pages/index.js — bukan tabel generik ModuleView. Karena itu source =
    // 'core'. Tombol gudang/tukang/retur/refund dari alur lama DIHAPUS;
    // distribusi fisik barang pindah ke modul Handover.
    source: 'core',
    files: [
      'modules/receivings/page.jsx',
      'modules/receivings/purchaseForm.jsx',
      'modules/receivings/purchaseLogic.js',
      'modules/receivings/purchaseSave.js',
      'modules/receivings/attachments.js',
      'lib/purchaseNote.js'
    ]
  },
  {
    id: 'handovers',
    // t_31871b64 (Sprint 1, arahan DAT): label terlihat 'Handover' ->
    // 'Serah Terima'. id modul, permission, source, files TIDAK berubah.
    label: 'Serah Terima',
    adminOnly: false,
    source: 'module',
    files: [
      'modules/handovers/view.jsx',
      'modules/handovers/form.jsx',
      'modules/handovers/save.js',
      // t_b418827b: logika murni (semantik bukti fisik, rincian/legacy label,
      // prototype per-item) + konfirmasi fisik idempoten (CAS diserahkan_at).
      'modules/handovers/display.js',
      'modules/handovers/confirm.js',
      // t_ca7ecb65: antrean distribusi fisik — logika murni (penjaga aksi),
      // penulis DB (3 aksi), dan banner React.
      'modules/handovers/logic.js',
      'modules/handovers/actions.js',
      'modules/handovers/queue.jsx'
    ]
  },
  {
    id: 'past_projects',
    label: 'Past Project',
    adminOnly: false,
    source: 'module',
    files: ['modules/projects/view.jsx']
  },

  // --- Halaman inti non-tabel ---
  {
    id: 'dashboard',
    label: 'Dashboard',
    adminOnly: false,
    source: 'dashboard',
    files: ['components/Dashboard.js']
  },

  // --- Modul admin (folder masing-masing, sudah terpisah sejak awal) ---
  {
    id: 'project_finance',
    label: 'Project Finance',
    adminOnly: true,
    source: 'core',
    files: ['components/ProjectFinance.js']
  },
  {
    id: 'finance',
    label: 'Finance',
    adminOnly: true,
    source: 'core',
    files: ['components/Finance.js']
  },
  {
    // RAB & BOQ (t_18564dce) — port modul DAT perhitungan-rab-otomatis-2.html.
    // Halaman source:'core' (dirender pages/index.js, BUKAN tabel ModuleView)
    // karena UI-nya kalkulator full-page, bukan tabel CRUD. Admin-only:
    // guard menu (registry adminOnly), guard render (pages/index.js), dan
    // guard data (insert projects lewat sesi Supabase + RLS). Tidak ada
    // endpoint/API server baru — semua ekspor (JSON/CSV/PDF) terjadi
    // client-side di browser admin.
    id: 'rab_boq',
    label: 'Buat BOQ',
    adminOnly: true,
    source: 'core',
    files: [
      'modules/rab-boq/view.jsx',
      'modules/rab-boq/workspace.jsx',
      'modules/rab-boq/localDocuments.js',
      'modules/rab-boq/boq-list.module.css',
      'modules/rab-boq/boqCalc.js',
      'modules/rab-boq/lib.js',
      'modules/rab-boq/pdf.js',
      'modules/rab-boq/csvExport.js',
      'modules/rab-boq/CreateProjectModal.jsx',
      'modules/rab-boq/README.md'
    ]
  },
  {
    id: 'rab_boq_list',
    label: 'List BOQ',
    adminOnly: true,
    source: 'core',
    files: [] // Bagian dari workspace yang dimiliki modul rab_boq.
  },
  {
    // Invoice Penjualan / Sales Invoice (t_ff3a96cf → diperkeras t_22865fc4).
    // Menu + halaman admin-only. Halaman source:'core' (dirender
    // pages/index.js, bukan tabel ModuleView) — pola RAB & BOQ.
    //
    // S4 (t_22865fc4) mengubah kontrak penyimpanan secara mendasar:
    //   * pages/api/sales-invoices.js sekarang WAJIB lolos verifyAdmin
    //     (JWT Supabase diverifikasi + peran dari tabel profiles) untuk
    //     GET/POST/PATCH — guard peran di UI saja tidak dianggap keamanan.
    //   * Store Supabase = kanonik; file JSON lokal hanya pratinjau
    //     non-produksi dan DITOLAK di produksi (fail closed).
    //   * Invoice lahir sebagai DRAFT tanpa nomor; nomor invoice & nomor
    //     proyek dialokasikan server saat TERBIT. Idempotency-Key mencegah
    //     duplikat saat retry.
    //   * Lihat docs/sales-invoice-contract.md (handoff Supabase §3).
    id: 'sales_invoice',
    label: 'Invoice Penjualan',
    adminOnly: true,
    source: 'core',
    files: [
      'modules/sales-invoice/view.jsx',
      'modules/sales-invoice/CreateInvoiceModal.jsx',
      'modules/sales-invoice/pdf.js',
      'modules/sales-invoice/contract.js',
      'modules/sales-invoice/store.js',
      'modules/sales-invoice/auth.js',
      'modules/sales-invoice/apiClient.js',
      'modules/sales-invoice/README.md',
      'pages/api/sales-invoices.js',
      'docs/sales-invoice-contract.md',
      'docs/report-t_fca26349.md'
    ]
  },
  {
    id: 'crm',
    label: 'Customer CRM',
    adminOnly: true,
    source: 'core',
    files: [
      'modules/crm/view.jsx',
      'modules/crm/customerPage.jsx',
      'modules/crm/selector.jsx',
      'modules/crm/logic.js',
      'modules/crm/README.md'
    ]
  },
  {
    id: 'settings',
    label: 'Settings',
    adminOnly: true,
    source: 'core',
    files: ['components/Settings.js']
  },
]

export const moduleById = Object.fromEntries(modules.map(m => [m.id, m]))

// Modul yang dirender oleh ModuleView (tabel generik).
export const moduleViewPages = modules.filter(m => m.source === 'module').map(m => m.id)
