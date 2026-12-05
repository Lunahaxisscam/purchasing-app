import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
const wibFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' })

let cachedClient = null

export function todayWib(date = new Date()) {
  return wibFormatter.format(date)
}

export function getSupabaseClient() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return null
  if (!cachedClient) {
    cachedClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    })
  }
  return cachedClient
}

export function isAuthConfigured() {
  return Boolean(getSupabaseClient())
}

export function normalizeRole(role) {
  const value = String(role || '').toLowerCase().trim()
  if (value === 'admin' || value === 'operator') return value
  return null
}

export function defaultRouteForRole(role) {
  const norm = normalizeRole(role)
  if (norm === 'admin') return '/admin'
  if (norm === 'operator') return '/ops'
  return '/login'
}

export async function loadActiveProfile(client, userId) {
  if (!client || !userId) {
    return { id: null, role: null, fullName: '', isActive: false, error: 'Sesi pengguna tidak ditemukan.' }
  }
  try {
    const { data, error } = await client
      .from('profiles')
      .select('id, role, full_name, is_active')
      .eq('id', userId)
      .maybeSingle()

    if (error) {
      return { id: userId, role: null, fullName: '', isActive: false, error: 'Gagal memuat profil pengguna.' }
    }
    const role = data?.is_active === true ? normalizeRole(data.role) : null
    if (!role) {
      return {
        id: userId, role: null, fullName: data?.full_name || '', isActive: false,
        error: 'Akun tidak aktif atau tidak memiliki akses modul.'
      }
    }
    return { id: data.id, role, fullName: data.full_name || '', isActive: true, error: '' }
  } catch {
    return { id: userId, role: null, fullName: '', isActive: false, error: 'Koneksi terputus saat memuat profil.' }
  }
}

export async function getSessionContext() {
  const client = getSupabaseClient()
  if (!client) {
    return {
      configured: false, authenticated: false, session: null, user: null,
      profile: null, role: null, accessToken: null, error: 'Konfigurasi Supabase belum tersedia.'
    }
  }
  try {
    const { data, error } = await client.auth.getSession()
    const session = !error ? data?.session || null : null
    if (!session?.user?.id) {
      return {
        configured: true, authenticated: false, session: null, user: null,
        profile: null, role: null, accessToken: null, error: error?.message || ''
      }
    }
    const profile = await loadActiveProfile(client, session.user.id)
    return {
      configured: true, authenticated: Boolean(profile.role), session, user: session.user,
      profile, role: profile.role, accessToken: session.access_token || null, error: profile.error || ''
    }
  } catch {
    return {
      configured: true, authenticated: false, session: null, user: null,
      profile: null, role: null, accessToken: null, error: 'Koneksi terputus. Coba lagi.'
    }
  }
}

export async function signInWithPassword({ email, password }) {
  const client = getSupabaseClient()
  if (!client) return { ok: false, error: 'Konfigurasi Supabase belum tersedia.' }
  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: String(email || '').trim(),
      password: String(password || '')
    })
    if (error || !data?.user?.id) {
      return { ok: false, error: error?.message || 'Email atau password tidak valid.' }
    }
    const profile = await loadActiveProfile(client, data.user.id)
    if (!profile.role) {
      await signOut()
      return { ok: false, error: profile.error || 'Akun belum aktif.' }
    }
    return {
      ok: true, session: data.session, user: data.user, profile,
      role: profile.role, accessToken: data.session?.access_token || null
    }
  } catch {
    return { ok: false, error: 'Koneksi terputus. Coba lagi.' }
  }
}

export async function signOut() {
  const client = getSupabaseClient()
  if (!client) return { ok: true }
  try {
    const { error } = await client.auth.signOut()
    if (!error) return { ok: true }
    const local = await client.auth.signOut({ scope: 'local' })
    return { ok: !local.error, error: local.error?.message || '' }
  } catch {
    try { await client.auth.signOut({ scope: 'local' }) } catch {}
    return { ok: true }
  }
}

export function subscribeAuthChange(callback) {
  const client = getSupabaseClient()
  if (!client || typeof callback !== 'function') return () => {}
  const { data } = client.auth.onAuthStateChange((event, session) => callback(event, session))
  return () => data?.subscription?.unsubscribe?.()
}

export async function getAccessToken() {
  const client = getSupabaseClient()
  if (!client) return null
  try {
    const { data } = await client.auth.getSession()
    return data?.session?.access_token || null
  } catch {
    return null
  }
}

function resolveApiUrl(path) {
  const raw = String(path || '').trim()
  if (!raw) return '/api/v2'
  if (raw.startsWith('/api/')) return raw
  return raw.startsWith('/') ? `/api/v2${raw}` : `/api/v2/${raw}`
}

export async function apiFetch(path, opts = {}) {
  const { token: explicitToken, idempotencyKey, headers: rawHeaders, body: rawBody, ...fetchOpts } = opts
  try {
    const token = explicitToken ?? (await getAccessToken())
    const headers = new Headers(rawHeaders || {})
    if (!headers.has('Accept')) headers.set('Accept', 'application/json')
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
    if (idempotencyKey && !headers.has('Idempotency-Key')) headers.set('Idempotency-Key', String(idempotencyKey))

    let body = rawBody
    const isFormData = typeof FormData !== 'undefined' && rawBody instanceof FormData
    if (rawBody !== undefined && rawBody !== null && !isFormData && typeof rawBody !== 'string') {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
      body = JSON.stringify(rawBody)
    }

    const res = await fetch(resolveApiUrl(path), { ...fetchOpts, headers, body })
    let payload = null
    try { payload = await res.json() } catch { payload = null }

    if (!res.ok || payload?.ok === false) {
      return {
        ok: false, status: res.status, data: payload?.data ?? null,
        error: payload?.error || { code: `HTTP_${res.status}`, message: 'Permintaan API gagal.' }
      }
    }
    return { ok: true, status: res.status, data: payload?.data !== undefined ? payload.data : payload, error: null }
  } catch {
    return {
      ok: false, status: 0, data: null,
      error: { code: 'NETWORK_ERROR', message: 'Koneksi terputus. Coba lagi.' }
    }
  }
}
