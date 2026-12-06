import { createHmac } from 'node:crypto'
import {
  ApiError, apiResult, claimIdempotency, getServerClient, saveIdempotency, withApi, writeAuditLog,
} from '../index.js'

const profileFields = 'id,full_name,role,is_active'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)
const notFound = () => new ApiError(404, 'NOT_FOUND', 'Pengguna tidak ditemukan.')
const unavailable = () => new ApiError(503, 'USERS_UNAVAILABLE', 'Data pengguna tidak dapat diakses.')

function userId(value) {
  if (!uuid.test(value)) throw invalid('ID pengguna harus berupa UUID.')
  return value.toLowerCase()
}

function profilePatch(body, create = false) {
  const fields = {}
  if (create || Object.hasOwn(body, 'full_name')) {
    if (typeof body.full_name !== 'string' || !body.full_name.trim() || body.full_name.includes('\0')) {
      throw invalid('full_name wajib diisi.')
    }
    fields.full_name = body.full_name.trim()
  }
  if (create || Object.hasOwn(body, 'role')) {
    if (!['admin', 'operator'].includes(body.role)) throw invalid('role harus admin atau operator.')
    fields.role = body.role
  }
  if (!create && Object.hasOwn(body, 'is_active')) {
    if (typeof body.is_active !== 'boolean') throw invalid('is_active harus berupa boolean.')
    fields.is_active = body.is_active
  }
  return fields
}

function authUser({ data, error }) {
  if (!error && data?.user) return data.user
  if (error?.code === 'user_not_found' || error?.status === 404) throw notFound()
  if (['email_exists', 'user_already_exists'].includes(error?.code) || error?.status === 409) {
    throw new ApiError(409, 'CONFLICT', 'Email sudah terdaftar.')
  }
  if (['weak_password', 'validation_failed', 'email_address_invalid'].includes(error?.code)) {
    throw invalid('Email atau password tidak memenuhi kebijakan autentikasi.')
  }
  throw unavailable()
}

function publicUser(user, profile) {
  return {
    id: user.id, email: user.email ?? null, full_name: profile?.full_name ?? null,
    role: profile?.role ?? null, is_active: profile?.is_active ?? false,
    last_sign_in_at: user.last_sign_in_at ?? null, created_at: user.created_at,
  }
}

async function listUsers({ req, db }) {
  const { limit = '50', cursor = '1' } = req.query ?? {}
  const perPage = Number(limit), page = Number(cursor)
  if (typeof limit !== 'string' || !/^\d+$/.test(limit) || perPage < 1 || perPage > 200 ||
      typeof cursor !== 'string' || !/^\d+$/.test(cursor) || page < 1 || !Number.isSafeInteger((page + 1) * perPage)) {
    throw invalid('limit harus 1–200 dan cursor harus berasal dari hasil daftar sebelumnya.')
  }
  const { data, error } = await db.auth.admin.listUsers({ page, perPage })
  if (error) throw unavailable()
  if (!data.users.length) return { items: [], next_cursor: null }
  const profiles = await db.from('profiles').select(profileFields).in('id', data.users.map(user => user.id))
  if (profiles.error) throw unavailable()
  const byId = new Map(profiles.data.map(profile => [profile.id, profile]))
  // Advance our page number, not the number parsed from the provider's Link header.
  const hasNext = (data.total > 0 ? page * perPage < data.total : data.nextPage != null)
  return { items: data.users.map(user => publicUser(user, byId.get(user.id))), next_cursor: hasNext ? String(page + 1) : null }
}

function readPassword(body) {
  const { password } = body
  if (typeof password !== 'string' || Array.from(password).length < 6 || password.includes('\0')) {
    throw invalid('password harus minimal 6 karakter.')
  }
  return password
}

// Fingerprint password writes without storing plaintext or an unkeyed password digest.
function passwordTag(password) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw unavailable()
  return createHmac('sha256', key).update(password).digest('hex')
}

async function writeUser({ db, req, actor }, intent, status, mutate) {
  const claim = await claimIdempotency(db, req, actor, intent)
  if (claim.replay) {
    const { status, body } = claim.replay
    if (!body.ok) throw new ApiError(status, body.error.code, body.error.message)
    return apiResult(body.data, status)
  }
  let data
  try {
    data = await mutate()
  } catch (error) {
    const failure = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL_ERROR', 'Terjadi kesalahan internal.')
    await saveIdempotency(db, claim, { status: failure.status, body: {
      ok: false, data: null, error: { code: failure.code, message: failure.message },
    } })
    throw failure
  }
  await saveIdempotency(db, claim, { status, body: { ok: true, data, error: null } })
  return apiResult(data, status)
}

async function createUser(ctx) {
  const { db, actor, body } = ctx
  const fields = profilePatch(body, true)
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(email)) throw invalid('Email tidak valid.')
  const password = readPassword(body)
  return writeUser(ctx, { email, ...fields, passwordTag: passwordTag(password) }, 201, async () => {
    const user = authUser(await db.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: fields.full_name },
    }))
    const profile = await db.from('profiles').upsert({ ...fields, id: user.id, is_active: true }).select(profileFields).single()
    if (profile.error) {
      // Do not leave a newly created Auth account without its app profile.
      const { error } = await db.auth.admin.deleteUser(user.id)
      if (error) {
        const message = [password, process.env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean)
          .reduce((text, secret) => text.replaceAll(secret, '[redacted]'), error.message ?? '')
        console.error('[api/v2/users] Auth user cleanup failed', {
          user_id: user.id, code: error.code ?? error.status, message,
        })
      }
      throw unavailable()
    }
    const data = publicUser(user, profile.data)
    await writeAuditLog({ actor, tableName: 'profiles', action: 'create', recordId: user.id, afterData: data }, db)
    return data
  })
}

async function updateProfile(ctx, id) {
  const { db, actor, body } = ctx
  if (!Object.keys(body).length || Object.keys(body).some(key => !['full_name', 'role', 'is_active'].includes(key))) {
    throw invalid('PATCH hanya menerima full_name, role, atau is_active.')
  }
  const fields = profilePatch(body)
  if (id === actor.actorId.toLowerCase() && (fields.is_active === false || fields.role === 'operator')) {
    throw invalid('Admin tidak dapat menonaktifkan atau menurunkan peran dirinya sendiri.')
  }
  return writeUser(ctx, fields, 200, async () => {
    const { data: before, error } = await db.from('profiles').select(profileFields).eq('id', id).maybeSingle()
    if (error) throw unavailable()
    if (!before) throw notFound()
    const { data: after, error: updateError } = await db.from('profiles').update(fields).eq('id', id).select(profileFields).maybeSingle()
    if (updateError) throw unavailable()
    if (!after) throw notFound()
    await writeAuditLog({ actor, tableName: 'profiles', action: 'update', recordId: id, beforeData: before, afterData: after }, db)
    return after
  })
}

async function resetPassword(ctx, id) {
  const { db, actor } = ctx
  const password = readPassword(ctx.body)
  return writeUser(ctx, { passwordTag: passwordTag(password) }, 200, async () => {
    authUser(await db.auth.admin.updateUserById(id, { password }))
    await writeAuditLog({ actor, tableName: 'auth.users', action: 'reset_password', recordId: id }, db)
    return { id }
  })
}

export function createUsersRoute(getClient = getServerClient) {
  const admin = { humanAdminOnly: true, getClient }
  const collection = withApi({ ...admin, methods: ['GET', 'POST'] }, ctx =>
    ctx.req.method === 'GET' ? listUsers(ctx) : createUser(ctx))
  return function users(req, res, segments) {
    if (!segments.length) return collection(req, res)
    if (segments.length === 1) {
      return withApi({ ...admin, methods: ['PATCH'] }, ctx =>
        updateProfile(ctx, userId(segments[0])))(req, res)
    }
    if (segments.length === 2 && segments[1] === 'reset-password') {
      return withApi({ ...admin, methods: ['POST'] }, ctx => resetPassword(ctx, userId(segments[0])))(req, res)
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    return res.status(404).json({ ok: false, data: null, error: { code: 'NOT_FOUND', message: 'Route API tidak ditemukan.' } })
  }
}

export default createUsersRoute()
