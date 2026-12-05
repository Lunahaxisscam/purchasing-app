import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const sandbox = process.env.BAKPAU_TEST_SANDBOX
assert.ok(sandbox, 'Run with python3 scripts/bakpau-api-test/run.py')
const api = await import(pathToFileURL(path.join(sandbox, 'lib/bakpau/apiHandler.mjs')).href)
const { createRateLimiter } = await import(pathToFileURL(path.join(sandbox, 'lib/bakpau/apiAuth.mjs')).href)

const body = { idempotencyKey: '36176d63-8321-4ea5-916c-9b56f306a70c', tukangKode: 'tukang-demo', tanggal: '2026-11-25', nominal: 100000, metode: 'Transfer' }
const key = (id, scope) => {
  const secret = randomBytes(32).toString('base64url')
  return { header: `Bearer bpk.${id}.${secret}`, entry: `${id}:${createHash('sha256').update(secret).digest('hex')}:${scope}` }
}
const kasbon = key('synthetickasbon', 'kasbon:create')
const purchase = key('syntheticpurchase', 'purchasing:read+purchasing:create')
const config = { BAKPAU_API_TOKENS: `${kasbon.entry},${purchase.entry}`, BAKPAU_API_KASBON_ENABLED: 'true' }

function res() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v }, status(v) { this.statusCode = v; return this }, json(v) { this.body = v; return this } }
}
async function invoke(factory, { payload = body, credential = kasbon, env = config, method = 'POST', result, rpc } = {}) {
  let calls = 0
  const r = res()
  await factory({ env, rateLimiter: createRateLimiter(), getServerClient() {
    calls++
    return { rpc: rpc || (async (fn, args) => {
      assert.equal(fn, 'bakpau_create_kasbon')
      assert.equal(args.p_key_id, 'synthetickasbon')
      assert.equal(args.p_tukang_kode, body.tukangKode)
      assert.equal(args.p_nominal, body.nominal)
      return result || { data: { status: 'created', id: body.idempotencyKey }, error: null }
    }) }
  } })({ method, headers: credential ? { authorization: credential.header } : {}, body: payload }, r)
  return { r, calls }
}

test('ops key can edit kasbon; create-only key cannot', async () => {
  const ops = key('syntheticops', 'kasbon:read+kasbon:create+kasbon:update')
  const env = { ...config, BAKPAU_API_TOKENS: `${config.BAKPAU_API_TOKENS},${ops.entry}` }
  const payload = { action: 'update', idempotencyKey: body.idempotencyKey,
    id: body.idempotencyKey, expectedUpdatedAt: '2026-11-27T10:00:00+00:00', nominal: 120000 }
  const rpc = async (fn, args) => {
    assert.equal(fn, 'bakpau_update_kasbon')
    assert.equal(args.p_patch.nominal, 120000)
    return { data: { status: 'updated', id: body.idempotencyKey, updated_at: payload.expectedUpdatedAt }, error: null }
  }
  const allow = await invoke(api.createBakpauKasbonHandler, { payload, credential: ops, env, rpc })
  assert.equal(allow.r.statusCode, 200)
  const deny = await invoke(api.createBakpauKasbonHandler, { payload, env })
  assert.equal(deny.r.statusCode, 403)
  assert.equal(deny.calls, 0)
})

test('read scope only lists allowed worker fields and KASBON rows', async () => {
  const read = key('syntheticread', 'kasbon:read')
  const env = { BAKPAU_API_TOKENS: read.entry }
  for (const [action, table, columns] of [
    ['workers', 'upah_tukang', 'kode,nama,aktif'],
    ['list', 'upah_kasbon', 'id,tanggal,nominal,metode,deskripsi,bukti,updated_at,upah_tukang!inner(kode,nama)']
  ]) {
    const r = res()
    const filters = []
    const db = { from(t) { assert.equal(t, table); return this }, select(s) { assert.equal(s, columns); return this },
      eq(k, v) { filters.push([k, v]); return this }, order() { return this },
      async range(a, b) { assert.deepEqual([a, b], [0, 1]); return { data: [{ id: 'a' }, { id: 'b' }] } } }
    await api.createBakpauKasbonHandler({ env, rateLimiter: createRateLimiter(), getServerClient: () => db })(
      { method: 'POST', headers: { authorization: read.header }, body: { action, tukangKode: 'demo', limit: 1 } }, r)
    assert.equal(r.statusCode, 200)
    assert.deepEqual(r.body, { ok: true, rows: [{ id: 'a' }], nextOffset: 1 })
    assert.deepEqual(filters, action === 'workers' ? [['kode', 'demo']] : [['jenis', 'KASBON'], ['upah_tukang.kode', 'demo']])
  }
  for (const action of ['create', 'update', 'delete']) {
    const { r, calls } = await invoke(api.createBakpauKasbonHandler, { credential: read, env, payload: { action } })
    assert.equal(r.statusCode, action === 'delete' ? 422 : 403)
    assert.equal(calls, 0)
  }
})

test('scoped key adds only kasbon and returns exact committed id', async () => {
  const { r, calls } = await invoke(api.createBakpauKasbonHandler)
  assert.equal(calls, 1)
  assert.equal(r.statusCode, 201)
  assert.deepEqual(r.body, { ok: true, id: body.idempotencyKey, replayed: false })
})
test('scope cannot cross purchasing and kasbon permissions', async () => {
  for (const [factory, credential] of [[api.createBakpauKasbonHandler, purchase], [api.createBakpauReadHandler, kasbon], [api.createBakpauCreateHandler, kasbon]]) {
    const { r, calls } = await invoke(factory, { credential })
    assert.equal(r.statusCode, 403)
    assert.equal(calls, 0)
  }
})
test('method, absent token, revoked token, disabled gate reject before DB', async () => {
  for (const [options, status] of [[{ method: 'DELETE' }, 405], [{ credential: null }, 401], [{ env: { ...config, BAKPAU_API_REVOKED: 'synthetickasbon' } }, 401], [{ env: { ...config, BAKPAU_API_KASBON_ENABLED: undefined, BAKPAU_API_CREATE_ENABLED: 'true' } }, 503]]) {
    const { r, calls } = await invoke(api.createBakpauKasbonHandler, options)
    assert.equal(r.statusCode, status)
    assert.equal(calls, 0)
  }
})
test('invalid input and forbidden fields never reach DB', async () => {
  for (const patch of [{ jenis: 'PELUNASAN' }, { tukangKode: '' }, { tanggal: '2026-02-30' }, { nominal: 0 }, { nominal: '1000' }, { nominal: 1.5 }, { bukti: 'javascript:alert(1)' }, { idempotencyKey: 'incomplete' }]) {
    const { r, calls } = await invoke(api.createBakpauKasbonHandler, { payload: { ...body, ...patch } })
    assert.equal(r.statusCode, 422, JSON.stringify(patch))
    assert.equal(calls, 0)
  }
})
test('replay succeeds with the same committed id; conflicts fail closed', async () => {
  for (const [status, http] of [['replayed', 200], ['conflict', 409], ['record_changed', 409], ['worker_unavailable', 422]]) {
    const { r } = await invoke(api.createBakpauKasbonHandler, { result: { data: { status, id: body.idempotencyKey } } })
    assert.equal(r.statusCode, http)
    if (http === 200) assert.deepEqual(r.body, { ok: true, id: body.idempotencyKey, replayed: true })
  }
})
test('RPC errors and malformed readback do not report success or leak details', async () => {
  for (const options of [{ result: { error: { code: 'PGRST202', message: 'private details' } } }, { result: { data: { status: 'created' } } }, { rpc: async () => { throw new Error('private details') } }]) {
    const { r } = await invoke(api.createBakpauKasbonHandler, options)
    assert.ok(r.statusCode >= 500)
    assert.equal(r.body.ok, false)
    assert.doesNotMatch(JSON.stringify(r.body), /private details/)
  }
})
