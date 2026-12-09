import React, { useMemo } from 'react'
import { Button, FormField, MaterialSelect, Modal } from '../ui'
import { gridStyle } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const boxStyle = {
  background: 'var(--sand-soft)',
  border: '1px solid var(--sand-border)',
  borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-3, 12px)',
  display: 'grid',
  gap: '6px',
  fontSize: 'var(--text-sm, 0.8125rem)'
}
const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontVariantNumeric: 'tabular-nums' }
const emptyLine = () => ({ purchase_request_item_id: null, material_id: '', qty: '1', unit_price: '' })
const PAY_OPTIONS = [
  { value: 'UNPAID', label: 'Belum Bayar' },
  { value: 'PARTIAL', label: 'Bayar Sebagian' },
  { value: 'PAID', label: 'Lunas' }
]

export default function PurchaseFormModal({
  open, onClose, onSubmit, saving, prLoading, form, setForm, formError,
  vendors, projects, materials, requests, matPrices, onUpdateForm, onUpdateItem, onSelectPr,
  fixedProject,
}) {
  const { itemsSubtotal, shipping, extra, grandTotal } = useMemo(() => {
    const sub = form.items.reduce((s, it) => s + (Number(it.qty || 0) * Number(it.unit_price || 0)), 0)
    const ship = Number(form.shipping_cost || 0)
    const ext = Number(form.extra_cost || 0)
    return { itemsSubtotal: sub, shipping: ship, extra: ext, grandTotal: sub + ship + ext }
  }, [form.items, form.shipping_cost, form.extra_cost])

  return (
    <Modal
      open={open} onClose={() => !saving && onClose()} size="lg" title="Catat Pembelian Baru"
      description="Isi item dari antrean PR atau pembelian langsung; harga satuan riil wajib diisi manual."
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Tutup</Button><Button type="submit" form="purchase-form" variant="primary" loading={saving} disabled={prLoading}>Simpan Pembelian</Button></>}
    >
      <form id="purchase-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={gridStyle(170)}>
          <FormField label="No. Pembelian" required value={form.purchase_ref} onChange={(e) => onUpdateForm('purchase_ref', e.target.value)} />
          <FormField label="Tanggal" type="date" required value={form.purchase_date} onChange={(e) => onUpdateForm('purchase_date', e.target.value)} />
          <FormField label="Vendor" as="select" required value={form.vendor_id} onChange={(e) => onUpdateForm('vendor_id', e.target.value)} options={[{ value: '', label: 'Pilih vendor...' }, ...vendors.filter((v) => v.is_active !== false).map((v) => ({ value: v.id, label: v.name }))]} />
        </div>

        <div style={gridStyle(170)}>
          <FormField label="Purchase Request (Opsional)" as="select" disabled={prLoading} value={form.purchase_request_id} onChange={(e) => onSelectPr(e.target.value)} options={[{ value: '', label: 'Tanpa PR (Pembelian Langsung)' }, ...requests.map((r) => ({ value: r.id, label: `${r.request_ref} (${r.status})` }))]} />
          {fixedProject ? <FormField label="Proyek" value={fixedProject.name} readOnly /> : <>
            <FormField label="Alokasi" as="select" required disabled={Boolean(form.purchase_request_id)} value={form.allocation_type} onChange={(e) => onUpdateForm('allocation_type', e.target.value)} options={[{ value: 'project', label: 'Proyek' }, { value: 'warehouse_stock', label: 'Stok Gudang' }]} />
            {form.allocation_type === 'project' && (
              <FormField label="Proyek" as="select" required disabled={Boolean(form.purchase_request_id)} value={form.project_id} onChange={(e) => onUpdateForm('project_id', e.target.value)} options={[{ value: '', label: 'Pilih proyek aktif...' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
            )}
          </>}
        </div>

        {prLoading && <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>Memuat item dari Purchase Request...</div>}

        {form.items.map((it, idx) => {
          const refPrice = it.reference_price ?? (it.material_id ? matPrices.get(it.material_id) : null)
          const priceHint = refPrice != null && Number(refPrice) > 0 ? `Acuan: ${formatRpFull(refPrice)}` : undefined
          return (
            <div key={idx} style={{ ...gridStyle(125), alignItems: 'end' }}>
              <MaterialSelect label="Material" required disabled={Boolean(form.purchase_request_id)} materials={materials} value={it.material_id} onChange={(val) => onUpdateItem(idx, 'material_id', val)} />
              <FormField label="Qty" type="number" min={fixedProject ? '0' : '0.01'} max={fixedProject ? undefined : (it.max_qty || undefined)} step="any" required hint={it.max_qty ? `Maks sisa: ${it.max_qty}` : undefined} value={it.qty} onChange={(e) => onUpdateItem(idx, 'qty', e.target.value)} />
              <FormField label="Harga Satuan (Rp)" type="number" min="0" step="any" required placeholder={priceHint || 'Isi harga riil'} hint={priceHint} value={it.unit_price} onChange={(e) => onUpdateItem(idx, 'unit_price', e.target.value)} />
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          )
        })}

        {!form.purchase_request_id && (
          <div><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyLine()] }))}>Tambah Item</Button></div>
        )}

        <div style={gridStyle(160)}>
          <FormField label="Ongkos Kirim" type="number" min="0" value={form.shipping_cost} onChange={(e) => onUpdateForm('shipping_cost', e.target.value)} />
          <FormField label="Biaya Tambahan" type="number" min="0" value={form.extra_cost} onChange={(e) => onUpdateForm('extra_cost', e.target.value)} />
          <FormField label="Status Bayar" as="select" value={form.payment_status || 'UNPAID'} onChange={(e) => onUpdateForm('payment_status', e.target.value)} options={PAY_OPTIONS} />
        </div>

        <FormField label="Link / Ref Struk (Opsional)" value={form.receipt_path || ''} onChange={(e) => onUpdateForm('receipt_path', e.target.value)} placeholder="URL atau nomor referensi struk / nota" />

        <div style={boxStyle} aria-live="polite">
          <div style={rowStyle}><span>Subtotal Item</span><span>{formatRpFull(itemsSubtotal)}</span></div>
          <div style={rowStyle}><span>Ongkos Kirim</span><span>{formatRpFull(shipping)}</span></div>
          <div style={rowStyle}><span>Biaya Lain</span><span>{formatRpFull(extra)}</span></div>
          <div style={{ ...rowStyle, paddingTop: '6px', borderTop: '1px solid var(--sand-border)', fontWeight: 700, fontSize: 'var(--text-base)' }}>
            <span>Grand Total</span>
            <span>{formatRpFull(grandTotal)}</span>
          </div>
        </div>

        <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => onUpdateForm('notes', e.target.value)} />
        {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
      </form>
    </Modal>
  )
}
