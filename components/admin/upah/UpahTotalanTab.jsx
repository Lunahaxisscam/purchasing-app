import React, { useMemo, useRef, useState } from 'react'
import { Button, FormField, Modal } from '../../ui'
import { apiFetch } from '../../../lib/v2/clientAuth'
import { filterByPeriod, fmtRp, formatMoneyInput, hitungTotalans, normTotalan, parseMoney, toNum } from './upahHelpers'
import UpahTotalanComposer from './UpahTotalanComposer'
import UpahHistoryCard from './UpahHistoryCard'
import UpahSlipModal from './UpahSlipModal'
import styles from './upah.module.css'

export default function UpahTotalanTab({
  workerName, projects, items, kasbons, computedTotalans, adjustments, penyesuaianError = '', onRetryLoad, allocationMap, lunasSet,
  composerOpen, onToggleComposer, onCreateTotalan, onUpdatePayment, onDeleteTotalan, onFinalizeTotalan,
}) {
  const [period, setPeriod] = useState('quarter')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [slipId, setSlipId] = useState(null)
  const [detailsById, setDetailsById] = useState({})
  const [loadingSlipId, setLoadingSlipId] = useState(null)
  const [payTarget, setPayTarget] = useState(null)
  const [payInput, setPayInput] = useState('')
  const [payErr, setPayErr] = useState('')
  const [finalizeTarget, setFinalizeTarget] = useState(null)
  const [reason, setReason] = useState('')
  const [modalErr, setModalErr] = useState('')
  const [delTarget, setDelTarget] = useState(null)
  const [busy, setBusy] = useState(false)
  const slipReqRef = useRef(0)

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const displayTotalans = useMemo(
    () => computedTotalans.map((t) => (detailsById[t.id] ? { ...t, ...detailsById[t.id] } : t)),
    [computedTotalans, detailsById]
  )
  const periodRes = useMemo(() => filterByPeriod(displayTotalans, period, startDate, endDate), [displayTotalans, period, startDate, endDate])
  const activeAdjs = useMemo(() => adjustments.filter((a) => a.status === 'ACTIVE'), [adjustments])
  const finalizeMeta = useMemo(() => {
    if (!finalizeTarget) return { priorAdj: 0, projectedSaldo: 0, hasActiveAdj: false }
    const prior = activeAdjs.filter((a) => computedTotalans.some((s) => s.id === a.source_totalan_id && s.final && s.seq < finalizeTarget.seq))
    const priorAdj = prior.reduce((s, a) => s + toNum(a.nominal), 0)
    return { priorAdj, projectedSaldo: finalizeTarget.saldoAkhir + priorAdj, hasActiveAdj: prior.length > 0 || activeAdjs.length > 0 }
  }, [finalizeTarget, activeAdjs, computedTotalans])
  const activeSlip = useMemo(() => displayTotalans.find((t) => t.id === slipId) || null, [displayTotalans, slipId])

  async function openSlip(rowOrId) {
    const id = typeof rowOrId === 'string' ? rowOrId : rowOrId?.id
    if (!id) return
    const base = computedTotalans.find((t) => t.id === id) || (typeof rowOrId === 'object' ? rowOrId : null)
    if (!base || base.final) {
      const reqId = ++slipReqRef.current
      setLoadingSlipId(id)
      const res = await apiFetch(`/api/v2/upah/totalan/${encodeURIComponent(id)}`)
      if (reqId !== slipReqRef.current) return
      setLoadingSlipId(null)
      if (res.ok && res.data) {
        const [hydrated] = hitungTotalans({ projects, items, kasbons, totalans: [normTotalan(res.data)] })
        if (hydrated) setDetailsById((prev) => ({ ...prev, [id]: hydrated }))
      }
    }
    setSlipId(id)
  }

  const openPay = (t) => {
    setPayTarget(t)
    setPayInput(t.pembayaranAktual ? Math.round(t.pembayaranAktual).toLocaleString('id-ID') : '')
    setPayErr('')
  }

  async function submitPay(e) {
    e.preventDefault()
    if (!payTarget || busy) return
    const amt = parseMoney(payInput)
    if (amt < 0) { setPayErr('Nominal pembayaran tidak boleh negatif.'); return }
    setBusy(true); setPayErr('')
    const err = await onUpdatePayment(payTarget.id, amt)
    setBusy(false)
    if (err) { setPayErr(err); return }
    setSlipId(payTarget.id)
    setPayTarget(null)
  }

  async function submitFinalize(e) {
    e.preventDefault()
    if (!finalizeTarget || busy || penyesuaianError) return
    const cleanReason = reason.trim()
    const needReason = finalizeMeta.projectedSaldo !== 0
    if (needReason && cleanReason.length < 5) { setModalErr('Sisa totalan tidak nol — alasan pengalihan minimal 5 karakter.'); return }
    setBusy(true); setModalErr('')
    const id = finalizeTarget.id
    const err = await onFinalizeTotalan(finalizeTarget, cleanReason || null)
    setBusy(false)
    if (err) { setModalErr(err); return }
    setFinalizeTarget(null); setReason('')
    await openSlip(id)
  }

  return (
    <div>
      <div className={styles.noPrint}>
        <div className={styles.wsToolbar}>
          <div className={styles.wsGroup}>
            <button type="button" className={`${styles.chip} ${!composerOpen ? styles.chipActive : ''}`} onClick={() => onToggleComposer(false)}>
              Riwayat Slip ({computedTotalans.length})
            </button>
            <button type="button" className={`${styles.chip} ${composerOpen ? styles.chipGoldActive : styles.chipGold}`} onClick={() => onToggleComposer(true)}>
              + Buat Totalan
            </button>
          </div>
          <div className={styles.historyFilter} role="group" aria-label="Filter riwayat totalan" style={{ marginBottom: 0 }}>
            <label className={styles.historyFilterLabel}>
              <span>Periode</span>
              <select className={styles.select} style={{ minHeight: '28px' }} value={period} onChange={(e) => { setSlipId(null); setPeriod(e.target.value) }}>
                <option value="month">Bulan ini</option>
                <option value="quarter">3 bulan terakhir</option>
                <option value="year">Tahun ini</option>
                <option value="all">Semua periode</option>
                <option value="custom">Rentang tanggal</option>
              </select>
            </label>
            {period === 'custom' && (
              <div className={styles.wsGroup}>
                <label className={styles.historyFilterLabel}><span>Mulai</span><input type="date" className={styles.input} style={{ minHeight: '28px' }} value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label>
                <label className={styles.historyFilterLabel}><span>Akhir</span><input type="date" className={styles.input} style={{ minHeight: '28px' }} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label>
              </div>
            )}
            <span className={styles.note} style={{ color: periodRes.invalid ? 'var(--danger-ink)' : undefined }} role="status">
              {periodRes.invalid
                ? 'Tanggal akhir tidak boleh sebelum tanggal mulai.'
                : `Menampilkan ${periodRes.items.length} dari ${computedTotalans.length} slip. Filter hanya untuk riwayat.`}
            </span>
          </div>
        </div>

        {composerOpen && (
          <UpahTotalanComposer
            projects={projects} items={items} kasbons={kasbons} totalans={computedTotalans}
            adjustments={adjustments} allocationMap={allocationMap} lunasSet={lunasSet}
            onCreateTotalan={onCreateTotalan}
            onDone={(createdId) => { onToggleComposer(false); if (typeof createdId === 'string') setSlipId(createdId) }}
          />
        )}

        {penyesuaianError && (
          <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', background: 'var(--danger-tint)', color: 'var(--danger-ink)', border: '1px solid var(--danger-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-2, 8px) var(--space-3, 12px)', fontSize: 'var(--text-sm)', marginBottom: 'var(--space-2)' }}>
            <span>Penyesuaian hak gagal dimuat ({penyesuaianError}). Finalisasi dinonaktifkan sementara.</span>
            {onRetryLoad && <Button variant="secondary" size="xs" onClick={onRetryLoad}>Muat Ulang</Button>}
          </div>
        )}
        <h3 style={{ margin: '0 0 var(--space-1)', fontSize: 'var(--text-base)' }}>
          {periodRes.items.length ? `Daftar Riwayat Totalan (${periodRes.items.length})` : 'Daftar Riwayat Totalan'}
        </h3>
        {periodRes.items.length === 0 ? (
          <div className={styles.empty}>{computedTotalans.length ? 'Tidak ada Totalan pada periode ini.' : 'Belum ada totalan untuk tukang ini.'}</div>
        ) : periodRes.items.map((t) => (
          <UpahHistoryCard
            key={t.id} totalan={t} workerName={workerName} projects={projects} items={items}
            loadingSlip={loadingSlipId === t.id} disableFinalize={Boolean(penyesuaianError)}
            onOpenSlip={openSlip} onOpenPay={openPay}
            onOpenFinalize={(row) => { setFinalizeTarget(row); setReason(''); setModalErr('') }}
            onDelete={setDelTarget}
          />
        ))}

        <section id="penyesuaianHak" style={{ marginTop: 'var(--space-3)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--border-soft)' }}>
          <h4 style={{ margin: '0 0 4px', fontSize: 'var(--text-sm)' }}>Penyesuaian hak</h4>
          <p className={styles.note}>Penyesuaian aktif &amp; pengalihan sisa saldo diterapkan otomatis saat finalisasi totalan. Totalan final lama tetap terkunci.</p>
          <p style={{ margin: '4px 0', fontSize: 'var(--text-sm)' }}>
            Hak berjalan dari penyesuaian: <b>{fmtRp(activeAdjs.reduce((s, a) => s + toNum(a.nominal), 0))}</b>
          </p>
          {adjustments.map((a) => {
            const src = computedTotalans.find((t) => t.id === a.source_totalan_id)?.no || 'Sumber'
            const dst = computedTotalans.find((t) => t.id === a.destination_totalan_id)?.no || 'Hak berjalan'
            return (
              <div key={a.id} className={styles.note}>
                {src} ke {dst} — <b>{fmtRp(a.nominal)}</b> ({a.status}) — {a.alasan}
              </div>
            )
          })}
        </section>
      </div>

      <UpahSlipModal slip={activeSlip} workerName={workerName} projectMap={projectMap} onClose={() => setSlipId(null)} />

      <Modal
        open={Boolean(payTarget)} onClose={() => !busy && setPayTarget(null)} size="sm"
        title={`Catat pembayaran — ${payTarget?.no || ''} / ${workerName}`}
        description="Isi total yang sudah betul-betul dibayar untuk slip ini, bukan tambahan."
        footer={<><Button variant="ghost" onClick={() => setPayTarget(null)} disabled={busy}>Batal</Button><Button type="submit" form="upah-pay-form" variant="primary" loading={busy}>Simpan pembayaran</Button></>}
      >
        <form id="upah-pay-form" onSubmit={submitPay} style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <FormField label="Pembayaran Aktual (Rp)" inputMode="numeric" required value={payInput} onChange={(e) => setPayInput(formatMoneyInput(e.target.value))} />
          {payErr && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm)' }}>{payErr}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(finalizeTarget)} onClose={() => !busy && setFinalizeTarget(null)} size="sm"
        title={`Finalisasi & Kunci ${finalizeTarget?.no || ''}`}
        description="Totalan final mengunci proyek dan kasbon terpilih serta mencatat upah borongan ke Finance."
        footer={<><Button variant="ghost" onClick={() => setFinalizeTarget(null)} disabled={busy}>Batal</Button><Button type="submit" form="upah-fin-form" variant="primary" loading={busy} disabled={Boolean(penyesuaianError)}>Finalisasi</Button></>}
      >
        <form id="upah-fin-form" onSubmit={submitFinalize} style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <div style={{ background: 'var(--sand-soft)', border: '1px solid var(--sand-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-3, 12px)', fontSize: 'var(--text-xs, 0.75rem)', display: 'grid', gap: '4px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Nama Tukang</span><strong>{workerName}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Bruto (Total Upah)</span><strong>{fmtRp(finalizeTarget?.totalUpah)}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Potongan Kasbon</span><strong>{fmtRp(finalizeTarget?.kasbonDipotong)}</strong></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', paddingTop: '4px', borderTop: '1px solid var(--sand-border)' }}>
              <span>Bersih (Hak Bersih)</span><strong>{fmtRp(finalizeTarget?.hakBersih)}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: 'var(--text-muted)' }}>
              <span>Dibayar / Sisa Draf</span>
              <span>{fmtRp(finalizeTarget?.pembayaranAktual)} / {fmtRp(finalizeMeta.hasActiveAdj ? finalizeMeta.projectedSaldo : finalizeTarget?.saldoAkhir)}</span>
            </div>
            {finalizeMeta.hasActiveAdj && <div style={{ color: 'var(--text-muted)' }}>Penyesuaian aktif: {fmtRp(finalizeMeta.priorAdj)}</div>}
            <div style={{ color: 'var(--danger-ink)', fontWeight: 500, marginTop: '2px' }}>
              Aksi ini permanen: pekerjaan &amp; kasbon terpilih dikunci dan upah dicatat ke Finance.
            </div>
          </div>
          {(finalizeMeta.projectedSaldo !== 0 || finalizeMeta.hasActiveAdj) && (
            <FormField
              label={finalizeMeta.projectedSaldo !== 0 ? 'Alasan pengalihan sisa saldo (wajib)' : 'Alasan pengalihan sisa saldo (isi bila sisa tidak nol setelah penyesuaian)'}
              required={finalizeMeta.projectedSaldo !== 0}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="cth: sisa dibulatkan ke periode berikutnya"
            />
          )}
          {modalErr && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm)' }}>{modalErr}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(delTarget)} onClose={() => !busy && setDelTarget(null)} size="sm"
        title={`Hapus Totalan ${delTarget?.no || ''}`}
        footer={<><Button variant="ghost" onClick={() => setDelTarget(null)} disabled={busy}>Batal</Button><Button variant="danger" loading={busy} onClick={async () => { setBusy(true); const ok = await onDeleteTotalan(delTarget.id); setBusy(false); if (ok) { if (slipId === delTarget.id) setSlipId(null); setDelTarget(null) } }}>Hapus</Button></>}
      >
        <div className={styles.note}>Hapus draf totalan ini? Potongan kasbon totalan lain akan dihitung ulang.</div>
      </Modal>
    </div>
  )
}
