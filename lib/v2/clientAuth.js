import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || ''
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ''
const wibFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' })

let cachedClient = null
const apiCache = new Map()
let cacheEpoch = 0, pendingWrites = 0
let materialsCache = null, materialsPromise = null, materialsEpoch = 0

export function clearApiCache() {
  cacheEpoch += 1
  apiCache.clear()
}

export function invalidateMaterialsCache() {
  materialsEpoch += 1
  materialsCache = null
  materialsPromise = null
}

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
  clearApiCache()
  invalidateMaterialsCache()
  const client = getSupabaseClient()
  if (!client) return { ok: true }
  pendingWrites += 1
  try {
    const { error } = await client.auth.signOut()
    if (!error) return { ok: true }
    const local = await client.auth.signOut({ scope: 'local' })
    return { ok: !local.error, error: local.error?.message || '' }
  } catch {
    try { await client.auth.signOut({ scope: 'local' }) } catch {}
    return { ok: true }
  } finally {
    pendingWrites -= 1
    clearApiCache()
    invalidateMaterialsCache()
  }
}

export function subscribeAuthChange(callback) {
  const client = getSupabaseClient()
  if (!client || typeof callback !== 'function') return () => {}
  const { data } = client.auth.onAuthStateChange((event, session) => callback(event, session))
  return () => data?.subscription?.unsubscribe?.()
}

async function getBrowserSession() {
  const client = getSupabaseClient()
  if (!client) return null
  try {
    const { data, error } = await client.auth.getSession()
    return error ? null : data?.session ?? null
  } catch {
    return null
  }
}

export async function getAccessToken() {
  return (await getBrowserSession())?.access_token || null
}

async function recoverBrowserSession(rejected, signal) {
  if (!rejected?.user?.id || signal?.aborted) return null
  const current = await getBrowserSession()
  if (current?.user?.id !== rejected.user.id || signal?.aborted) return null
  if (current.access_token !== rejected.access_token) return current.access_token

  try {
    // Use the SDK's current session, not a saved refresh token that may have rotated.
    const { data, error } = await getSupabaseClient().auth.refreshSession()
    const session = error ? null : data?.session
    return session?.user?.id === rejected.user.id && session.access_token !== rejected.access_token
      ? session.access_token : null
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
  const { token: explicitToken, idempotencyKey, headers: rawHeaders, body: rawBody, noCache, binary, retryInvalidSession, ...fetchOpts } = opts
  const method = String(fetchOpts.method || 'GET').toUpperCase()
  const write = /^(POST|PUT|PATCH|DELETE)$/.test(method)
  const url = resolveApiUrl(path)
  const writeMaterials = write && /^\/api\/v2\/materials(?:[/?]|$)/.test(url)
  if (write) { pendingWrites += 1; clearApiCache() }
  if (writeMaterials) invalidateMaterialsCache()
  const epoch = cacheEpoch
  try {
    const headers = new Headers(rawHeaders || {})
    const hasAuthHeader = headers.has('Authorization') || headers.has('x-bakpau-token')
    const session = explicitToken == null && !hasAuthHeader ? await getBrowserSession() : null
    const token = explicitToken ?? session?.access_token
    if (!headers.has('Accept')) headers.set('Accept', 'application/json')
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`)
    if (idempotencyKey && !headers.has('Idempotency-Key')) headers.set('Idempotency-Key', String(idempotencyKey))

    let body = rawBody
    const isFormData = typeof FormData !== 'undefined' && rawBody instanceof FormData
    if (rawBody !== undefined && rawBody !== null && !isFormData && typeof rawBody !== 'string') {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
      body = JSON.stringify(rawBody)
    }

    const credential = headers.get('Authorization') || headers.get('x-bakpau-token')
    const key = typeof window !== 'undefined' && credential && method === 'GET' && rawBody == null &&
      !noCache && !binary && !pendingWrites && epoch === cacheEpoch && !fetchOpts.signal?.aborted &&
      (!fetchOpts.cache || fetchOpts.cache === 'default') && headers.get('Accept') === 'application/json' &&
      /^\/api\/v2(?:[/?]|$)/.test(url) && !/(?:\/pdf|\.pdf)\/?(?:[?#]|$)/i.test(url)
      ? JSON.stringify([url, fetchOpts.credentials, rawHeaders ? [...headers] : credential]) : null
    const hit = key && apiCache.get(key)
    if (hit && hit.expires > Date.now()) return hit.result
    if (hit) apiCache.delete(key)
    const res = await fetch(url, { ...fetchOpts, headers, body })
    if (binary && res.ok && /^application\/pdf\b/i.test(res.headers.get('Content-Type') || '')) {
      return { ok: true, status: res.status, data: await res.blob(), error: null }
    }
    let payload = null
    try { payload = await res.json() } catch { payload = null }

    if (retryInvalidSession && method === 'GET' && rawBody == null && res.status === 401 && payload?.error?.code === 'INVALID_SESSION') {
      const renewedToken = await recoverBrowserSession(session, fetchOpts.signal)
      if (renewedToken && !fetchOpts.signal?.aborted) {
        return await apiFetch(path, { ...opts, token: renewedToken, retryInvalidSession: false, noCache: true })
      }
    }

    if (!res.ok || payload?.ok === false) {
      return {
        ok: false, status: res.status, data: payload?.data ?? null,
        error: payload?.error || { code: `HTTP_${res.status}`, message: 'Permintaan API gagal.' }
      }
    }
    if (binary) {
      return { ok: false, status: res.status, data: null, error: { code: 'INVALID_PDF', message: 'Respons PDF tidak valid.' } }
    }
    const result = { ok: true, status: res.status, data: payload?.data !== undefined ? payload.data : payload, error: null }
    // An in-flight read must not repopulate the cache after a write or sign-out.
    if (key && cacheEpoch === epoch && payload !== null && /\bjson\b/i.test(res.headers.get('Content-Type') || '')) {
      apiCache.set(key, { result, expires: Date.now() + 60_000 })
      if (apiCache.size > 60) apiCache.delete(apiCache.keys().next().value)
    }
    return result
  } catch {
    return {
      ok: false, status: 0, data: null,
      error: { code: 'NETWORK_ERROR', message: 'Koneksi terputus. Coba lagi.' }
    }
  } finally {
    if (write) { pendingWrites -= 1; clearApiCache() }
    if (writeMaterials) invalidateMaterialsCache()
  }
}

export async function fetchAllPages(path) {
  const url = new URL(resolveApiUrl(path), 'http://localhost')
  if (!url.searchParams.has('limit')) url.searchParams.set('limit', '200')
  const items = []
  let page
  for (let i = 0; i < 10; i += 1) {
    page = await apiFetch(`${url.pathname}${url.search}`)
    if (!page.ok) return page
    if (!Array.isArray(page.data?.items) || (page.data.next_cursor !== null && typeof page.data.next_cursor !== 'string')) {
      return { ok: false, status: page.status, data: null, error: { code: 'INVALID_PAGE', message: 'Respons halaman tidak valid.' } }
    }
    items.push(...page.data.items)
    if (page.data.next_cursor === null) break
    url.searchParams.set('cursor', page.data.next_cursor)
  }
  if (page.data.next_cursor !== null) {
    return {
      ok: false, status: 200,
      error: { code: 'TRUNCATED', message: 'Data melebihi batas muat otomatis (2.000 baris). Gunakan filter.' },
      data: { items, next_cursor: page.data.next_cursor }
    }
  }
  return { ...page, data: { items, next_cursor: null } }
}

export async function fetchMaterialsResult() {
  if (materialsCache) return materialsCache
  if (!materialsPromise) {
    const startEpoch = materialsEpoch
    materialsPromise = fetchAllPages('/api/v2/materials').then((res) => {
      const result = {
        ok: Boolean(res?.ok),
        items: res?.ok && Array.isArray(res.data?.items) ? res.data.items : [],
        error: res?.ok ? null : (res?.error || { message: 'Gagal memuat daftar material.' })
      }
      if (result.ok && materialsEpoch === startEpoch) materialsCache = result
      return result
    }).finally(() => { materialsPromise = null })
  }
  return materialsPromise
}
