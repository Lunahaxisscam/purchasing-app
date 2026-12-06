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
