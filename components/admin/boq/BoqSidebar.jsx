import React from 'react'
import { Button } from '../../ui'
import { num, rupiahFromK, thousand } from './boqCalc'
import { DESIGN_FEE_MODE, DESIGN_FEE_RATE_ERROR, isDesignFeeRate } from '../../../lib/boq/designFee.js'
import styles from './boq.module.css'

export default function BoqSidebar({
  meta, totals, readOnly, setMetaField, onMarginModeChange, onDiscountTypeChange, onReset, onDuplicateLast,
}) {
  const isDiscount = meta.marginMode === 'discount'
  const isDesignFee = meta.marginMode === DESIGN_FEE_MODE
  const profitName = isDesignFee ? 'Design Fee' : meta.marginMode === 'gross' ? 'Gross margin' : (isDiscount ? 'Discount' : 'Markup')
  const isNominal = !isDesignFee && meta.discountType === 'nominal' && meta.marginMode !== 'gross'
  const invalidDesignFee = isDesignFee && !isDesignFeeRate(meta.marginRate)
  const rateSuffix = totals.mode === 'gross'
    ? `(${thousand(totals.adjustmentValue)}%)`
    : `(${isNominal ? rupiahFromK(totals.nominalAdjustmentK) : `${thousand(totals.adjustmentValue)}%`})`
  const adjLabel = isDesignFee || isDiscount ? `${profitName} ${rateSuffix}` : `Prorated ${profitName.toLowerCase()} ${rateSuffix}`

  function selectProfitMethod(mode) {
    onMarginModeChange(mode)
    if (mode === DESIGN_FEE_MODE) {
      setMetaField('discountType', 'percent')
      if (isNominal || !isDesignFeeRate(meta.marginRate)) setMetaField('marginRate', 0)
    } else if (isDesignFee) {
      setMetaField('discountType', 'percent')
      setMetaField('marginRate', Math.min(num(meta.marginRate), 99))
    }
  }

  return (
    <footer className={styles.boqFooter} aria-label="BOQ settings and summary">
      <section className={styles.settingsCard} aria-labelledby="boq-settings-title">
        <h3 id="boq-settings-title" style={{ margin: 0 }}>Settings</h3>
        <div className={styles.settingsRow}>
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-marginMode" className={styles.fieldLbl}>Profit method</label>
            <select
              id="boq-marginMode" className={styles.cellCtrl}
              disabled={readOnly || !totals.adjustmentEnabled}
              value={meta.marginMode} onChange={(e) => selectProfitMethod(e.target.value)}
            >
              <option value="markup">Markup on cost</option>
              <option value="gross">Gross margin</option>
              <option value="discount">Discount</option>
              <option value={DESIGN_FEE_MODE}>Design Fee</option>
            </select>
          </div>
          <div style={{ display: 'grid', gap: '3px' }}>
            <label htmlFor="boq-marginRate" className={styles.fieldLbl}>{isNominal ? `${profitName} (Rp)` : `${profitName} %`}</label>
            <input
              id="boq-marginRate" type="number" min="0"
              max={isNominal ? undefined : isDesignFee ? '100' : '99'} step={isDesignFee ? 'any' : isNominal ? '1000' : '0.1'}
              className={`${styles.cellCtrl} ${styles.numCell}`}
              disabled={readOnly || !totals.adjustmentEnabled}
              aria-invalid={invalidDesignFee || undefined}
              aria-describedby={invalidDesignFee ? 'boq-design-fee-rate-error' : undefined}
              value={meta.marginRate} onChange={(e) => setMetaField('marginRate', isDesignFee ? e.target.value : num(e.target.value))}
            />
            {invalidDesignFee && <small id="boq-design-fee-rate-error" role="status">{DESIGN_FEE_RATE_ERROR}</small>}
          </div>
        </div>

        {!isDesignFee && meta.marginMode !== 'gross' && (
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
          <span>{isDesignFee ? 'Apply Design Fee' : 'Apply markup/discount'}</span>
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

        {isDesignFee ? (
          <div className={styles.prorateHint}>Design Fee dihitung dari base cost dan tampil terpisah di PDF.</div>
        ) : isDiscount ? (
          <label className={styles.toggleRow}>
            <input type="checkbox" disabled={readOnly} checked={meta.showAdjustmentPdf} onChange={(e) => setMetaField('showAdjustmentPdf', e.target.checked)} />
            <span>Show discount in PDF</span>
          </label>
        ) : (
          <div className={styles.prorateHint}>
            {profitName} diprorata otomatis ke harga satuan tiap item (tidak tampil sebagai baris terpisah di PDF).
          </div>
        )}

        {!readOnly && (
          <div className={styles.footerActions}>
            <Button variant="secondary" size="sm" onClick={onReset}>Reset</Button>
            <Button variant="secondary" size="sm" onClick={onDuplicateLast}>Duplicate item</Button>
          </div>
        )}
      </section>
      <section className={styles.summaryCard} aria-labelledby="boq-summary-title">
        <h3 id="boq-summary-title" style={{ margin: 0, color: 'var(--on-primary)' }}>BOQ Summary</h3>
        <div className={styles.sumRow}><span>Base cost</span><b>{rupiahFromK(totals.base)}</b></div>
        <div className={styles.sumRow}><span>{adjLabel}</span><b>{rupiahFromK(totals.margin)}</b></div>
        <div className={styles.sumRow}><span>Tax / PPN ({meta.taxEnabled ? `${thousand(meta.taxRate)}%` : '0%'})</span><b>{rupiahFromK(totals.tax)}</b></div>
        <div className={styles.grandBox}>
          <span style={{ fontSize: 'var(--text-xs)', opacity: 0.78 }}>Grand Total</span>
          <strong className={styles.grandVal}>{rupiahFromK(totals.grand)}</strong>
          <small style={{ fontSize: '11px', opacity: 0.7 }}>Shown in full IDR</small>
        </div>
      </section>
    </footer>
  )
}
