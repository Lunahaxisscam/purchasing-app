-- One selected project or kasbon can belong to only one totalan, including
-- writes from the admin UI. NULL references in historical snapshots may repeat.
begin;

create unique index if not exists upah_totalan_projects_project_once
  on public.upah_totalan_projects (project_id) where project_id is not null;
create unique index if not exists upah_totalan_kasbon_kasbon_once
  on public.upah_totalan_kasbon (kasbon_id) where kasbon_id is not null;

create or replace function public.bakpau_create_totalan_draft(
  p_patch jsonb, p_reason text, p_key_id text, p_request_key text
) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_tukang uuid;
  v_tanggal date;
  v_projects uuid[];
  v_kasbon uuid[];
  v_fingerprint text;
  v_saved public.bakpau_app_events%rowtype;
  v_project_rows jsonb;
  v_kasbon_rows jsonb;
  v_sum_upah numeric;
  v_sum_kasbon numeric;
  v_hak numeric;
  v_suffix text;
  v_seq integer;
  v_totalan public.upah_totalan%rowtype;
  v_out jsonb;
begin
  if jsonb_typeof(p_patch) is distinct from 'object'
    or coalesce(length(btrim(p_reason)),0) not between 3 and 500
    or coalesce(p_key_id,'') !~ '^[a-z0-9]{8,32}$'
    or coalesce(p_request_key,'') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$'
  then raise exception using errcode='BA004', message='Invalid totalan request'; end if;

  if (p_patch - array['tukang_id','tanggal','project_ids','kasbon_ids']) <> '{}'::jsonb
    or coalesce(p_patch->>'tukang_id','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or coalesce(p_patch->>'tanggal','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(p_patch->'project_ids') is distinct from 'array'
    or (p_patch ? 'kasbon_ids' and jsonb_typeof(p_patch->'kasbon_ids') is distinct from 'array')
  then raise exception using errcode='BA004', message='Invalid totalan fields'; end if;

  if jsonb_array_length(p_patch->'project_ids') not between 1 and 100
    or jsonb_array_length(p_patch->'kasbon_ids') > 100
    or exists (select 1 from jsonb_array_elements_text((p_patch->'project_ids') || coalesce(p_patch->'kasbon_ids','[]'::jsonb)) ids(id)
      where id is null or id !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
  then raise exception using errcode='BA004', message='Invalid selected IDs'; end if;

  v_tukang := (p_patch->>'tukang_id')::uuid;
  v_tanggal := (p_patch->>'tanggal')::date;
  select array_agg(id::uuid order by pos) into v_projects
    from jsonb_array_elements_text(p_patch->'project_ids') with ordinality p(id,pos);
  select coalesce(array_agg(id::uuid order by id::uuid),'{}') into v_kasbon
    from jsonb_array_elements_text(coalesce(p_patch->'kasbon_ids','[]'::jsonb)) k(id);
  if cardinality(v_projects) <> (select count(distinct id) from unnest(v_projects) p(id))
    or cardinality(v_kasbon) <> (select count(distinct id) from unnest(v_kasbon) k(id))
  then raise exception using errcode='BA004', message='Duplicate selected IDs'; end if;

  v_fingerprint := encode(sha256(convert_to(jsonb_build_array('upah-totalan','create',null,
    jsonb_build_object('tukang_id',v_tukang,'tanggal',to_char(v_tanggal,'YYYY-MM-DD'),
      'project_ids',v_projects,'kasbon_ids',v_kasbon),btrim(p_reason))::text,'UTF8')), 'hex');
  -- Same lock and ledger as /app; keys cannot be reused across resources.
  perform pg_advisory_xact_lock(hashtextextended('bakpau-app:'||p_key_id||':'||p_request_key,0));
  select * into v_saved from public.bakpau_app_events where key_id=p_key_id and request_key=p_request_key;
  if found then
    if v_saved.fingerprint <> v_fingerprint then raise exception using errcode='BA002', message='Request differs'; end if;
    return v_saved.result || jsonb_build_object('replayed',true);
  end if;

  -- Match the app mutation lock order (membership before source rows).
  -- Block changes to wage details, including inserts, until totals are saved.
  lock table public.upah_totalan_projects, public.upah_totalan_kasbon in share row exclusive mode;
  lock table public.upah_items in share mode;
  perform 1 from public.upah_tukang where id=v_tukang and aktif is true for share;
  if not found then raise exception using errcode='BA003', message='Active worker not found'; end if;

  perform id from public.upah_projects where id=any(v_projects) order by id for share;
  if (select count(*) from public.upah_projects where id=any(v_projects) and tukang_id=v_tukang
        and upper(btrim(status)) in ('SELESAI','DONE') and arsip_manual is not true) <> cardinality(v_projects)
  then raise exception using errcode='BA004', message='Projects must be completed, active and owned by worker'; end if;
  if exists (select 1 from public.upah_totalan_projects where project_id=any(v_projects))
  then raise exception using errcode='BA001', message='Project already included in a totalan'; end if;

  if cardinality(v_kasbon) > 0 then
    perform id from public.upah_kasbon where id=any(v_kasbon) order by id for share;
    if (select count(*) from public.upah_kasbon where id=any(v_kasbon) and tukang_id=v_tukang
          and jenis='KASBON' and nominal > 0 and nominal < 'Infinity'::numeric and tanggal <= v_tanggal) <> cardinality(v_kasbon)
    then raise exception using errcode='BA004', message='Kasbon must belong to worker and be dated no later than totalan'; end if;
    if exists (select 1 from public.upah_totalan_kasbon where kasbon_id=any(v_kasbon))
    then raise exception using errcode='BA001', message='Kasbon already included in a totalan'; end if;
  end if;

  select jsonb_agg(to_jsonb(s) order by s.sort_order), sum(s.total_upah) into v_project_rows, v_sum_upah
  from (
    select p.id as project_id, p.project_name as nama_snapshot, (sel.pos-1)::integer as sort_order,
      coalesce(p.total_manual, (select sum(i.upah_rincian) from public.upah_items i where i.project_id=p.id),0) as total_upah
    from unnest(v_projects) with ordinality sel(id,pos) join public.upah_projects p on p.id=sel.id
  ) s;
  if exists (select 1 from jsonb_to_recordset(v_project_rows) s(total_upah numeric)
    where not (s.total_upah >= 0 and s.total_upah < 'Infinity'::numeric))
  then raise exception using errcode='BA004', message='Invalid wage subtotal'; end if;

  select jsonb_agg(jsonb_build_object('kasbon_id',id,'nominal',nominal)), coalesce(sum(nominal),0)
    into v_kasbon_rows, v_sum_kasbon from public.upah_kasbon where id=any(v_kasbon);
  v_hak := v_sum_upah-v_sum_kasbon;

  select (coalesce(max(substring(btrim(no_totalan),'([0-9]+)$')::numeric),0)+1)::text,
    coalesce(max(seq),0)+1 into v_suffix,v_seq
    from public.upah_totalan where tukang_id=v_tukang;
  insert into public.upah_totalan(tukang_id,no_totalan,tanggal,seq,total_upah,kasbon_dipotong,hak_bersih,
    pembayaran_aktual,saldo_akhir,status,final,opening_adjustment,carried_residual,residual_before_carry)
  values(v_tukang,'TOT-'||lpad(v_suffix,greatest(3,length(v_suffix)),'0'),v_tanggal,v_seq,v_sum_upah,v_sum_kasbon,v_hak,
    0,v_hak,case when v_hak=0 then 'Lunas' else 'Perlu cek' end,false,0,0,0)
  returning * into v_totalan;

  insert into public.upah_totalan_projects(totalan_id,project_id,nama_snapshot,total_upah,sort_order)
    select v_totalan.id,project_id,nama_snapshot,total_upah,sort_order
    from jsonb_to_recordset(v_project_rows) s(project_id uuid,nama_snapshot text,total_upah numeric,sort_order integer);
  insert into public.upah_totalan_kasbon(totalan_id,kasbon_id,nominal)
    select v_totalan.id,kasbon_id,nominal
    from jsonb_to_recordset(v_kasbon_rows) k(kasbon_id uuid,nominal numeric);

  v_out := jsonb_build_object('id',v_totalan.id,'no_totalan',v_totalan.no_totalan,'tanggal',v_totalan.tanggal,
    'tukang_id',v_tukang,'total_upah',v_sum_upah,'kasbon_dipotong',v_sum_kasbon,'hak_bersih',v_hak,
    'saldo_akhir',v_hak,'pembayaran_aktual',0,'status',v_totalan.status,'final',false);
  insert into public.bakpau_app_events(key_id,request_key,resource,operation,reason,fingerprint,result)
    values(p_key_id,p_request_key,'upah-totalan','create',btrim(p_reason),v_fingerprint,v_out);
  return v_out;
end $$;

revoke all on function public.bakpau_create_totalan_draft(jsonb,text,text,text) from public, anon, authenticated;
grant execute on function public.bakpau_create_totalan_draft(jsonb,text,text,text) to service_role;
commit;
