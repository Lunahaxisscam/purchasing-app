import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import PettyCashTab from './PettyCashTab'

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
const emptyForm = () => ({ expense_date: todayWib(), category: 'GAJI', description: '', amount: '', receipt_path: '', notes: '' })

function normalizeCompany(data, expenseRows) {
  const src = data?.summary || data || {}
  const sales = Number(src.total_sales ?? 0)
  const projCost = Number(src.total_project_cost ?? 0)
  const grossMargin = Number(src.total_gross_margin ?? (sales - projCost))
  const rawCats = src.operating_expenses_by_category || src.breakdown || null
  const breakdown = { GAJI: 0, BEBAN_WS: 0, OPERASIONAL: 0, LAINNYA: 0 }
  if (rawCats && typeof rawCats === 'object') {
    CATEGORIES.forEach((c) => { breakdown[c.value] = Number(rawCats[c.value] || 0) })
  } else {
    expenseRows.forEach((r) => { if (!r.voided_at && breakdown[r.category] !== undefined) breakdown[r.category] += Number(r.amount || 0) })
  }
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

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [compRes, expRes] = await Promise.all([
      apiFetch('/api/v2/finance/company'),
      apiFetch('/api/v2/finance/operating-expenses?limit=200&include_voided=true')
    ])
    setLoading(false)
    if (!compRes.ok || !expRes.ok) setError(compRes.error?.message || expRes.error?.message || 'Gagal memuat ringkasan finance perusahaan.')
    if (compRes.ok) setRawCompany(compRes.data)
    if (expRes.ok) setRows(listFrom(expRes))
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const switchTab = (next) => {
    setSubTab(next)
    if (next === 'summary' && dirtySummaryRef.current) {
      dirtySummaryRef.current = false
      loadData()
    }
  }

  const company = useMemo(() => normalizeCompany(rawCompany, rows), [rawCompany, rows])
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
      body: {
        expense_date: form.expense_date, category: form.category, description: form.description.trim(),
        amount: String(Number(form.amount || 0)), receipt_path: form.receipt_path.trim() || null, notes: form.notes.trim() || null
      }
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
    { label: 'Total Sales (Kontrak)', value: formatRpFull(company.total_sales), formula: `${company.project_count} proyek (nilai kontrak)` },
    { label: 'Total Gross Margin Proyek', value: formatRpFull(company.total_gross_margin), formula: 'Sales - Biaya Proyek', note: `Biaya proyek: ${formatRpFull(company.total_project_cost)}` },
    { label: 'Total Beban Operasional', value: formatRpFull(company.total_operating_expenses), formula: 'Gaji + Beban WS + Operasional + Lainnya' },
    { label: 'Net Margin Perusahaan', value: formatRpFull(company.net_margin), formula: 'Total Gross Margin - Total Beban Operasional', isNet: true }
  ]

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div role="tablist" aria-label="Menu Finance Keseluruhan" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={subTab === 'summary'} variant={subTab === 'summary' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('summary')}>
          Ringkasan &amp; Beban Operasional
        </Button>
        <Button role="tab" aria-selected={subTab === 'petty_cash'} variant={subTab === 'petty_cash' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('petty_cash')}>
          Petty Cash
        </Button>
      </div>

      {subTab === 'petty_cash' ? (
        <PettyCashTab onLedgerChanged={() => { dirtySummaryRef.current = true }} />
      ) : (
        <>
          <div style={gridStyle(210)}>
        {kpis.map((k) => (
          <Card key={k.label} title={k.label} subtitle={k.formula} titleAs="h3" tone={k.isNet && company.net_margin >= 0 ? 'sand' : 'default'}>
            <div style={{ ...kpiValueStyle, color: k.isNet ? (company.net_margin < 0 ? 'var(--danger-ink)' : 'var(--ok-ink)') : 'var(--text-main)' }}>
              {loading ? '...' : k.value}
            </div>
            {k.note && <div style={subMetaStyle}>{loading ? '' : k.note}</div>}
          </Card>
        ))}
      </div>

      <Card
        title="Breakdown Beban Operasional" subtitle="Akumulasi beban operasional aktif per kategori di luar biaya proyek." padding="sm"
        actions={onNavigate ? <Button variant="ghost" size="sm" onClick={() => onNavigate('project_finance')}>Buka Project Finance</Button> : null}
      >
        <div style={gridStyle(150)}>
          {CATEGORIES.map((c) => (
            <div key={c.value} style={catTileStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', fontWeight: 600 }}>{c.label}</span>
                <Badge tone={c.tone} icon={false} label={c.value} />
              </div>
              <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '1.05rem', fontVariantNumeric: 'tabular-nums' }}>
                {loading ? '...' : formatRpFull(company.breakdown[c.value])}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Card title="Daftar Beban Operasional" subtitle="Catat Gaji, Beban WS, Operasional, dan Lainnya untuk menghitung Net Margin perusahaan.">
        <DataTable
          ariaLabel="Tabel beban operasional perusahaan" columns={columns} rows={visibleRows}
          loading={loading} error={error} onRetry={loadData}
          searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari deskripsi, bukti, catatan..."
          filters={[{ key: 'all', label: 'Semua', count: rows.length }, ...CATEGORIES.map((c) => ({ key: c.value, label: c.label, count: rows.filter((r) => r.category === c.value).length }))]}
          activeFilter={categoryFilter} onFilterChange={setCategoryFilter} onResetFilters={() => { setSearch(''); setCategoryFilter('all') }}
          emptyMessage="Belum ada catatan beban operasional."
          toolbarActions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Catat Beban Operasional</Button>}
          renderActions={(r) => (!r.voided_at ? (
            <Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setVoidError(''); setVoidReason(''); setVoidTarget(r) }}>Void</Button>
          ) : null)}
        />
      </Card>

      <Modal
        open={createOpen} onClose={() => !saving && setCreateOpen(false)} size="md" title="Catat Beban Operasional"
        footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="opex-form" variant="primary" loading={saving}>Simpan Beban</Button></>}
      >
        <form id="opex-form" onSubmit={handleCreate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(160)}>
            <FormField label="Tanggal" type="date" required value={form.expense_date} onChange={updateField('expense_date')} />
            <FormField label="Kategori" as="select" required value={form.category} onChange={updateField('category')} options={CATEGORIES.map((c) => ({ value: c.value, label: c.label }))} />
          </div>
          <FormField label="Deskripsi" required value={form.description} onChange={updateField('description')} placeholder="Contoh: Gaji staff / Listrik workshop / Sewa kantor" />
          <div style={gridStyle(160)}>
            <FormField label="Nominal (Rp)" type="number" min="1" step="any" required value={form.amount} onChange={updateField('amount')} />
            <FormField label="Bukti / Referensi (Opsional)" value={form.receipt_path} onChange={updateField('receipt_path')} />
          </div>
          <FormField label="Catatan (Opsional)" as="textarea" rows={2} value={form.notes} onChange={updateField('notes')} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(voidTarget)} onClose={() => !voiding && setVoidTarget(null)} size="sm" title="Void Beban Operasional"
        description="Beban yang di-void tidak dihitung dalam Total Beban Operasional dan otomatis memperbarui Net Margin."
        footer={<><Button variant="ghost" onClick={() => setVoidTarget(null)} disabled={voiding}>Batal</Button><Button type="submit" form="opex-void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button></>}
      >
        <form id="opex-void-form" onSubmit={handleVoid} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={{ fontSize: 'var(--text-sm, 0.8125rem)', color: 'var(--text-body)' }}>
            {voidTarget?.description} — <strong>{formatRpFull(voidTarget?.amount)}</strong>
          </div>
          <FormField label="Alasan Void" as="textarea" required rows={3} value={voidReason} onChange={(e) => { idemRef.current = makeIdemKey(); setVoidReason(e.target.value) }} error={voidError} placeholder="Jelaskan alasan pembatalan beban ini..." />
        </form>
      </Modal>
        </>
      )}
    </div>
  )
}
