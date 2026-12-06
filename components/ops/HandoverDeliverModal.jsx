import React from 'react'
import { Button, FormField, Modal } from '../ui'
import { gridStyle } from '../../lib/v2/uiHelpers'
import { fmtQty } from './opsShared'

const boxStyle = {
  background: 'var(--sand-soft)',
  border: '1px solid var(--sand-border)',
  borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-3, 12px)',
  fontSize: 'var(--text-sm, 0.8125rem)',
  display: 'grid',
  gap: '4px'
}
const itemRowStyle = {
  border: '1px solid var(--border-subtle)',
  borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-2, 8px) var(--space-3, 12px)',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(130px, 180px)',
  gap: 'var(--space-2, 8px)',
  alignItems: 'center'
}

export default function HandoverDeliverModal({ targets = [], form, onChange, onQtyChange, onClose, onSubmit, saving, error, projectMap }) {
  const head = targets[0] || null
  const projLabel = head
    ? (head.project_code ? `[${head.project_code}] ${head.project_name || ''}` : (head.project_name || projectMap.get(head.project_id) || 'Proyek'))
    : ''
  const refsLabel = Array.from(new Set(targets.map((t) => t.purchase_ref).filter(Boolean))).join(', ')

  return (
    <Modal
      open={targets.length > 0} onClose={() => !saving && onClose()} size="lg"
      title={`Serahkan ke Proyek — ${targets.length > 1 ? `${targets.length} Item` : (head?.purchase_ref || '')}`}
      description="Langsung tercatat dan terkonfirmasi dalam 1 langkah."
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="deliver-purchase-form" variant="primary" loading={saving}>Serahkan Sekarang</Button></>}
    >
      <form id="deliver-purchase-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={boxStyle}>
          <div><strong>Proyek:</strong> {projLabel}</div>
          <div><strong>Nota Pembelian:</strong> {refsLabel || '—'} ({targets.length} item)</div>
        </div>

        <div style={gridStyle(160)}>
          <FormField label="No. Serah Terima" required value={form.handover_ref} onChange={(e) => onChange('handover_ref', e.target.value)} />
          <FormField label="Diterima Oleh" required value={form.recipient_name} onChange={(e) => onChange('recipient_name', e.target.value)} placeholder="Nama mandor / tukang" />
        </div>

        <div style={{ display: 'grid', gap: 'var(--space-2, 8px)' }}>
          {targets.map((it) => (
            <div key={it.project_purchase_item_id} style={itemRowStyle}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{it.material_name || 'Material'}</div>
                <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
                  {it.purchase_ref} — Maks sisa: {fmtQty(it.qty_remaining)} {it.unit || ''}
                </div>
              </div>
              <FormField
                label={`Qty (${it.unit || 'unit'})`} type="number" min="0.01" max={it.qty_remaining || undefined} step="any" required
                value={form.quantities?.[it.project_purchase_item_id] ?? ''}
                onChange={(e) => onQtyChange(it.project_purchase_item_id, e.target.value)}
              />
            </div>
          ))}
        </div>

        <div style={gridStyle(160)}>
          <FormField label="Bukti Foto / Referensi (Opsional)" value={form.proof_path} onChange={(e) => onChange('proof_path', e.target.value)} placeholder="Opsional — URL atau keterangan" />
          <FormField label="Catatan (Opsional)" value={form.notes} onChange={(e) => onChange('notes', e.target.value)} />
        </div>

        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}
