import React, { useEffect, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, Icon, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { cleanProjectName } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'
import { MaterialRecapForm } from './MaterialRecapForms'
import { isPositiveQty, partitionPurchases, partitionRequestRows, recapQty, receiptStatus, remainingPurchaseItems } from './materialRecapValues'
import styles from './MaterialRecapPanel.module.css'

const path = '/api/v2/ops/material-recap'
const labels = { OPEN: 'Terbuka', PARTIAL: 'Dibeli sebagian', FULFILLED: 'Terpenuhi', CANCELLED: 'Batal' }
const dateDisplay = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' })
const date = (value) => value ? dateDisplay.format(new Date(value)) : '—'
const money = (value) => value == null ? '—' : formatRpFull(value)
const qty = (value, unit) => value == null ? '—' : `${recapQty(value)}${unit ? ` ${unit}` : ''}`
const projectName = (project) => cleanProjectName(project.code, project.name)
const stageTitle = { request: 'Purchase Request', purchase: 'Pembelian', handover: 'Serah Terima' }
const statusBadge = ([status, label]) => <Badge status={status} label={label} />
const requestBadge = (row) => statusBadge([row.status, labels[row.status]])
const handoverBadge = (row) => statusBadge(row.confirmed_at ? ['CONFIRMED', 'Sudah ke Tukang'] : ['DRAFT', 'Di-hold Admin / Gudang'])

function Meta({ fields }) {
  return <dl className={styles.meta}>{fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>
}

function DocumentButton({ children, onClick, label }) {
  return <Button variant="ghost" size="sm" className={styles.docButton} aria-label={label} aria-haspopup="dialog" onClick={onClick}>{children}</Button>
}

function DocumentDetail({ document, project, onClose, openDocument }) {
  const { kind, record } = document
  let fields, columns
  const common = [['Proyek', `${project.code} — ${projectName(project)}`]]
  const material = { key: 'material_name', label: 'Nama Barang', primary: true }
  const unit = { key: 'unit', label: 'Satuan' }
  const quantity = (key, label) => ({ key, label, numeric: true, render: (row) => recapQty(row[key]) })
  const purchaseLink = (id, ref) => {
    const purchase = project.purchases.find((entry) => entry.id === id)
    return purchase ? <DocumentButton onClick={() => openDocument('purchase', purchase)}>{ref}</DocumentButton> : ref || '—'
  }
  if (kind === 'request') {
    fields = [...common, ['Tanggal PR', date(record.created_at)], ['Supplier', record.supplier], ['Status', requestBadge(record)]]
    columns = [material, unit, quantity('qty_requested', 'Diminta'), quantity('qty_purchased', 'Dibeli'), quantity('qty_remaining', 'Sisa PR'),
      { key: 'estimated_total', label: 'Estimasi Total', numeric: true, render: (row) => money(row.estimated_total) }, { key: 'notes', label: 'Catatan barang' }]
  } else if (kind === 'purchase') {
    fields = [...common, ['Tanggal Beli', date(record.purchase_date)], ['Supplier', record.supplier], ['No. PR', record.request_ref],
      ['Total Aktual', record.finalized_at && !record.voided_at ? money(record.total_amount) : '—'], ['Status Terima', statusBadge(receiptStatus(record))]]
    columns = [material, unit, quantity('qty_purchased', 'Qty Dibeli'), quantity('qty_received', 'Diterima Kumulatif'), quantity('qty_remaining', 'Sisa')]
  } else {
    fields = [...common, ['Tanggal Serah Terima', date(record.confirmed_at || record.created_at)], ['Penerima', record.recipient_name], ['Status Dokumen', handoverBadge(record)]]
    columns = [material, { key: 'purchase_ref', label: 'No. Nota', render: (row) => purchaseLink(row.purchase_id, row.purchase_ref) }, unit,
      quantity('qty_purchased', 'Qty Dibeli'), quantity('qty_handoff', 'Qty pada Dokumen Ini'), quantity('qty_received', 'Diterima Kumulatif'), quantity('qty_remaining', 'Sisa')]
  }
  const ref = record.request_ref || record.purchase_ref || record.handover_ref
  return <Modal open onClose={onClose} size="xl" title={ref} description={stageTitle[kind]}
    footer={<Button onClick={onClose}>Tutup</Button>}>
    <div className={styles.stack}>
      <Meta fields={fields} />
      {record.notes && <p>Catatan: {record.notes}</p>}
      <DataTable columns={columns} rows={record.items} ariaLabel={`Barang pada ${ref}`} emptyMessage="Tidak ada barang pada dokumen ini." />
      {kind === 'handover' && <p className={styles.muted}>Kumulatif dan sisa dihitung sampai waktu dokumen ini. Hanya serah terima terkonfirmasi yang dihitung.</p>}
    </div>
  </Modal>
}

function History({ project, openDocument, openAction }) {
  const [showDonePr, setShowDonePr] = useState(false)
  const [showDonePur, setShowDonePur] = useState(false)
  const active = project.status === 'ACTIVE'
  const prSplit = partitionRequestRows(project.requests)
  const purSplit = partitionPurchases(project.purchases, project.handovers)
  const requestColumns = [
    { key: 'request_ref', label: 'No. PR', render: ({ record, item }) => <DocumentButton label={`Buka ${record.request_ref}${item.material_name ? `: ${item.material_name}` : ''}`} onClick={() => openDocument('request', record)}>{record.request_ref}</DocumentButton> },
    { key: 'date', label: 'Tanggal PR', render: ({ record }) => date(record.created_at) },
    { key: 'material', label: 'Nama Barang', render: ({ item }) => item.material_name || '—' },
    { key: 'qty', label: 'Qty & Satuan', render: ({ item }) => qty(item.qty_requested, item.unit) },
    { key: 'supplier', label: 'Supplier', render: ({ record }) => record.supplier || '—' },
    { key: 'estimated_total', label: 'Estimasi Total', numeric: true, render: ({ item }) => money(item.estimated_total) },
    { key: 'status', label: 'Status PR', render: ({ record }) => requestBadge(record) },
  ]
  const purchaseColumns = [
    { key: 'purchase_ref', label: 'No. Nota', render: (record) => <DocumentButton onClick={() => openDocument('purchase', record)}>{record.purchase_ref}</DocumentButton> },
    { key: 'date', label: 'Tanggal Beli', render: (record) => date(record.purchase_date) },
    { key: 'supplier', label: 'Supplier' },
    { key: 'request_ref', label: 'No. PR', render: (record) => {
      const pr = project.requests.find((entry) => entry.id === record.purchase_request_id)
      return pr ? <DocumentButton onClick={() => openDocument('request', pr)}>{pr.request_ref}</DocumentButton> : record.request_ref || '—'
    } },
    { key: 'total_amount', label: 'Total Aktual', numeric: true, render: (record) => record.finalized_at && !record.voided_at ? money(record.total_amount) : '—' },
    { key: 'status', label: 'Status Terima', render: (record) => statusBadge(receiptStatus(record)) },
  ]
  const handoverColumns = [
    { key: 'handover_ref', label: 'No. Serah Terima', render: (record) => <DocumentButton onClick={() => openDocument('handover', record)}>{record.handover_ref}</DocumentButton> },
    { key: 'date', label: 'Tanggal Serah Terima', render: (record) => date(record.confirmed_at || record.created_at) },
    { key: 'purchases', label: 'No. Nota', render: (record) => [...new Set(record.items.map((item) => item.purchase_ref).filter(Boolean))].join(', ') || '—' },
    { key: 'recipient_name', label: 'Penerima' },
    { key: 'materials', label: 'Ringkasan Barang', render: (record) => record.items.length ? `${record.items[0].material_name} (${qty(record.items[0].qty_handoff, record.items[0].unit)})${record.items.length > 1 ? ` +${record.items.length - 1} lainnya` : ''}` : '—' },
    { key: 'status', label: 'Status Dokumen', render: handoverBadge },
  ]
  return <>
    <Card title="Purchase Request" subtitle={`${prSplit.active.length} item aktif`} titleAs="h3">
      <DataTable ariaLabel="Riwayat Purchase Request" rows={prSplit.active} columns={requestColumns} emptyMessage="Tidak ada Purchase Request aktif."
        renderActions={active ? ({ record, item }) => <>
          {['OPEN', 'PARTIAL'].includes(record.status) && isPositiveQty(item.qty_remaining) && (
            <Button size="xs" className={styles.iconBtn} title="Beli" aria-label={`Beli ${item.material_name || record.request_ref}`} onClick={() => openAction('purchase', record, item.id)}><Icon name="receivings" size={14} /></Button>
          )}
          {record.status === 'OPEN' && record.unlinked && (!record.items.length || record.items[0].id === item.id) && <>
            <Button size="xs" variant="ghost" className={styles.iconBtn} title="Edit PR" aria-label={`Edit ${record.request_ref}`} onClick={() => openAction('request', record)}><Icon name="file" size={14} /></Button>
            <Button size="xs" variant="ghost" className={styles.iconBtn} title="Batalkan PR" aria-label={`Batalkan ${record.request_ref}`} onClick={() => openAction('cancel', record)}><Icon name="close" size={14} /></Button>
          </>}
        </> : undefined} />
      {prSplit.done.length > 0 && <div className={styles.doneToggle}><Button size="xs" variant="ghost" onClick={() => setShowDonePr((v) => !v)}>{showDonePr ? 'Sembunyikan' : 'Lihat'} riwayat selesai ({prSplit.done.length})</Button></div>}
      {showDonePr && <DataTable ariaLabel="Riwayat PR selesai" rows={prSplit.done} columns={requestColumns} emptyMessage="" />}
    </Card>
    <Card title="Pembelian" subtitle={`${purSplit.active.length} nota belum diterima`} titleAs="h3">
      <DataTable ariaLabel="Riwayat Pembelian" rows={purSplit.active} columns={purchaseColumns} emptyMessage="Tidak ada nota yang menunggu serah terima."
        renderActions={active ? (record) => remainingPurchaseItems(record).length ? (
          <Button size="xs" className={styles.iconBtn} title="Buat draf serah terima" aria-label={`Buat draf serah terima ${record.purchase_ref}`} onClick={() => openAction('handover', record)}><Icon name="handovers" size={14} /></Button>
        ) : null : undefined} />
      {purSplit.done.length > 0 && <div className={styles.doneToggle}><Button size="xs" variant="ghost" onClick={() => setShowDonePur((v) => !v)}>{showDonePur ? 'Sembunyikan' : 'Lihat'} riwayat selesai ({purSplit.done.length})</Button></div>}
      {showDonePur && <DataTable ariaLabel="Riwayat Pembelian selesai" rows={purSplit.done} columns={purchaseColumns} emptyMessage="" />}
    </Card>
    <Card title="Serah Terima" subtitle={`${project.handovers.length} dokumen`} titleAs="h3">
      <DataTable ariaLabel="Riwayat Serah Terima" rows={project.handovers} columns={handoverColumns} emptyMessage="Belum ada dokumen serah terima." />
    </Card>
  </>
}

export default function MaterialRecapPanel() {
  const [projects, setProjects] = useState([])
  const [cursor, setCursor] = useState(null)
  const [listRequest, setListRequest] = useState({ cursor: null })
  const [listStatus, setListStatus] = useState({ loading: true, error: '' })
  const [projectTab, setProjectTab] = useState('active')
  const [selected, setSelected] = useState(null)
  const [detail, setDetail] = useState({ data: null, loading: false, error: '' })
  const [revision, setRevision] = useState(0)
  const [dialog, setDialog] = useState(null)
  const [notice, setNotice] = useState('')
  const heading = useRef(null)
  const listHeading = useRef(null)
  const restoreListFocus = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    const after = listRequest.cursor
    apiFetch(`${path}?limit=24${after ? `&cursor=${encodeURIComponent(after)}` : ''}`, { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return
      setListStatus({ loading: false, error: response.ok ? '' : response.error.message })
      if (!response.ok) return
      setProjects((previous) => after ? [...previous, ...response.data.items] : response.data.items)
      setCursor(response.data.next_cursor)
    })
    return () => controller.abort()
  }, [listRequest])

  const projectId = selected?.id
  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    apiFetch(`${path}/${projectId}`, { signal: controller.signal, noCache: true }).then((response) => {
      if (controller.signal.aborted) return
      setDetail({ data: response.ok ? response.data : null, loading: false, error: response.ok ? '' : response.error.message })
      if (!response.ok) return
      const { requests, purchases, handovers, status } = response.data
      setProjects((all) => all.map((entry) => entry.id === projectId ? { ...entry, status,
        pr_item_count: requests.reduce((sum, record) => sum + record.items.length, 0), purchase_count: purchases.length, handover_count: handovers.length } : entry))
    })
    return () => controller.abort()
  }, [projectId, revision])

  useEffect(() => {
    if (projectId) heading.current?.focus()
    else if (restoreListFocus.current) { restoreListFocus.current = false; listHeading.current?.focus() }
  }, [projectId])

  function loadPage(after) { setListStatus({ loading: true, error: '' }); setListRequest({ cursor: after }) }
  function refresh() { setDetail((current) => ({ ...current, loading: true, error: '' })); setRevision((value) => value + 1) }
  function openProject(project) {
    setSelected(project); setNotice(''); setDetail({ data: null, loading: true, error: '' })
  }
  function openDocument(kind, record) { setDialog({ kind, record, mode: 'detail' }) }
  function openAction(kind, record, itemId) { setDialog({ kind, record, itemId, mode: 'write' }) }
  function onSaved(message) { setDialog(null); setNotice(message); refresh() }
  const project = detail.data
  const activeProjects = projects.filter((entry) => entry.status === 'ACTIVE')
  const pastProjects = projects.filter((entry) => entry.status !== 'ACTIVE')
  const visibleProjects = projectTab === 'active' ? activeProjects : pastProjects

  if (!selected) return <section className={styles.stack} aria-labelledby="recap-project-list">
    <div className={styles.heading}>
      <h2 id="recap-project-list" tabIndex={-1} ref={listHeading}>Daftar proyek</h2>
      <div className={styles.actions} role="tablist" aria-label="Filter status proyek">
        <Button role="tab" aria-selected={projectTab === 'active'} variant={projectTab === 'active' ? 'primary' : 'secondary'} size="sm" onClick={() => setProjectTab('active')}>
          Proyek Aktif ({activeProjects.length})
        </Button>
        <Button role="tab" aria-selected={projectTab === 'past'} variant={projectTab === 'past' ? 'primary' : 'secondary'} size="sm" onClick={() => setProjectTab('past')}>
          Past Project ({pastProjects.length})
        </Button>
      </div>
    </div>
    {listStatus.error && <div className={styles.actions}><p role="alert" className={styles.error}>{listStatus.error}</p><Button onClick={() => loadPage(listRequest.cursor)}>Coba lagi</Button></div>}
    <ul className={styles.projectGrid}>{visibleProjects.map((entry) => <li key={entry.id}>
      <button type="button" className={styles.projectCardBtn} aria-label={`Buka riwayat ${projectName(entry)}`} onClick={() => openProject(entry)}>
        <Card className={styles.projectCard}>
          <p className={styles.muted}>{entry.code}</p>
          <h3>{projectName(entry)}</h3>
          <Meta fields={[['Item PR', entry.pr_item_count], ['Nota Beli', entry.purchase_count], ['Serah Terima', entry.handover_count]]} />
          <div className={styles.heading}><Badge status={entry.status} label={entry.status === 'ACTIVE' ? 'Aktif' : 'Selesai'} /></div>
        </Card>
      </button>
    </li>)}</ul>
    {listStatus.loading && <p role="status">Memuat daftar proyek…</p>}
    {!listStatus.loading && !listStatus.error && !visibleProjects.length && <p>{projectTab === 'active' ? 'Belum ada proyek aktif.' : 'Belum ada past project.'}</p>}
    {cursor && !listStatus.loading && !listStatus.error && <div><Button onClick={() => loadPage(cursor)}>Muat proyek berikutnya</Button></div>}
  </section>

  return <section className={styles.stack} aria-labelledby="recap-project-name">
    <div><Button onClick={() => { restoreListFocus.current = true; setSelected(null) }}>Kembali ke daftar proyek</Button></div>
    <header className={styles.heading}>
      <div><p className={styles.muted}>{selected.code}</p><h2 id="recap-project-name" tabIndex={-1} ref={heading}>{projectName(selected)}</h2></div>
      {project?.status === 'ACTIVE' && <div className={styles.actions} role="group" aria-label="Tambah transaksi proyek">
        <Button variant="primary" leftIcon="plus" disabled={detail.loading} onClick={() => openAction('request')}>PR</Button>
        <Button leftIcon="plus" disabled={detail.loading} onClick={() => openAction('purchase')}>Pembelian</Button>
        <Button leftIcon="plus" disabled={detail.loading} onClick={() => openAction('handover')}>Serah Terima</Button>
      </div>}
    </header>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {detail.loading && <p role="status">Memuat riwayat proyek…</p>}
    {detail.error && <div className={styles.actions}><p role="alert" className={styles.error}>{detail.error}</p><Button onClick={refresh}>Coba lagi</Button></div>}
    {project?.status === 'DONE' && <p className={styles.muted}>Proyek selesai. Riwayat tetap bisa dibuka.</p>}
    {project && <History project={project} openDocument={openDocument} openAction={openAction} />}
    {dialog?.mode === 'detail' && <DocumentDetail document={dialog} project={project} onClose={() => setDialog(null)} openDocument={openDocument} />}
    {dialog?.mode === 'write' && <MaterialRecapForm project={project} action={dialog} onClose={() => setDialog(null)} onSaved={onSaved} />}
  </section>
}
