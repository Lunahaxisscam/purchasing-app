import React, { useEffect, useMemo, useState } from 'react'
import { Badge, Button, Modal } from '../../ui'
import { fmtRp, fmtUkuran, formatMoneyInput, isProyekArsip, parseMoney, parseUkuran, ringkasanProyek } from './upahHelpers'
import styles from './upah.module.css'

const SATUAN_OPTS = ['', 'm', 'm2', 'unit', 'ls', 'titik', 'set']

export default function UpahItemsTab({
  workerName, projects, items, masterProjects, lunasSet, finalProjectSet, selectedProjectId, onSelectProject,
  onBackToProjects, onUpdateProject, onCreateItem, onUpdateItem, onDeleteItem, busy,
}) {
  const [formOpen, setFormOpen] = useState(false)
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState({ pekerjaan: '', ukuran: '', satuan: '', harga: '', nominal: '', catatan: '' })
  const [manualInput, setManualInput] = useState('')
  const [delTarget, setDelTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [printing, setPrinting] = useState(false)

  const project = useMemo(() => projects.find((p) => p.id === selectedProjectId) || null, [projects, selectedProjectId])
  const masterMap = useMemo(() => new Map(masterProjects.map((m) => [m.id, m])), [masterProjects])
  const locked = project ? finalProjectSet.has(project.id) : false
  const arsip = project ? isProyekArsip(project, lunasSet) : false
  const rows = useMemo(() => (project ? items.filter((it) => it.projectId === project.id) : []), [project, items])
  const summary = useMemo(() => (project ? ringkasanProyek([project], items)[0] : null), [project, items])

  useEffect(() => {
    setManualInput(project?.totalManual !== null && project?.totalManual !== undefined ? Math.round(project.totalManual).toLocaleString('id-ID') : '')
    setEditId(null)
    setForm({ pekerjaan: '', ukuran: '', satuan: '', harga: '', nominal: '', catatan: '' })
    setFormOpen(false)
  }, [project?.id, project?.totalManual])

  function recalc(nextUkuran, nextHarga) {
    const v = Math.round(parseUkuran(nextUkuran) * parseMoney(nextHarga))
    setForm((p) => ({ ...p, nominal: v ? formatMoneyInput(String(v)) : '' }))
  }

  function startEdit(it) {
    setEditId(it.id); setFormOpen(true)
    setForm({
      pekerjaan: it.pekerjaan || '',
      ukuran: it.ukuran === '' || it.ukuran === null ? '' : String(it.ukuran).replace('.', ','),
      satuan: it.satuan || '',
      harga: it.hargaSatuan ? Math.round(it.hargaSatuan).toLocaleString('id-ID') : '',
      nominal: it.nominal !== null && it.nominal !== undefined ? formatMoneyInput(String(Math.round(it.nominal))) : '',
      catatan: it.catatan || '',
    })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!project || locked || !form.pekerjaan.trim() || submitting) return
    setSubmitting(true)
    const payload = {
      upah_project_id: project.id,
      pekerjaan: form.pekerjaan.trim(),
      ukuran: form.ukuran.trim() === '' ? 0 : parseUkuran(form.ukuran),
      satuan: form.satuan || null,
      harga_satuan: parseMoney(form.harga),
      nominal: parseMoney(form.nominal),
      catatan: form.catatan.trim() || null,
    }
    const ok = editId ? await onUpdateItem(editId, payload) : await onCreateItem(payload)
    setSubmitting(false)
    if (ok) {
      setEditId(null)
      setForm({ pekerjaan: '', ukuran: '', satuan: '', harga: '', nominal: '', catatan: '' })
    }
  }

  async function saveManualOverride() {
    if (!project || locked) return
    const raw = manualInput.trim()
    const nextVal = raw === '' ? null : parseMoney(raw)
    if (nextVal === project.totalManual) return
    await onUpdateProject(project.id, { total_manual: nextVal })
  }

  async function confirmDelete() {
    if (!delTarget) return
    setSubmitting(true)
    const ok = await onDeleteItem(delTarget.id)
    setSubmitting(false)
    if (ok) setDelTarget(null)
  }

  const mp = project?.projectId ? masterMap.get(project.projectId) : null

  async function handlePrintPdf() {
    if (!project || printing) return
    setPrinting(true)
    try {
      const { downloadUpahRincianPdf } = await import('../../../lib/pdf/upahRincianPdf')
      await downloadUpahRincianPdf({ workerName, project, masterProject: mp, rows, summary, locked, arsip })
    } finally { setPrinting(false) }
  }

  return (
    <div>
      <div className={styles.wsToolbar}>
        <label className={styles.historyFilterLabel}>
          <span>Proyek:</span>
          <select aria-label="Pilih proyek rincian" className={styles.select} value={selectedProjectId || ''} onChange={(e) => onSelectProject(e.target.value || '')}>
            <option value="">— Pilih proyek untuk melihat rincian —</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}{isProyekArsip(p, lunasSet) ? ' (Arsip)' : ''}</option>
            ))}
          </select>
        </label>
        <div className={styles.wsGroup}>
          {project && <Button variant="secondary" size="xs" leftIcon="file" loading={printing} onClick={handlePrintPdf}>Cetak PDF</Button>}
          {project && !locked && (
            <Button variant="primary" size="xs" leftIcon={formOpen ? 'close' : 'plus'} onClick={() => { if (formOpen) { setEditId(null); setForm({ pekerjaan: '', ukuran: '', satuan: '', harga: '', nominal: '', catatan: '' }); setFormOpen(false) } else setFormOpen(true) }}>
              {formOpen ? 'Tutup Form' : 'Tambah Baris'}
            </Button>
          )}
          <Button variant="secondary" size="xs" leftIcon="chevronLeft" onClick={onBackToProjects}>List Proyek</Button>
        </div>
      </div>

      {!project ? (
        <div className={styles.empty}>
          <div>Rincian Upah masih kosong — pilih proyek dari dropdown di atas atau klik proyek di List Proyek.</div>
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Button variant="primary" size="sm" onClick={onBackToProjects}>Ke List Proyek</Button>
          </div>
        </div>
      ) : (
        <>
          {formOpen && !locked && (
            <form className={styles.formGrid} onSubmit={handleSubmit}>
              <div className={`${styles.note} ${styles.fullSpan}`}>
                Tambah / edit rincian untuk: <b>{project.name}</b> (Upah Rincian otomatis dari Ukuran x Harga, bisa diubah manual).
              </div>
              <label className={`${styles.field} ${styles.wide}`}>
                <span>Pekerjaan</span>
                <input className={styles.input} required placeholder="cth: Wardrobe, Instalasi LED" value={form.pekerjaan} onChange={(e) => setForm((p) => ({ ...p, pekerjaan: e.target.value }))} />
              </label>
              <label className={styles.field}>
                <span>Ukuran</span>
                <input className={styles.input} inputMode="decimal" placeholder="cth: 3,2" value={form.ukuran} onChange={(e) => { const v = e.target.value; setForm((p) => ({ ...p, ukuran: v })); recalc(v, form.harga) }} />
              </label>
              <label className={styles.field}>
                <span>Satuan Ukuran</span>
                <select className={styles.select} value={form.satuan} onChange={(e) => setForm((p) => ({ ...p, satuan: e.target.value }))}>
                  {SATUAN_OPTS.map((s) => <option key={s || 'none'} value={s}>{s || '—'}</option>)}
                </select>
              </label>
              <label className={styles.field}>
                <span>Harga Satuan (Rp)</span>
                <input className={`${styles.input} ${styles.inputNum}`} inputMode="numeric" placeholder="450.000" value={form.harga} onChange={(e) => { const v = formatMoneyInput(e.target.value); setForm((p) => ({ ...p, harga: v })); recalc(form.ukuran, v) }} />
              </label>
              <label className={styles.field}>
                <span>Upah Rincian (Rp)</span>
                <input className={`${styles.input} ${styles.inputNum}`} inputMode="numeric" required placeholder="otomatis, bisa diubah" value={form.nominal} onChange={(e) => setForm((p) => ({ ...p, nominal: formatMoneyInput(e.target.value) }))} />
              </label>
              <label className={`${styles.field} ${styles.wide}`}>
                <span>Catatan</span>
                <input className={styles.input} placeholder="opsional" value={form.catatan} onChange={(e) => setForm((p) => ({ ...p, catatan: e.target.value }))} />
              </label>
              <div className={styles.formBtns}>
                <Button type="submit" variant="primary" size="sm" loading={submitting}>{editId ? 'Simpan Perubahan' : 'Tambah Baris'}</Button>
                {editId && <Button variant="ghost" size="sm" onClick={() => { setEditId(null); setForm({ pekerjaan: '', ukuran: '', satuan: '', harga: '', nominal: '', catatan: '' }); setFormOpen(false) }}>Batal Edit</Button>}
              </div>
            </form>
          )}

          <div className={styles.detailStats}>
            <span className={styles.statPair}><span className={styles.statLbl}>Status</span><span className={styles.statVal}>{project.status === 'SELESAI' ? 'Done' : 'On Going'}</span></span>
            <span className={styles.statPair}><span className={styles.statLbl}>Master</span><span className={styles.statVal}>{mp ? `${mp.code ? `[${mp.code}] ` : ''}${mp.name}` : 'Belum terhubung'}</span></span>
            <span className={styles.statPair}><span className={styles.statLbl}>Item</span><span className={styles.statVal}>{rows.length}</span></span>
            <span className={styles.statPair}><span className={styles.statLbl}>Rincian</span><span className={styles.statVal}>{fmtRp(summary?.sumRincian || 0)}</span></span>
            <span className={styles.statPair}>
              <span className={styles.statLbl}>Manual</span>
              {locked ? <Badge status="VOID" label="Dikunci" /> : (
                <input
                  aria-label="Override manual total upah" inputMode="numeric" placeholder="Otomatis"
                  className={`${styles.input} ${styles.inputNum}`} style={{ width: '116px', minHeight: '28px' }}
                  value={manualInput} disabled={busy}
                  onChange={(e) => setManualInput(formatMoneyInput(e.target.value))}
                  onBlur={saveManualOverride}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
                />
              )}
            </span>
            <span className={styles.statPair}><span className={styles.statLbl}>Dipakai</span><span className={styles.statVal} style={{ color: 'var(--ok-ink)' }}>{fmtRp(summary?.total || 0)}</span></span>
            <div style={{ marginLeft: 'auto' }}>
              {locked ? <Badge status="VOID" label="Dikunci — totalan final" /> : (arsip
                ? <Button variant="secondary" size="xs" onClick={() => onUpdateProject(project.id, { arsip_manual: false, ...(project.status === 'SELESAI' ? { status: 'ON_GOING' } : {}) })}>Aktifkan Lagi</Button>
                : <Button variant="secondary" size="xs" onClick={() => onUpdateProject(project.id, { arsip_manual: true })}>Arsipkan</Button>)}
            </div>
          </div>

          {rows.length === 0 ? (
            <div className={styles.empty}>Proyek ini belum punya rincian upah. Klik <b>+ Tambah Baris</b> di atas.</div>
          ) : (
            <div className={styles.tableResponsive}>
              <table className={styles.table} aria-label="Tabel rincian upah">
                <thead>
                  <tr>
                    <th className={styles.th}>Pekerjaan</th>
                    <th className={`${styles.th} ${styles.num}`}>Ukuran</th>
                    <th className={`${styles.th} ${styles.num}`}>Harga Satuan</th>
                    <th className={`${styles.th} ${styles.num}`}>Upah Rincian</th>
                    <th className={styles.th}>Catatan</th>
                    <th className={`${styles.th} ${styles.num}`}>Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((it) => (
                    <tr key={it.id}>
                      <td className={styles.td}>{it.pekerjaan}</td>
                      <td className={`${styles.td} ${styles.num}`}>{fmtUkuran(it.ukuran, it.satuan)}</td>
                      <td className={`${styles.td} ${styles.num}`}>{fmtRp(it.hargaSatuan)}</td>
                      <td className={`${styles.td} ${styles.num}`}><b>{fmtRp(it.nominal)}</b></td>
                      <td className={`${styles.td} ${styles.catatanCell}`}><div className={styles.catatanClamp} title={it.catatan || undefined}>{it.catatan || '—'}</div></td>
                      <td className={`${styles.td} ${styles.num}`}>
                        {locked ? <Badge status="VOID" label="Dikunci" /> : (
                          <div className={styles.rowActions}>
                            <Button variant="secondary" size="xs" onClick={() => startEdit(it)}>Edit</Button>
                            <Button variant="danger" size="xs" onClick={() => setDelTarget(it)}>Hapus</Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <Modal
        open={Boolean(delTarget)} onClose={() => !submitting && setDelTarget(null)} size="sm"
        title="Hapus Baris Upah"
        footer={<><Button variant="ghost" onClick={() => setDelTarget(null)} disabled={submitting}>Batal</Button><Button variant="danger" loading={submitting} onClick={confirmDelete}>Hapus</Button></>}
      >
        <div className={styles.note}>Hapus pekerjaan <b>{delTarget?.pekerjaan}</b> ({fmtRp(delTarget?.nominal)})?</div>
      </Modal>
    </div>
  )
}
