import {
  addDecimal, adminApi, amountValue, atomicWrite, dateValue, enumValue, idValue,
  invalid, page, routeNotFound, scan, textValue,
} from './upah.js'

const types = ['KASBON', 'POTONGAN', 'PELUNASAN']
const table = 'kasbon_entries'
const columns = 'id,worker_id,project_id,upah_entry_id,entry_date,entry_type,amount::text,notes,created_at'

async function workerBalances(db, workerId, openOnly) {
  const rows = await scan(() => {
    let query = db.from(table).select('worker_id,entry_type,amount::text')
    if (workerId) query = query.eq('worker_id', workerId)
    return query.order('worker_id').order('id')
  })
  const byWorker = new Map()
  for (const row of rows) {
    const amount = row.entry_type === 'KASBON' ? String(row.amount) : `-${row.amount}`
    byWorker.set(row.worker_id, addDecimal(byWorker.get(row.worker_id) ?? '0', amount))
  }
  return Array.from(byWorker, ([worker_id, balance]) => ({ worker_id, balance }))
    .filter(({ balance }) => !openOnly || (balance !== '0' && !balance.startsWith('-')))
}

async function listEntries({ req, db }) {
  const filters = req.query ?? {}
  const workerId = idValue(filters.worker_id, 'worker_id', true)
  let query = db.from(table).select(columns)
  if (workerId) query = query.eq('worker_id', workerId)
  if (filters.project_id !== undefined) query = query.eq('project_id', idValue(filters.project_id, 'project_id'))
  if (filters.entry_type !== undefined) query = query.eq('entry_type', enumValue(filters.entry_type, types, 'entry_type'))
  // An outstanding balance is worker-wide, not limited to the current project, type, or page.
  const [entries, balances] = await Promise.all([
    page(query.order('created_at', { ascending: false }).order('id', { ascending: false }), filters),
    workerBalances(db, workerId, true),
  ])
  return { ...entries, balances }
}

const entries = adminApi(['GET', 'POST'], async (ctx) => {
  if (ctx.req.method === 'GET') return listEntries(ctx)
  const body = ctx.body
  const entryType = enumValue(body.entry_type, types, 'entry_type')
  const upahId = idValue(body.upah_entry_id, 'upah_entry_id', true)
  const projectId = idValue(body.project_id, 'project_id', true)
  if (upahId && (entryType !== 'POTONGAN' || !projectId)) {
    throw invalid('upah_entry_id hanya untuk POTONGAN dengan project_id.')
  }
  // The RPC locks the worker before checking remaining balance; no pre-read on writes.
  return atomicWrite(ctx, 'rpc_post_upah_kasbon', {
    kind: 'kasbon', entry_type: entryType, worker_id: idValue(body.worker_id, 'worker_id'),
    project_id: projectId, upah_entry_id: upahId, entry_date: dateValue(body.entry_date, 'entry_date', true),
    amount: amountValue(body.amount, 'amount'), notes: textValue(body.notes, 'notes'),
  })
}, { atomicRpc: true })

const balances = adminApi(['GET'], async ({ req, db }) => {
  const filters = req.query ?? {}
  const workerId = idValue(filters.worker_id, 'worker_id', true)
  const openOnly = enumValue(filters.open ?? 'false', ['true', 'false'], 'open') === 'true'
  return page(await workerBalances(db, workerId, openOnly), filters)
})

export default function kasbon(req, res, segments) {
  if (!segments.length) return entries(req, res)
  if (segments.length === 1 && segments[0] === 'balances') return balances(req, res)
  return routeNotFound(res)
}
