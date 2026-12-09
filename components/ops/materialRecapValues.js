export const isDecimal = (value) => /^\d+(?:\.\d+)?$/.test(value)
export const isPositiveQty = (value) => isDecimal(value) && /[1-9]/.test(value)

export function exceedsQty(value, limit) {
  const [whole, fraction = ''] = value.split('.')
  const [maxWhole, maxFraction = ''] = limit.split('.')
  const places = Math.max(fraction.length, maxFraction.length)
  return BigInt(whole + fraction.padEnd(places, '0')) > BigInt(maxWhole + maxFraction.padEnd(places, '0'))
}

export function remainingPurchaseItems(purchase) {
  if (!purchase?.finalized_at || purchase.voided_at) return []
  return purchase.items.filter((item) => isPositiveQty(item.qty_remaining))
}

export function receiptStatus(purchase) {
  if (purchase.voided_at) return ['CANCELLED', 'Batal']
  if (!purchase.finalized_at || !purchase.items.length) return ['DRAFT', 'Belum berlaku']
  if (purchase.items.every((item) => !isPositiveQty(item.qty_remaining))) return ['FULFILLED', 'Lengkap']
  if (purchase.items.some((item) => isPositiveQty(item.qty_received))) return ['PARTIAL', 'Sebagian']
  return ['OPEN', 'Belum diterima']
}

export function receiptDraftItems(purchase, quantities) {
  return remainingPurchaseItems(purchase).flatMap((item) => {
    const qty = quantities[item.id]
    if (!qty) return []
    if (!isPositiveQty(qty) || exceedsQty(qty, item.qty_remaining)) {
      throw new Error(`Qty ${item.material_name} harus di atas 0 dan tidak melebihi sisa nota.`)
    }
    return [{ project_purchase_item_id: item.id, material_id: item.material_id, qty }]
  })
}

const wholeQty = new Intl.NumberFormat('id-ID')
export function recapQty(value) {
  if (value == null) return '—'
  const [whole, fraction] = String(value).split('.')
  const digits = fraction?.replace(/0+$/, '')
  return `${wholeQty.format(BigInt(whole))}${digits ? `,${digits}` : ''}`
}

export function partitionRequestRows(requests = []) {
  const active = [], done = []
  for (const record of requests) {
    const list = record.items.length ? record.items.map((item) => ({ record, item, id: item.id })) : [{ record, item: {}, id: record.id }]
    const target = record.status === 'OPEN' || record.status === 'PARTIAL' ? active : done
    target.push(...list)
  }
  return { active, done }
}

export function partitionPurchases(purchases = [], handovers = []) {
  const draftQty = new Map()
  for (const h of handovers) {
    if (h.confirmed_at) continue
    for (const it of h.items || []) {
      const k = it.project_purchase_item_id || `${it.purchase_id}:${it.material_id}`
      draftQty.set(k, (draftQty.get(k) || 0) + Number(it.qty_handoff || 0))
    }
  }
  const active = [], done = []
  for (const p of purchases) {
    if (p.voided_at) { done.push(p); continue }
    if (!p.finalized_at || !p.items?.length) { active.push(p); continue }
    const hasPending = p.items.some((it) => {
      const k = it.id || `${p.id}:${it.material_id}`
      const covered = Number(it.qty_received || 0) + (draftQty.get(k) || 0)
      return isPositiveQty(it.qty_remaining) && covered < Number(it.qty_purchased || 0) - 1e-6
    })
    ;(hasPending ? active : done).push(p)
  }
  return { active, done }
}
