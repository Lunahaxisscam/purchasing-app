import { rgb, StandardFonts } from 'pdf-lib';
import { formatRpFull, formatRpThousands } from '../format/currency.js';
import { createLayout } from './layout.js';
import { invoiceAmounts, itemColumns, itemRows, number } from './invoiceData.js';

const theme = {
  ink: rgb(0.13, 0.15, 0.12),
  accent: rgb(0.24, 0.27, 0.21),
  tint: rgb(0.91, 0.92, 0.88),
  headerFont: StandardFonts.TimesRomanBold,
};

/** Render a Noir invoice snapshot and return its PDF bytes. Monetary inputs are full rupiah. */
export async function invoiceNoir(invoice) {
  const ref = invoice.invoice_no ?? invoice.invoice_number ?? '-';
  const pdf = await createLayout(`Noir Living | Invoice ${ref}`, theme);
  const { margin, width, white, accent, bold, display, text, rect } = pdf;
  rect(margin, pdf.y, width, 66, accent);
  text('NOIR LIVING', margin + 14, pdf.y + 13, { font: display, size: 24, color: white });
  text('INVOICE', margin + 14, pdf.y + 43, { font: bold, size: 9, color: white });
  text(ref, margin + width - 14, pdf.y + 15, { right: true, font: bold, size: 14, color: white, maxWidth: width * 0.46 });
  text(invoice.status, margin + width - 14, pdf.y + 43, { right: true, size: 9, color: white, maxWidth: width * 0.46 });
  pdf.y += 82;

  const customer = [invoice.customer_name ?? invoice.customer?.name, invoice.customer_address ?? invoice.customer?.address,
    invoice.customer_phone ?? invoice.customer?.phone].filter(Boolean).join('\n');
  const project = [invoice.project_name ?? invoice.project?.name, invoice.project_address ?? invoice.project?.address]
    .filter(Boolean).join('\n');
  pdf.paragraph(customer, { label: 'DITAGIHKAN KEPADA' });
  pdf.paragraph(project, { label: 'PROYEK' });
  if (invoice.issue_date) pdf.paragraph(`Tanggal invoice: ${invoice.issue_date}`);
  if (invoice.due_date) pdf.paragraph(`Jatuh tempo: ${invoice.due_date}`);
  pdf.y += 8;

  const { rows, subtotal } = itemRows(invoice.items ?? [], formatRpThousands);
  pdf.table(itemColumns('Rp (000)'), rows.length ? rows : [['Tidak ada item']]);
  const summary = invoiceAmounts(invoice, subtotal, formatRpThousands, 'Rp (000)');
  pdf.totals(summary.rows);

  const amountDue = invoice.amount_due ?? (['LUNAS', 'BATAL'].includes(String(invoice.status).toUpperCase())
    ? 0 : Math.max(0, summary.total - number(invoice.paid_amount)));
  pdf.ensure(60);
  rect(margin, pdf.y, width, 60, accent);
  text('Jumlah yang harus dibayar', margin + 14, pdf.y + 10, { font: bold, color: white });
  text(formatRpFull(number(amountDue)), margin + 14, pdf.y + 25, { font: display, size: 22, color: white, maxWidth: width - 28 });
  pdf.y += 76;

  const terms = invoice.terms ?? invoice.payment_schedule ?? invoice.termin ?? [];
  if (Array.isArray(terms) && terms.length) {
    pdf.table([
      { label: 'Termin', part: 0.46 },
      { label: 'Jatuh tempo', part: 0.27 },
      { label: 'Jumlah (Rp (000))', part: 0.27, right: true },
    ], terms.map((term, index) => [
      term.label ?? term.name ?? `Termin ${index + 1}`,
      term.due_date ?? term.date ?? '-',
      term.amount == null ? '-' : formatRpThousands(number(term.amount)),
    ]), { heading: 'Jadwal termin' });
  }
  if (typeof invoice.payment_terms === 'string') pdf.paragraph(invoice.payment_terms, { label: 'KETENTUAN PEMBAYARAN' });
  pdf.paragraph(invoice.notes, { label: 'CATATAN' });
  return pdf.save();
}

export default invoiceNoir;
