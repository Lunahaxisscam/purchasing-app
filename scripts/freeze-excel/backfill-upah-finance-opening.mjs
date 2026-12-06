import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { createDatabasePool } from '../../lib/v2/postgres.js';

const projectRef = 'dcmmuxhseprwbslnqkzq';
const cutoff = '2026-12-06';
const actorId = 'd939e49e-220d-4e0e-a1f7-c0d5dd8c26d2'; // Stable identity of the human-operated backfill.
const auditAction = 'backfill_upah_v1_opening';
const note = `Saldo awal upah historis V1; cut-off ${cutoff}`;

function parseArgs([mode = '--dry-run', option, localUrl, ...rest]) {
  if (!['--dry-run', '--apply'].includes(mode) || rest.length ||
      (option !== undefined && (option !== '--local-url' || !localUrl))) {
    throw new Error('Pemakaian: node scripts/freeze-excel/backfill-upah-finance-opening.mjs [--dry-run | --apply] [--local-url URL]');
  }
  return { apply: mode === '--apply', localUrl };
}

async function openPool(localUrl) {
  if (localUrl) {
    let url;
    try { url = new URL(localUrl); } catch { /* handled by validation below */ }
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) ||
        !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port || !url.username ||
        !/^\/[a-zA-Z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
      throw new Error('--local-url wajib PostgreSQL loopback dengan port, user, database eksplisit, tanpa opsi');
    }
    return new pg.Pool({ connectionString: url.href, ssl: false, connectionTimeoutMillis: 5000 });
  }

  let env, url;
  try {
    env = parseEnv(await readFile(new URL('../../.env.local', import.meta.url), 'utf8'));
    url = new URL(env.DATABASE_URL ?? process.env.DATABASE_URL);
  } catch { throw new Error('DATABASE_URL V2 tidak valid'); }
  const direct = url.hostname === `db.${projectRef}.supabase.co` && url.username === 'postgres';
  const pooler = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) && url.username === `postgres.${projectRef}`;
  if ((env.SUPABASE_PROJECT_REF ?? process.env.SUPABASE_PROJECT_REF) !== projectRef || !(direct || pooler) ||
      !['postgres:', 'postgresql:'].includes(url.protocol) || (url.port && url.port !== '5432') ||
      url.pathname !== '/postgres' || !url.password) {
    throw new Error(`SUPABASE_PROJECT_REF dan URL sesi harus menunjuk Purchasing V2 (${projectRef})`);
  }
  url.search = '';
  url.hash = '';
  return createDatabasePool(url.href);
}

async function buildPlan(db) {
  const { rows } = await db.query(`WITH linked AS (
    SELECT u.id, u.project_id, u.total_manual FROM public.upah_projects u
    WHERE u.project_id IS NOT NULL AND u.legacy_v1_id IS NOT NULL
  ), items AS (
    SELECT i.upah_project_id, sum(i.nominal) AS subtotal FROM public.upah_items i
    JOIN linked u ON u.id = i.upah_project_id WHERE u.total_manual IS NULL GROUP BY i.upah_project_id
  ), totals AS (
    SELECT u.project_id, count(*)::int AS legacy_projects, sum(coalesce(u.total_manual, i.subtotal, 0)) AS amount
    FROM linked u LEFT JOIN items i ON i.upah_project_id = u.id GROUP BY u.project_id
  )
  SELECT p.id AS project_id, p.code, t.legacy_projects, t.amount::text AS amount,
    b.amount::text AS existing_amount, b.cutoff_date::text AS existing_cutoff,
    (sum(t.amount) OVER ())::text AS total_upah,
    CASE WHEN t.amount < 0 OR t.amount >= 'Infinity'::numeric THEN 'invalid'
         WHEN b.project_id IS NULL THEN 'insert'
         WHEN b.amount = t.amount AND b.cutoff_date = $1::date THEN 'skip'
         WHEN b.amount = 0 THEN 'update'
         ELSE 'conflict' END AS action
  FROM totals t JOIN public.projects p ON p.id = t.project_id
  LEFT JOIN public.finance_opening_balances b ON b.project_id = p.id AND b.category = 'UPAH'
  ORDER BY p.code`, [cutoff]);
  if (!rows.length) throw new Error('Tidak ada proyek upah V1 terhubung; impor histori sebelum backfill');
  const conflicts = rows.filter(({ action }) => action === 'invalid' || action === 'conflict');
  if (conflicts.length) {
    throw new Error(`Saldo UPAH tidak dapat ditimpa: ${conflicts.map((r) =>
      `${r.code} (${r.existing_amount ?? 'kosong'} @ ${r.existing_cutoff ?? '—'} → ${r.amount})`).join(', ')}`);
  }
  return rows;
}

async function backfill(db, apply) {
  await db.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await db.query("SET LOCAL search_path = pg_catalog, public; SET LOCAL lock_timeout = '10s'");
    if (apply) {
      await db.query(`LOCK TABLE public.upah_items, public.upah_projects, public.projects,
        public.finance_opening_balances, public.project_extra_costs, public.upah_entries, public.project_closings
        IN SHARE ROW EXCLUSIVE MODE`);
    }
    const plan = await buildPlan(db);
    const changed = plan.filter(({ action }) => action !== 'skip');
    const ids = plan.map(({ project_id }) => project_id);
    const { rows: [closing] } = await db.query(`SELECT count(*)::int AS count,
      count(*) FILTER (WHERE c.contract_value <> s.contract_value)::int AS contract_mismatches
      FROM public.project_closings c JOIN public.v_project_finance_summary s USING (project_id)
      WHERE s.status = 'DONE' AND c.project_id = ANY($1::uuid[])`, [ids]);
    if (closing.contract_mismatches) {
      throw new Error('Nilai kontrak snapshot DONE berbeda dari Finance; backfill tidak mengubah kontrak historis');
    }
    const summary = {
      cutoff_date: cutoff,
      legacy_upah_projects: plan.reduce((sum, row) => sum + row.legacy_projects, 0),
      master_projects: plan.length,
      total_upah: plan[0].total_upah,
      opening_rows_to_insert: changed.filter(({ action }) => action === 'insert').length,
      opening_rows_to_update: changed.filter(({ action }) => action === 'update').length,
      opening_rows_identical: plan.length - changed.length,
      done_snapshots_checked: closing.count,
    };
    if (!apply) {
      await db.query('ROLLBACK');
      return summary;
    }

    const opening = await db.query(`INSERT INTO public.finance_opening_balances AS b
      (project_id, category, cutoff_date, amount, notes)
      SELECT v.project_id, 'UPAH', $2::date, v.amount, $3
      FROM jsonb_to_recordset($1::jsonb) AS v(project_id uuid, amount numeric)
      ON CONFLICT (project_id, category) DO UPDATE
      SET cutoff_date = EXCLUDED.cutoff_date, amount = EXCLUDED.amount,
          notes = concat_ws(' | ', nullif(b.notes, ''), EXCLUDED.notes)
      WHERE b.amount = 0`, [JSON.stringify(changed.map(({ project_id, amount }) => ({ project_id, amount }))), cutoff, note]);
    if (opening.rowCount !== changed.length) throw new Error('Saldo awal berubah; transaksi dibatalkan');

    // total_cost and gross_profit are generated from the snapshot's base fields.
    const snapshots = await db.query(`UPDATE public.project_closings c
      SET labor_cost = s.labor_cost, opening_balance = s.opening_balance, transaction_cost = s.transaction_cost
      FROM public.v_project_finance_summary s
      WHERE c.project_id = s.project_id AND s.status = 'DONE' AND c.project_id = ANY($1::uuid[])
      AND (c.labor_cost, c.opening_balance, c.transaction_cost)
        IS DISTINCT FROM (s.labor_cost, s.opening_balance, s.transaction_cost)
      RETURNING c.project_id`, [ids]);

    Object.assign(summary, { opening_rows_written: opening.rowCount, done_snapshots_updated: snapshots.rowCount });
    if (opening.rowCount || snapshots.rowCount) {
      await db.query(`INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action,
        table_name, record_id, before_data, after_data)
      VALUES ('human', $1, 'Operator cut-over Purchasing V2', $2, 'finance_opening_balances', $3, $4::jsonb, $5::jsonb)`, [
        actorId, auditAction, `UPAH:${cutoff}`,
        JSON.stringify(changed.map(({ project_id, existing_amount, existing_cutoff }) => ({ project_id, existing_amount, existing_cutoff }))),
        JSON.stringify({ ...summary, opening: changed.map(({ project_id, amount }) => ({ project_id, amount })),
          closing_project_ids: snapshots.rows.map(({ project_id }) => project_id) }),
      ]);
    }
    await db.query('COMMIT');
    return { ...summary, audit_rows_written: opening.rowCount || snapshots.rowCount ? 1 : 0 };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

let pool, db;
try {
  const { apply, localUrl } = parseArgs(process.argv.slice(2));
  pool = await openPool(localUrl);
  db = await pool.connect();
  const result = await backfill(db, apply);
  console.log(`${apply ? 'APPLY: COMMIT' : 'DRY-RUN: tanpa penulisan'} ${localUrl ? 'PostgreSQL lokal' : 'Purchasing V2'}`);
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.code ? `Backfill UPAH gagal (${error.code})` : error.message);
  process.exitCode = 1;
} finally {
  db?.release();
  await pool?.end();
}
