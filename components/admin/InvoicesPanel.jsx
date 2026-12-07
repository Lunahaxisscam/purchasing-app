import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField, Modal } from '../ui'
import { apiFetch, getAccessToken, todayWib } from '../../lib/v2/clientAuth'
import { gridStyle, listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull, formatRpThousands } from '../../lib/format/currency'
import { InvoiceCancelModal, InvoicePayModal } from './InvoiceModals'

const emptyItem = () => ({ description: '', qty: '1', unit_price: '0' })

function computePaid(row) {
  if (Array.isArray(row?.sales_invoice_payments)) {
    return row.sales_invoice_payments.reduce((s, p) => s + Number(p.amount || 0), 0)
  }
  if (row?.amount_paid !== undefined && row?.amount_paid !== null) return Number(row.amount_paid) || 0
  if (row?.paid_amount !== undefined && row?.paid_amount !== null) return Number(row.paid_amount) || 0
  if (row?.remaining_amount !== undefined && row?.remaining_amount !== null) {
    return Math.max(0, Number(row?.total_amount || 0) - Number(row.remaining_amount || 0))
  }
  return 0
}

function computeRemaining(row) {
  if (row?.remaining_amount !== undefined && row?.remaining_amount !== null) return Math.max(0, Number(row.remaining_amount) || 0)
  if (row?.amount_due !== undefined && row?.amount_due !== null) return Math.max(0, Number(row.amount_due) || 0)
  return Math.max(0, Number(row?.total_amount || 0) - computePaid(row))
}

export default function InvoicesPanel() {
  const [rows, setRows] = useState([])
  const [refs, setRefs] = useState({ customers: [], projects: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [brandFilter, setBrandFilter] = useState('all')
  const [draftOpen, setDraftOpen] = useState(false)
  const [form, setForm] = useState({ id: null, brand: 'NOIR', customer_id: '', project_id: '', due_date: '', notes: '', items: [emptyItem()] })
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [payTarget, setPayTarget] = useState(null)
  const [payForm, setPayForm] = useState({ amount: '', paid_at: todayWib(), payment_ref: '', proof_path: '', notes: '' })
  const [payError, setPayError] = useState('')
  const [cancelTarget, setCancelTarget] = useState(null)
  const [cancelError, setCancelError] = useState('')
  const [busyId, setBusyId] = useState(null)
  const idemRef = useRef(makeIdemKey())
  const paySeqRef = useRef(0)

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [iRes, cRes, pRes] = await Promise.all([apiFetch('/api/v2/invoices?limit=200'), apiFetch('/api/v2/customers?limit=200'), apiFetch('/api/v2/projects?limit=200')])
    setLoading(false)
    if (!iRes.ok && iRes.status !== 501) setError(iRes.error?.message || 'Gagal memuat daftar invoice.')
    setRows(listFrom(iRes)); setRefs({ customers: listFrom(cRes), projects: listFrom(pRes) })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const customerMap = useMemo(() => new Map(refs.customers.map((c) => [c.id, c.name])), [refs.customers])
  const openCreate = (brand) => {
    idemRef.current = makeIdemKey(); setFormError('')
    setForm({ id: null, brand, customer_id: refs.customers[0]?.id || '', project_id: '', due_date: '', notes: '', items: [emptyItem()] })
    setDraftOpen(true)
  }

  async function openEdit(r) {
    setBusyId(r.id); setError(''); setFormError(''); idemRef.current = makeIdemKey()
    const res = await apiFetch(`/api/v2/invoices/${r.id}`)
    setBusyId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat detail draf invoice.'); return }
    const d = res.data || r
    const rawItems = Array.isArray(d.sales_invoice_items) ? d.sales_invoice_items : (Array.isArray(d.items) ? d.items : [])
    setForm({
      id: d.id, brand: d.brand || r.brand || 'NOIR', customer_id: d.customer_id || '', project_id: d.project_id || '',
      due_date: d.due_date ? String(d.due_date).slice(0, 10) : '', notes: d.metadata?.notes ?? d.notes ?? '',
      items: rawItems.length ? rawItems.map((it) => ({ description: it.description || '', qty: String(it.qty ?? 1), unit_price: String(it.unit_price ?? 0) })) : [emptyItem()]
    })
    setDraftOpen(true)
  }

  async function openPay(r) {
    const seq = ++paySeqRef.current
    setBusyId(r.id); setError(''); setPayError(''); idemRef.current = makeIdemKey()
    let detail = r
    let detailFailed = false
    let failMsg = ''
    if (r.remaining_amount === undefined && r.paid_amount === undefined && r.amount_paid === undefined && !Array.isArray(r.sales_invoice_payments)) {
      const res = await apiFetch(`/api/v2/invoices/${r.id}`)
      if (seq !== paySeqRef.current) return
      if (!res.ok || !res.data) {
        detailFailed = true
        failMsg = res.error?.message || 'Gagal memuat detail sisa tagihan invoice.'
      } else {
        detail = res.data
      }
    }
    setBusyId(null)
    const remaining = detailFailed ? null : computeRemaining(detail)
    setPayError(failMsg)
    setPayTarget({ ...detail, remaining, detailFailed })
    setPayForm({ amount: !detailFailed && remaining > 0 ? String(remaining) : '', paid_at: todayWib(), payment_ref: '', proof_path: '', notes: '' })
  }
  const closePay = () => { paySeqRef.current += 1; setBusyId(null); setPayTarget(null); setPayError('') }

  const updateForm = (k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: v })) }
  const updateItem = (idx, k, v) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, items: p.items.map((it, i) => (i === idx ? { ...it, [k]: v } : it)) })) }
  const updatePay = (k) => (e) => { idemRef.current = makeIdemKey(); setPayForm((p) => ({ ...p, [k]: e.target.value })) }

  async function handleSaveDraft(e) {
    e.preventDefault()
    if (!form.customer_id) { setFormError('Customer wajib dipilih.'); return }
    const items = form.items.filter((it) => it.description.trim() && Number(it.qty) > 0)
    if (!items.length) { setFormError('Tambahkan minimal 1 item invoice.'); return }
    setSaving(true); setFormError('')
    const body = {
      ...(form.id ? {} : { brand: form.brand }), customer_id: form.customer_id, project_id: form.project_id || null,
      due_date: form.due_date || null, notes: form.notes.trim() || null,
      items: items.map((it) => ({ description: it.description.trim(), qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price || 0)) }))
    }
    const res = await apiFetch(form.id ? `/api/v2/invoices/${form.id}` : '/api/v2/invoices', {
      method: form.id ? 'PATCH' : 'POST', idempotencyKey: idemRef.current, body
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan draf invoice.'); return }
    setDraftOpen(false); await loadData()
  }

  async function runAction(id, action, body = {}, idempotencyKey = null) {
    setBusyId(id); setError('')
    const res = await apiFetch(`/api/v2/invoices/${id}/${action}`, { method: 'POST', idempotencyKey: idempotencyKey || makeIdemKey(), body })
    setBusyId(null)
    if (!res.ok) { const msg = res.error?.message || `Gagal memproses aksi ${action}.`; setError(msg); return { ok: false, error: msg } }
    await loadData()
    return { ok: true, error: null }
  }

  async function confirmCancel() {
    if (!cancelTarget) return
    setCancelError('')
    const res = await runAction(cancelTarget.id, 'cancel', {}, idemRef.current)
    if (!res.ok) { setCancelError(res.error); return }
    idemRef.current = makeIdemKey()
    setCancelTarget(null)
  }

  async function handlePay(e) {
    e.preventDefault()
    if (payTarget?.detailFailed) return
    const payment_ref = payForm.payment_ref.trim() || null
    const proof_path = payForm.proof_path.trim() || null
    if (Number(payForm.amount) <= 0 || (!payment_ref && !proof_path)) {
      setPayError('Nominal (> 0) dan minimal salah satu dari Referensi Pembayaran atau Bukti Transfer wajib diisi.'); return
    }
    setSaving(true); setPayError('')
    const res = await apiFetch(`/api/v2/invoices/${payTarget.id}/pay`, {
      method: 'POST', idempotencyKey: idemRef.current,
      body: { amount: String(Number(payForm.amount)), paid_at: payForm.paid_at, payment_ref, proof_path, notes: payForm.notes.trim() || null }
    })
    setSaving(false)
    if (!res.ok) { setPayError(res.error?.message || 'Gagal mencatat pembayaran.'); return }
    setPayTarget(null); await loadData()
  }

  async function handlePdf(row) {
    setBusyId(row.id); setError('')
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/v2/invoices/${row.id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error('Unduh PDF invoice belum tersedia.')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = `${row.invoice_number || 'DRAFT'}.pdf`; a.click()
      URL.revokeObjectURL(url)
    } catch (err) { setError(err?.message || 'Gagal mengunduh PDF.') } finally { setBusyId(null) }
  }

  const visibleRows = useMemo(() => rows.filter((r) => brandFilter === 'all' || r.brand === brandFilter), [rows, brandFilter])
  const draftTotal = form.items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)

  const columns = useMemo(() => ([
    { key: 'invoice_number', label: 'No. Invoice', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.invoice_number || 'DRAF'}</div><div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.brand} - {customerMap.get(r.customer_id) || 'Customer'}</div></div> },
    { key: 'total_amount', label: 'Total', numeric: true, render: (r) => (r.brand === 'NOIR' ? `${formatRpThousands(r.total_amount)} rb (${formatRpFull(r.total_amount)})` : formatRpFull(r.total_amount)) },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'DRAFT'} /> }
  ]), [customerMap])

  return (
    <Card
      title="Invoice Penjualan" subtitle="Buat draf langsung per brand, terbitkan nomor resmi, catat bayar, atau unduh PDF."
      actions={<><Button variant="primary" size="sm" leftIcon="plus" onClick={() => openCreate('NOIR')}>Invoice Noir</Button><Button variant="secondary" size="sm" leftIcon="plus" onClick={() => openCreate('KABINEKU')}>Invoice Kabineku</Button></>}
    >
      <DataTable
        ariaLabel="Tabel invoice penjualan" columns={columns} rows={visibleRows} loading={loading} error={error} onRetry={loadData} searchable
        filters={[{ key: 'all', label: 'Semua', count: rows.length }, { key: 'NOIR', label: 'Noir', count: rows.filter((r) => r.brand === 'NOIR').length }, { key: 'KABINEKU', label: 'Kabineku', count: rows.filter((r) => r.brand === 'KABINEKU').length }]}
        activeFilter={brandFilter} onFilterChange={setBrandFilter} onResetFilters={() => setBrandFilter('all')} emptyMessage="Belum ada invoice penjualan."
        renderActions={(r) => {
          const hasPartialPaid = computePaid(r) > 0
          return (
            <>
              {r.status === 'DRAFT' && <Button variant="secondary" size="sm" loading={busyId === r.id} onClick={() => openEdit(r)}>Edit</Button>}
              {r.status === 'DRAFT' && <Button variant="primary" size="sm" loading={busyId === r.id} onClick={() => runAction(r.id, 'issue')}>Terbitkan</Button>}
              {r.status === 'TERBIT' && <Button variant="primary" size="sm" loading={busyId === r.id} onClick={() => openPay(r)}>Catat Bayar</Button>}
              {r.status === 'DRAFT' && <Button variant="danger" size="sm" loading={busyId === r.id} onClick={() => runAction(r.id, 'cancel')}>Batal</Button>}
              {r.status === 'TERBIT' && !hasPartialPaid && <Button variant="danger" size="sm" loading={busyId === r.id} onClick={() => { idemRef.current = makeIdemKey(); setCancelError(''); setCancelTarget(r) }}>Batal</Button>}
              <Button variant="ghost" size="sm" loading={busyId === r.id} onClick={() => handlePdf(r)}>Unduh PDF</Button>
            </>
          )
        }}
      />

      <Modal open={draftOpen} onClose={() => !saving && setDraftOpen(false)} size="lg" title={form.id ? `Edit Draf ${form.brand}` : `Buat Draf Invoice ${form.brand}`} footer={<><Button variant="ghost" onClick={() => setDraftOpen(false)} disabled={saving}>Tutup</Button><Button type="submit" form="inv-draft-form" variant="primary" loading={saving}>Simpan Draf</Button></>}>
        <form id="inv-draft-form" onSubmit={handleSaveDraft} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={gridStyle(160, 'var(--space-2, 8px)')}>
            <FormField label="Customer" as="select" required value={form.customer_id} onChange={(e) => updateForm('customer_id', e.target.value)} options={[{ value: '', label: 'Pilih customer...' }, ...refs.customers.map((c) => ({ value: c.id, label: c.name }))]} />
            <FormField label="Proyek (Opsional)" as="select" value={form.project_id} onChange={(e) => updateForm('project_id', e.target.value)} options={[{ value: '', label: 'Tanpa proyek' }, ...refs.projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
            <FormField label="Jatuh Tempo" type="date" value={form.due_date} onChange={(e) => updateForm('due_date', e.target.value)} />
          </div>
          {form.items.map((it, idx) => (
            <div key={idx} style={{ ...gridStyle(120, 'var(--space-2, 8px)'), alignItems: 'end' }}>
              <FormField label="Deskripsi" required value={it.description} onChange={(e) => updateItem(idx, 'description', e.target.value)} />
              <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => updateItem(idx, 'qty', e.target.value)} />
              <FormField label="Harga Satuan" type="number" min="0" step="any" required value={it.unit_price} onChange={(e) => updateItem(idx, 'unit_price', e.target.value)} />
              {form.items.length > 1 && <Button variant="ghost" size="sm" onClick={() => setForm((p) => ({ ...p, items: p.items.filter((_, i) => i !== idx) }))}>Hapus</Button>}
            </div>
          ))}
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2, 8px)' }}>
            <Button variant="secondary" size="sm" leftIcon="plus" onClick={() => setForm((p) => ({ ...p, items: [...p.items, emptyItem()] }))}>Tambah Item</Button>
            <div style={{ textAlign: 'right', fontSize: '0.875rem' }}>
              {form.brand === 'NOIR' && <div style={{ color: 'var(--text-muted)' }}>Ringkasan Rp (000): <strong>{formatRpThousands(draftTotal)}</strong></div>}
              <div>Jumlah yang harus dibayar: <strong>{formatRpFull(draftTotal)}</strong></div>
            </div>
          </div>
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => updateForm('notes', e.target.value)} />
          {formError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{formError}</div>}
        </form>
      </Modal>

      <InvoicePayModal
        target={payTarget} saving={saving} form={payForm} error={payError}
        onClose={closePay} onRetryDetail={openPay} onUpdateField={updatePay} onSubmit={handlePay}
      />

      <InvoiceCancelModal
        target={cancelTarget} busy={busyId === cancelTarget?.id}
        customerName={customerMap.get(cancelTarget?.customer_id)} error={cancelError}
        onClose={() => setCancelTarget(null)} onConfirm={confirmCancel}
      />
    </Card>
  )
}
