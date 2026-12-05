import React, { useEffect, useState } from 'react'
import { useRouter } from 'next/router'
import { Button, Card } from '../components/ui'
import { getSessionContext } from '../lib/v2/clientAuth'

export default function EntryPage() {
  const router = useRouter()
  const [adminUser, setAdminUser] = useState(null)

  useEffect(() => {
    let active = true
    getSessionContext().then((ctx) => {
      if (!active) return
      if (!ctx.authenticated) { router.replace('/login'); return }
      if (ctx.role === 'admin') { setAdminUser(ctx); return }
      router.replace('/ops')
    })
    return () => { active = false }
  }, [router])

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 'var(--space-4)', background: 'var(--bg-app)' }}>
      <Card title={adminUser ? 'Pilih Ruang Kerja' : 'Noir Living Purchasing'} subtitle={adminUser ? `Masuk sebagai ${adminUser.profile?.fullName || adminUser.user?.email} (Admin)` : 'Memeriksa sesi pengguna...'} padding="lg">
        {adminUser && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
            <Button variant="primary" onClick={() => router.replace('/ops')}>Operasional (/ops)</Button>
            <Button variant="secondary" onClick={() => router.replace('/admin')}>Admin (/admin)</Button>
          </div>
        )}
      </Card>
    </main>
  )
}
