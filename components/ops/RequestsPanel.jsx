import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, MaterialSelect, Modal, fetchAllMaterials } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const emptyLine = () => ({ material_id: '', qty: '1', notes: '' })
const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')
const fmtItem = (it) => `${it?.material_name || 'Material'} (${fmtQty(it?.qty_requested ?? it?.qty)}${it?.unit ? ` ${it.unit}` : ''})`
const getSupplierText = (r) => (Array.isArray(r?.supplier_names) ? r.supplier_names.filter(Boolean).join(', ') : (r?.supplier_names || ''))
const getProjectLabel = (r, map) => (!r?.project_id ? 'Stok Gudang' : (map.get(r.project_id) || (r.project_code ? `[${r.project_code}] ${r.project_name || 'Proyek'}` : (r.project_name || 'Proyek'))))
const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
const mutedXs = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }

function PrItemCell({ row }) {
  const previews = Array.isArray(row.items_preview) ? row.items_preview : []
  const count = Number(row.item_count ?? previews.length)
  const first = previews[0] ? fmtItem(previews[0]) : (row.items_text || '—')
  const extra = previews[0] && count > 1 ? count - 1 : 0
  const tip = [row.items_text || previews.map(fmtItem).join(', '), row.notes ? `Catatan: ${row.notes}` : ''].filter(Boolean).join('\n')
  return (
    <div title={tip || undefined} style={{ maxWidth: '250px', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px', minWidth: 0 }}>
        <span style={ellipsis}>{first}</span>
        {extra > 0 && <span style={{ ...mutedXs, flexShrink: 0, fontWeight: 500 }}>+{extra} lainnya</span>}
      </div>
      {row.notes && <div style={{ ...mutedXs, ...ellipsis }}>{row.notes}</div>}
    </div>
  )
}

function nextPrRef(rows) {
  let max = 0
  for (const r of rows) {
    const m = String(r.request_ref || '').match(/^PR-(\d{1,5})$/i)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return `PR-${String(max + 1).padStart(3, '0')}`
}

function initialForm(rows = [], projects = []) {
  return { id: null, request_ref: nextPrRef(rows), project_id: projects[0]?.id || '', notes: '', items: [emptyLine()] }
}

export default function RequestsPanel() {
  const [rows, setRows] = useState([])
  const [refs, setRefs] = useState({ projects: [], materials: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [modalOpen, setModalOpen] = useState(false)
  const [form, setForm] = useState(() => initialForm())
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [detailTarget, setDetailTarget] = useState(null)
  const [detailItems, setDetailItems] = useState([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [cancelTarget, setCancelTarget] = useState(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [rRes, pRes, allMaterials] = await Promise.all([
      apiFetch('/api/v2/purchase-requests?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      fetchAllMaterials()
    ])
    setLoading(false)
    if (!rRes.ok) { setError(rRes.error?.message || 'Gagal memuat daftar Purchase Request.'); return }
    setRows(listFrom(rRes))
    setRefs({ projects: listFrom(pRes), materials: allMaterials })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [refs.projects])
  const materialMap = useMemo(() => new Map(refs.materials.map((m) => [m.id, m])), [refs.materials])
  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v })) }
  const updateItem = (idx, k, v) => {
    idemRef.current = makeIdemKey()
    setForm((p) => ({ ...p, items: p.items.map((it, i) => (i === idx ? { ...it, [k]: v } : it)) }))
  }

  function openCreate() {
    idemRef.current = makeIdemKey(); setFormError(''); setForm(initialForm(rows, refs.projects)); setModalOpen(true)
  }

  async function openEdit(row) {
    setBusyId(row.id); setError(''); setFormError(''); idemRef.current = makeIdemKey()
    const res = await apiFetch(`/api/v2/purchase-requests/${row.id}`)
    setBusyId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat detail PR untuk edit.'); return }
    const d = res.data || row
    const list = Array.isArray(d.purchase_request_items) ? d.purchase_request_items : (Array.isArray(d.items) ? d.items : [])
    setForm({
      id: d.id, request_ref: d.request_ref || row.request_ref, project_id: d.project_id || '', notes: d.notes || '',
      items: list.length ? list.map((it) => ({ material_id: it.material_id, qty: String(it.qty_requested ?? it.qty ?? '1'), notes: it.notes || '' })) : [emptyLine()]
    })
    setModalOpen(true)
  }

  async function openDetail(row) {
    setDetailTarget(row); setDetailItems([]); setDetailError(''); setDetailLoading(true)
    const res = await apiFetch(`/api/v2/purchase-requests/${row.id}`)
    setDetailLoading(false)
    if (!res.ok) { setDetailError(res.error?.message || 'Gagal memuat rincian item PR.'); return }
    const d = res.data || row
    setDetailTarget(d)
    setDetailItems(Array.isArray(d.purchase_request_items) ? d.purchase_request_items : (Array.isArray(d.items) ? d.items : []))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.id && !form.request_ref.trim()) { setFormError('Nomor referensi PR wajib diisi.'); return }
    const cleanItems = form.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (!cleanItems.length) { setFormError('Tambahkan minimal 1 item material dengan qty lebih dari 0.'); return }
    setSaving(true); setFormError('')
    const itemsPayload = cleanItems.map((it) => ({ material_id: it.material_id, qty: String(Number(it.qty)), notes: it.notes.trim() || null }))
    const res = await apiFetch(form.id ? `/api/v2/purchase-requests/${form.id}` : '/api/v2/purchase-requests', {
      method: form.id ? 'PATCH' : 'POST', idempotencyKey: idemRef.current,
      body: form.id
        ? { notes: form.notes.trim() || null, items: itemsPayload }
        : { request_ref: form.request_ref.trim(), project_id: form.project_id || null, notes: form.notes.trim() || null, items: itemsPayload }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan Purchase Request.'); return }
    idemRef.current = makeIdemKey(); setModalOpen(false); await loadData()
  }

  async function handleCancel(e) {
    e.preventDefault()
    if (!cancelTarget || !cancelReason.trim()) { setCancelError('Alasan pembatalan PR wajib diisi.'); return }
    setCancelling(true); setCancelError('')
    const res = await apiFetch(`/api/v2/purchase-requests/${cancelTarget.id}/cancel`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { reason: cancelReason.trim() }
    })
    setCancelling(false)
    if (!res.ok) { setCancelError(res.error?.message || 'Gagal membatalkan PR.'); return }
    idemRef.current = makeIdemKey(); setCancelTarget(null); await loadData()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (statusFilter !== 'all' && String(r.status || '').toUpperCase() !== statusFilter) return false
      if (!q) return true
      return [r.request_ref, getProjectLabel(r, projectMap), r.items_text, getSupplierText(r), r.notes]
        .some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, statusFilter, search, projectMap])

  const columns = useMemo(() => ([
    {
      key: 'request_ref', label: 'No. PR', primary: true, noWrap: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.request_ref}</div>
          <div style={mutedXs}>{r.created_at ? new Date(r.created_at).toLocaleDateString('id-ID') : '—'}</div>
        </div>
      )
    },
    { key: 'project_id', label: 'Proyek', truncate: true, maxWidth: '180px', render: (r) => getProjectLabel(r, projectMap) },
    { key: 'items_preview', label: 'Item', mobileFull: true, render: (r) => <PrItemCell row={r} /> },
    { key: 'supplier_names', label: 'Supplier', truncate: true, maxWidth: '160px', render: getSupplierText },
    { key: 'estimated_total', label: 'Estimasi', numeric: true, noWrap: true, render: (r) => (Number(r.estimated_total) > 0 ? formatRpFull(r.estimated_total) : '—') },
    { key: 'status', label: 'Status', noWrap: true, render: (r) => <Badge status={r.status || 'OPEN'} /> }
  ]), [projectMap])

  const detailCols = useMemo(() => ([
    { key: 'material_id', label: 'Material', primary: true, render: (it) => it.material_name || materialMap.get(it.material_id)?.name || it.material_id },
    { key: 'qty', label: 'Diminta', numeric: true, render: (it) => `${fmtQty(it.qty_requested ?? it.qty)} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() },
    { key: 'qty_purchased', label: 'Dibeli', numeric: true, render: (it) => `${fmtQty(it.qty_purchased ?? it.purchased_qty ?? it.realized_qty ?? 0)} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() },
    { key: 'remaining', label: 'Sisa', numeric: true, render: (it) => `${fmtQty(Math.max(0, Number(it.qty_requested ?? it.qty ?? 0) - Number(it.qty_purchased ?? it.purchased_qty ?? it.realized_qty ?? 0)))} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() }
  ]), [materialMap])

  return (
    <Card
      title="Daftar Purchase Request"
      subtitle="Ajukan kebutuhan material proyek atau stok gudang langsung ke antrean Pembelian (tanpa Approval)."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Buat PR</Button>}
    >
      <DataTable
        ariaLabel="Tabel purchase request" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. PR, proyek, item, supplier..."
        filters={[
          { key: 'all', label: 'Semua', count: rows.length },
          { key: 'OPEN', label: 'Open', count: rows.filter((r) => r.status === 'OPEN').length },
          { key: 'PARTIAL', label: 'Partial', count: rows.filter((r) => r.status === 'PARTIAL').length },
          { key: 'FULFILLED', label: 'Fulfilled', count: rows.filter((r) => r.status === 'FULFILLED').length },
          { key: 'CANCELLED', label: 'Batal', count: rows.filter((r) => r.status === 'CANCELLED').length }
        ]}
        activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }}
        emptyMessage="Belum ada Purchase Request."
        renderActions={(r) => (
          <>
            <Button variant="secondary" size="xs" onClick={() => openDetail(r)}>Rincian</Button>
            {r.status === 'OPEN' && <Button variant="secondary" size="xs" loading={busyId === r.id} onClick={() => openEdit(r)}>Edit</Button>}
            {r.status === 'OPEN' && <Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setCancelTarget(r); setCancelReason(''); setCancelError('') }}>Batalkan</Button>}
          </>
        )}
      />

      <Modal open={modalOpen} onClose={() => !saving && setModalOpen(false)} size="lg" title={form.id ? `Edit PR ${form.request_ref}` : 'Buat Purchase Request'} description="Item dari PR terbuka otomatis masuk tab Antrean PR Belum Tuntas di menu Pembelian." footer={<><Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="pr-form" variant="primary" loading={saving}>{form.id ? 'Simpan Perubahan' : 'Simpan PR'}</Button></>}>
        <form id="pr-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(180, 'var(--space-2, 8px)')}>
            <FormField label="Nomor PR" required disabled={Boolean(form.id)} value={form.request_ref} onChange={(e) => updateForm('request_ref', e.target.value)} />
            <FormField label="Proyek / Gudang" as="select" disabled={Boolean(form.id)} value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)} options={[{ value: '', label: 'Stok Gudang (Tanpa Proyek)' }, ...refs.projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
          </div>
          {form.items.map((it, idx) => (
            <div key={idx} style={{ ...gridStyle(130, 'var(--space-2, 8px)'), alignItems: 'end' }}>
              <MaterialSelect label="Material" required materials={refs.materials} value={it.material_id} onChange={(val) => updateItem(idx, 'material_id', val)} />
              <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} />
              <FormField label="Catatan Item" value={it.notes} onChange={(e) => updateItem(idx, 'notes', e.target.value)} placeholder="Opsional" />
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          ))}
          <div><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyLine()] }))}>Tambah Item</Button></div>
          <FormField label="Catatan PR" as="textarea" rows={2} value={form.notes} onChange={(e) => updateForm('notes', e.target.value)} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal open={Boolean(detailTarget)} onClose={() => setDetailTarget(null)} size="lg" title={`Detail ${detailTarget?.request_ref || 'PR'}`} footer={<Button variant="secondary" onClick={() => setDetailTarget(null)}>Tutup</Button>}>
        <div style={{ display: 'grid', gap: 'var(--space-3, 12px)', fontSize: '0.875rem' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3, 12px)', alignItems: 'center' }}>
            <Badge status={detailTarget?.status || 'OPEN'} />
            <span>Alokasi: <strong>{detailTarget?.project_id ? (projectMap.get(detailTarget.project_id) || detailTarget.project_id) : 'Stok Gudang'}</strong></span>
          </div>
          {detailTarget?.notes && <div style={{ color: 'var(--text-body)' }}>Catatan: {detailTarget.notes}</div>}
          <DataTable ariaLabel="Rincian item PR" columns={detailCols} rows={detailItems} loading={detailLoading} error={detailError} onRetry={() => detailTarget && openDetail(detailTarget)} emptyMessage="Belum ada item pada PR ini." />
        </div>
      </Modal>

      <Modal open={Boolean(cancelTarget)} onClose={() => !cancelling && setCancelTarget(null)} size="sm" title={`Batalkan PR ${cancelTarget?.request_ref || ''}`} description="Hanya PR berstatus OPEN tanpa pembelian terkait yang bisa dibatalkan." footer={<><Button variant="ghost" onClick={() => setCancelTarget(null)} disabled={cancelling}>Kembali</Button><Button type="submit" form="pr-cancel-form" variant="danger" loading={cancelling}>Konfirmasi Batal</Button></>}>
        <form id="pr-cancel-form" onSubmit={handleCancel}><FormField label="Alasan Pembatalan" as="textarea" required rows={3} value={cancelReason} onChange={(e) => { idemRef.current = makeIdemKey(); setCancelReason(e.target.value) }} placeholder="Jelaskan alasan pembatalan PR..." error={cancelError} /></form>
      </Modal>
    </Card>
  )
}
