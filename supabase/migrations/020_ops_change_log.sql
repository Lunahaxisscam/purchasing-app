-- Read-only projection of the existing audit history. No writer or history backfill.
REVOKE SELECT ON public.audit_logs FROM authenticated;

CREATE INDEX audit_logs_change_log_order ON public.audit_logs (created_at DESC, id DESC)
  WHERE table_name IN ('projects', 'vendors', 'materials', 'purchase_requests', 'purchases', 'handovers');

CREATE FUNCTION public.rpc_ops_change_log(
  p_role text, p_module text, p_actor uuid, p_from date, p_to date, p_cursor bigint, p_limit integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH modules(module, relation, ref, actions, fields, item_key) AS (VALUES
    ('projects', 'projects', 'code', ARRAY['create','update','close','reopen'],
      ARRAY['code','name','status','customer_id','contract_value'], NULL::text),
    ('vendors', 'vendors', 'name', ARRAY['create','update','disable'], ARRAY['name','is_active'], NULL),
    ('materials', 'materials', 'sku', ARRAY['create','update'], ARRAY['sku','name','unit','category','reference_price'], NULL),
    ('requests', 'purchase_requests', 'request_ref', ARRAY['create','update','cancel'], ARRAY['project_id','vendor_id','status'], 'purchase_request_items'),
    ('receivings', 'purchases', 'purchase_ref', ARRAY['create','void','update_payment_status'],
      ARRAY['project_id','vendor_id','purchase_date','allocation_type','shipping_cost','extra_cost','payment_status','voided_at'], 'items'),
    ('handovers', 'handovers', 'handover_ref', ARRAY['create','confirm'], ARRAY['project_id','confirmed_at'], 'handover_items')
  ), eligible AS NOT MATERIALIZED (
    SELECT a.*, m.module, m.ref, m.fields, m.item_key FROM public.audit_logs a
    JOIN modules m ON m.relation = a.table_name AND a.action = ANY(m.actions)
    WHERE p_role IN ('admin','operator')
      AND a.table_name IN ('projects', 'vendors', 'materials', 'purchase_requests', 'purchases', 'handovers')
      AND (p_role = 'admin' OR NOT (
        a.table_name = 'projects' AND a.action = 'update'
        AND a.before_data->'contract_value' IS DISTINCT FROM a.after_data->'contract_value'
        AND (a.before_data->'code', a.before_data->'name', a.before_data->'status', a.before_data->'customer_id')
          IS NOT DISTINCT FROM (a.after_data->'code', a.after_data->'name', a.after_data->'status', a.after_data->'customer_id')
      ))
  ), boundary AS (
    SELECT created_at, id FROM eligible WHERE id = p_cursor
  ), page AS MATERIALIZED (
    SELECT a.* FROM eligible a
    WHERE (p_module IS NULL OR a.module = p_module)
      AND (p_actor IS NULL OR a.actor_id = p_actor)
      AND (p_from IS NULL OR a.created_at >= (p_from::timestamp AT TIME ZONE 'Asia/Jakarta'))
      AND (p_to IS NULL OR a.created_at < ((p_to + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'))
      AND (p_cursor IS NULL OR (a.created_at, a.id) < (SELECT created_at, id FROM boundary))
    ORDER BY a.created_at DESC, a.id DESC LIMIT least(greatest(p_limit, 1), 100) + 1
  ), visible AS (
    SELECT * FROM page ORDER BY created_at DESC, id DESC LIMIT least(greatest(p_limit, 1), 100)
  ), projected AS (
    SELECT a.id, a.created_at,
      jsonb_build_object('id', a.id::text, 'created_at', a.created_at, 'module', a.module, 'action', a.action,
        'actor', jsonb_build_object('id', a.actor_id, 'label', a.actor_label, 'type', a.actor_type),
        'document', coalesce(
          CASE WHEN jsonb_typeof(a.after_data->a.ref) = 'string' THEN nullif(a.after_data->>a.ref, '') END,
          CASE WHEN jsonb_typeof(a.before_data->a.ref) = 'string' THEN nullif(a.before_data->>a.ref, '') END,
          CASE WHEN a.record_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN a.record_id END),
        'changes', coalesce(diffs.changes, '[]'::jsonb)) AS item
    FROM visible a
    CROSS JOIN LATERAL (
      WITH raw_fields AS (
        SELECT f.key, f.position, a.before_data->f.key AS old, a.after_data->f.key AS new
        FROM unnest(a.fields) WITH ORDINALITY f(key, position)
        WHERE p_role = 'admin' OR f.key <> 'contract_value'
      ), field_values AS (
        -- PostgreSQL emits audit numerics as JSON numbers; keep them as exact decimal text on the wire.
        SELECT key, position,
          CASE WHEN jsonb_typeof(old) IN ('string','number','boolean') THEN old #>> '{}' END AS old,
          CASE WHEN jsonb_typeof(new) IN ('string','number','boolean') THEN new #>> '{}' END AS new
        FROM raw_fields
      ), line_values AS (
        SELECT side, line->>'material_id' AS material_id,
          string_agg(line->>'qty', ', ' ORDER BY (line->>'qty')::numeric) AS qty
        FROM (VALUES ('before', a.before_data->a.item_key), ('after', a.after_data->a.item_key)) snapshot(side, lines)
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(lines) = 'array' THEN lines ELSE '[]'::jsonb END) line
        WHERE line->>'material_id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
          AND line->>'qty' ~ '^[0-9]+(\.[0-9]+)?$'
        GROUP BY side, line->>'material_id'
      ), line_diffs AS (
        SELECT material_id, max(qty) FILTER (WHERE side = 'before') AS old,
          max(qty) FILTER (WHERE side = 'after') AS new
        FROM line_values GROUP BY material_id
      ), changes AS (
        SELECT position, key AS sort_key, jsonb_build_object('field', key, 'before', old, 'after', new) AS delta
        FROM field_values WHERE old IS DISTINCT FROM new
        UNION ALL
        SELECT 100, d.material_id, jsonb_build_object('field', 'qty', 'material_id', d.material_id,
          'material_name', m.name, 'unit', m.unit, 'before', d.old, 'after', d.new)
        FROM line_diffs d LEFT JOIN public.materials m ON m.id = d.material_id::uuid
        WHERE d.old IS DISTINCT FROM d.new
          -- A missing items snapshot on one side of a non-create event is not a deletion.
          AND (a.action = 'create' OR (jsonb_typeof(a.before_data->a.item_key) = 'array'
            AND jsonb_typeof(a.after_data->a.item_key) = 'array'))
      )
      SELECT jsonb_agg(delta ORDER BY position, sort_key) AS changes FROM changes
    ) diffs
  ), accounts AS (
    SELECT DISTINCT ON (actor_id) actor_id, actor_label, actor_type
    FROM eligible ORDER BY actor_id, created_at DESC, id DESC
  )
  SELECT jsonb_build_object(
    'items', coalesce((SELECT jsonb_agg(item ORDER BY created_at DESC, id DESC) FROM projected), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT count(*) FROM page) > least(greatest(p_limit, 1), 100)
      THEN (SELECT id::text FROM visible ORDER BY created_at, id LIMIT 1) END,
    'accounts', coalesce((SELECT jsonb_agg(jsonb_build_object('id', actor_id, 'label', actor_label, 'type', actor_type)
      ORDER BY actor_label, actor_id) FROM accounts), '[]'::jsonb));
$$;

REVOKE ALL ON FUNCTION public.rpc_ops_change_log(text, text, uuid, date, date, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_ops_change_log(text, text, uuid, date, date, bigint, integer) TO service_role;
