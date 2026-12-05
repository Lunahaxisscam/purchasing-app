REVOKE ALL ON SCHEMA purchasing_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA purchasing_private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA purchasing_private TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION purchasing_private.active_role() TO authenticated, service_role;
GRANT USAGE ON SCHEMA public TO authenticated, service_role;

-- One policy per access shape, covering every V2 business table explicitly.
DO $$
DECLARE
  relation text;
  operations constant text[] := ARRAY[
    'vendors', 'materials', 'purchase_requests', 'purchase_request_items',
    'purchases', 'purchase_items', 'stock_movements', 'handovers', 'handover_items'
  ];
  server_write constant text[] := ARRAY[
    'purchases', 'purchase_items', 'purchase_requests', 'purchase_request_items', 'handovers', 'handover_items',
    'stock_movements', 'upah_entries', 'kasbon_entries', 'project_closings', 'sales_invoices', 'sales_invoice_items',
    'finance_opening_balances', 'project_extra_costs',
    'sales_invoice_payments', 'invoice_sequences', 'boqs', 'boq_items', 'audit_logs', 'idempotency_keys', 'api_tokens'
  ];
BEGIN
  FOREACH relation IN ARRAY operations || ARRAY[
    'profiles', 'api_tokens', 'idempotency_keys', 'audit_logs', 'customers', 'projects',
    'finance_opening_balances', 'project_extra_costs', 'project_closings', 'workers',
    'upah_entries', 'kasbon_entries', 'boqs', 'boq_items', 'invoice_sequences',
    'sales_invoices', 'sales_invoice_items', 'sales_invoice_payments'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', relation);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', relation);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', relation);
    IF relation <> ALL(server_write) THEN
      EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', relation);
    END IF;
    IF relation = ANY(operations) THEN
      EXECUTE format(
        'CREATE POLICY operations_all ON public.%I FOR ALL TO authenticated
         USING ((SELECT purchasing_private.active_role()) IN (''admin'', ''operator''))
         WITH CHECK ((SELECT purchasing_private.active_role()) IN (''admin'', ''operator''))', relation
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY admin_all ON public.%I FOR ALL TO authenticated
         USING ((SELECT purchasing_private.active_role()) = ''admin'')
         WITH CHECK ((SELECT purchasing_private.active_role()) = ''admin'')', relation
      );
    END IF;
  END LOOP;
END;
$$;

CREATE POLICY operator_own_profile ON public.profiles FOR SELECT TO authenticated
USING ((SELECT purchasing_private.active_role()) = 'operator' AND id = (SELECT auth.uid()));

CREATE POLICY operator_read_projects ON public.projects FOR SELECT TO authenticated
USING ((SELECT purchasing_private.active_role()) = 'operator');

-- Operators can work in active projects; closing/reopening is an admin/server action.
CREATE POLICY operator_create_active_projects ON public.projects FOR INSERT TO authenticated
WITH CHECK ((SELECT purchasing_private.active_role()) = 'operator' AND status = 'ACTIVE');
CREATE POLICY operator_update_active_projects ON public.projects FOR UPDATE TO authenticated
USING ((SELECT purchasing_private.active_role()) = 'operator' AND status = 'ACTIVE')
WITH CHECK ((SELECT purchasing_private.active_role()) = 'operator' AND status = 'ACTIVE');

-- Closing is a server RPC even for admins. Normal updates cannot cross the status boundary.
CREATE POLICY authenticated_active_project_insert ON public.projects AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (status = 'ACTIVE');
CREATE POLICY authenticated_active_project_update ON public.projects AS RESTRICTIVE FOR UPDATE TO authenticated
USING (status = 'ACTIVE') WITH CHECK (status = 'ACTIVE');

REVOKE INSERT, UPDATE, DELETE ON public.sales_invoice_payments, public.upah_entries,
  public.kasbon_entries, public.project_closings FROM service_role;
REVOKE UPDATE, DELETE ON public.audit_logs FROM service_role;
REVOKE INSERT, UPDATE, DELETE ON public.invoice_sequences, public.finance_opening_balances,
  public.project_extra_costs, public.purchase_requests, public.purchase_request_items,
  public.purchases, public.purchase_items, public.api_tokens FROM service_role;
GRANT UPDATE (last_used_at) ON public.api_tokens TO service_role;
REVOKE SELECT ON public.api_tokens FROM authenticated;
GRANT SELECT (id, name, scope, revoked_at, last_used_at, created_by, created_at) ON public.api_tokens TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.rpc_upsert_purchase_request(text, uuid, text, text, jsonb),
  public.rpc_create_purchase(text, uuid, text, text, jsonb),
  public.rpc_void_purchase(text, uuid, text, text, jsonb),
  public.rpc_confirm_handover(text, uuid, text, text, jsonb),
  public.rpc_post_upah_kasbon(text, uuid, text, text, jsonb),
  public.rpc_post_project_cost(text, uuid, text, text, jsonb),
  public.rpc_close_project(text, uuid, text, text, jsonb),
  public.rpc_issue_or_pay_invoice(text, uuid, text, text, jsonb),
  public.rpc_rotate_api_token(text, uuid, text, text, jsonb),
  public.rpc_revoke_api_token(text, uuid, text, text, jsonb)
TO service_role;

REVOKE ALL ON TABLE public.v_project_finance_summary FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.v_project_finance_summary TO authenticated, service_role;

REVOKE ALL ON SEQUENCE public.audit_logs_id_seq, public.stock_movements_id_seq
  FROM PUBLIC, anon, authenticated, service_role;
