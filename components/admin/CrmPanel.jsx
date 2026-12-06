import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'

const EMPTY_FORM = { name: '', contact_name: '', phone: '', email: '', address: '', notes: '' }
const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `crm-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 'var(--space-3, 12px)' }
const stackStyle = { display: 'grid', gap: '2px', minWidth: 0 }
const primaryTextStyle = { fontWeight: 600, lineHeight: 1.3 }
const subTextStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', lineHeight: 1.25 }
const phoneTextStyle = { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', lineHeight: 1.3 }
const emailTextStyle = { ...subTextStyle, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '220px' }
const countMetaStyle = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }

export default function CrmPanel() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleteError, setDeleteError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadCustomers = useCallback(async () => {
    setLoading(true); setError('')
    const res = await apiFetch('/api/v2/customers?limit=200')
    setLoading(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat daftar customer.'); return }
    setRows(listFrom(res))
  }, [])

  useEffect(() => { loadCustomers() }, [loadCustomers])

  const openCreate = () => {
    setEditing(null); setForm({ ...EMPTY_FORM }); setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  const openEdit = (row) => {
    setEditing(row)
    setForm({
      name: row.name || '', contact_name: row.contact_name || '', phone: row.phone || '',
      email: row.email || '', address: row.address || '', notes: row.notes || ''
    })
    setFormError(''); idemRef.current = makeIdemKey(); setModalOpen(true)
  }

  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.name.trim()) { setFormError('Nama customer wajib diisi.'); return }
    setSaving(true); setFormError('')
    const body = {
      name: form.name.trim(),
      contact_name: form.contact_name.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      address: form.address.trim() || null,
      notes: form.notes.trim() || null
    }
    const res = await apiFetch(editing ? `/api/v2/customers/${editing.id}` : '/api/v2/customers', {
      method: editing ? 'PATCH' : 'POST', idempotencyKey: idemRef.current, body
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan data customer.'); return }
    setModalOpen(false)
    await loadCustomers()
  }

  async function handleDeactivate() {
    if (!deleteTarget) return
    setDeleting(true); setDeleteError('')
    const res = await apiFetch(`/api/v2/customers/${deleteTarget.id}`, {
      method: 'DELETE', idempotencyKey: idemRef.current
    })
    setDeleting(false)
    if (!res.ok) { setDeleteError(res.error?.message || 'Gagal menonaktifkan customer.'); return }
    setDeleteTarget(null)
    await loadCustomers()
  }

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((r) => [r.name, r.contact_name, r.phone, r.email, r.address].some((v) => v && String(v).toLowerCase().includes(q)))
  }, [rows, search])

  const columns = useMemo(() => ([
    {
      key: 'name', label: 'Customer', primary: true,
      render: (r) => (
        <div style={stackStyle}>
          <span style={primaryTextStyle}>{r.name}</span>
          {r.contact_name && <span style={subTextStyle}>PIC: {r.contact_name}</span>}
        </div>
      )
    },
    {
      key: 'phone', label: 'Kontak', noWrap: true,
      render: (r) => (
        <div style={stackStyle}>
          <span style={phoneTextStyle}>{r.phone || '—'}</span>
          {r.email && <span style={emailTextStyle} title={r.email}>{r.email}</span>}
        </div>
      )
    },
    {
      key: 'address', label: 'Alamat', truncate: true, maxWidth: '320px',
      render: (r) => r.address || ''
    }
  ]), [])

  const countLabel = rows.length === visibleRows.length
    ? `${rows.length} customer`
    : `${visibleRows.length} / ${rows.length} customer`

  return (
    <>
      <DataTable
        ariaLabel="Tabel customer CRM" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadCustomers}
        searchable searchValue={search} onSearchChange={setSearch} searchPlaceholder="Cari nama, PIC, telepon, alamat..."
        onResetFilters={() => setSearch('')} emptyMessage="Belum ada customer terdaftar."
        toolbarActions={(
          <>
            {!loading && <span style={countMetaStyle}>{countLabel}</span>}
            <Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Tambah Customer</Button>
          </>
        )}
        renderActions={(r) => (
          <>
            <Button variant="secondary" size="xs" onClick={() => openEdit(r)}>Edit</Button>
            <Button variant="danger" size="xs" onClick={() => { idemRef.current = makeIdemKey(); setDeleteError(''); setDeleteTarget(r) }}>Nonaktifkan</Button>
          </>
        )}
      />

      <Modal
        open={modalOpen} onClose={() => !saving && setModalOpen(false)} size="md"
        title={editing ? `Edit Customer: ${editing.name}` : 'Tambah Customer Baru'}
        footer={<><Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="crm-form" variant="primary" loading={saving}>{editing ? 'Simpan Perubahan' : 'Simpan Customer'}</Button></>}
      >
        <form id="crm-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Nama Customer / Perusahaan" required value={form.name} onChange={setField('name')} />
          <div style={gridStyle}>
            <FormField label="Nama PIC" value={form.contact_name} onChange={setField('contact_name')} />
            <FormField label="Telepon / WA" value={form.phone} onChange={setField('phone')} />
          </div>
          <FormField label="Email" type="email" value={form.email} onChange={setField('email')} />
          <FormField label="Alamat" as="textarea" rows={2} value={form.address} onChange={setField('address')} />
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={setField('notes')} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)} onClose={() => !deleting && setDeleteTarget(null)} size="sm"
        title={`Nonaktifkan ${deleteTarget?.name || 'Customer'}`}
        description="Customer yang belum terhubung transaksi akan dihapus/dinonaktifkan."
        footer={<><Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>Batal</Button><Button variant="danger" loading={deleting} onClick={handleDeactivate}>Konfirmasi</Button></>}
      >
        <div style={{ display: 'grid', gap: 'var(--space-2, 8px)', fontSize: '0.875rem', color: 'var(--text-body)' }}>
          <div>Pastikan data customer tidak lagi dipakai aktif sebelum melanjutkan.</div>
          {deleteError && <div role="alert" style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>{deleteError}</div>}
        </div>
      </Modal>
    </>
  )
}
