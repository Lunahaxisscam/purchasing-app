import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { sheets } from './generate-template.mjs';

const brands = ['NOIR', 'KABINEKU'];
const finance = { material_cost: 'MATERIAL', labor_cost: 'UPAH', other_cost: 'EXTRA' };
const jakarta = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' });
const defaultFolder = fileURLToPath(new URL('../../../freeze-excel-v1/', import.meta.url));
const required = [
  'customer_ref name', 'project_code name status contract_value', 'vendor_ref name is_active',
  'material_ref name unit current_stock as_of_date', 'worker_ref full_name is_active',
  'project_code cutoff_date material_cost labor_cost other_cost',
  'kasbon_ref worker_ref advance_date original_amount remaining_amount as_of_date',
  'brand invoice_number customer_ref issue_date total_amount paid_amount remaining_amount as_of_date',
  'brand year last_number',
];
const uniqueKeys = ['customer_ref', 'project_code', 'vendor_ref', 'material_ref', 'worker_ref',
  'project_code', 'kasbon_ref', 'brand invoice_number', 'brand year'];

// Comma CSV with Excel quoting, embedded newlines, doubled quotes, and optional BOM.
function csv(text, file) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!text.endsWith('\n')) text += '\n';
  const records = [];
  let fields = [], value = '', state = 'start', line = 1, start = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (state === 'quoted') {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') state = 'closed';
      else { value += c; if (c === '\n') line++; }
    } else if (c === ',' || c === '\n') {
      fields.push(value.trim()); value = ''; state = 'start';
      if (c === '\n') { records.push({ fields, line: start }); fields = []; start = ++line; }
    } else if (c === '"' && state === 'start') state = 'quoted';
    else if (state === 'closed' || c === '"') throw new Error(`${file}:${line}: kutip CSV tidak sah`);
    else { value += c; state = 'plain'; }
  }
  if (state === 'quoted') throw new Error(`${file}:${start}: kutip CSV belum ditutup`);
  return records;
}

const scale = 10n ** 12n;
const units = (s) => { const [whole, fraction = ''] = s.split('.'); return BigInt(whole) * scale + BigInt(fraction.padEnd(12, '0')); };
const format = (n) => `${n / scale}.${String(n % scale).padStart(12, '0')}`.replace(/\.?0+$/, '');
const total = (rows, column) => format(rows.reduce((sum, row) => sum + units(row[column]), 0n));
const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && !s.startsWith('0000') &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

async function load(folder) {
  const checks = [], sets = [], all = [];
  let cutoff;
  const today = jakarta.format();
  for (const [idx, [file, header]] of Object.entries(sheets).entries()) {
    let source;
    try { source = await readFile(join(folder, file), 'utf8'); }
    catch (error) { throw new Error(`${file}: tidak dapat dibaca (${error.code})`); }
    const [head, ...records] = csv(source, file), columns = header.split(',');
    if (head.fields.join(',') !== header || head.fields.length !== columns.length) throw new Error(`${file}: header harus ${header}`);
    const keys = new Set(); sets.push(keys);
    all.push(records.filter(({ fields }) => fields.length !== 1 || fields[0]).map(({ fields, line }) => {
      const check = (ok, reason) => { if (!ok) throw new Error(`${file}:${line}: ${reason}`); };
      check(fields.length === columns.length, 'jumlah kolom tidak cocok');
      check(fields.every((s) => !s.includes('\0') && !s.includes('\uFFFD')), 'gunakan CSV UTF-8 tanpa karakter rusak');
      const r = Object.fromEntries(columns.map((col, i) => [col, fields[i] || null]));
      for (const col of required[idx].split(' ')) check(r[col] !== null, `${col} wajib diisi`);
      const key = JSON.stringify(uniqueKeys[idx].split(' ').map((col) => r[col]));
      check(!keys.has(key), `duplikat ${uniqueKeys[idx]}`); keys.add(key);
      for (const col of ['contract_value', 'reference_price', 'current_stock', ...Object.keys(finance),
        'original_amount', 'remaining_amount', 'total_amount', 'paid_amount']) {
        if (r[col] != null) check(/^\d+(\.\d{1,12})?$/.test(r[col]), `${col} harus angka non-negatif (maks. 12 desimal)`);
      }
      if (r.is_active) check(['true', 'false'].includes(r.is_active), 'is_active harus true/false');
      if (r.brand) check(brands.includes(r.brand), 'brand harus NOIR/KABINEKU');
      for (const col of ['as_of_date', 'cutoff_date', 'advance_date', 'issue_date', 'due_date']) {
        if (r[col]) check(isDate(r[col]), `${col} bukan tanggal YYYY-MM-DD yang valid`);
      }
      const date = r.as_of_date ?? r.cutoff_date;
      if (date) {
        cutoff ??= date;
        check(date === cutoff && date <= today, 'tanggal cut-off berbeda antarbaris atau di masa depan');
      }
      if (r.status) {
        check(r.status === 'ACTIVE' && !r.closed_at || r.status === 'DONE' && r.closed_at, 'status/closed_at tidak cocok');
        if (r.closed_at) check(isDate(r.closed_at.slice(0, 10)) && Number.isFinite(Date.parse(r.closed_at)) &&
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(r.closed_at), 'closed_at wajib ISO 8601 dengan zona');
      }
      if (r.kasbon_ref) check(r.advance_date <= date && units(r.remaining_amount) > 0n &&
        units(r.remaining_amount) <= units(r.original_amount), 'tanggal/pokok/sisa kasbon tidak konsisten');
      if (r.invoice_number) check(r.issue_date <= date && (!r.due_date || r.due_date >= r.issue_date) &&
        units(r.remaining_amount) > 0n && units(r.total_amount) - units(r.paid_amount) === units(r.remaining_amount) &&
        (units(r.paid_amount) === 0n || r.evidence_ref), 'tanggal/nominal/bukti invoice tidak konsisten');
      if (r.year) check(/^[2-9]\d{3}$/.test(r.year) && /^\d+$/.test(r.last_number) &&
        BigInt(r.last_number) < 9223372036854775807n, 'year/last_number tidak valid');
      checks.push([r, check]);
      return r;
    }));
  }
  const sku = new Set(), seed = new Map(all[8].map((r) => [`${r.brand}/${r.year}`, BigInt(r.last_number)]));
  for (const [r, check] of checks) {
    for (const [field, i] of [['customer_ref', 0], ['project_code', 1], ['worker_ref', 4]]) {
      if (r[field]) check(sets[i].has(JSON.stringify([r[field]])), `referensi ${field} tidak ada di master`);
    }
    if (r.sku) { check(!sku.has(r.sku), 'SKU duplikat'); sku.add(r.sku); }
    if (r.closed_at && cutoff) check(jakarta.format(new Date(r.closed_at)) <= cutoff, 'tanggal tutup proyek melewati cut-off');
    if (r.invoice_number) {
      const year = r.issue_date.slice(0, 4), seeded = seed.get(`${r.brand}/${year}`);
      check(seeded > 0n, 'seed positif untuk brand/tahun invoice belum ada');
      const match = /^(NL|KB)(\d{2})(0[1-9]|1[0-2])(\d{3,})$/.exec(r.invoice_number);
      if (match) check(match[1] === (r.brand === 'NOIR' ? 'NL' : 'KB') && match[2] === year.slice(2) &&
        seeded >= BigInt(match[4]), 'brand/tahun nomor invoice berbeda atau last_number terlalu kecil');
    }
  }
  return { all, cutoff, seed };
}

function report([customers, projects, vendors, materials, workers, opening, kasbon, invoices, seeds], cutoff) {
  const stock = new Map();
  for (const r of materials) stock.set(r.unit, (stock.get(r.unit) ?? 0n) + units(r.current_stock));
  const names = workers.map((r) => JSON.stringify(r.full_name)).join(', ');
  console.log(`Cut-off WIB: ${cutoff ?? '—'}\nCustomer: ${customers.length} | Proyek: ${projects.length} | Vendor: ${vendors.length}`);
  console.log(`Material: ${materials.length} | Stok: ${[...stock].map(([unit, n]) => `${format(n)} ${JSON.stringify(unit)}`).join(', ') || '—'}`);
  console.log(`Tukang: ${workers.length}${names ? ` (${names})` : ''}`);
  const costs = Object.keys(finance).map((col) => [finance[col], total(opening, col)]);
  const openingTotal = format(costs.reduce((sum, [, amount]) => sum + units(amount), 0n));
  console.log(`Saldo awal Finance: Rp ${openingTotal} (${opening.length} proyek; ${costs.map(([category, amount]) => `${category} ${amount}`).join(', ')})`);
  console.log(`Kasbon terbuka: Rp ${total(kasbon, 'remaining_amount')} (${kasbon.length})\nPiutang invoice: Rp ${total(invoices, 'remaining_amount')} (${invoices.length})`);
  console.log(`Seed invoice_sequences: ${seeds.map((r) => `${r.brand}/${r.year}=${r.last_number}`).join(', ') || '—'}`);
}

async function apply([customers, projects, vendors, materials, workers, opening, kasbon, invoices, seeds]) {
  // Only --apply reads the local config; never use inherited DATABASE_URL or print connection errors verbatim.
  let url, user, password;
  try {
    const env = await readFile(new URL('../../.env.local', import.meta.url), 'utf8');
    url = new URL(parseEnv(env).DATABASE_URL); user = decodeURIComponent(url.username); password = decodeURIComponent(url.password);
  } catch { throw new Error('DATABASE_URL tidak valid di konfigurasi V2'); }
  const ref = 'dcmmuxhseprwbslnqkzq';
  const direct = url.hostname === `db.${ref}.supabase.co` && user === 'postgres';
  const pooler = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === `postgres.${ref}`;
  if ((!direct && !pooler) || !['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname !== '/postgres' ||
      (url.port && url.port !== '5432') || !password) throw new Error('Target bukan koneksi sesi Supabase Purchasing V2 yang diizinkan');
  const { Client } = (await import('pg')).default;
  const db = new Client({ host: url.hostname, port: 5432, database: 'postgres', user, password,
    ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 10000, options: '-c search_path=pg_catalog,public' });
  const put = (table, row, returning = '') => {
    const entries = Object.entries(row);
    return db.query(`INSERT INTO public.${table} (${entries.map(([key]) => key).join(', ')}) VALUES (${entries.map((_, i) => `$${i + 1}`).join(', ')}) ${returning}`, entries.map(([, value]) => value));
  };
  const copy = async (table, rows, key, transform = (r) => r) => {
    const ids = new Map();
    for (const { [key]: ref, ...r } of rows) ids.set(ref, (await put(table, transform(r, ref), 'RETURNING id')).rows[0].id);
    return ids;
  };
  let step = 'koneksi';
  try {
    await db.connect();
    await db.query('BEGIN');
    step = 'cek DB V2 kosong';
    const tables = ['customers', 'projects', 'vendors', 'materials', 'stock_movements', 'workers', 'finance_opening_balances',
      'kasbon_entries', 'sales_invoices', 'sales_invoice_payments', 'invoice_sequences'];
    await db.query("SET LOCAL lock_timeout = '10s'");
    await db.query(`LOCK TABLE ${tables.map((t) => `public.${t}`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`);
    if ((await db.query(`SELECT ${tables.slice(0, -1).map((t) => `EXISTS (SELECT 1 FROM public.${t})`).join(' OR ')} AS occupied`)).rows[0].occupied) {
      throw new Error('DB V2 sudah berisi data; impor satu kali dibatalkan');
    }
    step = 'master';
    const ids = await copy('customers', customers, 'customer_ref');
    const projectIds = await copy('projects', projects, 'project_code', ({ customer_ref, status, closed_at, ...r }, code) =>
      ({ ...r, code, customer_id: ids.get(customer_ref) }));
    await copy('vendors', vendors, 'vendor_ref');
    const materialIds = await copy('materials', materials, 'material_ref', ({ current_stock, as_of_date, ...r }) => r);
    const workerIds = await copy('workers', workers, 'worker_ref');
    step = 'saldo awal';
    for (const r of materials) if (units(r.current_stock) > 0n) await put('stock_movements', {
      material_id: materialIds.get(r.material_ref), movement_type: 'OPENING_BALANCE', qty_delta: r.current_stock, notes: `Freeze V1 ${r.as_of_date}` });
    for (const r of opening) for (const [col, category] of Object.entries(finance)) await put('finance_opening_balances', {
      project_id: projectIds.get(r.project_code), category, cutoff_date: r.cutoff_date, amount: r[col], notes: r.notes });
    for (const r of kasbon) await put('kasbon_entries', { worker_id: workerIds.get(r.worker_ref), project_id: projectIds.get(r.project_code),
      entry_type: 'KASBON', entry_date: r.as_of_date, amount: r.remaining_amount,
      notes: [`Freeze V1 ${r.kasbon_ref} (${r.advance_date}; pokok ${r.original_amount})`, r.evidence_ref, r.notes].filter(Boolean).join(' | ') });
    for (const r of projects) if (r.status === 'DONE') await db.query("UPDATE public.projects SET status = 'DONE', closed_at = $1 WHERE id = $2", [r.closed_at, projectIds.get(r.project_code)]);
    step = 'invoice historis';
    // Restore original issued records without invoking the new-invoice numbering trigger. DDL and writes roll back together.
    if (invoices.length) await db.query('ALTER TABLE public.sales_invoices DISABLE TRIGGER allocate_invoice_number');
    for (const r of invoices) {
      const { id } = (await put('sales_invoices', { brand: r.brand, invoice_number: r.invoice_number, status: 'TERBIT',
        customer_id: ids.get(r.customer_ref), project_id: projectIds.get(r.project_code), issued_at: `${r.issue_date}T00:00:00+07:00`,
        due_date: r.due_date, total_amount: r.total_amount, metadata: { source: 'freeze_v1', cutoff_date: r.as_of_date, notes: r.notes } }, 'RETURNING id')).rows[0];
      if (units(r.paid_amount) > 0n) await put('sales_invoice_payments', { sales_invoice_id: id, amount: r.paid_amount,
        proof_path: r.evidence_ref, paid_at: `${r.as_of_date}T23:59:59+07:00`, notes: 'Pembayaran kumulatif V1 hingga cut-off' });
    }
    if (invoices.length) await db.query('ALTER TABLE public.sales_invoices ENABLE TRIGGER allocate_invoice_number');
    step = 'seed invoice';
    for (const r of seeds) if (BigInt(r.last_number) > 0n) await db.query(`INSERT INTO public.invoice_sequences AS s (brand, issue_year, last_number)
      VALUES ($1, $2, $3) ON CONFLICT (brand, issue_year) DO UPDATE SET last_number = greatest(s.last_number, EXCLUDED.last_number)`,
    [r.brand, r.year, r.last_number]);
    step = 'commit';
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    if (error.message === 'DB V2 sudah berisi data; impor satu kali dibatalkan') throw error;
    throw new Error(`Impor gagal pada tahap ${step}${/^[A-Z0-9_]+$/.test(error.code ?? '') ? ` (${error.code})` : ''}`);
  } finally { await db.end(); }
}

try {
  const args = process.argv.slice(2), modes = args.filter((arg) => arg.startsWith('-')), folders = args.filter((arg) => !arg.startsWith('-'));
  if (modes.length > 1 || modes.some((arg) => !['--dry-run', '--apply'].includes(arg)) || folders.length > 1 || folders[0] === '') {
    throw new Error('Pemakaian: node scripts/freeze-excel/import-to-v2.mjs [--dry-run | --apply] [direktori]');
  }
  const { all, cutoff, seed } = await load(folders.length ? resolve(folders[0]) : defaultFolder);
  if (modes[0] === '--apply') {
    if (!cutoff && all.slice(0, 8).some((rows) => rows.length)) throw new Error('Paket bisnis harus memuat tanggal cut-off');
    const year = (cutoff ?? jakarta.format()).slice(0, 4);
    if (!brands.every((brand) => seed.has(`${brand}/${year}`))) throw new Error(`Isi seed NOIR dan KABINEKU untuk ${year} sebelum --apply`);
    if (!cutoff && ![...seed.values()].some((n) => n > 0n)) throw new Error('Tidak ada data bisnis atau seed positif untuk diimpor');
    await apply(all);
    console.log('APPLY: COMMIT V2');
  } else console.log('DRY-RUN: tanpa koneksi DB');
  report(all, cutoff);
} catch (error) { console.error(error.message); process.exitCode = 1; }
