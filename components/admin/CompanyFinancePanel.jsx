import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import { getPeriodRange } from './upah/upahHelpers'
import PettyCashTab from './PettyCashTab'
import { CompanyOpexModals } from './CompanyOpexModals'

const CATEGORIES = [
  { value: 'GAJI', label: 'Gaji', tone: 'sage' },
  { value: 'BEBAN_WS', label: 'Beban WS', tone: 'info' },
  { value: 'OPERASIONAL', label: 'Operasional', tone: 'warn' },
  { value: 'LAINNYA', label: 'Lainnya', tone: 'neutral' }
]
const CAT_MAP = new Map(CATEGORIES.map((c) => [c.value, c]))
const kpiValueStyle = { fontFamily: 'var(--font-heading)', fontSize: '1.375rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }
const subMetaStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', marginTop: '4px', fontVariantNumeric: 'tabular-nums' }
const catTileStyle = { border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-md, 12px)', padding: 'var(--space-3, 12px)', background: 'var(--bg-app)', display: 'grid', gap: '6px' }
const ctrlStyle = { minHeight: '32px', padding: '4px 8px', borderRadius: 'var(--r-sm, 8px)', border: '1px solid var(--border-control)', background: 'var(--card-bg)', color: 'var(--charcoal-ink)', fontSize: 'var(--text-xs, 0.75rem)' }
const emptyForm = () => ({ expense_date: todayWib(), category: 'GAJI', description: '', amount: '', receipt_path: '', notes: '' })

function buildCategoryTotals(rawCats, rows) {
  const out = { GAJI: 0, BEBAN_WS: 0, OPERASIONAL: 0, LAINNYA: 0 }
  if (rawCats && typeof rawCats === 'object') {
    CATEGORIES.forEach((c) => { out[c.value] = Number(rawCats[c.value] || 0) })
  } else {
    rows.forEach((r) => { if (!r.voided_at && out[r.category] !== undefined) out[r.category] += Number(r.amount || 0) })
  }
  return out
}

function normalizeCompany(data, expenseRows) {
  const src = data?.summary || data || {}
  const sales = Number(src.total_sales ?? 0)
  const projCost = Number(src.total_project_cost ?? 0)
  const grossMargin = Number(src.total_gross_margin ?? (sales - projCost))
  const breakdown = buildCategoryTotals(src.operating_expenses_by_category || src.breakdown || null, expenseRows)
  const opExTotal = Number(src.total_operating_expenses ?? Object.values(breakdown).reduce((a, b) => a + b, 0))
  return {
    project_count: Number(src.project_count ?? 0), total_sales: sales, total_project_cost: projCost,
    total_gross_margin: grossMargin, total_operating_expenses: opExTotal,
    net_margin: Number(src.net_margin ?? (grossMargin - opExTotal)), breakdown
  }
}

export default function CompanyFinancePanel({ onNavigate }) {
  const [subTab, setSubTab] = useState('summary')
  const [rawCompany, setRawCompany] = useState(null)
  const [rows, setRows] = useState([])
  const [periodCats, setPeriodCats] = useState(null)
  const [period, setPeriod] = useState('all')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [voidTarget, setVoidTarget] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)
  const idemRef = useRef(makeIdemKey())
  const dirtySummaryRef = useRef(false)
  const loadSeqRef = useRef(0)

  const invalidDates = period === 'custom' && Boolean(startDate && endDate && startDate > endDate)

  const loadData = useCallback(async () => {
    if (invalidDates) return
    const seq = ++loadSeqRef.current
    setLoading(true); setError('')
    const range = period === 'custom' ? { start: startDate, end: endDate } : getPeriodRange(period)
    const params = new URLSearchParams({ limit: '200', include_voided: 'true' })
    if (range?.start) params.set('from', range.start)
    if (range?.end) params.set('to', range.end)
    const [compRes, expRes] = await Promise.all([
      apiFetch('/api/v2/finance/company'),
      apiFetch(`/api/v2/finance/operating-expenses?${params.toString()}`)
    ])
    if (seq !== loadSeqRef.current) return
    setLoading(false)
    if (!compRes.ok || !expRes.ok) setError(compRes.error?.message || expRes.error?.message || 'Gagal memuat ringkasan finance perusahaan.')
    if (compRes.ok) setRawCompany(compRes.data)
    if (expRes.ok) {
      setRows(listFrom(expRes))
      setPeriodCats(expRes.data?.period_by_category || expRes.data?.summary?.period_by_category || null)
    }
  }, [period, startDate, endDate, invalidDates])

  useEffect(() => { loadData() }, [loadData])

  const switchTab = (next) => {
    setSubTab(next)
    if (next === 'summary' && dirtySummaryRef.current) { dirtySummaryRef.current = false; loadData() }
  }

  const company = useMemo(() => normalizeCompany(rawCompany, rows), [rawCompany, rows])
  const periodBreakdown = useMemo(() => buildCategoryTotals(periodCats, rows), [periodCats, rows])
  const periodTotal = useMemo(() => Object.values(periodBreakdown).reduce((a, b) => a + b, 0), [periodBreakdown])
  const updateField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }
  const openCreate = () => { idemRef.current = makeIdemKey(); setFormError(''); setForm(emptyForm()); setCreateOpen(true) }

  async function handleCreate(e) {
    e.preventDefault()
    if (!form.expense_date || !form.category || !form.description.trim() || Number(form.amount) <= 0) {
      setFormError('Tanggal, kategori, deskripsi, dan nominal (> 0) wajib diisi.'); return
    }
    setSaving(true); setFormError('')
    const res = await apiFetch('/api/v2/finance/operating-expenses', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: { expense_date: form.expense_date, category: form.category, description: form.description.trim(), amount: String(Number(form.amount || 0)), receipt_path: form.receipt_path.trim() || null, notes: form.notes.trim() || null }
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal mencatat beban operasional.'); return }
    setCreateOpen(false); await loadData()
  }

  async function handleVoid(e) {
    e.preventDefault()
    if (!voidTarget || !voidReason.trim()) { setVoidError('Alasan pembatalan (void) wajib diisi.'); return }
    setVoiding(true); setVoidError('')
    const res = await apiFetch(`/api/v2/finance/operating-expenses/${voidTarget.id}/void`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { reason: voidReason.trim() }
    })
    setVoiding(false)
    if (!res.ok) { setVoidError(res.error?.message || 'Gagal melakukan void beban operasional.'); return }
    setVoidTarget(null); await loadData()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false
      if (!q) return true
      return [r.description, r.category, CAT_MAP.get(r.category)?.label, r.receipt_path, r.notes].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, categoryFilter, search])

  const columns = useMemo(() => ([
    { key: 'expense_date', label: 'Tanggal', noWrap: true, render: (r) => r.expense_date || '—' },
    { key: 'category', label: 'Kategori', noWrap: true, render: (r) => { const c = CAT_MAP.get(r.category); return <Badge tone={c?.tone || 'neutral'} icon={false} label={c?.label || r.category} /> } },
    { key: 'description', label: 'Deskripsi', primary: true, truncate: true, maxWidth: '280px', render: (r) => r.description },
    { key: 'notes', label: 'Bukti / Catatan', truncate: true, maxWidth: '220px', render: (r) => [r.receipt_path, r.notes, r.void_reason ? `Void: ${r.void_reason}` : ''].filter(Boolean).join(' — ') || '' },
    { key: 'amount', label: 'Nominal', numeric: true, render: (r) => <span style={r.voided_at ? { textDecoration: 'line-through', color: 'var(--text-muted)' } : undefined}>{formatRpFull(r.amount)}</span> },
    { key: 'status', label: 'Status', render: (r) => (r.voided_at ? <Badge status="VOID" label="Void" /> : <Badge status="ACTIVE" label="Tercatat" />) }
  ]), [])

  const kpis = [
    { label: 'Total Sales (Kontrak)', value: formatRpFull(company.total_sales), formula: `Keseluruhan · ${company.project_count} proyek` },
    { label: 'Total Gross Margin Proyek', value: formatRpFull(company.total_gross_margin), formula: 'Keseluruhan · Sales - Biaya Proyek', note: `Biaya proyek: ${formatRpFull(company.total_project_cost)}` },
    { label: 'Total Beban Operasional', value: formatRpFull(company.total_operating_expenses), formula: 'Keseluruhan · Gaji + WS + Operasional + Lainnya' },
    { label: 'Net Margin Perusahaan', value: formatRpFull(company.net_margin), formula: 'Keseluruhan · Gross Margin - Beban Operasional', isNet: true }
  ]

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div role="tablist" aria-label="Menu Finance Keseluruhan" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={subTab === 'summary'} variant={subTab === 'summary' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('summary')}>Ringkasan &amp; Beban Operasional</Button>
        <Button role="tab" aria-selected={subTab === 'petty_cash'} variant={subTab === 'petty_cash' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('petty_cash')}>Petty Cash</Button>
      </div>

      {subTab === 'petty_cash' ? (
        <PettyCashTab onLedgerChanged={() => { dirtySummaryRef.current = true }} />
      ) : (
        <>
          <div style={gridStyle(210)}>
            {kpis.map((k) => (
              <Card key={k.label} title={k.label} subtitle={k.formula} titleAs="h3" tone={k.isNet && company.net_margin >= 0 ? 'sand' : 'default'}>
                <div style={{ ...kpiValueStyle, color: k.isNet ? (company.net_margin < 0 ? 'var(--danger-ink)' : 'var(--ok-ink)') : 'var(--text-main)' }}>{loading ? '...' : k.value}</div>
                {k.note && <div style={subMetaStyle}>{loading ? '' : k.note}</div>}
              </Card>
            ))}
          </div>

          <Card
            title="Breakdown Beban Operasional"
            subtitle={period === 'all' ? 'Akumulasi keseluruhan beban operasional aktif per kategori.' : `Subtotal periode terpilih: ${loading ? '...' : formatRpFull(periodTotal)}`}
            padding="sm"
            actions={
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--text-xs, 0.75rem)', fontWeight: 600 }}>
                  <span>Periode:</span>
                  <select aria-label="Periode Beban Operasional" style={ctrlStyle} value={period} onChange={(e) => setPeriod(e.target.value)}>
                    <option value="all">Semua</option><option value="month">Bulan ini</option><option value="prev_month">Bulan lalu</option>
                    <option value="3months">3 bulan terakhir</option><option value="year">Tahun ini</option><option value="custom">Rentang tanggal</option>
                  </select>
                </label>
                {period === 'custom' && (
                  <>
                    <input type="date" aria-label="Tanggal mulai" style={ctrlStyle} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
                    <input type="date" aria-label="Tanggal akhir" style={ctrlStyle} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
                  </>
                )}
                {onNavigate && <Button variant="ghost" size="sm" onClick={() => onNavigate('project_finance')}>Buka Project Finance</Button>}
              </div>
            }
          >
            {invalidDates && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-xs, 0.75rem)', marginBottom: '8px' }}>Tanggal akhir harus lebih besar atau sama dengan tanggal mulai.</div>}
            <div style={gridStyle(150)}>
              {CATEGORIES.map((c) => (
                <div key={c.value} style={catTileStyle}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', fontWeight: 600 }}>{c.label}</span>
                    <Badge tone={c.tone} icon={false} label={c.value} />
                  </div>
                  <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '1.05rem', fontVariantNumeric: 'tabular-nums' }}>{loading ? '...' : formatRpFull(periodBreakdown[c.value])}</div>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Daftar Beban Operasional" subtitle="Catat Gaji, Beban WS, Operasional, dan Lainnya untuk menghitung Net Margin perusahaan.">
            <DataTable
              ariaLabel="Tabel beban operasional perusahaan" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
              searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari deskripsi, bukti, catatan..."
              filters={[{ key: 'all', label: 'Semua', count: rows.length }, ...CATEGORIES.map((c) => ({ key: c.value, label: c.label, count: rows.filter((r) => r.category === c.value).length }))]}
              activeFilter={categoryFilter} onFilterChange={setCategoryFilter} onResetFilters={() => { setSearch(''); setCategoryFilter('all') }}
              emptyMessage="Belum ada catatan beban operasional."
              toolbarActions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Catat Beban Operasional</Button>}
              renderActions={(r) => (!r.voided_at ? <Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setVoidError(''); setVoidReason(''); setVoidTarget(r) }}>Void</Button> : null)}
            />
          </Card>

          <CompanyOpexModals
            categories={CATEGORIES} createOpen={createOpen} saving={saving} form={form} formError={formError}
            onCloseCreate={() => setCreateOpen(false)} onUpdateField={updateField} onSubmitCreate={handleCreate}
            voidTarget={voidTarget} voiding={voiding} voidReason={voidReason} voidError={voidError}
            onCloseVoid={() => setVoidTarget(null)} onChangeVoidReason={(e) => { idemRef.current = makeIdemKey(); setVoidReason(e.target.value) }} onSubmitVoid={handleVoid}
          />
        </>
      )}
    </div>
  )
}
