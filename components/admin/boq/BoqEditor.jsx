import React, { useMemo } from 'react'
import { Badge, Button } from '../../ui'
import { calcTotals, getProratedFactor, normalizeItem, num } from './boqCalc'
import { blankItem, itemOptionsFor, TEMPLATE_NAMES, templates } from './boqSeeds'
import BoqProjectHeader from './BoqProjectHeader'
import BoqItemRow from './BoqItemRow'
import BoqNotesSection from './BoqNotesSection'
import BoqSidebar from './BoqSidebar'
import styles from './boq.module.css'

export default function BoqEditor({
  boqId, meta, setMeta, projectId, items, setItems, status,
  selectedTemplate, setSelectedTemplate, templateChoices, noteOptions, setNoteOptions,
  activeNotes, setActiveNotes, projects, saving, busyPdf, errorMsg, toastMsg,
  onSave, onTransitionStatus, onExportPdf, onBackToList, onPickProject, onClearProject, onReset, onSample,
}) {
  const isEdit = Boolean(boqId)
  const isReadOnly = status !== 'DRAFT'
  const setMetaField = (k, v) => setMeta((m) => ({ ...m, [k]: v }))

  const totals = useMemo(() => calcTotals({
    items,
    marginMode: meta.marginMode,
    marginRate: meta.marginRate,
    discountType: meta.discountType,
    adjustmentEnabled: meta.adjustmentEnabled,
    taxEnabled: meta.taxEnabled,
    taxRate: meta.taxRate,
  }), [items, meta])

  const plainChoices = templateChoices[selectedTemplate] || []
  const availableItems = useMemo(() => itemOptionsFor(selectedTemplate, plainChoices, items), [selectedTemplate, plainChoices, items])
  const plainPanelVisible = selectedTemplate && selectedTemplate !== 'Plain' && selectedTemplate !== 'Interior'

  function updateItemField(idx, k, v) {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [k]: k === 'qty' || k === 'price' ? num(v) : v } : it)))
  }

  function updateCostField(idx, pIdx, k, v) {
    setItems((prev) => prev.map((it, i) => {
      if (i !== idx) return it
      const breakdown = it.breakdown.map((p, j) => (j === pIdx ? { ...p, [k]: k === 'name' ? v : num(v) } : p))
      return { ...it, breakdown }
    }))
  }

  function onItemSelect(idx, val) {
    if (val === '__manual__') {
      setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, manualItem: true, item: '' } : it)))
      return
    }
    const tplHit = (templates[selectedTemplate] || []).find((e) => e.item === val) || plainChoices.find((c) => c.name === val)
    setItems((prev) => prev.map((it, i) => (i === idx
      ? { ...it, manualItem: false, item: val, unit: tplHit?.unit || it.unit, specs: it.specs || tplHit?.specs || '' }
      : it)))
  }

  function togglePlainChoice(choiceId, checked) {
    if (isReadOnly) return
    const choice = plainChoices.find((c) => c.id === choiceId)
    if (!choice) return
    if (checked) {
      setItems((prev) => [...prev, normalizeItem({ item: choice.name, area: selectedTemplate, specs: choice.specs || '', qty: 1, unit: choice.unit || 'ls', price: 0, choiceId: choice.id })])
    } else {
      setItems((prev) => prev.filter((it) => it.choiceId !== choiceId))
    }
  }

  function duplicateLast() {
    if (!items.length) return
    const last = JSON.parse(JSON.stringify(items[items.length - 1]))
    delete last.choiceId
    last.item = last.item ? `${last.item} (copy)` : 'Item copy'
    last.breakdownOpen = false
    setItems((prev) => [...prev, last])
  }

  function onDiscountTypeChange(value) {
    setMeta((m) => {
      const next = { ...m, discountType: value }
      if (value === 'nominal' && num(m.marginRate) <= 99) next.marginRate = 0
      if (value === 'percent' && num(m.marginRate) > 99) next.marginRate = 20
      return next
    })
  }

  function onMarginModeChange(value) {
    setMeta((m) => ({ ...m, marginMode: value, marginRate: value === 'gross' && num(m.marginRate) > 99 ? 20 : m.marginRate }))
  }

  const factor = getProratedFactor(totals)

  return (
    <div className={styles.root}>
      <div className={styles.utility}>
        <div className={styles.utilityGroup}>
          <Button variant="secondary" size="sm" leftIcon="chevronLeft" onClick={onBackToList}>List BOQ</Button>
          <Badge status={status || 'DRAFT'} />
          {isReadOnly && <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>Hanya baca (non-DRAFT)</span>}
        </div>
        <div className={styles.utilityGroup}>
          {!isReadOnly && <Button variant="ghost" size="sm" onClick={onSample}>Sample</Button>}
          <Button variant="secondary" size="sm" loading={busyPdf} onClick={onExportPdf}>Export PDF</Button>
          {!isReadOnly && <Button variant="primary" size="sm" loading={saving} onClick={onSave}>Simpan Draft</Button>}
          {isEdit && status === 'DRAFT' && (
            <Button variant="secondary" size="sm" disabled={saving} onClick={() => onTransitionStatus?.('SENT')}>Kirim (SENT)</Button>
          )}
          {isEdit && status === 'SENT' && (
            <>
              <Button variant="primary" size="sm" disabled={saving} onClick={() => onTransitionStatus?.('APPROVED')}>Setujui (APPROVED)</Button>
              <Button variant="danger" size="sm" disabled={saving} onClick={() => onTransitionStatus?.('CANCELLED')}>Batalkan</Button>
            </>
          )}
        </div>
      </div>

      {toastMsg && <div className={styles.notice} role="status">{toastMsg}</div>}
      {errorMsg && <div className={`${styles.notice} ${styles.errNotice}`} role="alert">{errorMsg}</div>}

      <div className={styles.workspace}>
        <div className={styles.editorCard}>
          <BoqProjectHeader
            meta={meta} setMetaField={setMetaField} projectId={projectId} projects={projects}
            isEdit={isEdit} readOnly={isReadOnly} onPickProject={onPickProject} onClearProject={onClearProject}
          />

          {!isReadOnly && (
            <div className={styles.templateStrip}>
              <strong style={{ fontSize: 'var(--text-xs)' }}>Start from a template</strong>
              <div className={styles.templates}>
                {TEMPLATE_NAMES.map((name) => (
                  <button
                    key={name} type="button"
                    className={`${styles.tplPill} ${selectedTemplate === name ? styles.tplPillActive : ''}`}
                    onClick={() => setSelectedTemplate(name)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isReadOnly && plainPanelVisible && (
            <div className={styles.choiceGrid}>
              {plainChoices.map((ch) => (
                <label key={ch.id} className={styles.choiceCard}>
                  <input type="checkbox" checked={items.some((it) => it.choiceId === ch.id)} onChange={(e) => togglePlainChoice(ch.id, e.target.checked)} />
                  <span>{ch.name}</span>
                </label>
              ))}
            </div>
          )}

          <div className={styles.unitNote}>
            in thousand IDR (000){factor > 1 ? ` — Harga jual per item diprorata ${factor.toFixed(3)}x ke PDF` : ''}
          </div>

          <div className={styles.tableWrap}>
            <table className={styles.table} aria-label="Build on quantity">
              <thead>
                <tr>
                  <th className={styles.th} style={{ width: '4%' }}>NO</th>
                  <th className={styles.th} style={{ width: '18%' }}>ITEM</th>
                  <th className={styles.th} style={{ width: '13%' }}>AREA</th>
                  <th className={styles.th} style={{ width: '25%' }}>GENERAL SPECS.</th>
                  <th className={styles.th} style={{ width: '8%' }}>Vol</th>
                  <th className={styles.th} style={{ width: '8%' }}>MEA</th>
                  <th className={styles.th} style={{ width: '11%' }}>PRICE</th>
                  <th className={styles.th} style={{ width: '10%' }}>TOTAL</th>
                  <th className={styles.th} style={{ width: '38px' }} aria-label="Aksi" />
                </tr>
              </thead>
              <tbody>
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={9} className={styles.td} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 'var(--space-5)' }}>
                      No items yet. Add the first row to start building the BOQ.
                    </td>
                  </tr>
                ) : items.map((item, idx) => (
                  <BoqItemRow
                    key={item.choiceId || `row-${idx}`} item={item} index={idx}
                    availableItems={availableItems} readOnly={isReadOnly} totals={totals}
                    onField={updateItemField} onSelect={onItemSelect} onCostField={updateCostField}
                    onToggleBreakdown={(i) => setItems((p) => p.map((it, j) => (j === i ? { ...it, breakdownOpen: !it.breakdownOpen } : it)))}
                    onAddCost={(i) => setItems((p) => p.map((it, j) => (j === i ? { ...it, breakdown: [...it.breakdown, { name: 'New component', length: 1, width: 1, qty: 1, unitPrice: 0 }] } : it)))}
                    onRemoveCost={(i, pIdx) => setItems((p) => p.map((it, j) => (j === i ? { ...it, breakdown: it.breakdown.filter((_, k) => k !== pIdx) } : it)))}
                    onDelete={(i) => setItems((p) => p.filter((_, j) => j !== i))}
                  />
                ))}
              </tbody>
            </table>
            {!isReadOnly && (
              <div style={{ marginTop: 'var(--space-2)' }}>
                <Button variant="ghost" size="xs" leftIcon="plus" onClick={() => setItems((p) => [...p, normalizeItem(blankItem())])}>Add item</Button>
              </div>
            )}
          </div>

          <BoqNotesSection
            noteOptions={noteOptions} activeNotes={activeNotes} readOnly={isReadOnly}
            onAddNote={(n) => { if (!activeNotes.includes(n)) setActiveNotes((p) => [...p, n]) }}
            onAddCustomNote={(n) => {
              if (!noteOptions.includes(n)) setNoteOptions((p) => [...p, n])
              if (!activeNotes.includes(n)) setActiveNotes((p) => [...p, n])
            }}
            onRemoveNote={(i) => setActiveNotes((p) => p.filter((_, idx) => idx !== i))}
          />
        </div>

        <BoqSidebar
          meta={meta} totals={totals} readOnly={isReadOnly} setMetaField={setMetaField}
          onMarginModeChange={onMarginModeChange} onDiscountTypeChange={onDiscountTypeChange}
          onReset={onReset} onDuplicateLast={duplicateLast}
        />
      </div>
    </div>
  )
}
