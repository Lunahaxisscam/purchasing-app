import { ApiError, withApi } from '../index.js'
import { dateValue, idValue, invalid } from '../validate.js'

const roles = ['admin', 'operator']
const modules = new Set(['projects', 'vendors', 'materials', 'requests', 'receivings', 'handovers'])
const queryKeys = new Set(['module', 'actor_id', 'from', 'to', 'cursor', 'limit'])
const maxAuditId = 9223372036854775807n

export function createOpsChangeLog(getClient) {
  return withApi({ methods: ['GET'], roles, getClient }, async ({ req, db, actor }) => {
    // The generic V2 guard also admits the full-access business token. This is a human audit reader.
    if (actor.actorType !== 'human' || !roles.includes(actor.role)) {
      throw new ApiError(403, 'FORBIDDEN', 'Log Perubahan tersedia untuk Admin dan Operator.')
    }
    const { route: _route, ...query } = req.query ?? {}
    const { module, actor_id: actorId, from, to, cursor, limit = '50' } = query
    if (Object.keys(query).some(key => !queryKeys.has(key)) || (module !== undefined && !modules.has(module))) {
      throw invalid('Filter Log Perubahan tidak dikenal.')
    }
    const fromDate = dateValue(from, 'from')
    const toDate = dateValue(to, 'to')
    if (fromDate && toDate && fromDate > toDate) throw invalid('Tanggal akhir harus sama dengan atau setelah tanggal awal.')
    if (cursor !== undefined && (typeof cursor !== 'string' || !/^[1-9]\d{0,18}$/.test(cursor) || BigInt(cursor) > maxAuditId)) {
      throw invalid('cursor harus berasal dari halaman log sebelumnya.')
    }
    if (typeof limit !== 'string' || !/^(?:[1-9]\d?|100)$/.test(limit)) throw invalid('limit harus 1–100.')

    const { data, error } = await db.rpc('rpc_ops_change_log', {
      p_role: actor.role, p_module: module ?? null, p_actor: idValue(actorId, 'actor_id', true),
      p_from: fromDate, p_to: toDate, p_cursor: cursor ?? null, p_limit: Number(limit),
    })
    if (error || !data) throw new ApiError(503, 'OPS_CHANGE_LOG_UNAVAILABLE', 'Log Perubahan tidak dapat dimuat.')
    return data
  })
}
