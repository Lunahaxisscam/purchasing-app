import { createClient } from '@supabase/supabase-js'

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    if (details !== undefined) this.details = details
  }
}

let serverClient

export function getServerClient() {
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env
  if (!url || !key) {
    throw new ApiError(503, 'SUPABASE_UNAVAILABLE', 'Penyimpanan belum dikonfigurasi.')
  }
  return serverClient ??= createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

export function getHeader(req, name) {
  const headers = req.headers ?? {}
  const names = Object.keys(headers).filter(key => key.toLowerCase() === name.toLowerCase())
  if (names.length > 1 || (names.length === 1 && typeof headers[names[0]] !== 'string')) {
    throw new ApiError(400, 'INVALID_HEADER', `Header ${name} harus berisi satu nilai.`)
  }
  return names.length ? headers[names[0]] : null
}

export function getBearerToken(req) {
  return /^Bearer[ \t]+([^\s,]+)$/i.exec(getHeader(req, 'Authorization')?.trim() ?? '')?.[1] ?? null
}

export async function verifyUserSession(req, db = getServerClient(), jwt = getBearerToken(req)) {
  const invalidSession = () => new ApiError(401, 'INVALID_SESSION', 'Sesi tidak valid. Silakan masuk ulang.')
  if (!jwt) throw invalidSession()

  const { data, error } = await db.auth.getUser(jwt)
  if (error) {
    if (error.name === 'AuthSessionMissingError' || [400, 401, 403, 422].includes(error.status)) {
      throw invalidSession()
    }
    throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Verifikasi sesi tidak tersedia.')
  }
  if (!data?.user?.id) throw invalidSession()

  const { data: profile, error: profileError } = await db.from('profiles')
    .select('id, role, full_name, is_active').eq('id', data.user.id).maybeSingle()
  if (profileError) throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Verifikasi profil tidak tersedia.')
  if (profile?.is_active !== true || !['admin', 'operator'].includes(profile.role)) {
    throw new ApiError(403, 'PROFILE_FORBIDDEN', 'Profil tidak aktif atau tidak memiliki akses.')
  }
  return profile
}
