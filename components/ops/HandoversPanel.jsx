import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/router'
import { Badge, Button, Card, DataTable, FormField, Modal, fetchMaterialsResult } from '../ui'
import { apiFetch, fetchAllPages } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import HandoverDeliverModal from './HandoverDeliverModal'
import HandoverWarehouseForm from './HandoverWarehouseForm'
import HandoverDetailModal from './HandoverDetailModal'
import { ItemPreviewCell, RefErrorBanner, SelectionBar, collectRefError, fmtQty, makeSelectCol, nextSeqRef, useGroupSelection } from './opsShared'

const emptyWhLine = () => ({ material_id: '', qty: '1', warehouse_unit_cost: '0' })
const subStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }
const initWhForm = (rows = [], projects = []) => ({
  handover_ref: nextSeqRef(rows, 'handover_ref', 'HO'), project_id: projects[0]?.id || '', recipient_name: '', proof_path: '', notes: '', items: [emptyWhLine()]
})

export default function HandoversPanel() {
  const router = useRouter()
  const [tab, setTab] = useState('queue')
  const [rows, setRows] = useState([])
  const [pendingItems, setPendingItems] = useState([])
  const [refs, setRefs] = useState({ projects: [], materials: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refError, setRefError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [deliverTargets, setDeliverTargets] = useState([])
  const [deliverForm, setDeliverForm] = useState({ handover_ref: '', recipient_name: '', proof_path: '', notes: '', quantities: {} })
  const [deliverError, setDeliverError] = useState('')
  const [whOpen, setWhOpen] = useState(false)
  const [whForm, setWhForm] = useState(() => initWhForm())
  const [whError, setWhError] = useState('')
  const [saving, setSaving] = useState(false)
  const [detailState, setDetailState] = useState({ open: false, loading: false, error: '', data: null })
  const [detailBusyId, setDetailBusyId] = useState(null)
  const [confirmTarget, setConfirmTarget] = useState(null)
  const [proofPath, setProofPath] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const idemRef = useRef(makeIdemKey()), handledPurchaseRef = useRef(''), detailSeqRef = useRef(0)

  const sel = useGroupSelection(pendingItems, 'project_purchase_item_id', 'project_id')

  const loadMaterials = useCallback(async () => {
    const matRes = await fetchMaterialsResult()
    if (!matRes.ok) setRefError((prev) => [prev, collectRefError([['material', matRes]])].filter(Boolean).join(' '))
    else setRefs((prev) => ({ ...prev, materials: matRes.items }))
  }, [])

  const loadData = useCallback(async () => {
    setLoading(true); setError(''); setRefError('')
    const [qRes, hRes, pRes] = await Promise.all([fetchAllPages('/api/v2/handovers/pending-items'), apiFetch('/api/v2/handovers?limit=200'), apiFetch('/api/v2/projects?status=ACTIVE&limit=200')])
    setLoading(false)
    const hardErr = [!hRes.ok && hRes, !qRes.ok && qRes.status !== 404 && qRes].find(Boolean)
    if (hardErr) setError(hardErr.error?.message || 'Gagal memuat data serah terima.')
    setRefError(collectRefError([['proyek', pRes]]))
    const hRows = listFrom(hRes), pRows = listFrom(pRes)
    setPendingItems(listFrom(qRes)); setRows(hRows); setRefs((prev) => ({ ...prev, projects: pRows }))
    setWhForm((prev) => ({ ...prev, handover_ref: prev.handover_ref || nextSeqRef(hRows, 'handover_ref', 'HO'), project_id: prev.project_id || pRows[0]?.id || '' }))
  }, [])

  useEffect(() => { loadData(); loadMaterials() }, [loadData, loadMaterials])

  const projectMap = useMemo(() => new Map(refs.projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [refs.projects])
  const materialMap = useMemo(() => new Map(refs.materials.map((m) => [m.id, m])), [refs.materials])

  const openDeliverItems = useCallback((list) => {
    if (!list?.length) return
    idemRef.current = makeIdemKey(); setDeliverError(''); setNotice('')
    setDeliverForm({
      handover_ref: nextSeqRef(rows, 'handover_ref', 'HO'), recipient_name: '', proof_path: '', notes: '',
      quantities: Object.fromEntries(list.map((it) => [it.project_purchase_item_id, String(it.qty_remaining ?? 1)]))
    })
    setDeliverTargets(list)
  }, [rows])

  const purchaseQuery = typeof router.query?.purchaseId === 'string' ? router.query.purchaseId : ''
  useEffect(() => {
    if (!router.isReady || loading) return
    if (!purchaseQuery) { handledPurchaseRef.current = ''; return }
    if (handledPurchaseRef.current === purchaseQuery) return
    handledPurchaseRef.current = purchaseQuery
    router.replace('/ops?tab=handovers', undefined, { shallow: true })
    setTab('queue')
    const matching = pendingItems.filter((it) => it.purchase_id === purchaseQuery)
    if (!matching.length) { setNotice('Semua item dari pembelian ini sudah diserahterimakan.'); return }
    sel.setIds(matching.map((it) => it.project_purchase_item_id))
    openDeliverItems(matching)
  }, [router, router.isReady, purchaseQuery, loading, pendingItems, sel, openDeliverItems])

  function openWarehouseModal() {
    idemRef.current = makeIdemKey(); setWhError(''); setNotice('')
    setWhForm(initWhForm(rows, refs.projects))
    setWhOpen(true)
  }

  async function handleDeliverSubmit(e) {
    e.preventDefault()
    if (!deliverTargets.length) return
    if (!deliverForm.handover_ref.trim() || !deliverForm.recipient_name.trim()) { setDeliverError('No. serah terima dan nama penerima wajib diisi.'); return }
    const mappedItems = []
    for (const it of deliverTargets) {
      const qty = Number(deliverForm.quantities?.[it.project_purchase_item_id])
      if (!(qty > 0)) { setDeliverError(`Qty untuk ${it.material_name || 'material'} harus > 0.`); return }
      if (it.qty_remaining != null && qty > Number(it.qty_remaining)) { setDeliverError(`Qty ${it.material_name || 'material'} melebihi sisa (${fmtQty(it.qty_remaining)}).`); return }
      mappedItems.push({ material_id: it.material_id, qty: String(qty), project_purchase_item_id: it.project_purchase_item_id })
    }
    setSaving(true); setDeliverError('')
    const res = await apiFetch('/api/v2/handovers', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        handover_ref: deliverForm.handover_ref.trim(), project_id: deliverTargets[0].project_id,
        recipient_name: deliverForm.recipient_name.trim(), notes: deliverForm.notes.trim() || null,
        auto_confirm: true, ...(deliverForm.proof_path.trim() ? { proof_path: deliverForm.proof_path.trim() } : {}),
        items: mappedItems
      }
    })
    setSaving(false)
    if (!res.ok) { setDeliverError(res.error?.message || 'Gagal mencatat serah terima.'); return }
    idemRef.current = makeIdemKey(); sel.clear(); setNotice(`${deliverForm.handover_ref.trim()} berhasil diserahkan.`); setDeliverTargets([]); await loadData()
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
    setWhOpen(false); setTab('history'); await loadData()
  }

  async function openDetail(row) {
    const seq = ++detailSeqRef.current
    setDetailBusyId(row.id); setDetailState({ open: true, loading: true, error: '', data: row })
    const res = await apiFetch(`/api/v2/handovers/${row.id}`)
    if (seq !== detailSeqRef.current) return
    setDetailBusyId(null)
    if (!res.ok) { setDetailState({ open: true, loading: false, error: res.error?.message || 'Gagal memuat rincian serah terima.', data: row }); return }
    setDetailState({ open: true, loading: false, error: '', data: res.data || row })
  }
  const closeDetail = () => { detailSeqRef.current += 1; setDetailBusyId(null); setDetailState({ open: false, loading: false, error: '', data: null }) }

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
    makeSelectCol({ rowKey: 'project_purchase_item_id', groupKey: 'project_id', sel, disabledTitle: '1 serah terima untuk 1 proyek', itemLabel: (r) => `${r.purchase_ref} ${r.material_name || ''}`.trim() }),
    { key: 'purchase_ref', label: 'Nota / Proyek', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.purchase_ref}</div><div style={subStyle}>{r.project_code ? `[${r.project_code}] ${r.project_name || ''}` : (r.project_name || projectMap.get(r.project_id) || 'Proyek')}</div></div> },
    { key: 'material_name', label: 'Material', truncate: true, maxWidth: '240px', render: (r) => r.material_name || materialMap.get(r.material_id)?.name || 'Material' },
    { key: 'qty_purchased', label: 'Dibeli', numeric: true, render: (r) => `${fmtQty(r.qty_purchased)} ${r.unit || ''}`.trim() },
    { key: 'qty_handed_over', label: 'Diserahkan', numeric: true, render: (r) => `${fmtQty(r.qty_handed_over)} ${r.unit || ''}`.trim() },
    { key: 'qty_remaining', label: 'Sisa', numeric: true, render: (r) => <strong>{`${fmtQty(r.qty_remaining)} ${r.unit || ''}`.trim()}</strong> }
  ]), [projectMap, materialMap, sel])

  const historyCols = useMemo(() => ([
    { key: 'handover_ref', label: 'No. Serah Terima', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.handover_ref}</div><div style={subStyle}>Penerima: {r.recipient_name || '—'}</div></div> },
    { key: 'project_id', label: 'Proyek', render: (r) => r.project_name || projectMap.get(r.project_id) || 'Proyek' },
    { key: 'items_preview', label: 'Item', width: '240px', maxWidth: '260px', mobileFull: true, render: (r) => <ItemPreviewCell row={r} /> },
    { key: 'confirmed_at', label: 'Waktu Konfirmasi', render: (r) => (r.confirmed_at ? new Date(r.confirmed_at).toLocaleString('id-ID') : 'Belum dikonfirmasi') },
    { key: 'status', label: 'Status', render: (r) => (r.confirmed_at ? <Badge status="DISERAHKAN" label="Sudah Diserahkan" /> : <Badge status="MENUNGGU" label="Menunggu Konfirmasi" />) }
  ]), [projectMap])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
      <div role="tablist" aria-label="Mode serah terima" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'queue'} variant={tab === 'queue' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('queue')}>Siap di-HO ({pendingItems.length})</Button>
        <Button role="tab" aria-selected={tab === 'history'} variant={tab === 'history' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('history')}>Riwayat ({rows.length})</Button>
      </div>

      {notice && <div role="status" style={{ background: 'var(--ok-tint)', color: 'var(--ok-ink)', border: '1px solid var(--ok-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-2, 8px) var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.8125rem)' }}>{notice}</div>}
      <RefErrorBanner message={refError} onRetry={loadData} />
      <Card
        title={tab === 'queue' ? 'Siap Diserahterimakan ke Proyek' : 'Riwayat Serah Terima'}
        subtitle={tab === 'queue' ? 'Centang beberapa item dari proyek yang sama atau klik Serahkan per baris.' : 'Catatan serah terima proyek & pengambilan stok gudang.'}
        actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openWarehouseModal}>Ambil dari Gudang</Button>}
      >
        {tab === 'queue' ? (
          <DataTable
            ariaLabel="Antrean serah terima pembelian proyek" columns={queueCols} rows={visibleQueue} rowKey="project_purchase_item_id"
            loading={loading} error={error} onRetry={loadData} searchable searchValue={search} onSearchChange={setSearch}
            searchPlaceholder="Cari nota, proyek, material..." onResetFilters={() => setSearch('')} emptyMessage="Semua item pembelian proyek sudah diserahkan."
            toolbarActions={<SelectionBar count={sel.selected.length} hint="1 serah terima untuk 1 proyek" ctaLabel={`Serahkan Terpilih (${sel.selected.length} item)`} onConfirm={() => openDeliverItems(sel.selected)} onClear={sel.clear} />}
            renderActions={(r) => <Button variant="primary" size="xs" onClick={() => openDeliverItems([r])}>Serahkan</Button>}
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

      <HandoverDeliverModal targets={deliverTargets} form={deliverForm} saving={saving} error={deliverError} projectMap={projectMap} onChange={(k, v) => { idemRef.current = makeIdemKey(); setDeliverForm((p) => ({ ...p, [k]: v })) }} onQtyChange={(id, v) => { idemRef.current = makeIdemKey(); setDeliverForm((p) => ({ ...p, quantities: { ...p.quantities, [id]: v } })) }} onClose={() => setDeliverTargets([])} onSubmit={handleDeliverSubmit} />
      <HandoverWarehouseForm open={whOpen} onClose={() => setWhOpen(false)} form={whForm} setForm={setWhForm} projects={refs.projects} materials={refs.materials} matMap={materialMap} saving={saving} error={whError} onUpdateField={(k, v) => { idemRef.current = makeIdemKey(); setWhForm((p) => ({ ...p, [k]: v })) }} onUpdateItem={updateWhItem} onSubmit={handleWarehouseSubmit} />
      <HandoverDetailModal open={detailState.open} onClose={closeDetail} loading={detailState.loading} error={detailState.error} detail={detailState.data} projectMap={projectMap} materialMap={materialMap} />
      <Modal open={Boolean(confirmTarget)} onClose={() => !confirming && setConfirmTarget(null)} size="sm" title={`Konfirmasi Fisik ${confirmTarget?.handover_ref || ''}`} description={`Penerima: ${confirmTarget?.recipient_name || '—'}. Konfirmasi memotong stok gudang bila bersumber gudang.`} footer={<><Button variant="ghost" onClick={() => setConfirmTarget(null)} disabled={confirming}>Batal</Button><Button type="submit" form="confirm-handover-form" variant="primary" loading={confirming}>Konfirmasi Diterima</Button></>}>
        <form id="confirm-handover-form" onSubmit={handleConfirmDraft}><FormField label="Bukti Foto / Referensi Serah Terima" required value={proofPath} onChange={(e) => { idemRef.current = makeIdemKey(); setProofPath(e.target.value) }} placeholder="URL atau path bukti serah terima" error={confirmError} /></form>
      </Modal>
    </div>
  )
}
