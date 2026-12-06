import React, { useCallback, useMemo, useState } from 'react'
import { Button } from '../ui'

const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
const mutedXs = { fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }

export const fmtQty = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString('id-ID', { maximumFractionDigits: 2 }) : '0')
export const fmtItem = (it) => `${it?.material_name || 'Material'} (${fmtQty(it?.qty ?? it?.qty_requested)}${it?.unit ? ` ${it.unit}` : ''})`
export const isHttpUrl = (v) => /^https?:\/\//i.test(String(v || '').trim())

export function ItemPreviewCell({ row, showNotes = false }) {
  const previews = Array.isArray(row?.items_preview) ? row.items_preview : []
  const count = Number(row?.item_count ?? previews.length)
  const first = previews[0] ? fmtItem(previews[0]) : (row?.items_text || '—')
  const extra = previews[0] && count > 1 ? count - 1 : 0
  const listTip = row?.items_text || previews.map(fmtItem).join(', ')
  const tip = [listTip, showNotes && row?.notes ? `Catatan: ${row.notes}` : ''].filter(Boolean).join('\n')
  return (
    <div title={tip || undefined} style={{ maxWidth: 'min(100%, 260px)', minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '4px', minWidth: 0 }}>
        <span style={ellipsis}>{first}</span>
        {extra > 0 && <span style={{ ...mutedXs, flexShrink: 0, fontWeight: 500 }}>+{extra} lainnya</span>}
      </div>
      {showNotes && row?.notes && <div style={{ ...mutedXs, ...ellipsis }}>{row.notes}</div>}
    </div>
  )
}

export function useGroupSelection(rows, rowKey, groupKey) {
  const [ids, setIds] = useState([])
  const selected = useMemo(() => {
    const idSet = new Set(ids)
    return rows.filter((r) => idSet.has(r[rowKey]))
  }, [rows, ids, rowKey])
  const lockedGroup = selected[0]?.[groupKey] ?? null

  const toggle = useCallback((row) => {
    const id = row[rowKey]
    const group = row[groupKey]
    setIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id)
      const currentGroup = rows.find((r) => prev.includes(r[rowKey]))?.[groupKey] ?? null
      if (currentGroup !== null && group !== currentGroup) return prev
      return [...prev, id]
    })
  }, [rows, rowKey, groupKey])

  const clear = useCallback(() => setIds([]), [])
  return useMemo(() => ({ selectedIds: ids, selected, lockedGroup, toggle, clear, setIds }), [ids, selected, lockedGroup, toggle, clear])
}

export function makeSelectCol({ rowKey, groupKey, sel, disabledTitle, itemLabel }) {
  const idSet = new Set(sel.selected.map((r) => r[rowKey]))
  return {
    key: '_select', label: 'Pilih', align: 'center', width: '48px',
    render: (r) => {
      const checked = idSet.has(r[rowKey])
      const disabled = Boolean(sel.lockedGroup !== null && r[groupKey] !== sel.lockedGroup)
      return (
        <label
          title={disabled ? disabledTitle : 'Centang untuk diproses dalam 1 nota'}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: '28px', minHeight: '28px', cursor: disabled ? 'not-allowed' : 'pointer' }}
        >
          <input
            type="checkbox" checked={checked} disabled={disabled}
            aria-label={`Pilih ${itemLabel(r)}`}
            onChange={() => sel.toggle(r)}
            style={{ width: '18px', height: '18px', cursor: disabled ? 'not-allowed' : 'pointer' }}
          />
        </label>
      )
    }
  }
}

export function SelectionBar({ count, hint, ctaLabel, onConfirm, onClear }) {
  if (!count) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
      <span style={mutedXs}>{hint}</span>
      <Button variant="primary" size="sm" onClick={onConfirm}>{ctaLabel}</Button>
      <Button variant="ghost" size="xs" onClick={onClear}>Batal</Button>
    </div>
  )
}
