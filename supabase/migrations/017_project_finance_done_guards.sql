-- Linking a final totalan must not post wages to a closed project.
CREATE OR REPLACE FUNCTION public.rpc_link_upah_project(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_result jsonb;
  v_upah_project_id uuid;
  v_project_id uuid;
  v_before public.upah_projects%ROWTYPE;
  v_after public.upah_projects%ROWTYPE;
  v_nominal numeric;
  v_date date;
  v_cutoff date;
  v_finance_posted boolean := false;
  v_nomor text;
  v_entry_id uuid;
  v_entry_audit jsonb;
BEGIN
  v_result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'link_upah_project', p_payload, true);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  IF jsonb_typeof(p_payload->'upah_project_id') IS DISTINCT FROM 'string' OR
     jsonb_typeof(p_payload->'project_id') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'upah_project_id dan project_id wajib berupa UUID' USING ERRCODE = '22023';
  END IF;
  v_upah_project_id := (p_payload->>'upah_project_id')::uuid;
  v_project_id := (p_payload->>'project_id')::uuid;

  SELECT * INTO v_before FROM public.upah_projects WHERE id = v_upah_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek upah tidak ditemukan' USING ERRCODE = 'P0002';
  END IF;
  IF v_before.project_id IS NOT NULL THEN
    RAISE EXCEPTION 'Proyek upah final sudah terhubung' USING ERRCODE = '23514';
  END IF;
  -- Hold the project lock through posting to serialize with close and opening balances.
  PERFORM 1 FROM public.projects WHERE id = v_project_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek tujuan tidak ditemukan' USING ERRCODE = '23503';
  END IF;
  PERFORM purchasing_private.require_active_project(v_project_id);

  SELECT s.nominal_snapshot, h.tanggal, h.nomor INTO v_nominal, v_date, v_nomor
  FROM public.upah_totalan_projects s JOIN public.upah_totalan h ON h.id = s.totalan_id
  WHERE s.upah_project_id = v_upah_project_id AND h.is_final;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek upah belum masuk totalan final' USING ERRCODE = '23514';
  END IF;

  -- Match v_project_finance_summary's UPAH cut-off.
  SELECT max(cutoff_date) INTO v_cutoff FROM public.finance_opening_balances
  WHERE project_id = v_project_id AND category = 'UPAH';

  BEGIN
    PERFORM set_config('purchasing.linking_final_upah_project', '1', true);
    UPDATE public.upah_projects SET project_id = v_project_id, updated_at = now()
    WHERE id = v_upah_project_id RETURNING * INTO v_after;
    PERFORM set_config('purchasing.linking_final_upah_project', '', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('purchasing.linking_final_upah_project', '', true);
    RAISE;
  END;

  IF v_nominal > 0 AND (v_cutoff IS NULL OR v_date > v_cutoff) THEN
    INSERT INTO public.upah_entries AS e (project_id, worker_id, work_date, wage_type, amount, notes)
    VALUES (v_project_id, v_before.worker_id, v_date, 'BORONGAN', v_nominal,
      'Link proyek final: Totalan ' || v_nomor || ' (' || v_upah_project_id || ')')
    RETURNING e.id, to_jsonb(e) INTO v_entry_id, v_entry_audit;
    INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action, table_name, record_id, after_data)
    VALUES (p_actor_type, p_actor_id, p_actor_label, 'create', 'upah_entries', v_entry_id::text, v_entry_audit);
    v_finance_posted := true;
  END IF;

  v_result := to_jsonb(v_after) || jsonb_build_object('upah_entry_id', v_entry_id, 'finance_posted', v_finance_posted);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'link_project', 'upah_projects', v_upah_project_id, to_jsonb(v_before), v_result, v_result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_link_upah_project(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_link_upah_project(text, uuid, text, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION purchasing_private.guard_done_project_contract()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'DONE' AND NEW.status = 'DONE'
    AND NEW.contract_value IS DISTINCT FROM OLD.contract_value THEN
    RAISE EXCEPTION 'Nilai kontrak proyek DONE tidak dapat diubah sebelum proyek dibuka kembali (ACTIVE)'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION purchasing_private.guard_done_project_contract() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS guard_done_project_contract ON public.projects;
CREATE TRIGGER guard_done_project_contract BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_done_project_contract();

-- Opt in only when a pre-cutoff expense was not included in the opening balance.
ALTER TABLE public.project_extra_costs
  ADD COLUMN IF NOT EXISTS bypass_cutoff boolean NOT NULL DEFAULT false;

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
  WHERE e.bypass_cutoff OR b.cutoff_date IS NULL OR e.cost_date > b.cutoff_date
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

CREATE OR REPLACE FUNCTION public.rpc_post_project_cost(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
    IF p_payload ? 'bypass_cutoff' AND jsonb_typeof(p_payload->'bypass_cutoff') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'bypass_cutoff harus berupa boolean' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.project_extra_costs (project_id, cost_date, description, amount, receipt_path, cost_category,
      bypass_cutoff)
    VALUES (project, coalesce((p_payload->>'cost_date')::date, CURRENT_DATE), p_payload->>'description',
      (p_payload->>'amount')::numeric, p_payload->>'receipt_path', category_to_post,
      CASE WHEN NOT (p_payload ? 'bypass_cutoff') THEN false
        ELSE (p_payload->>'bypass_cutoff')::boolean END) RETURNING * INTO expense;
    result := to_jsonb(expense);
    relation := 'project_extra_costs'; record_id := expense.id;
  ELSE
    RAISE EXCEPTION 'kind must be opening_balance or extra_cost' USING ERRCODE = '22023';
  END IF;
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', relation, record_id, NULL, result, result);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_post_petty_cash_expense(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  entry public.petty_cash_entries%ROWTYPE;
  posted_date date;
  posted_description text;
  allocation text := p_payload->>'allocation_type';
  category text := p_payload->>'cost_category';
  receipt text := p_payload->>'receipt_path';
  memo text := p_payload->>'notes';
  project uuid;
  quantity numeric;
  price numeric;
  input_amount numeric;
  posted_amount numeric;
  project_cost uuid;
  operating_expense uuid;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_petty_cash_expense', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  posted_date := (p_payload->>'entry_date')::date;
  posted_description := nullif(btrim(p_payload->>'description'), '');
  project := (p_payload->>'project_id')::uuid;
  quantity := coalesce((p_payload->>'qty')::numeric, 1);
  price := (p_payload->>'unit_price')::numeric;
  input_amount := (p_payload->>'amount')::numeric;
  IF price IS NULL AND quantity = 1 THEN price := input_amount; END IF;
  IF posted_date IS NULL OR NOT isfinite(posted_date) OR posted_description IS NULL OR
    quantity <= 0 OR quantity >= 100000000000 OR quantity <> round(quantity, 3) OR
    price IS NULL OR price < 0 OR price >= 1000000000000 OR price <> round(price, 2) THEN
    RAISE EXCEPTION 'Tanggal, deskripsi, kuantitas, atau harga Petty Cash tidak valid' USING ERRCODE = '22023';
  END IF;
  posted_amount := round(quantity * price, 2);
  IF posted_amount <= 0 OR posted_amount >= 1000000000000 OR
    (input_amount IS NOT NULL AND input_amount <> posted_amount) THEN
    RAISE EXCEPTION 'Nominal Petty Cash harus sama dengan hasil kuantitas dikali harga yang dibulatkan' USING ERRCODE = '22023';
  END IF;

  IF allocation = 'PROJECT' THEN
    IF project IS NULL OR category IS NULL OR category NOT IN ('MATERIAL', 'EXTRA') THEN
      RAISE EXCEPTION 'Pengeluaran proyek memerlukan proyek dan kategori MATERIAL atau EXTRA' USING ERRCODE = '22023';
    END IF;
    IF p_payload ? 'bypass_cutoff' AND jsonb_typeof(p_payload->'bypass_cutoff') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'bypass_cutoff harus berupa boolean' USING ERRCODE = '22023';
    END IF;
    PERFORM purchasing_private.require_active_project(project);
    -- Finance uses OTHER for the Petty Cash EXTRA category.
    INSERT INTO public.project_extra_costs (project_id, cost_date, cost_category, description, amount, receipt_path,
      bypass_cutoff)
    VALUES (project, posted_date, CASE category WHEN 'EXTRA' THEN 'OTHER' ELSE category END,
      posted_description, posted_amount, receipt,
      CASE WHEN NOT (p_payload ? 'bypass_cutoff') THEN false
        ELSE (p_payload->>'bypass_cutoff')::boolean END) RETURNING id INTO project_cost;
  ELSIF allocation = 'OPERATING' THEN
    IF project IS NOT NULL OR category IS NULL OR category NOT IN ('BEBAN_WS', 'OPERASIONAL', 'GAJI', 'LAINNYA') THEN
      RAISE EXCEPTION 'Pengeluaran operasional memerlukan kategori operasional tanpa proyek' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.company_operating_expenses (expense_date, category, description, amount, receipt_path, notes,
      created_by, created_by_label)
    VALUES (posted_date, category, posted_description, posted_amount, receipt, memo,
      p_actor_id, p_actor_label) RETURNING id INTO operating_expense;
  ELSE
    RAISE EXCEPTION 'allocation_type harus PROJECT atau OPERATING' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.petty_cash_entries (entry_date, entry_type, allocation_type, project_id, cost_category,
    description, qty, unit_price, amount, receipt_path, notes, project_extra_cost_id, operating_expense_id, created_by)
  VALUES (posted_date, 'EXPENSE', allocation, project, category, posted_description, quantity, price, posted_amount,
    receipt, memo, project_cost, operating_expense, p_actor_label) RETURNING * INTO entry;
  result := to_jsonb(entry);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', 'petty_cash_entries', entry.id, NULL, result, result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_post_project_cost(text, uuid, text, text, jsonb),
  public.rpc_post_petty_cash_expense(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_post_project_cost(text, uuid, text, text, jsonb),
  public.rpc_post_petty_cash_expense(text, uuid, text, text, jsonb) TO service_role;
