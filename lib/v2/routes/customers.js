import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { ApiError, apiResult, getIdempotencyKey, withApi, writeAuditLog } from '../index.js'

const roles = ['admin']
const tableName = 'customers'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const textFields = ['name', 'contact_name', 'phone', 'email', 'address', 'notes']
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const unavailable = () => new ApiError(503, 'CUSTOMERS_UNAVAILABLE', 'Data customer tidak dapat diakses.')

let masterPool
const quote = name => `"${name.replaceAll('"', '""')}"`

// Shared by the four master routes. Values are parameterized; projections are route constants.
export async function masterMutation({ table, columns = '*', actor, id, fields, change, fail }) {
  const relation = `public.${quote(table)}`
  let client, discard
  try {
    if (!masterPool) {
      const url = new URL(process.env.DATABASE_URL)
      // pg lets SSL parameters in a URL override its explicit TLS configuration.
      for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) url.searchParams.delete(key)
      const caFile = process.env.SUPABASE_DB_CA_FILE
      const ca = caFile ? readFileSync(caFile) : undefined
      masterPool = new pg.Pool({ connectionString: url.href, ssl: { ca, rejectUnauthorized: true },
        max: 2, connectionTimeoutMillis: 5000 })
      masterPool.on('error', () => console.error('Koneksi database master terputus.'))
    }
    client = await masterPool.connect()
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE service_role')

    let before = null, row, action = 'create'
    if (change) {
      const { rows } = await client.query(`SELECT row_to_json(current_row) AS data FROM (
        SELECT ${columns} FROM ${relation} WHERE id = $1 FOR UPDATE
      ) AS current_row`, [id])
      before = rows[0]?.data ?? null
      const update = change(before)
      if (update) ({ fields, action } = update)
      else row = before // Already disabled; no mutation or audit.
    } else fields = { ...fields, id }

    if (fields) {
      const keys = Object.keys(fields).map(quote)
      const params = keys.map((_, i) => `$${i + 1}`)
      const values = Object.values(fields)
      const mutation = change
        ? `UPDATE ${relation} SET ${keys.map((key, i) => `${key} = ${params[i]}`).join(', ')} WHERE id = $${params.length + 1}`
        : `INSERT INTO ${relation} (${keys.join(', ')}) VALUES (${params.join(', ')})`
      const { rows } = await client.query(`WITH changed AS (${mutation} RETURNING ${columns})
        SELECT row_to_json(changed) AS data FROM changed`, change ? [...values, id] : values)
      row = rows[0]?.data
      if (!row) throw new ApiError(409, 'CONFLICT', 'Data tidak berubah. Muat ulang data.')
      try {
        await client.query(`INSERT INTO public.audit_logs
          (actor_type, actor_id, actor_label, action, table_name, record_id, before_data, after_data)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [actor.actorType, actor.actorId, actor.actorLabel, action, table, row.id, before, row])
      } catch {
        throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'Log audit tidak dapat disimpan.')
      }
    }
    await client.query('COMMIT')
    return row
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(err => { discard = err })
    if (error instanceof ApiError) throw error
    throw fail(error)
  } finally {
    client?.release(discard)
  }
}

const notFound = () => new ApiError(404, 'NOT_FOUND', 'Customer tidak ditemukan.')
const createFailure = error => error.code === '23505'
  ? new ApiError(409, 'CONFLICT', 'Customer sudah dibuat dengan kunci permintaan ini.') : unavailable()

function customerFields(body, create) {
  const fields = {}
  for (const [key, value] of Object.entries(body)) {
    if (!textFields.includes(key)) throw invalid(`Kolom customer tidak dikenal: ${key}.`)
    if (value === null && key !== 'name') fields[key] = null
    else if (typeof value === 'string' && !value.includes('\0')) fields[key] = value.trim()
    else throw invalid(`${key} harus berupa teks yang valid.`)
  }
  if ((create || Object.hasOwn(fields, 'name')) && !fields.name) throw invalid('Nama customer wajib diisi.')
  if (!Object.keys(fields).length) throw invalid('Kirim setidaknya satu kolom customer.')
  return fields
}

const list = withApi({ methods: ['GET'], roles }, async ({ req, db }) => {
  const { name, search, is_active = 'true', limit = '50', cursor = '0' } = req.query ?? {}
  const term = search ?? name
  if (term !== undefined && (typeof term !== 'string' || term.length > 200 || term.includes('\0'))) {
    throw invalid('name atau search harus berupa satu teks dengan maksimal 200 karakter.')
  }
  if (!['true', 'false'].includes(is_active)) throw invalid('is_active harus true atau false.')
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  let query = db.from(tableName).select('*').eq('is_active', is_active === 'true')
  if (term?.trim()) query = query.ilike('name', `%${term.trim().replace(/[\\%_*]/g, '\\$&')}%`)
  const { data, error } = await query.order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + size)
  if (error) throw unavailable()
  return { items: data.slice(0, size), next_cursor: data.length > size ? String(offset + size) : null }
})

const create = withApi({ methods: ['POST'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
  const fields = customerFields(body, true)
  const bytes = createHash('sha256').update(JSON.stringify([tableName, actor.actorType, actor.actorId, getIdempotencyKey(req)])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex', 0, 16)
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  if (process.env.DATABASE_URL) {
    return apiResult(await masterMutation({ table: tableName, actor, id, fields, fail: createFailure }), 201)
  }
  const { data, error } = await db.from(tableName).insert({ ...fields, id }).select('*').single()
  if (error) throw createFailure(error)
  await writeAuditLog({ actor, action: 'create', tableName, recordId: data.id, afterData: data }, db)
  return apiResult(data, 201)
})

function detail(id) {
  return withApi({ methods: ['GET', 'PATCH', 'DELETE'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
    if (!uuid.test(id)) throw invalid('ID customer harus berupa UUID.')
    const disable = req.method === 'DELETE'
    if (req.method !== 'GET' && process.env.DATABASE_URL) {
      const data = await masterMutation({ table: tableName, actor, id, fail: unavailable, change: before => {
        if (!before) throw notFound()
        if (disable && !before.is_active) return null
        return { fields: disable ? { is_active: false } : customerFields(body, false), action: disable ? 'disable' : 'update' }
      } })
      return disable ? { id, deleted: true } : data
    }
    const { data: beforeData, error } = await db.from(tableName).select('*').eq('id', id).maybeSingle()
    if (error) throw unavailable()
    if (!beforeData) throw notFound()
    if (req.method === 'GET') return beforeData

    if (disable && beforeData.is_active === false) return { id, deleted: true }
    const fields = disable ? { is_active: false } : customerFields(body, false)
    let update = db.from(tableName).update(fields).eq('id', id)
    if (disable) update = update.eq('is_active', true)
    const { data, error: updateError } = await update.select('*').maybeSingle()
    if (updateError) throw unavailable()
    if (!data) {
      if (disable) throw new ApiError(409, 'CONFLICT', 'Status customer telah berubah. Muat ulang customer.')
      throw notFound()
    }
    await writeAuditLog({ actor, action: disable ? 'disable' : 'update', tableName, recordId: id, beforeData, afterData: data }, db)
    return disable ? { id, deleted: true } : data
  })
}

function fail(res, status, code, message) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json({ ok: false, data: null, error: { code, message } })
}

export default function customers(req, res, segments) {
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length) return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  if (req.method === 'GET') return list(req, res)
  if (req.method === 'POST') return create(req, res)
  res.setHeader('Allow', 'GET, POST')
  return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
}
