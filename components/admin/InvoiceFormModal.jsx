import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, FormField, Modal } from '../ui'
import { apiFetch, todayWib } from '../../lib/v2/clientAuth'
import { gridStyle, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull, formatRpThousands } from '../../lib/format/currency'

const DEFAULT_TERMS = () => [
  { label: 'Down Payment', pct: '50' },
  { label: 'Term 2', pct: '40' },
  { label: 'Term 3', pct: '10' },
]

const fmtIdr = (n) => Math.round(Number(n) || 0).toLocaleString('id-ID')

function extractBoqTotal(boq) {
  if (!boq) return 0
  const direct = boq.quotation_total ?? boq.grand_total ?? boq.total ?? boq.total_amount
  if (direct !== undefined && direct !== null && direct !== '') return Math.round(Number(direct) || 0)
  const items = Array.isArray(boq.items) ? boq.items : (Array.isArray(boq.boq_items) ? boq.boq_items : [])
  return Math.round(items.reduce((s, it) => s + Number(it.line_total ?? (Number(it.qty || 0) * Number(it.unit_price || 0))), 0))
}

function suggestInvoiceNo(project, issueDate) {
  const yy = String(issueDate || todayWib()).slice(2, 4) || '26'
  const digits = String(project?.code || '').replace(/\D/g, '')
  const code = digits ? digits.slice(-3).padStart(3, '0') : '001'
  return `NL${yy}/${code}/01`
}

function buildScheduleText({ projectName, totalProject, terms, activeIdx }) {
  const active = terms[activeIdx] || terms[0] || { label: 'Down Payment', pct: 0 }
  const lines = [
    active.label || `Term ${activeIdx + 1}`,
    `for project ${projectName || '-'}`,
    '',
    'Payment Schedule:',
    `Total Project: IDR ${fmtIdr(totalProject)}`,
    ...terms.map((t, i) => {
      const amt = Math.round((totalProject * (Number(t.pct) || 0)) / 100)
      const row = `Term ${i + 1} (${Number(t.pct) || 0}%): IDR ${fmtIdr(amt)}`
      return i === activeIdx ? `**${row}**` : row
    }),
  ]
  return lines.join('\n')
}

export default function InvoiceFormModal({ open, initialBrand = 'NOIR', editDraft, boqs, customers, projects, onClose, onSaved }) {
  const [brand, setBrand] = useState(initialBrand)
  const [boqId, setBoqId] = useState('')
  const [projectId, setProjectId] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [totalProject, setTotalProject] = useState('0')
  const [terms, setTerms] = useState(DEFAULT_TERMS)
  const [activeIdx, setActiveIdx] = useState(0)
  const [invoiceNo, setInvoiceNo] = useState('')
  const [issueDate, setIssueDate] = useState(todayWib())
  const [dueDate, setDueDate] = useState('')
  const [tax, setTax] = useState('0')
  const [notes, setNotes] = useState('')
  const [editItems, setEditItems] = useState([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const boqMap = useMemo(() => new Map(boqs.map((b) => [b.id, b])), [boqs])

  useEffect(() => {
    if (!open) return
    idemRef.current = makeIdemKey(); setError('')
    if (editDraft) {
      const raw = Array.isArray(editDraft.sales_invoice_items) ? editDraft.sales_invoice_items : (editDraft.items || [])
      setBrand(editDraft.brand || 'NOIR'); setCustomerId(editDraft.customer_id || ''); setProjectId(editDraft.project_id || '')
      setDueDate(editDraft.due_date ? String(editDraft.due_date).slice(0, 10) : '')
      setNotes(editDraft.metadata?.notes ?? editDraft.notes ?? '')
      setEditItems(raw.length ? raw.map((it) => ({ description: it.description || '', qty: String(it.qty ?? 1), unit_price: String(it.unit_price ?? 0) })) : [{ description: '', qty: '1', unit_price: '0' }])
      return
    }
    const defProj = projects[0] || null
    setBrand(initialBrand); setBoqId(''); setProjectId(''); setCustomerId(customers[0]?.id || '')
    setProjectName(''); setTotalProject('0'); setTerms(DEFAULT_TERMS()); setActiveIdx(0)
    setIssueDate(todayWib()); setDueDate(''); setTax('0'); setNotes('')
    setInvoiceNo(suggestInvoiceNo(defProj, todayWib()))
  }, [open, editDraft, initialBrand, customers, projects])

  const resetIdem = () => { idemRef.current = makeIdemKey() }

  function handleSelectBoq(nextBoqId) {
    resetIdem(); setBoqId(nextBoqId)
    const boq = boqMap.get(nextBoqId)
    if (!boq) return
    const proj = projectMap.get(boq.project_id)
    setProjectId(boq.project_id || '')
    if (proj?.customer_id) setCustomerId(proj.customer_id)
    setProjectName(boq.title || boq.metadata?.projectName || proj?.name || '')
    setTotalProject(String(extractBoqTotal(boq)))
    setInvoiceNo(suggestInvoiceNo(proj, issueDate))
  }

  function handleSelectProject(nextProjId) {
    resetIdem(); setProjectId(nextProjId)
    const proj = projectMap.get(nextProjId)
    if (!proj) return
    if (proj.customer_id) setCustomerId(proj.customer_id)
    if (!boqId) setProjectName(proj.name || '')
    setInvoiceNo(suggestInvoiceNo(proj, issueDate))
  }

  const totalNum = Math.max(0, Number(totalProject) || 0)
  const selectedTerm = terms[activeIdx] || terms[0] || { label: 'Down Payment', pct: '0' }
  const termAmount = Math.round((totalNum * (Number(selectedTerm.pct) || 0)) / 100)
  const taxNum = Math.max(0, Number(tax) || 0)
  const previewDesc = useMemo(
    () => buildScheduleText({ projectName, totalProject: totalNum, terms, activeIdx }),
    [projectName, totalNum, terms, activeIdx],
  )
  const editTotal = editItems.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!customerId) { setError('Customer wajib dipilih.'); return }
    let body
    if (editDraft) {
      const valid = editItems.filter((it) => it.description.trim() && Number(it.qty) > 0)
      if (!valid.length) { setError('Tambahkan minimal 1 item invoice.'); return }
      body = {
        customer_id: customerId, project_id: projectId || null, due_date: dueDate || null, notes: notes.trim() || null,
        items: valid.map((it) => ({ description: it.description.trim(), qty: String(Number(it.qty)), unit_price: String(Number(it.unit_price || 0)) })),
      }
    } else {
      if (totalNum <= 0 || termAmount <= 0) { setError('Total Nilai Proyek dan Nominal Tagihan termin harus > 0.'); return }
      const installments = terms
        .map((t, i) => ({ label: t.label.trim() || `Term ${i + 1}`, amount: String(Math.round((totalNum * (Number(t.pct) || 0)) / 100)), due_date: null }))
        .filter((t) => Number(t.amount) > 0)
      const noteParts = [invoiceNo.trim() ? `Ref: ${invoiceNo.trim()}` : '', issueDate ? `Tgl: ${issueDate}` : '', taxNum > 0 ? `Pajak: ${formatRpFull(taxNum)}` : '', notes.trim()].filter(Boolean)
      body = {
        brand, customer_id: customerId, project_id: projectId || null, due_date: dueDate || null,
        notes: noteParts.join(' | ') || null, installments,
        items: [{ description: previewDesc, qty: '1', unit: 'ls', unit_price: String(termAmount) }],
      }
    }
    setSaving(true); setError('')
    const res = await apiFetch(editDraft ? `/api/v2/invoices/${editDraft.id}` : '/api/v2/invoices', {
      method: editDraft ? 'PATCH' : 'POST', idempotencyKey: idemRef.current, body,
    })
    setSaving(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal menyimpan draf invoice.'); return }
    onSaved()
  }

  return (
    <Modal open={open} onClose={() => !saving && onClose()} size="lg" title={editDraft ? `Edit Draf ${brand}` : 'Buat Invoice Penjualan (Term RAB/BOQ)'} footer={<><Button variant="ghost" onClick={onClose} disabled={saving}>Tutup</Button><Button type="submit" form="inv-term-form" variant="primary" loading={saving}>Simpan Draf</Button></>}>
      <form id="inv-term-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        {!editDraft ? (
          <>
            <div style={gridStyle(180, 'var(--space-2, 8px)')}>
              <FormField label="Tarik dari RAB / BOQ (opsional)" as="select" value={boqId} onChange={(e) => handleSelectBoq(e.target.value)} options={[{ value: '', label: '— Isi manual tanpa BOQ —' }, ...boqs.map((b) => ({ value: b.id, label: `${b.boq_ref || 'BOQ'} — ${b.title || projectMap.get(b.project_id)?.name || 'Tanpa Judul'} (${formatRpFull(extractBoqTotal(b))})` }))]} />
              <FormField label="Proyek" as="select" value={projectId} onChange={(e) => handleSelectProject(e.target.value)} options={[{ value: '', label: 'Tanpa proyek' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
              <FormField label="Customer" as="select" required value={customerId} onChange={(e) => { resetIdem(); setCustomerId(e.target.value) }} options={[{ value: '', label: 'Pilih customer...' }, ...customers.map((c) => ({ value: c.id, label: c.name }))]} />
            </div>
            <div style={gridStyle(140, 'var(--space-2, 8px)')}>
              <FormField label="Nama Proyek / Deskripsi" required value={projectName} onChange={(e) => { resetIdem(); setProjectName(e.target.value) }} placeholder="cth: Kitchen Set & Wardrobe" />
              <FormField label="Total Nilai Proyek (Rp)" type="number" min="0" step="any" required value={totalProject} onChange={(e) => { resetIdem(); setTotalProject(e.target.value) }} />
              <FormField label="Brand" as="select" value={brand} onChange={(e) => { resetIdem(); setBrand(e.target.value) }} options={[{ value: 'NOIR', label: 'NOIR' }, { value: 'KABINEKU', label: 'KABINEKU' }]} />
            </div>
            <div style={gridStyle(130, 'var(--space-2, 8px)')}>
              <FormField label="No. Invoice (Saran)" value={invoiceNo} onChange={(e) => { resetIdem(); setInvoiceNo(e.target.value) }} placeholder="NL26/009/01" />
              <FormField label="Tanggal Invoice" type="date" value={issueDate} onChange={(e) => { resetIdem(); setIssueDate(e.target.value) }} />
              <FormField label="Jatuh Tempo" type="date" value={dueDate} onChange={(e) => { resetIdem(); setDueDate(e.target.value) }} />
              <FormField label="Pajak (Rp)" type="number" min="0" step="any" value={tax} onChange={(e) => { resetIdem(); setTax(e.target.value) }} />
            </div>
            <div style={{ display: 'grid', gap: '6px', padding: 'var(--space-2, 8px)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-sm)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 'var(--text-xs, 0.75rem)' }}>Jadwal Termin (Pilih yang Ditagih)</strong>
                <Button variant="secondary" size="xs" leftIcon="plus" onClick={() => { resetIdem(); setTerms((p) => [...p, { label: `Term ${p.length + 1}`, pct: '0' }]) }}>Tambah Termin</Button>
              </div>
              {terms.map((t, i) => (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '24px minmax(110px, 1fr) 78px minmax(100px, auto) auto', gap: '6px', alignItems: 'center' }}>
                  <input type="radio" name="active-term" aria-label={`Tagih ${t.label}`} checked={activeIdx === i} onChange={() => { resetIdem(); setActiveIdx(i) }} />
                  <input className="ui-input" aria-label={`Label termin ${i + 1}`} value={t.label} onChange={(e) => { resetIdem(); setTerms((p) => p.map((x, idx) => (idx === i ? { ...x, label: e.target.value } : x))) }} />
                  <input className="ui-input" type="number" min="0" max="100" step="any" aria-label={`Persentase termin ${i + 1}`} value={t.pct} onChange={(e) => { resetIdem(); setTerms((p) => p.map((x, idx) => (idx === i ? { ...x, pct: e.target.value } : x))) }} />
                  <span style={{ fontSize: 'var(--text-xs, 0.75rem)', fontWeight: activeIdx === i ? 700 : 400, textAlign: 'right' }}>{formatRpFull(Math.round((totalNum * (Number(t.pct) || 0)) / 100))}</span>
                  {terms.length > 1 && <Button variant="ghost" size="xs" onClick={() => { resetIdem(); setTerms((p) => p.filter((_, idx) => idx !== i)); setActiveIdx((cur) => (cur >= i ? Math.max(0, cur - 1) : cur)) }}>Hapus</Button>}
                </div>
              ))}
            </div>
            <FormField label="Preview Deskripsi Item Invoice" as="textarea" rows={5} readOnly value={previewDesc} />
            <div style={{ textAlign: 'right', fontSize: '0.875rem' }}>
              {brand === 'NOIR' && <div style={{ color: 'var(--text-muted)' }}>Ringkasan Rp (000): <strong>{formatRpThousands(termAmount)}</strong></div>}
              <div>Nominal Tagihan ({selectedTerm.label}): <strong>{formatRpFull(termAmount)}</strong></div>
            </div>
          </>
        ) : (
          <>
            <div style={gridStyle(160, 'var(--space-2, 8px)')}>
              <FormField label="Customer" as="select" required value={customerId} onChange={(e) => { resetIdem(); setCustomerId(e.target.value) }} options={[{ value: '', label: 'Pilih customer...' }, ...customers.map((c) => ({ value: c.id, label: c.name }))]} />
              <FormField label="Proyek (Opsional)" as="select" value={projectId} onChange={(e) => { resetIdem(); setProjectId(e.target.value) }} options={[{ value: '', label: 'Tanpa proyek' }, ...projects.map((p) => ({ value: p.id, label: p.code ? `[${p.code}] ${p.name}` : p.name }))]} />
              <FormField label="Jatuh Tempo" type="date" value={dueDate} onChange={(e) => { resetIdem(); setDueDate(e.target.value) }} />
            </div>
            {editItems.map((it, idx) => (
              <div key={idx} style={{ ...gridStyle(120, 'var(--space-2, 8px)'), alignItems: 'end' }}>
                <FormField label="Deskripsi" as="textarea" rows={2} required value={it.description} onChange={(e) => { resetIdem(); setEditItems((p) => p.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x))) }} />
                <FormField label="Qty" type="number" min="0.01" step="any" required value={it.qty} onChange={(e) => { resetIdem(); setEditItems((p) => p.map((x, i) => (i === idx ? { ...x, qty: e.target.value } : x))) }} />
                <FormField label="Harga Satuan" type="number" min="0" step="any" required value={it.unit_price} onChange={(e) => { resetIdem(); setEditItems((p) => p.map((x, i) => (i === idx ? { ...x, unit_price: e.target.value } : x))) }} />
                {editItems.length > 1 && <Button variant="ghost" size="sm" onClick={() => { resetIdem(); setEditItems((p) => p.filter((_, i) => i !== idx)) }}>Hapus</Button>}
              </div>
            ))}
            <div style={{ textAlign: 'right', fontSize: '0.875rem' }}>Jumlah yang harus dibayar: <strong>{formatRpFull(editTotal)}</strong></div>
          </>
        )}
        <FormField label="Catatan" as="textarea" rows={2} value={notes} onChange={(e) => { resetIdem(); setNotes(e.target.value) }} />
        {error && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm, 0.8125rem)', fontWeight: 500 }}>{error}</div>}
      </form>
    </Modal>
  )
}
