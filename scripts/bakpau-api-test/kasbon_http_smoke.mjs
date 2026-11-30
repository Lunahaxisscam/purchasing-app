// Actual Next runtime, loopback only, synthetic credential, no DB credentials.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const { port } = probe.address()
await new Promise(resolve => probe.close(resolve))
const secret = randomBytes(32).toString('base64url')
const token = `bpk.synthtest.${secret}`
const cfg = `synthtest:${createHash('sha256').update(secret).digest('hex')}:app:read+purchasing:read+kasbon:read+kasbon:create+kasbon:update`
const root = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NEXT_TELEMETRY_DISABLED: '1', BAKPAU_API_TOKENS: cfg, BAKPAU_API_KASBON_ENABLED: 'true' },
  stdio: ['ignore', 'pipe', 'pipe']
})
let logs = ''
for (const stream of [child.stdout, child.stderr]) stream.on('data', buf => { logs += buf })
try {
  let ready = false
  for (let i = 0; i < 70; i++) {
    if (child.exitCode != null) break
    try {
      const r = await fetch(`${root}/api/bakpau/v1/kasbon`)
      assert.equal(r.status, 405)
      ready = true
      break
    } catch { await delay(100) }
  }
  assert.ok(ready, `Next route did not start: ${logs}`)
  const post = async (route, auth, payload = {}) => {
    const r = await fetch(`${root}/api/bakpau/v1/${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(payload)
    })
    return [r.status, (await r.json()).code]
  }
  assert.deepEqual(await post('kasbon', false), [401, 'missing_token'])
  assert.deepEqual(await post('kasbon', true), [422, 'invalid_kasbon_payload'])
  assert.deepEqual(await post('app', true, { operation: 'catalog' }), [200, undefined])
  assert.deepEqual(await post('purchases', true), [403, 'insufficient_scope'])
  assert.deepEqual(await post('kasbon', true, { action: 'list' }), [503, 'kasbon_db_unavailable'])
  assert.deepEqual(await post('kasbon', true, { action: 'delete' }), [422, 'invalid_kasbon_payload'])
  assert.deepEqual(await post('kasbon', true, { action: 'update',
    id: '36176d63-8321-4ea5-916c-9b56f306a70c', idempotencyKey: '36176d63-8321-4ea5-916c-9b56f306a70d',
    expectedUpdatedAt: '2026-11-27T10:00:00.123456+00:00', nominal: 120000
  }), [503, 'kasbon_db_unavailable'])
  const cli = spawn(process.execPath, ['scripts/bakpau-api-client/client.mjs', 'kasbon'], {
    env: { PATH: process.env.PATH, BAKPAU_API_ALLOW_LOOPBACK: '1', BAKPAU_API_BASE_URL: root, BAKPAU_API_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let out = ''
  cli.stdout.on('data', buf => { out += buf })
  cli.stderr.resume()
  cli.stdin.end('{}')
  assert.equal((await once(cli, 'close'))[0], 3)
  assert.equal(JSON.parse(out).code, 'invalid_kasbon_payload')
  assert.ok(!out.includes(token))
  console.log('PASS: actual Next route and CLI; method, credential, validation and scope boundaries; no DB writes')
} finally {
  if (child.exitCode == null) {
    const exited = once(child, 'exit')
    child.kill()
    await exited
  }
}
