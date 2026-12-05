import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { formatRpFull } from '../../lib/format/currency'

const todayIso = () => new Date().toISOString().slice(0, 10)
const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `uk-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = (minW = 160) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`, gap: 'var(--space-3, 12px)' })

export default function UpahKasbonPanel() {
  const [tab, setTab] = useState('workers')
  const [workers, setWorkers] = useState([])
  const [projects, setProjects] = useState([])
  const [wages, setWages] = useState([])
  const [kasbons, setKasbons] = useState([])
  const [balances, setBalances] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [modal, setModal] = useState(null)
  const [form, setForm] = useState({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadAll = useCallback(async () => {
    setLoading(true); setError('')
    const [wRes, pRes, uRes, kRes, bRes] = await Promise.all([
      apiFetch('/api/v2/upah/workers?limit=200'),
      apiFetch('/api/v2/projects?status=ACTIVE&limit=200'),
      apiFetch('/api/v2/upah?limit=200'),
      apiFetch('/api/v2/kasbon?limit=200'),
      apiFetch('/api/v2/kasbon/balances?limit=200')
    ])
    setLoading(false)
    const hardErr = [wRes, uRes, kRes].find((r) => !r.ok && r.status !== 501)
    if (hardErr) setError(hardErr.error?.message || 'Gagal memuat data upah & kasbon.')
    setWorkers(listFrom(wRes))
    setProjects(listFrom(pRes))
    setWages(listFrom(uRes))
    setKasbons(listFrom(kRes))
    setBalances(listFrom(bRes))
  }, [])

  useEffect(() => { loadAll() }, [loadAll])

  const workerMap = useMemo(() => new Map(workers.map((w) => [w.id, w.full_name])), [workers])
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.code ? `[${p.code}] ${p.name}` : p.name])), [projects])

  const balanceMap = useMemo(() => {
    const map = new Map()
    if (balances.length > 0) {
      balances.forEach((b) => map.set(b.worker_id, Number(b.balance || 0)))
      return map
    }
    kasbons.forEach((k) => {
      const prev = map.get(k.worker_id) || 0
      const amt = Number(k.amount || 0)
      map.set(k.worker_id, k.entry_type === 'KASBON' ? prev + amt : prev - amt)
    })
    return map
  }, [balances, kasbons])

  const openModal = (kind, presetWorkerId = '') => {
    idemRef.current = makeIdemKey()
    setFormError('')
    if (kind === 'worker') setForm({ full_name: '', phone: '', notes: '' })
    else if (kind === 'upah') setForm({ project_id: projects[0]?.id || '', worker_id: presetWorkerId || workers[0]?.id || '', work_date: todayIso(), wage_type: 'BORONGAN', amount: '', notes: '' })
    else setForm({ worker_id: presetWorkerId || workers[0]?.id || '', project_id: '', entry_date: todayIso(), entry_type: 'KASBON', amount: '', notes: '' })
    setModal(kind)
  }

  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleSubmit(e) {
    e.preventDefault()
    let url = '/api/v2/upah/workers'
    let body = {}
    if (modal === 'worker') {
      if (!String(form.full_name || '').trim()) { setFormError('Nama tukang wajib diisi.'); return }
      body = { full_name: form.full_name.trim(), phone: form.phone?.trim() || null, notes: form.notes?.trim() || null, is_active: true }
    } else if (modal === 'upah') {
      if (!form.project_id || !form.worker_id || Number(form.amount) <= 0) { setFormError('Proyek, tukang, dan nominal upah (> 0) wajib diisi.'); return }
      url = '/api/v2/upah'
      body = { project_id: form.project_id, worker_id: form.worker_id, work_date: form.work_date, wage_type: form.wage_type, amount: String(Number(form.amount)), notes: form.notes?.trim() || null }
    } else {
      if (!form.worker_id || Number(form.amount) <= 0) { setFormError('Tukang dan nominal kasbon (> 0) wajib diisi.'); return }
      url = '/api/v2/kasbon'
      body = { worker_id: form.worker_id, project_id: form.project_id || null, entry_date: form.entry_date, entry_type: form.entry_type, amount: String(Number(form.amount)), notes: form.notes?.trim() || null }
    }
    setSaving(true); setFormError('')
    const res = await apiFetch(url, { method: 'POST', idempotencyKey: idemRef.current, body })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan data.'); return }
    setModal(null)
    await loadAll()
  }

  const workerCols = useMemo(() => ([
    { key: 'full_name', label: 'Nama Tukang', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.full_name}</div>{r.phone && <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.phone}</div>}</div> },
    { key: 'balance', label: 'Saldo Kasbon', numeric: true, render: (r) => formatRpFull(balanceMap.get(r.id) || 0) },
    { key: 'is_active', label: 'Status', render: (r) => <Badge status={r.is_active === false ? 'BATAL' : 'ACTIVE'} label={r.is_active === false ? 'Nonaktif' : 'Aktif'} /> }
  ]), [balanceMap])

  const upahCols = useMemo(() => ([
    { key: 'work_date', label: 'Tanggal', primary: true },
    { key: 'worker_id', label: 'Tukang', render: (r) => workerMap.get(r.worker_id) || r.worker_id },
    { key: 'project_id', label: 'Proyek', render: (r) => projectMap.get(r.project_id) || r.project_id },
    { key: 'wage_type', label: 'Tipe', render: (r) => <Badge status="ACTIVE" label={r.wage_type} /> },
    { key: 'amount', label: 'Upah Kotor', numeric: true, render: (r) => formatRpFull(r.amount) }
  ]), [workerMap, projectMap])

  const kasbonCols = useMemo(() => ([
    { key: 'entry_date', label: 'Tanggal', primary: true },
    { key: 'worker_id', label: 'Tukang', render: (r) => workerMap.get(r.worker_id) || r.worker_id },
    { key: 'entry_type', label: 'Jenis', render: (r) => <Badge status={r.entry_type === 'KASBON' ? 'RETUR' : 'DONE'} label={r.entry_type} /> },
    { key: 'amount', label: 'Nominal', numeric: true, render: (r) => formatRpFull(r.amount) },
    { key: 'notes', label: 'Catatan', render: (r) => r.notes || '—' }
  ]), [workerMap])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div role="tablist" aria-label="Tab Upah dan Kasbon" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={tab === 'workers'} variant={tab === 'workers' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('workers')}>Daftar Tukang ({workers.length})</Button>
        <Button role="tab" aria-selected={tab === 'upah'} variant={tab === 'upah' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('upah')}>Upah Kotor ({wages.length})</Button>
        <Button role="tab" aria-selected={tab === 'kasbon'} variant={tab === 'kasbon' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('kasbon')}>Kasbon ({kasbons.length})</Button>
      </div>

      <Card
        title={tab === 'workers' ? 'Daftar Tukang & Saldo Kasbon' : (tab === 'upah' ? 'Catatan Upah Kotor' : 'Riwayat Pinjaman & Potongan Kasbon')}
        subtitle="Upah kotor masuk ke biaya proyek; kasbon dan potongan dilacak terpisah per tukang."
        actions={(
          <>
            <Button variant="ghost" size="sm" leftIcon="plus" onClick={() => openModal('worker')}>Tambah Tukang</Button>
            <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => openModal('kasbon')}>Catat Kasbon</Button>
            <Button variant="primary" size="sm" leftIcon="plus" onClick={() => openModal('upah')}>Catat Upah</Button>
          </>
        )}
      >
        {tab === 'workers' && (
          <DataTable
            ariaLabel="Tabel tukang" columns={workerCols} rows={workers} loading={loading} error={error} onRetry={loadAll} searchable
            emptyMessage="Belum ada data tukang."
            renderActions={(r) => (
              <>
                <Button variant="secondary" size="sm" onClick={() => openModal('upah', r.id)}>+ Upah</Button>
                <Button variant="ghost" size="sm" onClick={() => openModal('kasbon', r.id)}>+ Kasbon</Button>
              </>
            )}
          />
        )}
        {tab === 'upah' && <DataTable ariaLabel="Tabel upah kotor" columns={upahCols} rows={wages} loading={loading} error={error} onRetry={loadAll} searchable emptyMessage="Belum ada catatan upah." />}
        {tab === 'kasbon' && <DataTable ariaLabel="Tabel kasbon" columns={kasbonCols} rows={kasbons} loading={loading} error={error} onRetry={loadAll} searchable emptyMessage="Belum ada transaksi kasbon." />}
      </Card>

      <Modal
        open={Boolean(modal)} onClose={() => !saving && setModal(null)} size="md"
        title={modal === 'worker' ? 'Tambah Tukang Baru' : (modal === 'upah' ? 'Catat Upah Kotor' : 'Catat Kasbon / Potongan')}
        footer={<><Button variant="ghost" onClick={() => setModal(null)} disabled={saving}>Batal</Button><Button type="submit" form="upah-kasbon-form" variant="primary" loading={saving}>Simpan</Button></>}
      >
        <form id="upah-kasbon-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          {modal === 'worker' ? (
            <>
              <FormField label="Nama Lengkap Tukang" required value={form.full_name || ''} onChange={setField('full_name')} />
              <FormField label="No. HP / WA" value={form.phone || ''} onChange={setField('phone')} />
              <FormField label="Catatan" as="textarea" rows={2} value={form.notes || ''} onChange={setField('notes')} />
            </>
          ) : (
            <>
              <FormField label="Tukang" as="select" required value={form.worker_id || ''} onChange={setField('worker_id')} options={[{ value: '', label: 'Pilih tukang...' }, ...workers.filter((w) => w.is_active !== false).map((w) => ({ value: w.id, label: w.full_name }))]} />
              <div style={gridStyle(160)}>
                <FormField label="Proyek" as="select" required={modal === 'upah'} value={form.project_id || ''} onChange={setField('project_id')} options={[{ value: '', label: modal === 'upah' ? 'Pilih proyek...' : 'Tanpa proyek' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
                <FormField label="Tanggal" type="date" required value={(modal === 'upah' ? form.work_date : form.entry_date) || todayIso()} onChange={setField(modal === 'upah' ? 'work_date' : 'entry_date')} />
              </div>
              <div style={gridStyle(160)}>
                {modal === 'upah'
                  ? <FormField label="Tipe Upah" as="select" value={form.wage_type || 'BORONGAN'} onChange={setField('wage_type')} options={[{ value: 'BORONGAN', label: 'Borongan' }, { value: 'HARIAN', label: 'Harian' }]} />
                  : <FormField label="Jenis Transaksi" as="select" value={form.entry_type || 'KASBON'} onChange={setField('entry_type')} options={[{ value: 'KASBON', label: 'Pinjaman (Kasbon)' }, { value: 'POTONGAN', label: 'Potongan Upah' }, { value: 'PELUNASAN', label: 'Pelunasan' }]} />}
                <FormField label="Nominal (Rp)" type="number" min="1" required value={form.amount || ''} onChange={setField('amount')} />
              </div>
              <FormField label="Catatan" as="textarea" rows={2} value={form.notes || ''} onChange={setField('notes')} />
            </>
          )}
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>
    </div>
  )
}
