import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { formatRpFull } from '../../lib/format/currency'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `fin-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 180) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-3, 12px)' })

export default function FinancePanel() {
  const [rows, setRows] = useState([])
  const [company, setCompany] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [entryModal, setEntryModal] = useState(null)
  const [entryForm, setEntryForm] = useState({
    project_id: '', cutoff_date: todayWib(), material_cost: '0', labor_cost: '0', other_cost: '0',
    cost_category: 'MATERIAL', cost_date: todayWib(), amount: '', description: '', receipt_path: '', notes: ''
  })
  const [entryError, setEntryError] = useState('')
  const [saving, setSaving] = useState(false)
  const [closeTarget, setCloseTarget] = useState(null)
  const [closeNotes, setCloseNotes] = useState('')
  const [closeError, setCloseError] = useState('')
  const [closing, setClosing] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadFinance = useCallback(async () => {
    setLoading(true)
    setError('')
    const res = await apiFetch('/api/v2/finance/summary?limit=200')
    setLoading(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat ringkasan finance.'); return }
    setRows(listFrom(res))
    setCompany(res.data?.company || null)
  }, [])

  useEffect(() => { loadFinance() }, [loadFinance])

  const activeProjects = useMemo(() => rows.filter((r) => r.status !== 'DONE'), [rows])

  const openEntry = (mode, project) => {
    idemRef.current = makeIdemKey()
    setEntryError('')
    setEntryForm({
      project_id: project?.project_id || activeProjects[0]?.project_id || '',
      cutoff_date: todayWib(), material_cost: '0', labor_cost: '0', other_cost: '0',
      cost_category: 'MATERIAL', cost_date: todayWib(), amount: '', description: '', receipt_path: '', notes: ''
    })
    setEntryModal(mode)
  }

  const updateField = (k) => (e) => { idemRef.current = makeIdemKey(); setEntryForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleEntrySubmit(e) {
    e.preventDefault()
    const pid = entryForm.project_id
    if (!pid) { setEntryError('Pilih proyek aktif terlebih dahulu.'); return }
    let url = `/api/v2/finance/projects/${pid}/extra-costs`
    let body = {
      cost_category: entryForm.cost_category || 'MATERIAL',
      cost_date: entryForm.cost_date,
      amount: String(Number(entryForm.amount || 0)),
      description: entryForm.description.trim(),
      receipt_path: entryForm.receipt_path.trim() || null
    }
    if (entryModal === 'opening') {
      url = `/api/v2/finance/projects/${pid}/opening-balance`
      body = {
        cutoff_date: entryForm.cutoff_date,
        material_cost: String(Number(entryForm.material_cost || 0)),
        labor_cost: String(Number(entryForm.labor_cost || 0)),
        other_cost: String(Number(entryForm.other_cost || 0)),
        notes: entryForm.notes.trim() || null
      }
    } else if (!body.description || Number(body.amount) <= 0) {
      setEntryError('Deskripsi dan nominal biaya tambahan (> 0) wajib diisi.'); return
    }
    setSaving(true); setEntryError('')
    const res = await apiFetch(url, { method: 'POST', idempotencyKey: idemRef.current, body })
    setSaving(false)
    if (!res.ok) { setEntryError(res.error?.message || 'Gagal menyimpan catatan keuangan.'); return }
    setEntryModal(null)
    await loadFinance()
  }

  async function handleCloseProject(e) {
    e.preventDefault()
    if (!closeTarget) return
    setClosing(true); setCloseError('')
    const res = await apiFetch(`/api/v2/finance/projects/${closeTarget.project_id}/close`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { notes: closeNotes.trim() || null }
    })
    setClosing(false)
    if (!res.ok) { setCloseError(res.error?.message || 'Gagal melakukan closing proyek.'); return }
    setCloseTarget(null)
    await loadFinance()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false
      if (!q) return true
      return [r.code, r.name].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, statusFilter, search])

  const columns = useMemo(() => ([
    {
      key: 'name', label: 'Proyek', primary: true,
      render: (r) => <div style={{ fontWeight: 600 }}>{r.code ? `[${r.code}] ${r.name}` : r.name}</div>
    },
    { key: 'contract_value', label: 'Nilai Kontrak', numeric: true, render: (r) => formatRpFull(r.contract_value) },
    { key: 'total_cost', label: 'Total Biaya', numeric: true, render: (r) => formatRpFull(r.total_cost) },
    {
      key: 'margin', label: 'Sisa / Margin', numeric: true,
      render: (r) => formatRpFull(Number(r.contract_value || 0) - Number(r.total_cost || 0))
    },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'ACTIVE'} /> }
  ]), [])

  const totalContract = Number(company?.contract_value ?? rows.reduce((s, r) => s + Number(r.contract_value || 0), 0))
  const totalCost = Number(company?.total_cost ?? rows.reduce((s, r) => s + Number(r.total_cost || 0), 0))
  const kpis = [
    { label: 'Total Nilai Kontrak', value: formatRpFull(totalContract), note: `${company?.project_count ?? rows.length} proyek` },
    { label: 'Total Biaya Proyek', value: formatRpFull(totalCost), note: 'Opening + transaksi berjalan' },
    { label: 'Estimasi Margin Kotor', value: formatRpFull(totalContract - totalCost), note: 'Kontrak dikurangi total biaya' }
  ]

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div style={gridStyle(200)}>
        {kpis.map((k) => (
          <Card key={k.label} title={k.label} subtitle={k.note} titleAs="h3">
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.375rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              {loading ? '...' : k.value}
            </div>
          </Card>
        ))}
      </div>

      <Card
        title="Ringkasan Finance Per Proyek"
        subtitle="Sales (Nilai Kontrak) — Upah Tukang (dari Upah & Kasbon) — Biaya Material & Lainnya (input Bakpau / manual Finance)."
        actions={(
          <>
            <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => openEntry('opening')}>Opening Balance</Button>
            <Button variant="primary" size="sm" leftIcon="plus" onClick={() => openEntry('extra')}>Biaya Tambahan</Button>
          </>
        )}
      >
        <DataTable
          ariaLabel="Tabel finance proyek" columns={columns} rows={visibleRows} rowKey="project_id"
          loading={loading} error={error} onRetry={loadFinance}
          searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari kode atau nama proyek..."
          filters={[
            { key: 'all', label: 'Semua', count: rows.length },
            { key: 'ACTIVE', label: 'Aktif', count: activeProjects.length },
            { key: 'DONE', label: 'Selesai', count: rows.length - activeProjects.length }
          ]}
          activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }}
          emptyMessage="Belum ada data finance proyek."
          renderActions={(r) => (r.status !== 'DONE' ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => openEntry('extra', r)}>+ Biaya</Button>
              <Button variant="danger" size="sm" onClick={() => { idemRef.current = makeIdemKey(); setCloseNotes(''); setCloseError(''); setCloseTarget(r) }}>
                Closing
              </Button>
            </>
          ) : null)}
        />
      </Card>

      <Modal
        open={Boolean(entryModal)} onClose={() => !saving && setEntryModal(null)} size="md"
        title={entryModal === 'opening' ? 'Catat Opening Balance Proyek' : 'Catat Biaya Tambahan Proyek'}
        footer={<><Button variant="ghost" onClick={() => setEntryModal(null)} disabled={saving}>Batal</Button><Button type="submit" form="finance-entry-form" variant="primary" loading={saving}>Simpan</Button></>}
      >
        <form id="finance-entry-form" onSubmit={handleEntrySubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField
            label="Proyek Aktif" as="select" required value={entryForm.project_id} onChange={updateField('project_id')}
            options={[{ value: '', label: 'Pilih proyek aktif...' }, ...activeProjects.map((p) => ({ value: p.project_id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]}
          />
          {entryModal === 'opening' ? (
            <>
              <FormField label="Tanggal Cutoff" type="date" required value={entryForm.cutoff_date} onChange={updateField('cutoff_date')} />
              <div style={gridStyle(140)}>
                <FormField label="Biaya Material (Rp)" type="number" min="0" required value={entryForm.material_cost} onChange={updateField('material_cost')} />
                <FormField label="Biaya Upah (Rp)" type="number" min="0" required value={entryForm.labor_cost} onChange={updateField('labor_cost')} />
                <FormField label="Biaya Lainnya (Rp)" type="number" min="0" required value={entryForm.other_cost} onChange={updateField('other_cost')} />
              </div>
              <FormField label="Catatan" as="textarea" rows={2} value={entryForm.notes} onChange={updateField('notes')} />
            </>
          ) : (
            <>
              <FormField
                label="Kategori Biaya"
                as="select"
                required
                value={entryForm.cost_category || 'MATERIAL'}
                onChange={updateField('cost_category')}
                options={[
                  { value: 'MATERIAL', label: 'Biaya Material' },
                  { value: 'OTHER', label: 'Biaya Lainnya' }
                ]}
              />
              <div style={gridStyle(160)}>
                <FormField label="Tanggal Biaya" type="date" required value={entryForm.cost_date} onChange={updateField('cost_date')} />
                <FormField label="Nominal (Rp)" type="number" min="1" required value={entryForm.amount} onChange={updateField('amount')} />
              </div>
              <FormField label="Deskripsi Biaya" required value={entryForm.description} onChange={updateField('description')} placeholder="Contoh: Sewa scaffolding / lembur pasang" />
              <FormField label="Bukti / Referensi (Opsional)" value={entryForm.receipt_path} onChange={updateField('receipt_path')} />
            </>
          )}
          {entryError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{entryError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(closeTarget)} onClose={() => !closing && setCloseTarget(null)} size="sm"
        title={`Closing Proyek ${closeTarget?.name || ''}`}
        description="Status proyek akan berubah menjadi DONE dan snapshot biaya akhir dikunci."
        footer={<><Button variant="ghost" onClick={() => setCloseTarget(null)} disabled={closing}>Batal</Button><Button type="submit" form="close-project-form" variant="danger" loading={closing}>Konfirmasi Closing (DONE)</Button></>}
      >
        <form id="close-project-form" onSubmit={handleCloseProject} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={{ fontSize: '0.875rem', color: 'var(--text-body)' }}>
            Total biaya tercatat saat ini: <strong>{formatRpFull(closeTarget?.total_cost)}</strong>
          </div>
          <FormField label="Catatan Closing (Opsional)" as="textarea" rows={2} value={closeNotes} onChange={(e) => { idemRef.current = makeIdemKey(); setCloseNotes(e.target.value) }} />
          {closeError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{closeError}</div>}
        </form>
      </Modal>
    </div>
  )
}
