import { ApiError, apiResult, withApi } from '../index.js'

const table = 'api_tokens'
const metadataFields = ['id', 'name', 'scope', 'revoked_at', 'last_used_at', 'created_by', 'created_at']
const fields = metadataFields.join(', ')
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)

function metadata(row) {
  return Object.fromEntries(metadataFields.map(field => [field, row[field]]))
}

function dataOf({ data, error }) {
  if (!error) return data
  if (error.code === 'P0002') throw new ApiError(404, 'NOT_FOUND', 'Token tidak ditemukan.')
  if (error.code === '42501') throw new ApiError(403, 'FORBIDDEN', 'Pengelolaan token khusus admin manusia.')
  if (error.code === '55P03') throw new ApiError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Permintaan sedang diproses.')
  if (error.code === '23505') {
    if (error.message === 'Idempotency key belongs to a different request') {
      throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah digunakan untuk permintaan berbeda.')
    }
    throw new ApiError(409, 'CONFLICT', 'Rotasi token bertabrakan dengan perubahan lain.')
  }
  throw new ApiError(503, 'API_TOKENS_UNAVAILABLE', 'Data token tidak dapat diakses.')
}

const list = withApi({ methods: ['GET'], humanAdminOnly: true }, async ({ req, db }) => {
  const { limit = '50', cursor = '0' } = req.query ?? {}
  const size = Number(limit), offset = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || size < 1 || size > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(offset + size)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  const rows = dataOf(await db.from(table).select(fields).order('created_at', { ascending: false })
    .order('id', { ascending: false }).range(offset, offset + size))
  return { items: rows.slice(0, size).map(metadata), next_cursor: rows.length > size ? String(offset + size) : null }
})

const rotate = withApi({ methods: ['POST'], humanAdminOnly: true, atomicRpc: true }, async ({ db, actor, body, idempotencyKey, requestHash }) => {
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.includes('\0')) throw invalid('name wajib diisi.')
  // The RPC generates and hashes the secret. Its replay result excludes the secret.
  const data = dataOf(await db.rpc('rpc_rotate_api_token', {
    p_actor_type: actor.actorType,
    p_actor_id: actor.actorId,
    p_actor_label: actor.actorLabel,
    p_request_key: idempotencyKey,
    p_payload: { name: body.name.trim(), request_hash: requestHash },
  }))
  return apiResult(typeof data.token === 'string' ? { ...metadata(data), token: data.token } : metadata(data), 201)
})

function revoke(id) {
  return withApi({ methods: ['POST'], humanAdminOnly: true, atomicRpc: true }, async ({ db, actor, idempotencyKey, requestHash }) => {
    if (typeof id !== 'string' || !uuid.test(id)) throw invalid('ID token harus berupa UUID.')
    const data = dataOf(await db.rpc('rpc_revoke_api_token', {
      p_actor_type: actor.actorType,
      p_actor_id: actor.actorId,
      p_actor_label: actor.actorLabel,
      p_request_key: idempotencyKey,
      p_payload: { token_id: id.toLowerCase(), request_hash: requestHash },
    }))
    return metadata(data)
  })
}

export default function apiTokens(req, res, segments) {
  if (!segments.length) return (req.method === 'POST' ? rotate : list)(req, res)
  if (segments.length === 1 && segments[0] === 'rotate') return rotate(req, res)
  if (segments.length === 2 && segments[1] === 'revoke') return revoke(segments[0])(req, res)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
}
