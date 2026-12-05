import { rgb } from 'pdf-lib';
import { formatRpThousands } from '../format/currency.js';
import { createLayout } from './layout.js';
import { itemColumns, itemRows, number } from './invoiceData.js';

const theme = {
  ink: rgb(0.13, 0.16, 0.16),
  accent: rgb(0.15, 0.28, 0.30),
  tint: rgb(0.89, 0.93, 0.93),
};

function groupItems(items) {
  const groups = new Map();
  for (const item of items) {
    const name = item.section || 'Umum';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return Array.from(groups, ([name, entries]) => ({ name, items: entries }));
}

/** Render a BOQ snapshot with sections (or flat items carrying a section name). Inputs are full rupiah. */
export async function boqPdf(boq) {
  const ref = boq.boq_ref ?? boq.boqReff ?? '-';
  const pdf = await createLayout(`BOQ | ${ref}`, theme);
  const { margin, width, bold, accent, white, text, rect } = pdf;
  rect(margin, pdf.y, width, 48, accent);
  text('BILL OF QUANTITIES', margin + 12, pdf.y + 15, { color: white, font: bold, size: 16 });
  text(`BOQ Ref: ${ref}`, margin + width - 12, pdf.y + 17,
    { color: white, right: true, size: 11, maxWidth: width * 0.48 });
  pdf.y += 62;
  pdf.paragraph(boq.title, { font: bold, size: 14 });
  const project = [boq.project_name ?? boq.project?.name, boq.project_code ?? boq.project?.code,
    boq.project_address ?? boq.project?.address].filter(Boolean).join('\n');
  pdf.paragraph(project, { label: 'PROYEK' });
  pdf.y += 8;

  const sections = boq.sections ?? groupItems(boq.items ?? []);
  let total = 0;
  for (const [index, section] of sections.entries()) {
    const { rows, subtotal } = itemRows(section.items ?? [], formatRpThousands);
    const sectionTotal = number(section.subtotal ?? subtotal);
    total += sectionTotal;
    pdf.table(itemColumns('Rp (000)'), rows.length ? rows : [['Tidak ada item']],
      { heading: section.name ?? section.title ?? `Bagian ${index + 1}` });
    pdf.totals([['Subtotal Rp (000)', formatRpThousands(sectionTotal)]]);
  }
  pdf.totals([['Total BOQ Rp (000)', formatRpThousands(number(boq.grand_total ?? boq.total ?? total))]]);
  const notes = boq.notes ?? boq.activeNotes;
  pdf.paragraph(Array.isArray(notes) ? notes.join('\n') : notes, { label: 'CATATAN' });
  return pdf.save();
}

export default boqPdf;
