import { createHash } from 'node:crypto'
import { ApiError, apiResult, getIdempotencyKey, withApi, writeAuditLog } from '../index.js'

export const adminApi = (methods, fn, options = {}) => withApi({ methods, roles: ['admin'], ...options }, fn)
export const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const unavailable = () => new ApiError(503, 'UNAVAILABLE', 'Penyimpanan tidak dapat diakses.')
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function idValue(value, field, optional = false) {
  if (optional && value == null) return null
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`${field} harus berupa UUID.`)
  return value.toLowerCase()
}

export function textValue(value, field, required = false) {
  if (!required && value == null) return null
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) {
    throw invalid(`${field} harus berupa teks${required ? ' yang tidak kosong' : ''}.`)
  }
  return value.trim()
}

export function dateValue(value, field, required = false) {
  if (!required && value == null) return null
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN
  if (!Number.isFinite(parsed) || value.startsWith('0000') || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw invalid(`${field} harus berupa tanggal valid YYYY-MM-DD.`)
  }
  return value
}

export function amountValue(value, field, allowZero = false) {
  const valid = typeof value === 'number'
    ? Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)
    : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && (allowZero || /[1-9]/.test(value))
  if (!valid) throw invalid(`${field} harus berupa angka ${allowZero ? 'nonnegatif' : 'positif'}.`)
  return value
}

export function enumValue(value, choices, field) {
  if (!choices.includes(value)) throw invalid(`${field} harus salah satu dari: ${choices.join(', ')}.`)
  return value
}

// PostgreSQL numeric values used for aggregation are selected as text to avoid IEEE-754 rounding.
export function addDecimal(a, b) {
  const scale = Math.max(a.split('.')[1]?.length ?? 0, b.split('.')[1]?.length ?? 0)
  const scaled = value => {
    const [whole, fraction = ''] = value.split('.')
    return BigInt(whole + fraction.padEnd(scale, '0'))
  }
  const sum = scaled(a) + scaled(b)
  if (!scale) return String(sum)
  const digits = String(sum < 0n ? -sum : sum).padStart(scale + 1, '0')
  return `${sum < 0n ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, '')
}

export async function dataOf(query) {
  const { data, error } = await query
  if (error) throw unavailable()
  return data
}

export async function page(query, { limit = '50', cursor = '0' } = {}) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  const data = Array.isArray(query) ? query.slice(offset, offset + size + 1)
    : await dataOf(query.range(offset, offset + size))
  return { items: data.slice(0, size), next_cursor: data.length > size ? String(offset + size) : null }
}

export async function scan(makeQuery) {
  const rows = []
  for (let offset = 0; ; ) {
    const batch = await dataOf(makeQuery().range(offset, offset + 199))
    if (!batch.length) return rows
    rows.push(...batch)
    offset += batch.length
    if (batch.length < 200) return rows
  }
}

function writeError(error) {
  if (error.code === '23505') {
    return error.message === 'Idempotency key belongs to a different request'
      ? new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah dipakai untuk permintaan berbeda.')
      : new ApiError(409, 'CONFLICT', 'Record sudah ada.')
  }
  if (error.code === '23514') {
    if (error.message === 'Deduction or repayment exceeds outstanding worker advance') {
      return new ApiError(409, 'INVALID_STATE', 'Potongan atau pelunasan melebihi saldo kasbon.')
    }
    return new ApiError(409, 'INVALID_STATE', 'Status record tidak mengizinkan operasi ini.')
  }
  if (error.code === '23503' || error.code?.startsWith('22')) {
    return new ApiError(422, 'VALIDATION_FAILED', 'Nilai atau referensi data tidak valid.')
  }
  if (error.code === 'P0002') return new ApiError(404, 'NOT_FOUND', 'Record tidak ditemukan.')
  if (error.code === '42501') return new ApiError(403, 'FORBIDDEN', 'Operasi tidak diizinkan.')
  if (error.code === '55P03') return new ApiError(409, 'REQUEST_IN_PROGRESS', 'Permintaan sedang diproses.')
  return unavailable()
}

export async function atomicWrite({ db, actor, idempotencyKey, requestHash }, rpc, payload) {
  const { data, error } = await db.rpc(rpc, {
    p_actor_type: actor.actorType, p_actor_id: actor.actorId, p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey, p_payload: { ...payload, request_hash: requestHash },
  })
  if (error) throw writeError(error)
  return apiResult(data, 201)
}

export async function auditedInsert({ db, actor, req }, tableName, fields, recordId) {
  // Match vendor creation: an expired claim can never create a second record.
  const batch = Array.isArray(fields)
  if (!batch) {
    const bytes = createHash('sha256').update(JSON.stringify([
      tableName, actor.actorType, actor.actorId, getIdempotencyKey(req),
    ])).digest()
    bytes[6] = (bytes[6] & 15) | 128
    bytes[8] = (bytes[8] & 63) | 128
    const hex = bytes.toString('hex', 0, 16)
    fields = { ...fields, id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` }
  }
  const insert = db.from(tableName).insert(fields).select('*')
  const { data, error } = await (batch ? insert : insert.single())
  if (error) throw writeError(error)
  for (const row of batch ? data : [data]) {
    await writeAuditLog({ actor, action: 'create', tableName, recordId: batch ? recordId(row) : row.id, afterData: row }, db)
  }
  return apiResult(data, 201)
}

const workers = adminApi(['GET', 'POST'], async (ctx) => {
  if (ctx.req.method === 'POST') {
    const { full_name, phone, notes, is_active = true } = ctx.body
    if (typeof is_active !== 'boolean') throw invalid('is_active harus berupa boolean.')
    return auditedInsert(ctx, 'workers', {
      full_name: textValue(full_name, 'full_name', true), phone: textValue(phone, 'phone'),
      notes: textValue(notes, 'notes'), is_active,
    })
  }
  const filters = ctx.req.query ?? {}
  let query = ctx.db.from('workers').select('*')
  const name = textValue(filters.full_name, 'full_name')
  if (name) query = query.ilike('full_name', `%${name.replace(/[\\%_*]/g, '\\$&')}%`)
  if (filters.is_active !== undefined) query = query.eq('is_active', enumValue(filters.is_active, ['true', 'false'], 'is_active') === 'true')
  return page(query.order('full_name').order('id'), filters)
}, { idempotent: true })

const entries = adminApi(['GET', 'POST'], async (ctx) => {
  if (ctx.req.method === 'GET') {
    const filters = ctx.req.query ?? {}
    let query = ctx.db.from('upah_entries').select('id,project_id,worker_id,work_date,wage_type,amount::text,notes,created_at')
    for (const field of ['project_id', 'worker_id']) {
      if (filters[field] !== undefined) query = query.eq(field, idValue(filters[field], field))
    }
    return page(query.order('created_at', { ascending: false }).order('id', { ascending: false }), filters)
  }
  const body = ctx.body
  return atomicWrite(ctx, 'rpc_post_upah_kasbon', {
    kind: 'upah', project_id: idValue(body.project_id, 'project_id'), worker_id: idValue(body.worker_id, 'worker_id'),
    work_date: dateValue(body.work_date, 'work_date', true), wage_type: enumValue(body.wage_type, ['BORONGAN', 'HARIAN'], 'wage_type'),
    // Project expenses capture gross wages. Deductions are separate kasbon entries.
    amount: amountValue(body.amount, 'amount'), notes: textValue(body.notes, 'notes'),
  })
}, { atomicRpc: true })

export function routeNotFound(res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}

export default function upah(req, res, segments) {
  if (!segments.length) return entries(req, res)
  if (segments.length === 1 && segments[0] === 'workers') return workers(req, res)
  return routeNotFound(res)
}
