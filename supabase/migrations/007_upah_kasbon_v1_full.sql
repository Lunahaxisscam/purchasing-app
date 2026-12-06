-- Advances and settlements share the Finance ledger. Unattributed settlements
-- consume advances in ledger order; totalan deductions target a specific advance.
ALTER TABLE public.kasbon_entries
  ADD COLUMN ledger_order bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN advance_id uuid REFERENCES public.kasbon_entries(id),
  ADD CHECK (advance_id IS NULL OR entry_type = 'POTONGAN');
CREATE INDEX kasbon_entries_advance ON public.kasbon_entries (advance_id) WHERE advance_id IS NOT NULL;

CREATE FUNCTION purchasing_private.kasbon_remaining(p_worker uuid)
RETURNS TABLE (advance_id uuid, remaining numeric) LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH entries AS MATERIALIZED (
    SELECT e.id, e.ledger_order, e.entry_type, e.amount, e.advance_id
    FROM public.kasbon_entries e WHERE e.worker_id = p_worker
  ), targeted AS (
    SELECT e.advance_id, sum(e.amount) AS paid FROM entries e WHERE e.advance_id IS NOT NULL GROUP BY e.advance_id
  ), general AS (
    SELECT coalesce(sum(e.amount), 0) AS paid FROM entries e WHERE e.entry_type <> 'KASBON' AND e.advance_id IS NULL
  ), advances AS (
    SELECT e.id, e.ledger_order, e.amount - coalesce(t.paid, 0) AS outstanding
    FROM entries e LEFT JOIN targeted t ON t.advance_id = e.id WHERE e.entry_type = 'KASBON'
  )
  SELECT a.id, greatest(0, a.outstanding - greatest(0, g.paid - coalesce(
    sum(a.outstanding) OVER (ORDER BY a.ledger_order ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))
  FROM advances a CROSS JOIN general g;
$$;
REVOKE ALL ON FUNCTION purchasing_private.kasbon_remaining(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION purchasing_private.kasbon_remaining(uuid) TO service_role;

ALTER TABLE public.workers
  ADD COLUMN IF NOT EXISTS code text,
  ADD COLUMN IF NOT EXISTS unit text,
  ADD COLUMN IF NOT EXISTS legacy_v1_id uuid;
CREATE UNIQUE INDEX workers_upah_code ON public.workers (lower(code)) WHERE code IS NOT NULL;
CREATE UNIQUE INDEX workers_upah_legacy_id ON public.workers (legacy_v1_id) WHERE legacy_v1_id IS NOT NULL;

CREATE TABLE public.upah_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  project_name text NOT NULL CHECK (btrim(project_name) <> ''),
  project_id uuid REFERENCES public.projects(id),
  status text NOT NULL DEFAULT 'ON_GOING' CHECK (status IN ('ON_GOING', 'SELESAI')),
  arsip_manual boolean,
  total_manual numeric CHECK (total_manual > '-Infinity'::numeric AND total_manual < 'Infinity'::numeric),
  sort_order integer NOT NULL DEFAULT 0,
  legacy_v1_id uuid UNIQUE,
  legacy_project_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX upah_projects_worker ON public.upah_projects (worker_id, sort_order, id);

CREATE TABLE public.upah_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  upah_project_id uuid NOT NULL REFERENCES public.upah_projects(id),
  pekerjaan text NOT NULL CHECK (btrim(pekerjaan) <> ''),
  ukuran numeric NOT NULL CHECK (ukuran >= 0 AND ukuran < 'Infinity'::numeric),
  satuan text,
  harga_satuan numeric NOT NULL CHECK (harga_satuan >= 0 AND harga_satuan < 'Infinity'::numeric),
  nominal numeric NOT NULL CHECK (nominal > '-Infinity'::numeric AND nominal < 'Infinity'::numeric),
  catatan text,
  sort_order integer NOT NULL DEFAULT 0,
  legacy_v1_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX upah_items_project ON public.upah_items (upah_project_id, sort_order, id);

CREATE TABLE public.upah_kasbon_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  tanggal date NOT NULL,
  jenis text NOT NULL CHECK (jenis IN ('KASBON', 'PELUNASAN')),
  uraian text NOT NULL,
  metode text,
  nominal numeric NOT NULL CHECK (nominal > 0 AND nominal < 'Infinity'::numeric),
  bukti text,
  sort_order integer NOT NULL DEFAULT 0,
  is_legacy_pelunasan boolean NOT NULL DEFAULT false,
  kasbon_entry_id uuid UNIQUE REFERENCES public.kasbon_entries(id),
  legacy_v1_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT is_legacy_pelunasan OR (jenis = 'PELUNASAN' AND legacy_v1_id IS NOT NULL))
);
CREATE INDEX upah_kasbon_records_worker ON public.upah_kasbon_records (worker_id, tanggal, id);

CREATE TABLE public.upah_totalan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  nomor text NOT NULL CHECK (btrim(nomor) <> ''),
  seq integer NOT NULL CHECK (seq > 0),
  tanggal date NOT NULL,
  status text NOT NULL DEFAULT 'Draf' CHECK (btrim(status) <> ''),
  is_final boolean NOT NULL DEFAULT false,
  bruto numeric NOT NULL DEFAULT 0,
  potongan numeric NOT NULL DEFAULT 0 CHECK (potongan >= 0 AND potongan < 'Infinity'::numeric),
  bersih numeric NOT NULL DEFAULT 0,
  bayar_aktual numeric NOT NULL DEFAULT 0 CHECK (bayar_aktual >= 0 AND bayar_aktual < 'Infinity'::numeric),
  saldo numeric NOT NULL DEFAULT 0,
  opening_adjustment numeric NOT NULL DEFAULT 0,
  carried_residual numeric NOT NULL DEFAULT 0,
  residual_before_carry numeric NOT NULL DEFAULT 0,
  is_legacy_history boolean NOT NULL DEFAULT false,
  legacy_v1_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (worker_id, seq),
  UNIQUE (worker_id, nomor),
  CHECK (is_legacy_history = (legacy_v1_id IS NOT NULL))
);

CREATE TABLE public.upah_totalan_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  totalan_id uuid NOT NULL REFERENCES public.upah_totalan(id),
  upah_project_id uuid UNIQUE REFERENCES public.upah_projects(id),
  nama_snapshot text NOT NULL,
  nominal_snapshot numeric NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
);
CREATE INDEX upah_totalan_projects_header ON public.upah_totalan_projects (totalan_id, sort_order, id);

CREATE TABLE public.upah_totalan_kasbon (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  totalan_id uuid NOT NULL REFERENCES public.upah_totalan(id),
  kasbon_record_id uuid UNIQUE REFERENCES public.upah_kasbon_records(id),
  nominal_snapshot numeric NOT NULL CHECK (nominal_snapshot > 0 AND nominal_snapshot < 'Infinity'::numeric)
);
CREATE INDEX upah_totalan_kasbon_header ON public.upah_totalan_kasbon (totalan_id, id);

CREATE TABLE public.upah_penyesuaian (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id uuid NOT NULL REFERENCES public.workers(id),
  source_totalan_id uuid NOT NULL REFERENCES public.upah_totalan(id),
  destination_totalan_id uuid REFERENCES public.upah_totalan(id),
  tipe text NOT NULL CHECK (btrim(tipe) <> ''),
  nominal numeric NOT NULL CHECK (nominal <> 0 AND nominal > '-Infinity'::numeric AND nominal < 'Infinity'::numeric),
  alasan text NOT NULL CHECK (btrim(alasan) <> ''),
  actor text NOT NULL,
  tanggal date NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONSUMED', 'REVERSED')),
  consumed_at timestamptz,
  reversed_at timestamptz,
  reversed_by text,
  legacy_v1_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (destination_totalan_id IS DISTINCT FROM source_totalan_id)
);
CREATE INDEX upah_penyesuaian_active ON public.upah_penyesuaian (worker_id, source_totalan_id) WHERE status = 'ACTIVE';

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['upah_projects', 'upah_items', 'upah_kasbon_records',
    'upah_totalan', 'upah_totalan_projects', 'upah_totalan_kasbon', 'upah_penyesuaian'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated, service_role', relation);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', relation);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', relation);
    IF relation <> 'upah_penyesuaian' THEN
      EXECUTE format('GRANT INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', relation);
    END IF;
    EXECUTE format('CREATE POLICY admin_read ON public.%I FOR SELECT TO authenticated
      USING ((SELECT purchasing_private.active_role()) = ''admin'')', relation);
  END LOOP;
END;
$$;

-- Service writes may prepare drafts; only definer RPCs and migration owners may write final/legacy headers.
CREATE FUNCTION purchasing_private.guard_upah_totalan_header()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND (OLD.is_final OR OLD.is_legacy_history) THEN
    RAISE EXCEPTION 'Final or legacy totalan cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF TG_OP <> 'DELETE' AND current_user = 'service_role' AND (NEW.is_final OR NEW.is_legacy_history) THEN
    RAISE EXCEPTION 'Use the finalization RPC' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_upah_totalan_header BEFORE INSERT OR UPDATE OR DELETE ON public.upah_totalan
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_totalan_header();

-- Serialize item writes against finalization via the same parent lock; keep finalized source rows immutable.
CREATE FUNCTION purchasing_private.guard_upah_source()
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
CREATE TRIGGER guard_upah_project BEFORE UPDATE OR DELETE ON public.upah_projects
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_source();
CREATE TRIGGER guard_upah_item BEFORE INSERT OR UPDATE OR DELETE ON public.upah_items
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_source();
CREATE TRIGGER guard_upah_kasbon BEFORE UPDATE OR DELETE ON public.upah_kasbon_records
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_source();

-- The native book creates the ledger event in the same transaction. Imported
-- rows instead link to the existing freeze advances and preserve history.
CREATE FUNCTION purchasing_private.link_upah_kasbon()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE balance numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.kasbon_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'Posted kasbon cannot be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF (NEW.kasbon_entry_id, NEW.legacy_v1_id, NEW.is_legacy_pelunasan)
      IS DISTINCT FROM (OLD.kasbon_entry_id, OLD.legacy_v1_id, OLD.is_legacy_pelunasan)
      OR (OLD.kasbon_entry_id IS NOT NULL AND (NEW.worker_id, NEW.jenis, NEW.nominal, NEW.tanggal)
        IS DISTINCT FROM (OLD.worker_id, OLD.jenis, OLD.nominal, OLD.tanggal)) THEN
      RAISE EXCEPTION 'Posted kasbon ledger fields cannot be changed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.legacy_v1_id IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.workers WHERE id = NEW.worker_id AND (is_active OR NEW.jenis = 'PELUNASAN') FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Worker missing or inactive' USING ERRCODE = '23514'; END IF;
  IF NEW.jenis = 'PELUNASAN' THEN
    SELECT coalesce(sum(r.remaining), 0) INTO balance FROM purchasing_private.kasbon_remaining(NEW.worker_id) r;
    IF NEW.nominal > balance THEN
      RAISE EXCEPTION 'Deduction or repayment exceeds outstanding worker advance' USING ERRCODE = '23514';
    END IF;
  END IF;
  INSERT INTO public.kasbon_entries (worker_id, entry_date, entry_type, amount, notes)
  VALUES (NEW.worker_id, NEW.tanggal, NEW.jenis, NEW.nominal, NEW.uraian) RETURNING id INTO NEW.kasbon_entry_id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION purchasing_private.link_upah_kasbon() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER link_upah_kasbon BEFORE INSERT OR UPDATE OR DELETE ON public.upah_kasbon_records
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.link_upah_kasbon();
-- Service clients cannot supply a historical identity or a ledger link on INSERT.
REVOKE INSERT ON public.upah_kasbon_records FROM service_role;
GRANT INSERT (id, worker_id, tanggal, jenis, uraian, metode, nominal, bukti, sort_order)
  ON public.upah_kasbon_records TO service_role;

CREATE FUNCTION purchasing_private.guard_upah_snapshot()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  old_id uuid;
  new_id uuid;
  header record;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_id := OLD.totalan_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_id := NEW.totalan_id; END IF;
  FOR header IN SELECT is_final, is_legacy_history FROM public.upah_totalan
    WHERE id IN (old_id, new_id) ORDER BY id FOR UPDATE
  LOOP
    -- The importer inserts historical snapshots after their header, never rewrites them.
    IF header.is_final AND NOT (header.is_legacy_history AND TG_OP = 'INSERT' AND current_user <> 'service_role') THEN
      RAISE EXCEPTION 'Final totalan snapshots cannot be changed' USING ERRCODE = '23514';
    END IF;
    IF header.is_legacy_history AND current_user = 'service_role' THEN
      RAISE EXCEPTION 'Legacy totalan snapshots cannot be changed' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_upah_totalan_projects BEFORE INSERT OR UPDATE OR DELETE ON public.upah_totalan_projects
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_snapshot();
CREATE TRIGGER guard_upah_totalan_kasbon BEFORE INSERT OR UPDATE OR DELETE ON public.upah_totalan_kasbon
  FOR EACH ROW EXECUTE FUNCTION purchasing_private.guard_upah_snapshot();

REVOKE ALL ON FUNCTION purchasing_private.guard_upah_totalan_header(), purchasing_private.guard_upah_source(),
  purchasing_private.guard_upah_snapshot() FROM PUBLIC, anon, authenticated, service_role;

-- Finalize an existing native draft using explicit selections. All amounts except the
-- recorded draft payment are computed from locked source rows, not from the caller.
CREATE FUNCTION public.rpc_finalize_upah_totalan(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  header public.upah_totalan%ROWTYPE;
  before_header jsonb;
  draft_id uuid := (p_payload->>'totalan_id')::uuid;
  worker uuid;
  project_ids uuid[];
  kasbon_ids uuid[];
  carry_reason text := nullif(btrim(p_payload->>'carry_reason'), '');
  gross numeric;
  deductions numeric;
  opening numeric;
  net numeric;
  residual numeric;
  payroll_ids uuid[];
  deduction_ids uuid[];
  adjustment_ids uuid[];
  carry_id uuid;
  now_at timestamptz := transaction_timestamp();
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'finalize_upah_totalan', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  SELECT coalesce(array_agg(value::uuid), ARRAY[]::uuid[]) INTO project_ids
    FROM jsonb_array_elements_text(p_payload->'project_ids');
  SELECT coalesce(array_agg(value::uuid), ARRAY[]::uuid[]) INTO kasbon_ids
    FROM jsonb_array_elements_text(p_payload->'kasbon_ids');
  IF cardinality(project_ids) = 0
    OR cardinality(project_ids) <> (SELECT count(DISTINCT id) FROM unnest(project_ids) AS q(id))
    OR cardinality(kasbon_ids) <> (SELECT count(DISTINCT id) FROM unnest(kasbon_ids) AS q(id)) THEN
    RAISE EXCEPTION 'Select at least one project; project and kasbon IDs must be unique and non-null' USING ERRCODE = '22023';
  END IF;

  SELECT worker_id INTO worker FROM public.upah_totalan WHERE id = draft_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Totalan draft not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM 1 FROM public.workers WHERE id = worker FOR NO KEY UPDATE;
  SELECT * INTO header FROM public.upah_totalan WHERE id = draft_id FOR UPDATE;
  IF NOT FOUND OR header.worker_id <> worker OR header.is_final OR header.is_legacy_history THEN
    RAISE EXCEPTION 'Only a native, unfinalized draft may be finalized' USING ERRCODE = '23514';
  END IF;
  before_header := to_jsonb(header);

  PERFORM 1 FROM public.upah_projects p WHERE p.id = ANY(project_ids) AND p.worker_id = worker
    AND (p.status = 'SELESAI' OR p.legacy_v1_id IS NOT NULL) AND p.arsip_manual IS DISTINCT FROM true
    ORDER BY p.id FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM public.upah_projects p WHERE p.id = ANY(project_ids) AND p.worker_id = worker
    AND (p.status = 'SELESAI' OR p.legacy_v1_id IS NOT NULL) AND p.arsip_manual IS DISTINCT FROM true) <> cardinality(project_ids)
    OR EXISTS (SELECT 1 FROM public.upah_totalan_projects WHERE upah_project_id = ANY(project_ids) AND totalan_id <> draft_id) THEN
    RAISE EXCEPTION 'Project is unavailable: wrong worker, incomplete, archived, or already selected' USING ERRCODE = '23514';
  END IF;
  PERFORM 1 FROM public.upah_kasbon_records k WHERE k.id = ANY(kasbon_ids) AND k.worker_id = worker
    AND k.jenis = 'KASBON' AND k.tanggal <= header.tanggal ORDER BY k.id FOR NO KEY UPDATE;
  IF (SELECT count(*) FROM public.upah_kasbon_records k WHERE k.id = ANY(kasbon_ids) AND k.worker_id = worker
    AND k.jenis = 'KASBON' AND k.tanggal <= header.tanggal) <> cardinality(kasbon_ids)
    OR EXISTS (SELECT 1 FROM public.upah_totalan_kasbon WHERE kasbon_record_id = ANY(kasbon_ids) AND totalan_id <> draft_id) THEN
    RAISE EXCEPTION 'Kasbon is unavailable: wrong worker, wrong type, future date, or already selected' USING ERRCODE = '23514';
  END IF;

  -- Lock every linked master (including imported projects) before testing status.
  PERFORM 1 FROM public.projects m WHERE m.id IN (SELECT p.project_id FROM public.upah_projects p
    WHERE p.id = ANY(project_ids)) ORDER BY m.id FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.upah_projects p JOIN public.projects m ON m.id = p.project_id
    WHERE p.id = ANY(project_ids) AND m.status = 'DONE') THEN
    RAISE EXCEPTION 'Project is DONE' USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.upah_totalan_projects WHERE totalan_id = draft_id;
  DELETE FROM public.upah_totalan_kasbon WHERE totalan_id = draft_id;
  WITH snapshots AS (
    INSERT INTO public.upah_totalan_projects (totalan_id, upah_project_id, nama_snapshot, nominal_snapshot, sort_order)
    SELECT draft_id, p.id, p.project_name,
      coalesce(p.total_manual, (SELECT sum(i.nominal) FROM public.upah_items i WHERE i.upah_project_id = p.id), 0),
      (q.position - 1)::integer
    FROM unnest(project_ids) WITH ORDINALITY AS q(id, position) JOIN public.upah_projects p USING (id)
    RETURNING nominal_snapshot
  ) SELECT sum(nominal_snapshot) INTO gross FROM snapshots;
  WITH snapshots AS (
    INSERT INTO public.upah_totalan_kasbon (totalan_id, kasbon_record_id, nominal_snapshot)
    SELECT draft_id, id, nominal FROM public.upah_kasbon_records WHERE id = ANY(kasbon_ids)
    RETURNING nominal_snapshot
  ) SELECT coalesce(sum(nominal_snapshot), 0) INTO deductions FROM snapshots;

  IF EXISTS (SELECT 1 FROM public.upah_totalan_kasbon s
    JOIN public.upah_kasbon_records k ON k.id = s.kasbon_record_id
    LEFT JOIN purchasing_private.kasbon_remaining(worker) r ON r.advance_id = k.kasbon_entry_id
    WHERE s.totalan_id = draft_id AND s.nominal_snapshot > coalesce(r.remaining, 0)) THEN
    RAISE EXCEPTION 'Deduction or repayment exceeds outstanding worker advance' USING ERRCODE = '23514';
  END IF;
  WITH posted AS (
    INSERT INTO public.kasbon_entries (worker_id, entry_date, entry_type, amount, notes, advance_id)
    SELECT worker, header.tanggal, 'POTONGAN', s.nominal_snapshot, 'Totalan ' || header.nomor || ' (' || draft_id || ')', k.kasbon_entry_id
    FROM public.upah_totalan_kasbon s JOIN public.upah_kasbon_records k ON k.id = s.kasbon_record_id
    WHERE s.totalan_id = draft_id RETURNING id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO deduction_ids FROM posted;

  WITH consumed AS (
    UPDATE public.upah_penyesuaian a SET status = 'CONSUMED', destination_totalan_id = draft_id,
      consumed_at = now_at, updated_at = now_at
    FROM public.upah_totalan source WHERE source.id = a.source_totalan_id AND source.worker_id = worker
      AND source.seq < header.seq AND source.is_final AND a.worker_id = worker AND a.status = 'ACTIVE'
    RETURNING a.id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO adjustment_ids FROM consumed;
  -- A draft may already hold an explicitly consumed adjustment; count it only once.
  SELECT coalesce(sum(nominal), 0) INTO opening FROM public.upah_penyesuaian
    WHERE worker_id = worker AND destination_totalan_id = draft_id AND status = 'CONSUMED';
  net := gross - deductions + opening;
  residual := net - header.bayar_aktual;
  IF residual <> 0 AND carry_reason IS NULL THEN
    RAISE EXCEPTION 'Outstanding totalan residual requires a carry reason' USING ERRCODE = '23514';
  END IF;
  IF residual <> 0 THEN
    INSERT INTO public.upah_penyesuaian (worker_id, source_totalan_id, tipe, nominal, alasan, actor, tanggal, idempotency_key)
    VALUES (worker, draft_id, 'CARRY_TOTALAN', residual, carry_reason, p_actor_label, header.tanggal, 'finalize:' || draft_id)
    RETURNING id INTO carry_id;
  END IF;

  -- Historical totalans cannot reach this write; every native finalization posts gross wages.
  IF EXISTS (SELECT 1 FROM public.upah_totalan_projects s JOIN public.upah_projects p ON p.id = s.upah_project_id
    WHERE s.totalan_id = draft_id AND p.project_id IS NOT NULL AND s.nominal_snapshot < 0) THEN
    RAISE EXCEPTION 'Negative gross wages cannot be posted to Finance' USING ERRCODE = '23514';
  END IF;
  WITH posted AS (
    INSERT INTO public.upah_entries (project_id, worker_id, work_date, wage_type, amount, notes)
    SELECT p.project_id, worker, header.tanggal, 'BORONGAN', s.nominal_snapshot,
      'Totalan ' || header.nomor || ' (' || draft_id || ')'
    FROM public.upah_totalan_projects s JOIN public.upah_projects p ON p.id = s.upah_project_id
    WHERE s.totalan_id = draft_id AND p.project_id IS NOT NULL AND s.nominal_snapshot > 0
    RETURNING id
  ) SELECT coalesce(array_agg(id ORDER BY id), ARRAY[]::uuid[]) INTO payroll_ids FROM posted;

  UPDATE public.upah_totalan SET is_final = true, status = 'Lunas', bruto = gross, potongan = deductions,
    bersih = net, saldo = 0, opening_adjustment = opening, carried_residual = residual,
    residual_before_carry = residual, updated_at = now_at WHERE id = draft_id RETURNING * INTO header;
  result := to_jsonb(header) || jsonb_build_object('upah_entry_ids', payroll_ids, 'carry_id', carry_id,
    'project_ids', project_ids, 'kasbon_ids', kasbon_ids, 'kasbon_entry_ids', deduction_ids,
    'consumed_adjustment_ids', adjustment_ids);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'finalize', 'upah_totalan', draft_id, before_header, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_finalize_upah_totalan(text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_finalize_upah_totalan(text, uuid, text, text, jsonb) TO service_role;

CREATE FUNCTION public.rpc_write_upah_penyesuaian(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  adjustment public.upah_penyesuaian%ROWTYPE;
  source public.upah_totalan%ROWTYPE;
  adjustment_id uuid := (p_payload->>'id')::uuid;
  worker uuid;
  operation text := p_payload->>'action';
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'write_upah_penyesuaian', p_payload, true);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF operation = 'create' THEN
    SELECT * INTO source FROM public.upah_totalan WHERE id = (p_payload->>'source_totalan_id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Source totalan not found' USING ERRCODE = 'P0002'; END IF;
    PERFORM 1 FROM public.workers WHERE id = source.worker_id FOR NO KEY UPDATE;
    IF NOT source.is_final OR (p_payload->>'worker_id' IS NOT NULL AND (p_payload->>'worker_id')::uuid <> source.worker_id) THEN
      RAISE EXCEPTION 'Adjustment requires a final totalan for the same worker' USING ERRCODE = '23514';
    END IF;
    adjustment_id := gen_random_uuid();
    INSERT INTO public.upah_penyesuaian (id, worker_id, source_totalan_id, tipe, nominal, alasan, actor, tanggal, idempotency_key)
    VALUES (adjustment_id, source.worker_id, source.id, p_payload->>'tipe', (p_payload->>'nominal')::numeric,
      p_payload->>'alasan', p_actor_label, coalesce((p_payload->>'tanggal')::date, source.tanggal), 'api:' || adjustment_id)
    RETURNING * INTO adjustment;
  ELSIF operation = 'reverse' THEN
    SELECT worker_id INTO worker FROM public.upah_penyesuaian WHERE id = adjustment_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Adjustment not found' USING ERRCODE = 'P0002'; END IF;
    PERFORM 1 FROM public.workers WHERE id = worker FOR NO KEY UPDATE;
    SELECT * INTO adjustment FROM public.upah_penyesuaian WHERE id = adjustment_id FOR UPDATE;
    previous := to_jsonb(adjustment);
    IF adjustment.status = 'ACTIVE' THEN
      UPDATE public.upah_penyesuaian SET status = 'REVERSED', reversed_at = transaction_timestamp(),
        reversed_by = p_actor_label, updated_at = transaction_timestamp() WHERE id = adjustment_id RETURNING * INTO adjustment;
    ELSIF adjustment.status <> 'REVERSED' THEN
      RAISE EXCEPTION 'Only active adjustments may be reversed' USING ERRCODE = '23514';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid adjustment action' USING ERRCODE = '22023';
  END IF;
  result := to_jsonb(adjustment);
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    operation, 'upah_penyesuaian', adjustment.id, previous, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_write_upah_penyesuaian(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rpc_write_upah_penyesuaian(text, uuid, text, text, jsonb) TO service_role;
