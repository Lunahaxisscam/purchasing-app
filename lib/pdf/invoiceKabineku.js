import { rgb } from 'pdf-lib';
import { formatRpFull } from '../format/currency.js';
import { createLayout } from './layout.js';
import { invoiceAmounts, itemColumns, itemRows, number } from './invoiceData.js';

const theme = {
  ink: rgb(0.13, 0.16, 0.21),
  accent: rgb(0.29, 0.38, 0.17),
  tint: rgb(1, 0.97, 0.88),
};
const yellow = rgb(0.97, 0.72, 0.06);
const green = rgb(0.49, 0.65, 0.31);

/** Render a Kabineku invoice snapshot and return its PDF bytes. Monetary inputs are full rupiah. */
export async function invoiceKabineku(invoice) {
  const ref = invoice.invoice_no ?? invoice.invoice_number ?? '-';
  const pdf = await createLayout(`Kabineku | Invoice ${ref}`, theme);
  const { margin, width, bold, text, rect } = pdf;
  rect(margin, pdf.y, width, 5, yellow);
  rect(margin, pdf.y + 18, 29, 29, yellow);
  rect(margin + 33, pdf.y + 18, 29, 29, green);
  text('KA', margin + 5, pdf.y + 24, { font: bold, size: 14 });
  text('BI', margin + 41, pdf.y + 24, { font: bold, size: 14 });
  text('Kabineku', margin + 72, pdf.y + 20, { font: bold, size: 22 });
  text('INVOICE', margin + width, pdf.y + 20, { right: true, font: bold, size: 18 });
  text(`No. ${ref}`, margin + width, pdf.y + 42, { right: true, size: 10, maxWidth: width * 0.48 });
  pdf.y += 70;

  const customer = [invoice.customer_name ?? invoice.customer?.name, invoice.customer_address ?? invoice.customer?.address,
    invoice.customer_phone ?? invoice.customer?.phone].filter(Boolean).join('\n');
  pdf.paragraph(customer, { label: 'PELANGGAN' });
  if (invoice.issue_date) pdf.paragraph(`Tanggal invoice: ${invoice.issue_date}`);
  if (invoice.due_date) pdf.paragraph(`Jatuh tempo: ${invoice.due_date}`);
  pdf.y += 8;

  const { rows, subtotal } = itemRows(invoice.items ?? [], formatRpFull);
  pdf.table(itemColumns('Rp'), rows.length ? rows : [['Tidak ada item']]);
  const summary = invoiceAmounts(invoice, subtotal, formatRpFull, '(Rp)');
  const paid = invoice.paid_amount ?? (invoice.sales_invoice_payments ?? [])
    .reduce((sum, payment) => sum + number(payment.amount), 0);
  const status = String(invoice.status ?? '').toUpperCase();
  const cancelled = ['BATAL', 'CANCELLED'].includes(status);
  const settled = ['TERBAYAR', 'PAID', 'LUNAS'].includes(status);
  const due = cancelled || settled ? 0 : (invoice.amount_due ?? Math.max(0, summary.total - number(paid)));
  const partial = status === 'PARTIAL' || (status === 'TERBIT' && number(paid) > 0 && number(due) > 0);
  const statusLabel = cancelled ? 'CANCELLED (BATAL)' : settled ? 'PAID (LUNAS)'
    : partial ? 'PARTIAL (DIBAYAR SEBAGIAN)' : status;
  if (statusLabel) summary.rows.push(['Status', statusLabel]);
  if (number(paid) > 0) summary.rows.push(['Jumlah terbayar', formatRpFull(paid)]);
  summary.rows.push(['Sisa tagihan', formatRpFull(due)]);
  pdf.totals(summary.rows);

  const transfer = invoice.transfer_notes ?? [invoice.payment?.transferVia, invoice.payment?.bankLines,
    invoice.payment?.instructions].filter(Boolean).join('\n');
  pdf.paragraph(transfer, { label: 'CATATAN TRANSFER' });
  pdf.paragraph(invoice.notes, { label: 'CATATAN' });
  return pdf.save();
}

export default invoiceKabineku;
