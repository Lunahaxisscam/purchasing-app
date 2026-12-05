-- Apply only after checking the target Upah & Kasbon schema and grants.
BEGIN;

-- A deleted or edited kasbon must not be recreated by an old request.
-- Store the original ID independently, with no cascading deletion.
CREATE TABLE public.bakpau_kasbon_events (
    event_id uuid PRIMARY KEY,
    key_id text NOT NULL,
    kasbon_id uuid NOT NULL,
    request_data jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.bakpau_kasbon_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bakpau_kasbon_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.bakpau_kasbon_events TO service_role;

CREATE FUNCTION public.bakpau_create_kasbon(
    p_event_id uuid, p_key_id text, p_tukang_kode text, p_tanggal date,
    p_nominal bigint, p_metode text, p_deskripsi text, p_bukti text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    worker_id uuid;
    event public.bakpau_kasbon_events%ROWTYPE;
    saved public.upah_kasbon%ROWTYPE;
    payload jsonb;
    saved_id uuid;
    is_replay boolean;
BEGIN
    IF p_event_id IS NULL OR p_key_id IS NULL OR p_key_id !~ '^[a-z0-9]{8,32}$'
        OR p_tukang_kode IS NULL OR p_tukang_kode !~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$'
        OR p_tanggal IS NULL OR p_tanggal NOT BETWEEN DATE '1000-01-01' AND DATE '9999-12-31'
        OR p_nominal IS NULL OR p_nominal NOT BETWEEN 1 AND 1000000000000
        OR (p_metode IS NOT NULL AND p_metode NOT IN ('Tunai', 'Transfer', 'Lainnya'))
        OR length(p_deskripsi) > 500
        OR (p_bukti IS NOT NULL AND (length(p_bukti) > 2048 OR p_bukti !~ '^https://[^[:space:]]+$')) THEN
        RAISE EXCEPTION 'Invalid kasbon request' USING ERRCODE = '22023';
    END IF;

    payload := jsonb_build_array(p_tukang_kode, p_tanggal, p_nominal, p_metode, p_deskripsi, p_bukti);
    -- Same transaction covers replay lookup, worker resolution, row and ledger.
    PERFORM pg_advisory_xact_lock(hashtextextended('bakpau-kasbon:' || p_event_id::text, 0));
    SELECT * INTO event FROM public.bakpau_kasbon_events WHERE event_id = p_event_id;
    is_replay := FOUND;
    IF is_replay THEN
        IF event.request_data IS DISTINCT FROM payload THEN
            RETURN jsonb_build_object('status', 'conflict');
        END IF;
        saved_id := event.kasbon_id;
    ELSE
        SELECT id INTO worker_id FROM public.upah_tukang
        WHERE kode = p_tukang_kode AND aktif IS TRUE FOR SHARE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('status', 'worker_unavailable');
        END IF;
        INSERT INTO public.upah_kasbon (tukang_id, tanggal, jenis, nominal, metode, deskripsi, bukti, sort_order)
        VALUES (worker_id, p_tanggal, 'KASBON', p_nominal, p_metode, p_deskripsi, p_bukti, 0)
        RETURNING id INTO saved_id;
        INSERT INTO public.bakpau_kasbon_events (event_id, key_id, kasbon_id, request_data)
        VALUES (p_event_id, p_key_id, saved_id, payload);
    END IF;

    SELECT k.* INTO saved FROM public.upah_kasbon k JOIN public.upah_tukang t ON t.id = k.tukang_id
    WHERE k.id = saved_id AND t.kode = p_tukang_kode;
    IF NOT FOUND OR saved.jenis IS DISTINCT FROM 'KASBON'
        OR ROW(saved.tanggal, saved.nominal, saved.metode, saved.deskripsi, saved.bukti)
           IS DISTINCT FROM ROW(p_tanggal, p_nominal::numeric, p_metode, p_deskripsi, p_bukti) THEN
        IF is_replay THEN RETURN jsonb_build_object('status', 'record_changed'); END IF;
        RAISE EXCEPTION 'Kasbon readback did not match';
    END IF;
    RETURN jsonb_build_object('status', CASE WHEN is_replay THEN 'replayed' ELSE 'created' END, 'id', saved_id);
END;
$$;
REVOKE ALL ON FUNCTION public.bakpau_create_kasbon(uuid,text,text,date,bigint,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bakpau_create_kasbon(uuid,text,text,date,bigint,text,text,text) TO service_role;

COMMIT;
