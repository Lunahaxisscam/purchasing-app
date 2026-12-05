import { ApiError, getServerClient } from './supabase.js'

export async function writeAuditLog({ actor, action, tableName, recordId, beforeData = null, afterData = null }, db) {
  if (typeof recordId !== 'string' || !recordId.trim()) {
    throw new ApiError(400, 'INVALID_RECORD_ID', 'recordId harus berupa string yang tidak kosong.')
  }
  db ??= getServerClient()
  const { error } = await db.from('audit_logs').insert({
    actor_type: actor.actorType,
    actor_id: actor.actorId,
    actor_label: actor.actorLabel,
    action,
    table_name: tableName,
    record_id: recordId,
    before_data: beforeData,
    after_data: afterData,
  })
  if (error) throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'Log audit tidak dapat disimpan.')
}
