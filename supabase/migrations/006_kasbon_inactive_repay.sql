-- Replacing the existing RPC preserves the EXECUTE privileges set by 004 and 005.
CREATE OR REPLACE FUNCTION public.rpc_post_upah_kasbon(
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
  advance_type text := p_payload->>'entry_type';
  amount_to_post numeric := (p_payload->>'amount')::numeric;
  record_id uuid;
  table_name text;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'post_upah_kasbon', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  -- Lock the worker through commit, including settlements for inactive workers.
  PERFORM 1 FROM public.workers WHERE id = worker
    AND (is_active OR (kind = 'kasbon' AND advance_type IN ('POTONGAN', 'PELUNASAN')))
    FOR NO KEY UPDATE;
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
    IF advance_type IN ('POTONGAN', 'PELUNASAN') AND amount_to_post > balance THEN
      RAISE EXCEPTION 'Deduction or repayment exceeds outstanding worker advance' USING ERRCODE = '23514';
    END IF;
    INSERT INTO public.kasbon_entries (worker_id, project_id, upah_entry_id, entry_date, entry_type, amount, notes)
    VALUES (worker, project, (p_payload->>'upah_entry_id')::uuid, coalesce((p_payload->>'entry_date')::date, CURRENT_DATE),
      advance_type, amount_to_post, p_payload->>'notes') RETURNING * INTO advance;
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
