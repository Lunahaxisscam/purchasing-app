import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `usr-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 'var(--space-3, 12px)' }

export default function UsersSection() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ email: '', full_name: '', role: 'operator', password: '' })
  const [showCreatePw, setShowCreatePw] = useState(false)
  const [editTarget, setEditTarget] = useState(null)
  const [editForm, setEditForm] = useState({ full_name: '', role: 'operator', is_active: 'true' })
  const [resetTarget, setResetTarget] = useState(null)
  const [resetPassword, setResetPassword] = useState('')
  const [showResetPw, setShowResetPw] = useState(false)
  const [modalError, setModalError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadUsers = useCallback(async () => {
    setLoading(true); setError('')
    const res = await apiFetch('/api/v2/users?limit=200')
    setLoading(false)
    if (!res.ok) {
      setError(res.status === 501 ? 'Endpoint /api/v2/users belum diaktifkan.' : (res.error?.message || 'Gagal memuat daftar user.'))
      return
    }
    setRows(listFrom(res))
  }, [])

  useEffect(() => { loadUsers() }, [loadUsers])

  const openCreate = () => {
    idemRef.current = makeIdemKey(); setModalError(''); setShowCreatePw(false)
    setCreateForm({ email: '', full_name: '', role: 'operator', password: '' })
    setCreateOpen(true)
  }

  const openEdit = (r) => {
    idemRef.current = makeIdemKey(); setModalError('')
    setEditForm({ full_name: r.full_name || r.name || '', role: r.role || 'operator', is_active: r.is_active === false ? 'false' : 'true' })
    setEditTarget(r)
  }

  const openReset = (r) => {
    idemRef.current = makeIdemKey(); setModalError(''); setShowResetPw(false); setResetPassword(''); setResetTarget(r)
  }

  async function handleCreate(e) {
    e.preventDefault()
    if (!createForm.email.trim() || !createForm.full_name.trim() || !createForm.password) {
      setModalError('Email, nama lengkap, dan password wajib diisi.'); return
    }
    setSaving(true); setModalError('')
    const res = await apiFetch('/api/v2/users', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        email: createForm.email.trim(), full_name: createForm.full_name.trim(),
        role: createForm.role, password: createForm.password, is_active: true
      }
    })
    setSaving(false)
    if (!res.ok) { setModalError(res.error?.message || 'Gagal membuat user baru.'); return }
    setCreateOpen(false); await loadUsers()
  }

  async function handleEdit(e) {
    e.preventDefault()
    if (!editForm.full_name.trim()) { setModalError('Nama lengkap wajib diisi.'); return }
    setSaving(true); setModalError('')
    const res = await apiFetch(`/api/v2/users/${editTarget.id}`, {
      method: 'PATCH', idempotencyKey: idemRef.current,
      body: { full_name: editForm.full_name.trim(), role: editForm.role, is_active: editForm.is_active === 'true' }
    })
    setSaving(false)
    if (!res.ok) { setModalError(res.error?.message || 'Gagal memperbarui user.'); return }
    setEditTarget(null); await loadUsers()
  }

  async function handleReset(e) {
    e.preventDefault()
    if (!resetPassword) { setModalError('Password baru wajib diisi.'); return }
    setSaving(true); setModalError('')
    const res = await apiFetch(`/api/v2/users/${resetTarget.id}/reset-password`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { password: resetPassword }
    })
    setSaving(false)
    if (!res.ok) { setModalError(res.error?.message || 'Gagal mereset password.'); return }
    setResetTarget(null); await loadUsers()
  }

  const columns = useMemo(() => ([
    {
      key: 'full_name', label: 'Pengguna', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.full_name || r.name || '—'}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.email || '—'}</div>
        </div>
      )
    },
    { key: 'role', label: 'Role', render: (r) => <Badge status={r.role === 'admin' ? 'TERBIT' : 'ACTIVE'} label={r.role || 'operator'} /> },
    { key: 'is_active', label: 'Status', render: (r) => <Badge status={r.is_active === false ? 'BATAL' : 'DONE'} label={r.is_active === false ? 'Nonaktif' : 'Aktif'} /> }
  ]), [])

  return (
    <Card
      title="Manajemen User"
      subtitle="Kelola akun admin/operator, status aktif, dan reset password pengguna."
      actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={openCreate}>Buat User Baru</Button>}
    >
      <DataTable
        ariaLabel="Tabel daftar user" columns={columns} rows={rows} loading={loading} error={error} onRetry={loadUsers} searchable
        searchPlaceholder="Cari nama atau email user..." emptyMessage="Belum ada data user."
        renderActions={(r) => (
          <>
            <Button variant="secondary" size="sm" onClick={() => openEdit(r)}>Ubah Akses</Button>
            <Button variant="ghost" size="sm" onClick={() => openReset(r)}>Reset Password</Button>
          </>
        )}
      />

      <Modal open={createOpen} onClose={() => !saving && setCreateOpen(false)} size="md" title="Buat User Baru" footer={<><Button variant="ghost" onClick={() => setCreateOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="user-create-form" variant="primary" loading={saving}>Buat User</Button></>}>
        <form id="user-create-form" onSubmit={handleCreate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Email" type="email" required value={createForm.email} onChange={(e) => { idemRef.current = makeIdemKey(); setCreateForm((p) => ({ ...p, email: e.target.value })) }} placeholder="nama@noirliving.id" />
          <div style={gridStyle}>
            <FormField label="Nama Lengkap" required value={createForm.full_name} onChange={(e) => { idemRef.current = makeIdemKey(); setCreateForm((p) => ({ ...p, full_name: e.target.value })) }} />
            <FormField label="Role" as="select" value={createForm.role} onChange={(e) => { idemRef.current = makeIdemKey(); setCreateForm((p) => ({ ...p, role: e.target.value })) }} options={[{ value: 'operator', label: 'Operator' }, { value: 'admin', label: 'Admin' }]} />
          </div>
          <div style={{ display: 'grid', gap: 'var(--space-1, 4px)' }}>
            <FormField label="Password" type={showCreatePw ? 'text' : 'password'} required value={createForm.password} onChange={(e) => { idemRef.current = makeIdemKey(); setCreateForm((p) => ({ ...p, password: e.target.value })) }} placeholder="Minimal 6 karakter" />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="ghost" size="sm" onClick={() => setShowCreatePw((v) => !v)} aria-pressed={showCreatePw}>{showCreatePw ? 'Sembunyikan' : 'Lihat'}</Button>
            </div>
          </div>
          {modalError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{modalError}</div>}
        </form>
      </Modal>

      <Modal open={Boolean(editTarget)} onClose={() => !saving && setEditTarget(null)} size="sm" title={`Ubah Akses: ${editTarget?.email || editTarget?.full_name || ''}`} footer={<><Button variant="ghost" onClick={() => setEditTarget(null)} disabled={saving}>Batal</Button><Button type="submit" form="user-edit-form" variant="primary" loading={saving}>Simpan</Button></>}>
        <form id="user-edit-form" onSubmit={handleEdit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <FormField label="Nama Lengkap" required value={editForm.full_name} onChange={(e) => { idemRef.current = makeIdemKey(); setEditForm((p) => ({ ...p, full_name: e.target.value })) }} />
          <FormField label="Role" as="select" value={editForm.role} onChange={(e) => { idemRef.current = makeIdemKey(); setEditForm((p) => ({ ...p, role: e.target.value })) }} options={[{ value: 'operator', label: 'Operator' }, { value: 'admin', label: 'Admin' }]} />
          <FormField label="Status Akun" as="select" value={editForm.is_active} onChange={(e) => { idemRef.current = makeIdemKey(); setEditForm((p) => ({ ...p, is_active: e.target.value })) }} options={[{ value: 'true', label: 'Aktif' }, { value: 'false', label: 'Nonaktif' }]} />
          {modalError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{modalError}</div>}
        </form>
      </Modal>

      <Modal open={Boolean(resetTarget)} onClose={() => !saving && setResetTarget(null)} size="sm" title={`Reset Password: ${resetTarget?.email || resetTarget?.full_name || ''}`} footer={<><Button variant="ghost" onClick={() => setResetTarget(null)} disabled={saving}>Batal</Button><Button type="submit" form="user-reset-form" variant="danger" loading={saving}>Simpan Password Baru</Button></>}>
        <form id="user-reset-form" onSubmit={handleReset} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={{ display: 'grid', gap: 'var(--space-1, 4px)' }}>
            <FormField label="Password Baru" type={showResetPw ? 'text' : 'password'} required value={resetPassword} onChange={(e) => { idemRef.current = makeIdemKey(); setResetPassword(e.target.value) }} placeholder="Masukkan password baru" />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="ghost" size="sm" onClick={() => setShowResetPw((v) => !v)} aria-pressed={showResetPw}>{showResetPw ? 'Sembunyikan' : 'Lihat'}</Button>
            </div>
          </div>
          {modalError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{modalError}</div>}
        </form>
      </Modal>
    </Card>
  )
}
