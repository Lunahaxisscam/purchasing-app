import React from 'react'
import { Badge, Button } from '../../ui'
import { fmtRp, fmtTgl, ringkasanProyek, toNum } from './upahHelpers'
import styles from './upah.module.css'

export default function UpahHistoryCard({
  totalan: t, workerName, projects, items, loadingSlip = false, disableFinalize = false, onOpenSlip, onOpenPay, onOpenFinalize, onDelete,
}) {
  const ringMap = new Map(ringkasanProyek(projects, items).map((r) => [r.projectId, r.total]))
  const carried = t.final && t.carriedResidual !== 0
  const ending = carried ? (t.residualBeforeCarry ?? t.carriedResidual) : t.saldoAkhir
  const statusLabel = carried && ending !== 0 ? 'Selesai / Ditutup' : (t.status || 'Perlu cek')
  const badgeStatus = carried ? 'VOID' : (statusLabel === 'Lunas' ? 'DONE' : (t.status === 'Nomor duplikat' ? 'BATAL' : 'DRAFT'))

  const projRows = Array.isArray(t.projSnapshots) && t.projSnapshots.length > 0
    ? t.projSnapshots.map((s, idx) => ({
        key: s.id || s.upah_project_id || idx,
        name: s.nama_snapshot || projects.find((p) => p.id === (s.upah_project_id ?? s.project_id))?.name || 'Proyek',
        amount: toNum(s.nominal_snapshot ?? s.total_upah),
      }))
    : (t.projectIds || []).map((pid) => ({
        key: pid,
        name: projects.find((p) => p.id === pid)?.name || 'Proyek tidak ditemukan',
        amount: ringMap.get(pid) || 0,
      }))

  const eqRows = [
    ['Upah bruto', t.totalUpah, false],
    ['Saldo awal (+ / -)', t.openingAdjustment, false],
    ['- Kasbon dipotong', t.kasbonDipotong, false],
    ['= Hak bersih', t.hakBersih, true],
    ['- Pembayaran aktual (tunai / transfer)', t.pembayaranAktual, false],
    ['= Saldo akhir', ending, true],
  ]

  return (
    <article className={styles.historyDoc}>
      <div className={styles.historyHead}>
        <div>
          <h4 style={{ margin: 0, fontSize: 'var(--text-base)' }}>
            {t.no} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>/</span> {workerName}
          </h4>
          <div className={styles.note}>Dicatat {fmtTgl(t.tanggal)}</div>
        </div>
        <div className={styles.wsGroup}>
          <Badge status={badgeStatus} label={statusLabel} />
          {t.final && <Badge status="VOID" label="Final — Dikunci" />}
          {!t.final && !t.is_legacy_history && !t.carriedResidual && t.status !== 'Nomor duplikat' && (
            <>
              <Button variant="secondary" size="xs" onClick={() => onOpenPay(t)}>
                {t.pembayaranAktual > 0 ? 'Ubah pembayaran' : 'Catat pembayaran'}
              </Button>
              <Button variant="primary" size="xs" disabled={disableFinalize} title={disableFinalize ? 'Muat ulang penyesuaian hak sebelum finalisasi' : undefined} onClick={() => onOpenFinalize(t)}>Finalisasi</Button>
              <Button variant="danger" size="xs" onClick={() => onDelete(t)}>Hapus</Button>
            </>
          )}
          <Button variant="secondary" size="xs" loading={loadingSlip} onClick={() => onOpenSlip(t)}>Lihat / cetak slip</Button>
        </div>
      </div>

      <div className={styles.historyCols}>
        <div className={styles.historyPanel}>
          <b style={{ fontSize: 'var(--text-xs)', color: 'var(--text-body)' }}>Upah / Pekerjaan</b>
          <div className={styles.note}>{projRows.length} proyek — nilai per proyek</div>
          <div className={styles.tableResponsive}>
            <table className={styles.table} aria-label="Rincian upah per proyek">
              <thead>
                <tr><th className={styles.th}>Proyek</th><th className={`${styles.th} ${styles.num}`}>Upah bruto</th></tr>
              </thead>
              <tbody>
                {projRows.length === 0 ? (
                  <tr><td className={styles.td} colSpan={2}>Tidak ada proyek.</td></tr>
                ) : projRows.map((p) => (
                  <tr key={p.key}><td className={styles.td}>{p.name}</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(p.amount)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.historyAmount} style={{ borderBottom: 0, fontWeight: 700 }}>
            <span>Total upah bruto</span><b>{fmtRp(t.totalUpah)}</b>
          </div>
        </div>

        <div className={styles.historyPanel}>
          <b style={{ fontSize: 'var(--text-xs)', color: 'var(--text-body)' }}>Kasbon dipotong</b>
          <div className={styles.note}>{t.potonganDetail.length} transaksi</div>
          <div className={styles.tableResponsive}>
            <table className={styles.table} aria-label="Rincian kasbon dipotong">
              <thead>
                <tr><th className={styles.th}>Tanggal</th><th className={styles.th}>Uraian</th><th className={`${styles.th} ${styles.num}`}>Nominal</th></tr>
              </thead>
              <tbody>
                {t.potonganDetail.length === 0 ? (
                  <tr><td className={styles.td} colSpan={3}>Tidak ada kasbon dipotong.</td></tr>
                ) : t.potonganDetail.map((k) => (
                  <tr key={k.kasbonId}><td className={styles.td}>{fmtTgl(k.tanggal)}</td><td className={styles.td}>{k.deskripsi}</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(k.nominal)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.historyAmount} style={{ borderBottom: 0, fontWeight: 700 }}>
            <span>Total kasbon</span><b>{fmtRp(t.kasbonDipotong)}</b>
          </div>
        </div>
      </div>

      <div className={styles.historySettlement}>
        <b style={{ fontSize: 'var(--text-xs)', color: 'var(--text-body)', display: 'block', marginBottom: '4px' }}>Ringkasan penyelesaian</b>
        <div className={styles.historyEq}>
          {eqRows.map(([lbl, val, strong]) => (
            <div key={lbl} className={styles.historyAmount} style={strong ? { fontWeight: 700, fontSize: 'var(--text-sm)' } : undefined}>
              <span>{lbl}</span><b>{fmtRp(val)}</b>
            </div>
          ))}
        </div>
        {carried && (
          <div className={styles.note} style={{ marginTop: 'var(--space-1)', color: 'var(--sage-ink)' }}>
            Dibawa ke totalan berikutnya: <b>{fmtRp(t.carriedResidual)}</b>
          </div>
        )}
        <div className={styles.note} style={{ marginTop: 'var(--space-1)' }}>
          Saldo awal positif menambah hak; negatif mengurangi hak. Angka mengikuti dokumen tersimpan.
        </div>
      </div>
    </article>
  )
}
