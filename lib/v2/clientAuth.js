import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''

let cachedClient = null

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
      id: userId,
      role: null,
      fullName: data?.full_name || '',
      isActive: false,
      error: 'Akun tidak aktif atau tidak memiliki akses modul.'
    }
  }
  return { id: data.id, role, fullName: data.full_name || '', isActive: true, error: '' }
}

export async function getSessionContext() {
  const client = getSupabaseClient()
  if (!client) {
    return {
      configured: false, authenticated: false, session: null, user: null,
      profile: null, role: null, accessToken: null, error: 'Konfigurasi Supabase belum tersedia.'
    }
  }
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
    configured: true,
    authenticated: Boolean(profile.role),
    session,
    user: session.user,
    profile,
    role: profile.role,
    accessToken: session.access_token || null,
    error: profile.error || ''
  }
}

export async function signInWithPassword({ email, password }) {
  const client = getSupabaseClient()
  if (!client) return { ok: false, error: 'Konfigurasi Supabase belum tersedia.' }

  const { data, error } = await client.auth.signInWithPassword({
    email: String(email || '').trim(),
    password: String(password || '')
  })
  if (error || !data?.user?.id) {
    return { ok: false, error: error?.message || 'Email atau password tidak valid.' }
  }

  const profile = await loadActiveProfile(client, data.user.id)
  if (!profile.role) {
    await client.auth.signOut().catch(() => {})
    return { ok: false, error: profile.error || 'Akun belum aktif.' }
  }
  return {
    ok: true,
    session: data.session,
    user: data.user,
    profile,
    role: profile.role,
    accessToken: data.session?.access_token || null
  }
}

export async function signOut() {
  const client = getSupabaseClient()
  if (!client) return { ok: true }
  const { error } = await client.auth.signOut()
  return { ok: !error, error: error?.message || '' }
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
  const { data } = await client.auth.getSession()
  return data?.session?.access_token || null
}

function resolveApiUrl(path) {
  const raw = String(path || '').trim()
  if (!raw) return '/api/v2'
  if (raw.startsWith('/api/')) return raw
  return raw.startsWith('/') ? `/api/v2${raw}` : `/api/v2/${raw}`
}

export async function apiFetch(path, opts = {}) {
  const { token: explicitToken, idempotencyKey, headers: rawHeaders, body: rawBody, ...fetchOpts } = opts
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
      ok: false,
      status: res.status,
      data: payload?.data ?? null,
      error: payload?.error || { code: `HTTP_${res.status}`, message: 'Permintaan API gagal.' }
    }
  }
  return {
    ok: true,
    status: res.status,
    data: payload?.data !== undefined ? payload.data : payload,
    error: null
  }
}
