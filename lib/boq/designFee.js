export const DESIGN_FEE_MODE = 'design_fee'
export const DESIGN_FEE_RATE_ERROR = 'Persentase Design Fee harus berupa desimal 0 sampai 100.'

export function isDesignFeeRate(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 100
  return typeof value === 'string' && /^(?:0*\d{1,2}(?:\.\d+)?|0*100(?:\.0+)?)$/.test(value)
}

export function designFeeAmount(base, { marginRate, adjustmentEnabled }) {
  // A draft with an empty or invalid input can render, but cannot be saved.
  return adjustmentEnabled === false || !isDesignFeeRate(marginRate) ? 0 : base * (Number(marginRate) / 100)
}
