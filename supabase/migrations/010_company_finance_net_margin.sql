CREATE TABLE IF NOT EXISTS public.company_operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_date date NOT NULL,
  category text NOT NULL CHECK (category IN ('GAJI', 'BEBAN_WS', 'OPERASIONAL', 'LAINNYA')),
  description text NOT NULL CHECK (btrim(description) <> ''),
  amount numeric(18,2) NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  receipt_path text,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  void_reason text,
  CHECK ((voided_at IS NULL AND void_reason IS NULL) OR
    (voided_at IS NOT NULL AND nullif(btrim(void_reason), '') IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS company_operating_expenses_date_id
  ON public.company_operating_expenses (expense_date DESC, id DESC);

ALTER TABLE public.company_operating_expenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.company_operating_expenses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.company_operating_expenses TO authenticated, service_role;
DROP POLICY IF EXISTS admin_read_operating_expenses ON public.company_operating_expenses;
CREATE POLICY admin_read_operating_expenses ON public.company_operating_expenses FOR SELECT TO authenticated
  USING ((SELECT purchasing_private.active_role()) = 'admin');

CREATE OR REPLACE FUNCTION public.rpc_post_operating_expense(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  expense public.company_operating_expenses%ROWTYPE;
  posted_date date := (p_payload->>'expense_date')::date;
  posted_category text := p_payload->>'category';
  posted_description text := nullif(btrim(p_payload->>'description'), '');
  posted_amount numeric := (p_payload->>'amount')::numeric;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_operating_expense', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  IF posted_date IS NULL OR NOT isfinite(posted_date) OR posted_description IS NULL OR
    posted_category IS NULL OR posted_category NOT IN ('GAJI', 'BEBAN_WS', 'OPERASIONAL', 'LAINNYA') OR
    posted_amount IS NULL OR posted_amount <= 0 OR posted_amount >= 10000000000000000 OR
    posted_amount <> trunc(posted_amount, 2) THEN
    RAISE EXCEPTION 'Tanggal, kategori, deskripsi, atau nominal beban operasional tidak valid' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.company_operating_expenses (expense_date, category, description, amount, receipt_path, notes, created_by)
  VALUES (posted_date, posted_category, posted_description, posted_amount, p_payload->>'receipt_path', p_payload->>'notes', p_actor_id)
  RETURNING * INTO expense;
  result := to_jsonb(expense);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', 'company_operating_expenses', expense.id, NULL, result, result || jsonb_build_object('amount', expense.amount::text));
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_void_operating_expense(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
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

REVOKE ALL ON FUNCTION public.rpc_post_operating_expense(text, uuid, text, text, jsonb),
  public.rpc_void_operating_expense(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_post_operating_expense(text, uuid, text, text, jsonb),
  public.rpc_void_operating_expense(text, uuid, text, text, jsonb) TO service_role;

CREATE OR REPLACE VIEW public.v_company_finance_summary WITH (security_invoker = true, security_barrier = true) AS
WITH projects AS (
  SELECT count(*) AS project_count,
    coalesce(sum(contract_value), 0) AS total_sales,
    coalesce(sum(material_cost), 0) AS total_material_cost,
    coalesce(sum(labor_cost), 0) AS total_labor_cost,
    coalesce(sum(other_cost), 0) AS total_other_cost,
    coalesce(sum(total_cost), 0) AS total_project_cost,
    coalesce(sum(gross_profit), 0) AS total_gross_margin
  FROM public.v_project_finance_summary
), expenses AS (
  SELECT coalesce(sum(amount), 0) AS total_operating_expenses,
    jsonb_build_object(
      'GAJI', coalesce(sum(amount) FILTER (WHERE category = 'GAJI'), 0)::text,
      'BEBAN_WS', coalesce(sum(amount) FILTER (WHERE category = 'BEBAN_WS'), 0)::text,
      'OPERASIONAL', coalesce(sum(amount) FILTER (WHERE category = 'OPERASIONAL'), 0)::text,
      'LAINNYA', coalesce(sum(amount) FILTER (WHERE category = 'LAINNYA'), 0)::text
    ) AS operating_expenses_by_category
  FROM public.company_operating_expenses WHERE voided_at IS NULL
)
SELECT p.*, e.total_operating_expenses, p.total_gross_margin - e.total_operating_expenses AS net_margin,
  e.operating_expenses_by_category
FROM projects p CROSS JOIN expenses e
WHERE CASE WHEN current_user = 'authenticated' THEN (SELECT purchasing_private.active_role()) = 'admin' ELSE true END;

REVOKE ALL ON TABLE public.v_company_finance_summary FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.v_company_finance_summary TO authenticated, service_role;
