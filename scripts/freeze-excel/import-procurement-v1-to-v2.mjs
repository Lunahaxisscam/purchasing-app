import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const projectRef = 'dcmmuxhseprwbslnqkzq';
const archiveDefault = fileURLToPath(new URL('../../../v1-cold-archive-20261206/', import.meta.url));
const freezeDefault = fileURLToPath(new URL('../../../freeze-excel-v1/', import.meta.url));
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' });
const hash = (value) => createHash('sha256').update(value).digest('hex');
const stableId = (key) => hash(`purchasing:procurement-v1:${key}`).slice(0, 32)
  .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-5$3-8$4-$5');
const ensure = (ok, message) => { if (!ok) throw new Error(message); };
const group = (rows, key) => Map.groupBy(rows, (row) => row[key]);
const index = (rows, key) => {
  const result = new Map();
  for (const r of rows) {
    ensure(r[key] && !result.has(r[key]), `${key} kosong atau duplikat: ${r[key]}`);
    result.set(r[key], r);
  }
  return result;
};
const link = (map, key, label) => {
  ensure(map.has(key), `${label}: referensi tidak ditemukan (${key})`);
  return map.get(key);
};
const quantity = (s) => {
  ensure(/^\d+$/.test(s ?? ''), 'Kuantitas/nominal arsip bukan bilangan bulat non-negatif');
  return BigInt(s);
};
const notes = (...parts) => parts.filter(Boolean).join(' | ');
// Evidence blobs stay in the cold archive; do not publish them through Ops notes.
const clean = (text) => text?.replace(/\[(?:BuktiNota|BuktiTransfer):\s*(?:\[data URL omitted:[^\]]*\]|[^\]]*)\]|\[(?:Pengirim|Pesan|Kanal|BuktiHash|BakpauEvent):[^\]]*\]/gi, '').trim();
const nominal = (text, field) => {
  const value = new RegExp(`\\[${field}:\\s*Rp\\s*([\\d.,]+)\\s*\\]`, 'i').exec(text ?? '')?.[1];
  return value ? quantity(value.replace(/[.,]/g, '')) : null;
};

function parseCsv(text, file, required) {
  const source = text.replace(/^\uFEFF/, '');
  ensure(!/[\u0000\uFFFD]/.test(source), `${file}: karakter CSV rusak`);
  const rows = [];
  let row = [], cell = '', state = 'start';
  for (let i = 0; i <= source.length; i++) {
    const c = source[i];
    if (state === 'quoted') {
      ensure(c !== undefined, `${file}: kutip belum ditutup`);
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') state = 'closed';
      else cell += c;
    } else if (c === undefined || c === ',' || c === '\r' || c === '\n') {
      if (c === undefined && !row.length && state === 'start') break;
      row.push(cell.trim() || null); cell = ''; state = 'start';
      if (c !== ',') {
        if (row.length !== 1 || row[0]) rows.push(row);
        row = [];
        if (c === '\r' && source[i + 1] === '\n') i++;
      }
    } else if (c === '"' && state === 'start') state = 'quoted';
    else {
      ensure(state !== 'closed' && c !== '"', `${file}: kutip tidak sah`);
      cell += c; state = 'plain';
    }
  }
  const header = rows.shift() ?? [];
  ensure(new Set(header).size === header.length && required.split(' ').every((key) => header.includes(key)), `${file}: header tidak cocok`);
  return rows.map((values, i) => {
    ensure(header.length === values.length, `${file}: kolom tidak cocok pada record ${i + 2}`);
    return Object.fromEntries(header.map((key, j) => [key, values[j]]));
  });
}

async function load(archive, freeze) {
  const specs = {
    purchase_requests: 'id pr_number project_id priority status notes created_at title',
    pr_items: 'id pr_id material_id quantity estimated_price status item_name kode unit',
    receivings: 'id purchase_request_id vendor_id status received_date delivery_note invoice_no note created_at project_id',
    receiving_items: 'id receiving_id pr_item_id item_name quantity_received unit note',
    handovers: 'id receiving_id project_id received_by handover_date status note created_at',
    ops_transfers: 'id source receiving_item_id material_id destination quantity project_id stock_value project_cost',
    ops_stock_lots: 'id transfer_id material_id remaining unit_cost',
    ops_stock_allocations: 'transfer_id lot_id quantity unit_cost',
    projects: 'id kode code', vendors: 'id name', materials: 'id kode code name unit',
  };
  const checksums = [];
  const csv = async (folder, file, required) => {
    const text = await readFile(join(folder, `${file}.csv`), 'utf8');
    checksums.push([file, hash(text)]);
    return parseCsv(text, file, required);
  };
  const raw = Object.fromEntries(await Promise.all(Object.entries(specs).map(async ([file, required]) => [file, await csv(archive, file, required)])));
  const [projectRows, vendorRows, materialRows] = await Promise.all([
    csv(freeze, '02_projects', 'project_code'), csv(freeze, '03_vendors', 'vendor_ref name'),
    csv(freeze, '04_materials_stock', 'material_ref sku name unit current_stock as_of_date'),
  ]);
  for (const [table, rows] of Object.entries(raw)) if (table !== 'ops_stock_allocations') {
    index(rows, 'id');
    ensure(rows.every((r) => uuid.test(r.id)), `${table}: ID V1 bukan UUID`);
  }
  const projectCodes = index(projectRows, 'project_code');
  const archivedProjects = index(raw.projects, 'id');
  const archivedMaterials = index(raw.materials, 'id');
  const archivedVendors = index(raw.vendors, 'id');
  const vendors = index(vendorRows, 'vendor_ref');
  const materials = index(materialRows, 'material_ref');
  const cutoff = materialRows[0]?.as_of_date;
  ensure(cutoff && /^\d{4}-\d{2}-\d{2}$/.test(cutoff) && cutoff <= day.format() &&
    materialRows.every((r) => r.as_of_date === cutoff), 'Cut-off freeze berbeda');
  const wantedStock = new Map();
  for (const r of materialRows) {
    const qty = quantity(r.current_stock);
    if (qty) wantedStock.set(r.unit, (wantedStock.get(r.unit) ?? 0n) + qty);
  }
  ensure(wantedStock.size === 2 && wantedStock.get('Lembar') === 9n && wantedStock.get('Box') === 11n, 'Saldo freeze harus 9 Lembar + 11 Box');

  const project = (id) => {
    if (!id) return null;
    const r = link(archivedProjects, id, 'Proyek arsip');
    const code = r.kode ?? r.code;
    link(projectCodes, code, 'Kode proyek freeze');
    return code;
  };
  const vendor = (id) => {
    link(archivedVendors, id, 'Vendor arsip');
    link(vendors, id, 'Vendor freeze');
    return id;
  };
  const materialKey = (name, unit) => `${name.normalize('NFC').toLowerCase()}\u001f${unit.normalize('NFC').toLowerCase()}`;
  const byNameUnit = Map.groupBy(materialRows, (r) => materialKey(r.name, r.unit));
  const unregistered = new Map();
  const material = (id, sku, name, unit, sourceId) => {
    if (id) {
      const archived = link(archivedMaterials, id, 'Material arsip');
      return link(materials, id, `Material freeze ${archived.kode ?? archived.code ?? id}`).material_ref;
    }
    ensure(name && unit, `Material V1 tanpa nama/satuan: ${sourceId}`);
    const key = materialKey(name, unit);
    const exact = sku ? materialRows.filter((r) => r.sku === sku) : (byNameUnit.get(key) ?? []);
    ensure(exact.length <= 1, `Master material ambigu: ${sourceId}`);
    if (exact.length) return exact[0].material_ref;
    const fallback = stableId(`material:${key}`);
    if (!unregistered.has(fallback)) unregistered.set(fallback, { id: fallback, name, unit, category: 'Histori V1' });
    return fallback;
  };
  const date = (s, label) => {
    ensure(/^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s && s <= cutoff, `${label}: tanggal V1 di luar cut-off atau tidak valid`);
    return s;
  };
  const timestamp = (s, label) => {
    ensure(s && Number.isFinite(Date.parse(s)), `${label}: timestamp arsip tidak valid`);
    date(day.format(new Date(s)), label);
    return s;
  };

  const requests = raw.purchase_requests.map((r) => {
    ensure(['APPROVED', 'SUBMITTED', 'REVISI', 'REJECTED'].includes(r.status), `Status PR tidak dikenal: ${r.id}`);
    return { id: r.id, request_ref: r.pr_number, project_id: project(r.project_id),
      status: r.status === 'REJECTED' ? 'CANCELLED' : 'OPEN', created_at: timestamp(r.created_at, r.id),
      notes: notes('Histori V1', `Status V1: ${r.status}`, r.priority, r.title, clean(r.notes)) };
  });
  const requestsById = index(requests, 'id');
  index(requests, 'request_ref');
  const requestItems = raw.pr_items.map((r) => {
    link(requestsById, r.pr_id, 'PR item');
    ensure(quantity(r.quantity) > 0n, `Kuantitas PR nol: ${r.id}`);
    return { id: r.id, purchase_request_id: r.pr_id, qty: r.quantity,
      material_id: material(r.material_id, r.kode, r.item_name, r.unit, r.id),
      notes: notes(`Status V1: ${r.status}`, r.estimated_price && `Estimasi V1: ${r.estimated_price}`) };
  });
  const requestItemsById = index(requestItems, 'id');
  const receiptsById = index(raw.receivings, 'id');
  const receiptItems = index(raw.receiving_items, 'id');
  const itemsByReceipt = group(raw.receiving_items, 'receiving_id');
  const transfersByItem = group(raw.ops_transfers, 'receiving_item_id');
  const lots = index(raw.ops_stock_lots, 'transfer_id');
  ensure(raw.ops_stock_allocations.length === 0, 'Arsip memiliki alokasi FIFO; rekonsiliasi stok belum cocok dengan paket cutover');
  for (const r of raw.receiving_items) link(receiptsById, r.receiving_id, 'Item pembelian');
  for (const r of raw.ops_transfers) {
    const item = link(receiptItems, r.receiving_item_id, 'Transfer');
    const receipt = link(receiptsById, item.receiving_id, 'Transfer pembelian');
    ensure(receipt.status === 'DIBELI' && r.source === 'PURCHASE' && quantity(r.quantity) > 0n, `Transfer bukan transaksi belanja sah: ${r.id}`);
    if (r.destination === 'GUDANG') {
      const lot = link(lots, r.id, 'Lot gudang');
      ensure(r.material_id && lot.material_id === r.material_id && !r.project_id && quantity(r.project_cost) === 0n &&
        quantity(lot.remaining) === quantity(r.quantity) && quantity(r.stock_value) === quantity(r.quantity) * quantity(lot.unit_cost), `Lot berbeda dari transfer: ${r.id}`);
    } else ensure(r.destination === 'TUKANG' && r.project_id && r.project_id === receipt.project_id && !lots.has(r.id), `Tujuan transfer tidak cocok: ${r.id}`);
  }
  ensure(lots.size === raw.ops_transfers.filter((r) => r.destination === 'GUDANG').length, 'Lot tanpa transfer pembelian');

  const purchases = [], purchaseItems = [], handovers = [], handoverItems = [], skipped = [], discrepancies = [], detached = [];
  const warehouseQty = new Map();
  const materialOpening = new Map();
  for (const r of raw.receivings) {
    const code = project(r.project_id);
    const request = r.purchase_request_id ? link(requestsById, r.purchase_request_id, 'PR pembelian') : null;
    ensure(!request || request.project_id === code, `Proyek PR berbeda dari pembelian: ${r.id}`);
    const lines = itemsByReceipt.get(r.id) ?? [];
    const active = lines.filter((i) => {
      if (quantity(i.quantity_received)) return true;
      skipped.push(`item pembelian qty=0: ${i.id}`);
      return false;
    });
    if (r.status === 'NORMAL' && !r.vendor_id && !active.length) {
      skipped.push(`penerimaan NORMAL tanpa vendor/item positif: ${r.invoice_no ?? r.id}`);
      continue;
    }
    ensure(r.status === 'DIBELI' && active.length && r.invoice_no, `Pembelian tidak dapat difinalisasi: ${r.id}`);
    const purchaseDate = date(r.received_date, r.id);
    const stock = active.some((i) => (transfersByItem.get(i.id) ?? []).some((t) => t.destination === 'GUDANG'));
    ensure(stock || code, `Pembelian proyek tanpa proyek: ${r.id}`);
    const total = nominal(r.note, 'Nominal');
    ensure(total !== null && total > 0n, `Subtotal material nota tidak tersedia: ${r.id}`);
    // Freeze the original project invoice subtotal; warehouse receipts are not project costs.
    if (!stock) materialOpening.set(code, (materialOpening.get(code) ?? 0n) + total);
    const purchase = { id: r.id, purchase_ref: r.invoice_no,
      project_id: stock ? null : code, purchase_request_id: stock ? null : request?.id ?? null,
      vendor_id: vendor(r.vendor_id), allocation_type: stock ? 'warehouse_stock' : 'project', purchase_date: purchaseDate,
      shipping_cost: '0', extra_cost: String(nominal(r.note, 'BiayaLain') ?? 0n),
      is_legacy_history: true,
      notes: notes('Histori V1', r.delivery_note, clean(r.note), stock && code && `Proyek asal V1: ${code}`,
        stock && request && `PR asal V1 (alokasi proyek): ${request.request_ref}`),
      created_at: timestamp(r.created_at, r.id), finalized_at: `${purchaseDate}T00:00:00+07:00` };
    if (stock && request) detached.push(`${r.invoice_no} → ${request.request_ref}`);
    purchases.push(purchase);
    let lineTotal = 0n;
    for (const i of active) {
      const qty = quantity(i.quantity_received);
      const transfers = transfersByItem.get(i.id) ?? [];
      const transferred = transfers.reduce((n, t) => n + quantity(t.quantity), 0n);
      ensure(transferred <= qty && (!stock || (transferred === qty && transfers.every((t) => t.destination === 'GUDANG'))),
        `Alokasi campuran atau transfer melebihi pembelian: ${i.id}`);
      const itemRequest = i.pr_item_id ? link(requestItemsById, i.pr_item_id, 'Item PR pembelian') : null;
      ensure((itemRequest?.purchase_request_id ?? null) === (request?.id ?? null), `Item pembelian tidak cocok dengan PR: ${i.id}`);
      const transferMaterials = [...new Set(transfers.map((t) => t.material_id).filter(Boolean))];
      ensure(transferMaterials.length <= 1, `Material transfer berbeda: ${i.id}`);
      const materialId = transferMaterials.length ? material(transferMaterials[0], null, null, null, i.id)
        : itemRequest?.material_id ?? material(null, null, i.item_name.replace(/^\[Proyek:[^\]]+\]\s*/, ''), i.unit, i.id);
      ensure(!itemRequest || itemRequest.material_id === materialId, `Material transfer berbeda dari PR: ${i.id}`);
      const price = quantity(/\[Harga:\s*(\d+)\s*\]/i.exec(i.note ?? '')?.[1]);
      lineTotal += qty * price;
      if (stock) warehouseQty.set(materialId, (warehouseQty.get(materialId) ?? 0n) + qty);
      purchaseItems.push({ id: i.id, purchase_id: r.id, purchase_request_item_id: stock ? null : itemRequest?.id ?? null,
        material_id: materialId, qty: String(qty), unit_price: String(price) });
    }
    if (total !== lineTotal) discrepancies.push(`${r.invoice_no}: subtotal nota ${total}, subtotal item ${lineTotal}`);
  }
  index(purchases, 'purchase_ref');
  const purchaseById = index(purchases, 'id');
  const purchItems = group(purchaseItems, 'purchase_id');
  for (const r of raw.handovers) {
    const receipt = link(receiptsById, r.receiving_id, 'Pembelian handover');
    const code = project(r.project_id);
    ensure(code && code === project(receipt.project_id), `Proyek handover berbeda dari penerimaan: ${r.id}`);
    if (!purchaseById.has(r.receiving_id)) {
      skipped.push(`handover ${r.status} tanpa pembelian valid/item: ${r.id}`);
      continue;
    }
    ensure(r.status === 'DRAFT' && r.received_by, `Handover bukan draft dengan penerima: ${r.id}`);
    handovers.push({ id: r.id, handover_ref: `V1-${r.id}`, project_id: code, recipient_name: r.received_by,
      created_at: timestamp(r.created_at, r.id), notes: notes('Histori V1: DRAFT', `Tanggal V1: ${date(r.handover_date, r.id)}`,
        `Nota V1: ${receipt.invoice_no}`, clean(r.note)) });
    for (const i of purchItems.get(r.receiving_id)) {
      const stock = purchaseById.get(r.receiving_id).allocation_type === 'warehouse_stock';
      handoverItems.push({ id: stableId(`handover:${r.id}:${i.id}`), handover_id: r.id, material_id: i.material_id, qty: i.qty,
        project_purchase_item_id: stock ? null : i.id, warehouse_unit_cost: stock ? i.unit_price : null });
    }
  }
  const sourceHash = hash(JSON.stringify(checksums.sort(([a], [b]) => a.localeCompare(b))));
  return { cutoff, sourceHash, requests, requestItems, purchases, purchaseItems, handovers, handoverItems, warehouseQty, materialOpening,
    materials, vendors, unregistered, wantedStock, skipped, discrepancies, detached };
}

async function clientFor(localUrl) {
  if (localUrl) {
    const url = new URL(localUrl);
    ensure(['postgres:', 'postgresql:'].includes(url.protocol) && ['127.0.0.1', '[::1]'].includes(url.hostname) && url.port &&
      url.username && /^\/[a-zA-Z0-9_]+$/.test(url.pathname) && !url.search && !url.hash,
    '--local-url wajib loopback, port/user/database eksplisit, tanpa opsi');
    const { Client } = (await import('pg')).default;
    return new Client({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port), user: decodeURIComponent(url.username),
      database: url.pathname.slice(1), password: decodeURIComponent(url.password), ssl: false, connectionTimeoutMillis: 5000 });
  }
  let url, env;
  try {
    env = parseEnv(await readFile(new URL('../../.env.local', import.meta.url), 'utf8'));
    url = new URL(env.DATABASE_URL);
  } catch { throw new Error('DATABASE_URL V2 tidak valid'); }
  const user = decodeURIComponent(url.username);
  const direct = url.hostname === `db.${projectRef}.supabase.co` && user === 'postgres';
  const pooler = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === `postgres.${projectRef}`;
  ensure((env.SUPABASE_PROJECT_REF ?? process.env.SUPABASE_PROJECT_REF) === projectRef && (direct || pooler) &&
    ['postgres:', 'postgresql:'].includes(url.protocol) && (!url.port || url.port === '5432') && url.pathname === '/postgres' && url.password,
  `SUPABASE_PROJECT_REF dan URL sesi harus menunjuk Purchasing V2 (${projectRef})`);
  const safe = new URL(`postgresql://${url.hostname}:5432/postgres`);
  safe.username = url.username; safe.password = url.password;
  const { createDatabasePool } = await import('../../lib/v2/postgres.js');
  const pool = createDatabasePool(safe.href);
  try {
    const db = await pool.connect();
    return { query: db.query.bind(db), end: async () => { db.release(); await pool.end(); } };
  } catch (error) { await pool.end(); throw error; }
}

const tableNames = {
  requests: 'purchase_requests', requestItems: 'purchase_request_items', purchases: 'purchases',
  purchaseItems: 'purchase_items', handovers: 'handovers', handoverItems: 'handover_items',
};

async function restoreMaterialOpening(query, plan) {
  const { rows } = await query(`SELECT p.id, p.code, b.cutoff_date::text, b.amount::text
    FROM public.projects p LEFT JOIN public.finance_opening_balances b
      ON b.project_id=p.id AND b.category='MATERIAL' WHERE p.code=ANY($1::text[])`, [[...plan.materialOpening.keys()]]);
  const byCode = index(rows, 'code');
  let restored = 0;
  for (const [code, amount] of plan.materialOpening) {
    const row = link(byCode, code, 'Proyek saldo awal MATERIAL V2');
    ensure(row.cutoff_date === plan.cutoff, `Saldo awal MATERIAL freeze tidak cocok: ${code}`);
    if (quantity(row.amount) === amount) continue;
    ensure(quantity(row.amount) === 0n, `Saldo awal MATERIAL sudah berisi nilai berbeda: ${code}`);
    const marker = `Subtotal nota proyek V1; cut-off ${plan.cutoff}; sha256=${plan.sourceHash}`;
    await query(`UPDATE public.finance_opening_balances SET amount=$2, notes=concat_ws(' | ',nullif(notes,''),$3::text)
      WHERE project_id=$1 AND category='MATERIAL'`, [row.id, String(amount), marker]);
    restored++;
  }
  return restored;
}

async function apply(plan, localUrl) {
  let db, step = 'koneksi';
  try {
    db = await clientFor(localUrl);
    if (db.connect) await db.connect();
    const query = db.query.bind(db);
    await query('BEGIN');
    await query("SET LOCAL search_path = pg_catalog, public; SET LOCAL lock_timeout = '10s'");
    step = 'lock cutover';
    await query(`LOCK TABLE public.projects, public.vendors, public.materials, public.purchase_requests,
      public.purchase_request_items, public.purchases, public.purchase_items, public.handovers, public.handover_items,
      public.stock_movements, public.finance_opening_balances IN SHARE ROW EXCLUSIVE MODE`);
    const { rows: [{ detached: financeDetached }] } = await query(`SELECT
      to_regclass('public.v_project_finance_summary') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pg_rewrite r JOIN pg_depend d
          ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid AND d.refclassid='pg_class'::regclass
        WHERE r.ev_class=to_regclass('public.v_project_finance_summary')
          AND d.refobjid IN ('public.purchases'::regclass, 'public.purchase_items'::regclass,
            'public.handovers'::regclass, 'public.handover_items'::regclass)
      ) AS detached`);
    ensure(financeDetached, 'Terapkan pemisahan Finance (009) sebelum impor Ops');
    const { rows: [guard] } = await query(`SELECT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid='public.purchases'::regclass
        AND attname='is_legacy_history' AND NOT attisdropped
      ) AS supported`);
    ensure(guard.supported, 'Terapkan pengaman nota historis (009) sebelum impor Ops');
    const insert = async (table, row) => {
      const cols = Object.keys(row);
      return query(`INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
    };
    const expected = Object.fromEntries(Object.keys(tableNames).map((k) => [k, plan[k].length]));
    const counts = {};
    for (const [key, table] of Object.entries(tableNames)) {
      const { rows: [r] } = await query(`SELECT count(*)::int AS n FROM public.${table} WHERE id = ANY($1::uuid[])`, [plan[key].map((r) => r.id)]);
      counts[key] = r.n;
    }
    const stockMarker = `Netralisasi penerimaan gudang V1; cut-off ${plan.cutoff}; sha256=${plan.sourceHash}`;
    const { rows: adjustments } = await query(`SELECT notes, qty_delta::text FROM public.stock_movements
      WHERE movement_type='ADJUSTMENT' AND notes LIKE 'Netralisasi penerimaan gudang V1;%'`);
    if (Object.values(counts).some(Boolean) || adjustments.length) {
      const expectedDeltas = [...plan.warehouseQty.values()].map((qty) => String(-qty)).sort();
      ensure(Object.keys(counts).every((k) => counts[k] === expected[k]) && adjustments.every((r) => r.notes === stockMarker) &&
        JSON.stringify(adjustments.map((r) => r.qty_delta).sort()) === JSON.stringify(expectedDeltas),
      'Histori V1 parsial atau berbeda dari arsip yang telah diimpor; tidak ditimpa');
      const ids = plan.purchases.map((r) => r.id);
      const { rowCount: live } = await query(`SELECT id FROM public.purchases
        WHERE id=ANY($1::uuid[]) AND finalized_at IS NOT NULL AND voided_at IS NULL`, [ids]);
      ensure(live === ids.length, 'Nota histori V1 tidak lagi final atau telah di-void; tidak ditimpa');
      const { rowCount: legacyFlags } = await query(`UPDATE public.purchases SET is_legacy_history=true
        WHERE id=ANY($1::uuid[]) AND NOT is_legacy_history`, [ids]);
      step = 'saldo awal MATERIAL';
      const openingBalances = await restoreMaterialOpening(query, plan);
      await query('COMMIT');
      return { rows: 0, materialMasters: 0, stockAdjustments: 0, openingBalances, legacyFlags };
    }

    step = 'resolve master V2';
    const projectKeys = [...new Set([...plan.requests, ...plan.purchases, ...plan.handovers].map((r) => r.project_id).filter(Boolean))];
    const { rows: projects } = await query('SELECT id,code,status FROM public.projects WHERE code=ANY($1::text[])', [projectKeys]);
    const projectIds = index(projects, 'code');
    for (const key of projectKeys) link(projectIds, key, 'Proyek V2');
    const { rows: vendorRows } = await query('SELECT id,name FROM public.vendors');
    const vendorIds = new Map();
    for (const ref of new Set(plan.purchases.map((r) => r.vendor_id))) {
      const { name } = link(plan.vendors, ref, 'Vendor freeze');
      const candidates = vendorRows.filter((r) => r.id === ref || r.name === name);
      ensure(candidates.length === 1 && candidates[0].name === name, `Vendor V2 kosong/ambigu: ${ref}`);
      vendorIds.set(ref, candidates[0].id);
    }
    const { rows: materialRows } = await query(`SELECT id,sku,name,unit,current_stock::text FROM public.materials`);
    const skus = new Map(materialRows.filter((r) => r.sku).map((r) => [r.sku, r]));
    const actualStock = new Map(materialRows.map((r) => [r.id, quantity(r.current_stock)]));
    const materialIds = new Map();
    for (const ref of new Set([...plan.requestItems, ...plan.purchaseItems].map((r) => r.material_id))) {
      const frozen = plan.materials.get(ref);
      if (frozen) {
        const candidate = frozen.sku ? skus.get(frozen.sku) : materialRows.find((r) => r.id === ref);
        ensure(candidate && candidate.unit === frozen.unit, `SKU/ID material V2 atau satuan tidak cocok: ${frozen.sku ?? ref}`);
        materialIds.set(ref, candidate.id);
      } else {
        const fallback = link(plan.unregistered, ref, 'Material histori');
        const possible = materialRows.filter((r) => r.id === ref || (r.name.toLowerCase() === fallback.name.toLowerCase() && r.unit.toLowerCase() === fallback.unit.toLowerCase()));
        ensure(possible.length <= 1 && !possible.some((r) => r.id === ref), `Material histori V2 bentrok: ${ref}`);
        materialIds.set(ref, possible[0]?.id ?? ref);
      }
    }
    const originalStock = Object.fromEntries(actualStock);
    for (const r of plan.materials.values()) {
      const qty = quantity(r.current_stock);
      if (!qty) continue;
      const master = link(skus, r.sku, 'Stok freeze V2');
      const { rows: [opening] } = await query(`SELECT qty_delta::text FROM public.stock_movements
        WHERE material_id=$1 AND movement_type='OPENING_BALANCE'`, [master.id]);
      ensure(opening && quantity(opening.qty_delta) === qty, `OPENING_BALANCE V2 tidak cocok: ${r.sku}`);
    }
    const stockByUnit = new Map();
    for (const r of materialRows) {
      const qty = actualStock.get(r.id);
      if (qty) stockByUnit.set(r.unit, (stockByUnit.get(r.unit) ?? 0n) + qty);
    }
    ensure(stockByUnit.size === plan.wantedStock.size && [...plan.wantedStock].every(([unit, qty]) => stockByUnit.get(unit) === qty),
      'Stok V2 telah berubah dari cutover 9 Lembar + 11 Box');

    step = 'impor histori operasional';
    let materialMasters = 0;
    for (const [ref, row] of plan.unregistered) if (materialIds.get(ref) === ref) {
      await insert('materials', row); materialMasters++;
    }
    // Temporarily unlock only affected DONE projects. The table lock keeps this invisible to concurrent writers.
    const done = projects.filter((r) => r.status === 'DONE').map((r) => r.id);
    const { rows: closed } = await query(`SELECT id, closed_at::text, closed_by FROM public.projects
      WHERE id=ANY($1::uuid[])`, [done]);
    if (done.length) {
      // Hold the table lock through restore; suppress only the duplicate closing event on restore.
      await query('ALTER TABLE public.projects DISABLE TRIGGER snapshot_project_closing');
      await query("UPDATE public.projects SET status='ACTIVE',closed_at=NULL,closed_by=NULL WHERE id=ANY($1::uuid[])", [done]);
    }
    for (const [key, table] of Object.entries(tableNames)) for (const source of plan[key]) {
      const row = { ...source };
      if (row.project_id) row.project_id = projectIds.get(row.project_id).id;
      if (row.vendor_id) row.vendor_id = vendorIds.get(row.vendor_id);
      if (row.material_id) row.material_id = materialIds.get(row.material_id);
      if (key === 'purchases') delete row.finalized_at;
      await insert(table, row);
    }
    for (const r of plan.purchases) await query('UPDATE public.purchases SET finalized_at=$2 WHERE id=$1', [r.id, r.finalized_at]);
    for (const r of plan.requests) if (r.status !== 'CANCELLED' && plan.requestItems.some((i) => i.purchase_request_id === r.id)) {
      await query('SELECT purchasing_private.refresh_purchase_request($1)', [r.id]);
    }

    step = 'rekonsiliasi stok gudang';
    // Finalizing historical warehouse purchases creates native IN_PURCHASE rows. Offset only those receipts:
    // the freeze OPENING_BALANCE already incorporates their net V1 effect. Never alter an old movement.
    for (const [ref, qty] of plan.warehouseQty) await insert('stock_movements', { material_id: materialIds.get(ref),
      movement_type: 'ADJUSTMENT', qty_delta: String(-qty), notes: stockMarker });
    const { rows: stockAfter } = await query('SELECT id,current_stock::text FROM public.materials');
    ensure(stockAfter.every((r) => quantity(r.current_stock) === (originalStock[r.id] ?? 0n)), 'Stok per material berubah; rollback');

    if (done.length) {
      for (const r of closed) await query("UPDATE public.projects SET status='DONE',closed_at=$2,closed_by=$3 WHERE id=$1", [r.id, r.closed_at, r.closed_by]);
      await query('ALTER TABLE public.projects ENABLE TRIGGER snapshot_project_closing');
    }
    step = 'saldo awal MATERIAL';
    const openingBalances = await restoreMaterialOpening(query, plan);
    await query('COMMIT');
    return { ...expected, materialMasters, stockAdjustments: plan.warehouseQty.size, openingBalances };
  } catch (error) {
    await db?.query('ROLLBACK').catch(() => {});
    if (!/^[A-Z0-9]{5}$/.test(error.code ?? '')) throw error;
    throw new Error(`Impor gagal pada tahap ${step} (${error.code})`);
  } finally { await db?.end(); }
}

try {
  const args = process.argv.slice(2);
  const usage = 'Pemakaian: node import-procurement-v1-to-v2.mjs [--dry-run | --apply] [--archive DIR] [--freeze DIR] [--local-url URL (hanya apply)]';
  const mode = args.shift() ?? '--dry-run';
  const options = new Map();
  while (args.length) {
    const [key, value] = args.splice(0, 2);
    ensure(['--archive', '--freeze', '--local-url'].includes(key) && !options.has(key) && value && !value.startsWith('-'), usage);
    options.set(key, value);
  }
  ensure(['--dry-run', '--apply'].includes(mode) && (mode === '--apply' || !options.has('--local-url')), usage);
  const plan = await load(resolve(options.get('--archive') ?? archiveDefault), resolve(options.get('--freeze') ?? freezeDefault));
  const localUrl = options.get('--local-url');
  if (mode === '--apply') {
    const counts = await apply(plan, localUrl);
    console.log(`APPLY: COMMIT ${localUrl ? 'PostgreSQL lokal' : 'Purchasing V2'}; ${JSON.stringify(counts)}`);
  } else console.log('DRY-RUN: tanpa koneksi DB');
  for (const [key, table] of Object.entries(tableNames)) console.log(`${table}: ${plan[key].length}`);
  console.log(`Material ad hoc tanpa master freeze: ${plan.unregistered.size}; pembelian gudang: ${plan.purchases.filter((r) => r.allocation_type === 'warehouse_stock').length}`);
  console.log('Saldo stok cut-off: 9 Lembar + 11 Box');
  console.log(`Saldo awal MATERIAL V1: Rp${[...plan.materialOpening.values()].reduce((sum, amount) => sum + amount, 0n)} (${plan.materialOpening.size} proyek)`);
  for (const [label, rows] of [['Tidak diimpor', plan.skipped], ['Subtotal V1 berbeda', plan.discrepancies], ['Relasi PR gudang disimpan pada catatan', plan.detached]]) {
    for (const row of rows) console.log(`${label}: ${row}`);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
