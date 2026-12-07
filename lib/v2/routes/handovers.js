import { ApiError, apiResult, withApi } from '../index.js'
import { withDatabaseTransaction } from '../postgres.js'
import { pageBounds } from '../pagination.js'
import { rpcError } from '../rpcErrors.js'
import { idValue, invalid, textValue } from '../validate.js'

const roles = ['admin', 'operator']
const table = 'handovers'
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Serah terima tidak ditemukan.')

function text(value, field, required = false) {
  return textValue(value, field, required) || null
}

function decimal(value, field, positive = false) {
  const raw = typeof value === 'number' ? String(value) : value
  if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(Number(raw)) ||
      (positive && !/[1-9]/.test(raw))) throw invalid(`${field} harus berupa desimal ${positive ? 'positif' : 'non-negatif'}.`)
  return raw
}

function parseItems(value) {
  if (!Array.isArray(value) || !value.length || value.length > 200) throw invalid('items harus berisi 1–200 barang.')
  return value.map((item, i) => {
    if (!item || Object.getPrototypeOf(item) !== Object.prototype) throw invalid(`items.${i} harus berupa objek.`)
    const direct = item.project_purchase_item_id != null
    if (direct === (item.warehouse_unit_cost != null)) {
      throw invalid(`items.${i} harus memiliki tepat satu sumber barang: pembelian proyek atau gudang.`)
    }
    return {
      material_id: idValue(item.material_id, `items.${i}.material_id`),
      qty: decimal(item.qty, `items.${i}.qty`, true),
      project_purchase_item_id: direct ? idValue(item.project_purchase_item_id, `items.${i}.project_purchase_item_id`) : null,
      warehouse_unit_cost: direct ? null : decimal(item.warehouse_unit_cost, `items.${i}.warehouse_unit_cost`),
    }
  })
}

function dataOf({ data, error }) {
  if (!error) return data
  throw rpcError(error, {
    notFound, forbidden: 'Operasi serah terima tidak diizinkan.', pendingCode: 'IDEMPOTENCY_IN_PROGRESS',
    conflict: 'Referensi serah terima sudah digunakan.', state: 'Status proyek, bukti, atau stok tidak mengizinkan perubahan.',
    validation: 'Referensi barang atau proyek tidak ditemukan.', invalid: 'Payload serah terima tidak valid.',
    unavailable: () => new ApiError(503, 'HANDOVERS_UNAVAILABLE', 'Data serah terima tidak dapat diakses.'),
  })
}

async function handoverSummaries(ids) {
  const { rows } = await withDatabaseTransaction(client => client.query(`
    WITH ranked_items AS (
      SELECT i.handover_id, i.qty, m.name, m.unit,
        row_number() OVER (PARTITION BY i.handover_id ORDER BY i.id) AS position
      FROM public.handover_items i
      JOIN public.materials m ON m.id = i.material_id
      WHERE i.handover_id = ANY($1::uuid[])
    )
    SELECT handover_id, count(*)::integer AS item_count,
      jsonb_agg(jsonb_build_object('material_name', name, 'qty', qty::text, 'unit', unit)
        ORDER BY position) FILTER (WHERE position <= 2) AS items_preview,
      string_agg(name || ' (' || qty::text || ' ' || unit || ')', ', ' ORDER BY position) AS items_text
    FROM ranked_items GROUP BY handover_id`, [ids]))
    .catch(error => dataOf({ error }))
  return new Map(rows.map(({ handover_id, ...summary }) => [handover_id, summary]))
}

async function list(db, filters) {
  const { project_id, handover_ref } = filters
  const { size, offset } = pageBounds(filters)
  let query = db.from(table).select('*')
  if (project_id !== undefined) query = query.eq('project_id', idValue(project_id, 'project_id'))
  if (handover_ref !== undefined) query = query.eq('handover_ref', text(handover_ref, 'handover_ref', true))
  const rows = dataOf(await query.order('created_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + size))
  const page = rows.slice(0, size)
  const next_cursor = rows.length > size ? String(offset + size) : null
  if (!page.length) return { items: [], next_cursor }
  const summaries = await handoverSummaries(page.map(({ id }) => id))
  return { items: page.map(row => ({ ...row, ...(summaries.get(row.id) ?? {
    item_count: 0, items_preview: [], items_text: '',
  }) })), next_cursor }
}

const pendingItems = withApi({ methods: ['GET'], roles }, async ({ req }) => {
  const { size, offset } = pageBounds(req.query ?? {})
  const { rows } = await withDatabaseTransaction(client => client.query(`
    SELECT i.id AS project_purchase_item_id, p.id AS purchase_id, p.purchase_ref,
      p.project_id, pr.code AS project_code, pr.name AS project_name,
      m.id AS material_id, m.name AS material_name, m.unit,
      i.qty AS qty_purchased, b.qty AS qty_handed_over, i.qty - b.qty AS qty_remaining
    FROM public.purchase_items i
    JOIN public.purchases p ON p.id = i.purchase_id
    JOIN public.projects pr ON pr.id = p.project_id
    JOIN public.materials m ON m.id = i.material_id
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(hi.qty), 0) AS qty
      FROM public.handover_items hi JOIN public.handovers h ON h.id = hi.handover_id
      WHERE hi.project_purchase_item_id = i.id AND h.confirmed_at IS NOT NULL
    ) b
    WHERE p.allocation_type = 'project' AND p.finalized_at IS NOT NULL AND p.voided_at IS NULL AND i.qty > b.qty
    ORDER BY p.created_at DESC, i.id DESC LIMIT $1 OFFSET $2`, [size + 1, offset]))
    .catch(error => dataOf({ error }))
  return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
})

function parseDraft(body) {
  const fields = {
    handover_ref: text(body.handover_ref, 'handover_ref', true),
    project_id: idValue(body.project_id, 'project_id'),
    recipient_name: text(body.recipient_name, 'recipient_name', true),
    notes: text(body.notes, 'notes'),
  }
  return { fields, items: parseItems(body.items) }
}

const collection = withApi({ methods: ['GET', 'POST'], roles, atomicRpc: true }, async ({ req, db, actor, body, idempotencyKey, requestHash }) => {
  if (req.method === 'GET') return list(db, req.query ?? {})
  if (Object.hasOwn(body, 'auto_confirm') && typeof body.auto_confirm !== 'boolean') {
    throw invalid('auto_confirm harus berupa boolean.')
  }
  const { fields, items } = parseDraft(body)
  const autoConfirm = body.auto_confirm === true
  const result = dataOf(await db.rpc('rpc_create_handover', {
    p_actor_type: actor.actorType,
    p_actor_id: actor.actorId,
    p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey,
    p_payload: {
      ...fields, items, auto_confirm: autoConfirm, request_hash: requestHash,
      ...(autoConfirm && { proof_path: text(body.proof_path, 'proof_path') }),
    },
  }))
  // Old draft claims stored an HTTP body; old auto-confirm claims stored only the header.
  const cached = result?.body ?? result
  if (cached?.ok === false) {
    const err = cached.error
    const replayStatus = result._replay_status ?? cached._replay_status ?? result.status ??
      (['CONFLICT', 'INVALID_STATE'].includes(err.code) ? 409 : 400)
    throw new ApiError(replayStatus, err.code, err.message, err.details)
  }
  const row = cached?.ok === true ? cached.data : cached
  if (!row?.id) throw new ApiError(503, 'HANDOVERS_UNAVAILABLE', 'Data serah terima tidak dapat diakses.')
  if (Array.isArray(row.handover_items)) return apiResult(row, 201)

  const lines = dataOf(await db.from('handover_items').select('*').eq('handover_id', row.id).order('id'))
  return apiResult({ ...row, handover_items: lines }, 201)
})

function detail(id) {
  return withApi({ methods: ['GET'], roles }, async ({ db }) => {
    const row = dataOf(await db.from(table).select('*, handover_items(*)').eq('id', idValue(id, 'handover_id')).maybeSingle())
    if (!row) throw notFound()
    return row
  })
}

function confirm(id) {
  return withApi({ methods: ['POST'], roles, atomicRpc: true }, async ({ db, actor, idempotencyKey, requestHash, body }) => {
    return dataOf(await db.rpc('rpc_confirm_handover', {
      p_actor_type: actor.actorType,
      p_actor_id: actor.actorId,
      p_actor_label: actor.actorLabel,
      p_request_key: idempotencyKey,
      p_payload: { handover_id: idValue(id, 'handover_id'), proof_path: text(body.proof_path, 'proof_path', true), request_hash: requestHash },
    }))
  })
}

export default function handovers(req, res, segments) {
  if (!segments.length) return collection(req, res)
  if (segments.length === 1 && segments[0] === 'pending-items') return pendingItems(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'confirm') return confirm(segments[0])(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}
