import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { number } from './invoiceData.js';
import { DESIGN_FEE_MODE, designFeeAmount } from '../boq/designFee.js';

// A4 coordinates, column widths, typography and palette from BOQ V1 (c57acce).
const [PAGE_W, PAGE_H, MARGIN, BOTTOM] = [595.28, 841.89, 34, 48];
const WIDTH = PAGE_W - MARGIN * 2;
const LIMIT = PAGE_H - BOTTOM;
const COLS = [22, 84, 58, 140, 35, 36, 65, 87.28];
const X = COLS.reduce((edges, width) => [...edges, edges.at(-1) + width], [MARGIN]);
const labels = ['NO', 'ITEM', 'AREA', 'GENERAL SPECS.', 'Vol', 'MEA', 'PRICE', 'TOTAL'];
const olive = rgb(0.59, 0.61, 0.49), dark = rgb(0.24, 0.27, 0.21), soft = rgb(0.91, 0.91, 0.87);
const ink = rgb(0.13, 0.15, 0.12), muted = rgb(0.40, 0.44, 0.39), line = rgb(0.75, 0.77, 0.71);
const white = rgb(1, 1, 1);
const decimal = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const fmt = value => decimal.format(Math.round(value * 100) / 100 || 0);
const roundThousands = value => Math.round(value / 1000);
const money = thousands => `Rp${fmt(thousands)}`;

function clean(value) {
  return String(value ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"').replace(/…/g, '...').replace(/[^\x20-\x7E\xA0-\xFF•]/gu, '?');
}

function wrap(paragraph, width, measure, maxLines) {
  const lines = [];
  let current = '';
  for (const word of clean(paragraph.replace(/\t/g, ' ')).trim().split(/\s+/).filter(Boolean)) {
    if (current && measure(`${current} ${word}`) > width) { lines.push(current); current = ''; }
    if (measure(word) <= width) current = current ? `${current} ${word}` : word;
    else for (const char of word) {
      if (current && measure(current + char) > width) { lines.push(current); current = ''; }
      current += char;
    }
  }
  if (current || !lines.length) lines.push(current);
  if (!maxLines || lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), `${lines[maxLines - 1].replace(/\.*$/, '')}...`];
}

function quoteTotals(base, meta) {
  const rate = Math.max(0, number(meta.marginRate ?? 0));
  const percent = Math.min(rate, 99) / 100;
  const nominal = meta.discountType === 'nominal' && meta.marginMode !== 'gross';
  let adjustment = 0;
  if (meta.adjustmentEnabled !== false) {
    if (meta.marginMode === 'markup' && base > 0) adjustment = nominal ? rate : base * percent;
    if (meta.marginMode === 'gross') adjustment = base / (1 - percent) - base;
    if (meta.marginMode === 'discount') adjustment = -Math.min(base, nominal ? rate : base * percent);
    if (meta.marginMode === DESIGN_FEE_MODE) adjustment = designFeeAmount(base, meta);
  }
  const beforeTax = Math.max(0, base + adjustment);
  const taxRate = Math.max(0, number(meta.taxRate ?? 0));
  const tax = meta.taxEnabled ? beforeTax * (taxRate / 100) : 0;
  return { rate, nominal, adjustment, beforeTax, taxRate, total: beforeTax + tax };
}

/** Render V1's A4 layout. V2 unit_price/line_total are full rupiah; V1 price is in thousands. */
export async function boqPdf(boq) {
  const meta = boq.metadata ?? boq;
  const ref = boq.boq_ref ?? boq.boqReff ?? '-';
  const revision = meta.revisionNumber || 'REV00';
  const items = boq.items ?? boq.boq_items ?? boq.sections?.flatMap(section => section.items ?? []) ?? [];
  const notes = meta.activeNotes ?? (Array.isArray(boq.notes) ? boq.notes : boq.notes?.split(/\r?\n/).filter(Boolean)) ?? [];
  const amounts = items.map(item => {
    const qty = number(item.qty ?? item.quantity ?? 1);
    const price = number(item.unit_price ?? number(item.price ?? 0) * 1000);
    return { qty, price, total: number(item.line_total ?? qty * price) };
  });
  const base = amounts.reduce((sum, row) => sum + row.total, 0);
  const { rate, nominal, adjustment, beforeTax, taxRate, total } = quoteTotals(base, meta);
  const factor = base > 0 && adjustment > 0 && ['markup', 'gross'].includes(meta.marginMode)
    ? (base + adjustment) / base : 1;
  let runningSubtotal = 0, subtotalK = 0;
  const doc = await PDFDocument.create();
  doc.setTitle(`BOQ | ${ref}`);
  const [normal, boldFont, times, timesBold] = await Promise.all([
    StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.TimesRoman, StandardFonts.TimesRomanBold,
  ].map(font => doc.embedFont(font)));
  let page, y;

  function text(value, x, top, size, bold = false, color = ink, align, width, font = bold ? boldFont : normal) {
    const str = clean(value);
    if (!str) return;
    // Preserve V1 alignment outside the header.
    const estimate = str.length * size * (bold ? 0.55 : 0.50);
    const inset = align === 'right' ? width - estimate : align === 'center' ? (width - estimate) / 2 : 0;
    page.drawText(str, { x: x + inset, y: PAGE_H - top - size, size, font, color });
  }
  // drawText emits Tj without pair kerning; sum the individual glyph advances.
  const advance = (str, size, font) => {
    let width = 0;
    for (const char of str) width += font.widthOfTextAtSize(char, size);
    return width;
  };
  function alignedHeaderText(value, x, baseline, size, color, font, align, maxWidth = Infinity) {
    let str = clean(value).trim();
    let width = advance(str, size, font);
    if (width > maxWidth) {
      const ellipsis = '...';
      const reserve = advance(ellipsis, size, font);
      let end = 0;
      width = 0;
      for (const char of str) {
        const next = width + font.widthOfTextAtSize(char, size);
        if (next + reserve > maxWidth) break;
        width = next;
        end += char.length;
      }
      str = str.slice(0, end).trimEnd() + ellipsis;
      width = advance(str, size, font);
    }
    page.drawText(str, { x: x - (align === 'center' ? width / 2 : width), y: PAGE_H - baseline, size, font, color });
  }
  function rect(x, top, width, height, color, borderColor, borderWidth = 0.6) {
    page.drawRectangle({ x, y: PAGE_H - top - height, width, height, color, borderColor, borderWidth: borderColor ? borderWidth : 0 });
  }
  function rule(x, top, x2, top2, color = line, thickness = 0.6) {
    page.drawLine({ start: { x, y: PAGE_H - top }, end: { x: x2, y: PAGE_H - top2 }, color, thickness });
  }
  const simpleWrap = (value, width, size, maxLines) => wrap(String(value || '-').replace(/\s+/g, ' '), width, s => s.length * size * 0.5, maxLines);
  function field(label, value, x, top, width) {
    rect(x, top, width, 30, undefined, line, 0.5);
    text(label, x + 7, top + 5, 6.2, true, muted);
    text(simpleWrap(value, width - 14, 8.5, 1)[0], x + 7, top + 16, 8.5, true);
  }
  function newPage(table, first = false) {
    page = doc.addPage([PAGE_W, PAGE_H]);
    if (first) {
      rect(MARGIN, 28, WIDTH, 82, olive);
      const logoCenter = MARGIN + 32;
      const titleRight = PAGE_W - MARGIN - 20;
      alignedHeaderText('n.', logoCenter, 72, 24, white, boldFont, 'center');
      alignedHeaderText('IR', logoCenter, 83, 11, white, boldFont, 'center');
      text('Interior Design & Build', MARGIN + 78, 63, 12, true, white);
      alignedHeaderText('NOIR LIVING', titleRight, 52, 16, white, boldFont, 'right');
      alignedHeaderText('Interior Design & Build', titleRight, 65, 7.5, white, normal, 'right');
      alignedHeaderText('Build On Quantity', titleRight, 87, 20, white, boldFont, 'right');
      alignedHeaderText(revision, titleRight, 102, 7.5, white, boldFont, 'right', 280);
      const left = WIDTH * 0.58, right = MARGIN + left;
      const code = boq.project?.code ?? boq.project_code;
      const projectRef = meta.projectReffNo ?? (code ? `PRJ-${String(code).replace(/^PRJ-/i, '')}` : '');
      const date = String(meta.estimateDate ?? '').replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1');
      field('CUSTOMER NAME', meta.clientName, MARGIN, 122, left);
      field('PROJECT REFF NO', projectRef, right, 122, WIDTH - left);
      field('PROJECT LOCATION', meta.projectLocation ?? boq.project_address, MARGIN, 152, left);
      field('BOQ REFF', ref, right, 152, WIDTH - left);
      field('PROJECT NAME', meta.projectName ?? boq.project?.name ?? boq.project_name ?? boq.title, MARGIN, 182, left);
      field('QUOTATION DATE', date, right, 182, WIDTH - left);
      text('in thousand IDR (000)', MARGIN, 226, 8, true, dark);
      y = 244;
    } else {
      text('Noir Living', MARGIN, 26, 10, true, dark);
      text('BUILD ON QUANTITY - CONTINUED', MARGIN, 42, 13, true);
      alignedHeaderText(`${ref}  |  ${revision}`, PAGE_W - MARGIN, 39, 8, muted, boldFont, 'right', 220);
      rule(MARGIN, 61, PAGE_W - MARGIN, 61, dark, 1.2);
      y = 76;
    }
    if (!table) return;
    rect(MARGIN, y, WIDTH, 25, soft, dark, 0.8);
    labels.forEach((label, i) => {
      if (i) rule(X[i], y, X[i], y + 25, line, 0.45);
      alignedHeaderText(label, X[i] + COLS[i] / 2, y + 14.8, 6.8, ink, boldFont, 'center');
    });
    y += 25;
  }

  newPage(true, true);
  if (!items.length) {
    rect(MARGIN, y, WIDTH, 34, undefined, line, 0.5);
    text('No work items yet.', MARGIN, y + 12, 8, false, muted, 'center', WIDTH);
    y += 34;
  }
  const glyphWidths = new Map();
  const specsWidth = value => {
    let width = 0;
    for (const char of value) {
      if (!glyphWidths.has(char)) glyphWidths.set(char, normal.widthOfTextAtSize(char, 7.4));
      width += glyphWidths.get(char);
    }
    return width;
  };
  items.forEach((item, i) => {
    const extra = item.metadata ?? item;
    const { qty, price, total: lineTotal } = amounts[i];
    runningSubtotal += lineTotal;
    // Round the running total so displayed line totals add up to the displayed subtotal.
    const nextSubtotalK = roundThousands(runningSubtotal * factor);
    const lineTotalK = nextSubtotalK - subtotalK;
    subtotalK = nextSubtotalK;
    const names = simpleWrap(item.description ?? item.item ?? item.name, COLS[1] - 10, 7.6, 5);
    const areas = simpleWrap(extra.area, COLS[2] - 10, 7.4, 5);
    const specs = String(extra.specs || '-').split(/\r\n|\r|\n/).flatMap(s => wrap(s, COLS[3] - 10, specsWidth));
    const min = Math.max(24, 10 + Math.max(names.length, areas.length) * 9);
    const height = Math.max(min, 10 + specs.length * 9);
    if (y + (height <= LIMIT - 101 ? height : min) > LIMIT) newPage(true);
    for (let offset = 0; offset < specs.length;) {
      const first = offset === 0;
      const count = Math.min(specs.length - offset, Math.floor((LIMIT - y - 10) / 9));
      const rowHeight = Math.max(first ? min : 24, 10 + count * 9);
      rect(MARGIN, y, WIDTH, rowHeight, undefined, line, 0.5);
      for (let j = 1; j < COLS.length; j++) rule(X[j], y, X[j], y + rowHeight, line, 0.4);
      text(i + 1, X[0], y + 9, 7.2, true, muted, 'center', COLS[0]);
      if (first) {
        names.forEach((s, j) => text(s, X[1] + 5, y + 7 + j * 9, 7.6, true));
        areas.forEach((s, j) => text(s, X[2] + 5, y + 7 + j * 9, 7.4));
        text(fmt(qty), X[4] + 3, y + 9, 7.2, false, ink, 'right', COLS[4] - 6);
        text(item.unit || '-', X[5], y + 9, 7.2, false, ink, 'center', COLS[5]);
        text(fmt(roundThousands(price * factor)), X[6] + 3, y + 9, 7.2, false, ink, 'right', COLS[6] - 6);
        text(fmt(lineTotalK), X[7] + 3, y + 9, 7.2, true, dark, 'right', COLS[7] - 6);
      } else text('(continued)', X[1] + 5, y + 7, 7.4, false, muted);
      for (let j = 0; j < count; j++) text(specs[offset + j], X[3] + 5, y + 7 + j * 9, 7.4);
      offset += count;
      y += rowHeight;
      if (offset < specs.length) newPage(true);
    }
  });

  function notesHeading(continued) {
    text(continued ? 'NOTES - CONTINUED' : 'NOTES', MARGIN, y, 7.5, true, dark, undefined, undefined, timesBold);
    rule(MARGIN, y + 12, PAGE_W - MARGIN, y + 12, dark, 0.7);
    y += 19;
  }
  if (notes.length) {
    if (y + 40 > LIMIT) newPage(false);
    y += 14;
    notesHeading(false);
    notes.forEach((note, index) => {
      const lines = simpleWrap(note, WIDTH - 30, 6.3);
      for (let offset = 0; offset < lines.length;) {
        const capacity = Math.floor((LIMIT - y - 6) / 8);
        if (y + Math.max(16, (lines.length - offset) * 8 + 6) > LIMIT && (offset === 0 || capacity < 1)) {
          newPage(false);
          notesHeading(true);
        }
        const count = Math.min(lines.length - offset, Math.floor((LIMIT - y - 6) / 8));
        if (!offset) text(`${index + 1}.`, MARGIN + 2, y + 2, 6.3, true, dark, undefined, undefined, timesBold);
        for (let j = 0; j < count; j++) text(lines[offset + j], MARGIN + 22, y + 2 + j * 8, 6.3, false, muted, undefined, undefined, times);
        offset += count;
        y += Math.max(16, count * 8 + 6);
      }
    });
  }

  if (y + 136 > LIMIT) newPage(false);
  y += 16;
  const w = 268, x = PAGE_W - MARGIN - w;
  const isDesignFee = meta.marginMode === DESIGN_FEE_MODE;
  const beforeTaxK = adjustment < 0 || isDesignFee ? roundThousands(beforeTax) : subtotalK;
  const totalK = meta.taxEnabled ? roundThousands(total) : beforeTaxK;
  const rows = [['Subtotal', subtotalK]];
  if (isDesignFee) rows.push(['Design Fee', beforeTaxK - subtotalK]);
  if (adjustment < 0 && meta.showMarkupInPdf !== false && meta.showAdjustmentPdf !== false) {
    rows.push([nominal ? 'Discount' : `Discount (${fmt(rate)}%)`, beforeTaxK - subtotalK]);
  }
  if (meta.taxEnabled === true) rows.push([`PPN (${fmt(taxRate)}%)`, totalK - beforeTaxK]);
  rows.forEach(([label, value], index) => {
    rect(x, y, w, 20, index % 2 ? soft : undefined, line, 0.45);
    text(label, x + 8, y + 6, 7.6, index === 0);
    text(money(value), x + 8, y + 6, 7.6, true, ink, 'right', w - 16);
    y += 20;
  });
  rect(x, y, w, 38, dark);
  text('QUOTATION TOTAL', x + 8, y + 7, 7.2, true, white);
  text(money(totalK), x + 8, y + 19, 12.5, true, white, 'right', w - 16);
  text('All prices in Rp (000).', x, y + 44, 6.5, false, muted, 'right', w);
  const pages = doc.getPages();
  pages.forEach((p, index) => {
    page = p;
    text(`Noir Living  |  ${ref}`, MARGIN, PAGE_H - 28.5, 6.5, false, muted);
    text(`Page ${index + 1} / ${pages.length}`, PAGE_W - MARGIN - 70, PAGE_H - 28.5, 6.5, false, muted);
  });
  return doc.save();
}

export default boqPdf;
