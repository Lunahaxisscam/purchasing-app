import { createHash } from 'node:crypto'
import { ApiError, apiResult, getIdempotencyKey, withApi, writeAuditLog } from '../index.js'
import { draftTransaction } from './boqs.js'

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

export async function atomicWrite({ db, actor, idempotencyKey, requestHash }, rpc, payload, status = 201) {
  const { data, error } = await db.rpc(rpc, {
    p_actor_type: actor.actorType, p_actor_id: actor.actorId, p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey, p_payload: { ...payload, request_hash: requestHash },
  })
  if (error) throw writeError(error)
  return apiResult(data, status)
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

const workerFields = { full_name: requiredText, code: nullableText, unit: nullableText,
  phone: textValue, notes: textValue, is_active: booleanValue }

const workers = adminApi(['GET', 'POST'], async (ctx) => {
  if (ctx.req.method === 'POST') {
    const fields = readFields(ctx.body, workerFields, ['full_name'])
    return ledgerTransaction(async client => {
      const row = await writeRow(client, 'workers', { ...fields, id: requestId(ctx, 'workers') })
      await ledgerAudit(client, ctx, 'workers', 'create', null, row)
      return apiResult(row, 201)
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

// New ledger operations use the same pg transaction as other multi-row drafts.
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Record tidak ditemukan.')
export const stateError = message => new ApiError(409, 'INVALID_STATE', message)
export function requiredText(value, field) { return textValue(value, field, true) }
export function nullableText(value, field) { return textValue(value, field) || null }
export const boolFilter = (value, field) => enumValue(value, ['true', 'false'], field) === 'true'

function booleanValue(value, field) {
  if (typeof value !== 'boolean') throw invalid(`${field} harus boolean.`)
  return value
}

export function orderValue(value, field) {
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) throw invalid(`${field} harus integer.`)
  return value
}

export function signedAmount(value, field) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) return value
  throw invalid(`${field} harus berupa angka desimal.`)
}

export function readFields(body, rules, required = [], allowEmpty = false) {
  const result = {}
  for (const [field, value] of Object.entries(body)) {
    if (!Object.hasOwn(rules, field)) throw invalid(`Kolom ${field} tidak dapat ditulis.`)
    result[field] = rules[field](value, field)
  }
  for (const field of required) if (!Object.hasOwn(result, field)) throw invalid(`${field} wajib diisi.`)
  if (!allowEmpty && !Object.keys(result).length) throw invalid('Kirim setidaknya satu kolom.')
  return result
}

export function ledgerTransaction(fn) {
  return draftTransaction(async client => {
    try { return await fn(client) } catch (error) {
      if (!error.code || error instanceof ApiError) throw error
      throw writeError(error)
    }
  })
}

// Table and column identifiers come only from the fixed route definitions.
export async function rowOf(client, table, id, lock = false) {
  const { rows: [row] } = await client.query(`SELECT * FROM public.${table} WHERE id = $1${lock ? ' FOR NO KEY UPDATE' : ''}`, [id])
  if (!row) throw notFound()
  return row
}

export async function writeRow(client, table, fields, id = null) {
  const keys = Object.keys(fields)
  const params = keys.map((_, i) => `$${i + 1}`)
  const sql = id
    ? `UPDATE public.${table} SET ${keys.map((key, i) => `${key} = ${params[i]}`).join(', ')} WHERE id = $${keys.length + 1}`
    : `INSERT INTO public.${table} (${keys.join(', ')}) VALUES (${params.join(', ')})`
  return (await client.query(`${sql} RETURNING *`, id ? [...Object.values(fields), id] : Object.values(fields))).rows[0]
}

function requestId({ actor, req }, table) {
  const bytes = createHash('sha256').update(JSON.stringify([table, actor.actorType, actor.actorId, getIdempotencyKey(req)])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export async function ledgerAudit(client, { actor }, table, action, before, after) {
  await client.query(`INSERT INTO public.audit_logs
    (actor_type, actor_id, actor_label, action, table_name, record_id, before_data, after_data)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [actor.actorType, actor.actorId, actor.actorLabel, action, table,
    (after ?? before).id, before, after])
}

export function ledgerPageBounds({ limit = '50', cursor = '0' } = {}) {
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  return { size, offset }
}

export async function ledgerPage(client, sql, args, filters) {
  const { size, offset } = ledgerPageBounds(filters)
  const { rows } = await client.query(`${sql} LIMIT $${args.length + 1} OFFSET $${args.length + 2}`, [...args, size + 1, offset])
  return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
}

export function dateFields(row) {
  if (!(row.tanggal instanceof Date)) return row
  // node-postgres parses SQL DATE as local midnight, not UTC.
  const d = row.tanggal
  return { ...row, tanggal: [String(d.getFullYear()).padStart(4, '0'),
    String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-') }
}
const updated = () => ({ updated_at: new Date().toISOString() })
export function ledgerCrud({ table, rules, required, list, lockParent, prepare, rpcPatch, selectRpc, remove, present = row => row }) {
  return {
    collection: adminApi(['GET', 'POST'], ctx => {
      if (ctx.req.method === 'GET') return ledgerTransaction(client => list(client, ctx.req.query ?? {}))
      const fields = readFields(ctx.body, rules, required)
      return ledgerTransaction(async client => {
        await prepare?.(client, null, fields, 'POST')
        const row = await writeRow(client, table, { ...fields, id: requestId(ctx, table) })
        await ledgerAudit(client, ctx, table, 'create', null, row)
        return apiResult(present(row), 201)
      })
    }, { idempotent: true }),
    detail: id => adminApi(['PATCH', 'DELETE'], ctx => {
      id = idValue(id, 'id')
      const method = ctx.req.method
      const fields = method === 'PATCH' ? readFields(ctx.body, rules) : null
      if (rpcPatch && ctx.idempotencyKey) return rpcPatch(ctx, id, fields)
      return ledgerTransaction(async client => {
        if (lockParent) await lockParent(client, id)
        const before = await rowOf(client, table, id, true)
        await prepare?.(client, before, fields, method)
        if (!fields) {
          if (remove) await remove(client, id)
          await client.query(`DELETE FROM public.${table} WHERE id = $1`, [id])
          await ledgerAudit(client, ctx, table, 'delete', before, null)
          return { id, deleted: true }
        }
        const row = await writeRow(client, table, { ...fields, ...updated() }, id)
        await ledgerAudit(client, ctx, table, 'update', before, row)
        return present(row)
      })
    }, { idempotent: true, atomicRpc: selectRpc && (ctx => selectRpc(ctx, id)) }),
  }
}

const editWorker = id => adminApi(['PATCH', 'DELETE'], ctx => {
  id = idValue(id, 'id')
  const disable = ctx.req.method === 'DELETE'
  const fields = disable ? { is_active: false } : readFields(ctx.body, workerFields)
  return ledgerTransaction(async client => {
    const before = await rowOf(client, 'workers', id, true)
    if (disable && !before.is_active) return { id, deleted: true }
    const row = await writeRow(client, 'workers', fields, id)
    await ledgerAudit(client, ctx, 'workers', disable ? 'disable' : 'update', before, row)
    return disable ? { id, deleted: true } : row
  })
}, { idempotent: true })

const projectStatuses = ['ON_GOING', 'SELESAI']
const projectTotals = `COALESCE(p.total_manual, (SELECT SUM(i.nominal) FROM public.upah_items i WHERE i.upah_project_id = p.id), 0)`
const projectAllocation = `LEFT JOIN public.upah_totalan_projects s ON s.upah_project_id = p.id
  LEFT JOIN public.upah_totalan h ON h.id = s.totalan_id`
const isProjectLink = fields => fields.project_id != null && Object.keys(fields).length === 1
  && Object.hasOwn(fields, 'project_id')

const projects = ledgerCrud({ table: 'upah_projects', required: ['worker_id', 'project_name'],
  rules: { worker_id: idValue, project_name: requiredText, project_id: (v, k) => idValue(v, k, true),
    status: (v, k) => enumValue(v, projectStatuses, k), arsip_manual: (v, k) => v === null ? null : booleanValue(v, k),
    total_manual: (v, k) => v === null ? null : signedAmount(v, k), sort_order: orderValue },
  list: (client, filters) => ledgerPage(client, `SELECT p.*, ${projectTotals} AS total,
    s.totalan_id, COALESCE(h.is_final, false) AS is_final FROM public.upah_projects p ${projectAllocation}
    WHERE ($1::uuid IS NULL OR p.worker_id = $1) AND ($2::text IS NULL OR p.status = $2)
      AND ($3::boolean IS NULL OR COALESCE(p.arsip_manual, false) = $3) ORDER BY p.sort_order, p.id`, [
    idValue(filters.worker_id, 'worker_id', true), filters.status === undefined ? null : enumValue(filters.status, projectStatuses, 'status'),
    filters.arsip_manual === undefined ? null : boolFilter(filters.arsip_manual, 'arsip_manual'),
  ], filters),
  async selectRpc({ req, body }, id) {
    if (req.method !== 'PATCH' || !isProjectLink(body)) return false
    getIdempotencyKey(req)
    id = idValue(id, 'id')
    idValue(body.project_id, 'project_id')
    return ledgerTransaction(async client => {
      const { rows: [row] } = await client.query(`SELECT h.is_final FROM public.upah_totalan_projects s
        JOIN public.upah_totalan h ON h.id = s.totalan_id WHERE s.upah_project_id = $1`, [id])
      return row?.is_final === true
    })
  },
  async rpcPatch(ctx, id, fields) {
    const result = await atomicWrite(ctx, 'rpc_link_upah_project', { upah_project_id: id, project_id: fields.project_id }, 200)
    // The same key may have been used through ledgerCrud before the project was finalized.
    if (result.data?.ok === true) return apiResult(result.data.data)
    if (result.data?.ok === false) {
      const { code, message } = result.data.error
      const status = { NOT_FOUND: 404, INVALID_STATE: 409, CONFLICT: 409, VALIDATION_FAILED: 422,
        FORBIDDEN: 403, UNAVAILABLE: 503, INTERNAL_ERROR: 500 }[code] ?? 400
      throw new ApiError(status, code, message)
    }
    return result
  },
  async prepare(client, before, fields) {
    if (!before) {
      await rowOf(client, 'workers', fields.worker_id)
    } else {
      if (fields?.worker_id && fields.worker_id !== before.worker_id) throw invalid('worker_id proyek tidak dapat diubah.')
      await assertUnreserved(client, 'upah_totalan_projects', 'upah_project_id', before.id)
    }
    if (fields?.project_id != null) await rowOf(client, 'projects', fields.project_id)
  },
  remove: (client, id) => client.query('DELETE FROM public.upah_items WHERE upah_project_id = $1', [id]),
})

export async function assertUnreserved(client, table, key, id) {
  const { rows } = await client.query(`SELECT 1 FROM public.${table} WHERE ${key} = $1`, [id])
  if (rows.length) throw stateError('Record sudah dipilih di totalan. Lepaskan dari draf sebelum mengubahnya.')
}

const items = ledgerCrud({ table: 'upah_items', required: ['upah_project_id', 'pekerjaan', 'ukuran', 'harga_satuan'],
  rules: { upah_project_id: idValue, pekerjaan: requiredText, ukuran: (v, k) => amountValue(v, k, true),
    worker_id: idValue,
    satuan: textValue, harga_satuan: (v, k) => amountValue(v, k, true), nominal: signedAmount,
    catatan: textValue, sort_order: orderValue },
  list: (client, filters) => ledgerPage(client, `SELECT i.* FROM public.upah_items i JOIN public.upah_projects p ON p.id = i.upah_project_id
    WHERE ($1::uuid IS NULL OR i.upah_project_id = $1) AND ($2::uuid IS NULL OR p.worker_id = $2)
    ORDER BY i.sort_order, i.id`, [idValue(filters.upah_project_id, 'upah_project_id', true), idValue(filters.worker_id, 'worker_id', true)], filters),
  async lockParent(client, id) {
    const item = await rowOf(client, 'upah_items', id)
    await rowOf(client, 'upah_projects', item.upah_project_id, true)
  },
  async prepare(client, before, fields) {
    if (before && fields?.upah_project_id && fields.upah_project_id !== before.upah_project_id) throw invalid('upah_project_id item tidak dapat diubah.')
    const id = before?.upah_project_id ?? fields.upah_project_id
    const project = await rowOf(client, 'upah_projects', id, !before)
    if (fields?.worker_id && fields.worker_id !== project.worker_id) throw invalid('worker_id tidak cocok dengan proyek upah.')
    if (fields) delete fields.worker_id
    await assertUnreserved(client, 'upah_totalan_projects', 'upah_project_id', id)
    if (!before && fields.nominal === undefined) {
      const { rows: [row] } = await client.query('SELECT round($1::numeric * $2::numeric) AS nominal', [fields.ukuran, fields.harga_satuan])
      fields.nominal = row.nominal
    }
  },
})

const negate = value => value.startsWith('-') ? value.slice(1) : `-${value}`
const sum = (rows, field) => rows.reduce((total, row) => addDecimal(total, row[field]), '0')
const idList = (value, field, required = false) => {
  if (!Array.isArray(value) || (required && !value.length)) throw invalid(`${field} harus berupa daftar UUID${required ? ' yang tidak kosong' : ''}.`)
  const ids = value.map(id => idValue(id, field))
  if (new Set(ids).size !== ids.length) throw invalid(`${field} tidak boleh berisi ID duplikat.`)
  return ids
}

const drafts = { tanggal: (v, k) => dateValue(v, k, true), nomor: requiredText,
  bayar_aktual: (v, k) => amountValue(v, k, true), project_ids: idList, kasbon_ids: idList }

async function slip(client, row) {
  const [projects, kasbon, adjustments] = await Promise.all([
    client.query('SELECT * FROM public.upah_totalan_projects WHERE totalan_id = $1 ORDER BY sort_order, id', [row.id]),
    client.query('SELECT * FROM public.upah_totalan_kasbon WHERE totalan_id = $1 ORDER BY id', [row.id]),
    client.query('SELECT * FROM public.upah_penyesuaian WHERE destination_totalan_id = $1 ORDER BY tanggal, id', [row.id]),
  ])
  return { ...dateFields(row), projects: projects.rows, kasbon: kasbon.rows, penyesuaian: adjustments.rows.map(dateFields),
    project_ids: projects.rows.map(r => r.upah_project_id).filter(Boolean), kasbon_ids: kasbon.rows.map(r => r.kasbon_record_id).filter(Boolean) }
}

async function releaseSelections(client, id) {
  await client.query('DELETE FROM public.upah_totalan_projects WHERE totalan_id = $1', [id])
  await client.query('DELETE FROM public.upah_totalan_kasbon WHERE totalan_id = $1', [id])
}

async function reserveSelections(client, header, projectIds, kasbonIds) {
  await client.query(`SELECT id FROM public.upah_projects WHERE id = ANY($1::uuid[])
    AND worker_id = $2 ORDER BY id FOR NO KEY UPDATE`, [projectIds, header.worker_id])
  const { rows: projects } = await client.query(`SELECT p.id, p.project_name, ${projectTotals} AS nominal
    FROM public.upah_projects p WHERE p.id = ANY($1::uuid[]) AND p.worker_id = $2
    AND (p.status = 'SELESAI' OR p.legacy_v1_id IS NOT NULL)
    AND p.arsip_manual IS DISTINCT FROM true`, [projectIds, header.worker_id])
  const { rows: kasbon } = await client.query(`WITH remaining AS MATERIALIZED (
    SELECT * FROM purchasing_private.kasbon_remaining($2)
  ) SELECT k.id, r.remaining AS nominal FROM public.upah_kasbon_records k
    JOIN remaining r ON r.advance_id = k.kasbon_entry_id AND r.remaining > 0
    WHERE k.id = ANY($1::uuid[]) AND k.worker_id = $2 AND k.jenis = 'KASBON' AND k.tanggal <= $3::date
    ORDER BY k.id FOR NO KEY UPDATE OF k`, [kasbonIds, header.worker_id, dateFields(header).tanggal])
  if (projectIds.length !== projects.length || kasbonIds.length !== kasbon.length) throw stateError('Proyek atau kasbon tidak tersedia untuk totalan ini.')
  await releaseSelections(client, header.id)
  const byProject = new Map(projects.map(row => [row.id, row]))
  if (projectIds.length) await client.query(`INSERT INTO public.upah_totalan_projects
    (totalan_id, upah_project_id, nama_snapshot, nominal_snapshot, sort_order)
    SELECT $1, p.id, p.nama, p.nominal, p.pos - 1
    FROM unnest($2::uuid[], $3::text[], $4::numeric[]) WITH ORDINALITY AS p(id, nama, nominal, pos)`,
  [header.id, projectIds, projectIds.map(id => byProject.get(id).project_name), projectIds.map(id => byProject.get(id).nominal)])
  if (kasbonIds.length) await client.query(`INSERT INTO public.upah_totalan_kasbon (totalan_id, kasbon_record_id, nominal_snapshot)
    SELECT $1, id, nominal FROM unnest($2::uuid[], $3::numeric[]) AS k(id, nominal)`,
  [header.id, kasbon.map(row => row.id), kasbon.map(row => row.nominal)])
  const bruto = sum(projects, 'nominal'), potongan = sum(kasbon, 'nominal')
  const bersih = addDecimal(addDecimal(bruto, negate(potongan)), header.opening_adjustment)
  return { bruto, potongan, bersih, saldo: addDecimal(bersih, negate(header.bayar_aktual)) }
}

const totalans = adminApi(['GET', 'POST'], ctx => {
  if (ctx.req.method === 'GET') {
    const filters = ctx.req.query ?? {}
    return ledgerTransaction(async client => {
      const result = await ledgerPage(client, `SELECT h.*,
        ARRAY(SELECT s.upah_project_id FROM public.upah_totalan_projects s WHERE s.totalan_id = h.id
          AND s.upah_project_id IS NOT NULL ORDER BY s.sort_order, s.id) AS project_ids,
        ARRAY(SELECT s.kasbon_record_id FROM public.upah_totalan_kasbon s WHERE s.totalan_id = h.id
          AND s.kasbon_record_id IS NOT NULL ORDER BY s.id) AS kasbon_ids,
        (SELECT COALESCE(jsonb_agg(to_jsonb(s) || jsonb_build_object('nominal_snapshot', s.nominal_snapshot::text)
          ORDER BY s.id), '[]'::jsonb) FROM public.upah_totalan_kasbon s WHERE s.totalan_id = h.id) AS kasbon
        FROM public.upah_totalan h WHERE ($1::uuid IS NULL OR worker_id = $1) AND ($2::boolean IS NULL OR is_final = $2)
        ORDER BY tanggal DESC, seq DESC, id`, [idValue(filters.worker_id, 'worker_id', true),
        filters.is_final === undefined ? null : boolFilter(filters.is_final, 'is_final')], filters)
      return { ...result, items: result.items.map(dateFields) }
    })
  }
  const { worker_id, project_ids = [], kasbon_ids = [], ...fields } = readFields(ctx.body, { ...drafts, worker_id: idValue }, ['worker_id', 'tanggal'])
  return ledgerTransaction(async client => {
    await rowOf(client, 'workers', worker_id, true)
    const { rows: [{ seq }] } = await client.query('SELECT COALESCE(MAX(seq),0) + 1 AS seq FROM public.upah_totalan WHERE worker_id = $1', [worker_id])
    const header = await writeRow(client, 'upah_totalan', { nomor: `TOT-${String(seq).padStart(3, '0')}`, ...fields,
      id: requestId(ctx, 'upah_totalan'), worker_id, seq })
    const totals = await reserveSelections(client, header, project_ids, kasbon_ids)
    const after = await slip(client, await writeRow(client, 'upah_totalan', totals, header.id))
    await ledgerAudit(client, ctx, 'upah_totalan', 'create', null, after)
    return apiResult(after, 201)
  })
}, { idempotent: true })

const totalan = id => adminApi(['GET', 'PATCH', 'DELETE'], ctx => {
  id = idValue(id, 'totalan_id')
  const method = ctx.req.method
  const patch = method === 'PATCH' ? readFields(ctx.body, drafts) : null
  return ledgerTransaction(async client => {
    const header = await rowOf(client, 'upah_totalan', id)
    if (method === 'GET') return slip(client, header)
    await rowOf(client, 'workers', header.worker_id, true)
    const row = await rowOf(client, 'upah_totalan', id, true)
    if (row.is_final || row.is_legacy_history) throw stateError('Hanya totalan draf baru yang dapat diubah atau dihapus.')
    const before = await slip(client, row)
    if (method === 'DELETE') {
      await releaseSelections(client, id)
      await client.query('DELETE FROM public.upah_totalan WHERE id = $1', [id])
      await ledgerAudit(client, ctx, 'upah_totalan', 'delete', before, null)
      return { id, deleted: true }
    }
    const { project_ids = before.project_ids, kasbon_ids = before.kasbon_ids, ...fields } = patch
    const totals = await reserveSelections(client, { ...row, ...fields,
      bayar_aktual: String(fields.bayar_aktual ?? row.bayar_aktual) }, project_ids, kasbon_ids)
    const after = await slip(client, await writeRow(client, 'upah_totalan', { ...fields, ...totals, ...updated() }, id))
    await ledgerAudit(client, ctx, 'upah_totalan', 'update', before, after)
    return after
  })
}, { idempotent: true })

const finalize = id => adminApi(['POST'], ctx => {
  const { project_ids, kasbon_ids = [], carry_reason = null } = readFields(ctx.body, {
    project_ids: (v, k) => idList(v, k, true), kasbon_ids: idList, carry_reason: nullableText,
  }, ['project_ids'])
  return atomicWrite(ctx, 'rpc_finalize_upah_totalan', { totalan_id: idValue(id, 'totalan_id'), project_ids, kasbon_ids, carry_reason })
}, { atomicRpc: true })

const adjustmentStatuses = ['ACTIVE', 'CONSUMED', 'REVERSED']
const adjustments = adminApi(['GET', 'POST'], ctx => {
  const rpc = 'rpc_write_upah_penyesuaian'
  if (ctx.req.method === 'GET') {
    const filters = ctx.req.query ?? {}
    return ledgerTransaction(client => ledgerPage(client, `SELECT * FROM public.upah_penyesuaian
      WHERE ($1::uuid IS NULL OR worker_id = $1) AND ($2::text IS NULL OR status = $2) ORDER BY tanggal DESC, id`, [
      idValue(filters.worker_id, 'worker_id', true), filters.status === undefined ? null : enumValue(filters.status, adjustmentStatuses, 'status'),
    ], filters).then(result => ({ ...result, items: result.items.map(dateFields) })))
  }
  const fields = readFields(ctx.body, { action: (v, k) => enumValue(v, ['create'], k), worker_id: idValue, source_totalan_id: idValue, tipe: requiredText,
    nominal: signedAmount, alasan: requiredText, tanggal: (v, k) => dateValue(v, k, true) },
  ['source_totalan_id', 'tipe', 'nominal', 'alasan'])
  if (addDecimal(fields.nominal, '0') === '0') throw invalid('nominal tidak boleh nol.')
  return atomicWrite(ctx, rpc, { ...fields, action: 'create' })
}, { atomicRpc: true })

const reverseAdjustment = id => adminApi(['DELETE'], ctx => atomicWrite(ctx, 'rpc_write_upah_penyesuaian', {
  id: idValue(id, 'id'), action: 'reverse',
}, 200), { atomicRpc: true })

// Book balances use the remaining principal, including settlements from /kasbon.
export const kasbonRemaining = `remaining AS MATERIALIZED (
  SELECT w.worker_id, r.advance_id, r.remaining
  FROM (SELECT DISTINCT worker_id FROM public.upah_kasbon_records
    WHERE ($1::uuid IS NULL OR worker_id = $1) AND jenis = 'KASBON' AND kasbon_entry_id IS NOT NULL) w
  CROSS JOIN LATERAL purchasing_private.kasbon_remaining(w.worker_id) r
)`
export const kasbonAllocation = `LEFT JOIN public.upah_totalan_kasbon s ON s.kasbon_record_id = k.id
  LEFT JOIN public.upah_totalan h ON h.id = s.totalan_id
  LEFT JOIN remaining r ON r.worker_id = k.worker_id AND r.advance_id = k.kasbon_entry_id`
export const kasbonNotFinal = `k.jenis = 'KASBON' AND r.remaining > 0 AND h.is_final IS DISTINCT FROM true`
export const kasbonUnallocated = `${kasbonNotFinal} AND s.totalan_id IS NULL`

const summary = adminApi(['GET'], ({ req }) => {
  const id = idValue(req.query?.worker_id, 'worker_id')
  return ledgerTransaction(async client => {
    const { rows: [row] } = await client.query(`WITH ${kasbonRemaining}, wages AS (
      SELECT COUNT(*)::integer AS project_count, COALESCE(SUM(${projectTotals}), 0) AS pekerjaan
      FROM public.upah_projects p ${projectAllocation}
      WHERE p.worker_id = $1 AND p.arsip_manual IS DISTINCT FROM true AND h.is_final IS DISTINCT FROM true
    ), kasbon AS (
      SELECT COUNT(*) FILTER (WHERE ${kasbonNotFinal})::integer AS kasbon_count,
        COALESCE(SUM(r.remaining) FILTER (WHERE ${kasbonUnallocated}), 0) AS unallocated_balance,
        COALESCE(SUM(r.remaining) FILTER (WHERE ${kasbonNotFinal}), 0) AS final_only_balance
      FROM public.upah_kasbon_records k ${kasbonAllocation} WHERE k.worker_id = $1
    ), adjustments AS (
      SELECT COALESCE(SUM(nominal), 0) AS penyesuaian FROM public.upah_penyesuaian WHERE worker_id = $1 AND status = 'ACTIVE'
    ), settlement AS (
      SELECT COALESCE(SUM(opening_adjustment - bayar_aktual - carried_residual), 0) AS draft_settlement
      FROM public.upah_totalan WHERE worker_id = $1 AND NOT is_final
    ) SELECT w.id AS worker_id, w.full_name AS worker_name, w.code, w.unit, wages.*, kasbon.*, adjustments.*, settlement.*,
        pekerjaan + penyesuaian AS upah_berjalan, final_only_balance AS kasbon_belum_terpotong,
        pekerjaan + penyesuaian - final_only_balance + draft_settlement AS saldo_bersih
      FROM public.workers w CROSS JOIN wages CROSS JOIN kasbon CROSS JOIN adjustments CROSS JOIN settlement WHERE w.id = $1`, [id])
    if (!row) throw notFound()
    return row
  })
})

const subroutes = new Map([
  ['workers', { collection: workers, detail: editWorker }], ['projects', projects], ['items', items],
  ['totalan', { collection: totalans, detail: totalan }], ['penyesuaian', { collection: adjustments, detail: reverseAdjustment }],
  ['summary', { collection: summary }],
])

export default function upah(req, res, segments) {
  if (!segments.length) return entries(req, res)
  const route = subroutes.get(segments[0])
  if (segments.length === 1 && route) return route.collection(req, res)
  if (segments.length === 2 && route?.detail) return route.detail(segments[1])(req, res)
  if (segments.length === 3 && segments[0] === 'totalan' && segments[2] === 'finalize') return finalize(segments[1])(req, res)
  return routeNotFound(res)
}
