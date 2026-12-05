import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { formatRpFull } from '../../lib/format/currency'

const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 190) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-3, 12px)' })

function computeTotal(row) {
  const direct = row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const lines = Array.isArray(row?.items) ? row.items : (Array.isArray(row?.purchase_items) ? row.purchase_items : [])
  const itemsSum = lines.reduce((acc, it) => acc + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0)
  return itemsSum + Number(row?.shipping_cost || 0) + Number(row?.extra_cost || 0)
}

export default function DashboardPanel({ onNavigate }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [data, setData] = useState({ projects: null, requests: null, purchases: null, handovers: null })

  const loadSummary = useCallback(async () => {
    setLoading(true)
    setError('')
    const [prjRes, reqRes, purRes, hndRes] = await Promise.all([
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      apiFetch('/api/v2/purchase-requests?limit=200'),
      apiFetch('/api/v2/purchases?limit=10'),
      apiFetch('/api/v2/handovers?limit=100')
    ])
    setLoading(false)
    const hardError = [prjRes, reqRes, purRes, hndRes].find((r) => !r.ok && r.status !== 501 && r.status !== 404)
    if (hardError) setError(hardError.error?.message || 'Sebagian ringkasan gagal dimuat.')
    setData({
      projects: prjRes.ok ? listFrom(prjRes) : null,
      requests: reqRes.ok ? listFrom(reqRes) : null,
      purchases: purRes.ok ? listFrom(purRes) : null,
      handovers: hndRes.ok ? listFrom(hndRes) : null
    })
  }, [])

  useEffect(() => { loadSummary() }, [loadSummary])

  const metrics = useMemo(() => {
    const activeProjects = data.projects ? data.projects.filter((p) => p.status !== 'DONE').length : null
    const openRequests = data.requests ? data.requests.filter((r) => ['OPEN', 'PARTIAL'].includes(String(r.status || '').toUpperCase())).length : null
    const livePurchases = data.purchases ? data.purchases.filter((p) => !p.voided_at) : null
    const pendingHandovers = data.handovers ? data.handovers.filter((h) => !h.confirmed_at).length : null
    return { activeProjects, openRequests, livePurchases, pendingHandovers }
  }, [data])

  const purchaseCols = useMemo(() => ([
    {
      key: 'purchase_ref', label: 'No. Pembelian', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.purchase_ref}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.purchase_date || '—'}</div>
        </div>
      )
    },
    { key: 'allocation_type', label: 'Alokasi', render: (r) => (r.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : 'Proyek') },
    { key: 'total', label: 'Total', numeric: true, render: (r) => formatRpFull(computeTotal(r)) },
    {
      key: 'status', label: 'Status',
      render: (r) => (r.voided_at ? <Badge status="BATAL" label="Void" /> : <Badge status={r.payment_status || 'DRAFT'} />)
    }
  ]), [])

  const kpis = [
    { key: 'projects', title: 'Proyek Aktif', value: metrics.activeProjects, note: 'Berstatus ACTIVE', target: 'projects', btn: 'Buka Project' },
    { key: 'requests', title: 'PR Terbuka', value: metrics.openRequests, note: 'Status OPEN / PARTIAL', target: 'requests', btn: 'Buka PR' },
    { key: 'receivings', title: 'Pembelian Terbaru', value: metrics.livePurchases ? metrics.livePurchases.length : null, note: 'Transaksi aktif terakhir', target: 'receivings', btn: 'Buka Pembelian' },
    { key: 'handovers', title: 'Antrean Serah Terima', value: metrics.pendingHandovers, note: 'Belum konfirmasi fisik', target: 'handovers', btn: 'Buka Serah Terima' }
  ]

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div style={gridStyle(190)}>
        {kpis.map((k) => (
          <Card
            key={k.key}
            title={k.title}
            subtitle={k.note}
            titleAs="h3"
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
          ariaLabel="Pembelian terbaru"
          columns={purchaseCols}
          rows={(data.purchases || []).slice(0, 5)}
          loading={loading}
          error={error}
          onRetry={loadSummary}
          emptyMessage="Belum ada data pembelian terbaru."
        />
      </Card>
    </div>
  )
}
