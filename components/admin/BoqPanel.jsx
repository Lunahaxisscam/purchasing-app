import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable } from '../ui'
import { apiFetch, getAccessToken, todayWib } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpThousands } from '../../lib/format/currency'
import { DESIGN_FEE_MODE, DESIGN_FEE_RATE_ERROR, isDesignFeeRate } from '../../lib/boq/designFee.js'
import { effectivePrice, normalizeItem, num } from './boq/boqCalc'
import { blankItem, buildTemplateChoiceSeed, masterProjectReff, sampleBoqItems, standardNoteSeed } from './boq/boqSeeds'
import BoqEditor from './boq/BoqEditor'
import styles from './boq/boq.module.css'

function nextBoqRef(rows) {
  let max = 0
  for (const r of rows) {
    const m = String(r.boq_ref || '').match(/(\d+)\s*$/)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return `BOQ-${String(max + 1).padStart(3, '0')}`
}

function defaultMeta(ref = 'BOQ-001') {
  return {
    boqReff: ref, projectReffNo: '', revisionNumber: 'REV00', projectName: 'New project',
    clientName: '', projectLocation: '', estimateDate: todayWib(), marginMode: 'markup',
    marginRate: 20, discountType: 'percent', adjustmentEnabled: true,
    taxEnabled: true, taxRate: 11, showAdjustmentPdf: true,
  }
}

function boqTotal(row) {
  const direct = row?.quotation_total ?? row?.total_amount ?? row?.grand_total ?? row?.total
  if (direct !== undefined && direct !== null && direct !== '') return Number(direct) || 0
  const items = Array.isArray(row?.boq_items) ? row.boq_items : (Array.isArray(row?.items) ? row.items : [])
  return items.reduce((s, it) => s + Number(it.qty || 0) * Number(it.unit_price || 0), 0)
}

export default function BoqPanel({ boqTab = 'list', onBoqTabChange }) {
  const [tab, setTab] = useState(boqTab === 'create' ? 'form' : 'list')
  const [rows, setRows] = useState([])
  const [projects, setProjects] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [listNotice, setListNotice] = useState('')
  const [boqId, setBoqId] = useState(null)
  const [projectId, setProjectId] = useState(null)
  const [status, setStatus] = useState('DRAFT')
  const [meta, setMeta] = useState(() => defaultMeta())
  // Editor identity lives beside each item, never inside the saved BOQ data.
  const [itemRows, setItemRows] = useState(() => [{ key: 0, item: normalizeItem(blankItem()) }])
  const nextRowKey = useRef(1)
  const items = useMemo(() => itemRows.map(({ item }) => item), [itemRows])
  const [selectedTemplate, setSelectedTemplate] = useState('Preliminary')
  const [templateChoices, setTemplateChoices] = useState(buildTemplateChoiceSeed)
  const [noteOptions, setNoteOptions] = useState(() => standardNoteSeed.slice())
  const [activeNotes, setActiveNotes] = useState([])
  const [formError, setFormError] = useState('')
  const [toastMsg, setToastMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const idemRef = useRef(makeIdemKey())

  const switchTab = (next) => { setTab(next); onBoqTabChange?.(next === 'form' ? 'create' : 'list') }

  const makeItemRow = (item) => ({ key: nextRowKey.current++, item })
  const replaceItems = (nextItems) => setItemRows(nextItems.map(makeItemRow))

  const loadData = useCallback(async () => {
    setLoading(true); setError('')
    const [bRes, pRes] = await Promise.all([apiFetch('/api/v2/boqs?limit=200'), apiFetch('/api/v2/projects?limit=200')])
    setLoading(false)
    if (!bRes.ok && bRes.status !== 501) setError(bRes.error?.message || 'Gagal memuat daftar BOQ.')
    setRows(listFrom(bRes))
    setProjects(listFrom(pRes))
  }, [])

  useEffect(() => { loadData() }, [loadData])
  useEffect(() => { idemRef.current = makeIdemKey() }, [meta, items, status, projectId, activeNotes, selectedTemplate])

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])

  function startNew() {
    setBoqId(null); setProjectId(null); setStatus('DRAFT')
    setMeta(defaultMeta(nextBoqRef(rows)))
    replaceItems([normalizeItem(blankItem())])
    setSelectedTemplate('Preliminary'); setTemplateChoices(buildTemplateChoiceSeed())
    setNoteOptions(standardNoteSeed.slice()); setActiveNotes([])
    setFormError(''); setToastMsg(''); setListNotice('')
    idemRef.current = makeIdemKey()
    switchTab('form')
  }

  async function openBoq(r) {
    setBusyId(r.id); setError(''); setFormError(''); setToastMsg(''); idemRef.current = makeIdemKey()
    const res = await apiFetch(`/api/v2/boqs/${r.id}`)
    setBusyId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat detail BOQ.'); return }
    const d = res.data || r
    const m = d.metadata || {}
    const prj = projectMap.get(d.project_id) || d.project
    const isDesignFee = m.marginMode === DESIGN_FEE_MODE
    const rawItems = Array.isArray(d.boq_items) && (d.boq_items.length || isDesignFee)
      ? d.boq_items.slice().sort((a, b) => Number(a.position || 0) - Number(b.position || 0)).map((it, idx) => {
          const itemMeta = it.metadata || {}
          if (isDesignFee) {
            // The DB rows own the base values; a legacy UI snapshot can be stale after API edits.
            return normalizeItem({ ...itemMeta, item: it.description, qty: it.qty, unit: it.unit, unit_price: it.unit_price, price: undefined })
          }
          const fallbackMeta = Array.isArray(m.items) ? m.items[idx] : null
          return normalizeItem({ ...(fallbackMeta || {}), ...it, metadata: { ...(fallbackMeta || {}), ...(it.metadata || {}) } })
        })
      : (Array.isArray(m.items) ? m.items.map(normalizeItem) : [normalizeItem(blankItem())])
    setBoqId(d.id)
    setProjectId(d.project_id || null)
    setStatus(d.status || 'DRAFT')
    setMeta({
      ...defaultMeta(d.boq_ref || m.boqReff),
      ...m,
      ...(isDesignFee && { taxEnabled: m.taxEnabled === true, taxRate: m.taxRate ?? 0 }),
      boqReff: d.boq_ref || m.boqReff || '',
      projectName: m.projectName || d.title || '',
      projectReffNo: m.projectReffNo || masterProjectReff(prj),
    })
    replaceItems(rawItems)
    setSelectedTemplate(m.selectedTemplate || 'Preliminary')
    if (m.templateChoices) setTemplateChoices(m.templateChoices)
    setNoteOptions(Array.isArray(m.noteOptions) && m.noteOptions.length ? m.noteOptions : standardNoteSeed.slice())
    setActiveNotes(Array.isArray(m.activeNotes) ? m.activeNotes : (d.notes ? String(d.notes).split(/\r?\n/).filter(Boolean) : []))
    switchTab('form')
  }

  async function saveBoq(keepOpen = false) {
    if (boqId && status !== 'DRAFT') { setFormError('Hanya BOQ DRAFT yang dapat diubah.'); return null }
    if (!meta.boqReff.trim()) { setFormError('BOQ Ref. wajib diisi.'); return null }
    if (meta.marginMode === DESIGN_FEE_MODE && !isDesignFeeRate(meta.marginRate)) { setFormError(DESIGN_FEE_RATE_ERROR); return null }
    const valid = items.filter((it) => it.item.trim() && num(it.qty) > 0)
    if (!valid.length) { setFormError('Minimal 1 item pekerjaan dengan Vol > 0 wajib diisi.'); return null }
    setSaving(true); setFormError(''); setToastMsg('')
    const fullMeta = { ...meta, selectedTemplate, templateChoices, noteOptions, activeNotes, items }
    const body = {
      ...(boqId ? {} : { boq_ref: meta.boqReff.trim() }),
      project_id: projectId || null,
      title: meta.projectName.trim() || meta.boqReff.trim(),
      notes: activeNotes.join('\n') || null,
      metadata: fullMeta,
      items: valid.map((it) => ({
        description: it.item.trim(),
        unit: it.unit.trim() || 'unit',
        qty: String(num(it.qty)),
        unit_price: String(Math.round(effectivePrice(it) * 1000)),
        metadata: { area: it.area, specs: it.specs, breakdown: it.breakdown, manualItem: it.manualItem, choiceId: it.choiceId || null },
      })),
    }
    const res = await apiFetch(boqId ? `/api/v2/boqs/${boqId}` : '/api/v2/boqs', {
      method: boqId ? 'PATCH' : 'POST', idempotencyKey: idemRef.current, body,
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || 'Gagal menyimpan BOQ.'); return null }
    idemRef.current = makeIdemKey()
    const saved = res.data || {}
    if (!boqId && saved.id) setBoqId(saved.id)
    if (saved.status) setStatus(saved.status)
    await loadData()
    if (!keepOpen) {
      setListNotice(`${meta.boqReff.trim()} tersimpan. Dokumen sudah masuk daftar.`)
      switchTab('list')
    } else {
      setToastMsg(`${meta.boqReff.trim()} tersimpan.`)
    }
    return saved.id || boqId
  }

  async function transitionStatus(nextStatus) {
    if (!boqId || saving) return
    setSaving(true); setFormError(''); setToastMsg('')
    const res = await apiFetch(`/api/v2/boqs/${boqId}`, {
      method: 'PATCH', idempotencyKey: idemRef.current, body: { status: nextStatus },
    })
    setSaving(false)
    if (!res.ok) { setFormError(res.error?.message || `Gagal mengubah status BOQ ke ${nextStatus}.`); return }
    idemRef.current = makeIdemKey()
    const next = res.data?.status || nextStatus
    setStatus(next)
    setToastMsg(`Status ${meta.boqReff.trim()} diubah menjadi ${next}.`)
    await loadData()
  }

  async function downloadPdfById(id, refName) {
    setBusyId(id); setError(''); setFormError('')
    try {
      const token = await getAccessToken()
      const res = await fetch(`/api/v2/boqs/${id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new Error('Unduh PDF BOQ belum tersedia.')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = `${refName || 'BOQ'}.pdf`; a.click()
      URL.revokeObjectURL(url)
      idemRef.current = makeIdemKey()
    } catch (err) {
      if (tab === 'form') setFormError(err?.message || 'Gagal mengunduh PDF BOQ.')
      else setError(err?.message || 'Gagal mengunduh PDF BOQ.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleEditorExportPdf() {
    let targetId = boqId
    if (!targetId) targetId = await saveBoq(true)
    if (targetId) await downloadPdfById(targetId, meta.boqReff)
  }

  const columns = useMemo(() => ([
    { key: 'boq_ref', label: 'No. BOQ', primary: true, render: (r) => <div><div style={{ fontWeight: 600 }}>{r.boq_ref}</div><div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>{r.title}{r.metadata?.revisionNumber ? ` - ${r.metadata.revisionNumber}` : ''}</div></div> },
    { key: 'project_id', label: 'Proyek', render: (r) => { const p = r.project || projectMap.get(r.project_id); return p ? (p.code ? `[${p.code}] ${p.name}` : p.name) : '—' } },
    { key: 'total', label: 'Total Rp (000)', numeric: true, render: (r) => formatRpThousands(boqTotal(r)) },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status || 'DRAFT'} /> },
  ]), [projectMap])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
      <div role="tablist" aria-label="Mode BOQ" style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        <Button role="tab" aria-selected={tab === 'list'} variant={tab === 'list' ? 'primary' : 'secondary'} size="sm" onClick={() => switchTab('list')}>List BOQ ({rows.length})</Button>
        <Button role="tab" aria-selected={tab === 'form'} variant={tab === 'form' ? 'primary' : 'secondary'} size="sm" onClick={startNew}>Buat BOQ Baru</Button>
      </div>

      {tab === 'list' ? (
        <Card title="Daftar BOQ" subtitle="Nilai ringkasan ditampilkan dalam Rp (000) sesuai standar estimator." actions={<Button variant="primary" size="sm" leftIcon="plus" onClick={startNew}>Buat BOQ Baru</Button>}>
          {listNotice && <div className={styles.notice} role="status" style={{ marginBottom: 'var(--space-3)' }}>{listNotice}</div>}
          <DataTable
            ariaLabel="Tabel BOQ" columns={columns} rows={rows} loading={loading} error={error} onRetry={loadData} searchable
            emptyMessage="Belum ada dokumen BOQ."
            renderActions={(r) => (
              <>
                <Button variant="secondary" size="xs" loading={busyId === r.id} onClick={() => openBoq(r)}>Buka</Button>
                <Button variant="ghost" size="xs" loading={busyId === r.id} onClick={() => downloadPdfById(r.id, r.boq_ref)}>Export PDF</Button>
              </>
            )}
          />
        </Card>
      ) : (
        <BoqEditor
          boqId={boqId} meta={meta} setMeta={setMeta} projectId={projectId}
          items={items} itemRows={itemRows} setItemRows={setItemRows} makeItemRow={makeItemRow} status={status}
          selectedTemplate={selectedTemplate} setSelectedTemplate={setSelectedTemplate}
          templateChoices={templateChoices} noteOptions={noteOptions} setNoteOptions={setNoteOptions}
          activeNotes={activeNotes} setActiveNotes={setActiveNotes} projects={projects}
          saving={saving} busyPdf={busyId === boqId && Boolean(boqId)} errorMsg={formError} toastMsg={toastMsg}
          onSave={() => saveBoq(false)} onTransitionStatus={transitionStatus} onExportPdf={handleEditorExportPdf} onBackToList={() => switchTab('list')}
          onPickProject={(p) => { setProjectId(p.id); setMeta((m) => ({ ...m, projectReffNo: masterProjectReff(p), projectName: p.name || m.projectName })); setToastMsg(`Terhubung ke Master ${p.code || ''} - ${p.name}`) }}
          onClearProject={() => { setProjectId(null); setMeta((m) => ({ ...m, projectReffNo: '' })) }}
          onSample={() => { setSelectedTemplate('Plain'); setActiveNotes(standardNoteSeed.slice(2, 5)); replaceItems(sampleBoqItems().map(normalizeItem)); setToastMsg('Contoh data BOQ dimuat.') }}
          onReset={() => { replaceItems([normalizeItem(blankItem())]); setActiveNotes([]); setToastMsg('Rincian BOQ dikosongkan.') }}
        />
      )}
    </div>
  )
}
