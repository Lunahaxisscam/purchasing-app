import React, { useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { AppShell, Button, Card, Icon } from '../components/ui'
import shellStyles from '../components/ui/AppShell.module.css'
import { getSessionContext, signOut, subscribeAuthChange } from '../lib/v2/clientAuth'
import CompanyFinancePanel from '../components/admin/CompanyFinancePanel'

const PanelLoading = () => (
  <Card padding="lg">
    <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', color: 'var(--text-muted)' }}>
      <Icon name="loader" size={16} /><span>Memuat modul...</span>
    </div>
  </Card>
)

const FinancePanel = dynamic(() => import('../components/admin/FinancePanel'), { loading: PanelLoading, ssr: false })
const UpahKasbonPanel = dynamic(() => import('../components/admin/UpahKasbonPanel'), { loading: PanelLoading, ssr: false })
const BoqPanel = dynamic(() => import('../components/admin/BoqPanel'), { loading: PanelLoading, ssr: false })
const InvoicesPanel = dynamic(() => import('../components/admin/InvoicesPanel'), { loading: PanelLoading, ssr: false })
const CrmPanel = dynamic(() => import('../components/admin/CrmPanel'), { loading: PanelLoading, ssr: false })
const SettingsPanel = dynamic(() => import('../components/admin/SettingsPanel'), { loading: PanelLoading, ssr: false })

const ADMIN_MODULES = [
  { id: 'finance', label: 'Finance Keseluruhan', icon: 'finance', summary: 'Total Sales, Gross Margin proyek, Beban Operasional (Gaji, Beban WS, Operasional, Lainnya), dan Net Margin perusahaan.' },
  { id: 'project_finance', label: 'Project Finance', icon: 'project_finance' },
  { id: 'upah_kasbon', label: 'Upah & Kasbon', icon: 'upah_kasbon', summary: 'Daftar tukang, pencatatan upah kotor, kasbon, potongan, dan saldo per tukang.' },
  { id: 'boq', label: 'BOQ', icon: 'list', summary: 'Daftar dan penyusunan Bill of Quantities dalam format ringkas Rp (000) serta ekspor PDF.' },
  { id: 'sales_invoice', label: 'Invoice Penjualan', icon: 'sales_invoice' },
  { id: 'crm', label: 'Customer CRM', icon: 'crm', summary: 'Master data customer yang terhubung ke proyek dan invoice penjualan.' },
  { id: 'settings', label: 'Settings & Token Bakpau', icon: 'settings', summary: 'Rotasi dan pencabutan token akses penuh Bakpau.' }
]

const ADMIN_MODULE_IDS = new Set(ADMIN_MODULES.map((m) => m.id))

const ADMIN_VIEW_SLOTS = {
  finance: CompanyFinancePanel,
  project_finance: FinancePanel,
  upah_kasbon: UpahKasbonPanel,
  boq: BoqPanel,
  sales_invoice: InvoicesPanel,
  crm: CrmPanel,
  settings: SettingsPanel
}

export default function AdminPage() {
  const router = useRouter()
  const routerRef = useRef(router)
  routerRef.current = router
  const [auth, setAuth] = useState({ status: 'loading', context: null })
  const [activeId, setActiveId] = useState('finance')
  const [boqTab, setBoqTab] = useState('list')

  useEffect(() => {
    const tab = String(router.query?.tab || '')
    if (ADMIN_MODULE_IDS.has(tab)) setActiveId(tab)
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
          routerRef.current.replace('/login?next=/admin')
          return
        }
        if (ctx.role !== 'admin') {
          setAuth({ status: 'forbidden', context: ctx })
          routerRef.current.replace('/ops')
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
        routerRef.current.replace('/login?next=/admin')
        return
      }
      const uid = session?.user?.id || null
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && (inFlight || (uid && uid === lastUserId))) return
      syncSession()
    })
    return () => { active = false; unsubscribe() }
  }, [])

  const activeModule = useMemo(() => ADMIN_MODULES.find((m) => m.id === activeId) || ADMIN_MODULES[0], [activeId])
  const navSections = useMemo(() => ([{ id: 'admin', label: 'Admin Suite', items: ADMIN_MODULES }]), [])
  const ActivePanel = ADMIN_VIEW_SLOTS[activeModule.id]

  async function handleLogout() {
    await signOut()
    router.replace('/login')
  }

  if (auth.status !== 'ready') {
    const isForbidden = auth.status === 'forbidden'
    const isUnconfigured = auth.status === 'unconfigured'
    return (
      <>
        <Head><title>Admin - Noir Living Purchasing</title></Head>
        <main style={{ minHeight: '100vh', background: 'var(--bg-app)', display: 'grid', placeItems: 'center', padding: 'var(--space-4, 16px)' }}>
          <Card
            title={isForbidden ? 'Akses Ditolak' : (isUnconfigured ? 'Konfigurasi Diperlukan' : undefined)}
            subtitle={isForbidden ? 'Halaman ini khusus Admin. Mengalihkan ke Operasional...' : (isUnconfigured ? auth.context?.error : undefined)}
            padding="lg"
          >
            {isForbidden ? (
              <Button variant="primary" onClick={() => router.replace('/ops')}>Buka Operasional (/ops)</Button>
            ) : isUnconfigured ? (
              <Button variant="primary" onClick={() => router.push('/login')}>Ke Halaman Login</Button>
            ) : (
              <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', color: 'var(--text-body)' }}>
                <Icon name="loader" size={18} />
                <span>{auth.status === 'unauthenticated' ? 'Mengalihkan ke halaman masuk...' : 'Memverifikasi akses admin...'}</span>
              </div>
            )}
          </Card>
        </main>
      </>
    )
  }

  const ctx = auth.context

  return (
    <>
      <Head><title>{activeModule.label} - Admin Purchasing</title></Head>
      <AppShell
        desktopSidebar="collapsible"
        brand={{ mark: 'NL', name: 'NOIR LIVING', product: 'Admin Suite' }}
        sections={navSections}
        activeId={activeModule.id}
        onNavigate={(id) => setActiveId(id)}
        account={{
          name: ctx.profile?.fullName || ctx.user?.email || 'Admin',
          email: ctx.user?.email || '',
          roleLabel: 'Admin',
          isAdmin: true
        }}
        onLogout={handleLogout}
        pageTitle={activeModule.label}
        pageSubtitle={activeModule.summary}
        pageActions={<Button variant="secondary" size="sm" onClick={() => router.push('/ops')}>Workspace Operasional</Button>}
        sidebarFooter={(
          <Button variant="secondary" size="sm" fullWidth className={shellStyles.workspaceButton} onClick={() => router.push('/ops')}>
            <Icon name="workspace" size={16} className={shellStyles.workspaceIcon} />
            <span className={shellStyles.railLabel}>Buka Operasional (/ops)</span>
          </Button>
        )}
      >
        <ActivePanel moduleMeta={activeModule} boqTab={boqTab} onBoqTabChange={setBoqTab} onNavigate={setActiveId} />
      </AppShell>
    </>
  )
}
