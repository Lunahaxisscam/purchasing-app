import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, FormField, MaterialSelect, Modal } from '../ui'
import { apiFetch, fetchAllPages, fetchMaterialsResult, todayWib } from '../../lib/v2/clientAuth'
import { gridStyle, makeIdemKey } from '../../lib/v2/uiHelpers'
import PurchaseFormModal from './PurchaseFormModal'
import { exceedsQty, isDecimal, isPositiveQty, recapQty, receiptDraftItems, remainingPurchaseItems } from './materialRecapValues'
import styles from './MaterialRecapPanel.module.css'

const api = '/api/v2'
const newRequestItem = () => ({ key: makeIdemKey(), material_id: '', qty: '', notes: '' })
const newPurchaseItem = () => ({ material_id: '', qty: '1', unit_price: '' })
const displayProject = (project) => `${project.code} — ${project.name}`

export function MaterialRecapForm({ project, action, onClose, onSaved }) {
  const { kind, record, itemId } = action
  const [masters, setMasters] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)
  const previous = useRef(null)
  const needsMasters = kind === 'request' || kind === 'purchase'

  useEffect(() => {
    if (!needsMasters) return
    let active = true
    Promise.all([fetchAllPages(`${api}/vendors`), fetchMaterialsResult()]).then(([vendors, materials]) => {
      if (!active) return
      if (!vendors.ok || !materials.ok) {
        setLoadError((!vendors.ok ? vendors.error : materials.error)?.message || 'Daftar master tidak dapat dimuat.')
        return
      }
      setMasters({ vendors: vendors.data.items, materials: materials.items })
    })
    return () => { active = false }
  }, [needsMasters, attempt])

  async function save(path, method, body, message) {
    if (inFlight.current) return
    const signature = JSON.stringify([path, method, body])
    if (previous.current?.signature !== signature) previous.current = { signature, key: makeIdemKey() }
    inFlight.current = true
    setSaving(true)
    setError('')
    const result = await apiFetch(`${api}${path}`, { method, body, idempotencyKey: previous.current.key })
    inFlight.current = false
    setSaving(false)
    if (!result.ok) { setError(result.error.message); return }
    onSaved(message)
  }

  if (needsMasters && !masters) return (
    <Modal open onClose={onClose} title="Daftar master" footer={<Button onClick={onClose}>Tutup</Button>}>
      {loadError ? <div className={styles.stack}><p role="alert" className={styles.error}>{loadError}</p>
        <Button onClick={() => { setLoadError(''); setAttempt((value) => value + 1) }}>Coba lagi</Button></div>
        : <p role="status">Memuat supplier dan material…</p>}
    </Modal>
  )

  const props = { project, record, itemId, masters, saving, error, setError, save, onClose: () => { if (!inFlight.current) onClose() } }
  if (kind === 'request') return <RequestForm {...props} />
  if (kind === 'purchase') return <PurchaseForm {...props} />
  if (kind === 'handover') return <HandoverForm {...props} />
  return <CancelRequestForm {...props} />
}

function TransactionDialog({ formId, title, description, submit, disabled, onClose, saving, children }) {
  return <Modal open size="lg" title={title} description={description} onClose={onClose}
    footer={<><Button disabled={saving} onClick={onClose}>Tutup</Button>
      <Button variant={formId === 'recap-cancel-request' ? 'danger' : 'primary'} type="submit" form={formId} loading={saving} disabled={disabled}>{submit}</Button></>}>
    {children}
  </Modal>
}

function FormError({ error }) {
  return error ? <p className={styles.error} role="alert">{error}</p> : null
}

function RequestForm({ project, record, masters, saving, error, setError, save, onClose }) {
  const [ref, setRef] = useState(record?.request_ref || '')
  const [vendor, setVendor] = useState(record?.vendor_id || '')
  const [notes, setNotes] = useState(record?.notes || '')
  const [items, setItems] = useState(() => record?.items.map((item) => ({ ...item, key: item.id, qty: item.qty_requested })) || [newRequestItem()])
  const vendorOptions = masters.vendors.filter((entry) => entry.is_active || entry.id === record?.vendor_id)
  const materialIds = useMemo(() => new Set(masters.materials.map((entry) => entry.id)), [masters.materials])
  function updateItem(key, patch) {
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item))
  }
  function submit(event) {
    event.preventDefault()
    if (!ref.trim() || (!record && !vendor)) { setError('Isi nomor PR dan pilih supplier.'); return }
    if (items.some((item) => !materialIds.has(item.material_id) || !isPositiveQty(item.qty))) {
      setError('Pilih material dari master dan isi qty di atas 0 untuk setiap barang.'); return
    }
    const body = { notes: notes.trim() || null, items: items.map((item) => ({ material_id: item.material_id, qty: item.qty, notes: item.notes?.trim() || null })) }
    if (!record || vendor !== (record.vendor_id || '')) body.vendor_id = vendor || null
    if (!record) Object.assign(body, { request_ref: ref.trim(), project_id: project.id })
    save(record ? `/purchase-requests/${record.id}` : '/purchase-requests', record ? 'PATCH' : 'POST', body,
      record ? 'Purchase Request diperbarui.' : 'Purchase Request ditambahkan.')
  }
  return <TransactionDialog formId="recap-request" title={record ? 'Edit Purchase Request' : 'Tambah Purchase Request'}
    description="Tanggal PR mengikuti waktu pencatatan." submit={record ? 'Simpan perubahan' : 'Simpan PR'} onClose={onClose} saving={saving}>
    <form id="recap-request" className={styles.stack} onSubmit={submit}>
      <div style={gridStyle(170)}>
        <FormField label="Proyek" value={displayProject(project)} readOnly />
        <FormField label="No. PR" value={ref} required readOnly={Boolean(record)} onChange={(e) => setRef(e.target.value)} />
        <FormField label="Supplier" as="select" required={!record} value={vendor} onChange={(e) => setVendor(e.target.value)}
          options={[{ value: '', label: record ? 'Tanpa supplier' : 'Pilih supplier…' }, ...vendorOptions.map((entry) => ({ value: entry.id, label: entry.is_active ? entry.name : `${entry.name} (nonaktif)` }))]} />
      </div>
      {items.map((item, index) => <fieldset key={item.key} className={styles.itemFields}>
        <legend>Barang {index + 1}</legend>
        <div style={gridStyle(145)}>
          <MaterialSelect label={`Material ${index + 1}`} required materials={masters.materials} value={item.material_id}
            onChange={(value) => updateItem(item.key, { material_id: value })} />
          <FormField label={`Qty barang ${index + 1}`} type="number" min="0" step="any" required value={item.qty} onChange={(e) => updateItem(item.key, { qty: e.target.value })} />
        </div>
        <FormField label={`Catatan barang ${index + 1}`} value={item.notes || ''} onChange={(e) => updateItem(item.key, { notes: e.target.value })} />
        {items.length > 1 && <div><Button size="sm" variant="ghost" onClick={() => setItems((all) => all.filter((entry) => entry.key !== item.key))}>Hapus barang {index + 1}</Button></div>}
      </fieldset>)}
      <div><Button size="sm" leftIcon="plus" disabled={items.length >= 200} onClick={() => setItems((all) => [...all, newRequestItem()])}>Tambah barang</Button></div>
      <FormField label="Catatan PR" as="textarea" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <FormError error={error} />
    </form>
  </TransactionDialog>
}

function PurchaseForm({ project, record, itemId, masters, saving, error, setError, save, onClose }) {
  const requests = useMemo(() => project.requests.filter((entry) => ['OPEN', 'PARTIAL'].includes(entry.status) &&
    entry.items.some((item) => isPositiveQty(item.qty_remaining))), [project.requests])
  const matPrices = useMemo(() => new Map(masters.materials.map((item) => [item.id, item.reference_price])), [masters.materials])
  function fromRequest(request, seedItem) {
    return request?.items.filter((item) => (!seedItem || item.id === seedItem) && isPositiveQty(item.qty_remaining)).map((item) => ({
      purchase_request_item_id: item.id, material_id: item.material_id, qty: item.qty_remaining,
      max_qty: item.qty_remaining, unit_price: '',
    })) || [newPurchaseItem()]
  }
  const availableVendor = (id) => masters.vendors.some((entry) => entry.id === id && entry.is_active)
  const preferredVendor = (request) => availableVendor(request?.vendor_id) ? request.vendor_id : ''
  const [form, setForm] = useState(() => ({ purchase_ref: '', purchase_date: todayWib(), vendor_id: preferredVendor(record),
    project_id: project.id, allocation_type: 'project', purchase_request_id: record?.id || '', payment_status: 'UNPAID',
    shipping_cost: '0', extra_cost: '0', receipt_path: '', notes: '', items: fromRequest(record, itemId) }))
  function selectRequest(id) {
    const request = requests.find((entry) => entry.id === id)
    setForm((current) => ({ ...current, purchase_request_id: id, vendor_id: preferredVendor(request) || current.vendor_id, items: fromRequest(request) }))
  }
  function submit(event) {
    event.preventDefault()
    if (!form.purchase_ref.trim() || !form.purchase_date || !availableVendor(form.vendor_id)) { setError('Isi nomor nota, tanggal, dan supplier aktif.'); return }
    if (!form.items.length || form.items.some((item) => !matPrices.has(item.material_id) || !isPositiveQty(item.qty) || !isDecimal(item.unit_price))) {
      setError('Setiap barang harus memiliki material, qty di atas 0, dan harga satuan aktual.'); return
    }
    if (form.items.some((item) => item.max_qty && exceedsQty(item.qty, item.max_qty))) { setError('Qty pembelian tidak boleh melebihi sisa PR.'); return }
    if (![form.shipping_cost || '0', form.extra_cost || '0'].every(isDecimal)) { setError('Ongkos kirim dan biaya tambahan harus berupa desimal nonnegatif.'); return }
    save('/purchases', 'POST', {
      ...form, purchase_ref: form.purchase_ref.trim(), purchase_request_id: form.purchase_request_id || null,
      receipt_path: form.receipt_path.trim() || null, notes: form.notes.trim() || null,
      shipping_cost: form.shipping_cost || '0', extra_cost: form.extra_cost || '0',
      items: form.items.map(({ material_id, qty, unit_price, purchase_request_item_id }) => ({ material_id, qty, unit_price, purchase_request_item_id })),
    }, 'Pembelian dicatat.')
  }
  return <PurchaseFormModal open onClose={onClose} onSubmit={submit} saving={saving}
    form={form} setForm={setForm} formError={error} fixedProject={{ name: displayProject(project) }}
    vendors={masters.vendors} materials={masters.materials} requests={requests} matPrices={matPrices}
    onSelectPr={selectRequest} onUpdateForm={(key, value) => setForm((current) => ({ ...current, [key]: value }))}
    onUpdateItem={(index, key, value) => setForm((current) => ({ ...current, items: current.items.map((item, i) => i === index ? { ...item, [key]: value } : item) }))} />
}

function HandoverForm({ project, record, saving, error, setError, save, onClose }) {
  const [noteId, setNoteId] = useState(record?.id || '')
  const [ref, setRef] = useState('')
  const [recipient, setRecipient] = useState('')
  const [notes, setNotes] = useState('')
  const [quantities, setQuantities] = useState({})
  const eligible = project.purchases.filter((purchase) => remainingPurchaseItems(purchase).length > 0)
  const source = eligible.find((purchase) => purchase.id === noteId)
  const items = remainingPurchaseItems(source)
  function submit(event) {
    event.preventDefault()
    if (!ref.trim() || !recipient.trim() || !source) { setError('Isi nomor, penerima, dan pilih nota yang masih memiliki sisa.'); return }
    let lines
    try { lines = receiptDraftItems(source, quantities) } catch (err) { setError(err.message); return }
    if (!lines.length || lines.length > 200) { setError('Isi qty untuk 1–200 barang dari nota.'); return }
    save('/handovers', 'POST', { project_id: project.id, handover_ref: ref.trim(), recipient_name: recipient.trim(),
      notes: notes.trim() || null, items: lines, auto_confirm: false }, 'Draf disimpan. Konfirmasi penerimaan dari menu Serah Terima.')
  }
  return <TransactionDialog formId="recap-handover" title="Tambah Serah Terima" description="Draf tidak menambah qty diterima. Konfirmasi penerimaan dari menu Serah Terima."
    submit="Simpan draf" onClose={onClose} saving={saving} disabled={!source}>
    <form id="recap-handover" className={styles.stack} onSubmit={submit}>
      <div style={gridStyle(170)}>
        <FormField label="Proyek" value={displayProject(project)} readOnly />
        <FormField label="No. Serah Terima" value={ref} required onChange={(e) => setRef(e.target.value)} />
        <FormField label="No. Nota" as="select" value={noteId} required disabled={!eligible.length}
          options={[{ value: '', label: 'Pilih nota…' }, ...eligible.map((entry) => ({ value: entry.id, label: `${entry.purchase_ref} — ${entry.supplier}` }))]}
          onChange={(e) => { setNoteId(e.target.value); setQuantities({}); setError('') }} />
        <FormField label="Penerima" value={recipient} required onChange={(e) => setRecipient(e.target.value)} />
      </div>
      {!eligible.length ? <p>Tidak ada nota dengan sisa penerimaan.</p> : !source ? <p>Pilih nota untuk melihat barang yang masih bisa diserahkan.</p> : <fieldset className={styles.itemFields}>
        <legend>Barang pada nota</legend>
        <p className={styles.muted}>Isi qty hanya untuk barang yang diserahkan.</p>
        {items.map((item) => <FormField key={item.id} label={`${item.material_name} (${item.unit})`} type="number" min="0" step="any"
          hint={`Sisa: ${recapQty(item.qty_remaining)} ${item.unit}`} value={quantities[item.id] ?? ''}
          onChange={(e) => setQuantities((current) => ({ ...current, [item.id]: e.target.value }))} />)}
      </fieldset>}
      <FormField label="Catatan" value={notes} as="textarea" rows={2} onChange={(e) => setNotes(e.target.value)} />
      <FormError error={error} />
    </form>
  </TransactionDialog>
}

function CancelRequestForm({ record, error, setError, saving, save, onClose }) {
  const [reason, setReason] = useState('')
  function submit(event) {
    event.preventDefault()
    if (!reason.trim()) { setError('Isi alasan pembatalan.'); return }
    save(`/purchase-requests/${record.id}/cancel`, 'POST', { reason: reason.trim() }, 'Purchase Request dibatalkan.')
  }
  return <TransactionDialog formId="recap-cancel-request" title={`Batalkan ${record.request_ref}?`}
    description="PR yang dibatalkan tetap tampil dalam riwayat." submit="Batalkan PR" onClose={onClose} saving={saving}>
    <form id="recap-cancel-request" className={styles.stack} onSubmit={submit}>
      <FormField label="Alasan pembatalan" required as="textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
      <FormError error={error} />
    </form>
  </TransactionDialog>
}
