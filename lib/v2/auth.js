import { createHash } from 'node:crypto'
import { ApiError, getBearerToken, getHeader, getServerClient, verifyUserSession } from './supabase.js'

const looksLikeJwt = token => /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(token)
const lastTouchById = new Map()
const touchIntervalMs = 60_000

async function touchBakpauToken(db, id) {
  const now = Date.now()
  if (now - (lastTouchById.get(id) ?? -Infinity) <= touchIntervalMs) return
  // Keep timestamps only for tokens touched in this window, including during rotation.
  for (const [tokenId, touchedAt] of lastTouchById) {
    if (now - touchedAt > touchIntervalMs) lastTouchById.delete(tokenId)
  }
  lastTouchById.set(id, now)
  try {
    await db.from('api_tokens').update({ last_used_at: new Date(now).toISOString() })
      .eq('id', id).is('revoked_at', null)
  } catch {
    // Usage telemetry must never block authentication.
  }
}

async function findBakpau(db, token) {
  const hash = createHash('sha256').update(token).digest('hex')
  const { data, error } = await db.from('api_tokens').select('id, name')
    .eq('token_hash', hash).eq('scope', 'full_access').is('revoked_at', null).maybeSingle()
  if (error) throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Verifikasi token tidak tersedia.')
  if (data) await touchBakpauToken(db, data.id)
  return data && { actorType: 'ai_agent', actorId: data.id, actorLabel: data.name, role: 'bakpau_full' }
}

export async function authenticate(req, db) {
  const explicit = getHeader(req, 'x-bakpau-token')
  const invalidToken = () => new ApiError(401, 'INVALID_TOKEN', 'Token Bakpau tidak valid.')
  if (explicit !== null) {
    const token = explicit.trim()
    if (!token || /[\s,]/.test(token)) throw invalidToken()
    if (getHeader(req, 'Authorization') !== null) {
      throw new ApiError(400, 'AMBIGUOUS_CREDENTIALS', 'Kirim hanya satu header autentikasi.')
    }
    const actor = await findBakpau(db ?? getServerClient(), token)
    if (!actor) throw invalidToken()
    return actor
  }

  const bearer = getBearerToken(req)
  if (!bearer) throw new ApiError(401, 'AUTH_REQUIRED', 'Sesi atau token Bakpau diperlukan.')
  db ??= getServerClient()
  if (!looksLikeJwt(bearer)) {
    const actor = await findBakpau(db, bearer)
    if (!actor) throw invalidToken()
    return actor
  }
  try {
    const profile = await verifyUserSession(req, db, bearer)
    return { actorType: 'human', actorId: profile.id, actorLabel: profile.full_name, role: profile.role }
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401 || error.code !== 'INVALID_SESSION') throw error
    // Legacy Bakpau tokens can resemble a JWT. Only retry after a rejected session.
    const actor = await findBakpau(db, bearer)
    if (!actor) throw error
    return actor
  }
}
