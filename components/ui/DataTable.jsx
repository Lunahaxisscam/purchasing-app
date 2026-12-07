import React, { useMemo, useState } from 'react'
import styles from './DataTable.module.css'
import { Button } from './Button'
import { Icon } from './icons'
import { sortRows } from '../../lib/v2/uiHelpers'

function resolveRowKey(row, idx, rowKey) {
  return typeof rowKey === 'function' ? rowKey(row, idx) : (row?.[rowKey] ?? idx)
}

function renderCell(col, row, idx) {
  const raw = col.render ? col.render(row, idx) : row?.[col.key]
  const empty = raw === null || raw === undefined || raw === ''
  const value = empty ? '—' : raw
  if (!col.truncate || empty) return value
  const fallbackTip = typeof row?.[col.key] === 'string' || typeof row?.[col.key] === 'number' ? String(row[col.key]) : undefined
  const tip = col.title ? col.title(row, idx) : (typeof value === 'string' || typeof value === 'number' ? String(value) : fallbackTip)
  return (
    <span className={styles.truncateText} style={col.maxWidth ? { '--cell-max-w': col.maxWidth } : undefined} title={tip}>
      {value}
    </span>
  )
}

function colClass(col) {
  return [
    (col.numeric || col.align === 'right') ? styles.alignRight : '',
    col.align === 'center' ? styles.alignCenter : '',
    (col.nowrap || col.noWrap) ? styles.noWrap : ''
  ].filter(Boolean).join(' ')
}

function colBoxStyle(col) {
  return (col.width || col.maxWidth)
    ? { ...(col.width ? { width: col.width } : {}), ...(col.maxWidth ? { maxWidth: col.maxWidth } : {}) }
    : undefined
}

/**
 * Responsive data display: desktop table with Sand header and Sage selection,
 * collapsing into scannable mobile cards with lightweight search, filters, and row actions.
 */
export function DataTable({
  columns = [], rows = [], rowKey = 'id', selectedKey = null, onRowClick,
  renderActions, renderMobileCard, searchable = false, searchValue, onSearchChange,
  searchPlaceholder = 'Cari data...', searchKeys, filters = [], activeFilter, onFilterChange,
  filterKey = 'status', localFilter = false, toolbarActions = null,
  loading = false, loadingMessage = 'Memuat data...', error = '', onRetry,
  emptyMessage = 'Belum ada data.', emptyFilterMessage = 'Tidak ada data yang cocok dengan filter atau pencarian.',
  onResetFilters, defaultSort = null, ariaLabel = 'Tabel data', className = ''
}) {
  const [internalSearch, setInternalSearch] = useState('')
  const [internalFilter, setInternalFilter] = useState('all')
  const [sort, setSort] = useState(() => (
    defaultSort?.key ? { key: defaultSort.key, dir: defaultSort.dir === 'desc' ? 'desc' : 'asc' } : { key: null, dir: 'asc' }
  ))
  const isSearchControlled = searchValue !== undefined
  const isFilterControlled = activeFilter !== undefined
  const query = isSearchControlled ? searchValue : internalSearch
  const currentFilter = isFilterControlled ? activeFilter : internalFilter

  const handleSearch = (next) => { if (!isSearchControlled) setInternalSearch(next); onSearchChange?.(next) }
  const handleFilter = (next) => { if (!isFilterControlled) setInternalFilter(next); onFilterChange?.(next) }
  const toggleSort = (col) => {
    if (!col.sortable) return
    setSort((prev) => (prev.key !== col.key ? { key: col.key, dir: 'asc' } : (prev.dir === 'asc' ? { key: col.key, dir: 'desc' } : { key: null, dir: 'asc' })))
  }

  const filterSearchLocally = localFilter || (searchable && !onSearchChange)
  const filterChipLocally = localFilter || (filters.length > 0 && !onFilterChange)

  const visibleRows = useMemo(() => {
    const q = filterSearchLocally ? String(query || '').trim().toLowerCase() : ''
    const f = filterChipLocally ? currentFilter : 'all'
    if (!q && (!f || String(f).toLowerCase() === 'all')) return rows
    const keys = searchKeys || columns.map((c) => c.key).filter(Boolean)
    return rows.filter((row) => {
      if (f && String(f).toLowerCase() !== 'all') {
        if (String(row?.[filterKey] ?? '').toUpperCase().trim() !== String(f).toUpperCase().trim()) return false
      }
      if (!q) return true
      return keys.some((k) => row?.[k] !== null && row?.[k] !== undefined && String(row[k]).toLowerCase().includes(q))
    })
  }, [rows, filterSearchLocally, filterChipLocally, query, currentFilter, filterKey, searchKeys, columns])

  const sortedRows = useMemo(() => {
    const col = columns.find((c) => c.sortable && c.key === sort.key)
    return col ? sortRows(visibleRows, (row) => (col.sortValue ? col.sortValue(row) : row?.[col.key]), sort.dir) : visibleRows
  }, [visibleRows, columns, sort])

  const hasActiveFilter = Boolean(String(query || '').trim()) || (Boolean(currentFilter) && String(currentFilter).toLowerCase() !== 'all')
  const showToolbar = searchable || isSearchControlled || filters.length > 0 || Boolean(toolbarActions)
  const primaryCol = columns.find((c) => c.primary) || columns[0]
  const selectCol = columns.find((c) => c !== primaryCol && (c.key === '_select' || c.slot === 'select'))
  const statusCol = columns.find((c) => c !== primaryCol && c !== selectCol && (c.key === 'status' || c.slot === 'badge'))
  const detailCols = columns.filter((c) => c !== primaryCol && c !== selectCol && c !== statusCol && !c.hideOnMobile)

  const handleReset = () => { handleSearch(''); handleFilter('all'); onResetFilters?.() }
  const handleRowActivate = (event, row) => {
    if (!onRowClick || event.target.closest('button, a, input, select, textarea, label')) return
    onRowClick(row)
  }
  const isRowSelected = (key) => selectedKey !== null && selectedKey !== undefined && key === selectedKey

  return (
    <div className={[styles.root, className].filter(Boolean).join(' ')}>
      {showToolbar && (
        <div className={styles.toolbar}>
          <div className={styles.toolbarMain}>
            {(searchable || isSearchControlled) && (
              <div className={styles.searchWrap}>
                <span className={styles.searchIcon} aria-hidden="true"><Icon name="search" size={16} /></span>
                <input
                  type="search" className={styles.searchInput} value={query}
                  onChange={(e) => handleSearch(e.target.value)}
                  placeholder={searchPlaceholder} aria-label={searchPlaceholder}
                />
                {query && (
                  <button type="button" className={styles.searchClear} aria-label="Hapus pencarian" onClick={() => handleSearch('')}>
                    <Icon name="close" size={14} />
                  </button>
                )}
              </div>
            )}
            {filters.length > 0 && (
              <div className={styles.filterBar} role="group" aria-label="Filter data">
                {filters.map((f) => {
                  const isActive = currentFilter === f.key
                  return (
                    <button
                      key={f.key} type="button" aria-pressed={isActive} onClick={() => handleFilter(f.key)}
                      className={[styles.filterChip, isActive ? styles.filterChipActive : ''].filter(Boolean).join(' ')}
                    >
                      {isActive && <Icon name="check" size={12} strokeWidth={2.2} />}
                      <span>{f.label}{typeof f.count === 'number' ? ` (${f.count})` : ''}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          {toolbarActions && <div className={styles.toolbarRight}>{toolbarActions}</div>}
        </div>
      )}

      {error && (
        <div className={styles.errorBox} role="alert">
          <span className={styles.errorText}><Icon name="alert" size={16} /><span>{error}</span></span>
          {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>}
        </div>
      )}

      {loading ? (
        <div className={styles.stateBox} role="status" aria-busy="true"><Icon name="loader" size={22} /><span>{loadingMessage}</span></div>
      ) : rows.length === 0 ? (
        <div className={styles.stateBox}><Icon name="inbox" size={24} /><span>{emptyMessage}</span></div>
      ) : visibleRows.length === 0 ? (
        <div className={styles.stateBox}>
          <Icon name="search" size={22} /><span>{emptyFilterMessage}</span>
          {hasActiveFilter && <Button variant="secondary" size="sm" onClick={handleReset}>Reset filter</Button>}
        </div>
      ) : (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table} aria-label={ariaLabel}>
              <thead>
                <tr>
                  {columns.map((col) => {
                    const isSorted = col.sortable && sort.key === col.key
                    return (
                      <th key={col.key} scope="col" aria-sort={col.sortable ? (isSorted ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') : undefined} style={colBoxStyle(col)} className={[styles.th, colClass(col)].filter(Boolean).join(' ')}>
                        {col.sortable ? (
                          <button type="button" className={styles.sortBtn} onClick={() => toggleSort(col)}>
                            <span>{col.label}</span>
                            <Icon name={isSorted && sort.dir === 'asc' ? 'chevronUp' : 'chevronDown'} size={13} strokeWidth={2.2} className={isSorted ? styles.sortIconActive : styles.sortIconIdle} />
                          </button>
                        ) : col.label}
                      </th>
                    )
                  })}
                  {renderActions && <th scope="col" className={[styles.th, styles.alignRight, styles.actionsCol].join(' ')}>Aksi</th>}
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row, idx) => {
                  const key = resolveRowKey(row, idx, rowKey)
                  const rowCls = [styles.tr, onRowClick ? styles.rowClickable : '', isRowSelected(key) ? styles.rowSelected : ''].filter(Boolean).join(' ')
                  return (
                    <tr key={key} onClick={(e) => handleRowActivate(e, row)} className={rowCls}>
                      {columns.map((col) => (
                        <td key={col.key} style={colBoxStyle(col)} className={[styles.td, colClass(col)].filter(Boolean).join(' ')}>{renderCell(col, row, idx)}</td>
                      ))}
                      {renderActions && (
                        <td className={[styles.td, styles.alignRight, styles.actionsCol].join(' ')}><div className={styles.rowActions}>{renderActions(row, idx)}</div></td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <ul className={styles.mobileList} aria-label={ariaLabel}>
            {sortedRows.map((row, idx) => {
              const key = resolveRowKey(row, idx, rowKey)
              const cardCls = [styles.mobileCard, isRowSelected(key) ? styles.mobileCardSelected : ''].filter(Boolean).join(' ')
              if (renderMobileCard) return <li key={key} onClick={(e) => handleRowActivate(e, row)} className={cardCls}>{renderMobileCard(row, idx)}</li>
              return (
                <li key={key} onClick={(e) => handleRowActivate(e, row)} className={cardCls}>
                  <div className={styles.mobileCardTop}>
                    {selectCol && <div className={styles.mobileSelect}>{renderCell(selectCol, row, idx)}</div>}
                    <div className={styles.mobileCardPrimary}>{primaryCol ? renderCell(primaryCol, row, idx) : null}</div>
                    {statusCol && <div className={styles.mobileStatus}>{renderCell(statusCol, row, idx)}</div>}
                  </div>
                  {detailCols.length > 0 && (
                    <div className={styles.mobileCardMeta}>
                      {detailCols.map((col) => (
                        <div key={col.key} className={[styles.mobileField, (col.truncate || col.mobileFull) ? styles.mobileFieldFull : ''].filter(Boolean).join(' ')}>
                          <span className={styles.mobileLabel}>{col.mobileLabel || col.label}</span>
                          <span className={[styles.mobileValue, col.numeric || col.align === 'right' ? styles.mobileValueRight : ''].filter(Boolean).join(' ')}>
                            {renderCell(col, row, idx)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {renderActions && <div className={styles.mobileActions}>{renderActions(row, idx)}</div>}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
