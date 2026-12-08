import {
  addDecimal, adminApi, amountValue, atomicWrite, dateValue, enumValue, idValue,
  invalid, ledgerPageBounds, ledgerTransaction, page, routeNotFound, scan, textValue,
} from './upah.js'

const table = 'petty_cash_entries'
const entryTypes = ['TOPUP', 'EXPENSE']
const categories = { PROJECT: ['MATERIAL', 'EXTRA'], OPERATING: ['BEBAN_WS', 'OPERASIONAL', 'GAJI', 'LAINNYA'] }
const itemColumns = 'id,entry_date,entry_type,allocation_type,project_id,cost_category,description,qty::text,unit_price::text,amount::text,receipt_path,notes,project_extra_cost_id,operating_expense_id,created_at,created_by,voided_at,void_reason,project:projects(code,name)'

async function totals(db, { from, to, entryType, allocation }) {
  if (process.env.DATABASE_URL) {
    const { rows: [row] } = await ledgerTransaction(client => client.query(`
      WITH entries AS (
        SELECT entry_type, amount,
          ($1::date IS NULL OR entry_date >= $1)
          AND ($2::date IS NULL OR entry_date <= $2)
          AND ($3::text IS NULL OR entry_type = $3)
          AND ($4::text IS NULL OR allocation_type = $4) AS in_period
        FROM public.petty_cash_entries WHERE voided_at IS NULL
      ), totals AS (
        SELECT coalesce(sum(amount) FILTER (WHERE entry_type = 'TOPUP'), 0) AS total_topup,
          coalesce(sum(amount) FILTER (WHERE entry_type = 'EXPENSE'), 0) AS total_expense,
          coalesce(sum(amount) FILTER (WHERE in_period AND entry_type = 'TOPUP'), 0) AS period_topup,
          coalesce(sum(amount) FILTER (WHERE in_period AND entry_type = 'EXPENSE'), 0) AS period_expense
        FROM entries
      )
      SELECT trim_scale(total_topup - total_expense)::text AS balance,
        trim_scale(total_topup)::text AS total_topup, trim_scale(total_expense)::text AS total_expense,
        trim_scale(period_topup)::text AS period_topup, trim_scale(period_expense)::text AS period_expense
      FROM totals`, [from ?? null, to ?? null, entryType ?? null, allocation ?? null]))
    return row
  }

  const rows = await scan(() => db.from(table).select('entry_date,entry_type,allocation_type,amount::text')
    .is('voided_at', null).order('id'))
  const total = { TOPUP: '0', EXPENSE: '0' }
  const period = { TOPUP: '0', EXPENSE: '0' }
  for (const row of rows) {
    const type = row.entry_type
    total[type] = addDecimal(total[type], row.amount)
    if ((!from || row.entry_date >= from) && (!to || row.entry_date <= to) &&
        (!entryType || type === entryType) && (!allocation || row.allocation_type === allocation)) {
      period[type] = addDecimal(period[type], row.amount)
    }
  }
  return {
    balance: addDecimal(total.TOPUP, `-${total.EXPENSE}`),
    total_topup: total.TOPUP, total_expense: total.EXPENSE,
    period_topup: period.TOPUP, period_expense: period.EXPENSE,
  }
}

const list = adminApi(['GET'], async ({ db, req }) => {
  const filters = req.query ?? {}
  const from = dateValue(filters.from, 'from')
  const to = dateValue(filters.to, 'to')
  if (from && to && from > to) throw invalid('Tanggal from tidak boleh setelah to.')
  const { entry_type: entryType, allocation_type: allocation, include_voided: includeVoided = 'false' } = filters
  if (entryType !== undefined) enumValue(entryType, entryTypes, 'entry_type')
  if (allocation !== undefined) enumValue(allocation, Object.keys(categories), 'allocation_type')
  enumValue(includeVoided, ['true', 'false'], 'include_voided')
  ledgerPageBounds(filters)

  let query = db.from(table).select(itemColumns).order('entry_date', { ascending: false })
    .order('id', { ascending: false })
  if (from) query = query.gte('entry_date', from)
  if (to) query = query.lte('entry_date', to)
  if (entryType) query = query.eq('entry_type', entryType)
  if (allocation) query = query.eq('allocation_type', allocation)
  if (includeVoided === 'false') query = query.is('voided_at', null)

  const [summary, result] = await Promise.all([
    totals(db, { from, to, entryType, allocation }),
    page(query, filters),
  ])
  return { ...summary, ...result }
})

function entryFields(body, description = body.description) {
  return {
    entry_date: dateValue(body.entry_date, 'entry_date', true),
    description: textValue(description, 'description', true),
    receipt_path: textValue(body.receipt_path, 'receipt_path'), notes: textValue(body.notes, 'notes'),
  }
}

const topup = adminApi(['POST'], ctx => atomicWrite(ctx, 'rpc_post_petty_cash_topup', {
  ...entryFields(ctx.body, ctx.body.description === undefined ? 'Top Up Kas Kecil' : ctx.body.description),
  amount: amountValue(ctx.body.amount, 'amount'),
}), { atomicRpc: true })

const expense = adminApi(['POST'], ctx => {
  const { body } = ctx
  const { bypass_cutoff = false } = body
  if (typeof bypass_cutoff !== 'boolean') throw invalid('bypass_cutoff harus boolean.')
  const allocation = enumValue(body.allocation_type, Object.keys(categories), 'allocation_type')
  if (allocation === 'OPERATING' && body.project_id != null) {
    throw invalid('project_id harus null untuk alokasi OPERATING.')
  }
  const projectId = allocation === 'PROJECT' ? idValue(body.project_id, 'project_id') : null
  const category = enumValue(body.cost_category, categories[allocation], 'cost_category')
  if (body.amount == null && body.unit_price == null) throw invalid('Isi unit_price atau amount.')
  return atomicWrite(ctx, 'rpc_post_petty_cash_expense', {
    ...entryFields(body), allocation_type: allocation, project_id: projectId, cost_category: category,
    qty: body.qty === undefined ? 1 : amountValue(body.qty, 'qty'),
    bypass_cutoff,
    ...(body.unit_price != null && { unit_price: amountValue(body.unit_price, 'unit_price', true) }),
    ...(body.amount != null && { amount: amountValue(body.amount, 'amount') }),
  })
}, { atomicRpc: true })

function voidEntry(id) {
  return adminApi(['POST'], ctx => atomicWrite(ctx, 'rpc_void_petty_cash_entry', {
    entry_id: idValue(id, 'entry_id'), reason: textValue(ctx.body.reason, 'reason', true),
  }, 200), { atomicRpc: true })
}

export default function pettyCash(req, res, segments) {
  if (!segments.length) return list(req, res)
  if (segments.length === 1 && segments[0] === 'topups') return topup(req, res)
  if (segments.length === 1 && segments[0] === 'expenses') return expense(req, res)
  if (segments.length === 2 && segments[1] === 'void') return voidEntry(segments[0])(req, res)
  return routeNotFound(res)
}
