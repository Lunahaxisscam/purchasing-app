import React, { useMemo, useState } from 'react'
import { Badge, Button, Modal } from '../../ui'
import { fmtRp, isProyekArsip, ringkasanProyek } from './upahHelpers'
import styles from './upah.module.css'

export default function UpahProjectsTab({
  projects, items, totalans, masterProjects, lunasSet, finalProjectSet,
  onOpenDetail, onCreateProject, onUpdateProject, onDeleteProject, busy,
}) {
  const [filter, setFilter] = useState('aktif')
  const [formOpen, setFormOpen] = useState(false)
  const [editId, setEditId] = useState(null)
  const [form, setForm] = useState({ project_name: '', status: 'ON_GOING', project_id: '' })
  const [delTarget, setDelTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const masterMap = useMemo(() => new Map(masterProjects.map((m) => [m.id, m])), [masterProjects])
  const ringMap = useMemo(() => new Map(ringkasanProyek(projects, items).map((r) => [r.projectId, r])), [projects, items])
  const usedInTotalan = useMemo(() => new Set(totalans.flatMap((t) => t.projectIds || [])), [totalans])

  const aktif = useMemo(() => projects.filter((p) => !isProyekArsip(p, lunasSet)), [projects, lunasSet])
  const arsip = useMemo(() => projects.filter((p) => isProyekArsip(p, lunasSet)), [projects, lunasSet])
  const unlinkedCount = useMemo(() => projects.filter((p) => !p.projectId).length, [projects])

  function resetForm() { setEditId(null); setForm({ project_name: '', status: 'ON_GOING', project_id: '' }) }

  function startEdit(p, e) {
    e.stopPropagation()
    setEditId(p.id)
    setForm({ project_name: p.name, status: p.status, project_id: p.projectId || '' })
    setFormOpen(true)
  }

  function handleMasterPick(pid) {
    setForm((prev) => {
      const mp = masterMap.get(pid)
      const autoName = !editId && !prev.project_name.trim() && mp ? (mp.name || '') : prev.project_name
      return { ...prev, project_id: pid, project_name: autoName }
    })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (!form.project_name.trim() || submitting) return
    setSubmitting(true)
    const payload = { project_name: form.project_name.trim(), status: form.status, project_id: form.project_id || null }
    const ok = editId ? await onUpdateProject(editId, payload) : await onCreateProject(payload)
    setSubmitting(false)
    if (ok) { resetForm(); setFormOpen(false) }
  }

  async function confirmDelete() {
    if (!delTarget) return
    setSubmitting(true)
    const ok = await onDeleteProject(delTarget.id)
    setSubmitting(false)
    if (ok) setDelTarget(null)
  }

  const grandAktif = aktif.reduce((s, p) => s + (ringMap.get(p.id)?.total || 0), 0)
  const renderMasterCell = (p) => {
    if (!p.projectId) return <Badge status="DRAFT" label="Belum terhubung" />
    const mp = masterMap.get(p.projectId)
    return mp ? `${mp.code ? `[${mp.code}] ` : ''}${mp.name}` : 'Terhubung (master tidak termuat)'
  }

  return (
    <div>
      <div className={styles.wsToolbar}>
        <div className={styles.wsGroup}>
          <button type="button" className={`${styles.chip} ${filter === 'aktif' ? styles.chipActive : ''}`} onClick={() => setFilter('aktif')}>
            Aktif ({aktif.length})
          </button>
          <button type="button" className={`${styles.chip} ${filter === 'arsip' ? styles.chipActive : ''}`} onClick={() => setFilter('arsip')}>
            Arsip ({arsip.length})
          </button>
        </div>
        <Button variant="primary" size="xs" leftIcon={formOpen ? 'close' : 'plus'} onClick={() => { if (formOpen) { resetForm(); setFormOpen(false) } else setFormOpen(true) }}>
          {formOpen ? 'Tutup Form' : 'Tambah Proyek'}
        </Button>
      </div>

      {unlinkedCount > 0 && (
        <div className={`${styles.note} ${styles.noteWarn}`}>
          <b>{unlinkedCount} proyek Belum terhubung</b> ke master Projects. Buka <b>Edit</b> pada baris proyek untuk memilih Project ID — tidak ada penebakan otomatis dari nama.
        </div>
      )}

      {formOpen && (
        <form className={styles.formGrid} onSubmit={handleSubmit}>
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Nama Proyek (snapshot historis)</span>
            <input className={styles.input} required placeholder="cth: Project Intercon" value={form.project_name} onChange={(e) => setForm((p) => ({ ...p, project_name: e.target.value }))} />
          </label>
          <label className={styles.field}>
            <span>Status Proyek</span>
            <select className={styles.select} value={form.status} onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}>
              <option value="ON_GOING">On Going</option>
              <option value="SELESAI">Done / Selesai</option>
            </select>
          </label>
          <label className={`${styles.field} ${styles.wide}`}>
            <span>Project ID — master Projects</span>
            <select className={styles.select} value={form.project_id} onChange={(e) => handleMasterPick(e.target.value)}>
              <option value="">Belum terhubung (tanpa master project)</option>
              {masterProjects.map((m) => (
                <option key={m.id} value={m.id}>{m.code ? `[${m.code}] ` : ''}{m.name} ({m.status})</option>
              ))}
            </select>
          </label>
          <div className={styles.formBtns}>
            <Button type="submit" variant="primary" size="sm" loading={submitting}>{editId ? 'Simpan Perubahan' : 'Tambah Proyek'}</Button>
            {editId && <Button variant="ghost" size="sm" onClick={() => { resetForm(); setFormOpen(false) }}>Batal Edit</Button>}
          </div>
        </form>
      )}

      {filter === 'aktif' ? (
        <div className={styles.tableResponsive}>
          <table className={styles.table} aria-label="Tabel proyek upah aktif">
            <thead>
              <tr>
                <th className={styles.th}>Proyek Aktif (klik untuk rincian)</th>
                <th className={styles.th}>Status</th>
                <th className={styles.th}>Project ID (master)</th>
                <th className={`${styles.th} ${styles.num}`}>Item</th>
                <th className={`${styles.th} ${styles.num}`}>Total Upah</th>
                <th className={`${styles.th} ${styles.num}`}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {aktif.length === 0 ? (
                <tr><td className={styles.td} colSpan={6}>Tidak ada proyek aktif — semua sudah lunas / diarsipkan.</td></tr>
              ) : aktif.map((p) => {
                const r = ringMap.get(p.id) || { jumlahItem: 0, total: 0 }
                const locked = finalProjectSet.has(p.id)
                const lunas = lunasSet.has(p.id)
                return (
                  <tr key={p.id} className={styles.clickableRow} onClick={() => onOpenDetail(p.id)}>
                    <td className={styles.td}>
                      <b>{p.name}</b>{' '}
                      {locked && <Badge status="VOID" label="totalan final — dikunci" />}
                      {!locked && usedInTotalan.has(p.id) && <Badge status="DRAFT" label="sudah ditotal — belum lunas" />}
                      {lunas && <Badge status="DONE" label="lunas — ditahan aktif" />}
                    </td>
                    <td className={styles.td} onClick={(e) => e.stopPropagation()}>
                      {locked ? (
                        <Badge status={p.status === 'SELESAI' ? 'DONE' : 'ACTIVE'} label={p.status === 'SELESAI' ? 'Selesai' : 'On Going'} />
                      ) : (
                        <select
                          aria-label={`Status ${p.name}`} className={styles.inlineSelect}
                          value={p.status} disabled={busy}
                          onChange={(e) => onUpdateProject(p.id, { status: e.target.value })}
                        >
                          <option value="ON_GOING">On Going</option>
                          <option value="SELESAI">Selesai</option>
                        </select>
                      )}
                    </td>
                    <td className={styles.td}>{renderMasterCell(p)}</td>
                    <td className={`${styles.td} ${styles.num}`}>{r.jumlahItem}</td>
                    <td className={`${styles.td} ${styles.num}`}><b>{fmtRp(r.total)}</b></td>
                    <td className={`${styles.td} ${styles.num}`} onClick={(e) => e.stopPropagation()}>
                      <div className={styles.rowActions}>
                        <Button variant="primary" size="xs" onClick={() => onOpenDetail(p.id)}>Rincian</Button>
                        {!locked && <Button variant="secondary" size="xs" onClick={(e) => startEdit(p, e)}>Edit</Button>}
                        {!locked && !lunas && <Button variant="ghost" size="xs" onClick={() => onUpdateProject(p.id, { arsip_manual: true })}>Arsipkan</Button>}
                        {!locked && !lunas && <Button variant="danger" size="xs" onClick={() => setDelTarget(p)}>Hapus</Button>}
                      </div>
                    </td>
                  </tr>
                )
              })}
              <tr className={styles.grandRow}>
                <td className={styles.td} colSpan={4}>TOTAL PROYEK AKTIF</td>
                <td className={`${styles.td} ${styles.num}`}>{fmtRp(grandAktif)}</td>
                <td className={styles.td} />
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        arsip.length === 0 ? (
          <div className={styles.empty}>Belum ada proyek lunas / diarsipkan.</div>
        ) : (
          <div className={styles.tableResponsive}>
            <table className={styles.table} aria-label="Tabel proyek upah arsip">
              <thead>
                <tr>
                  <th className={styles.th}>Proyek Arsip</th>
                  <th className={styles.th}>Project ID (master)</th>
                  <th className={styles.th}>Tanda</th>
                  <th className={`${styles.th} ${styles.num}`}>Item</th>
                  <th className={`${styles.th} ${styles.num}`}>Total Upah</th>
                  <th className={`${styles.th} ${styles.num}`}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {arsip.map((p) => {
                  const r = ringMap.get(p.id) || { jumlahItem: 0, total: 0 }
                  const locked = finalProjectSet.has(p.id)
                  const lunas = lunasSet.has(p.id)
                  return (
                    <tr key={p.id} className={styles.clickableRow} onClick={() => onOpenDetail(p.id)}>
                      <td className={styles.td}><b>{p.name}</b></td>
                      <td className={styles.td}>{renderMasterCell(p)}</td>
                      <td className={styles.td}>
                        {locked ? <Badge status="VOID" label="Totalan final — dikunci" /> : (lunas ? <Badge status="DONE" label="Lunas" /> : <Badge status="VOID" label="Arsip manual" />)}
                      </td>
                      <td className={`${styles.td} ${styles.num}`}>{r.jumlahItem}</td>
                      <td className={`${styles.td} ${styles.num}`}>{fmtRp(r.total)}</td>
                      <td className={`${styles.td} ${styles.num}`} onClick={(e) => e.stopPropagation()}>
                        <div className={styles.rowActions}>
                          <Button variant="primary" size="xs" onClick={() => onOpenDetail(p.id)}>Rincian</Button>
                          {!locked && <Button variant="secondary" size="xs" onClick={(e) => startEdit(p, e)}>Edit</Button>}
                          {!locked && <Button variant="ghost" size="xs" onClick={() => onUpdateProject(p.id, { arsip_manual: false })}>Aktifkan Lagi</Button>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      <Modal
        open={Boolean(delTarget)} onClose={() => !submitting && setDelTarget(null)} size="sm"
        title={`Hapus Proyek: ${delTarget?.name || ''}`}
        footer={<><Button variant="ghost" onClick={() => setDelTarget(null)} disabled={submitting}>Batal</Button><Button variant="danger" loading={submitting} onClick={confirmDelete}>Hapus Proyek</Button></>}
      >
        <div className={styles.note}>Pastikan proyek belum masuk totalan sebelum dihapus.</div>
      </Modal>
    </div>
  )
}
