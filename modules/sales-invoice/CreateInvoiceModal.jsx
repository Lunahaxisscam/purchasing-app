// ============================================================
// modules/sales-invoice/CreateInvoiceModal.jsx
// ============================================================
// Modal pembuatan Sales Invoice.
//
// PERUBAHAN KONTRAK (S4, temuan review Brooklyn):
//   * Form ini HANYA membuat DRAFT. Tidak ada lagi nomor invoice yang
//     dikarang di klien, tidak ada lagi "langsung TERKIRIM" — dulu invoice
//     lahir dengan status TERKIRIM padahal belum pernah dikirim ke siapa pun.
//   * Nomor proyek TIDAK lagi di-insert ke `projects` dari browser sebelum
//     invoice tersimpan. Urutan sekarang: simpan draf → terbitkan (server
//     mengalokasikan nomor invoice, lalu nomor proyek). Bila invoice gagal,
//     tidak ada nomor proyek yatim.
//   * Nomor proyek di form hanya SARAN (advisory); server selalu memeriksa
//     ulang keunikan & bisa menolak dengan kode 409 + saran nomor berikutnya.
//   * Semua panggilan lewat apiClient (membawa JWT + Idempotency-Key).
// ============================================================

import React, { useState, useEffect, useMemo } from 'react'
import { createDraftInvoice, issueInvoice, makeIdempotencyKey } from './apiClient'
import {
  LIMITS,
  isProjectCodeTaken,
  nextNumericProjectCode
} from './contract.js'
import {
  DEFAULT_TERM_PERCENTS,
  recalcTerms,
  validateTermSum,
  formatTermsForPayload,
  formatAmount,
  parseAmount,
  PAYMENT_TERMS_LIMIT
} from './paymentSchedule.js'

export default function CreateInvoiceModal({
  isOpen,
  onClose,
  onSaved,
  projects = [],
  existingInvoices = [],
  say,
  token
}) {
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [projectAddress, setProjectAddress] = useState('')
  const [rabReff, setRabReff] = useState('')
  const [projectName, setProjectName] = useState('')

  const [issueDate, setIssueDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [nominal, setNominal] = useState('')
  const [includeTax, setIncludeTax] = useState(false)
  // Tarif PPN TIDAK default 11%: kosong sampai admin mengisinya.
  const [taxRate, setTaxRate] = useState('')
  // Catatan & termin dikosongkan: server/UI TIDAK mengarang default termin
  // atau PPN. Admin mengisi sendiri bila memang ada kesepakatan.
  const [notes, setNotes] = useState('')
  const [paymentTerms, setPaymentTerms] = useState('')
  // Termin: 3 baris default (50/40/10). `terms` adalah SATU-SATUNYA sumber
  // kebenaran; teks `paymentTerms` di bawah adalah output untuk dikirim.
  const [termPercents, setTermPercents] = useState(DEFAULT_TERM_PERCENTS)
  const [termAmounts, setTermAmounts] = useState(['', '', ''])

  const [projectOption, setProjectOption] = useState('new') // 'new' | 'existing' | 'none'
  const [newProjectCode, setNewProjectCode] = useState('')
  const [selectedProjectId, setSelectedProjectId] = useState('')

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Satu kunci idempotensi per pembukaan modal: retry manual memakai kunci
  // yang sama sehingga tidak pernah menghasilkan dua invoice.
  const [draftKey, setDraftKey] = useState('')

  useEffect(() => {
    if (!isOpen) return
    // Tanggal TIDAK diisi otomatis: dokumen yang menagih klien harus memakai
    // tanggal yang benar-benar dipilih admin (temuan review Brooklyn).
    setIssueDate('')
    setDueDate('')
    setNewProjectCode(nextNumericProjectCode(projects))
    setTermPercents(DEFAULT_TERM_PERCENTS)
    setTermAmounts(['', '', ''])
    setError('')
    setNotice('')
    setSaving(false)
    setDraftKey(makeIdempotencyKey('si-draft'))
  }, [isOpen, projects])

  const suggestion = useMemo(() => nextNumericProjectCode(projects), [projects])
  const cleanCode = String(newProjectCode || '').trim()
  const isDuplicateProjectCode = projectOption === 'new' && cleanCode
    ? isProjectCodeTaken(projects, cleanCode)
    : false

  const rawNominal = parseFloat(nominal) || 0
  const taxRateNum = parseFloat(taxRate) || 0
  const taxAmount = includeTax ? Math.round(rawNominal * (taxRateNum / 100)) : 0
  const grandTotal = rawNominal + taxAmount

  // Termin: hitung ulang saat grandTotal berubah, TANPA menimpa nominal
  // yang sudah diisi manual. Term terakhir selalu menampung sisa agar
  // sum(termin) === grandTotal.
  const termRows = useMemo(
    () => recalcTerms(grandTotal, termPercents.map((p, i) => ({ percent: p, amount: termAmounts[i] ?? '' }))),
    [grandTotal, termPercents, termAmounts]
  )
  const termSum = termRows.reduce((acc, t) => acc + parseAmount(t.amount), 0)
  const termsValid = validateTermSum(grandTotal, termRows).ok
  // Teks siap kirim ke kolom payment_terms (max 120 char).
  const termsPayload = useMemo(() => formatTermsForPayload(termRows), [termRows])

  if (!isOpen) return null

  function buildPayload() {
    return {
      customer_name: customerName.trim(),
      customer_phone: customerPhone.trim(),
      project_address: projectAddress.trim(),
      project_name: projectName.trim(),
      rab_reff: rabReff.trim(),
      nominal: rawNominal,
      tax_rate: includeTax ? taxRateNum : 0,
      notes: notes.trim(),
      // Termin dikirim sebagai ringkasan terstruktur (persen + nominal).
      // Nominal dihitung dari grand_total LOKAL; server tetap memvalidasi
      // ulang — klien tidak dipercaya sebagai sumber angka.
      payment_terms: termsPayload || String(paymentTerms || '').trim(),
      issue_date: issueDate,
      due_date: dueDate,
      // status TIDAK dikirim: draf selalu DRAFT (server menolak status lain)
      project_intent: {
        mode: projectOption,
        code: projectOption === 'new' ? cleanCode : '',
        project_id: projectOption === 'existing' ? selectedProjectId : ''
      }
    }
  }

  function validate() {
    if (!customerName.trim()) return 'Nama customer (CRM) wajib diisi.'
    if (rawNominal <= 0) return 'Nominal tagihan harus lebih besar dari 0.'
    if (!issueDate) return 'Tanggal terbit wajib diisi.'
    if (projectOption === 'new') {
      if (!cleanCode) return 'Nomor / kode proyek baru wajib diisi.'
      if (isDuplicateProjectCode) {
        return `Kode proyek "${cleanCode}" sudah dipakai di Master Project. Nomor berikutnya yang tersedia: ${suggestion}.`
      }
    }
    if (projectOption === 'existing' && !selectedProjectId) return 'Pilih proyek existing yang akan ditautkan.'
    if (rawNominal > 0 && !termsValid) {
      const diff = termSum - grandTotal
      return `Jumlah termin (Rp ${formatAmount(termSum)}) ${diff > 0 ? 'lebih besar' : 'lebih kecil'} dari total tagihan (Rp ${formatAmount(grandTotal)}). Perbaiki nominal termin.`
    }
    return ''
  }

  async function handleSaveDraft(e) {
    e.preventDefault()
    if (saving) return
    setError('')
    setNotice('')
    const invalid = validate()
    if (invalid) { setError(invalid); return }

    setSaving(true)
    try {
      const json = await createDraftInvoice(buildPayload(), { token, idempotencyKey: draftKey })
      const inv = json.invoice
      if (onSaved) onSaved(inv)
      if (say) say(`✓ Draf invoice ${inv.id} tersimpan${json.replayed ? ' (permintaan ulang, tidak ada duplikat)' : ''}.`)
      setNotice(
        `Draf tersimpan. Belum ada nomor invoice dan belum ada nomor proyek — keduanya dialokasikan saat Anda menekan "Terbitkan".` +
        (json.replayed ? ' Permintaan identik sebelumnya sudah tersimpan; tidak ada duplikat.' : '')
      )
      setDraftKey(makeIdempotencyKey('si-draft'))
    } catch (err) {
      setError(err.message || 'Gagal menyimpan draf invoice.')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveAndIssue(e) {
    e.preventDefault()
    if (saving) return
    setError('')
    setNotice('')
    const invalid = validate()
    if (invalid) { setError(invalid); return }

    setSaving(true)
    try {
      // 1) Simpan draf (idempoten).
      const created = await createDraftInvoice(buildPayload(), { token, idempotencyKey: draftKey })
      const draft = created.invoice

      // 2) Terbitkan. Server mengalokasikan nomor invoice; nomor proyek baru
      //    diterbitkan SETELAH invoice tersimpan.
      const issued = await issueInvoice(draft.id, { token })
      const inv = issued.invoice
      if (onSaved) onSaved(inv)
      const warn = (issued.warnings || []).join(' ')
      if (say) {
        say(
          `✓ Invoice ${inv.invoice_no} diterbitkan` +
          (inv.project_issued && inv.project_code ? ` & proyek [${inv.project_code}] terdaftar.` : '.') +
          (warn ? ' ' + warn : '')
        )
      }
      setDraftKey(makeIdempotencyKey('si-draft'))
      onClose()
    } catch (err) {
      setError(
        (err.message || 'Gagal menerbitkan invoice.') +
        (err.extra && err.extra.suggested_code ? ` Nomor proyek berikutnya yang tersedia: ${err.extra.suggested_code}.` : '')
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="si-modal-overlay">
      <div className="si-modal-card">
        <div className="si-modal-head">
          <div>
            <h3>🧾 Buat Invoice Penjualan (draf)</h3>
            <p>Draf disimpan dulu. Nomor invoice &amp; nomor proyek diterbitkan saat Anda menekan Terbitkan.</p>
          </div>
          <button type="button" className="si-modal-close" onClick={onClose} disabled={saving}>✕</button>
        </div>

        <form onSubmit={handleSaveAndIssue}>
          <div className="si-modal-body">
            {error && <div className="si-modal-err">⚠️ {error}</div>}
            {notice && <div className="si-modal-note">{notice}</div>}

            {/* SEKSI 1 */}
            <div className="si-form-section">
              <div className="si-sec-title">
                <span className="si-sec-num">1</span>
                <span>Customer CRM &amp; Referensi Penawaran RAB</span>
              </div>

              <div className="si-grid-2">
                <div className="si-field">
                  <label>Nama Customer / Klien (CRM) *</label>
                  <input
                    type="text"
                    required
                    maxLength={LIMITS.customer_name}
                    placeholder="Contoh: Ibu Jessica / PT Maju Sentosa"
                    value={customerName}
                    onChange={e => setCustomerName(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div className="si-field">
                  <label>No. Kontak / WhatsApp</label>
                  <input
                    type="text"
                    maxLength={LIMITS.customer_phone}
                    placeholder="0812-xxxx-xxxx"
                    value={customerPhone}
                    onChange={e => setCustomerPhone(e.target.value)}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="si-grid-2">
                <div className="si-field">
                  <label>Ref. Penawaran RAB / BOQ Disetujui</label>
                  <input
                    type="text"
                    maxLength={LIMITS.rab_reff}
                    placeholder="Contoh: BOQ-001 / RAB-Verdi-02"
                    value={rabReff}
                    onChange={e => setRabReff(e.target.value)}
                    disabled={saving}
                  />
                  <small>Kosongkan bila belum ada — jangan mengarang nomor referensi.</small>
                </div>
                <div className="si-field">
                  <label>Nama / Judul Pekerjaan</label>
                  <input
                    type="text"
                    maxLength={LIMITS.project_name}
                    placeholder="Contoh: Fit-Out Interior Master Bedroom"
                    value={projectName}
                    onChange={e => setProjectName(e.target.value)}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="si-field">
                <label>Lokasi / Alamat Proyek</label>
                <input
                  type="text"
                  maxLength={LIMITS.project_address}
                  placeholder="Contoh: Cluster Verdi Barat No. 8, Gading Serpong"
                  value={projectAddress}
                  onChange={e => setProjectAddress(e.target.value)}
                  disabled={saving}
                />
              </div>
            </div>

            {/* SEKSI 2 */}
            <div className="si-form-section si-sec-highlight">
              <div className="si-sec-title">
                <span className="si-sec-num">2</span>
                <span>Nomor Proyek (diterbitkan saat invoice terbit)</span>
              </div>
              <p className="si-sec-hint">
                💡 Nomor proyek baru baru didaftarkan ke Master Project <b>setelah</b> invoice berhasil
                tersimpan. Jadi tidak ada nomor proyek yang terpakai untuk invoice yang gagal.
              </p>

              <div className="si-proj-options">
                <label className="si-radio-opt">
                  <input
                    type="radio"
                    name="projectOption"
                    value="new"
                    checked={projectOption === 'new'}
                    onChange={() => setProjectOption('new')}
                    disabled={saving}
                  />
                  <span><b>✨ Terbitkan nomor proyek baru</b> saat invoice terbit</span>
                </label>
                <label className="si-radio-opt">
                  <input
                    type="radio"
                    name="projectOption"
                    value="existing"
                    checked={projectOption === 'existing'}
                    onChange={() => setProjectOption('existing')}
                    disabled={saving}
                  />
                  <span><b>🔗 Tautkan ke proyek existing</b> (termin lanjutan)</span>
                </label>
                <label className="si-radio-opt">
                  <input
                    type="radio"
                    name="projectOption"
                    value="none"
                    checked={projectOption === 'none'}
                    onChange={() => setProjectOption('none')}
                    disabled={saving}
                  />
                  <span><b>⚪ Tanpa nomor proyek</b> (invoice umum)</span>
                </label>
              </div>

              {projectOption === 'new' && (
                <div className="si-new-proj-box">
                  <div className="si-field">
                    <label>Usulan Nomor Proyek (bisa diubah) *</label>
                    <div className="si-code-input-wrap">
                      <input
                        type="text"
                        maxLength={LIMITS.project_code}
                        value={newProjectCode}
                        onChange={e => setNewProjectCode(e.target.value)}
                        placeholder={suggestion}
                        className={isDuplicateProjectCode ? 'input-error' : ''}
                        disabled={saving}
                      />
                      <span className="si-code-status">
                        {isDuplicateProjectCode ? (
                          <span style={{ color: 'var(--danger-ink)' }}>❌ sudah dipakai</span>
                        ) : cleanCode ? (
                          <span style={{ color: 'var(--ok-ink)' }}>✓ tampak tersedia</span>
                        ) : null}
                      </span>
                    </div>
                    <small>
                      Hanya usulan dari data proyek yang sedang dimuat. Server memeriksa ulang keunikan
                      dan dapat menolak (409) bila nomor ini ternyata sudah dipakai.
                    </small>
                  </div>
                </div>
              )}

              {projectOption === 'existing' && (
                <div className="si-new-proj-box">
                  <div className="si-field">
                    <label>Pilih Proyek Aktif dari Master Project</label>
                    <select
                      value={selectedProjectId}
                      onChange={e => setSelectedProjectId(e.target.value)}
                      disabled={saving}
                    >
                      <option value="">-- Pilih Proyek --</option>
                      {projects.map(p => (
                        <option key={p.id} value={p.id}>
                          [{p.kode ?? p.code ?? '-'}] {p.name} ({p.status})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* SEKSI 3 */}
            <div className="si-form-section">
              <div className="si-sec-title">
                <span className="si-sec-num">3</span>
                <span>Rincian Nilai Tagihan</span>
              </div>

              <div className="si-grid-3">
                <div className="si-field">
                  <label>Nomor Dokumen Invoice</label>
                  <input type="text" value="(otomatis saat terbit)" readOnly disabled />
                  <small>Dialokasikan server saat terbit, mengikuti format Buku (Obsidian): NL&lt;yymm&gt;&lt;urut 3 digit&gt;, urut reset tiap tahun.</small>
                </div>
                <div className="si-field">
                  <label>Tanggal Diterbitkan</label>
                  <input
                    type="date"
                    required
                    value={issueDate}
                    onChange={e => setIssueDate(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div className="si-field">
                  <label>Jatuh Tempo</label>
                  <input
                    type="date"
                    value={dueDate}
                    onChange={e => setDueDate(e.target.value)}
                    disabled={saving}
                  />
                </div>
              </div>

              <div className="si-grid-2">
                <div className="si-field">
                  <label>Nominal Tagihan (IDR) *</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    required
                    placeholder="Contoh: 85000000"
                    value={nominal}
                    onChange={e => setNominal(e.target.value)}
                    disabled={saving}
                  />
                </div>
                <div className="si-field">
                  <label>Pengaturan PPN</label>
                  <div className="si-tax-toggle">
                    <label>
                      <input
                        type="checkbox"
                        checked={includeTax}
                        onChange={e => setIncludeTax(e.target.checked)}
                        disabled={saving}
                      />
                      <span>Tambah PPN</span>
                    </label>
                    {includeTax && (
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        style={{ width: 90, marginLeft: 8 }}
                        placeholder="tarif %"
                        value={taxRate}
                        onChange={e => setTaxRate(e.target.value)}
                        disabled={saving}
                      />
                    )}
                  </div>
                  <small>Tarif PPN tidak diasumsikan: isi sendiri bila memang dipungut.</small>
                </div>
              </div>

              <div className="si-calc-summary">
                <div className="si-calc-row">
                  <span>Subtotal Nilai:</span>
                  <b>Rp {rawNominal.toLocaleString('id-ID')}</b>
                </div>
                {includeTax && (
                  <div className="si-calc-row">
                    <span>PPN {taxRateNum}%:</span>
                    <b>Rp {taxAmount.toLocaleString('id-ID')}</b>
                  </div>
                )}
                <div className="si-calc-row si-calc-grand">
                  <span>TOTAL TAGIHAN KLIEN:</span>
                  <span className="si-grand-badge">Rp {grandTotal.toLocaleString('id-ID')}</span>
                </div>
                <div className="si-calc-row" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  Total dihitung ulang di server; angka kiriman klien tidak dipercaya.
                </div>
              </div>

              <div className="si-field" style={{ marginTop: '12px' }}>
                <label>Catatan / Instruksi Pembayaran Klien</label>
                <textarea
                  rows="2"
                  maxLength={LIMITS.notes}
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Catatan termin pembayaran..."
                  disabled={saving}
                />
              </div>

              <div className="si-field">
                <label>Termin / Skema Pembayaran (opsional)</label>
                <input
                  type="text"
                  maxLength={LIMITS.payment_terms}
                  value={paymentTerms}
                  onChange={e => setPaymentTerms(e.target.value)}
                  placeholder="Kosongkan bila belum ada kesepakatan termin"
                  disabled={saving}
                />
                <small>Tidak diisi otomatis: termin hanya dicetak bila admin mengisinya.</small>
              </div>
              <div className="si-field" style={{ marginTop: '14px' }}>
                <div className="si-terms-head">
                  <label>Jadwal Termin</label>
                  <span className="si-terms-sum">Jumlah termin: Rp {formatAmount(termSum)}</span>
                </div>
                <p className="si-terms-hint">
                  Nominal dihitung otomatis dari total tagihan. Term terakhir selalu menampung sisa pembulatan
                  sehingga jumlah termin tepat sama dengan total tagihan. Nominal yang Anda ubah sendiri tidak akan ditimpa.
                </p>
                <div className="si-terms-grid si-terms-head-row">
                  <span>Termin</span>
                  <span>Persen</span>
                  <span>Nominal (IDR)</span>
                </div>
                {termRows.map((t, i) => (
                  <div className="si-terms-grid si-terms-row" key={i}>
                    <span className="si-terms-label">{t.label}</span>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={termPercents[i]}
                      onChange={e => {
                        const next = [...termPercents]
                        next[i] = e.target.value === '' ? '' : parseFloat(e.target.value)
                        setTermPercents(next)
                      }}
                      disabled={saving}
                      className={termsValid ? '' : 'input-error'}
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder={t.isAuto ? 'otomatis (sisa)' : ''}
                      value={termAmounts[i] ?? ''}
                      onChange={e => {
                        const next = [...termAmounts]
                        next[i] = e.target.value
                        setTermAmounts(next)
                      }}
                      disabled={saving}
                      className={termsValid ? '' : 'input-error'}
                    />
                  </div>
                ))}
                <div className={`si-terms-check ${termsValid ? 'ok' : 'bad'}`}>
                  {termsValid
                    ? `✓ Jumlah termin sama dengan total tagihan (Rp ${formatAmount(grandTotal)}).`
                    : `✗ Jumlah termin Rp ${formatAmount(termSum)} — selisih Rp ${formatAmount(Math.abs(termSum - grandTotal))} dari total tagihan Rp ${formatAmount(grandTotal)}. Simpan ditolak sampai cocok.`}
                </div>
                <small>
                  Ringkasan yang akan dicetak: <b>{termsPayload || '—'}</b>
                  {termsPayload.length > PAYMENT_TERMS_LIMIT - 10 && ` (${termsPayload.length}/${PAYMENT_TERMS_LIMIT} karakter)`}
                </small>
              </div>
            </div>
          </div>

          <div className="si-modal-foot">
            <button type="button" className="si-btn-cancel" onClick={onClose} disabled={saving}>
              Batal
            </button>
            <button type="button" className="si-btn-draft" onClick={handleSaveDraft} disabled={saving}>
              {saving ? '⏳ Memproses…' : '💾 Simpan Draf'}
            </button>
            <button type="submit" className="si-btn-submit" disabled={saving || isDuplicateProjectCode}>
              {saving ? '⏳ Memproses…' : '✓ Simpan & Terbitkan'}
            </button>
          </div>
        </form>
      </div>

      <style>{`
        .si-modal-overlay {
          position: fixed; inset: 0; background: rgba(15, 23, 42, 0.65);
          display: flex; align-items: center; justify-content: center;
          z-index: 1000; padding: 16px; backdrop-filter: blur(4px);
        }
        .si-modal-card {
          background: var(--card-bg); width: 100%; max-width: 760px;
          max-height: 92vh; border-radius: 14px; display: flex; flex-direction: column;
          box-shadow: var(--shadow-modal); overflow: hidden;
          border: 1px solid var(--border-subtle);
        }
        .si-modal-head {
          padding: 16px 20px; background: var(--bg-app); border-bottom: 1px solid var(--border-subtle);
          display: flex; align-items: center; justify-content: space-between;
        }
        .si-modal-head h3 { margin: 0; font-size: 16px; color: var(--text-main); font-weight: 700; }
        .si-modal-head p { margin: 3px 0 0; font-size: 12px; color: var(--text-muted); }
        .si-modal-close {
          background: none; border: none; font-size: 18px; color: var(--text-muted);
          cursor: pointer; padding: 4px 8px; border-radius: 4px;
        }
        .si-modal-close:hover { background: var(--surface-subtle); color: var(--text-main); }
        .si-modal-body { padding: 18px 22px; overflow-y: auto; flex: 1; }
        .si-modal-err {
          background: var(--danger-tint); color: var(--danger-ink); padding: 10px 14px;
          border-radius: 8px; font-size: 12.5px; margin-bottom: 16px;
          border: 1px solid var(--danger-border);
        }
        .si-modal-note {
          background: var(--ok-tint); color: var(--ok-ink); padding: 10px 14px;
          border-radius: 8px; font-size: 12px; margin-bottom: 16px;
          border: 1px solid var(--ok-border); line-height: 1.5;
        }
        .si-form-section {
          background: var(--bg-app); border: 1px solid var(--border-subtle);
          border-radius: 10px; padding: 14px 16px; margin-bottom: 16px;
        }
        .si-sec-highlight { background: var(--sand-soft); border-color: var(--sand-border); }
        .si-sec-title {
          display: flex; align-items: center; gap: 8px;
          font-size: 13.5px; font-weight: 700; color: var(--text-main); margin-bottom: 10px;
        }
        .si-sec-num {
          background: var(--primary); color: var(--on-dark); width: 20px; height: 20px;
          border-radius: 50%; display: grid; place-items: center; font-size: 11px;
        }
        .si-sec-hint { font-size: 11.5px; color: var(--text-muted); margin: 0 0 12px; line-height: 1.5; }
        .si-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .si-grid-3 { display: grid; grid-template-columns: 1.2fr 1fr 1fr; gap: 12px; }
        .si-field { margin-bottom: 10px; }
        .si-field label {
          display: block; font-size: 11.5px; font-weight: 600;
          color: var(--text-secondary); margin-bottom: 5px;
        }
        .si-field input, .si-field select, .si-field textarea {
          width: 100%; border: 1px solid var(--border-strong); border-radius: 6px;
          padding: 7px 10px; font-size: 12.5px; color: var(--text-main);
          background: var(--card-bg); font-family: inherit;
        }
        .si-field input:focus, .si-field select:focus, .si-field textarea:focus {
          border-color: var(--primary); outline: none; box-shadow: 0 0 0 2px rgba(15, 23, 42, 0.12);
        }
        .si-field input.input-error { border-color: var(--danger); background: var(--danger-tint); }
        .si-field small { display: block; font-size: 11px; color: var(--text-muted); margin-top: 4px; }
        .si-proj-options { display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px; }
        .si-radio-opt {
          display: flex; align-items: center; gap: 8px; font-size: 12.5px;
          color: var(--text-secondary); cursor: pointer; padding: 6px 10px; border-radius: 6px;
          background: var(--card-bg); border: 1px solid var(--border-subtle);
        }
        .si-radio-opt:hover { background: var(--surface-subtle); }
        .si-new-proj-box {
          background: var(--card-bg); border: 1px dashed var(--border-strong);
          padding: 12px 14px; border-radius: 8px;
        }
        .si-code-input-wrap { display: flex; align-items: center; gap: 12px; }
        .si-code-input-wrap input { width: 140px; font-weight: bold; font-size: 14px; }
        .si-code-status { font-size: 12px; font-weight: 600; }
        .si-tax-toggle { padding-top: 8px; }
        .si-tax-toggle label {
          display: flex; align-items: center; gap: 8px; cursor: pointer;
          font-weight: normal; font-size: 12.5px;
        }
        .si-calc-summary {
          background: var(--surface-subtle); border: 1px solid var(--border-subtle);
          border-radius: 8px; padding: 10px 14px; margin-top: 6px;
        }
        .si-calc-row {
          display: flex; justify-content: space-between; align-items: center;
          font-size: 12px; color: var(--text-body); padding: 3px 0;
        }
        .si-calc-grand {
          margin-top: 6px; padding-top: 6px; border-top: 1px dashed var(--border-strong);
          font-weight: 700; color: var(--text-main);
        }
        .si-grand-badge { font-size: 14px; color: var(--ok-ink); font-weight: 800; }
        .si-terms-head {
          display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
        }
        .si-terms-head label { display: block; font-size: 11.5px; font-weight: 600; color: var(--text-secondary); }
        .si-terms-sum { font-size: 12px; font-weight: 700; color: var(--ok-ink); }
        .si-terms-hint { font-size: 11px; color: var(--text-muted); margin: 4px 0 10px; line-height: 1.5; }
        .si-terms-grid {
          display: grid; grid-template-columns: 70px 90px 1fr; gap: 10px;
          align-items: center; margin-bottom: 6px;
        }
        .si-terms-head-row { font-size: 10.5px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; }
        .si-terms-label { font-size: 12px; color: var(--text-main); font-weight: 600; }
        .si-terms-row input { width: 100%; }
        .si-terms-check {
          font-size: 11.5px; padding: 7px 10px; border-radius: 6px; margin-top: 4px;
          border: 1px solid transparent;
        }
        .si-terms-check.ok { background: var(--ok-tint); color: var(--ok-ink); border-color: var(--ok-border); }
        .si-terms-check.bad { background: var(--danger-tint); color: var(--danger-ink); border-color: var(--danger-border); }
        .si-modal-foot {
          padding: 14px 20px; background: var(--bg-app); border-top: 1px solid var(--border-subtle);
          display: flex; justify-content: flex-end; gap: 10px;
        }
        .si-btn-cancel {
          background: var(--card-bg); border: 1px solid var(--border-strong); color: var(--text-body);
          padding: 7px 14px; border-radius: 6px; font-size: 12.5px; cursor: pointer;
        }
        .si-btn-cancel:hover { background: var(--surface-subtle); color: var(--text-main); }
        .si-btn-draft {
          background: var(--card-bg); border: 1px solid var(--primary); color: var(--primary);
          padding: 7px 14px; border-radius: 6px; font-size: 12.5px;
          font-weight: 600; cursor: pointer;
        }
        .si-btn-draft:hover { background: var(--surface-subtle); }
        .si-btn-submit {
          background: var(--primary); border: 1px solid var(--primary); color: var(--on-dark);
          padding: 7px 18px; border-radius: 6px; font-size: 12.5px; font-weight: 600;
          cursor: pointer; transition: background-color 0.15s, border-color 0.15s, box-shadow 0.15s;
        }
        .si-btn-submit:hover { background: var(--primary-hover); box-shadow: var(--shadow-sm); }
        .si-btn-submit:disabled, .si-btn-draft:disabled { opacity: 0.55; cursor: not-allowed; }
      `}</style>
    </div>
  )
}
