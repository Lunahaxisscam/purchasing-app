const checks = {
  material_stock_consistency: `
    SELECT m.id AS material_id, m.sku, m.current_stock::text AS current_stock,
      coalesce(s.ledger_stock, 0)::text AS ledger_stock
    FROM public.materials m
    LEFT JOIN (
      SELECT material_id, sum(qty_delta) AS ledger_stock
      FROM public.stock_movements GROUP BY material_id
    ) s ON s.material_id = m.id
    WHERE m.current_stock IS DISTINCT FROM coalesce(s.ledger_stock, 0)
  `,
  upah_final_link_integrity: `
    WITH final_links AS (
      SELECT s.upah_project_id, h.id AS totalan_id, h.worker_id, h.tanggal,
        h.is_legacy_history, p.project_id, s.nominal_snapshot,
        'Link proyek final: Totalan ' || h.nomor || ' (' || p.id || ')' AS link_notes
      FROM public.upah_totalan_projects s
      JOIN public.upah_totalan h ON h.id = s.totalan_id AND h.is_final
      JOIN public.upah_projects p ON p.id = s.upah_project_id
    ), late_posts AS (
      SELECT f.totalan_id, f.upah_project_id, count(*) AS posted
      FROM final_links f JOIN public.upah_entries e ON e.notes = f.link_notes
      GROUP BY f.totalan_id, f.upah_project_id
    ), late_links AS (
      SELECT DISTINCT record_id FROM public.audit_logs
      WHERE table_name = 'upah_projects' AND action = 'link_project'
      UNION
      SELECT upah_project_id::text FROM late_posts
    ), native_capacity AS (
      -- Each finalization writes one row per eligible source. Several sources in
      -- one totalan can legitimately produce identical Finance rows.
      SELECT f.totalan_id, f.project_id, f.worker_id, f.tanggal, f.nominal_snapshot, count(*) AS allowed
      FROM final_links f
      LEFT JOIN late_links l ON l.record_id = f.upah_project_id::text
      WHERE NOT f.is_legacy_history AND f.project_id IS NOT NULL
        AND f.nominal_snapshot > 0 AND l.record_id IS NULL
      GROUP BY f.totalan_id, f.project_id, f.worker_id, f.tanggal, f.nominal_snapshot
    ), native_posts AS (
      SELECT h.id AS totalan_id, e.project_id, e.worker_id, e.work_date, e.wage_type,
        e.amount, count(*) AS posted
      FROM public.upah_totalan h
      JOIN public.upah_entries e ON e.notes = 'Totalan ' || h.nomor || ' (' || h.id || ')'
      WHERE h.is_final
      GROUP BY h.id, e.project_id, e.worker_id, e.work_date, e.wage_type, e.amount
    ), labor AS (
      SELECT p.id AS project_id, b.cutoff_date,
        coalesce(b.amount, 0) + coalesce(sum(e.amount), 0) AS expected
      FROM public.projects p
      LEFT JOIN public.finance_opening_balances b ON b.project_id = p.id AND b.category = 'UPAH'
      LEFT JOIN public.upah_entries e ON e.project_id = p.id
        AND (b.cutoff_date IS NULL OR e.work_date > b.cutoff_date)
      GROUP BY p.id, b.cutoff_date, b.amount
    )
    SELECT 'multiple_final_totalan' AS reason, jsonb_build_object(
      'upah_project_id', upah_project_id, 'totalan_count', count(DISTINCT totalan_id)) AS detail
    FROM final_links GROUP BY upah_project_id HAVING count(DISTINCT totalan_id) > 1
    UNION ALL
    SELECT 'duplicate_late_link_post', jsonb_build_object(
      'totalan_id', totalan_id, 'upah_project_id', upah_project_id, 'posted', posted)
    FROM late_posts WHERE posted > 1
    UNION ALL
    SELECT 'excess_finalization_posts', jsonb_build_object(
      'totalan_id', n.totalan_id, 'project_id', n.project_id, 'worker_id', n.worker_id,
      'work_date', n.work_date, 'wage_type', n.wage_type, 'amount', n.amount::text,
      'posted', n.posted, 'allowed', coalesce(c.allowed, 0))
    FROM native_posts n LEFT JOIN native_capacity c ON c.totalan_id = n.totalan_id
      AND c.project_id = n.project_id AND c.worker_id = n.worker_id AND c.tanggal = n.work_date
      AND c.nominal_snapshot = n.amount AND n.wage_type = 'BORONGAN'
    WHERE n.posted > coalesce(c.allowed, 0)
    UNION ALL
    SELECT 'labor_cost_mismatch', jsonb_build_object(
      'project_id', l.project_id, 'cutoff_date', l.cutoff_date,
      'expected', l.expected::text, 'actual', s.labor_cost::text)
    FROM labor l LEFT JOIN public.v_project_finance_summary s USING (project_id)
    WHERE l.expected IS DISTINCT FROM s.labor_cost
  `,
  finance_summary_reconciliation: `
    WITH expected AS (
      SELECT count(*) AS project_count, coalesce(sum(contract_value), 0) AS contract_value,
        coalesce(sum(opening_balance), 0) AS opening_balance,
        coalesce(sum(transaction_cost), 0) AS transaction_cost,
        coalesce(sum(total_cost), 0) AS total_cost, coalesce(sum(material_cost), 0) AS material_cost,
        coalesce(sum(labor_cost), 0) AS labor_cost, coalesce(sum(other_cost), 0) AS other_cost,
        coalesce(sum(gross_profit), 0) AS gross_profit
      FROM public.v_project_finance_summary
    ), api_summary AS (
      -- The same unfiltered company object served by GET /finance/summary, without fetching a project page.
      SELECT public.rpc_project_finance_summary(NULL, NULL, 0, 0)->'company' AS company
    )
    SELECT 'finance/summary' AS source, e.key AS component, e.value AS expected,
      a.company->>e.key AS actual
    FROM expected CROSS JOIN api_summary a CROSS JOIN LATERAL jsonb_each_text(to_jsonb(expected)) e
    WHERE e.value::numeric IS DISTINCT FROM (a.company->>e.key)::numeric
    UNION ALL
    SELECT 'finance/company', c.component, c.expected::text, c.actual::text
    FROM expected e LEFT JOIN public.v_company_finance_summary a ON true
    CROSS JOIN LATERAL (VALUES
      ('project_count', e.project_count, a.project_count),
      ('contract_value', e.contract_value, a.total_sales),
      ('material_cost', e.material_cost, a.total_material_cost),
      ('labor_cost', e.labor_cost, a.total_labor_cost),
      ('other_cost', e.other_cost, a.total_other_cost),
      ('total_cost', e.total_cost, a.total_project_cost),
      ('gross_profit', e.gross_profit, a.total_gross_margin)
    ) c(component, expected, actual)
    WHERE c.expected IS DISTINCT FROM c.actual
  `,
  invoice_number_uniqueness: `
    SELECT brand, invoice_number, count(*) AS invoice_count
    FROM public.sales_invoices WHERE issued_at IS NOT NULL
    GROUP BY brand, invoice_number HAVING count(*) > 1
  `,
  worker_kasbon_sanity: `
    -- Use the unclamped signed ledger (the remaining-per-advance function floors at zero).
    SELECT w.id AS worker_id, w.full_name AS worker_name, b.balance::text AS balance
    FROM public.workers w JOIN (
      SELECT worker_id, sum(CASE WHEN entry_type = 'KASBON' THEN amount ELSE -amount END) AS balance
      FROM public.kasbon_entries GROUP BY worker_id
    ) b ON b.worker_id = w.id WHERE b.balance < 0
  `,
  voided_purchase_stock_clean: `
    -- Balance each stock-bearing line and material separately, never net different units.
    SELECT p.id AS purchase_id, p.purchase_ref, count(*) AS unbalanced_stock_groups
    FROM public.purchases p JOIN (
      SELECT i.purchase_id, i.id, s.material_id
      FROM public.purchase_items i JOIN public.stock_movements s ON s.purchase_item_id = i.id
      GROUP BY i.purchase_id, i.id, s.material_id HAVING sum(s.qty_delta) <> 0
    ) b ON b.purchase_id = p.id
    WHERE p.voided_at IS NOT NULL GROUP BY p.id, p.purchase_ref
  `,
}

// Call at the start of a transaction, before any data queries. All checks share one snapshot.
export async function checkInvariants(client) {
  await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
  const checked_at = new Date().toISOString()
  const results = []
  for (const [name, sql] of Object.entries(checks)) {
    const { rows } = await client.query(`
      SELECT count(*) OVER () AS violation_count, to_jsonb(v) AS sample
      FROM (${sql}) v ORDER BY to_jsonb(v) LIMIT 10
    `)
    const violation_count = Number(rows[0]?.violation_count ?? 0)
    results.push({ name, ok: violation_count === 0, violation_count, sample: rows.map(row => row.sample) })
  }
  return { ok: results.every(check => check.ok), checked_at, checks: results }
}
