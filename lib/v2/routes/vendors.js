import { ApiError, apiResult, withApi, writeAuditLog } from '../index.js'
import { masterMutation } from './customers.js'
import { deterministicId } from '../ids.js'
import { pageBounds } from '../pagination.js'
import { rpcError } from '../rpcErrors.js'
import { UUID_RE, invalid } from '../validate.js'

const roles = ['admin', 'operator']
const tableName = 'vendors'
const textFields = ['name', 'contact_name', 'phone', 'email', 'address', 'bank_name',
  'bank_account_number', 'bank_account_holder', 'notes']
const unavailable = () => new ApiError(503, 'VENDORS_UNAVAILABLE', 'Data vendor tidak dapat diakses.')
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Vendor tidak ditemukan.')
const createFailure = error => rpcError(error, {
  conflict: 'Vendor sudah dibuat dengan kunci permintaan ini.', unavailable,
})

function vendorFields(body, create = false) {
  const fields = {}
  for (const [key, value] of Object.entries(body)) {
    if (key === 'is_active') {
      if (typeof value !== 'boolean') throw invalid('is_active harus berupa boolean.')
      fields[key] = value
    } else if (textFields.includes(key)) {
      if (value === null && key !== 'name') fields[key] = null
      else if (typeof value === 'string' && !value.includes('\0')) fields[key] = value.trim()
      else throw invalid(`${key} harus berupa teks yang valid.`)
    } else throw invalid(`Kolom vendor tidak dikenal: ${key}.`)
  }
  if ((create || Object.hasOwn(fields, 'name')) && !fields.name) throw invalid('Nama vendor wajib diisi.')
  if (!Object.keys(fields).length) throw invalid('Kirim setidaknya satu kolom vendor.')
  return fields
}

async function getVendor(db, id) {
  const { data, error } = await db.from(tableName).select('*').eq('id', id).maybeSingle()
  if (error) throw unavailable()
  if (!data) throw notFound()
  return data
}

const list = withApi({ methods: ['GET'], roles }, async ({ req, db }) => {
  const filters = req.query ?? {}
  const { search, name, active, is_active } = filters
  const term = search ?? name
  const activeFilter = active ?? is_active
  if (term !== undefined && (typeof term !== 'string' || term.length > 200 || term.includes('\0'))) {
    throw invalid('search harus berupa satu teks dengan maksimal 200 karakter.')
  }
  if (activeFilter !== undefined && !['true', 'false'].includes(activeFilter)) {
    throw invalid('active harus true atau false.')
  }
  const { size: pageSize, offset } = pageBounds(filters)
  let query = db.from(tableName).select('*')
  if (term?.trim()) query = query.ilike('name', `%${term.trim().replace(/[\\%_*]/g, '\\$&')}%`)
  if (activeFilter !== undefined) query = query.eq('is_active', activeFilter === 'true')
  const { data, error } = await query.order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + pageSize)
  if (error) throw unavailable()
  return { items: data.slice(0, pageSize), next_cursor: data.length > pageSize ? String(offset + pageSize) : null }
})

const create = withApi({ methods: ['POST'], roles, idempotent: true }, async ({ req, db, actor, body }) => {
  const fields = vendorFields(body, true)
  const id = deterministicId(tableName, req, actor)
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
    if (!UUID_RE.test(id)) throw invalid('ID vendor harus berupa UUID.')
    const disable = req.method === 'DELETE'
    const change = before => {
      if (!before) throw notFound()
      return { fields: disable ? { is_active: false } : vendorFields(body), action: disable ? 'disable' : 'update' }
    }
    if (req.method !== 'GET' && process.env.DATABASE_URL) {
      return masterMutation({ table: tableName, actor, id, fail: unavailable, change })
    }
    const beforeData = await getVendor(db, id)
    if (req.method === 'GET') return beforeData
    const { fields, action } = change(beforeData)
    const { data, error } = await db.from(tableName).update(fields).eq('id', id).select('*').single()
    if (error) throw unavailable()
    await writeAuditLog({ actor, action, tableName,
      recordId: data.id, beforeData, afterData: data }, db)
    return data
  })
}

const collection = (req, res) => {
  if (req.method === 'GET') return list(req, res)
  if (req.method === 'POST') return create(req, res)
  res.setHeader('Allow', 'GET, POST')
  return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
}

function fail(res, status, code, message) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json({ ok: false, data: null, error: { code, message } })
}

export default function vendors(req, res, segments) {
  if (!segments.length) return collection(req, res)
  if (segments.length === 1) return detail(segments[0])(req, res)
  return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
}
