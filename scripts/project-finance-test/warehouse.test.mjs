import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createBakpauWarehouseIssueHandler } from '../../lib/bakpau/apiHandler.js'
import { sha256Hex } from '../../lib/bakpau/apiAuth.js'

const sql = async name => readFile(new URL(`../../migrations/${name}.sql`, import.meta.url), 'utf8')
const pgModule = process.env.PGLITE_MODULE || '@electric-sql/pglite'
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const schema = `
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create table profiles(id uuid primary key, role text);
  create table private_secrets(k text primary key, v text);
  create table projects(id uuid primary key, kode text, name text, status text);
  create table materials(id uuid primary key, name text, satuan text, unit text, current_stock numeric);
  create table purchase_requests(id uuid primary key, status text, notes text);
  create table pr_items(id uuid primary key, material_id uuid);
  create table receivings(id uuid primary key, status text, note text, invoice_no text, masuk_gudang boolean, tukang_at timestamptz);
  create table receiving_items(id uuid primary key, receiving_id uuid, pr_item_id uuid, quantity_received numeric, unit text, note text);
  create table handovers(receiving_id uuid, diserahkan_at timestamptz);
  insert into profiles values ('${id(1)}', 'admin'), ('${id(2)}', 'staff');
  insert into private_secrets values ('drive_sync_token', 'test');
  insert into projects values ('${id(10)}', '083', 'Project A', 'ON_GOING'), ('${id(11)}', '84', 'Project B', 'ON_GOING');
  insert into materials values ('${id(20)}', 'Plywood', 'pcs', null, 0), ('${id(21)}', 'Legacy', 'pcs', null, 10);
  insert into receivings values ('${id(30)}', 'DIBELI', null, 'NOTA-A', false, null), ('${id(31)}', 'DIBELI', null, 'NOTA-B', false, null);
  insert into receiving_items values ('${id(40)}', '${id(30)}', null, 4, 'pcs', '[Harga: 100000]'),
    ('${id(41)}', '${id(31)}', null, 6, 'pcs', '[Harga: 120000]');`

test('confirmed FIFO evidence only becomes a project cost from COST ITEMS; replay and bad snapshots do not overcharge', async () => {
  const { PGlite } = await import(pgModule)
  const db = new PGlite()
  const scalar = async (query, params) => (await db.query(query, params)).rows[0]?.x
  try {
    await db.exec(schema)
    await db.exec(await sql('2026-10-24_compact_ops_flow_ACTIVATION'))
    await db.exec(await sql('2026-11-27_project_finance_cost_items'))
    await db.exec(`set test.uid = '${id(1)}'`)
    const transfer = (key, source, receiving, material, dest, qty, project, receiver) => scalar(
      'select ops_transfer_apply($1,$2,$3,$4,$5,$6,$7,$8) as x', [key, source, receiving, material, dest, qty, project, receiver])
    const intake = (key, receiving, qty) => transfer(key, 'PURCHASE', receiving, id(20), 'GUDANG', qty, null, null)
    const issue = (key, material, qty) => transfer(key, 'WAREHOUSE', null, material, 'TUKANG', qty, id(10), 'Workshop')
    const evidence = transferId => scalar('select bakpau_warehouse_issue($1) as x', [transferId])
    const snapshot = (items, offset = 0, tok = 'test') => scalar(
      "select sync_write_project_finance_items($1,$2,now()+$3*interval '1 second') as x", [tok, JSON.stringify(items), offset])
    const finance = projectId => scalar('select project_finance_material($1) as x', [projectId])
    const first = await intake('in-1', id(40), 4)
    assert.equal(first.ok, true)
    assert.equal((await intake('in-2', id(41), 4)).ok, true)
    const direct = await transfer('direct', 'PURCHASE', id(41), id(20), 'TUKANG', 1, id(10), 'Workshop')
    assert.equal(direct.ok, true)
    assert.equal(await evidence(first.id), null)
    assert.equal(await evidence(direct.id), null)
    assert.equal((await issue('no-cost', id(21), 1)).ok, false)
    const issued = await issue('stock-out', id(20), 5)
    assert.equal(issued.project_cost, 520000)
    assert.equal((await issue('stock-out', id(20), 5)).id, issued.id)
    assert.equal(await scalar('select current_stock::int as x from materials where id = $1', [id(20)]), 3)
    const proof = await evidence(issued.id)
    assert.equal(proof.amount, 520000)
    assert.deepEqual(proof.lots.map(lot => [lot.invoiceNo, lot.quantity, lot.unitCost]), [['NOTA-A', 4, 100000], ['NOTA-B', 1, 120000]])

    assert.equal((await finance(id(10))).reason, 'not_synced')
    const purchase = { cost_id: 'COST-1', project_no: '83', amount: 120000, item_name: 'Plywood', cost_date: proof.date, document_ref: 'NOTA-B' }
    const ws = { cost_id: 'COST-2', project_no: '83', amount: proof.amount, quantity: proof.quantity, item_name: 'Plywood WS', cost_date: proof.date, document_ref: proof.documentRef }
    assert.equal((await snapshot([purchase], 0, 'wrong')).reason, 'unauthorized')
    assert.equal((await snapshot([purchase])).ok, true)
    assert.equal((await finance(id(10))).total, 120000)
    assert.equal((await snapshot([purchase, ws], 1)).ok, true)
    const result = await finance(id(10))
    assert.equal(result.total, 640000)
    assert.equal(result.total, result.items.reduce((sum, row) => sum + row.amount, 0))
    assert.equal(result.items.find(row => row.cost_id === ws.cost_id).warehouse_transfer_id, issued.id)
    assert.equal((await finance(id(11))).total, 0)
    assert.equal((await snapshot([], -1)).stale, true)
    await assert.rejects(snapshot([purchase, ws, { ...ws, cost_id: 'COST-3' }], 2), /unique constraint/)
    for (const mismatch of [{ amount: 3 }, { quantity: 8 }, { project_no: '84' }, { cost_date: null }]) {
      await assert.rejects(snapshot([purchase, { ...ws, ...mismatch }], 2), /tidak cocok/)
    }
    assert.equal((await finance(id(10))).total, 640000)
    assert.equal((await snapshot([purchase], 3)).ok, true)
    assert.equal((await finance(id(10))).total, 120000, 'a void in Finance disappears on the next snapshot')
    await db.exec(`set test.uid = '${id(2)}'; set role authenticated`)
    await assert.rejects(finance(id(10)), /Akses Finance ditolak/)
    await assert.rejects(evidence(issued.id), /permission denied/)
  } finally {
    await db.close()
  }
})

test('Bakpau can read a single issue only with a finance-scoped token', async () => {
  const secret = 'x'.repeat(43)
  const scopes = 'normal123:purchasing:read finance12:finance:warehouse-issue:read'.split(' ')
  const env = { BAKPAU_API_TOKENS: scopes.map(v => v.replace(':', `:${sha256Hex(secret)}:`)).join(',') }
  const transferId = id(50)
  const calls = []
  const handler = createBakpauWarehouseIssueHandler({ env, serverClient: () => ({ rpc: async (rpc, args) => {
    calls.push([rpc, args])
    return { data: args.p_transfer_id === transferId ? { amount: 520000 } : null, error: null }
  } }) })
  async function request(key, body) {
    const res = { setHeader() {}, status(code) { this.code = code; return this }, json(data) { this.data = data } }
    await handler({ method: 'POST', headers: { authorization: `Bearer bpk.${key}.${secret}` }, body }, res)
    return res
  }
  assert.equal((await request('normal123', { transferId })).code, 403)
  assert.equal((await request('finance12', { transferId, amount: 1 })).code, 422)
  assert.equal(calls.length, 0)
  assert.equal((await request('finance12', { transferId: id(51) })).code, 404)
  const success = await request('finance12', { transferId })
  assert.equal(success.code, 200)
  assert.deepEqual(calls.at(-1), ['bakpau_warehouse_issue', { p_transfer_id: transferId }])
  assert.equal(success.data.data.amount, 520000)
})
