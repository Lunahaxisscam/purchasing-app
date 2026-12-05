import React, { useEffect, useState } from 'react'
import CompactRoot from '../../components/CompactRoot'
import BoqModule from './view'
import { isSentBoq, nextBoqReference, offerStatusLabels, readBoqDocuments, saveBoqDocument } from './localDocuments'
import styles from './boq-list.module.css'

const sentDate = new Intl.DateTimeFormat('id-ID', { dateStyle: 'medium', timeZone: 'Asia/Jakarta' })
const errorReading = 'List BOQ gagal dibaca dari browser.'

export default function BoqWorkspace({ accountId, page, goTo, projects, refresh }) {
  const listPage = page === 'rab_boq_list'
  const [library, setLibrary] = useState({ documents: [], loading: true })
  const [editor, setEditor] = useState({ key: 0, document: null })

  useEffect(() => {
    function readLibrary() {
      try {
        setLibrary({ documents: readBoqDocuments(window.localStorage, accountId), loading: false })
      } catch {
        setLibrary({ documents: [], loading: false, error: errorReading })
      }
    }
    readLibrary()
    if (!listPage) return
    setEditor(current => current.document ? { key: current.key + 1, document: null } : current)
    window.addEventListener('storage', readLibrary)
    return () => window.removeEventListener('storage', readLibrary)
  }, [accountId, listPage])

  function openEditor(document = null) {
    setEditor(current => ({ key: current.key + 1, document }))
    goTo('rab_boq')
  }

  function save(payload) {
    const saved = saveBoqDocument(window.localStorage, accountId, { id: editor.document?.id, payload })
    setLibrary(current => ({ documents: [saved, ...current.documents.filter(doc => doc.id !== saved.id)], loading: false }))
    if (!isSentBoq(payload)) {
      setEditor(current => ({ ...current, document: saved }))
      return
    }
    goTo('rab_boq_list')
  }

  const documents = library.documents.filter(({ payload }) => isSentBoq(payload) === listPage)

  if (listPage) {
    return (
      <CompactRoot className={styles.list}>
        <div className={styles.toolbar}>
          <p>Hanya BOQ yang sudah dicatat sebagai terkirim ke klien. Data tersimpan di browser ini.</p>
          <button type="button" onClick={() => openEditor()}>Buat BOQ Baru</button>
        </div>
        {library.loading ? <div className="panel empty" role="status">Memuat BOQ…</div> : library.error ? (
          <div className="panel empty" role="alert">{library.error}</div>
        ) : documents.length === 0 ? (
          <div className="panel empty">Belum ada BOQ terkirim. Setelah mengirim ke klien, pilih Tandai terkirim lalu Simpan BOQ.</div>
        ) : (
          <div className={`panel ${styles.tableWrap}`}>
            <table aria-label="BOQ terkirim" data-stack="1">
              <thead><tr><th scope="col">BOQ / Revisi</th><th scope="col">Proyek / Klien</th><th scope="col">Status</th><th scope="col">Total terkirim</th><th scope="col">Tanggal kirim</th><th scope="col">Aksi</th></tr></thead>
              <tbody>
                {documents.map(document => {
                  const { payload } = document
                  const { status, version, sentAt } = payload.offerStatus
                  const date = version?.sentAt || sentAt
                  const timestamp = Date.parse(date)
                  return (
                    <tr key={document.id}>
                      <td><strong>{version?.boqReff || payload.boqReff || '—'}</strong><small>{version?.revision || '—'}</small></td>
                      <td>{payload.projectName || '—'}{payload.clientName && <small>{payload.clientName}</small>}</td>
                      <td>{offerStatusLabels[status]}</td>
                      <td>{typeof version?.grand === 'string' ? version.grand : '—'}</td>
                      <td>{Number.isFinite(timestamp) ? <time dateTime={date}>{sentDate.format(timestamp)}</time> : '—'}</td>
                      <td><button type="button" className="outline" aria-label={`Buka ${payload.boqReff} ${payload.projectName}`} onClick={() => openEditor(document)}>Buka</button></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </CompactRoot>
    )
  }

  if (library.loading) return null
  function openDraft(event) {
    const draft = documents.find(doc => doc.id === event.target.value)
    if (draft && draft.id !== editor.document?.id && window.confirm('Buka draft ini? Perubahan yang belum disimpan akan hilang.')) {
      openEditor(draft)
    }
  }

  return (
    <>
      {documents.length > 0 && (
        <div className={styles.draftPicker}>
          <label htmlFor="boq-open-draft">Buka draft BOQ</label>
          <select id="boq-open-draft" value={documents.some(doc => doc.id === editor.document?.id) ? editor.document.id : ''} onChange={openDraft}>
            <option value="" disabled>Pilih draft tersimpan</option>
            {documents.map(({ id, payload }) => <option key={id} value={id}>{payload.boqReff} — {payload.projectName}</option>)}
          </select>
        </div>
      )}
      <BoqModule
        key={editor.key}
        projects={projects}
        refresh={refresh}
        initialPayload={editor.document?.payload}
        initialReference={nextBoqReference(library.documents)}
        onSave={save}
        onReset={() => openEditor()}
      />
    </>
  )
}
