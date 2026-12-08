import React, { useEffect, useRef, useState } from 'react'
import { Badge, Button, FormField, Modal } from '../ui'
import { apiFetch } from '../../lib/v2/clientAuth'
import { cleanProjectName, formatProjectCode, makeIdemKey } from '../../lib/v2/uiHelpers'
import { formatRpFull } from '../../lib/format/currency'

const cardBox = { background: 'var(--sand-soft)', border: '1px solid var(--sand-border)', borderRadius: 'var(--r-sm, 8px)', padding: 'var(--space-3, 12px)' }
const tableBox = { width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-xs, 0.75rem)' }
const thStyle = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--sand-border)', color: 'var(--text-muted)', fontWeight: 600 }
const tdStyle = { padding: '6px 8px', borderBottom: '1px solid var(--border-soft)', verticalAlign: 'top' }
const fmtDate = (v) => (v ? String(v).slice(0, 10) : '—')

function splitByCutoff(rows, opening, dateField) {
  const cutoff = opening?.cutoff_date ? String(opening.cutoff_date).slice(0, 10) : ''
  const active = [], preCutoff = []
  for (const r of rows) {
    const counted = r.counted_in_summary !== undefined
      ? r.counted_in_summary !== false
      : (r.bypass_cutoff === true || !cutoff || !r[dateField] || String(r[dateField]).slice(0, 10) > cutoff)
    if (counted) active.push(r)
    else preCutoff.push(r)
  }
  return { active, preCutoff }
}

function ReceiptValue({ path }) {
  const val = String(path || '').trim()
  if (!val) return <span style={{ color: 'var(--text-muted)' }}>—</span>
  if (/^https?:\/\//i.test(val)) {
    return <a href={val} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--primary)', textDecoration: 'underline' }}>Lihat Struk</a>
  }
  return <span>{val}</span>
}

function PreCutoffList({ rows, renderRow }) {
  if (!rows.length) return null
  return (
    <div style={{ padding: '6px 8px', background: 'var(--bg-app)', border: '1px dashed var(--border-subtle)', borderRadius: 'var(--r-sm, 8px)', fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)', display: 'grid', gap: '4px' }}>
      <div style={{ fontWeight: 600 }}>Sudah tercakup dalam Saldo Awal (tidak dihitung ulang) — {rows.length} baris</div>
      {rows.map((r) => (
        <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
          <span>{renderRow(r)}</span>
          <span style={{ whiteSpace: 'nowrap' }}>{formatRpFull(r.amount)}</span>
        </div>
      ))}
    </div>
  )
}

function CostDetailSection({ title, opening, rows, preCutoff = [], emptyText }) {
  const hasRows = Boolean(opening) || rows.length > 0
  return (
    <section style={{ display: 'grid', gap: '6px' }}>
      <h4 style={{ margin: 0, fontSize: 'var(--text-sm, 0.875rem)', color: 'var(--charcoal-ink)' }}>{title}</h4>
      {!hasRows ? (
        <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>{emptyText}</div>
      ) : (
        <div style={{ overflowX: 'auto', border: '1px solid var(--border-soft)', borderRadius: 'var(--r-sm, 8px)' }}>
          <table style={tableBox}>
            <thead>
              <tr>
                <th style={thStyle}>Tanggal</th>
                <th style={thStyle}>Deskripsi</th>
                <th style={thStyle}>Struk / Catatan</th>
                <th style={{ ...thStyle, textAlign: 'right' }}>Nominal</th>
              </tr>
            </thead>
            <tbody>
              {opening && (
                <tr>
                  <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{fmtDate(opening.cutoff_date)}</td>
                  <td style={tdStyle}><strong>Saldo Awal ({opening.category})</strong></td>
                  <td style={{ ...tdStyle, color: 'var(--text-muted)' }}>{opening.notes || '—'}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}><strong>{formatRpFull(opening.amount)}</strong></td>
                </tr>
              )}
              {rows.map((c) => (
                <tr key={c.id}>
                  <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{fmtDate(c.cost_date)}</td>
                  <td style={tdStyle}>{c.description || '—'}{c.bypass_cutoff && <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}> (koreksi pra-cutoff)</span>}</td>
                  <td style={tdStyle}><ReceiptValue path={c.receipt_path} /></td>
                  <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{formatRpFull(c.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PreCutoffList rows={preCutoff} renderRow={(c) => `${fmtDate(c.cost_date)} · ${c.description || '—'}`} />
    </section>
  )
}

export default function ProjectFinanceDetailModal({
  open, loading, error, detail, workerMap, onClose, onRetry, onContractUpdated,
}) {
  const [editingSales, setEditingSales] = useState(false)
  const [salesInput, setSalesInput] = useState('')
  const [salesError, setSalesError] = useState('')
  const [savingSales, setSavingSales] = useState(false)
  const salesIdemRef = useRef(makeIdemKey())

  useEffect(() => {
    setEditingSales(false)
    setSalesError('')
    setSalesInput(detail?.contract_value != null ? String(detail.contract_value) : '0')
    salesIdemRef.current = makeIdemKey()
  }, [open, detail?.project_id, detail?.contract_value])

  async function saveContract(e) {
    e.preventDefault()
    if (!detail?.project_id || savingSales) return
    const num = Number(salesInput)
    if (!Number.isFinite(num) || num < 0) { setSalesError('Nilai Sales (Kontrak) harus angka non-negatif.'); return }
    setSavingSales(true); setSalesError('')
    const res = await apiFetch(`/api/v2/projects/${detail.project_id}`, {
      method: 'PATCH', idempotencyKey: salesIdemRef.current, body: { contract_value: String(num) },
    })
    setSavingSales(false)
    if (!res.ok) { setSalesError(res.error?.message || 'Gagal memperbarui Sales (Kontrak).'); return }
    salesIdemRef.current = makeIdemKey()
    setEditingSales(false)
    await onContractUpdated?.(detail.project_id)
  }

  const d = detail || {}
  const openings = Array.isArray(d.opening_balances) ? d.opening_balances : []
  const extraCosts = Array.isArray(d.extra_costs) ? d.extra_costs : []
  const upahEntries = Array.isArray(d.upah_entries) ? d.upah_entries : []
  const opMap = new Map(openings.map((o) => [String(o.category || '').toUpperCase(), o]))
  const matSplit = splitByCutoff(extraCosts.filter((c) => String(c.cost_category || '').toUpperCase() === 'MATERIAL'), opMap.get('MATERIAL'), 'cost_date')
  const otherSplit = splitByCutoff(extraCosts.filter((c) => String(c.cost_category || '').toUpperCase() !== 'MATERIAL'), opMap.get('EXTRA'), 'cost_date')
  const upahSplit = splitByCutoff(upahEntries, opMap.get('UPAH'), 'work_date')
  const totalCost = Number(d.total_cost ?? (Number(d.material_cost || 0) + Number(d.labor_cost || 0) + Number(d.other_cost || 0)))
  const margin = Number(d.gross_profit ?? (Number(d.contract_value || 0) - totalCost))
  const codeLabel = formatProjectCode(d.code)
  const titleText = d.name ? `${codeLabel !== '—' ? `[${codeLabel}] ` : ''}${cleanProjectName(d.code, d.name)}` : 'Rincian Finance Proyek'

  return (
    <Modal
      open={open} onClose={() => !savingSales && onClose()} size="lg" title={titleText}
      description="Ringkasan kontrak, biaya material, upah tukang, biaya lain, serta rincian transaksi proyek."
      footer={<Button variant="secondary" onClick={onClose} disabled={savingSales}>Tutup</Button>}
    >
      <div style={{ display: 'grid', gap: 'var(--space-3, 12px)' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <Badge status={d.status || 'ACTIVE'} />
          {d.closing?.closed_at && <span style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>Closing: {fmtDate(d.closing.closed_at)}</span>}
        </div>

        {loading && <div role="status" style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>Memuat rincian transaksi proyek...</div>}
        {error && (
          <div role="alert" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', background: 'var(--danger-tint)', color: 'var(--danger-ink)', border: '1px solid var(--danger-border)', borderRadius: 'var(--r-sm, 8px)', padding: '8px 12px', fontSize: 'var(--text-sm)' }}>
            <span>{error}</span>
            {d.project_id && <Button variant="secondary" size="xs" onClick={() => onRetry?.(d)}>Muat Ulang</Button>}
          </div>
        )}

        <div style={{ ...cardBox, display: 'grid', gap: '6px', fontSize: 'var(--text-sm, 0.875rem)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span>Sales (Kontrak)</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <strong>{formatRpFull(d.contract_value || 0)}</strong>
              {d.status !== 'DONE' && !editingSales && (
                <Button variant="secondary" size="xs" onClick={() => { salesIdemRef.current = makeIdemKey(); setSalesError(''); setSalesInput(String(d.contract_value ?? 0)); setEditingSales(true) }}>
                  Edit Sales
                </Button>
              )}
            </div>
          </div>

          {editingSales && (
            <form onSubmit={saveContract} style={{ display: 'grid', gap: '6px', padding: '8px', background: 'var(--card-bg)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--r-sm, 8px)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: '8px' }}>
                <div style={{ flex: '1 1 180px' }}>
                  <FormField
                    label="Nilai Sales / Kontrak (Rp)" type="number" min="0" step="1" required
                    value={salesInput} onChange={(e) => { salesIdemRef.current = makeIdemKey(); setSalesInput(e.target.value) }}
                  />
                </div>
                <Button type="submit" variant="primary" size="sm" loading={savingSales}>Simpan Sales</Button>
                <Button variant="ghost" size="sm" disabled={savingSales} onClick={() => setEditingSales(false)}>Batal</Button>
              </div>
              {salesError && <div role="alert" style={{ color: 'var(--danger-ink)', fontSize: 'var(--text-xs)' }}>{salesError}</div>}
            </form>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Biaya Material</span><strong>{formatRpFull(d.material_cost || 0)}</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Upah Tukang</span><strong>{formatRpFull(d.labor_cost || 0)}</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}><span>Biaya Lain</span><strong>{formatRpFull(d.other_cost || 0)}</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', paddingTop: '6px', borderTop: '1px solid var(--sand-border)' }}>
            <span>Gross Margin</span>
            <strong style={{ color: margin < 0 ? 'var(--danger-ink)' : 'var(--text-main)' }}>{formatRpFull(margin)}</strong>
          </div>
        </div>

        <CostDetailSection title="Rincian Biaya Material" opening={opMap.get('MATERIAL')} rows={matSplit.active} preCutoff={matSplit.preCutoff} emptyText="Belum ada rincian biaya material." />

        <section style={{ display: 'grid', gap: '6px' }}>
          <h4 style={{ margin: 0, fontSize: 'var(--text-sm, 0.875rem)', color: 'var(--charcoal-ink)' }}>Rincian Upah Tukang</h4>
          {!opMap.get('UPAH') && upahSplit.active.length === 0 ? (
            <div style={{ fontSize: 'var(--text-xs, 0.75rem)', color: 'var(--text-muted)' }}>Belum ada rincian upah tukang.</div>
          ) : (
            <div style={{ overflowX: 'auto', border: '1px solid var(--border-soft)', borderRadius: 'var(--r-sm, 8px)' }}>
              <table style={tableBox}>
                <thead>
                  <tr>
                    <th style={thStyle}>Tanggal</th>
                    <th style={thStyle}>Nama Tukang</th>
                    <th style={thStyle}>Tipe</th>
                    <th style={thStyle}>Catatan</th>
                    <th style={{ ...thStyle, textAlign: 'right' }}>Nominal</th>
                  </tr>
                </thead>
                <tbody>
                  {opMap.get('UPAH') && (
                    <tr>
                      <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{fmtDate(opMap.get('UPAH').cutoff_date)}</td>
                      <td style={tdStyle}>—</td>
                      <td style={tdStyle}><strong>Saldo Awal (UPAH)</strong></td>
                      <td style={{ ...tdStyle, color: 'var(--text-muted)' }}>{opMap.get('UPAH').notes || '—'}</td>
                      <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}><strong>{formatRpFull(opMap.get('UPAH').amount)}</strong></td>
                    </tr>
                  )}
                  {upahSplit.active.map((u) => (
                    <tr key={u.id}>
                      <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}>{fmtDate(u.work_date)}</td>
                      <td style={tdStyle}>{u.worker_name || workerMap?.get(u.worker_id) || 'Tukang'}</td>
                      <td style={tdStyle}>{u.wage_type || '—'}</td>
                      <td style={{ ...tdStyle, color: 'var(--text-muted)' }}>{u.notes || '—'}</td>
                      <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{formatRpFull(u.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <PreCutoffList rows={upahSplit.preCutoff} renderRow={(u) => `${fmtDate(u.work_date)} · ${u.worker_name || workerMap?.get(u.worker_id) || 'Tukang'} (${u.wage_type || 'Upah'})`} />
        </section>

        {(opMap.get('EXTRA') || otherSplit.active.length > 0 || otherSplit.preCutoff.length > 0) && (
          <CostDetailSection title="Rincian Biaya Lain" opening={opMap.get('EXTRA')} rows={otherSplit.active} preCutoff={otherSplit.preCutoff} emptyText="Belum ada biaya lain." />
        )}
      </div>
    </Modal>
  )
}
