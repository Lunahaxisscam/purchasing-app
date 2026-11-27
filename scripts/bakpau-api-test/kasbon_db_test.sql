\set ON_ERROR_STOP on
-- Run only on a new, isolated PostgreSQL cluster with a blank database.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
CREATE TABLE public.projects (id uuid PRIMARY KEY);
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
\ir ../../migrations/2026-10-24_upah_kasbon_master.sql
\ir ../../migrations/2026-11-27_bakpau_kasbon.DRAFT.sql
\ir ../../migrations/2026-11-27_bakpau_kasbon_update.DRAFT.sql

INSERT INTO public.upah_tukang (id, kode, nama, aktif) VALUES
 ('ab6f01b4-11c6-4386-8691-b92eb25d8c52', 'demo', 'Synthetic worker', true),
 ('ab6f01b4-11c6-4386-8691-b92eb25d8c53', 'inactive', 'Inactive synthetic worker', false);

DO $$ BEGIN
  IF has_function_privilege('anon', 'public.bakpau_create_kasbon(uuid,text,text,date,bigint,text,text,text)', 'execute')
  OR has_function_privilege('authenticated', 'public.bakpau_create_kasbon(uuid,text,text,date,bigint,text,text,text)', 'execute')
  OR has_table_privilege('authenticated', 'public.bakpau_kasbon_events', 'select') THEN
    RAISE EXCEPTION 'public grant leaked';
  END IF;
END $$;

SET ROLE service_role;
DO $$ DECLARE
  e uuid := '36176d63-8321-4ea5-916c-9b56f306a70c';
  r jsonb;
  saved uuid;
BEGIN
  r := public.bakpau_create_kasbon(e, 'testkey01', 'inactive', '2026-11-25', 10, NULL, NULL, NULL);
  ASSERT r->>'status' = 'worker_unavailable';
  r := public.bakpau_create_kasbon(e, 'testkey01', 'demo', '2026-11-25', 100000, 'Transfer', 'test', NULL);
  ASSERT r->>'status' = 'created';
  saved := (r->>'id')::uuid;
  r := public.bakpau_create_kasbon(e, 'rotatedkey', 'demo', '2026-11-25', 100000, 'Transfer', 'test', NULL);
  ASSERT r->>'status' = 'replayed' AND (r->>'id')::uuid = saved;
  r := public.bakpau_create_kasbon(e, 'testkey01', 'demo', '2026-11-25', 100001, 'Transfer', 'test', NULL);
  ASSERT r->>'status' = 'conflict';
  ASSERT (SELECT count(*) = 1 FROM public.upah_kasbon);
  ASSERT (SELECT jenis = 'KASBON' AND nominal = 100000 FROM public.upah_kasbon WHERE id = saved);
  UPDATE public.upah_kasbon SET nominal = 5 WHERE id = saved;
  r := public.bakpau_create_kasbon(e, 'testkey01', 'demo', '2026-11-25', 100000, 'Transfer', 'test', NULL);
  ASSERT r->>'status' = 'record_changed';
  DELETE FROM public.upah_kasbon WHERE id = saved;
  r := public.bakpau_create_kasbon(e, 'testkey01', 'demo', '2026-11-25', 100000, 'Transfer', 'test', NULL);
  ASSERT r->>'status' = 'record_changed';
  ASSERT (SELECT count(*) = 0 FROM public.upah_kasbon);
END $$;
RESET ROLE;

DO $$ BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.bakpau_update_kasbon(uuid,timestamptz,uuid,text,jsonb)', 'execute');
  ASSERT NOT has_function_privilege('authenticated', 'public.bakpau_update_kasbon(uuid,timestamptz,uuid,text,jsonb)', 'execute');
END $$;
INSERT INTO public.upah_kasbon (id,tukang_id,tanggal,nominal,updated_at,jenis) VALUES
 ('11111111-2222-4333-8444-555555555551', 'ab6f01b4-11c6-4386-8691-b92eb25d8c52', '2026-11-25', 100000, '2026-11-25T10:00:00.123456Z', 'KASBON'),
 ('11111111-2222-4333-8444-555555555552', 'ab6f01b4-11c6-4386-8691-b92eb25d8c52', '2026-11-25', 200000, '2026-11-25T10:00:00.123456Z', 'PELUNASAN');
SET ROLE service_role;
DO $$ DECLARE
  row_id uuid := '11111111-2222-4333-8444-555555555551';
  event_id uuid := '36176d63-8321-4ea5-916c-9b56f306a70d';
  before_version timestamptz := '2026-11-25T10:00:00.123456Z';
  after_version timestamptz;
  result jsonb;
  totalan_id uuid;
BEGIN
  result := public.bakpau_update_kasbon(row_id, before_version, event_id, 'testkey01', '{"nominal":120000}');
  ASSERT result->>'status' = 'updated';
  after_version := (result->>'updated_at')::timestamptz;
  ASSERT (SELECT nominal = 120000 AND updated_at = after_version FROM public.upah_kasbon WHERE id = row_id);
  ASSERT (SELECT request_data->'before'->>'nominal' = '100000' AND request_data->'after'->>'nominal' = '120000'
    FROM public.bakpau_kasbon_events WHERE kasbon_id = row_id);
  result := public.bakpau_update_kasbon(row_id, before_version, event_id, 'rotatedkey', '{"nominal":120000}');
  ASSERT result->>'status' = 'replayed' AND (result->>'updated_at')::timestamptz = after_version;
  result := public.bakpau_update_kasbon(row_id, before_version, event_id, 'testkey01', '{"nominal":130000}');
  ASSERT result->>'status' = 'conflict';
  result := public.bakpau_update_kasbon(row_id, before_version, gen_random_uuid(), 'testkey01', '{"nominal":130000}');
  ASSERT result->>'status' = 'record_changed';
  result := public.bakpau_update_kasbon('11111111-2222-4333-8444-555555555552', before_version, gen_random_uuid(), 'testkey01', '{"nominal":1}');
  ASSERT result->>'status' = 'not_found';
  INSERT INTO public.upah_totalan (tukang_id,no_totalan,tanggal) VALUES
    ('ab6f01b4-11c6-4386-8691-b92eb25d8c52', 'T-DEMO', '2026-11-25') RETURNING id INTO totalan_id;
  INSERT INTO public.upah_totalan_kasbon (totalan_id,kasbon_id,nominal) VALUES (totalan_id,row_id,120000);
  result := public.bakpau_update_kasbon(row_id, after_version, gen_random_uuid(), 'testkey01', '{"nominal":130000}');
  ASSERT result->>'status' = 'kasbon_linked';
  ASSERT (SELECT nominal = 120000 FROM public.upah_kasbon WHERE id = row_id);
  ASSERT (SELECT nominal = 120000 FROM public.upah_totalan_kasbon WHERE kasbon_id = row_id);
END $$;
RESET ROLE;
