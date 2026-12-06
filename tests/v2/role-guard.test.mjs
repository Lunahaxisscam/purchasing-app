import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { authenticate, withApi, writeAuditLog } from '../../lib/v2/index.js'
import { createUsersRoute } from '../../lib/v2/routes/users.js'
import upah from '../../lib/v2/routes/upah.js'
import kasbon from '../../lib/v2/routes/kasbon.js'
import finance from '../../lib/v2/routes/finance.js'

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

test('company Finance routes reject operators and serve admin and Bakpau', async t => {
  const calls = []
  const expenseId = 'c0000000-0000-4000-8000-000000000001'
  const breakdown = { GAJI: '125.50', BEBAN_WS: '0', OPERASIONAL: '0', LAINNYA: '0' }
  mockRouteDb(t, (url, init) => {
    const resource = url.pathname.slice('/rest/v1/'.length)
    calls.push({ resource, query: url.searchParams, body: init.body ? JSON.parse(init.body) : null })
    if (resource === 'v_company_finance_summary') return Response.json({ net_margin: '749.50', operating_expenses_by_category: breakdown })
    if (resource === 'company_operating_expenses') return Response.json([{ id: expenseId }, { id: adminId }])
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
    assert.deepEqual(list.payload.data, { items: [{ id: expenseId }], next_cursor: '1' })
    const params = calls.at(-1).query
    assert.equal(params.get('category'), 'eq.GAJI')
    assert.deepEqual(params.getAll('expense_date'), ['gte.2026-01-01', 'lte.2026-01-31'])
    assert.equal(params.get('voided_at'), 'is.null')
    const history = await invoke(role, 'GET', collection, { query: { include_voided: 'true' } })
    assert.equal(history.status, 200)
    assert.equal(calls.at(-1).query.has('voided_at'), false)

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
