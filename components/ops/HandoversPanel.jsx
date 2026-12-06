import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal, fetchAllMaterials } from '../ui'
import { apiFetch, fetchAllPages } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import HandoverDeliverModal from './HandoverDeliverModal'
import HandoverWarehouseForm from './HandoverWarehouseForm'
import HandoverDetailModal from './HandoverDetailModal'

const emptyWhLine = () => ({ material_id: '', qty: '1', warehouse_unit_cost: '0' })
const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')
const subStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }
const fmtItem = (it) => `${it?.material_name || 'Material'} (${fmtQty(it?.qty ?? it?.qty_requested)}${it?.unit ? ` ${it.unit}` : ''})`
function renderItemCell(r) {
  const previews = Array.isArray(r?.items_preview) ? r.items_preview : []
  const count = Number(r?.item_count ?? previews.length)
  const first = previews[0] ? fmtItem(previews[0]) : (r?.items_text || '—')
  const extra = previews[0] && count > 1 ? count - 1 : 0
  return (
    <div title={(r?.items_text || previews.map(fmtItem).join(', ')) || undefined} style={{ display: 'flex', alignItems: 'baseline', gap: '4px', maxWidth: '240px', minWidth: 0 }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{first}</span>
      {extra > 0 && <span style={{ ...subStyle, flexShrink: 0, fontWeight: 500 }}>+{extra} lainnya</span>}
    </div>
  )
}

function nextHoRef(rows) {
  let max = 0
  for (const r of rows) { const m = String(r.handover_ref || '').match(/^HO-(\d{1,5})$/i); if (m) max = Math.max(max, parseInt(m[1], 10)) }
  return `HO-${String(max + 1).padStart(3, '0')}`
}

function initWhForm(rows = [], projects = []) {
  return { handover_ref: nextHoRef(rows), project_id: projects[0]?.id || '', recipient_name: '', proof_path: '', notes: '', items: [emptyWhLine()] }
}

export default function HandoversPanel() {
  const [tab, setTab] = useState('queue')
  const [rows, setRows] = useState([])
  const [pendingItems, setPendingItems] = useState([])
  const [refs, setRefs] = useState({ projects: [], materials: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [deliverTarget, setDeliverTarget] = useState(null)
  const [deliverForm, setDeliverForm] = useState({ handover_ref: '', qty: '', recipient_name: '', proof_path: '', notes: '' })
  const [deliverError, setDeliverError] = useState('')
  const [whForm, setWhForm] = useState(() => initWhForm())
  const [whError, setWhError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: '', data: null })
  const [detailBusyId, setDetailBusyId] = useState(null)
  const [confirmTarget, setConfirmTarget] = useState(null)
  const [proofPath, setProofPath] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [qRes, hRes, pRes, allMaterials] = await Promise.all([
      fetchAllPages('/api/v2/handovers/pending-items'), apiFetch('/api/v2/handovers?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'), fetchAllMaterials()
    ])
    setLoading(false)
    const hardErr = [!hRes.ok && hRes, !qRes.ok && qRes.status !== 404 && qRes].find(Boolean)
    if (hardErr) setError(hardErr.error?.message || 'Gagal memuat data serah terima.')
    const hRows = listFrom(hRes), pRows = listFrom(pRes)
    setPendingItems(listFrom(qRes)); setRows(hRows); setRefs({ projects: pRows, materials: allMaterials })
    setWhForm((prev) => ({ ...prev, handover_ref: prev.handover_ref || nextHoRef(hRows), project_id: prev.project_id || pRows[0]?.id || '' }))
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const projectMap = useMemo(() => new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [refs.projects])
  const materialMap = useMemo(() => new Map(refs.materials.map((m) => [m.id, m])), [refs.materials])

  function openDeliver(item) {
    idemRef.current = makeIdemKey(); setDeliverError(''); setNotice('')
    setDeliverForm({ handover_ref: nextHoRef(rows), qty: String(item.qty_remaining ?? 1), recipient_name: '', proof_path: '', notes: '' })
    setDeliverTarget(item)
  }

  async function handleDeliverSubmit(e) {
    e.preventDefault()
    if (!deliverTarget) return
    const qty = Number(deliverForm.qty)
    if (!deliverForm.handover_ref.trim() || !deliverForm.recipient_name.trim() || qty <= 0) { setDeliverError('No. serah terima, penerima, dan jumlah (> 0) wajib diisi.'); return }
    if (deliverTarget.qty_remaining != null && qty > Number(deliverTarget.qty_remaining)) { setDeliverError(`Jumlah melebihi sisa tersedia (${fmtQty(deliverTarget.qty_remaining)}).`); return }
    setSaving(true); setDeliverError('')
    const res = await apiFetch('/api/v2/handovers', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        handover_ref: deliverForm.handover_ref.trim(), project_id: deliverTarget.project_id,
        recipient_name: deliverForm.recipient_name.trim(), notes: deliverForm.notes.trim() || null,
        auto_confirm: true, ...(deliverForm.proof_path.trim() ? { proof_path: deliverForm.proof_path.trim() } : {}),
        items: [{ material_id: deliverTarget.material_id, qty: String(qty), project_purchase_item_id: deliverTarget.project_purchase_item_id }]
      }
    })
    setSaving(false)
    if (!res.ok) { setDeliverError(res.error?.message || 'Gagal mencatat serah terima.'); return }
    idemRef.current = makeIdemKey(); setNotice(`${deliverForm.handover_ref.trim()} berhasil diserahkan.`); setDeliverTarget(null); await loadData()
  }

  const updateWhItem = (idx, k, v) => {
    idemRef.current = makeIdemKey()
    setWhForm((p) => ({ ...p, items: p.items.map((it, i) => (i !== idx ? it : { ...it, [k]: v, ...(k === 'material_id' ? { warehouse_unit_cost: String(materialMap.get(v)?.reference_price ?? 0) } : {}) })) }))
  }

  async function handleWarehouseSubmit(e) {
    e.preventDefault()
    if (!whForm.handover_ref.trim() || !whForm.project_id || !whForm.recipient_name.trim()) { setWhError('No. serah terima, proyek tujuan, dan nama penerima wajib diisi.'); return }
    const cleanItems = whForm.items.filter((it) => it.material_id && Number(it.qty) > 0)
    if (!cleanItems.length) { setWhError('Pilih minimal 1 material gudang dengan qty > 0.'); return }
    const over = cleanItems.find((it) => Number(it.qty) > Number(materialMap.get(it.material_id)?.current_stock || 0))
    if (over) { setWhError(`Qty melebihi stok gudang tersedia untuk ${materialMap.get(over.material_id)?.name || 'material'}.`); return }
    setSaving(true); setWhError(''); setNotice('')
    const res = await apiFetch('/api/v2/handovers', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        handover_ref: whForm.handover_ref.trim(), project_id: whForm.project_id,
        recipient_name: whForm.recipient_name.trim(), notes: whForm.notes.trim() || null,
        auto_confirm: true, ...(whForm.proof_path.trim() ? { proof_path: whForm.proof_path.trim() } : {}),
        items: cleanItems.map((it) => ({ material_id: it.material_id, qty: String(Number(it.qty)), warehouse_unit_cost: String(Number(it.warehouse_unit_cost || 0)) }))
      }
    })
    setSaving(false)
    if (!res.ok) { setWhError(res.error?.message || 'Gagal mencatat pengambilan dari gudang.'); return }
    idemRef.current = makeIdemKey(); setNotice(`${whForm.handover_ref.trim()} dari gudang berhasil diserahkan.`)
    setWhForm(initWhForm(rows, refs.projects)); setTab('history'); await loadData()
  }

  async function openDetail(row) {
    setDetailBusyId(row.id); setDetailState({ open: true, loading: true, error: '', data: row })
    const res = await apiFetch(`/api/v2/handovers/${row.id}`)
    setDetailBusyId(null)
    if (!res.ok) { setDetailState({ open: true, loading: false, error: res.error?.message || 'Gagal memuat rincian serah terima.', data: row }); return }
    setDetailState({ open: true, loading: false, error: '', data: res.data || row })
  }

  async function handleConfirmDraft(e) {
    e.preventDefault()
    if (!proofPath.trim()) { setConfirmError('Bukti fisik serah terima wajib diisi.'); return }
    setConfirming(true); setConfirmError('')
    const res = await apiFetch(`/api/v2/handovers/${confirmTarget.id}/confirm`, { method: 'POST', idempotencyKey: idemRef.current, body: { proof_path: proofPath.trim() } })
    setConfirming(false)
    if (!res.ok) { setConfirmError(res.error?.message || 'Gagal mengonfirmasi serah terima.'); return }
    idemRef.current = makeIdemKey(); setConfirmTarget(null); await loadData()
  }

  const visibleQueue = useMemo(() => {
    const q = search.trim().toLowerCase()
    return pendingItems.filter((r) => !q || [r.purchase_ref, r.project_code, r.project_name, r.material_name].some((v) => v && String(v).toLowerCase().includes(q)))
  }, [pendingItems, search])

  const visibleHistory = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => ((statusFilter === 'pending' && !r.confirmed_at) || (statusFilter === 'confirmed' && Boolean(r.confirmed_at)) || statusFilter === 'all') && (!q || [r.handover_ref, r.recipient_name, r.project_name || projectMap.get(r.project_id), r.items_text, r.notes].some((v) => v && String(v).toLowerCase().includes(q))))
  }, [rows, statusFilter, search, projectMap])

  const queueCols = useMemo(() => ([
    { key: 'purchase_ref', label: 'Nota / Proyek', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.purchase_ref}</div><div style={subStyle}>{r.project_code ? `[${r.project_code}] ${r.project_name || ''}` : (r.project_name || projectMap.get(r.project_id) || 'Proyek')}</div></div> },
    { key: 'material_name', label: 'Material', truncate: true, maxWidth: '240px', render: (r) => r.material_name || materialMap.get(r.material_id)?.name || 'Material' },
    { key: 'qty_purchased', label: 'Dibeli', numeric: true, render: (r) => `${fmtQty(r.qty_purchased)} ${r.unit || ''}`.trim() },
    { key: 'qty_handed_over', label: 'Diserahkan', numeric: true, render: (r) => `${fmtQty(r.qty_handed_over)} ${r.unit || ''}`.trim() },
    { key: 'qty_remaining', label: 'Sisa', numeric: true, render: (r) => <strong>{`${fmtQty(r.qty_remaining)} ${r.unit || ''}`.trim()}</strong> }
  ]), [projectMap, materialMap])

  const historyCols = useMemo(() => ([
    { key: 'handover_ref', label: 'No. Serah Terima', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.handover_ref}</div><div style={subStyle}>Penerima: {r.recipient_name || '—'}</div></div> },
    { key: 'project_id', label: 'Proyek', render: (r) => r.project_name || projectMap.get(r.project_id) || 'Proyek' },
    { key: 'items_preview', label: 'Item', mobileFull: true, render: renderItemCell },
    { key: 'confirmed_at', label: 'Waktu Konfirmasi', render: (r) => (r.confirmed_at ? new Date(r.confirmed_at).toLocaleString('id-ID') : 'Belum dikonfirmasi') },
    { key: 'status', label: 'Status', render: (r) => (r.confirmed_at ? <Badge status="DISERAHKAN" label="Sudah Diserahkan" /> : <Badge status="MENUNGGU" label="Menunggu Konfirmasi" />) }
  ]), [projectMap])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
      <div role="tablist" aria-label="Mode serah terima" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'queue'} variant={tab === 'queue' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('queue')}>Antrean Pembelian Proyek ({pendingItems.length})</Button>
        <Button role="tab" aria-selected={tab === 'warehouse'} variant={tab === 'warehouse' ? 'primary' : 'secondary'} size="sm" onClick={() => { idemRef.current = makeIdemKey(); setWhForm((p) => ({ ...p, handover_ref: nextHoRef(rows), project_id: p.project_id || refs.projects[0]?.id || '' })); setWhError(''); setTab('warehouse') }}>Ambil dari Gudang</Button>
        <Button role="tab" aria-selected={tab === 'history'} variant={tab === 'history' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('history')}>Riwayat Serah Terima ({rows.length})</Button>
      </div>

      {notice && <div role="status" style={{ background: 'var(--ok-tint)', color: 'var(--ok-ink)', border: '1px solid var(--ok-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-2, 8px) var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>{notice}</div>}

      {tab === 'warehouse' ? (
        <HandoverWarehouseForm
          form={whForm} setForm={setWhForm} projects={refs.projects} materials={refs.materials} matMap={materialMap}
          saving={saving} error={whError} onUpdateField={(k, v) => { idemRef.current = makeIdemKey(); setWhForm((p) => ({ ...p, [k]: v })) }}
          onUpdateItem={updateWhItem} onSubmit={handleWarehouseSubmit}
        />
      ) : (
        <Card
          title={tab === 'queue' ? 'Antrean Item Pembelian Proyek' : 'Riwayat Serah Terima'}
          subtitle={tab === 'queue' ? 'Klik Serahkan pada barang pembelian proyek; langsung tercatat dan terkonfirmasi 1 langkah.' : 'Catatan serah terima proyek & pengambilan stok gudang.'}
          actions={tab === 'queue' ? <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setTab('warehouse')}>Ambil dari Gudang</Button> : null}
        >
          {tab === 'queue' ? (
            <DataTable
              ariaLabel="Antrean serah terima pembelian proyek" columns={queueCols} rows={visibleQueue} rowKey="project_purchase_item_id"
              loading={loading} error={error} onRetry={loadData} searchable searchValue={search} onSearchChange={setSearch}
              searchPlaceholder="Cari nota, proyek, material..." onResetFilters={() => setSearch('')} emptyMessage="Semua item pembelian proyek sudah diserahkan."
              renderActions={(r) => <Button variant="primary" size="xs" onClick={() => openDeliver(r)}>Serahkan</Button>}
            />
          ) : (
            <DataTable
              ariaLabel="Tabel riwayat serah terima" columns={historyCols} rows={visibleHistory} loading={loading} error={error} onRetry={loadData}
              searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari no. serah terima, penerima, proyek, item..."
              filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'pending', label: 'Menunggu', count: rows.filter((r) => !r.confirmed_at).length }, { key: 'confirmed', label: 'Sudah Diserahkan', count: rows.filter((r) => Boolean(r.confirmed_at)).length }]}
              activeFilter={statusFilter} onFilterChange={setStatusFilter} onResetFilters={() => { setSearch(''); setStatusFilter('all') }} emptyMessage="Belum ada catatan serah terima."
              renderActions={(r) => (
                <>
                  <Button variant="secondary" size="xs" loading={detailBusyId === r.id} onClick={() => openDetail(r)}>Rincian</Button>
                  {!r.confirmed_at && <Button variant="primary" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setConfirmTarget(r); setProofPath(r.proof_path || ''); setConfirmError('') }}>Konfirmasi</Button>}
                </>
              )}
            />
          )}
        </Card>
      )}

      <HandoverDeliverModal target={deliverTarget} form={deliverForm} saving={saving} error={deliverError} projectMap={projectMap} onChange={(k, v) => { idemRef.current = makeIdemKey(); setDeliverForm((p) => ({ ...p, [k]: v })) }} onClose={() => setDeliverTarget(null)} onSubmit={handleDeliverSubmit} />
      <HandoverDetailModal open={detailState.open} onClose={() => setDetailState({ open: false, loading: false, error: '', data: null })} loading={detailState.loading} error={detailState.error} detail={detailState.data} projectMap={projectMap} materialMap={materialMap} />
      <Modal open={Boolean(confirmTarget)} onClose={() => !confirming && setConfirmTarget(null)} size="sm" title={`Konfirmasi Fisik ${confirmTarget?.handover_ref || ''}`} description={`Penerima: ${confirmTarget?.recipient_name || '—'}. Konfirmasi memotong stok gudang bila bersumber gudang.`} footer={<><Button variant="ghost" onClick={() => setConfirmTarget(null)} disabled={confirming}>Batal</Button><Button type="submit" form="confirm-handover-form" variant="primary" loading={confirming}>Konfirmasi Diterima</Button></>}>
        <form id="confirm-handover-form" onSubmit={handleConfirmDraft}><FormField label="Bukti Foto / Referensi Serah Terima" required value={proofPath} onChange={(e) => { idemRef.current = makeIdemKey(); setProofPath(e.target.value) }} placeholder="URL atau path bukti serah terima" error={confirmError} /></form>
      </Modal>
    </div>
  )
}
