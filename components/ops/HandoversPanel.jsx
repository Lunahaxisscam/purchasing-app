import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `hnd-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 130) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-2, 8px)' })
const emptyLine = () => ({ source: 'warehouse', material_id: '', qty: '1', warehouse_unit_cost: '0', project_purchase_item_id: '' })

function initialForm() {
  return { handover_ref: `HO-${Date.now().toString().slice(-6)}`, project_id: '', recipient_name: '', notes: '', items: [emptyLine()] }
}

export default function HandoversPanel() {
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
  const [confirmTarget, setConfirmTarget] = useState(null)
  const [proofPath, setProofPath] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    const [hRes, pRes, mRes] = await Promise.all([
      apiFetch('/api/v2/handovers?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      apiFetch('/api/v2/materials?limit=200')
    ])
    setLoading(false)
    if (!hRes.ok) { setError(hRes.error?.message || 'Gagal memuat daftar serah terima.'); return }
    setRows(listFrom(hRes))
    setRefs({ projects: listFrom(pRes), materials: listFrom(mRes) })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [refs.projects])
  const materialPriceMap = useMemo(() => new Map(refs.materials.map((m) => [m.id, m.reference_price ?? 0])), [refs.materials])

  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v })) }
  const updateItem = (idx, k, v) => {
    idemRef.current = makeIdemKey()
    setForm((p) => ({
      ...p,
      items: p.items.map((it, i) => {
        if (i !== idx) return it
        const next = { ...it, [k]: v }
        if (k === 'material_id' && it.source === 'warehouse') {
          next.warehouse_unit_cost = String(materialPriceMap.get(v) ?? 0)
        }
        return next
      })
    }))
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (!form.handover_ref.trim() || !form.project_id || !form.recipient_name.trim()) {
      setFormError('No. serah terima, proyek, dan nama penerima wajib diisi.'); return
    }
    const cleanItems = form.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (cleanItems.length === 0) { setFormError('Tambahkan minimal 1 item barang dengan qty lebih dari 0.'); return }
    if (cleanItems.some((it) => it.source === 'purchase' && !it.project_purchase_item_id.trim())) {
      setFormError('Isi ID item pembelian proyek untuk item bersumber pembelian.'); return
    }
    setSaving(true); setFormError('')
    const res = await apiFetch('/api/v2/handovers', {
      method: 'POST',
      idempotencyKey: idemRef.current,
      body: {
        handover_ref: form.handover_ref.trim(),
        project_id: form.project_id,
        recipient_name: form.recipient_name.trim(),
        notes: form.notes.trim() || null,
        items: cleanItems.map((it) => (it.source === 'purchase'
          ? { material_id: it.material_id, qty: String(Number(it.qty)), project_purchase_item_id: it.project_purchase_item_id.trim() }
          : { material_id: it.material_id, qty: String(Number(it.qty)), warehouse_unit_cost: String(Number(it.warehouse_unit_cost || 0)) }))
      }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal mencatat serah terima.'); return }
    setCreateOpen(false)
    await loadData()
  }

  async function handleConfirm(e) {
    e.preventDefault()
    if (!proofPath.trim()) { setConfirmError('Bukti fisik serah terima (URL / path foto) wajib diisi.'); return }
    setConfirming(true); setConfirmError('')
    const res = await apiFetch(`/api/v2/handovers/${confirmTarget.id}/confirm`, {
      method: 'POST',
      idempotencyKey: idemRef.current,
      body: { proof_path: proofPath.trim() }
    })
    setConfirming(false)
    if (!res.ok) { setConfirmError(res.error?.message || 'Gagal mengonfirmasi serah terima fisik.'); return }
    setConfirmTarget(null)
    await loadData()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      const confirmed = Boolean(r.confirmed_at)
      if (statusFilter === 'pending' && confirmed) return false
      if (statusFilter === 'confirmed' && !confirmed) return false
      if (!q) return true
      const proj = r.project_name || projectMap.get(r.project_id) || ''
      return [r.handover_ref, r.recipient_name, proj, r.notes].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, statusFilter, search, projectMap])

  const columns = useMemo(() => ([
    {
      key: 'handover_ref', label: 'No. Serah Terima', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.handover_ref}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
            Penerima: {r.recipient_name || '—'}
          </div>
        </div>
      )
    },
    { key: 'project_id', label: 'Proyek', render: (r) => r.project_name || projectMap.get(r.project_id) || 'Proyek' },
    {
      key: 'confirmed_at', label: 'Waktu Konfirmasi',
      render: (r) => (r.confirmed_at ? new Date(r.confirmed_at).toLocaleString('id-ID') : 'Belum dikonfirmasi')
    },
    {
      key: 'status', label: 'Status',
      render: (r) => (r.confirmed_at
        ? <Badge status="DISERAHKAN" label="Sudah Diserahkan" />
        : <Badge status="MENUNGGU" label="Menunggu Konfirmasi" />)
    }
  ]), [projectMap])

  return (
    <Card
      title="Daftar Serah Terima"
      subtitle="Buat draf penyerahan material ke proyek lalu selesaikan dengan Konfirmasi Fisik + bukti."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={() => { setForm(initialForm()); setFormError(''); idemRef.current = makeIdemKey(); setCreateOpen(true) }}>Buat Serah Terima</Button>}
    >
      <DataTable
        ariaLabel="Tabel serah terima" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. serah terima, penerima, proyek..."
        filters={[
          { key: 'all', label: 'Semua', count: rows.length },
          { key: 'pending', label: 'Menunggu', count: rows.filter((r) => !r.confirmed_at).length },
          { key: 'confirmed', label: 'Sudah Diserahkan', count: rows.filter((r) => Boolean(r.confirmed_at)).length }
        ]}
        activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }}
        emptyMessage="Belum ada catatan serah terima."
        renderActions={(r) => (!r.confirmed_at ? (
          <Button variant="primary" size="sm" onClick={() => { idemRef.current = makeIdemKey(); setConfirmTarget(r); setProofPath(r.proof_path || ''); setConfirmError('') }}>
            Konfirmasi Fisik
          </Button>
        ) : null)}
      />

      <Modal
        open={createOpen} onClose={() => !saving && setCreateOpen(false)} size="lg"
        title="Buat Serah Terima Baru"
        footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="handover-form" variant="primary" loading={saving}>Simpan Draf</Button></>}
      >
        <form id="handover-form" onSubmit={handleCreate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(160)}>
            <FormField label="No. Serah Terima" required value={form.handover_ref} onChange={(e) => updateForm('handover_ref', e.target.value)} />
            <FormField
              label="Proyek Tujuan" as="select" required value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)}
              options={[{ value: '', label: 'Pilih proyek aktif...' }, ...refs.projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]}
            />
            <FormField label="Diterima Oleh" required value={form.recipient_name} onChange={(e) => updateForm('recipient_name', e.target.value)} placeholder="Nama mandor / tukang" />
          </div>
          {form.items.map((it, idx) => (
            <div key={idx} style={{ ...gridStyle(120), alignItems: 'end' }}>
              <FormField label="Sumber" as="select" value={it.source} onChange={(e) => updateItem(idx, 'source', e.target.value)} options={[{ value: 'warehouse', label: 'Stok Gudang' }, { value: 'purchase', label: 'Pembelian Proyek' }]} />
              <FormField label="Material" as="select" required value={it.material_id} onChange={(e) => updateItem(idx, 'material_id', e.target.value)} options={[{ value: '', label: 'Pilih material...' }, ...refs.materials.map((m) => ({ value: m.id, label: `${m.name} (${m.unit})` }))]} />
              <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} />
              {it.source === 'purchase'
                ? <FormField label="ID Item Pembelian" required value={it.project_purchase_item_id} onChange={(e) => updateItem(idx, 'project_purchase_item_id', e.target.value)} placeholder="UUID purchase_item" />
                : <FormField label="Harga Satuan Gudang" type="number" min="0" step="any" required value={it.warehouse_unit_cost} onChange={(e) => updateItem(idx, 'warehouse_unit_cost', e.target.value)} />}
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          ))}
          <div><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyLine()] }))}>Tambah Barang</Button></div>
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => updateForm('notes', e.target.value)} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(confirmTarget)} onClose={() => !confirming && setConfirmTarget(null)} size="sm"
        title={`Konfirmasi Fisik ${confirmTarget?.handover_ref || ''}`}
        description={`Penerima: ${confirmTarget?.recipient_name || '—'}. Konfirmasi akan memotong stok gudang (bila bersumber gudang).`}
        footer={<><Button variant="ghost" onClick={() => setConfirmTarget(null)} disabled={confirming}>Batal</Button><Button type="submit" form="confirm-handover-form" variant="primary" loading={confirming}>Konfirmasi Diterima</Button></>}
      >
        <form id="confirm-handover-form" onSubmit={handleConfirm}>
          <FormField label="Bukti Foto / Referensi Serah Terima" required value={proofPath} onChange={(e) => { idemRef.current = makeIdemKey(); setProofPath(e.target.value) }} placeholder="URL atau path bukti serah terima" error={confirmError} />
        </form>
      </Modal>
    </Card>
  )
}
