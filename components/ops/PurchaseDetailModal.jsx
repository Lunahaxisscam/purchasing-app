import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import { fmtQty, isHttpUrl } from './opsShared'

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
const PAY_LABELS = { UNPAID: 'Belum Bayar', PARTIAL: 'Sebagian', PAID: 'Lunas' }

export default function PurchaseDetailModal({ open, onClose, loading, error, detail, vendorMap, projectMap, materialMap, onVoided }) {
  const [voidOpen, setVoidOpen] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)
  const idemRef = useRef(makeIdemKey())

  useEffect(() => {
    setVoidOpen(false); setVoidReason(''); setVoidError(''); idemRef.current = makeIdemKey()
  }, [open, detail?.id])

  const items = Array.isArray(detail?.purchase_items) ? detail.purchase_items : (Array.isArray(detail?.items) ? detail.items : [])
  const subtotal = items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)
  const shipping = Number(detail?.shipping_cost || 0)
  const extra = Number(detail?.extra_cost || 0)
  const grandTotal = Number(detail?.total_amount ?? (subtotal + shipping + extra))
  const canVoid = Boolean(!loading && detail?.id && !detail?.voided_at && !detail?.is_legacy_history)

  const cols = useMemo(() => ([
    {
      key: 'material_id', label: 'Material', primary: true,
      render: (it) => { const m = materialMap.get(it.material_id); return it.material_name || (m ? `${m.name} (${m.unit})` : it.material_id) }
    },
    { key: 'qty', label: 'Qty', numeric: true, render: (it) => `${fmtQty(it.qty)} ${it.unit || materialMap.get(it.material_id)?.unit || ''}`.trim() },
    { key: 'unit_price', label: 'Harga Satuan', numeric: true, render: (it) => formatRpFull(it.unit_price) },
    { key: 'subtotal', label: 'Subtotal', numeric: true, render: (it) => formatRpFull(Number(it.qty || 0) * Number(it.unit_price || 0)) }
  ]), [materialMap])

  async function handleVoid(e) {
    e.preventDefault()
    if (!detail?.id || !voidReason.trim()) { setVoidError('Alasan pembatalan wajib diisi.'); return }
    setVoiding(true); setVoidError('')
    const res = await apiFetch(`/api/v2/purchases/${detail.id}/void`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { reason: voidReason.trim() }
    })
    setVoiding(false)
    if (!res.ok) { setVoidError(res.error?.message || 'Gagal membatalkan pembelian.'); return }
    idemRef.current = makeIdemKey()
    onClose()
    await onVoided?.()
  }

  return (
    <Modal
      open={open} onClose={() => !voiding && onClose()} size="lg"
      title={`Rincian Pembelian ${detail?.purchase_ref || ''}`}
      footer={voidOpen ? (
        <>
          <Button variant="ghost" onClick={() => setVoidOpen(false)} disabled={voiding}>Batal</Button>
          <Button type="submit" form="detail-void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button>
        </>
      ) : (
        <>
          {canVoid && <Button variant="danger" onClick={() => { idemRef.current = makeIdemKey(); setVoidOpen(true) }}>Void Pembelian</Button>}
          <Button variant="secondary" onClick={onClose}>Tutup</Button>
        </>
      )}
    >
      <div style={{ display: 'grid', gap: 'var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3, 12px)', alignItems: 'center' }}>
          {detail?.voided_at
            ? <Badge status="BATAL" label="Void" />
            : <Badge status={detail?.payment_status || 'UNPAID'} label={PAY_LABELS[detail?.payment_status] || detail?.payment_status || 'Belum Bayar'} />}
          <span>Tanggal: <strong>{detail?.purchase_date || '—'}</strong></span>
          <span>Vendor: <strong>{detail?.vendor_name || vendorMap.get(detail?.vendor_id) || '—'}</strong></span>
          <span>Alokasi: <strong>{detail?.allocation_type === 'warehouse_stock' ? 'Stok Gudang' : (detail?.project_name || projectMap.get(detail?.project_id) || 'Proyek')}</strong></span>
        </div>

        {detail?.receipt_path && (
          <div style={{ color: 'var(--text-body)', wordBreak: 'break-all' }}>
            Bukti / Struk: {isHttpUrl(detail.receipt_path)
              ? <a href={detail.receipt_path} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>{detail.receipt_path}</a>
              : detail.receipt_path}
          </div>
        )}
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

        {voidOpen && (
          <form id="detail-void-form" onSubmit={handleVoid} style={{ ...boxStyle, borderColor: 'var(--danger-border)' }}>
            <div style={{ display: 'grid', gap: '4px', paddingBottom: '6px', borderBottom: '1px solid var(--border-subtle)', fontSize: 'var(--text-xs, 0.75rem)' }}>
              <div><strong>Ringkasan Pembelian yang Akan Di-Void:</strong></div>
              <div>No. Pembelian: <strong>{detail?.purchase_ref || '—'}</strong> | Vendor: <strong>{detail?.vendor_name || vendorMap.get(detail?.vendor_id) || '—'}</strong> | Total: <strong>{formatRpFull(grandTotal)}</strong></div>
              <div style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>Peringatan: aksi ini tidak bisa dibatalkan; stok gudang dan beban biaya proyek terkait akan dibatalkan otomatis.</div>
            </div>
            <FormField
              label="Alasan Pembatalan (Void)" as="textarea" required rows={2}
              value={voidReason} onChange={(e) => { idemRef.current = makeIdemKey(); setVoidReason(e.target.value) }}
              placeholder="Tuliskan alasan pembatalan transaksi ini..." error={voidError}
            />
          </form>
        )}
      </div>
    </Modal>
  )
}
