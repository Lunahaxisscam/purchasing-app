import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch, fetchAllPages, todayWib } from '../../lib/v2/clientAuth'
import { cleanProjectName, codeSortValue, formatProjectCode, gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import ProjectFinanceDetailModal from './ProjectFinanceDetailModal'

export default function FinancePanel() {
  const [rows, setRows] = useState([])
  const [workers, setWorkers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [entryModal, setEntryModal] = useState(null)
  const [entryForm, setEntryForm] = useState({
    project_id: '', cutoff_date: todayWib(), material_cost: '0', labor_cost: '0', other_cost: '0',
    cost_category: 'MATERIAL', cost_date: todayWib(), amount: '', description: '', receipt_path: '', notes: '', bypass_cutoff: false
  })
  const [entryError, setEntryError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: '', data: null })
  const [closeTarget, setCloseTarget] = useState(null)
  const [closeNotes, setCloseNotes] = useState('')
  const [closeError, setCloseError] = useState('')
  const [closing, setClosing] = useState(false)
  const idemRef = useRef(makeIdemKey())
  const detailSeqRef = useRef(0)

  const loadFinance = useCallback(async () => {
    setLoading(true); setError('')
    const [res, wRes] = await Promise.all([
      apiFetch('/api/v2/finance/summary?limit=200'),
      fetchAllPages('/api/v2/upah/workers')
    ])
    setLoading(false)
    if (wRes.ok) setWorkers(listFrom(wRes))
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat ringkasan finance proyek.'); return }
    setRows(listFrom(res))
  }, [])

  useEffect(() => { loadFinance() }, [loadFinance])

  const workerMap = useMemo(() => new Map(workers.map((w) => [w.id, w.full_name])), [workers])
  const activeProjects = useMemo(() => rows.filter((r) => r.status !== 'DONE'), [rows])

  const openDetail = useCallback(async (row) => {
    const pid = typeof row === 'string' ? row : row?.project_id
    if (!pid) return
    const seq = ++detailSeqRef.current
    const fallback = typeof row === 'object' ? row : (rows.find((r) => r.project_id === pid) || { project_id: pid })
    setDetailState({ open: true, loading: true, error: '', data: fallback })
    const res = await apiFetch(`/api/v2/finance/projects/${encodeURIComponent(pid)}`)
    if (seq !== detailSeqRef.current) return
    if (!res.ok) { setDetailState({ open: true, loading: false, error: res.error?.message || 'Gagal memuat rincian finance proyek.', data: fallback }); return }
    setDetailState({ open: true, loading: false, error: '', data: res.data || fallback })
  }, [rows])
  const closeDetail = () => { detailSeqRef.current += 1; setDetailState({ open: false, loading: false, error: '', data: null }) }

  const openEntry = (mode, project) => {
    idemRef.current = makeIdemKey()
    setEntryError('')
    setEntryForm({
      project_id: project?.project_id || activeProjects[0]?.project_id || '',
      cutoff_date: todayWib(), material_cost: '0', labor_cost: '0', other_cost: '0',
      cost_category: 'MATERIAL', cost_date: todayWib(), amount: '', description: '', receipt_path: '', notes: '', bypass_cutoff: false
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
      receipt_path: entryForm.receipt_path.trim() || null,
      bypass_cutoff: Boolean(entryForm.bypass_cutoff)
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
      key: 'code', label: 'No.', width: '84px', noWrap: true, truncate: true, maxWidth: '84px', sortable: true,
      title: (r) => r.code || '', sortValue: (r) => codeSortValue(r.code), render: (r) => formatProjectCode(r.code)
    },
    {
      key: 'name', label: 'Proyek', primary: true, truncate: true, maxWidth: '210px', sortable: true,
      sortValue: (r) => cleanProjectName(r.code, r.name),
      render: (r) => <span style={{ fontWeight: 600 }}>{cleanProjectName(r.code, r.name)}</span>
    },
    { key: 'contract_value', label: 'Sales (Kontrak)', numeric: true, sortable: true, sortValue: (r) => Number(r.contract_value || 0), render: (r) => formatRpFull(r.contract_value) },
    { key: 'material_cost', label: 'Biaya Material', numeric: true, sortable: true, sortValue: (r) => Number(r.material_cost || 0), render: (r) => formatRpFull(r.material_cost) },
    { key: 'labor_cost', label: 'Upah Tukang', numeric: true, sortable: true, sortValue: (r) => Number(r.labor_cost || 0), render: (r) => formatRpFull(r.labor_cost) },
    { key: 'other_cost', label: 'Biaya Lain', numeric: true, sortable: true, sortValue: (r) => Number(r.other_cost || 0), render: (r) => formatRpFull(r.other_cost) },
    {
      key: 'gross_profit', label: 'Gross Margin', numeric: true, sortable: true,
      sortValue: (r) => Number(r.gross_profit ?? (Number(r.contract_value || 0) - Number(r.total_cost || 0))),
      render: (r) => {
        const margin = Number(r.gross_profit ?? (Number(r.contract_value || 0) - Number(r.total_cost || 0)))
        return <span style={{ fontWeight: 700, color: margin < 0 ? 'var(--danger-ink)' : 'var(--text-main)' }}>{formatRpFull(margin)}</span>
      }
    },
    { key: 'status', label: 'Status', sortable: true, sortValue: (r) => r.status || 'ACTIVE', render: (r) => <Badge status={r.status || 'ACTIVE'} /> }
  ]), [])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <Card
        title="Project Finance (Per Proyek)"
        actions={<><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => openEntry('opening')}>Saldo Awal</Button><Button variant="primary" size="sm" leftIcon="plus" onClick={() => openEntry('extra')}>Biaya Tambahan</Button></>}
      >
        <DataTable
          ariaLabel="Tabel finance per proyek" columns={columns} rows={visibleRows} rowKey="project_id"
          defaultSort={{ key: 'code', dir: 'desc' }}
          loading={loading} error={error} onRetry={loadFinance} onRowClick={openDetail}
          searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari kode atau nama proyek..."
          filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'ACTIVE', label: 'Aktif', count: activeProjects.length }, { key: 'DONE', label: 'Selesai', count: rows.length - activeProjects.length }]}
          activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }}
          emptyMessage="Belum ada data finance proyek."
          renderActions={(r) => (r.status !== 'DONE' ? <><Button variant="ghost" size="xs" onClick={() => openEntry('extra', r)}>+ Biaya</Button><Button variant="secondary" size="xs" onClick={() => openEntry('opening', r)}>Saldo Awal</Button><Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setCloseNotes(''); setCloseError(''); setCloseTarget(r) }}>Closing</Button></> : null)}
        />
      </Card>

      <Modal
        open={Boolean(entryModal)} onClose={() => !saving && setEntryModal(null)} size="md"
        title={entryModal === 'opening' ? 'Catat Opening Balance Proyek' : 'Catat Biaya Tambahan Proyek'}
        footer={<><Button variant="ghost" onClick={() => setEntryModal(null)} disabled={saving}>Batal</Button><Button type="submit" form="finance-entry-form" variant="primary" loading={saving}>Simpan</Button></>}
      >
        <form id="finance-entry-form" onSubmit={handleEntrySubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Proyek Aktif" as="select" required value={entryForm.project_id} onChange={updateField('project_id')} options={[{ value: '', label: 'Pilih proyek aktif...' }, ...activeProjects.map((p) => ({ value: p.project_id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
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
              <FormField label="Kategori Biaya" as="select" required value={entryForm.cost_category || 'MATERIAL'} onChange={updateField('cost_category')} options={[{ value: 'MATERIAL', label: 'Biaya Material' }, { value: 'OTHER', label: 'Biaya Lainnya' }]} />
              <div style={gridStyle(160)}>
                <FormField label="Tanggal Biaya" type="date" required value={entryForm.cost_date} onChange={updateField('cost_date')} />
                <FormField label="Nominal (Rp)" type="number" min="1" required value={entryForm.amount} onChange={updateField('amount')} />
              </div>
              <FormField label="Deskripsi Biaya" required value={entryForm.description} onChange={updateField('description')} placeholder="Contoh: Sewa scaffolding / lembur pasang" />
              <FormField label="Bukti / Referensi (Opsional)" value={entryForm.receipt_path} onChange={updateField('receipt_path')} />
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-body)', cursor: 'pointer' }}>
                <input type="checkbox" checked={Boolean(entryForm.bypass_cutoff)} onChange={(e) => { idemRef.current = makeIdemKey(); setEntryForm((p) => ({ ...p, bypass_cutoff: e.target.checked })) }} />
                <span>Hitung walau &lt;= tanggal saldo awal (koreksi biaya pra-cutoff yang belum masuk Saldo Awal)</span>
              </label>
            </>
          )}
          {entryError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{entryError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(closeTarget)} onClose={() => !closing && setCloseTarget(null)} size="sm"
        title={`Closing Proyek ${closeTarget ? cleanProjectName(closeTarget.code, closeTarget.name) : ''}`}
        description="Status proyek akan berubah menjadi DONE dan snapshot biaya akhir dikunci."
        footer={<><Button variant="ghost" onClick={() => setCloseTarget(null)} disabled={closing}>Batal</Button><Button type="submit" form="close-project-form" variant="danger" loading={closing}>Konfirmasi Closing (DONE)</Button></>}
      >
        <form id="close-project-form" onSubmit={handleCloseProject} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          {closeTarget && (() => {
            const totalCost = Number(closeTarget.total_cost ?? (Number(closeTarget.material_cost || 0) + Number(closeTarget.labor_cost || 0) + Number(closeTarget.other_cost || 0)))
            const margin = Number(closeTarget.gross_profit ?? (Number(closeTarget.contract_value || 0) - totalCost))
            return (
              <div style={{ background: 'var(--sand-soft)', border: '1px solid var(--danger-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-3, 12px)', display: 'grid', gap: '6px', fontSize: 'var(--text-sm, 0.8125rem)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Sales (Kontrak)</span><strong>{formatRpFull(closeTarget.contract_value || 0)}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Total Biaya</span><strong>{formatRpFull(totalCost)}</strong></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', paddingTop: '6px', borderTop: '1px solid var(--sand-border)' }}>
                  <span>Gross Margin</span><strong style={{ color: margin < 0 ? 'var(--danger-ink)' : 'var(--text-main)' }}>{formatRpFull(margin)}</strong>
                </div>
                <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--danger-ink)', fontWeight: 500 }}>
                  Aksi ini permanen dari menu Finance: snapshot biaya &amp; status DONE dikunci.
                </div>
              </div>
            )
          })()}
          <FormField label="Catatan Closing (Opsional)" as="textarea" rows={2} value={closeNotes} onChange={(e) => { idemRef.current = makeIdemKey(); setCloseNotes(e.target.value) }} />
          {closeError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{closeError}</div>}
        </form>
      </Modal>

      <ProjectFinanceDetailModal
        open={detailState.open} loading={detailState.loading} error={detailState.error}
        detail={detailState.data} workerMap={workerMap} onClose={closeDetail}
        onRetry={openDetail} onContractUpdated={async (pid) => { await loadFinance(); await openDetail(pid) }}
      />
    </div>
  )
}
