import { randomBytes } from 'node:crypto'
import { API_REASON, parseRevoked, parseTokenConfig, sha256Hex, timingSafeEqualStr } from './apiAuth.js'

export const MANAGED_KEYS_TABLE = 'purchasing_api_keys'
export const isManagedId = id => typeof id === 'string' && /^mng[0-9a-f]{24}$/.test(id)
const TOKEN_PATTERN = /^Bearer\s+bpk\.(mng[0-9a-f]{24})\.([A-Za-z0-9_-]{43})$/i

export function generateManagedKey() {
  const keyId = `mng${randomBytes(12).toString('hex')}`
  const secret = randomBytes(32).toString('base64url')
  return { keyId, secretHash: sha256Hex(secret), token: `bpk.${keyId}.${secret}` }
}

// null means the request still belongs to the existing env-token verifier.
export async function verifyManagedKey(headers, env, getClient) {
  const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  const match = typeof header === 'string' && header.trim().match(TOKEN_PATTERN)
  if (!match) return null
  const [, keyId, secret] = match
  if (!isManagedId(keyId) || parseTokenConfig(env).entries.has(keyId)) return null
  const invalid = { ok: false, status: 401, reason: API_REASON.INVALID_TOKEN, error: 'Token API tidak sah.' }
  if (parseRevoked(env).has(keyId)) return invalid
  const unavailable = { ok: false, status: 503, error: 'Penyimpanan token API tidak tersedia.' }
  try {
    const db = getClient()
    if (!db) return unavailable
    const { data, error } = await db.from(MANAGED_KEYS_TABLE).select('secret_hash,grants,revoked_at').eq('key_id', keyId).maybeSingle()
    if (error) return unavailable
    if (!data || data.revoked_at || !timingSafeEqualStr(sha256Hex(secret), data.secret_hash)) return invalid
    return { ok: true, keyId, scopes: data.grants, managed: true }
  } catch {
    return unavailable
  }
}
