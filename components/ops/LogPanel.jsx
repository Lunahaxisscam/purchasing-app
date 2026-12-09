import React, { useEffect, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import styles from './LogPanel.module.css'

const MODULES = {
  projects: 'Project', vendors: 'Vendor', materials: 'Material & Stok',
  requests: 'Purchase Request', receivings: 'Pembelian', handovers: 'Serah Terima',
}
const ACTIONS = {
  create: 'Buat', update: 'Ubah', close: 'Tutup proyek', reopen: 'Buka kembali', disable: 'Nonaktifkan',
  cancel: 'Batal', void: 'Batal nota', update_payment_status: 'Ubah pembayaran', confirm: 'Konfirmasi',
}
const FIELDS = {
  code: 'Kode proyek', name: 'Nama', status: 'Status', customer_id: 'Customer', contract_value: 'Nilai kontrak',
  is_active: 'Keaktifan', sku: 'SKU', unit: 'Satuan', category: 'Kategori', reference_price: 'Harga acuan',
  project_id: 'Proyek', vendor_id: 'Supplier', purchase_date: 'Tanggal pembelian', allocation_type: 'Alokasi',
  shipping_cost: 'Ongkos kirim', extra_cost: 'Biaya tambahan', payment_status: 'Status pembayaran',
  voided_at: 'Waktu pembatalan', confirmed_at: 'Waktu konfirmasi',
}
const MONEY = new Set(['contract_value', 'reference_price', 'shipping_cost', 'extra_cost'])
const VALUES = {
  status: { ACTIVE: 'Aktif', DONE: 'Selesai', OPEN: 'Terbuka', PARTIAL: 'Terpenuhi sebagian', FULFILLED: 'Terpenuhi', CANCELLED: 'Batal' },
  payment_status: { UNPAID: 'Belum bayar', PARTIAL: 'Dibayar sebagian', PAID: 'Lunas' },
  allocation_type: { project: 'Proyek', warehouse_stock: 'Stok gudang' },
  is_active: { true: 'Aktif', false: 'Nonaktif' },
}
const EMPTY_FILTERS = { module: '', actor_id: '', from: '', to: '' }
const MODULE_OPTIONS = [{ value: '', label: 'Semua modul' }, ...Object.entries(MODULES).map(([value, label]) => ({ value, label }))]
const DATE = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' })
const TIME = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jakarta' })
const timeText = date => TIME.format(date).replace('.', ':')
const actorType = type => type === 'ai_agent' ? 'Agen AI' : 'Manusia'

function decimalText(value) {
  const [whole, fraction] = value.split('.')
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (fraction ? `,${fraction}` : '')
}

function changeValue(change, side, created) {
  const value = change[side]
  if (value === null) return side === 'before' && created ? 'Belum ada' : '—'
  if (change.field === 'qty') {
    const qty = value.split(', ').map(decimalText).join(' / ')
    return change.unit ? `${qty} ${change.unit}` : qty
  }
  if (MONEY.has(change.field)) return `Rp${decimalText(value)}`
  if (change.field === 'voided_at' || change.field === 'confirmed_at') {
    const date = new Date(value)
    if (Number.isFinite(date.getTime())) return `${DATE.format(date)}, ${timeText(date)} WIB`
  }
  return VALUES[change.field]?.[value] ?? value
}

function ChangeList({ row }) {
  if (!row.changes.length) return <span className={styles.sub}>Tidak ada perubahan kolom yang ditampilkan.</span>
  return (
    <ul className={styles.changes}>
      {row.changes.map(change => (
        <li key={change.material_id ?? change.field}>
          <div className={styles.field}>{change.field === 'qty'
            ? `Qty · ${change.material_name ?? change.material_id}` : FIELDS[change.field]}</div>
          <div className={styles.diff}>
            <span className={styles.before}>{changeValue(change, 'before', row.action === 'create')}</span>
            <span aria-hidden="true">→</span><span className="ui-sr-only"> menjadi </span>
            <span className={styles.after}>{changeValue(change, 'after')}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

const COLUMNS = [
  { key: 'created_at', label: 'Waktu', width: '12%', render: row => {
    const date = new Date(row.created_at)
    return <time dateTime={row.created_at}><strong>{DATE.format(date)}</strong><span className={styles.sub}>{timeText(date)}</span></time>
  } },
  { key: 'actor', label: 'Akun', width: '15%', render: row => <><strong>{row.actor.label}</strong><span className={styles.sub}>{actorType(row.actor.type)}</span></> },
  { key: 'module', label: 'Modul', width: '14%', render: row => MODULES[row.module] },
  { key: 'document', label: 'Dokumen', width: '15%', render: row => <span translate="no">{row.document ?? '—'}</span> },
  { key: 'action', label: 'Tindakan', width: '13%', render: row => <Badge icon={false} tone={row.action === 'create' ? 'sage' : 'neutral'} label={ACTIONS[row.action]} /> },
  { key: 'changes', label: 'Kolom dan perubahan', mobileFull: true, render: row => <ChangeList row={row} /> },
]

export default function LogPanel() {
  const [filters, setFilters] = useState(EMPTY_FILTERS)
  const [pages, setPages] = useState([])
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState(null)
  const dateError = filters.from && filters.to && filters.from > filters.to
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
  if (pages.length) params.set('cursor', pages[pages.length - 1])
  const query = params.toString()
  const requestKey = `${retry}:${query}`

  useEffect(() => {
    if (dateError) return
    const controller = new AbortController()
    apiFetch(`/ops/change-log${query ? `?${query}` : ''}`, { noCache: true, signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return
      setResult(previous => ({
        key: requestKey,
        data: response.ok ? response.data : null,
        accounts: response.ok ? response.data.accounts : previous?.accounts ?? [],
        error: response.ok ? '' : response.error?.message || 'Log Perubahan tidak dapat dimuat.',
      }))
    })
    return () => controller.abort()
  }, [dateError, query, requestKey])

  const current = !dateError && result?.key === requestKey ? result : null
  const loading = !dateError && !current
  const rows = current?.data?.items ?? []
  const nextCursor = current?.data?.next_cursor
  const accountOptions = [{ value: '', label: 'Semua akun' }, ...(result?.accounts ?? []).map(account => ({
    value: account.id, label: `${account.label} (${actorType(account.type)})`,
  }))]
  const filtered = Object.values(filters).some(Boolean)
  const changeFilter = key => event => {
    setFilters({ ...filters, [key]: event.target.value })
    setPages([])
    setRetry(retry + 1)
  }

  return (
    <Card className={styles.panel}>
      <form className={styles.filters} aria-label="Filter Log Perubahan" onSubmit={event => event.preventDefault()}>
        <FormField as="select" label="Modul" name="module" value={filters.module} options={MODULE_OPTIONS} onChange={changeFilter('module')} />
        <FormField as="select" label="Akun" name="actor_id" value={filters.actor_id} options={accountOptions} onChange={changeFilter('actor_id')} />
        <FormField type="date" label="Dari tanggal" name="from" value={filters.from} onChange={changeFilter('from')} />
        <FormField type="date" label="Sampai tanggal" name="to" value={filters.to} onChange={changeFilter('to')}
          error={dateError ? 'Tanggal akhir harus sama dengan atau setelah tanggal awal.' : ''} />
        <Button variant="secondary" onClick={() => { setFilters(EMPTY_FILTERS); setPages([]); setRetry(retry + 1) }}>Reset filter</Button>
      </form>
      <div className={styles.heading}>
        <div>
          <h2>Riwayat aktivitas</h2>
          <span role="status" className={styles.sub}>{current?.data ? `${rows.length} catatan di halaman ini` : ''}</span>
        </div>
        <div className={styles.meta}><span>Terbaru dulu (WIB)</span><Badge tone="neutral" icon={false} label="Baca saja" /></div>
      </div>
      {!dateError && <DataTable className={styles.table} ariaLabel="Riwayat aktivitas" columns={COLUMNS} rows={rows}
        loading={loading} loadingMessage="Memuat Log Perubahan…" error={current?.error}
        onRetry={() => setRetry(retry + 1)}
        emptyMessage={current?.error ? '' : filtered ? 'Tidak ada perubahan yang cocok dengan filter.' : 'Belum ada perubahan yang tercatat.'} />}
      {(pages.length > 0 || nextCursor) && <nav className={styles.pages} aria-label="Halaman riwayat">
        <Button variant="secondary" disabled={!pages.length || loading} onClick={() => { setPages(pages.slice(0, -1)); setRetry(retry + 1) }}>Sebelumnya</Button>
        <span>Halaman {pages.length + 1}</span>
        <Button variant="secondary" disabled={!nextCursor || loading} onClick={() => { setPages([...pages, nextCursor]); setRetry(retry + 1) }}>Berikutnya</Button>
      </nav>}
    </Card>
  )
}
