import { todayWib } from '../../../lib/v2/clientAuth'

export function toNum(v) {
  if (v === null || v === undefined || v === '') return 0
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const raw = String(v).trim()
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw)
  const n = Number(raw.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

export const fmtRp = (v) => { const n = Math.round(toNum(v)); return `${n < 0 ? '-' : ''}Rp${Math.abs(n).toLocaleString('id-ID')}` }

export const parseMoney = (v) => {
  const s = String(v ?? '').trim()
  if (!s) return 0
  const neg = s.startsWith('-')
  const num = Number(s.replace(/[^\d]/g, '')) || 0
  return neg ? -num : num
}

export const formatMoneyInput = (v) => {
  const raw = String(v ?? '').trim()
  if (!raw || raw === '-') return raw
  const neg = raw.startsWith('-')
  const digits = raw.replace(/[^\d]/g, '')
  return digits ? `${neg ? '-' : ''}${Number(digits).toLocaleString('id-ID')}` : (neg ? '-' : '')
}

export const parseUkuran = (v) => {
  if (v === '' || v === null || v === undefined) return 0
  const n = Number(String(v).replace(',', '.').replace(/[^\d.-]/g, ''))
  return Number.isFinite(n) ? n : 0
}

export const fmtUkuran = (u, sat) => (u === '' || u === null || u === undefined ? '—' : (sat ? `${String(u).replace('.', ',')} ${sat}` : String(u).replace('.', ',')))

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
export function fmtTgl(iso) {
  if (!iso) return '—'
  const p = String(iso).slice(0, 10).split('-')
  return p.length === 3 ? `${Number(p[2])} ${MONTHS[Number(p[1]) - 1] || p[1]} ${p[0]}` : String(iso)
}

export const normProject = (p) => ({
  ...p,
  id: p.id,
  name: p.project_name ?? p.name ?? '',
  projectId: p.project_id ?? p.projectId ?? null,
  status: String(p.status || 'ON_GOING').toUpperCase() === 'SELESAI' ? 'SELESAI' : 'ON_GOING',
  arsipManual: p.arsip_manual !== undefined ? p.arsip_manual : (p.arsipManual ?? null),
  totalManual: p.total_manual !== undefined && p.total_manual !== null && p.total_manual !== '' ? toNum(p.total_manual) : null,
})

export const normItem = (it) => ({
  ...it,
  id: it.id,
  projectId: it.upah_project_id ?? it.project_id ?? it.projectId,
  pekerjaan: it.pekerjaan || '',
  ukuran: it.ukuran === null || it.ukuran === undefined ? '' : toNum(it.ukuran),
  satuan: it.satuan ?? it.satuan_ukuran ?? it.satuanUkuran ?? '',
  hargaSatuan: toNum(it.harga_satuan ?? it.hargaSatuan),
  nominal: toNum(it.nominal ?? it.upah_rincian ?? it.upahRincian),
  catatan: it.catatan || '',
})

export const normKasbon = (k) => {
  const nominal = toNum(k.nominal ?? k.amount)
  const remaining = k.remaining !== undefined && k.remaining !== null ? toNum(k.remaining) : (k.terpotong ? 0 : nominal)
  return {
    ...k,
    id: k.id,
    tanggal: k.tanggal ? String(k.tanggal).slice(0, 10) : '',
    jenis: String(k.jenis || 'KASBON').toUpperCase() === 'PELUNASAN' ? 'PELUNASAN' : 'KASBON',
    uraian: k.uraian ?? k.deskripsi ?? '',
    metode: k.metode || '',
    nominal,
    remaining,
    terpotong: Boolean(k.terpotong),
    bukti: k.bukti || '',
    totalanId: k.totalan_id ?? k.allocated_totalan_id ?? null,
    totalanNo: k.totalan_nomor ?? k.totalan_no ?? null,
  }
}

export const normTotalan = (t) => {
  const projRows = Array.isArray(t.projects) ? t.projects : (Array.isArray(t.upah_totalan_projects) ? t.upah_totalan_projects : null)
  const kbRows = Array.isArray(t.kasbon) ? t.kasbon : (Array.isArray(t.upah_totalan_kasbon) ? t.upah_totalan_kasbon : null)
  return {
    ...t,
    id: t.id,
    no: t.nomor ?? t.no ?? '',
    tanggal: t.tanggal ? String(t.tanggal).slice(0, 10) : '',
    seq: toNum(t.seq),
    final: Boolean(t.is_final ?? t.final),
    status: t.status || 'Draf',
    projectIds: t.project_ids || t.projectIds || (projRows ? projRows.map((x) => x.upah_project_id ?? x.project_id ?? x.id) : []),
    kasbonIds: t.kasbon_ids || t.kasbonIds || (kbRows ? kbRows.map((x) => x.kasbon_record_id ?? x.kasbon_id ?? x.id) : undefined),
    projSnapshots: projRows,
    kbSnapshots: kbRows,
    pembayaranAktual: toNum(t.bayar_aktual ?? t.pembayaran_aktual ?? t.pembayaranAktual),
    openingAdjustment: toNum(t.opening_adjustment ?? t.openingAdjustment),
    carriedResidual: toNum(t.carried_residual ?? t.carriedResidual),
    residualBeforeCarry: t.residual_before_carry !== undefined ? toNum(t.residual_before_carry) : toNum(t.carried_residual ?? t.carriedResidual),
    brutoSnap: toNum(t.bruto ?? t.total_upah),
    potonganSnap: toNum(t.potongan ?? t.kasbon_dipotong),
    bersihSnap: toNum(t.bersih ?? t.hak_bersih),
    saldoSnap: toNum(t.saldo ?? t.saldo_akhir),
  }
}

export function ringkasanProyek(projects, items) {
  return projects.map((p) => {
    const rows = items.filter((it) => it.projectId === p.id)
    const sumRincian = rows.reduce((s, it) => s + toNum(it.nominal), 0)
    return { projectId: p.id, jumlahItem: rows.length, sumRincian, override: p.totalManual, total: p.totalManual !== null ? p.totalManual : sumRincian }
  })
}

export const urutkanTotalan = (totalans) => [...totalans].sort((a, b) => String(a.tanggal).localeCompare(String(b.tanggal)) || a.seq - b.seq)

export function alokasiKasbon(kasbons, totalans) {
  const perTotalan = new Map(), perKasbon = new Map()
  const byId = new Map(kasbons.map((k) => [k.id, k]))
  const urutK = [...kasbons].filter((k) => k.jenis === 'KASBON').sort((a, b) => a.tanggal.localeCompare(b.tanggal))
  for (const t of urutkanTotalan(totalans)) {
    const daftar = []
    const add = (k, mode, snapNom) => {
      if (!k || perKasbon.has(k.id)) return
      const nom = snapNom !== undefined ? snapNom : toNum(k.nominal)
      perKasbon.set(k.id, { totalanId: t.id, no: t.no, tanggal: t.tanggal, mode, isFinal: t.final })
      daftar.push({ kasbonId: k.id, tanggal: k.tanggal, deskripsi: k.uraian || 'Kasbon', nominal: nom })
    }
    if (Array.isArray(t.kbSnapshots) && t.kbSnapshots.length) {
      for (const s of t.kbSnapshots) {
        const kid = s.kasbon_record_id ?? s.kasbon_id ?? s.id
        const k = byId.get(kid) || { id: kid, tanggal: s.tanggal || '', uraian: s.uraian || 'Kasbon', nominal: 0 }
        add(k, 'pilihan', toNum(s.nominal_snapshot ?? s.nominal ?? k.nominal))
      }
    } else if (Array.isArray(t.kasbonIds)) {
      for (const id of t.kasbonIds) { const k = byId.get(id); add(k, 'pilihan', k ? k.remaining : 0) }
    } else {
      for (const k of urutK) if (k.tanggal <= t.tanggal) add(k, 'otomatis')
    }
    perTotalan.set(t.id, daftar)
  }
  return { perTotalan, perKasbon }
}

export function hitungTotalans({ projects, items, kasbons, totalans }) {
  const totals = Object.fromEntries(ringkasanProyek(projects, items).map((r) => [r.projectId, r.total]))
  const { perTotalan } = alokasiKasbon(kasbons, totalans)
  const seen = new Set()
  return urutkanTotalan(totalans).map((t) => {
    const potonganDetail = [...(perTotalan.get(t.id) || [])].sort((a, b) => a.tanggal.localeCompare(b.tanggal))
    const dup = seen.has(String(t.no).trim())
    if (t.no) seen.add(String(t.no).trim())
    if (t.final) {
      return {
        ...t, potonganDetail, totalUpah: t.brutoSnap, kasbonDipotong: t.potonganSnap,
        hakBersih: t.bersihSnap, saldoAkhir: t.saldoSnap,
        status: t.carriedResidual ? 'Selesai / Ditutup' : (t.status || 'Lunas'),
      }
    }
    const totalUpah = (t.projectIds || []).reduce((s, pid) => s + (totals[pid] || 0), 0)
    const kasbonDipotong = potonganDetail.reduce((s, x) => s + x.nominal, 0)
    const hakBersih = totalUpah - kasbonDipotong + t.openingAdjustment
    const saldoAkhir = hakBersih - t.pembayaranAktual - t.carriedResidual
    return { ...t, potonganDetail, totalUpah, kasbonDipotong, hakBersih, saldoAkhir, status: dup ? 'Nomor duplikat' : (saldoAkhir === 0 ? 'Lunas' : 'Perlu cek') }
  })
}

export const isProyekArsip = (p, lunasSet) => (p?.arsipManual === true ? true : (p?.arsipManual === false ? false : lunasSet.has(p.id)))

export function computeKpiSummary({ projects, items, kasbons, totalans, adjustments }) {
  const closedProj = new Set(totalans.filter((t) => t.final).flatMap((t) => t.projectIds || []))
  const open = projects.filter((p) => !closedProj.has(p.id) && p.arsipManual !== true)
  const pekerjaan = ringkasanProyek(open, items).reduce((s, r) => s + r.total, 0)
  const penyesuaian = adjustments.filter((a) => a.status === 'ACTIVE').reduce((s, a) => s + toNum(a.nominal), 0)
  const totalAktif = pekerjaan + penyesuaian
  const closedIds = new Set(totalans.filter((t) => t.final).map((t) => t.id))
  const { perKasbon } = alokasiKasbon(kasbons, totalans)
  const pendingK = kasbons.filter((k) => k.jenis === 'KASBON' && toNum(k.nominal) > 0 && !k.terpotong && !closedIds.has(perKasbon.get(k.id)?.totalanId))
  const kasbonBelum = pendingK.reduce((s, k) => s + (k.remaining !== undefined ? k.remaining : k.nominal), 0)
  const settlement = totalans.filter((t) => !t.final).reduce((s, t) => s + t.openingAdjustment - t.pembayaranAktual - t.carriedResidual, 0)
  return { totalAktif, kasbonBelum, sisa: totalAktif - kasbonBelum + settlement, jumlahAktif: open.length, jumlahKasbon: pendingK.length, penyesuaian }
}

const pad2 = (n) => String(n).padStart(2, '0')
const lastDayOfMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate()

export function getPeriodRange(period, refDate = todayWib()) {
  if (period === 'all' || period === 'custom') return null
  const [y, m] = String(refDate || todayWib()).slice(0, 10).split('-').map(Number)
  if (!y || !m) return null
  const endCur = `${y}-${pad2(m)}-${pad2(lastDayOfMonth(y, m))}`
  if (period === 'last_month') {
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    return { start: `${py}-${pad2(pm)}-01`, end: `${py}-${pad2(pm)}-${pad2(lastDayOfMonth(py, pm))}` }
  }
  if (period === 'year') return { start: `${y}-01-01`, end: endCur }
  if (period === 'quarter') {
    const dt = new Date(Date.UTC(y, m - 3, 1))
    return { start: `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-01`, end: endCur }
  }
  return { start: `${y}-${pad2(m)}-01`, end: endCur }
}

export function filterByPeriod(rows, period, start, end, refDate = todayWib()) {
  if (period === 'custom') {
    if (start && end && start > end) return { items: [], invalid: true }
    return { items: rows.filter((r) => r.tanggal && (!start || r.tanggal >= start) && (!end || r.tanggal <= end)), invalid: false }
  }
  if (period === 'all') return { items: rows, invalid: false }
  const range = getPeriodRange(period, refDate)
  if (!range) return { items: rows, invalid: false }
  return { items: rows.filter((r) => r.tanggal && r.tanggal >= range.start && r.tanggal <= range.end), invalid: false }
}

export function nextTotalanNo(totalans) {
  let max = 0
  for (const t of totalans) { const m = String(t.no || '').match(/(\d+)\s*$/); if (m) max = Math.max(max, parseInt(m[1], 10)) }
  return `TOT-${String(max + 1).padStart(3, '0')}`
}

export function rekapKasbonBulanan(rows) {
  const map = new Map()
  for (const k of rows) {
    if (k.jenis !== 'KASBON' || !k.tanggal) continue
    const bulan = k.tanggal.slice(0, 7)
    const cur = map.get(bulan) || { bulan, jumlah: 0, total: 0 }
    cur.jumlah += 1; cur.total += toNum(k.nominal); map.set(bulan, cur)
  }
  return [...map.values()].sort((a, b) => a.bulan.localeCompare(b.bulan))
}
