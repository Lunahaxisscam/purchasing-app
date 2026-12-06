export const UNITS = ['ls', 'm2', 'm1', 'unit', 'point', 'set', 'day', 'kg']
export const TEMPLATE_NAMES = ['Plain', 'Preliminary', 'Interior', 'Civil']
export const STATUS_OPTIONS = [
  { value: 'DRAFT', label: 'Draft (Belum dikirim)' },
  { value: 'SENT', label: 'Sent (Terkirim)' },
  { value: 'APPROVED', label: 'Approved (Disetujui)' },
  { value: 'CANCELLED', label: 'Cancelled (Dibatalkan)' },
]

export const blankItem = () => ({
  item: '', area: '', specs: '', qty: 1, unit: 'unit', price: 0,
  breakdown: [{ name: 'Material', length: 1, width: 1, qty: 1, unitPrice: 0 }, { name: 'Labor', length: 1, width: 1, qty: 1, unitPrice: 0 }],
  breakdownOpen: false, manualItem: true, choiceId: null,
})

export const plainChoiceSeed = [
  { id: 'mobilization-cleaning', name: 'Mobilization and cleaning', unit: 'ls', specs: '' },
  { id: 'dismantle-item', name: 'Dismantle Item', unit: 'ls', specs: '' },
  { id: 'demolition-item', name: 'Demolition Item', unit: 'ls', specs: '' },
]

export const standardNoteSeed = [
  'Free Design Fee for project above 100 Mio',
  'Standard fittings for cabinet: Slowmotion hinges ex Hafele; Slowmotion double track full extension ex: Huben',
  'Project duration: estimate 6-8 weeks after down payment / when site ready.',
  'All price included delivery & installation',
  'Price might be adjusted by design agreed.',
  'Quotation is valid for 14 days from the date of issue.',
  'Down payment of 50% is required before work commencement; remaining balance upon project handover.',
  'Any additional work beyond the agreed scope will be charged separately upon written approval.',
  'Client to provide site access and necessary utilities (electricity and water) during installation period.',
  'Warranty covers 1 year for workmanship; manufacturer warranty applies for fittings and appliances.',
  'Up to 2 minor design revisions are included; major changes may incur additional fees.',
  'Project timeline may be adjusted due to material availability or site conditions beyond our control.',
  'All materials follow the agreed specifications; any substitution requires prior client approval.',
]

export const templates = {
  Plain: [],
  Preliminary: [],
  Interior: [
    { item: 'Top kitchen cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Bottom kitchen cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Kitchen island', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Pantry cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Wardrobe', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Sliding door wardrobe', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Credenza', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Shelving', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Bookshelf', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'TV cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'TV backdrop panel', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Vanity table', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Study desk', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Shoe cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Bathroom vanity', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Bed frame', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Headboard', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Nightstand', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Display cabinet', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Partition', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Wall panel', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Bar counter', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Reception desk', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
    { item: 'Office workstation', area: '', specs: '', qty: 1, unit: 'unit', price: 0 },
  ],
  Civil: [
    { item: 'Demolition', area: '', specs: '', qty: 1, unit: 'm2', price: 0 },
    { item: 'Wall works', area: '', specs: '', qty: 1, unit: 'm2', price: 0 },
    { item: 'Ceiling works', area: '', specs: '', qty: 1, unit: 'm2', price: 0 },
    { item: 'Flooring works', area: '', specs: '', qty: 1, unit: 'm2', price: 0 },
    { item: 'Electrical', area: '', specs: '', qty: 1, unit: 'point', price: 0 },
    { item: 'Paint finishing', area: '', specs: '', qty: 1, unit: 'm2', price: 0 },
  ],
}

export function buildTemplateChoiceSeed() {
  return {
    Plain: [],
    Preliminary: plainChoiceSeed.slice(),
    Interior: templates.Interior.map((e, i) => ({ id: `interior-${i}`, name: e.item, unit: e.unit, specs: e.specs })),
    Civil: templates.Civil.map((e, i) => ({ id: `civil-${i}`, name: e.item, unit: e.unit, specs: e.specs })),
  }
}

export function itemOptionsFor(selectedTemplate, choices, items) {
  const names = []
  const push = (n) => { if (n && !names.includes(n)) names.push(n) }
  ;(templates[selectedTemplate] || []).forEach((e) => push(e.item))
  ;(choices || []).forEach((e) => push(e.name))
  ;(items || []).forEach((e) => push(e.item))
  return names
}

export function masterProjectReff(p) {
  const code = String(p?.code ?? p?.kode ?? '').trim()
  return code ? `PRJ-${code.replace(/^PRJ-/i, '').replace(/\s+/g, '')}` : ''
}

export function sampleBoqItems() {
  return [
    { item: 'Mobilization and cleaning', area: 'All Area', specs: 'Work area protection and final cleaning', qty: 1, unit: 'ls', price: 3500, breakdown: [{ name: 'Labor', length: 1, width: 1, qty: 2, unitPrice: 1000 }, { name: 'Protective materials', length: 1, width: 1, qty: 3, unitPrice: 500 }], breakdownOpen: false, manualItem: false },
    { item: 'Upper cabinet', area: 'Pantry', specs: '18 mm plywood, HPL finish, PVC edging', qty: 4.2, unit: 'm1', price: 2750, breakdown: [], breakdownOpen: false, manualItem: true },
    { item: 'Countertop', area: 'Pantry', specs: '12 mm solid surface, neutral color', qty: 1, unit: 'ls', price: 3132, breakdown: [{ name: 'Material solid surface', length: 3.6, width: 0.6, qty: 1, unitPrice: 1100 }, { name: 'Fabrication & installation', length: 3.6, width: 0.6, qty: 1, unitPrice: 350 }], breakdownOpen: false, manualItem: true },
    { item: 'Hardware', area: 'Pantry', specs: 'Soft-close hinges and runners', qty: 1, unit: 'set', price: 7800, breakdown: [], breakdownOpen: false, manualItem: true },
    { item: 'Delivery & installation', area: 'Jakarta Selatan', specs: 'Delivery, handling, and installation', qty: 1, unit: 'ls', price: 4500, breakdown: [], breakdownOpen: false, manualItem: true },
  ]
}
