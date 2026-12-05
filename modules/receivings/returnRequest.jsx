import React,{useState} from 'react'
import {supabase} from '../../lib/supabaseClient'
import {returnRequestToPr} from '../requests/workflow'
export default function ReturnRequest({ pr, refresh, say, buttonLabel = 'Kembalikan ke PR' }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!pr || !['SUBMITTED', 'APPROVED'].includes(String(pr.status).toUpperCase())) return null

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await returnRequestToPr(supabase, pr, { reason })
      if (!r.ok) { setError(r.error); return }
      say?.(`${pr.pr_number} berstatus Perlu Revisi.`)
      setOpen(false)
      refresh?.()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return <>
    <button type="button" className="outline" onClick={() => setOpen(true)}>{buttonLabel}</button>
    {open && <div className="modal" role="dialog" aria-modal="true" aria-label={buttonLabel}>
      <form className="dialog" onSubmit={submit}>
        <div className="dialoghead">
          <h2>Revisi {pr.pr_number}</h2>
          <button type="button" className="icon" aria-label="Tutup" disabled={busy} onClick={() => setOpen(false)}>×</button>
        </div>
        <p>PR bisa diedit setelah statusnya berubah menjadi Perlu Revisi. Nota yang sudah tercatat tetap disimpan.</p>
        <label>Alasan revisi<textarea required maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></label>
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button type="button" className="outline" disabled={busy} onClick={() => setOpen(false)}>Batal</button>
          <button disabled={busy}>{busy ? 'Memproses…' : buttonLabel}</button>
        </div>
      </form>
    </div>}
  </>
}
