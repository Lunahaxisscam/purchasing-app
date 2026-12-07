CREATE TABLE IF NOT EXISTS public.petty_cash_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date date NOT NULL CHECK (isfinite(entry_date)),
  entry_type text NOT NULL CHECK (entry_type IN ('TOPUP', 'EXPENSE')),
  allocation_type text CHECK (allocation_type IN ('PROJECT', 'OPERATING')),
  project_id uuid REFERENCES public.projects(id),
  cost_category text,
  description text NOT NULL CHECK (btrim(description) <> ''),
  qty numeric(14,3) NOT NULL DEFAULT 1 CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0 AND unit_price < 'Infinity'::numeric),
  amount numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  receipt_path text,
  notes text,
  project_extra_cost_id uuid REFERENCES public.project_extra_costs(id) ON DELETE SET NULL,
  operating_expense_id uuid REFERENCES public.company_operating_expenses(id),
  voided_at timestamptz,
  void_reason text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (CASE
    WHEN entry_type = 'TOPUP' THEN allocation_type IS NULL AND project_id IS NULL
      AND cost_category IS NULL AND qty = 1
    WHEN allocation_type = 'PROJECT' THEN project_id IS NOT NULL AND cost_category IS NOT NULL
      AND cost_category IN ('MATERIAL', 'EXTRA')
    WHEN allocation_type = 'OPERATING' THEN project_id IS NULL AND cost_category IS NOT NULL
      AND cost_category IN ('BEBAN_WS', 'OPERASIONAL', 'GAJI', 'LAINNYA')
    ELSE false
  END),
  CHECK (amount = round(qty * unit_price, 2)),
  CHECK ((voided_at IS NULL AND void_reason IS NULL) OR
    (voided_at IS NOT NULL AND nullif(btrim(void_reason), '') IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS petty_cash_entries_date_id ON public.petty_cash_entries (entry_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS petty_cash_entries_project ON public.petty_cash_entries (project_id);
CREATE INDEX IF NOT EXISTS petty_cash_entries_voided ON public.petty_cash_entries (voided_at);
CREATE INDEX IF NOT EXISTS petty_cash_entries_operating_expense
  ON public.petty_cash_entries (operating_expense_id) WHERE operating_expense_id IS NOT NULL;

ALTER TABLE public.petty_cash_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.petty_cash_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.petty_cash_entries TO authenticated, service_role;
DROP POLICY IF EXISTS admin_read_petty_cash ON public.petty_cash_entries;
CREATE POLICY admin_read_petty_cash ON public.petty_cash_entries FOR SELECT TO authenticated
  USING ((SELECT purchasing_private.active_role()) = 'admin');

-- Preserve the Finance actor UUID contract while keeping the Petty Cash posting label.
ALTER TABLE public.company_operating_expenses ADD COLUMN IF NOT EXISTS created_by_label text;

CREATE OR REPLACE FUNCTION public.rpc_post_petty_cash_topup(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  entry public.petty_cash_entries%ROWTYPE;
  posted_date date;
  posted_description text;
  posted_amount numeric;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_petty_cash_topup', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  posted_date := (p_payload->>'entry_date')::date;
  posted_description := nullif(btrim(p_payload->>'description'), '');
  posted_amount := (p_payload->>'amount')::numeric;
  IF posted_date IS NULL OR NOT isfinite(posted_date) OR posted_description IS NULL OR
    posted_amount IS NULL OR posted_amount <= 0 OR posted_amount >= 1000000000000 OR
    posted_amount <> round(posted_amount, 2) THEN
    RAISE EXCEPTION 'Tanggal, deskripsi, atau nominal top-up tidak valid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.petty_cash_entries (entry_date, entry_type, description, qty, unit_price, amount,
    receipt_path, notes, created_by)
  VALUES (posted_date, 'TOPUP', posted_description, 1, posted_amount, posted_amount,
    p_payload->>'receipt_path', p_payload->>'notes', p_actor_label) RETURNING * INTO entry;
  result := to_jsonb(entry);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', 'petty_cash_entries', entry.id, NULL, result, result);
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
    PERFORM purchasing_private.require_active_project(project);
    -- Finance uses OTHER for the Petty Cash EXTRA category.
    INSERT INTO public.project_extra_costs (project_id, cost_date, cost_category, description, amount, receipt_path)
    VALUES (project, posted_date, CASE category WHEN 'EXTRA' THEN 'OTHER' ELSE category END,
      posted_description, posted_amount, receipt) RETURNING id INTO project_cost;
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

CREATE OR REPLACE FUNCTION public.rpc_void_petty_cash_entry(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  entry public.petty_cash_entries%ROWTYPE;
  project_cost public.project_extra_costs%ROWTYPE;
  previous jsonb;
  reason text := nullif(btrim(p_payload->>'reason'), '');
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'void_petty_cash_entry', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF reason IS NULL THEN
    RAISE EXCEPTION 'Alasan void Petty Cash wajib diisi' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO STRICT entry FROM public.petty_cash_entries
  WHERE id = (p_payload->>'entry_id')::uuid FOR UPDATE;
  IF entry.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Entri Petty Cash sudah di-void' USING ERRCODE = '23514';
  END IF;
  IF entry.allocation_type = 'PROJECT' AND entry.project_id IS NOT NULL THEN
    BEGIN
      PERFORM purchasing_private.require_active_project(entry.project_id);
    EXCEPTION WHEN check_violation THEN
      RAISE EXCEPTION 'Buka kembali proyek sebelum membatalkan entri Petty Cash.' USING ERRCODE = '23514';
    END;
  END IF;
  previous := to_jsonb(entry);

  IF entry.operating_expense_id IS NOT NULL THEN
    UPDATE public.company_operating_expenses SET voided_at = now(), void_reason = 'Void Petty Cash: ' || reason
    WHERE id = entry.operating_expense_id AND voided_at IS NULL;
  END IF;
  IF entry.project_extra_cost_id IS NOT NULL THEN
    -- Keep the original Finance row in the audit before deletion.
    SELECT * INTO STRICT project_cost FROM public.project_extra_costs WHERE id = entry.project_extra_cost_id FOR UPDATE;
    INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action, table_name, record_id, before_data)
    VALUES (p_actor_type, p_actor_id, p_actor_label, 'delete', 'project_extra_costs',
      project_cost.id::text, to_jsonb(project_cost));
    DELETE FROM public.project_extra_costs WHERE id = project_cost.id;
  END IF;

  UPDATE public.petty_cash_entries SET voided_at = now(), void_reason = reason
  WHERE id = entry.id RETURNING * INTO entry;
  result := to_jsonb(entry);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'void', 'petty_cash_entries', entry.id, previous, result, result);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_operating_expense(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  expense public.company_operating_expenses%ROWTYPE;
  reason text := nullif(btrim(p_payload->>'reason'), '');
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'void_operating_expense', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF reason IS NULL THEN
    RAISE EXCEPTION 'Alasan void beban operasional wajib diisi' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO STRICT expense FROM public.company_operating_expenses WHERE id = (p_payload->>'expense_id')::uuid FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.petty_cash_entries WHERE operating_expense_id = expense.id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'Beban operasional yang berasal dari Petty Cash harus di-void melalui modul Petty Cash' USING ERRCODE = '23514';
  END IF;
  IF expense.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Beban operasional sudah di-void' USING ERRCODE = '23514';
  END IF;
  previous := to_jsonb(expense);
  UPDATE public.company_operating_expenses SET voided_at = now(), void_reason = reason
  WHERE id = expense.id RETURNING * INTO expense;
  result := to_jsonb(expense);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'void', 'company_operating_expenses', expense.id, previous, result, result || jsonb_build_object('amount', expense.amount::text));
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_post_petty_cash_topup(text, uuid, text, text, jsonb),
  public.rpc_post_petty_cash_expense(text, uuid, text, text, jsonb),
  public.rpc_void_petty_cash_entry(text, uuid, text, text, jsonb),
  public.rpc_void_operating_expense(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_post_petty_cash_topup(text, uuid, text, text, jsonb),
  public.rpc_post_petty_cash_expense(text, uuid, text, text, jsonb),
  public.rpc_void_petty_cash_entry(text, uuid, text, text, jsonb),
  public.rpc_void_operating_expense(text, uuid, text, text, jsonb) TO service_role;
