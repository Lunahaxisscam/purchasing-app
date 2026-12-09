ALTER TABLE public.purchase_requests ADD COLUMN vendor_id uuid REFERENCES public.vendors(id);
CREATE INDEX purchase_requests_vendor ON public.purchase_requests (vendor_id) WHERE vendor_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.rpc_upsert_purchase_request(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  header public.purchase_requests%ROWTYPE;
  project uuid;
  vendor uuid := (p_payload->>'vendor_id')::uuid;
  operation text := p_payload->>'action';
  item_data jsonb := p_payload->'items';
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'upsert_purchase_request', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF operation IS NULL OR operation NOT IN ('create', 'edit', 'cancel') THEN
    RAISE EXCEPTION 'action must be create, edit or cancel' USING ERRCODE = '22023';
  END IF;
  IF operation = 'cancel' AND (item_data IS NOT NULL OR p_payload ? 'vendor_id') THEN
    RAISE EXCEPTION 'Cancellation cannot replace items or vendor' USING ERRCODE = '22023';
  END IF;
  IF operation = 'create' OR item_data IS NOT NULL THEN
    IF jsonb_typeof(item_data) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Request items must be an array' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(item_data) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Request items must contain 1 to 200 entries' USING ERRCODE = '22023';
    END IF;
  ELSIF operation = 'edit' AND NOT (p_payload ?| ARRAY['notes', 'vendor_id']) THEN
    RAISE EXCEPTION 'Edit requires notes, vendor or items' USING ERRCODE = '22023';
  END IF;

  IF operation = 'create' THEN
    project := (p_payload->>'project_id')::uuid;
    PERFORM purchasing_private.require_active_project(project);
  ELSE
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
  END IF;

  IF vendor IS NOT NULL THEN
    PERFORM 1 FROM public.vendors WHERE id = vendor AND is_active FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Vendor must exist and be active' USING ERRCODE = '23503';
    END IF;
  END IF;

  IF operation = 'create' THEN
    INSERT INTO public.purchase_requests (request_ref, project_id, vendor_id, notes)
    VALUES (p_payload->>'request_ref', project, vendor, p_payload->>'notes') RETURNING * INTO header;
  ELSE
    IF item_data IS NOT NULL THEN
      DELETE FROM public.purchase_request_items WHERE purchase_request_id = header.id;
    END IF;
    IF operation = 'cancel' OR p_payload ?| ARRAY['notes', 'vendor_id'] THEN
      UPDATE public.purchase_requests SET status = CASE WHEN operation = 'cancel' THEN 'CANCELLED' ELSE status END,
        notes = CASE WHEN p_payload ? 'notes' THEN p_payload->>'notes' ELSE notes END,
        vendor_id = CASE WHEN p_payload ? 'vendor_id' THEN vendor ELSE vendor_id END
      WHERE id = header.id RETURNING * INTO header;
    END IF;
  END IF;
  IF item_data IS NOT NULL THEN
    INSERT INTO public.purchase_request_items (purchase_request_id, material_id, qty, notes)
    SELECT header.id, i.material_id, i.qty, i.notes
    FROM jsonb_to_recordset(item_data) AS i(material_id uuid, qty numeric, notes text);
  END IF;
  result := to_jsonb(header) || jsonb_build_object('purchase_request_items', (
    SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.purchase_request_items i WHERE i.purchase_request_id = header.id));
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    CASE WHEN operation = 'edit' THEN 'update' ELSE operation END, 'purchase_requests', header.id, previous,
    CASE WHEN operation = 'cancel' AND p_payload->>'reason' IS NOT NULL
      THEN result || jsonb_build_object('reason', p_payload->>'reason') ELSE result END, result);
END;
$$;
