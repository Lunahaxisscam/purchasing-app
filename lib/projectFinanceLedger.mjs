import pg from 'pg'

const { Pool } = pg
const KINDS = new Set(['revenue', 'material', 'labor_estimate', 'labor', 'other'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID = /^[1-9]\d{0,18}$/
const MAX_ID = 9223372036854775807n
const PAGE_SIZE = 25
let pool

export const validProjectFinanceUuid = value => typeof value === 'string' && UUID.test(value)
export const validLedgerId = value => typeof value === 'string' && ID.test(value) && BigInt(value) <= MAX_ID

export class LedgerError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function projectFinancePool(env) {
  const connectionString = env.PROJECT_FINANCE_DATABASE_URL
  if (!connectionString) throw new LedgerError(503, 'Database khusus Project Finance belum dikonfigurasi.')
  const url = new URL(connectionString)
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname ||
      [...url.searchParams.keys()].some(key => key.toLowerCase().startsWith('ssl'))) {
    throw new LedgerError(503, 'Konfigurasi koneksi Project Finance tidak valid.')
  }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (!pool) {
    pool = new Pool({ connectionString, ssl: !(local && env.NODE_ENV !== 'production'),
      max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 5000, query_timeout: 8000, allowExitOnIdle: true })
    pool.on('error', error => console.error('project_finance_idle_connection', error.code || error.name))
  }
  return pool
}

const text = (value, max) => typeof value === 'string' && !value.includes('\u0000') && value.trim().length <= max ? value.trim() : ''
const amountValid = value => Number.isSafeInteger(value) && value > 0 && value <= 999999999999999
function validDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function parseLedgerMutation(body) {
  if (!body || !validProjectFinanceUuid(body.projectId) || !validProjectFinanceUuid(body.requestId)) {
    throw new LedgerError(422, 'Proyek atau ID pencatatan tidak valid.')
  }
  const { projectId, requestId } = body
  const description = text(body.description, 300)
  if (!description) throw new LedgerError(422, 'Isi keterangan atau alasan pembatalan (maks. 300 karakter).')
  if (body.action === 'reverse' && validLedgerId(body.entryId)) return { projectId, requestId, description, entryId: body.entryId }
  const reference = text(body.reference, 100)
  if (body.action !== 'record' || !KINDS.has(body.kind) || !validDate(body.entryDate) || !reference || !amountValid(body.amount)) {
    throw new LedgerError(422, 'Periksa kategori, tanggal, referensi, dan nominal Rupiah bulat positif.')
  }
  return { projectId, requestId, kind: body.kind, entryDate: body.entryDate, amount: body.amount, reference, description }
}

const RETURN_FIELDS = `id::text, kind, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, amount::text,
  reference, description, actor_id, recorded_at, reverses_id::text`

export async function readProjectLedger(db, projectId, before = null) {
  const { rows: [data] } = await db.query(`
    SELECT to_char(s.starts_on, 'YYYY-MM-DD') AS "startsOn",
      to_char(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS today,
      COALESCE((SELECT json_object_agg(a.kind, a.total) FROM (
        SELECT kind, sum(CASE WHEN reverses_id IS NULL THEN amount ELSE -amount END)::text AS total
        FROM project_finance.entries WHERE project_id = $1 GROUP BY kind
      ) a), '{}'::json) AS totals,
      COALESCE((SELECT json_agg(p ORDER BY p.id::bigint DESC) FROM (
        SELECT ${RETURN_FIELDS}, EXISTS (SELECT 1 FROM project_finance.entries r WHERE r.reverses_id = e.id) AS reversed
        FROM project_finance.entries e WHERE project_id = $1 AND ($2::bigint IS NULL OR e.id < $2)
        ORDER BY e.id DESC LIMIT $3
      ) p), '[]'::json) AS entries
    FROM project_finance.settings s WHERE s.singleton`, [projectId, before, PAGE_SIZE + 1])
  if (!data) throw new LedgerError(503, 'Tanggal mulai Project Finance belum dikonfigurasi.')
  const entries = data.entries.slice(0, PAGE_SIZE)
  return { ...data, entries, nextBefore: data.entries.length > PAGE_SIZE ? entries[entries.length - 1].id : null }
}

export async function appendProjectLedger(db, input, actorId) {
  const values = [input.projectId, input.requestId, actorId, input.description]
  const previous = async () => {
    const { rows: [entry] } = await db.query(`SELECT project_id, ${RETURN_FIELDS}
      FROM project_finance.entries WHERE request_id = $1`, [input.requestId])
    if (!entry) return null
    if (entry.project_id !== input.projectId.toLowerCase() || entry.actor_id !== actorId.toLowerCase() || entry.description !== input.description ||
        (input.entryId ? entry.reverses_id !== input.entryId : entry.reverses_id !== null || entry.entry_date !== input.entryDate ||
          entry.kind !== input.kind || entry.reference !== input.reference || entry.amount !== String(input.amount))) {
      throw new LedgerError(409, 'ID pencatatan sudah dipakai untuk data lain.')
    }
    return { id: entry.id, replay: true }
  }

  const sql = input.entryId ? `
    INSERT INTO project_finance.entries (project_id, request_id, actor_id, description, kind, entry_date, amount, reference, reverses_id)
    SELECT $1, $2, $3, $4, e.kind, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date, e.amount, e.reference, e.id
    FROM project_finance.entries e CROSS JOIN project_finance.settings s
    WHERE e.project_id = $1 AND e.id = $5 AND e.reverses_id IS NULL AND s.singleton
      AND (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date >= s.starts_on
    ON CONFLICT DO NOTHING RETURNING id::text` : `
    INSERT INTO project_finance.entries (project_id, request_id, actor_id, description, kind, entry_date, amount, reference)
    SELECT $1, $2, $3, $4, $5, $6::date, $7, $8 FROM project_finance.settings s
    WHERE s.singleton AND $6::date BETWEEN s.starts_on AND (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jakarta')::date
    ON CONFLICT DO NOTHING RETURNING id::text`

  const { rows: [entry] } = await db.query(sql, values.concat(input.entryId || [input.kind, input.entryDate, input.amount, input.reference]))
  if (entry) return { id: entry.id, replay: false }
  const replay = await previous()
  if (replay) return replay
  if (input.entryId) throw new LedgerError(409, 'Entri tidak tersedia untuk dibatalkan atau sudah dibatalkan.')
  throw new LedgerError(422, 'Tanggal harus antara tanggal mulai pencatatan dan hari ini.')
}
