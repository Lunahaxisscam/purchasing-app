import React, { useMemo } from 'react'
import { Badge, Button, DataTable, Modal } from '../ui'
import { formatRpFull } from '../../lib/format/currency'

const boxStyle = {
  background: 'var(--bg-app)',
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-3, 12px)',
  display: 'grid',
  gap: '6px',
  fontSize: 'var(--text-sm, 0.8125rem)'
}
const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontVariantNumeric: 'tabular-nums' }
const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')

export default function PurchaseDetailModal({ open, onClose, loading, error, detail, vendorMap, projectMap, materialMap }) {
  const items = Array.isArray(detail?.purchase_items) ? detail.purchase_items : (Array.isArray(detail?.items) ? detail.items : [])
  const subtotal = items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)
  const shipping = Number(detail?.shipping_cost || 0)
  const extra = Number(detail?.extra_cost || 0)
  const grandTotal = Number(detail?.total_amount ?? (subtotal + shipping + extra))

  const cols = useMemo(() => ([
    {
      key: 'material_id', label: 'Material', primary: true,
      render: (it) => { const m = materialMap.get(it.material_id); return it.material_name || (m ? `${m.name} (${m.unit})` : it.material_id) }
    },
    {
      key: 'qty', label: 'Qty', numeric: true,
      render: (it) => { const u = it.unit || materialMap.get(it.material_id)?.unit || ''; return `${fmtQty(it.qty)} ${u}`.trim() }
    },
    { key: 'unit_price', label: 'Harga Satuan', numeric: true, render: (it) => formatRpFull(it.unit_price) },
    { key: 'subtotal', label: 'Subtotal', numeric: true, render: (it) => formatRpFull(Number(it.qty || 0) * Number(it.unit_price || 0)) }
  ]), [materialMap])

  return (
    <Modal
      open={open} onClose={onClose} size="lg"
      title={`Rincian Pembelian ${detail?.purchase_ref || ''}`}
      footer={<Button variant="secondary" onClick={onClose}>Tutup</Button>}
    >
      <div style={{ display: 'grid', gap: 'var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3, 12px)', alignItems: 'center' }}>
          {detail?.voided_at ? <Badge status="BATAL" label="Void" /> : (detail?.is_legacy_history ? <Badge status="DRAFT" label="Histori V1" /> : <Badge status={detail?.payment_status || 'DRAFT'} />)}
          <span>Tanggal: <strong>{detail?.purchase_date || '—'}</strong></span>
          <span>Vendor: <strong>{detail?.vendor_name || vendorMap.get(detail?.vendor_id) || '—'}</strong></span>
          <span>Alokasi: <strong>{detail?.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : (detail?.project_name || projectMap.get(detail?.project_id) || 'Proyek')}</strong></span>
        </div>

        {detail?.void_reason && <div style={{ color: 'var(--danger-ink)' }}>Alasan Void: {detail.void_reason}</div>}
        {detail?.notes && <div style={{ color: 'var(--text-body)' }}>Catatan: {detail.notes}</div>}

        <DataTable ariaLabel="Daftar item pembelian" columns={cols} rows={items} loading={loading} error={error} emptyMessage="Belum ada rincian item." />

        <div style={boxStyle}>
          <div style={rowStyle}><span>Subtotal Item</span><span>{formatRpFull(subtotal)}</span></div>
          <div style={rowStyle}><span>Ongkos Kirim</span><span>{formatRpFull(shipping)}</span></div>
          <div style={rowStyle}><span>Biaya Tambahan</span><span>{formatRpFull(extra)}</span></div>
          <div style={{ ...rowStyle, paddingTop: '6px', borderTop: '1px solid var(--border-subtle)', fontWeight: 700, fontSize: 'var(--text-base)' }}>
            <span>Grand Total</span><span>{formatRpFull(grandTotal)}</span>
          </div>
        </div>
      </div>
    </Modal>
  )
}
