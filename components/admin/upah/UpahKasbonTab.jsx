import React, { useMemo, useRef, useState } from 'react'
import { Badge, Button, Modal } from '../../ui'
import { todayWib } from '../../../lib/v2/clientAuth'
import { makeIdemKey } from '../../../lib/v2/uiHelpers'
import { filterByPeriod, fmtRp, fmtTgl, formatMoneyInput, parseMoney, rekapKasbonBulanan } from './upahHelpers'
import styles from './upah.module.css'

const EMPTY = () => ({ tanggal: todayWib(), jenis: 'KASBON', uraian: '', metode: '', nominal: '', bukti: '' })

export default function UpahKasbonTab({
  kasbons, allocationMap, finalKasbonSet, formOpen, onToggleForm,
  onCreateKasbon, onUpdateKasbon, onDeleteKasbon,
}) {
  const [statusFilter, setStatusFilter] = useState('all')
  const [period, setPeriod] = useState('quarter')
  const [sortBy, setSortBy] = useState('date')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState(EMPTY)
  const [delTarget, setDelTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const idemRef = useRef(makeIdemKey())
  const delIdemRef = useRef(makeIdemKey())

  const decorated = useMemo(() => kasbons.map((k) => {
    const alloc = allocationMap.get(k.id)
    return {
      ...k,
      terpotong: Boolean(k.terpotong || alloc || k.totalanId),
      totalanNo: alloc?.no || k.totalanNo || '',
      modeAlokasi: alloc?.mode || 'pilihan',
    }
  }), [kasbons, allocationMap])

  const { filteredItems, invalidDates } = useMemo(() => {
    const res = filterByPeriod(decorated, period, startDate, endDate)
    const sorted = [...res.items].sort((a, b) => (
      sortBy === 'deducted' ? Number(b.terpotong) - Number(a.terpotong) || a.tanggal.localeCompare(b.tanggal)
        : (sortBy === 'pending' ? Number(a.terpotong) - Number(b.terpotong) || a.tanggal.localeCompare(b.tanggal) : a.tanggal.localeCompare(b.tanggal))
    ))
    return { filteredItems: sorted, invalidDates: res.invalid }
  }, [decorated, period, startDate, endDate, sortBy])

  const rows = useMemo(() => (statusFilter === 'all' ? filteredItems : filteredItems.filter((k) => (statusFilter === 'done' ? k.terpotong : k.jenis === 'KASBON' && !k.terpotong))), [filteredItems, statusFilter])
  const rekap = useMemo(() => rekapKasbonBulanan(filteredItems), [filteredItems])

  const updateField = (k, val) => { idemRef.current = makeIdemKey(); setForm((p) => ({ ...p, [k]: val })) }

  function resetForm() { idemRef.current = makeIdemKey(); setEditId(null); setForm(EMPTY()) }

  function startEdit(k) {
    idemRef.current = makeIdemKey(); setEditId(k.id)
    setForm({ tanggal: k.tanggal || todayWib(), jenis: k.jenis || 'KASBON', uraian: k.uraian || '', metode: k.metode || '', nominal: k.nominal ? Math.round(k.nominal).toLocaleString('id-ID') : '', bukti: k.bukti || '' })
    onToggleForm(true)
  }

  async function handleSubmit(e) {
    e.preventDefault()
    const nominal = parseMoney(form.nominal)
    if (!form.tanggal || nominal <= 0 || submitting) return
    setSubmitting(true)
    const payload = { tanggal: form.tanggal, jenis: form.jenis, uraian: form.uraian.trim() || (form.jenis === 'PELUNASAN' ? 'Pelunasan' : 'Kasbon'), metode: form.metode || null, nominal, bukti: form.bukti.trim() || null }
    const ok = editId ? await onUpdateKasbon(editId, payload, idemRef.current) : await onCreateKasbon(payload, idemRef.current)
    setSubmitting(false)
    if (ok) { resetForm(); onToggleForm(false) }
  }

  async function confirmDelete() {
    if (!delTarget) return
    setSubmitting(true); const ok = await onDeleteKasbon(delTarget.id, delIdemRef.current); setSubmitting(false)
    if (ok) { delIdemRef.current = makeIdemKey(); setDelTarget(null) }
  }

  return (
    <div>
      <div className={styles.wsToolbar}>
        <div className={styles.wsGroup}>
          {[['all', 'Semua'], ['pending', 'Belum terpotong'], ['done', 'Terpotong']].map(([k, lbl]) => (
            <button key={k} type="button" className={`${styles.chip} ${statusFilter === k ? styles.chipActive : ''}`} onClick={() => setStatusFilter(k)}>{lbl}</button>
          ))}
        </div>
        <Button variant="primary" size="xs" leftIcon={formOpen ? 'close' : 'plus'} onClick={() => { if (formOpen) { resetForm(); onToggleForm(false) } else { idemRef.current = makeIdemKey(); onToggleForm(true) } }}>
          {formOpen ? 'Tutup Form' : 'Catat Kasbon'}
        </Button>
      </div>

      {formOpen && (
        <form className={styles.formGrid} onSubmit={handleSubmit}>
          <label className={styles.field}>
            <span>Tanggal</span>
            <input type="date" className={styles.input} required value={form.tanggal} onChange={(e) => updateField('tanggal', e.target.value)} />
          </label>
          <label className={styles.field}>
            <span>Jenis</span>
            <select className={styles.select} value={form.jenis} onChange={(e) => updateField('jenis', e.target.value)}>
              <option value="KASBON">Kasbon</option>
              <option value="PELUNASAN">Pelunasan</option>
            </select>
          </label>
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Deskripsi</span>
            <input className={styles.input} placeholder="cth: kasbon mingguan" value={form.uraian} onChange={(e) => updateField('uraian', e.target.value)} />
          </label>
          <label className={styles.field}>
            <span>Metode</span>
            <select className={styles.select} value={form.metode} onChange={(e) => updateField('metode', e.target.value)}>
              <option value="">—</option><option>Tunai</option><option>Transfer</option><option>Lainnya</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Nominal (Rp)</span>
            <input className={`${styles.input} ${styles.inputNum}`} inputMode="numeric" required placeholder="500.000" value={form.nominal} onChange={(e) => updateField('nominal', formatMoneyInput(e.target.value))} />
          </label>
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Bukti (link / keterangan)</span>
            <input className={styles.input} placeholder="opsional — link foto / no. referensi transfer" value={form.bukti} onChange={(e) => updateField('bukti', e.target.value)} />
          </label>
          <div className={styles.formBtns}>
            <Button type="submit" variant="primary" size="sm" loading={submitting}>{editId ? 'Simpan Perubahan' : 'Tambah Kasbon'}</Button>
            {editId && <Button variant="ghost" size="sm" onClick={() => { resetForm(); onToggleForm(false) }}>Batal Edit</Button>}
          </div>
        </form>
      )}

      <div className={styles.historyFilter} role="group" aria-label="Filter riwayat kasbon">
        <label className={styles.historyFilterLabel}>
          <span>Periode</span>
          <select className={styles.select} style={{ minHeight: '28px' }} value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="month">Bulan ini</option>
            <option value="last_month">Bulan lalu</option>
            <option value="quarter">3 bulan terakhir</option>
            <option value="year">Tahun ini</option>
            <option value="all">Semua</option>
            <option value="custom">Rentang tanggal</option>
          </select>
        </label>
        <label className={styles.historyFilterLabel}>
          <span>Urutkan</span>
          <select className={styles.select} style={{ minHeight: '28px' }} value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="date">Tanggal (terlama dulu)</option>
            <option value="deducted">Sudah terpotong dulu</option>
            <option value="pending">Belum terpotong dulu</option>
          </select>
        </label>
        {period === 'custom' && (
          <div className={styles.wsGroup}>
            <label className={styles.historyFilterLabel}><span>Mulai</span><input type="date" className={styles.input} style={{ minHeight: '28px' }} value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label>
            <label className={styles.historyFilterLabel}><span>Akhir</span><input type="date" className={styles.input} style={{ minHeight: '28px' }} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label>
          </div>
        )}
        <div className={styles.note} style={{ color: invalidDates ? 'var(--danger-ink)' : undefined }} role="status">
          {invalidDates
            ? 'Tanggal akhir tidak boleh sebelum tanggal mulai.'
            : `Menampilkan ${rows.length} dari ${kasbons.length} transaksi. Filter hanya untuk riwayat.`}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className={styles.empty}>{kasbons.length ? 'Tidak ada transaksi pada filter ini.' : 'Belum ada kasbon untuk tukang ini.'}</div>
      ) : (
        <div className={styles.tableResponsive}>
          <table className={styles.table} aria-label="Tabel riwayat kasbon">
            <thead>
              <tr>
                <th className={styles.th}>Tanggal</th>
                <th className={styles.th}>Jenis</th>
                <th className={styles.th}>Deskripsi</th>
                <th className={styles.th}>Metode</th>
                <th className={`${styles.th} ${styles.num}`}>Nominal</th>
                <th className={styles.th}>Bukti</th>
                <th className={styles.th}>Status Potongan</th>
                <th className={`${styles.th} ${styles.num}`}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((k) => {
                const isFinal = finalKasbonSet.has(k.id) || k.status === 'final'
                const isReserved = Boolean(k.totalanId || k.totalan_id || k.status === 'reserved')
                const isPosted = Boolean(k.kasbon_entry_id)
                const isUrl = /^https?:\/\//i.test(k.bukti || '')
                return (
                  <tr key={k.id}>
                    <td className={styles.td} style={{ whiteSpace: 'nowrap' }}>{fmtTgl(k.tanggal)}</td>
                    <td className={styles.td}>{k.jenis === 'PELUNASAN' ? 'Pelunasan' : 'Kasbon'}</td>
                    <td className={styles.td}>{k.uraian || '—'}</td>
                    <td className={styles.td}>{k.metode || '—'}</td>
                    <td className={`${styles.td} ${styles.num}`}><b>{fmtRp(k.nominal)}</b></td>
                    <td className={styles.td}>{isUrl ? <a href={k.bukti} target="_blank" rel="noopener noreferrer">lihat</a> : (k.bukti || '—')}</td>
                    <td className={styles.td}>
                      {k.jenis !== 'KASBON' ? '—' : k.terpotong ? (
                        <span className={styles.wsGroup}>
                          <Badge status="DONE" label={`Terpotong — ${k.totalanNo || ''}`} />
                          {k.modeAlokasi === 'otomatis' && <Badge status="VOID" label="totalan lama" />}
                        </span>
                      ) : <Badge status="DRAFT" label="Belum terpotong" />}
                    </td>
                    <td className={`${styles.td} ${styles.num}`}>
                      {isFinal ? <Badge status="VOID" label={`Dikunci — ${k.totalanNo || 'final'}`} />
                        : isReserved ? <Badge status="DRAFT" label={`Di draf — ${k.totalanNo || 'totalan'}`} />
                          : isPosted ? <Badge status="VOID" label="Tercatat di buku" /> : (
                            <div className={styles.rowActions}>
                              <Button variant="secondary" size="xs" onClick={() => startEdit(k)}>Edit</Button>
                              <Button variant="danger" size="xs" onClick={() => { delIdemRef.current = makeIdemKey(); setDelTarget(k) }}>Hapus</Button>
                            </div>
                          )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {rekap.length > 0 ? (
        <div className={styles.rekapStrip}>
          <b>Rekap Bulanan:</b>
          {rekap.map((r) => <span key={r.bulan} className={styles.rekapPill}>{r.bulan} <b>{fmtRp(r.total)}</b> ({r.jumlah})</span>)}
          <span className={styles.note} style={{ marginLeft: 'auto' }}>Potong hanya bila dicentang di Totalan</span>
        </div>
      ) : (
        <div className={styles.note} style={{ marginTop: 'var(--space-2)' }}>Belum ada rekap kasbon bulanan pada periode ini.</div>
      )}

      <Modal
        open={Boolean(delTarget)} onClose={() => !submitting && setDelTarget(null)} size="sm"
        title="Hapus Transaksi Kasbon"
        footer={<><Button variant="ghost" onClick={() => setDelTarget(null)} disabled={submitting}>Batal</Button><Button variant="danger" loading={submitting} onClick={confirmDelete}>Hapus</Button></>}
      >
        <div className={styles.note}>Hapus {delTarget?.jenis} {fmtTgl(delTarget?.tanggal)} ({fmtRp(delTarget?.nominal)})?</div>
      </Modal>
    </div>
  )
}
