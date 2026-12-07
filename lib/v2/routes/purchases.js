import { ApiError, apiResult, withApi } from '../index.js'
import { withDatabaseTransaction } from '../postgres.js'
import { addDecimal, scan } from './upah.js'

const roles = ['admin', 'operator']
const allocations = ['project', 'warehouse_stock']
const paymentStatuses = ['UNPAID', 'PARTIAL', 'PAID']
const listFields = 'id,purchase_ref,purchase_request_id,vendor_id,allocation_type,project_id,purchase_date,shipping_cost::text,extra_cost::text,payment_status,receipt_path,finalized_at,voided_at,void_reason,notes,created_at,is_legacy_history'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const unavailable = () => new ApiError(503, 'PURCHASES_UNAVAILABLE', 'Data pembelian tidak dapat diakses.')
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Pembelian tidak ditemukan.')

function idValue(value, field, optional = false) {
  if (optional && value == null) return null
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`${field} harus berupa UUID.`)
  return value.toLowerCase()
}

function enumValue(value, choices, field) {
  if (!choices.includes(value)) throw invalid(`${field} harus salah satu dari: ${choices.join(', ')}.`)
  return value
}

function textValue(value, field, required = false) {
  if (!required && value == null) return null
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) {
    throw invalid(`${field} harus berupa teks${required ? ' yang tidak kosong' : ''}.`)
  }
  return value.trim()
}

function decimalValue(value, field, positive = false) {
  const valid = typeof value === 'number'
    ? Number.isFinite(value) && (positive ? value > 0 : value >= 0)
    : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && (!positive || /[1-9]/.test(value))
  if (!valid) throw invalid(`${field} harus berupa angka ${positive ? 'positif' : 'nonnegatif'}.`)
  return value
}

function dateValue(value) {
  if (value == null) return null
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN
  if (!Number.isFinite(parsed) || value.startsWith('0000') || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw invalid('purchase_date harus berupa tanggal valid YYYY-MM-DD.')
  }
  return value
}

function purchasePayload(body) {
  const allocation = enumValue(body.allocation_type, allocations, 'allocation_type')
  const projectId = idValue(body.project_id, 'project_id', allocation !== 'project')
  if (allocation === 'warehouse_stock' && projectId !== null) {
    throw invalid('Pembelian stok gudang tidak boleh memiliki project_id.')
  }
  const requestId = idValue(body.purchase_request_id, 'purchase_request_id', true)
  if (!Array.isArray(body.items) || !body.items.length) throw invalid('items harus berupa daftar yang tidak kosong.')
  const items = body.items.map((item, i) => {
    const field = `items[${i}]`
    if (!item || Object.getPrototypeOf(item) !== Object.prototype) throw invalid(`${field} harus berupa objek.`)
    const requestItemId = idValue(item.purchase_request_item_id, `${field}.purchase_request_item_id`, !requestId)
    if (!requestId && requestItemId) throw invalid(`${field}.purchase_request_item_id hanya untuk pembelian dari PR.`)
    return {
      purchase_request_item_id: requestItemId,
      material_id: idValue(item.material_id, `${field}.material_id`),
      qty: decimalValue(item.qty, `${field}.qty`, true),
      unit_price: decimalValue(item.unit_price, `${field}.unit_price`),
    }
  })
  return {
    purchase_ref: textValue(body.purchase_ref, 'purchase_ref', true),
    vendor_id: idValue(body.vendor_id, 'vendor_id'),
    purchase_request_id: requestId,
    allocation_type: allocation,
    project_id: projectId,
    purchase_date: dateValue(body.purchase_date),
    shipping_cost: decimalValue(body.shipping_cost ?? 0, 'shipping_cost'),
    extra_cost: decimalValue(body.extra_cost ?? 0, 'extra_cost'),
    payment_status: enumValue(body.payment_status ?? 'UNPAID', paymentStatuses, 'payment_status'),
    receipt_path: textValue(body.receipt_path, 'receipt_path'),
    notes: textValue(body.notes, 'notes'),
    items,
  }
}

function multiplyDecimal(a, b) {
  const [wholeA, fractionA = ''] = a.split('.')
  const [wholeB, fractionB = ''] = b.split('.')
  const scale = fractionA.length + fractionB.length
  const product = String(BigInt(wholeA + fractionA) * BigInt(wholeB + fractionB))
  if (!scale) return product
  const digits = product.padStart(scale + 1, '0')
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}

async function purchaseSummariesSql(ids) {
  const { rows } = await withDatabaseTransaction(client => client.query(`
    WITH ranked_items AS (
      SELECT i.id, i.purchase_id, i.qty, i.unit_price, m.name, m.unit,
        p.allocation_type = 'project' AND p.voided_at IS NULL AS track_handover,
        row_number() OVER (PARTITION BY i.purchase_id ORDER BY i.id) AS position
      FROM public.purchase_items i
      JOIN public.purchases p ON p.id = i.purchase_id
      JOIN public.materials m ON m.id = i.material_id
      WHERE i.purchase_id = ANY($1::uuid[])
    ), summaries AS (
      SELECT i.purchase_id, count(*)::integer AS item_count,
        trim_scale(sum(i.qty * i.unit_price))::text AS items_total,
        jsonb_agg(jsonb_build_object('material_name', i.name, 'qty', i.qty::text, 'unit', i.unit)
          ORDER BY i.position) FILTER (WHERE i.position <= 2) AS items_preview,
        string_agg(i.name || ' (' || i.qty::text || ' ' || i.unit || ')', ', ' ORDER BY i.position) AS items_text,
        bool_or(i.track_handover) AS track_handover,
        count(*) FILTER (WHERE i.track_handover AND delivered.qty < i.qty)::integer AS handover_remaining_items,
        bool_or(delivered.qty > 0) AS has_delivery
      FROM ranked_items i
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(hi.qty), 0) AS qty
        FROM public.handover_items hi JOIN public.handovers h ON h.id = hi.handover_id
        WHERE i.track_handover AND hi.project_purchase_item_id = i.id AND h.confirmed_at IS NOT NULL
      ) delivered
      GROUP BY i.purchase_id
    )
    SELECT purchase_id, items_total, item_count, items_preview, items_text, handover_remaining_items,
      CASE WHEN NOT track_handover THEN NULL WHEN handover_remaining_items = 0 THEN 'DONE'
        WHEN has_delivery THEN 'PARTIAL' ELSE 'NONE' END AS handover_status
    FROM summaries`, [ids])).catch(() => { throw unavailable() })
  return new Map(rows.map(({ purchase_id, ...summary }) => [purchase_id, summary]))
}

async function purchaseSummariesFallback(db, purchases) {
  const trackedIds = new Set(purchases.filter(row => row.allocation_type === 'project' && row.voided_at == null)
    .map(row => row.id))
  const summaries = new Map()
  // Keep PostgREST pages and URL filters bounded on the offline path.
  for (let offset = 0; offset < purchases.length; offset += 50) {
    const ids = purchases.slice(offset, offset + 50).map(row => row.id)
    const lines = await scan(() => db.from('purchase_items').select('id,purchase_id,qty::text,unit_price::text,materials(name,unit)')
      .in('purchase_id', ids).order('id'))
    const trackedLines = lines.filter(line => trackedIds.has(line.purchase_id)).map(line => line.id)
    const delivered = new Map()
    for (let start = 0; start < trackedLines.length; start += 50) {
      const handovers = await scan(() => db.from('handover_items')
        .select('project_purchase_item_id,qty::text,handover:handovers!inner()')
        .in('project_purchase_item_id', trackedLines.slice(start, start + 50))
        .not('handover.confirmed_at', 'is', null).order('id'))
      for (const { project_purchase_item_id: id, qty } of handovers) {
        delivered.set(id, addDecimal(delivered.get(id) ?? '0', qty))
      }
    }
    for (const { id, purchase_id, qty, unit_price, materials } of lines) {
      const summary = summaries.get(purchase_id) ?? { ...emptySummary, items_preview: [] }
      const { name: material_name, unit } = materials
      summary.items_total = addDecimal(summary.items_total, multiplyDecimal(qty, unit_price))
      if (summary.item_count < 2) summary.items_preview.push({ material_name, qty, unit })
      summary.items_text += `${summary.item_count ? ', ' : ''}${material_name} (${qty} ${unit})`
      summary.item_count++
      if (trackedIds.has(purchase_id)) {
        const deliveredQty = delivered.get(id) ?? '0'
        if (addDecimal(deliveredQty, `-${qty}`).startsWith('-')) summary.handover_remaining_items++
        if (deliveredQty !== '0') summary.has_delivery = true
        summary.handover_status = !summary.handover_remaining_items ? 'DONE' : summary.has_delivery ? 'PARTIAL' : 'NONE'
      }
      summaries.set(purchase_id, summary)
    }
  }
  return summaries
}

const emptySummary = { items_total: '0', item_count: 0, items_preview: [], items_text: '',
  handover_status: null, handover_remaining_items: 0 }

async function purchaseSummaries(db, purchases) {
  if (!purchases.length) return []
  const summaries = process.env.DATABASE_URL
    ? await purchaseSummariesSql(purchases.map(row => row.id))
    : await purchaseSummariesFallback(db, purchases)
  return purchases.map(row => {
    const { items_total, item_count, items_preview, items_text, handover_status, handover_remaining_items } =
      summaries.get(row.id) ?? emptySummary
    return { ...row, items_total, total_amount: addDecimal(items_total, addDecimal(row.shipping_cost, row.extra_cost)),
      item_count, items_preview, items_text, handover_status, handover_remaining_items }
  })
}

async function listPurchases(db, filters) {
  const { allocation_type, status, payment_status, purchase_ref, limit = '50', cursor = '0' } = filters
  const pageSize = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || pageSize < 1 || pageSize > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + pageSize)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  let query = db.from('purchases').select(listFields)
  for (const field of ['project_id', 'vendor_id', 'purchase_request_id']) {
    if (filters[field] !== undefined) query = query.eq(field, idValue(filters[field], field))
  }
  if (allocation_type !== undefined) query = query.eq('allocation_type', enumValue(allocation_type, allocations, 'allocation_type'))
  if (purchase_ref !== undefined) query = query.eq('purchase_ref', textValue(purchase_ref, 'purchase_ref', true))
  if (payment_status !== undefined) query = query.eq('payment_status', enumValue(payment_status, paymentStatuses, 'payment_status'))
  // The schema stores lifecycle in timestamps and settlement in payment_status.
  if (status === 'DRAFT') query = query.is('finalized_at', null)
  else if (status === 'FINALIZED') query = query.not('finalized_at', 'is', null).is('voided_at', null)
  else if (status === 'VOIDED') query = query.not('voided_at', 'is', null)
  else if (status !== undefined) query = query.eq('payment_status', enumValue(status, paymentStatuses, 'status'))
  const { data, error } = await query.order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + pageSize)
  if (error) throw unavailable()
  return {
    items: await purchaseSummaries(db, data.slice(0, pageSize)),
    next_cursor: data.length > pageSize ? String(offset + pageSize) : null,
  }
}

async function writePurchase({ db, actor, idempotencyKey, requestHash }, rpc, payload) {
  const { data, error } = await db.rpc(rpc, {
    p_actor_type: actor.actorType,
    p_actor_id: actor.actorId,
    p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey,
    // The five-argument SQL RPC fingerprints p_payload and accepts extra metadata here.
    p_payload: { ...payload, request_hash: requestHash },
  })
  if (!error) return data
  if (error.code === 'P0002') throw notFound()
  if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN', 'Operasi pembelian tidak diizinkan.')
  if (error.code === '55P03') throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
  if (error.code === '23505') {
    if (error.message === 'Idempotency key belongs to a different request') {
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah dipakai untuk permintaan yang berbeda.')
    }
    throw new ApiError(409, 'CONFLICT', 'Nomor atau data pembelian sudah digunakan.')
  }
  if (error.code === '23514') throw new ApiError(409, 'INVALID_STATE', error.message)
  if (error.code === '23503') throw new ApiError(422, 'VALIDATION_FAILED', 'Referensi data pembelian tidak ditemukan.')
  if (error.code?.startsWith('22')) throw invalid('Payload pembelian tidak valid.')
  throw unavailable()
}

const collection = withApi({ methods: ['GET', 'POST'], roles, atomicRpc: true }, async (ctx) => {
  if (ctx.req.method === 'GET') return listPurchases(ctx.db, ctx.req.query ?? {})
  return apiResult(await writePurchase(ctx, 'rpc_create_purchase', purchasePayload(ctx.body)), 201)
})

function detail(id) {
  return withApi({ methods: ['GET'], roles }, async ({ db }) => {
    const { data, error } = await db.from('purchases').select('*, purchase_items(*)')
      .eq('id', idValue(id, 'purchase_id')).maybeSingle()
    if (error) throw unavailable()
    if (!data) throw notFound()
    return data
  })
}

function updatePayment(id) {
  return withApi({ methods: ['PATCH'], roles, atomicRpc: true }, async (ctx) => {
    const { body } = ctx
    const payload = {
      purchase_id: idValue(id, 'purchase_id'),
      payment_status: enumValue(body.payment_status, paymentStatuses, 'payment_status'),
    }
    for (const field of ['receipt_path', 'notes']) {
      if (Object.hasOwn(body, field)) payload[field] = textValue(body[field], field)
    }
    return writePurchase(ctx, 'rpc_update_purchase_payment_status', payload)
  })
}

function voidPurchase(id) {
  return withApi({ methods: ['POST'], roles, atomicRpc: true }, async (ctx) => {
    const reason = textValue(ctx.body.reason, 'reason', true)
    return writePurchase(ctx, 'rpc_void_purchase', { purchase_id: idValue(id, 'purchase_id'), reason })
  })
}

export default function purchases(req, res, segments) {
  if (!segments.length) return collection(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'payment') return updatePayment(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'void') return voidPurchase(segments[0])(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}
