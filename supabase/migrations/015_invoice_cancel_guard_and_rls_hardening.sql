CREATE OR REPLACE FUNCTION public.rpc_issue_or_pay_invoice(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  invoice public.sales_invoices%ROWTYPE;
  payment public.sales_invoice_payments%ROWTYPE;
  operation text := p_payload->>'action';
  amount_to_pay numeric := (p_payload->>'amount')::numeric;
  amount_paid numeric;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'issue_or_pay_invoice', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  SELECT * INTO STRICT invoice FROM public.sales_invoices WHERE id = (p_payload->>'invoice_id')::uuid FOR UPDATE;
  SELECT coalesce(sum(amount), 0) INTO amount_paid FROM public.sales_invoice_payments WHERE sales_invoice_id = invoice.id;
  previous := to_jsonb(invoice) || jsonb_build_object('paid_amount', amount_paid);
  CASE operation
    WHEN 'issue' THEN
      IF invoice.status <> 'DRAFT' THEN RAISE EXCEPTION 'Only a draft can be issued' USING ERRCODE = '23514'; END IF;
      UPDATE public.sales_invoices SET status = 'TERBIT' WHERE id = invoice.id RETURNING * INTO invoice;
    WHEN 'pay' THEN
      IF invoice.status <> 'TERBIT' OR amount_to_pay IS NULL OR amount_to_pay <= 0
        OR amount_to_pay > invoice.total_amount - amount_paid THEN
        RAISE EXCEPTION 'Payment must be positive and within the outstanding invoice balance' USING ERRCODE = '23514';
      END IF;
      INSERT INTO public.sales_invoice_payments (sales_invoice_id, amount, proof_path, payment_ref, paid_at, notes)
      VALUES (invoice.id, amount_to_pay, nullif(btrim(p_payload->>'proof_path'), ''),
        nullif(btrim(p_payload->>'payment_ref'), ''),
        coalesce((p_payload->>'paid_at')::timestamptz, clock_timestamp()), p_payload->>'notes') RETURNING * INTO payment;
      amount_paid := amount_paid + payment.amount;
      IF amount_paid = invoice.total_amount THEN
        UPDATE public.sales_invoices SET status = 'TERBAYAR' WHERE id = invoice.id RETURNING * INTO invoice;
      END IF;
    WHEN 'cancel' THEN
      IF invoice.status NOT IN ('DRAFT', 'TERBIT') THEN
        RAISE EXCEPTION 'Only a draft or an unpaid issued invoice can be cancelled' USING ERRCODE = '23514';
      END IF;
      IF amount_paid > 0 THEN
        RAISE EXCEPTION 'Invoice yang sudah memiliki pembayaran tidak dapat dibatalkan.' USING ERRCODE = '23514';
      END IF;
      UPDATE public.sales_invoices SET status = 'BATAL' WHERE id = invoice.id RETURNING * INTO invoice;
    ELSE RAISE EXCEPTION 'action must be issue, pay or cancel' USING ERRCODE = '22023';
  END CASE;
  result := to_jsonb(invoice) || jsonb_build_object('paid_amount', amount_paid,
    'outstanding_amount', CASE WHEN invoice.status = 'BATAL' THEN 0 ELSE invoice.total_amount - amount_paid END);
  IF operation = 'pay' THEN result := result || jsonb_build_object('payment', to_jsonb(payment)); END IF;
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    operation, 'sales_invoices', invoice.id, previous, result, result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_issue_or_pay_invoice(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_issue_or_pay_invoice(text, uuid, text, text, jsonb) TO service_role;

-- Master data writes go through the service API; preserve the existing read predicates.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.profiles, public.vendors, public.materials,
  public.projects, public.customers, public.workers FROM authenticated;

DO $$
DECLARE
  relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['profiles', 'projects', 'customers', 'workers'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS admin_all ON public.%I', relation);
    EXECUTE format('DROP POLICY IF EXISTS admin_read ON public.%I', relation);
    EXECUTE format(
      'CREATE POLICY admin_read ON public.%I FOR SELECT TO authenticated
       USING ((SELECT purchasing_private.active_role()) = ''admin'')', relation);
  END LOOP;

  FOREACH relation IN ARRAY ARRAY['vendors', 'materials'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS operations_all ON public.%I', relation);
    EXECUTE format('DROP POLICY IF EXISTS operations_read ON public.%I', relation);
    EXECUTE format(
      'CREATE POLICY operations_read ON public.%I FOR SELECT TO authenticated
       USING ((SELECT purchasing_private.active_role()) IN (''admin'', ''operator''))', relation);
  END LOOP;
END;
$$;

DROP POLICY IF EXISTS operator_create_active_projects ON public.projects;
DROP POLICY IF EXISTS operator_update_active_projects ON public.projects;
DROP POLICY IF EXISTS authenticated_active_project_insert ON public.projects;
DROP POLICY IF EXISTS authenticated_active_project_update ON public.projects;
