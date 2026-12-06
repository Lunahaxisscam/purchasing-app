CREATE OR REPLACE FUNCTION public.rpc_update_purchase_payment_status(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  result jsonb;
  previous jsonb;
  purchase_row public.purchases%ROWTYPE;
  target_id uuid;
  new_status text := p_payload->>'payment_status';
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'update_purchase_payment_status', p_payload);
  IF result IS NOT NULL THEN RETURN result; END IF;

  IF jsonb_typeof(p_payload->'purchase_id') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'purchase_id harus berupa UUID' USING ERRCODE = '22023';
  END IF;
  target_id := (p_payload->>'purchase_id')::uuid;
  IF new_status IS NULL OR new_status NOT IN ('UNPAID', 'PARTIAL', 'PAID') THEN
    RAISE EXCEPTION 'payment_status harus UNPAID, PARTIAL, atau PAID' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_payload->'receipt_path') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'receipt_path harus berupa teks atau null' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_payload->'notes') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'notes harus berupa teks atau null' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO purchase_row FROM public.purchases WHERE id = target_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pembelian tidak ditemukan' USING ERRCODE = 'P0002';
  END IF;
  IF purchase_row.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'Status pembayaran nota yang sudah di-void tidak dapat diubah' USING ERRCODE = '23514';
  END IF;

  previous := to_jsonb(purchase_row);
  UPDATE public.purchases
  SET payment_status = new_status,
    receipt_path = coalesce(p_payload->>'receipt_path', purchase_row.receipt_path),
    notes = CASE WHEN (p_payload->>'notes') ~ '[^[:space:]]' THEN p_payload->>'notes' ELSE purchase_row.notes END
  WHERE id = target_id RETURNING * INTO purchase_row;
  result := to_jsonb(purchase_row);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'update_payment_status', 'purchases', target_id, previous, result, result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_update_purchase_payment_status(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_update_purchase_payment_status(text, uuid, text, text, jsonb) TO service_role;
