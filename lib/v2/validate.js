import { ApiError } from './supabase.js'

export const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const invalid = message => new ApiError(400, 'INVALID_REQUEST', message)

export function idValue(value, field, optional = false) {
  if (optional && value == null) return null
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw invalid(`${field} harus berupa UUID.`)
  return value.toLowerCase()
}

export function textValue(value, field, required = false) {
  if (!required && value == null) return null
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim())) {
    throw invalid(`${field} harus berupa teks${required ? ' yang tidak kosong' : ''}.`)
  }
  return value.trim()
}

export function dateValue(value, field, required = false) {
  if (!required && value == null) return null
  const parsed = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN
  if (!Number.isFinite(parsed) || value.startsWith('0000') || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw invalid(`${field} harus berupa tanggal valid YYYY-MM-DD.`)
  }
  return value
}

export function amountValue(value, field, allowZero = false) {
  const valid = typeof value === 'number'
    ? Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)
    : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && (allowZero || /[1-9]/.test(value))
  if (!valid) throw invalid(`${field} harus berupa angka ${allowZero ? 'nonnegatif' : 'positif'}.`)
  return value
}
