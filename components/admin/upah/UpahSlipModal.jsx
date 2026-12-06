import React from 'react'
import { Button } from '../../ui'
import { fmtRp, fmtTgl } from './upahHelpers'
import styles from './upah.module.css'

const PRINT_CHROME_CSS = `
body[data-upah-print='slip'] #ui-app-sidebar,
body[data-upah-print='slip'] header,
body[data-upah-print='slip'] .ui-skip-link,
body[data-upah-print='slip'] #ui-main-content > div > div:first-child { display: none; }
body[data-upah-print='slip'] #ui-app-sidebar + main { grid-column: 1 / -1; padding: 0; }
`

export default function UpahSlipModal({ slip, workerName, projectMap, onClose }) {
  if (!slip) return null

  const names = Array.isArray(slip.projSnapshots) && slip.projSnapshots.length
    ? slip.projSnapshots.map((s) => s.nama_snapshot || projectMap.get(s.upah_project_id)?.name || 'Proyek').join(', ')
    : (slip.projectIds || []).map((pid) => projectMap.get(pid)?.name || 'Proyek').join(', ')
  const carried = slip.final && slip.carriedResidual !== 0
  const ending = carried ? (slip.residualBeforeCarry ?? slip.carriedResidual) : slip.saldoAkhir
  const statusLabel = carried && ending !== 0 ? 'Selesai / Ditutup' : (slip.status || 'Perlu cek')

  function handlePrint() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    document.body.setAttribute('data-upah-print', 'slip')
    const cleanup = () => document.body.removeAttribute('data-upah-print')
    window.addEventListener('afterprint', cleanup, { once: true })
    window.print()
    setTimeout(cleanup, 1200)
  }

  return (
    <div id="upah-slip-wrap" className={styles.slipWrap}>
      <style media="print">{PRINT_CHROME_CSS}</style>
      <div className={`${styles.wsToolbar} ${styles.noPrint}`}>
        <h3 style={{ margin: 0 }}>Slip Pembayaran</h3>
        <div className={styles.wsGroup}>
          <Button variant="secondary" size="xs" onClick={onClose}>Tutup</Button>
          <Button variant="primary" size="xs" leftIcon="file" onClick={handlePrint}>Cetak Slip</Button>
        </div>
      </div>

      <article id="slip" className={styles.slipDoc}>
        <h3 style={{ textAlign: 'center', margin: 0 }}>NOIR LIVING — SLIP PEMBAYARAN UPAH</h3>
        <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--text-xs)', marginBottom: 'var(--space-3)' }}>
          Interior Design &amp; Build
        </div>

        <table className={styles.table} aria-label="Slip pembayaran upah">
          <tbody>
            <tr><td className={styles.td} style={{ width: '200px' }}>No. Totalan</td><td className={styles.td}><b>{slip.no}</b></td></tr>
            <tr><td className={styles.td}>Tanggal</td><td className={styles.td}>{fmtTgl(slip.tanggal)}</td></tr>
            <tr><td className={styles.td}>Tukang / Subkon</td><td className={styles.td}>{workerName}</td></tr>
            <tr><td className={styles.td}>Proyek</td><td className={styles.td}>{names || '—'}</td></tr>
            <tr><td className={styles.td}>Total Upah</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(slip.totalUpah)}</td></tr>
            <tr><td className={styles.td}>Saldo awal (+ / -)</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(slip.openingAdjustment)}</td></tr>
            <tr><td className={styles.td}>Kasbon Dipotong</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(slip.kasbonDipotong)}</td></tr>
            {slip.potonganDetail?.length ? slip.potonganDetail.map((x) => (
              <tr key={x.kasbonId}>
                <td className={styles.td} style={{ paddingLeft: 'var(--space-6)', color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>
                  — kasbon {fmtTgl(x.tanggal)}{x.deskripsi ? ` - ${x.deskripsi}` : ''}
                </td>
                <td className={`${styles.td} ${styles.num}`} style={{ color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>
                  {fmtRp(x.nominal)}
                </td>
              </tr>
            )) : (
              <tr>
                <td className={styles.td} style={{ paddingLeft: 'var(--space-6)', color: 'var(--text-muted)', fontSize: 'var(--text-xs)' }}>
                  — tidak ada kasbon dipotong
                </td>
                <td className={styles.td} />
              </tr>
            )}
            <tr><td className={styles.td}><b>Hak Bersih</b></td><td className={`${styles.td} ${styles.num}`}><b>{fmtRp(slip.hakBersih)}</b></td></tr>
            <tr><td className={styles.td}>Pembayaran Aktual</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(slip.pembayaranAktual)}</td></tr>
            <tr><td className={styles.td}><b>Saldo akhir</b></td><td className={`${styles.td} ${styles.num}`}><b>{fmtRp(ending)}</b></td></tr>
            {carried && (
              <tr>
                <td className={styles.td}>Dibawa ke totalan berikutnya (bukan tunai)</td>
                <td className={`${styles.td} ${styles.num}`}>{fmtRp(slip.carriedResidual)}</td>
              </tr>
            )}
            <tr><td className={styles.td}>Status</td><td className={styles.td}>{statusLabel}</td></tr>
          </tbody>
        </table>

        <p className={styles.note} style={{ marginTop: 'var(--space-3)' }}>
          Pembayaran aktual di atas adalah tunai / transfer. Pengalihan saldo bukan pembayaran tunai.
        </p>

        <div className={styles.slipSign}>
          <div className={styles.slipSignBox}>
            Penerima
            <div className={styles.slipSignLine}>{workerName}</div>
          </div>
          <div className={styles.slipSignBox}>
            Disetujui
            <div className={styles.slipSignLine}>Noir Living</div>
          </div>
        </div>
      </article>
    </div>
  )
}
