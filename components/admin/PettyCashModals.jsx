import React, { useEffect, useRef, useState } from 'react'
import { Button, FormField, Modal } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { cleanProjectName, gridStyle, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const PROJECT_CATS = [
  { value: 'MATERIAL', label: 'Biaya Material (MATERIAL)' },
  { value: 'EXTRA', label: 'Biaya Lain Proyek (EXTRA)' }
]
const OPERATING_CATS = [
  { value: 'BEBAN_WS', label: 'Beban Workshop (BEBAN_WS)' },
  { value: 'OPERASIONAL', label: 'Operasional / Transport (OPERASIONAL)' },
  { value: 'GAJI', label: 'Gaji / Bonus (GAJI)' },
  { value: 'LAINNYA', label: 'Lainnya (LAINNYA)' }
]
const totalPreviewBox = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px',
  background: 'var(--sand-soft)', border: '1px solid var(--sand-border)', borderRadius: 'var(--r-sm, 8px)',
  padding: 'var(--space-2, 8px) var(--space-3, 12px)', fontSize: 'var(--text-sm, 0.875rem)'
}
const errBox = { color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }

export function PettyCashTopupModal({ open, onClose, onSaved }) {
  const [form, setForm] = useState({ entry_date: todayWib(), amount: '', description: 'Top Up Kas Kecil', receipt_path: '', notes: '' })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  useEffect(() => {
    if (!open) return
    idemRef.current = makeIdemKey()
    setError('')
    setForm({ entry_date: todayWib(), amount: '', description: 'Top Up Kas Kecil', receipt_path: '', notes: '' })
  }, [open])

  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    const amt = Number(form.amount)
    if (!form.entry_date || !Number.isFinite(amt) || amt <= 0) { setError('Tanggal dan nominal top-up (> 0) wajib diisi.'); return }
    setSaving(true); setError('')
    const res = await apiFetch('/api/v2/petty-cash/topups', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        entry_date: form.entry_date, amount: String(amt),
        description: form.description.trim() || 'Top Up Kas Kecil',
        receipt_path: form.receipt_path.trim() || null, notes: form.notes.trim() || null
      }
    })
    setSaving(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal mencatat top-up kas kecil.'); return }
    idemRef.current = makeIdemKey()
    await onSaved?.()
    onClose()
  }

  return (
    <Modal
      open={open} onClose={() => !saving && onClose()} size="md" title="Top Up Kas Kecil"
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="pc-topup-form" variant="primary" loading={saving}>Simpan Top Up</Button></>}
    >
      <form id="pc-topup-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={gridStyle(160)}>
          <FormField label="Tanggal" type="date" required value={form.entry_date} onChange={setField('entry_date')} />
          <FormField label="Nominal (Rp)" type="number" min="1" step="any" required placeholder="1000000" value={form.amount} onChange={setField('amount')} />
        </div>
        <FormField label="Deskripsi" required value={form.description} onChange={setField('description')} />
        <FormField label="Link Bukti (Opsional)" value={form.receipt_path} onChange={setField('receipt_path')} placeholder="https://... atau no. referensi" />
        <FormField label="Catatan (Opsional)" as="textarea" rows={2} value={form.notes} onChange={setField('notes')} />
        {error && <div role="alert" style={errBox}>{error}</div>}
      </form>
    </Modal>
  )
}

export function PettyCashExpenseModal({ open, projects, onClose, onSaved }) {
  const initExp = () => ({
    entry_date: todayWib(), allocation_type: 'PROJECT', project_id: projects[0]?.id || '',
    cost_category: 'MATERIAL', description: '', qty: '1', unit_price: '', receipt_path: '', notes: ''
  })
  const [form, setForm] = useState(initExp)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  useEffect(() => {
    if (!open) return
    idemRef.current = makeIdemKey()
    setError('')
    setForm({
      entry_date: todayWib(), allocation_type: projects.length ? 'PROJECT' : 'OPERATING',
      project_id: projects[0]?.id || '', cost_category: projects.length ? 'MATERIAL' : 'BEBAN_WS',
      description: '', qty: '1', unit_price: '', receipt_path: '', notes: ''
    })
  }, [open, projects])

  const setField = (k) => (e) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: e.target.value })) }
  const handleAllocChange = (e) => {
    const next = e.target.value
    idemRef.current = makeIdemKey()
    setForm((p) => ({
      ...p, allocation_type: next,
      project_id: next === 'PROJECT' ? (p.project_id || projects[0]?.id || '') : '',
      cost_category: next === 'PROJECT' ? 'MATERIAL' : 'BEBAN_WS'
    }))
  }

  const qtyNum = Number(form.qty || 0)
  const priceNum = Number(form.unit_price || 0)
  const liveTotal = Number.isFinite(qtyNum) && Number.isFinite(priceNum) ? Math.round(qtyNum * priceNum * 100) / 100 : 0

  async function handleSubmit(e) {
    e.preventDefault()
    if (saving) return
    if (form.allocation_type === 'PROJECT' && !form.project_id) { setError('Pilih proyek aktif tujuan pengeluaran.'); return }
    if (!form.description.trim() || !(qtyNum > 0) || !(priceNum >= 0) || !(liveTotal > 0)) {
      setError('Deskripsi, Qty (> 0), dan Harga Satuan dengan total > 0 wajib diisi.'); return
    }
    setSaving(true); setError('')
    const res = await apiFetch('/api/v2/petty-cash/expenses', {
      method: 'POST', idempotencyKey: idemRef.current,
      body: {
        entry_date: form.entry_date, allocation_type: form.allocation_type,
        project_id: form.allocation_type === 'PROJECT' ? form.project_id : null,
        cost_category: form.cost_category, description: form.description.trim(),
        qty: String(qtyNum), unit_price: String(priceNum),
        receipt_path: form.receipt_path.trim() || null, notes: form.notes.trim() || null
      }
    })
    setSaving(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal mencatat pengeluaran kas kecil.'); return }
    idemRef.current = makeIdemKey()
    await onSaved?.()
    onClose()
  }

  return (
    <Modal
      open={open} onClose={() => !saving && onClose()} size="md" title="Catat Pengeluaran Kas Kecil"
      description="Otomatis masuk ke biaya proyek atau beban operasional perusahaan."
      footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button><Button type="submit" form="pc-expense-form" variant="primary" loading={saving}>Simpan Pengeluaran</Button></>}
    >
      <form id="pc-expense-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={gridStyle(160)}>
          <FormField label="Tanggal" type="date" required value={form.entry_date} onChange={setField('entry_date')} />
          <FormField label="Alokasi" as="select" required value={form.allocation_type} onChange={handleAllocChange} options={[{ value: 'PROJECT', label: 'Proyek' }, { value: 'OPERATING', label: 'Operasional / WS' }]} />
        </div>
        {form.allocation_type === 'PROJECT' ? (
          <div style={gridStyle(160)}>
            <FormField label="Proyek Aktif" as="select" required value={form.project_id} onChange={setField('project_id')} options={[{ value: '', label: 'Pilih proyek aktif...' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${cleanProjectName(p.code, p.name)}` : p.name }))]} />
            <FormField label="Kategori Biaya Proyek" as="select" required value={form.cost_category} onChange={setField('cost_category')} options={PROJECT_CATS} />
          </div>
        ) : (
          <FormField label="Kategori Operasional" as="select" required value={form.cost_category} onChange={setField('cost_category')} options={OPERATING_CATS} />
        )}
        <FormField label="Deskripsi" required value={form.description} onChange={setField('description')} placeholder="Contoh: Beli lem kuning / bensin kirim / baut workshop" />
        <div style={gridStyle(140)}>
          <FormField label="Qty" type="number" min="0.001" step="any" required value={form.qty} onChange={setField('qty')} />
          <FormField label="Harga Satuan (Rp)" type="number" min="0" step="any" required placeholder="50000" value={form.unit_price} onChange={setField('unit_price')} />
        </div>
        <div style={totalPreviewBox}>
          <span>Total = Qty &times; Harga</span>
          <strong>{formatRpFull(liveTotal > 0 ? liveTotal : 0)}</strong>
        </div>
        <FormField label="Link Bukti (Opsional)" value={form.receipt_path} onChange={setField('receipt_path')} placeholder="https://... atau no. referensi struk" />
        <FormField label="Catatan (Opsional)" as="textarea" rows={2} value={form.notes} onChange={setField('notes')} />
        {error && <div role="alert" style={errBox}>{error}</div>}
      </form>
    </Modal>
  )
}

export function PettyCashVoidModal({ target, onClose, onVoided }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [voiding, setVoiding] = useState(false)
  const idemRef = useRef(makeIdemKey())

  useEffect(() => {
    if (!target) return
    idemRef.current = makeIdemKey()
    setReason('')
    setError('')
  }, [target])

  async function handleVoid(e) {
    e.preventDefault()
    if (!target || voiding) return
    if (!reason.trim()) { setError('Alasan pembatalan (void) wajib diisi.'); return }
    setVoiding(true); setError('')
    const res = await apiFetch(`/api/v2/petty-cash/${target.id}/void`, {
      method: 'POST', idempotencyKey: idemRef.current, body: { reason: reason.trim() }
    })
    setVoiding(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal melakukan void transaksi kas kecil.'); return }
    idemRef.current = makeIdemKey()
    await onVoided?.()
    onClose()
  }

  return (
    <Modal
      open={Boolean(target)} onClose={() => !voiding && onClose()} size="sm" title="Void Transaksi Kas Kecil"
      footer={<><Button variant="ghost" onClick={onClose} disabled={voiding}>Batal</Button><Button type="submit" form="pc-void-form" variant="danger" loading={voiding}>Konfirmasi Void</Button></>}
    >
      <form id="pc-void-form" onSubmit={handleVoid} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={{ fontSize: 'var(--text-sm, 0.875rem)' }}>
          {target?.description || '—'} — <strong>{formatRpFull(target?.amount || 0)}</strong>
        </div>
        <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--danger-ink)', fontWeight: 500 }}>
          Catatan Finance Proyek atau Beban Operasional terkait (bila ada) ikut dibatalkan saat transaksi ini di-void.
        </div>
        <FormField label="Alasan Void" as="textarea" required rows={3} value={reason} onChange={(e) => { idemRef.current = makeIdemKey(); setReason(e.target.value) }} error={error} placeholder="Jelaskan alasan pembatalan transaksi ini..." />
      </form>
    </Modal>
  )
}
