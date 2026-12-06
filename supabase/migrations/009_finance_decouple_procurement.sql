ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS is_legacy_history boolean NOT NULL DEFAULT false;

-- Keep the existing RPC signature and grants; only native receipts may be voided.
CREATE OR REPLACE FUNCTION public.rpc_void_purchase(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  previous jsonb;
  header public.purchases%ROWTYPE;
  reason text := nullif(btrim(p_payload->>'reason'), '');
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key, 'void_purchase', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF reason IS NULL THEN
    RAISE EXCEPTION 'Void reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO STRICT header FROM public.purchases WHERE id = (p_payload->>'purchase_id')::uuid;
  IF NOT header.is_legacy_history THEN
    -- Preserve project → request → purchase lock order and re-read the locked receipt.
    PERFORM purchasing_private.require_active_project(header.project_id);
    PERFORM 1 FROM public.purchase_requests WHERE id = header.purchase_request_id FOR UPDATE;
    SELECT * INTO STRICT header FROM public.purchases WHERE id = header.id FOR UPDATE;
  END IF;
  IF header.is_legacy_history THEN
    RAISE EXCEPTION 'Nota historis V1 tidak dapat di-void; gunakan penyesuaian stok teraudit.' USING ERRCODE = '23514';
  END IF;
  IF header.finalized_at IS NULL OR header.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Only a live finalized purchase can be voided' USING ERRCODE = '23514';
  END IF;
  previous := to_jsonb(header) || jsonb_build_object('purchase_request_status',
    (SELECT status FROM public.purchase_requests WHERE id = header.purchase_request_id));
  UPDATE public.purchases SET voided_at = clock_timestamp(), void_reason = reason
  WHERE id = header.id RETURNING * INTO header;
  result := to_jsonb(header) || jsonb_build_object('purchase_request_status',
    purchasing_private.refresh_purchase_request(header.purchase_request_id));
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'void', 'purchases', header.id, previous, result, result);
END;
$$;

ALTER TABLE public.project_extra_costs
  ADD COLUMN IF NOT EXISTS cost_category text NOT NULL DEFAULT 'OTHER'
    CHECK (cost_category IN ('MATERIAL', 'OTHER'));

CREATE OR REPLACE FUNCTION public.rpc_post_project_cost(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  project uuid := (p_payload->>'project_id')::uuid;
  project_status text;
  kind text := p_payload->>'kind';
  balances jsonb := p_payload->'balances';
  category_to_post text;
  expense public.project_extra_costs%ROWTYPE;
  relation text;
  record_id uuid;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_project_cost', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  SELECT status INTO STRICT project_status FROM public.projects WHERE id = project FOR UPDATE;
  IF project_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Only an active project can receive costs' USING ERRCODE = '23514';
  END IF;

  IF kind = 'opening_balance' THEN
    IF jsonb_typeof(balances) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'balances must be a nonempty array' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(balances) NOT BETWEEN 1 AND 3 THEN
      RAISE EXCEPTION 'balances must contain one to three categories' USING ERRCODE = '22023';
    END IF;
    WITH posted AS (
      INSERT INTO public.finance_opening_balances (project_id, category, cutoff_date, amount, notes)
      SELECT project, b.category, b.cutoff_date, b.amount, b.notes
      FROM jsonb_to_recordset(balances) AS b(category text, cutoff_date date, amount numeric, notes text)
      RETURNING *
    )
    SELECT jsonb_agg(to_jsonb(posted) ORDER BY category) INTO result FROM posted;
    relation := 'finance_opening_balances'; record_id := project;
  ELSIF kind = 'extra_cost' THEN
    category_to_post := CASE WHEN p_payload ? 'cost_category' THEN p_payload->>'cost_category' ELSE 'OTHER' END;
    IF category_to_post IS NULL OR category_to_post NOT IN ('MATERIAL', 'OTHER') THEN
      RAISE EXCEPTION 'cost_category must be MATERIAL or OTHER' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.project_extra_costs (project_id, cost_date, description, amount, receipt_path, cost_category)
    VALUES (project, coalesce((p_payload->>'cost_date')::date, CURRENT_DATE), p_payload->>'description',
      (p_payload->>'amount')::numeric, p_payload->>'receipt_path', category_to_post) RETURNING * INTO expense;
    result := to_jsonb(expense);
    relation := 'project_extra_costs'; record_id := expense.id;
  ELSE
    RAISE EXCEPTION 'kind must be opening_balance or extra_cost' USING ERRCODE = '22023';
  END IF;
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', relation, record_id, NULL, result, result);
END;
$$;

-- V1 history belongs in opening balances, not in the native Finance ledgers.
-- Keep the existing column order, grants, and invoker checks; append the new breakdown.
CREATE OR REPLACE VIEW public.v_project_finance_summary WITH (security_invoker = true, security_barrier = true) AS
WITH opening AS (
  SELECT project_id, sum(amount) AS opening_balance,
    sum(amount) FILTER (WHERE category = 'MATERIAL') AS material_cost,
    sum(amount) FILTER (WHERE category = 'UPAH') AS labor_cost,
    sum(amount) FILTER (WHERE category = 'EXTRA') AS other_cost
  FROM public.finance_opening_balances GROUP BY project_id
), expenses AS (
  SELECT e.project_id,
    sum(e.amount) FILTER (WHERE e.cost_category = 'MATERIAL') AS material_cost,
    sum(e.amount) FILTER (WHERE e.cost_category = 'OTHER') AS other_cost
  FROM public.project_extra_costs e
  LEFT JOIN public.finance_opening_balances b ON b.project_id = e.project_id
    AND b.category = CASE e.cost_category WHEN 'MATERIAL' THEN 'MATERIAL' ELSE 'EXTRA' END
  WHERE b.cutoff_date IS NULL OR e.cost_date > b.cutoff_date
  GROUP BY e.project_id
), wages AS (
  SELECT w.project_id, sum(w.amount) AS labor_cost FROM public.upah_entries w
  LEFT JOIN public.finance_opening_balances b ON b.project_id = w.project_id AND b.category = 'UPAH'
  WHERE b.cutoff_date IS NULL OR w.work_date > b.cutoff_date
  GROUP BY w.project_id
), totals AS (
  SELECT p.id AS project_id, p.code, p.name, p.status, p.contract_value,
    coalesce(o.opening_balance, 0) AS opening_balance,
    coalesce(e.material_cost, 0) + coalesce(w.labor_cost, 0) + coalesce(e.other_cost, 0) AS transaction_cost,
    coalesce(o.material_cost, 0) + coalesce(e.material_cost, 0) AS material_cost,
    coalesce(o.labor_cost, 0) + coalesce(w.labor_cost, 0) AS labor_cost,
    coalesce(o.other_cost, 0) + coalesce(e.other_cost, 0) AS other_cost
  FROM public.projects p
  LEFT JOIN opening o ON o.project_id = p.id
  LEFT JOIN expenses e ON e.project_id = p.id
  LEFT JOIN wages w ON w.project_id = p.id
  WHERE CASE WHEN current_user = 'authenticated' THEN (SELECT purchasing_private.active_role()) = 'admin' ELSE true END
)
SELECT project_id, code, name, status, contract_value, opening_balance, transaction_cost,
  material_cost + labor_cost + other_cost AS total_cost,
  material_cost, labor_cost, other_cost,
  contract_value - (material_cost + labor_cost + other_cost) AS gross_profit
FROM totals;

-- Existing snapshots keep the historical totals; their original breakdown was not stored.
ALTER TABLE public.project_closings
  ADD COLUMN IF NOT EXISTS material_cost numeric,
  ADD COLUMN IF NOT EXISTS labor_cost numeric,
  ADD COLUMN IF NOT EXISTS other_cost numeric,
  ADD COLUMN IF NOT EXISTS gross_profit numeric GENERATED ALWAYS AS (contract_value - opening_balance - transaction_cost) STORED;

-- rpc_close_project reads and audits the snapshot written by this trigger in the same transaction.
CREATE OR REPLACE FUNCTION purchasing_private.snapshot_project_closing()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'DONE' THEN RETURN NEW; END IF;
  INSERT INTO public.project_closings (project_id, closed_at, closed_by, contract_value, opening_balance, transaction_cost,
    notes, material_cost, labor_cost, other_cost)
  SELECT NEW.id, NEW.closed_at, NEW.closed_by, s.contract_value, s.opening_balance, s.transaction_cost,
    NEW.notes, s.material_cost, s.labor_cost, s.other_cost
  FROM public.v_project_finance_summary s WHERE s.project_id = NEW.id;
  RETURN NEW;
END;
$$;
