const rupiah = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

function finiteAmount(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? value : 0;
}

export function formatRpFull(amount) {
  // Intl formats decimal strings directly, without rounding cents through Number first.
  const exact = typeof amount === 'string' && /^-?\d+(?:\.\d+)?$/.test(amount) ? amount : null;
  return `Rp ${rupiah.format(exact ?? (finiteAmount(amount) || 0))}`;
}

export function formatRpThousands(amount) {
  return integer.format(Math.round(finiteAmount(amount) / 1000) || 0);
}
