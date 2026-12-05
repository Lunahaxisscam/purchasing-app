CREATE SCHEMA purchasing_private;
REVOKE ALL ON SCHEMA purchasing_private FROM PUBLIC;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'operator')),
  full_name text NOT NULL CHECK (btrim(full_name) <> ''),
  is_active boolean NOT NULL DEFAULT true
);

CREATE FUNCTION purchasing_private.active_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT role FROM public.profiles WHERE id = (SELECT auth.uid()) AND is_active;
$$;

CREATE TABLE public.api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  scope text NOT NULL DEFAULT 'full_access' CHECK (scope = 'full_access'),
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX api_tokens_one_active ON public.api_tokens (scope) WHERE revoked_at IS NULL;

CREATE TABLE public.idempotency_keys (
  actor_type text NOT NULL CHECK (actor_type IN ('human', 'ai_agent')),
  actor_id uuid NOT NULL,
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 255),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response_status integer CHECK (response_status BETWEEN 200 AND 599),
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_type, actor_id, request_key),
  CHECK ((response_status IS NULL) = (response_body IS NULL))
);

-- Actor and record IDs are historical identifiers, not cascading foreign keys.
CREATE TABLE public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_type text NOT NULL CHECK (actor_type IN ('human', 'ai_agent')),
  actor_id uuid NOT NULL,
  actor_label text NOT NULL CHECK (btrim(actor_label) <> ''),
  action text NOT NULL CHECK (btrim(action) <> ''),
  table_name text NOT NULL CHECK (btrim(table_name) <> ''),
  record_id text NOT NULL CHECK (btrim(record_id) <> ''),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_record_history ON public.audit_logs (table_name, record_id, created_at DESC);

-- A NULL response_status is IN_PROGRESS. Only an expired claim for the same request can be reused.
CREATE FUNCTION purchasing_private.begin_write(
  actor_type text, actor_id uuid, actor_label text, request_key text,
  operation text, payload jsonb, admin_only boolean DEFAULT false, human_only boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  claim public.idempotency_keys%ROWTYPE;
  fingerprint text := payload->>'request_hash';
BEGIN
  IF nullif(btrim(actor_label), '') IS NULL OR nullif(btrim(request_key), '') IS NULL THEN
    RAISE EXCEPTION 'Actor label and idempotency key are required' USING ERRCODE = '22023';
  END IF;
  -- The trusted API hashes method, path, query and body; SQL callers may omit that metadata.
  IF fingerprint IS NULL THEN
    fingerprint := encode(sha256(convert_to(jsonb_build_array(operation, payload - 'request_hash')::text, 'UTF8')), 'hex');
  ELSIF fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'request_hash must be a lowercase SHA-256 hex digest' USING ERRCODE = '22023';
  END IF;
  IF actor_type = 'human' THEN
    PERFORM 1 FROM public.profiles WHERE id = actor_id AND is_active
      AND (NOT admin_only OR role = 'admin') FOR SHARE;
  ELSIF actor_type = 'ai_agent' AND NOT human_only THEN
    PERFORM 1 FROM public.api_tokens WHERE id = actor_id AND revoked_at IS NULL FOR SHARE;
  ELSE
    RAISE EXCEPTION 'Actor not allowed for this operation' USING ERRCODE = '42501';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actor not allowed for this operation' USING ERRCODE = '42501'; END IF;

  INSERT INTO public.idempotency_keys (actor_type, actor_id, request_key, request_hash)
  VALUES (actor_type, actor_id, request_key, fingerprint) ON CONFLICT ON CONSTRAINT idempotency_keys_pkey DO NOTHING;
  IF FOUND THEN RETURN NULL; END IF;

  SELECT * INTO STRICT claim FROM public.idempotency_keys k
  WHERE (k.actor_type, k.actor_id, k.request_key) = ($1, $2, $4) FOR UPDATE;
  IF claim.request_hash <> fingerprint THEN
    RAISE EXCEPTION 'Idempotency key belongs to a different request' USING ERRCODE = '23505';
  ELSIF claim.response_status IS NOT NULL THEN
    RETURN claim.response_body;
  ELSIF claim.updated_at > clock_timestamp() - interval '2 minutes' THEN
    RAISE EXCEPTION 'Idempotency request is still in progress' USING ERRCODE = '55P03';
  END IF;
  UPDATE public.idempotency_keys k SET updated_at = clock_timestamp()
  WHERE (k.actor_type, k.actor_id, k.request_key) = ($1, $2, $4);
  RETURN NULL;
END;
$$;

CREATE FUNCTION purchasing_private.finish_write(
  actor_type text, actor_id uuid, actor_label text, request_key text,
  action text, table_name text, record_id uuid, before_data jsonb, after_data jsonb, response jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  INSERT INTO public.audit_logs (actor_type, actor_id, actor_label, action, table_name, record_id, before_data, after_data)
  VALUES ($1, $2, $3, $5, $6, $7::text, $8, $9);
  UPDATE public.idempotency_keys k SET response_status = 200, response_body = $10, updated_at = clock_timestamp()
  WHERE (k.actor_type, k.actor_id, k.request_key) = ($1, $2, $4) AND k.response_status IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Idempotency claim not held' USING ERRCODE = '55000'; END IF;
  RETURN response;
END;
$$;

CREATE FUNCTION public.rpc_rotate_api_token(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  token_row public.api_tokens%ROWTYPE;
  secret text;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'rotate_api_token', p_payload, true, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  -- Also serializes the first issuance, where there is no active row to lock yet.
  PERFORM pg_advisory_xact_lock(21702, 1);
  UPDATE public.api_tokens t SET revoked_at = clock_timestamp() WHERE t.revoked_at IS NULL
    RETURNING jsonb_build_object('id', t.id, 'name', t.name, 'revoked_at', t.revoked_at) INTO previous;
  secret := 'bakpau_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO public.api_tokens (token_hash, name, created_by)
  VALUES (encode(sha256(convert_to(secret, 'UTF8')), 'hex'), p_payload->>'name', p_actor_id)
  RETURNING * INTO token_row;
  result := to_jsonb(token_row) - 'token_hash';
  PERFORM purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'rotate', 'api_tokens', token_row.id, previous, result, result);
  RETURN result || jsonb_build_object('token', secret);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_rotate_api_token(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rpc_revoke_api_token(
  p_actor_type text, p_actor_id uuid, p_actor_label text, p_request_key text, p_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result jsonb;
  previous jsonb;
  token_row public.api_tokens%ROWTYPE;
BEGIN
  result := purchasing_private.begin_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'revoke_api_token', p_payload, true, true);
  IF result IS NOT NULL THEN RETURN result; END IF;

  PERFORM pg_advisory_xact_lock(21702, 1); -- Serialize with rotation.
  SELECT * INTO STRICT token_row FROM public.api_tokens WHERE id = (p_payload->>'token_id')::uuid FOR UPDATE;
  previous := to_jsonb(token_row) - 'token_hash';
  IF token_row.revoked_at IS NULL THEN
    UPDATE public.api_tokens SET revoked_at = clock_timestamp()
    WHERE id = token_row.id RETURNING * INTO token_row;
  END IF;
  result := to_jsonb(token_row) - 'token_hash';
  RETURN purchasing_private.finish_write(p_actor_type, p_actor_id, p_actor_label, p_request_key,
    'revoke', 'api_tokens', token_row.id, previous, result, result);
END;
$$;
REVOKE ALL ON FUNCTION public.rpc_revoke_api_token(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
