import assert from 'node:assert/strict'
import { test } from 'node:test'
import { recapQty, receiptDraftItems, receiptStatus } from '../../components/ops/materialRecapValues.js'

const item = { id: 'purchase-line', material_id: 'material-master', material_name: 'Panel', qty_received: '3', qty_remaining: '2.000000000000000001' }
const purchase = { finalized_at: '2026-12-01T00:00:00Z', items: [item, { id: 'fully-received', qty_received: '5', qty_remaining: '0' }] }

test('a handover draft takes source identifiers only from eligible lines and checks exact remaining decimals', () => {
  const requested = { [item.id]: item.qty_remaining, 'fully-received': '1', unrelated: '1' }
  assert.deepEqual(receiptDraftItems(purchase, requested), [{ project_purchase_item_id: item.id, material_id: item.material_id, qty: item.qty_remaining }])
  assert.throws(() => receiptDraftItems(purchase, { [item.id]: '2.000000000000000002' }), /tidak melebihi sisa nota/)
  assert.deepEqual(receiptDraftItems({ ...purchase, voided_at: '2026-12-02' }, requested), [])
  assert.deepEqual(receiptDraftItems({ ...purchase, finalized_at: null }, requested), [])
})

test('receipt status stays partial until every line is fully received; tiny positive balances remain visible', () => {
  assert.equal(receiptStatus(purchase)[1], 'Sebagian')
  assert.equal(receiptStatus({ ...purchase, items: [{ ...item, qty_remaining: '0' }] })[1], 'Lengkap')
  assert.equal(receiptStatus({ ...purchase, items: [{ ...item, qty_received: '0' }] })[1], 'Belum diterima')
  assert.equal(recapQty('1001.00000001200'), '1.001,000000012')
})
