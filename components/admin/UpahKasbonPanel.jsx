import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from '../ui'
import { apiFetch, fetchAllPages } from '../../lib/v2/clientAuth'
import { listFrom, makeIdemKey } from '../../lib/v2/uiHelpers'
import {
  alokasiKasbon, computeKpiSummary, fmtRp, hitungTotalans,
  normItem, normKasbon, normProject, normTotalan, toNum,
} from './upah/upahHelpers'
import UpahTukangBar from './upah/UpahTukangBar'
import UpahProjectsTab from './upah/UpahProjectsTab'
import UpahItemsTab from './upah/UpahItemsTab'
import UpahKasbonTab from './upah/UpahKasbonTab'
import UpahTotalanTab from './upah/UpahTotalanTab'
import styles from './upah/upah.module.css'

export default function UpahKasbonPanel() {
  const [tab, setTab] = useState('proyek')
  const [workers, setWorkers] = useState([])
  const [masterProjects, setMasterProjects] = useState([])
  const [activeWorkerId, setActiveWorkerId] = useState('')
  const [projects, setProjects] = useState([])
  const [items, setItems] = useState([])
  const [kasbons, setKasbons] = useState([])
  const [totalans, setTotalans] = useState([])
  const [adjustments, setAdjustments] = useState([])
  const [serverSummary, setServerSummary] = useState(null)
  const [detailProjectId, setDetailProjectId] = useState('')
  const [kasbonFormOpen, setKasbonFormOpen] = useState(false)
  const [totalanComposerOpen, setTotalanComposerOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const noticeTimer = useRef(null)
  const activeWorkerRef = useRef('')
  const workerReqRef = useRef(0)
  const workerAbortRef = useRef(null)

  activeWorkerRef.current = activeWorkerId

  const flash = useCallback((msg, err = false) => {
    setNotice({ msg, err })
    clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 4800)
  }, [])

  useEffect(() => () => {
    clearTimeout(noticeTimer.current)
    workerAbortRef.current?.abort()
  }, [])

  const loadMeta = useCallback(async (preferredId) => {
    const [wRes, mpRes] = await Promise.all([
      fetchAllPages('/api/v2/upah/workers'),
      fetchAllPages('/api/v2/projects'),
    ])
    const wList = listFrom(wRes)
    setWorkers(wList)
    setMasterProjects(listFrom(mpRes))
    if (!wRes.ok) flash(wRes.error?.message || 'Gagal memuat daftar tukang.', true)
    const keep = wList.find((w) => w.id === (preferredId || activeWorkerRef.current))
    const fallback = wList.find((w) => w.is_active !== false) || wList[0]
    const nextId = keep?.id || fallback?.id || ''
    if (!nextId) setLoading(false)
    if (nextId !== activeWorkerRef.current) setActiveWorkerId(nextId)
    return nextId
  }, [flash])

  const loadWorkerData = useCallback(async (workerId) => {
    if (!workerId) { setLoading(false); return }
    workerAbortRef.current?.abort()
    const controller = new AbortController()
    workerAbortRef.current = controller
    const reqId = ++workerReqRef.current
    setLoading(true)
    const wid = encodeURIComponent(workerId)
    const [sumRes, prRes, itRes, kbRes, totRes, adjRes] = await Promise.all([
      apiFetch(`/api/v2/upah/summary?worker_id=${wid}`, { signal: controller.signal }),
      fetchAllPages(`/api/v2/upah/projects?worker_id=${wid}`),
      fetchAllPages(`/api/v2/upah/items?worker_id=${wid}`),
      fetchAllPages(`/api/v2/kasbon/records?worker_id=${wid}`),
      fetchAllPages(`/api/v2/upah/totalan?worker_id=${wid}`),
      apiFetch(`/api/v2/upah/penyesuaian?worker_id=${wid}&limit=200`, { signal: controller.signal }),
    ])
    if (controller.signal.aborted || reqId !== workerReqRef.current) return
    setLoading(false)
    const hardErr = [prRes, itRes, kbRes, totRes].find((r) => !r.ok && r.status !== 404 && r.status !== 501)
    if (hardErr) flash(hardErr.error?.message || 'Sebagian data upah gagal dimuat.', true)
    setServerSummary(sumRes.ok ? sumRes.data : null)
    setProjects(listFrom(prRes).map(normProject))
    setItems(listFrom(itRes).map(normItem))
    setKasbons(listFrom(kbRes).map(normKasbon))
    setTotalans(listFrom(totRes).map(normTotalan))
    setAdjustments(listFrom(adjRes))
  }, [flash])

  useEffect(() => { loadMeta() }, [loadMeta])
  useEffect(() => {
    if (!activeWorkerId) return undefined
    loadWorkerData(activeWorkerId)
    return () => { workerAbortRef.current?.abort() }
  }, [activeWorkerId, loadWorkerData])

  const computedTotalans = useMemo(() => hitungTotalans({ projects, items, kasbons, totalans }), [projects, items, kasbons, totalans])
  const allocationMap = useMemo(() => alokasiKasbon(kasbons, computedTotalans).perKasbon, [kasbons, computedTotalans])
  const lunasSet = useMemo(() => new Set(computedTotalans.filter((t) => t.status === 'Lunas').flatMap((t) => t.projectIds || [])), [computedTotalans])
  const finalProjectSet = useMemo(() => new Set(computedTotalans.filter((t) => t.final).flatMap((t) => t.projectIds || [])), [computedTotalans])
  const finalKasbonSet = useMemo(() => new Set(computedTotalans.filter((t) => t.final).flatMap((t) => t.potonganDetail.map((k) => k.kasbonId))), [computedTotalans])

  const kpi = useMemo(() => {
    const local = computeKpiSummary({ projects, items, kasbons, totalans: computedTotalans, adjustments })
    if (!serverSummary) return local
    return {
      totalAktif: toNum(serverSummary.upah_berjalan),
      kasbonBelum: toNum(serverSummary.kasbon_belum_terpotong),
      sisa: toNum(serverSummary.saldo_bersih),
      jumlahAktif: serverSummary.project_count !== undefined ? toNum(serverSummary.project_count) : local.jumlahAktif,
      jumlahKasbon: serverSummary.kasbon_count !== undefined ? toNum(serverSummary.kasbon_count) : local.jumlahKasbon,
      penyesuaian: serverSummary.penyesuaian !== undefined ? toNum(serverSummary.penyesuaian) : local.penyesuaian,
    }
  }, [projects, items, kasbons, computedTotalans, adjustments, serverSummary])

  const activeWorker = workers.find((w) => w.id === activeWorkerId) || null

  async function mutate(url, method, body, okMsg, reloadWorker = true) {
    setBusy(true)
    const res = await apiFetch(url, { method, idempotencyKey: makeIdemKey(), ...(body !== undefined ? { body } : {}) })
    setBusy(false)
    if (!res.ok) { flash(res.error?.message || 'Gagal menyimpan perubahan.', true); return { ok: false, error: res.error?.message || 'Gagal menyimpan perubahan.', data: null } }
    if (okMsg) flash(okMsg)
    if (reloadWorker && activeWorkerId) await loadWorkerData(activeWorkerId)
    return { ok: true, error: null, data: res.data }
  }

  return (
    <div className={styles.root}>
      <UpahTukangBar
        workers={workers} activeWorkerId={activeWorkerId} busy={busy || loading}
        onSelectWorker={(id) => {
          if (id === activeWorkerId) return
          setActiveWorkerId(id); setDetailProjectId(''); setKasbonFormOpen(false); setTotalanComposerOpen(false)
          const nm = workers.find((w) => w.id === id)?.full_name
          if (nm) flash(`Tukang aktif: ${nm}.`)
        }}
        onCreateWorker={async (body) => {
          const r = await mutate('/api/v2/upah/workers', 'POST', body, `Tukang baru ditambah: ${body.full_name}.`, false)
          if (r.ok) await loadMeta(r.data?.id)
          return r.ok
        }}
        onUpdateWorker={async (id, body) => { const r = await mutate(`/api/v2/upah/workers/${id}`, 'PATCH', body, 'Data tukang diperbarui.', false); if (r.ok) await loadMeta(id); return r.error }}
        onDeleteWorker={async (id) => { const r = await mutate(`/api/v2/upah/workers/${id}`, 'DELETE', undefined, 'Tukang dihapus.', false); if (r.ok) await loadMeta(); return r.error }}
      />

      {notice && <div role="status" className={`${styles.notice} ${notice.err ? styles.noticeErr : ''} ${styles.noPrint}`}>{notice.msg}</div>}

      <div className={`${styles.cards} ${styles.noPrint}`}>
        <div className={`${styles.cardItem} ${styles.cardOk}`}>
          <div className={styles.cardBody}>
            <div className={styles.cardLbl}>Total Upah Berjalan</div>
            <div className={styles.cardVal}>{fmtRp(kpi.totalAktif)}</div>
            <div className={styles.cardNote}>{kpi.jumlahAktif} proyek aktif{kpi.penyesuaian ? ` — penyesuaian ${fmtRp(kpi.penyesuaian)}` : ''}</div>
          </div>
        </div>
        <div className={`${styles.cardItem} ${styles.cardDanger}`}>
          <div className={styles.cardBody}>
            <div className={styles.cardLbl}>Total Kasbon Berjalan</div>
            <div className={styles.cardVal}>{fmtRp(kpi.kasbonBelum)}</div>
            <div className={styles.cardNote}>{kpi.jumlahKasbon ? `${kpi.jumlahKasbon} belum terpotong` : 'Tidak ada kasbon berjalan'}</div>
          </div>
          <Button variant="secondary" size="xs" leftIcon="plus" onClick={() => { setTab('kasbon'); setKasbonFormOpen(true) }}>Kasbon</Button>
        </div>
        <div className={`${styles.cardItem} ${styles.cardGold}`}>
          <div className={styles.cardBody}>
            <div className={styles.cardLbl}>Sisa Saldo Berjalan</div>
            <div className={styles.cardVal}>{fmtRp(kpi.sisa)}</div>
            <div className={styles.cardNote}>Upah aktif - kasbon</div>
          </div>
          <Button variant="secondary" size="xs" leftIcon="plus" className={styles.ctaGold} onClick={() => { setTab('totalan'); setTotalanComposerOpen(true) }}>Totalan</Button>
        </div>
      </div>

      <section className={styles.wsShell}>
        <div className={`${styles.wsTabsBar} ${styles.noPrint}`}>
          <nav className={styles.tabs} role="tablist" aria-label="Menu Upah dan Kasbon">
            {[
              ['proyek', 'List Proyek', kpi.jumlahAktif],
              ['upah', 'Rincian Upah', null],
              ['kasbon', 'Kasbon', kasbons.length],
              ['totalan', 'Totalan & Slip', computedTotalans.length],
            ].map(([id, label, cnt]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={`${styles.tabBtn} ${tab === id ? styles.tabBtnActive : ''}`} onClick={() => setTab(id)}>
                <span>{label}</span>
                {cnt !== null && <span className={styles.tabCnt}>{cnt}</span>}
              </button>
            ))}
          </nav>
          {loading && <span className={styles.note} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="loader" size={14} /> Memuat...</span>}
        </div>

        {tab === 'proyek' && (
          <UpahProjectsTab
            projects={projects} items={items} totalans={computedTotalans} masterProjects={masterProjects}
            lunasSet={lunasSet} finalProjectSet={finalProjectSet} busy={busy}
            onOpenDetail={(pid) => { setDetailProjectId(pid); setTab('upah') }}
            onCreateProject={async (body) => (await mutate('/api/v2/upah/projects', 'POST', { worker_id: activeWorkerId, ...body }, `Proyek ditambah: ${body.project_name}.`)).ok}
            onUpdateProject={async (id, body) => (await mutate(`/api/v2/upah/projects/${id}`, 'PATCH', body, 'Proyek diperbarui.')).ok}
            onDeleteProject={async (id) => { const r = await mutate(`/api/v2/upah/projects/${id}`, 'DELETE', undefined, 'Proyek dihapus.'); if (r.ok && detailProjectId === id) setDetailProjectId(''); return r.ok }}
          />
        )}
        {tab === 'upah' && (
          <UpahItemsTab
            projects={projects} items={items} masterProjects={masterProjects} lunasSet={lunasSet} finalProjectSet={finalProjectSet}
            selectedProjectId={detailProjectId} onSelectProject={setDetailProjectId} onBackToProjects={() => setTab('proyek')} busy={busy}
            onUpdateProject={async (id, body) => (await mutate(`/api/v2/upah/projects/${id}`, 'PATCH', body, 'Proyek diperbarui.')).ok}
            onCreateItem={async (body) => (await mutate('/api/v2/upah/items', 'POST', { worker_id: activeWorkerId, ...body }, 'Baris upah ditambah.')).ok}
            onUpdateItem={async (id, body) => (await mutate(`/api/v2/upah/items/${id}`, 'PATCH', body, 'Baris upah diperbarui.')).ok}
            onDeleteItem={async (id) => (await mutate(`/api/v2/upah/items/${id}`, 'DELETE', undefined, 'Baris upah dihapus.')).ok}
          />
        )}
        {tab === 'kasbon' && (
          <UpahKasbonTab
            kasbons={kasbons} allocationMap={allocationMap} finalKasbonSet={finalKasbonSet}
            formOpen={kasbonFormOpen} onToggleForm={setKasbonFormOpen}
            onCreateKasbon={async (body) => (await mutate('/api/v2/kasbon/records', 'POST', { worker_id: activeWorkerId, ...body }, 'Kasbon dicatat.')).ok}
            onUpdateKasbon={async (id, body) => (await mutate(`/api/v2/kasbon/records/${id}`, 'PATCH', body, 'Kasbon diperbarui.')).ok}
            onDeleteKasbon={async (id) => (await mutate(`/api/v2/kasbon/records/${id}`, 'DELETE', undefined, 'Kasbon dihapus.')).ok}
          />
        )}
        {tab === 'totalan' && (
          <UpahTotalanTab
            workerName={activeWorker?.full_name || 'Tukang'} projects={projects} items={items} kasbons={kasbons}
            computedTotalans={computedTotalans} adjustments={adjustments} allocationMap={allocationMap} lunasSet={lunasSet}
            composerOpen={totalanComposerOpen} onToggleComposer={setTotalanComposerOpen}
            onCreateTotalan={async (body) => { const r = await mutate('/api/v2/upah/totalan', 'POST', { worker_id: activeWorkerId, ...body }, `Totalan ${body.nomor} disimpan.`); return r.ok ? (r.data?.id || true) : false }}
            onUpdatePayment={async (id, amount) => (await mutate(`/api/v2/upah/totalan/${id}`, 'PATCH', { bayar_aktual: amount }, 'Pembayaran aktual diperbarui.')).error}
            onDeleteTotalan={async (id) => (await mutate(`/api/v2/upah/totalan/${id}`, 'DELETE', undefined, 'Totalan dihapus.')).ok}
            onFinalizeTotalan={async (t, carryReason) => (await mutate(`/api/v2/upah/totalan/${t.id}/finalize`, 'POST', { project_ids: t.projectIds, kasbon_ids: t.potonganDetail.map((k) => k.kasbonId), carry_reason: carryReason }, `Totalan ${t.no} difinalisasi & dikunci.`)).error}
          />
        )}
      </section>
    </div>
  )
}
