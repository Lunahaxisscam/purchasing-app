import { rgb, StandardFonts } from 'pdf-lib';
import { formatRpFull } from '../format/currency.js';
import { createLayout } from './layout.js';

const theme = {
  ink: rgb(0.13, 0.15, 0.12),
  accent: rgb(0.24, 0.27, 0.21),
  tint: rgb(0.91, 0.92, 0.88),
  headerFont: StandardFonts.HelveticaBold,
};
const muted = rgb(0.42, 0.45, 0.40);

const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function formatDateId(value) {
  if (!value) {
    const now = new Date();
    const wib = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(now);
    return formatDateId(wib);
  }
  const iso = String(value).slice(0, 10);
  const parts = iso.split('-');
  if (parts.length === 3 && /^\d{4}$/.test(parts[0])) {
    return `${Number(parts[2])} ${MONTHS_ID[Number(parts[1]) - 1] || parts[1]} ${parts[0]}`;
  }
  return String(value);
}

function formatUkuran(ukuran, satuan) {
  if (ukuran === '' || ukuran === null || ukuran === undefined) return '-';
  const num = String(ukuran).replace('.', ',');
  return satuan ? `${num} ${satuan}` : num;
}

function sanitizePart(value, fallback) {
  const cleaned = String(value || '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

export function buildUpahRincianFilename(workerName, projectName) {
  return `Rincian-Upah-${sanitizePart(workerName, 'Tukang')}-${sanitizePart(projectName, 'Proyek')}.pdf`;
}

function resolveStatusLabel(project, { locked, arsip } = {}) {
  if (locked) return 'Terkunci';
  if (arsip || project?.arsipManual === true || project?.arsip_manual === true) return 'Arsip';
  if (String(project?.status || '').toUpperCase() === 'SELESAI') return 'Selesai';
  return 'On Going';
}

function resolveMasterLabel(masterProject) {
  if (!masterProject) return '-';
  const code = masterProject.code ? `[${masterProject.code}] ` : '';
  return `${code}${masterProject.name || '-'}`;
}

export async function buildUpahRincianPdfBytes({
  workerName,
  project,
  masterProject,
  rows = [],
  summary = {},
  printedDate,
  locked = false,
  arsip = false,
}) {
  const projectName = project?.name ?? project?.project_name ?? '-';
  const workerLabel = workerName || 'Tukang';
  const dateLabel = formatDateId(printedDate);
  const pdf = await createLayout(`Noir Living | Rincian Upah - ${projectName}`, theme);
  const { margin, width, white, accent, bold, text, rect, rule } = pdf;

  rect(margin, pdf.y, width, 54, accent);
  text('NOIR LIVING - RINCIAN UPAH PEKERJAAN', margin + 12, pdf.y + 11, { font: bold, size: 13, color: white, maxWidth: width * 0.68 });
  text('Interior Design & Build', margin + 12, pdf.y + 31, { size: 9, color: white });
  text(`Dicetak: ${dateLabel}`, margin + width - 12, pdf.y + 13, { right: true, size: 9, color: white, maxWidth: width * 0.3 });
  pdf.y += 68;

  const infoRows = [
    ['Tukang / Subkon', workerLabel],
    ['Pekerjaan', projectName],
    ['Master Project', resolveMasterLabel(masterProject)],
    ['Status', resolveStatusLabel(project, { locked, arsip })],
  ];
  for (const [label, value] of infoRows) {
    text(label, margin, pdf.y, { font: bold, size: 9, color: accent, maxWidth: 115 });
    text(`: ${value}`, margin + 118, pdf.y, { size: 9, maxWidth: width - 118 });
    pdf.y += 16;
  }
  rule(pdf.y + 2);
  pdf.y += 14;

  const columns = [
    { label: 'No.', part: 0.06 },
    { label: 'Pekerjaan', part: 0.27 },
    { label: 'Ukuran', part: 0.13, right: true },
    { label: 'Harga Satuan', part: 0.16, right: true },
    { label: 'Upah Rincian', part: 0.17, right: true },
    { label: 'Catatan', part: 0.21, size: 7.5, color: muted },
  ];
  const tableRows = rows.length
    ? rows.map((it, idx) => [
        String(idx + 1),
        it.pekerjaan || '-',
        formatUkuran(it.ukuran, it.satuan),
        formatRpFull(it.hargaSatuan ?? it.harga_satuan ?? 0),
        formatRpFull(it.nominal ?? it.upah_rincian ?? 0),
        it.catatan || '-',
      ])
    : [['-', 'Belum ada rincian upah', '-', '-', '-', '-']];
  pdf.table(columns, tableRows);

  const computedSum = rows.reduce((acc, it) => acc + Number(it.nominal ?? it.upah_rincian ?? 0), 0);
  const sumItems = summary?.sumItems ?? summary?.sumRincian ?? computedSum;
  const rawManual = project?.totalManual !== undefined ? project.totalManual : project?.total_manual;
  const hasManual = rawManual !== null && rawManual !== undefined && rawManual !== '';
  const finalTotal = summary?.total ?? (hasManual ? Number(rawManual) : sumItems);

  const totalRows = [[`Total Rincian (${rows.length} baris)`, formatRpFull(sumItems)]];
  if (hasManual) {
    totalRows.push(['Total Manual (Override)', formatRpFull(rawManual)]);
    totalRows.push(['Total Upah Dipakai', formatRpFull(finalTotal)]);
  } else {
    totalRows.push(['Total Upah', formatRpFull(finalTotal)]);
  }
  pdf.totals(totalRows);

  pdf.ensure(84);
  pdf.y += 8;
  const leftX = margin + 24;
  const rightX = margin + width - 154;
  text('Penerima,', leftX, pdf.y, { font: bold, size: 9 });
  text('Disetujui,', rightX, pdf.y, { font: bold, size: 9 });
  pdf.y += 48;
  rect(leftX, pdf.y, 130, 0.6, theme.ink);
  rect(rightX, pdf.y, 130, 0.6, theme.ink);
  pdf.y += 6;
  text(workerLabel, leftX, pdf.y, { font: bold, size: 9, maxWidth: 130 });
  text('Noir Living', rightX, pdf.y, { font: bold, size: 9, maxWidth: 130 });

  return pdf.save();
}

export async function downloadUpahRincianPdf(params) {
  const bytes = await buildUpahRincianPdfBytes(params);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = buildUpahRincianFilename(params.workerName, params.project?.name ?? params.project?.project_name);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
