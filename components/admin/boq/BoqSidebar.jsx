import React from 'react'
import { Button } from '../../ui'
import { num, rupiahFromK, thousand } from './boqCalc'
import styles from './boq.module.css'

export default function BoqSidebar({
  meta, totals, readOnly, setMetaField, onMarginModeChange, onDiscountTypeChange, onReset, onDuplicateLast,
}) {
  const profitName = meta.marginMode === 'gross' ? 'Gross margin' : (meta.marginMode === 'discount' ? 'Discount' : 'Markup')
  const isNominal = meta.discountType === 'nominal' && meta.marginMode !== 'gross'
  const adjLabel = totals.mode === 'gross'
    ? profitName
    : `${profitName} (${isNominal ? rupiahFromK(totals.nominalAdjustmentK) : `${thousand(totals.adjustmentValue)}%`})`

  return (
    <aside className={styles.side}>
      <section className={styles.summaryCard}>
        <h3 style={{ margin: 0, color: 'var(--on-primary)' }}>BOQ Summary</h3>
        <div className={styles.sumRow}><span>Work total</span><b>{rupiahFromK(totals.base)}</b></div>
        <div className={styles.sumRow}><span>{adjLabel}</span><b>{rupiahFromK(totals.margin)}</b></div>
        <div className={styles.sumRow}><span>PPN ({meta.taxEnabled ? `${thousand(meta.taxRate)}%` : '0%'})</span><b>{rupiahFromK(totals.tax)}</b></div>
        <div className={styles.grandBox}>
          <span style={{ fontSize: 'var(--text-xs)', opacity: 0.78 }}>Quotation total</span>
          <strong className={styles.grandVal}>{rupiahFromK(totals.grand)}</strong>
          <small style={{ fontSize: '11px', opacity: 0.7 }}>Shown in full IDR</small>
        </div>
      </section>

      <section className={styles.settingsCard}>
        <h3 style={{ margin: 0 }}>Settings</h3>
        <div className={styles.settingsRow}>
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-marginMode" className={styles.fieldLbl}>Profit method</label>
            <select
              id="boq-marginMode" className={styles.cellCtrl}
              disabled={readOnly || !totals.adjustmentEnabled}
              value={meta.marginMode} onChange={(e) => onMarginModeChange(e.target.value)}
            >
              <option value="markup">Markup on cost</option>
              <option value="gross">Gross margin</option>
              <option value="discount">Discount</option>
            </select>
          </div>
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-marginRate" className={styles.fieldLbl}>{isNominal ? `${profitName} (Rp)` : `${profitName} %`}</label>
            <input
              id="boq-marginRate" type="number" min="0"
              max={isNominal ? undefined : '99'} step={isNominal ? '1000' : '0.1'}
              className={`${styles.cellCtrl} ${styles.numCell}`}
              disabled={readOnly || !totals.adjustmentEnabled}
              value={meta.marginRate} onChange={(e) => setMetaField('marginRate', num(e.target.value))}
            />
          </div>
        </div>

        {meta.marginMode !== 'gross' && (
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-discountType" className={styles.fieldLbl}>{profitName} type</label>
            <select
              id="boq-discountType" className={styles.cellCtrl}
              disabled={readOnly || !totals.adjustmentEnabled}
              value={meta.discountType} onChange={(e) => onDiscountTypeChange(e.target.value)}
            >
              <option value="percent">Percentage (%)</option>
              <option value="nominal">Nominal (Rp)</option>
            </select>
          </div>
        )}

        <label className={styles.toggleRow}>
          <input type="checkbox" disabled={readOnly} checked={meta.adjustmentEnabled} onChange={(e) => setMetaField('adjustmentEnabled', e.target.checked)} />
          <span>Apply markup/discount</span>
        </label>

        <div className={styles.settingsRow}>
          <label className={styles.toggleRow}>
            <input type="checkbox" disabled={readOnly} checked={meta.taxEnabled} onChange={(e) => setMetaField('taxEnabled', e.target.checked)} />
            <span>Apply PPN</span>
          </label>
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-taxRate" className={styles.fieldLbl}>PPN %</label>
            <input
              id="boq-taxRate" type="number" min="0" max="100" step="0.1"
              className={`${styles.cellCtrl} ${styles.numCell}`}
              disabled={readOnly || !meta.taxEnabled}
              value={meta.taxRate} onChange={(e) => setMetaField('taxRate', num(e.target.value))}
            />
          </div>
        </div>

        <label className={styles.toggleRow}>
          <input type="checkbox" disabled={readOnly} checked={meta.showAdjustmentPdf} onChange={(e) => setMetaField('showAdjustmentPdf', e.target.checked)} />
          <span>Show markup/discount in PDF</span>
        </label>

        {!readOnly && (
          <div className={styles.sideBtns}>
            <Button variant="secondary" size="sm" onClick={onReset}>Reset</Button>
            <Button variant="secondary" size="sm" onClick={onDuplicateLast}>Duplicate item</Button>
          </div>
        )}
      </section>
    </aside>
  )
}
