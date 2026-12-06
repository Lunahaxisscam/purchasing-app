-- The POST response is the handover header with its handover_items array.
CREATE OR REPLACE FUNCTION public.rpc_create_handover(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  header public.handovers%ROWTYPE;
  project uuid;
  item_data jsonb := p_payload->'items';
  lines jsonb;
  draft_header jsonb;
  v_status integer;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'create_handover', p_payload);
  IF result IS NOT NULL THEN
    -- Legacy HTTP error envelopes need their original status on replay.
    IF jsonb_typeof(result) = 'object' AND result->>'ok' = 'false' THEN
      SELECT k.response_status INTO STRICT v_status FROM public.idempotency_keys k
      WHERE (k.actor_type, k.actor_id, k.request_key) = (p_actor_type, p_actor_id, p_request_key);
      RETURN result || jsonb_build_object('_replay_status', v_status);
    END IF;
    RETURN result;
  END IF;

  IF jsonb_typeof(item_data) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Handover items must be an array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(item_data) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Handover items must contain 1 to 200 entries' USING ERRCODE = '22023';
  END IF;
  IF p_payload ? 'auto_confirm' AND jsonb_typeof(p_payload->'auto_confirm') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'auto_confirm must be a boolean' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_payload->'project_id') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'project_id must be a UUID' USING ERRCODE = '22023';
  END IF;

  project := (p_payload->>'project_id')::uuid;
  PERFORM purchasing_private.require_active_project(project);
  INSERT INTO public.handovers (handover_ref, project_id, recipient_name, notes)
  VALUES (btrim(p_payload->>'handover_ref'), project, btrim(p_payload->>'recipient_name'),
    nullif(btrim(p_payload->>'notes'), '')) RETURNING * INTO header;

  -- Table constraints enforce positive finite qty, exactly one source, and valid references.
  WITH inserted AS (
    INSERT INTO public.handover_items (handover_id, material_id, qty, project_purchase_item_id, warehouse_unit_cost)
    SELECT header.id, i.material_id, i.qty, i.project_purchase_item_id, i.warehouse_unit_cost
    FROM jsonb_to_recordset(item_data) AS i(material_id uuid, qty numeric,
      project_purchase_item_id uuid, warehouse_unit_cost numeric)
    RETURNING *
  )
  SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) INTO lines FROM inserted i;

  IF p_payload->'auto_confirm' = 'true'::jsonb THEN
    draft_header := to_jsonb(header);
    INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action, table_name, record_id, after_data)
    VALUES (p_actor_type, p_actor_id, p_actor_label, 'create', 'handovers', header.id::text,
      draft_header || jsonb_build_object('handover_items', lines));

    -- Same trigger as rpc_confirm_handover: checks live project balances and posts stock movements.
    UPDATE public.handovers SET confirmed_at = now(),
      proof_path = coalesce(nullif(btrim(p_payload->>'proof_path'), ''), 'HANDOVER_DIRECT')
    WHERE id = header.id RETURNING * INTO header;
    result := to_jsonb(header) || jsonb_build_object('handover_items', lines);
    RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
      'confirm', 'handovers', header.id, draft_header, to_jsonb(header), result);
  END IF;

  result := to_jsonb(header) || jsonb_build_object('handover_items', lines);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'create', 'handovers', header.id, NULL, result, result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_create_handover(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_create_handover(text, uuid, text, text, jsonb) TO service_role;
