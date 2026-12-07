import { createHash } from 'node:crypto'
import { ApiError, getHeader } from './supabase.js'

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
}

// Body is parsed JSON. Array order and repeated query-parameter order are significant.
export function hashRequest(req, body = req.body) {
  const url = new URL(req.url, 'http://localhost')
  url.searchParams.sort()
  const payload = canonicalJson([req.method, url.pathname, url.searchParams.toString(), body ?? null])
  return createHash('sha256').update(payload).digest('hex')
}

const CLAIM_TTL_MS = 120_000
const inProgress = () => new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Hasil permintaan dengan Idempotency-Key ini belum tersedia.')
const unavailable = () => new ApiError(503, 'IDEMPOTENCY_UNAVAILABLE', 'Penyimpanan Idempotency-Key tidak tersedia.')

function keyQuery(query, key) {
  return query.eq('actor_type', key.actor_type).eq('actor_id', key.actor_id).eq('request_key', key.request_key)
}

function pendingClaim(query, { key, requestHash, claimedAt }) {
  return keyQuery(query, key).eq('request_hash', requestHash)
    .eq('updated_at', claimedAt).is('response_status', null)
}

export async function releaseIdempotency(db, claim) {
  const { error } = await pendingClaim(db.from('idempotency_keys').delete(), claim)
  if (error) throw unavailable()
}

export function getIdempotencyKey(req) {
  const requestKey = getHeader(req, 'Idempotency-Key')?.trim()
  if (!requestKey || !/^[!-~]{1,255}$/.test(requestKey) || requestKey.includes(',')) {
    throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', 'Kirim Idempotency-Key yang valid (1–255 karakter tanpa spasi atau koma).')
  }
  return requestKey
}

export async function claimIdempotency(db, req, actor, body) {
  const key = { actor_type: actor.actorType, actor_id: actor.actorId, request_key: getIdempotencyKey(req) }
  const requestHash = hashRequest(req, body)
  // The primary key reserves the request before any business writes can run.
  const { data, error } = await db.from('idempotency_keys').insert({ ...key, request_hash: requestHash })
    .select('updated_at').single()
  if (!error) return { key, requestHash, claimedAt: data.updated_at }
  if (error.code !== '23505') throw unavailable()

  const existing = await keyQuery(db.from('idempotency_keys')
    .select('request_hash, response_status, response_body, updated_at'), key).maybeSingle()
  if (existing.error || !existing.data) throw unavailable()
  if (existing.data.request_hash !== requestHash) {
    throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah dipakai untuk permintaan yang berbeda.')
  }
  if (existing.data.response_status !== null) {
    return { replay: { status: existing.data.response_status, body: existing.data.response_body } }
  }

  const now = Date.now()
  const previousClaim = existing.data.updated_at
  const age = now - Date.parse(previousClaim)
  if (!Number.isFinite(age)) throw unavailable()
  if (age < CLAIM_TTL_MS) throw inProgress()

  // Compare-and-set the lease; only one retry can take over an expired pending claim.
  const claimedAt = new Date(now).toISOString()
  const query = db.from('idempotency_keys').update({ updated_at: claimedAt })
  const renewed = await keyQuery(query, key).eq('request_hash', requestHash)
    .eq('updated_at', previousClaim).is('response_status', null).select('updated_at').maybeSingle()
  if (renewed.error) throw unavailable()
  if (!renewed.data) throw inProgress()
  return { key, requestHash, claimedAt: renewed.data.updated_at }
}

export async function saveIdempotency(db, claim, { status, body }) {
  const query = db.from('idempotency_keys').update({
    response_status: status, response_body: body, updated_at: new Date().toISOString(),
  })
  const { data, error } = await pendingClaim(query, claim).select('request_key').maybeSingle()
  if (error || !data) throw unavailable()
}
