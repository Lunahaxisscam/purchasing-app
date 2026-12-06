import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/router'
import { Badge, Button, Card, DataTable, fetchAllMaterials } from '../ui'
import { apiFetch, fetchAllPages, todayWib } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import PurchaseFormModal from './PurchaseFormModal'
import PurchaseDetailModal from './PurchaseDetailModal'
import PurchasePaymentModal from './PurchasePaymentModal'
import { ItemPreviewCell, SelectionBar, fmtQty, makeSelectCol, useGroupSelection } from './opsShared'

const emptyLine = () => ({ purchase_request_item_id: null, material_id: '', qty: '1', unit_price: '' })
const subStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }
const PAY_LABELS = { UNPAID: 'Belum Bayar', PARTIAL: 'Sebagian', PAID: 'Lunas' }
const PAY_FILTERS = [{ key: 'all', label: 'Semua' }, { key: 'UNPAID', label: 'Belum Bayar' }, { key: 'PARTIAL', label: 'Sebagian' }, { key: 'PAID', label: 'Lunas' }]

function nextPoRef(rows) {
  let max = 0
  for (const r of rows) { const m = String(r.purchase_ref || '').match(/^PO-(\d{1,5})$/i); if (m) max = Math.max(max, parseInt(m[1], 10)) }
  return `PO-${String(max + 1).padStart(3, '0')}`
}

const initialForm = (rows = [], projects = []) => ({
  purchase_ref: nextPoRef(rows), vendor_id: '', allocation_type: 'project',
  project_id: projects[0]?.id || '', purchase_request_id: '', purchase_date: todayWib(),
  shipping_cost: '0', extra_cost: '0', payment_status: 'UNPAID', receipt_path: '', notes: '', items: [emptyLine()]
})

function computeTotal(row) {
  const direct = row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const lines = Array.isArray(row?.items) ? row.items : (Array.isArray(row?.purchase_items) ? row.purchase_items : [])
  return lines.reduce((acc, it) => acc + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0) + Number(row?.shipping_cost || 0) + Number(row?.extra_cost || 0)
}

function workshopSubtext(r) {
  if (r.voided_at || r.allocation_type !== 'project') return null
  if (r.handover_status === 'DONE') return 'Sudah di-HO'
  if (r.handover_status === 'PARTIAL') return r.handover_remaining_items ? `Workshop: Sebagian di-HO (${r.handover_remaining_items} sisa)` : 'Workshop: Sebagian di-HO'
  if (r.handover_status === 'NONE') return 'Workshop: Belum di-HO'
  return null
}

export default function PurchasesPanel() {
  const router = useRouter()
  const [tab, setTab] = useState('queue')
  const [rows, setRows] = useState([])
  const [pendingItems, setPendingItems] = useState([])
  const [refs, setRefs] = useState({ vendors: [], projects: [], materials: [], requests: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [filterAlloc, setFilterAlloc] = useState('all')
  const [filterPay, setFilterPay] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [prLoading, setPrLoading] = useState(false)
  const [form, setForm] = useState(() => initialForm())
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: '', data: null })
  const [detailBusyId, setDetailBusyId] = useState(null)
  const [payTarget, setPayTarget] = useState(null)
  const idemRef = useRef(makeIdemKey())
  const handledPrRef = useRef('')

  const sel = useGroupSelection(pendingItems, 'purchase_request_item_id', 'purchase_request_id')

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

  function openFromPendingItems(list) {
    if (!list?.length) return
    const head = list[0]
    idemRef.current = makeIdemKey(); setFormError('')
    setForm({
      ...initialForm(rows, refs.projects),
      allocation_type: head.project_id ? 'project' : 'warehouse_stock',
      project_id: head.project_id || '', purchase_request_id: head.purchase_request_id,
      items: list.map((it) => ({
        purchase_request_item_id: it.purchase_request_item_id, material_id: it.material_id,
        qty: String(it.qty_remaining ?? 1), max_qty: it.qty_remaining,
        reference_price: it.reference_price ?? maps.matPrices.get(it.material_id), unit_price: ''
      }))
    })
    setCreateOpen(true)
  }

  const handleSelectPr = useCallback(async (prId, baseForm = null) => {
    idemRef.current = makeIdemKey(); setFormError('')
    if (!prId) { setForm((p) => ({ ...(baseForm || p), purchase_request_id: '', items: [emptyLine()] })); return }
    setPrLoading(true); setForm((p) => ({ ...(baseForm || p), purchase_request_id: prId }))
    const res = await apiFetch(`/api/v2/purchase-requests/${prId}`)
    setPrLoading(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal memuat item Purchase Request.'); return }
    const pr = res.data || {}
    const prItems = Array.isArray(pr.purchase_request_items) ? pr.purchase_request_items : (Array.isArray(pr.items) ? pr.items : [])
    const mapped = prItems.map((it) => {
      const rem = it.qty_remaining ?? Math.max(0, Number(it.qty_requested ?? it.qty ?? 0) - Number(it.qty_purchased ?? it.purchased_qty ?? it.realized_qty ?? 0))
      return { purchase_request_item_id: it.id, material_id: it.material_id, qty: String(rem), max_qty: rem, reference_price: maps.matPrices.get(it.material_id), unit_price: '' }
    }).filter((it) => Number(it.qty) > 0)
    setForm((p) => ({ ...(baseForm || p), purchase_request_id: prId, allocation_type: pr.project_id ? 'project' : 'warehouse_stock', project_id: pr.project_id || '', items: mapped.length ? mapped : [emptyLine()] }))
  }, [maps.matPrices])

  const prQuery = typeof router.query?.prId === 'string' ? router.query.prId : ''
  useEffect(() => {
    if (!router.isReady || loading) return
    if (!prQuery) { handledPrRef.current = ''; return }
    if (handledPrRef.current === prQuery) return
    handledPrRef.current = prQuery
    router.replace('/ops?tab=receivings', undefined, { shallow: true })
    const base = initialForm(rows, refs.projects)
    setForm(base); setFormError(''); setCreateOpen(true); handleSelectPr(prQuery, base)
  }, [router, router.isReady, prQuery, loading, rows, refs.projects, handleSelectPr])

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
        purchase_date: form.purchase_date, shipping_cost: String(Number(form.shipping_cost || 0)), extra_cost: String(Number(form.extra_cost || 0)),
        payment_status: form.payment_status || 'UNPAID', receipt_path: form.receipt_path?.trim() || null, notes: form.notes.trim() || null,
        items: cleanItems.map((it) => ({ material_id: it.material_id, qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price)), purchase_request_item_id: form.purchase_request_id ? it.purchase_request_item_id : null }))
      }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal mencatat pembelian.'); return }
    idemRef.current = makeIdemKey(); sel.clear(); setCreateOpen(false); await loadData()
  }

  const visibleQueue = useMemo(() => {
    const q = search.trim().toLowerCase()
    return pendingItems.filter((r) => !q || [r.request_ref, r.project_code, r.project_name, r.material_name].some((v) => v && String(v).toLowerCase().includes(q)))
  }, [pendingItems, search])

  const visibleHistory = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => (
      (filterAlloc === 'all' || r.allocation_type === filterAlloc) &&
      (filterPay === 'all' || String(r.payment_status || 'UNPAID').toUpperCase() === filterPay) &&
      (!q || [r.purchase_ref, r.vendor_name || maps.vendors.get(r.vendor_id), r.project_name || maps.projects.get(r.project_id), r.items_text, r.notes].some((v) => v && String(v).toLowerCase().includes(q)))
    ))
  }, [rows, filterAlloc, filterPay, search, maps])

  const queueCols = useMemo(() => ([
    makeSelectCol({ rowKey: 'purchase_request_item_id', groupKey: 'purchase_request_id', sel, disabledTitle: 'Pilih item dari PR yang sama untuk 1 nota', itemLabel: (r) => `${r.request_ref} ${r.material_name || ''}`.trim() }),
    { key: 'request_ref', label: 'PR / Proyek', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.request_ref}</div><div style={subStyle}>{r.project_id ? (r.project_code ? `[${r.project_code}] ${r.project_name || ''}` : (r.project_name || maps.projects.get(r.project_id) || 'Proyek')) : 'Stok Gudang'}</div></div> },
    { key: 'material_name', label: 'Material', truncate: true, maxWidth: '240px', render: (r) => <div><div style={{ fontWeight: 600 }}>{r.material_name || maps.materials.get(r.material_id)?.name || 'Material'}</div><div style={subStyle}>{r.reference_price != null ? `Acuan: ${formatRpFull(r.reference_price)}` : 'Tanpa harga acuan'}</div></div> },
    { key: 'qty_requested', label: 'Diminta', numeric: true, render: (r) => `${fmtQty(r.qty_requested)} ${r.unit || ''}`.trim() },
    { key: 'qty_purchased', label: 'Dibeli', numeric: true, render: (r) => `${fmtQty(r.qty_purchased)} ${r.unit || ''}`.trim() },
    { key: 'qty_remaining', label: 'Sisa', numeric: true, render: (r) => <strong>{`${fmtQty(r.qty_remaining)} ${r.unit || ''}`.trim()}</strong> }
  ]), [maps, sel])

  const historyCols = useMemo(() => ([
    { key: 'purchase_ref', label: 'No. Pembelian', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.purchase_ref}</div><div style={subStyle}>{r.purchase_date || '—'} - {r.vendor_name || maps.vendors.get(r.vendor_id) || 'Vendor'}</div></div> },
    { key: 'allocation_type', label: 'Alokasi', render: (r) => <div><div>{r.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : (r.project_name || maps.projects.get(r.project_id) || 'Proyek')}</div><div style={subStyle}>{r.purchase_request_id ? 'Terkait PR' : 'Pembelian Langsung'}</div></div> },
    { key: 'items_preview', label: 'Item', mobileFull: true, render: (r) => <ItemPreviewCell row={r} /> },
    { key: 'total', label: 'Total', numeric: true, render: (r) => formatRpFull(computeTotal(r)) },
    { key: 'status', label: 'Status', render: (r) => (r.voided_at ? <Badge status="BATAL" label="Void / Batal" /> : (<div><Badge status={r.payment_status || 'UNPAID'} label={PAY_LABELS[r.payment_status] || r.payment_status || 'Belum Bayar'} />{r.is_legacy_history && <div style={subStyle}>Histori V1</div>}{workshopSubtext(r) && <div style={subStyle}>{workshopSubtext(r)}</div>}</div>)) }
  ]), [maps])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
      <div role="tablist" aria-label="Mode pembelian" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'queue'} variant={tab === 'queue' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('queue')}>Antrean PR ({pendingItems.length})</Button>
        <Button role="tab" aria-selected={tab === 'history'} variant={tab === 'history' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('history')}>Riwayat ({rows.length})</Button>
      </div>

      <Card
        title={tab === 'queue' ? 'Antrean PR Belum Tuntas' : 'Riwayat Pembelian'}
        subtitle={tab === 'queue' ? 'Centang beberapa item dari PR yang sama atau klik Beli per baris.' : 'Daftar transaksi pembelian proyek dan stok gudang.'}
        actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={() => { setForm(initialForm(rows, refs.projects)); setFormError(''); idemRef.current = makeIdemKey(); setCreateOpen(true) }}>Catat Pembelian</Button>}
      >
        {tab === 'queue' ? (
          <DataTable
            ariaLabel="Antrean PR belum tuntas" columns={queueCols} rows={visibleQueue} rowKey="purchase_request_item_id"
            loading={loading} error={error} onRetry={loadData} searchable searchValue={search} onSearchChange={setSearch}
            searchPlaceholder="Cari no. PR, proyek, material..." onResetFilters={() => setSearch('')} emptyMessage="Semua item PR sudah tuntas dibeli."
            toolbarActions={<SelectionBar count={sel.selected.length} hint="Pilih item dari PR yang sama untuk 1 nota" ctaLabel={`Beli Terpilih (${sel.selected.length} item)`} onConfirm={() => openFromPendingItems(sel.selected)} onClear={sel.clear} />}
            renderActions={(r) => <Button variant="primary" size="xs" onClick={() => openFromPendingItems([r])}>{Number(r.qty_purchased || 0) > 0 ? 'Beli Sisa' : 'Beli'}</Button>}
          />
        ) : (
          <DataTable
            ariaLabel="Tabel riwayat pembelian" columns={historyCols} rows={visibleHistory} loading={loading} error={error} onRetry={loadData}
            searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. pembelian, vendor, proyek, item..."
            filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'project', label: 'Proyek', count: rows.filter((r) => r.allocation_type === 'project').length }, { key: 'warehouse_stock', label: 'Stok Gudang', count: rows.filter((r) => r.allocation_type === 'warehouse_stock').length }]}
            activeFilter={filterAlloc} onFilterChange={setFilterAlloc} onResetFilters={() => { setSearch(''); setFilterAlloc('all'); setFilterPay('all') }}
            toolbarActions={<div role="group" aria-label="Filter status bayar" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}><span style={subStyle}>Bayar:</span>{PAY_FILTERS.map((f) => <Button key={f.key} size="xs" variant={filterPay === f.key ? 'primary' : 'secondary'} onClick={() => setFilterPay(f.key)}>{f.label}</Button>)}</div>}
            emptyMessage="Belum ada transaksi pembelian."
            renderActions={(r) => (
              <>
                <Button variant="secondary" size="xs" loading={detailBusyId === r.id} onClick={() => openDetail(r)}>Rincian</Button>
                {!r.voided_at && <Button variant="secondary" size="xs" onClick={() => setPayTarget(r)}>Bayar</Button>}
                {!r.voided_at && r.allocation_type === 'project' && r.handover_status && r.handover_status !== 'DONE' && <Button variant="primary" size="xs" onClick={() => router.push(`/ops?tab=handovers&purchaseId=${r.id}`)}>HO</Button>}
              </>
            )}
          />
        )}
      </Card>

      <PurchaseFormModal open={createOpen} onClose={() => setCreateOpen(false)} onSubmit={handleCreate} saving={saving} prLoading={prLoading} form={form} setForm={setForm} formError={formError} vendors={refs.vendors} projects={refs.projects} materials={refs.materials} requests={refs.requests} matPrices={maps.matPrices} onUpdateForm={updateForm} onUpdateItem={updateItem} onSelectPr={handleSelectPr} />
      <PurchaseDetailModal open={detailState.open} onClose={() => setDetailState({ open: false, loading: false, error: '', data: null })} loading={detailState.loading} error={detailState.error} detail={detailState.data} vendorMap={maps.vendors} projectMap={maps.projects} materialMap={maps.materials} onVoided={loadData} />
      <PurchasePaymentModal target={payTarget} onClose={() => setPayTarget(null)} onSaved={loadData} vendorName={payTarget && (payTarget.vendor_name || maps.vendors.get(payTarget.vendor_id))} />
    </div>
  )
}
