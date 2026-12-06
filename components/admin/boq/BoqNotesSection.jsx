import React, { useState } from 'react'
import { Button, Icon } from '../../ui'
import styles from './boq.module.css'

export default function BoqNotesSection({
  noteOptions, activeNotes, readOnly, onAddNote, onAddCustomNote, onRemoveNote,
}) {
  const [selected, setSelected] = useState('')
  const [adding, setAdding] = useState(false)
  const [custom, setCustom] = useState('')

  const available = noteOptions.filter((n) => !activeNotes.includes(n))

  function handleAdd() {
    const val = selected || available[0]
    if (!val) return
    onAddNote(val)
    setSelected('')
  }

  function handleSaveCustom() {
    const clean = custom.trim()
    if (!clean) return
    onAddCustomNote(clean)
    setCustom('')
    setAdding(false)
  }

  return (
    <section className={styles.notesSection} aria-labelledby="boq-notes-title">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h3 id="boq-notes-title" style={{ margin: 0 }}>Notes</h3>
        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>Choose the wording to include</span>
      </div>

      {!readOnly && (
        <div className={styles.notePicker}>
          <select aria-label="Choose Notes wording" className={styles.cellCtrl} value={selected} onChange={(e) => setSelected(e.target.value)}>
            <option value="">Choose wording...</option>
            {available.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <Button variant="primary" size="xs" disabled={available.length === 0} onClick={handleAdd}>Add</Button>
          <Button variant="ghost" size="xs" leftIcon="plus" onClick={() => setAdding((v) => !v)}>Custom wording</Button>
        </div>
      )}

      {!readOnly && adding && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px' }}>
          <input
            className={styles.cellCtrl} placeholder="Enter new Notes wording"
            value={custom} onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSaveCustom() } }}
          />
          <Button variant="primary" size="xs" onClick={handleSaveCustom}>Save wording</Button>
        </div>
      )}

      {activeNotes.length === 0 ? (
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>No Notes selected yet.</div>
      ) : (
        <ol style={{ display: 'grid', gap: '4px', margin: 0, padding: 0, listStyle: 'none' }}>
          {activeNotes.map((note, idx) => (
            <li key={`${note}-${idx}`} className={styles.activeNote}>
              <span style={{ fontWeight: 700, color: 'var(--sage-ink)', textAlign: 'center' }}>{idx + 1}.</span>
              <span>{note}</span>
              {!readOnly && (
                <button type="button" className={`${styles.iconBtn} ${styles.iconBtnDanger}`} aria-label="Remove note" onClick={() => onRemoveNote(idx)}>
                  <Icon name="close" size={12} />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
