import React from 'react'
import { Button, FormField, Modal } from '../ui'
import { gridStyle } from '../../lib/v2/uiHelpers'

const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')
const infoBoxStyle = {
  background: 'var(--sand-soft)',
  border: '1px solid var(--sand-border)',
  borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-3, 12px)',
  fontSize: 'var(--text-sm, 0.8125rem)',
  display: 'grid',
  gap: '4px'
}

export default function HandoverDeliverModal({ target, form, onChange, onClose, onSubmit, saving, error, projectMap }) {
  const projLabel = target
    ? (target.project_code ? `[${target.project_code}] ${target.project_name || ''}` : (target.project_name || projectMap.get(target.project_id) || 'Proyek'))
    : ''

  return (
    <Modal
      open={Boolean(target)} onClose={() => !saving && onClose()} size="md"
      title={`Serahkan ke Proyek — ${target?.purchase_ref || ''}`}
      description="Langsung tercatat dan terkonfirmasi dalam 1 langkah."
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="deliver-purchase-form" variant="primary" loading={saving}>Serahkan Sekarang</Button></>}
    >
      <form id="deliver-purchase-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={infoBoxStyle}>
          <div><strong>Proyek:</strong> {projLabel}</div>
          <div><strong>Material:</strong> {target?.material_name || 'Material'} ({target?.unit || 'unit'})</div>
          <div><strong>Sisa belum diserahkan:</strong> {fmtQty(target?.qty_remaining)} {target?.unit || ''}</div>
        </div>

        <div style={gridStyle(160)}>
          <FormField label="No. Serah Terima" required value={form.handover_ref} onChange={(e) => onChange('handover_ref', e.target.value)} />
          <FormField
            label="Jumlah Diserahkan" type="number" min="0.01" max={target?.qty_remaining || undefined} step="any" required
            hint={target?.qty_remaining != null ? `Maks sisa: ${fmtQty(target.qty_remaining)} ${target.unit || ''}` : undefined}
            value={form.qty} onChange={(e) => onChange('qty', e.target.value)}
          />
        </div>

        <div style={gridStyle(160)}>
          <FormField label="Diterima Oleh" required value={form.recipient_name} onChange={(e) => onChange('recipient_name', e.target.value)} placeholder="Nama mandor / tukang" />
          <FormField label="Bukti Foto / Referensi (Opsional)" value={form.proof_path} onChange={(e) => onChange('proof_path', e.target.value)} placeholder="Opsional — URL atau keterangan" />
        </div>

        <FormField label="Catatan (Opsional)" as="textarea" rows={2} value={form.notes} onChange={(e) => onChange('notes', e.target.value)} />
        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}
