export function number(value = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) throw new TypeError(`Nominal atau kuantitas tidak valid: ${value}`);
  return numeric;
}

const quantity = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 6 });

export function itemRows(items, money) {
  let subtotal = 0;
  const rows = items.map(item => {
    const qty = number(item.qty ?? item.quantity ?? 1);
    const price = number(item.unit_price);
    const total = number(item.line_total ?? item.amount ?? qty * price);
    subtotal += total;
    const description = [item.description ?? item.name ?? item.item ?? '-', item.specs].filter(Boolean).join('\n');
    return [description, quantity.format(qty), item.unit ?? '', money(price), money(total)];
  });
  return { rows, subtotal };
}

export function itemColumns(unit) {
  return [
    { label: 'Uraian', part: 0.38 },
    { label: 'Qty', part: 0.09, right: true },
    { label: 'Sat.', part: 0.10 },
    { label: `Harga (${unit})`, part: 0.21, right: true },
    { label: `Jumlah (${unit})`, part: 0.22, right: true },
  ];
}

export function invoiceAmounts(invoice, itemSubtotal, money, unit) {
  const subtotal = number(invoice.subtotal ?? invoice.nominal ?? itemSubtotal);
  const discount = number(invoice.discount_amount);
  const tax = number(invoice.tax_amount);
  const total = number(invoice.grand_total ?? invoice.total ?? subtotal - discount + tax);
  const rows = [[`Subtotal ${unit}`, money(subtotal)]];
  if (discount) rows.push([`Diskon ${unit}`, money(-discount)]);
  if (tax) rows.push([`PPN ${unit}`, money(tax)]);
  rows.push([`Total invoice ${unit}`, money(total)]);
  return { rows, total };
}
