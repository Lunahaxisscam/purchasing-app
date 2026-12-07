import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { gridStyle, makeIdemKey } from '../../lib/v2/uiHelpers'

const boxStyle = {
  display: 'grid', gap: 'var(--space-2, 8px)', padding: 'var(--space-3, 12px)',
  background: 'var(--sand-soft)', border: '1px solid var(--sand-border)', borderRadius: 'var(--r-sm, 8px)'
}

export default function ProjectFormModal({
  open, onClose, editing, form, formError, saving, isAdmin, canAddCustomer,
  customers, onFieldChange, onSelectCustomer, onCustomerCreated, onSubmit,
}) {
  const [quickOpen, setQuickOpen] = useState(false)
  const [custName, setCustName] = useState('')
  const [custPhone, setCustPhone] = useState('')
  const [custError, setCustError] = useState('')
  const [creatingCust, setCreatingCust] = useState(false)
  const custIdemRef = useRef(makeIdemKey())

  useEffect(() => {
    if (!open) return
    setQuickOpen(false); setCustName(''); setCustPhone(''); setCustError('')
    custIdemRef.current = makeIdemKey()
  }, [open, editing?.id])

  const sortedCustomers = useMemo(
    () => [...customers].sort((a, b) => String(a?.name || '').localeCompare(String(b?.name || ''), 'id', { sensitivity: 'base' })),
    [customers]
  )

  async function handleCreateCustomer() {
    const cleanName = custName.trim()
    if (!cleanName) { setCustError('Nama customer wajib diisi.'); return }
    if (creatingCust) return
    setCreatingCust(true); setCustError('')
    const body = { name: cleanName, ...(custPhone.trim() ? { phone: custPhone.trim() } : {}) }
    const res = await apiFetch('/api/v2/customers', { method: 'POST', idempotencyKey: custIdemRef.current, body })
    setCreatingCust(false)
    if (!res.ok || !res.data?.id) {
      setCustError(res.error?.message || 'Gagal menambahkan customer baru.')
      return
    }
    custIdemRef.current = makeIdemKey()
    onCustomerCreated?.(res.data)
    onSelectCustomer?.(res.data.id)
    setCustName(''); setCustPhone(''); setQuickOpen(false)
  }

  return (
    <Modal
      open={open} onClose={() => !saving && !creatingCust && onClose()} size="md"
      title={editing ? `Edit Project: ${editing.name}` : 'Tambah Project Baru'}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving || creatingCust}>Batal</Button>
          <Button type="submit" form="project-form" variant="primary" loading={saving} disabled={creatingCust}>
            {editing ? 'Simpan Perubahan' : 'Simpan Project'}
          </Button>
        </>
      )}
    >
      <form id="project-form" onSubmit={onSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <FormField label="Kode Proyek" required={!editing} disabled={Boolean(editing)} value={form.code} onChange={onFieldChange('code')} placeholder="Contoh: 109" />
        <FormField label="Nama Proyek" required value={form.name} onChange={onFieldChange('name')} placeholder="Nama proyek interior / fit-out" />
        {isAdmin && (
          <div style={{ display: 'grid', gap: 'var(--space-2, 8px)' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 'var(--space-2, 8px)' }}>
              <div style={{ flex: '1 1 220px' }}>
                <FormField
                  label="Customer (Opsional)" as="select" value={form.customer_id} onChange={onFieldChange('customer_id')}
                  options={[{ value: '', label: 'Tanpa customer' }, ...sortedCustomers.map((c, idx) => ({ value: c.id, label: `${idx + 1}. ${c.name}` }))]}
                />
              </div>
              {canAddCustomer && (
                <Button
                  type="button" variant="secondary" size="sm" leftIcon={quickOpen ? 'close' : 'plus'}
                  disabled={saving || creatingCust}
                  onClick={() => { custIdemRef.current = makeIdemKey(); setCustError(''); setQuickOpen((p) => !p) }}
                >
                  {quickOpen ? 'Tutup' : 'Tambah Customer'}
                </Button>
              )}
            </div>

            {canAddCustomer && quickOpen && (
              <div style={boxStyle}>
                <div style={{ fontSize: 'var(--text-xs, 0.75rem)', fontWeight: 600, color: 'var(--charcoal-ink)' }}>Tambah Customer Baru</div>
                <div style={gridStyle(150, 'var(--space-2, 8px)')}>
                  <FormField
                    label="Nama Customer (Wajib)" placeholder="Contoh: PT Karya Bersama" value={custName}
                    onChange={(e) => { custIdemRef.current = makeIdemKey(); setCustName(e.target.value) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateCustomer() } }}
                  />
                  <FormField
                    label="No. HP (Opsional)" placeholder="0812..." value={custPhone}
                    onChange={(e) => { custIdemRef.current = makeIdemKey(); setCustPhone(e.target.value) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateCustomer() } }}
                  />
                </div>
                {custError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-xs, 0.75rem)', fontWeight: 500 }}>{custError}</div>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2, 8px)' }}>
                  <Button type="button" variant="ghost" size="xs" disabled={creatingCust} onClick={() => setQuickOpen(false)}>Batal</Button>
                  <Button type="button" variant="primary" size="xs" loading={creatingCust} onClick={handleCreateCustomer}>Simpan Customer</Button>
                </div>
              </div>
            )}
          </div>
        )}
        <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={onFieldChange('notes')} />
        {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
      </form>
    </Modal>
  )
}
