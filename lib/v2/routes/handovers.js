import { ApiError, apiResult, withApi, writeAuditLog } from '../index.js'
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

async function list(db, filters) {
  const { project_id, handover_ref, limit = '50', cursor = '0' } = filters
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  let query = db.from(table).select('*')
  if (project_id !== undefined) query = query.eq('project_id', idValue(project_id, 'project_id'))
  if (handover_ref !== undefined) query = query.eq('handover_ref', text(handover_ref, 'handover_ref', true))
  const rows = dataOf(await query.order('created_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + size))
  return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
}

async function createHandoverTransaction(actor, fields, items) {
  return draftTransaction(async client => {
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
  })
}

const collection = withApi({ methods: ['GET', 'POST'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
  if (req.method === 'GET') return list(db, req.query ?? {})
  const fields = {
    handover_ref: text(body.handover_ref, 'handover_ref', true),
    project_id: idValue(body.project_id, 'project_id'),
    recipient_name: text(body.recipient_name, 'recipient_name', true),
    notes: text(body.notes, 'notes'),
  }
  const items = parseItems(body.items)
  if (process.env.DATABASE_URL) return apiResult(await createHandoverTransaction(actor, fields, items), 201)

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
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'confirm') return confirm(segments[0])(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}
