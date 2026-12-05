import React, { useEffect, useState } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import { Badge, Button, Card, FormField, Icon } from '../components/ui'
import { getSessionContext, isAuthConfigured, signInWithPassword, signOut } from '../lib/v2/clientAuth'

const S = {
  main: {
    minHeight: '100vh', background: 'var(--bg-app)', color: 'var(--charcoal-ink, var(--text-main))',
    display: 'grid', placeItems: 'center', padding: 'var(--space-4, 16px)'
  },
  wrap: { width: '100%', maxWidth: '440px', display: 'grid', gap: 'var(--space-4, 16px)' },
  banner: {
    background: 'var(--charcoal-rail, var(--primary))', color: 'var(--on-primary, var(--card-bg))',
    borderRadius: 'var(--r-lg, 16px)', borderTop: '3px solid var(--accent-gold)',
    padding: 'var(--space-5, 20px)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-3, 12px)'
  },
  mark: {
    width: '36px', height: '36px', borderRadius: 'var(--r-sm, 8px)', display: 'grid', placeItems: 'center',
    background: 'var(--mark-bg, var(--primary-hover))', color: 'var(--accent-gold)',
    border: '1px solid var(--mark-border, var(--accent-gold))', fontFamily: 'var(--font-heading)', fontWeight: 800
  },
  alertErr: {
    display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', padding: 'var(--space-3, 12px)',
    borderRadius: 'var(--r-sm, 8px)', background: 'var(--danger-tint)', border: '1px solid var(--danger-border)',
    color: 'var(--danger-ink)', fontSize: '0.875rem', fontWeight: 500
  },
  alertWarn: {
    display: 'flex', alignItems: 'flex-start', gap: 'var(--space-2, 8px)', padding: 'var(--space-3, 12px)',
    borderRadius: 'var(--r-sm, 8px)', background: 'var(--warn-tint)', border: '1px solid var(--warn-border)',
    color: 'var(--warn-ink)', fontSize: '0.875rem'
  }
}

const safeNextPath = (raw) => (raw === '/ops' || raw === '/admin' ? raw : '')

export default function LoginPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [checking, setChecking] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [configured, setConfigured] = useState(true)
  const [error, setError] = useState('')
  const [adminSession, setAdminSession] = useState(null)

  useEffect(() => {
    if (!router.isReady) return undefined
    let active = true
    const ok = isAuthConfigured()
    setConfigured(ok)
    if (!ok) { setChecking(false); return undefined }

    getSessionContext().then((ctx) => {
      if (!active) return
      const next = safeNextPath(router.query?.next)
      if (ctx.authenticated && ctx.role === 'operator') { router.replace('/ops'); return }
      if (ctx.authenticated && ctx.role === 'admin') {
        if (next) { router.replace(next); return }
        setAdminSession(ctx)
      }
      setChecking(false)
    })
    return () => { active = false }
  }, [router, router.isReady, router.query?.next])

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    const res = await signInWithPassword({ email, password })
    setSubmitting(false)

    if (!res.ok) {
      setError(res.error || 'Gagal masuk. Periksa kembali email dan password.')
      return
    }
    const next = safeNextPath(router.query?.next)
    if (res.role === 'operator') { router.replace('/ops'); return }
    if (next) { router.replace(next); return }
    setAdminSession(res)
  }

  async function handleSwitchAccount() {
    await signOut()
    setAdminSession(null)
    setPassword('')
  }

  return (
    <>
      <Head><title>Masuk - Noir Living Purchasing</title></Head>
      <main style={S.main}>
        <div style={S.wrap}>
          <div style={S.banner}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3, 12px)' }}>
              <span aria-hidden="true" style={S.mark}>NL</span>
              <div>
                <div style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, fontSize: '0.9375rem' }}>NOIR LIVING</div>
                <div style={{ fontSize: '0.8125rem', color: 'var(--nav-text, var(--card-bg))' }}>Purchasing App</div>
              </div>
            </div>
            <Badge status="ACTIVE" label="V2" />
          </div>

          <Card padding="lg" elevated>
            {checking ? (
              <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2, 8px)', color: 'var(--text-body)' }}>
                <Icon name="loader" size={18} /><span>Memeriksa sesi masuk...</span>
              </div>
            ) : adminSession ? (
              <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
                <div>
                  <h1 style={{ fontSize: '1.375rem' }}>Pilih Ruang Kerja</h1>
                  <p style={{ marginTop: 'var(--space-1, 4px)', fontSize: '0.875rem', color: 'var(--text-body)' }}>
                    Masuk sebagai {adminSession.profile?.fullName || adminSession.user?.email} (Admin).
                  </p>
                </div>
                <div style={{ display: 'grid', gap: 'var(--space-2, 8px)' }}>
                  <Button variant="primary" fullWidth onClick={() => router.push('/admin')}>Buka Workspace Admin (/admin)</Button>
                  <Button variant="secondary" fullWidth onClick={() => router.push('/ops')}>Buka Operasional (/ops)</Button>
                  <Button variant="ghost" fullWidth onClick={handleSwitchAccount}>Keluar / Ganti Akun</Button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
                <div>
                  <h1 style={{ fontSize: '1.375rem' }}>Masuk</h1>
                  <p style={{ marginTop: 'var(--space-1, 4px)', fontSize: '0.875rem', color: 'var(--text-body)' }}>
                    Gunakan akun aktif operator atau admin Noir Living.
                  </p>
                </div>

                {!configured && (
                  <div role="alert" style={S.alertWarn}>
                    <Icon name="alert" size={16} />
                    <span>Konfigurasi Supabase belum terpasang di environment.</span>
                  </div>
                )}

                <FormField
                  label="Email" type="email" autoComplete="email" placeholder="nama@noirliving.com"
                  value={email} onChange={(e) => setEmail(e.target.value)} required disabled={!configured || submitting}
                />

                <div style={{ display: 'grid', gap: 'var(--space-2, 8px)' }}>
                  <FormField
                    label="Password" type={showPassword ? 'text' : 'password'} autoComplete="current-password"
                    placeholder="Masukkan password" value={password} onChange={(e) => setPassword(e.target.value)}
                    required disabled={!configured || submitting}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <Button variant="ghost" size="sm" onClick={() => setShowPassword((v) => !v)} aria-pressed={showPassword}>
                      {showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                    </Button>
                  </div>
                </div>

                {error && (
                  <div role="alert" style={S.alertErr}>
                    <Icon name="alert" size={16} /><span>{error}</span>
                  </div>
                )}

                <Button type="submit" variant="primary" fullWidth loading={submitting} disabled={!configured}>
                  {configured ? 'Masuk' : 'Supabase Belum Terhubung'}
                </Button>
              </form>
            )}
          </Card>
        </div>
      </main>
    </>
  )
}
