import React from 'react'
import { Button, FormField, Modal } from '../ui'
import { gridStyle } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

export function CompanyOpexModals({
  categories,
  createOpen, saving, form, formError, onCloseCreate, onUpdateField, onSubmitCreate,
  voidTarget, voiding, voidReason, voidError, onCloseVoid, onChangeVoidReason, onSubmitVoid,
}) {
  return (
    <>
      <Modal
        open={createOpen} onClose={() => !saving && onCloseCreate()} size="md" title="Catat Beban Operasional"
        footer={<><Button variant="ghost" onClick={onCloseCreate} disabled={saving}>Batal</Button><Button type="submit" form="opex-form" variant="primary" loading={saving}>Simpan Beban</Button></>}
      >
        <form id="opex-form" onSubmit={onSubmitCreate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(160)}>
            <FormField label="Tanggal" type="date" required value={form.expense_date} onChange={onUpdateField('expense_date')} />
            <FormField label="Kategori" as="select" required value={form.category} onChange={onUpdateField('category')} options={categories.map((c) => ({ value: c.value, label: c.label }))} />
          </div>
          <FormField label="Deskripsi" required value={form.description} onChange={onUpdateField('description')} placeholder="Contoh: Gaji staff / Listrik workshop / Sewa kantor" />
          <div style={gridStyle(160)}>
            <FormField label="Nominal (Rp)" type="number" min="1" step="any" required value={form.amount} onChange={onUpdateField('amount')} />
            <FormField label="Bukti / Referensi (Opsional)" value={form.receipt_path} onChange={onUpdateField('receipt_path')} />
          </div>
          <FormField label="Catatan (Opsional)" as="textarea" rows={2} value={form.notes} onChange={onUpdateField('notes')} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(voidTarget)} onClose={() => !voiding && onCloseVoid()} size="sm" title="Void Beban Operasional"
        description="Beban yang di-void tidak dihitung dalam Total Beban Operasional dan otomatis memperbarui Net Margin."
        footer={<><Button variant="ghost" onClick={onCloseVoid} disabled={voiding}>Batal</Button><Button type="submit" form="opex-void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button></>}
      >
        <form id="opex-void-form" onSubmit={onSubmitVoid} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={{ fontSize: 'var(--text-sm, 0.8125rem)', color: 'var(--text-body)' }}>
            {voidTarget?.description} — <strong>{formatRpFull(voidTarget?.amount)}</strong>
          </div>
          <FormField label="Alasan Void" as="textarea" required rows={3} value={voidReason} onChange={onChangeVoidReason} error={voidError} placeholder="Jelaskan alasan pembatalan beban ini..." />
        </form>
      </Modal>
    </>
  )
}
