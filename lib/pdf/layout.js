import { PDFDocument, PageSizes, StandardFonts, rgb } from 'pdf-lib';

const [pageWidth, pageHeight] = PageSizes.A4;
const margin = 36;
const bottom = pageHeight - 46;
const white = rgb(1, 1, 1);

export async function createLayout(title, { ink, accent, tint, headerFont = StandardFonts.HelveticaBold }) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const display = headerFont === StandardFonts.HelveticaBold ? bold : await doc.embedFont(headerFont);
  const charsets = new Map([regular, bold, display].map(font => [font, new Set(font.getCharacterSet())]));
  const width = pageWidth - 2 * margin;
  let page;
  let y;

  function clean(value, font) {
    return Array.from(String(value ?? '').normalize('NFC'), char => {
      if (char === '\n') return char;
      if (/\s/.test(char)) return ' ';
      return charsets.get(font).has(char.codePointAt(0)) ? char : '?';
    }).join('');
  }

  function wrap(value, font, size, limit) {
    const lines = [];
    for (const paragraph of clean(value, font).replace(/ +/g, ' ').split('\n')) {
      let line = '';
      for (const word of paragraph.trim().split(' ')) {
        const candidate = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(candidate, size) <= limit) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        line = '';
        for (const char of word) {
          if (line && font.widthOfTextAtSize(line + char, size) > limit) {
            lines.push(line);
            line = '';
          }
          line += char;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  function text(line, x, top, { font = regular, size = 10, color = ink, right = false, maxWidth = width } = {}) {
    const value = clean(line, font).replace(/\n/g, ' ');
    if (!value) return;
    const measured = font.widthOfTextAtSize(value, size);
    const fitted = measured > maxWidth ? size * maxWidth / measured : size;
    page.drawText(value, {
      x: right ? x - Math.min(measured, maxWidth) : x,
      y: pageHeight - top - size, font, size: fitted, color,
    });
  }

  function rect(x, top, w, h, color) {
    page.drawRectangle({ x, y: pageHeight - top - h, width: w, height: h, color });
  }

  function rule(top) {
    rect(margin, top, width, 0.55, tint);
  }

  function addPage() {
    page = doc.addPage(PageSizes.A4);
    y = margin;
    if (doc.getPageCount() > 1) {
      text(title, margin, y, { font: bold, size: 10, color: accent });
      rule(y + 17);
      y += 29;
    }
  }

  function ensure(height) {
    if (y + height > bottom) addPage();
  }

  function paragraph(value, { size = 10, font = regular, gap = 6, label } = {}) {
    if (value == null || value === '') return;
    const leading = size + 4;
    if (label) {
      ensure(16 + leading);
      text(label, margin, y, { font: bold, size: 9, color: accent });
      y += 16;
    }
    for (const line of wrap(value, font, size, width)) {
      ensure(leading);
      text(line, margin, y, { font, size });
      y += leading;
    }
    y += gap;
  }

  function table(columns, rows, { heading } = {}) {
    const leading = 13;
    function tableHeader(continued = false) {
      if (heading) paragraph(continued ? `${heading} (lanjutan)` : heading, { font: bold, gap: 4 });
      rect(margin, y, width, 23, tint);
      let x = margin;
      for (const { label, part, right } of columns) {
        const cellWidth = width * part;
        text(label, x + (right ? cellWidth - 7 : 7), y + 6,
          { font: bold, size: 9, right, maxWidth: cellWidth - 14 });
        x += cellWidth;
      }
      y += 23;
    }

    const start = heading ? 55 : 37;
    ensure(start + 8);
    tableHeader();
    for (const row of rows) {
      const cells = columns.map(({ part, right, size = 9 }, index) => right ? [row[index]]
        : wrap(row[index], regular, size, width * part - 14));
      let remaining = Math.max(...cells.map(lines => lines.length));
      const rowHeight = remaining * leading + 8;
      const capacity = bottom - margin - 29 - start;
      if (y + Math.min(rowHeight, rowHeight > capacity ? leading + 8 : capacity) > bottom) {
        addPage();
        tableHeader(true);
      }
      for (let offset = 0; remaining > 0;) {
        const count = Math.min(remaining, Math.floor((bottom - y - 8) / leading));
        if (count <= 0) {
          addPage();
          tableHeader(true);
          continue;
        }
        let x = margin;
        columns.forEach(({ part, right, size = 9, color = ink }, index) => {
          const cellWidth = width * part;
          cells[index].slice(offset, offset + count).forEach((line, i) => {
            text(line, x + (right ? cellWidth - 7 : 7), y + 4 + i * leading,
              { size, color, right, maxWidth: cellWidth - 14 });
          });
          x += cellWidth;
        });
        y += count * leading + 8;
        rule(y);
        offset += count;
        remaining -= count;
      }
    }
    y += 12;
  }

  function totals(rows) {
    ensure(rows.length * 22);
    for (const [label, value] of rows) {
      const last = label === rows.at(-1)[0];
      if (last) rect(margin + width * 0.45, y, width * 0.55, 22, tint);
      const font = last ? bold : regular;
      text(label, margin + width * 0.45 + 8, y + 5, { font });
      text(value, margin + width - 8, y + 5, { font, right: true, maxWidth: width * 0.32 });
      y += 22;
    }
    y += 12;
  }

  addPage();
  return {
    margin, width, ink, accent, tint, white, bold, display,
    text, rect, rule, paragraph, ensure, table, totals,
    get y() { return y; },
    set y(top) { y = top; },
    save() {
      const pages = doc.getPages();
      pages.forEach((pdfPage, index) => {
        page = pdfPage;
        rule(bottom + 10);
        text(`${index + 1} / ${pages.length}`, margin + width, bottom + 16, { size: 8, right: true });
      });
      return doc.save();
    },
  };
}
