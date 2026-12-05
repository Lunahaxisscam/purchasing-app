import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField } from '../ui'
import { apiFetch, getAccessToken } from '../../lib/v2/clientAuth'
import { formatRpThousands } from '../../lib/format/currency'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `boq-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 130) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-2, 8px)' })
const emptyItem = () => ({ description: '', unit: 'm2', qty: '1', unit_price: '0' })

function initialForm() {
  return { id: null, boq_ref: `BOQ-${Date.now().toString().slice(-6)}`, project_id: '', title: '', notes: '', items: [emptyItem()] }
}

function boqTotal(row) {
  const direct = row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const items = Array.isArray(row?.boq_items) ? row.boq_items : (Array.isArray(row?.items) ? row.items : [])
  return items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)
}

export default function BoqPanel({ boqTab = 'list', onBoqTabChange }) {
  const [tab, setTab] = useState(boqTab === 'create' ? 'form' : 'list')
  const [rows, setRows] = useState([])
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [projectSearch, setProjectSearch] = useState('')
  const [form, setForm] = useState(initialForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const idemRef = useRef(makeIdemKey())

  const switchTab = (next) => { setTab(next); onBoqTabChange?.(next === 'form' ? 'create' : 'list') }

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [bRes, pRes] = await Promise.all([apiFetch('/api/v2/boqs?limit=200'), apiFetch('/api/v2/projects?limit=200')])
    setLoading(false)
    if (!bRes.ok && bRes.status !== 501) setError(bRes.error?.message || 'Gagal memuat daftar BOQ.')
    setRows(listFrom(bRes))
    setProjects(listFrom(pRes))
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])

  const pickerProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase()
    return projects.filter((p) => {
      const label = `${p.code || ''} ${p.name || ''}`.toLowerCase()
      if (q) return label.includes(q)
      return p.status !== 'DONE' || p.id === form.project_id
    })
  }, [projects, projectSearch, form.project_id])

  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v })) }
  const updateItem = (idx, k, v) => {
    idemRef.current = makeIdemKey()
    setForm((p) => ({ ...p, items: p.items.map((it, i) => (i === idx ? { ...it, [k]: v } : it)) }))
  }

  const startNew = () => { setForm(initialForm()); setProjectSearch(''); setFormError(''); idemRef.current = makeIdemKey(); switchTab('form') }

  async function startEdit(r) {
    setBusyId(r.id); setError(''); setFormError(''); idemRef.current = makeIdemKey()
    const res = await apiFetch(`/api/v2/boqs/${r.id}`)
    setBusyId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat detail BOQ.'); return }
    const d = res.data || r
    const rawItems = (Array.isArray(d.boq_items) ? d.boq_items : (Array.isArray(d.items) ? d.items : []))
      .slice().sort((a, b) => Number(a.position || 0) - Number(b.position || 0))
    setForm({
      id: d.id, boq_ref: d.boq_ref || '', project_id: d.project_id || '', title: d.title || '', notes: d.notes || '',
      items: rawItems.length
        ? rawItems.map((it) => ({ description: it.description || '', unit: it.unit || 'm2', qty: String(it.qty ?? 1), unit_price: String(it.unit_price ?? 0) }))
        : [emptyItem()]
    })
    setProjectSearch(''); switchTab('form')
  }

  async function handleSave(e) {
    e.preventDefault()
    if (!form.title.trim() || (!form.id && (!form.boq_ref.trim() || !form.project_id))) {
      setFormError('Referensi, proyek aktif, dan judul BOQ wajib diisi.'); return
    }
    const items = form.items.filter((it) => it.description.trim() && Number(it.qty) > 0)
    if (!items.length) { setFormError('Minimal 1 item pekerjaan dengan qty > 0 wajib diisi.'); return }
    setSaving(true); setFormError('')
    const payload = {
      ...(form.id ? {} : { boq_ref: form.boq_ref.trim(), project_id: form.project_id }),
      title: form.title.trim(), notes: form.notes.trim() || null,
      items: items.map((it) => ({ description: it.description.trim(), unit: it.unit.trim() || 'unit', qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price || 0)) }))
    }
    const res = await apiFetch(form.id ? `/api/v2/boqs/${form.id}` : '/api/v2/boqs', {
      method: form.id ? 'PATCH' : 'POST', idempotencyKey: idemRef.current, body: payload
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan BOQ.'); return }
    switchTab('list'); await loadData()
  }

  async function handleDownloadPdf(row) {
    setBusyId(row.id); setError('')
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/v2/boqs/${row.id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error('Unduh PDF BOQ belum tersedia.')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = `${row.boq_ref || 'BOQ'}.pdf`; a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(err?.message || 'Gagal mengunduh PDF BOQ.')
    } finally {
      setBusyId(null)
    }
  }

  const columns = useMemo(() => ([
    { key: 'boq_ref', label: 'No. BOQ', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.boq_ref}</div><div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.title}</div></div> },
    { key: 'project_id', label: 'Proyek', render: (r) => { const p = r.project || projectMap.get(r.project_id); return p ? (p.code ? `[${p.code}] ${p.name}` : p.name) : '—' } },
    { key: 'total', label: 'Total Rp (000)', numeric: true, render: (r) => formatRpThousands(boqTotal(r)) },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'DRAFT'} /> }
  ]), [projectMap])

  const draftTotal = form.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div role="tablist" aria-label="Mode BOQ" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'list'} variant={tab === 'list' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('list')}>List BOQ ({rows.length})</Button>
        <Button role="tab" aria-selected={tab === 'form'} variant={tab === 'form' ? 'primary' : 'secondary'} size="sm" onClick={startNew}>Buat / Edit BOQ</Button>
      </div>

      {tab === 'list' ? (
        <Card title="Daftar BOQ" subtitle="Nilai ringkasan ditampilkan dalam Rp (000) sesuai standar estimator." actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={startNew}>Buat BOQ</Button>}>
          <DataTable
            ariaLabel="Tabel BOQ" columns={columns} rows={rows} loading={loading} error={error} onRetry={loadData} searchable
            emptyMessage="Belum ada dokumen BOQ."
            renderActions={(r) => (
              <>
                {String(r.status || '').toUpperCase() === 'DRAFT' && (
                  <Button variant="secondary" size="sm" loading={busyId === r.id} onClick={() => startEdit(r)}>Edit</Button>
                )}
                <Button variant="ghost" size="sm" loading={busyId === r.id} onClick={() => handleDownloadPdf(r)}>Unduh PDF</Button>
              </>
            )}
          />
        </Card>
      ) : (
        <Card title={form.id ? `Edit BOQ: ${form.boq_ref}` : 'Buat BOQ Baru'} subtitle="Header proyek ringkas; proyek DONE disembunyikan default dan tampil nonaktif jika dicari." actions={<Badge status="DRAFT" label={`Estimasi: ${formatRpThousands(draftTotal)} rb`} />}>
          <form onSubmit={handleSave} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
            <div style={gridStyle(160)}>
              <FormField label="No. BOQ" required disabled={Boolean(form.id)} value={form.boq_ref} onChange={(e) => updateForm('boq_ref', e.target.value)} />
              <FormField label="Judul BOQ" required value={form.title} onChange={(e) => updateForm('title', e.target.value)} placeholder="Contoh: Pekerjaan Interior Ruang Utama" />
            </div>
            <div style={gridStyle(180)}>
              <FormField label="Cari Proyek" value={projectSearch} onChange={(e) => setProjectSearch(e.target.value)} placeholder="Ketik kode/nama untuk cek proyek Selesai..." />
              <FormField
                label="Proyek" as="select" required disabled={Boolean(form.id)} value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)}
                options={[
                  { value: '', label: 'Pilih proyek aktif...' },
                  ...pickerProjects.map((p) => ({
                    value: p.id, disabled: p.status === 'DONE' && p.id !== form.project_id,
                    label: `${p.code ? `[${p.code}] ` : ''}${p.name}${p.status === 'DONE' ? ' (Selesai)' : ''}`
                  }))
                ]}
              />
            </div>
            {form.items.map((it, idx) => (
              <div key={idx} style={{ ...gridStyle(110), alignItems: 'end' }}>
                <FormField label="Uraian Pekerjaan" required value={it.description} onChange={(e) => updateItem(idx, 'description', e.target.value)} />
                <FormField label="Satuan" required value={it.unit} onChange={(e) => updateItem(idx, 'unit', e.target.value)} />
                <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} />
                <FormField label="Harga Satuan (Rp)" type="number" min="0" step="any" required value={it.unit_price} onChange={(e) => updateItem(idx, 'unit_price', e.target.value)} />
                {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
              </div>
            ))}
            <div><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyItem()] }))}>Tambah Item</Button></div>
            <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => updateForm('notes', e.target.value)} />
            {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2, 8px)' }}>
              <Button variant="ghost" onClick={() => switchTab('list')} disabled={saving}>Kembali</Button>
              <Button type="submit" variant="primary" loading={saving}>Simpan BOQ</Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  )
}
