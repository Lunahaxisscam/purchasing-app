import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { formatRpFull } from '../../lib/format/currency'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const emptyLine = () => ({ purchase_request_item_id: null, material_id: '', qty: '1', unit_price: '0' })
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 160) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-3, 12px)' })
const subStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }

function initialForm() {
  return {
    purchase_ref: `PO-${Date.now().toString().slice(-6)}`, vendor_id: '', allocation_type: 'project',
    project_id: '', purchase_request_id: '', purchase_date: todayWib(),
    shipping_cost: '0', extra_cost: '0', notes: '', items: [emptyLine()]
  }
}

function computeTotal(row) {
  const direct = row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const lines = Array.isArray(row?.items) ? row.items : (Array.isArray(row?.purchase_items) ? row.purchase_items : [])
  const itemsSum = lines.reduce((acc, it) => acc + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0)
  return itemsSum + Number(row?.shipping_cost || 0) + Number(row?.extra_cost || 0)
}

export default function PurchasesPanel() {
  const [rows, setRows] = useState([])
  const [refs, setRefs] = useState({ vendors: [], projects: [], materials: [], requests: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [filterAlloc, setFilterAlloc] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [prLoading, setPrLoading] = useState(false)
  const [form, setForm] = useState(initialForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [voidTarget, setVoidTarget] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [pRes, vRes, prjRes, mRes, reqRes] = await Promise.all([
      apiFetch('/api/v2/purchases?limit=200'), apiFetch('/api/v2/vendors?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'), apiFetch('/api/v2/materials?limit=200'),
      apiFetch('/api/v2/purchase-requests?limit=200')
    ])
    setLoading(false)
    if (!pRes.ok) { setError(pRes.error?.message || 'Gagal memuat daftar pembelian.'); return }
    setRows(listFrom(pRes))
    const openReqs = listFrom(reqRes).filter((r) => ['OPEN', 'PARTIAL'].includes(String(r.status || '').toUpperCase()))
    setRefs({ vendors: listFrom(vRes), projects: listFrom(prjRes), materials: listFrom(mRes), requests: openReqs })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const maps = useMemo(() => ({
    vendors: new Map(refs.vendors.map((v) => [v.id, v.name])),
    projects: new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])),
    matPrices: new Map(refs.materials.map((m) => [m.id, m.reference_price ?? 0]))
  }), [refs])

  const updateForm = (key, value) => {
    idemRef.current = makeIdemKey()
    setForm((prev) => ({
      ...prev, [key]: value,
      ...(key === 'allocation_type' && value === 'warehouse_stock' ? { project_id: '' } : {})
    }))
  }

  async function handleSelectPr(prId) {
    idemRef.current = makeIdemKey(); setFormError('')
    if (!prId) {
      setForm((prev) => ({ ...prev, purchase_request_id: '', items: [emptyLine()] }))
      return
    }
    setPrLoading(true)
    setForm((prev) => ({ ...prev, purchase_request_id: prId }))
    const res = await apiFetch(`/api/v2/purchase-requests/${prId}`)
    setPrLoading(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal memuat item Purchase Request.'); return }
    const pr = res.data || {}
    const prItems = Array.isArray(pr.purchase_request_items) ? pr.purchase_request_items : (Array.isArray(pr.items) ? pr.items : [])
    const mapped = prItems.map((it) => {
      const rem = it.remaining_qty ?? Math.max(0, Number(it.qty || 0) - Number(it.purchased_qty || it.realized_qty || 0))
      return { purchase_request_item_id: it.id, material_id: it.material_id, qty: String(rem > 0 ? rem : Number(it.qty || 1)), unit_price: String(maps.matPrices.get(it.material_id) ?? 0) }
    }).filter((it) => Number(it.qty) > 0)
    setForm((prev) => ({
      ...prev, purchase_request_id: prId,
      allocation_type: pr.project_id ? 'project' : 'warehouse_stock',
      project_id: pr.project_id || '',
      items: mapped.length ? mapped : [emptyLine()]
    }))
  }

  const updateItem = (idx, key, value) => {
    idemRef.current = makeIdemKey()
    setForm((prev) => ({ ...prev, items: prev.items.map((it, i) => (i === idx ? { ...it, [key]: value } : it)) }))
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (!form.purchase_ref.trim() || !form.vendor_id || !form.purchase_date) { setFormError('No. referensi, vendor, dan tanggal pembelian wajib diisi.'); return }
    if (form.allocation_type === 'project' && !form.project_id) { setFormError('Pilih proyek tujuan untuk alokasi proyek.'); return }
    const cleanItems = form.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (!cleanItems.length) { setFormError('Tambahkan minimal 1 item material dengan qty lebih dari 0.'); return }
    if (form.purchase_request_id && cleanItems.some((it) => !it.purchase_request_item_id)) { setFormError('Item dari PR wajib terhubung ke item PR yang valid.'); return }
    setSaving(true); setFormError('')
    const res = await apiFetch('/api/v2/purchases', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        purchase_ref: form.purchase_ref.trim(), vendor_id: form.vendor_id, allocation_type: form.allocation_type,
        project_id: form.allocation_type === 'project' ? form.project_id : null,
        purchase_request_id: form.purchase_request_id || null, purchase_date: form.purchase_date,
        shipping_cost: String(Number(form.shipping_cost || 0)), extra_cost: String(Number(form.extra_cost || 0)),
        notes: form.notes.trim() || null,
        items: cleanItems.map((it) => ({
          material_id: it.material_id, qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price || 0)),
          purchase_request_item_id: form.purchase_request_id ? it.purchase_request_item_id : null
        }))
      }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal mencatat pembelian.'); return }
    setCreateOpen(false); await loadData()
  }

  async function handleVoid(e) {
    e.preventDefault()
    if (!voidReason.trim()) { setVoidError('Alasan pembatalan wajib diisi.'); return }
    setVoiding(true); setVoidError('')
    const res = await apiFetch(`/api/v2/purchases/${voidTarget.id}/void`, { method: 'POST', idempotencyKey: idemRef.current, body: { reason: voidReason.trim() } })
    setVoiding(false)
    if (!res.ok) { setVoidError(res.error?.message || 'Gagal membatalkan pembelian.'); return }
    setVoidTarget(null); await loadData()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (filterAlloc !== 'all' && r.allocation_type !== filterAlloc) return false
      if (!q) return true
      return [r.purchase_ref, r.vendor_name || maps.vendors.get(r.vendor_id), r.project_name || maps.projects.get(r.project_id), r.notes].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, filterAlloc, search, maps])

  const columns = useMemo(() => ([
    { key: 'purchase_ref', label: 'No. Pembelian', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.purchase_ref}</div><div style={subStyle}>{r.purchase_date || '—'} - {r.vendor_name || maps.vendors.get(r.vendor_id) || 'Vendor'}</div></div> },
    { key: 'allocation_type', label: 'Alokasi', render: (r) => <div><div>{r.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : (r.project_name || maps.projects.get(r.project_id) || 'Proyek')}</div><div style={subStyle}>{r.purchase_request_id ? 'Terkait PR' : 'Pembelian Langsung'}</div></div> },
    { key: 'total', label: 'Total', numeric: true, render: (r) => formatRpFull(computeTotal(r)) },
    {
      key: 'status', label: 'Status',
      render: (r) => {
        if (r.voided_at) return <Badge status="BATAL" label="Void / Batal" />
        const ps = String(r.payment_status || 'UNPAID').toUpperCase()
        if (ps === 'PAID') return <Badge status="TERBAYAR" label="Lunas" />
        if (ps === 'PARTIAL') return <Badge status="PARTIAL" label="Sebagian" />
        return <Badge status="DRAFT" label="Belum Bayar" />
      }
    }
  ]), [maps])

  return (
    <Card
      title="Daftar Pembelian" subtitle="Catat pembelian langsung maupun terkait PR untuk proyek atau stok gudang."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={() => { setForm(initialForm()); setFormError(''); idemRef.current = makeIdemKey(); setCreateOpen(true) }}>Catat Pembelian</Button>}
    >
      <DataTable
        ariaLabel="Tabel pembelian" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. pembelian, vendor, proyek..."
        filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'project', label: 'Proyek', count: rows.filter((r) => r.allocation_type === 'project').length }, { key: 'warehouse_stock', label: 'Stok Gudang', count: rows.filter((r) => r.allocation_type === 'warehouse_stock').length }]}
        activeFilter={filterAlloc} onFilterChange={setFilterAlloc} onResetFilters={() => { setSearch(''); setFilterAlloc('all') }}
        emptyMessage="Belum ada transaksi pembelian."
        renderActions={(r) => (!r.voided_at ? <Button variant="danger" size="sm" onClick={() => { idemRef.current = makeIdemKey(); setVoidTarget(r); setVoidReason(''); setVoidError('') }}>Void / Batal</Button> : null)}
      />

      <Modal open={createOpen} onClose={() => !saving && setCreateOpen(false)} size="lg" title="Catat Pembelian Baru" description="Bisa dibuat langsung tanpa PR, atau memilih PR terbuka untuk mengisi item otomatis." footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={saving}>Tutup</Button><Button type="submit" form="purchase-form" variant="primary" loading={saving} disabled={prLoading}>Simpan Pembelian</Button></>}>
        <form id="purchase-form" onSubmit={handleCreate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(170)}>
            <FormField label="No. Pembelian" required value={form.purchase_ref} onChange={(e) => updateForm('purchase_ref', e.target.value)} />
            <FormField label="Tanggal" type="date" required value={form.purchase_date} onChange={(e) => updateForm('purchase_date', e.target.value)} />
            <FormField label="Vendor" as="select" required value={form.vendor_id} onChange={(e) => updateForm('vendor_id', e.target.value)} options={[{ value: '', label: 'Pilih vendor...' }, ...refs.vendors.filter((v) => v.is_active !== false).map((v) => ({ value: v.id, label: v.name }))]} />
          </div>
          <div style={gridStyle(170)}>
            <FormField label="Purchase Request (Opsional)" as="select" value={form.purchase_request_id} onChange={(e) => handleSelectPr(e.target.value)} options={[{ value: '', label: 'Tanpa PR (Pembelian Langsung)' }, ...refs.requests.map((r) => ({ value: r.id, label: `${r.request_ref} (${r.status})` }))]} />
            <FormField label="Alokasi" as="select" required disabled={Boolean(form.purchase_request_id)} value={form.allocation_type} onChange={(e) => updateForm('allocation_type', e.target.value)} options={[{ value: 'project', label: 'Proyek' }, { value: 'warehouse_stock', label: 'Stok Gudang' }]} />
            {form.allocation_type === 'project' && <FormField label="Proyek" as="select" required disabled={Boolean(form.purchase_request_id)} value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)} options={[{ value: '', label: 'Pilih proyek aktif...' }, ...refs.projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />}
          </div>
          {prLoading && <div style={subStyle}>Memuat item dari Purchase Request...</div>}
          {form.items.map((it, idx) => (
            <div key={idx} style={{ ...gridStyle(120), alignItems: 'end' }}>
              <FormField label="Material" as="select" required disabled={Boolean(form.purchase_request_id)} value={it.material_id} onChange={(e) => updateItem(idx, 'material_id', e.target.value)} options={[{ value: '', label: 'Pilih material...' }, ...refs.materials.map((m) => ({ value: m.id, label: `${m.name} (${m.unit})` }))]} />
              <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} />
              <FormField label="Harga Satuan" type="number" min="0" step="any" required value={it.unit_price} onChange={(e) => updateItem(idx, 'unit_price', e.target.value)} />
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          ))}
          {!form.purchase_request_id && <div><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyLine()] }))}>Tambah Item</Button></div>}
          <div style={gridStyle(160)}>
            <FormField label="Ongkos Kirim" type="number" min="0" value={form.shipping_cost} onChange={(e) => updateForm('shipping_cost', e.target.value)} />
            <FormField label="Biaya Tambahan" type="number" min="0" value={form.extra_cost} onChange={(e) => updateForm('extra_cost', e.target.value)} />
          </div>
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => updateForm('notes', e.target.value)} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal open={Boolean(voidTarget)} onClose={() => !voiding && setVoidTarget(null)} size="sm" title={`Batalkan Pembelian ${voidTarget?.purchase_ref || ''}`} description="Aksi ini membatalkan nota dan membalikkan pergerakan stok terkait." footer={<><Button variant="ghost" onClick={() => setVoidTarget(null)} disabled={voiding}>Kembali</Button><Button type="submit" form="void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button></>}>
        <form id="void-form" onSubmit={handleVoid}><FormField label="Alasan Pembatalan" as="textarea" required rows={3} value={voidReason} onChange={(e) => { idemRef.current = makeIdemKey(); setVoidReason(e.target.value) }} placeholder="Jelaskan alasan pembatalan transaksi ini..." error={voidError} /></form>
      </Modal>
    </Card>
  )
}
