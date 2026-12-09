import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull, formatRpThousands } from '../../lib/format/currency'
import { InvoiceCancelModal, InvoicePayModal } from './InvoiceModals'
import InvoiceFormModal from './InvoiceFormModal'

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
  const [refs, setRefs] = useState({ customers: [], projects: [], boqs: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [brandFilter, setBrandFilter] = useState('all')
  const [draftOpen, setDraftOpen] = useState(false)
  const [draftBrand, setDraftBrand] = useState('NOIR')
  const [editDraft, setEditDraft] = useState(null)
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
    const [iRes, cRes, pRes, bRes] = await Promise.all([
      apiFetch('/api/v2/invoices?limit=200', { retryInvalidSession: true }),
      apiFetch('/api/v2/customers?limit=200', { retryInvalidSession: true }),
      apiFetch('/api/v2/projects?limit=200', { retryInvalidSession: true }),
      apiFetch('/api/v2/boqs?limit=200', { retryInvalidSession: true }),
    ])
    setLoading(false)
    if (!iRes.ok) setError(iRes.error?.message || 'Gagal memuat daftar invoice.')
    setRows(listFrom(iRes))
    setRefs({ customers: listFrom(cRes), projects: listFrom(pRes), boqs: listFrom(bRes) })
  }, [])

  useEffect(() => { loadData() }, [loadData])

  const customerMap = useMemo(() => new Map(refs.customers.map((c) => [c.id, c.name])), [refs.customers])
  const openCreate = (brand) => { setDraftBrand(brand); setEditDraft(null); setDraftOpen(true) }

  async function openEdit(r) {
    setBusyId(r.id); setError('')
    const res = await apiFetch(`/api/v2/invoices/${r.id}`, { retryInvalidSession: true })
    setBusyId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat detail draf invoice.'); return }
    setEditDraft(res.data || r); setDraftOpen(true)
  }

  async function openPay(r) {
    const seq = ++paySeqRef.current
    setBusyId(r.id); setError(''); setPayError(''); idemRef.current = makeIdemKey()
    let detail = r
    let detailFailed = false
    let failMsg = ''
    if (r.remaining_amount === undefined && r.paid_amount === undefined && r.amount_paid === undefined && !Array.isArray(r.sales_invoice_payments)) {
      const res = await apiFetch(`/api/v2/invoices/${r.id}`, { retryInvalidSession: true })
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
  const updatePay = (k) => (e) => { idemRef.current = makeIdemKey(); setPayForm((p) => ({ ...p, [k]: e.target.value })) }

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
      const res = await apiFetch(`/api/v2/invoices/${row.id}/pdf`, { retryInvalidSession: true, binary: true })
      if (!res.ok) throw new Error(res.error?.message || 'Unduh PDF invoice belum tersedia.')
      const url = URL.createObjectURL(res.data)
      const a = document.createElement('a'); a.href = url; a.download = `${row.invoice_number || 'DRAFT'}.pdf`; a.click()
      URL.revokeObjectURL(url)
    } catch (err) { setError(err?.message || 'Gagal mengunduh PDF.') } finally { setBusyId(null) }
  }

  const visibleRows = useMemo(() => rows.filter((r) => brandFilter === 'all' || r.brand === brandFilter), [rows, brandFilter])

  const columns = useMemo(() => ([
    { key: 'invoice_number', label: 'No. Invoice', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.invoice_number || 'DRAF'}</div><div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{r.brand} - {customerMap.get(r.customer_id) || 'Customer'}</div></div> },
    { key: 'total_amount', label: 'Total', numeric: true, render: (r) => (r.brand === 'NOIR' ? `${formatRpThousands(r.total_amount)} rb (${formatRpFull(r.total_amount)})` : formatRpFull(r.total_amount)) },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'DRAFT'} /> }
  ]), [customerMap])

  return (
    <Card
      title="Invoice Penjualan"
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

      <InvoiceFormModal
        open={draftOpen} initialBrand={draftBrand} editDraft={editDraft}
        boqs={refs.boqs} customers={refs.customers} projects={refs.projects}
        onClose={() => setDraftOpen(false)}
        onSaved={async () => { setDraftOpen(false); await loadData() }}
      />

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
