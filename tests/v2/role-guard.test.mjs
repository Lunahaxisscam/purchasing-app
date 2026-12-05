import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { withApi, writeAuditLog } from '../../lib/v2/index.js'
import { createUsersRoute } from '../../lib/v2/routes/users.js'

const bakpauToken = 'fixture-bakpau-token'
const bakpauHash = createHash('sha256').update(bakpauToken).digest('hex')
const humanJwt = (role) => `fixture.${role}.signature`

function headersFor(role) {
  if (role === 'bakpau_full') return { 'x-bakpau-token': bakpauToken }
  return role ? { authorization: `Bearer ${humanJwt(role)}` } : {}
}

function authDb(role) {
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
          const validToken = filters.get('token_hash') === bakpauHash &&
            filters.get('scope') === 'full_access' && filters.get('revoked_at') === null
          return { data: validToken ? { id: 'token-fixture', name: 'Fixture Bakpau' } : null, error: null }
        },
      }
    },
  }
}

async function request(route, role, options, operation, { method = 'GET', headers, body } = {}) {
  const db = authDb(role)
  const calls = []
  const handler = withApi({ methods: [method], ...options, getClient: () => db }, async (context) => {
    calls.push(context)
    return operation ? operation(context) : { reached: true }
  })
  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this },
    json(payload) { this.payload = payload; return this },
  }
  await handler({ method, url: `/api/v2/${route}`, headers: { ...headersFor(role), ...headers }, body }, res)
  return { status: res.statusCode, payload: res.payload, calls }
}

function assertRejected(result, status, code) {
  assert.equal(result.status, status)
  assert.equal(result.payload.ok, false)
  assert.equal(result.payload.data, null)
  assert.equal(result.payload.error?.code, code)
}

function assertReached(result, role) {
  assert.equal(result.status, 200)
  assert.deepEqual(result.payload, { ok: true, data: { reached: true }, error: null })
  assert.equal(result.calls.length, 1)
  assert.equal(result.calls[0].actor.role, role)
  assert.equal(result.calls[0].actor.actorType, role === 'bakpau_full' ? 'ai_agent' : 'human')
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
