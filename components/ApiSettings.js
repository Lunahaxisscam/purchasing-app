import React, { useEffect, useRef, useState } from 'react'
import { formatDateTime } from '../lib/constants'
import styles from './api-settings.module.css'

const ACCESS_LABELS = { read: 'Read', write: 'Write', full: 'Full access' }
const OPERATION_LABELS = { list: 'Daftar', get: 'Detail', create: 'Tambah', update: 'Ubah', delete: 'Hapus / batalkan' }
const WRITE_LABELS = { app: 'Lintas modul', purchaseCreate: 'Tambah nota', purchaseEdit: 'Koreksi nota', vendorCreate: 'Tambah vendor', kasbon: 'Kasbon' }
const API_PATHS = {
  'purchasing:vendors:write': '/vendors — Tambah vendor',
  'purchasing:create': '/purchases — Tambah nota',
  'purchasing:edit': '/purchases/edit — Koreksi nota',
  'finance:warehouse-issue:read': '/warehouse-issue — Baca bukti nilai stok keluar',
  'kasbon:read': '/kasbon — Cari tukang dan baca kasbon',
  'kasbon:create': '/kasbon — Tambah kasbon',
  'kasbon:update': '/kasbon — Koreksi kasbon'
}

async function request(sessionToken, method, body, signal) {
  const response = await fetch('/api/admin/api-keys', {
    method, signal, headers: { Authorization: `Bearer ${sessionToken}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) })
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || 'Pengaturan API tidak bisa dimuat.')
  return data
}

export default function ApiSettings({ session }) {
  const sessionToken = session?.access_token
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [revision, setRevision] = useState(0)
  const [editor, setEditor] = useState(null)
  const [issued, setIssued] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const editorRef = useRef(null)
  const secretRef = useRef(null)

  useEffect(() => {
    if (!sessionToken) return
    const controller = new AbortController()
    setLoadError('')
    request(sessionToken, 'GET', undefined, controller.signal).then(setData).catch(err => {
      if (!controller.signal.aborted) setLoadError(err.message)
    })
    return () => controller.abort()
  }, [sessionToken, revision])

  const editorId = editor?.key_id
  const editing = !!editor
  useEffect(() => { if (editing) editorRef.current?.focus() }, [editing, editorId])
  useEffect(() => { if (issued) secretRef.current?.focus() }, [issued])

  function openEditor(key) {
    setError('')
    setMessage('')
    setConfirm(null)
    setEditor(key ? { ...key } : { label: '', access: {} })
  }

  function changeAccess(id, mode) {
    setEditor(current => {
      const access = { ...current.access }
      if (mode) access[id] = mode
      else delete access[id]
      return { ...current, access }
    })
  }

  async function mutate(action, body) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const out = await request(sessionToken, action === 'create' ? 'POST' : 'PATCH', body)
      setData(current => ({ ...current, keys: action === 'create' ? [out.key, ...current.keys] :
        current.keys.map(key => key.key_id === out.key.key_id ? out.key : key) }))
      setEditor(null)
      setConfirm(null)
      if (action === 'create') setIssued(out.token)
      else setMessage(action === 'revoke' ? 'Token dicabut.' : 'Izin token diperbarui.')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (!sessionToken) return <div className="panel empty">Masuk ulang untuk mengelola token API.</div>
  if (loadError) return <div className="panel"><p role="alert">{loadError}</p><button type="button" onClick={() => setRevision(n => n + 1)}>Coba lagi</button></div>
  if (!data) return <div className="panel" role="status">Memuat pengaturan API…</div>

  const { keys, catalog, writes } = data
  const modules = catalog.modules
  const off = Object.keys(WRITE_LABELS).filter(key => !writes[key]).map(key => WRITE_LABELS[key])
  return (
    <div className={styles.layout}>
      <section className="panel" aria-labelledby="api-keys-heading">
        <div className={styles.heading}>
          <div><h2 id="api-keys-heading">Token agent</h2><p>Satu token per agent atau integrasi.</p></div>
          <button type="button" onClick={() => openEditor()} disabled={busy || !!issued || editing || !!confirm}>Buat token</button>
        </div>
        {message && <p role="status" className={styles.feedback}>{message}</p>}
        {issued && <div className={styles.feedback}>
          <h3>Salin token sekarang</h3>
          <p>Token hanya ditampilkan sekali. Simpan di pengelola rahasia agent sebagai <code>BAKPAU_API_TOKEN</code>.</p>
          <p>Isi <code>BAKPAU_API_BASE_URL</code> dengan alamat halaman ini tanpa path: <code>{window.location.origin}</code>.</p>
          <input ref={secretRef} aria-label="Token baru" readOnly value={issued} spellCheck={false} autoComplete="off" />
          <div className={styles.actions}>
            <button type="button" onClick={async () => {
              try { await navigator.clipboard.writeText(issued); setMessage('Token disalin.'); setError('') }
              catch { secretRef.current?.select(); setError('Salin token yang dipilih secara manual.') }
            }}>Salin token</button>
            <button type="button" className="outline" onClick={() => { setIssued(null); setError(''); setMessage('') }}>Selesai</button>
          </div>
        </div>}
        {editor && <form className={styles.editor} onSubmit={event => {
          event.preventDefault()
          mutate(editorId ? 'permissions' : 'create', editorId ?
            { action: 'permissions', keyId: editorId, access: editor.access } : { label: editor.label, access: editor.access })
        }}>
          <h3 ref={editorRef} tabIndex={-1}>{editorId ? `Ubah izin: ${editor.label}` : 'Token baru'}</h3>
          {!editorId && <label className={styles.name}>Nama agent atau integrasi<input required maxLength={80} autoComplete="off" value={editor.label} onChange={event => setEditor({ ...editor, label: event.target.value })} disabled={busy} /></label>}
          <fieldset disabled={busy} className={styles.permissions}>
            <legend>Izin per modul</legend>
            <p>Read untuk baca. Write untuk tambah atau ubah saja. Full access mencakup keduanya, serta hapus atau batalkan jika didukung.</p>
            <div className={styles.grid}>
              {modules.map(mod => <label key={mod.id}>
                <span id={`api-permission-${mod.id}`}>{mod.label}</span>
                <select aria-labelledby={`api-permission-${mod.id}`} value={editor.access[mod.id] || ''} onChange={event => changeAccess(mod.id, event.target.value)}>
                  <option value="">Tanpa akses</option>
                  <option value="read">Read</option>
                  {mod.canWrite && <option value="write">Write</option>}
                  {mod.canWrite && <option value="full">Full access</option>}
                </select>
              </label>)}
            </div>
          </fieldset>
          <div className={styles.actions}>
            <button type="submit" disabled={busy || !Object.keys(editor.access).length || !editor.label.trim()}>{busy ? 'Menyimpan…' : editorId ? 'Simpan izin' : 'Terbitkan token'}</button>
            <button type="button" className="outline" disabled={busy} onClick={() => { setEditor(null); setError('') }}>Batal</button>
          </div>
        </form>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {!keys.length ? <p className={styles.secondary}>Belum ada token yang dibuat dari halaman ini.</p> : (
          <ul className={styles.keys}>
            {keys.map(key => <li key={key.key_id}>
              <div className={styles.heading}>
                <div><h3>{key.label}</h3><p><code>{key.key_id}</code></p></div>
                <span className={styles.state} data-active={!key.revoked_at}>{key.revoked_at ? 'Dicabut' : 'Aktif'}</span>
              </div>
              <p className={styles.secondary}>Dibuat {formatDateTime(key.created_at)}{key.revoked_at && ` — Dicabut ${formatDateTime(key.revoked_at)}`}</p>
              <ul className={styles.grants}>{modules.filter(mod => key.access[mod.id]).map(mod =>
                <li key={mod.id}>{mod.label}: {ACCESS_LABELS[key.access[mod.id]]}</li>)}</ul>
              {!key.revoked_at && (confirm === key.key_id ? <div className={styles.feedback}>
                <p>Akses <strong>{key.label}</strong> akan berhenti. Token yang sudah dicabut tidak bisa diaktifkan lagi.</p>
                <div className={styles.actions}>
                  <button type="button" disabled={busy} onClick={() => mutate('revoke', { action: 'revoke', keyId: key.key_id })}>Ya, cabut token</button>
                  <button type="button" className="outline" disabled={busy} onClick={() => { setConfirm(null); setError('') }}>Batal</button>
                </div>
              </div> : <div className={styles.actions}>
                <button type="button" className="outline" disabled={busy || editing || !!issued || !!confirm} onClick={() => openEditor(key)}>Ubah izin</button>
                <button type="button" className="outline" disabled={busy || editing || !!issued || !!confirm} onClick={() => { setConfirm(key.key_id); setError(''); setMessage('') }}>Cabut token</button>
              </div>)}
            </li>)}
          </ul>
        )}
        <p className={styles.secondary}>Token lama yang dikonfigurasi di server, termasuk Bakpau, tidak dikelola dari halaman ini.</p>
      </section>
      <section className="panel" aria-labelledby="api-catalog-heading">
        <h2 id="api-catalog-heading">Katalog API</h2>
        <p>Kirim <code>POST /api/bakpau/v1/…</code> dengan header <code>Authorization: Bearer &lt;token&gt;</code>. Buka modul untuk melihat operasi yang didukung.</p>
        {off.length > 0 && <p className={styles.feedback}>Penulisan dinonaktifkan di server: {off.join(', ')}.</p>}
        <div className={styles.catalog}>
          {modules.map(mod => <details key={mod.id}>
            <summary>{mod.label} <span>{mod.canWrite ? 'Read / Write / Full' : 'Read'}</span></summary>
            <ul>
              {mod.resources.map(resource => <li key={resource.resource}>
                <code>/app: {resource.resource}</code> — {resource.operations.map(op => OPERATION_LABELS[op]).join(', ')}
                {resource.note && <p>{resource.note}</p>}
              </li>)}
              {mod.legacyRead.length > 0 && <li><code>/read</code> — {mod.legacyRead.join(', ')}</li>}
              {mod.endpointScopes.map(scope => <li key={scope}>{API_PATHS[scope]}</li>)}
            </ul>
          </details>)}
          <details>
            <summary>Fitur tanpa akses API langsung</summary>
            <ul>{Object.entries(catalog.views).map(([name, note]) => <li key={name}><code>{name}</code> — {note}</li>)}</ul>
          </details>
        </div>
      </section>
    </div>
  )
}
