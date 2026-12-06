import { createHash } from 'node:crypto'
import { boqPdf } from '../../pdf/boqPdf.js'
import { ApiError, apiResult, getIdempotencyKey, withApi } from '../index.js'
import { createDatabasePool } from '../postgres.js'

export const adminRoles = ['admin']
const statuses = ['DRAFT', 'SENT', 'APPROVED', 'CANCELLED']
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
let pool

export const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
export const missing = message => new ApiError(404, 'NOT_FOUND', message)
export const unavailable = () => new ApiError(503, 'UNAVAILABLE', 'Data penjualan dan BOQ tidak dapat diakses.')

export function idValue(value, field, optional = false) {
  if (optional && value == null) return null
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`${field} harus berupa UUID.`)
  return value.toLowerCase()
}

export function enumValue(value, choices, field) {
  if (!choices.includes(value)) throw invalid(`${field} harus salah satu dari: ${choices.join(', ')}.`)
  return value
}

export function textValue(value, field, required = false) {
  if (value == null && !required) return null
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) {
    throw invalid(`${field} harus berupa teks${required ? ' yang tidak kosong' : ''}.`)
  }
  return value.trim()
}

export function decimalValue(value, field, positive = false) {
  const text = typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
    ? String(value) : value
  if (typeof text !== 'string' || !/^\d+(?:\.\d+)?$/.test(text) || (positive && !/[1-9]/.test(text))) {
    throw invalid(`${field} harus berupa desimal ${positive ? 'positif' : 'nonnegatif'}.`)
  }
  return text
}

export function objectValue(value, field) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype) throw invalid(`${field} harus berupa objek.`)
  return value
}

function metadataValue(value, field, isItem = false) {
  if (value === undefined) return {}
  const data = objectValue(value, field)
  const textFields = isItem ? ['area', 'specs'] : ['revisionNumber', 'projectReffNo', 'projectName', 'clientName', 'projectLocation', 'estimateDate']
  for (const key of textFields) if (key in data && typeof data[key] !== 'string') throw invalid(`${field}.${key} harus berupa teks.`)
  if (!isItem) {
    for (const key of ['adjustmentEnabled', 'taxEnabled', 'showAdjustmentPdf']) {
      if (key in data && typeof data[key] !== 'boolean') throw invalid(`${field}.${key} harus berupa boolean.`)
    }
    if ('marginMode' in data) enumValue(data.marginMode, ['markup', 'gross', 'discount'], `${field}.marginMode`)
    if ('discountType' in data) enumValue(data.discountType, ['percent', 'nominal'], `${field}.discountType`)
    for (const key of ['marginRate', 'taxRate']) if (key in data) decimalValue(data[key], `${field}.${key}`)
    if ('activeNotes' in data && (!Array.isArray(data.activeNotes) || data.activeNotes.some(note => typeof note !== 'string'))) {
      throw invalid(`${field}.activeNotes harus berupa daftar teks.`)
    }
  }
  return data
}

export function itemValues(items, withUnit = false) {
  if (!Array.isArray(items) || (!withUnit && !items.length)) throw invalid(withUnit ? 'items harus berupa daftar.' : 'items harus berupa daftar yang tidak kosong.')
  return items.map((item, i) => {
    const f = `items[${i}]`
    objectValue(item, f)
    return {
      position: i + 1, description: textValue(item.description, `${f}.description`, true),
      qty: decimalValue(item.qty, `${f}.qty`, !withUnit), unit_price: decimalValue(item.unit_price, `${f}.unit_price`),
      ...(withUnit ? { unit: textValue(item.unit, `${f}.unit`, true), metadata: metadataValue(item.metadata, `${f}.metadata`, true) } : {}),
    }
  })
}

function pageBounds({ limit = '50', cursor = '0' }) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  return { size, offset }
}

export async function listPage(query, filters) {
  const { size, offset } = pageBounds(filters)
  const { data, error } = await query.order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + size)
  if (error) throw unavailable()
  return { items: data.slice(0, size), next_cursor: data.length > size ? String(offset + size) : null }
}

export function draftId(table, req, actor) {
  // Retry after an expired HTTP claim cannot create a second draft.
  const bytes = createHash('sha256').update(JSON.stringify([
    table, actor.actorType, actor.actorId, getIdempotencyKey(req),
  ])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export async function draftTransaction(fn) {
  // PostgREST cannot transact across draft headers, detail rows, and audit inserts.
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw unavailable()
  let client, discard
  try {
    if (!pool) {
      pool = createDatabasePool(connectionString)
      pool.on('error', () => console.error('Koneksi database draf terputus.'))
    }
    client = await pool.connect()
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE service_role')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(err => { discard = err })
    if (error instanceof ApiError) throw error
    if (error.code === '23505') throw new ApiError(409, 'CONFLICT', 'Nomor atau data sudah digunakan.')
    if (error.code === '23514') throw new ApiError(409, 'INVALID_STATE', 'Status proyek atau dokumen tidak mengizinkan perubahan.')
    if (error.code === '23503') throw new ApiError(422, 'VALIDATION_FAILED', 'Referensi data tidak ditemukan.')
    if (error.code?.startsWith('22')) throw invalid('Nilai data tidak valid.')
    throw unavailable()
  } finally {
    client?.release(discard)
  }
}

export async function auditDraft(client, actor, action, table, before, after) {
  await client.query(`INSERT INTO public.audit_logs
    (actor_type, actor_id, actor_label, action, table_name, record_id, before_data, after_data)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [actor.actorType, actor.actorId, actor.actorLabel, action, table, after.id, before, after])
}

export function pdfRoute(req, res, file, render) {
  const handler = withApi({ methods: ['GET'], roles: adminRoles }, async ctx => Buffer.from(await render(ctx)))
  return handler(req, {
    setHeader: (...args) => res.setHeader(...args),
    status: status => ({ json: body => {
      if (!body.ok) return res.status(status).json(body)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', `attachment; filename="${file}"`)
      return res.status(status).send(body.data)
    } }),
  })
}

export function routeMissing(res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}

const boqTotals = `totals.base::text AS total_amount,
  purchasing_private.boq_quotation_total(totals.base, b.metadata)::text AS quotation_total`
const notFound = () => missing('BOQ tidak ditemukan.')

async function readBoq(client, id) {
  const { rows: [boq] } = await client.query(`SELECT b.*, ${boqTotals}, totals.boq_items,
    CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('code', p.code, 'name', p.name) END AS project
    FROM public.boqs b LEFT JOIN public.projects p ON p.id = b.project_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(i.line_total), 0) AS base, COALESCE(jsonb_agg(to_jsonb(i) ||
        jsonb_build_object('qty', i.qty::text, 'unit_price', i.unit_price::text, 'line_total', i.line_total::text)
        ORDER BY i.position), '[]'::jsonb) AS boq_items
      FROM public.boq_items i WHERE i.boq_id = b.id
    ) totals WHERE b.id = $1`, [id])
  if (!boq) throw notFound()
  return boq
}

function getBoq(segment) {
  const id = idValue(segment, 'boq_id')
  return draftTransaction(client => readBoq(client, id))
}

async function putItems(client, id, items) {
  await client.query(`INSERT INTO public.boq_items (boq_id, position, description, unit, qty, unit_price, metadata)
    SELECT $1, position, description, unit, qty, unit_price, metadata
    FROM jsonb_to_recordset($2::jsonb) AS item(position int, description text, unit text, qty numeric, unit_price numeric, metadata jsonb)
    ON CONFLICT (boq_id, position) DO UPDATE SET description = EXCLUDED.description,
      unit = EXCLUDED.unit, qty = EXCLUDED.qty, unit_price = EXCLUDED.unit_price, metadata = EXCLUDED.metadata`, [id, JSON.stringify(items)])
}

async function listBoqs(filters) {
  const { size, offset } = pageBounds(filters)
  const project = filters.project_id === undefined ? null : idValue(filters.project_id, 'project_id')
  const status = filters.status === undefined ? null : enumValue(filters.status, statuses, 'status')
  return draftTransaction(async client => {
    const { rows } = await client.query(`SELECT b.*, ${boqTotals} FROM public.boqs b
    CROSS JOIN LATERAL (SELECT COALESCE(sum(i.line_total), 0) AS base
      FROM public.boq_items i WHERE i.boq_id = b.id) totals
    WHERE ($1::uuid IS NULL OR b.project_id = $1) AND ($2::text IS NULL OR b.status = $2)
    ORDER BY b.created_at DESC, b.id DESC LIMIT $3 OFFSET $4`, [project, status, size + 1, offset])
    return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
  })
}

const collection = withApi({ methods: ['GET', 'POST'], roles: adminRoles, idempotent: true }, async ({ req, actor, body }) => {
  if (req.method === 'GET') return listBoqs(req.query ?? {})
  const id = draftId('boqs', req, actor), items = itemValues(body.items === undefined ? [] : body.items, true)
  const ref = textValue(body.boq_ref, 'boq_ref', true), project = idValue(body.project_id, 'project_id', true)
  const title = textValue(body.title, 'title', true), notes = textValue(body.notes, 'notes')
  const metadata = metadataValue(body.metadata, 'metadata')
  return apiResult(await draftTransaction(async client => {
    await client.query(`INSERT INTO public.boqs (id, boq_ref, project_id, title, notes, metadata, status)
      VALUES ($1,$2,$3,$4,$5,$6,'DRAFT')`, [id, ref, project, title, notes, metadata])
    if (items.length) await putItems(client, id, items)
    const after = await readBoq(client, id)
    await auditDraft(client, actor, 'create', 'boqs', null, after)
    return after
  }), 201)
})

const transitions = { DRAFT: ['SENT'], SENT: ['APPROVED', 'CANCELLED'] }
const draftKeys = ['project_id', 'title', 'notes', 'metadata', 'items']
const invalidState = message => new ApiError(409, 'INVALID_STATE', message)

function detail(segment) {
  return withApi({ methods: ['GET', 'PATCH'], roles: adminRoles, idempotent: true }, async ({ req, actor, body }) => {
    if (req.method === 'GET') return getBoq(segment)
    const id = idValue(segment, 'boq_id'), keys = Object.keys(body)
    const status = 'status' in body ? enumValue(body.status, statuses, 'status') : undefined
    if (!keys.length || (status ? keys.length !== 1 : keys.some(key => !draftKeys.includes(key)))) {
      throw invalid(`PATCH BOQ menerima status saja atau field draft: ${draftKeys.join(', ')}.`)
    }
    const changes = {
      title: 'title' in body ? textValue(body.title, 'title', true) : undefined,
      notes: 'notes' in body ? textValue(body.notes, 'notes') : undefined,
      project: 'project_id' in body ? idValue(body.project_id, 'project_id', true) : undefined,
      metadata: 'metadata' in body ? metadataValue(body.metadata, 'metadata') : undefined,
      items: 'items' in body ? itemValues(body.items, true) : undefined,
    }
    return draftTransaction(async client => {
      const { rowCount } = await client.query('SELECT id FROM public.boqs WHERE id = $1 FOR UPDATE', [id])
      if (!rowCount) throw notFound()
      const before = await readBoq(client, id)
      if (status) {
        if (!transitions[before.status]?.includes(status)) throw invalidState(`Status BOQ tidak dapat berubah dari ${before.status} ke ${status}.`)
        if (status === 'SENT' && !before.project_id) throw invalidState('Tautkan proyek sebelum menandai BOQ terkirim.')
        await client.query(`UPDATE public.boqs SET status = $2,
          sent_at = CASE WHEN $2 = 'SENT' THEN now() ELSE sent_at END WHERE id = $1`, [id, status])
      } else {
        if (before.status !== 'DRAFT') throw invalidState('Hanya BOQ DRAFT yang dapat diubah.')
        const { title, notes, project, metadata, items } = changes
        await client.query('UPDATE public.boqs SET title = $2, notes = $3, project_id = $4, metadata = $5 WHERE id = $1',
          [id, title ?? before.title, notes === undefined ? before.notes : notes,
            project === undefined ? before.project_id : project, metadata ?? before.metadata])
        if (items) {
          if (items.length) await putItems(client, id, items)
          await client.query('DELETE FROM public.boq_items WHERE boq_id = $1 AND position > $2', [id, items.length])
        }
      }
      const after = await readBoq(client, id)
      await auditDraft(client, actor, status ? status.toLowerCase() : 'update', 'boqs', before, after)
      return after
    })
  })
}

export default function boqs(req, res, segments) {
  if (!segments.length) return collection(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length === 2 && segments[1] === 'pdf') return pdfRoute(req, res, 'boq.pdf', async () => boqPdf(await getBoq(segments[0])))
  return routeMissing(res)
}
