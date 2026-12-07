import React from 'react'
import { Button, FormField, Modal } from '../ui'
import { formatRpFull, formatRpThousands } from '../../lib/format/currency'

export function InvoicePayModal({
  target, saving, form, error, onClose, onRetryDetail, onUpdateField, onSubmit,
}) {
  const locked = Boolean(target?.detailFailed)
  return (
    <Modal
      open={Boolean(target)} onClose={() => !saving && onClose()} size="sm"
      title={`Catat Pembayaran ${target?.invoice_number || ''}`}
      description={locked ? 'Detail tagihan gagal dimuat; pengisian & simpan dinonaktifkan sementara.' : `Sisa tagihan: ${formatRpFull(target?.remaining ?? 0)}. Isi nominal dan minimal salah satu referensi atau bukti.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button>
          {locked && <Button variant="secondary" onClick={() => onRetryDetail(target)}>Muat Ulang</Button>}
          <Button type="submit" form="inv-pay-form" variant="primary" loading={saving} disabled={locked}>Simpan Pembayaran</Button>
        </>
      }
    >
      <form id="inv-pay-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <FormField label="Nominal Bayar (Rp)" type="number" min="0.01" step="any" required disabled={locked} value={form.amount} onChange={onUpdateField('amount')} />
        <FormField label="Tanggal Bayar" type="date" required disabled={locked} value={form.paid_at} onChange={onUpdateField('paid_at')} />
        <FormField label="Referensi Pembayaran" disabled={locked} value={form.payment_ref} onChange={onUpdateField('payment_ref')} placeholder="Contoh: TRF-BCA-202612" />
        <FormField label="Bukti Transfer (URL / Path)" disabled={locked} value={form.proof_path} onChange={onUpdateField('proof_path')} placeholder="Opsional jika referensi diisi" />
        <FormField label="Catatan" disabled={locked} value={form.notes} onChange={onUpdateField('notes')} />
        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}

export function InvoiceCancelModal({ target, busy, customerName, error, onClose, onConfirm }) {
  return (
    <Modal
      open={Boolean(target)} onClose={() => !busy && onClose()} size="sm"
      title={`Batalkan Invoice ${target?.invoice_number || ''}?`}
      description="Aksi ini membatalkan invoice resmi yang sudah terbit dan tidak dapat dibatalkan ulang."
      footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>Kembali</Button><Button variant="danger" loading={busy} onClick={onConfirm}>Ya, Batalkan Invoice</Button></>}
    >
      <div style={{ display: 'grid', gap: 'var(--space-2, 8px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>No. Invoice</span><strong>{target?.invoice_number || '—'}</strong></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Customer</span><strong>{customerName || 'Customer'}</strong></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Total Invoice</span><strong>{target?.brand === 'NOIR' ? `${formatRpThousands(target?.total_amount)} rb (${formatRpFull(target?.total_amount)})` : formatRpFull(target?.total_amount)}</strong></div>
        <div style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>Pastikan belum ada pembayaran yang masuk untuk invoice ini.</div>
        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>{error}</div>}
      </div>
    </Modal>
  )
}
