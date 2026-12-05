const rupiah = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });

function finiteAmount(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? value : 0;
}

export function formatRpFull(amount) {
  return `Rp ${rupiah.format(finiteAmount(amount) || 0)}`;
}

export function formatRpThousands(amount) {
  return integer.format(Math.round(finiteAmount(amount) / 1000) || 0);
}
