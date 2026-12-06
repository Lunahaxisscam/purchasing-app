import React, { useEffect, useMemo, useState } from 'react'
import { Badge, Button } from '../../ui'
import { todayWib } from '../../../lib/v2/clientAuth'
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
  const aktifProjects = useMemo(() => projects.filter((p) => !isProyekArsip(p, lunasSet)), [projects, lunasSet])
  const hiddenCount = projects.length - aktifProjects.length

  const eligibleKasbon = useMemo(() => (
    kasbons
      .filter((k) => k.jenis === 'KASBON' && k.nominal !== 0 && !allocationMap.has(k.id))
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal))
  ), [kasbons, allocationMap])

  const preview = useMemo(() => {
    if (!tanggal || pickedProjects.size === 0) return null
    const totalUpah = [...pickedProjects].reduce((s, pid) => s + (ringMap.get(pid) || 0), 0)
    const kasbonDipotong = [...pickedKasbon].reduce((s, kid) => {
      const k = kasbons.find((x) => x.id === kid)
      return s + (k ? toNum(k.nominal) : 0)
    }, 0)
    const opening = adjustments.filter((a) => a.status === 'ACTIVE').reduce((s, a) => s + toNum(a.nominal), 0)
    const hakBersih = totalUpah - kasbonDipotong + opening
    const bayar = parseMoney(bayarStr)
    const saldoAkhir = hakBersih - bayar
    return { totalUpah, kasbonDipotong, opening, hakBersih, saldoAkhir }
  }, [tanggal, pickedProjects, pickedKasbon, ringMap, kasbons, adjustments, bayarStr])

  const toggle = (setter, id) => setter((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  async function handleSubmit(e) {
    e.preventDefault()
    if (!nomor.trim() || !tanggal || pickedProjects.size === 0 || saving) return
    setSaving(true)
    const ok = await onCreateTotalan({
      nomor: nomor.trim(),
      tanggal,
      project_ids: [...pickedProjects],
      kasbon_ids: [...pickedKasbon],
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 'var(--space-2)' }}>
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
            {aktifProjects.length === 0 ? (
              <span className={styles.note}>Tidak ada proyek aktif untuk ditotal.</span>
            ) : aktifProjects.map((p) => {
              const total = ringMap.get(p.id) || 0
              const used = usedProjects.has(p.id)
              const notDone = p.status !== 'SELESAI'
              const disabled = used || notDone
              return (
                <label key={p.id} className={styles.checkRow} style={disabled ? { opacity: 0.6 } : undefined}>
                  <input
                    type="checkbox" disabled={disabled}
                    checked={pickedProjects.has(p.id)}
                    onChange={() => toggle(setPickedProjects, p.id)}
                  />
                  <span>{p.name}</span>
                  {used && <Badge status="DRAFT" label="sudah ditotal — tidak bisa masuk totalan lagi" />}
                  {!used && notDone && <Badge status="VOID" label="On Going — belum selesai" />}
                  <span className={styles.checkAmt}>{fmtRp(total)}</span>
                </label>
              )
            })}
            {hiddenCount > 0 && (
              <div className={styles.note}>{hiddenCount} proyek sudah lunas / masuk arsip — disembunyikan dan tidak di-carry over ke totalan berikutnya.</div>
            )}
          </div>
        </div>

        <div className={styles.field}>
          <span>2. Kasbon yang Dipotong di Totalan Ini</span>
          <div className={styles.checks}>
            {eligibleKasbon.length === 0 ? (
              <span className={styles.note}>Tidak ada kasbon yang belum terpotong.</span>
            ) : eligibleKasbon.map((k) => {
              const future = k.tanggal > tanggal
              return (
                <label key={k.id} className={styles.checkRow} style={future ? { opacity: 0.6 } : undefined}>
                  <input
                    type="checkbox" disabled={future}
                    checked={pickedKasbon.has(k.id)}
                    onChange={() => toggle(setPickedKasbon, k.id)}
                  />
                  <span>{fmtTgl(k.tanggal)} — {k.uraian || 'kasbon'}{future ? ' (melewati tanggal totalan)' : ''}</span>
                  <span className={styles.checkAmt}>{fmtRp(k.nominal)}</span>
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
        <Button type="submit" variant="primary" fullWidth loading={saving} disabled={!nomor.trim() || !tanggal || pickedProjects.size === 0}>
          Simpan Totalan
        </Button>
      </div>
    </form>
  )
}
