import { ApiError, apiResult, parseBody, withApi, writeAuditLog } from '../index.js'
import { withDatabaseTransaction } from '../postgres.js'
import { auditDraft, draftTransaction } from './boqs.js'

const roles = ['admin', 'operator']
const table = 'handovers'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Serah terima tidak ditemukan.')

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
  if (error.code === 'P0002') throw notFound()
  if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN', 'Operasi serah terima tidak diizinkan.')
  if (error.code === '55P03') throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
  if (error.code === '23505') {
    if (error.message === 'Idempotency key belongs to a different request') {
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah digunakan untuk permintaan berbeda.')
    }
    throw new ApiError(409, 'CONFLICT', 'Referensi serah terima sudah digunakan.')
  }
  if (error.code === '23514') throw new ApiError(409, 'INVALID_STATE', 'Status proyek, bukti, atau stok tidak mengizinkan perubahan.')
  if (error.code === '23503') throw new ApiError(422, 'VALIDATION_FAILED', 'Referensi barang atau proyek tidak ditemukan.')
  throw new ApiError(503, 'HANDOVERS_UNAVAILABLE', 'Data serah terima tidak dapat diakses.')
}

function pageBounds({ limit = '50', cursor = '0' }) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  return { size, offset }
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

async function insertDraft(client, actor, fields, items) {
  // The header trigger locks and checks the active project through commit.
  const { rows: [header] } = await client.query(`INSERT INTO public.handovers
    (handover_ref, project_id, recipient_name, notes) VALUES ($1,$2,$3,$4) RETURNING *`,
  [fields.handover_ref, fields.project_id, fields.recipient_name, fields.notes])
  const { rows: lines } = await client.query(`INSERT INTO public.handover_items
    (handover_id, material_id, qty, project_purchase_item_id, warehouse_unit_cost)
    SELECT $1, material_id, qty, project_purchase_item_id, warehouse_unit_cost
    FROM jsonb_to_recordset($2::jsonb) AS item(material_id uuid, qty numeric,
      project_purchase_item_id uuid, warehouse_unit_cost numeric) RETURNING *`, [header.id, JSON.stringify(items)])
  const row = { ...header, handover_items: lines }
  await auditDraft(client, actor, 'create', table, null, row)
  return row
}

function parseDraft(body) {
  const fields = {
    handover_ref: text(body.handover_ref, 'handover_ref', true),
    project_id: idValue(body.project_id, 'project_id'),
    recipient_name: text(body.recipient_name, 'recipient_name', true),
    notes: text(body.notes, 'notes'),
  }
  return { fields, items: parseItems(body.items) }
}

const collection = withApi({ methods: ['GET', 'POST'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
  if (req.method === 'GET') return list(db, req.query ?? {})
  if (Object.hasOwn(body, 'auto_confirm') && body.auto_confirm !== false) throw invalid('auto_confirm harus berupa boolean.')
  const { fields, items } = parseDraft(body)
  if (process.env.DATABASE_URL) return apiResult(await draftTransaction(client => insertDraft(client, actor, fields, items)), 201)

  const project = dataOf(await db.from('projects').select('status').eq('id', fields.project_id).maybeSingle())
  if (!project) throw new ApiError(404, 'NOT_FOUND', 'Proyek tidak ditemukan.')
  if (project.status !== 'ACTIVE') throw new ApiError(409, 'INVALID_STATE', 'Proyek harus aktif untuk membuat serah terima.')

  const header = dataOf(await db.from(table).insert(fields).select('*').single())
  const insert = await db.from('handover_items').insert(items.map(item => ({ ...item, handover_id: header.id }))).select('*')
  if (insert.error) dataOf(await db.from(table).delete().eq('id', header.id).is('confirmed_at', null))
  const row = { ...header, handover_items: dataOf(insert) }
  await writeAuditLog({ actor, action: 'create', tableName: table, recordId: row.id, afterData: row }, db)
  return apiResult(row, 201)
})

const createDirect = withApi({ methods: ['POST'], roles, atomicRpc: true }, async ({ actor, body, idempotencyKey, requestHash }) => {
  const { fields, items } = parseDraft(body)
  const proof = text(body.proof_path, 'proof_path') ?? 'HANDOVER_DIRECT'
  const row = await withDatabaseTransaction(async client => {
    const key = [actor.actorType, actor.actorId, idempotencyKey]
    // Serialize direct creates until the confirmation RPC records the shared idempotency key.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(key)])
    const { rows: [claim] } = await client.query(`SELECT request_hash, response_status, response_body
      FROM public.idempotency_keys WHERE (actor_type, actor_id, request_key) = ($1, $2, $3)`, key)
    let header
    if (claim) {
      if (claim.request_hash !== requestHash) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah digunakan untuk permintaan berbeda.')
      }
      if (claim.response_status === null) throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
      header = claim.response_body
    } else {
      const draft = await insertDraft(client, actor, fields, items)
      const { rows } = await client.query(`SELECT public.rpc_confirm_handover($1,$2,$3,$4,$5::jsonb) AS header`, [
        actor.actorType, actor.actorId, actor.actorLabel, idempotencyKey,
        JSON.stringify({ handover_id: draft.id, proof_path: proof, request_hash: requestHash }),
      ])
      header = rows[0].header
    }
    const { rows: lines } = await client.query('SELECT * FROM public.handover_items WHERE handover_id = $1 ORDER BY id', [header.id])
    return { ...header, handover_items: lines }
  }).catch(error => {
    if (error instanceof ApiError) throw error
    return dataOf({ error })
  })
  return apiResult(row, 201)
})

function wantsDirect(req) {
  if (req.method !== 'POST') return false
  try {
    return parseBody(req).auto_confirm === true
  } catch {
    // Let withApi authenticate and report malformed bodies as before.
    return false
  }
}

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
  if (!segments.length) return (wantsDirect(req) ? createDirect : collection)(req, res)
  if (segments.length === 1 && segments[0] === 'pending-items') return pendingItems(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'confirm') return confirm(segments[0])(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}
