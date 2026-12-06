CREATE INDEX IF NOT EXISTS idx_upah_penyesuaian_dest_tanggal
  ON public.upah_penyesuaian (destination_totalan_id, tanggal, id);
CREATE INDEX IF NOT EXISTS idx_upah_totalan_worker_final_date
  ON public.upah_totalan (worker_id, is_final, tanggal DESC, seq DESC, id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_material_created
  ON public.stock_movements (material_id, created_at DESC, id DESC);

-- Finalize an existing native draft using explicit selections. All amounts except the
-- recorded draft payment are computed from locked source rows, not from the caller.
CREATE OR REPLACE FUNCTION public.rpc_finalize_upah_totalan(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  header public.upah_totalan%ROWTYPE;
  before_header jsonb;
  draft_id uuid := (p_payload->>'totalan_id')::uuid;
  worker uuid;
  project_ids uuid[];
  kasbon_ids uuid[];
  carry_reason text := nullif(btrim(p_payload->>'carry_reason'), '');
  gross numeric;
  deductions numeric;
  snapshot_count integer;
  opening numeric;
  net numeric;
  residual numeric;
  payroll_ids uuid[];
  deduction_ids uuid[];
  adjustment_ids uuid[];
  carry_id uuid;
  now_at timestamptz := transaction_timestamp();
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'finalize_upah_totalan', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  SELECT coalesce(array_agg(value::uuid), ARRAY[]::uuid[]) INTO project_ids
    FROM jsonb_array_elements_text(p_payload->'project_ids');
  SELECT coalesce(array_agg(value::uuid), ARRAY[]::uuid[]) INTO kasbon_ids
    FROM jsonb_array_elements_text(p_payload->'kasbon_ids');
  IF cardinality(project_ids) = 0
    OR cardinality(project_ids) <> (SELECT count(DISTINCT id) FROM unnest(project_ids) AS q(id))
    OR cardinality(kasbon_ids) <> (SELECT count(DISTINCT id) FROM unnest(kasbon_ids) AS q(id)) THEN
    RAISE EXCEPTION 'Select at least one project; project and kasbon IDs must be unique and non-null' USING ERRCODE = '22023';
  END IF;

  SELECT worker_id INTO worker FROM public.upah_totalan WHERE id = draft_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Totalan draft not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public.workers WHERE id = worker FOR NO KEY UPDATE;
  SELECT * INTO header FROM public.upah_totalan WHERE id = draft_id FOR UPDATE;
  IF NOT FOUND OR header.worker_id <> worker OR header.is_final OR header.is_legacy_history THEN
    RAISE EXCEPTION 'Only a native, unfinalized draft may be finalized' USING ERRCODE = '23514';
  END IF;
  before_header := to_jsonb(header);

  PERFORM 1 FROM public.upah_projects p WHERE p.id = ANY(project_ids) AND p.worker_id = worker
    AND (p.status = 'SELESAI' OR p.legacy_v1_id IS NOT NULL) AND p.arsip_manual IS DISTINCT FROM true
    ORDER BY p.id FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM public.upah_projects p WHERE p.id = ANY(project_ids) AND p.worker_id = worker
    AND (p.status = 'SELESAI' OR p.legacy_v1_id IS NOT NULL) AND p.arsip_manual IS DISTINCT FROM true) <> cardinality(project_ids)
    OR EXISTS (SELECT 1 FROM public.upah_totalan_projects WHERE upah_project_id = ANY(project_ids) AND totalan_id <> draft_id) THEN
    RAISE EXCEPTION 'Project is unavailable: wrong worker, incomplete, archived, or already selected' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.upah_kasbon_records k WHERE k.id = ANY(kasbon_ids) AND k.worker_id = worker
    AND k.jenis = 'KASBON' AND k.tanggal <= header.tanggal ORDER BY k.id FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM public.upah_kasbon_records k WHERE k.id = ANY(kasbon_ids) AND k.worker_id = worker
    AND k.jenis = 'KASBON' AND k.tanggal <= header.tanggal) <> cardinality(kasbon_ids)
    OR EXISTS (SELECT 1 FROM public.upah_totalan_kasbon WHERE kasbon_record_id = ANY(kasbon_ids) AND totalan_id <> draft_id) THEN
    RAISE EXCEPTION 'Kasbon is unavailable: wrong worker, wrong type, future date, or already selected' USING ERRCODE = '23514';
  END IF;

  -- Lock every linked master (including imported projects) before testing status.
  PERFORM 1 FROM public.projects m WHERE m.id IN (SELECT p.project_id FROM public.upah_projects p
    WHERE p.id = ANY(project_ids)) ORDER BY m.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.upah_projects p JOIN public.projects m ON m.id = p.project_id
    WHERE p.id = ANY(project_ids) AND m.status = 'DONE') THEN
    RAISE EXCEPTION 'Project is DONE' USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.upah_totalan_projects WHERE totalan_id = draft_id;
  DELETE FROM public.upah_totalan_kasbon WHERE totalan_id = draft_id;
  WITH snapshots AS (
    INSERT INTO public.upah_totalan_projects (totalan_id, upah_project_id, nama_snapshot, nominal_snapshot, sort_order)
    SELECT draft_id, p.id, p.project_name,
      coalesce(p.total_manual, (SELECT sum(i.nominal) FROM public.upah_items i WHERE i.upah_project_id = p.id), 0),
      (q.position - 1)::integer
    FROM unnest(project_ids) WITH ORDINALITY AS q(id, position) JOIN public.upah_projects p USING (id)
    RETURNING nominal_snapshot
  ) SELECT sum(nominal_snapshot) INTO gross FROM snapshots;
  -- Recompute after locking the worker: another settlement may have reduced the draft amount.
  WITH snapshots AS (
    INSERT INTO public.upah_totalan_kasbon (totalan_id, kasbon_record_id, nominal_snapshot)
    SELECT draft_id, k.id, r.remaining
    FROM public.upah_kasbon_records k
    JOIN purchasing_private.kasbon_remaining(worker) r ON r.advance_id = k.kasbon_entry_id
    WHERE k.id = ANY(kasbon_ids) AND r.remaining > 0
    RETURNING nominal_snapshot
  ) SELECT count(*), coalesce(sum(nominal_snapshot), 0) INTO snapshot_count, deductions FROM snapshots;

  IF snapshot_count <> cardinality(kasbon_ids) THEN
    RAISE EXCEPTION 'Deduction or repayment exceeds outstanding worker advance' USING ERRCODE = '23514';
  END IF;
  WITH posted AS (
    INSERT INTO public.kasbon_entries (worker_id, entry_date, entry_type, amount, notes, advance_id)
    SELECT worker, header.tanggal, 'POTONGAN', s.nominal_snapshot, 'Totalan ' || header.nomor || ' (' || draft_id || ')', k.kasbon_entry_id
    FROM public.upah_totalan_kasbon s JOIN public.upah_kasbon_records k ON k.id = s.kasbon_record_id
    WHERE s.totalan_id = draft_id RETURNING id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO deduction_ids FROM posted;

  WITH consumed AS (
    UPDATE public.upah_penyesuaian a SET status = 'CONSUMED', destination_totalan_id = draft_id,
      consumed_at = now_at, updated_at = now_at
    FROM public.upah_totalan source WHERE source.id = a.source_totalan_id AND source.worker_id = worker
      AND source.seq < header.seq AND source.is_final AND a.worker_id = worker AND a.status = 'ACTIVE'
    RETURNING a.id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO adjustment_ids FROM consumed;
  -- A draft may already hold an explicitly consumed adjustment; count it only once.
  SELECT coalesce(sum(nominal), 0) INTO opening FROM public.upah_penyesuaian
    WHERE worker_id = worker AND destination_totalan_id = draft_id AND status = 'CONSUMED';
  net := gross - deductions + opening;
  residual := net - header.bayar_aktual;
  IF residual <> 0 AND carry_reason IS NULL THEN
    RAISE EXCEPTION 'Outstanding totalan residual requires a carry reason' USING ERRCODE = '23514';
  END IF;
  IF residual <> 0 THEN
    INSERT INTO public.upah_penyesuaian (worker_id, source_totalan_id, tipe, nominal, alasan, actor, tanggal, idempotency_key)
    VALUES (worker, draft_id, 'CARRY_TOTALAN', residual, carry_reason, p_actor_label, header.tanggal, 'finalize:' || draft_id)
    RETURNING id INTO carry_id;
  END IF;

  -- Historical totalans cannot reach this write; every native finalization posts gross wages.
  IF EXISTS (SELECT 1 FROM public.upah_totalan_projects s JOIN public.upah_projects p ON p.id = s.upah_project_id
    WHERE s.totalan_id = draft_id AND p.project_id IS NOT NULL AND s.nominal_snapshot < 0) THEN
    RAISE EXCEPTION 'Negative gross wages cannot be posted to Finance' USING ERRCODE = '23514';
  END IF;
  WITH posted AS (
    INSERT INTO public.upah_entries (project_id, worker_id, work_date, wage_type, amount, notes)
    SELECT p.project_id, worker, header.tanggal, 'BORONGAN', s.nominal_snapshot,
      'Totalan ' || header.nomor || ' (' || draft_id || ')'
    FROM public.upah_totalan_projects s JOIN public.upah_projects p ON p.id = s.upah_project_id
    WHERE s.totalan_id = draft_id AND p.project_id IS NOT NULL AND s.nominal_snapshot > 0
    RETURNING id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO payroll_ids FROM posted;

  UPDATE public.upah_totalan SET is_final = true, status = 'Lunas', bruto = gross, potongan = deductions,
    bersih = net, saldo = 0, opening_adjustment = opening, carried_residual = residual,
    residual_before_carry = residual, updated_at = now_at WHERE id = draft_id RETURNING * INTO header;
  result := to_jsonb(header) || jsonb_build_object('upah_entry_ids', payroll_ids, 'carry_id', carry_id,
    'project_ids', project_ids, 'kasbon_ids', kasbon_ids, 'kasbon_entry_ids', deduction_ids,
    'consumed_adjustment_ids', adjustment_ids);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'finalize', 'upah_totalan', draft_id, before_header, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_finalize_upah_totalan(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_finalize_upah_totalan(text, uuid, text, text, jsonb) TO service_role;

-- Keep the project page and the unfiltered company totals on the same snapshot.
CREATE OR REPLACE FUNCTION public.rpc_project_finance_summary(
  p_project_id uuid, p_status text, p_limit integer, p_offset bigint
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH projects AS MATERIALIZED (
    SELECT * FROM public.v_project_finance_summary
  ), page AS (
    SELECT project_id, code, name, status,
      contract_value::text, opening_balance::text, transaction_cost::text, total_cost::text,
      material_cost::text, labor_cost::text, other_cost::text, gross_profit::text
    FROM projects
    WHERE (p_project_id IS NULL OR project_id = p_project_id) AND (p_status IS NULL OR status = p_status)
    ORDER BY project_id LIMIT (p_limit + 1) OFFSET p_offset
  ), company AS (
    SELECT count(*) AS project_count,
      trim_scale(coalesce(sum(contract_value), 0))::text AS contract_value,
      trim_scale(coalesce(sum(opening_balance), 0))::text AS opening_balance,
      trim_scale(coalesce(sum(transaction_cost), 0))::text AS transaction_cost,
      trim_scale(coalesce(sum(total_cost), 0))::text AS total_cost,
      trim_scale(coalesce(sum(material_cost), 0))::text AS material_cost,
      trim_scale(coalesce(sum(labor_cost), 0))::text AS labor_cost,
      trim_scale(coalesce(sum(other_cost), 0))::text AS other_cost,
      trim_scale(coalesce(sum(gross_profit), 0))::text AS gross_profit
    FROM projects
  )
  SELECT jsonb_build_object('company', to_jsonb(company),
    'items', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.project_id)
      FROM (SELECT * FROM page ORDER BY project_id LIMIT p_limit) p), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT count(*) FROM page) > p_limit THEN (p_offset + p_limit)::text END)
  FROM company;
$$;

REVOKE ALL ON FUNCTION public.rpc_project_finance_summary(uuid, text, integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_project_finance_summary(uuid, text, integer, bigint) TO service_role;
