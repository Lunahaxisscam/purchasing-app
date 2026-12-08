import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { gridStyle } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

export default function DashboardPanel({ onNavigate }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [summary, setSummary] = useState({ openRequests: null, pendingHandovers: null, activeProjects: null, purchases: [] })

  const loadSummary = useCallback(async () => {
    setLoading(true); setError('')
    const res = await apiFetch('/api/v2/ops/summary')
    setLoading(false)
    if (!res.ok) { setError(res.error?.message || 'Ringkasan operasional gagal dimuat.'); return }
    const d = res.data || {}
    setSummary({
      openRequests: d.open_pr_count ?? 0,
      pendingHandovers: d.ready_handover_count ?? 0,
      activeProjects: d.active_project_count ?? 0,
      purchases: Array.isArray(d.recent_purchases) ? d.recent_purchases : [],
    })
  }, [])

  useEffect(() => { loadSummary() }, [loadSummary])

  const purchaseCols = useMemo(() => ([
    {
      key: 'purchase_no', label: 'No. Pembelian', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.purchase_no || '—'}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
            {[r.purchase_date, r.vendor_name].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
      )
    },
    {
      key: 'project_name', label: 'Alokasi',
      render: (r) => (r.project_name ? (r.project_code ? `[${r.project_code}] ${r.project_name}` : r.project_name) : 'Stok Gudang')
    },
    { key: 'total_amount', label: 'Total', numeric: true, render: (r) => formatRpFull(Number(r.total_amount || 0)) },
    { key: 'payment_status', label: 'Status', render: (r) => <Badge status={r.payment_status || 'DRAFT'} /> }
  ]), [])

  const kpis = [
    { key: 'requests', title: 'PR Terbuka', value: summary.openRequests, note: 'Status OPEN / PARTIAL', target: 'requests', btn: 'Buka PR' },
    { key: 'handovers', title: 'Siap Serah Terima', value: summary.pendingHandovers, note: 'Belum konfirmasi fisik', target: 'handovers', btn: 'Buka Serah Terima' },
    { key: 'projects', title: 'Proyek Aktif', value: summary.activeProjects, note: 'Berstatus ACTIVE', target: 'projects', btn: 'Buka Project' },
  ]

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div style={gridStyle(210)}>
        {kpis.map((k) => (
          <Card
            key={k.key} title={k.title} subtitle={k.note} titleAs="h3"
            footer={<Button variant="ghost" size="sm" onClick={() => onNavigate?.(k.target)}>{k.btn}</Button>}
          >
            <div style={{ fontFamily: 'var(--font-heading)', fontSize: '1.75rem', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              {loading ? '...' : (k.value === null ? '—' : k.value)}
            </div>
          </Card>
        ))}
      </div>

      <Card
        title="Pintasan Aksi Cepat"
        subtitle="Akses langsung alur kerja operasional tanpa reload halaman."
        tone="sand"
        actions={<Button variant="secondary" size="sm" onClick={loadSummary} loading={loading}>Muat Ulang</Button>}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
          <Button variant="primary" size="sm" leftIcon="plus" onClick={() => onNavigate?.('requests')}>Buat PR</Button>
          <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => onNavigate?.('receivings')}>Catat Pembelian</Button>
          <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => onNavigate?.('handovers')}>Buat Serah Terima</Button>
          <Button variant="ghost" size="sm" onClick={() => onNavigate?.('materials')}>Cek Stok Material</Button>
          <Button variant="ghost" size="sm" onClick={() => onNavigate?.('vendors')}>Direktori Vendor</Button>
        </div>
      </Card>

      <Card title="Pembelian Terbaru" subtitle="Lima pencatatan pembelian terakhir pada sistem V2.">
        <DataTable
          ariaLabel="Pembelian terbaru" columns={purchaseCols} rows={summary.purchases.slice(0, 5)}
          loading={loading} error={error} onRetry={loadSummary} emptyMessage="Belum ada data pembelian terbaru."
        />
      </Card>
    </div>
  )
}
