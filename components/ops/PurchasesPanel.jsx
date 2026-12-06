import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal, fetchAllMaterials } from '../ui'
import { apiFetch, fetchAllPages, todayWib } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import PurchaseFormModal from './PurchaseFormModal'
import PurchaseDetailModal from './PurchaseDetailModal'
import PurchasePaymentModal from './PurchasePaymentModal'

const emptyLine = () => ({ purchase_request_item_id: null, material_id: '', qty: '1', unit_price: '' })
const subStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }
const PAY_LABELS = { UNPAID: 'Belum Bayar', PARTIAL: 'Sebagian', PAID: 'Lunas' }
const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')
const fmtItem = (it) => `${it?.material_name || 'Material'} (${fmtQty(it?.qty ?? it?.qty_requested)}${it?.unit ? ` ${it.unit}` : ''})`
function renderItemCell(r) {
  const previews = Array.isArray(r?.items_preview) ? r.items_preview : [], count = Number(r?.item_count ?? previews.length)
  const first = previews[0] ? fmtItem(previews[0]) : (r?.items_text || '—'), extra = previews[0] && count > 1 ? count - 1 : 0
  return (
    <div title={(r?.items_text || previews.map(fmtItem).join(', ')) || undefined} style={{ display: 'flex', alignItems: 'baseline', gap: '4px', maxWidth: '240px', minWidth: 0 }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{first}</span>
      {extra > 0 && <span style={{ ...subStyle, flexShrink: 0, fontWeight: 500 }}>+{extra} lainnya</span>}
    </div>
  )
}
function nextPoRef(rows) {
  let max = 0
  for (const r of rows) { const m = String(r.purchase_ref || '').match(/^PO-(\d{1,5})$/i); if (m) max = Math.max(max, parseInt(m[1], 10)) }
  return `PO-${String(max + 1).padStart(3, '0')}`
}
const initialForm = (rows = [], projects = []) => ({
  purchase_ref: nextPoRef(rows), vendor_id: '', allocation_type: 'project',
  project_id: projects[0]?.id || '', purchase_request_id: '', purchase_date: todayWib(),
  shipping_cost: '0', extra_cost: '0', notes: '', items: [emptyLine()]
})

function computeTotal(row) {
  const direct = row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const lines = Array.isArray(row?.items) ? row.items : (Array.isArray(row?.purchase_items) ? row.purchase_items : [])
  return lines.reduce((acc, it) => acc + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0) + Number(row?.shipping_cost || 0) + Number(row?.extra_cost || 0)
}

export default function PurchasesPanel() {
  const [tab, setTab] = useState('queue')
  const [rows, setRows] = useState([])
  const [pendingItems, setPendingItems] = useState([])
  const [refs, setRefs] = useState({ vendors: [], projects: [], materials: [], requests: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [filterAlloc, setFilterAlloc] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [prLoading, setPrLoading] = useState(false)
  const [form, setForm] = useState(() => initialForm())
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: '', data: null })
  const [detailBusyId, setDetailBusyId] = useState(null)
  const [voidTarget, setVoidTarget] = useState(null)
  const [payTarget, setPayTarget] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [qRes, pRes, vRes, prjRes, allMaterials, reqRes] = await Promise.all([
      fetchAllPages('/api/v2/purchase-requests/pending-items'), apiFetch('/api/v2/purchases?limit=200'),
      apiFetch('/api/v2/vendors?limit=200'), apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      fetchAllMaterials(), apiFetch('/api/v2/purchase-requests?limit=200')
    ])
    setLoading(false)
    const hardErr = [!pRes.ok && pRes, !qRes.ok && qRes.status !== 404 && qRes].find(Boolean)
    if (hardErr) setError(hardErr.error?.message || 'Gagal memuat data pembelian.')
    setPendingItems(listFrom(qRes)); setRows(listFrom(pRes))
    const openReqs = listFrom(reqRes).filter((r) => ['OPEN', 'PARTIAL'].includes(String(r.status || '').toUpperCase()))
    setRefs({ vendors: listFrom(vRes), projects: listFrom(prjRes), materials: allMaterials, requests: openReqs })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const maps = useMemo(() => ({
    vendors: new Map(refs.vendors.map((v) => [v.id, v.name])),
    projects: new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])),
    materials: new Map(refs.materials.map((m) => [m.id, m])),
    matPrices: new Map(refs.materials.map((m) => [m.id, m.reference_price ?? null]))
  }), [refs])

  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v, ...(k === 'allocation_type' && v === 'warehouse_stock' ? { project_id: '' } : {}) })) }
  const updateItem = (idx, k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, items: p.items.map((it, i) => (i === idx ? { ...it, [k]: v } : it)) })) }

  function openFromPendingItem(item) {
    idemRef.current = makeIdemKey(); setFormError('')
    setForm({
      ...initialForm(rows, refs.projects),
      allocation_type: item.project_id ? 'project' : 'warehouse_stock',
      project_id: item.project_id || '', purchase_request_id: item.purchase_request_id,
      items: [{
        purchase_request_item_id: item.purchase_request_item_id, material_id: item.material_id,
        qty: String(item.qty_remaining ?? 1), max_qty: item.qty_remaining,
        reference_price: item.reference_price ?? maps.matPrices.get(item.material_id), unit_price: ''
      }]
    })
    setCreateOpen(true)
  }

  async function handleSelectPr(prId) {
    idemRef.current = makeIdemKey(); setFormError('')
    if (!prId) { setForm((p) => ({ ...p, purchase_request_id: '', items: [emptyLine()] })); return }
    setPrLoading(true); setForm((p) => ({ ...p, purchase_request_id: prId }))
    const res = await apiFetch(`/api/v2/purchase-requests/${prId}`)
    setPrLoading(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal memuat item Purchase Request.'); return }
    const pr = res.data || {}
    const prItems = Array.isArray(pr.purchase_request_items) ? pr.purchase_request_items : (Array.isArray(pr.items) ? pr.items : [])
    const mapped = prItems.map((it) => {
      const rem = it.qty_remaining ?? Math.max(0, Number(it.qty_requested ?? it.qty ?? 0) - Number(it.qty_purchased ?? it.purchased_qty ?? it.realized_qty ?? 0))
      return { purchase_request_item_id: it.id, material_id: it.material_id, qty: String(rem), max_qty: rem, reference_price: maps.matPrices.get(it.material_id), unit_price: '' }
    }).filter((it) => Number(it.qty) > 0)
    setForm((p) => ({ ...p, purchase_request_id: prId, allocation_type: pr.project_id ? 'project' : 'warehouse_stock', project_id: pr.project_id || '', items: mapped.length ? mapped : [emptyLine()] }))
  }

  async function openDetail(row) {
    setDetailBusyId(row.id); setDetailState({ open: true, loading: true, error: '', data: row })
    const res = await apiFetch(`/api/v2/purchases/${row.id}`)
    setDetailBusyId(null)
    if (!res.ok) { setDetailState({ open: true, loading: false, error: res.error?.message || 'Gagal memuat rincian pembelian.', data: row }); return }
    setDetailState({ open: true, loading: false, error: '', data: res.data || row })
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (!form.purchase_ref.trim() || !form.vendor_id || !form.purchase_date) { setFormError('No. referensi, vendor, dan tanggal pembelian wajib diisi.'); return }
    if (form.allocation_type === 'project' && !form.project_id) { setFormError('Pilih proyek tujuan untuk alokasi proyek.'); return }
    const cleanItems = form.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (!cleanItems.length) { setFormError('Tambahkan minimal 1 item material dengan qty lebih dari 0.'); return }
    if (cleanItems.some((it) => it.unit_price === '' || Number(it.unit_price) < 0)) { setFormError('Harga satuan riil wajib diisi (>= 0) pada setiap item.'); return }
    if (cleanItems.some((it) => it.max_qty && Number(it.qty) > Number(it.max_qty))) { setFormError('Jumlah beli melebihi sisa PR yang tersedia.'); return }
    if (form.purchase_request_id && cleanItems.some((it) => !it.purchase_request_item_id)) { setFormError('Item dari PR wajib terhubung ke item PR yang valid.'); return }
    setSaving(true); setFormError('')
    const res = await apiFetch('/api/v2/purchases', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        purchase_ref: form.purchase_ref.trim(), vendor_id: form.vendor_id, allocation_type: form.allocation_type,
        project_id: form.allocation_type === 'project' ? form.project_id : null, purchase_request_id: form.purchase_request_id || null,
        purchase_date: form.purchase_date, shipping_cost: String(Number(form.shipping_cost || 0)), extra_cost: String(Number(form.extra_cost || 0)), notes: form.notes.trim() || null,
        items: cleanItems.map((it) => ({ material_id: it.material_id, qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price)), purchase_request_item_id: form.purchase_request_id ? it.purchase_request_item_id : null }))
      }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal mencatat pembelian.'); return }
    idemRef.current = makeIdemKey(); setCreateOpen(false); await loadData()
  }

  async function handleVoid(e) {
    e.preventDefault()
    if (!voidReason.trim()) { setVoidError('Alasan pembatalan wajib diisi.'); return }
    setVoiding(true); setVoidError('')
    const res = await apiFetch(`/api/v2/purchases/${voidTarget.id}/void`, { method: 'POST', idempotencyKey: idemRef.current, body: { reason: voidReason.trim() } })
    setVoiding(false)
    if (!res.ok) { setVoidError(res.error?.message || 'Gagal membatalkan pembelian.'); return }
    idemRef.current = makeIdemKey(); setVoidTarget(null); await loadData()
  }

  const visibleQueue = useMemo(() => {
    const q = search.trim().toLowerCase()
    return pendingItems.filter((r) => !q || [r.request_ref, r.project_code, r.project_name, r.material_name].some((v) => v && String(v).toLowerCase().includes(q)))
  }, [pendingItems, search])

  const visibleHistory = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => (filterAlloc === 'all' || r.allocation_type === filterAlloc) && (!q || [r.purchase_ref, r.vendor_name || maps.vendors.get(r.vendor_id), r.project_name || maps.projects.get(r.project_id), r.items_text, r.notes].some((v) => v && String(v).toLowerCase().includes(q))))
  }, [rows, filterAlloc, search, maps])

  const queueCols = useMemo(() => ([
    { key: 'request_ref', label: 'PR / Proyek', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.request_ref}</div><div style={subStyle}>{r.project_id ? (r.project_code ? `[${r.project_code}] ${r.project_name || ''}` : (r.project_name || maps.projects.get(r.project_id) || 'Proyek')) : 'Stok Gudang'}</div></div> },
    { key: 'material_name', label: 'Material', truncate: true, maxWidth: '240px', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.material_name || maps.materials.get(r.material_id)?.name || 'Material'}</div><div style={subStyle}>{r.reference_price != null ? `Acuan: ${formatRpFull(r.reference_price)}` : 'Tanpa harga acuan'}</div></div> },
    { key: 'qty_requested', label: 'Diminta', numeric: true, render: (r) => `${fmtQty(r.qty_requested)} ${r.unit || ''}`.trim() },
    { key: 'qty_purchased', label: 'Dibeli', numeric: true, render: (r) => `${fmtQty(r.qty_purchased)} ${r.unit || ''}`.trim() },
    { key: 'qty_remaining', label: 'Sisa', numeric: true, render: (r) => <strong>{`${fmtQty(r.qty_remaining)} ${r.unit || ''}`.trim()}</strong> }
  ]), [maps])

  const historyCols = useMemo(() => ([
    { key: 'purchase_ref', label: 'No. Pembelian', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.purchase_ref}</div><div style={subStyle}>{r.purchase_date || '—'} - {r.vendor_name || maps.vendors.get(r.vendor_id) || 'Vendor'}</div></div> },
    { key: 'allocation_type', label: 'Alokasi', render: (r) => <div><div>{r.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : (r.project_name || maps.projects.get(r.project_id) || 'Proyek')}</div><div style={subStyle}>{r.purchase_request_id ? 'Terkait PR' : 'Pembelian Langsung'}</div></div> },
    { key: 'items_preview', label: 'Item', mobileFull: true, render: renderItemCell },
    { key: 'total', label: 'Total', numeric: true, render: (r) => formatRpFull(computeTotal(r)) },
    { key: 'status', label: 'Status', render: (r) => (r.voided_at ? <Badge status="BATAL" label="Void / Batal" /> : (<div><Badge status={r.payment_status || 'UNPAID'} label={PAY_LABELS[r.payment_status] || r.payment_status || 'Belum Bayar'} />{r.is_legacy_history && <div style={subStyle}>Histori V1</div>}</div>)) }
  ]), [maps])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
      <div role="tablist" aria-label="Mode pembelian" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'queue'} variant={tab === 'queue' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('queue')}>Antrean PR Belum Tuntas ({pendingItems.length})</Button>
        <Button role="tab" aria-selected={tab === 'history'} variant={tab === 'history' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('history')}>Riwayat Pembelian ({rows.length})</Button>
      </div>

      <Card
        title={tab === 'queue' ? 'Antrean PR Belum Tuntas' : 'Riwayat Pembelian'}
        subtitle={tab === 'queue' ? 'Klik Beli / Beli Sisa untuk membuat nota langsung dengan sisa qty PR terisi otomatis.' : 'Daftar transaksi pembelian proyek dan stok gudang.'}
        actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={() => { setForm(initialForm(rows, refs.projects)); setFormError(''); idemRef.current = makeIdemKey(); setCreateOpen(true) }}>Beli Langsung (Tanpa PR)</Button>}
      >
        {tab === 'queue' ? (
          <DataTable
            ariaLabel="Antrean PR belum tuntas" columns={queueCols} rows={visibleQueue} rowKey="purchase_request_item_id"
            loading={loading} error={error} onRetry={loadData} searchable searchValue={search} onSearchChange={setSearch}
            searchPlaceholder="Cari no. PR, proyek, material..." onResetFilters={() => setSearch('')} emptyMessage="Semua item PR sudah tuntas dibeli."
            renderActions={(r) => <Button variant="primary" size="xs" onClick={() => openFromPendingItem(r)}>{Number(r.qty_purchased || 0) > 0 ? 'Beli Sisa' : 'Beli'}</Button>}
          />
        ) : (
          <DataTable
            ariaLabel="Tabel riwayat pembelian" columns={historyCols} rows={visibleHistory} loading={loading} error={error} onRetry={loadData}
            searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. pembelian, vendor, proyek, item..."
            filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'project', label: 'Proyek', count: rows.filter((r) => r.allocation_type === 'project').length }, { key: 'warehouse_stock', label: 'Stok Gudang', count: rows.filter((r) => r.allocation_type === 'warehouse_stock').length }]}
            activeFilter={filterAlloc} onFilterChange={setFilterAlloc} onResetFilters={() => { setSearch(''); setFilterAlloc('all') }} emptyMessage="Belum ada transaksi pembelian."
            renderActions={(r) => (
              <>
                <Button variant="secondary" size="xs" loading={detailBusyId === r.id} onClick={() => openDetail(r)}>Rincian</Button>
                {!r.voided_at && <Button variant="secondary" size="xs" onClick={() => setPayTarget(r)}>Status Bayar</Button>}
                {!r.voided_at && !r.is_legacy_history && <Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setVoidTarget(r); setVoidReason(''); setVoidError('') }}>Void</Button>}
              </>
            )}
          />
        )}
      </Card>

      <PurchaseFormModal open={createOpen} onClose={() => setCreateOpen(false)} onSubmit={handleCreate} saving={saving} prLoading={prLoading} form={form} setForm={setForm} formError={formError} vendors={refs.vendors} projects={refs.projects} materials={refs.materials} requests={refs.requests} matPrices={maps.matPrices} onUpdateForm={updateForm} onUpdateItem={updateItem} onSelectPr={handleSelectPr} />
      <PurchaseDetailModal open={detailState.open} onClose={() => setDetailState({ open: false, loading: false, error: '', data: null })} loading={detailState.loading} error={detailState.error} detail={detailState.data} vendorMap={maps.vendors} projectMap={maps.projects} materialMap={maps.materials} />
      <PurchasePaymentModal target={payTarget} onClose={() => setPayTarget(null)} onSaved={loadData} vendorName={payTarget && (payTarget.vendor_name || maps.vendors.get(payTarget.vendor_id))} />
      <Modal open={Boolean(voidTarget)} onClose={() => !voiding && setVoidTarget(null)} size="sm" title={`Batalkan Pembelian ${voidTarget?.purchase_ref || ''}`} description="Aksi ini membatalkan nota dan membalikkan pergerakan stok terkait." footer={<><Button variant="ghost" onClick={() => setVoidTarget(null)} disabled={voiding}>Kembali</Button><Button type="submit" form="void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button></>}>
        <form id="void-form" onSubmit={handleVoid}><FormField label="Alasan Pembatalan" as="textarea" required rows={3} value={voidReason} onChange={(e) => { idemRef.current = makeIdemKey(); setVoidReason(e.target.value) }} placeholder="Jelaskan alasan pembatalan transaksi ini..." error={voidError} /></form>
      </Modal>
    </div>
  )
}
