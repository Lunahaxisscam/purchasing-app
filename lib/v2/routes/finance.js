import { ApiError } from '../index.js'
import {
  addDecimal, adminApi, amountValue, atomicWrite, dataOf, dateValue, enumValue,
  idValue, invalid, page, routeNotFound, scan, textValue,
} from './upah.js'

const financeView = 'v_project_finance_summary'
const totals = ['contract_value', 'opening_balance', 'transaction_cost', 'total_cost']
const summaryColumns = ['project_id', 'code', 'name', 'status', ...totals.map(field => `${field}::text`)].join(',')
const categories = { MATERIAL: 'material_cost', UPAH: 'labor_cost', EXTRA: 'other_cost' }
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Proyek tidak ditemukan.')
const jakartaDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' })

const summary = adminApi(['GET'], async ({ db, req }) => {
  const filters = req.query ?? {}
  const id = idValue(filters.project_id, 'project_id', true)
  const status = filters.status === undefined ? null : enumValue(filters.status, ['ACTIVE', 'DONE'], 'status')
  const projects = await scan(() => db.from(financeView).select(summaryColumns).order('project_id'))
  const company = Object.fromEntries(totals.map(field => [field, '0']))
  company.project_count = projects.length
  for (const row of projects) {
    for (const field of totals) company[field] = addDecimal(company[field], String(row[field]))
  }
  const matching = projects.filter(row => (!id || row.project_id === id) && (!status || row.status === status))
  return { ...await page(matching, filters), company }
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

function afterCutoff(query, field, cutoff) {
  return cutoff ? query.gt(field, cutoff) : query
}

function projectDetail(id) {
  return adminApi(['GET'], async ({ db }) => {
    const projectId = idValue(id, 'project_id')
    const [project, opening, closing] = await Promise.all([
      projectSummary(db, projectId), openingBalances(db, projectId), closingSnapshot(db, projectId),
    ])
    const cutoff = Object.fromEntries(opening.map(row => [row.category, row.cutoff_date]))
    const [purchases, handovers, wages, extraCosts] = await Promise.all([
      scan(() => afterCutoff(db.from('purchases').select(
        'id,purchase_ref,purchase_date,vendor_id,shipping_cost::text,extra_cost::text,receipt_path,notes,purchase_items(id,material_id,qty::text,unit_price::text)')
        .eq('project_id', projectId).eq('allocation_type', 'project').not('finalized_at', 'is', null)
        .is('voided_at', null), 'purchase_date', cutoff.MATERIAL).order('id')),
      scan(() => db.from('handovers').select(
        'id,handover_ref,confirmed_at,handover_items!inner(id,material_id,qty::text,warehouse_unit_cost::text)').eq('project_id', projectId)
        .not('confirmed_at', 'is', null).is('handover_items.project_purchase_item_id', null).order('id')),
      scan(() => afterCutoff(db.from('upah_entries').select(
        'id,worker_id,work_date,wage_type,amount::text,notes').eq('project_id', projectId),
        'work_date', cutoff.UPAH).order('id')),
      scan(() => afterCutoff(db.from('project_extra_costs').select(
        'id,cost_date,description,amount::text,receipt_path').eq('project_id', projectId),
        'cost_date', cutoff.EXTRA).order('id')),
    ])
    return {
      ...project, material: { purchases, warehouse_handovers: cutoff.MATERIAL
        ? handovers.filter(row => jakartaDay.format(new Date(row.confirmed_at)) > cutoff.MATERIAL) : handovers },
      upah_entries: wages, extra_costs: extraCosts, opening_balances: opening, closing,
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
    return atomicWrite(ctx, 'rpc_post_project_cost', {
      kind: 'extra_cost',
      project_id: projectIdFor(body, pathId), cost_date: dateValue(body.cost_date, 'cost_date', true),
      amount: amountValue(body.amount, 'amount'), description: textValue(body.description, 'description', true),
      receipt_path: textValue(body.receipt_path, 'receipt_path'),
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
