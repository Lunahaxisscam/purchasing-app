import React, { useEffect, useRef, useState } from 'react'
import { normalizeStatus } from '../lib/constants'
import CompactRoot from './CompactRoot'
import styles from './project-finance.module.css'

const categories = {
  revenue: 'Revenue', material: 'Actual Material', labor_estimate: 'Estimasi Upah',
  labor: 'Upah Aktual', other: 'Biaya Lain'
}
const currency = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const percentage = new Intl.NumberFormat('id-ID', { style: 'percent', maximumFractionDigits: 1 })
const loggedAt = new Intl.DateTimeFormat('id-ID', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Jakarta' })
const rupiah = value => currency.format(BigInt(value ?? 0))
const emptyForm = date => ({ kind: 'material', entryDate: date, amount: '', reference: '', description: '' })

async function requestLedger(token, projectId, { before, signal, body } = {}) {
  const query = new URLSearchParams({ projectId })
  if (before) query.set('before', before)
  const result = await fetch(`/api/admin/project-finance?${query}`, {
    method: body ? 'POST' : 'GET', signal,
    headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify({ ...body, projectId }) })
  })
  const data = await result.json().catch(() => null)
  if (!result.ok || !data) throw new Error(data?.error || 'Pencatatan Project Finance tidak tersedia.')
  return data
}

export default function ProjectFinance({ rows, session }) {
  const projects = rows.projects || []
  const [selection, setSelection] = useState('')
  const project = projects.find(p => p.id === selection) || projects.find(p => normalizeStatus(p.status) !== 'DONE') || projects[0]

  return (
    <CompactRoot className={styles.layout}>
      <section className="panel">
        <h2>Pencatatan keuangan proyek</h2>
        <p>Hanya transaksi baru yang dicatat di sini. Tidak menarik angka dari Pengadaan atau Google Drive.</p>
        {project ? (
          <label className={styles.field}><span id="pf-project-label">Proyek</span>
            <select aria-labelledby="pf-project-label" value={project.id} onChange={e => setSelection(e.target.value)}>
              {projects.map(p => <option key={p.id} value={p.id}>{p.kode ? `[${p.kode}] ` : ''}{p.name}{normalizeStatus(p.status) === 'DONE' ? ' · Selesai' : ''}</option>)}
            </select>
          </label>
        ) : <p>Belum ada proyek di Master Proyek.</p>}
      </section>
      {project && (session?.access_token ? (
        <ProjectLedger key={`${session.user?.id || ''}/${project.id}`} project={project} token={session.access_token} />
      ) : <p className="panel" role="alert">Masuk sebagai administrator untuk membuka pencatatan.</p>)}
    </CompactRoot>
  )
}

function ProjectLedger({ project, token }) {
  const projectId = project.id
  const [ledger, setLedger] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [revision, setRevision] = useState(0)
  const [form, setForm] = useState(null)
  const [reversal, setReversal] = useState(null)
  const [message, setMessage] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState('')
  const lastSubmission = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    requestLedger(token, projectId, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return
      setLedger(data)
      setLoadError('')
      setForm(current => current || emptyForm(data.today))
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error.message)
    })
    return () => controller.abort()
  }, [token, projectId, revision])

  async function save(event) {
    event.preventDefault()
    if (saving || loadingMore) return
    const payload = reversal
      ? { action: 'reverse', entryId: reversal.id, description: reversal.description }
      : { action: 'record', ...form, amount: Number(form.amount) }
    const fingerprint = JSON.stringify(payload)
    // Use the original request ID on a retry after an uncertain response.
    const attempt = lastSubmission.current?.fingerprint === fingerprint
      ? lastSubmission.current : { fingerprint, id: crypto.randomUUID() }
    lastSubmission.current = attempt
    setSaveError('')
    setMessage('')
    setSaving(true)
    try {
      await requestLedger(token, projectId, { body: { ...payload, requestId: attempt.id } })
      lastSubmission.current = null
      setMessage(reversal ? 'Pembatalan dicatat. Entri asli tetap ada di riwayat.' : 'Transaksi tersimpan.')
      setForm(emptyForm(ledger.today))
      setReversal(null)
      setLedger(null)
      setRevision(n => n + 1)
    } catch (error) {
      setSaveError(error.message)
    } finally {
      setSaving(false)
    }
  }

  async function loadMore() {
    setLoadingMore(true)
    setMoreError('')
    try {
      const data = await requestLedger(token, projectId, { before: ledger.nextBefore })
      setLedger(current => current && ({ ...current, entries: [...current.entries, ...data.entries], nextBefore: data.nextBefore }))
    } catch (error) {
      setMoreError(error.message)
    } finally {
      setLoadingMore(false)
    }
  }

  if (loadError) return <section className="panel"><p role="alert">{loadError}</p><button type="button" onClick={() => { setLoadError(''); setRevision(n => n + 1) }}>Coba lagi</button></section>
  if (!ledger || !form) return <p className="panel" role="status">Memuat catatan Finance…</p>

  const revenue = BigInt(ledger.totals.revenue ?? 0)
  const material = BigInt(ledger.totals.material ?? 0)
  const laborEstimate = BigInt(ledger.totals.labor_estimate ?? 0)
  const margin = revenue > 0n ? revenue - material - laborEstimate : null
  const canRecord = ledger.today >= ledger.startsOn
  const change = e => setForm(current => ({ ...current, [e.target.name]: e.target.value }))
  return (
    <>
      <section className="panel" aria-labelledby="pf-totals">
        <h2 id="pf-totals">Ringkasan · {project.name}</h2>
        <p>Angka berasal dari catatan sejak {ledger.startsOn}. Margin memakai estimasi upah, bukan upah aktual, dan tidak termasuk biaya lain.</p>
        <dl className={styles.totals}>
          <div><dt>Revenue</dt><dd>{revenue > 0n ? rupiah(revenue) : '—'}</dd></div>
          <div><dt>Actual Material</dt><dd>{rupiah(material)}</dd></div>
          <div><dt>Estimasi Upah</dt><dd>{rupiah(laborEstimate)}</dd></div>
          <div><dt>Project Margin (Gross Profit)</dt><dd>{margin === null ? '—' : (
            <>{rupiah(margin)} <small>({percentage.format(Number(margin) / Number(revenue))})</small></>
          )}</dd></div>
        </dl>
      </section>
      {message && <p className="panel" role="status">{message}</p>}
      <section className="panel" aria-labelledby="pf-add">
        <h2 id="pf-add">{reversal ? `Batalkan catatan #${reversal.id}` : 'Catat transaksi'}</h2>
        {!canRecord ? <p>Pencatatan dibuka mulai {ledger.startsOn}.</p> : (
          <form onSubmit={save}>
            {saveError && <p role="alert">{saveError}</p>}
            <fieldset disabled={saving || loadingMore} className={styles.fields} aria-label={reversal ? 'Pembatalan' : 'Transaksi'}>
              {reversal ? (
                <label className={styles.field}>Alasan pembatalan
                  <textarea required maxLength={300} value={reversal.description} onChange={e => setReversal(current => ({ ...current, description: e.target.value }))} />
                </label>
              ) : (
                <>
                  <label className={styles.field}>Kategori<select name="kind" value={form.kind} onChange={change}>
                    {Object.entries(categories).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                  </select></label>
                  {form.kind === 'labor_estimate' && <p className={styles.full}>Masukkan taksiran upah, bukan upah yang sudah dibayar.</p>}
                  <label className={styles.field}>Tanggal<input name="entryDate" type="date" min={ledger.startsOn} max={ledger.today} required value={form.entryDate} onChange={change} /></label>
                  <label className={styles.field}>Nominal (Rp)<input name="amount" inputMode="numeric" pattern="[0-9]+" maxLength={15} required value={form.amount} onChange={change} /></label>
                  <label className={styles.field}>Referensi nota atau bukti<input name="reference" required maxLength={100} value={form.reference} onChange={change} /></label>
                  <label className={`${styles.field} ${styles.full}`}>Keterangan<textarea name="description" required maxLength={300} value={form.description} onChange={change} /></label>
                </>
              )}
              <div className={`${styles.actions} ${styles.full}`}>
                <button type="submit">{saving ? 'Menyimpan…' : reversal ? 'Simpan pembatalan' : 'Simpan transaksi'}</button>
                {reversal && <button type="button" className="outline" onClick={() => { setReversal(null); setSaveError('') }}>Kembali ke transaksi</button>}
              </div>
            </fieldset>
          </form>
        )}
      </section>
      <section className="panel" aria-labelledby="pf-history">
        <h2 id="pf-history">Riwayat transaksi</h2>
        {ledger.entries.length === 0 ? <p>Belum ada transaksi untuk proyek ini.</p> : (
          <ul className={styles.history}>{ledger.entries.map(entry => (
            <li key={entry.id} className={styles.historyItem}>
              <div><strong>{entry.description}</strong><div>{categories[entry.kind]} · {entry.entry_date} · {entry.reference}</div>
                <small>#{entry.id} · Dicatat {loggedAt.format(new Date(entry.recorded_at))} WIB</small>
              </div>
              <div className={styles.actions}>
                <strong>{rupiah(entry.reverses_id ? -BigInt(entry.amount) : entry.amount)}</strong>
                {entry.reverses_id ? <span>Pembatalan #{entry.reverses_id}</span> : entry.reversed ? <span>Dibatalkan</span> : (
                  <a href="#pf-add" onClick={() => { setReversal({ id: entry.id, description: '' }); setSaveError(''); setMessage('') }} aria-label={`Batalkan catatan #${entry.id}`}>Batalkan</a>
                )}
              </div>
            </li>
          ))}</ul>
        )}
        {moreError && <p role="alert">{moreError}</p>}
        {ledger.nextBefore && <button type="button" className="outline" disabled={loadingMore || saving} onClick={loadMore}>{loadingMore ? 'Memuat…' : 'Muat transaksi lebih lama'}</button>}
      </section>
    </>
  )
}
