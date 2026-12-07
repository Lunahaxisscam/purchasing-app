import React, { useState } from 'react'
import { Button, FormField, Modal } from '../../ui'
import { gridStyle } from '../../../lib/v2/uiHelpers'
import { fmtRp } from './upahHelpers'
import styles from './upah.module.css'

export function UpahKpiCards({ kpi, workerStale, busy, onQuickKasbon, onQuickTotalan }) {
  return (
    <div className={`${styles.cards} ${styles.noPrint}`}>
      <div className={`${styles.cardItem} ${styles.cardOk}`}>
        <div className={styles.cardBody}>
          <div className={styles.cardLbl}>Total Upah Berjalan</div>
          <div className={styles.cardVal}>{workerStale ? '—' : fmtRp(kpi.totalAktif)}</div>
          <div className={styles.cardNote}>{workerStale ? 'Memuat data tukang...' : `${kpi.jumlahAktif} proyek aktif${kpi.penyesuaian ? ` — penyesuaian ${fmtRp(kpi.penyesuaian)}` : ''}`}</div>
        </div>
      </div>
      <div className={`${styles.cardItem} ${styles.cardDanger}`}>
        <div className={styles.cardBody}>
          <div className={styles.cardLbl}>Total Kasbon Berjalan</div>
          <div className={styles.cardVal}>{workerStale ? '—' : fmtRp(kpi.kasbonBelum)}</div>
          <div className={styles.cardNote}>{workerStale ? 'Memuat kasbon...' : (kpi.jumlahKasbon ? `${kpi.jumlahKasbon} belum terpotong` : 'Tidak ada kasbon berjalan')}</div>
        </div>
        <Button variant="secondary" size="xs" leftIcon="plus" disabled={workerStale || busy} onClick={onQuickKasbon}>Kasbon</Button>
      </div>
      <div className={`${styles.cardItem} ${styles.cardGold}`}>
        <div className={styles.cardBody}>
          <div className={styles.cardLbl}>Sisa Saldo Berjalan</div>
          <div className={styles.cardVal}>{workerStale ? '—' : fmtRp(kpi.sisa)}</div>
        </div>
        <Button variant="secondary" size="xs" leftIcon="plus" disabled={workerStale || busy} className={styles.ctaGold} onClick={onQuickTotalan}>Totalan</Button>
      </div>
    </div>
  )
}

export default function UpahTukangBar({
  workers, activeWorkerId, onSelectWorker, onCreateWorker, onUpdateWorker, onDeleteWorker, busy,
}) {
  const [newName, setNewName] = useState('')
  const [editOpen, setEditOpen] = useState(false)
  const [delOpen, setDelOpen] = useState(false)
  const [form, setForm] = useState({ full_name: '', unit: '', code: '', phone: '', notes: '', is_active: true })
  const [modalErr, setModalErr] = useState('')
  const [saving, setSaving] = useState(false)

  const activeWorker = workers.find((w) => w.id === activeWorkerId) || workers[0] || null

  async function handleQuickAdd(e) {
    e.preventDefault()
    const clean = newName.trim()
    if (!clean || busy) return
    setSaving(true)
    const ok = await onCreateWorker({ full_name: clean, unit: 'Noir Living', is_active: true })
    setSaving(false)
    if (ok) setNewName('')
  }

  function openEdit() {
    if (!activeWorker) return
    setForm({
      full_name: activeWorker.full_name || '',
      unit: activeWorker.unit || '',
      code: activeWorker.code || '',
      phone: activeWorker.phone || '',
      notes: activeWorker.notes || '',
      is_active: activeWorker.is_active !== false,
    })
    setModalErr('')
    setEditOpen(true)
  }

  async function submitEdit(e) {
    e.preventDefault()
    if (!activeWorker || !form.full_name.trim()) { setModalErr('Nama tukang wajib diisi.'); return }
    setSaving(true); setModalErr('')
    const err = await onUpdateWorker(activeWorker.id, {
      full_name: form.full_name.trim(),
      unit: form.unit.trim() || null,
      code: form.code.trim() || null,
      phone: form.phone.trim() || null,
      notes: form.notes.trim() || null,
      is_active: Boolean(form.is_active),
    })
    setSaving(false)
    if (err) { setModalErr(err); return }
    setEditOpen(false)
  }

  async function confirmDelete() {
    if (!activeWorker) return
    setSaving(true); setModalErr('')
    const err = await onDeleteWorker(activeWorker.id)
    setSaving(false)
    if (err) { setModalErr(err); return }
    setDelOpen(false)
  }

  return (
    <>
      <div className={`${styles.tukangbar} ${styles.noPrint}`}>
        <label className={styles.tukangLabel}>
          <span>Tukang aktif:</span>
          <select
            aria-label="Pilih tukang aktif"
            className={`${styles.select} ${styles.tukangSwitch}`}
            value={activeWorker?.id || ''}
            disabled={!workers.length || busy}
            onChange={(e) => onSelectWorker(e.target.value)}
          >
            {workers.length === 0 && <option value="">Belum ada tukang</option>}
            {workers.map((w) => (
              <option key={w.id} value={w.id}>
                {w.full_name}{w.unit ? ` - ${w.unit}` : ''}{w.is_active === false ? ' (Nonaktif)' : ''}
              </option>
            ))}
          </select>
        </label>

        <form className={styles.tukangSep} onSubmit={handleQuickAdd}>
          <input
            aria-label="Nama tukang baru"
            placeholder="Nama tukang baru"
            className={`${styles.input} ${styles.newTukangInput}`}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            disabled={busy || saving}
          />
          <Button type="submit" variant="primary" size="xs" leftIcon="plus" loading={saving}>Tambah Tukang</Button>
          {activeWorker && (
            <>
              <Button variant="secondary" size="xs" onClick={openEdit} disabled={busy || saving}>Edit</Button>
              <Button
                variant="danger" size="xs" disabled={workers.length <= 1 || busy || saving}
                onClick={() => { setModalErr(''); setDelOpen(true) }}
              >
                Hapus
              </Button>
            </>
          )}
        </form>
      </div>

      <Modal
        open={editOpen} onClose={() => !saving && setEditOpen(false)} size="md"
        title={`Edit Tukang: ${activeWorker?.full_name || ''}`}
        footer={<><Button variant="ghost" onClick={() => setEditOpen(false)} disabled={saving}>Batal</Button><Button type="submit" form="edit-worker-form" variant="primary" loading={saving}>Simpan</Button></>}
      >
        <form id="edit-worker-form" onSubmit={submitEdit} style={{ display: 'grid', gap: 'var(--space-3)' }}>
          <FormField label="Nama Tukang" required value={form.full_name} onChange={(e) => setForm((p) => ({ ...p, full_name: e.target.value }))} />
          <div style={gridStyle(160, 'var(--space-3)')}>
            <FormField label="Unit Bisnis" value={form.unit} onChange={(e) => setForm((p) => ({ ...p, unit: e.target.value }))} />
            <FormField label="Kode" value={form.code} onChange={(e) => setForm((p) => ({ ...p, code: e.target.value }))} />
          </div>
          <FormField label="Telepon / WA" value={form.phone} onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))} />
          <FormField label="Catatan" as="textarea" rows={2} value={form.notes} onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))} />
          <FormField
            label="Status" as="select" value={form.is_active ? 'true' : 'false'}
            onChange={(e) => setForm((p) => ({ ...p, is_active: e.target.value === 'true' }))}
            options={[{ value: 'true', label: 'Aktif' }, { value: 'false', label: 'Nonaktif' }]}
          />
          {modalErr && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-sm)', fontWeight: 500 }}>{modalErr}</div>}
        </form>
      </Modal>

      <Modal
        open={delOpen} onClose={() => !saving && setDelOpen(false)} size="sm"
        title={`Hapus Tukang: ${activeWorker?.full_name || ''}`}
        description="Penghapusan permanen hanya berhasil bila tukang belum memiliki transaksi historis."
        footer={<><Button variant="ghost" onClick={() => setDelOpen(false)} disabled={saving}>Batal</Button><Button variant="danger" loading={saving} onClick={confirmDelete}>Konfirmasi Hapus</Button></>}
      >
        <div style={{ display: 'grid', gap: 'var(--space-2)', fontSize: 'var(--text-sm)' }}>
          <div>Hapus tukang <b>{activeWorker?.full_name}</b> dari daftar?</div>
          {modalErr && <div role="alert" style={{ color: 'var(--danger-ink)', fontWeight: 500 }}>{modalErr}</div>}
        </div>
      </Modal>
    </>
  )
}
