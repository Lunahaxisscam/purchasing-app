import { ApiError } from '../index.js'
import {
  addDecimal, adminApi, atomicWrite, dataOf, enumValue, page, routeNotFound, scan,
} from './upah.js'
import { pageBounds } from '../pagination.js'
import { rpcError } from '../rpcErrors.js'
import { amountValue, dateValue, idValue, invalid, textValue } from '../validate.js'

const financeView = 'v_project_finance_summary'
const totals = ['contract_value', 'opening_balance', 'transaction_cost', 'total_cost',
  'material_cost', 'labor_cost', 'other_cost', 'gross_profit']
const summaryColumns = ['project_id', 'code', 'name', 'status', ...totals.map(field => `${field}::text`)].join(',')
const categories = { MATERIAL: 'material_cost', UPAH: 'labor_cost', EXTRA: 'other_cost' }
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Proyek tidak ditemukan.')
const expenseCategories = ['GAJI', 'BEBAN_WS', 'OPERASIONAL', 'LAINNYA']
const expenseColumns = 'id,expense_date,category,description,amount::text,receipt_path,notes,created_by,created_at,voided_at,void_reason'
const companyColumns = ['total_sales', 'total_material_cost', 'total_labor_cost', 'total_other_cost',
  'total_project_cost', 'total_gross_margin', 'total_operating_expenses', 'net_margin']
  .map(field => `${field}::text`).join(',')

const companySummary = adminApi(['GET'], ({ db }) => dataOf(db.from('v_company_finance_summary')
  .select(`project_count,${companyColumns},operating_expenses_by_category`).single()))

async function listExpenses(db, filters) {
  const { category, include_voided: includeVoided = 'false' } = filters
  const from = dateValue(filters.from, 'from')
  const to = dateValue(filters.to, 'to')
  if (from && to && from > to) throw invalid('Tanggal from tidak boleh setelah to.')
  enumValue(includeVoided, ['true', 'false'], 'include_voided')
  if (category !== undefined) enumValue(category, expenseCategories, 'category')
  pageBounds(filters)

  const filtered = columns => {
    let query = db.from('company_operating_expenses').select(columns)
    if (category !== undefined) query = query.eq('category', category)
    if (from) query = query.gte('expense_date', from)
    if (to) query = query.lte('expense_date', to)
    return query
  }
  let query = filtered(expenseColumns).order('expense_date', { ascending: false }).order('id', { ascending: false })
  if (includeVoided === 'false') query = query.is('voided_at', null)
  const [result, periodRows] = await Promise.all([
    page(query, filters),
    scan(() => filtered('category,amount::text').is('voided_at', null).order('id')),
  ])
  const period_by_category = Object.fromEntries(expenseCategories.map(key => [key, '0']))
  for (const { category: key, amount } of periodRows) {
    period_by_category[key] = addDecimal(period_by_category[key], amount)
  }
  const period_total = Object.values(period_by_category).reduce(addDecimal, '0')
  return { ...result, period_total, period_by_category }
}

const operatingExpenses = adminApi(['GET', 'POST'], ctx => {
  if (ctx.req.method === 'GET') return listExpenses(ctx.db, ctx.req.query ?? {})
  const { body } = ctx
  return atomicWrite(ctx, 'rpc_post_operating_expense', {
    expense_date: dateValue(body.expense_date, 'expense_date', true),
    category: enumValue(body.category, expenseCategories, 'category'),
    description: textValue(body.description, 'description', true), amount: amountValue(body.amount, 'amount'),
    receipt_path: textValue(body.receipt_path, 'receipt_path'), notes: textValue(body.notes, 'notes'),
  })
}, { atomicRpc: true })

function voidExpense(id) {
  return adminApi(['POST'], ctx => atomicWrite(ctx, 'rpc_void_operating_expense', {
    expense_id: idValue(id, 'expense_id'), reason: textValue(ctx.body.reason, 'reason', true),
  }, 200), { atomicRpc: true })
}

const summary = adminApi(['GET'], async ({ db, req }) => {
  const filters = req.query ?? {}
  const id = idValue(filters.project_id, 'project_id', true)
  const status = filters.status === undefined ? null : enumValue(filters.status, ['ACTIVE', 'DONE'], 'status')
  const { size, offset } = pageBounds(filters)
  const { data, error } = await db.rpc('rpc_project_finance_summary', {
    p_project_id: id, p_status: status, p_limit: size, p_offset: offset,
  })
  if (error) throw rpcError(error, { notFound })
  return data
})

async function projectSummary(db, projectId) {
  const row = await dataOf(db.from(financeView).select(summaryColumns).eq('project_id', projectId).maybeSingle())
  if (!row) throw notFound()
  return row
}

const openingBalances = (db, id) => dataOf(db.from('finance_opening_balances')
  .select('project_id,category,cutoff_date,amount::text,notes').eq('project_id', id).order('category'))
const closingSnapshot = (db, id) => dataOf(db.from('project_closings')
  .select(['id', 'project_id', 'closed_at', 'closed_by', 'notes', ...totals.map(field => `${field}::text`)].join(','))
  .eq('project_id', id).order('closed_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle())

function projectDetail(id) {
  return adminApi(['GET'], async ({ db }) => {
    const projectId = idValue(id, 'project_id')
    const [project, opening, closing] = await Promise.all([
      projectSummary(db, projectId), openingBalances(db, projectId), closingSnapshot(db, projectId),
    ])
    const [wages, extraCosts] = await Promise.all([
      scan(() => db.from('upah_entries').select(
        'id,worker_id,work_date,wage_type,amount::text,notes,workers(full_name)').eq('project_id', projectId).order('id')),
      scan(() => db.from('project_extra_costs').select(
        'id,cost_date,description,amount::text,receipt_path,cost_category,bypass_cutoff').eq('project_id', projectId).order('id')),
    ])
    const cutoffs = { MATERIAL: null, UPAH: null, EXTRA: null }
    for (const { category, cutoff_date } of opening) cutoffs[category] = cutoff_date
    const afterCutoff = (date, category) => cutoffs[category] === null || date > cutoffs[category]
    return {
      ...project,
      upah_entries: wages.map(({ workers, ...entry }) => ({
        ...entry, worker_name: workers?.full_name ?? null,
        counted_in_summary: afterCutoff(entry.work_date, 'UPAH'),
      })),
      extra_costs: extraCosts.map(entry => ({
        ...entry,
        counted_in_summary: Boolean(entry.bypass_cutoff) || afterCutoff(entry.cost_date, entry.cost_category === 'MATERIAL' ? 'MATERIAL' : 'EXTRA'),
      })),
      opening_balances: opening, closing, cutoffs,
    }
  })
}

function projectIdFor(body, pathId) {
  const id = idValue(pathId ?? body.project_id, 'project_id')
  if (pathId && body.project_id !== undefined && idValue(body.project_id, 'project_id') !== id) {
    throw invalid('project_id pada body harus sama dengan path.')
  }
  return id
}

function postOpening(pathId) {
  return adminApi(['POST'], ctx => {
    const { body } = ctx
    const projectId = projectIdFor(body, pathId)
    const cutoff = dateValue(body.cutoff_date, 'cutoff_date', true)
    const notes = textValue(body.notes, 'notes')
    const balances = Object.entries(categories).map(([category, field]) => ({
      category, cutoff_date: cutoff, amount: amountValue(body[field], field, true), notes,
    }))
    return atomicWrite(ctx, 'rpc_post_project_cost', { kind: 'opening_balance', project_id: projectId, balances })
  }, { atomicRpc: true })
}

function postExtra(pathId) {
  return adminApi(['POST'], ctx => {
    const { body } = ctx
    const { bypass_cutoff = false } = body
    if (typeof bypass_cutoff !== 'boolean') throw invalid('bypass_cutoff harus boolean.')
    return atomicWrite(ctx, 'rpc_post_project_cost', {
      kind: 'extra_cost',
      project_id: projectIdFor(body, pathId), cost_date: dateValue(body.cost_date, 'cost_date', true),
      amount: amountValue(body.amount, 'amount'), description: textValue(body.description, 'description', true),
      receipt_path: textValue(body.receipt_path, 'receipt_path'),
      cost_category: body.cost_category === undefined ? 'OTHER' : enumValue(body.cost_category, ['MATERIAL', 'OTHER'], 'cost_category'),
      bypass_cutoff,
    })
  }, { atomicRpc: true })
}

function closeProject(id) {
  return adminApi(['POST'], ctx => atomicWrite(ctx, 'rpc_close_project', {
    project_id: projectIdFor(ctx.body, id), notes: textValue(ctx.body.notes, 'notes'),
  }), { atomicRpc: true })
}

function financePart(id, readPart) {
  return adminApi(['GET'], async ({ db }) => {
    const projectId = idValue(id, 'project_id')
    await projectSummary(db, projectId)
    return readPart(db, projectId)
  })
}

export default function finance(req, res, segments) {
  const [area, id, action] = segments
  if (!segments.length || (segments.length === 1 && area === 'summary')) return summary(req, res)
  if (segments.length === 1 && area === 'company') return companySummary(req, res)
  if (area === 'operating-expenses') {
    if (segments.length === 1) return operatingExpenses(req, res)
    if (segments.length === 3 && action === 'void') return voidExpense(id)(req, res)
  }
  if (segments.length === 1 && area === 'opening-balances') return postOpening()(req, res)
  if (segments.length === 1 && area === 'extra-costs') return postExtra()(req, res)
  if (area === 'projects' && segments.length === 2) return projectDetail(id)(req, res)
  if (area === 'projects' && segments.length === 3) {
    if (action === 'close') return closeProject(id)(req, res)
    if (action === 'extra-costs') return postExtra(id)(req, res)
    if (action === 'opening-balance' || action === 'closing') {
      if (req.method === 'GET') return financePart(id, action === 'closing' ? closingSnapshot : openingBalances)(req, res)
      if (req.method === 'POST') return (action === 'closing' ? closeProject(id) : postOpening(id))(req, res)
      return adminApi(['GET', 'POST'], () => {})(req, res)
    }
  }
  return routeNotFound(res)
}
