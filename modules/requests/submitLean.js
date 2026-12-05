// ============================================================
// modules/requests/submitLean.js — SERVICE BOUNDARY JALUR LEAN (tanpa approval)
// ============================================================
// Arahan DAT (kartu t_a5a73034):
//   - Request tukang TIDAK butuh approval terpisah. Admin langsung
//     menindaklanjuti.
//   - Submit hanya menyimpan PR. Operator meneruskannya ke Pembelian secara
//     terpisah. Tidak ada approval_steps, nota cangkang, atau approval palsu.
//   - Gunakan nilai status existing yang benar-benar didukung. Jangan buat
//     enum/DDL baru hanya untuk label.
//   - Jangan menganggap legacy SUBMITTED tanpa approval_steps otomatis jalur
//     lean: bedakan dengan penanda/kontrak eksplisit (lihat leanRequest.js).
//
// KONTRAK TULIS (yang benar-benar terjadi di DB):
//   purchase_requests.status : 'DRAFT'|'REVISI'  ->  'SUBMITTED'
//   purchase_requests.notes  : catatan manusia + `[Jalur: LEAN]`
//                              + `[Pembelian: MENUNGGU]`
//   pr_items.status          : TIDAK DIUBAH (tetap PENDING_APPROVAL / ORDERED)
//   approval_steps           : TIDAK ADA INSERT / UPDATE SAMA SEKALI
//   receivings               : TIDAK ADA baris baru (bukan cangkang nota)
//
// KENAPA status 'SUBMITTED' dan BUKAN 'APPROVED':
//   'APPROVED' berarti disetujui approver. Menulisnya di jalur tanpa approval
//   adalah cap persetujuan palsu. 'SUBMITTED' sudah dipakai data existing
//   (terverifikasi read-only: 2 PR live), jadi tidak butuh enum baru. Yang
//   membedakan jalur lean dari legacy adalah PENANDA `[Jalur: LEAN]`, bukan
//   nilai status. UI menerjemahkan SUBMITTED+LEAN menjadi "Siap
//   Ditindaklanjuti"; SUBMITTED tanpa penanda tetap ditampilkan sebagai
//   riwayat lama (LEGACY_UNKNOWN / LEGACY_APPROVAL).
//
// Item tetap PENDING_APPROVAL dan baru masuk Pembelian setelah PR diteruskan.
//
// IDEMPOTEN: request yang sudah ber-penanda lean tidak ditulis ulang
// (0 write, hasil `alreadySubmitted: true`). Klik ganda aman.
// ============================================================
import { withLeanMarker, isLeanMarked, stripLeanMarkers, withCloseMarker, composeNotesWithMarkers, withResubmitMarker, withPurchaseStage, isWaitingForPurchase } from './leanRequest'
import { isApprovalEnabled } from '../../lib/constants'

// t_50b783de (Approval OFF): saat modul Approval dimatikan, PR berstatus
// REJECTED yang DIPERBAIKI boleh dikirim ulang oleh admin lewat jalur lean —
// memakai ID & pr_number yang SAMA, tanpa membuat approval_steps baru.
// Riwayat penolakan (baris approval_steps + teks catatan) TIDAK dihapus dan
// TIDAK diubah; penanda `[KirimUlang: <ISO>]` dicatat sebagai jejak aksi.
// Saat modul Approval hidup lagi, REJECTED kembali ke antrean approval.
const BASE_ELIGIBLE_STATUSES = ['DRAFT', 'REVISI']
const ELIGIBLE_STATUSES = isApprovalEnabled()
  ? BASE_ELIGIBLE_STATUSES
  : [...BASE_ELIGIBLE_STATUSES, 'REJECTED']

/**
 * Kirim request lewat jalur lean (tanpa approval).
 * @param pr        baris purchase_requests (butuh .id, .pr_number, .status, .notes)
 * @param options   { supabase, confirmFn, setNotice, loadAll, actionBusy,
 *                    setActionBusy, lockRef }
 * @returns {ok, error?, reason?, alreadySubmitted?, pr_id?, pr_number?}
 */
export async function submitLean(pr, options = {}) {
  const { supabase, confirmFn, setNotice, loadAll, actionBusy, setActionBusy, lockRef } = options

  if (!supabase) {
    if (setNotice) setNotice('Supabase client tidak tersedia.')
    return { ok: false, error: 'Supabase client tidak tersedia' }
  }
  if (actionBusy || (lockRef && lockRef.current)) {
    return { ok: false, error: 'Permintaan sedang diproses, harap tunggu...' }
  }
  if (!pr?.id) return { ok: false, error: 'Request tidak valid (id kosong).' }

  // t_50b783de: saat Approval OFF, PR REJECTED yang sudah diperbaiki boleh
  // dikirim ulang lewat jalur lean. Konfirmasi menyebut konsekuensinya secara
  // eksplisit supaya tidak ada "pembukaan otomatis" data historis.
  const resubmitIntent = String(pr.status || '').toUpperCase() === 'REJECTED' && !isApprovalEnabled()
  const confirmMsg = resubmitIntent
    ? `Submit ulang PR yang pernah ditolak "${pr.pr_number || pr.title || ''}"?\n\n` +
      'Nomor dan riwayat penolakan tetap tersimpan. PR tidak langsung masuk Pembelian.'
    : `Submit PR "${pr.pr_number || pr.title || ''}"?\n\nPR tidak masuk Pembelian sampai diteruskan.`
  const confirmed = confirmFn ? confirmFn(confirmMsg) : true
  if (!confirmed) return { ok: false, reason: 'cancelled' }

  if (lockRef) lockRef.current = true
  if (setActionBusy) setActionBusy(true)

  try {
    // 1. Baca status terkini dari DB (cegah stale / race).
    const { data: latest, error: fetchErr } = await supabase
      .from('purchase_requests')
      .select('id, pr_number, title, status, notes, project_id')
      .eq('id', pr.id)
      .single()

    if (fetchErr || !latest) {
      const msg = `Gagal memverifikasi request: ${fetchErr?.message || 'data tidak ditemukan.'}`
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }

    const latestStatus = String(latest.status || '').toUpperCase()

    // 2. Idempoten: sudah jalur lean -> tidak menulis apa pun.
    if (latestStatus === 'SUBMITTED' && isLeanMarked(latest.notes)) {
      const msg = `PR ${latest.pr_number || ''} sudah disubmit. Tidak ada perubahan.`
      if (setNotice) setNotice(msg)
      return { ok: true, alreadySubmitted: true, pr_id: latest.id, pr_number: latest.pr_number }
    }

    if (!ELIGIBLE_STATUSES.includes(latestStatus)) {
      const msg = `Request ${latest.pr_number || ''} tidak dapat dikirim (status: ${latest.status || 'tidak diketahui'}). ` +
        (isApprovalEnabled() ? 'Hanya DRAFT atau REVISI.' : 'Hanya DRAFT, REVISI, atau REJECTED yang sudah diperbaiki.')
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }

    // 3. Validasi item: tidak kosong, nama ada, qty > 0. Tidak mengubah status item.
    const { data: items, error: itemsErr } = await supabase
      .from('pr_items')
      .select('id, pr_id, item_name, quantity, unit, status')
      .eq('pr_id', latest.id)

    if (itemsErr) {
      const msg = `Gagal membaca item request: ${itemsErr.message}`
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }
    if (!items || items.length === 0) {
      const msg = `Request ${latest.pr_number || ''} belum punya item — tambahkan minimal 1 item.`
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }
    for (const it of items) {
      if (!String(it.item_name || '').trim()) {
        const msg = 'Item tidak valid: nama item kosong.'
        if (setNotice) setNotice(msg)
        return { ok: false, error: msg }
      }
      const qty = Number(it.quantity)
      if (!isFinite(qty) || qty <= 0) {
        const msg = `Item "${it.item_name}" punya qty tidak valid (${it.quantity}).`
        if (setNotice) setNotice(msg)
        return { ok: false, error: msg }
      }
    }

    // 4. Tulis status existing + penanda. Catatan manusia DIPERTAHANKAN.
    //    Kirim ulang PR REJECTED menambahkan penanda `[KirimUlang: …]` sebagai
    //    jejak aksi admin; baris approval_steps lama TIDAK disentuh sama sekali.
    let nextNotes = withPurchaseStage(withLeanMarker(composeNotesWithMarkers(stripLeanMarkers(latest.notes), latest.notes)))
    if (latestStatus === 'REJECTED') nextNotes = withResubmitMarker(nextNotes)
    const { error: upErr } = await supabase
      .from('purchase_requests')
      .update({ status: 'SUBMITTED', notes: nextNotes })
      .eq('id', latest.id)
      .eq('status', latest.status)

    if (upErr) {
      const msg = `Gagal mengirim request: ${upErr.message}`
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }

    // 5. Readback: status & penanda benar-benar tersimpan.
    const { data: verify, error: vErr } = await supabase
      .from('purchase_requests')
      .select('id, status, notes')
      .eq('id', latest.id)
      .single()

    if (vErr || !verify || String(verify.status || '').toUpperCase() !== 'SUBMITTED' || !isLeanMarked(verify.notes) || !isWaitingForPurchase(verify)) {
      const msg = `Verifikasi submit gagal (status ${verify?.status || 'tidak terbaca'}). Muat ulang PR.`
      if (setNotice) setNotice(msg)
      if (loadAll) loadAll()
      return { ok: false, error: msg }
    }

    if (setNotice) {
      setNotice(latestStatus === 'REJECTED'
        ? `PR ${latest.pr_number || ''} disubmit ulang dengan nomor yang sama. Riwayat penolakan tetap tersimpan dan PR belum masuk Pembelian.`
        : `PR ${latest.pr_number || ''} disubmit. Klik Teruskan ke Pembelian jika sudah siap dibeli.`)
    }
    if (loadAll) loadAll()
    return { ok: true, pr_id: latest.id, pr_number: latest.pr_number, itemCount: items.length, resubmitted: latestStatus === 'REJECTED' }
  } finally {
    if (lockRef) lockRef.current = false
    if (setActionBusy) setActionBusy(false)
  }
}

/**
 * Tutup sisa kebutuhan request dengan alasan singkat.
 * TIDAK mengubah qty permintaan asli, TIDAK mengubah status, TIDAK
 * memalsukan pemenuhan: hanya menambah penanda `[Tutup: alasan]`.
 * @returns {ok, error?, notes?}
 */
export async function closeRequestRemaining(pr, reason, options = {}) {
  const { supabase, confirmFn, setNotice, loadAll, actionBusy, setActionBusy, lockRef } = options

  if (!supabase) return { ok: false, error: 'Supabase client tidak tersedia' }
  if (actionBusy || (lockRef && lockRef.current)) return { ok: false, error: 'Permintaan sedang diproses, harap tunggu...' }
  if (!pr?.id) return { ok: false, error: 'Request tidak valid (id kosong).' }

  const composed = withCloseMarker(pr.notes, reason)
  if (!composed.ok) {
    if (setNotice) setNotice(composed.error)
    return { ok: false, error: composed.error }
  }

  const confirmed = confirmFn
    ? confirmFn(`Tutup sisa kebutuhan request "${pr.pr_number || pr.title || ''}"?\n\nQty permintaan asli TIDAK diubah. Alasan: ${String(reason).trim()}`)
    : true
  if (!confirmed) return { ok: false, reason: 'cancelled' }

  if (lockRef) lockRef.current = true
  if (setActionBusy) setActionBusy(true)
  try {
    const { error } = await supabase
      .from('purchase_requests')
      .update({ notes: composed.notes })
      .eq('id', pr.id)
    if (error) {
      const msg = `Gagal menutup sisa kebutuhan: ${error.message}`
      if (setNotice) setNotice(msg)
      return { ok: false, error: msg }
    }
    if (setNotice) setNotice(`Sisa kebutuhan ${pr.pr_number || ''} ditutup. Qty permintaan asli tetap tersimpan.`)
    if (loadAll) loadAll()
    return { ok: true, notes: composed.notes }
  } finally {
    if (lockRef) lockRef.current = false
    if (setActionBusy) setActionBusy(false)
  }
}
