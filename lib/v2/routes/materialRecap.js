import { ApiError, withApi } from '../index.js'
import { pageBounds } from '../pagination.js'
import { withDatabaseTransaction } from '../postgres.js'
import { idValue } from '../validate.js'

const roles = ['admin', 'operator']
const unavailable = () => new ApiError(503, 'MATERIAL_RECAP_UNAVAILABLE', 'Rekap material proyek tidak dapat dimuat.')

const listSql = `
  WITH page AS (
    SELECT id, code, name, status FROM public.projects
    ORDER BY (status = 'ACTIVE') DESC, name, id LIMIT $1 OFFSET $2
  )
  SELECT p.*,
    (SELECT count(*)::int FROM public.purchase_request_items i
      JOIN public.purchase_requests r ON r.id = i.purchase_request_id WHERE r.project_id = p.id) AS pr_item_count,
    (SELECT count(*)::int FROM public.purchases n WHERE n.project_id = p.id) AS purchase_count,
    (SELECT count(*)::int FROM public.handovers h WHERE h.project_id = p.id) AS handover_count
  FROM page p ORDER BY (status = 'ACTIVE') DESC, name, id`

const detailSql = `
  WITH project AS (
    SELECT id, code, name, status FROM public.projects WHERE id = $1
  ), requests AS (
    SELECT r.id, r.request_ref, r.status, r.created_at, r.notes, r.vendor_id, v.name AS supplier,
      NOT EXISTS (SELECT 1 FROM public.purchases p WHERE p.purchase_request_id = r.id) AS unlinked
    FROM public.purchase_requests r JOIN project p ON p.id = r.project_id
    LEFT JOIN public.vendors v ON v.id = r.vendor_id
  ), notes AS (
    SELECT p.id, p.purchase_ref, p.purchase_date, p.purchase_request_id, r.request_ref,
      p.vendor_id, v.name AS supplier, p.finalized_at, p.voided_at, p.notes,
      p.shipping_cost, p.extra_cost
    FROM public.purchases p JOIN project j ON j.id = p.project_id
    JOIN public.vendors v ON v.id = p.vendor_id
    LEFT JOIN requests r ON r.id = p.purchase_request_id
  ), lines AS (
    SELECT i.id, i.purchase_id, i.material_id, m.name AS material_name, m.unit, i.qty, i.unit_price
    FROM public.purchase_items i JOIN notes n ON n.id = i.purchase_id
    JOIN public.materials m ON m.id = i.material_id
  ), deliveries AS (
    SELECT h.id, h.handover_ref, h.created_at, h.confirmed_at, h.recipient_name, h.notes
    FROM public.handovers h JOIN project p ON p.id = h.project_id
  ), supplied AS (
    SELECT hi.handover_id, hi.project_purchase_item_id, sum(hi.qty) AS qty, h.confirmed_at
    FROM public.handover_items hi JOIN deliveries h ON h.id = hi.handover_id
    JOIN lines i ON i.id = hi.project_purchase_item_id
    WHERE h.confirmed_at IS NOT NULL AND hi.material_id = i.material_id
    GROUP BY hi.handover_id, hi.project_purchase_item_id, h.confirmed_at
  )
  SELECT p.*,
    coalesce((SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object('items', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'material_id', i.material_id,
        'material_name', m.name, 'unit', m.unit, 'notes', i.notes, 'qty_requested', i.qty::text,
        'qty_remaining', greatest(i.qty - progress.qty, 0)::text,
        'qty_purchased', progress.qty::text, 'estimated_total', (i.qty * m.reference_price)::text) ORDER BY i.id), '[]'::jsonb)
      FROM public.purchase_request_items i JOIN public.materials m ON m.id = i.material_id
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(pi.qty), 0) AS qty
        FROM public.purchase_items pi JOIN public.purchases x ON x.id = pi.purchase_id
        WHERE pi.purchase_request_item_id = i.id AND x.finalized_at IS NOT NULL AND x.voided_at IS NULL
      ) progress WHERE i.purchase_request_id = r.id
    )) ORDER BY r.created_at DESC, r.id DESC) FROM requests r), '[]'::jsonb) AS requests,
    coalesce((SELECT jsonb_agg((to_jsonb(n) - 'shipping_cost' - 'extra_cost') || jsonb_build_object(
      'total_amount', (n.shipping_cost + n.extra_cost + items.subtotal)::text, 'items', items.rows)
      ORDER BY n.purchase_date DESC, n.id DESC)
      FROM notes n CROSS JOIN LATERAL (
        SELECT coalesce(sum(i.qty * i.unit_price), 0) AS subtotal,
          coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'material_id', i.material_id, 'material_name', i.material_name,
            'unit', i.unit, 'qty_purchased', i.qty::text, 'qty_received', received.qty::text,
            'qty_remaining', greatest(i.qty - received.qty, 0)::text) ORDER BY i.id), '[]'::jsonb) AS rows
        FROM lines i CROSS JOIN LATERAL (
          SELECT coalesce(sum(s.qty), 0) AS qty FROM supplied s WHERE s.project_purchase_item_id = i.id
        ) received WHERE i.purchase_id = n.id
      ) items), '[]'::jsonb) AS purchases,
    coalesce((SELECT jsonb_agg(to_jsonb(h) || jsonb_build_object('items', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id', hi.id, 'material_id', hi.material_id, 'material_name', m.name, 'unit', m.unit,
        'purchase_id', n.id, 'purchase_ref', n.purchase_ref, 'qty_handoff', hi.qty::text,
        'qty_purchased', i.qty::text, 'qty_received', CASE WHEN i.id IS NOT NULL THEN received.qty::text END,
        'qty_remaining', CASE WHEN i.id IS NOT NULL THEN greatest(i.qty - received.qty, 0)::text END) ORDER BY hi.id), '[]'::jsonb)
      FROM public.handover_items hi JOIN public.materials m ON m.id = hi.material_id
      LEFT JOIN lines i ON i.id = hi.project_purchase_item_id AND i.material_id = hi.material_id
      LEFT JOIN notes n ON n.id = i.purchase_id
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(s.qty), 0) AS qty FROM supplied s
        WHERE s.project_purchase_item_id = i.id
          AND (s.confirmed_at, s.handover_id) <= (coalesce(h.confirmed_at, h.created_at), h.id)
      ) received WHERE hi.handover_id = h.id
    )) ORDER BY coalesce(h.confirmed_at, h.created_at) DESC, h.id DESC) FROM deliveries h), '[]'::jsonb) AS handovers
  FROM project p`

export function listMaterialRecap(read = withDatabaseTransaction) {
  return withApi({ methods: ['GET'], roles }, async ({ req }) => {
    const { size, offset } = pageBounds(req.query ?? {})
    const { rows } = await read(client => client.query(listSql, [size + 1, offset])).catch(() => { throw unavailable() })
    return { items: rows.slice(0, size), next_cursor: rows.length > size ? String(offset + size) : null }
  })
}

export function getMaterialRecap(projectId, read = withDatabaseTransaction) {
  return withApi({ methods: ['GET'], roles }, async () => {
    const id = idValue(projectId, 'project_id')
    const { rows: [project] } = await read(client => client.query(detailSql, [id])).catch(() => { throw unavailable() })
    if (!project) throw new ApiError(404, 'NOT_FOUND', 'Proyek tidak ditemukan.')
    return project
  })
}
