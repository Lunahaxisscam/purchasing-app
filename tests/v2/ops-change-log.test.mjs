import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOpsChangeLog } from '../../lib/v2/routes/opsChangeLog.js'

const id = '00000000-0000-4000-8000-000000000001'
const fixtureJwt = 'eyJhbGciOiJIUzI1NiJ9.fixture.signature'

async function request({ role, method = 'GET', query = {}, rpcError = false } = {}) {
  const calls = []
  const data = { items: [], accounts: [], next_cursor: null }
  const db = {
    auth: { getUser: async () => ({ data: { user: { id } } }) },
    from(table) {
      return {
        select() { return this }, eq() { return this }, is() { return this },
        async maybeSingle() {
          if (table === 'api_tokens') return { data: { id, name: 'Fixture agent' } }
          assert.equal(table, 'profiles')
          return { data: { id, role, is_active: true, full_name: 'Fixture human' } }
        },
        async update() { return { error: null } },
      }
    },
    async rpc(name, args) {
      calls.push({ name, args })
      return rpcError ? { error: { message: 'internal fixture detail' } } : { data }
    },
  }
  const res = {
    headers: {}, setHeader(key, value) { this.headers[key] = value },
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
  const headers = role === 'agent' ? { 'x-bakpau-token': 'fixture-token' }
    : role ? { authorization: `Bearer ${fixtureJwt}` } : {}
  await createOpsChangeLog(() => db)({ headers, method, query: { route: ['ops', 'change-log'], ...query } }, res)
  return { res, calls }
}

test('Log Perubahan only invokes the audit reader for active human readers', async () => {
  for (const [role, status] of [[undefined, 401], ['agent', 403], ['unsupported', 403]]) {
    const { res, calls } = await request({ role })
    assert.equal(res.statusCode, status)
    assert.deepEqual(calls, [])
  }
  const { res, calls } = await request({ role: 'admin', method: 'POST' })
  assert.equal(res.statusCode, 405)
  assert.deepEqual(calls, [])
})

test('Log Perubahan takes projection role from session and preserves exact cursor and date filters', async () => {
  for (const role of ['operator', 'admin']) {
    const { res, calls } = await request({ role, query: {
      module: 'requests', actor_id: id, from: '2026-12-09', to: '2026-12-09', cursor: '9007199254740993', limit: '100',
    } })
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['Cache-Control'], 'no-store')
    assert.deepEqual(calls, [{ name: 'rpc_ops_change_log', args: {
      p_role: role, p_module: 'requests', p_actor: id, p_from: '2026-12-09', p_to: '2026-12-09',
      p_cursor: '9007199254740993', p_limit: 100,
    } }])
  }
})

test('Log Perubahan rejects invalid or role-changing query values before reading', async () => {
  for (const query of [
    { role: 'admin' }, { module: 'finance' }, { module: ['requests', 'projects'] }, { actor_id: 'not-an-id' },
    { from: '2026-02-29' }, { from: '2026-12-11', to: '2026-12-09' }, { cursor: '9223372036854775808' },
    { cursor: '1.0' }, { limit: '101' }, { limit: ['10', '20'] },
  ]) {
    const { res, calls } = await request({ role: 'operator', query })
    assert.equal(res.statusCode, 400, JSON.stringify(query))
    assert.deepEqual(calls, [])
  }
})

test('Log Perubahan does not disclose internal persistence errors', async () => {
  const { res } = await request({ role: 'operator', rpcError: true })
  assert.equal(res.statusCode, 503)
  assert.equal(res.body.error.code, 'OPS_CHANGE_LOG_UNAVAILABLE')
  assert.ok(!JSON.stringify(res.body).includes('internal fixture detail'))
})
