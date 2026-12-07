import { createHash } from 'node:crypto'
import { getIdempotencyKey } from './idempotency.js'

// Preserve the UUID for existing keys, including after an HTTP claim expires.
export function deterministicId(table, req, actor) {
  const bytes = createHash('sha256').update(JSON.stringify([
    table, actor.actorType, actor.actorId, getIdempotencyKey(req),
  ])).digest()
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex', 0, 16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
