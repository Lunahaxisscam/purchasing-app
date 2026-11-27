-- Apply after the draft Bakpau kasbon create migration.
BEGIN;

CREATE FUNCTION public.bakpau_update_kasbon(
    p_id uuid, p_expected_updated_at timestamptz, p_event_id uuid, p_key_id text, p_patch jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    current_row public.upah_kasbon%ROWTYPE;
    saved public.upah_kasbon%ROWTYPE;
    event public.bakpau_kasbon_events%ROWTYPE;
    request_data jsonb;
    nominal_new numeric;
    tanggal_new date;
BEGIN
    IF p_id IS NULL OR p_expected_updated_at IS NULL OR NOT isfinite(p_expected_updated_at)
      OR p_event_id IS NULL OR p_key_id IS NULL OR p_key_id !~ '^[a-z0-9]{8,32}$'
      OR jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb THEN
        RAISE EXCEPTION 'Invalid kasbon update' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_each(p_patch) AS field(name, value)
      WHERE name NOT IN ('tanggal','nominal','metode','deskripsi','bukti')
      OR (name IN ('tanggal','nominal') AND jsonb_typeof(value) <> CASE name WHEN 'tanggal' THEN 'string' ELSE 'number' END)
      OR (name IN ('metode','deskripsi','bukti') AND jsonb_typeof(value) NOT IN ('string','null'))) THEN
        RAISE EXCEPTION 'Invalid kasbon patch fields' USING ERRCODE = '22023';
    END IF;
    nominal_new := (p_patch->>'nominal')::numeric;
    tanggal_new := (p_patch->>'tanggal')::date;
    IF (p_patch ? 'tanggal' AND (p_patch->>'tanggal' !~ '^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$'
          OR tanggal_new NOT BETWEEN DATE '1000-01-01' AND DATE '9999-12-31'))
      OR (nominal_new IS NOT NULL AND (nominal_new NOT BETWEEN 1 AND 1000000000000 OR nominal_new <> trunc(nominal_new)))
      OR (p_patch->>'metode') NOT IN ('Tunai','Transfer','Lainnya') OR length(p_patch->>'deskripsi') > 500
      OR (p_patch->>'bukti' IS NOT NULL AND (length(p_patch->>'bukti') > 2048 OR p_patch->>'bukti' !~ '^https://[^[:space:]]+$')) THEN
        RAISE EXCEPTION 'Invalid kasbon patch values' USING ERRCODE = '22023';
    END IF;

    request_data := jsonb_build_array('update', p_id, extract(epoch FROM p_expected_updated_at), p_patch);
    PERFORM pg_advisory_xact_lock(hashtextextended('bakpau-kasbon:' || p_event_id::text, 0));
    SELECT * INTO event FROM public.bakpau_kasbon_events WHERE event_id = p_event_id;
    IF FOUND THEN
        IF event.request_data->'request' IS DISTINCT FROM request_data THEN RETURN jsonb_build_object('status', 'conflict'); END IF;
        SELECT * INTO current_row FROM public.upah_kasbon WHERE id = event.kasbon_id FOR UPDATE;
        IF NOT FOUND OR to_jsonb(current_row) IS DISTINCT FROM event.request_data->'after' THEN
            RETURN jsonb_build_object('status', 'record_changed');
        END IF;
        RETURN jsonb_build_object('status', 'replayed', 'id', p_id, 'updated_at', current_row.updated_at);
    END IF;

    SELECT * INTO current_row FROM public.upah_kasbon WHERE id = p_id AND jenis = 'KASBON' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_found'); END IF;
    -- Protect even draft totalan: do not recalculate an allocation through this API.
    IF EXISTS (SELECT 1 FROM public.upah_totalan_kasbon WHERE kasbon_id = p_id) THEN
        RETURN jsonb_build_object('status', 'kasbon_linked');
    END IF;
    IF current_row.updated_at IS DISTINCT FROM p_expected_updated_at THEN
        RETURN jsonb_build_object('status', 'record_changed');
    END IF;

    UPDATE public.upah_kasbon SET
        tanggal = CASE WHEN p_patch ? 'tanggal' THEN tanggal_new ELSE current_row.tanggal END,
        nominal = CASE WHEN p_patch ? 'nominal' THEN nominal_new ELSE current_row.nominal END,
        metode = CASE WHEN p_patch ? 'metode' THEN p_patch->>'metode' ELSE current_row.metode END,
        deskripsi = CASE WHEN p_patch ? 'deskripsi' THEN p_patch->>'deskripsi' ELSE current_row.deskripsi END,
        bukti = CASE WHEN p_patch ? 'bukti' THEN p_patch->>'bukti' ELSE current_row.bukti END,
        updated_at = clock_timestamp()
    WHERE id = p_id;
    SELECT * INTO STRICT saved FROM public.upah_kasbon WHERE id = p_id;
    IF saved.updated_at IS NULL OR saved.updated_at <= current_row.updated_at OR
      saved.jenis IS DISTINCT FROM 'KASBON' OR saved.tukang_id IS DISTINCT FROM current_row.tukang_id OR
      (to_jsonb(saved) - 'updated_at' - 'created_at' - 'sort_order') IS DISTINCT FROM
        ((to_jsonb(current_row) - 'updated_at' - 'created_at' - 'sort_order') || p_patch) THEN
        RAISE EXCEPTION 'Kasbon update readback did not match';
    END IF;
    INSERT INTO public.bakpau_kasbon_events (event_id, key_id, kasbon_id, request_data)
    VALUES (p_event_id, p_key_id, p_id, jsonb_build_object('request', request_data, 'before', to_jsonb(current_row), 'after', to_jsonb(saved)));
    RETURN jsonb_build_object('status', 'updated', 'id', p_id, 'updated_at', saved.updated_at);
END;
$$;
REVOKE ALL ON FUNCTION public.bakpau_update_kasbon(uuid,timestamptz,uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bakpau_update_kasbon(uuid,timestamptz,uuid,text,jsonb) TO service_role;
COMMIT;
