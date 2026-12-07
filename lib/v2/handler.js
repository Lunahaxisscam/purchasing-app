import { randomUUID } from 'node:crypto'
import { parseBody as parseNextBody } from 'next/dist/server/api-utils/node/parse-body.js'
import { authenticate } from './auth.js'
import { claimIdempotency, getIdempotencyKey, hashRequest, releaseIdempotency, saveIdempotency } from './idempotency.js'
import { ApiError, getServerClient } from './supabase.js'

const resultTag = Symbol('apiResult')
const readMethods = new Set(['GET', 'HEAD', 'OPTIONS'])
const requestIds = new WeakMap()
const limitedMethods = new Set(['POST', 'PATCH', 'DELETE'])
const writeWindowMs = 60_000
const writesByActor = new Map()
let nextWriteSweep = 0

function checkWriteRate(method, actor, res) {
  if (!limitedMethods.has(method)) return
  const configured = Number(process.env.V2_WRITE_RATE_LIMIT?.trim() || 60)
  const limit = Number.isSafeInteger(configured) && configured >= 0 ? configured : 60
  if (limit === 0) return

  const now = Date.now()
  const cutoff = now - writeWindowMs
  if (now >= nextWriteSweep) {
    for (const [key, timestamps] of writesByActor) {
      if (timestamps.at(-1) <= cutoff) writesByActor.delete(key)
    }
    nextWriteSweep = now + writeWindowMs
  }

  const key = `${actor.actorType}:${actor.actorId}`
  const timestamps = writesByActor.get(key) ?? []
  let expired = 0
  while (expired < timestamps.length && timestamps[expired] <= cutoff) expired++
  if (expired) timestamps.splice(0, expired)
  if (timestamps.length >= limit) {
    const retryAfter = Math.ceil((timestamps[timestamps.length - limit] - cutoff) / 1000)
    res.setHeader('Retry-After', String(retryAfter))
    throw new ApiError(429, 'RATE_LIMITED', 'Terlalu banyak permintaan tulis. Coba lagi setelah Retry-After.')
  }
  timestamps.push(now)
  writesByActor.set(key, timestamps)
}

export function startApiRequest(req, res) {
  let requestId = requestIds.get(req)
  if (!requestId) {
    requestId = randomUUID()
    requestIds.set(req, requestId)
  }
  res.setHeader('X-Request-Id', requestId)
  return requestId
}

export function apiResponseBody(requestId, status, body) {
  if (status >= 500) {
    console.error(`[api/v2] request_id=${requestId} status=${status} code=${body.error?.code ?? 'INTERNAL_ERROR'}`)
  }
  return { ...body, request_id: requestId }
}

const invalidJson = () => new ApiError(400, 'INVALID_JSON', 'Body harus berupa JSON yang valid.', [
  { field: 'body', issue: 'JSON tidak valid.' },
])

async function readBody(req) {
  // Keep Next's parser and size limit inside the API error envelope.
  if (req.body === undefined && typeof req[Symbol.asyncIterator] === 'function') {
    try {
      req.body = await parseNextBody(req, '1mb')
    } catch (error) {
      if (error.statusCode === 413) throw new ApiError(413, 'BODY_TOO_LARGE', 'Body melebihi batas 1 MB.')
      if (error.statusCode !== 400) throw error
      if (error.message === 'Invalid JSON') throw invalidJson()
      throw new ApiError(400, 'INVALID_BODY', 'Body tidak dapat dibaca.')
    }
  }
  return parseBody(req)
}

export function parseBody(req) {
  let body = req.body
  if (body == null || body === '') return {}
  if (Buffer.isBuffer(body)) body = body.toString('utf8')
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      throw invalidJson()
    }
  }
  if (!body || Object.getPrototypeOf(body) !== Object.prototype) {
    throw new ApiError(400, 'INVALID_BODY', 'Body harus berupa objek JSON.', [{ field: 'body', issue: 'Objek JSON diperlukan.' }])
  }
  return body
}

// Return plain data for HTTP 200, or apiResult(data, 201) for a different success status.
export function apiResult(data, status = 200) {
  if (!Number.isInteger(status) || status < 200 || status >= 300 || [204, 205].includes(status)) {
    throw new RangeError('Expected a 2xx status that permits a JSON body')
  }
  return { [resultTag]: true, status, data }
}

function errorResponse(error) {
  const known = error instanceof ApiError
  return {
    status: known ? error.status : 500,
    body: { ok: false, data: null, error: known ? {
      code: error.code, message: error.message, ...(error.details !== undefined && { details: error.details }),
    } : { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan internal.' } },
  }
}

// On writes, atomicRpc requires a key but leaves claim, mutation, audit, and replay to one RPC.
// A selector can choose the RPC path after authentication and body parsing, before either path claims the key.
// Non-RPC idempotent writes must be safe to repeat after lease expiry. fn returns data, not a response.
// Write authorization precedes any replay; response projection uses the current actor on both paths.
export function withApi({ methods, roles = ['admin', 'operator'], idempotent = false,
  atomicRpc = false, humanAdminOnly = false, authorizeWrite, present, getClient = getServerClient }, fn) {
  return async function handler(req, res) {
    const requestId = startApiRequest(req, res)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const send = ({ status, body }, actor) => {
      if (present && body.ok) body = { ...body, data: present(body.data, actor) }
      return res.status(status).json(apiResponseBody(requestId, status, body))
    }

    try {
      if (!methods.includes(req.method)) {
        res.setHeader('Allow', methods.join(', '))
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Metode tidak diizinkan.')
      }
      const db = getClient()
      const actor = await authenticate(req, db)
      if (humanAdminOnly && (actor.actorType !== 'human' || actor.role !== 'admin')) {
        throw new ApiError(403, 'FORBIDDEN', 'Tindakan ini khusus admin manusia.')
      }
      if (!humanAdminOnly && actor.role !== 'bakpau_full' && !roles.includes(actor.role)) {
        throw new ApiError(403, 'FORBIDDEN', 'Peran tidak memiliki izin untuk tindakan ini.')
      }

      checkWriteRate(req.method, actor, res)
      const isWrite = !readMethods.has(req.method)
      const body = isWrite ? await readBody(req) : undefined
      if (isWrite) authorizeWrite?.(body, actor)
      const useRpc = isWrite && (typeof atomicRpc === 'function' ? await atomicRpc({ req, body }) : atomicRpc)
      const rpcArgs = useRpc
        ? { idempotencyKey: getIdempotencyKey(req), requestHash: hashRequest(req, body) }
        : null
      const claim = !useRpc && idempotent && isWrite ? await claimIdempotency(db, req, actor, body) : null
      if (claim?.replay) return send(claim.replay, actor)

      let response
      try {
        const result = await fn({ req, db, actor, body, ...rpcArgs })
        const custom = result?.[resultTag]
        response = {
          status: custom ? result.status : 200,
          body: { ok: true, data: (custom ? result.data : result) ?? null, error: null },
        }
      } catch (error) {
        response = errorResponse(error)
      }
      if (claim) {
        const retryable = response.status >= 500 || response.status === 429
        try {
          if (retryable) await releaseIdempotency(db, claim)
          else await saveIdempotency(db, claim, response)
        } catch {
          console.warn(`[api/v2] request_id=${requestId} idempotency=${retryable ? 'release_failed' : 'save_failed'}`)
        }
      }
      return send(response, actor)
    } catch (error) {
      return send(errorResponse(error))
    }
  }
}
