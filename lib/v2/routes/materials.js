import { createHash } from 'node:crypto'
import { ApiError, apiResult, getIdempotencyKey, withApi, writeAuditLog } from '../index.js'
import { masterMutation } from './customers.js'

const roles = ['admin', 'operator']
const tableName = 'materials'
const columns = 'id,sku,name,unit,category,reference_price::text,current_stock::text,created_at'
const movementColumns = 'id::text,material_id,movement_type,qty_delta::text,purchase_item_id,handover_item_id,notes,created_at'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const unavailable = () => new ApiError(503, 'MATERIALS_UNAVAILABLE', 'Data material atau stok tidak dapat diakses.')
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Material tidak ditemukan.')

function materialFields(body, create) {
  const fields = {}
  for (const [key, value] of Object.entries(body)) {
    if (key === 'reference_price') {
      if (value !== null && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value) || value.length > 100)) {
        throw invalid('reference_price harus berupa string desimal non-negatif atau null.')
      }
      fields[key] = value
    } else if (['sku', 'name', 'category'].includes(key) || (create && key === 'unit')) {
      if (value === null && ['sku', 'category'].includes(key)) fields[key] = null
      else if (typeof value === 'string' && !value.includes('\0') && (key === 'category' || value.trim())) fields[key] = value.trim()
      else throw invalid(`${key} harus berupa teks yang valid.`)
    } else throw invalid(`Kolom material tidak dapat ditulis: ${key}.`)
  }
  if (create && (!fields.name || !fields.unit)) throw invalid('Nama dan satuan material wajib diisi.')
  if (!Object.keys(fields).length) throw invalid('Kirim setidaknya satu kolom material.')
  return fields
}

function writeFailure(error) {
  if (error.code === '23505') return new ApiError(409, 'CONFLICT', 'SKU material atau kunci permintaan sudah digunakan.')
  return unavailable()
}

function stockHistory(db, id) {
  return db.from('stock_movements').select(movementColumns).eq('material_id', id)
    .order('created_at', { ascending: false }).order('id', { ascending: false })
}

async function page(query, { limit = '50', cursor = '0' }) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  const { data, error } = await query.range(offset, offset + size)
  if (error) throw unavailable()
  return { items: data.slice(0, size), next_cursor: data.length > size ? String(offset + size) : null }
}

function movements(id) {
  return withApi({ methods: ['GET'], roles }, async ({ req, db }) => {
    if (!uuid.test(id)) throw invalid('ID material harus berupa UUID.')
    return page(stockHistory(db, id), req.query ?? {})
  })
}

const list = withApi({ methods: ['GET'], roles }, async ({ req, db }) => {
  const filters = req.query ?? {}
  const { sku, name, search, category } = filters
  const term = search ?? name
  for (const filter of [sku, term, category]) {
    if (filter !== undefined && (typeof filter !== 'string' || filter.length > 200 || filter.includes('\0'))) {
      throw invalid('Filter material harus berupa satu teks dengan maksimal 200 karakter.')
    }
  }
  let query = db.from(tableName).select(columns)
  if (sku?.trim()) query = query.eq('sku', sku.trim())
  if (category?.trim()) query = query.eq('category', category.trim())
  if (term?.trim()) query = query.ilike('name', `%${term.trim().replace(/[\\%_*]/g, '\\$&')}%`)
  return page(query.order('created_at', { ascending: false }).order('id', { ascending: false }), filters)
})

const create = withApi({ methods: ['POST'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
  const fields = materialFields(body, true)
  const bytes = createHash('sha256').update(JSON.stringify([tableName, actor.actorType, actor.actorId, getIdempotencyKey(req)])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex', 0, 16)
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  if (process.env.DATABASE_URL) {
    return apiResult(await masterMutation({ table: tableName, columns, actor, id, fields, fail: writeFailure }), 201)
  }
  const { data, error } = await db.from(tableName).insert({ ...fields, id }).select(columns).single()
  if (error) throw writeFailure(error)
  await writeAuditLog({ actor, action: 'create', tableName, recordId: data.id, afterData: data }, db)
  return apiResult(data, 201)
})

function detail(id) {
  return withApi({ methods: ['GET', 'PATCH'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
    if (!uuid.test(id)) throw invalid('ID material harus berupa UUID.')
    if (req.method !== 'GET' && process.env.DATABASE_URL) {
      return masterMutation({ table: tableName, columns, actor, id, fail: writeFailure, change: before => {
        if (!before) throw notFound()
        return { fields: materialFields(body, false), action: 'update' }
      } })
    }
    const { data: beforeData, error } = await db.from(tableName).select(columns).eq('id', id).maybeSingle()
    if (error) throw unavailable()
    if (!beforeData) throw notFound()
    if (req.method === 'GET') {
      const movements = await stockHistory(db, id).limit(20)
      if (movements.error) throw unavailable()
      return { ...beforeData, stock_movements: movements.data }
    }
    const fields = materialFields(body, false)
    const { data, error: updateError } = await db.from(tableName).update(fields).eq('id', id).select(columns).maybeSingle()
    if (updateError) throw writeFailure(updateError)
    if (!data) throw notFound()
    await writeAuditLog({ actor, action: 'update', tableName, recordId: id, beforeData, afterData: data }, db)
    return data
  })
}

function fail(res, status, code, message) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json({ ok: false, data: null, error: { code, message } })
}

export default function materials(req, res, segments) {
  if (segments.length === 2 && segments[1] === 'stock-movements') return movements(segments[0])(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length) return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  if (req.method === 'GET') return list(req, res)
  if (req.method === 'POST') return create(req, res)
  res.setHeader('Allow', 'GET, POST')
  return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
}
