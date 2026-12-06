CREATE OR REPLACE FUNCTION purchasing_private.guard_upah_source()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  old_id uuid;
  new_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'upah_items' THEN
    IF TG_OP <> 'INSERT' THEN old_id := OLD.upah_project_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_id := NEW.upah_project_id; END IF;
    PERFORM 1 FROM public.upah_projects WHERE id IN (old_id, new_id) ORDER BY id FOR NO KEY UPDATE;
  ELSIF TG_TABLE_NAME = 'upah_projects' THEN
    IF TG_OP = 'UPDATE' THEN
      -- The flag scopes the UPDATE; only the definer owner may use it.
      IF OLD.project_id IS NULL AND NEW.project_id IS NOT NULL
         AND current_setting('purchasing.linking_final_upah_project', true) = '1'
         AND EXISTS (SELECT 1 FROM pg_catalog.pg_proc
           WHERE oid = 'public.rpc_link_upah_project(text,uuid,text,text,jsonb)'::regprocedure
             AND proowner = current_user::regrole::oid)
         AND (to_jsonb(NEW) - ARRAY['project_id', 'updated_at']) IS NOT DISTINCT FROM
             (to_jsonb(OLD) - ARRAY['project_id', 'updated_at']) THEN
        RETURN NEW;
      END IF;
    END IF;
    old_id := OLD.id;
  ELSE
    old_id := OLD.id;
  END IF;
  IF TG_TABLE_NAME = 'upah_kasbon_records' THEN
    IF EXISTS (SELECT 1 FROM public.upah_totalan_kasbon s JOIN public.upah_totalan h ON h.id = s.totalan_id
      WHERE s.kasbon_record_id = old_id AND h.is_final) THEN
      RAISE EXCEPTION 'Kasbon belongs to a final totalan' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM public.upah_totalan_projects s JOIN public.upah_totalan h ON h.id = s.totalan_id
      WHERE s.upah_project_id IN (old_id, new_id) AND h.is_final) THEN
      RAISE EXCEPTION 'Upah project belongs to a final totalan' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- Link a finalized source once and post its frozen wage to Finance in the same transaction.
CREATE OR REPLACE FUNCTION public.rpc_link_upah_project(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_result jsonb;
  v_upah_project_id uuid;
  v_project_id uuid;
  v_before public.upah_projects%ROWTYPE;
  v_after public.upah_projects%ROWTYPE;
  v_nominal numeric;
  v_date date;
  v_cutoff date;
  v_finance_posted boolean := false;
  v_nomor text;
  v_entry_id uuid;
  v_entry_audit jsonb;
BEGIN
  v_result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'link_upah_project', p_payload, true);
  IF v_result IS NOT NULL THEN RETURN v_result; END IF;

  IF jsonb_typeof(p_payload->'upah_project_id') IS DISTINCT FROM 'string' OR
     jsonb_typeof(p_payload->'project_id') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'upah_project_id dan project_id wajib berupa UUID' USING ERRCODE = '22023';
  END IF;
  v_upah_project_id := (p_payload->>'upah_project_id')::uuid;
  v_project_id := (p_payload->>'project_id')::uuid;

  SELECT * INTO v_before FROM public.upah_projects WHERE id = v_upah_project_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek upah tidak ditemukan' USING ERRCODE = 'P0002';
  END IF;
  IF v_before.project_id IS NOT NULL THEN
    RAISE EXCEPTION 'Proyek upah final sudah terhubung' USING ERRCODE = '23514';
  END IF;
  -- The opening-balance RPC locks the same project before writing its cut-off.
  PERFORM 1 FROM public.projects WHERE id = v_project_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek tujuan tidak ditemukan' USING ERRCODE = '23503';
  END IF;

  SELECT s.nominal_snapshot, h.tanggal, h.nomor INTO v_nominal, v_date, v_nomor
  FROM public.upah_totalan_projects s JOIN public.upah_totalan h ON h.id = s.totalan_id
  WHERE s.upah_project_id = v_upah_project_id AND h.is_final;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Proyek upah belum masuk totalan final' USING ERRCODE = '23514';
  END IF;

  -- Match v_project_finance_summary's UPAH cut-off.
  SELECT max(cutoff_date) INTO v_cutoff FROM public.finance_opening_balances
  WHERE project_id = v_project_id AND category = 'UPAH';

  BEGIN
    PERFORM set_config('purchasing.linking_final_upah_project', '1', true);
    UPDATE public.upah_projects SET project_id = v_project_id, updated_at = now()
    WHERE id = v_upah_project_id RETURNING * INTO v_after;
    PERFORM set_config('purchasing.linking_final_upah_project', '', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('purchasing.linking_final_upah_project', '', true);
    RAISE;
  END;

  IF v_nominal > 0 AND (v_cutoff IS NULL OR v_date > v_cutoff) THEN
    INSERT INTO public.upah_entries AS e (project_id, worker_id, work_date, wage_type, amount, notes)
    VALUES (v_project_id, v_before.worker_id, v_date, 'BORONGAN', v_nominal,
      'Link proyek final: Totalan ' || v_nomor || ' (' || v_upah_project_id || ')')
    RETURNING e.id, to_jsonb(e) INTO v_entry_id, v_entry_audit;
    INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action, table_name, record_id, after_data)
    VALUES (p_actor_type, p_actor_id, p_actor_label, 'create', 'upah_entries', v_entry_id::text, v_entry_audit);
    v_finance_posted := true;
  END IF;

  v_result := to_jsonb(v_after) || jsonb_build_object('upah_entry_id', v_entry_id, 'finance_posted', v_finance_posted);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'link_project', 'upah_projects', v_upah_project_id, to_jsonb(v_before), v_result, v_result);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_link_upah_project(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_link_upah_project(text, uuid, text, text, jsonb) TO service_role;
