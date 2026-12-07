import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { cleanProjectName, gridStyle, listFrom } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import { getPeriodRange } from './upah/upahHelpers'
import { PettyCashExpenseModal, PettyCashTopupModal, PettyCashVoidModal } from './PettyCashModals'

const kpiVal = { fontFamily: 'var(--font-heading)', fontSize: '1.375rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }
const subMeta = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }
const ctrlStyle = { minHeight: '32px', padding: '4px 8px', borderRadius: 'var(--r-sm, 8px)', border: '1px solid var(--border-control)', background: 'var(--card-bg)', color: 'var(--charcoal-ink)', fontSize: 'var(--text-xs, 0.75rem)' }
const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 3 }) : '1')
const isHttpUrl = (v) => /^https?:\/\//i.test(String(v || '').trim())

export default function PettyCashTab({ onLedgerChanged }) {
  const [summary, setSummary] = useState({ balance: 0, total_topup: 0, total_expense: 0 })
  const [rows, setRows] = useState([])
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [prjError, setPrjError] = useState('')
  const [period, setPeriod] = useState('month')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [allocFilter, setAllocFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [topupOpen, setTopupOpen] = useState(false)
  const [expenseOpen, setExpenseOpen] = useState(false)
  const [voidTarget, setVoidTarget] = useState(null)
  const loadSeqRef = useRef(0)

  const invalidDates = period === 'custom' && Boolean(startDate && endDate && startDate > endDate)

  const loadData = useCallback(async () => {
    if (invalidDates) return
    const seq = ++loadSeqRef.current
    setLoading(true); setError(''); setPrjError('')
    const range = period === 'custom' ? { start: startDate, end: endDate } : getPeriodRange(period)
    const params = new URLSearchParams({ limit: '200', include_voided: 'true' })
    if (range?.start) params.set('from', range.start)
    if (range?.end) params.set('to', range.end)
    const [pcRes, prjRes] = await Promise.all([
      apiFetch(`/api/v2/petty-cash?${params.toString()}`),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200')
    ])
    if (seq !== loadSeqRef.current) return
    setLoading(false)
    if (prjRes.ok) setProjects(listFrom(prjRes))
    else setPrjError(prjRes.error?.message || 'Daftar proyek aktif gagal dimuat.')
    if (!pcRes.ok) { setError(pcRes.error?.message || 'Gagal memuat data Petty Cash.'); return }
    const d = pcRes.data?.summary || pcRes.data || {}
    setSummary({
      balance: Number(d.balance ?? 0),
      total_topup: Number(d.total_topup ?? 0),
      total_expense: Number(d.total_expense ?? 0)
    })
    setRows(Array.isArray(pcRes.data?.items) ? pcRes.data.items : listFrom(pcRes))
  }, [period, startDate, endDate, invalidDates])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])

  const subtextFor = useCallback((r) => {
    if (r.entry_type === 'TOPUP') return 'Top-Up Kas Kecil'
    if (r.allocation_type === 'PROJECT') {
      const p = r.project || projectMap.get(r.project_id)
      const label = p ? (p.code ? `[${p.code}] ${cleanProjectName(p.code, p.name)}` : p.name) : 'Proyek'
      return `${label} (${r.cost_category || 'EXTRA'})`
    }
    return r.cost_category || 'OPERASIONAL'
  }, [projectMap])

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (allocFilter === 'TOPUP' && r.entry_type !== 'TOPUP') return false
      if (allocFilter === 'PROJECT' && !(r.entry_type === 'EXPENSE' && r.allocation_type === 'PROJECT')) return false
      if (allocFilter === 'OPERATING' && !(r.entry_type === 'EXPENSE' && r.allocation_type === 'OPERATING')) return false
      if (!q) return true
      return [r.description, subtextFor(r), r.receipt_path, r.notes, r.void_reason].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, allocFilter, search, subtextFor])

  const handleMutationSaved = async () => {
    onLedgerChanged?.()
    await loadData()
  }

  const columns = useMemo(() => ([
    { key: 'entry_date', label: 'Tanggal', noWrap: true, render: (r) => r.entry_date || '—' },
    {
      key: 'description', label: 'Deskripsi', primary: true,
      render: (r) => (
        <div style={{ display: 'grid', gap: '2px', maxWidth: 'min(100%, 340px)' }}>
          <div style={{ fontWeight: 600 }}>{r.description || '—'}</div>
          <div style={{ ...subMeta, display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <span>{subtextFor(r)}</span>
            {r.receipt_path && (isHttpUrl(r.receipt_path)
              ? <a href={r.receipt_path} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>Bukti</a>
              : <span>Bukti: {r.receipt_path}</span>)}
          </div>
          {r.void_reason && <div style={{ ...subMeta, color: 'var(--danger-ink)' }}>Void: {r.void_reason}</div>}
        </div>
      )
    },
    {
      key: 'qty_price', label: 'Qty \u00d7 Harga', numeric: true, noWrap: true,
      render: (r) => (r.entry_type === 'TOPUP' ? '—' : `${fmtQty(r.qty)} \u00d7 ${formatRpFull(r.unit_price || 0)}`)
    },
    {
      key: 'amount', label: 'Nominal', numeric: true, noWrap: true,
      render: (r) => {
        const isTopup = r.entry_type === 'TOPUP'
        const txt = `${isTopup ? '+' : '-'}${formatRpFull(r.amount || 0)}`
        return (
          <strong style={r.voided_at ? { textDecoration: 'line-through', color: 'var(--text-muted)' } : { color: isTopup ? 'var(--ok-ink)' : 'var(--danger-ink)' }}>
            {txt}
          </strong>
        )
      }
    },
    { key: 'status', label: 'Status', noWrap: true, render: (r) => (r.voided_at ? <Badge status="VOID" label="Void" /> : <Badge status="ACTIVE" label={r.entry_type === 'TOPUP' ? 'Top-Up' : 'Tercatat'} />) }
  ]), [subtextFor])

  const counts = useMemo(() => ({
    all: rows.length,
    topup: rows.filter((r) => r.entry_type === 'TOPUP').length,
    project: rows.filter((r) => r.entry_type === 'EXPENSE' && r.allocation_type === 'PROJECT').length,
    operating: rows.filter((r) => r.entry_type === 'EXPENSE' && r.allocation_type === 'OPERATING').length
  }), [rows])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div style={gridStyle(210)}>
        <Card title="Saldo Kas Kecil" titleAs="h3" tone={summary.balance >= 0 ? 'sand' : 'default'}>
          <div style={{ ...kpiVal, color: summary.balance < 0 ? 'var(--danger-ink)' : 'var(--ok-ink)' }}>
            {loading ? '...' : formatRpFull(summary.balance)}
          </div>
        </Card>
        <Card title="Total Top-Up" titleAs="h3">
          <div style={{ ...kpiVal, color: 'var(--text-main)' }}>{loading ? '...' : formatRpFull(summary.total_topup)}</div>
        </Card>
        <Card title="Total Pengeluaran" titleAs="h3">
          <div style={{ ...kpiVal, color: 'var(--text-main)' }}>{loading ? '...' : formatRpFull(summary.total_expense)}</div>
        </Card>
      </div>

      <Card
        title="Mutasi Petty Cash"
        actions={<><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setTopupOpen(true)}>Top Up</Button><Button variant="primary" size="sm" leftIcon="plus" onClick={() => setExpenseOpen(true)}>Catat Pengeluaran</Button></>}
      >
        {prjError && (
          <div role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: 'var(--space-2, 8px)', padding: '8px 12px', borderRadius: 'var(--r-sm, 8px)', background: 'var(--warn-tint)', color: 'var(--warn-ink)', border: '1px solid var(--warn-border)', fontSize: 'var(--text-xs, 0.75rem)' }}>
            <span>Referensi proyek gagal dimuat: {prjError}</span>
            <Button variant="secondary" size="xs" onClick={loadData}>Muat Ulang</Button>
          </div>
        )}
        <DataTable
          ariaLabel="Tabel mutasi petty cash" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
          searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari deskripsi, proyek, bukti..."
          filters={[
            { key: 'all', label: 'Semua', count: counts.all },
            { key: 'TOPUP', label: 'Top-Up', count: counts.topup },
            { key: 'PROJECT', label: 'Proyek', count: counts.project },
            { key: 'OPERATING', label: 'Operasional / WS', count: counts.operating }
          ]}
          activeFilter={allocFilter} onFilterChange={setAllocFilter}
          onResetFilters={() => { setSearch(''); setAllocFilter('all') }}
          emptyMessage="Belum ada transaksi Petty Cash pada periode ini."
          toolbarActions={(
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }} role="group" aria-label="Filter periode petty cash">
              <select aria-label="Periode petty cash" style={ctrlStyle} value={period} onChange={(e) => setPeriod(e.target.value)}>
                <option value="month">Bulan ini</option>
                <option value="last_month">Bulan lalu</option>
                <option value="quarter">3 bulan terakhir</option>
                <option value="year">Tahun ini</option>
                <option value="all">Semua</option>
                <option value="custom">Rentang tanggal</option>
              </select>
              {period === 'custom' && (
                <>
                  <input aria-label="Tanggal mulai" type="date" style={ctrlStyle} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                  <input aria-label="Tanggal akhir" type="date" style={ctrlStyle} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                </>
              )}
              {invalidDates && <span role="alert" style={{ ...subMeta, color: 'var(--danger-ink)' }}>Tanggal akhir &lt; mulai</span>}
            </div>
          )}
          renderActions={(r) => (!r.voided_at ? <Button variant="danger" size="xs" onClick={() => setVoidTarget(r)}>Void</Button> : null)}
        />
      </Card>

      <PettyCashTopupModal open={topupOpen} onClose={() => setTopupOpen(false)} onSaved={handleMutationSaved} />
      <PettyCashExpenseModal open={expenseOpen} projects={projects} onClose={() => setExpenseOpen(false)} onSaved={handleMutationSaved} />
      <PettyCashVoidModal target={voidTarget} onClose={() => setVoidTarget(null)} onVoided={handleMutationSaved} />
    </div>
  )
}
