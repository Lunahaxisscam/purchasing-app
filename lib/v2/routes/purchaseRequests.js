import { ApiError, apiResult, withApi } from '../index.js'
import { withDatabaseTransaction } from '../postgres.js'
import { addDecimal, scan } from './upah.js'

const roles = ['admin', 'operator']
const table = 'purchase_requests'
const detailFields = '*, purchase_request_items(id,purchase_request_id,material_id,qty::text,notes,materials(name,unit))'
const statuses = ['OPEN', 'PARTIAL', 'FULFILLED', 'CANCELLED']
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const conflict = message => new ApiError(409, 'INVALID_STATE', message)
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Permintaan beli tidak ditemukan.')

function idValue(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`${field} harus berupa UUID.`)
  return value.toLowerCase()
}

function text(value, field, required = false) {
  if (value == null && !required) return null
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) {
    throw invalid(`${field} harus berupa teks${required ? ' dan wajib diisi' : ''}.`)
  }
  return value.trim() || null
}

function parseItems(value) {
  if (!Array.isArray(value) || !value.length || value.length > 200) throw invalid('items harus berisi 1–200 barang.')
  return value.map((item, i) => {
    if (!item || Object.getPrototypeOf(item) !== Object.prototype) throw invalid(`items.${i} harus berupa objek.`)
    const qty = typeof item.qty === 'number' ? String(item.qty) : item.qty
    if (typeof qty !== 'string' || !/^\d+(?:\.\d+)?$/.test(qty) || !/[1-9]/.test(qty) || !Number.isFinite(Number(qty))) {
      throw invalid(`items.${i}.qty harus berupa desimal positif.`)
    }
    return { material_id: idValue(item.material_id, `items.${i}.material_id`), qty, notes: text(item.notes, `items.${i}.notes`) }
  })
}

function dataOf({ data, error }) {
  if (!error) return data
  if (error.code === 'P0002') throw notFound()
  if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN', 'Operasi permintaan beli tidak diizinkan.')
  if (error.code === '55P03') throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
  if (error.code === '23505') {
    if (error.message === 'Idempotency key belongs to a different request') {
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah digunakan untuk permintaan berbeda.')
    }
    throw new ApiError(409, 'CONFLICT', 'Referensi permintaan beli sudah digunakan.')
  }
  if (error.code === '23514') throw conflict('Status proyek atau permintaan beli tidak mengizinkan perubahan.')
  if (error.code === '23503' || error.code?.startsWith('22')) {
    throw new ApiError(422, 'VALIDATION_FAILED', 'Nilai atau referensi permintaan beli tidak valid.')
  }
  throw new ApiError(503, 'PURCHASE_REQUESTS_UNAVAILABLE', 'Data permintaan beli tidak dapat diakses.')
}

async function writeRequest({ db, actor, idempotencyKey, requestHash }, payload) {
  return dataOf(await db.rpc('rpc_upsert_purchase_request', {
    p_actor_type: actor.actorType,
    p_actor_id: actor.actorId,
    p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey,
    p_payload: { ...payload, request_hash: requestHash },
  }))
}

async function getDetail(db, id) {
  const row = dataOf(await db.from(table).select(detailFields).eq('id', id).maybeSingle())
  if (!row) throw notFound()
  if (!row.purchase_request_items.length) return row

  // Match the SQL PR progress calculation: only finalized, non-voided purchases count.
  const purchased = await scan(() => db.from('purchase_items')
    .select('purchase_request_item_id,qty::text,purchase:purchases!inner()')
    .eq('purchase.purchase_request_id', id).not('purchase.finalized_at', 'is', null)
    .is('purchase.voided_at', null).order('id'))
  const totals = new Map()
  for (const { purchase_request_item_id, qty } of purchased) {
    totals.set(purchase_request_item_id, addDecimal(totals.get(purchase_request_item_id) ?? '0', qty))
  }
  return {
    ...row,
    purchase_request_items: row.purchase_request_items.map(({ materials, ...item }) => ({
      ...item,
      qty_requested: item.qty,
      qty_purchased: totals.get(item.id) ?? '0',
      unit: materials?.unit ?? null,
      material_name: materials?.name ?? null,
    })),
  }
}

function pageBounds({ limit = '50', cursor = '0' }) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  return { size, offset }
}

async function listSummaries(ids) {
  const { rows } = await withDatabaseTransaction(client => client.query(`
    WITH ranked_items AS (
      SELECT i.purchase_request_id, i.qty, m.name, m.unit, m.reference_price,
        row_number() OVER (PARTITION BY i.purchase_request_id ORDER BY i.id) AS position
      FROM public.purchase_request_items i
      JOIN public.materials m ON m.id = i.material_id
      WHERE i.purchase_request_id = ANY($1::uuid[])
    ), item_summary AS (
      SELECT purchase_request_id, count(*)::integer AS item_count,
        sum(qty * coalesce(reference_price, 0)) AS estimated_total,
        jsonb_agg(jsonb_build_object('material_name', name, 'qty_requested', qty::text, 'unit', unit)
          ORDER BY position) FILTER (WHERE position <= 2) AS items_preview
      FROM ranked_items GROUP BY purchase_request_id
    ), supplier_summary AS (
      SELECT p.purchase_request_id, array_agg(DISTINCT v.name ORDER BY v.name) AS supplier_names
      FROM public.purchases p JOIN public.vendors v ON v.id = p.vendor_id
      WHERE p.purchase_request_id = ANY($1::uuid[]) AND p.voided_at IS NULL
      GROUP BY p.purchase_request_id
    )
    SELECT pr.id, coalesce(i.item_count, 0) AS item_count,
      coalesce(i.estimated_total, 0)::text AS estimated_total,
      coalesce(i.items_preview, '[]'::jsonb) AS items_preview,
      coalesce(s.supplier_names, ARRAY[]::text[]) AS supplier_names
    FROM unnest($1::uuid[]) AS pr(id)
    LEFT JOIN item_summary i ON i.purchase_request_id = pr.id
    LEFT JOIN supplier_summary s ON s.purchase_request_id = pr.id`, [ids]))
    .catch(error => dataOf({ error }))

  return new Map(rows.map(({ id, ...summary }) => {
    const preview = summary.items_preview.map(({ material_name, qty_requested, unit }) => `${material_name} (${qty_requested} ${unit})`)
    const more = summary.item_count - preview.length
    if (more > 0) preview.push(`+${more} item lainnya`)
    return [id, { ...summary, items_text: preview.join(', ') }]
  }))
}

async function listPurchaseRequests(db, filters) {
  const { project_id, status, request_ref } = filters
  const { size, offset } = pageBounds(filters)
  let query = db.from(table).select('*')
  if (project_id !== undefined) query = query.eq('project_id', idValue(project_id, 'project_id'))
  if (status !== undefined) {
    if (!statuses.includes(status)) throw invalid('status permintaan beli tidak valid.')
    query = query.eq('status', status)
  }
  if (request_ref !== undefined) query = query.eq('request_ref', text(request_ref, 'request_ref', true))
  const rows = dataOf(await query.order('created_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + size))
  const page = rows.slice(0, size)
  const summaries = page.length ? await listSummaries(page.map(({ id }) => id)) : null
  const items = page.map(row => ({ ...row, ...summaries.get(row.id) }))
  return { items, next_cursor: rows.length > size ? String(offset + size) : null }
}

const pendingItems = withApi({ methods: ['GET'], roles }, async ({ req }) => {
  const { size, offset } = pageBounds(req.query ?? {})
  const { rows } = await withDatabaseTransaction(client => client.query(`
    SELECT i.id AS purchase_request_item_id, r.id AS purchase_request_id, r.request_ref,
      r.project_id, p.code AS project_code, p.name AS project_name,
      m.id AS material_id, m.name AS material_name, m.unit, m.reference_price,
      i.qty AS qty_requested, b.qty AS qty_purchased, i.qty - b.qty AS qty_remaining
    FROM public.purchase_request_items i
    JOIN public.purchase_requests r ON r.id = i.purchase_request_id
    JOIN public.materials m ON m.id = i.material_id
    LEFT JOIN public.projects p ON p.id = r.project_id
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(pi.qty), 0) AS qty
      FROM public.purchase_items pi JOIN public.purchases x ON x.id = pi.purchase_id
      WHERE pi.purchase_request_item_id = i.id AND x.finalized_at IS NOT NULL AND x.voided_at IS NULL
    ) b
    WHERE r.status IN ('OPEN', 'PARTIAL') AND i.qty > b.qty
    ORDER BY r.created_at DESC, i.id DESC LIMIT $1 OFFSET $2`, [size + 1, offset]))
    .catch(error => dataOf({ error }))
  return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
})

const collection = withApi({ methods: ['GET', 'POST'], roles, atomicRpc: true }, async (ctx) => {
  const { req, db, body } = ctx
  if (req.method === 'GET') return listPurchaseRequests(db, req.query ?? {})
  return apiResult(await writeRequest(ctx, {
    action: 'create',
    request_ref: text(body.request_ref, 'request_ref', true),
    project_id: body.project_id == null ? null : idValue(body.project_id, 'project_id'),
    notes: text(body.notes, 'notes'),
    items: parseItems(body.items),
  }), 201)
})

function detail(id, cancelAction = false) {
  return withApi({ methods: cancelAction ? ['POST'] : ['GET', 'PATCH'], roles, atomicRpc: true }, async (ctx) => {
    const { req, db, body } = ctx
    const requestId = idValue(id, 'purchase_request_id')
    if (req.method === 'GET') return getDetail(db, requestId)
    const cancel = cancelAction || body.status === 'CANCELLED'
    if (Object.hasOwn(body, 'status') && body.status !== 'CANCELLED') throw invalid('Status selain CANCELLED dihitung dari pembelian.')
    if (cancel && Object.hasOwn(body, 'items')) throw invalid('Pembatalan tidak dapat mengubah barang.')
    const reason = text(body.reason, 'reason', cancelAction)
    const patch = {}
    if (Object.hasOwn(body, 'notes')) patch.notes = text(body.notes, 'notes')
    if (Object.hasOwn(body, 'items')) patch.items = parseItems(body.items)
    if (!cancel && !Object.keys(patch).length) throw invalid('Kirim notes, items, atau status CANCELLED.')
    return writeRequest(ctx, {
      action: cancel ? 'cancel' : 'edit', purchase_request_id: requestId, ...patch,
      ...(cancel && reason ? { reason } : {}),
    })
  })
}

export default function purchaseRequests(req, res, segments) {
  if (!segments.length) return collection(req, res)
  if (segments.length === 1 && segments[0] === 'pending-items') return pendingItems(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'cancel') return detail(segments[0], true)(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const error = new ApiError(404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  return res.status(error.status).json({ ok: false, data: null, error: { code: error.code, message: error.message } })
}
