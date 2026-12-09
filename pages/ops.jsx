import React, { useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { AppShell, Button, Card, Icon } from '../components/ui'
import { getSessionContext, signOut, subscribeAuthChange } from '../lib/v2/clientAuth'
import DashboardPanel from '../components/ops/DashboardPanel'

const PanelLoading = () => (
  <Card padding="lg">
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', color: 'var(--text-muted)' }}>
      <Icon name="loader" size={16} /><span>Memuat modul...</span>
    </div>
  </Card>
)

const ProjectsPanel = dynamic(() => import('../components/ops/ProjectsPanel'), { loading: PanelLoading, ssr: false })
const VendorsPanel = dynamic(() => import('../components/ops/VendorsPanel'), { loading: PanelLoading, ssr: false })
const MaterialsPanel = dynamic(() => import('../components/ops/MaterialsPanel'), { loading: PanelLoading, ssr: false })
const RequestsPanel = dynamic(() => import('../components/ops/RequestsPanel'), { loading: PanelLoading, ssr: false })
const PurchasesPanel = dynamic(() => import('../components/ops/PurchasesPanel'), { loading: PanelLoading, ssr: false })
const HandoversPanel = dynamic(() => import('../components/ops/HandoversPanel'), { loading: PanelLoading, ssr: false })
const MaterialRecapPanel = dynamic(() => import('../components/ops/MaterialRecapPanel'), { loading: PanelLoading, ssr: false })

const OPS_TOP_MODULES = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', summary: 'Ringkasan pengadaan, PR terbuka, pembelian terbaru, dan antrean serah terima.' },
  { id: 'projects', label: 'Project', icon: 'projects', summary: 'Daftar proyek operasional dengan pemisahan tab Aktif dan Past Project (DONE).' },
  { id: 'vendors', label: 'Vendor', icon: 'vendors', summary: 'Direktori pemasok material, kontak PIC, dan detail rekening.' },
  { id: 'materials', label: 'Material & Stok', icon: 'materials', summary: 'Katalog material, stok berjalan, harga acuan, dan kartu stok.' },
]

const PURCHASING_SUBMODULES = [
  { id: 'requests', label: 'Purchase Request', icon: 'requests' },
  { id: 'receivings', label: 'Pembelian', icon: 'receivings', summary: 'Pencatatan pembelian langsung maupun terkait PR serta void transaksi.' },
  { id: 'handovers', label: 'Serah Terima', icon: 'handovers', summary: 'Pembuatan draf serah terima dan konfirmasi fisik penerimaan barang.' },
]

const PURCHASING_MAIN = {
  id: 'material-recap', label: 'Purchasing — Rekap Material Proyek', icon: 'receivings',
  summary: 'Riwayat permintaan, pembelian, dan serah terima per proyek.',
}

const OPS_MODULES = [...OPS_TOP_MODULES, PURCHASING_MAIN, ...PURCHASING_SUBMODULES]

const LogPanel = dynamic(() => import('../components/ops/LogPanel'), { loading: PanelLoading, ssr: false })
const CHANGE_LOG = { id: 'change-log', label: 'Log Perubahan', icon: 'clock', summary: 'Riwayat perubahan dokumen di modul Operasional yang dapat Anda akses.' }
const OPS_FOOTER_ITEMS = [CHANGE_LOG]
const OPS_MODULE_IDS = new Set([...OPS_MODULES, ...OPS_FOOTER_ITEMS].map((m) => m.id))

const OPS_VIEW_SLOTS = {
  dashboard: DashboardPanel,
  projects: ProjectsPanel,
  vendors: VendorsPanel,
  materials: MaterialsPanel,
  requests: RequestsPanel,
  receivings: PurchasesPanel,
  handovers: HandoversPanel,
  'material-recap': MaterialRecapPanel,
  'change-log': LogPanel,
}

export default function OpsPage() {
  const router = useRouter()
  const routerRef = useRef(router)
  routerRef.current = router
  const [auth, setAuth] = useState({ status: 'loading', context: null })
  const [activeId, setActiveId] = useState('dashboard')
  const [projectTab, setProjectTab] = useState('active')

  useEffect(() => {
    const tab = String(router.query?.tab || '')
    if (OPS_MODULE_IDS.has(tab)) setActiveId(tab)
  }, [router.query?.tab])

  useEffect(() => {
    let active = true
    let inFlight = null
    let lastUserId = null
    async function syncSession() {
      if (inFlight) return inFlight
      inFlight = (async () => {
        const ctx = await getSessionContext()
        if (!active) return
        lastUserId = ctx.user?.id || null
        if (!ctx.configured) { setAuth({ status: 'unconfigured', context: ctx }); return }
        if (!ctx.authenticated) {
          setAuth({ status: 'unauthenticated', context: ctx })
          routerRef.current.replace('/login?next=/ops')
          return
        }
        setAuth({ status: 'ready', context: ctx })
      })().finally(() => { inFlight = null })
      return inFlight
    }
    syncSession()
    const unsubscribe = subscribeAuthChange((event, session) => {
      if (event === 'INITIAL_SESSION') return
      if (event === 'SIGNED_OUT') {
        lastUserId = null
        setAuth({ status: 'unauthenticated', context: null })
        routerRef.current.replace('/login?next=/ops')
        return
      }
      const uid = session?.user?.id || null
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && (inFlight || (uid && uid === lastUserId))) return
      syncSession()
    })
    return () => { active = false; unsubscribe() }
  }, [])

  const activeModule = useMemo(() => [...OPS_MODULES, ...OPS_FOOTER_ITEMS].find((m) => m.id === activeId) || OPS_MODULES[0], [activeId])
  const navSections = useMemo(() => ([
    { id: 'ops', label: 'Operasional', items: OPS_TOP_MODULES },
    { id: 'purchasing', label: 'Purchasing', icon: 'receivings', collapsible: true, targetId: 'material-recap', items: PURCHASING_SUBMODULES },
  ]), [])
  const ActivePanel = OPS_VIEW_SLOTS[activeModule.id]

  async function handleLogout() {
    await signOut()
    router.replace('/login')
  }

  if (auth.status === 'loading' || auth.status === 'unauthenticated') {
    return (
      <>
        <Head><title>Operasional - Noir Living Purchasing</title></Head>
        <main style={{ minHeight: '100vh', background: 'var(--bg-app)', display: 'grid', placeItems: 'center', padding: 'var(--space-4, 16px)' }}>
          <Card padding="lg">
            <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', color: 'var(--text-body)' }}>
              <Icon name="loader" size={18} />
              <span>{auth.status === 'unauthenticated' ? 'Mengalihkan ke halaman masuk...' : 'Memuat workspace operasional...'}</span>
            </div>
          </Card>
        </main>
      </>
    )
  }

  if (auth.status === 'unconfigured') {
    return (
      <>
        <Head><title>Operasional - Noir Living Purchasing</title></Head>
        <main style={{ minHeight: '100vh', background: 'var(--bg-app)', display: 'grid', placeItems: 'center', padding: 'var(--space-4, 16px)' }}>
          <Card title="Konfigurasi Diperlukan" subtitle={auth.context?.error || 'Supabase belum dikonfigurasi.'} padding="lg">
            <Button variant="primary" onClick={() => router.push('/login')}>Ke Halaman Login</Button>
          </Card>
        </main>
      </>
    )
  }

  const ctx = auth.context
  const isAdmin = ctx.role === 'admin'

  return (
    <>
      <Head><title>{activeModule.label} - Operasional Purchasing</title></Head>
      <AppShell
        brand={{ mark: 'NL', name: 'NOIR LIVING', product: 'Operasional' }}
        sections={navSections}
        activeId={activeModule.id}
        onNavigate={(id) => setActiveId(id)}
        account={{
          name: ctx.profile?.fullName || ctx.user?.email || 'Operator',
          email: ctx.user?.email || '',
          roleLabel: isAdmin ? 'Admin' : 'Operator',
          isAdmin
        }}
        onLogout={handleLogout}
        pageTitle={activeModule.label}
        pageSubtitle={activeModule.summary}
        pageActions={isAdmin ? (
          <Button variant="secondary" size="sm" onClick={() => router.push('/admin')}>Workspace Admin</Button>
        ) : null}
        sidebarFooterItems={OPS_FOOTER_ITEMS}
        sidebarFooter={isAdmin ? (
          <Button variant="secondary" size="sm" fullWidth onClick={() => router.push('/admin')}>Buka Admin (/admin)</Button>
        ) : null}
      >
        <ActivePanel
          moduleMeta={activeModule}
          projectTab={projectTab}
          onProjectTabChange={setProjectTab}
          role={ctx.role}
          onNavigate={setActiveId}
        />
      </AppShell>
    </>
  )
}
