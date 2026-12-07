import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { fetchAllPages } from '../../lib/v2/clientAuth'
import styles from './MaterialSelect.module.css'
import { Icon } from './icons'

export const MATERIAL_CATEGORIES = [
  'Plywood & Board', 'HPL & Edging', 'WPC & Panel', 'Hardware & Fitting',
  'Kelistrikan & Lampu', 'Aluminium & Profil', 'Bahan Habis Pakai', 'Others',
]
const STANDARD_CAT_MAP = new Map(MATERIAL_CATEGORIES.map((c) => [c.toLowerCase(), c]))

export function normalizeMaterialCategory(raw) {
  const clean = String(raw || '').trim()
  if (!clean) return 'Others'
  return STANDARD_CAT_MAP.get(clean.toLowerCase()) || 'Others'
}

export async function fetchMaterialsResult() {
  const res = await fetchAllPages('/api/v2/materials')
  return {
    ok: Boolean(res?.ok),
    items: res?.ok && Array.isArray(res.data?.items) ? res.data.items : [],
    error: res?.ok ? null : (res?.error || { message: 'Gagal memuat daftar material.' })
  }
}

export async function fetchAllMaterials() {
  const { items } = await fetchMaterialsResult()
  return items
}

function formatStock(val) {
  if (val === undefined || val === null || val === '') return null
  const n = Number(val)
  return Number.isFinite(n) ? new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(n) : String(val)
}

export function MaterialSelect({
  label = 'Material',
  materials = [],
  value = '',
  onChange,
  placeholder = 'Pilih material...',
  required = false,
  disabled = false,
  error = '',
  id,
  className = '',
}) {
  const autoId = useId()
  const fieldId = id || autoId
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [pos, setPos] = useState({ top: 0, left: 0, width: 320, maxHeight: 280 })
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const searchRef = useRef(null)

  const selected = useMemo(() => materials.find((m) => m.id === value) || null, [materials, value])

  const { groups, totalMatched } = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const matched = tokens.length
      ? materials.filter((m) => {
          const cat = normalizeMaterialCategory(m.category)
          const hay = `${m.name || ''} ${m.sku || ''} ${cat} ${m.category || ''} ${m.unit || ''}`.toLowerCase()
          return tokens.every((t) => hay.includes(t))
        })
      : materials
    const byCat = new Map()
    for (const m of matched) {
      const cat = normalizeMaterialCategory(m.category)
      if (!byCat.has(cat)) byCat.set(cat, [])
      byCat.get(cat).push(m)
    }
    const sortedCats = [...byCat.keys()].sort((a, b) => {
      if (a === 'Others') return 1
      if (b === 'Others') return -1
      return a.localeCompare(b, 'id')
    })
    return {
      totalMatched: matched.length,
      groups: sortedCats.map((cat) => ({
        category: cat,
        items: byCat.get(cat).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'id')),
      })),
    }
  }, [materials, query])

  useEffect(() => {
    if (!open) return undefined
    const syncRect = () => {
      const el = triggerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const width = Math.min(vw - 24, Math.max(rect.width, 320))
      const left = Math.max(12, Math.min(rect.left, vw - width - 12))
      const spaceBelow = vh - rect.bottom - 12
      const spaceAbove = rect.top - 12
      const openUp = spaceBelow < 230 && spaceAbove > spaceBelow
      const availH = Math.max(180, Math.min(340, openUp ? spaceAbove : spaceBelow))
      const top = openUp ? Math.max(12, rect.top - availH - 4) : rect.bottom + 4
      setPos({ top, left, width, maxHeight: availH })
    }
    syncRect()
    const raf = window.requestAnimationFrame(() => searchRef.current?.focus())
    const onOutside = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false) }
    window.addEventListener('resize', syncRect)
    window.addEventListener('scroll', syncRect, true)
    document.addEventListener('mousedown', onOutside)
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', syncRect)
      window.removeEventListener('scroll', syncRect, true)
      document.removeEventListener('mousedown', onOutside)
    }
  }, [open])

  function handleKeyDown(e) {
    if (e.key === 'Escape' && open) {
      e.preventDefault(); e.stopPropagation()
      e.nativeEvent?.stopImmediatePropagation?.()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }

  return (
    <div ref={rootRef} className={[styles.field, className].filter(Boolean).join(' ')} onKeyDown={handleKeyDown}>
      {label && (
        <label htmlFor={fieldId} className={styles.label}>
          <span>{label}</span>
          {required && <span className={styles.req} aria-hidden="true">*</span>}
        </label>
      )}
      <button
        ref={triggerRef} id={fieldId} type="button" disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open}
        className={[styles.trigger, error ? styles.triggerErr : ''].filter(Boolean).join(' ')}
        onClick={() => { if (!disabled) { setOpen((prev) => !prev); if (!open) setQuery('') } }}
      >
        <span className={[styles.triggerText, !selected ? styles.triggerPlaceholder : ''].filter(Boolean).join(' ')}>
          {selected ? `${selected.name} (${selected.unit})` : placeholder}
        </span>
        <Icon name={open ? 'chevronUp' : 'chevronDown'} size={16} />
      </button>

      {open && (
        <div
          className={styles.popover}
          style={{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${pos.width}px`, maxHeight: `${pos.maxHeight}px` }}
        >
          <div className={styles.searchBox}>
            <div className={styles.searchWrap}>
              <span className={styles.searchIcon} aria-hidden="true"><Icon name="search" size={14} /></span>
              <input
                ref={searchRef} type="search" className={styles.searchInput}
                value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder="Cari nama, SKU, atau kategori..." aria-label="Cari material"
              />
            </div>
            <div className={styles.countMeta}>{totalMatched} dari {materials.length} material ({groups.length} kategori)</div>
          </div>

          <div className={styles.list} role="listbox" aria-label="Daftar material berdasarkan kategori" style={{ maxHeight: `${Math.max(110, pos.maxHeight - 74)}px` }}>
            {groups.length === 0 ? (
              <div className={styles.empty}>Tidak ada material yang cocok.</div>
            ) : groups.map((g) => (
              <div key={g.category} role="group" aria-label={g.category}>
                <div className={styles.groupTitle}>{g.category} ({g.items.length})</div>
                {g.items.map((m) => {
                  const isSelected = m.id === value
                  const stockText = formatStock(m.current_stock)
                  return (
                    <button
                      key={m.id} type="button" role="option" aria-selected={isSelected}
                      className={[styles.option, isSelected ? styles.optionActive : ''].filter(Boolean).join(' ')}
                      onClick={() => { onChange?.(m.id, m); setOpen(false); triggerRef.current?.focus() }}
                    >
                      <span className={styles.optionMain}>
                        <span>{m.name} ({m.unit})</span>
                        {isSelected && <Icon name="check" size={14} />}
                      </span>
                      {(m.sku || stockText !== null) && (
                        <span className={styles.optionMeta}>
                          {m.sku && <span>SKU: {m.sku}</span>}
                          {stockText !== null && <span>Stok: {stockText} {m.unit}</span>}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <span className={styles.errMsg} role="alert"><Icon name="alert" size={14} /><span>{error}</span></span>}
    </div>
  )
}
