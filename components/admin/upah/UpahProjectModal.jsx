import React, { useEffect, useMemo, useState } from 'react'
import { Button, FormField, Modal } from '../../ui'
import { cleanProjectName, codeSortValue, gridStyle, sortRows } from '../../../lib/v2/uiHelpers'
import { fmtRp } from './upahHelpers'

const isWsOpex = (m) => /^ws(-?opex)?$/i.test(String(m?.code || '').trim()) || /operasional\s*ws/i.test(String(m?.name || ''))

export default function UpahProjectModal({ open, onClose, target, masterProjects, submitting, onCreate, onUpdate }) {
  const isLocked = Boolean(target?.locked)
  const [form, setForm] = useState({ project_id: '', project_name: '', status: 'ON_GOING' })
  const [nameTouched, setNameTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const isBusy = saving || submitting

  const sortedMasters = useMemo(() => {
    const byCode = sortRows(masterProjects, (m) => codeSortValue(m.code) || m.name, 'asc')
    return [
      ...byCode.filter((m) => isWsOpex(m) && m.status !== 'DONE'),
      ...byCode.filter((m) => !isWsOpex(m) && m.status !== 'DONE'),
      ...byCode.filter((m) => isWsOpex(m) && m.status === 'DONE'),
      ...byCode.filter((m) => !isWsOpex(m) && m.status === 'DONE'),
    ]
  }, [masterProjects])

  const wsOpexProject = useMemo(
    () => sortedMasters.find((m) => isWsOpex(m) && m.status !== 'DONE') || sortedMasters.find(isWsOpex) || null,
    [sortedMasters]
  )
  const masterMap = useMemo(() => new Map(masterProjects.map((m) => [m.id, m])), [masterProjects])

  useEffect(() => {
    if (!open) return
    if (target) {
      setForm({ project_id: target.projectId || '', project_name: target.name || '', status: target.status || 'ON_GOING' })
      setNameTouched(true)
    } else {
      setForm({ project_id: '', project_name: '', status: 'ON_GOING' })
      setNameTouched(false)
    }
  }, [open, target])

  function handleMasterChange(pid) {
    const mp = masterMap.get(pid)
    setForm((prev) => ({
      ...prev,
      project_id: pid,
      project_name: (!target && !nameTouched && mp) ? cleanProjectName(mp.code, mp.name) : prev.project_name,
    }))
  }

  function handleNameChange(val) {
    setNameTouched(true)
    setForm((prev) => {
      const autoWs = !target && !prev.project_id && wsOpexProject && /workshop|service|servis/i.test(val)
      return { ...prev, project_name: val, ...(autoWs ? { project_id: wsOpexProject.id } : {}) }
    })
  }

  async function handleSubmit(e) {
    e.preventDefault()
    if (isBusy) return
    if ((!target || isLocked) && !form.project_id) return
    if (!isLocked && !form.project_name.trim()) return
    setSaving(true)
    const ok = target
      ? await onUpdate(target.id, isLocked
        ? { project_id: form.project_id || null }
        : { project_name: form.project_name.trim(), status: form.status, project_id: form.project_id || null })
      : await onCreate({ project_name: form.project_name.trim(), status: form.status, project_id: form.project_id })
    setSaving(false)
    if (ok) onClose()
  }

  const needMaster = !target || isLocked
  const masterOptions = [
    { value: '', label: needMaster ? 'Pilih Proyek Operasional (wajib)...' : 'Belum terhubung (tanpa master project)' },
    ...sortedMasters.map((m) => ({
      value: m.id,
      label: `${m.code ? `[${m.code}] ` : ''}${cleanProjectName(m.code, m.name)}${m.status === 'DONE' ? ' (Selesai)' : ''}`,
    })),
  ]

  return (
    <Modal
      open={open} onClose={() => !isBusy && onClose()} size="md"
      title={isLocked ? `Hubungkan Master Project — ${target?.name || ''}` : (target ? 'Edit Pekerjaan Upah' : 'Tambah Pekerjaan Upah')}
      description={isLocked ? 'Totalan sudah final — hubungkan satu arah ke Master Project (project_id); nama, status, dan nominal tetap terkunci.' : 'Pilih Proyek Operasional (termasuk [WS-OPEX] untuk servisan) agar biaya upah langsung terhubung ke Finance.'}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={isBusy}>Batal</Button>
          <Button type="submit" form="upah-project-form" variant="primary" loading={isBusy}>
            {isLocked ? 'Hubungkan Master' : (target ? 'Simpan Perubahan' : 'Simpan Pekerjaan Upah')}
          </Button>
        </>
      )}
    >
      <form id="upah-project-form" onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        {isLocked && (
          <div style={{ background: 'var(--warn-tint)', border: '1px solid var(--warn-border)', color: 'var(--warn-ink)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-3, 12px)', fontSize: 'var(--text-xs, 0.75rem)', display: 'grid', gap: '4px' }}>
            <div><strong>Perhatian: Tautan Permanen (Hanya 1 Kali)</strong></div>
            <div>Setelah disimpan, tautan Master Project pada baris totalan final ini tidak dapat diubah lagi.</div>
            <div style={{ color: 'var(--charcoal-ink)', marginTop: '2px' }}>
              Pekerjaan: <strong>{target?.name || '—'}</strong> | Nominal Upah: <strong>{fmtRp(target?.totalUpah ?? 0)}</strong>
              {form.project_id && masterMap.get(form.project_id) ? ` | Tujuan: [${masterMap.get(form.project_id).code || '-'}] ${cleanProjectName(masterMap.get(form.project_id).code, masterMap.get(form.project_id).name)}` : ''}
            </div>
          </div>
        )}
        <FormField
          label="Proyek Operasional (Master Project)" as="select" required={needMaster}
          value={form.project_id} onChange={(e) => handleMasterChange(e.target.value)}
          options={masterOptions}
        />
        <div style={gridStyle(180)}>
          <FormField
            label="Nama Pekerjaan Upah" required disabled={isLocked}
            placeholder="cth: Cove 2 atau Service Park Serpong"
            hint={!target ? 'Terisi otomatis saat memilih proyek; bisa diedit untuk servisan spesifik.' : undefined}
            value={form.project_name}
            onChange={(e) => handleNameChange(e.target.value)}
          />
          <FormField
            label="Status Pekerjaan" as="select" disabled={isLocked}
            value={form.status} onChange={(e) => setForm((p) => ({ ...p, status: e.target.value }))}
            options={[{ value: 'ON_GOING', label: 'On Going' }, { value: 'SELESAI', label: 'Done / Selesai' }]}
          />
        </div>
      </form>
    </Modal>
  )
}
