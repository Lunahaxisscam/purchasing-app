import React, { useMemo, useState } from 'react'
import { Button, FormField, Modal } from '../../ui'
import { filterByPeriod, fmtRp, formatMoneyInput, parseMoney, toNum } from './upahHelpers'
import UpahTotalanComposer from './UpahTotalanComposer'
import UpahHistoryCard from './UpahHistoryCard'
import UpahSlipModal from './UpahSlipModal'
import styles from './upah.module.css'

export default function UpahTotalanTab({
  workerName, projects, items, kasbons, computedTotalans, adjustments, allocationMap, lunasSet,
  composerOpen, onToggleComposer, onCreateTotalan, onUpdatePayment, onDeleteTotalan,
  onFinalizeTotalan, onCarryResidual, onConsumeAdjustments,
}) {
  const [period, setPeriod] = useState('quarter')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [slipId, setSlipId] = useState(null)
  const [payTarget, setPayTarget] = useState(null)
  const [payInput, setPayInput] = useState('')
  const [payErr, setPayErr] = useState('')
  const [finalizeTarget, setFinalizeTarget] = useState(null)
  const [carryTarget, setCarryTarget] = useState(null)
  const [reason, setReason] = useState('')
  const [modalErr, setModalErr] = useState('')
  const [delTarget, setDelTarget] = useState(null)
  const [busy, setBusy] = useState(false)

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  const periodRes = useMemo(() => filterByPeriod(computedTotalans, period, startDate, endDate), [computedTotalans, period, startDate, endDate])
  const activeAdjs = useMemo(() => adjustments.filter((a) => a.status === 'ACTIVE'), [adjustments])
  const activeSlip = useMemo(() => computedTotalans.find((t) => t.id === slipId) || null, [computedTotalans, slipId])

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
    if (!finalizeTarget || busy) return
    const needReason = finalizeTarget.saldoAkhir !== 0
    if (needReason && reason.trim().length < 5) { setModalErr('Sisa totalan tidak nol — alasan pengalihan minimal 5 karakter.'); return }
    setBusy(true); setModalErr('')
    const err = await onFinalizeTotalan(finalizeTarget, needReason ? reason.trim() : null)
    setBusy(false)
    if (err) { setModalErr(err); return }
    setSlipId(finalizeTarget.id)
    setFinalizeTarget(null); setReason('')
  }

  async function submitCarry(e) {
    e.preventDefault()
    if (!carryTarget || busy) return
    if (reason.trim().length < 5) { setModalErr('Alasan pengalihan wajib diisi minimal 5 karakter.'); return }
    setBusy(true); setModalErr('')
    const err = await onCarryResidual(carryTarget.id, reason.trim())
    setBusy(false)
    if (err) { setModalErr(err); return }
    setCarryTarget(null); setReason('')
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

        <h3 style={{ margin: '0 0 var(--space-1)', fontSize: 'var(--text-base)' }}>
          {periodRes.items.length ? `Daftar Riwayat Totalan (${periodRes.items.length})` : 'Daftar Riwayat Totalan'}
        </h3>
        {periodRes.items.length === 0 ? (
          <div className={styles.empty}>{computedTotalans.length ? 'Tidak ada Totalan pada periode ini.' : 'Belum ada totalan untuk tukang ini.'}</div>
        ) : periodRes.items.map((t) => (
          <UpahHistoryCard
            key={t.id} totalan={t} workerName={workerName} projects={projects} items={items}
            onOpenSlip={setSlipId} onOpenPay={openPay}
            onOpenFinalize={(row) => { setFinalizeTarget(row); setReason(''); setModalErr('') }}
            onDelete={setDelTarget}
          />
        ))}

        <section id="penyesuaianHak" style={{ marginTop: 'var(--space-3)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--border-soft)' }}>
          <h4 style={{ margin: '0 0 4px', fontSize: 'var(--text-sm)' }}>Penyesuaian hak</h4>
          <p className={styles.note}>Bukan kasbon atau pembayaran baru. Nilai bertanda dipakai sekali pada totalan berikutnya. Totalan final lama tetap terkunci.</p>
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
          <div className={styles.wsGroup} style={{ marginTop: 'var(--space-2)' }}>
            {computedTotalans.filter((t) => !t.final && !t.carriedResidual).map((t) => {
              const eligible = activeAdjs.filter((a) => computedTotalans.some((s) => s.id === a.source_totalan_id && s.seq < t.seq))
              return (
                <React.Fragment key={t.id}>
                  {t.saldoAkhir !== 0 && (
                    <Button variant="secondary" size="xs" disabled={busy} onClick={() => { setCarryTarget(t); setReason(''); setModalErr('') }}>
                      Alihkan sisa {t.no} ke hak berjalan
                    </Button>
                  )}
                  {eligible.length > 0 && !t.openingAdjustment && (
                    <Button variant="secondary" size="xs" disabled={busy} onClick={() => onConsumeAdjustments(t.id, eligible.map((a) => a.id))}>
                      Pakai penyesuaian aktif pada {t.no}
                    </Button>
                  )}
                </React.Fragment>
              )
            })}
          </div>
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
        footer={<><Button variant="ghost" onClick={() => setFinalizeTarget(null)} disabled={busy}>Batal</Button><Button type="submit" form="upah-fin-form" variant="primary" loading={busy}>Finalisasi</Button></>}
      >
        <form id="upah-fin-form" onSubmit={submitFinalize} style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <div className={styles.note}>Hak bersih: <b>{fmtRp(finalizeTarget?.hakBersih)}</b> | Pembayaran aktual: <b>{fmtRp(finalizeTarget?.pembayaranAktual)}</b> | Saldo akhir: <b>{fmtRp(finalizeTarget?.saldoAkhir)}</b></div>
          {finalizeTarget?.saldoAkhir !== 0 && (
            <FormField label="Alasan pengalihan sisa saldo (wajib)" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="cth: sisa dibulatkan ke periode berikutnya" />
          )}
          {modalErr && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm)' }}>{modalErr}</div>}
        </form>
      </Modal>

      <Modal
        open={Boolean(carryTarget)} onClose={() => !busy && setCarryTarget(null)} size="sm"
        title={`Alihkan sisa ${carryTarget?.no || ''} ke hak berjalan`}
        description="Mengunci totalan sumber dan membawa sisa saldo ke periode berikutnya."
        footer={<><Button variant="ghost" onClick={() => setCarryTarget(null)} disabled={busy}>Batal</Button><Button type="submit" form="upah-carry-form" variant="primary" loading={busy}>Konfirmasi Alihkan</Button></>}
      >
        <form id="upah-carry-form" onSubmit={submitCarry} style={{ display: 'grid', gap: 'var(--space-2)' }}>
          <FormField label="Alasan pengalihan (wajib)" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="minimal 5 karakter" />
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
