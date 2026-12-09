import { ApiError, withApi } from '../index.js'
import { withDatabaseTransaction } from '../postgres.js'
import { addDecimal, dataOf, routeNotFound, scan } from './upah.js'
import { getMaterialRecap, listMaterialRecap } from './materialRecap.js'
import { createOpsChangeLog } from './opsChangeLog.js'

const openStatuses = ['OPEN', 'PARTIAL']
const recentLimit = 5
const unavailable = () => new ApiError(503, 'OPS_SUMMARY_UNAVAILABLE', 'Ringkasan operasional tidak dapat diakses.')

async function querySummary() {
  const { rows: [row] } = await withDatabaseTransaction(client => client.query(`
    WITH recent AS (
      SELECT p.id, p.purchase_ref AS purchase_no, p.purchase_date, v.name AS vendor_name,
        pr.code AS project_code, pr.name AS project_name,
        trim_scale(p.shipping_cost + p.extra_cost + (
          SELECT coalesce(sum(i.qty * i.unit_price), 0) FROM public.purchase_items i WHERE i.purchase_id = p.id
        ))::text AS total_amount,
        p.payment_status, p.created_at
      FROM public.purchases p
      JOIN public.vendors v ON v.id = p.vendor_id
      LEFT JOIN public.projects pr ON pr.id = p.project_id
      WHERE p.voided_at IS NULL
      ORDER BY p.created_at DESC, p.id DESC LIMIT $2
    )
    SELECT
      (SELECT count(*)::integer FROM public.purchase_requests WHERE status = ANY($1::text[])) AS open_pr_count,
      (SELECT count(*)::integer FROM public.purchases p
        WHERE p.allocation_type = 'project' AND p.finalized_at IS NOT NULL AND p.voided_at IS NULL
        AND EXISTS (
          SELECT 1 FROM public.purchase_items i WHERE i.purchase_id = p.id AND i.qty > (
            SELECT coalesce(sum(hi.qty), 0) FROM public.handover_items hi
            JOIN public.handovers h ON h.id = hi.handover_id
            WHERE hi.project_purchase_item_id = i.id AND h.confirmed_at IS NOT NULL
          )
        )) AS ready_handover_count,
      (SELECT count(*)::integer FROM public.projects WHERE status = 'ACTIVE') AS active_project_count,
      (SELECT coalesce(jsonb_agg(to_jsonb(r) - 'created_at' ORDER BY r.created_at DESC, r.id DESC), '[]'::jsonb)
        FROM recent r) AS recent_purchases`, [openStatuses, recentLimit]))
  return row
}

async function scanById(ids, makeQuery) {
  const rows = []
  for (let start = 0; start < ids.length; start += 50) {
    const batch = ids.slice(start, start + 50)
    rows.push(...await scan(() => makeQuery(batch).order('id')))
  }
  return rows
}

async function readyCount(db) {
  const candidates = await scan(() => db.from('purchases').select('id').eq('allocation_type', 'project')
    .not('finalized_at', 'is', null).is('voided_at', null).order('id'))
  const lines = await scanById(candidates.map(row => row.id), ids => db.from('purchase_items')
    .select('id,purchase_id,qty::text').in('purchase_id', ids))
  const handovers = await scanById(lines.map(row => row.id), ids => db.from('handover_items')
    .select('project_purchase_item_id,qty::text,handover:handovers!inner()')
    .in('project_purchase_item_id', ids).not('handover.confirmed_at', 'is', null))
  const delivered = new Map()
  for (const { project_purchase_item_id: id, qty } of handovers) {
    delivered.set(id, addDecimal(delivered.get(id) ?? '0', qty))
  }
  const ready = new Set()
  for (const { id, purchase_id, qty } of lines) {
    const remaining = addDecimal(qty, `-${delivered.get(id) ?? '0'}`)
    if (remaining !== '0' && !remaining.startsWith('-')) ready.add(purchase_id)
  }
  return ready.size
}

function lineAmount(qty, price) {
  const [wholeQty, fractionQty = ''] = qty.split('.')
  const [wholePrice, fractionPrice = ''] = price.split('.')
  const scale = fractionQty.length + fractionPrice.length
  const product = String(BigInt(wholeQty + fractionQty) * BigInt(wholePrice + fractionPrice))
  if (!scale) return product
  const digits = product.padStart(scale + 1, '0')
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}

async function recentPurchases(db) {
  const rows = await dataOf(db.from('purchases')
    .select('id,purchase_ref,purchase_date,payment_status,shipping_cost::text,extra_cost::text,vendor:vendors(name),project:projects(code,name)')
    .is('voided_at', null).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(recentLimit))
  const totals = new Map(rows.map(row => [row.id, addDecimal(row.shipping_cost, row.extra_cost)]))
  const lines = await scanById(rows.map(row => row.id), ids => db.from('purchase_items')
    .select('purchase_id,qty::text,unit_price::text').in('purchase_id', ids))
  for (const { purchase_id, qty, unit_price } of lines) {
    totals.set(purchase_id, addDecimal(totals.get(purchase_id), lineAmount(qty, unit_price)))
  }
  return rows.map(row => ({
    id: row.id, purchase_no: row.purchase_ref, purchase_date: row.purchase_date,
    vendor_name: row.vendor.name, project_code: row.project?.code ?? null, project_name: row.project?.name ?? null,
    total_amount: totals.get(row.id), payment_status: row.payment_status,
  }))
}

async function fallbackSummary(db) {
  const [openRequests, readyHandoverCount, activeProjects, recent] = await Promise.all([
    scan(() => db.from('purchase_requests').select('id').in('status', openStatuses).order('id')),
    readyCount(db),
    scan(() => db.from('projects').select('id').eq('status', 'ACTIVE').order('id')),
    recentPurchases(db),
  ])
  return { open_pr_count: openRequests.length, ready_handover_count: readyHandoverCount,
    active_project_count: activeProjects.length, recent_purchases: recent }
}

const summary = withApi({ methods: ['GET'], roles: ['admin', 'operator'] }, async ({ db }) => {
  if (!process.env.DATABASE_URL) return fallbackSummary(db)
  return querySummary().catch(() => { throw unavailable() })
})

const materialRecapList = listMaterialRecap()
const changeLog = createOpsChangeLog()

export default function opsSummary(req, res, segments) {
  if (segments.length === 1 && segments[0] === 'summary') return summary(req, res)
  if (segments.length === 1 && segments[0] === 'change-log') return changeLog(req, res)
  if (segments[0] === 'material-recap') {
    if (segments.length === 1) return materialRecapList(req, res)
    if (segments.length === 2) return getMaterialRecap(segments[1])(req, res)
  }
  return routeNotFound(res)
}
