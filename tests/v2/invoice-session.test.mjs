import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import handler from '../../pages/api/v2/[...route].js'

const supabase = 'https://supabase.invalid'
const invoiceId = 'a0000000-0000-4000-8000-000000000001'
const users = { admin: 'admin-fixture', operator: 'operator-fixture' }
const bakpau = 'bakpau-fixture'
const bakpauHash = createHash('sha256').update(bakpau).digest('hex')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')

// Run the real browser-side SDK and API dispatcher; only Supabase/DB I/O is synthetic.
test('Invoice Penjualan session recovery', async t => {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: supabase, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-anon-key',
    SUPABASE_URL: supabase, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
  })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }

  let clock = Date.now(), issued = 0, refreshes = 0, nextRefresh = null
  let afterInvoiceResponse = null
  const access = new Map(), requests = [], writes = []
  const mint = (role, lifetime = 3600) => {
    const user = { id: users[role], aud: 'authenticated' }
    const expiresAt = Math.floor(clock / 1000) + lifetime
    const token = `${encode({ alg: 'HS256' })}.${encode({ sub: user.id, exp: expiresAt, iat: Math.floor(clock / 1000), jti: ++issued })}.fixture`
    const session = { access_token: token, refresh_token: `fixture-refresh-${issued}`, token_type: 'bearer', expires_in: lifetime, expires_at: expiresAt, user }
    access.set(token, session)
    return session
  }
  t.mock.method(Date, 'now', () => clock)
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, 'https://app.invalid')
    const headers = new Headers(init?.headers)
    const method = init?.method || 'GET'
    const token = headers.get('authorization')?.slice('Bearer '.length)
    if (url.origin === 'https://app.invalid') {
      assert.match(url.pathname, /^\/api\/v2\/invoices(?:\/|$)/)
      requests.push({ method, key: headers.get('idempotency-key'), usedBakpau: headers.has('x-bakpau-token'), usedBearer: !!token })
      const req = { method, url: url.pathname + url.search, headers: Object.fromEntries(headers), body: init.body,
        query: { ...Object.fromEntries(url.searchParams), route: url.pathname.slice('/api/v2/'.length).split('/') } }
      let response
      const outgoing = new Headers()
      const res = {
        status(code) { this.statusCode = code; return this },
        setHeader(key, value) { outgoing.set(key, value) },
        json(payload) { response = Response.json(payload, { status: this.statusCode, headers: outgoing }) },
        send(payload) { response = new Response(payload, { status: this.statusCode, headers: outgoing }) },
      }
      await handler(req, res)
      const transition = afterInvoiceResponse
      afterInvoiceResponse = null
      if (transition) await transition()
      return response
    }
    assert.equal(url.origin, supabase)
    if (url.pathname === '/auth/v1/user') {
      const session = access.get(token)
      return session && session.expires_at * 1000 > clock ? Response.json(session.user)
        : Response.json({ code: 'bad_jwt', msg: 'Rejected fixture session' }, { status: 401 })
    }
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'refresh_token')
      refreshes++
      return nextRefresh ? Response.json(nextRefresh) : Response.json({ code: 'refresh_token_not_found', msg: 'Fixture refresh rejected' }, { status: 400 })
    }
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 })
    if (url.pathname === '/rest/v1/profiles') {
      const [role, id] = Object.entries(users).find(([, id]) => url.searchParams.get('id') === `eq.${id}`)
      return Response.json([{ id, role, full_name: role, is_active: true }])
    }
    if (url.pathname === '/rest/v1/api_tokens') {
      if (method === 'PATCH') return new Response(null, { status: 204 })
      const matches = url.searchParams.get('token_hash') === `eq.${bakpauHash}` && url.searchParams.get('scope') === 'eq.full_access' && url.searchParams.get('revoked_at') === 'is.null'
      return Response.json(matches ? [{ id: 'bakpau-actor', name: 'Bakpau fixture' }] : [])
    }
    const invoice = { id: invoiceId, brand: 'NOIR', status: 'DRAFT', total_amount: '1000', sales_invoice_items: [], sales_invoice_payments: [] }
    if (url.pathname === '/rest/v1/sales_invoices') return Response.json(url.searchParams.has('id') ? invoice : [invoice])
    if (url.pathname === '/rest/v1/rpc/rpc_issue_or_pay_invoice') {
      const body = JSON.parse(init.body)
      writes.push({ actor: body.p_actor_id, type: body.p_actor_type, key: body.p_request_key, action: body.p_payload.action })
      return Response.json({ id: invoiceId, status: 'TERBIT' })
    }
    assert.fail(`Unexpected fixture route: ${url.pathname}`)
  })

  const { apiFetch, getSupabaseClient } = await import('../../lib/v2/clientAuth.js')
  const { auth } = getSupabaseClient()
  t.after(() => auth.stopAutoRefresh())
  const useSession = async session => assert.equal((await auth.setSession(session)).error, null)
  const list = opts => apiFetch('/invoices?limit=200', { retryInvalidSession: true, ...opts })
  const issue = key => apiFetch(`/invoices/${invoiceId}/issue`, { method: 'POST', idempotencyKey: key, body: {}, retryInvalidSession: true })

  await t.test('valid Admin reads and issues once with the original key and actor', async () => {
    await useSession(mint('admin'))
    assert.equal((await list()).data?.items?.[0]?.id, invoiceId)
    assert.equal((await issue('invoice-issue-valid')).data?.status, 'TERBIT')
    assert.deepEqual(writes, [{ actor: users.admin, type: 'human', key: 'invoice-issue-valid', action: 'issue' }])
    assert.equal(refreshes, 0)
  })

  await t.test('server rejects a locally unexpired Admin token; list, detail and PDF recover', async () => {
    const reads = [list, () => apiFetch(`/invoices/${invoiceId}`, { retryInvalidSession: true }),
      () => apiFetch(`/invoices/${invoiceId}/pdf`, { retryInvalidSession: true, binary: true })]
    for (const [i, read] of reads.entries()) {
      const stale = mint('admin')
      await useSession(stale)
      access.delete(stale.access_token)
      nextRefresh = mint('admin')
      const start = requests.length, refreshStart = refreshes
      const result = await read()
      assert.deepEqual([result.status, result.error?.code], [200, undefined])
      assert.equal(requests.length - start, 2)
      assert.equal(refreshes - refreshStart, 1)
      if (i === 2) {
        assert.equal(result.data.type, 'application/pdf')
        assert.equal(await result.data.slice(0, 5).text(), '%PDF-')
      }
    }
  })

  await t.test('parallel reads recover using one refresh', async () => {
    const stale = mint('admin')
    await useSession(stale)
    access.delete(stale.access_token)
    nextRefresh = mint('admin')
    const start = requests.length, refreshStart = refreshes
    const results = await Promise.all([list(), list(), list(), list()])
    assert.deepEqual(results.map(result => result.status), [200, 200, 200, 200])
    assert.equal(requests.length - start, 8)
    assert.equal(refreshes - refreshStart, 1)
  })

  await t.test('retry uses an already-rotated session, but not another account', async () => {
    for (const replacementRole of ['admin', 'operator']) {
      const stale = mint('admin')
      await useSession(stale)
      access.delete(stale.access_token)
      afterInvoiceResponse = () => useSession(mint(replacementRole))
      const start = requests.length, refreshStart = refreshes
      const result = await list()
      assert.deepEqual([result.status, result.error?.code], replacementRole === 'admin'
        ? [200, undefined] : [401, 'INVALID_SESSION'])
      assert.equal(requests.length - start, replacementRole === 'admin' ? 2 : 1)
      assert.equal(refreshes, refreshStart)
    }
  })

  await t.test('a rejected replacement token stops after one retry', async () => {
    const stale = mint('admin')
    await useSession(stale)
    access.delete(stale.access_token)
    nextRefresh = mint('admin')
    access.delete(nextRefresh.access_token)
    const start = requests.length, refreshStart = refreshes
    const result = await list()
    assert.deepEqual([result.status, result.error?.code], [401, 'INVALID_SESSION'])
    assert.equal(requests.length - start, 2)
    assert.equal(refreshes - refreshStart, 1)
  })

  await t.test('expired access token refreshes before any invoice request', async () => {
    await useSession(mint('admin', 120))
    clock += 121_000
    nextRefresh = mint('admin')
    const start = requests.length, refreshStart = refreshes
    assert.equal((await list()).status, 200)
    assert.equal(requests.length - start, 1)
    assert.equal(refreshes - refreshStart, 1)
  })

  await t.test('failed forced refresh preserves INVALID_SESSION without repeating the read', async () => {
    const stale = mint('admin')
    await useSession(stale)
    access.delete(stale.access_token)
    nextRefresh = null
    const start = requests.length, refreshStart = refreshes
    const result = await list()
    assert.deepEqual([result.status, result.error?.code], [401, 'INVALID_SESSION'])
    assert.equal(requests.length - start, 1)
    assert.equal(refreshes - refreshStart, 1)
  })

  await t.test('an expired token with failed refresh is not sent to the API', async () => {
    await useSession(mint('admin', 120))
    clock += 121_000
    nextRefresh = null
    const start = requests.length, refreshStart = refreshes
    const result = await list()
    assert.deepEqual([result.status, result.error?.code], [401, 'AUTH_REQUIRED'])
    assert.equal(requests.length - start, 1)
    assert.equal(requests.at(-1).usedBearer, false)
    assert.equal(refreshes - refreshStart, 1)
  })

  await t.test('an invalid session never replays a mutation', async () => {
    const stale = mint('admin')
    await useSession(stale)
    access.delete(stale.access_token)
    nextRefresh = mint('admin')
    const start = requests.length, refreshStart = refreshes, writeStart = writes.length
    const result = await issue('invoice-issue-stale')
    assert.deepEqual([result.status, result.error?.code], [401, 'INVALID_SESSION'])
    assert.deepEqual(requests.slice(start).map(({ method, key }) => [method, key]), [['POST', 'invoice-issue-stale']])
    assert.equal(refreshes, refreshStart)
    assert.equal(writes.length, writeStart)
  })

  await t.test('Operator still gets 403 on read and write without refresh or RPC', async () => {
    await useSession(mint('operator'))
    const refreshStart = refreshes, writeStart = writes.length
    for (const result of [await list(), await issue('invoice-issue-operator')]) {
      assert.deepEqual([result.status, result.error?.code], [403, 'FORBIDDEN'])
    }
    assert.equal(refreshes, refreshStart)
    assert.equal(writes.length, writeStart)
  })

  await t.test('Bakpau is sent alone and explicit Bearer is not replaced on rejection', async () => {
    const refreshStart = refreshes, start = requests.length
    assert.equal((await list({ headers: { 'x-bakpau-token': bakpau } })).status, 200)
    assert.equal((await list({ token: bakpau })).status, 200)
    const stale = mint('admin')
    access.delete(stale.access_token)
    for (const opts of [{ token: stale.access_token }, { headers: { Authorization: `Bearer ${stale.access_token}` } }]) {
      const result = await list(opts)
      assert.deepEqual([result.status, result.error?.code], [401, 'INVALID_SESSION'])
    }
    const mutation = await apiFetch(`/invoices/${invoiceId}/issue`, { method: 'POST', idempotencyKey: 'invoice-bakpau', body: {}, headers: { 'x-bakpau-token': bakpau } })
    assert.equal(mutation.status, 200)
    assert.deepEqual(writes.at(-1), { actor: 'bakpau-actor', type: 'ai_agent', key: 'invoice-bakpau', action: 'issue' })
    assert.deepEqual(requests.slice(start).map(({ usedBakpau, usedBearer }) => [usedBakpau, usedBearer]), [[true, false], [false, true], [false, true], [false, true], [true, false]])
    assert.equal(refreshes, refreshStart)
  })
})
