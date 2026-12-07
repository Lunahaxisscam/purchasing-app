import { ApiError, apiResult, withApi, writeAuditLog } from '../index.js'
import { masterMutation } from './customers.js'
import { deterministicId } from '../ids.js'
import { pageBounds } from '../pagination.js'
import { rpcError } from '../rpcErrors.js'
import { UUID_RE, invalid } from '../validate.js'

const roles = ['admin', 'operator']
const tableName = 'projects'
const columns = 'id,code,name,customer_id,status,contract_value::text,closed_at,closed_by,notes,created_at'
const invalidState = message => new ApiError(409, 'INVALID_STATE', message)
const unavailable = () => new ApiError(503, 'PROJECTS_UNAVAILABLE', 'Data proyek tidak dapat diakses.')
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Proyek tidak ditemukan.')

function authorizeProjectWrite(body, actor) {
  if (actor.role === 'operator' && Object.hasOwn(body, 'contract_value')) {
    throw new ApiError(403, 'FORBIDDEN', 'Hanya Admin yang dapat mengatur nilai kontrak proyek.')
  }
}

function presentProject(row, actor) {
  if (actor.role !== 'operator') return row
  const { contract_value, ...project } = row
  return project
}

const projectAccess = { roles, authorizeWrite: authorizeProjectWrite, present: presentProject }

function projectFields(body, create) {
  const fields = {}
  for (const [key, value] of Object.entries(body)) {
    if (key === 'name' || (key === 'code' && create) || key === 'notes') {
      if (key === 'notes' && value === null) fields[key] = null
      else if (typeof value === 'string' && !value.includes('\0') && (key === 'notes' || value.trim())) fields[key] = value.trim()
      else throw invalid(`${key} harus berupa teks yang valid.`)
    } else if (key === 'customer_id') {
      if (value !== null && (typeof value !== 'string' || !UUID_RE.test(value))) throw invalid('customer_id harus berupa UUID atau null.')
      fields[key] = value
    } else if (key === 'contract_value') {
      if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value) || value.length > 100) {
        throw invalid('contract_value harus berupa string desimal non-negatif.')
      }
      fields[key] = value
    } else if (key === 'status' && !create) {
      if (value !== 'ACTIVE') throw invalidState('Tutup proyek melalui modul Finance.')
      fields.status = value
    } else throw invalid(`Kolom proyek tidak dikenal: ${key}.`)
  }
  if (create && (!fields.code || !fields.name)) throw invalid('Kode dan nama proyek wajib diisi.')
  if (!Object.keys(fields).length) throw invalid('Kirim setidaknya satu kolom proyek.')
  return fields
}

function writeFailure(error) {
  return rpcError(error, {
    conflict: 'Kode proyek atau kunci permintaan sudah digunakan.',
    reference: () => invalid('Customer tidak ditemukan.'), unavailable,
  })
}

const list = withApi({ methods: ['GET'], roles }, async ({ req, db, actor }) => {
  const filters = req.query ?? {}
  const { status, customer_id, code, search } = filters
  if (status !== undefined && !['ACTIVE', 'DONE'].includes(status)) throw invalid('status harus ACTIVE atau DONE.')
  if (customer_id !== undefined && (typeof customer_id !== 'string' || !UUID_RE.test(customer_id))) {
    throw invalid('customer_id harus berupa UUID.')
  }
  for (const term of [code, search]) {
    if (term !== undefined && (typeof term !== 'string' || term.length > 200 || term.includes('\0'))) {
      throw invalid('code dan search harus berupa satu teks dengan maksimal 200 karakter.')
    }
  }
  const { size, offset } = pageBounds(filters)
  let query = db.from(tableName).select(columns)
  if (status !== undefined) query = query.eq('status', status)
  if (customer_id !== undefined) query = query.eq('customer_id', customer_id)
  if (code?.trim()) query = query.eq('code', code.trim())
  if (search?.trim()) {
    const pattern = JSON.stringify(`%${search.trim().replace(/[\\%_*]/g, '\\$&')}%`)
    query = query.or(`code.ilike.${pattern},name.ilike.${pattern}`)
  }
  const { data, error } = await query.order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + size)
  if (error) throw unavailable()
  return { items: data.slice(0, size).map(row => presentProject(row, actor)), next_cursor: data.length > size ? String(offset + size) : null }
})

const create = withApi({ ...projectAccess, methods: ['POST'], idempotent: true }, async ({ req, db, actor, body }) => {
  const fields = projectFields(body, true)
  const id = deterministicId(tableName, req, actor)
  if (process.env.DATABASE_URL) {
    return apiResult(await masterMutation({ table: tableName, columns, actor, id, fields, fail: writeFailure }), 201)
  }
  const { data, error } = await db.from(tableName).insert({ ...fields, id }).select(columns).single()
  if (error) throw writeFailure(error)
  await writeAuditLog({ actor, action: 'create', tableName, recordId: data.id, afterData: data }, db)
  return apiResult(data, 201)
})

function detail(id) {
  return withApi({ ...projectAccess, methods: ['GET', 'PATCH'], idempotent: true }, async ({ req, db, actor, body }) => {
    if (!UUID_RE.test(id)) throw invalid('ID proyek harus berupa UUID.')
    const change = before => {
      if (!before) throw notFound()
      const fields = projectFields(body, false)
      const reopen = before.status === 'DONE'
      if (reopen) {
        if (actor.role === 'operator') throw new ApiError(403, 'FORBIDDEN', 'Operator hanya boleh mengubah proyek aktif.')
        if (fields.status !== 'ACTIVE') throw invalidState('Buka kembali proyek sebelum mengubahnya.')
        Object.assign(fields, { closed_at: null, closed_by: null })
      }
      return { fields, action: reopen ? 'reopen' : 'update' }
    }
    if (req.method !== 'GET' && process.env.DATABASE_URL) {
      return masterMutation({ table: tableName, columns, actor, id, fail: writeFailure, change })
    }
    const { data: beforeData, error } = await db.from(tableName).select(columns).eq('id', id).maybeSingle()
    if (error) throw unavailable()
    if (!beforeData) throw notFound()
    if (req.method === 'GET') return beforeData

    const { fields, action } = change(beforeData)
    let update = db.from(tableName).update(fields).eq('id', id).eq('status', beforeData.status)
    if (action === 'reopen') update = update.eq('closed_at', beforeData.closed_at)
    const { data, error: updateError } = await update.select(columns).maybeSingle()
    if (updateError) throw writeFailure(updateError)
    if (!data) throw invalidState('Status proyek telah berubah. Muat ulang proyek.')
    await writeAuditLog({ actor, action, tableName, recordId: id, beforeData, afterData: data }, db)
    return data
  })
}

function fail(res, status, code, message) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json({ ok: false, data: null, error: { code, message } })
}

export default function projects(req, res, segments) {
  if (segments.length === 1) return detail(segments[0])(req, res)
  if (segments.length) return fail(res, 404, 'NOT_FOUND', 'Route API tidak ditemukan.')
  if (req.method === 'GET') return list(req, res)
  if (req.method === 'POST') return create(req, res)
  res.setHeader('Allow', 'GET, POST')
  return fail(res, 405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
}
