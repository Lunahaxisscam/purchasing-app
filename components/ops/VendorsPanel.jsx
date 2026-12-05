import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'

const EMPTY_FORM = {
  name: '', contact_name: '', phone: '', email: '', address: '',
  bank_name: '', bank_account_number: '', bank_account_holder: '',
  is_active: 'true', notes: ''
}

function makeIdemKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `v2-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function vendorToForm(v) {
  if (!v) return { ...EMPTY_FORM }
  return {
    name: v.name || '', contact_name: v.contact_name || '', phone: v.phone || '',
    email: v.email || '', address: v.address || '', bank_name: v.bank_name || '',
    bank_account_number: v.bank_account_number || '', bank_account_holder: v.bank_account_holder || '',
    is_active: v.is_active === false ? 'false' : 'true', notes: v.notes || ''
  }
}

export default function VendorsPanel() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filterStatus, setFilterStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadVendors = useCallback(async () => {
    setLoading(true)
    setError('')
    const res = await apiFetch('/api/v2/vendors?limit=200')
    setLoading(false)
    if (!res.ok) {
      setError(res.error?.message || 'Gagal memuat daftar vendor.')
      return
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])
    setRows(items)
  }, [])

  useEffect(() => { loadVendors() }, [loadVendors])

  const openCreate = () => {
    setEditing(null)
    setForm({ ...EMPTY_FORM })
    setFormError('')
    idemRef.current = makeIdemKey()
    setModalOpen(true)
  }

  const openEdit = (row) => {
    setEditing(row)
    setForm(vendorToForm(row))
    setFormError('')
    idemRef.current = makeIdemKey()
    setModalOpen(true)
  }

  const setField = (key) => (e) => {
    idemRef.current = makeIdemKey()
    setForm((prev) => ({ ...prev, [key]: e.target.value }))
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!String(form.name || '').trim()) {
      setFormError('Nama vendor wajib diisi.')
      return
    }
    setSaving(true)
    setFormError('')
    const payload = {
      name: form.name.trim(),
      contact_name: form.contact_name.trim() || null,
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      address: form.address.trim() || null,
      bank_name: form.bank_name.trim() || null,
      bank_account_number: form.bank_account_number.trim() || null,
      bank_account_holder: form.bank_account_holder.trim() || null,
      is_active: form.is_active === 'true',
      notes: form.notes.trim() || null
    }
    const path = editing ? `/api/v2/vendors/${editing.id}` : '/api/v2/vendors'
    const res = await apiFetch(path, {
      method: editing ? 'PATCH' : 'POST',
      idempotencyKey: idemRef.current,
      body: payload
    })
    setSaving(false)
    if (!res.ok) {
      setFormError(res.error?.message || 'Gagal menyimpan data vendor.')
      return
    }
    setModalOpen(false)
    await loadVendors()
  }

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (filterStatus === 'active' && r.is_active === false) return false
      if (filterStatus === 'inactive' && r.is_active !== false) return false
      if (!q) return true
      return [r.name, r.contact_name, r.phone, r.email, r.bank_name]
        .some((v) => v && String(v).toLowerCase().includes(q))
    })
  }, [rows, filterStatus, search])

  const counts = useMemo(() => ({
    all: rows.length,
    active: rows.filter((r) => r.is_active !== false).length,
    inactive: rows.filter((r) => r.is_active === false).length
  }), [rows])

  const columns = useMemo(() => ([
    {
      key: 'name', label: 'Nama Vendor', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.name}</div>
          {r.contact_name && <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>PIC: {r.contact_name}</div>}
        </div>
      )
    },
    {
      key: 'phone', label: 'Kontak',
      render: (r) => (
        <div>
          <div>{r.phone || '—'}</div>
          {r.email && <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.email}</div>}
        </div>
      )
    },
    {
      key: 'bank_name', label: 'Rekening',
      render: (r) => (r.bank_name || r.bank_account_number
        ? `${r.bank_name || ''} ${r.bank_account_number || ''}`.trim()
        : '—')
    },
    {
      key: 'status', label: 'Status',
      render: (r) => (
        <Badge
          status={r.is_active === false ? 'BATAL' : 'ACTIVE'}
          label={r.is_active === false ? 'Nonaktif' : 'Aktif'}
        />
      )
    }
  ]), [])

  return (
    <Card
      title="Daftar Vendor"
      subtitle="Master pemasok material, kontak PIC, dan detail rekening pembayaran."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Tambah Vendor</Button>}
    >
      <DataTable
        ariaLabel="Tabel vendor"
        columns={columns}
        rows={filteredRows}
        loading={loading}
        error={error}
        onRetry={loadVendors}
        searchable
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Cari nama vendor, PIC, telepon..."
        filters={[
          { key: 'all', label: 'Semua', count: counts.all },
          { key: 'active', label: 'Aktif', count: counts.active },
          { key: 'inactive', label: 'Nonaktif', count: counts.inactive }
        ]}
        activeFilter={filterStatus}
        onFilterChange={setFilterStatus}
        onResetFilters={() => { setSearch(''); setFilterStatus('all') }}
        emptyMessage="Belum ada vendor terdaftar."
        renderActions={(r) => (
          <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>Edit</Button>
        )}
      />

      <Modal
        open={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editing ? `Edit Vendor: ${editing.name}` : 'Tambah Vendor Baru'}
        description="Simpan identitas pemasok dan rekening untuk keperluan pembelian."
        size="md"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)} disabled={saving}>Batal</Button>
            <Button type="submit" form="vendor-form" variant="primary" loading={saving}>
              {editing ? 'Simpan Perubahan' : 'Simpan Vendor'}
            </Button>
          </>
        )}
      >
        <form id="vendor-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Nama Vendor" required value={form.name} onChange={setField('name')} placeholder="Contoh: TB Sumber Makmur" error={formError && !form.name.trim() ? formError : ''} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 'var(--space-3, 12px)' }}>
            <FormField label="Nama PIC" value={form.contact_name} onChange={setField('contact_name')} placeholder="Nama kontak" />
            <FormField label="Nomor Telepon / WA" value={form.phone} onChange={setField('phone')} placeholder="08..." />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 'var(--space-3, 12px)' }}>
            <FormField label="Email" type="email" value={form.email} onChange={setField('email')} placeholder="vendor@contoh.id" />
            <FormField
              label="Status" as="select" value={form.is_active} onChange={setField('is_active')}
              options={[{ value: 'true', label: 'Aktif' }, { value: 'false', label: 'Nonaktif' }]}
            />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: 'var(--space-3, 12px)' }}>
            <FormField label="Bank" value={form.bank_name} onChange={setField('bank_name')} placeholder="BCA / Mandiri" />
            <FormField label="No. Rekening" value={form.bank_account_number} onChange={setField('bank_account_number')} />
            <FormField label="Atas Nama" value={form.bank_account_holder} onChange={setField('bank_account_holder')} />
          </div>
          <FormField label="Alamat" as="textarea" rows={2} value={form.address} onChange={setField('address')} />
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={setField('notes')} />
          {formError && form.name.trim() && (
            <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>
          )}
        </form>
      </Modal>
    </Card>
  )
}
