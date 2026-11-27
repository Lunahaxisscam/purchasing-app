-- COST ITEMS remains the Finance ledger. Supabase holds a replaceable read-only snapshot.
begin;

create table if not exists public.project_finance_cost_items (
  cost_id text primary key,
  project_no text not null check (project_no ~ '^[0-9]+$'),
  item_name text,
  cost_date date,
  quantity numeric,
  unit_cost numeric,
  amount numeric not null,
  purchase_ref text,
  document_ref text,
  warehouse_transfer_id uuid unique references public.ops_transfers(id) on delete restrict
);
create index if not exists project_finance_cost_items_project_idx on public.project_finance_cost_items(project_no);
create table if not exists public.project_finance_cost_sync (
  singleton boolean primary key default true check (singleton),
  synced_at timestamptz not null
);
alter table public.project_finance_cost_items enable row level security;
alter table public.project_finance_cost_sync enable row level security;
revoke all on public.project_finance_cost_items, public.project_finance_cost_sync from public, anon, authenticated;

-- Finance owns the charge; this only exposes evidence of a confirmed stock issue.
create or replace function public.bakpau_warehouse_issue(p_transfer_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'documentRef', 'WS:' || t.id, 'projectNo', btrim(p.kode::text),
    'projectName', p.name, 'material', m.name, 'quantity', t.quantity, 'unit', t.unit,
    'amount', t.project_cost,
    'date', (t.created_at at time zone 'Asia/Jakarta')::date,
    'lots', jsonb_agg(jsonb_build_object('lotId', l.id, 'quantity', a.quantity,
      'unitCost', a.unit_cost, 'invoiceNo', r.invoice_no) order by l.created_at, l.id)
  )
  from public.ops_transfers t
  join public.projects p on p.id = t.project_id
  join public.materials m on m.id = t.material_id
  join public.ops_stock_allocations a on a.transfer_id = t.id
  join public.ops_stock_lots l on l.id = a.lot_id
  join public.ops_transfers inbound on inbound.id = l.transfer_id
  join public.receiving_items ri on ri.id = inbound.receiving_item_id
  join public.receivings r on r.id = ri.receiving_id
  where t.id = p_transfer_id and t.source = 'WAREHOUSE' and t.destination = 'TUKANG'
    and btrim(p.kode::text) ~ '^[0-9]+$'
  group by t.id, p.id, m.id
  having sum(a.quantity) = t.quantity and round(sum(a.quantity * a.unit_cost)) = t.project_cost;
$$;
revoke all on function public.bakpau_warehouse_issue(uuid) from public, anon, authenticated;
grant execute on function public.bakpau_warehouse_issue(uuid) to service_role;

create or replace function public.sync_write_project_finance_items(p_token text, p_items jsonb, p_fetched_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_token text;
  v_latest timestamptz;
  v_rows integer;
begin
  select v into v_token from public.private_secrets where k = 'drive_sync_token';
  if v_token is null or p_token is distinct from v_token then
    return jsonb_build_object('ok', false, 'reason', 'unauthorized');
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or p_fetched_at is null
      or not isfinite(p_fetched_at) or p_fetched_at > now() + interval '5 minutes' then
    raise exception 'Snapshot COST ITEMS tidak valid.';
  end if;
  perform pg_advisory_xact_lock(hashtext('project-finance-cost-items-snapshot'));
  select synced_at into v_latest from public.project_finance_cost_sync where singleton;
  if v_latest >= p_fetched_at then
    return jsonb_build_object('ok', true, 'stale', true);
  end if;

  delete from public.project_finance_cost_items;
  insert into public.project_finance_cost_items (cost_id, project_no, item_name, cost_date, quantity, unit_cost,
      amount, purchase_ref, document_ref, warehouse_transfer_id)
  select cost_id, project_no, item_name, cost_date, quantity, unit_cost, amount, purchase_ref, document_ref,
    case when left(document_ref, 3) = 'WS:' then substring(document_ref from 4)::uuid end
  from jsonb_to_recordset(p_items) as i(cost_id text, project_no text, item_name text, cost_date date,
    quantity numeric, unit_cost numeric, amount numeric, purchase_ref text, document_ref text);
  get diagnostics v_rows = row_count;

  -- A WS reference must resolve to precisely one valued issue. Recording the receipt
  -- is separate; Finance never derives a direct project expense from Purchasing.
  if exists (
    select 1 from public.project_finance_cost_items i
    cross join lateral (select public.bakpau_warehouse_issue(i.warehouse_transfer_id) as issue) s
    where i.warehouse_transfer_id is not null and (
      s.issue is null or i.project_no is distinct from coalesce(nullif(ltrim(s.issue->>'projectNo', '0'), ''), '0')
      or i.quantity is distinct from (s.issue->>'quantity')::numeric
      or i.amount is distinct from (s.issue->>'amount')::numeric
      or i.cost_date is distinct from (s.issue->>'date')::date
    )
  ) then
    raise exception 'Referensi, proyek, tanggal, jumlah atau nilai stok keluar tidak cocok dengan Serah Terima.';
  end if;
  insert into public.project_finance_cost_sync (singleton, synced_at) values (true, p_fetched_at)
    on conflict (singleton) do update set synced_at = excluded.synced_at;
  return jsonb_build_object('ok', true, 'rows', v_rows);
end;
$$;
revoke all on function public.sync_write_project_finance_items(text, jsonb, timestamptz) from public, anon, authenticated;
-- The existing Drive daemon uses its sync token in addition to the anon API key.
grant execute on function public.sync_write_project_finance_items(text, jsonb, timestamptz) to anon, authenticated, service_role;

create or replace function public.project_finance_material(p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_no text;
  v_synced_at timestamptz;
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week_start date := v_today - (extract(isodow from v_today)::int - 1);
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Akses Finance ditolak.' using errcode = '42501';
  end if;
  select coalesce(nullif(ltrim(btrim(kode::text), '0'), ''), '0') into v_no
  from public.projects where id = p_project_id and btrim(kode::text) ~ '^[0-9]+$';
  if v_no is null or (select count(*) from public.projects where btrim(kode::text) ~ '^[0-9]+$'
      and coalesce(nullif(ltrim(btrim(kode::text), '0'), ''), '0') = v_no) <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'project_code_unresolved');
  end if;
  select synced_at into v_synced_at from public.project_finance_cost_sync where singleton;
  if v_synced_at is null then
    return jsonb_build_object('ok', false, 'reason', 'not_synced');
  end if;
  return (select jsonb_build_object('ok', true, 'syncedAt', v_synced_at,
    'total', coalesce(sum(i.amount), 0),
    'weekTotal', case when count(*) filter (where i.cost_date is null) = 0
      then coalesce(sum(i.amount) filter (where i.cost_date between v_week_start and v_today), 0) end,
    'items', coalesce(jsonb_agg(to_jsonb(i) - 'project_no' order by i.cost_date desc nulls last, i.cost_id), '[]'::jsonb))
    from public.project_finance_cost_items i where i.project_no = v_no);
end;
$$;
revoke all on function public.project_finance_material(uuid) from public, anon;
grant execute on function public.project_finance_material(uuid) to authenticated;

commit;
