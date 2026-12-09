import React, { useEffect, useMemo, useRef, useState } from 'react'
import styles from './AppShell.module.css'
import { Icon } from './icons'

const MOBILE_MAX_WIDTH = 1024

const normalizeItem = (entry) => (Array.isArray(entry) ? { id: entry[0], label: entry[1], icon: entry[0] } : entry)

function entryHasActiveId(entries, activeId) {
  if (!activeId || !Array.isArray(entries)) return false
  return entries.some((raw) => {
    const entry = normalizeItem(raw)
    return Array.isArray(entry?.items) ? entryHasActiveId(entry.items, activeId) : entry?.id === activeId
  })
}

function flattenItems(entries) {
  if (!Array.isArray(entries)) return []
  return entries.flatMap((raw) => {
    const entry = normalizeItem(raw)
    return Array.isArray(entry?.items) ? flattenItems(entry.items) : (entry ? [entry] : [])
  })
}

function getInitials(account) {
  const clean = String(account?.name || account?.email || 'NL').replace(/[^a-zA-Z0-9]/g, '')
  return (clean.slice(0, 2) || 'NL').toUpperCase()
}

function BrandLockup({ brand, subtitle }) {
  return (
    <div className={styles.brand}>
      <span className={styles.mark} aria-hidden="true">{brand.mark || 'NL'}</span>
      <div className={styles.brandMeta}>
        <span className={styles.brandTitle}>{brand.name || 'NOIR LIVING'}</span>
        <span className={styles.brandSub}>{subtitle}</span>
      </div>
    </div>
  )
}

/**
 * Responsive application shell with persistent Charcoal desktop rail (split-scroll),
 * accessible off-canvas mobile drawer, collapsible sections, and Noir Sage active state.
 */
export function AppShell({
  brand = { mark: 'NL', name: 'NOIR LIVING', product: 'Purchasing' },
  sections = [], items = [], activeId = '', onNavigate,
  account = null, onLogout, logoutLabel = 'Keluar',
  pageTitle = '', pageSubtitle = '', pageActions = null, sidebarFooter = null, sidebarFooterItems = [],
  desktopSidebar = 'fixed', className = '', children
}) {
  const normalizedSections = useMemo(() => (
    sections.length > 0 ? sections : (items.length > 0 ? [{ id: 'menu', label: '', items }] : [])
  ), [sections, items])

  const [mobileOpen, setMobileOpen] = useState(false)
  const [desktopCollapsed, setDesktopCollapsed] = useState(false)
  const [railLabelDismissed, setRailLabelDismissed] = useState(false)
  const canCollapse = desktopSidebar === 'collapsible'
  const isRail = canCollapse && desktopCollapsed
  const desktopToggleLabel = isRail ? 'Lebarkan sidebar' : 'Ciutkan sidebar'
  const [openSections, setOpenSections] = useState(() => {
    const init = {}
    normalizedSections.forEach((sec, idx) => {
      const key = sec.id || sec.label || String(idx)
      if (sec.defaultOpen || sec.targetId === activeId || entryHasActiveId(sec.items, activeId)) init[key] = true
    })
    return init
  })

  const drawerRef = useRef(null)
  const menuBtnRef = useRef(null)
  const mainRef = useRef(null)

  const activeLabel = useMemo(() => {
    for (const sec of normalizedSections) {
      const hit = flattenItems(sec.items).find((item) => item.id === activeId)
      if (hit) return hit.label
    }
    return pageTitle || activeId || brand.product
  }, [normalizedSections, activeId, pageTitle, brand.product])

  useEffect(() => {
    setOpenSections((prev) => {
      const next = { ...prev }
      let changed = false
      normalizedSections.forEach((sec, idx) => {
        const key = sec.id || sec.label || String(idx)
        if (sec.collapsible && (sec.targetId === activeId || entryHasActiveId(sec.items, activeId)) && !next[key]) {
          next[key] = true
          changed = true
        }
      })
      return changed ? next : prev
    })
  }, [normalizedSections, activeId])

  const closeDrawer = (restoreFocus = false) => {
    setMobileOpen(false)
    if (restoreFocus && menuBtnRef.current) menuBtnRef.current.focus()
  }

  useEffect(() => {
    if (!mobileOpen || typeof document === 'undefined') return undefined
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    drawerRef.current?.querySelector('nav button:not(:disabled)')?.focus({ preventScroll: true })
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      closeDrawer(true)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
    }
  }, [mobileOpen])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const el = drawerRef.current
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(`(max-width: ${MOBILE_MAX_WIDTH}px)`) : null
    const syncViewport = () => {
      if (window.innerWidth > MOBILE_MAX_WIDTH) setMobileOpen(false)
      if (el && mq) {
        if (mq.matches && !mobileOpen) el.setAttribute('inert', '')
        else el.removeAttribute('inert')
      }
    }
    syncViewport()
    window.addEventListener('resize', syncViewport)
    mq?.addEventListener('change', syncViewport)
    return () => {
      window.removeEventListener('resize', syncViewport)
      mq?.removeEventListener('change', syncViewport)
    }
  }, [mobileOpen])

  const handleSelect = (item) => {
    onNavigate?.(item.id, item)
    setMobileOpen(false)
    if (mainRef.current) mainRef.current.scrollTop = 0
    if (typeof window !== 'undefined' && window.innerWidth <= MOBILE_MAX_WIDTH) window.scrollTo(0, 0)
  }

  const renderEntries = (entries) => entries.map((raw, idx) => {
    const entry = normalizeItem(raw)
    if (Array.isArray(entry?.items)) {
      return (
        <div key={entry.id || entry.label || idx} className={styles.navSubgroup} role="group" aria-label={entry.label}>
          {entry.label && <div className={styles.navGroupLabel}>{entry.label}</div>}
          {renderEntries(entry.items)}
        </div>
      )
    }
    const isActive = entry.id === activeId
    return (
      <button
        key={entry.id} type="button" disabled={entry.disabled} title={isRail ? undefined : entry.label}
        aria-current={isActive ? 'page' : undefined}
        onClick={() => handleSelect(entry)}
        className={[styles.navBtn, isActive ? styles.navBtnActive : ''].filter(Boolean).join(' ')}
      >
        <span className={styles.navBtnMain}>
          <Icon name={entry.icon || entry.id} size={17} strokeWidth={1.8} />
          <span className={styles.railLabel}>{entry.label}</span>
        </span>
        {entry.badge !== undefined && entry.badge !== null && entry.badge !== '' && (
          <span className={styles.navCountBadge}>{entry.badge}</span>
        )}
      </button>
    )
  })

  return (
    <div className={[styles.shell, isRail ? styles.compactShell : '', className].filter(Boolean).join(' ')}>
      <a href="#ui-main-content" className="ui-skip-link">Langsung ke konten utama</a>

      <header className={styles.mobileHeader}>
        <BrandLockup brand={brand} subtitle={`${brand.product || 'Purchasing'} - ${activeLabel}`} />
        <button
          ref={menuBtnRef} type="button" className={styles.mobileMenuBtn}
          onClick={() => setMobileOpen((prev) => !prev)}
          aria-label={mobileOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
          aria-expanded={mobileOpen} aria-controls="ui-app-sidebar"
        >
          <Icon name={mobileOpen ? 'close' : 'menu'} size={20} />
        </button>
      </header>

      {mobileOpen && <div className={styles.backdrop} onClick={() => closeDrawer(true)} aria-hidden="true" />}

      <aside
        id="ui-app-sidebar" ref={drawerRef} aria-label="Navigasi utama"
        className={[styles.sidebar, mobileOpen ? styles.sidebarOpen : ''].filter(Boolean).join(' ')}
        data-rail-label-dismissed={isRail && railLabelDismissed ? '' : undefined}
        onKeyDown={isRail ? (event) => {
          if (event.key === 'Escape') setRailLabelDismissed(true)
        } : undefined}
        onFocus={isRail ? () => setRailLabelDismissed(false) : undefined}
        onPointerOver={isRail ? (event) => {
          if (!event.target.closest('button')?.contains(event.relatedTarget)) setRailLabelDismissed(false)
        } : undefined}
      >
        <div className={styles.brandRow}>
          <BrandLockup brand={brand} subtitle={brand.product || 'Purchasing'} />
          {canCollapse && (
            <button
              type="button" className={styles.desktopToggle}
              aria-label={desktopToggleLabel} title={desktopToggleLabel}
              aria-expanded={!isRail} aria-controls="ui-app-sidebar"
              onClick={() => {
                setDesktopCollapsed((prev) => !prev)
                setRailLabelDismissed(false)
              }}
            >
              <Icon name={isRail ? 'sidebarExpand' : 'sidebarCollapse'} size={16} />
            </button>
          )}
          <button type="button" className={styles.drawerCloseBtn} onClick={() => closeDrawer(true)} aria-label="Tutup menu navigasi">
            <Icon name="close" size={18} />
          </button>
        </div>

        <nav className={styles.nav} aria-label="Daftar modul">
          {normalizedSections.map((sec, idx) => {
            const secKey = sec.id || sec.label || String(idx)
            const panelId = `ui-nav-section-${idx}`
            const isOpen = Boolean(openSections[secKey])
            const count = flattenItems(sec.items).length
            return (
              <div key={secKey} className={styles.navSection}>
                {sec.collapsible ? (
                  <>
                    <button
                      type="button"
                      className={[styles.navToggle, sec.targetId ? styles.navToggleItem : '', sec.targetId && activeId === sec.targetId ? styles.navBtnActive : ''].filter(Boolean).join(' ')}
                      aria-expanded={isOpen} aria-controls={panelId}
                      aria-current={sec.targetId && activeId === sec.targetId ? 'page' : undefined}
                      onClick={() => {
                        if (sec.targetId && activeId !== sec.targetId) {
                          setOpenSections((prev) => ({ ...prev, [secKey]: true }))
                          handleSelect({ id: sec.targetId, label: sec.label })
                        } else {
                          setOpenSections((prev) => ({ ...prev, [secKey]: !prev[secKey] }))
                        }
                      }}
                    >
                      <span className={styles.navBtnMain}>
                        {sec.icon && <Icon name={sec.icon} size={17} strokeWidth={1.8} />}
                        <span className={styles.railLabel}>{sec.label}</span>
                      </span>
                      <span className={styles.navToggleMeta}>
                        {!sec.targetId && <span>{count}</span>}
                        <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={14} />
                      </span>
                    </button>
                    {isOpen && <div id={panelId} className={styles.navSubgroup}>{renderEntries(sec.items)}</div>}
                  </>
                ) : (
                  <>
                    {sec.label && <div className={styles.navGroupLabel}>{sec.label}</div>}
                    {renderEntries(sec.items)}
                  </>
                )}
              </div>
            )
          })}
        </nav>

        {(account || onLogout || sidebarFooter || sidebarFooterItems.length > 0) && (
          <div className={styles.sidebarFooter}>
            {renderEntries(sidebarFooterItems)}
            {sidebarFooter}
            {account && (
              <div className={styles.accountCard}>
                <span className={styles.accountAvatar} aria-hidden="true">{getInitials(account)}</span>
                <div className={styles.accountMeta}>
                  <span className={styles.accountName} title={account.email || account.name}>{account.name || account.email || 'Pengguna'}</span>
                  <span className={styles.accountRole}>{account.roleLabel || (account.isAdmin ? 'Admin' : 'Operator')}</span>
                </div>
              </div>
            )}
            {onLogout && (
              <button type="button" className={styles.logoutBtn} onClick={onLogout}>
                <Icon name="logout" size={16} /><span className={styles.railLabel}>{logoutLabel}</span>
              </button>
            )}
          </div>
        )}
      </aside>

      <main id="ui-main-content" ref={mainRef} tabIndex={-1} className={styles.main}>
        <div className={styles.mainInner}>
          {(pageTitle || pageSubtitle || pageActions) && (
            <div className={styles.pageHeader}>
              <div className={styles.pageHeaderText}>
                {pageTitle && <h1>{pageTitle}</h1>}
                {pageSubtitle && <p className={styles.pageSubtitle}>{pageSubtitle}</p>}
              </div>
              {pageActions && <div className={styles.pageActions}>{pageActions}</div>}
            </div>
          )}
          {children}
        </div>
      </main>
    </div>
  )
}
