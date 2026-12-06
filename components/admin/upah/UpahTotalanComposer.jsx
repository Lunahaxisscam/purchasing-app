import React, { useEffect, useMemo, useState } from 'react'
import { Button } from '../../ui'
import { todayWib } from '../../../lib/v2/clientAuth'
import { gridStyle } from '../../../lib/v2/uiHelpers'
import { fmtRp, fmtTgl, formatMoneyInput, isProyekArsip, nextTotalanNo, parseMoney, ringkasanProyek, toNum } from './upahHelpers'
import styles from './upah.module.css'

export default function UpahTotalanComposer({
  projects, items, kasbons, totalans, adjustments, allocationMap, lunasSet, onCreateTotalan, onDone,
}) {
  const [nomor, setNomor] = useState('')
  const [tanggal, setTanggal] = useState(todayWib)
  const [pickedProjects, setPickedProjects] = useState(() => new Set())
  const [pickedKasbon, setPickedKasbon] = useState(() => new Set())
  const [bayarStr, setBayarStr] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setNomor((prev) => prev || nextTotalanNo(totalans))
  }, [totalans])

  const ringMap = useMemo(() => new Map(ringkasanProyek(projects, items).map((r) => [r.projectId, r.total])), [projects, items])
  const usedProjects = useMemo(() => new Set(totalans.flatMap((t) => t.projectIds || [])), [totalans])
  const eligibleProjects = useMemo(
    () => projects.filter((p) => !isProyekArsip(p, lunasSet) && !usedProjects.has(p.id) && p.status === 'SELESAI'),
    [projects, lunasSet, usedProjects]
  )
  const hiddenCount = projects.length - eligibleProjects.length

  const eligibleKasbon = useMemo(() => (
    kasbons
      .filter((k) => {
        if (k.jenis !== 'KASBON' || toNum(k.nominal) <= 0) return false
        if (k.terpotong || (k.status && k.status !== 'pending')) return false
        if (k.remaining !== undefined && k.remaining !== null && toNum(k.remaining) <= 0) return false
        if (allocationMap.has(k.id)) return false
        if (tanggal && k.tanggal && k.tanggal > tanggal) return false
        return true
      })
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal))
  ), [kasbons, allocationMap, tanggal])

  const validProjects = useMemo(() => {
    const ids = new Set(eligibleProjects.map((p) => p.id))
    return [...pickedProjects].filter((id) => ids.has(id))
  }, [pickedProjects, eligibleProjects])

  const validKasbon = useMemo(() => {
    const ids = new Set(eligibleKasbon.map((k) => k.id))
    return [...pickedKasbon].filter((id) => ids.has(id))
  }, [pickedKasbon, eligibleKasbon])

  const preview = useMemo(() => {
    if (!tanggal || validProjects.length === 0) return null
    const totalUpah = validProjects.reduce((s, pid) => s + (ringMap.get(pid) || 0), 0)
    const kasbonDipotong = validKasbon.reduce((s, kid) => {
      const k = kasbons.find((x) => x.id === kid)
      return s + (k ? (k.remaining !== undefined ? toNum(k.remaining) : toNum(k.nominal)) : 0)
    }, 0)
    const opening = adjustments.filter((a) => a.status === 'ACTIVE').reduce((s, a) => s + toNum(a.nominal), 0)
    const hakBersih = totalUpah - kasbonDipotong + opening
    const bayar = parseMoney(bayarStr)
    const saldoAkhir = hakBersih - bayar
    return { totalUpah, kasbonDipotong, opening, hakBersih, saldoAkhir }
  }, [tanggal, validProjects, validKasbon, ringMap, kasbons, adjustments, bayarStr])

  const toggle = (setter, id) => setter((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  async function handleSubmit(e) {
    e.preventDefault()
    if (!nomor.trim() || !tanggal || validProjects.length === 0 || saving) return
    setSaving(true)
    const ok = await onCreateTotalan({
      nomor: nomor.trim(),
      tanggal,
      project_ids: validProjects,
      kasbon_ids: validKasbon,
      bayar_aktual: parseMoney(bayarStr),
    })
    setSaving(false)
    if (ok) {
      setNomor(''); setBayarStr('')
      setPickedProjects(new Set()); setPickedKasbon(new Set())
      onDone?.(ok)
    }
  }

  return (
    <form className={styles.composer} onSubmit={handleSubmit}>
      <div style={{ display: 'grid', gap: 'var(--space-2)', minWidth: 0 }}>
        <div style={gridStyle(150, 'var(--space-2)')}>
          <label className={styles.field}>
            <span>No. Totalan</span>
            <input className={styles.input} required value={nomor} onChange={(e) => setNomor(e.target.value)} />
          </label>
          <label className={styles.field}>
            <span>Tanggal Totalan</span>
            <input type="date" className={styles.input} required value={tanggal} onChange={(e) => setTanggal(e.target.value)} />
          </label>
        </div>

        <div className={styles.field}>
          <span>1. Proyek yang Ikut Totalan</span>
          <div className={styles.checks}>
            {eligibleProjects.length === 0 ? (
              <span className={styles.note}>Tidak ada proyek berstatus Selesai yang siap ditotal.</span>
            ) : eligibleProjects.map((p) => {
              const total = ringMap.get(p.id) || 0
              return (
                <label key={p.id} className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={pickedProjects.has(p.id)}
                    onChange={() => toggle(setPickedProjects, p.id)}
                  />
                  <span>{p.name}</span>
                  <span className={styles.checkAmt}>{fmtRp(total)}</span>
                </label>
              )
            })}
            {hiddenCount > 0 && (
              <div className={styles.note}>{hiddenCount} proyek (On Going, sudah masuk totalan lain, atau arsip) tidak ditawarkan.</div>
            )}
          </div>
        </div>

        <div className={styles.field}>
          <span>2. Kasbon yang Dipotong di Totalan Ini</span>
          <div className={styles.checks}>
            {eligibleKasbon.length === 0 ? (
              <span className={styles.note}>Tidak ada kasbon aktif bersisa positif pada/sebelum tanggal slip.</span>
            ) : eligibleKasbon.map((k) => {
              const eff = k.remaining !== undefined ? toNum(k.remaining) : toNum(k.nominal)
              return (
                <label key={k.id} className={styles.checkRow}>
                  <input
                    type="checkbox"
                    checked={pickedKasbon.has(k.id)}
                    onChange={() => toggle(setPickedKasbon, k.id)}
                  />
                  <span>{fmtTgl(k.tanggal)} — {k.uraian || 'kasbon'}{eff < toNum(k.nominal) ? ` (sisa dari ${fmtRp(k.nominal)})` : ''}</span>
                  <span className={styles.checkAmt}>{fmtRp(eff)}</span>
                </label>
              )
            })}
          </div>
        </div>
      </div>

      <div className={styles.previewBox}>
        <b style={{ fontSize: 'var(--text-sm)' }}>Pratinjau hitungan</b>
        <table className={styles.table} aria-label="Pratinjau hitungan totalan">
          <tbody>
            <tr><td className={styles.td}>Total Upah proyek</td><td className={`${styles.td} ${styles.num}`}>{preview ? fmtRp(preview.totalUpah) : 'Rp0'}</td></tr>
            {preview?.opening !== 0 && preview && (
              <tr><td className={styles.td}>Penyesuaian aktif (+ / -)</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(preview.opening)}</td></tr>
            )}
            <tr><td className={styles.td}>Kasbon Dipotong</td><td className={`${styles.td} ${styles.num}`}>{preview ? fmtRp(preview.kasbonDipotong) : 'Rp0'}</td></tr>
            <tr><td className={styles.td}><b>Hak Bersih</b></td><td className={`${styles.td} ${styles.num}`}><b>{preview ? fmtRp(preview.hakBersih) : 'Rp0'}</b></td></tr>
          </tbody>
        </table>
        <label className={styles.field}>
          <span>Pembayaran Aktual (Rp)</span>
          <input
            className={`${styles.input} ${styles.inputNum}`} inputMode="numeric"
            placeholder="yang benar-benar dibayar"
            value={bayarStr} onChange={(e) => setBayarStr(formatMoneyInput(e.target.value))}
          />
        </label>
        <table className={styles.table}>
          <tbody>
            <tr><td className={styles.td}><b>Saldo Akhir</b></td><td className={`${styles.td} ${styles.num}`}><b>{preview ? fmtRp(preview.saldoAkhir) : 'Rp0'}</b></td></tr>
          </tbody>
        </table>
        <Button type="submit" variant="primary" fullWidth loading={saving} disabled={!nomor.trim() || !tanggal || validProjects.length === 0}>
          Simpan Totalan
        </Button>
      </div>
    </form>
  )
}
