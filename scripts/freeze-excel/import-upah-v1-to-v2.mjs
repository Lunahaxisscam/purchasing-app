import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const projectRef = 'dcmmuxhseprwbslnqkzq';
const defaultArchive = fileURLToPath(new URL('../../../v1-cold-archive-20261206/', import.meta.url));
const specs = {
  tukang: [2, 'id kode nama unit_bisnis aktif created_at updated_at'],
  projects: [62, 'id tukang_id project_name project_id status arsip_manual total_manual sort_order created_at updated_at', 'project_id arsip_manual total_manual'],
  items: [793, 'id project_id pekerjaan ukuran satuan_ukuran harga_satuan upah_rincian catatan sort_order created_at updated_at', 'satuan_ukuran catatan'],
  kasbon: [137, 'id tukang_id tanggal jenis deskripsi metode nominal bukti sort_order created_at updated_at', 'metode bukti'],
  penyesuaian: [5, 'id tukang_id source_totalan_id destination_totalan_id tipe nominal alasan actor tanggal idempotency_key status consumed_at reversed_at reversed_by created_at updated_at', 'destination_totalan_id consumed_at reversed_at reversed_by'],
  totalan: [11, 'id tukang_id no_totalan tanggal seq kasbon_dipotong total_upah hak_bersih pembayaran_aktual saldo_akhir status created_at updated_at final carried_residual opening_adjustment residual_before_carry'],
  totalan_projects: [61, 'id totalan_id project_id nama_snapshot total_upah sort_order'],
  totalan_kasbon: [119, 'id totalan_id kasbon_id nominal'],
};
const expected = { asep: 500000n, pujon: 20000000n };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const decimalFields = new Set('total_manual ukuran harga_satuan upah_rincian nominal kasbon_dipotong total_upah hak_bersih pembayaran_aktual saldo_akhir carried_residual opening_adjustment residual_before_carry'.split(' '));
const boolFields = new Set(['aktif', 'arsip_manual', 'final']);
const fail = (message) => { throw new Error(message); };
const check = (ok, message) => { if (!ok) fail(message); };
const scale = 10n ** 12n;

function units(s) {
  const m = /^(-?)(\d+)(?:\.(\d{1,12}))?$/.exec(s);
  if (!m) fail('Nominal atau ukuran bukan desimal yang valid');
  return (m[1] ? -1n : 1n) * (BigInt(m[2]) * scale + BigInt((m[3] ?? '').padEnd(12, '0')));
}

// Preserve text as exported, including embedded commas, newlines and escaped quotes.
function parseCsv(text, file) {
  text = text.replace(/^\uFEFF/, '');
  check(!/[\u0000\uFFFD]/.test(text), `${file}: gunakan CSV UTF-8 tanpa karakter rusak`);
  const rows = [];
  let row = [], value = '', state = 'start', line = 1, start = 1;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (state === 'quoted') {
      if (c === undefined) fail(`${file}:${start}: kutip belum ditutup`);
      if (c === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (c === '"') state = 'closed';
      else { value += c; if (c === '\n') line++; }
    } else if (c === undefined || c === ',' || c === '\n' || c === '\r') {
      if (c === undefined && row.length === 0 && state === 'start') break;
      row.push(value); value = ''; state = 'start';
      if (c !== ',') {
        rows.push({ row, line: start }); row = []; start = ++line;
        if (c === '\r' && text[i + 1] === '\n') i++;
      }
    } else if (state === 'start' && c === '"') state = 'quoted';
    else {
      check(state !== 'closed' && c !== '"', `${file}:${line}: kutip tidak sah`);
      state = 'plain'; value += c;
    }
  }
  return rows;
}

async function csvRows(folder, file, expectedHeader) {
  const [head, ...rows] = parseCsv(await readFile(join(folder, file), 'utf8'), file);
  const columns = head?.row ?? [];
  check((!expectedHeader || columns.join(' ') === expectedHeader) && columns.length > 0
    && new Set(columns).size === columns.length, `${file}: header tidak cocok`);
  return rows.map(({ row, line }) => {
    check(row.length === columns.length, `${file}:${line}: jumlah kolom tidak cocok`);
    return Object.fromEntries(columns.map((col, i) => [col, row[i] === '' ? null : row[i]]));
  });
}

function balances(data) {
  // V1 cutover balance excludes all allocations, including those reserved in drafts.
  // Historical PELUNASAN entries do not reduce this balance a second time.
  const allocated = new Set(data.totalan_kasbon.map((r) => r.kasbon_id));
  return Object.fromEntries(data.tukang.map((w) => [w.kode, data.kasbon.reduce((sum, k) =>
    k.tukang_id === w.id && k.jenis === 'KASBON' && !allocated.has(k.id) ? sum + units(k.nominal) : sum, 0n)]));
}

async function load(folder) {
  const data = {}, byId = {};
  for (const [key, [count, header, optional = '']] of Object.entries(specs)) {
    const rows = await csvRows(folder, `upah_${key}.csv`, header);
    check(rows.length === count, `upah_${key}: ${rows.length} baris, seharusnya ${count}`);
    const nullable = new Set(optional.split(' '));
    const ids = new Map();
    rows.forEach((r, i) => {
      const at = `upah_${key} baris data ${i + 1}`;
      for (const [col, val] of Object.entries(r)) {
        if (val === null) { check(nullable.has(col), `${at}: ${col} kosong`); continue; }
        if (col === 'id' || col.endsWith('_id')) check(uuid.test(val), `${at}: ${col} bukan UUID`);
        if (boolFields.has(col)) check(val === 't' || val === 'f', `${at}: ${col} bukan boolean`);
        if (decimalFields.has(col)) units(val);
        if (col === 'sort_order' || col === 'seq') check(/^-?\d+$/.test(val) && Number.isInteger(+val)
          && +val >= -2147483648 && +val <= 2147483647 && (col !== 'seq' || +val > 0), `${at}: ${col} bukan integer yang valid`);
        if (col === 'tanggal') check(/^\d{4}-\d{2}-\d{2}$/.test(val) && !val.startsWith('0000')
          && Number.isFinite(Date.parse(val)) && new Date(val).toISOString().slice(0, 10) === val, `${at}: tanggal tidak valid`);
        if (col.endsWith('_at')) {
          const ts = val.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
          check(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(ts)
            && Number.isFinite(Date.parse(ts)), `${at}: ${col} bukan timestamp berzona`);
        }
      }
      check(!ids.has(r.id), `${at}: ID duplikat`);
      ids.set(r.id, r);
    });
    data[key] = rows; byId[key] = ids;
  }

  function ref(table, id) {
    const row = byId[table].get(id);
    check(row, `${table}: referensi tidak ditemukan (${id})`);
    return row;
  }
  check(new Set(data.tukang.map((r) => r.kode)).size === 2, 'Kode tukang duplikat');
  for (const key of ['projects', 'kasbon', 'totalan', 'penyesuaian']) for (const r of data[key]) ref('tukang', r.tukang_id);
  for (const r of data.projects) check(['ON_GOING', 'SELESAI'].includes(r.status), 'Status proyek upah tidak valid');
  for (const r of data.kasbon) check(['KASBON', 'PELUNASAN'].includes(r.jenis) && units(r.nominal) > 0n, 'Jenis atau nominal kasbon tidak valid');
  const metrics = { overrides: 0, nol: 0, negatif: 0 };
  for (const r of data.items) {
    ref('projects', r.project_id);
    const nominal = units(r.upah_rincian), qty = units(r.ukuran), price = units(r.harga_satuan);
    check(qty >= 0n && price >= 0n, 'Ukuran atau tarif item negatif');
    if (nominal * scale !== qty * price) metrics.overrides++;
    if (nominal === 0n) metrics.nol++;
    if (nominal < 0n) metrics.negatif++;
  }
  check(metrics.overrides === 56 && metrics.nol === 52 && metrics.negatif === 1, 'Jumlah override/nol/negatif tidak cocok');
  for (const [key, field, source] of [['totalan_projects', 'project_id', 'projects'], ['totalan_kasbon', 'kasbon_id', 'kasbon']]) {
    const used = new Set();
    for (const r of data[key]) {
      const related = ref(source, r[field]);
      check(ref('totalan', r.totalan_id).tukang_id === related.tukang_id && !used.has(r[field]), `${key}: tukang berbeda atau alokasi ganda`);
      if (source === 'kasbon') check(related.jenis === 'KASBON' && units(r.nominal) === units(related.nominal), 'Snapshot kasbon tidak cocok');
      used.add(r[field]);
    }
  }
  for (const r of data.penyesuaian) {
    check(ref('totalan', r.source_totalan_id).tukang_id === r.tukang_id
      && (!r.destination_totalan_id || ref('totalan', r.destination_totalan_id).tukang_id === r.tukang_id)
      && r.source_totalan_id !== r.destination_totalan_id && units(r.nominal) !== 0n
      && ['ACTIVE', 'CONSUMED', 'REVERSED'].includes(r.status), 'Penyesuaian tidak valid');
  }
  const open = balances(data);
  for (const [code, amount] of Object.entries(expected)) check(open[code] === amount * scale, `Saldo kasbon ${code} tidak cocok`);
  return { data, metrics };
}

async function target(localUrl) {
  if (localUrl) {
    const url = new URL(localUrl);
    check(['127.0.0.1', '[::1]'].includes(url.hostname) && url.username && url.port && /^\/[a-zA-Z0-9_]+$/.test(url.pathname)
      && !url.search && !url.hash && ['postgres:', 'postgresql:'].includes(url.protocol),
    '--local-url memerlukan URL PostgreSQL loopback eksplisit (user, port dan database) tanpa opsi');
    return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port), database: url.pathname.slice(1),
      user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), ssl: false };
  }
  let url;
  try {
    const env = await readFile(new URL('../../.env.local', import.meta.url), 'utf8');
    url = new URL(parseEnv(env).DATABASE_URL);
  } catch { fail('DATABASE_URL tidak valid di konfigurasi V2'); }
  const user = decodeURIComponent(url.username), password = decodeURIComponent(url.password);
  const direct = url.hostname === `db.${projectRef}.supabase.co` && user === 'postgres';
  const pooler = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && user === `postgres.${projectRef}`;
  check((direct || pooler) && ['postgres:', 'postgresql:'].includes(url.protocol) && (
    !url.port || url.port === '5432') && url.pathname === '/postgres' && password,
  `Target bukan koneksi sesi Purchasing V2 (${projectRef})`);
  const connectionString = new URL(`postgresql://${url.hostname}:5432/postgres`);
  connectionString.username = url.username;
  connectionString.password = url.password;
  return { connectionString: connectionString.href };
}

// Only static column lists and table identifiers from the mappings below reach SQL.
// Existing history is accepted only if all source columns match; never overwrite it.
async function put(db, table, row) {
  const cols = Object.keys(row);
  const vals = Object.values(row);
  // The import holds table locks, so this existence check can precede INSERT.
  // BEFORE INSERT guards run even when ON CONFLICT would skip the row.
  const { rows: [existing] } = await db.query(`SELECT
    ${cols.slice(1).map((col, i) => `${col} IS NOT DISTINCT FROM $${i + 2}`).join(' AND ')} AS matches
    FROM public.${table} WHERE id = $1`, vals);
  if (existing) {
    check(existing.matches, `${table}: data historis berbeda untuk ID ${row.id}`);
    return 0;
  }
  await db.query(`INSERT INTO public.${table} (${cols.join(', ')})
    VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
  return 1;
}

async function resolveWorkers(db, rows) {
  const ids = new Map();
  for (const r of rows) {
    // The initial V2 freeze importer generated worker UUIDs and did not copy codes.
    const { rows: matches } = await db.query(`SELECT id, code, legacy_v1_id FROM public.workers
      WHERE id = $1 OR legacy_v1_id = $1 OR lower(code) = lower($2)
        OR (code IS NULL AND legacy_v1_id IS NULL AND full_name = $3) FOR UPDATE`, [r.id, r.kode, r.nama]);
    check(matches.length <= 1, `Worker V2 ambigu: ${r.kode}`);
    const m = matches[0];
    if (m) {
      check((!m.legacy_v1_id || m.legacy_v1_id === r.id) && (!m.code || m.code.toLowerCase() === r.kode), `Identitas worker V2 bertabrakan: ${r.kode}`);
      check(![...ids.values()].includes(m.id), `Worker V2 dipetakan ganda: ${r.kode}`);
      await db.query('UPDATE public.workers SET code = $2, unit = $3, legacy_v1_id = $4 WHERE id = $1 AND (code, unit, legacy_v1_id) IS DISTINCT FROM ($2, $3, $4)',
        [m.id, r.kode, r.unit_bisnis, r.id]);
    } else await db.query(`INSERT INTO public.workers (id, full_name, code, unit, is_active, legacy_v1_id)
      VALUES ($1, $2, $3, $4, $5, $1)`, [r.id, r.nama, r.kode, r.unit_bisnis, r.aktif]);
    ids.set(r.id, m?.id ?? r.id);
  }
  return ids;
}

async function resolveProjects(db, folder, projects) {
  const legacyIds = [...new Set(projects.map((r) => r.project_id).filter(Boolean))];
  const { rows: exact } = await db.query('SELECT id FROM public.projects WHERE id = ANY($1::uuid[]) FOR SHARE', [legacyIds]);
  const ids = new Map(exact.map(({ id }) => [id, id]));
  if (ids.size === legacyIds.length) return ids;
  // Use the V1 master export to recover immutable project codes, never names.
  const master = await csvRows(folder, 'projects.csv');
  const legacy = new Map(master.map((r) => [r.id, r]));
  check(legacy.size === master.length, 'projects.csv: ID master duplikat');
  const missing = legacyIds.filter((id) => !ids.has(id));
  const codes = missing.map((id) => {
    const r = legacy.get(id);
    check((r?.code || r?.kode) && (!r.code || !r.kode || r.code === r.kode), `Master proyek V1 ${id} tidak punya kode yang pasti`);
    return r.code || r.kode;
  });
  const { rows: matches } = await db.query('SELECT id, code FROM public.projects WHERE code = ANY($1::text[]) FOR SHARE', [codes]);
  const byCode = new Map(matches.map((r) => [r.code, r.id]));
  const used = new Set(ids.values());
  missing.forEach((id, i) => {
    const mapped = byCode.get(codes[i]);
    check(mapped && !used.has(mapped), `Master proyek V2 untuk kode ${codes[i]} hilang atau ambigu`);
    used.add(mapped); ids.set(id, mapped);
  });
  return ids;
}

async function apply(data, folder, config) {
  let pool, db;
  let step = 'koneksi';
  const inserted = {};
  try {
    if (config.connectionString) {
      const { createDatabasePool } = await import('../../lib/v2/postgres.js');
      pool = createDatabasePool(config.connectionString);
      db = await pool.connect();
    } else {
      const { Client } = (await import('pg')).default;
      db = new Client({ ...config, connectionTimeoutMillis: 10000 });
      await db.connect();
    }
    await db.query('BEGIN');
    await db.query('SET LOCAL search_path = pg_catalog, public');
    step = 'lock dan master';
    await db.query("SET LOCAL lock_timeout = '10s'");
    await db.query(`LOCK TABLE public.workers, public.kasbon_entries, public.upah_projects, public.upah_items, public.upah_kasbon_records,
      public.upah_totalan, public.upah_totalan_projects, public.upah_totalan_kasbon, public.upah_penyesuaian IN SHARE ROW EXCLUSIVE MODE`);
    const projects = await resolveProjects(db, folder, data.projects);
    const workers = await resolveWorkers(db, data.tukang);
    step = 'tautkan saldo freeze';
    const allocated = new Set(data.totalan_kasbon.map((r) => r.kasbon_id));
    const ledger = new Map();
    for (const r of data.kasbon) {
      if (r.jenis !== 'KASBON' || allocated.has(r.id)) continue;
      // The initial freeze generates ledger IDs and stores the source UUID in notes.
      const { rows } = await db.query(`SELECT id FROM public.kasbon_entries
        WHERE worker_id = $1 AND entry_type = 'KASBON' AND amount = $2 AND starts_with(notes, $3)`,
      [workers.get(r.tukang_id), r.nominal, `Freeze V1 ${r.id} (`]);
      check(rows.length === 1, `Entri saldo freeze hilang atau ambigu untuk kasbon ${r.id}`);
      ledger.set(r.id, rows[0].id);
    }
    async function copy(table, rows, map, legacy = true) {
      step = table;
      inserted[table] = 0;
      for (const r of rows) {
        const dates = r.created_at === undefined ? {} : { created_at: r.created_at, updated_at: r.updated_at };
        inserted[table] += await put(db, table, { id: r.id, ...(legacy ? { legacy_v1_id: r.id } : {}), ...map(r), ...dates });
      }
    }
    await copy('upah_projects', data.projects, (r) => ({ worker_id: workers.get(r.tukang_id), project_name: r.project_name,
      project_id: r.project_id ? projects.get(r.project_id) : null, legacy_project_id: r.project_id, status: r.status,
      arsip_manual: r.arsip_manual, total_manual: r.total_manual, sort_order: r.sort_order }));
    await copy('upah_items', data.items, (r) => ({ upah_project_id: r.project_id, pekerjaan: r.pekerjaan, ukuran: r.ukuran,
      satuan: r.satuan_ukuran, harga_satuan: r.harga_satuan, nominal: r.upah_rincian, catatan: r.catatan, sort_order: r.sort_order }));
    await copy('upah_kasbon_records', data.kasbon, (r) => ({ worker_id: workers.get(r.tukang_id), tanggal: r.tanggal,
      jenis: r.jenis, uraian: r.deskripsi, metode: r.metode, nominal: r.nominal, bukti: r.bukti, sort_order: r.sort_order,
      kasbon_entry_id: ledger.get(r.id) ?? null,
      is_legacy_pelunasan: r.jenis === 'PELUNASAN' }));
    await copy('upah_totalan', data.totalan, (r) => ({ worker_id: workers.get(r.tukang_id), nomor: r.no_totalan, seq: r.seq,
      tanggal: r.tanggal, status: r.status, is_final: r.final, bruto: r.total_upah, potongan: r.kasbon_dipotong, bersih: r.hak_bersih,
      bayar_aktual: r.pembayaran_aktual, saldo: r.saldo_akhir, opening_adjustment: r.opening_adjustment,
      carried_residual: r.carried_residual, residual_before_carry: r.residual_before_carry, is_legacy_history: true }));
    await copy('upah_totalan_projects', data.totalan_projects, (r) => ({ totalan_id: r.totalan_id,
      upah_project_id: r.project_id, nama_snapshot: r.nama_snapshot, nominal_snapshot: r.total_upah, sort_order: r.sort_order }), false);
    await copy('upah_totalan_kasbon', data.totalan_kasbon, (r) => ({ totalan_id: r.totalan_id,
      kasbon_record_id: r.kasbon_id, nominal_snapshot: r.nominal }), false);
    await copy('upah_penyesuaian', data.penyesuaian, (r) => ({ worker_id: workers.get(r.tukang_id),
      source_totalan_id: r.source_totalan_id, destination_totalan_id: r.destination_totalan_id, tipe: r.tipe,
      nominal: r.nominal, alasan: r.alasan, actor: r.actor, tanggal: r.tanggal, idempotency_key: r.idempotency_key,
      status: r.status, consumed_at: r.consumed_at, reversed_at: r.reversed_at, reversed_by: r.reversed_by }));
    step = 'verifikasi saldo historis';
    const { rows } = await db.query(`SELECT w.code, coalesce(sum(k.nominal), 0) AS balance FROM public.workers w
      LEFT JOIN public.upah_kasbon_records k ON k.worker_id = w.id AND k.jenis = 'KASBON' AND k.legacy_v1_id = ANY($2::uuid[])
        AND NOT EXISTS (SELECT 1 FROM public.upah_totalan_kasbon s JOIN public.upah_totalan h ON h.id = s.totalan_id
          WHERE h.is_legacy_history AND s.kasbon_record_id = k.id)
      WHERE w.legacy_v1_id = ANY($1::uuid[]) GROUP BY w.code`, [data.tukang.map((r) => r.id), data.kasbon.map((r) => r.id)]);
    check(rows.length === 2 && rows.every((r) => expected[r.code] !== undefined && units(r.balance) === expected[r.code] * scale),
      'Saldo kasbon historis V2 tidak cocok; transaksi dibatalkan');
    step = 'commit';
    await db.query('COMMIT');
    return { inserted, balances: rows };
  } catch (error) {
    await db?.query('ROLLBACK').catch(() => {});
    const code = /^[A-Z0-9_]+$/.test(error.code ?? '') ? ` (${error.code})` : '';
    throw new Error(`Impor gagal pada tahap ${step}${code}${code || step === 'koneksi' ? '' : `: ${error.message}`}`);
  } finally {
    if (pool) { db?.release(); await pool.end(); }
    else await db?.end();
  }
}

try {
  const [mode = '--dry-run', ...args] = process.argv.slice(2);
  let folder = defaultArchive, localUrl;
  if (args[0] && !args[0].startsWith('--')) folder = resolve(args.shift());
  if (mode === '--apply' && args[0] === '--local-url' && args[1]) { args.shift(); localUrl = args.shift(); }
  check(['--dry-run', '--apply'].includes(mode) && args.length === 0,
    'Pemakaian: node import-upah-v1-to-v2.mjs [--dry-run | --apply] [direktori arsip] [--local-url URL (hanya apply)]');
  const { data, metrics } = await load(folder);
  if (mode === '--apply') {
    const result = await apply(data, folder, await target(localUrl));
    console.log(`APPLY: COMMIT ${localUrl ? 'PostgreSQL lokal' : 'Purchasing V2'}; baris histori baru per tabel: ${JSON.stringify(result.inserted)}`);
  } else console.log('DRY-RUN: tanpa koneksi DB');
  console.log(`Arsip: ${Object.values(data).reduce((sum, rows) => sum + rows.length, 0)} baris; ${Object.entries(data).map(([k, v]) => `${k}=${v.length}`).join(', ')}`);
  console.log(`Item: ${metrics.overrides} override, ${metrics.nol} nol, ${metrics.negatif} negatif`);
  console.log('Saldo kasbon belum dialokasikan: Asep Rp 500.000; Pujon Rp 20.000.000');
} catch (error) { console.error(error.message); process.exitCode = 1; }
