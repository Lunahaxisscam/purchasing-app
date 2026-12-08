import { ApiError } from './supabase.js'

const stateReasons = [
  [/^Project (?:is DONE|\S+ does not exist or is DONE)$|^Only an active project can |^Buka kembali proyek sebelum membatalkan entri Petty Cash|^Nilai kontrak proyek DONE tidak dapat diubah/i,
    'PROJECT_DONE', 'Proyek tidak aktif. Buka kembali proyek yang sudah selesai sebelum melanjutkan.'],
  [/^Beban operasional yang berasal dari Petty Cash/i,
    'OPEX_LINKED_TO_PETTY_CASH', 'Batalkan beban operasional ini melalui modul Kas Kecil.'],
  [/^Payment must be positive/i, 'INVOICE_NOT_PAYABLE', 'Pembayaran harus positif, tidak melebihi sisa tagihan, dan hanya dapat dicatat pada invoice terbit.'],
  [/^Only a draft can be issued/i, 'INVOICE_NOT_ISSUABLE', 'Hanya invoice draf yang bisa diterbitkan.'],
  [/^Only a draft or an unpaid issued invoice can be cancelled|^Invoice yang sudah memiliki pembayaran tidak dapat dibatalkan|^Cannot cancel an invoice with payments/i,
    'INVOICE_NOT_CANCELLABLE', 'Hanya invoice draf atau invoice terbit tanpa pembayaran yang bisa dibatalkan.'],
  [/^Negative gross wages/i, 'NEGATIVE_GROSS_WAGES', 'Total upah bruto negatif tidak dapat diposting ke Finance.'],
  [/^Kasbon is unavailable/i, 'KASBON_UNAVAILABLE', 'Kasbon tidak tersedia. Periksa tukang, jenis, tanggal, dan apakah kasbon sudah dipilih.'],
  [/^Only a live finalized purchase can be voided/i, 'PURCHASE_NOT_VOIDABLE', 'Hanya pembelian final yang belum dibatalkan yang bisa dibatalkan.'],
  [/^(?:[^.]*\balready voided\b|(?:Entri Petty Cash|Beban operasional) sudah di-void)\.?$/i,
    'ALREADY_VOIDED', 'Transaksi sudah dibatalkan.'],
  [/^Deduction or repayment exceeds outstanding worker advance/i,
    'KASBON_BALANCE_EXCEEDED', 'Potongan atau pelunasan melebihi saldo kasbon.'],
]

export function rpcError(error, options = {}) {
  if (error instanceof ApiError) return error
  const { code, message = '' } = error ?? {}
  if (code === '23514') {
    const [, reason, localized] = stateReasons.find(([match]) => match.test(message)) ?? []
    return new ApiError(409, 'INVALID_STATE', localized ?? options.state ?? 'Status record tidak mengizinkan operasi ini.',
      [{ reason: reason ?? 'INVALID_STATE' }])
  }
  if (code === 'P0002') return options.notFound?.() ?? new ApiError(404, 'NOT_FOUND', 'Record tidak ditemukan.')
  if (code === '42501') return new ApiError(403, 'FORBIDDEN', options.forbidden ?? 'Operasi tidak diizinkan.')
  if (code === '55P03') return new ApiError(409, options.pendingCode ?? 'REQUEST_IN_PROGRESS', 'Permintaan sedang diproses.')
  if (code === '23505') {
    return message === 'Idempotency key belongs to a different request'
      ? new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key sudah dipakai untuk permintaan berbeda.')
      : new ApiError(409, 'CONFLICT', options.conflict ?? 'Record sudah ada.')
  }
  if (code === '23503' && options.reference) return options.reference()
  if (code?.startsWith('22') && options.invalid) return new ApiError(400, 'INVALID_REQUEST', options.invalid)
  if (code === '23503' || code?.startsWith('22')) {
    return new ApiError(422, 'VALIDATION_FAILED', options.validation ?? 'Nilai atau referensi data tidak valid.')
  }
  return options.unavailable?.() ?? new ApiError(503, 'UNAVAILABLE', 'Penyimpanan tidak dapat diakses.')
}
