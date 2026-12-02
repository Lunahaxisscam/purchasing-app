begin;

create table public.purchasing_api_keys (
  key_id text primary key check (key_id ~ '^mng[0-9a-f]{24}$'),
  label text not null check (char_length(label) between 1 and 80),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  access jsonb not null check (jsonb_typeof(access) = 'object' and access <> '{}'::jsonb),
  grants text[] not null check (cardinality(grants) > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_by uuid not null,
  updated_by uuid not null
);

alter table public.purchasing_api_keys enable row level security;
revoke all on public.purchasing_api_keys from public, anon, authenticated, service_role;
grant select, insert, update on public.purchasing_api_keys to service_role;

commit;
