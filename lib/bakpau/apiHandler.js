// ============================================================
// lib/bakpau/apiHandler.js — HANDLER API AGEN BAKPAU (SERVER-ONLY)
// ============================================================
// Route tipis memakai file ini:
//   pages/api/bakpau/v1/read.js    -> POST { resource, query }  (scope read)
//   pages/api/bakpau/v1/purchases.js -> POST { …payload… }      (scope create)
//   pages/api/bakpau/v1/kasbon.js -> POST { action, … }         (scope kasbon per aksi)
//
// URUTAN GERBANG (penting, ini yang memperbaiki defect handler lama):
//   1. metode            -> 405
//   2. ukuran body        -> 413
//   3. token + izin       -> 401/403 (token terkelola dibaca dari tabel kunci)
//   4. rate limit         -> 429
//   5. bentuk payload     -> 400/422
//   6. baru kemudian: akses data bisnis, tulis, readback, notifikasi.
//
// Balasan TIDAK PERNAH memuat token, kunci Supabase, SQL, stack trace, atau
// pesan error mentah dari Postgres. Semua error keluar sebagai kode stabil.
// ============================================================

import { createClient } from '@supabase/supabase-js'
import { ENV_KEYS } from './constants.js'
import {
  API_ENV_KEYS, API_LIMITS, API_REASON, SCOPES,
  READ_KEY_CHAIN, READ_URL_CHAIN, FORBIDDEN_READ_KEYS,
  classifyReadKey, verifyApiToken, createRateLimiter, createEnabled
} from './apiAuth.js'
import { planRead, runRead, READ_RESOURCE_NAMES, readPurchaseById } from './apiRead.js'
import { validateStructuredPayload, createPurchaseFromExtraction } from './apiCreate.js'
import { loadMasters } from './connector.js'
import { createRpcTransport } from './notify.js'
import { buildEditRpcArgs, callAtomicEdit } from './apiEdit.js'
import { buildVendorInsertArgs, saveVendor } from './apiVendors.js'
import { editEnabled, vendorsEnabled } from './apiAuth.js'
import { prepareAppRequest, runAppRead, runAppMutation } from './apiApp.js'
import { appGrant, managedAppCatalog, readGrant } from './apiPermissions.js'
import { verifyManagedKey } from './managedApiKeys.js'

export const ALLOWED_METHODS = Object.freeze(['POST'])

// Satu limiter per proses. Cukup untuk menahan brute force token; bukan
// pengganti proteksi infrastruktur.
const limiter = createRateLimiter({
  perMinute: Number(process.env[API_ENV_KEYS.RATE_LIMIT] || API_LIMITS.RATE_PER_MIN) || API_LIMITS.RATE_PER_MIN
})

export function serverClient(env) {
  const url = env[ENV_KEYS.SUPABASE_URL] || env[ENV_KEYS.PUBLIC_URL]
  const key = env[ENV_KEYS.SERVICE_KEY]
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

// Klien BACA: HANYA kunci yang tunduk pada RLS.
//
// Review Brooklyn menemukan rantai lama jatuh ke SUPABASE_SERVICE_ROLE_KEY —
// dalam kondisi itu "scope purchasing:read" tidak lagi menjadi batas izin
// database (service role melewati RLS). Sekarang:
//   * kunci privileged DITOLAK walau dipasang di env baca khusus;
//   * tidak ada kunci ber-RLS -> null + alasan (handler menjawab 503
//     fail-closed, BUKAN membaca tanpa batas).
export function readCredential(env = {}) {
  for (const name of READ_KEY_CHAIN) {
    const raw = env[name]
    if (!raw) continue
    const cls = classifyReadKey(raw)
    if (!cls.ok) {
      return { client: null, keyFrom: name, reason: cls.reason, kind: cls.kind }
    }
    const url = READ_URL_CHAIN.map(k => env[k]).find(Boolean)
    if (!url) return { client: null, keyFrom: name, reason: API_REASON.READ_CREDENTIAL_MISSING, kind: cls.kind }
    return {
      client: createClient(url, raw, { auth: { persistSession: false, autoRefreshToken: false } }),
      keyFrom: name,
      urlFrom: READ_URL_CHAIN.find(k => env[k]) || null,
      reason: null,
      kind: cls.kind
    }
  }
  return { client: null, keyFrom: null, reason: API_REASON.READ_CREDENTIAL_MISSING, kind: 'absent' }
}

// Kompatibilitas: pemanggil lama hanya butuh klien (atau null).
export function readClient(env) {
  return readCredential(env).client
}

// Nama env yang TERPAKAI (bukan nilainya) — untuk laporan capability.
export function readCredentialSource(env) {
  const c = readCredential(env)
  return {
    urlFrom: c.urlFrom || null,
    keyFrom: c.keyFrom || null,
    keyKind: c.kind || null,
    reason: c.reason || null,
    usesServiceRole: false,
    forbiddenEnvPresent: FORBIDDEN_READ_KEYS.filter(k => !!env[k])
  }
}

function maxBody(env) {
  const n = Number(env[API_ENV_KEYS.MAX_BODY] || API_LIMITS.MAX_BODY_BYTES)
  return Number.isFinite(n) && n > 0 ? Math.min(n, API_LIMITS.MAX_BODY_BYTES) : API_LIMITS.MAX_BODY_BYTES
}

function send(res, status, payload, extraHeaders = {}) {
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.status(status).json(payload)
}

function bodyOf(req) {
  if (typeof req.body === 'string') return req.body
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8')
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body)
  return ''
}

// Gerbang bersama: metode, konfigurasi, ukuran, token, scope, rate limit.
// Jangan menyentuh data bisnis sebelum identitas dan izin diperiksa.
async function gate(req, res, { env, requiredScope, deps, methods }) {
  const allowed = Array.isArray(methods) && methods.length ? methods : ALLOWED_METHODS
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '))
    send(res, 405, { ok: false, code: API_REASON.METHOD_NOT_ALLOWED, error: ('Hanya ' + allowed.join('/') + '.') })
    return { ok: false }
  }

  const raw = bodyOf(req)
  const bytes = Buffer.byteLength(raw || '', 'utf8')
  if (bytes > maxBody(env)) {
    send(res, 413, { ok: false, code: API_REASON.BODY_TOO_LARGE, error: 'Body melebihi batas.' })
    return { ok: false }
  }

  const headers = req.headers || {}
  const managed = deps.verifyToken ? null : await verifyManagedKey(headers, env, () => (deps.keyClient || serverClient)(env))
  const auth = managed || await (deps.verifyToken || verifyApiToken)({ headers, env, requiredScope })
  if (auth.ok && auth.managed && requiredScope && requiredScope !== SCOPES.READ &&
      requiredScope !== SCOPES.APP_READ && !auth.scopes.includes(requiredScope)) {
    send(res, 403, { ok: false, code: API_REASON.INSUFFICIENT_SCOPE, error: 'Token ini tidak punya izin untuk aksi tersebut.' })
    return { ok: false }
  }
  if (!auth.ok) {
    if (auth.status === 403) {
      send(res, 403, { ok: false, code: API_REASON.INSUFFICIENT_SCOPE, error: auth.error, scopes: auth.scopes || [] })
    } else if (auth.status === 503) {
      send(res, 503, { ok: false, code: API_REASON.NOT_CONFIGURED, error: auth.error })
    } else {
      send(res, 401, { ok: false, code: auth.reason || API_REASON.INVALID_TOKEN, error: auth.error })
    }
    return { ok: false }
  }

  const rl = (deps.rateLimiter || limiter).check(auth.keyId)
  if (!rl.ok) {
    send(res, 429, { ok: false, code: API_REASON.RATE_LIMITED, error: 'Terlalu banyak permintaan.' },
      { 'Retry-After': String(rl.retryAfterSec || 60) })
    return { ok: false }
  }

  let json
  try {
    json = raw ? JSON.parse(raw) : {}
  } catch {
    send(res, 400, { ok: false, code: API_REASON.BAD_JSON, error: 'Body bukan JSON yang sah.' })
    return { ok: false }
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    send(res, 400, { ok: false, code: API_REASON.BAD_JSON, error: 'Body harus objek JSON.' })
    return { ok: false }
  }

  return { ok: true, keyId: auth.keyId, scopes: auth.scopes, managed: auth.managed === true, json, raw }
}

// ------------------------------------------------------------
// API KASBON: daftar, tambah, koreksi; tidak memberi akses pelunasan.
// ------------------------------------------------------------
const KASBON_FIELDS = new Set(['idempotencyKey', 'tukangKode', 'tanggal', 'nominal', 'metode', 'deskripsi', 'bukti'])
const KASBON_EDIT_FIELDS = ['tanggal', 'nominal', 'metode', 'deskripsi', 'bukti']
const KASBON_ACTIONS = new Map([
  ['create', SCOPES.KASBON_CREATE], ['workers', SCOPES.KASBON_READ],
  ['list', SCOPES.KASBON_READ], ['update', SCOPES.KASBON_UPDATE]
])
const WORKER_CODE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/
const ROW_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const ROW_VERSION = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function kasbonPayload(json, keyId) {
  const { idempotencyKey, tukangKode, tanggal, nominal, metode, deskripsi, bukti } = json
  const text = (v, max) => v == null || (typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v))
  if (Object.keys(json).some(k => !KASBON_FIELDS.has(k)) ||
      typeof idempotencyKey !== 'string' || !UUID_V4.test(idempotencyKey) ||
      typeof tukangKode !== 'string' || !WORKER_CODE.test(tukangKode) ||
      typeof tanggal !== 'string' || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(tanggal) ||
      !Number.isSafeInteger(nominal) || nominal < 1 || nominal > 1_000_000_000_000 ||
      ![undefined, null, '', 'Tunai', 'Transfer', 'Lainnya'].includes(metode) ||
      !text(deskripsi, 500) || !text(bukti, 2048)) return null
  const date = new Date(tanggal)
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== tanggal) return null
  let evidence = null
  if (bukti?.trim()) {
    try {
      const url = new URL(bukti.trim())
      if (url.protocol !== 'https:' || url.username || url.password) return null
      evidence = url.href
      if (evidence.length > 2048) return null
    } catch { return null }
  }
  return {
    p_event_id: idempotencyKey, p_key_id: keyId, p_tukang_kode: tukangKode,
    p_tanggal: tanggal, p_nominal: nominal, p_metode: metode || null,
    p_deskripsi: deskripsi?.trim() || null, p_bukti: evidence
  }
}

function kasbonUpdate(input, keyId) {
  const { id, expectedUpdatedAt, idempotencyKey, ...changes } = input
  if (typeof id !== 'string' || !ROW_ID.test(id) || typeof expectedUpdatedAt !== 'string' ||
      !ROW_VERSION.test(expectedUpdatedAt) || !Number.isFinite(Date.parse(expectedUpdatedAt)) ||
      !Object.keys(changes).length || Object.keys(changes).some(k => !KASBON_EDIT_FIELDS.includes(k))) return null
  const values = kasbonPayload({ idempotencyKey, tukangKode: 'validation', tanggal: '2000-01-01', nominal: 1, ...changes }, keyId)
  if (!values) return null
  return { p_id: id, p_expected_updated_at: expectedUpdatedAt, p_event_id: values.p_event_id, p_key_id: keyId,
    p_patch: Object.fromEntries(Object.keys(changes).map(k => [k, values[`p_${k}`]])) }
}

function kasbonQuery(action, input) {
  const { tukangKode, id, limit = 50, offset = 0 } = input
  const allowed = action === 'workers' ? ['tukangKode', 'limit', 'offset'] : ['tukangKode', 'id', 'limit', 'offset']
  if (Object.keys(input).some(k => !allowed.includes(k)) ||
      (tukangKode !== undefined && (typeof tukangKode !== 'string' || !WORKER_CODE.test(tukangKode))) ||
      (id !== undefined && (typeof id !== 'string' || !ROW_ID.test(id))) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000) return null
  return { tukangKode, id, limit, offset }
}

async function kasbonRead(db, action, { tukangKode, id, limit, offset }) {
  const workers = action === 'workers'
  let query = workers
    ? db.from('upah_tukang').select('kode,nama,aktif')
    : db.from('upah_kasbon').select('id,tanggal,nominal,metode,deskripsi,bukti,updated_at,upah_tukang!inner(kode,nama)').eq('jenis', 'KASBON')
  if (tukangKode) query = query.eq(workers ? 'kode' : 'upah_tukang.kode', tukangKode)
  if (id) query = query.eq('id', id)
  query = workers ? query.order('kode') : query.order('tanggal', { ascending: false }).order('id')
  const { data, error } = await query.range(offset, offset + limit)
  if (error || !Array.isArray(data)) throw new Error('kasbon read failed')
  return { rows: data.slice(0, limit), nextOffset: data.length > limit ? offset + limit : null }
}

export function createBakpauKasbonHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, deps })
    if (!g.ok) return
    const { action = 'create', ...input } = g.json
    const scope = KASBON_ACTIONS.get(action)
    if (!scope) return send(res, 422, { ok: false, code: 'invalid_kasbon_payload' })
    if (!g.scopes.includes(scope)) return send(res, 403, { ok: false, code: 'insufficient_scope' })
    const reading = action === 'workers' || action === 'list'
    if (!reading && env[API_ENV_KEYS.KASBON_ENABLED] !== 'true') {
      return send(res, 503, { ok: false, code: 'kasbon_disabled' })
    }
    const args = action === 'create' ? kasbonPayload(input, g.keyId)
      : action === 'update' ? kasbonUpdate(input, g.keyId) : kasbonQuery(action, input)
    if (!args) return send(res, 422, { ok: false, code: 'invalid_kasbon_payload' })
    try {
      const db = (deps.getServerClient || serverClient)(env)
      if (!db) return send(res, 503, { ok: false, code: 'kasbon_db_unavailable' })
      if (reading) {
        // Native upah tables are admin-only. No user-controlled table or projection.
        const rows = await kasbonRead(db, action, args)
        return send(res, 200, { ok: true, ...rows })
      }
      const updating = action === 'update'
      const { data, error } = await db.rpc(updating ? 'bakpau_update_kasbon' : 'bakpau_create_kasbon', args)
      if (error?.code === 'PGRST202' || error?.code === '42883') {
        return send(res, 503, { ok: false, code: 'kasbon_rpc_unavailable' })
      }
      if (!error && data) {
        if (updating && ['updated', 'replayed'].includes(data.status) &&
            data.id === args.p_id && typeof data.updated_at === 'string' && ROW_VERSION.test(data.updated_at)) {
          return send(res, 200, { ok: true, id: data.id, updatedAt: data.updated_at, replayed: data.status === 'replayed' })
        }
        if (!updating && ['created', 'replayed'].includes(data.status) && typeof data.id === 'string' && UUID_V4.test(data.id)) {
          const replayed = data.status === 'replayed'
          return send(res, replayed ? 200 : 201, { ok: true, id: data.id, replayed })
        }
        if (data.status === 'not_found') return send(res, 404, { ok: false, code: data.status })
        if (['conflict', 'record_changed', 'kasbon_linked'].includes(data.status)) {
          return send(res, 409, { ok: false, code: data.status })
        }
        if (data.status === 'worker_unavailable') return send(res, 422, { ok: false, code: data.status })
      }
    } catch {
      // Jangan bocorkan detail transport, SQL, atau kredensial.
    }
    return send(res, 502, { ok: false, code: reading ? 'kasbon_read_failed' : 'kasbon_save_unconfirmed' })
  }
}

// ------------------------------------------------------------
// READ HANDLER
// ------------------------------------------------------------
export function createBakpauReadHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, requiredScope: SCOPES.READ, deps })
    if (!g.ok) return

    const resource = String(g.json.resource || '')
    if (g.managed && !g.scopes.includes(readGrant(resource))) {
      return send(res, 403, { ok: false, code: API_REASON.INSUFFICIENT_SCOPE, error: 'Token ini tidak punya izin baca untuk resource tersebut.' })
    }
    const query = (g.json.query && typeof g.json.query === 'object' && !Array.isArray(g.json.query)) ? g.json.query : {}
    if (!resource) {
      return send(res, 400, {
        ok: false, code: API_REASON.UNKNOWN_RESOURCE,
        error: 'Field "resource" wajib.', resources: READ_RESOURCE_NAMES
      })
    }

    const plan = planRead({ resource, query })
    if (!plan.ok) {
      return send(res, 400, { ok: false, code: plan.reason, error: plan.error })
    }

    // Kredensial baca WAJIB ber-RLS. Tidak ada fallback privileged: bila yang
    // tersedia hanya service role, permintaan ditolak (fail closed) — lebih
    // baik API tidak membaca daripada membaca melewati RLS.
    const cred = deps.createReadClient
      ? { client: deps.createReadClient(env), reason: null }
      : readCredential(env)
    if (!cred.client) {
      const reason = cred.reason || API_REASON.READ_CREDENTIAL_MISSING
      return send(res, 503, {
        ok: false,
        code: reason,
        error: reason === API_REASON.READ_CREDENTIAL_PRIVILEGED
          ? 'Kredensial baca API tidak berizin sempit (kunci privileged ditolak) — pembacaan ditahan.'
          : 'Kredensial baca ber-RLS belum tersedia di server — pembacaan ditahan.'
      })
    }

    const out = await runRead({ client: cred.client, plan })
    if (!out.ok) {
      // Pesan DB internal tidak pernah diteruskan ke pemanggil.
      // Kesalahan bentuk/nilai filter = 400 (salah pemanggil), bukan 502.
      const status = out.reason === API_REASON.BAD_QUERY ? 400 : 502
      return send(res, status, {
        ok: false,
        code: out.reason || API_REASON.INTERNAL_ERROR,
        error: status === 400 ? out.error : 'Pembacaan data gagal.'
      })
    }

    return send(res, 200, {
      ok: true,
      resource,
      data: out.rows,
      page: out.page,
      order: out.order,
      filters: out.filters,
      columns: plan.columns
    })
  }
}

// ------------------------------------------------------------
// CREATE HANDLER
// ------------------------------------------------------------
// URUTAN: auth (di gate) -> validasi bentuk -> kredensial server -> masters ->
// SATU RPC transaksional. Tidak ada klaim ledger terpisah, tidak ada tulisan
// header/baris multipart, tidak ada release-lalu-retry. Bila RPC bersama
// belum tersedia, jawabannya 503 dan NOL baris ditulis (fail closed).
export function createBakpauCreateHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, requiredScope: SCOPES.CREATE, deps })
    if (!g.ok) return

    // 0) Saklar tulis. Diperiksa SETELAH auth (supaya tidak membocorkan
    // konfigurasi ke pemanggil tak sah) tetapi SEBELUM validasi/DB.
    // Default MATI: keberadaan RPC tidak otomatis mengaktifkan tulis.
    if (!createEnabled(env)) {
      return send(res, 503, {
        ok: false,
        code: API_REASON.CREATE_DISABLED,
        error: 'Penulisan pembelian lewat API belum diaktifkan (gate review belum lulus) — tidak ada data ditulis.'
      })
    }

    // 1) Bentuk payload divalidasi SEBELUM DB disentuh.
    const validated = validateStructuredPayload(g.json)
    if (!validated.ok) {
      return send(res, 422, { ok: false, code: validated.reason, error: validated.error, problems: validated.problems || [] })
    }

    const client = (deps.createClient || serverClient)(env)
    if (!client) {
      return send(res, 503, {
        ok: false, code: REASON_NO_SERVICE,
        error: 'Kredensial server untuk menyimpan nota tidak tersedia.'
      })
    }

    // 2) Master dibaca server (bukan dari body) — hanya setelah auth sah.
    const mastersRes = await (deps.loadMasters || loadMasters)({ client })
    if (!mastersRes.ok) {
      return send(res, 502, {
        ok: false, code: 'masters_unavailable',
        error: 'Master proyek/vendor tidak bisa dibaca — tidak ada data yang ditulis.'
      })
    }

    const transport = deps.transport || createRpcTransport({ client })

    let out
    try {
      out = await createPurchaseFromExtraction({
        client,
        validated,
        masters: mastersRes.masters,
        transport,
        env,
        notify: deps.notify !== false
      })
    } catch (err) {
      // Detail internal tidak keluar; hanya kode stabil.
      console.error('bakpau api create error:', sanitizeLogMessage(err?.message || err))
      return send(res, 500, { ok: false, code: API_REASON.INTERNAL_ERROR, error: 'Kesalahan internal saat menyimpan nota.' })
    }

    const status = pickCreateStatus(out)
    return send(res, status, {
      ok: out.ok === true,
      status: out.status || null,
      code: out.reason || null,
      error: out.error || null,
      receivingId: out.receivingId || null,
      invoiceNo: out.invoiceNo || null,
      isInternalRef: out.isInternalRef === true,
      idempotencyKey: out.idempotencyKey || null,
      totals: out.totals || null,
      items: out.items || null,
      readback: out.readback || null,
      notification: out.notification || null,
      problems: out.problems || null
    })
  }
}

// Pesan log tidak boleh memuat kredensial/URL berkunci. Nilai rahasia tidak
// pernah kita tulis ke log, tetapi driver bisa menyertakan connection string
// pada error — potong kueri/parameter yang mengandung kunci.
export function sanitizeLogMessage(msg) {
  let s = String(msg ?? '')
  s = s.replace(/(password|apikey|api_key|token|secret|authorization)=([^\s&]+)/gi, '$1=***')
  s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***')
  return s.slice(0, 400)
}

function pickCreateStatus(out) {
  if (out.ok && out.status === 'tercatat') return 201
  if (out.ok && out.status === 'ignored_duplicate_event') return 200
  if (out.status === 'duplicate') return 200
  if (out.reason === API_REASON.AMBIGUOUS_EXTRACTION) return 422
  if (out.reason === API_REASON.INVALID_PAYLOAD || out.reason === API_REASON.UNKNOWN_REFERENCE) return 422
  if (out.reason === API_REASON.LEDGER_UNAVAILABLE) return 503
  if (out.reason === API_REASON.ATOMIC_RPC_UNAVAILABLE) return 503
  if (out.reason === API_REASON.READBACK_FAILED) return 502
  return 502
}

const REASON_NO_SERVICE = 'no_service_credentials'

// Ekspor untuk tes: memastikan tidak ada jalur lain yang bisa menulis.
export const WRITE_ROUTES = Object.freeze(['purchases'])


// ============================================================
// HANDLER EDIT NOTA (POST /api/bakpau/v1/purchases/edit)
// ============================================================
// Scope: purchasing:edit + saklar BAKPAU_API_EDIT_ENABLED.
// Satu jalur tulis: RPC bakpau_edit_purchase_atomic (apiEdit.js).
// Urutan gerbang sama dengan handler lain: token -> scope -> saklar ->
// validasi bentuk -> klien server -> transaksi -> balasan berkode stabil.
// ============================================================
export function createBakpauPurchaseEditHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, requiredScope: SCOPES.EDIT, deps })
    if (!g.ok) return

    if (!editEnabled(env)) {
      return send(res, 503, {
        ok: false,
        code: API_REASON.EDIT_DISABLED,
        error: 'Koreksi nota ditahan â€” saklar edit belum dinyalakan.'
      })
    }

    const v = buildEditRpcArgs(g.json)
    if (!v.ok) {
      return send(res, v.status || 422, { ok: false, code: v.code || 'invalid_payload', error: v.error })
    }

    const client = deps.serverClient ? deps.serverClient(env) : serverClient(env)
    if (!client) {
      return send(res, 503, {
        ok: false,
        code: API_REASON.NO_SERVICE_CREDENTIALS,
        error: 'Kredensial server belum tersedia â€” koreksi ditahan.'
      })
    }

    const result = await callAtomicEdit({ client, args: v.args })
    if (!result.ok) {
      const body = { ok: false, code: result.code || result.reason || 'save_failed', error: result.error }
      if (result.receivingId) body.receivingId = result.receivingId
      return send(res, result.status || 500, body)
    }

    return send(res, 200, { ok: true, code: 'edited', data: result.data })
  }
}

// ============================================================
// HANDLER TAMBAH VENDOR (POST /api/bakpau/v1/vendors)
// ============================================================
// Scope: purchasing:vendors:write + saklar BAKPAU_API_VENDORS_ENABLED.
// Duplikat nama (case-insensitive) -> 409; sukses -> 201 + readback exact.
// Jejak audit baris ditulis trigger DB (trg_activity_log) â€” bukan di sini.
// ============================================================
export function createBakpauVendorHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, requiredScope: SCOPES.VENDORS_WRITE, deps })
    if (!g.ok) return

    if (!vendorsEnabled(env)) {
      return send(res, 503, {
        ok: false,
        code: API_REASON.VENDORS_DISABLED,
        error: 'Penambahan vendor ditahan â€” saklar belum dinyalakan.'
      })
    }

    const v = buildVendorInsertArgs(g.json)
    if (!v.ok) {
      return send(res, v.status || 422, { ok: false, code: v.code || 'invalid_payload', error: v.error })
    }

    const client = deps.serverClient ? deps.serverClient(env) : serverClient(env)
    if (!client) {
      return send(res, 503, {
        ok: false,
        code: API_REASON.NO_SERVICE_CREDENTIALS,
        error: 'Kredensial server belum tersedia â€” penambahan vendor ditahan.'
      })
    }

    const result = await saveVendor({ client, args: v.args })
    if (!result.ok) {
      const body = { ok: false, code: result.code || 'vendor_save_failed', error: result.error }
      if (result.vendorId) body.vendorId = result.vendorId
      return send(res, result.status || 500, body)
    }

    return send(res, 201, { ok: true, code: 'vendor_recorded', data: result.data })
  }
}

// Read a single confirmed issue by the ID shared by the workshop operator.
export function createBakpauWarehouseIssueHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, requiredScope: SCOPES.WAREHOUSE_ISSUE_READ, deps })
    if (!g.ok) return

    const { transferId } = g.json
    if (Object.keys(g.json).length !== 1 || typeof transferId !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(transferId)) {
      return send(res, 422, { ok: false, code: 'invalid_transfer_id', error: 'Kirim satu transferId Serah Terima (UUID).' })
    }
    const client = (deps.serverClient || serverClient)(env)
    if (!client) {
      return send(res, 503, { ok: false, code: API_REASON.NO_SERVICE_CREDENTIALS, error: 'Akses bukti gudang belum dikonfigurasi.' })
    }
    try {
      const { data, error } = await client.rpc('bakpau_warehouse_issue', { p_transfer_id: transferId })
      if (!error && data) return send(res, 200, { ok: true, data })
      if (!error) {
        return send(res, 404, { ok: false, code: 'warehouse_issue_not_valued', error: 'Serah Terima stok keluar bernilai dan berkode proyek tidak ditemukan.' })
      }
    } catch {
      // Do not expose upstream credentials or raw DB errors.
    }
    return send(res, 503, { ok: false, code: 'warehouse_issue_unavailable', error: 'Bukti nilai stok belum dapat dimuat.' })
  }
}

export function createBakpauAppHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env
    const g = await gate(req, res, { env, deps, requiredScope: SCOPES.APP_READ })
    if (!g.ok) return
    const plan = prepareAppRequest(g.json)
    if (!plan.ok) return send(res, plan.status, plan)
    if (g.managed && plan.operation !== 'catalog' && !g.scopes.includes(appGrant(plan.resource, plan.operation))) {
      return send(res, 403, { ok: false, code: API_REASON.INSUFFICIENT_SCOPE, error: 'Token ini tidak punya izin untuk resource dan aksi tersebut.' })
    }
    const required = plan.operation === 'delete' ? SCOPES.APP_DELETE : SCOPES.APP_WRITE
    if (!g.managed && plan.mutation && !g.scopes.includes(required)) {
      return send(res, 403, { ok: false, code: 'insufficient_scope', error: `Token tidak punya izin ${required}.` })
    }
    if (plan.mutation && env[API_ENV_KEYS.APP_WRITES_ENABLED] !== 'true') {
      return send(res, 503, { ok: false, code: 'app_writes_disabled', error: 'Operasi tulis aplikasi belum diaktifkan.' })
    }
    if (plan.operation === 'catalog') {
      return send(res, 200, { ok: true, data: g.managed ? managedAppCatalog(g.scopes) : plan.catalog })
    }
    try {
      const client = (deps.serverClient || serverClient)(env)
      const result = !client
        ? { status: 503, body: { ok: false, code: 'app_unavailable', error: 'Koneksi aplikasi belum tersedia.' } }
        : plan.mutation ? await runAppMutation(client, plan, g.keyId, env[API_ENV_KEYS.APP_ACTOR_ID]) : await runAppRead(client, plan)
      return send(res, result.status, result.body)
    } catch {
      return send(res, 503, { ok: false, code: 'app_unavailable', error: 'Respons tidak tersedia. Pakai idempotencyKey yang sama jika mengulang mutasi.' })
    }
  }
}
