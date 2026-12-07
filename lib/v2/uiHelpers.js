export const listFrom = (res) => (
  res?.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : []
)

export const makeIdemKey = (prefix = 'v2') => (
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
)

export const gridStyle = (minW = 180, gap = 'var(--space-3, 12px)', extra) => ({
  display: 'grid',
  gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${minW}px), 1fr))`,
  gap,
  ...extra
})

export function cleanProjectName(code, name) {
  const raw = String(name || '').trim()
  const c = String(code || '').trim()
  if (!c || !raw) return raw || '—'
  const esc = c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripped = raw
    .replace(new RegExp(`^\\[\\s*${esc}\\s*\\]\\s*[-:.]?\\s*`, 'i'), '')
    .replace(new RegExp(`^${esc}(?:\\s*[.:\\-\\)]+\\s*|\\s+)`, 'i'), '')
    .trim()
  return stripped || raw
}

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
export function codeSortValue(code) {
  const c = String(code || '').trim()
  if (!c || UUID_RE.test(c)) return null
  return /^\d+$/.test(c) ? Number(c) : c
}

export function formatProjectCode(code) {
  const c = String(code || '').trim()
  if (!c) return ''
  return UUID_RE.test(c) ? '—' : c
}

const isEmptySort = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))

export function sortRows(rows, getVal, dir = 'asc') {
  if (!getVal || !Array.isArray(rows) || rows.length < 2) return rows
  const sign = dir === 'desc' ? -1 : 1
  return rows
    .map((row, idx) => ({ row, idx, val: getVal(row) }))
    .sort((x, y) => {
      const ex = isEmptySort(x.val), ey = isEmptySort(y.val)
      if (ex && ey) return x.idx - y.idx
      if (ex) return 1
      if (ey) return -1
      const nx = typeof x.val === 'number', ny = typeof y.val === 'number'
      if (nx !== ny) return nx ? -1 : 1
      const cmp = (nx && ny)
        ? x.val - y.val
        : String(x.val).localeCompare(String(y.val), 'id', { numeric: true, sensitivity: 'base' })
      return cmp !== 0 ? cmp * sign : x.idx - y.idx
    })
    .map((x) => x.row)
}
