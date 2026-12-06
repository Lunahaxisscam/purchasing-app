import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { cleanProjectName, codeSortValue, formatProjectCode, gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const EMPTY_FORM = { code: '', name: '', customer_id: '', contract_value: '0', notes: '' }

export default function ProjectsPanel({ projectTab = 'active', onProjectTabChange, role = 'operator' }) {
  const isAdmin = role === 'admin'
  const [rows, setRows] = useState([])
  const [customers, setCustomers] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reopenTarget, setReopenTarget] = useState(null)
  const [reopenError, setReopenError] = useState('')
  const [reopening, setReopening] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadData = useCallback(async () => {
    setLoading(true)
    setError('')
    const [pRes, cRes] = await Promise.all([
      apiFetch('/api/v2/projects?limit=200'),
      isAdmin ? apiFetch('/api/v2/customers?limit=200') : Promise.resolve(null)
    ])
    setLoading(false)
    if (!pRes.ok) { setError(pRes.error?.message || 'Gagal memuat daftar proyek.'); return }
    setRows(listFrom(pRes))
    setCustomers(cRes ? listFrom(cRes) : [])
  }, [isAdmin])

  useEffect(() => { loadData() }, [loadData])

  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers])
  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }

  const openCreate = () => {
    setEditing(null); setForm({ ...EMPTY_FORM }); setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  const openEdit = (row) => {
    setEditing(row)
    setForm({
      code: row.code || '', name: row.name || '', customer_id: row.customer_id || '',
      contract_value: row.contract_value != null ? String(row.contract_value) : '0', notes: row.notes || ''
    })
    setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!editing && !form.code.trim()) { setFormError('Kode proyek wajib diisi.'); return }
    if (!form.name.trim()) { setFormError('Nama proyek wajib diisi.'); return }
    setSaving(true); setFormError('')
    const payload = editing
      ? {
          name: form.name.trim(),
          ...(isAdmin ? { customer_id: form.customer_id || null } : {}),
          contract_value: String(Number(form.contract_value || 0)),
          notes: form.notes.trim() || null
        }
      : {
          code: form.code.trim(),
          name: form.name.trim(),
          ...(isAdmin ? { customer_id: form.customer_id || null } : {}),
          contract_value: String(Number(form.contract_value || 0)),
          notes: form.notes.trim() || null
        }
    const res = await apiFetch(editing ? `/api/v2/projects/${editing.id}` : '/api/v2/projects', {
      method: editing ? 'PATCH' : 'POST',
      idempotencyKey: idemRef.current,
      body: payload
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan data proyek.'); return }
    setModalOpen(false)
    await loadData()
  }

  async function handleReopen() {
    if (!reopenTarget) return
    setReopening(true); setReopenError('')
    const res = await apiFetch(`/api/v2/projects/${reopenTarget.id}`, {
      method: 'PATCH',
      idempotencyKey: idemRef.current,
      body: { status: 'ACTIVE' }
    })
    setReopening(false)
    if (!res.ok) { setReopenError(res.error?.message || 'Gagal membuka kembali proyek.'); return }
    setReopenTarget(null)
    onProjectTabChange?.('active')
    await loadData()
  }

  const activeCount = useMemo(() => rows.filter((r) => r.status !== 'DONE').length, [rows])
  const doneCount = useMemo(() => rows.filter((r) => r.status === 'DONE').length, [rows])

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const targetDone = projectTab === 'past' || projectTab === 'done'
    return rows.filter((r) => {
      const isDone = r.status === 'DONE'
      if (targetDone !== isDone) return false
      if (!q) return true
      const cust = r.customer_name || customerMap.get(r.customer_id) || ''
      return [r.code, r.name, cust, r.notes].some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, projectTab, search, customerMap])

  const columns = useMemo(() => ([
    {
      key: 'code', label: 'No.', width: '84px', noWrap: true, truncate: true, maxWidth: '84px', sortable: true,
      title: (r) => r.code || '', sortValue: (r) => codeSortValue(r.code), render: (r) => formatProjectCode(r.code)
    },
    {
      key: 'name', label: 'Proyek', primary: true, sortable: true,
      sortValue: (r) => cleanProjectName(r.code, r.name),
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{cleanProjectName(r.code, r.name)}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
            {r.customer_name || customerMap.get(r.customer_id) || (r.notes || 'Tanpa keterangan')}
          </div>
        </div>
      )
    },
    { key: 'contract_value', label: 'Nilai Kontrak', numeric: true, sortable: true, sortValue: (r) => Number(r.contract_value || 0), render: (r) => formatRpFull(r.contract_value || 0) },
    { key: 'status', label: 'Status', sortable: true, sortValue: (r) => r.status || 'ACTIVE', render: (r) => <Badge status={r.status || 'ACTIVE'} /> }
  ]), [customerMap])

  const isPastTab = projectTab === 'past' || projectTab === 'done'

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <div role="tablist" aria-label="Filter status proyek" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2, 8px)' }}>
        <Button role="tab" aria-selected={!isPastTab} variant={!isPastTab ? 'primary' : 'secondary'} size="sm" onClick={() => onProjectTabChange?.('active')}>
          Aktif ({activeCount})
        </Button>
        <Button role="tab" aria-selected={isPastTab} variant={isPastTab ? 'primary' : 'secondary'} size="sm" onClick={() => onProjectTabChange?.('past')}>
          Past Project ({doneCount})
        </Button>
      </div>

      <Card
        title={isPastTab ? 'Past Project (DONE)' : 'Proyek Aktif'}
        subtitle={isPastTab ? 'Arsip proyek selesai; dapat dibuka kembali menjadi ACTIVE bila diperlukan.' : 'Daftar proyek aktif yang menerima PR, pembelian, dan serah terima.'}
        actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Tambah Project</Button>}
      >
        <DataTable
          ariaLabel="Tabel proyek" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData}
          searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari kode, nama proyek, customer..."
          onResetFilters={() => setSearch('')}
          emptyMessage={isPastTab ? 'Belum ada proyek selesai (DONE).' : 'Belum ada proyek aktif.'}
          renderActions={(r) => (
            <>
              <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>Edit</Button>
              {r.status === 'DONE' && (
                <Button variant="ghost" size="sm" onClick={() => { idemRef.current = makeIdemKey(); setReopenError(''); setReopenTarget(r) }}>
                  Buka Kembali
                </Button>
              )}
            </>
          )}
        />
      </Card>

      <Modal
        open={modalOpen} onClose={() => !saving && setModalOpen(false)} size="md"
        title={editing ? `Edit Project: ${editing.name}` : 'Tambah Project Baru'}
        footer={<><Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="project-form" variant="primary" loading={saving}>{editing ? 'Simpan Perubahan' : 'Simpan Project'}</Button></>}
      >
        <form id="project-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle()}>
            <FormField label="Kode Proyek" required={!editing} disabled={Boolean(editing)} value={form.code} onChange={setField('code')} placeholder="Contoh: 109" />
            <FormField label="Nilai Kontrak (Rp)" type="number" min="0" value={form.contract_value} onChange={setField('contract_value')} />
          </div>
          <FormField label="Nama Proyek" required value={form.name} onChange={setField('name')} placeholder="Nama proyek interior / fit-out" />
          {isAdmin && (
            <FormField
              label="Customer (Opsional)" as="select" value={form.customer_id} onChange={setField('customer_id')}
              options={[{ value: '', label: 'Tanpa customer' }, ...customers.map((c) => ({ value: c.id, label: c.name }))]}
            />
          )}
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={setField('notes')} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(reopenTarget)} onClose={() => !reopening && setReopenTarget(null)} size="sm"
        title={`Buka Kembali ${reopenTarget?.name || 'Proyek'}`}
        description="Status proyek akan dikembalikan dari DONE ke ACTIVE."
        footer={<><Button variant="ghost" onClick={() => setReopenTarget(null)} disabled={reopening}>Batal</Button><Button variant="primary" loading={reopening} onClick={handleReopen}>Buka Kembali Proyek</Button></>}
      >
        <div style={{ display: 'grid', gap: 'var(--space-2, 8px)', fontSize: '0.875rem', color: 'var(--text-body)' }}>
          <div>Setelah dibuka kembali, proyek ini dapat dipilih ulang untuk Purchase Request, Pembelian, dan Serah Terima.</div>
          {reopenError && <div role="alert" style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>{reopenError}</div>}
        </div>
      </Modal>
    </div>
  )
}
