import React, { useMemo, useState } from 'react'
import { masterProjectReff } from './boqSeeds'
import styles from './boq.module.css'

export default function BoqProjectHeader({
  meta, setMetaField, projectId, projects, isEdit, readOnly, onPickProject, onClearProject,
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [query, setQuery] = useState('')

  const selectedProject = useMemo(() => projects.find((p) => p.id === projectId) || null, [projects, projectId])

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase()
    return projects.filter((p) => {
      if (!q) return p.status !== 'DONE'
      const label = `${p.code || ''} ${p.name || ''} ${masterProjectReff(p)}`.toLowerCase()
      return label.includes(q)
    })
  }, [projects, query])

  function handleSelect(p) {
    if (p.status === 'DONE') return
    onPickProject(p)
    setPickerOpen(false)
  }

  return (
    <>
      <header className={styles.docHead}>
        <div className={styles.brandMark} aria-label="Noir Living">
          <div className={styles.mark}>
            n<span className={styles.logoDot}>.</span>
            <small className={styles.markSub}>IR</small>
          </div>
          <div className={styles.brandLabel}>Interior Design<br />&amp; Build</div>
        </div>
        <div className={styles.docTitle}>
          <div className={styles.company}>Noir Living</div>
          <div className={styles.discipline}>Interior Design &amp; Build</div>
          <h1>Build On Quantity</h1>
          <input
            aria-label="Revision number"
            className={styles.revInput}
            disabled={readOnly}
            value={meta.revisionNumber}
            onChange={(e) => setMetaField('revisionNumber', e.target.value)}
          />
        </div>
      </header>

      <div className={styles.projectFields}>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-clientName" className={styles.fieldLbl}>Customer</label>
          <input id="boq-clientName" className={styles.fieldInput} placeholder="Customer name" disabled={readOnly} value={meta.clientName} onChange={(e) => setMetaField('clientName', e.target.value)} />
        </div>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-location" className={styles.fieldLbl}>Location</label>
          <input id="boq-location" className={styles.fieldInput} placeholder="Project location" disabled={readOnly} value={meta.projectLocation} onChange={(e) => setMetaField('projectLocation', e.target.value)} />
        </div>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-pname" className={styles.fieldLbl}>Project Name</label>
          <input id="boq-pname" className={styles.fieldInput} placeholder="Project name" disabled={readOnly} value={meta.projectName} onChange={(e) => setMetaField('projectName', e.target.value)} />
        </div>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-prjreff" className={styles.fieldLbl}>Project Ref.</label>
          <input
            id="boq-prjreff" readOnly
            placeholder="Pilih proyek aktif"
            className={`${styles.fieldInput} ${!isEdit && !readOnly ? styles.reffTrigger : ''}`}
            value={meta.projectReffNo || (selectedProject ? masterProjectReff(selectedProject) : '')}
            onClick={() => { if (!isEdit && !readOnly) setPickerOpen((v) => !v) }}
            onKeyDown={(e) => { if (!isEdit && !readOnly && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setPickerOpen((v) => !v) } }}
          />
          {selectedProject && (
            <div className={styles.reffLinkRow}>
              <span>Master {selectedProject.code} - {selectedProject.name}</span>
              {!isEdit && !readOnly && (
                <>
                  <button type="button" className={styles.linkBtn} onClick={() => setPickerOpen((v) => !v)}>Ganti</button>
                  <button type="button" className={styles.linkBtn} onClick={onClearProject}>Lepas</button>
                </>
              )}
            </div>
          )}
        </div>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-reff" className={styles.fieldLbl}>BOQ Ref.</label>
          <input id="boq-reff" className={styles.fieldInput} readOnly={isEdit || readOnly} value={meta.boqReff} onChange={(e) => setMetaField('boqReff', e.target.value)} />
        </div>
        <div className={styles.fieldCell}>
          <label htmlFor="boq-date" className={styles.fieldLbl}>Quotation Date</label>
          <input id="boq-date" type="date" className={styles.fieldInput} disabled={readOnly} value={meta.estimateDate} onChange={(e) => setMetaField('estimateDate', e.target.value)} />
        </div>
      </div>

      {pickerOpen && !isEdit && !readOnly && (
        <div className={styles.pickerPanel}>
          <div className={styles.pickerHead}>
            <input
              aria-label="Cari Master Project"
              className={styles.pickerSearch}
              placeholder="Cari Master Project (nama atau kode)..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <span className={styles.fieldLbl}>{filteredProjects.length} proyek</span>
          </div>
          <div className={styles.pickerList} role="listbox" aria-label="Daftar Master Project">
            {filteredProjects.length === 0 ? (
              <div style={{ padding: 'var(--space-3)', fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                Tidak ada proyek yang cocok.
              </div>
            ) : filteredProjects.map((p) => {
              const isDone = p.status === 'DONE'
              const isSel = selectedProject?.id === p.id
              return (
                <button
                  key={p.id} type="button" role="option" aria-selected={isSel} disabled={isDone}
                  className={`${styles.pickerRow} ${isSel ? styles.pickerRowSelected : ''} ${isDone ? styles.pickerRowDisabled : ''}`}
                  onClick={() => handleSelect(p)}
                >
                  <span>{p.code || '—'}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                  <span>{isDone ? 'Selesai' : 'On Going'}</span>
                  <span>{masterProjectReff(p)}</span>
                </button>
              )
            })}
          </div>
          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
            {query.trim()
              ? 'Proyek berstatus Selesai nonaktif. Buka kembali di Master Project untuk membuat BOQ baru.'
              : 'Proyek selesai disembunyikan secara default; ketik pencarian untuk memeriksa.'}
          </div>
        </div>
      )}
    </>
  )
}
