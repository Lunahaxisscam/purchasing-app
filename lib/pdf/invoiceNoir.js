import { PDFDocument, PageSizes, StandardFonts, rgb } from 'pdf-lib';
import { formatRpFull } from '../format/currency.js';

const [pageWidth, pageHeight] = PageSizes.A4;
const margin = 38;
const right = pageWidth - margin;
const width = right - margin;
const bottom = pageHeight - margin;
const olive = rgb(0.58, 0.58, 0.48);
const white = rgb(1, 1, 1);
const ink = rgb(0.12, 0.12, 0.10);
const money = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const cents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
const quantity = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const invoiceDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: '2-digit',
});
const columns = [
  ['No', 6, 'center'], ['Desc', 44, 'left'], ['Qty', 8, 'center'],
  ['Mea', 8, 'center'], ['Price', 17, 'right'], ['Amount', 17, 'right'],
];
const edges = columns.reduce((xs, [, part]) => [...xs, xs.at(-1) + width * part / 100], [margin]);
const leading = 13;
const cellPadding = 7;
const defaultBank = 'BCA - IDR\n527-113-8254 A/N JANICE HERTANIA';

const toCents = amount => BigInt(cents.format(amount ?? 0).replace('.', ''));
function fromCents(amount) {
  const digits = String(amount < 0n ? -amount : amount).padStart(3, '0');
  return `${amount < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

function dateLabel(value) {
  const date = new Date(value ?? NaN);
  if (!Number.isFinite(date.getTime())) return '-';
  const parts = Object.fromEntries(invoiceDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.day}-${parts.month}-${parts.year}`;
}

function paymentSchedule(invoice) {
  const terms = invoice.terms ?? invoice.payment_schedule ?? invoice.termin ?? invoice.installments;
  if (!Array.isArray(terms) || !terms.length) return '';
  return ['Payment Schedule:', ...terms.map((term, index) => {
    const label = term.label ?? term.name ?? `Term ${index + 1}`;
    const amount = term.amount == null ? '' : `: IDR ${money.format(term.amount)}`;
    const date = term.due_date ?? term.date;
    return `${label}${amount}${date ? ` (${dateLabel(date)})` : ''}`;
  })].join('\n');
}

function bankDetails(notes) {
  const text = String(notes ?? '').trim();
  const transfer = /^[ \t]*Transfer via[ \t]*:/im.exec(text);
  if (!transfer) return { bank: defaultBank, notes: text };
  return { bank: text.slice(transfer.index + transfer[0].length).trim() || defaultBank,
    notes: text.slice(0, transfer.index).trim() };
}

function clean(value, charset) {
  return Array.from(String(value ?? '').normalize('NFC'), char => {
    if (/\s/.test(char)) return ' ';
    return charset.has(char.codePointAt(0)) ? char : '?';
  }).join('');
}

function wrap(text, measure, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.trim().split(/ +/)) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (line && measure(line + char) > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  return [...lines, line];
}

function invoiceRows(invoice) {
  const rows = (invoice.items ?? []).map(item => ({
    desc: [item.description ?? item.name ?? item.item, item.specs].filter(Boolean).join('\n'),
    qty: item.qty ?? item.quantity ?? 1,
    unit: item.unit || item.mea || 'ls',
    price: item.unit_price ?? item.price ?? 0,
    amount: item.line_total ?? item.amount ?? Number(item.qty ?? item.quantity ?? 1) * Number(item.unit_price ?? item.price ?? 0),
  }));
  const schedule = rows.some(row => /^\s*(?:\*\*)?Payment Schedule:/im.test(row.desc)) ? '' : paymentSchedule(invoice);
  const terms = typeof invoice.payment_terms === 'string' ? invoice.payment_terms : '';
  if (schedule || terms) {
    if (!rows.length) rows.push({ desc: '' });
    rows[0].desc = [rows[0].desc, schedule, terms].filter(Boolean).join('\n\n');
  }
  return rows;
}

/** Render a Noir invoice snapshot and return its PDF bytes. Monetary inputs are full rupiah. */
export async function invoiceNoir(invoice) {
  const ref = invoice.invoice_no ?? invoice.invoice_number ?? '-';
  const doc = await PDFDocument.create();
  doc.setTitle(`Noir Living | Invoice ${ref}`);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(regular.getCharacterSet());
  let page = doc.addPage(PageSizes.A4);

  function text(value, x, top, { font = regular, size = 10, color = ink, align = 'left', max = width } = {}) {
    const label = clean(value, charset);
    const measured = font.widthOfTextAtSize(label, size);
    if (!measured) return 0;
    const span = Math.min(measured, max);
    const offset = align === 'right' ? span : align === 'center' ? span / 2 : 0;
    const fitted = size * span / measured;
    page.drawText(label, { x: x - offset, y: pageHeight - top - size, font, size: fitted, color });
    return span;
  }

  function rect(x, top, w, h, options) {
    page.drawRectangle({ x, y: pageHeight - top - h, width: w, height: h, ...options });
  }

  function line(x1, y1, x2, y2, thickness = 0.55) {
    page.drawLine({ start: { x: x1, y: pageHeight - y1 }, end: { x: x2, y: pageHeight - y2 }, color: ink, thickness });
  }

  function lines(value, limit, baseFont = regular, marked = false) {
    return String(value ?? '').split(/\r?\n/).flatMap(raw => {
      const markedLine = marked && /^\*\*(.*?)\*\*$/.exec(raw.trim());
      const font = markedLine ? bold : baseFont;
      const label = clean(markedLine ? markedLine[1] : raw, charset);
      return wrap(label, s => font.widthOfTextAtSize(s, 10), limit).map(text => ({ text, font }));
    });
  }

  rect(margin, margin, width, 93, { color: olive });
  const logo = { font: bold, size: 33, color: white };
  text('n.', margin + 16, margin + 8, logo);
  text('IR', margin + 16, margin + 39, logo);
  const brand = { align: 'right', color: white };
  text('Noir Living', right - 16, margin + 11, { ...brand, font: bold, size: 15 });
  text('Interior Design & Build', right - 16, margin + 32, { ...brand, size: 10 });
  text('INVOICE', right - 16, margin + 51, { ...brand, font: bold, size: 22 });

  const metaTop = margin + 113;
  let y;
  function nextPage() {
    page = doc.addPage(PageSizes.A4);
    text(`Noir Living | Invoice ${ref}`, margin, margin, { font: bold });
    y = margin + 22;
  }

  function field(label, value, top) {
    text(label, margin, top);
    for (const content of lines(value || '-', width * 0.57 - 73)) {
      if (top + leading > bottom) {
        nextPage();
        top = y;
      }
      text(content.text, margin + 73, top);
      top += leading;
    }
    return top + 4;
  }

  text('BILL TO', margin, metaTop, { font: bold, size: 11 });
  const date = dateLabel(invoice.invoice_date ?? invoice.issue_date ?? invoice.issued_at);
  const rightLabel = right - 155;
  text('Invoice Date:', rightLabel, metaTop + 19);
  text(date, right, metaTop + 19, { align: 'right', max: 90 });
  text('Invoice No:', rightLabel, metaTop + 36);
  text(ref, right, metaTop + 36, { align: 'right', max: 90 });
  const status = String(invoice.status ?? '').toUpperCase();
  const statusLabel = ({ DRAFT: 'DRAFT', BATAL: 'CANCELLED', LUNAS: 'PAID', TERBAYAR: 'PAID' })[status];
  if (statusLabel) text(statusLabel, right, metaTop + 54, { font: bold, align: 'right', size: 9 });
  const firstPage = page;
  const ownerEnd = field('Project Owner:', invoice.customer_name ?? invoice.customer?.name, metaTop + 19);
  const addressEnd = field('Address:', invoice.customer_address || invoice.customer?.address ||
    invoice.project_address || invoice.project?.address, ownerEnd);
  y = (page === firstPage ? Math.max(addressEnd, metaTop + (statusLabel ? 65 : 53)) : addressEnd) + 16;

  function cell(value, column, top, style) {
    const align = columns[column][2];
    const start = edges[column];
    const end = edges[column + 1];
    const x = align === 'center' ? (start + end) / 2 : align === 'right' ? end - cellPadding : start + cellPadding;
    text(value, x, top, { align, max: end - start - 2 * cellPadding, ...style });
  }

  const headerHeight = 22;
  let tableTop;
  function startTable() {
    tableTop = y;
    rect(margin, tableTop, width, headerHeight, { color: olive });
    columns.forEach(([label], column) => cell(label, column, tableTop + 5, { font: bold, color: white }));
    y += headerHeight;
  }

  function closeTable(minimumHeight) {
    y = Math.max(y, Math.min(bottom, tableTop + minimumHeight));
    rect(margin, tableTop, width, y - tableTop, { borderColor: ink, borderWidth: 0.65 });
    edges.slice(1, -1).forEach(x => line(x, tableTop + headerHeight, x, y));
    line(margin, tableTop + headerHeight, right, tableTop + headerHeight);
  }

  if (y + headerHeight + leading + 2 * cellPadding > bottom) nextPage();
  startTable();
  const rows = invoiceRows(invoice);
  for (const [index, row] of rows.entries()) {
    const description = lines(row.desc, edges[2] - edges[1] - 2 * cellPadding, regular, true);
    for (let cursor = 0; cursor < description.length;) {
      let capacity = Math.floor((bottom - y - 2 * cellPadding) / leading);
      if (capacity < 1) {
        closeTable(0);
        nextPage();
        startTable();
        capacity = Math.floor((bottom - y - 2 * cellPadding) / leading);
      }
      if (y > tableTop + headerHeight) line(margin, y, right, y);
      const top = y + cellPadding;
      if (!cursor && row.qty != null) {
        const values = [index + 1, '', quantity.format(row.qty), row.unit, money.format(row.price), money.format(row.amount)];
        values.forEach((value, column) => cell(value, column, top));
      }
      const count = Math.min(capacity, description.length - cursor);
      for (let i = 0; i < count; i++) {
        const { text: label, font } = description[cursor + i];
        cell(label, 1, top + i * leading, { font });
      }
      cursor += count;
      y = top + count * leading + cellPadding;
    }
  }
  closeTable(200);

  const subtotal = invoice.subtotal ?? invoice.nominal ?? fromCents(rows.reduce((sum, row) => sum + toCents(row.amount), 0n));
  const tax = invoice.tax_amount ?? 0;
  const grandTotal = invoice.grand_total ?? invoice.total ?? invoice.total_amount ??
    fromCents(toCents(subtotal) - toCents(invoice.discount_amount) + toCents(tax));
  // Keep an exact outstanding balance visible after partial payment, without adding it to a standard invoice.
  const balance = invoice.amount_due;
  const showBalance = !statusLabel && balance != null && toCents(balance) !== toCents(grandTotal);
  const { bank, notes } = bankDetails(invoice.notes);
  const bankWidth = width * 0.54;
  const bankLines = lines(bank, bankWidth - 16, bold);
  const summaryHeight = showBalance ? 91 : 72;
  if (y + summaryHeight + Math.max(69, 26 + bankLines.length * leading) > bottom) nextPage();

  const totals = [['Total', money.format(subtotal)], ['Tax Rate', toCents(tax) > 0n ? money.format(tax) : '-'],
    ['Grand Total', money.format(grandTotal)]];
  totals.forEach(([label, amount], i) => {
    const top = y + 9 + i * 17;
    const font = i === 2 ? bold : regular;
    text(label, right - 193, top, { font });
    const span = text(amount, right - 5, top, { align: 'right', font, max: 110 });
    if (i === 2) {
      line(right - 5 - span, top + 12, right - 5, top + 12);
      line(right - 5 - span, top + 14.5, right - 5, top + 14.5);
    }
  });
  if (showBalance) {
    text('Amount Due', right - 193, y + 65, { font: bold });
    text(formatRpFull(balance), right - 5, y + 65, { align: 'right', font: bold, max: 110 });
  }

  y += summaryHeight;
  rect(margin, y, bankWidth, 20, { color: olive });
  text('Transfer via', margin + 8, y + 4, { color: white, font: bold });
  const signX = right - 137;
  const signature = text('Your sincerely,', signX, y + 4, { font: bold });
  line(signX, y + 16, signX + signature, y + 16);
  text('Janice Hertania', signX, y + 52, { font: bold });
  let footerEnd = y + 69;
  y += 26;
  for (const content of bankLines) {
    if (y + leading > bottom) {
      nextPage();
      footerEnd = y;
    }
    text(content.text, margin + 8, y, { font: bold });
    y += leading;
  }
  y = Math.max(y, footerEnd) + 12;
  for (const content of notes ? lines(notes, width) : []) {
    if (y + leading > bottom) nextPage();
    text(content.text, margin, y);
    y += leading;
  }
  return doc.save();
}

export default invoiceNoir;
