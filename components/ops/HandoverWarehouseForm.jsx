import React, { useEffect, useMemo, useState } from 'react'
import { Button, FormField, MaterialSelect, Modal } from '../ui'
import { gridStyle } from '../../lib/v2/uiHelpers'
import { fmtQty } from './opsShared'

const emptyWhLine = () => ({ material_id: '', qty: '1', warehouse_unit_cost: '0' })

export default function HandoverWarehouseForm({
  open, onClose, form, setForm, projects, materials, matMap, saving, error, onUpdateField, onUpdateItem, onSubmit,
}) {
  const [showUnitCost, setShowUnitCost] = useState(false)
  const stockedMaterials = useMemo(() => materials.filter((m) => Number(m.current_stock || 0) > 0), [materials])

  useEffect(() => { if (open) setShowUnitCost(false) }, [open])

  return (
    <Modal
      open={open} onClose={() => !saving && onClose()} size="lg"
      title="Ambil Material dari Gudang"
      description="Hanya menampilkan material berstok > 0; langsung tercatat & mengurangi stok dalam 1 langkah."
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="warehouse-handover-form" variant="primary" loading={saving} disabled={stockedMaterials.length === 0}>Serahkan dari Gudang</Button></>}
    >
      <form id="warehouse-handover-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={gridStyle(180)}>
          <FormField label="No. Serah Terima" required value={form.handover_ref} onChange={(e) => onUpdateField('handover_ref', e.target.value)} />
          <FormField
            label="Proyek Tujuan" as="select" required value={form.project_id} onChange={(e) => onUpdateField('project_id', e.target.value)}
            options={[{ value: '', label: 'Pilih proyek aktif...' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]}
          />
          <FormField label="Diterima Oleh" required value={form.recipient_name} onChange={(e) => onUpdateField('recipient_name', e.target.value)} placeholder="Nama mandor / tukang" />
        </div>

        {form.items.map((it, idx) => {
          const mat = it.material_id ? matMap.get(it.material_id) : null
          const stockMax = mat ? Number(mat.current_stock || 0) : undefined
          return (
            <div key={idx} style={{ ...gridStyle(150), alignItems: 'end' }}>
              <MaterialSelect label="Material Gudang (Stok > 0)" required materials={stockedMaterials} value={it.material_id} onChange={(val) => onUpdateItem(idx, 'material_id', val)} />
              <FormField
                label="Qty" type="number" min="0.01" max={stockMax} step="any" required
                hint={mat ? `Stok: ${fmtQty(mat.current_stock)} ${mat.unit || ''}` : undefined}
                value={it.qty} onChange={(e) => onUpdateItem(idx, 'qty', e.target.value)}
              />
              {showUnitCost && (
                <FormField label="Unit Cost Gudang (Rp)" type="number" min="0" step="any" required value={it.warehouse_unit_cost} onChange={(e) => onUpdateItem(idx, 'warehouse_unit_cost', e.target.value)} />
              )}
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          )
        })}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)', alignItems: 'center' }}>
          <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyWhLine()] }))}>Tambah Barang</Button>
          <Button variant="ghost" size="xs" onClick={() => setShowUnitCost((v) => !v)}>{showUnitCost ? 'Sembunyikan harga satuan' : 'Ubah harga satuan'}</Button>
          {stockedMaterials.length === 0 && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--warn-ink)' }}>Tidak ada material dengan stok gudang positif.</span>}
        </div>

        <div style={gridStyle(180)}>
          <FormField label="Bukti Foto / Referensi (Opsional)" value={form.proof_path} onChange={(e) => onUpdateField('proof_path', e.target.value)} placeholder="Opsional — URL atau keterangan" />
          <FormField label="Catatan (Opsional)" value={form.notes} onChange={(e) => onUpdateField('notes', e.target.value)} />
        </div>

        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}
