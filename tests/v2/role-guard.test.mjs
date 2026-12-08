import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import pg from 'pg'
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib'
import { ApiError, authenticate, withApi, writeAuditLog } from '../../lib/v2/index.js'
import { apiResult } from '../../lib/v2/handler.js'
import { rpcError } from '../../lib/v2/rpcErrors.js'
import { createUsersRoute } from '../../lib/v2/routes/users.js'
import upah from '../../lib/v2/routes/upah.js'
import kasbon from '../../lib/v2/routes/kasbon.js'
import finance from '../../lib/v2/routes/finance.js'
import purchaseRequests from '../../lib/v2/routes/purchaseRequests.js'
import purchases from '../../lib/v2/routes/purchases.js'
import handovers from '../../lib/v2/routes/handovers.js'
import api from '../../pages/api/v2/[...route].js'

const bakpauToken = 'fixture-bakpau-token'
const bakpauHash = createHash('sha256').update(bakpauToken).digest('hex')
const jwtHeader = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url')
const humanJwt = (role) => `${jwtHeader}.${role}.signature`

function headersFor(role) {
  if (role === 'bakpau_full') return { 'x-bakpau-token': bakpauToken }
  return role ? { authorization: `Bearer ${humanJwt(role)}` } : {}
}

function authDb(role, tokenHash = bakpauHash) {
  const profile = { id: `user-${role}`, role, full_name: `Fixture ${role}`, is_active: true }
  return {
    auth: {
      async getUser(jwt) {
        assert.ok(['admin', 'operator'].includes(role), 'only human fixtures have a session')
        assert.equal(jwt, humanJwt(role))
        return { data: { user: { id: profile.id } }, error: null }
      },
    },
    from(table) {
      assert.ok(['api_tokens', 'profiles'].includes(table), `unexpected DB access: ${table}`)
      assert.ok(table !== 'api_tokens' || role === 'bakpau_full', 'human sessions must not query api_tokens')
      const filters = new Map()
      return {
        select() { return this },
        eq(key, value) { filters.set(key, value); return this },
        is(key, value) { filters.set(key, value); return this },
        async maybeSingle() {
          if (table === 'profiles') {
            assert.equal(filters.get('id'), profile.id)
            return { data: profile, error: null }
          }
          const validToken = filters.get('token_hash') === tokenHash &&
            filters.get('scope') === 'full_access' && filters.get('revoked_at') === null
          return { data: validToken ? { id: 'token-fixture', name: 'Fixture Bakpau' } : null, error: null }
        },
      }
    },
  }
}

function responseFixture() {
  return {
    headers: new Map(),
    setHeader(key, value) { this.headers.set(key.toLowerCase(), value) },
    status(code) { this.statusCode = code; return this },
    json(payload) { this.payload = payload; return this },
    send(payload) { this.payload = payload; return this },
  }
}

function assertRequestId(payload, headers) {
  assert.match(payload.request_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  if (headers) assert.equal(headers.get('x-request-id'), payload.request_id)
}

function assertReplay(replay, original) {
  const { request_id: replayId, ...replayBody } = replay.payload
  const { request_id: originalId, ...originalBody } = original.payload
  assertRequestId(replay.payload)
  assertRequestId(original.payload)
  assert.notEqual(replayId, originalId)
  assert.deepEqual(replayBody, originalBody)
}

async function dispatch(path, { method = 'GET', role, stream, headers, query } = {}) {
  const req = Object.assign(stream ?? {}, {
    method, url: `/api/v2/${path}${query ? `?${new URLSearchParams(query)}` : ''}`, query: { ...query, route: path.split('/') },
    headers: { ...headersFor(role), ...(stream && { 'content-type': 'application/json' }), ...headers },
  })
  const res = responseFixture()
  await api(req, res)
  return { status: res.statusCode, payload: res.payload, headers: res.headers }
}

async function request(route, role, options, operation, { method = 'GET', headers, body } = {}) {
  const db = authDb(role)
  const calls = []
  const handler = withApi({ methods: [method], ...options, getClient: () => db }, async (context) => {
    calls.push(context)
    return operation ? operation(context) : { reached: true }
  })
  const res = responseFixture()
  await handler({ method, url: `/api/v2/${route}`, headers: { ...headersFor(role), ...headers }, body }, res)
  return { status: res.statusCode, payload: res.payload, headers: res.headers, calls }
}

function assertRejected(result, status, code) {
  assert.equal(result.status, status)
  assert.equal(result.payload.ok, false)
  assert.equal(result.payload.data, null)
  assert.equal(result.payload.error?.code, code)
  assertRequestId(result.payload, result.headers)
}

function assertReached(result, role) {
  assert.equal(result.status, 200)
  assertRequestId(result.payload, result.headers)
  const { request_id, ...body } = result.payload
  assert.deepEqual(body, { ok: true, data: { reached: true }, error: null })
  assert.equal(result.calls.length, 1)
  assert.equal(result.calls[0].actor.role, role)
  assert.equal(result.calls[0].actor.actorType, role === 'bakpau_full' ? 'ai_agent' : 'human')
}

test('dispatcher generates fresh request IDs for public success and routing errors', async () => {
  const health = await dispatch('health')
  assert.equal(health.status, 200)
  assert.deepEqual(health.payload.data, { service: 'purchasing-v2' })
  assertRequestId(health.payload, health.headers)
  const results = [await dispatch('missing'), await dispatch('boqs/missing/extra'), await dispatch('health', { method: 'POST' })]
  assertRejected(results[0], 404, 'NOT_FOUND')
  assertRejected(results[1], 404, 'NOT_FOUND')
  assertRejected(results[2], 405, 'METHOD_NOT_ALLOWED')
  assert.equal(new Set([health, ...results].map(result => result.payload.request_id)).size, 4)
})

test('validation details are optional and 5xx logs use the response request ID', async t => {
  const details = [{ field: 'qty', issue: 'Harus positif.' }]
  const invalid = await request('fixture', 'admin', {}, () => {
    throw new ApiError(422, 'VALIDATION_FAILED', 'Validasi gagal.', details)
  })
  assertRejected(invalid, 422, 'VALIDATION_FAILED')
  assert.deepEqual(invalid.payload.error, { code: 'VALIDATION_FAILED', message: 'Validasi gagal.', details })
  const log = t.mock.method(console, 'error', () => {})
  const unavailable = await request('fixture', 'admin', {}, () => { throw new Error('private diagnostic') })
  assertRejected(unavailable, 500, 'INTERNAL_ERROR')
  assert.equal(Object.hasOwn(unavailable.payload.error, 'details'), false)
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    [`[api/v2] request_id=${unavailable.payload.request_id} status=500 code=INTERNAL_ERROR`],
  ])
})

test('write quota follows a sliding window per actor across endpoints and methods', async t => {
  const previous = process.env.V2_WRITE_RATE_LIMIT
  t.after(() => {
    if (previous === undefined) delete process.env.V2_WRITE_RATE_LIMIT
    else process.env.V2_WRITE_RATE_LIMIT = previous
  })
  process.env.V2_WRITE_RATE_LIMIT = '2'
  const start = Date.now() - 120_000
  let now = start
  t.mock.method(Date, 'now', () => now)

  const write = (role, method, route = 'purchases') => request(route, role, {}, undefined, { method })
  assertReached(await write('admin', 'POST'), 'admin')
  now += 1_500
  assertReached(await write('admin', 'PATCH', 'projects'), 'admin')
  const limited = await write('admin', 'DELETE', 'vendors')
  assertRejected(limited, 429, 'RATE_LIMITED')
  assert.equal(limited.headers.get('retry-after'), '59')
  assert.equal(limited.calls.length, 0)
  assertReached(await write('admin', 'GET'), 'admin')
  assertReached(await write('operator', 'DELETE'), 'operator')
  assertReached(await write('bakpau_full', 'DELETE'), 'bakpau_full')
  now = start + 60_000
  assertReached(await write('admin', 'DELETE'), 'admin')
  const stillLimited = await write('admin', 'POST')
  assertRejected(stillLimited, 429, 'RATE_LIMITED')
  assert.equal(stillLimited.headers.get('retry-after'), '2')
  process.env.V2_WRITE_RATE_LIMIT = '0'
  assertReached(await write('admin', 'POST'), 'admin')
})

for (const [label, token, authStatus, registered, rejection] of [
  ['legacy dotted token', 'aaa.bbb.ccc', null, true, null],
  ['JWT-shaped legacy token', `${jwtHeader}.bbb.ccc`, 401, true, null],
  ['unregistered JWT-shaped token', `${jwtHeader}.bbb.ccc`, 401, false, 'INVALID_SESSION'],
  ['Auth outage', `${jwtHeader}.bbb.ccc`, 503, true, 'AUTH_UNAVAILABLE'],
]) {
  test(`Bearer ${label}: ${rejection ?? 'authenticates as ai_agent'}`, async t => {
    const hash = createHash('sha256').update(registered ? token : bakpauToken).digest('hex')
    const db = authDb('bakpau_full', hash)
    const getUser = t.mock.method(db.auth, 'getUser', async () => ({ error: { status: authStatus } }))
    const from = db.from
    const lookup = t.mock.fn()
    db.from = table => {
      assert.equal(table, 'api_tokens')
      const query = from(table)
      const maybeSingle = query.maybeSingle.bind(query)
      query.maybeSingle = () => { lookup(); return maybeSingle() }
      return query
    }

    const result = authenticate({ headers: { authorization: `Bearer ${token}` } }, db)
    if (rejection) await assert.rejects(result, { code: rejection, status: authStatus })
    else assert.equal((await result).actorType, 'ai_agent')
    assert.equal(getUser.mock.callCount(), authStatus === null ? 0 : 1)
    assert.equal(lookup.mock.callCount(), authStatus === 503 ? 0 : 1)
  })
}

// Exercise the shared policy with in-memory route fixtures, not the module registry.
for (const route of ['finance', 'upah', 'kasbon', 'boqs', 'invoices', 'customers']) {
  for (const role of ['operator', 'admin', 'bakpau_full']) {
    test(`${route}: ${role} ${role === 'operator' ? 'gets 403' : 'gets 200'}`, async () => {
      const result = await request(route, role, { roles: ['admin'] })
      if (role === 'operator') {
        assertRejected(result, 403, 'FORBIDDEN')
        assert.equal(result.calls.length, 0)
      } else {
        assertReached(result, role)
      }
    })
  }
}

for (const role of ['operator', 'admin', 'bakpau_full']) {
  test(`api-tokens: ${role} ${role === 'admin' ? 'gets 200' : 'gets 403'}`, async () => {
    const result = await request('api-tokens', role, { humanAdminOnly: true })
    if (role === 'admin') {
      assertReached(result, role)
    } else {
      assertRejected(result, 403, 'FORBIDDEN')
      assert.equal(result.calls.length, 0)
    }
  })
}

const adminId = 'a0000000-0000-4000-8000-000000000001'

async function requestUsers(role, db, { method = 'GET', segments = [], body, headers = {} } = {}) {
  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this },
    json(payload) { this.payload = payload; return this },
  }
  await createUsersRoute(() => db)({
    method, url: ['/api/v2/users', ...segments].join('/'), headers: { ...headersFor(role), ...headers }, body,
  }, res, segments)
  return { status: res.statusCode, payload: res.payload }
}

for (const role of ['operator', 'bakpau_full']) {
  test(`users: ${role} cannot list, create, edit or reset passwords`, async () => {
    const db = authDb(role)
    for (const [method, segments] of [
      ['GET', []], ['POST', []], ['PATCH', [adminId]], ['POST', [adminId, 'reset-password']],
    ]) {
      assertRejected(await requestUsers(role, db, { method, segments }), 403, 'FORBIDDEN')
    }
  })
}

test('users: human admin can list users, with only public Auth and profile fields', async () => {
  const db = authDb('admin')
  const createdAt = '2026-01-01T00:00:00Z'
  db.auth.admin = {
    async listUsers() {
      return { data: { users: [{ id: adminId, email: 'admin@example.test', created_at: createdAt,
        encrypted_password: 'must-not-appear', user_metadata: { private: true } }] }, error: null }
    },
  }
  const from = db.from
  db.from = table => {
    const query = from(table)
    if (table === 'profiles') {
      query.in = async () => ({ data: [{ id: adminId, full_name: 'Fixture Admin', role: 'admin', is_active: true }], error: null })
    }
    return query
  }
  const result = await requestUsers('admin', db)
  assert.equal(result.status, 200)
  assert.deepEqual(result.payload.data, { items: [{
    id: adminId, email: 'admin@example.test', full_name: 'Fixture Admin', role: 'admin', is_active: true,
    last_sign_in_at: null, created_at: createdAt,
  }], next_cursor: null })
})

test('users: admin cannot deactivate or demote their own profile', async () => {
  for (const body of [{ role: 'operator' }, { is_active: false }]) {
    const db = authDb('admin')
    db.auth.getUser = async () => ({ data: { user: { id: adminId } }, error: null })
    const from = db.from
    db.from = table => {
      if (table === 'idempotency_keys') return {
        insert() { return this }, select() { return this }, eq() { return this }, is() { return this },
        update() { return this }, async single() { return { data: { updated_at: '2026-01-01T00:00:00Z' } } },
        async maybeSingle() { return { data: { request_key: 'self-change' } } },
      }
      if (table === 'profiles') return {
        select() { return this }, eq() { return this },
        async maybeSingle() { return { data: { id: adminId, role: 'admin', is_active: true } } },
      }
      return from(table)
    }
    const result = await requestUsers('admin', db, {
      method: 'PATCH', segments: [adminId.toUpperCase()], body, headers: { 'idempotency-key': 'self-change' },
    })
    assertRejected(result, 400, 'INVALID_REQUEST')
  }
})

test('POST /users logs failed Auth compensation without exposing credentials', async t => {
  mockRouteDb(t, () => assert.fail('Unexpected network request'))
  const log = t.mock.method(console, 'error', () => {})
  const id = 'b0000000-0000-4000-8000-000000000002'
  const password = 'fixture-password'
  const db = authDb('admin')
  db.auth.admin = {
    async createUser() { return { data: { user: { id } }, error: null } },
    async deleteUser(userId) {
      assert.equal(userId, id)
      return { error: { code: 'unexpected_failure', message: `Delete failed: ${password} test-service-key` } }
    },
  }
  const from = db.from
  db.from = table => {
    if (table === 'idempotency_keys') return {
      insert() { return this }, update() { return this }, select() { return this }, eq() { return this }, is() { return this },
      async single() { return { data: { updated_at: '2026-01-01T00:00:00Z' } } },
      async maybeSingle() { return { data: { request_key: 'create-user' } } },
    }
    const query = from(table)
    query.upsert = profile => {
      assert.equal(profile.id, id)
      return query
    }
    query.single = async () => ({ error: { code: 'XX000', message: 'Profile upsert failed' } })
    return query
  }
  const result = await requestUsers('admin', db, { method: 'POST', headers: { 'idempotency-key': 'create-user' },
    body: { full_name: 'New User', email: 'new@example.test', role: 'operator', password } })
  assertRejected(result, 503, 'USERS_UNAVAILABLE')
  const cleanupLogs = log.mock.calls.filter(({ arguments: args }) => args[1]?.user_id === id)
  assert.deepEqual(cleanupLogs.map(({ arguments: args }) => args[1]), [
    { user_id: id, code: 'unexpected_failure', message: 'Delete failed: [redacted] [redacted]' },
  ])
})

for (const [route, options] of [
  ['finance', { roles: ['admin'] }],
  ['api-tokens', { humanAdminOnly: true }],
]) {
  test(`${route}: no session or token gets 401`, async () => {
    const result = await request(route, null, options)
    assertRejected(result, 401, 'AUTH_REQUIRED')
    assert.equal(result.calls.length, 0)
  })
}

for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  test(`atomicRpc: ${method} without Idempotency-Key gets 400`, async () => {
    const result = await request('finance', 'admin', { atomicRpc: true }, undefined, { method })
    assertRejected(result, 400, 'INVALID_IDEMPOTENCY_KEY')
    assert.equal(result.calls.length, 0)
  })
}

test('atomicRpc: write with Idempotency-Key receives the key and request hash', async () => {
  const result = await request('finance', 'admin', { atomicRpc: true, idempotent: true }, undefined, {
    method: 'POST', headers: { 'Idempotency-Key': 'finance-fixture-1' }, body: { amount: 1234 },
  })
  assertReached(result, 'admin')
  assert.equal(result.calls[0].idempotencyKey, 'finance-fixture-1')
  assert.match(result.calls[0].requestHash, /^[0-9a-f]{64}$/)
})

test('atomicRpc: GET does not require Idempotency-Key', async () => {
  assertReached(await request('finance', 'admin', { atomicRpc: true }), 'admin')
})

for (const [label, recordId] of [['missing', undefined], ['empty', ''], ['whitespace', ' \t']]) {
  test(`writeAuditLog: ${label} recordId gets 400 without inserting`, async () => {
    let auditAccess = 0
    const result = await request('finance', 'admin', { roles: ['admin'] }, ({ actor }) =>
      writeAuditLog({ actor, action: 'update', tableName: 'finance', recordId }, {
        from() { auditAccess++; throw new Error('audit storage must not be reached') },
      }), { method: 'POST' })
    assertRejected(result, 400, 'INVALID_RECORD_ID')
    assert.equal(result.calls.length, 1)
    assert.equal(auditAccess, 0)
  })
}

function mockRouteDb(t, handleBusinessRequest) {
  const env = { SUPABASE_URL: 'https://supabase.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service-key' }
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.origin, env.SUPABASE_URL)
    if (url.pathname === '/auth/v1/user') {
      const role = new Headers(init.headers).get('authorization').split('.')[1]
      return Response.json({ id: role === 'admin' ? adminId : 'operator-fixture', aud: 'authenticated' })
    }
    if (url.pathname === '/rest/v1/profiles') {
      const id = url.searchParams.get('id').slice(3)
      return Response.json([{ id, role: id === adminId ? 'admin' : 'operator', full_name: 'Fixture', is_active: true }])
    }
    if (url.pathname === '/rest/v1/api_tokens') {
      if (init.method === 'PATCH') return new Response(null, { status: 204 })
      return Response.json(url.searchParams.get('token_hash') === `eq.${bakpauHash}`
        ? [{ id: 'b0000000-0000-4000-8000-000000000001', name: 'Bakpau' }] : [])
    }
    return handleBusinessRequest(url, init)
  })
}

test('non-RPC idempotency releases 503 and 429 claims, then replays the successful retry', async t => {
  t.mock.method(console, 'error', () => {})
  const db = authDb('bakpau_full')
  const from = db.from
  let row
  let runs = 0
  let released = 0
  let saved = 0
  const claimedAt = '2026-02-01T00:00:00.123456+00:00'
  db.from = table => {
    if (table !== 'idempotency_keys') return from(table)
    const filters = new Map()
    const ownsClaim = () => {
      for (const field of ['actor_type', 'actor_id', 'request_key', 'request_hash', 'updated_at', 'response_status']) {
        assert.ok(filters.has(field), `missing lease filter: ${field}`)
        assert.equal(filters.get(field), row[field])
      }
    }
    return {
      insert(fields) {
        if (row) return { select: () => ({ single: () => ({ error: { code: '23505' } }) }) }
        row = { ...fields, updated_at: claimedAt, response_status: null }
        return { select: () => ({ single: () => ({ data: { updated_at: claimedAt } }) }) }
      },
      select() { return this },
      eq(field, value) { filters.set(field, value); return this },
      is(field, value) { return this.eq(field, value) },
      maybeSingle() { return { data: row } },
      delete() {
        return { eq: this.eq, is: this.is, then(resolve) { ownsClaim(); released++; row = null; return resolve({}) } }
      },
      update(fields) {
        return { ...this, maybeSingle() { ownsClaim(); saved++; Object.assign(row, fields); return { data: row } } }
      },
    }
  }
  const input = { method: 'POST', url: '/api/v2/retry-fixture', headers: {
    ...headersFor('bakpau_full'), 'idempotency-key': 'retry-fixture',
  } }
  const handler = withApi({ methods: ['POST'], idempotent: true, getClient: () => db }, () => {
    if (++runs === 1) throw new ApiError(503, 'UNAVAILABLE', 'Penyimpanan tidak tersedia.')
    if (runs === 2) throw new ApiError(429, 'RATE_LIMITED', 'Coba lagi nanti.')
    return apiResult({ id: adminId }, 201)
  })
  const responses = []
  for (let i = 0; i < 4; i++) {
    const res = responseFixture()
    await handler({ ...input }, res)
    responses.push(res)
  }
  assert.deepEqual(responses.map(res => res.statusCode), [503, 429, 201, 201])
  assert.deepEqual([released, saved, runs], [2, 1, 3])
  assertReplay(responses[3], responses[2])
})

test('failure to store a successful idempotent write preserves its status and body', async t => {
  const logged = t.mock.method(console, 'warn', () => {})
  mockRouteDb(t, (url, init) => {
    if (url.pathname === '/rest/v1/idempotency_keys') {
      if (init.method === 'POST') return Response.json({ updated_at: '2026-02-01T00:00:00Z' })
      assert.equal(init.method, 'PATCH')
      return Response.json({ code: '57014' }, { status: 500 })
    }
    assert.fail(`Unexpected resource: ${url.pathname}`)
  })
  const handler = withApi({ methods: ['POST'], idempotent: true }, () => apiResult({ id: adminId }, 201))
  const res = responseFixture()
  await handler({ method: 'POST', url: '/api/v2/save-fixture', headers: {
    ...headersFor('admin'), 'idempotency-key': 'save-fixture',
  } }, res)
  assert.equal(res.statusCode, 201)
  assert.deepEqual(res.payload.data, { id: adminId })
  assert.deepEqual(logged.mock.calls.map(call => call.arguments), [
    [`[api/v2] request_id=${res.payload.request_id} idempotency=save_failed`],
  ])
})

test('RPC business conflicts include stable reasons without disclosing database text', () => {
  for (const [message, reason, localized] of [
    [`Project ${adminId} does not exist or is DONE`, 'PROJECT_DONE', /Proyek tidak aktif/],
    ['Only an active project can receive costs', 'PROJECT_DONE', /Proyek tidak aktif/],
    ['Nilai kontrak proyek DONE tidak dapat diubah', 'PROJECT_DONE', /Proyek tidak aktif/],
    ['Beban operasional yang berasal dari Petty Cash harus di-void melalui modul Petty Cash', 'OPEX_LINKED_TO_PETTY_CASH', /modul Kas Kecil/],
    ['Payment must be positive and within the outstanding invoice balance', 'INVOICE_NOT_PAYABLE', /sisa tagihan/],
    ['Negative gross wages cannot be posted to Finance', 'NEGATIVE_GROSS_WAGES', /upah bruto negatif/],
    ['Kasbon is unavailable: wrong worker, wrong type, future date, or already selected', 'KASBON_UNAVAILABLE', /Kasbon tidak tersedia/],
    ['Only a live finalized purchase can be voided', 'PURCHASE_NOT_VOIDABLE', /pembelian final/],
    ['Entri Petty Cash sudah di-void', 'ALREADY_VOIDED', /sudah dibatalkan/],
    ['private constraint details', 'INVALID_STATE', /Status record/],
  ]) {
    const error = rpcError({ code: '23514', message })
    assert.deepEqual([error.status, error.code, error.details], [409, 'INVALID_STATE', [{ reason }]])
    assert.match(error.message, localized)
    assert.ok(!error.message.includes(message))
  }
})

test('a cold API registry import leaves the BOQ and invoice PDF dependency unloaded', () => {
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { createRequire } from 'node:module'
    const require = createRequire(import.meta.url)
    const pdf = require.resolve('pdf-lib')
    await import('./lib/v2/routes/registry.js')
    assert.equal(require.cache[pdf], undefined, 'registry import eagerly loaded pdf-lib')
    await import('pdf-lib')
    assert.ok(require.cache[pdf], 'pdf-lib must be observable in the cache when loaded')
  `], { cwd: new URL('../../', import.meta.url), stdio: 'pipe', timeout: 15_000 })
})

test('invoice PDFs show the exact balance after several large decimal payments', async t => {
  let brand
  mockRouteDb(t, url => {
    assert.equal(url.pathname, '/rest/v1/sales_invoices')
    return Response.json([{
      id: adminId, brand, invoice_number: 'TEST-1', status: 'TERBIT', total_amount: '9007199254740992.04',
      sales_invoice_items: [], sales_invoice_payments: [{ amount: '9007199254740992.01' }, { amount: '0.02' }],
    }])
  })
  for (brand of ['NOIR', 'KABINEKU']) {
    const result = await dispatch(`invoices/${adminId}/pdf`, { role: 'admin' })
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('content-type'), 'application/pdf')
    const pdf = await PDFDocument.load(result.payload)
    const textOps = pdf.getPages().flatMap(page => {
      const contents = page.node.Contents()
      const streams = contents instanceof PDFArray ? contents.asArray().map(ref => pdf.context.lookup(ref)) : [contents]
      return streams.map(stream => {
        assert.ok(stream instanceof PDFRawStream)
        return Buffer.from(decodePDFRawStream(stream).decode()).toString()
      })
    }).join('\n')
    const balance = Buffer.from('Rp 0,01').toString('hex').toUpperCase()
    assert.match(textOps, new RegExp(`<${balance}> Tj`, 'i'), brand)
  }
})

test('malformed or oversized JSON receives a correlated error from the dispatcher', async t => {
  mockRouteDb(t, () => assert.fail('Invalid body must not reach business storage'))
  const post = content => dispatch('boqs', {
    role: 'admin', method: 'POST', stream: Readable.from([Buffer.from(content)]),
  })
  const malformed = await post('{')
  assertRejected(malformed, 400, 'INVALID_JSON')
  assert.deepEqual(malformed.payload.error.details, [{ field: 'body', issue: 'JSON tidak valid.' }])
  assertRejected(await post(' '.repeat(1024 * 1024 + 1)), 413, 'BODY_TOO_LARGE')
})

test('native Upah and Kasbon routes enforce roles and pass only server-derived finalize credentials', async t => {
  const calls = []
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_finalize_upah_totalan')
    calls.push(JSON.parse(init.body))
    return Response.json({ is_final: true })
  })
  const invoke = async (role, method, module, segments, options = {}) => {
    const res = { setHeader() {}, status(code) { this.status = code; return this }, json(payload) { this.payload = payload } }
    await (module === 'upah' ? upah : kasbon)({ method, url: ['/api/v2', module, ...segments].join('/'),
      headers: { ...headersFor(role), ...options.headers }, body: options.body }, res, segments)
    return res
  }
  const detail = [adminId]
  for (const [module, segments, methods] of [
    ['upah', ['workers', ...detail], ['PATCH', 'DELETE']],
    ...['projects', 'items', 'totalan', 'penyesuaian'].flatMap(name => [
      ['upah', [name], ['GET', 'POST']],
      ['upah', [name, ...detail], name === 'totalan' ? ['GET', 'PATCH', 'DELETE'] : name === 'penyesuaian' ? ['DELETE'] : ['PATCH', 'DELETE']],
    ]),
    ['upah', ['totalan', ...detail, 'finalize'], ['POST']], ['upah', ['summary'], ['GET']],
    ['kasbon', ['balances'], ['GET']], ['kasbon', ['records'], ['GET', 'POST']], ['kasbon', ['records', ...detail], ['PATCH', 'DELETE']],
  ]) for (const method of methods) assertRejected(await invoke('operator', method, module, segments), 403, 'FORBIDDEN')
  const finalize = ['totalan', ...detail, 'finalize']
  const body = { project_ids: [adminId], kasbon_ids: [], carry_reason: 'Sisa upah' }
  assertRejected(await invoke('admin', 'POST', 'upah', finalize, { body }), 400, 'INVALID_IDEMPOTENCY_KEY')
  assert.equal(calls.length, 0)
  for (const role of ['admin', 'bakpau_full']) {
    const entry = await invoke(role, 'POST', 'upah', finalize, { body, headers: { 'idempotency-key': `finalize-${role}` } })
    assert.equal(entry.status, 201)
    assert.equal(entry.payload.data.is_final, true)
    const { p_payload: { request_hash, ...payload }, p_actor_type, p_request_key } = calls.at(-1)
    assert.equal(p_actor_type, role === 'admin' ? 'human' : 'ai_agent')
    assert.equal(p_request_key, `finalize-${role}`)
    assert.match(request_hash, /^[a-f0-9]{64}$/)
    assert.deepEqual(payload, { totalan_id: adminId, ...body })
  }
})

test('GET /finance/projects/:id returns worker names on wage entries', async t => {
  const id = 'c0000000-0000-4000-8000-000000000002'
  const project = { project_id: id, name: 'Workshop' }
  const wage = { id: adminId, worker_id: adminId, wage_type: 'HARIAN', amount: '125.50' }
  mockRouteDb(t, url => {
    assert.equal(url.searchParams.get('project_id'), `eq.${id}`)
    switch (url.pathname) {
      case '/rest/v1/v_project_finance_summary': return Response.json([project])
      case '/rest/v1/upah_entries': {
        // The name is only available if the worker relation is included.
        const workers = url.searchParams.get('select').includes('workers(full_name)')
          ? { full_name: 'Tukang A' } : undefined
        return Response.json([{ ...wage, workers }])
      }
      case '/rest/v1/finance_opening_balances':
      case '/rest/v1/project_closings':
      case '/rest/v1/project_extra_costs': return Response.json([])
      default: assert.fail(`Unexpected resource: ${url.pathname}`)
    }
  })
  const path = `finance/projects/${id}`
  assertRejected(await dispatch(path, { role: 'operator' }), 403, 'FORBIDDEN')
  for (const role of ['admin', 'bakpau_full']) {
    const result = await dispatch(path, { role })
    assert.equal(result.status, 200)
    assert.deepEqual(result.payload.data.upah_entries, [{ ...wage, worker_name: 'Tukang A', counted_in_summary: true }])
    assert.deepEqual(result.payload.data.cutoffs, { MATERIAL: null, UPAH: null, EXTRA: null })
  }
})

test('GET /finance/projects/:id retains rows and marks inclusion using each category cutoff', async t => {
  const cutoffs = { MATERIAL: '2026-01-10', UPAH: '2026-01-20', EXTRA: '2026-01-30' }
  const opening = Object.entries(cutoffs).map(([category, cutoff_date]) => ({ category, cutoff_date, amount: '100' }))
  const dateCases = ['2026-01-09', '2026-01-10', '2026-01-11', '2026-01-19', '2026-01-20', '2026-01-21',
    '2026-01-29', '2026-01-30', '2026-01-31']
  const wages = dateCases.map(work_date => ({ id: `w-${work_date}`, work_date, workers: null }))
  const costs = ['MATERIAL', 'OTHER'].flatMap(cost_category => dateCases.map(cost_date => ({
    id: `${cost_category}-${cost_date}`, cost_category, cost_date,
    bypass_cutoff: cost_date === (cost_category === 'MATERIAL' ? '2026-01-09' : '2026-01-29'),
  })))
  const project = { project_id: adminId, total_cost: '303' }
  const closing = { id: adminId, project_id: adminId, total_cost: '303' }
  const fixtures = {
    v_project_finance_summary: [project], finance_opening_balances: opening, project_closings: [closing],
    upah_entries: wages, project_extra_costs: costs,
  }
  mockRouteDb(t, url => {
    const rows = fixtures[url.pathname.slice('/rest/v1/'.length)]
    if (rows === costs && !url.searchParams.get('select').split(',').includes('bypass_cutoff')) {
      return Response.json(costs.map(({ bypass_cutoff, ...row }) => row))
    }
    return Response.json(rows)
  })
  const response = await dispatch(`finance/projects/${adminId}`, { role: 'admin' })
  assert.equal(response.status, 200)
  const { cutoffs: actual, opening_balances, closing: snapshot, upah_entries, extra_costs, ...summary } = response.payload.data
  assert.deepEqual([actual, opening_balances, snapshot, summary], [cutoffs, opening, closing, project])
  assert.deepEqual(upah_entries.filter(row => row.counted_in_summary).map(row => row.work_date), dateCases.slice(5))
  assert.deepEqual(extra_costs.filter(row => row.counted_in_summary).map(row => row.id), [
    'MATERIAL-2026-01-09', ...dateCases.slice(2).map(date => `MATERIAL-${date}`),
    'OTHER-2026-01-29', 'OTHER-2026-01-31',
  ])
  assert.deepEqual(upah_entries.map(row => row.id), wages.map(row => row.id))
  assert.deepEqual(extra_costs.map(row => row.id), costs.map(row => row.id))
  assert.ok([...upah_entries, ...extra_costs].every(row => typeof row.counted_in_summary === 'boolean'))
})

test('posting Finance extra costs forwards an optional boolean cutoff override', async t => {
  const calls = []
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_post_project_cost')
    calls.push(JSON.parse(init.body).p_payload)
    return Response.json({ id: adminId })
  })
  const post = (path, body, key) => dispatch(path, { role: 'admin', method: 'POST',
    stream: Readable.from([JSON.stringify(body)]), headers: { 'idempotency-key': key } })
  const path = `finance/projects/${adminId}/extra-costs`
  const expense = { cost_date: '2026-01-09', amount: '12.50', description: 'Biaya belum masuk saldo awal' }
  for (const bypass_cutoff of ['true', 1, null]) {
    assertRejected(await post(path, { ...expense, bypass_cutoff }, 'invalid-cutoff'), 400, 'INVALID_REQUEST')
  }
  assert.deepEqual(calls, [])
  assert.equal((await post(path, { ...expense, bypass_cutoff: true }, 'bypass-cutoff')).status, 201)
  assert.equal((await post('finance/extra-costs', { ...expense, project_id: adminId }, 'default-cutoff')).status, 201)
  assert.deepEqual(calls.map(({ request_hash, ...payload }) => payload), [true, false].map(bypass_cutoff => ({
    ...expense, kind: 'extra_cost', project_id: adminId, cost_category: 'OTHER', receipt_path: null, bypass_cutoff,
  })))
})

test('GET /ops/summary serves the same operational counts and recent purchases to all three roles', async t => {
  const previous = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  t.after(() => { if (previous !== undefined) process.env.DATABASE_URL = previous })
  const warehouse = { id: 'purchase-3', purchase_ref: 'NB-003', purchase_date: '2026-01-03', payment_status: 'PAID',
    shipping_cost: '0.02', extra_cost: '0', vendor: { name: 'Supplier A' }, project: null }
  const project = { id: 'purchase-1', purchase_ref: 'NB-001', purchase_date: '2026-01-01', payment_status: 'UNPAID',
    shipping_cost: '0.05', extra_cost: '0.10', vendor: { name: 'Supplier B' }, project: { code: 'P-01', name: 'Workshop' } }
  const projectItems = [
    { id: 'line-1', purchase_id: project.id, qty: '2.5', unit_price: '40.01' },
    { id: 'line-2', purchase_id: project.id, qty: '1', unit_price: '0.01' },
  ]
  mockRouteDb(t, url => {
    const q = url.searchParams
    switch (url.pathname) {
      case '/rest/v1/purchase_requests':
        assert.equal(q.get('status'), 'in.(OPEN,PARTIAL)')
        return Response.json([{ id: 'pr-1' }, { id: 'pr-2' }])
      case '/rest/v1/projects':
        assert.equal(q.get('status'), 'eq.ACTIVE')
        return Response.json([{ id: 'p-1' }])
      case '/rest/v1/purchases':
        assert.equal(q.get('voided_at'), 'is.null')
        if (q.has('finalized_at')) {
          assert.equal(q.get('finalized_at'), 'not.is.null')
          assert.equal(q.get('allocation_type'), 'eq.project')
          return Response.json([{ id: project.id }, { id: 'purchase-2' }])
        }
        assert.equal(q.get('order'), 'created_at.desc,id.desc')
        assert.equal(q.get('limit'), '5')
        return Response.json([warehouse, project])
      case '/rest/v1/purchase_items':
        if (q.get('purchase_id').includes('purchase-2')) {
          return Response.json([...projectItems, { id: 'line-3', purchase_id: 'purchase-2', qty: '2' }])
        }
        return Response.json([...projectItems, { purchase_id: warehouse.id, qty: '1', unit_price: '9007199254740992.03' }])
      case '/rest/v1/handover_items':
        assert.equal(q.get('handover.confirmed_at'), 'not.is.null')
        return Response.json([{ project_purchase_item_id: 'line-1', qty: '1' },
          { project_purchase_item_id: 'line-3', qty: '2' }])
      default: assert.fail(`Unexpected resource: ${url.pathname}`)
    }
  })
  assertRejected(await dispatch('ops/summary'), 401, 'AUTH_REQUIRED')
  const expected = { open_pr_count: 2, ready_handover_count: 1, active_project_count: 1, recent_purchases: [
    { id: warehouse.id, purchase_no: 'NB-003', purchase_date: '2026-01-03', vendor_name: 'Supplier A',
      project_code: null, project_name: null, total_amount: '9007199254740992.05', payment_status: 'PAID' },
    { id: project.id, purchase_no: 'NB-001', purchase_date: '2026-01-01', vendor_name: 'Supplier B',
      project_code: 'P-01', project_name: 'Workshop', total_amount: '100.185', payment_status: 'UNPAID' },
  ] }
  for (const role of ['operator', 'admin', 'bakpau_full']) {
    const response = await dispatch('ops/summary', { role })
    assert.equal(response.status, 200, role)
    assertRequestId(response.payload, response.headers)
    const { request_id, ...body } = response.payload
    assert.deepEqual(body, { ok: true, data: expected, error: null }, role)
  }
})

test('GET /projects list and detail expose contract_value only to admin and Bakpau', async t => {
  const project = { id: adminId, code: 'P-01', name: 'Project 01', status: 'ACTIVE' }
  const privateProject = { ...project, contract_value: '9000.50' }
  mockRouteDb(t, url => {
    assert.equal(url.pathname, '/rest/v1/projects')
    return Response.json([privateProject])
  })
  for (const role of ['operator', 'admin', 'bakpau_full']) {
    const expected = role === 'operator' ? project : privateProject
    const list = await dispatch('projects', { role })
    assert.equal(list.status, 200)
    assert.deepEqual(list.payload.data, { items: [expected], next_cursor: null })
    const detail = await dispatch(`projects/${project.id}`, { role })
    assert.equal(detail.status, 200)
    assert.deepEqual(detail.payload.data, expected)
  }
})

test('POST and PATCH /projects protect contract_value on fresh writes and legacy replay', async t => {
  const previousUrl = process.env.DATABASE_URL
  delete process.env.DATABASE_URL
  t.after(() => { if (previousUrl !== undefined) process.env.DATABASE_URL = previousUrl })
  let project = { id: adminId, code: 'P-01', name: 'Project 01', status: 'ACTIVE', contract_value: '9000.50' }
  let replayHash
  const mutations = []
  mockRouteDb(t, (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null
    switch (url.pathname) {
      case '/rest/v1/idempotency_keys':
        if (init.method === 'POST' && body.request_key === 'legacy-edit') {
          replayHash = body.request_hash
          return Response.json({ code: '23505' }, { status: 409 })
        }
        if (init.method === 'POST') return Response.json({ updated_at: '2026-01-01T00:00:00Z' })
        if (init.method === 'GET') return Response.json([{ request_hash: replayHash, response_status: 200,
          response_body: { ok: true, data: project, error: null } }])
        assert.equal(init.method, 'PATCH')
        return Response.json({ request_key: url.searchParams.get('request_key').slice(3) })
      case '/rest/v1/projects':
        if (init.method === 'GET') return Response.json([project])
        mutations.push([init.method, body])
        project = { ...project, ...body }
        return Response.json(init.method === 'POST' ? project : [project])
      case '/rest/v1/audit_logs': return new Response(null, { status: 201 })
      default: assert.fail(`Unexpected resource: ${url.pathname}`)
    }
  })
  const detail = `projects/${adminId}`
  const write = (role, method, path, body, key = `${role}-${method}`) => dispatch(path, {
    role, method, headers: { 'idempotency-key': key }, stream: Readable.from([JSON.stringify(body)]),
  })
  for (const [method, path, fields] of [
    ['POST', 'projects', { code: 'NEW', name: 'New Project' }], ['PATCH', detail, {}],
  ]) {
    const denied = await write('operator', method, path, { ...fields, contract_value: '3500' })
    assertRejected(denied, 403, 'FORBIDDEN')
    assert.equal(denied.payload.error.message, 'Hanya Admin yang dapat mengatur nilai kontrak proyek.')
  }
  assertRejected(await write('operator', 'PATCH', detail, { contract_value: null }, 'legacy-edit'), 403, 'FORBIDDEN')
  assert.equal(replayHash, undefined, 'write authorization precedes replay')
  assert.deepEqual(mutations, [])

  const replay = await write('operator', 'PATCH', detail, { name: project.name }, 'legacy-edit')
  assert.equal(replay.status, 200)
  assert.equal(replay.payload.data.name, project.name)
  assert.equal(Object.hasOwn(replay.payload.data, 'contract_value'), false)
  assert.deepEqual(mutations, [])

  const created = await write('admin', 'POST', 'projects', { code: 'NEW', name: 'New Project', contract_value: '3500' })
  assert.equal(created.status, 201)
  assert.equal(created.payload.data.contract_value, '3500')
  const updated = await write('admin', 'PATCH', `projects/${created.payload.data.id}`, { contract_value: '4000' })
  assert.equal(updated.status, 200)
  assert.equal(updated.payload.data.contract_value, '4000')
  assert.deepEqual(mutations.map(([method, data]) => [method, data.contract_value]), [['POST', '3500'], ['PATCH', '4000']])
})

test('company Finance routes reject operators and serve admin and Bakpau', async t => {
  const calls = []
  const expenseId = 'c0000000-0000-4000-8000-000000000001'
  const breakdown = { GAJI: '125.50', BEBAN_WS: '0', OPERASIONAL: '0', LAINNYA: '0' }
  mockRouteDb(t, (url, init) => {
    const resource = url.pathname.slice('/rest/v1/'.length)
    calls.push({ resource, query: url.searchParams, body: init.body ? JSON.parse(init.body) : null })
    if (resource === 'v_company_finance_summary') return Response.json({ net_margin: '749.50', operating_expenses_by_category: breakdown })
    if (resource === 'company_operating_expenses') {
      const items = url.searchParams.get('select') === 'category,amount::text'
        ? [{ category: 'GAJI', amount: '125.50' }]
        : [{ id: expenseId }, { id: adminId }]
      return Response.json(items)
    }
    if (resource === 'rpc/rpc_post_operating_expense') return Response.json({ id: expenseId })
    if (resource === 'rpc/rpc_void_operating_expense') return Response.json({ id: expenseId, voided_at: '2026-02-01T00:00:00Z' })
    throw new Error(`Unexpected Finance request: ${resource}`)
  })
  const invoke = async (role, method, segments, { body, query, key } = {}) => {
    const res = { setHeader() {}, status(code) { this.status = code; return this }, json(payload) { this.payload = payload } }
    const headers = { ...headersFor(role), ...(key && { 'idempotency-key': key }) }
    await finance({ method, url: ['/api/v2/finance', ...segments].join('/'), headers, query, body }, res, segments)
    return res
  }
  const collection = ['operating-expenses']
  const voidPath = [...collection, expenseId, 'void']
  for (const [method, segments] of [['GET', ['company']], ['GET', collection], ['POST', collection], ['POST', voidPath]]) {
    assertRejected(await invoke('operator', method, segments), 403, 'FORBIDDEN')
  }
  for (const segments of [collection, voidPath]) {
    assertRejected(await invoke('admin', 'POST', segments), 400, 'INVALID_IDEMPOTENCY_KEY')
  }
  assertRejected(await invoke('admin', 'GET', collection, { query: { from: '2026-02-01', to: '2026-01-01' } }), 400, 'INVALID_REQUEST')
  assert.equal(calls.length, 0)

  for (const role of ['admin', 'bakpau_full']) {
    const summary = await invoke(role, 'GET', ['company'])
    assert.equal(summary.status, 200)
    assert.equal(summary.payload.data.net_margin, '749.50')
    assert.deepEqual(summary.payload.data.operating_expenses_by_category, breakdown)
    const list = await invoke(role, 'GET', collection, { query: { category: 'GAJI', from: '2026-01-01', to: '2026-01-31', limit: '1' } })
    assert.equal(list.status, 200)
    assert.deepEqual(list.payload.data, { items: [{ id: expenseId }], next_cursor: '1', period_total: '125.5',
      period_by_category: { ...breakdown, GAJI: '125.5' } })
    const params = calls.at(-2).query
    assert.equal(params.get('category'), 'eq.GAJI')
    assert.deepEqual(params.getAll('expense_date'), ['gte.2026-01-01', 'lte.2026-01-31'])
    assert.equal(params.get('voided_at'), 'is.null')
    const history = await invoke(role, 'GET', collection, { query: { include_voided: 'true' } })
    assert.equal(history.status, 200)
    assert.equal(calls.at(-2).query.has('voided_at'), false)

    const expense = { expense_date: '2026-01-31', category: 'GAJI', description: 'Gaji', amount: '125.50' }
    const reason = { reason: 'Duplikat' }
    for (const [segments, body, rpc, expectedStatus, expectedPayload] of [
      [collection, expense, 'rpc_post_operating_expense', 201, { ...expense, receipt_path: null, notes: null }],
      [voidPath, reason, 'rpc_void_operating_expense', 200, { expense_id: expenseId, ...reason }],
    ]) {
      const key = `${rpc}-${role}`
      const res = await invoke(role, 'POST', segments, { body: { ...body, created_by: expenseId, p_actor_type: 'operator' }, key })
      assert.equal(res.status, expectedStatus)
      const { resource, body: args } = calls.at(-1)
      assert.equal(resource, `rpc/${rpc}`)
      const { p_actor_type, p_actor_id, p_request_key, p_payload: { request_hash, ...payload } } = args
      assert.equal(p_actor_type, role === 'admin' ? 'human' : 'ai_agent')
      assert.equal(p_actor_id, role === 'admin' ? adminId : 'b0000000-0000-4000-8000-000000000001')
      assert.equal(p_request_key, key)
      assert.match(request_hash, /^[a-f0-9]{64}$/)
      assert.deepEqual(payload, expectedPayload)
    }
  }
})

test('operating expense period totals are exact, inclusive and independent of the page and void history', async t => {
  const rows = [
    { id: '999', category: 'GAJI', expense_date: '2026-02-01', amount: '900', voided_at: null },
    { id: '998', category: 'OPERASIONAL', expense_date: '2026-01-31', amount: '800', voided_at: '2026-02-01' },
    { id: '997', category: 'BEBAN_WS', expense_date: '2026-01-31', amount: '9007199254740992.03', voided_at: null },
    { id: '996', category: 'GAJI', expense_date: '2026-01-01', amount: '0.02', voided_at: null },
    { id: '995', category: 'LAINNYA', expense_date: '2026-01-01', amount: '2.55', voided_at: null },
    { id: '994', category: 'GAJI', expense_date: '2025-12-31', amount: '700', voided_at: null },
    ...Array.from({ length: 201 }, (_, i) => ({ id: String(i).padStart(3, '0'), category: 'GAJI',
      expense_date: '2026-01-10', amount: '0.01', voided_at: null })),
  ]
  mockRouteDb(t, url => {
    assert.equal(url.pathname, '/rest/v1/company_operating_expenses')
    const q = url.searchParams
    const [from, to] = ['gte.', 'lte.'].map(op => q.getAll('expense_date').find(value => value.startsWith(op))?.slice(4))
    const category = q.get('category')?.slice(3)
    const selected = rows.filter(row => (!from || row.expense_date >= from) && (!to || row.expense_date <= to) &&
      (!category || row.category === category) && (!q.has('voided_at') || row.voided_at === null))
    const byDate = q.get('order').startsWith('expense_date.desc')
    selected.sort((a, b) => byDate ? b.expense_date.localeCompare(a.expense_date) || b.id.localeCompare(a.id) : a.id.localeCompare(b.id))
    const offset = Number(q.get('offset')), limit = Number(q.get('limit'))
    return Response.json(selected.slice(offset, offset + limit))
  })
  const list = query => dispatch('finance/operating-expenses', { role: 'admin', query })
  const range = { from: '2026-01-01', to: '2026-01-31', limit: '1' }
  const period = { period_total: '9007199254740996.61',
    period_by_category: { GAJI: '2.03', BEBAN_WS: '9007199254740992.03', OPERASIONAL: '0', LAINNYA: '2.55' } }
  const first = await list(range)
  assert.equal(first.status, 200)
  assert.deepEqual(first.payload.data, { items: [rows[2]], next_cursor: '1', ...period })
  const history = await list({ ...range, include_voided: 'true' })
  assert.equal(history.status, 200)
  assert.deepEqual(history.payload.data, { items: [rows[1]], next_cursor: '1', ...period })
  const last = await list({ ...range, category: 'GAJI', cursor: '201', include_voided: 'true' })
  assert.equal(last.status, 200)
  assert.deepEqual(last.payload.data, { items: [rows[3]], next_cursor: null, period_total: '2.03',
    period_by_category: { GAJI: '2.03', BEBAN_WS: '0', OPERASIONAL: '0', LAINNYA: '0' } })
  for (const query of [{ from: '2026-02-30' }, { to: '01-31-2026' }, { from: '2026-02-01', to: '2026-01-31' }]) {
    assertRejected(await list(query), 400, 'INVALID_REQUEST')
  }
})

test('petty cash list separates exact global totals, filtered period totals and statement pages', async t => {
  const project = { code: 'P-01', name: 'Project 01' }
  const rows = [
    { id: '4', entry_date: '2026-02-01', entry_type: 'EXPENSE', allocation_type: 'PROJECT', amount: '100.00', voided_at: '2026-02-02', project },
    { id: '3', entry_date: '2026-02-01', entry_type: 'EXPENSE', allocation_type: 'PROJECT', amount: '0.03', voided_at: null, project },
    { id: '2', entry_date: '2026-02-01', entry_type: 'EXPENSE', allocation_type: 'OPERATING', amount: '0.02', voided_at: null, project: null },
    { id: '1', entry_date: '2026-01-31', entry_type: 'TOPUP', allocation_type: null, amount: '999999999999.99', voided_at: null, project: null },
    ...Array.from({ length: 200 }, (_, i) => ({ id: `0${String(i).padStart(3, '0')}`, entry_date: '2026-01-30',
      entry_type: 'TOPUP', allocation_type: null, amount: '999999999999.99', voided_at: null, project: null })),
  ]
  let calls = 0
  mockRouteDb(t, (url, init) => {
    assert.equal(init.method, 'GET')
    assert.equal(url.pathname, '/rest/v1/petty_cash_entries')
    calls++
    const q = url.searchParams
    const ascending = q.get('order') === 'id.asc'
    let items = rows.filter(row => (!q.has('voided_at') || row.voided_at === null) &&
      (!q.has('entry_type') || q.get('entry_type') === `eq.${row.entry_type}`) &&
      (!q.has('allocation_type') || q.get('allocation_type') === `eq.${row.allocation_type}`) &&
      q.getAll('entry_date').every(value => value.startsWith('gte.')
        ? row.entry_date >= value.slice(4) : row.entry_date <= value.slice(4)))
    if (ascending) items = items.reverse()
    const offset = Number(q.get('offset')), limit = Number(q.get('limit'))
    return Response.json(items.slice(offset, offset + limit).map(row => {
      const item = { ...row }
      if (!q.get('select').includes('project:projects(code,name)')) delete item.project
      if (!q.get('select').includes('amount::text')) item.amount = Number(item.amount)
      return item
    }))
  })
  const get = (role, query = {}) => dispatch('petty-cash', { role, query })
  assertRejected(await get('operator'), 403, 'FORBIDDEN')
  for (const query of [{ from: '2026-02-30' }, { from: '2026-02-02', to: '2026-02-01' }, { entry_type: 'VOID' },
    { allocation_type: 'project' }, { include_voided: 'yes' }, { limit: '201' }, { cursor: '-1' }]) {
    assertRejected(await get('admin', query), 400, 'INVALID_REQUEST')
  }
  assert.equal(calls, 0)

  const totals = { balance: '200999999999997.94', total_topup: '200999999999997.99', total_expense: '0.05' }
  const filters = { from: '2026-02-01', to: '2026-02-01', entry_type: 'EXPENSE', allocation_type: 'PROJECT', limit: '1' }
  const period = { ...totals, period_topup: '0', period_expense: '0.03' }
  for (const role of ['admin', 'bakpau_full']) {
    const list = await get(role, filters)
    assert.equal(list.status, 200)
    assert.deepEqual(list.payload.data, { ...period, items: [rows[1]], next_cursor: null })
  }
  const history = await get('admin', { ...filters, include_voided: 'true' })
  assert.equal(history.status, 200)
  assert.deepEqual(history.payload.data, { ...period, items: [rows[0]], next_cursor: '1' })
  const next = await get('admin', { ...filters, include_voided: 'true', cursor: '1' })
  assert.deepEqual(next.payload.data, { ...period, items: [rows[1]], next_cursor: null })
})

test('petty cash writes validate allocations and restrict top-up, expenses and void to admin and Bakpau', async t => {
  // This contract test should not consume the shared fixture's write quota.
  const previousLimit = process.env.V2_WRITE_RATE_LIMIT
  process.env.V2_WRITE_RATE_LIMIT = '0'
  t.after(() => {
    if (previousLimit === undefined) delete process.env.V2_WRITE_RATE_LIMIT
    else process.env.V2_WRITE_RATE_LIMIT = previousLimit
  })
  const id = adminId
  const voidPath = `petty-cash/${id}/void`
  const topup = { entry_date: '2026-02-01', amount: '2500.25' }
  const expense = { entry_date: topup.entry_date, description: 'Paralon', allocation_type: 'PROJECT',
    project_id: id, cost_category: 'MATERIAL', qty: '2.5', unit_price: '40.01', receipt_path: 'nota/paralon.jpg' }
  const operating = { entry_date: topup.entry_date, description: 'Token listrik', allocation_type: 'OPERATING',
    cost_category: 'BEBAN_WS', project_id: null, amount: '50.10' }
  const paths = ['petty-cash/topups', 'petty-cash/expenses', voidPath]
  const post = (role, path, body, key = 'petty-cash-test') => dispatch(path, { role, method: 'POST',
    stream: Readable.from([JSON.stringify(body)]), headers: key ? { 'idempotency-key': key } : {} })
  const calls = []
  mockRouteDb(t, (url, init) => {
    const rpc = url.pathname.split('/').at(-1)
    const args = JSON.parse(init.body)
    calls.push({ rpc, args })
    if (rpc === 'rpc_void_petty_cash_entry') {
      if (args.p_payload.reason === 'Sudah batal') return Response.json({ code: '23514' }, { status: 400 })
      if (args.p_payload.reason === 'Tidak ada') return Response.json({ code: 'P0002' }, { status: 400 })
      return Response.json({ id, voided_at: '2026-02-02T00:00:00Z' })
    }
    return Response.json({ id })
  })
  for (const path of paths) {
    assertRejected(await post('operator', path, {}), 403, 'FORBIDDEN')
    assertRejected(await post('admin', path, {}, null), 400, 'INVALID_IDEMPOTENCY_KEY')
  }
  for (const [path, body] of [
    [paths[0], { ...topup, amount: '0.00' }],
    [paths[1], { ...expense, project_id: null }],
    [paths[1], { ...expense, project_id: 'not-a-uuid' }],
    [paths[1], { ...expense, cost_category: 'BEBAN_WS' }],
    [paths[1], { ...operating, project_id: id }],
    [paths[1], { ...operating, cost_category: 'EXTRA' }],
    [paths[1], { ...operating, allocation_type: 'WAREHOUSE' }],
    [paths[1], { ...expense, qty: 0 }],
    [paths[1], { ...expense, unit_price: -1 }],
    [paths[1], { ...expense, unit_price: null }],
    [paths[1], { ...operating, amount: 0 }],
    [paths[1], { ...expense, bypass_cutoff: 'true' }],
    [paths[1], { ...expense, bypass_cutoff: null }],
    [voidPath, { reason: ' ' }],
    ['petty-cash/not-a-uuid/void', { reason: 'Duplikat' }],
  ]) assertRejected(await post('admin', path, body), 400, 'INVALID_REQUEST')
  assert.deepEqual(calls, [])

  for (const role of ['admin', 'bakpau_full']) {
    for (const [path, body, rpc, expected, status = 201] of [
      [paths[0], topup, 'rpc_post_petty_cash_topup', { ...topup, description: 'Top Up Kas Kecil', receipt_path: null, notes: null }],
      [paths[1], { ...expense, bypass_cutoff: true }, 'rpc_post_petty_cash_expense', { ...expense, bypass_cutoff: true, notes: null }],
      [paths[1], operating, 'rpc_post_petty_cash_expense', { ...operating, bypass_cutoff: false, qty: 1, receipt_path: null, notes: null }],
      [voidPath, { reason: ' Duplikat ' }, 'rpc_void_petty_cash_entry', { entry_id: id, reason: 'Duplikat' }, 200],
    ]) {
      const key = `${role}-${calls.length}`
      const result = await post(role, path, { ...body, p_actor_type: 'operator' }, key)
      assert.equal(result.status, status)
      assert.equal(result.payload.data.id, id)
      const { rpc: actual, args } = calls.at(-1)
      assert.equal(actual, rpc)
      assert.equal(args.p_actor_type, role === 'admin' ? 'human' : 'ai_agent')
      assert.equal(args.p_actor_id, role === 'admin' ? adminId : 'b0000000-0000-4000-8000-000000000001')
      assert.equal(args.p_request_key, key)
      const { request_hash, ...payload } = args.p_payload
      assert.match(request_hash, /^[a-f0-9]{64}$/)
      assert.deepEqual(payload, expected)
    }
  }
  assertRejected(await post('admin', voidPath, { reason: 'Sudah batal' }, 'already-void'), 409, 'INVALID_STATE')
  assertRejected(await post('admin', voidPath, { reason: 'Tidak ada' }, 'missing-entry'), 404, 'NOT_FOUND')
})

async function invokeProcurement(role, method, module, segments, { body, query, key } = {}) {
  const res = { setHeader() {}, status(code) { this.status = code; return this }, json(payload) { this.payload = payload } }
  const route = { handovers, purchases, 'purchase-requests': purchaseRequests }[module]
  await route({ method, url: ['/api/v2', module, ...segments].join('/'), body, query,
    headers: { ...headersFor(role), ...(key && { 'idempotency-key': key }) } }, res, segments)
  return res
}

function mockProcurementSql(t, query) {
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = 'postgresql://test@127.0.0.1:1/test'
  t.after(() => { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous })
  return t.mock.method(pg.Pool.prototype, 'connect', async () => ({ query, release() {} }))
}

test('POST /upah/workers commits the worker and audit together, or rolls back on audit failure', async t => {
  t.mock.method(console, 'error', () => {})
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/idempotency_keys')
    if (init.method === 'POST') return Response.json({ updated_at: '2026-01-01T00:00:00Z' })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    assert.equal(init.method, 'PATCH')
    return Response.json({ request_key: url.searchParams.get('request_key').slice(3) })
  })
  const committed = []
  let tx, failAudit = false
  const connect = mockProcurementSql(t, async (sql, args) => {
    if (sql === 'BEGIN') { assert.equal(tx, undefined); tx = {}; return }
    assert.ok(tx, 'worker and audit must both run inside the transaction')
    if (sql === 'SET LOCAL ROLE service_role') return
    if (sql.startsWith('INSERT INTO public.workers ')) {
      tx.worker = { full_name: args[0], id: args[1] }
      return { rows: [tx.worker] }
    }
    if (sql.startsWith('INSERT INTO public.audit_logs')) {
      assert.deepEqual(args, ['human', adminId, 'Fixture', 'create', 'workers', tx.worker.id, null, tx.worker])
      if (failAudit) throw Object.assign(new Error('Audit unavailable'), { code: 'XX000' })
      tx.audit = args[7]
      return
    }
    if (sql === 'COMMIT') {
      assert.deepEqual(tx.audit, tx.worker, 'audit must already exist at commit')
      committed.push(tx.worker)
    } else {
      assert.equal(sql, 'ROLLBACK')
      assert.ok(tx.worker, 'the worker insert must have succeeded before the audit error')
    }
    tx = undefined
  })
  const post = (full_name, key) => dispatch('upah/workers', { method: 'POST', role: 'admin',
    headers: { 'idempotency-key': key }, stream: Readable.from([JSON.stringify({ full_name })]) })
  const success = await post('Tukang A', 'worker-commit')
  assert.equal(success.status, 201)
  assert.equal(success.payload.data.full_name, 'Tukang A')
  assert.deepEqual(committed, [success.payload.data])

  failAudit = true
  assertRejected(await post('Tukang B', 'worker-rollback'), 503, 'UNAVAILABLE')
  assert.equal(tx, undefined)
  assert.deepEqual(committed, [success.payload.data])
  assert.equal(connect.mock.callCount(), 2)
})

test('POST /invoices/:id/cancel returns 409 when the RPC rejects a partially paid invoice', async t => {
  const id = 'b0000000-0000-4000-8000-000000000003'
  const message = 'Invoice yang sudah memiliki pembayaran tidak dapat dibatalkan.'
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_issue_or_pay_invoice')
    assert.equal(init.method, 'POST')
    const { p_payload: payload } = JSON.parse(init.body)
    assert.equal(payload.invoice_id, id)
    assert.equal(payload.action, 'cancel')
    return Response.json({ code: '23514', message }, { status: 400 })
  })
  const result = await dispatch(`invoices/${id}/cancel`, { method: 'POST', role: 'admin',
    headers: { 'idempotency-key': 'cancel-partially-paid' } })
  assertRejected(result, 409, 'INVALID_STATE')
  assert.deepEqual(result.payload.error.details, [{ reason: 'INVOICE_NOT_CANCELLABLE' }])
})

test('GET /admin/health permits Admin and Bakpau but not Operator', async t => {
  mockRouteDb(t, () => assert.fail('Admin health uses the read-only SQL transaction'))
  const statements = []
  const connect = mockProcurementSql(t, async sql => {
    statements.push(sql.trim())
    return { rows: [] }
  })
  assertRejected(await dispatch('admin/health', { role: 'operator' }), 403, 'FORBIDDEN')
  assert.equal(connect.mock.callCount(), 0)
  for (const role of ['admin', 'bakpau_full']) {
    const result = await dispatch('admin/health', { role })
    assert.equal(result.status, 200)
    assert.equal(result.payload.error, null)
    assert.equal(result.payload.data.ok, true)
    assertRequestId(result.payload, result.headers)
    assert.match(statements[2], /^SET TRANSACTION .*READ ONLY$/)
    assert.equal(statements.at(-1), 'COMMIT')
    statements.length = 0
  }
})

test('pending-items queues return one page per query for operators, admins and Bakpau', async t => {
  mockRouteDb(t, () => assert.fail('Queue rows must not require extra REST calls'))
  const material = { material_id: adminId, material_name: 'Multipleks', unit: 'lembar' }
  const pr = { ...material, purchase_request_item_id: 'pr-item', purchase_request_id: 'pr', request_ref: 'PR-1',
    project_id: null, project_code: null, project_name: null, reference_price: '125000.50',
    qty_requested: '3.25', qty_purchased: '1.10', qty_remaining: '2.15' }
  const handover = { ...material, project_purchase_item_id: 'purchase-item', purchase_id: 'purchase', purchase_ref: 'PB-1',
    project_id: adminId, project_code: 'P-1', project_name: 'Proyek 1',
    qty_purchased: '1.10', qty_handed_over: '0.35', qty_remaining: '0.75' }
  const calls = []
  mockProcurementSql(t, async (sql, params) => {
    if (!params) return { rows: [] }
    const row = sql.includes('AS purchase_request_item_id') ? pr : handover
    calls.push({ row, params })
    return { rows: params[1] === 0 ? [row, row] : [row] }
  })
  for (const [module, row] of [['purchase-requests', pr], ['handovers', handover]]) {
    const path = ['pending-items']
    assertRejected(await invokeProcurement(null, 'GET', module, path), 401, 'AUTH_REQUIRED')
    assertRejected(await invokeProcurement('operator', 'POST', module, path), 405, 'METHOD_NOT_ALLOWED')
    assertRejected(await invokeProcurement('operator', 'GET', module, path, { query: { limit: '201' } }), 400, 'INVALID_REQUEST')
    for (const role of ['operator', 'admin', 'bakpau_full']) {
      const before = calls.length
      const first = await invokeProcurement(role, 'GET', module, path, { query: { limit: '1' } })
      assert.equal(first.status, 200)
      assert.deepEqual(first.payload.data, { items: [row], next_cursor: '1' })
      const last = await invokeProcurement(role, 'GET', module, path, { query: { limit: '1', cursor: first.payload.data.next_cursor } })
      assert.equal(last.status, 200)
      assert.deepEqual(last.payload.data, { items: [row], next_cursor: null })
      assert.deepEqual(calls.slice(before), [{ row, params: [2, 0] }, { row, params: [2, 1] }])
    }
  }
  assert.equal(calls.length, 12)
})

test('POST /handovers uses one RPC for draft and auto-confirm and returns the same 201 result on replay', async t => {
  const handoverId = 'd0000000-0000-4000-8000-000000000001'
  const line = { id: 'e0000000-0000-4000-8000-000000000001', handover_id: handoverId, qty: '1.25' }
  const calls = [], claims = new Map()
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_create_handover')
    assert.equal(init.method, 'POST')
    const args = JSON.parse(init.body)
    calls.push(args)
    const { p_actor_type, p_actor_id, p_request_key, p_payload: payload } = args
    const key = JSON.stringify([p_actor_type, p_actor_id, p_request_key])
    const claim = claims.get(key)
    if (claim && claim.hash !== payload.request_hash) {
      return Response.json({ code: '23505', message: 'Idempotency key belongs to a different request' }, { status: 409 })
    }
    if (claim) return Response.json(claim.row)
    const row = {
      id: handoverId, handover_ref: payload.handover_ref, handover_items: [line],
      confirmed_at: payload.auto_confirm ? '2026-02-01T00:00:00Z' : null,
      proof_path: payload.auto_confirm ? payload.proof_path ?? 'HANDOVER_DIRECT' : null,
    }
    claims.set(key, { hash: payload.request_hash, row })
    return Response.json(row)
  })
  const connect = mockProcurementSql(t, () => assert.fail('No separate DB transaction for POST /handovers'))
  const create = (role, body, key) => invokeProcurement(role, 'POST', 'handovers', [], { body, key })
  const body = { handover_ref: 'ST-1', project_id: adminId, recipient_name: ' Tukang ',
    items: [{ material_id: adminId, qty: '1.25', warehouse_unit_cost: '100.50' }],
    p_actor_type: 'spoofed', request_hash: 'spoofed' }
  assertRejected(await create(null, body, 'anon'), 401, 'AUTH_REQUIRED')
  assertRejected(await create('operator', body), 400, 'INVALID_IDEMPOTENCY_KEY')
  assertRejected(await create('operator', { ...body, auto_confirm: 'true' }, 'invalid'), 400, 'INVALID_REQUEST')
  assert.equal(calls.length, 0)

  for (const [role, type, id, label, options, autoConfirm, normalizedProof] of [
    ['operator', 'human', 'operator-fixture', 'Fixture', { proof_path: 'unused' }, false, undefined],
    ['admin', 'human', adminId, 'Fixture', { auto_confirm: true, proof_path: ' foto.png ' }, true, 'foto.png'],
    ['bakpau_full', 'ai_agent', 'b0000000-0000-4000-8000-000000000001', 'Bakpau',
      { auto_confirm: true, proof_path: ' ' }, true, null],
  ]) {
    const input = { ...body, ...options }
    const first = await create(role, input, 'shared-key')
    assert.equal(first.status, 201)
    assert.deepEqual(first.payload.data, { id: handoverId, handover_ref: 'ST-1', handover_items: [line],
      confirmed_at: autoConfirm ? '2026-02-01T00:00:00Z' : null,
      proof_path: autoConfirm ? normalizedProof ?? 'HANDOVER_DIRECT' : null,
    })
    const { p_payload: { request_hash, ...payload }, ...actor } = calls.at(-1)
    assert.deepEqual(actor, { p_actor_type: type, p_actor_id: id, p_actor_label: label, p_request_key: 'shared-key' })
    assert.match(request_hash, /^[a-f0-9]{64}$/)
    assert.deepEqual(payload, { handover_ref: 'ST-1', project_id: adminId, recipient_name: 'Tukang', notes: null,
      items: [{ ...body.items[0], project_purchase_item_id: null }], auto_confirm: autoConfirm,
      ...(autoConfirm && { proof_path: normalizedProof }),
    })
    const replay = await create(role, input, 'shared-key')
    assert.equal(replay.status, 201)
    assertReplay(replay, first)
    assertRejected(await create(role, { ...input, notes: 'changed' }, 'shared-key'), 409, 'IDEMPOTENCY_CONFLICT')
  }
  assert.equal(connect.mock.callCount(), 0)
  assert.equal(calls.length, 9)
})

test('POST /handovers replays a legacy draft envelope as 201 with its cached items', async t => {
  const id = 'd0000000-0000-4000-8000-000000000001'
  const row = { id, handover_ref: 'ST-old', confirmed_at: null,
    handover_items: [{ handover_id: id, material_id: adminId, qty: 2 }] }
  let cached
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_create_handover')
    assert.equal(init.method, 'POST')
    return Response.json(cached)
  })
  const body = { handover_ref: row.handover_ref, project_id: adminId, recipient_name: 'Tukang',
    items: [{ material_id: adminId, qty: 2, warehouse_unit_cost: 100 }] }
  // The old handler persisted the body; also accept a replay with the outer HTTP status.
  for (const result of [{ status: 201, body: { ok: true, data: row } }, { ok: true, data: row, error: null }]) {
    cached = result
    const res = await invokeProcurement('operator', 'POST', 'handovers', [], { body, key: 'legacy-draft' })
    assert.equal(res.status, 201)
    assert.deepEqual(res.payload.data, row)
    assertRequestId(res.payload)
  }
})

test('POST /handovers replays a failed legacy draft with its original HTTP error', async t => {
  let cached
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_create_handover')
    assert.equal(init.method, 'POST')
    return Response.json(cached)
  })
  const body = { handover_ref: 'ST-old', project_id: adminId, recipient_name: 'Tukang',
    items: [{ material_id: adminId, qty: 2, warehouse_unit_cost: 100 }] }
  const conflict = { code: 'CONFLICT', message: 'Referensi serah terima sudah digunakan.' }
  const invalid = { code: 'INVALID_REQUEST', message: 'Data serah terima tidak valid.' }
  const notFound = { code: 'NOT_FOUND', message: 'Proyek tidak ditemukan.' }
  for (const [result, status, error] of [
    [{ ok: false, _replay_status: 409, error: conflict }, 409, conflict],
    [{ status: 404, body: { ok: false, error: notFound } }, 404, notFound],
    [{ ok: false, error: conflict }, 409, conflict],
    [{ ok: false, error: invalid }, 400, invalid],
  ]) {
    cached = result
    const res = await invokeProcurement('operator', 'POST', 'handovers', [], { body, key: 'legacy-failed' })
    assertRejected(res, status, error.code)
    assert.deepEqual(res.payload.error, error)
    assertRequestId(res.payload)
  }
})

test('POST /handovers replays a legacy confirmed header with its saved items', async t => {
  const id = 'd0000000-0000-4000-8000-000000000001'
  const header = { id, handover_ref: 'ST-old', confirmed_at: '2026-02-01T00:00:00Z', proof_path: 'proof.png' }
  const lines = [{ id: 'e0000000-0000-4000-8000-000000000001', handover_id: id, material_id: adminId, qty: 2 }]
  mockRouteDb(t, (url, init) => {
    if (url.pathname === '/rest/v1/rpc/rpc_create_handover') {
      assert.equal(init.method, 'POST')
      return Response.json(header)
    }
    assert.equal(url.pathname, '/rest/v1/handover_items')
    assert.equal(init.method, 'GET')
    assert.equal(url.searchParams.get('handover_id'), `eq.${id}`)
    return Response.json(lines)
  })
  const body = { handover_ref: header.handover_ref, project_id: adminId, recipient_name: 'Tukang',
    auto_confirm: true, proof_path: header.proof_path,
    items: [{ material_id: adminId, qty: 2, warehouse_unit_cost: 100 }] }
  const res = await invokeProcurement('admin', 'POST', 'handovers', [], { body, key: 'legacy-confirmed' })
  assert.equal(res.status, 201)
  assert.deepEqual(res.payload.data, { ...header, handover_items: lines })
  assertRequestId(res.payload)
})

test('POST /handovers preserves 400, 409 and 422 errors from the RPC', async t => {
  let rejection
  const calls = []
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_create_handover')
    calls.push(JSON.parse(init.body))
    return Response.json({ code: rejection }, { status: 400 })
  })
  const body = { handover_ref: 'ST-1', project_id: adminId, recipient_name: 'Tukang', auto_confirm: false,
    items: [{ material_id: adminId, qty: '1.25', warehouse_unit_cost: '100.50' }] }
  for (const [pgCode, status, code] of [
    ['22023', 400, 'INVALID_REQUEST'], ['23505', 409, 'CONFLICT'], ['23514', 409, 'INVALID_STATE'],
    ['55P03', 409, 'IDEMPOTENCY_IN_PROGRESS'], ['23503', 422, 'VALIDATION_FAILED'],
  ]) {
    rejection = pgCode
    assertRejected(await invokeProcurement('admin', 'POST', 'handovers', [], { body, key: pgCode }), status, code)
  }
  assert.equal(calls.length, 5)
})

test('purchase payment accepts Operator, Admin and Bakpau and rejects invalid patches before mutation', async t => {
  const id = 'd0000000-0000-4000-8000-000000000001'
  const calls = []
  let payment = { id, payment_status: 'UNPAID', notes: 'Catatan lama', receipt_path: 'nota/lama.png' }
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_update_purchase_payment_status')
    const args = JSON.parse(init.body)
    const { payment_status, receipt_path, notes } = args.p_payload
    calls.push(args)
    payment = { ...payment, payment_status, receipt_path: receipt_path ?? payment.receipt_path,
      notes: notes?.trim() ? notes : payment.notes }
    return Response.json(payment)
  })
  const patch = (role, body, key = `payment-${role}`, purchaseId = id) =>
    invokeProcurement(role, 'PATCH', 'purchases', [purchaseId, 'payment'], { body, key })

  assertRejected(await patch(null, { payment_status: 'PAID' }), 401, 'AUTH_REQUIRED')
  assertRejected(await patch('operator', { payment_status: 'PAID' }, ''), 400, 'INVALID_IDEMPOTENCY_KEY')
  assertRejected(await patch('operator', { payment_status: 'PAID' }, 'invalid-id', 'not-a-uuid'), 400, 'INVALID_REQUEST')
  for (const body of [{}, { payment_status: 'SETTLED' }, { payment_status: 'PAID', receipt_path: {} },
    { payment_status: 'PAID', notes: 42 }]) {
    assertRejected(await patch('operator', body), 400, 'INVALID_REQUEST')
  }
  assert.equal(calls.length, 0)

  for (const [role, actorId, changes, expected] of [
    ['operator', 'operator-fixture', { payment_status: 'PARTIAL' }, ['nota/lama.png', 'Catatan lama']],
    ['admin', adminId, { payment_status: 'PAID', receipt_path: ' nota/baru.png ', notes: ' Lunas ' }, ['nota/baru.png', 'Lunas']],
    ['bakpau_full', 'b0000000-0000-4000-8000-000000000001', { payment_status: 'UNPAID', notes: null }, ['nota/baru.png', 'Lunas']],
  ]) {
    const result = await patch(role, { ...changes, purchase_id: adminId, p_actor_id: adminId })
    assert.equal(result.status, 200)
    assert.deepEqual(result.payload.data, { id, payment_status: changes.payment_status, receipt_path: expected[0], notes: expected[1] })
    const args = calls.at(-1)
    assert.equal(args.p_actor_type, role === 'bakpau_full' ? 'ai_agent' : 'human')
    assert.equal(args.p_actor_id, actorId)
    assert.equal(args.p_request_key, `payment-${role}`)
    assert.equal(args.p_payload.purchase_id, id)
    assert.match(args.p_payload.request_hash, /^[a-f0-9]{64}$/)
  }
  assert.equal(calls.length, 3)
})

test('purchase creation accepts a paid receipt and defaults an omitted payment status to UNPAID', async t => {
  const receipt = 'https://example.test/nota.pdf'
  mockRouteDb(t, (url, init) => {
    assert.equal(url.pathname, '/rest/v1/rpc/rpc_create_purchase')
    const { payment_status, receipt_path } = JSON.parse(init.body).p_payload
    return Response.json({ id: adminId, payment_status, receipt_path })
  })
  const purchase = { vendor_id: adminId, allocation_type: 'warehouse_stock',
    items: [{ material_id: adminId, qty: '2', unit_price: '15000' }] }
  for (const [ref, fields, expected] of [
    ['PB-PAID', { payment_status: 'PAID', receipt_path: receipt }, { payment_status: 'PAID', receipt_path: receipt }],
    ['PB-DEFAULT', {}, { payment_status: 'UNPAID', receipt_path: null }],
  ]) {
    const result = await invokeProcurement('bakpau_full', 'POST', 'purchases', [], {
      body: { ...purchase, purchase_ref: ref, ...fields }, key: ref,
    })
    assert.equal(result.status, 201)
    assert.deepEqual(result.payload.data, { id: adminId, ...expected })
  }
})

test('purchase list distinguishes pending, partial, complete and inapplicable handovers', async t => {
  const ids = Array.from({ length: 6 }, (_, i) => `e0000000-0000-4000-8000-00000000000${i}`)
  const [none, partial, done, warehouse, voided, empty] = ids
  const rows = ids.map(id => ({ id, purchase_ref: id, shipping_cost: '0.25', extra_cost: '0',
    allocation_type: id === warehouse ? 'warehouse_stock' : 'project',
    voided_at: id === voided ? '2026-02-01T00:00:00Z' : null }))
  mockRouteDb(t, url => {
    assert.equal(url.pathname, '/rest/v1/purchases')
    return Response.json(rows)
  })
  const batches = []
  mockProcurementSql(t, async (_sql, args) => {
    if (!args) return { rows: [] }
    batches.push(args[0])
    return { rows: [
      [none, 'NONE', 1], [partial, 'PARTIAL', 1], [done, 'DONE', 0], [warehouse, null, 0], [voided, null, 0],
    ].map(([purchase_id, handover_status, handover_remaining_items]) => ({
      purchase_id, items_total: '25', item_count: 1, items_preview: [], items_text: 'Kayu (2.5 lembar)',
      handover_status, handover_remaining_items,
    })) }
  })
  const result = await invokeProcurement('operator', 'GET', 'purchases', [])
  assert.equal(result.status, 200)
  assert.deepEqual(result.payload.data.items.map(row => [row.id, row.handover_status, row.handover_remaining_items, row.total_amount]), [
    [none, 'NONE', 1, '25.25'], [partial, 'PARTIAL', 1, '25.25'], [done, 'DONE', 0, '25.25'],
    [warehouse, null, 0, '25.25'], [voided, null, 0, '25.25'], [empty, null, 0, '0.25'],
  ])
  assert.deepEqual(batches, [ids])
})

test('first final upah project link delegates posting and replay to the atomic RPC', async t => {
  const id = 'e0000000-0000-4000-8000-000000000001'
  const projectId = 'e0000000-0000-4000-8000-000000000002'
  const otherProjectId = 'e0000000-0000-4000-8000-000000000005'
  const missingId = 'e0000000-0000-4000-8000-000000000003'
  const upahEntryId = 'e0000000-0000-4000-8000-000000000004'
  let row = { id, worker_id: adminId, project_id: null, project_name: 'Workshop', total_manual: '125000' }
  let reservation = 'final'
  const claims = new Map(), rpcKeys = []
  mockRouteDb(t, (url, init) => {
    const args = JSON.parse(init.body)
    if (url.pathname === '/rest/v1/rpc/rpc_link_upah_project') {
      const { p_actor_type, p_actor_id, p_actor_label, p_request_key: key, p_payload: payload } = args
      assert.deepEqual([p_actor_type, p_actor_id, p_actor_label], ['human', adminId, 'Fixture'])
      assert.equal(payload.upah_project_id, id)
      assert.match(payload.request_hash, /^[a-f0-9]{64}$/)
      rpcKeys.push(key)
      const claim = claims.get(key)
      if (claim && claim.request_hash !== payload.request_hash) {
        return Response.json({ code: '23505', message: 'Idempotency key belongs to a different request' }, { status: 409 })
      }
      if (claim) return Response.json(claim.response_body)
      if (row.project_id !== null) return Response.json({ code: '23514' }, { status: 400 })
      if (payload.project_id === missingId) return Response.json({ code: '23503' }, { status: 409 })
      assert.equal(payload.project_id, projectId)
      row = { ...row, project_id: projectId }
      const result = { ...row, upah_entry_id: upahEntryId }
      claims.set(key, { request_hash: payload.request_hash, response_body: result })
      return Response.json(result)
    }
    assert.equal(url.pathname, '/rest/v1/idempotency_keys')
    if (init.method === 'POST') {
      assert.notEqual(args.request_key, 'link', 'the RPC must own this claim')
      claims.set(args.request_key, args)
      return Response.json({ updated_at: '2026-02-01T00:00:00Z' })
    }
    assert.equal(init.method, 'PATCH')
    const key = url.searchParams.get('request_key').slice(3)
    Object.assign(claims.get(key), args)
    return Response.json({ request_key: key })
  })
  mockProcurementSql(t, async (sql, args) => {
    if (!args) return { rows: [] }
    if (sql.startsWith('SELECT h.is_final')) return { rows: reservation ? [{ is_final: reservation === 'final' }] : [] }
    if (sql.startsWith('SELECT * FROM public.upah_projects')) return { rows: [row] }
    if (sql.startsWith('SELECT * FROM public.workers')) return { rows: [{ id: adminId }] }
    if (sql.startsWith('SELECT * FROM public.projects')) return { rows: args[0] === projectId ? [{ id: projectId }] : [] }
    if (sql.startsWith('SELECT 1 FROM public.upah_totalan_projects')) return { rows: reservation ? [{}] : [] }
    if (sql.startsWith('UPDATE public.upah_projects SET project_id = $1, updated_at = $2')) {
      assert.equal(reservation, null, 'reserved projects cannot be updated directly')
      row = { ...row, project_id: args[0] }
      return { rows: [row] }
    }
    if (sql.startsWith('INSERT INTO public.audit_logs')) return { rows: [] }
    assert.fail(`Unexpected SQL: ${sql}`)
  })
  const invoke = async (role, method, segments, body, key) => {
    const res = { setHeader() {}, status(code) { this.status = code; return this }, json(payload) { this.payload = payload } }
    await upah({ method, url: ['/api/v2/upah', ...segments].join('/'), body,
      headers: { ...headersFor(role), ...(key && { 'idempotency-key': key }) } }, res, segments)
    return res
  }
  const detail = ['projects', id]
  assertRejected(await invoke('operator', 'PATCH', detail, { project_id: projectId }, 'operator'), 403, 'FORBIDDEN')
  assertRejected(await invoke('admin', 'PATCH', detail, { project_id: projectId }), 400, 'INVALID_IDEMPOTENCY_KEY')
  assertRejected(await invoke('admin', 'PATCH', detail, { project_id: missingId }, 'missing-patch'), 422, 'VALIDATION_FAILED')
  assertRejected(await invoke('admin', 'POST', ['projects'], {
    worker_id: adminId, project_name: 'Baru', project_id: missingId,
  }, 'missing-create'), 404, 'NOT_FOUND')

  const linked = await invoke('admin', 'PATCH', detail, { project_id: projectId }, 'link')
  assert.equal(linked.status, 200)
  assert.equal(linked.payload.data.project_id, projectId)
  assert.equal(linked.payload.data.total_manual, '125000')
  assert.equal(linked.payload.data.project_name, 'Workshop')
  assert.equal(linked.payload.data.upah_entry_id, upahEntryId)
  const replay = await invoke('admin', 'PATCH', detail, { project_id: projectId }, 'link')
  assert.equal(replay.status, 200)
  assertReplay(replay, linked)
  assertRejected(await invoke('admin', 'PATCH', detail, { project_id: otherProjectId }, 'link'), 409, 'IDEMPOTENCY_CONFLICT')
  for (const [body, key] of [[{ total_manual: '1' }, 'amount'], [{ project_name: 'Lain' }, 'name'],
    [{ project_id: null, total_manual: '1' }, 'mixed'], [{ project_id: otherProjectId }, 'relink'],
    [{ project_id: null }, 'unlink'], [{ project_id: projectId }, 'link-again']]) {
    assertRejected(await invoke('admin', 'PATCH', detail, body, key), 409, 'INVALID_STATE')
  }
  assertRejected(await invoke('admin', 'DELETE', detail, undefined, 'delete'), 409, 'INVALID_STATE')
  assert.deepEqual(rpcKeys, ['missing-patch', 'link', 'link', 'link', 'relink', 'link-again'])

  reservation = 'draft'
  row = { ...row, project_id: null }
  assertRejected(await invoke('admin', 'PATCH', detail, { project_id: projectId }, 'draft-link'), 409, 'INVALID_STATE')
  assert.equal(row.project_id, null)

  reservation = null
  const ordinary = await invoke('admin', 'PATCH', detail, { project_id: projectId }, 'ordinary-link')
  assert.equal(ordinary.status, 200)
  assert.equal(ordinary.payload.data.project_id, projectId)
  assert.equal(ordinary.payload.data.upah_entry_id, undefined)
  reservation = 'final'
  const priorLedgerReplay = await invoke('admin', 'PATCH', detail, { project_id: projectId }, 'ordinary-link')
  assert.equal(priorLedgerReplay.status, 200)
  assertReplay(priorLedgerReplay, ordinary)
})
