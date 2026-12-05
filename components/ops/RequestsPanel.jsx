import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `pr-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 140) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-2, 8px)' })
const emptyLine = () => ({ material_id: '', qty: '1', notes: '' })

function initialForm() {
  return { request_ref: `PR-${Date.now().toString().slice(-6)}`, project_id: '', notes: '', items: [emptyLine()] }
}

export default function RequestsPanel() {
  const [rows, setRows] = useState([])
  const [refs, setRefs] = useState({ projects: [], materials: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState(initialForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailTarget, setDetailTarget] = useState(null)
  const [detailItems, setDetailItems] = useState([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [rRes, pRes, mRes] = await Promise.all([
      apiFetch('/api/v2/purchase-requests?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      apiFetch('/api/v2/materials?limit=200')
    ])
    setLoading(false)
    if (!rRes.ok) { setError(rRes.error?.message || 'Gagal memuat daftar Purchase Request.'); return }
    setRows(listFrom(rRes))
    setRefs({ projects: listFrom(pRes), materials: listFrom(mRes) })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [refs.projects])
  const materialMap = useMemo(() => new Map(refs.materials.map((m) => [m.id, m])), [refs.materials])

  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v })) }
  const updateItem = (idx, k, v) => {
    idemRef.current = makeIdemKey()
    setForm((p) => ({ ...p, items: p.items.map((it, i) => (i === idx ? { ...it, [k]: v } : it)) }))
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
    if (!form.request_ref.trim()) { setFormError('Nomor referensi PR wajib diisi.'); return }
    const cleanItems = form.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (!cleanItems.length) { setFormError('Tambahkan minimal 1 item material dengan qty lebih dari 0.'); return }
    setSaving(true); setFormError('')
    const res = await apiFetch('/api/v2/purchase-requests', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        request_ref: form.request_ref.trim(), project_id: form.project_id || null, notes: form.notes.trim() || null,
        items: cleanItems.map((it) => ({ material_id: it.material_id, qty: String(Number(it.qty)), notes: it.notes.trim() || null }))
      }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan Purchase Request.'); return }
    setCreateOpen(false); await loadData()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (statusFilter !== 'all' && String(r.status || '').toUpperCase() !== statusFilter) return false
      if (!q) return true
      const proj = r.project_name || projectMap.get(r.project_id) || 'Stok Gudang'
      return [r.request_ref, proj, r.notes].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, statusFilter, search, projectMap])

  const columns = useMemo(() => ([
    {
      key: 'request_ref', label: 'No. PR', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.request_ref}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.created_at ? new Date(r.created_at).toLocaleDateString('id-ID') : '—'}</div>
        </div>
      )
    },
    { key: 'project_id', label: 'Alokasi Proyek', render: (r) => (r.project_id ? (r.project_name || projectMap.get(r.project_id) || 'Proyek') : 'Stok Gudang') },
    { key: 'notes', label: 'Catatan', render: (r) => r.notes || '—' },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'OPEN'} /> }
  ]), [projectMap])

  const detailCols = useMemo(() => ([
    { key: 'material_id', label: 'Material', primary: true, render: (it) => it.material_name || materialMap.get(it.material_id)?.name || it.material_id },
    { key: 'qty', label: 'Diminta', numeric: true, render: (it) => `${it.qty} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() },
    { key: 'purchased_qty', label: 'Dibeli', numeric: true, render: (it) => `${it.purchased_qty ?? it.realized_qty ?? 0} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() }
  ]), [materialMap])

  return (
    <Card
      title="Daftar Purchase Request"
      subtitle="Ajukan kebutuhan material proyek atau stok gudang langsung ke alur pembelian (tanpa modul Approval)."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={() => { setForm(initialForm()); setFormError(''); idemRef.current = makeIdemKey(); setCreateOpen(true) }}>Buat PR</Button>}
    >
      <DataTable
        ariaLabel="Tabel purchase request" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. PR, proyek, catatan..."
        filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'OPEN', label: 'Open', count: rows.filter((r) => r.status === 'OPEN').length }, { key: 'PARTIAL', label: 'Partial', count: rows.filter((r) => r.status === 'PARTIAL').length }, { key: 'FULFILLED', label: 'Fulfilled', count: rows.filter((r) => r.status === 'FULFILLED').length }]}
        activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }}
        emptyMessage="Belum ada Purchase Request."
        renderActions={(r) => <Button variant="secondary" size="sm" onClick={() => openDetail(r)}>Rincian</Button>}
      />

      <Modal open={createOpen} onClose={() => !saving && setCreateOpen(false)} size="lg" title="Buat Purchase Request" description="PR berstatus OPEN dapat langsung ditindaklanjuti di menu Pembelian." footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="pr-form" variant="primary" loading={saving}>Simpan PR</Button></>}>
        <form id="pr-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(180)}>
            <FormField label="Nomor PR" required value={form.request_ref} onChange={(e) => updateForm('request_ref', e.target.value)} />
            <FormField label="Proyek / Gudang" as="select" value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)} options={[{ value: '', label: 'Stok Gudang (Tanpa Proyek)' }, ...refs.projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
          </div>
          {form.items.map((it, idx) => (
            <div key={idx} style={{ ...gridStyle(130), alignItems: 'end' }}>
              <FormField label="Material" as="select" required value={it.material_id} onChange={(e) => updateItem(idx, 'material_id', e.target.value)} options={[{ value: '', label: 'Pilih material...' }, ...refs.materials.map((m) => ({ value: m.id, label: `${m.name} (${m.unit})` }))]} />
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
    </Card>
  )
}
