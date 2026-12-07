import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, MATERIAL_CATEGORIES, Modal, fetchMaterialsResult, normalizeMaterialCategory } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const EMPTY_FORM = { sku: '', name: '', unit: 'Lembar', category: '', reference_price: '' }

function formatQty(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n.toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0'
}

function movementBadge(type) {
  const t = String(type || '').toUpperCase()
  if (t === 'IN_PURCHASE' || t === 'OPENING_BALANCE') return <Badge status="DONE" label={t} />
  if (t === 'OUT_HANDOVER') return <Badge status="TERBIT" label={t} />
  return <Badge status="REVISI" label={t || 'ADJUSTMENT'} />
}

export default function MaterialsPanel() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [stockTarget, setStockTarget] = useState(null)
  const [movements, setMovements] = useState([])
  const [stockLoading, setStockLoading] = useState(false)
  const [stockError, setStockError] = useState('')
  const idemRef = useRef(makeIdemKey())
  const stockSeqRef = useRef(0)

  const loadMaterials = useCallback(async () => {
    setLoading(true)
    setError('')
    const res = await fetchMaterialsResult()
    setLoading(false)
    if (!res.ok) {
      setError(res.error?.message || 'Gagal memuat katalog material.')
      setRows([])
      return
    }
    setRows(res.items)
  }, [])

  useEffect(() => { loadMaterials() }, [loadMaterials])

  const openCreate = () => {
    setEditing(null); setForm({ ...EMPTY_FORM }); setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  const openEdit = (row) => {
    setEditing(row)
    setForm({
      sku: row.sku || '', name: row.name || '', unit: row.unit || 'Lembar',
      category: row.category ? normalizeMaterialCategory(row.category) : '', reference_price: row.reference_price != null ? String(row.reference_price) : ''
    })
    setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  const openStockHistory = async (row) => {
    const seq = ++stockSeqRef.current
    setStockTarget(row)
    setMovements([])
    setStockError('')
    setStockLoading(true)
    const res = await apiFetch(`/api/v2/materials/${row.id}/stock-movements?limit=100`)
    if (seq !== stockSeqRef.current) return
    setStockLoading(false)
    if (!res.ok) { setStockError(res.error?.message || 'Gagal memuat kartu stok material.'); return }
    setMovements(listFrom(res))
  }

  const closeStockHistory = () => {
    stockSeqRef.current += 1
    setStockLoading(false)
    setStockTarget(null)
  }

  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.name.trim() || !form.unit.trim()) { setFormError('Nama material dan satuan wajib diisi.'); return }
    setSaving(true); setFormError('')
    const payload = editing
      ? {
          name: form.name.trim(),
          sku: form.sku.trim() || null,
          category: form.category.trim() || null,
          reference_price: form.reference_price !== '' ? String(Number(form.reference_price)) : null
        }
      : {
          name: form.name.trim(),
          unit: form.unit.trim(),
          sku: form.sku.trim() || null,
          category: form.category.trim() || null,
          reference_price: form.reference_price !== '' ? String(Number(form.reference_price)) : null
        }
    const res = await apiFetch(editing ? `/api/v2/materials/${editing.id}` : '/api/v2/materials', {
      method: editing ? 'PATCH' : 'POST',
      idempotencyKey: idemRef.current,
      body: payload
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan data material.'); return }
    setModalOpen(false)
    await loadMaterials()
  }

  const filterOptions = useMemo(() => {
    const counts = new Map()
    for (const r of rows) {
      const cat = normalizeMaterialCategory(r.category)
      counts.set(cat, (counts.get(cat) || 0) + 1)
    }
    return [
      { key: 'all', label: 'Semua', count: rows.length },
      ...MATERIAL_CATEGORIES.filter((c) => counts.has(c)).map((c) => ({ key: c, label: c, count: counts.get(c) }))
    ]
  }, [rows])

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      const cat = normalizeMaterialCategory(r.category)
      if (categoryFilter !== 'all' && cat !== categoryFilter) return false
      if (!q) return true
      return [r.sku, r.name, cat, r.category, r.unit].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, categoryFilter, search])

  const columns = useMemo(() => ([
    {
      key: 'name', label: 'Material', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.name}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
            {r.sku || 'Tanpa SKU'} - {normalizeMaterialCategory(r.category)}
          </div>
        </div>
      )
    },
    { key: 'current_stock', label: 'Stok Saat Ini', numeric: true, render: (r) => `${formatQty(r.current_stock)} ${r.unit || ''}`.trim() },
    { key: 'reference_price', label: 'Harga Acuan', numeric: true, render: (r) => (r.reference_price != null ? formatRpFull(r.reference_price) : '—') }
  ]), [])

  const movementCols = useMemo(() => ([
    { key: 'created_at', label: 'Waktu', primary: true, render: (m) => (m.created_at ? new Date(m.created_at).toLocaleString('id-ID') : '—') },
    { key: 'movement_type', label: 'Jenis', render: (m) => movementBadge(m.movement_type) },
    {
      key: 'qty_delta', label: 'Perubahan', numeric: true,
      render: (m) => `${Number(m.qty_delta) > 0 ? '+' : ''}${formatQty(m.qty_delta)} ${stockTarget?.unit || ''}`.trim()
    },
    { key: 'notes', label: 'Catatan', render: (m) => m.notes || '—' }
  ]), [stockTarget])

  return (
    <Card
      title="Katalog Material & Stok"
      subtitle="Daftar material master, stok berjalan (projected), harga acuan, dan riwayat kartu stok."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Tambah Material</Button>}
    >
      <DataTable
        ariaLabel="Tabel material" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadMaterials}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari SKU, nama material, kategori..."
        filters={filterOptions} activeFilter={categoryFilter} onFilterChange={setCategoryFilter}
        onResetFilters={() => { setSearch(''); setCategoryFilter('all') }}
        emptyMessage="Belum ada material terdaftar."
        renderActions={(r) => (
          <>
            <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>Edit</Button>
            <Button variant="ghost" size="sm" onClick={() => openStockHistory(r)}>Kartu Stok</Button>
          </>
        )}
      />

      <Modal
        open={modalOpen} onClose={() => !saving && setModalOpen(false)} size="md"
        title={editing ? `Edit Material: ${editing.name}` : 'Tambah Material Baru'}
        footer={<><Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="material-form" variant="primary" loading={saving}>{editing ? 'Simpan Perubahan' : 'Simpan Material'}</Button></>}
      >
        <form id="material-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Nama Material" required value={form.name} onChange={setField('name')} placeholder="Contoh: Triplek Meranti 9mm" />
          <div style={gridStyle()}>
            <FormField label="SKU / Kode" value={form.sku} onChange={setField('sku')} placeholder="PLY-0001" />
            <FormField label="Satuan" required disabled={Boolean(editing)} value={form.unit} onChange={setField('unit')} placeholder="Lembar / Batang / Kaleng" />
          </div>
          <div style={gridStyle()}>
            <FormField
              label="Kategori" as="select" value={form.category} onChange={setField('category')}
              options={[{ value: '', label: 'Pilih kategori...' }, ...MATERIAL_CATEGORIES.map((c) => ({ value: c, label: c }))]}
            />
            <FormField label="Harga Acuan (Rp)" type="number" min="0" step="any" value={form.reference_price} onChange={setField('reference_price')} placeholder="Opsional" />
          </div>
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(stockTarget)} onClose={closeStockHistory} size="lg"
        title={`Kartu Stok: ${stockTarget?.name || ''}`}
        description={`Stok saat ini: ${formatQty(stockTarget?.current_stock)} ${stockTarget?.unit || ''}`}
        footer={<Button variant="secondary" onClick={closeStockHistory}>Tutup</Button>}
      >
        <DataTable
          ariaLabel="Riwayat kartu stok"
          columns={movementCols}
          rows={movements}
          loading={stockLoading}
          error={stockError}
          onRetry={() => stockTarget && openStockHistory(stockTarget)}
          emptyMessage="Belum ada pergerakan stok untuk material ini."
        />
      </Modal>
    </Card>
  )
}
