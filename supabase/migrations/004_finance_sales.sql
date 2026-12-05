CREATE TABLE public.finance_opening_balances (
  project_id uuid NOT NULL REFERENCES public.projects(id),
  category text NOT NULL CHECK (category IN ('MATERIAL', 'UPAH', 'EXTRA')),
  cutoff_date date NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0 AND amount < 'Infinity'::numeric),
  notes text,
  PRIMARY KEY (project_id, category)
);

CREATE TABLE public.project_extra_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  cost_date date NOT NULL DEFAULT CURRENT_DATE,
  description text NOT NULL CHECK (btrim(description) <> ''),
  amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  receipt_path text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.workers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL CHECK (btrim(full_name) <> ''),
  phone text,
  notes text,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.upah_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  work_date date NOT NULL DEFAULT CURRENT_DATE,
  wage_type text NOT NULL CHECK (wage_type IN ('BORONGAN', 'HARIAN')),
  amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, worker_id, project_id)
);

CREATE TABLE public.kasbon_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  project_id uuid REFERENCES public.projects(id),
  upah_entry_id uuid,
  entry_date date NOT NULL DEFAULT CURRENT_DATE,
  entry_type text NOT NULL CHECK (entry_type IN ('KASBON', 'POTONGAN', 'PELUNASAN')),
  amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (upah_entry_id IS NULL OR (entry_type = 'POTONGAN' AND project_id IS NOT NULL)),
  FOREIGN KEY (upah_entry_id, worker_id, project_id) REFERENCES public.upah_entries (id, worker_id, project_id)
);

CREATE INDEX project_extra_costs_project ON public.project_extra_costs (project_id, cost_date);
CREATE INDEX upah_entries_project ON public.upah_entries (project_id, work_date);
CREATE INDEX kasbon_entries_worker ON public.kasbon_entries (worker_id, entry_date);

-- Expense per native event, independent of payment status. Kasbon settles wages; it is not an expense.
CREATE VIEW public.v_project_finance_summary WITH (security_invoker = true, security_barrier = true) AS
WITH costs AS (
  SELECT p.project_id, 'MATERIAL' AS category, p.purchase_date AS cost_date,
    p.shipping_cost + p.extra_cost + i.amount AS amount
  FROM public.purchases p
  JOIN LATERAL (
    SELECT sum(qty * unit_price) AS amount FROM public.purchase_items WHERE purchase_id = p.id
  ) i ON i.amount IS NOT NULL
  WHERE p.allocation_type = 'project' AND p.finalized_at IS NOT NULL AND p.voided_at IS NULL
  UNION ALL
  SELECT h.project_id, 'MATERIAL', (h.confirmed_at AT TIME ZONE 'Asia/Jakarta')::date, i.qty * i.warehouse_unit_cost
  FROM public.handovers h JOIN public.handover_items i ON i.handover_id = h.id
  WHERE h.confirmed_at IS NOT NULL AND i.project_purchase_item_id IS NULL
  UNION ALL
  SELECT project_id, 'UPAH', work_date, amount FROM public.upah_entries
  UNION ALL
  SELECT project_id, 'EXTRA', cost_date, amount FROM public.project_extra_costs
), totals AS (
  SELECT project_id, sum(amount) AS opening_balance, 0::numeric AS transaction_cost
  FROM public.finance_opening_balances GROUP BY project_id
  UNION ALL
  SELECT c.project_id, 0::numeric, sum(c.amount)
  FROM costs c LEFT JOIN public.finance_opening_balances b USING (project_id, category)
  WHERE b.cutoff_date IS NULL OR c.cost_date > b.cutoff_date
  GROUP BY c.project_id
)
SELECT p.id AS project_id, p.code, p.name, p.status, p.contract_value,
  coalesce(sum(t.opening_balance), 0) AS opening_balance,
  coalesce(sum(t.transaction_cost), 0) AS transaction_cost,
  coalesce(sum(t.opening_balance + t.transaction_cost), 0) AS total_cost
FROM public.projects p LEFT JOIN totals t ON t.project_id = p.id
WHERE CASE WHEN current_user = 'authenticated' THEN (SELECT purchasing_private.active_role()) = 'admin' ELSE true END
GROUP BY p.id;

CREATE TABLE public.project_closings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  closed_at timestamptz NOT NULL,
  closed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  contract_value numeric NOT NULL,
  opening_balance numeric NOT NULL,
  transaction_cost numeric NOT NULL,
  total_cost numeric GENERATED ALWAYS AS (opening_balance + transaction_cost) STORED,
  notes text
);

CREATE INDEX project_closings_project ON public.project_closings (project_id, closed_at DESC);

CREATE FUNCTION purchasing_private.snapshot_project_closing()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status = 'DONE' THEN RETURN NEW; END IF;
  INSERT INTO public.project_closings (project_id, closed_at, closed_by, contract_value, opening_balance, transaction_cost, notes)
  SELECT NEW.id, NEW.closed_at, NEW.closed_by, NEW.contract_value, s.opening_balance, s.transaction_cost, NEW.notes
  FROM public.v_project_finance_summary s WHERE s.project_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER snapshot_project_closing AFTER INSERT OR UPDATE OF status ON public.projects
FOR EACH ROW WHEN (NEW.status = 'DONE') EXECUTE FUNCTION purchasing_private.snapshot_project_closing();

CREATE TABLE public.boqs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boq_ref text NOT NULL UNIQUE CHECK (btrim(boq_ref) <> ''),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  title text NOT NULL CHECK (btrim(title) <> ''),
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'APPROVED', 'CANCELLED')),
  sent_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.boq_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boq_id uuid NOT NULL REFERENCES public.boqs(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  description text NOT NULL CHECK (btrim(description) <> ''),
  unit text NOT NULL CHECK (btrim(unit) <> ''),
  qty numeric NOT NULL CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  unit_price numeric NOT NULL CHECK (unit_price >= 0 AND unit_price < 'Infinity'::numeric),
  line_total numeric GENERATED ALWAYS AS (qty * unit_price) STORED,
  UNIQUE (boq_id, position)
);

CREATE INDEX boqs_project ON public.boqs (project_id);

CREATE FUNCTION purchasing_private.guard_boq_project()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM purchasing_private.require_active_project(OLD.project_id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    PERFORM purchasing_private.require_active_project(OLD.project_id);
  END IF;
  PERFORM purchasing_private.require_active_project(NEW.project_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_boq_project BEFORE INSERT OR UPDATE OR DELETE ON public.boqs
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_boq_project();

CREATE FUNCTION purchasing_private.guard_boq_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent_project uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.boq_id IS DISTINCT FROM OLD.boq_id THEN
    RAISE EXCEPTION 'BOQ item parent is fixed' USING ERRCODE = '23514';
  END IF;
  SELECT project_id INTO parent_project FROM public.boqs
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.boq_id ELSE NEW.boq_id END FOR NO KEY UPDATE;
  PERFORM purchasing_private.require_active_project(parent_project);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_boq_item BEFORE INSERT OR UPDATE OR DELETE ON public.boq_items
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_boq_item();

CREATE TABLE public.invoice_sequences (
  brand text NOT NULL CHECK (brand IN ('NOIR', 'KABINEKU')),
  issue_year integer NOT NULL CHECK (issue_year BETWEEN 2000 AND 9999),
  last_number bigint NOT NULL CHECK (last_number > 0),
  PRIMARY KEY (brand, issue_year)
);

CREATE TABLE public.sales_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand text NOT NULL CHECK (brand IN ('NOIR', 'KABINEKU')),
  invoice_number text,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'TERBIT', 'TERBAYAR', 'BATAL')),
  customer_id uuid NOT NULL REFERENCES public.customers(id),
  project_id uuid REFERENCES public.projects(id),
  issued_at timestamptz,
  due_date date,
  total_amount numeric NOT NULL DEFAULT 0 CHECK (total_amount >= 0 AND total_amount < 'Infinity'::numeric),
  installments jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(installments) = 'array'),
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (brand, invoice_number),
  CHECK ((invoice_number IS NULL) = (issued_at IS NULL)),
  CHECK (status = 'BATAL' OR (status = 'DRAFT') = (invoice_number IS NULL))
);

CREATE TABLE public.sales_invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_invoice_id uuid NOT NULL REFERENCES public.sales_invoices(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position > 0),
  description text NOT NULL CHECK (btrim(description) <> ''),
  qty numeric NOT NULL CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  unit_price numeric NOT NULL CHECK (unit_price >= 0 AND unit_price < 'Infinity'::numeric),
  line_total numeric GENERATED ALWAYS AS (qty * unit_price) STORED,
  UNIQUE (sales_invoice_id, position)
);

CREATE TABLE public.sales_invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_invoice_id uuid NOT NULL REFERENCES public.sales_invoices(id),
  amount numeric NOT NULL CHECK (amount > 0 AND amount < 'Infinity'::numeric),
  proof_path text CHECK (btrim(proof_path) <> ''),
  payment_ref text CHECK (btrim(payment_ref) <> ''),
  paid_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  notes text,
  CHECK (proof_path IS NOT NULL OR payment_ref IS NOT NULL)
);

CREATE INDEX sales_invoice_payments_invoice ON public.sales_invoice_payments (sales_invoice_id);

CREATE FUNCTION purchasing_private.guard_invoice_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE parent_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.sales_invoice_id IS DISTINCT FROM OLD.sales_invoice_id THEN
    RAISE EXCEPTION 'Invoice item parent is fixed' USING ERRCODE = '23514';
  END IF;
  SELECT status INTO parent_status FROM public.sales_invoices
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.sales_invoice_id ELSE NEW.sales_invoice_id END FOR NO KEY UPDATE;
  IF parent_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only draft invoice items can be edited' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_invoice_item BEFORE INSERT OR UPDATE OR DELETE ON public.sales_invoice_items
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_invoice_item();

CREATE INDEX sales_invoices_customer ON public.sales_invoices (customer_id);
CREATE INDEX sales_invoices_project ON public.sales_invoices (project_id);

CREATE FUNCTION purchasing_private.allocate_invoice_number()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  issue_date date;
  serial bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Only draft invoices can be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' OR NEW.invoice_number IS NOT NULL OR NEW.issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'Insert invoices as an unnumbered draft' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.invoice_number, NEW.issued_at) IS DISTINCT FROM (OLD.id, OLD.invoice_number, OLD.issued_at) OR
    ((OLD.status <> 'DRAFT' OR NEW.status <> 'DRAFT') AND
      (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')) THEN
    RAISE EXCEPTION 'Invoice terms are fixed at issue or cancellation' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF OLD.status = 'DRAFT' AND NEW.status = 'TERBIT' THEN
    IF NEW.total_amount <= 0 THEN
      RAISE EXCEPTION 'Issued invoice total must be positive' USING ERRCODE = '23514';
    END IF;
    NEW.issued_at := clock_timestamp();
    issue_date := (NEW.issued_at AT TIME ZONE 'Asia/Jakarta')::date;
    INSERT INTO public.invoice_sequences AS s (brand, issue_year, last_number)
    VALUES (NEW.brand, extract(year FROM issue_date)::integer, 1)
    ON CONFLICT (brand, issue_year) DO UPDATE SET last_number = s.last_number + 1
    RETURNING last_number INTO serial;
    NEW.invoice_number := (CASE NEW.brand WHEN 'NOIR' THEN 'NL' ELSE 'KB' END)
      || to_char(issue_date, 'YYMM') || lpad(serial::text, greatest(3, length(serial::text)), '0');
  ELSIF NOT ((OLD.status = 'DRAFT' AND NEW.status = 'BATAL') OR
             (OLD.status = 'TERBIT' AND NEW.status IN ('TERBAYAR', 'BATAL'))) THEN
    RAISE EXCEPTION 'Invalid invoice transition: % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'TERBAYAR' AND NEW.total_amount IS DISTINCT FROM (
    SELECT sum(amount) FROM public.sales_invoice_payments WHERE sales_invoice_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'Invoice is not paid in full' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'BATAL' AND EXISTS (SELECT 1 FROM public.sales_invoice_payments WHERE sales_invoice_id = NEW.id) THEN
    RAISE EXCEPTION 'Cannot cancel an invoice with payments' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER allocate_invoice_number BEFORE INSERT OR UPDATE OR DELETE ON public.sales_invoices
FOR EACH ROW EXECUTE FUNCTION purchasing_private.allocate_invoice_number();

CREATE FUNCTION public.rpc_post_upah_kasbon(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  wage public.upah_entries%ROWTYPE;
  advance public.kasbon_entries%ROWTYPE;
  worker uuid := (p_payload->>'worker_id')::uuid;
  project uuid := (p_payload->>'project_id')::uuid;
  balance numeric;
  kind text := p_payload->>'kind';
  amount_to_post numeric := (p_payload->>'amount')::numeric;
  record_id uuid;
  table_name text;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_upah_kasbon', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  PERFORM 1 FROM public.workers WHERE id = worker AND is_active FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Worker missing or inactive' USING ERRCODE = '23514'; END IF;
  IF kind = 'upah' THEN
    PERFORM purchasing_private.require_active_project(project);
    INSERT INTO public.upah_entries (project_id, worker_id, work_date, wage_type, amount, notes)
    VALUES (project, worker, coalesce((p_payload->>'work_date')::date, CURRENT_DATE),
      p_payload->>'wage_type', amount_to_post, p_payload->>'notes') RETURNING * INTO wage;
    table_name := 'upah_entries'; record_id := wage.id; result := to_jsonb(wage);
  ELSIF kind = 'kasbon' THEN
    SELECT coalesce(sum(CASE WHEN entry_type = 'KASBON' THEN amount ELSE -amount END), 0)
    INTO balance FROM public.kasbon_entries WHERE worker_id = worker;
    IF p_payload->>'entry_type' IN ('POTONGAN', 'PELUNASAN') AND amount_to_post > balance THEN
      RAISE EXCEPTION 'Deduction or repayment exceeds outstanding worker advance' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.kasbon_entries (worker_id, project_id, upah_entry_id, entry_date, entry_type, amount, notes)
    VALUES (worker, project, (p_payload->>'upah_entry_id')::uuid, coalesce((p_payload->>'entry_date')::date, CURRENT_DATE),
      p_payload->>'entry_type', amount_to_post, p_payload->>'notes') RETURNING * INTO advance;
    table_name := 'kasbon_entries'; record_id := advance.id;
    result := to_jsonb(advance) || jsonb_build_object('balance',
      balance + CASE WHEN advance.entry_type = 'KASBON' THEN advance.amount ELSE -advance.amount END);
  ELSE
    RAISE EXCEPTION 'kind must be upah or kasbon' USING ERRCODE = '22023';
  END IF;
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', table_name, record_id, NULL, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_post_upah_kasbon(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_post_project_cost(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  project uuid := (p_payload->>'project_id')::uuid;
  project_status text;
  kind text := p_payload->>'kind';
  balances jsonb := p_payload->'balances';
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
    INSERT INTO public.project_extra_costs (project_id, cost_date, description, amount, receipt_path)
    VALUES (project, coalesce((p_payload->>'cost_date')::date, CURRENT_DATE), p_payload->>'description',
      (p_payload->>'amount')::numeric, p_payload->>'receipt_path') RETURNING * INTO expense;
    result := to_jsonb(expense);
    relation := 'project_extra_costs'; record_id := expense.id;
  ELSE
    RAISE EXCEPTION 'kind must be opening_balance or extra_cost' USING ERRCODE = '22023';
  END IF;
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post', relation, record_id, NULL, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_post_project_cost(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_close_project(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous public.projects%ROWTYPE;
  closed public.projects%ROWTYPE;
  snapshot public.project_closings%ROWTYPE;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'close_project', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  SELECT * INTO STRICT previous FROM public.projects WHERE id = (p_payload->>'project_id')::uuid FOR UPDATE;
  IF previous.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Only an active project can be closed' USING ERRCODE = '23514';
  END IF;
  UPDATE public.projects SET status = 'DONE', closed_at = clock_timestamp(),
    closed_by = CASE WHEN p_actor_type = 'human' THEN p_actor_id END,
    notes = coalesce(p_payload->>'notes', previous.notes)
  WHERE id = previous.id RETURNING * INTO closed;
  SELECT * INTO STRICT snapshot FROM public.project_closings WHERE project_id = closed.id AND closed_at = closed.closed_at;
  result := to_jsonb(closed) || jsonb_build_object('closing', to_jsonb(snapshot));
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'close', 'projects', closed.id, to_jsonb(previous), result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_close_project(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_issue_or_pay_invoice(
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
REVOKE ALL ON FUNCTION public.rpc_issue_or_pay_invoice(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
