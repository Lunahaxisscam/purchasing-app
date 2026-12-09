import { DESIGN_FEE_MODE, designFeeAmount } from '../../../lib/boq/designFee.js'

// Pure calculation helpers for BOQ V1 parity (in thousand IDR '000' for line items).

export const PERCENT_CAP = 99
export const IMPORT_MAX_TEXT_LEN = 2000

export function num(value) {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

export const calcCostArea = (part) => Math.max(0, num(part?.length)) * Math.max(0, num(part?.width))

export const calcCostPart = (part) => calcCostArea(part) * Math.max(0, num(part?.qty)) * Math.max(0, num(part?.unitPrice))

export const breakdownTotal = (item) => (item?.breakdown || []).reduce((sum, part) => sum + calcCostPart(part), 0)

export const effectivePrice = (item) => Math.max(0, num(item?.price))

export const calcItem = (item) => Math.max(0, num(item?.qty)) * effectivePrice(item)

export function getProratedFactor(totals) {
  if (!totals || !totals.adjustmentEnabled) return 1
  if (totals.mode !== 'markup' && totals.mode !== 'gross') return 1
  const base = num(totals.base)
  const margin = num(totals.margin)
  if (base <= 0 || margin <= 0) return 1
  return (base + margin) / base
}

export const calcProratedPrice = (price, totals) => Math.max(0, num(price)) * getProratedFactor(totals)

export const calcProratedItem = (item, totals) => calcItem(item) * getProratedFactor(totals)

export function calcTotals(opts) {
  const base = (opts.items || []).reduce((sum, item) => sum + calcItem(item), 0)
  const adjustmentValue = Math.max(0, num(opts.marginRate))
  const mode = opts.marginMode || 'markup'
  const adjustmentType = mode !== DESIGN_FEE_MODE && opts.discountType === 'nominal' ? 'nominal' : 'percent'
  const adjustmentEnabled = opts.adjustmentEnabled !== false
  const percentageRate = Math.min(adjustmentValue, PERCENT_CAP) / 100
  const nominalAdjustmentK = adjustmentType === 'nominal' ? adjustmentValue / 1000 : 0
  let appliedAdjustmentK = 0
  if (adjustmentEnabled) {
    if (mode === 'gross') appliedAdjustmentK = percentageRate >= 1 ? 0 : base / (1 - percentageRate) - base
    if (mode === 'markup') appliedAdjustmentK = adjustmentType === 'nominal' ? nominalAdjustmentK : base * percentageRate
    if (mode === 'discount') appliedAdjustmentK = adjustmentType === 'nominal' ? -Math.min(base, nominalAdjustmentK) : -base * percentageRate
    if (mode === DESIGN_FEE_MODE) appliedAdjustmentK = designFeeAmount(base, opts)
  }
  const sellBeforeTax = Math.max(0, base + appliedAdjustmentK)
  const taxRate = opts.taxEnabled ? Math.max(0, num(opts.taxRate)) / 100 : 0
  const tax = sellBeforeTax * taxRate
  return {
    base,
    margin: appliedAdjustmentK,
    tax,
    grand: sellBeforeTax + tax,
    adjustmentValue,
    nominalAdjustmentK,
    mode,
    adjustmentType,
    adjustmentEnabled,
  }
}

export function normalizeBreakdownPart(part) {
  const legacyAmount = num(part?.amount)
  return {
    name: String(part?.name || 'Component'),
    length: num(part?.length == null ? 1 : part.length),
    width: num(part?.width == null ? 1 : part.width),
    qty: num(part?.qty == null ? 1 : part.qty),
    unitPrice: num(part?.unitPrice != null ? part.unitPrice : legacyAmount),
  }
}

export function normalizeItem(item) {
  const breakdown = Array.isArray(item?.breakdown) && item.breakdown.length > 0
    ? item.breakdown.map(normalizeBreakdownPart)
    : []
  const rawPrice = item?.price !== undefined && item?.price !== null
    ? num(item.price)
    : (item?.unit_price !== undefined ? num(item.unit_price) / 1000 : 0)
  return {
    item: String(item?.item ?? item?.description ?? ''),
    area: String(item?.area ?? item?.metadata?.area ?? ''),
    specs: String(item?.specs ?? item?.metadata?.specs ?? ''),
    qty: item?.qty == null || item?.qty === '' ? 1 : num(item.qty),
    unit: String(item?.unit || 'unit'),
    price: rawPrice,
    breakdown,
    breakdownOpen: Boolean(item?.breakdownOpen),
    manualItem: Boolean(item?.manualItem),
    choiceId: item?.choiceId || item?.metadata?.choiceId || null,
  }
}

export function thousand(val) {
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format(num(val))
}

export function rupiahFromK(k) {
  const rounded = Math.round(num(k) * 1000)
  return (rounded < 0 ? '-' : '') + 'Rp' + new Intl.NumberFormat('id-ID').format(Math.abs(rounded))
}

export function fmt1(val) {
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 }).format(Math.round(num(val) * 10) / 10)
}
