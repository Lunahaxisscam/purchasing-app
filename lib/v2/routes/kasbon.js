import {
  addDecimal, adminApi, amountValue, atomicWrite, dateValue, enumValue, idValue,
  invalid, page, routeNotFound, scan, textValue,
  assertUnreserved, dateFields, kasbonAllocation, kasbonNotFinal, kasbonRemaining, kasbonUnallocated,
  ledgerCrud, ledgerPage, ledgerPageBounds, ledgerTransaction, orderValue, requiredText, rowOf, stateError,
} from './upah.js'

const types = ['KASBON', 'POTONGAN', 'PELUNASAN']
const table = 'kasbon_entries'
const columns = 'id,worker_id,project_id,upah_entry_id,entry_date,entry_type,amount::text,notes,created_at'

async function workerBalances(db, workerId, openOnly) {
  if (process.env.DATABASE_URL) {
    const { rows } = await ledgerTransaction(client => client.query(`
      SELECT worker_id, trim_scale(sum(CASE WHEN entry_type = 'KASBON' THEN amount ELSE -amount END))::text AS balance
      FROM public.kasbon_entries
      WHERE ($1::uuid IS NULL OR worker_id = $1)
      GROUP BY worker_id
      HAVING NOT $2::boolean OR sum(CASE WHEN entry_type = 'KASBON' THEN amount ELSE -amount END) > 0
      ORDER BY worker_id`, [workerId, openOnly]))
    return rows
  }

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

const balances = adminApi(['GET'], ({ req }) => {
  const filters = req.query ?? {}
  const workerId = idValue(filters.worker_id, 'worker_id', true)
  const openOnly = enumValue(filters.open ?? 'false', ['true', 'false'], 'open') === 'true'
  return ledgerTransaction(client => ledgerPage(client, `WITH ${kasbonRemaining}, legacy AS (
    SELECT worker_id, SUM(CASE WHEN entry_type = 'KASBON' THEN amount ELSE -amount END) AS balance
    FROM public.kasbon_entries WHERE ($1::uuid IS NULL OR worker_id = $1) GROUP BY worker_id
  ), book AS (
    SELECT k.worker_id, COALESCE(SUM(r.remaining) FILTER (WHERE ${kasbonUnallocated}), 0) AS unallocated_balance,
      COALESCE(SUM(r.remaining) FILTER (WHERE ${kasbonNotFinal}), 0) AS final_only_balance
    FROM public.upah_kasbon_records k ${kasbonAllocation}
    WHERE ($1::uuid IS NULL OR k.worker_id = $1) GROUP BY k.worker_id
  ) SELECT w.id AS worker_id, w.full_name AS worker_name, w.code, w.unit,
      COALESCE(l.balance, 0) AS balance, COALESCE(b.unallocated_balance, 0) AS unallocated_balance,
      COALESCE(b.final_only_balance, 0) AS final_only_balance
    FROM public.workers w LEFT JOIN legacy l ON l.worker_id = w.id LEFT JOIN book b ON b.worker_id = w.id
    WHERE (l.worker_id IS NOT NULL OR b.worker_id IS NOT NULL OR w.id = $1)
      AND (NOT $2::boolean OR l.balance > 0 OR b.unallocated_balance > 0) ORDER BY w.id`, [workerId, openOnly], filters))
})

const recordTypes = ['KASBON', 'PELUNASAN']
const deductionStates = ['pending', 'done', 'reserved', 'final', 'repayment']
const deductionState = `CASE WHEN k.jenis = 'PELUNASAN' THEN 'repayment'
  WHEN h.is_final OR r.remaining = 0 THEN 'final'
  WHEN s.totalan_id IS NOT NULL THEN 'reserved' ELSE 'pending' END`

const records = ledgerCrud({
  table: 'upah_kasbon_records', required: ['worker_id', 'tanggal', 'jenis', 'uraian', 'nominal'], present: dateFields,
  rules: { worker_id: idValue, tanggal: (v, k) => dateValue(v, k, true), jenis: (v, k) => enumValue(v, recordTypes, k),
    uraian: requiredText, metode: textValue, nominal: amountValue, bukti: textValue, sort_order: orderValue },
  async list(client, filters) {
    const month = filters.month === undefined ? null : dateValue(`${filters.month}-01`, 'month', true)
    const start = dateValue(filters.date_from, 'date_from'), end = dateValue(filters.date_to, 'date_to')
    if (start && end && start > end) throw invalid('date_from tidak boleh melebihi date_to.')
    const args = [idValue(filters.worker_id, 'worker_id', true), start, end, month,
      filters.jenis === undefined ? null : enumValue(filters.jenis, recordTypes, 'jenis'),
      filters.status === undefined ? null : enumValue(filters.status, deductionStates, 'status')]
    const { size, offset } = ledgerPageBounds(filters)
    const { rows: [result] } = await client.query(`WITH ${kasbonRemaining}, filtered AS MATERIALIZED (
      SELECT k.*, s.totalan_id, h.nomor AS totalan_nomor, h.tanggal::text AS totalan_tanggal,
        COALESCE(r.remaining, 0)::text AS remaining,
        (s.totalan_id IS NOT NULL OR COALESCE(r.remaining = 0, false)) AS terpotong, ${deductionState} AS status
      FROM public.upah_kasbon_records k ${kasbonAllocation}
      WHERE ($1::uuid IS NULL OR k.worker_id = $1) AND ($2::date IS NULL OR k.tanggal >= $2)
        AND ($3::date IS NULL OR k.tanggal <= $3) AND ($4::date IS NULL OR
          (k.tanggal >= $4::date AND k.tanggal < $4::date + interval '1 month'))
        AND ($5::text IS NULL OR k.jenis = $5) AND ($6::text IS NULL OR ${deductionState} = $6
          OR ($6 = 'done' AND (s.totalan_id IS NOT NULL OR r.remaining = 0)))
    ), page AS (
      SELECT * FROM filtered ORDER BY tanggal DESC, sort_order, id LIMIT $7 OFFSET $8
    ), monthly AS (
      SELECT to_char(tanggal, 'YYYY-MM') AS bulan, COUNT(*)::integer AS jumlah, SUM(nominal)::text AS total
      FROM filtered WHERE jenis = 'KASBON' GROUP BY bulan
    ) SELECT COALESCE((SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object('nominal', p.nominal::text)
      ORDER BY p.tanggal DESC, p.sort_order, p.id) FROM page p), '[]'::jsonb) AS items,
      COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.bulan) FROM monthly m), '[]'::jsonb) AS monthly`,
    [...args, size + 1, offset])
    return { items: result.items.slice(0, size), next_cursor: result.items.length > size ? String(offset + size) : null,
      monthly: result.monthly }
  },
  async prepare(client, before, fields) {
    if (!before) { await rowOf(client, 'workers', fields.worker_id); return }
    if (fields?.worker_id && fields.worker_id !== before.worker_id) throw invalid('worker_id kasbon tidak dapat diubah.')
    if (before.is_legacy_pelunasan && fields?.jenis === 'KASBON') throw stateError('Pelunasan historis tidak dapat menjadi kasbon.')
    await assertUnreserved(client, 'upah_totalan_kasbon', 'kasbon_record_id', before.id)
  },
})

export default function kasbon(req, res, segments) {
  if (!segments.length) return entries(req, res)
  if (segments.length === 1 && segments[0] === 'balances') return balances(req, res)
  if (segments[0] === 'records' && segments.length === 1) return records.collection(req, res)
  if (segments[0] === 'records' && segments.length === 2) return records.detail(segments[1])(req, res)
  return routeNotFound(res)
}
