import React from 'react'
import { Icon } from '../../ui'
import { breakdownTotal, calcCostArea, calcCostPart, calcItem, calcProratedItem, calcProratedPrice, fmt1, getProratedFactor, IMPORT_MAX_TEXT_LEN, num, thousand } from './boqCalc'
import { UNITS } from './boqSeeds'
import styles from './boq.module.css'

export default function BoqItemRow({
  item, index, availableItems, readOnly, totals,
  onField, onSelect, onCostField, onToggleBreakdown, onAddCost, onRemoveCost, onDelete,
}) {
  const useManual = item.manualItem === true || !item.item || !availableItems.includes(item.item)
  const refPrice = breakdownTotal(item)
  const placeholder = refPrice > 0 ? `Ref: ${thousand(refPrice)}` : '0'
  const factor = getProratedFactor(totals)
  const baseTotal = calcItem(item)
  const showProrate = factor > 1

  return (
    <>
      <tr>
        <td className={styles.td} style={{ textAlign: 'center', fontWeight: 700, color: 'var(--text-muted)' }}>{index + 1}</td>
        <td className={styles.td}>
          <div style={{ display: 'grid', gap: '4px' }}>
            <select
              aria-label={`Item ${index + 1}`} className={styles.cellCtrl} disabled={readOnly}
              value={useManual ? '__manual__' : item.item}
              onChange={(e) => onSelect(index, e.target.value)}
            >
              <option value="">Choose item</option>
              {availableItems.map((name) => <option key={name} value={name}>{name}</option>)}
              <option value="__manual__">Other / manual entry...</option>
            </select>
            {useManual && (
              <input
                aria-label={`Nama item manual ${index + 1}`} className={styles.cellCtrl}
                disabled={readOnly} placeholder="Enter item name"
                value={item.item} onChange={(e) => onField(index, 'item', e.target.value)}
              />
            )}
            <div>
              <button
                type="button" className={styles.iconBtn}
                onClick={() => onToggleBreakdown(index)}
                aria-expanded={item.breakdownOpen} title="Cost breakdown"
              >
                {item.breakdownOpen ? '-' : '+'}
              </button>
            </div>
          </div>
        </td>
        <td className={styles.td}>
          <input aria-label="Area" className={styles.cellCtrl} disabled={readOnly} placeholder="Area" value={item.area} onChange={(e) => onField(index, 'area', e.target.value)} />
        </td>
        <td className={styles.td}>
          <textarea
            aria-label="General specs" className={styles.specsArea} rows={2}
            maxLength={IMPORT_MAX_TEXT_LEN} disabled={readOnly}
            placeholder="Material / specifications"
            value={item.specs} onChange={(e) => onField(index, 'specs', e.target.value)}
          />
        </td>
        <td className={styles.td}>
          <input
            aria-label="Volume" type="number" min="0.01" step="any" disabled={readOnly}
            className={`${styles.cellCtrl} ${styles.numCell}`}
            value={item.qty} onChange={(e) => onField(index, 'qty', e.target.value)}
          />
        </td>
        <td className={styles.td}>
          <select aria-label="Unit" className={styles.cellCtrl} disabled={readOnly} value={item.unit} onChange={(e) => onField(index, 'unit', e.target.value)}>
            {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </td>
        <td className={styles.td}>
          <input
            aria-label="Price (000)" type="number" min="0" step="1" disabled={readOnly}
            className={`${styles.cellCtrl} ${styles.numCell}`}
            placeholder={placeholder}
            value={num(item.price) > 0 ? item.price : ''}
            onChange={(e) => onField(index, 'price', e.target.value)}
          />
          {showProrate && num(item.price) > 0 && (
            <div className={styles.subMeta} style={{ textAlign: 'right', color: 'var(--sage-ink)' }}>
              Jual: {thousand(calcProratedPrice(item.price, totals))}
            </div>
          )}
        </td>
        <td className={`${styles.td} ${styles.subtotal}`}>
          <div>{thousand(showProrate ? calcProratedItem(item, totals) : baseTotal)}</div>
          {showProrate && baseTotal > 0 && <div className={styles.subMeta}>Base: {thousand(baseTotal)}</div>}
        </td>
        <td className={styles.td} style={{ textAlign: 'center' }}>
          {!readOnly && (
            <button type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`} aria-label={`Hapus item ${index + 1}`} onClick={() => onDelete(index)}>
              <Icon name="close" size={14} />
            </button>
          )}
        </td>
      </tr>

      {item.breakdownOpen && (
        <tr>
          <td colSpan={9} className={styles.td}>
            <div className={styles.breakdownPanel}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px' }}>
                <b>Unit cost breakdown (in Meter)</b>
                <span style={{ color: 'var(--text-muted)' }}>Amount = P (m) x L (m) x Qty x Unit Price (000)</span>
              </div>
              <div className={styles.costRow} style={{ fontWeight: 700, color: 'var(--text-muted)' }}>
                <span>Description</span><span className={styles.numCell}>P (m)</span><span className={styles.numCell}>L (m)</span>
                <span className={styles.numCell}>P x L (m²)</span><span className={styles.numCell}>Qty</span>
                <span className={styles.numCell}>Unit Price</span><span className={styles.numCell}>Amount</span><span />
              </div>
              {item.breakdown.map((part, pIdx) => (
                <div className={styles.costRow} key={pIdx}>
                  <input className={styles.cellCtrl} disabled={readOnly} value={part.name} onChange={(e) => onCostField(index, pIdx, 'name', e.target.value)} />
                  <input aria-label="P (m)" className={`${styles.cellCtrl} ${styles.numCell}`} type="number" min="0" step="any" disabled={readOnly} value={part.length} onChange={(e) => onCostField(index, pIdx, 'length', e.target.value)} />
                  <input aria-label="L (m)" className={`${styles.cellCtrl} ${styles.numCell}`} type="number" min="0" step="any" disabled={readOnly} value={part.width} onChange={(e) => onCostField(index, pIdx, 'width', e.target.value)} />
                  <div className={styles.numCell}>{fmt1(calcCostArea(part))}</div>
                  <input className={`${styles.cellCtrl} ${styles.numCell}`} type="number" min="0" step="any" disabled={readOnly} value={part.qty} onChange={(e) => onCostField(index, pIdx, 'qty', e.target.value)} />
                  <input className={`${styles.cellCtrl} ${styles.numCell}`} type="number" min="0" step="1" disabled={readOnly} value={part.unitPrice} onChange={(e) => onCostField(index, pIdx, 'unitPrice', e.target.value)} />
                  <div className={styles.numCell} style={{ fontWeight: 700 }}>{thousand(calcCostPart(part))}</div>
                  {!readOnly && (
                    <button type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`} aria-label="Remove component" onClick={() => onRemoveCost(index, pIdx)}>
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 'var(--text-xs)' }}>
                {!readOnly ? (
                  <button type="button" className={styles.linkBtn} onClick={() => onAddCost(index)}>+ Add component</button>
                ) : <span />}
                <span>Breakdown subtotal: <b>{thousand(refPrice)}</b></span>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}
