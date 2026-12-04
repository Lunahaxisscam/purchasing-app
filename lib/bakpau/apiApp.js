import { composeInvoice, normalizeNewInvoice, normalizeTransition } from '../../modules/sales-invoice/contract.js'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const key = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const own = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k)
const hasOnly = (value, fields) => Object.keys(value).every(k => fields.includes(k))
const str = (max = 200) => v => typeof v === 'string' && !!v.trim() && v.trim().length <= max
const id = v => typeof v === 'string' && uuid.test(v)
const nullable = fn => v => v === null || fn(v)
const num = (min, max = 1e15) => v => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const int = max => v => Number.isInteger(v) && num(0, max)(v)
const choice = (...values) => v => values.includes(v)
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && (() => {
  const d = new Date(v + 'T00:00:00Z')
  return Number.isFinite(+d) && d.toISOString().slice(0, 10) === v
})()
const bool = v => typeof v === 'boolean'
const opt = nullable(str(2000))
const ref = nullable(id)
const money = num(0)
const positive = v => money(v) && v > 0

function spec(table, fields, { required = [], read = [], match = [], primary = 'id', info, special } = {}) {
  return { table, fields, required, primary, columns: [...new Set([primary, ...Object.keys(fields || {}), ...read])], match, info, special }
}

const resources = {
  projects: spec('projects', { name: str(), kode: str(40), status: choice('NOT_START', 'ON_GOING', 'DONE'), customer_id: ref }, { required: ['name', 'kode'], read: ['code', 'created_at'], match: ['kode', 'status', 'customer_id'] }),
  vendors: spec('vendors', { name: str(), phone: opt, store_link: opt, supplier_category: opt, contact: opt }, { required: ['name'], read: ['created_at'], match: ['name'] }),
  materials: spec('materials', { name: str(), category: str(120), satuan: str(40), harga_acuan: nullable(int(999999999999999)), min_stock: money }, { required: ['name', 'category', 'satuan'], read: ['kode', 'code', 'unit', 'current_stock'], match: ['kode', 'category'], info: 'Stok aktual berubah lewat Serah Terima, bukan lewat edit master.' }),
  customers: spec('customers', { nama: str(), wa: nullable(v => typeof v === 'string' && /^[+0-9 ()-]{7,30}$/.test(v)), alamat: opt, status: choice('PROSPEK', 'CUSTOMER') }, { required: ['nama'], read: ['updated_at', 'created_at'], match: ['status', 'nama'] }),
  'purchase-requests': spec('purchase_requests', { title: str(), project_id: ref, priority: choice('NORMAL', 'URGENT'), notes: opt }, { required: ['title'], read: ['pr_number', 'status', 'materials_summary', 'created_at'], match: ['project_id', 'pr_number', 'status'], info: 'Buat draf atau koreksi draf/revisi. Submit mengikuti alur Purchasing.' }),
  'purchase-request-items': spec('pr_items', { pr_id: id, item_name: str(), material_id: ref, vendor_id: ref, unit: str(40), quantity: positive, estimated_price: money, sort_order: int(10000) }, { required: ['pr_id', 'item_name', 'unit', 'quantity'], read: ['status', 'kode', 'supplier_category'], match: ['pr_id', 'material_id'], info: 'Baris yang sudah dibeli tetap dilindungi.' }),
  purchases: spec('receivings', null, { read: ['purchase_request_id', 'vendor_id', 'project_id', 'invoice_no', 'received_date', 'status', 'note'], match: ['purchase_request_id', 'vendor_id', 'project_id', 'invoice_no'], info: 'Tambah via /purchases; edit/void baris via /purchases/edit dengan alasan dan idempotencyKey.' }),
  'purchase-items': spec('receiving_items', null, { read: ['receiving_id', 'pr_item_id', 'item_name', 'quantity_received', 'unit', 'note'], match: ['receiving_id', 'pr_item_id'] }),
  handovers: spec('ops_transfers', null, { read: ['source', 'destination', 'receiving_item_id', 'material_id', 'project_id', 'quantity', 'unit', 'receiver', 'stock_value', 'project_cost', 'created_at'], match: ['project_id', 'material_id', 'receiving_item_id', 'destination'], special: 'transfer', info: 'Buat transfer FIFO. Transfer terkonfirmasi tidak boleh ditimpa atau dihapus.' }),
  'legacy-handovers': spec('handovers', null, { read: ['receiving_id', 'project_id', 'received_by', 'handover_date', 'status', 'note', 'diserahkan_at'], match: ['receiving_id', 'project_id'] }),
  budgeting: spec('project_plans', { project_id: id, area: str(), item_name: str(), volume: money, unit: str(40), spec: opt, worker_name: opt, worker_type: choice('borongan', 'harian'), labor_cost: money, status: choice('Perencanaan', 'Fabrikasi WS', 'Finishing', 'Instalasi', 'Selesai'), progress: int(100), target_start: nullable(date), target_end: nullable(date) }, { required: ['project_id', 'area', 'item_name'], read: ['updated_at', 'created_at'], match: ['project_id', 'status'] }),
  'finance-summary': spec('project_cost_summary', null, { primary: 'project_no', read: ['project_name', 'revenue', 'petty_cash', 'cumulative_cost', 'current_week_expense', 'total_paid', 'outstanding', 'project_status'], match: ['project_status'], info: 'Snapshot dari Google Drive, bukan sumber data tulis.' }),
  'project-finance': spec('project_finance_cost_items', null, { primary: 'cost_id', read: ['project_no', 'item_name', 'cost_date', 'quantity', 'unit_cost', 'amount', 'purchase_ref', 'document_ref', 'warehouse_transfer_id'], match: ['project_no', 'warehouse_transfer_id'], info: 'Snapshot Finance lama dari COST ITEMS; tidak membaca atau menulis ledger Project Finance baru.' }),
  'project-closings': spec('project_closings', null, { read: ['project_id', 'project_no', 'project_name', 'revenue', 'material_cost', 'petty_cash_cost', 'labor_cost', 'total_cost', 'margin_nominal', 'closed_at'], match: ['project_id', 'project_no'], special: 'closing', info: 'Closing dihitung dari data Finance dan Budgeting. Snapshot permanen tidak dapat diubah atau dihapus.' }),
  'sales-invoices': spec('sales_invoices', null, { read: ['invoice_no', 'status', 'customer_name', 'project_name', 'nominal', 'grand_total', 'issue_date', 'due_date', 'updated_at'], match: ['invoice_no', 'status'], special: 'invoice', info: 'Draf dapat ditambah, diedit, dan dihapus. Invoice terbit dibatalkan jika status mengizinkan; pembayaran dan penerbitan tetap lewat alur Invoice.' }),
  'upah-workers': spec('upah_tukang', { kode: str(40), nama: str(), unit_bisnis: str(), aktif: bool }, { required: ['kode', 'nama'], match: ['kode', 'aktif'] }),
  'upah-projects': spec('upah_projects', { tukang_id: id, project_name: str(), project_id: ref, status: choice('ON_GOING', 'SELESAI'), arsip_manual: nullable(bool), total_manual: nullable(money), sort_order: int(10000) }, { required: ['tukang_id', 'project_name'], match: ['tukang_id', 'project_id'] }),
  'upah-items': spec('upah_items', { project_id: id, pekerjaan: str(), ukuran: nullable(money), satuan_ukuran: opt, harga_satuan: nullable(money), upah_rincian: money, catatan: opt, sort_order: int(10000) }, { required: ['project_id', 'pekerjaan', 'upah_rincian'], match: ['project_id'] }),
  'upah-kasbon': spec('upah_kasbon', null, { read: ['tukang_id', 'tanggal', 'jenis', 'deskripsi', 'metode', 'nominal', 'bukti', 'sort_order', 'updated_at'], match: ['tukang_id', 'jenis'], info: 'Baca saja. Tambah dan koreksi KASBON via /kasbon dengan izin khusus. Pelunasan tetap di aplikasi.' }),
  'upah-totalan': spec('upah_totalan', null, { read: ['tukang_id', 'no_totalan', 'tanggal', 'total_upah', 'kasbon_dipotong', 'hak_bersih', 'pembayaran_aktual', 'saldo_akhir', 'status', 'final'], match: ['tukang_id'], special: 'totalan', required: ['tukang_id', 'tanggal', 'project_ids'], info: 'Buat draf saja. Gunakan ID dari upah-projects dan pilih kasbon secara eksplisit; pembayaran dan finalisasi tetap di aplikasi.' })
}
const unavailable = {
  dashboard: 'Ringkasan dari resource di katalog.',
  'rab-boq': 'Kalkulator di browser; tidak ada entri database tersendiri. Gunakan projects untuk master proyek.',
  'rap-compare': 'Tampilan turunan dari budgeting dan biaya proyek.',
  stock: 'Saldo dibaca dari materials, mutasi memakai handovers.',
  approvals: 'Modul Approval dinonaktifkan di aplikasi.',
  marketing: 'Saat ini bukan modul aktif dengan data tulis.',
  settings: 'Akun, password, role, dan pengaturan operasional tidak diekspos ke token Bakpau.'
}
const bad = (error, status = 422, code = 'invalid_app_request') => ({ ok: false, status, code, error })
const result = (status, body) => ({ status, body })
const problem = (status, code, error) => result(status, { ok: false, code, error })
const actionsFor = s => ['list', 'get', ...(s.fields || s.special === 'invoice' ? ['create', 'update', 'delete'] : s.special ? ['create'] : [])]

const invoiceFields = ['customer_name', 'customer_phone', 'project_address', 'project_name', 'rab_reff',
  'nominal', 'tax_rate', 'notes', 'payment_terms', 'issue_date', 'due_date']
const transferFields = ['source', 'destination', 'receiving_item_id', 'material_id', 'project_id', 'receiver', 'quantity']
const totalanFields = ['tukang_id', 'tanggal', 'project_ids', 'kasbon_ids']
const specialFields = { invoice: [...invoiceFields, 'project_intent'], transfer: transferFields, closing: ['project_id'], totalan: totalanFields }
const uniqueIds = (value, min) => Array.isArray(value) && value.length >= min && value.length <= 100 &&
  value.every(id) && new Set(value.map(v => v.toLowerCase())).size === value.length

export function prepareAppRequest(body) {
  const { resource, operation, id: rowId, data, reason, idempotencyKey, filters, limit = 50, offset = 0 } = body
  if (operation === 'catalog' && hasOnly(body, ['operation'])) return { ok: true, operation, catalog: {
    resources: Object.entries(resources).map(([name, s]) => ({ resource: name, operations: actionsFor(s),
      primary: s.primary, filters: s.match, fields: Object.keys(s.fields || {}).concat(specialFields[s.special] || []),
      requiredOnCreate: s.special === 'invoice' ? ['customer_name', 'nominal', 'issue_date'] : s.special === 'closing' ? ['project_id'] : s.required,
      ...(s.info && { note: s.info }) })),
    views: unavailable
  } }
  if (typeof resource !== 'string' || !own(resources, resource)) return bad('Resource tidak tersedia. Lihat operation=catalog.', 404, 'unknown_app_resource')
  const s = resources[resource]
  if (!actionsFor(s).includes(operation)) return bad(s.info || 'Operasi tidak tersedia untuk resource ini.', 405, 'app_operation_not_supported')
  const p = { ok: true, resource, operation, spec: s }
  if (operation === 'list') {
    if (!hasOnly(body, ['operation', 'resource', 'filters', 'limit', 'offset']) || !Number.isInteger(limit) || limit < 1 || limit > 100 || !int(100000)(offset) ||
        (filters !== undefined && (!record(filters) || !hasOnly(filters, s.match) || !Object.values(filters).every(v => str(200)(v) || bool(v))))) return bad('Filter, limit (1–100), atau offset tidak sah.')
    const idFilters = s.match.filter(field => field.endsWith('_id'))
    if (idFilters.some(field => filters && own(filters, field) && !id(filters[field]))) return bad('Filter relasi wajib UUID.')
    return { ...p, filters: filters || {}, limit, offset }
  }
  const validId = s.primary === 'id' && s.special !== 'invoice' ? id(rowId) : str(200)(rowId)
  if (operation === 'get') return validId && hasOnly(body, ['operation', 'resource', 'id']) ? { ...p, rowId } : bad('ID entri tidak sah.')
  if (!hasOnly(body, ['operation', 'resource', 'id', 'data', 'reason', 'idempotencyKey']) ||
      typeof idempotencyKey !== 'string' || !key.test(idempotencyKey) || !str(500)(reason) || reason.trim().length < 3 ||
      (operation === 'create' ? rowId !== undefined : !validId) || (operation === 'delete' ? data !== undefined : !record(data))) return bad('Mutasi perlu reason, idempotencyKey, dan ID/data yang sesuai.')
  let patch = data ? { ...data } : {}
  if (s.fields && operation !== 'delete') {
    if (!Object.keys(patch).length || !hasOnly(patch, Object.keys(s.fields)) || !Object.entries(patch).every(([k, v]) => s.fields[k](v)) ||
        (operation === 'create' && !s.required.every(k => own(patch, k)))) return bad(`Field, tipe, atau nilai tidak sah. Cek katalog ${resource}.`)
    for (const [k, v] of Object.entries(patch)) if (typeof v === 'string') patch[k] = v.trim()
    const immutable = { materials: ['category', 'satuan'], 'purchase-request-items': ['pr_id'], 'upah-workers': ['kode'], 'upah-projects': ['tukang_id'], 'upah-items': ['project_id'], budgeting: ['project_id'] }[resource] || []
    if (operation === 'update' && immutable.some(k => own(patch, k))) return bad(`Field tidak bisa dipindah/diubah setelah dibuat: ${immutable.join(', ')}.`)
  }
  if (s.special === 'transfer') {
    const { source, destination, receiving_item_id, material_id, project_id, receiver, quantity } = patch
    if (!hasOnly(patch, transferFields) || !positive(quantity) ||
        !choice('PURCHASE', 'WAREHOUSE')(source) || !choice('GUDANG', 'TUKANG')(destination) ||
        (source === 'PURCHASE' ? !id(receiving_item_id) : (receiving_item_id != null || destination !== 'TUKANG')) ||
        ((source === 'WAREHOUSE' || destination === 'GUDANG') ? !id(material_id) : (material_id != null && !id(material_id))) ||
        (destination === 'TUKANG' ? (!id(project_id) || !str()(receiver)) : (project_id != null || receiver != null))) return bad('Data transfer tidak sah. Gunakan jumlah, sumber, tujuan, ID barang/material, serta proyek dan penerima jika ke tukang.')
  }
  if (s.special === 'closing' && (!hasOnly(patch, ['project_id']) || !id(patch.project_id))) return bad('Closing memerlukan satu project_id (UUID).')
  if (s.special === 'totalan') {
    const { tukang_id, tanggal, project_ids, kasbon_ids = [] } = patch
    if (!hasOnly(patch, totalanFields) || !id(tukang_id) || !date(tanggal) ||
        !uniqueIds(project_ids, 1) || !uniqueIds(kasbon_ids, 0)) return bad('Draf Totalan memerlukan UUID tukang, tanggal, 1–100 ID proyek upah dan maksimal 100 ID kasbon unik.')
    patch = { tukang_id: tukang_id.toLowerCase(), tanggal, project_ids: project_ids.map(v => v.toLowerCase()),
      kasbon_ids: kasbon_ids.map(v => v.toLowerCase()).sort() }
  }
  if (s.special === 'invoice' && operation !== 'delete') {
    const fields = operation === 'create' ? specialFields.invoice : invoiceFields
    if (!hasOnly(patch, fields) || (own(patch, 'nominal') && !num(1)(patch.nominal)) ||
        (own(patch, 'issue_date') && !date(patch.issue_date)) ||
        (own(patch, 'due_date') && patch.due_date !== null && patch.due_date !== '' && !date(patch.due_date))) {
      return bad('Kirim hanya field draf invoice dengan nominal dan tanggal yang sah.')
    }
    const v = operation === 'create' ? normalizeNewInvoice(patch) : normalizeTransition({ id: rowId, status: 'DRAFT', fields: patch })
    if (!v.ok) return bad(v.errors[0].message)
    if (operation === 'update' && (!v.value.patch || !hasOnly(patch, Object.keys(v.value.patch)))) return bad('Kirim field draf invoice yang dapat diedit.')
    if (operation === 'create') {
      const { id: ignoredId, created_at, updated_at, ...draft } = composeInvoice(v.value, { status: 'DRAFT', store: 'supabase' })
      patch = { ...draft, due_date: draft.due_date || null }
    } else {
      patch = v.value.patch
      if (patch.due_date === '') patch.due_date = null
    }
  }
  return { ...p, mutation: true, rowId, patch, reason: reason.trim(), idempotencyKey }
}

function databaseError(error) {
  switch (error?.code) {
    case 'BA001': return problem(409, 'app_entry_locked', 'Entri terkunci atau memiliki relasi/riwayat. Selesaikan melalui alur modul terkait.')
    case 'BA002': return problem(409, 'app_idempotency_conflict', 'idempotencyKey sudah dipakai untuk permintaan berbeda.')
    case 'BA003': return problem(404, 'app_entry_not_found', 'Entri tidak ditemukan.')
    case 'BA004': return problem(422, 'app_validation_failed', 'Data ditolak aturan modul. Periksa status, referensi, dan nilai.')
    case 'BA005': return problem(503, 'app_actor_unavailable', 'Akun operasional Bakpau untuk tindakan ini belum dikonfigurasi.')
    case '23505': case '23503': case 'P0001': return problem(409, 'app_data_conflict', 'Operasi bertentangan dengan relasi, data yang sudah ada, atau aturan modul.')
    case '23502': case '23514': case '22P02': return problem(422, 'app_validation_failed', 'Nilai tidak sesuai skema modul.')
    default: return problem(503, 'app_unavailable', 'Resource atau penyimpanan belum tersedia.')
  }
}

export async function runAppRead(client, plan) {
  const { table, columns, primary } = plan.spec
  let q = client.from(table).select(columns.join(','))
  if (plan.operation === 'get') {
    const { data, error } = await q.eq(primary, plan.rowId).maybeSingle()
    return error ? databaseError(error) : data ? result(200, { ok: true, data }) : databaseError({ code: 'BA003' })
  }
  for (const [name, value] of Object.entries(plan.filters)) q = q.eq(name, value)
  const { data, error } = await q.order(primary).range(plan.offset, plan.offset + plan.limit - 1)
  return error ? databaseError(error) : result(200, { ok: true, data, limit: plan.limit, offset: plan.offset })
}

export async function runAppMutation(client, plan, keyId, actorId) {
  const { resource, operation, rowId, patch, reason, idempotencyKey } = plan
  const args = { p_patch: patch, p_reason: reason, p_key_id: keyId, p_request_key: idempotencyKey }
  const { data, error } = plan.spec.special === 'totalan'
    ? await client.rpc('bakpau_create_totalan_draft', args)
    : await client.rpc('bakpau_app_mutate', { ...args, p_resource: resource, p_operation: operation,
      p_id: rowId ?? null, p_actor_id: id(actorId) ? actorId : null })
  if (error || !data) return databaseError(error)
  return result(operation === 'create' && !data.replayed ? 201 : 200, { ok: true, ...data })
}
