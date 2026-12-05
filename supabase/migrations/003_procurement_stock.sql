CREATE TABLE public.purchase_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_ref text NOT NULL UNIQUE CHECK (btrim(request_ref) <> ''),
  project_id uuid REFERENCES public.projects(id), -- NULL = warehouse
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'FULFILLED', 'CANCELLED')),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.purchase_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_request_id uuid NOT NULL REFERENCES public.purchase_requests(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id),
  qty numeric NOT NULL CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  notes text
);

CREATE TABLE public.purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_ref text NOT NULL UNIQUE CHECK (btrim(purchase_ref) <> ''),
  purchase_request_id uuid REFERENCES public.purchase_requests(id), -- NULL = direct purchase
  vendor_id uuid NOT NULL REFERENCES public.vendors(id),
  allocation_type text NOT NULL CHECK (allocation_type IN ('project', 'warehouse_stock')),
  project_id uuid REFERENCES public.projects(id),
  purchase_date date NOT NULL DEFAULT CURRENT_DATE,
  shipping_cost numeric NOT NULL DEFAULT 0 CHECK (shipping_cost >= 0 AND shipping_cost < 'Infinity'::numeric),
  extra_cost numeric NOT NULL DEFAULT 0 CHECK (extra_cost >= 0 AND extra_cost < 'Infinity'::numeric),
  payment_status text NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID')),
  receipt_path text,
  finalized_at timestamptz, -- set only after all purchase items are recorded
  voided_at timestamptz,
  void_reason text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((allocation_type = 'project') = (project_id IS NOT NULL)),
  CHECK ((voided_at IS NULL AND void_reason IS NULL) OR
    (voided_at IS NOT NULL AND finalized_at IS NOT NULL AND nullif(btrim(void_reason), '') IS NOT NULL))
);

CREATE TABLE public.purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id uuid NOT NULL REFERENCES public.purchases(id) ON DELETE CASCADE,
  purchase_request_item_id uuid REFERENCES public.purchase_request_items(id),
  material_id uuid NOT NULL REFERENCES public.materials(id),
  qty numeric NOT NULL CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  unit_price numeric NOT NULL CHECK (unit_price >= 0 AND unit_price < 'Infinity'::numeric)
);

CREATE TABLE public.handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_ref text NOT NULL UNIQUE CHECK (btrim(handover_ref) <> ''),
  project_id uuid NOT NULL REFERENCES public.projects(id),
  recipient_name text NOT NULL CHECK (btrim(recipient_name) <> ''),
  proof_path text,
  confirmed_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (confirmed_at IS NULL OR nullif(btrim(proof_path), '') IS NOT NULL)
);

CREATE TABLE public.handover_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handover_id uuid NOT NULL REFERENCES public.handovers(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.materials(id),
  qty numeric NOT NULL CHECK (qty > 0 AND qty < 'Infinity'::numeric),
  -- Link direct project purchases so delivery does not charge the same material twice.
  project_purchase_item_id uuid REFERENCES public.purchase_items(id),
  warehouse_unit_cost numeric CHECK (warehouse_unit_cost >= 0 AND warehouse_unit_cost < 'Infinity'::numeric),
  CHECK ((project_purchase_item_id IS NULL) = (warehouse_unit_cost IS NOT NULL))
);

CREATE TABLE public.stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  material_id uuid NOT NULL REFERENCES public.materials(id),
  movement_type text NOT NULL CHECK (movement_type IN ('IN_PURCHASE', 'OUT_HANDOVER', 'ADJUSTMENT', 'OPENING_BALANCE')),
  qty_delta numeric NOT NULL CHECK (qty_delta <> 0 AND abs(qty_delta) < 'Infinity'::numeric),
  purchase_item_id uuid REFERENCES public.purchase_items(id),
  handover_item_id uuid UNIQUE REFERENCES public.handover_items(id),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (CASE movement_type
    WHEN 'IN_PURCHASE' THEN qty_delta > 0 AND purchase_item_id IS NOT NULL AND handover_item_id IS NULL
    WHEN 'OUT_HANDOVER' THEN qty_delta < 0 AND handover_item_id IS NOT NULL AND purchase_item_id IS NULL
    WHEN 'OPENING_BALANCE' THEN qty_delta > 0 AND purchase_item_id IS NULL AND handover_item_id IS NULL
    ELSE handover_item_id IS NULL AND nullif(btrim(notes), '') IS NOT NULL
  END)
);

CREATE UNIQUE INDEX stock_movements_purchase_receipt ON public.stock_movements (purchase_item_id) WHERE movement_type = 'IN_PURCHASE';
CREATE UNIQUE INDEX stock_movements_purchase_reversal ON public.stock_movements (purchase_item_id) WHERE movement_type = 'ADJUSTMENT' AND purchase_item_id IS NOT NULL;
CREATE UNIQUE INDEX stock_movements_opening ON public.stock_movements (material_id) WHERE movement_type = 'OPENING_BALANCE';
CREATE INDEX stock_movements_material ON public.stock_movements (material_id, id);
CREATE INDEX purchase_requests_project ON public.purchase_requests (project_id);
CREATE INDEX purchase_request_items_request ON public.purchase_request_items (purchase_request_id);
CREATE INDEX purchases_project ON public.purchases (project_id, purchase_date) WHERE voided_at IS NULL;
CREATE INDEX purchases_request ON public.purchases (purchase_request_id);
CREATE INDEX purchase_items_purchase ON public.purchase_items (purchase_id);
CREATE INDEX purchase_items_request_item ON public.purchase_items (purchase_request_item_id);
CREATE INDEX handovers_project ON public.handovers (project_id);
CREATE INDEX handover_items_handover ON public.handover_items (handover_id);
CREATE INDEX handover_items_project_purchase ON public.handover_items (project_purchase_item_id);

CREATE FUNCTION purchasing_private.guard_procurement_header()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE request_row public.purchase_requests%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM purchasing_private.require_active_project(OLD.project_id);
    IF TG_TABLE_NAME = 'purchases' THEN
      IF OLD.finalized_at IS NOT NULL THEN
        RAISE EXCEPTION 'Void finalized purchases instead of deleting them' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'purchases' THEN
      IF OLD.voided_at IS NOT NULL AND NEW.void_reason IS DISTINCT FROM OLD.void_reason THEN
        RAISE EXCEPTION 'Void reason is immutable' USING ERRCODE = '23514';
      END IF;
      IF OLD.finalized_at IS NOT NULL AND
         (NEW.finalized_at, NEW.vendor_id, NEW.allocation_type, NEW.purchase_date, NEW.shipping_cost, NEW.extra_cost, NEW.purchase_ref)
          IS DISTINCT FROM
         (OLD.finalized_at, OLD.vendor_id, OLD.allocation_type, OLD.purchase_date, OLD.shipping_cost, OLD.extra_cost, OLD.purchase_ref) THEN
        RAISE EXCEPTION 'Finalized purchase terms are immutable' USING ERRCODE = '23514';
      END IF;
      IF NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.finalized_at IS DISTINCT FROM OLD.finalized_at THEN
        IF OLD.finalized_at IS NULL AND NEW.voided_at IS NOT NULL THEN
          RAISE EXCEPTION 'Cannot void an unfinalized purchase' USING ERRCODE = '23514';
        END IF;
        PERFORM purchasing_private.require_active_project(NEW.project_id);
      END IF;
      IF OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.purchase_items WHERE purchase_id = OLD.id
      ) THEN
        RAISE EXCEPTION 'Cannot finalize an empty purchase' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW.project_id IS NOT DISTINCT FROM OLD.project_id THEN
      IF TG_TABLE_NAME = 'purchase_requests' THEN RETURN NEW; END IF;
      IF NEW.purchase_request_id IS NOT DISTINCT FROM OLD.purchase_request_id THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'Procurement project and request links are fixed' USING ERRCODE = '23514';
  END IF;
  PERFORM purchasing_private.require_active_project(NEW.project_id);
  IF TG_TABLE_NAME = 'purchases' THEN
    IF NEW.voided_at IS NOT NULL OR NEW.finalized_at IS NOT NULL THEN
      RAISE EXCEPTION 'Insert purchases before finalizing or voiding them' USING ERRCODE = '23514';
    END IF;
    IF NEW.purchase_request_id IS NOT NULL THEN
      SELECT * INTO request_row FROM public.purchase_requests WHERE id = NEW.purchase_request_id FOR SHARE;
      IF NOT FOUND OR request_row.status = 'CANCELLED' OR request_row.project_id IS DISTINCT FROM NEW.project_id THEN
        RAISE EXCEPTION 'Purchase must match a non-cancelled request allocation' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_purchase_request BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_requests
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_procurement_header();
CREATE TRIGGER guard_purchase BEFORE INSERT OR UPDATE OR DELETE ON public.purchases
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_procurement_header();

CREATE FUNCTION purchasing_private.guard_procurement_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  parent_project uuid;
  purchase_row public.purchases%ROWTYPE;
  request_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'purchase_request_items' THEN
    IF TG_OP = 'UPDATE' AND (NEW.purchase_request_id, NEW.material_id) IS DISTINCT FROM (OLD.purchase_request_id, OLD.material_id) THEN
      RAISE EXCEPTION 'Request item links are fixed' USING ERRCODE = '23514';
    END IF;
    request_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.purchase_request_id ELSE NEW.purchase_request_id END;
    SELECT project_id INTO parent_project FROM public.purchase_requests WHERE id = request_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM public.purchases WHERE purchase_request_id = request_id) THEN
      RAISE EXCEPTION 'Request details are fixed once a purchase references the request' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF TG_OP = 'UPDATE' AND (NEW.purchase_id, NEW.material_id, NEW.purchase_request_item_id)
        IS DISTINCT FROM (OLD.purchase_id, OLD.material_id, OLD.purchase_request_item_id) THEN
      RAISE EXCEPTION 'Purchase item links are fixed' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO purchase_row FROM public.purchases
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.purchase_id ELSE NEW.purchase_id END FOR NO KEY UPDATE;
    parent_project := purchase_row.project_id;
    IF purchase_row.finalized_at IS NOT NULL OR (TG_OP <> 'INSERT' AND EXISTS (
      SELECT 1 FROM public.stock_movements WHERE purchase_item_id = OLD.id
    )) THEN
      RAISE EXCEPTION 'Finalized or stock-posted purchase items are immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP <> 'DELETE' THEN
      IF (NEW.purchase_request_item_id IS NULL) <> (purchase_row.purchase_request_id IS NULL) OR
         (NEW.purchase_request_item_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.purchase_request_items r WHERE r.id = NEW.purchase_request_item_id
             AND r.purchase_request_id = purchase_row.purchase_request_id AND r.material_id = NEW.material_id
         )) THEN
        RAISE EXCEPTION 'Purchase item must match the linked request and material' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  PERFORM purchasing_private.require_active_project(parent_project);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_purchase_request_item BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_request_items
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_procurement_item();
CREATE TRIGGER guard_purchase_item BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_items
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_procurement_item();

-- Warehouse stock is a projection of the append-only card; direct project buys bypass it.
CREATE FUNCTION purchasing_private.guard_stock_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP <> 'INSERT' OR (pg_trigger_depth() = 1 AND
      (NEW.purchase_item_id IS NOT NULL OR NEW.handover_item_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'Stock card is append-only; transaction rows post their own movements' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_stock_movement BEFORE INSERT OR UPDATE OR DELETE ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_stock_movement();

CREATE FUNCTION purchasing_private.post_stock_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.materials SET current_stock = current_stock + NEW.qty_delta WHERE id = NEW.material_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER post_stock_movement AFTER INSERT ON public.stock_movements
FOR EACH ROW EXECUTE FUNCTION purchasing_private.post_stock_movement();

CREATE FUNCTION purchasing_private.guard_stock_projection()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.current_stock <> 0) OR
     (TG_OP = 'UPDATE' AND pg_trigger_depth() = 1 AND NEW.current_stock IS DISTINCT FROM OLD.current_stock) THEN
    RAISE EXCEPTION 'Change stock through stock_movements' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_stock_projection BEFORE INSERT OR UPDATE OF current_stock ON public.materials
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_stock_projection();

CREATE FUNCTION purchasing_private.post_purchase_stock()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL THEN
    INSERT INTO public.stock_movements (material_id, movement_type, qty_delta, purchase_item_id)
    SELECT material_id, 'IN_PURCHASE', qty, id FROM public.purchase_items
    WHERE purchase_id = NEW.id AND NEW.allocation_type = 'warehouse_stock' ORDER BY material_id, id;
  ELSIF NEW.voided_at IS DISTINCT FROM OLD.voided_at THEN
    IF OLD.voided_at IS NOT NULL OR EXISTS (
      SELECT 1 FROM public.purchase_items pi JOIN public.handover_items hi ON hi.project_purchase_item_id = pi.id
      JOIN public.handovers h ON h.id = hi.handover_id WHERE pi.purchase_id = NEW.id AND h.confirmed_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Cannot unvoid or void a purchase already handed over to its project' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.stock_movements (material_id, movement_type, qty_delta, purchase_item_id, notes)
    SELECT s.material_id, 'ADJUSTMENT', -s.qty_delta, s.purchase_item_id, NEW.void_reason
    FROM public.stock_movements s JOIN public.purchase_items i ON i.id = s.purchase_item_id
    WHERE i.purchase_id = NEW.id AND s.movement_type = 'IN_PURCHASE' ORDER BY s.material_id, s.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER post_purchase_stock AFTER UPDATE OF finalized_at, voided_at ON public.purchases
FOR EACH ROW EXECUTE FUNCTION purchasing_private.post_purchase_stock();

CREATE FUNCTION purchasing_private.guard_handover_item()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  confirmed timestamptz;
  parent_project uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.handover_id IS DISTINCT FROM OLD.handover_id THEN
    RAISE EXCEPTION 'Handover item parent is fixed' USING ERRCODE = '23514';
  END IF;
  SELECT confirmed_at, project_id INTO confirmed, parent_project FROM public.handovers
  WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.handover_id ELSE OLD.handover_id END FOR NO KEY UPDATE;
  IF confirmed IS NOT NULL THEN
    RAISE EXCEPTION 'Confirmed handover items are immutable' USING ERRCODE = '23514';
  END IF;
  PERFORM purchasing_private.require_active_project(parent_project);
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_handover_item BEFORE INSERT OR UPDATE OR DELETE ON public.handover_items
FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_handover_item();

CREATE FUNCTION purchasing_private.confirm_handover()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE source record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.confirmed_at IS NULL THEN
      PERFORM purchasing_private.require_active_project(OLD.project_id);
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Confirmed handovers cannot be deleted' USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM purchasing_private.require_active_project(NEW.project_id);
    IF NEW.confirmed_at IS NULL THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Insert handover items before confirming' USING ERRCODE = '23514';
  ELSIF OLD.confirmed_at IS NOT NULL THEN
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Confirmed handovers are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    PERFORM purchasing_private.require_active_project(OLD.project_id);
    PERFORM purchasing_private.require_active_project(NEW.project_id);
  END IF;
  IF NEW.confirmed_at IS NULL THEN RETURN NEW; END IF;
  PERFORM purchasing_private.require_active_project(NEW.project_id);
  IF NOT EXISTS (SELECT 1 FROM public.handover_items WHERE handover_id = NEW.id) THEN
    RAISE EXCEPTION 'Cannot confirm an empty handover' USING ERRCODE = '23514';
  END IF;
  FOR source IN SELECT project_purchase_item_id AS id, material_id, sum(qty) AS qty
    FROM public.handover_items WHERE handover_id = NEW.id AND project_purchase_item_id IS NOT NULL
    GROUP BY project_purchase_item_id, material_id ORDER BY project_purchase_item_id, material_id
  LOOP
    PERFORM 1 FROM public.purchase_items i JOIN public.purchases p ON p.id = i.purchase_id
    WHERE i.id = source.id AND i.material_id = source.material_id AND p.project_id = NEW.project_id
      AND p.finalized_at IS NOT NULL AND p.voided_at IS NULL FOR NO KEY UPDATE OF p, i;
    IF NOT FOUND OR source.qty + coalesce((
      SELECT sum(hi.qty) FROM public.handover_items hi JOIN public.handovers h ON h.id = hi.handover_id
      WHERE hi.project_purchase_item_id = source.id AND h.confirmed_at IS NOT NULL
    ), 0) > (SELECT qty FROM public.purchase_items WHERE id = source.id) THEN
      RAISE EXCEPTION 'Handover exceeds or does not match a live project purchase' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  INSERT INTO public.stock_movements (material_id, movement_type, qty_delta, handover_item_id)
  SELECT material_id, 'OUT_HANDOVER', -qty, id FROM public.handover_items
  WHERE handover_id = NEW.id AND project_purchase_item_id IS NULL ORDER BY material_id, id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER confirm_handover BEFORE INSERT OR UPDATE OR DELETE ON public.handovers
FOR EACH ROW EXECUTE FUNCTION purchasing_private.confirm_handover();

-- The RPC holds the request row lock while calculating progress.
CREATE FUNCTION purchasing_private.refresh_purchase_request(request_id uuid)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE next_status text;
BEGIN
  IF request_id IS NULL THEN RETURN NULL; END IF;
  SELECT CASE WHEN bool_and(realized >= requested) THEN 'FULFILLED'
              WHEN bool_or(realized > 0) THEN 'PARTIAL' ELSE 'OPEN' END INTO next_status
  FROM (
    SELECT r.qty AS requested, coalesce(sum(i.qty) FILTER (WHERE p.id IS NOT NULL), 0) AS realized
    FROM public.purchase_request_items r
    LEFT JOIN public.purchase_items i ON i.purchase_request_item_id = r.id
    LEFT JOIN public.purchases p ON p.id = i.purchase_id AND p.finalized_at IS NOT NULL AND p.voided_at IS NULL
    WHERE r.purchase_request_id = request_id GROUP BY r.id
  ) balance;
  UPDATE public.purchase_requests SET status = next_status WHERE id = request_id AND status <> 'CANCELLED';
  IF NOT FOUND THEN RETURN 'CANCELLED'; END IF;
  RETURN next_status;
END;
$$;

CREATE FUNCTION public.rpc_upsert_purchase_request(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  header public.purchase_requests%ROWTYPE;
  project uuid;
  operation text := p_payload->>'action';
  item_data jsonb := p_payload->'items';
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'upsert_purchase_request', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF operation IS NULL OR operation NOT IN ('create', 'edit', 'cancel') THEN
    RAISE EXCEPTION 'action must be create, edit or cancel' USING ERRCODE = '22023';
  END IF;
  IF operation = 'cancel' AND item_data IS NOT NULL THEN
    RAISE EXCEPTION 'Cancellation cannot replace request items' USING ERRCODE = '22023';
  END IF;
  IF operation = 'create' OR item_data IS NOT NULL THEN
    IF jsonb_typeof(item_data) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Request items must be an array' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(item_data) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Request items must contain 1 to 200 entries' USING ERRCODE = '22023';
    END IF;
  ELSIF operation = 'edit' AND NOT (p_payload ? 'notes') THEN
    RAISE EXCEPTION 'Edit requires notes or items' USING ERRCODE = '22023';
  END IF;

  IF operation = 'create' THEN
    project := (p_payload->>'project_id')::uuid;
    PERFORM purchasing_private.require_active_project(project);
    INSERT INTO public.purchase_requests (request_ref, project_id, notes)
    VALUES (p_payload->>'request_ref', project, p_payload->>'notes') RETURNING * INTO header;
  ELSE
    -- Project allocation is immutable. Take locks in the same order as purchase fulfillment.
    SELECT * INTO STRICT header FROM public.purchase_requests WHERE id = (p_payload->>'purchase_request_id')::uuid;
    PERFORM purchasing_private.require_active_project(header.project_id);
    SELECT * INTO STRICT header FROM public.purchase_requests WHERE id = header.id FOR UPDATE;
    IF header.status <> 'OPEN' OR EXISTS (
      SELECT 1 FROM public.purchases WHERE purchase_request_id = header.id
    ) THEN
      RAISE EXCEPTION 'Only an open request without linked purchases can be changed' USING ERRCODE = '23514';
    END IF;
    previous := to_jsonb(header) || jsonb_build_object('purchase_request_items', (
      SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id), '[]'::jsonb)
      FROM public.purchase_request_items i WHERE i.purchase_request_id = header.id));
    IF item_data IS NOT NULL THEN
      DELETE FROM public.purchase_request_items WHERE purchase_request_id = header.id;
    END IF;
    IF operation = 'cancel' OR p_payload ? 'notes' THEN
      UPDATE public.purchase_requests SET status = CASE WHEN operation = 'cancel' THEN 'CANCELLED' ELSE status END,
        notes = CASE WHEN p_payload ? 'notes' THEN p_payload->>'notes' ELSE notes END
      WHERE id = header.id RETURNING * INTO header;
    END IF;
  END IF;
  IF item_data IS NOT NULL THEN
    INSERT INTO public.purchase_request_items (purchase_request_id, material_id, qty, notes)
    SELECT header.id, i.material_id, i.qty, i.notes
    FROM jsonb_to_recordset(item_data) AS i(material_id uuid, qty numeric, notes text);
  END IF;
  result := to_jsonb(header) || jsonb_build_object('purchase_request_items', (
    SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id), '[]'::jsonb)
    FROM public.purchase_request_items i WHERE i.purchase_request_id = header.id));
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    CASE WHEN operation = 'edit' THEN 'update' ELSE operation END, 'purchase_requests', header.id, previous,
    CASE WHEN operation = 'cancel' AND p_payload->>'reason' IS NOT NULL
      THEN result || jsonb_build_object('reason', p_payload->>'reason') ELSE result END, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_upsert_purchase_request(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_create_purchase(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  header public.purchases%ROWTYPE;
  request_status text;
  item_data jsonb := p_payload->'items';
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key, 'create_purchase', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF jsonb_typeof(item_data) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Purchase items must be a nonempty array' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO header FROM jsonb_populate_record(NULL::public.purchases, p_payload);
  PERFORM purchasing_private.require_active_project(header.project_id);
  IF header.purchase_request_id IS NOT NULL THEN
    SELECT status INTO STRICT request_status FROM public.purchase_requests WHERE id = header.purchase_request_id FOR UPDATE;
    IF request_status NOT IN ('OPEN', 'PARTIAL') THEN
      RAISE EXCEPTION 'Purchase request is not open for fulfillment' USING ERRCODE = '23514';
    END IF;
  END IF;
  INSERT INTO public.purchases (purchase_ref, purchase_request_id, vendor_id, allocation_type, project_id,
    purchase_date, shipping_cost, extra_cost, payment_status, receipt_path, notes)
  VALUES (header.purchase_ref, header.purchase_request_id, header.vendor_id, header.allocation_type, header.project_id,
    coalesce(header.purchase_date, CURRENT_DATE), coalesce(header.shipping_cost, 0), coalesce(header.extra_cost, 0),
    coalesce(header.payment_status, 'UNPAID'), header.receipt_path, header.notes) RETURNING * INTO header;
  INSERT INTO public.purchase_items (purchase_id, purchase_request_item_id, material_id, qty, unit_price)
  SELECT header.id, i.purchase_request_item_id, i.material_id, i.qty, i.unit_price
  FROM jsonb_populate_recordset(NULL::public.purchase_items, item_data) i;
  IF header.purchase_request_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.purchase_request_items r
    JOIN public.purchase_items i ON i.purchase_request_item_id = r.id
    JOIN public.purchases p ON p.id = i.purchase_id
    WHERE r.purchase_request_id = header.purchase_request_id AND p.voided_at IS NULL
      AND (p.finalized_at IS NOT NULL OR p.id = header.id)
    GROUP BY r.id HAVING sum(i.qty) > r.qty
  ) THEN
    RAISE EXCEPTION 'Purchase exceeds requested quantity' USING ERRCODE = '23514';
  END IF;
  UPDATE public.purchases SET finalized_at = clock_timestamp() WHERE id = header.id RETURNING * INTO header;
  result := to_jsonb(header) || jsonb_build_object(
    'purchase_request_status', purchasing_private.refresh_purchase_request(header.purchase_request_id),
    'items', (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.purchase_items i WHERE i.purchase_id = header.id));
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'create', 'purchases', header.id, NULL, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_create_purchase(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_void_purchase(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
  PERFORM purchasing_private.require_active_project(header.project_id);
  PERFORM 1 FROM public.purchase_requests WHERE id = header.purchase_request_id FOR UPDATE;
  SELECT * INTO STRICT header FROM public.purchases WHERE id = header.id FOR UPDATE;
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
REVOKE ALL ON FUNCTION public.rpc_void_purchase(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_confirm_handover(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  header public.handovers%ROWTYPE;
  proof text := nullif(btrim(p_payload->>'proof_path'), '');
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key, 'confirm_handover', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;
  SELECT * INTO STRICT header FROM public.handovers WHERE id = (p_payload->>'handover_id')::uuid FOR UPDATE;
  IF header.confirmed_at IS NOT NULL AND proof IS NOT NULL AND proof IS DISTINCT FROM header.proof_path THEN
    RAISE EXCEPTION 'Confirmed handover proof cannot be replaced' USING ERRCODE = '23514';
  END IF;
  previous := to_jsonb(header);
  IF header.confirmed_at IS NULL THEN
    UPDATE public.handovers SET confirmed_at = clock_timestamp(), proof_path = coalesce(proof, proof_path)
    WHERE id = header.id RETURNING * INTO header;
  END IF;
  result := to_jsonb(header);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'confirm', 'handovers', header.id, previous, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_confirm_handover(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
