import React, { useEffect, useRef, useState } from 'react'
import { Button, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { makeIdemKey } from '../../lib/v2/uiHelpers'

const PAYMENT_OPTIONS = [
  { value: 'UNPAID', label: 'Belum Bayar (UNPAID)' },
  { value: 'PARTIAL', label: 'Bayar Sebagian (PARTIAL)' },
  { value: 'PAID', label: 'Lunas (PAID)' }
]

export default function PurchasePaymentModal({ target, onClose, onSaved, vendorName }) {
  const [paymentStatus, setPaymentStatus] = useState('UNPAID')
  const [receiptPath, setReceiptPath] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const idemRef = useRef(makeIdemKey())

  useEffect(() => {
    if (!target) return
    idemRef.current = makeIdemKey()
    setPaymentStatus(target.payment_status || 'UNPAID')
    setReceiptPath(target.receipt_path || '')
    setNotes(target.notes || '')
    setError('')
  }, [target])

  const onField = (setter) => (e) => {
    idemRef.current = makeIdemKey()
    setter(e.target.value)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!target) return
    setSaving(true); setError('')
    const body = { payment_status: paymentStatus }
    if (receiptPath.trim() || target.receipt_path) body.receipt_path = receiptPath.trim() || null
    if (notes.trim() || target.notes) body.notes = notes.trim() || null
    const res = await apiFetch(`/api/v2/purchases/${target.id}/payment`, {
      method: 'PATCH', idempotencyKey: idemRef.current, body
    })
    setSaving(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal memperbarui status pembayaran.'); return }
    idemRef.current = makeIdemKey()
    onClose()
    await onSaved?.()
  }

  const desc = [vendorName && `Vendor: ${vendorName}`, target?.purchase_date && `Tanggal: ${target.purchase_date}`].filter(Boolean).join(' — ')

  return (
    <Modal
      open={Boolean(target)} onClose={() => !saving && onClose()} size="sm"
      title={`Status Pembayaran ${target?.purchase_ref || ''}`}
      description={desc || 'Perbarui status pembayaran nota pembelian ini.'}
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="purchase-payment-form" variant="primary" loading={saving}>Simpan Status</Button></>}
    >
      <form id="purchase-payment-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <FormField label="Status Pembayaran" as="select" required value={paymentStatus} onChange={onField(setPaymentStatus)} options={PAYMENT_OPTIONS} />
        <FormField label="Link / Ref Bukti Bayar" value={receiptPath} onChange={onField(setReceiptPath)} placeholder="URL atau nomor referensi bukti bayar (opsional)" />
        <FormField label="Catatan" as="textarea" rows={2} value={notes} onChange={onField(setNotes)} placeholder="Catatan pembayaran (opsional)" />
        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}
