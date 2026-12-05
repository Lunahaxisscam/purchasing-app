import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Card, DataTable, FormField } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import UsersSection from './UsersSection'

const makeIdemKey = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `tok-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`)
const listFrom = (res) => (res.ok ? (Array.isArray(res.data?.items) ? res.data.items : (Array.isArray(res.data) ? res.data : [])) : [])

export default function SettingsPanel() {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tokenName, setTokenName] = useState('Bakpau Full Access')
  const [rotating, setRotating] = useState(false)
  const [revokingId, setRevokingId] = useState(null)
  const [revealedToken, setRevealedToken] = useState('')
  const [copied, setCopied] = useState(false)
  const idemRef = useRef(makeIdemKey())

  const loadTokens = useCallback(async () => {
    setLoading(true); setError('')
    const res = await apiFetch('/api/v2/api-tokens?limit=100')
    setLoading(false)
    if (!res.ok) { setError(res.error?.message || 'Gagal memuat daftar token API.'); return }
    setRows(listFrom(res))
  }, [])

  useEffect(() => { loadTokens() }, [loadTokens])

  async function handleRotate(e) {
    e.preventDefault()
    if (!tokenName.trim()) { setError('Nama label token wajib diisi.'); return }
    setRotating(true); setError(''); setRevealedToken(''); setCopied(false)
    const res = await apiFetch('/api/v2/api-tokens/rotate', {
      method: 'POST',
      idempotencyKey: idemRef.current,
      body: { name: tokenName.trim() }
    })
    setRotating(false)
    idemRef.current = makeIdemKey()
    if (!res.ok) { setError(res.error?.message || 'Gagal membuat atau merotasi token.'); return }
    if (res.data?.token) setRevealedToken(res.data.token)
    await loadTokens()
  }

  async function handleRevoke(row) {
    setRevokingId(row.id); setError('')
    const res = await apiFetch(`/api/v2/api-tokens/${row.id}/revoke`, {
      method: 'POST',
      idempotencyKey: makeIdemKey()
    })
    setRevokingId(null)
    if (!res.ok) { setError(res.error?.message || 'Gagal mencabut token.'); return }
    await loadTokens()
  }

  async function handleCopy() {
    if (!revealedToken || typeof navigator === 'undefined' || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(revealedToken)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  const columns = useMemo(() => ([
    {
      key: 'name', label: 'Nama Token', primary: true,
      render: (r) => (
        <div>
          <div style={{ fontWeight: 600 }}>{r.name}</div>
          <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>
            Scope: {r.scope || 'full_access'}
          </div>
        </div>
      )
    },
    { key: 'created_at', label: 'Dibuat', render: (r) => (r.created_at ? new Date(r.created_at).toLocaleString('id-ID') : '—') },
    { key: 'last_used_at', label: 'Terakhir Dipakai', render: (r) => (r.last_used_at ? new Date(r.last_used_at).toLocaleString('id-ID') : 'Belum pernah') },
    {
      key: 'status', label: 'Status',
      render: (r) => (r.revoked_at
        ? <Badge status="BATAL" label="Dicabut" />
        : <Badge status="ACTIVE" label="Aktif" />)
    }
  ]), [])

  return (
    <div style={{ display: 'grid', gap: 'var(--space-4, 16px)' }}>
      <Card
        title="Token Bakpau Full Access"
        subtitle="Hanya 1 token aktif untuk seluruh modul bisnis Purchasing App. Rotasi otomatis mencabut token aktif sebelumnya."
      >
        <form onSubmit={handleRotate} style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 'var(--space-3, 12px)', alignItems: 'end' }}>
            <FormField
              label="Label Token Bakpau"
              required
              value={tokenName}
              onChange={(e) => { idemRef.current = makeIdemKey(); setTokenName(e.target.value) }}
              placeholder="Contoh: Bakpau Full Access"
            />
            <div>
              <Button type="submit" variant="primary" loading={rotating}>
                Rotasi / Buat Token 1 Langkah
              </Button>
            </div>
          </div>
        </form>
      </Card>

      {revealedToken && (
        <Card
          tone="sand"
          title="Token Mentah Baru (Tampil 1 Kali Saja)"
          subtitle="Segera salin dan simpan di secret worker Bakpau. Token ini tidak akan ditampilkan ulang setelah halaman ditutup."
          actions={(
            <Button variant="primary" size="sm" onClick={handleCopy}>
              {copied ? 'Tersalin' : 'Salin Token'}
            </Button>
          )}
        >
          <code style={{ display: 'block', padding: 'var(--space-3, 12px)', borderRadius: 'var(--r-sm, 8px)', background: 'var(--card-bg)', border: '1px solid var(--sand-border)', wordBreak: 'break-all', fontSize: '0.875rem' }}>
            {revealedToken}
          </code>
        </Card>
      )}

      <Card title="Riwayat Token API" subtitle="Cabut token segera jika tidak digunakan atau terindikasi bocor.">
        <DataTable
          ariaLabel="Tabel token API Bakpau"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={loadTokens}
          emptyMessage="Belum ada token Bakpau diterbitkan."
          renderActions={(r) => (!r.revoked_at ? (
            <Button variant="danger" size="sm" loading={revokingId === r.id} onClick={() => handleRevoke(r)}>
              Cabut Token
            </Button>
          ) : null)}
        />
      </Card>

      <UsersSection />
    </div>
  )
}
