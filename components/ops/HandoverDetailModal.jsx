import React, { useMemo } from 'react'
import { Badge, Button, DataTable, Modal } from '../ui'
import { formatRpFull } from '../../lib/format/currency'
import { fmtQty, isHttpUrl } from './opsShared'

export default function HandoverDetailModal({ open, onClose, loading, error, detail, projectMap, materialMap }) {
  const items = Array.isArray(detail?.handover_items) ? detail.handover_items : (Array.isArray(detail?.items) ? detail.items : [])

  const cols = useMemo(() => ([
    {
      key: 'material_id', label: 'Material', primary: true,
      render: (it) => { const m = materialMap.get(it.material_id); return it.material_name || (m ? `${m.name} (${m.unit})` : it.material_id) }
    },
    { key: 'source', label: 'Sumber', render: (it) => (it.project_purchase_item_id ? 'Pembelian Proyek' : 'Stok Gudang') },
    {
      key: 'qty', label: 'Qty', numeric: true,
      render: (it) => { const u = it.unit || materialMap.get(it.material_id)?.unit || ''; return `${fmtQty(it.qty)} ${u}`.trim() }
    },
    {
      key: 'warehouse_unit_cost', label: 'Unit Cost', numeric: true,
      render: (it) => (it.warehouse_unit_cost != null ? formatRpFull(it.warehouse_unit_cost) : '—')
    }
  ]), [materialMap])

  return (
    <Modal
      open={open} onClose={onClose} size="lg"
      title={`Rincian Serah Terima ${detail?.handover_ref || ''}`}
      footer={<Button variant="secondary" onClick={onClose}>Tutup</Button>}
    >
      <div style={{ display: 'grid', gap: 'var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3, 12px)', alignItems: 'center' }}>
          {detail?.confirmed_at ? <Badge status="DISERAHKAN" label="Sudah Diserahkan" /> : <Badge status="MENUNGGU" label="Menunggu Konfirmasi" />}
          <span>Proyek: <strong>{detail?.project_name || projectMap.get(detail?.project_id) || 'Proyek'}</strong></span>
          <span>Penerima: <strong>{detail?.recipient_name || '—'}</strong></span>
        </div>
        {detail?.proof_path && (
          <div style={{ color: 'var(--text-body)', wordBreak: 'break-all' }}>
            Bukti: {isHttpUrl(detail.proof_path)
              ? <a href={detail.proof_path} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>{detail.proof_path}</a>
              : detail.proof_path}
          </div>
        )}
        {detail?.notes && <div style={{ color: 'var(--text-body)' }}>Catatan: {detail.notes}</div>}
        <DataTable ariaLabel="Daftar barang serah terima" columns={cols} rows={items} loading={loading} error={error} emptyMessage="Belum ada rincian barang." />
      </div>
    </Modal>
  )
}
