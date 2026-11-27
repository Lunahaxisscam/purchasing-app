-- Business-record API only. No arbitrary tables, SQL, user management or credentials.
begin;

create table if not exists public.bakpau_app_events (
  key_id text not null,
  request_key text not null,
  resource text not null,
  operation text not null,
  reason text not null,
  fingerprint text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (key_id, request_key)
);
alter table public.bakpau_app_events enable row level security;
revoke all on public.bakpau_app_events from public, anon, authenticated, service_role;
grant select on public.project_finance_cost_items to service_role;

create or replace function public.bakpau_app_mutate(
  p_resource text, p_operation text, p_id text, p_patch jsonb,
  p_reason text, p_key_id text, p_request_key text, p_actor_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_table text;
  v_fields text[];
  v_before jsonb;
  v_out jsonb;
  v_fingerprint text;
  v_saved public.bakpau_app_events%rowtype;
  v_columns text;
  v_values text;
  v_set text;
  v_pk text := 'uuid';
  v_ref record;
  v_exists boolean;
  v_id text := p_id;
  v_parent uuid;
  v_material uuid;
  v_vendor uuid;
  v_category text;
  v_code text;
  v_nominal numeric;
  v_tax numeric;
  v_project uuid;
  v_status text;
  v_summary record;
  v_finance jsonb;
begin
  if p_operation is null or p_operation not in ('create','update','delete')
    or (p_operation = 'create') <> (p_id is null)
    or coalesce(length(p_id), 0) > 200
    or coalesce(length(btrim(p_reason)),0) not between 3 and 500
    or coalesce(p_key_id,'') !~ '^[a-z0-9]{8,32}$'
    or coalesce(p_request_key,'') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$'
    or jsonb_typeof(p_patch) is distinct from 'object'
    or (p_operation = 'delete' and p_patch <> '{}'::jsonb)
  then raise exception using errcode='BA004', message='Invalid app mutation'; end if;

  -- Request is normalized in the API. Store a digest, not copies of customer data.
  v_fingerprint := encode(sha256(convert_to(jsonb_build_array(p_resource,p_operation,p_id,p_patch,p_reason)::text,'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('bakpau-app:'||p_key_id||':'||p_request_key,0));
  select * into v_saved from public.bakpau_app_events where key_id=p_key_id and request_key=p_request_key;
  if found then
    if v_saved.fingerprint <> v_fingerprint then raise exception using errcode='BA002', message='Request differs'; end if;
    return v_saved.result || jsonb_build_object('replayed',true);
  end if;

  case p_resource
    when 'projects' then v_table:='projects'; v_fields:=array['name','kode','status','customer_id'];
    when 'vendors' then v_table:='vendors'; v_fields:=array['name','phone','store_link','supplier_category','contact'];
    when 'materials' then v_table:='materials'; v_fields:=array['name','category','satuan','harga_acuan','min_stock'];
    when 'customers' then v_table:='customers'; v_fields:=array['nama','wa','alamat','status'];
    when 'purchase-requests' then v_table:='purchase_requests'; v_fields:=array['title','project_id','priority','notes'];
    when 'purchase-request-items' then v_table:='pr_items'; v_fields:=array['pr_id','item_name','material_id','vendor_id','unit','quantity','estimated_price','sort_order'];
    when 'budgeting' then v_table:='project_plans'; v_fields:=array['project_id','area','item_name','volume','unit','spec','worker_name','worker_type','labor_cost','status','progress','target_start','target_end'];
    when 'sales-invoices' then
      v_table:='sales_invoices';
      select format_type(atttypid,null) into v_pk from pg_attribute where attrelid=to_regclass('public.sales_invoices') and attname='id';
      if v_pk not in ('uuid','text','character varying') or v_pk is null then raise exception using errcode='42P01', message='Invoice schema unavailable'; end if;
      v_fields:=case when p_operation='create' then array['schema_version','status','invoice_no','number_format','customer_name','customer_phone','project_address','project_name','project_code','project_id','project_issued','project_claim','project_issue_error','project_intent','rab_reff','nominal','tax_rate','tax_amount','grand_total','notes','payment_terms','issue_date','due_date','issued_at','sent_at','sent_channel','paid_at','paid_amount','payment_ref','payment_verified_by','voided_at','idempotency_key','request_fingerprint','store']
        else array['customer_name','customer_phone','project_address','project_name','rab_reff','notes','payment_terms','nominal','tax_rate','issue_date','due_date'] end;
    when 'upah-workers' then v_table:='upah_tukang'; v_fields:=array['kode','nama','unit_bisnis','aktif'];
    when 'upah-projects' then v_table:='upah_projects'; v_fields:=array['tukang_id','project_name','project_id','status','arsip_manual','total_manual','sort_order'];
    when 'upah-items' then v_table:='upah_items'; v_fields:=array['project_id','pekerjaan','ukuran','satuan_ukuran','harga_satuan','upah_rincian','catatan','sort_order'];
    when 'upah-kasbon' then v_table:='upah_kasbon'; v_fields:=array['tukang_id','tanggal','jenis','deskripsi','metode','nominal','bukti','sort_order'];
    when 'handovers', 'project-closings' then
      if p_operation <> 'create' or p_actor_id is null or not exists(select 1 from public.profiles where id=p_actor_id and role='admin') then
        raise exception using errcode='BA005', message='Dedicated app actor not configured';
      end if;
      v_fields:=case when p_resource='handovers' then array['source','receiving_item_id','material_id','destination','quantity','project_id','receiver']
        else array['project_id'] end;
    else raise exception using errcode='BA004', message='Unsupported resource';
  end case;
  if exists(select 1 from jsonb_object_keys(p_patch) as f(name) where not (name=any(v_fields)))
    or (p_operation<>'delete' and p_patch='{}'::jsonb)
  then raise exception using errcode='BA004', message='Unexpected fields'; end if;

  if p_resource='handovers' then
    perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
    v_out := public.ops_transfer_apply('bakpau-app:'||encode(sha256(convert_to(p_key_id||':'||p_request_key,'UTF8')),'hex'),
      p_patch->>'source',(p_patch->>'receiving_item_id')::uuid,(p_patch->>'material_id')::uuid,
      p_patch->>'destination',(p_patch->>'quantity')::numeric,(p_patch->>'project_id')::uuid,p_patch->>'receiver');
    if v_out->>'ok' is distinct from 'true' then raise exception using errcode='BA004', message='Transfer refused'; end if;
  elsif p_resource='project-closings' then
    v_project := (p_patch->>'project_id')::uuid;
    select btrim(kode::text), name into v_code, v_status from public.projects where id=v_project for update;
    if not found then raise exception using errcode='BA003', message='Project missing'; end if;
    select revenue, petty_cash into v_summary from public.project_cost_summary where btrim(project_no::text)=v_code;
    if not found or coalesce(v_summary.revenue,0)<=0 or coalesce(v_code,'')='' then raise exception using errcode='BA004', message='Revenue unavailable'; end if;
    if exists(select 1 from public.project_closings where project_id=v_project) then raise exception using errcode='BA001', message='Already closed'; end if;
    perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
    v_finance := public.project_finance_material(v_project);
    if v_finance->>'ok' is distinct from 'true' then raise exception using errcode='BA004', message='Confirmed Finance costs unavailable'; end if;
    v_out := public.close_project(v_project,v_code,v_status,v_summary.revenue,(v_finance->>'total')::numeric,v_summary.petty_cash,
      (select coalesce(sum(labor_cost),0) from public.project_plans where project_id=v_project),p_reason);
    if v_out->>'ok' is distinct from 'true' then raise exception using errcode='BA001', message='Closing refused'; end if;
  else
    -- Match lock order used by the PR trigger. No item writes may bypass the draft/quantity guards.
    if v_table='pr_items' then
      if p_operation='create' then
        v_parent := (p_patch->>'pr_id')::uuid;
      else
        select pr_id into v_parent from public.pr_items where id=v_id::uuid;
      end if;
      select status into v_status from public.purchase_requests where id=v_parent for update;
      if not found then raise exception using errcode='BA003', message='PR missing'; end if;
      if v_status not in ('DRAFT','REVISI') or v_status is null or (p_operation='update' and p_patch ? 'pr_id') then
        raise exception using errcode='BA001', message='PR not editable';
      end if;
    end if;
    -- The browser also writes Upah directly. Serialize with totalan/junction writes
    -- while checking membership, so an already-linked row cannot change mid-check.
    if v_table in ('upah_projects','upah_items','upah_kasbon') then
      lock table public.upah_totalan_projects, public.upah_totalan_kasbon in share mode;
    end if;
    if p_operation<>'create' then
      execute format('select to_jsonb(t) from public.%I t where id=$1::%s for update', v_table, v_pk) into v_before using v_id;
      if v_before is null then raise exception using errcode='BA003', message='Entry missing'; end if;
    end if;

    if v_table='projects' then
      p_patch := case when p_patch ? 'kode' then p_patch || jsonb_build_object('code',p_patch->>'kode') else p_patch end;
      if p_operation='create' then p_patch := jsonb_build_object('status','NOT_START') || p_patch; end if;
      if p_operation<>'create' and (p_operation='delete' or (p_patch ? 'kode' and p_patch->>'kode' is distinct from v_before->>'kode')) and (
        exists(select 1 from public.project_cost_summary where project_no::text=v_before->>'kode') or
        exists(select 1 from public.project_closings where project_id=v_id::uuid or project_no::text=v_before->>'kode')
      ) then raise exception using errcode='BA001', message='Finance history uses project code'; end if;
    elsif v_table='vendors' and p_operation<>'delete' and p_patch ? 'name' then
      perform pg_advisory_xact_lock(hashtextextended('bakpau-vendor:'||lower(p_patch->>'name'),0));
      if exists(select 1 from public.vendors where lower(btrim(name))=lower(p_patch->>'name') and id is distinct from v_id::uuid) then
        raise exception using errcode='23505', message='Vendor name already exists';
      end if;
    elsif v_table='materials' then
      if p_operation='create' then
        v_code := public.next_material_kode_cat(p_patch->>'category');
        if nullif(btrim(v_code),'') is null then raise exception using errcode='BA004', message='Material code unavailable'; end if;
        p_patch := p_patch||jsonb_build_object('kode',v_code,'code',v_code,'unit',p_patch->>'satuan','qty','0','current_stock',0);
      elsif (p_operation='update' and p_patch ?| array['category','satuan'])
        or (p_operation='delete' and coalesce((v_before->>'current_stock')::numeric,0)<>0) then
        raise exception using errcode='BA001', message='Material has stock or immutable identity';
      end if;
    elsif v_table='purchase_requests' then
      if p_operation<>'create' and (v_before->>'status' is null or v_before->>'status' not in ('DRAFT','REVISI')) then
        raise exception using errcode='BA001', message='PR not editable';
      end if;
      v_project := (p_patch->>'project_id')::uuid;
      if v_project is not null and not exists(select 1 from public.projects where id=v_project and upper(btrim(status::text)) is distinct from 'DONE' for share) then
        raise exception using errcode='BA004', message='Select an active project';
      end if;
      if p_operation='create' then
        v_code:=public.next_pr_number();
        if nullif(btrim(v_code),'') is null then raise exception using errcode='BA004', message='PR number unavailable'; end if;
        p_patch := jsonb_build_object('priority','NORMAL','notes',p_patch->>'title')||p_patch||jsonb_build_object('status','DRAFT','pr_number',v_code,'materials_summary',p_patch->>'title');
      end if;
    elsif v_table='pr_items' and p_operation<>'delete' then
      v_material := ((coalesce(v_before,'{}'::jsonb)||p_patch)->>'material_id')::uuid;
      v_vendor := ((coalesce(v_before,'{}'::jsonb)||p_patch)->>'vendor_id')::uuid;
      if v_material is not null then
        select category, coalesce(kode,code) into v_category, v_code from public.materials where id=v_material;
        if not found then raise exception using errcode='BA004', message='Material missing'; end if;
        if v_vendor is not null and not exists(select 1 from public.vendors v,
          lateral regexp_split_to_table(v.supplier_category, ',') as c(name)
          where v.id=v_vendor and lower(btrim(c.name))=lower(btrim(v_category))) then
          raise exception using errcode='BA004', message='Vendor is not in the material category';
        end if;
      end if;
      if p_operation='create' then p_patch := jsonb_build_object('status','PENDING_APPROVAL','sort_order',0)||p_patch; end if;
      if p_operation='create' or p_patch ? 'material_id' then p_patch:=p_patch||jsonb_build_object('kode',v_code,'supplier_category',v_category); end if;
    elsif v_table='project_plans' and p_operation<>'delete' then
      if (coalesce(v_before,'{}'::jsonb)||p_patch)->>'status'='Selesai' then p_patch:=p_patch||'{"progress":100}'::jsonb; end if;
      if ((coalesce(v_before,'{}'::jsonb)||p_patch)->>'target_start')::date > ((coalesce(v_before,'{}'::jsonb)||p_patch)->>'target_end')::date then
        raise exception using errcode='BA004', message='Invalid date range';
      end if;
    elsif v_table='sales_invoices' then
      if p_operation='create' then
        if p_patch->>'status' is distinct from 'DRAFT' or p_patch->>'invoice_no' is not null then raise exception using errcode='BA004', message='Only drafts can be added'; end if;
      elsif p_operation='delete' and v_before->>'status' is distinct from 'DRAFT' then
        if coalesce(v_before->>'status','') not in ('TERBIT','TERKIRIM','DISETUJUI','DITOLAK') then
          raise exception using errcode='BA001', message='Invoice cannot be cancelled';
        end if;
        execute format('update public.sales_invoices set status=''BATAL'',voided_at=now(),updated_at=now() where id=$1::%s',v_pk) using v_id;
        v_out:=jsonb_build_object('id',v_id,'status','BATAL');
      elsif p_operation='update' then
        if v_before->>'status' is distinct from 'DRAFT' then raise exception using errcode='BA001', message='Invoice is not a draft'; end if;
        if ((v_before||p_patch)->>'issue_date')::date > ((v_before||p_patch)->>'due_date')::date then raise exception using errcode='BA004', message='Invalid date range'; end if;
        v_nominal:=round(((v_before||p_patch)->>'nominal')::numeric);
        v_tax:=round(v_nominal*((v_before||p_patch)->>'tax_rate')::numeric/100);
        if p_patch ? 'nominal' then p_patch:=p_patch||jsonb_build_object('nominal',v_nominal); end if;
        p_patch:=p_patch||jsonb_build_object('tax_amount',v_tax,'grand_total',v_nominal+v_tax,'updated_at',now());
      end if;
    elsif v_table in ('upah_projects','upah_items','upah_kasbon') then
      if v_table='upah_kasbon' then
        select exists(select 1 from public.upah_totalan_kasbon where kasbon_id=v_id::uuid) into v_exists;
      else
        v_parent:=case when v_table='upah_items' then ((coalesce(v_before,'{}'::jsonb)||p_patch)->>'project_id')::uuid else v_id::uuid end;
        select exists(select 1 from public.upah_totalan_projects where project_id=v_parent) into v_exists;
      end if;
      if v_exists then raise exception using errcode='BA001', message='Upah entry belongs to a totalan'; end if;
    end if;

    if v_out is null and p_operation='delete' then
      -- Prevent implicit CASCADE/SET NULL. Lock the parent above before probing:
      -- concurrent FK inserts must acquire a conflicting key-share lock.
      for v_ref in
        select ns.nspname as schema_name, r.relname as table_name, a.attname as ref_column
        from pg_constraint c join pg_class r on r.oid=c.conrelid join pg_namespace ns on ns.oid=r.relnamespace
          join pg_attribute a on a.attrelid=r.oid and a.attnum=c.conkey[1]
        where c.contype='f' and c.confrelid=to_regclass('public.'||v_table)
          and cardinality(c.conkey)=1
          and c.confkey = array[(select attnum from pg_attribute where attrelid=c.confrelid and attname='id')]
      loop
        execute format('select exists(select 1 from %I.%I where %I=$1::%s)',v_ref.schema_name,v_ref.table_name,v_ref.ref_column,v_pk) into v_exists using v_id;
        if v_exists then raise exception using errcode='BA001', message='Entry has dependent records'; end if;
      end loop;
      execute format('delete from public.%I where id=$1::%s returning id::text',v_table,v_pk) into v_id using v_id;
      v_out:=jsonb_build_object('id',v_id,'deleted',true);
    elsif v_out is null then
      -- All column names are allowlisted above or generated solely by the server.
      select string_agg(format('%I',k),',' order by k), string_agg(format('x.%I',k),',' order by k),
        string_agg(format('%1$I=x.%1$I',k),',' order by k)
        into v_columns,v_values,v_set from jsonb_object_keys(p_patch) k;
      if p_operation='create' then
        execute format('insert into public.%1$I (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I,$1) x returning id::text',v_table,v_columns,v_values)
          into v_id using p_patch;
      else
        execute format('update public.%1$I t set %2$s from jsonb_populate_record(null::public.%1$I,$1) x where t.id=$2::%3$s returning t.id::text',v_table,v_set,v_pk)
          into v_id using p_patch,v_id;
      end if;
      v_out:=jsonb_build_object('id',v_id);
    end if;
    if v_id is null then raise exception using errcode='BA003', message='Entry missing'; end if;
    if v_table='pr_items' or (v_table='purchase_requests' and p_operation='update' and p_patch ? 'title') then
      v_parent:=coalesce(v_parent,v_id::uuid);
      update public.purchase_requests pr set materials_summary=coalesce((
        select string_agg(concat_ws(' ',quantity,unit,item_name),', ' order by sort_order,id) from public.pr_items where pr_id=pr.id
      ),pr.title) where pr.id=v_parent;
    end if;
  end if;

  insert into public.bakpau_app_events(key_id,request_key,resource,operation,reason,fingerprint,result)
  values(p_key_id,p_request_key,p_resource,p_operation,btrim(p_reason),v_fingerprint,v_out);
  return v_out;
end $$;

revoke all on function public.bakpau_app_mutate(text,text,text,jsonb,text,text,text,uuid) from public, anon, authenticated;
grant execute on function public.bakpau_app_mutate(text,text,text,jsonb,text,text,text,uuid) to service_role;
commit;
