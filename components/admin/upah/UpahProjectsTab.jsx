import React, { useCallback, useMemo, useState } from 'react'
import { Badge, Button, Icon, Modal } from '../../ui'
import { cleanProjectName, sortRows } from '../../../lib/v2/uiHelpers'
import { fmtRp, isProyekArsip, ringkasanProyek } from './upahHelpers'
import UpahProjectModal from './UpahProjectModal'
import styles from './upah.module.css'

export default function UpahProjectsTab({
  projects, items, totalans, masterProjects, lunasSet, finalProjectSet,
  onOpenDetail, onCreateProject, onUpdateProject, onDeleteProject, busy,
}) {
  const [filter, setFilter] = useState('aktif')
  const [sort, setSort] = useState({ key: null, dir: 'asc' })
  const [modalState, setModalState] = useState({ open: false, target: null })
  const [delTarget, setDelTarget] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const masterMap = useMemo(() => new Map(masterProjects.map((m) => [m.id, m])), [masterProjects])
  const ringMap = useMemo(() => new Map(ringkasanProyek(projects, items).map((r) => [r.projectId, r])), [projects, items])
  const usedInTotalan = useMemo(() => new Set(totalans.flatMap((t) => t.projectIds || [])), [totalans])

  const aktif = useMemo(() => projects.filter((p) => p.status === 'ON_GOING' && !isProyekArsip(p, lunasSet)), [projects, lunasSet])
  const arsip = useMemo(() => projects.filter((p) => p.status === 'SELESAI' || isProyekArsip(p, lunasSet)), [projects, lunasSet])

  const masterLabel = useCallback((p) => {
    if (!p.projectId) return ''
    const mp = masterMap.get(p.projectId)
    return mp ? `${mp.code ? `[${mp.code}] ` : ''}${cleanProjectName(mp.code, mp.name)}` : 'Terhubung (master tidak termuat)'
  }, [masterMap])

  const toggleSort = (key) => setSort((prev) => (prev.key !== key ? { key, dir: 'asc' } : (prev.dir === 'asc' ? { key, dir: 'desc' } : { key: null, dir: 'asc' })))

  const sortGetters = useMemo(() => ({
    name: (p) => p.name || '',
    status: (p) => p.status || 'ON_GOING',
    master: (p) => masterLabel(p) || null,
    total: (p) => ringMap.get(p.id)?.total ?? 0,
  }), [masterLabel, ringMap])

  const sortedAktif = useMemo(() => (sort.key && sortGetters[sort.key] ? sortRows(aktif, sortGetters[sort.key], sort.dir) : aktif), [aktif, sort, sortGetters])
  const sortedArsip = useMemo(() => (sort.key && sortGetters[sort.key] ? sortRows(arsip, sortGetters[sort.key], sort.dir) : arsip), [arsip, sort, sortGetters])

  function SortTh({ colKey, label, numeric = false }) {
    const active = sort.key === colKey
    return (
      <th className={`${styles.th} ${numeric ? styles.num : ''}`} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className={styles.sortBtn} onClick={() => toggleSort(colKey)}>
          <span>{label}</span>
          <Icon name={active && sort.dir === 'asc' ? 'chevronUp' : 'chevronDown'} size={12} strokeWidth={2.2} className={active ? styles.sortIconActive : styles.sortIconIdle} />
        </button>
      </th>
    )
  }

  async function confirmDelete() {
    if (!delTarget) return
    setSubmitting(true)
    const ok = await onDeleteProject(delTarget.id)
    setSubmitting(false)
    if (ok) setDelTarget(null)
  }

  const renderMasterCell = (p) => (masterLabel(p) || <Badge status="DRAFT" label="Belum terhubung" />)
  const grandAktif = aktif.reduce((s, p) => s + (ringMap.get(p.id)?.total || 0), 0)

  function renderRowActions(p, isAktif) {
    const locked = finalProjectSet.has(p.id), lunas = lunasSet.has(p.id)
    return (
      <div className={styles.rowActions}>
        <Button variant="primary" size="xs" onClick={() => onOpenDetail(p.id)}>Rincian</Button>
        {locked ? (
          !p.projectId && (
            <Button variant="secondary" size="xs" onClick={() => setModalState({ open: true, target: { ...p, locked: true, totalUpah: ringMap.get(p.id)?.total ?? 0 } })}>
              Hubungkan Master
            </Button>
          )
        ) : (
          <>
            <Button variant="secondary" size="xs" onClick={() => setModalState({ open: true, target: { ...p, locked: false, totalUpah: ringMap.get(p.id)?.total ?? 0 } })}>Edit</Button>
            {isAktif ? (
              <>
                {!lunas && <Button variant="ghost" size="xs" onClick={() => onUpdateProject(p.id, { arsip_manual: true })}>Arsipkan</Button>}
                {!lunas && <Button variant="danger" size="xs" onClick={() => setDelTarget(p)}>Hapus</Button>}
              </>
            ) : (
              <Button variant="ghost" size="xs" onClick={() => onUpdateProject(p.id, { arsip_manual: false, ...(p.status === 'SELESAI' ? { status: 'ON_GOING' } : {}) })}>Aktifkan Lagi</Button>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <div>
      <div className={styles.wsToolbar}>
        <div className={styles.wsGroup}>
          <button type="button" className={`${styles.chip} ${filter === 'aktif' ? styles.chipActive : ''}`} onClick={() => setFilter('aktif')}>Aktif ({aktif.length})</button>
          <button type="button" className={`${styles.chip} ${filter === 'arsip' ? styles.chipActive : ''}`} onClick={() => setFilter('arsip')}>Selesai / Arsip ({arsip.length})</button>
        </div>
        <Button variant="primary" size="xs" leftIcon="plus" onClick={() => setModalState({ open: true, target: null })}>Tambah Pekerjaan Upah</Button>
      </div>

      {filter === 'aktif' ? (
        <div className={styles.tableResponsive}>
          <table className={styles.table} aria-label="Tabel pekerjaan upah aktif">
            <thead>
              <tr>
                <SortTh colKey="name" label="Proyek (klik untuk rincian)" />
                <SortTh colKey="status" label="Status" />
                <SortTh colKey="master" label="Master Project" />
                <th className={`${styles.th} ${styles.num}`}>Item</th>
                <SortTh colKey="total" label="Total Upah" numeric />
                <th className={`${styles.th} ${styles.num}`}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {sortedAktif.length === 0 ? (
                <tr><td className={styles.td} colSpan={6}>Tidak ada pekerjaan berstatus On Going yang aktif.</td></tr>
              ) : sortedAktif.map((p) => {
                const r = ringMap.get(p.id) || { jumlahItem: 0, total: 0 }
                const locked = finalProjectSet.has(p.id), lunas = lunasSet.has(p.id)
                return (
                  <tr key={p.id} className={styles.clickableRow} onClick={() => onOpenDetail(p.id)}>
                    <td className={styles.td}>
                      <b>{p.name}</b>{' '}
                      {locked && <Badge status="VOID" label="totalan final — dikunci" />}
                      {!locked && usedInTotalan.has(p.id) && <Badge status="DRAFT" label="sudah ditotal — belum lunas" />}
                      {lunas && <Badge status="DONE" label="lunas — ditahan aktif" />}
                    </td>
                    <td className={styles.td} onClick={(e) => e.stopPropagation()}>
                      {locked ? <Badge status="ACTIVE" label="On Going" /> : (
                        <select aria-label={`Status ${p.name}`} className={styles.inlineSelect} value={p.status} disabled={busy} onChange={(e) => onUpdateProject(p.id, { status: e.target.value })}>
                          <option value="ON_GOING">On Going</option>
                          <option value="SELESAI">Selesai</option>
                        </select>
                      )}
                    </td>
                    <td className={styles.td}>{renderMasterCell(p)}</td>
                    <td className={`${styles.td} ${styles.num}`}>{r.jumlahItem}</td>
                    <td className={`${styles.td} ${styles.num}`}><b>{fmtRp(r.total)}</b></td>
                    <td className={`${styles.td} ${styles.num}`} onClick={(e) => e.stopPropagation()}>
                      {renderRowActions(p, true)}
                    </td>
                  </tr>
                )
              })}
              <tr className={styles.grandRow}><td className={styles.td} colSpan={4}>TOTAL PROYEK AKTIF</td><td className={`${styles.td} ${styles.num}`}>{fmtRp(grandAktif)}</td><td className={styles.td} /></tr>
            </tbody>
          </table>
        </div>
      ) : (
        sortedArsip.length === 0 ? (
          <div className={styles.empty}>Belum ada pekerjaan selesai / diarsipkan.</div>
        ) : (
          <div className={styles.tableResponsive}>
            <table className={styles.table} aria-label="Tabel pekerjaan upah selesai dan arsip">
              <thead>
                <tr>
                  <SortTh colKey="name" label="Proyek" />
                  <SortTh colKey="master" label="Master Project" />
                  <SortTh colKey="status" label="Status / Tanda" />
                  <th className={`${styles.th} ${styles.num}`}>Item</th>
                  <SortTh colKey="total" label="Total Upah" numeric />
                  <th className={`${styles.th} ${styles.num}`}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {sortedArsip.map((p) => {
                  const r = ringMap.get(p.id) || { jumlahItem: 0, total: 0 }
                  const locked = finalProjectSet.has(p.id), lunas = lunasSet.has(p.id)
                  return (
                    <tr key={p.id} className={styles.clickableRow} onClick={() => onOpenDetail(p.id)}>
                      <td className={styles.td}><b>{p.name}</b></td>
                      <td className={styles.td}>{renderMasterCell(p)}</td>
                      <td className={styles.td}>
                        {locked ? <Badge status="VOID" label="Totalan final — dikunci" /> : (lunas ? <Badge status="DONE" label="Lunas" /> : (p.status === 'SELESAI' ? <Badge status="DONE" label="Selesai" /> : <Badge status="VOID" label="Arsip manual" />))}
                      </td>
                      <td className={`${styles.td} ${styles.num}`}>{r.jumlahItem}</td>
                      <td className={`${styles.td} ${styles.num}`}>{fmtRp(r.total)}</td>
                      <td className={`${styles.td} ${styles.num}`} onClick={(e) => e.stopPropagation()}>
                        {renderRowActions(p, false)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      <UpahProjectModal
        open={modalState.open} onClose={() => setModalState({ open: false, target: null })}
        target={modalState.target} masterProjects={masterProjects} submitting={busy}
        onCreate={onCreateProject} onUpdate={onUpdateProject}
      />

      <Modal open={Boolean(delTarget)} onClose={() => !submitting && setDelTarget(null)} size="sm" title={`Hapus Pekerjaan: ${delTarget?.name || ''}`} footer={<><Button variant="ghost" onClick={() => setDelTarget(null)} disabled={submitting}>Batal</Button><Button variant="danger" loading={submitting} onClick={confirmDelete}>Hapus</Button></>}>
        <div className={styles.note}>Pastikan pekerjaan belum masuk totalan sebelum dihapus.</div>
      </Modal>
    </div>
  )
}
