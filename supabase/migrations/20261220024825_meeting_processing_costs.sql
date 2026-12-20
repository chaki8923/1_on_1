begin;

alter table public.oneonone_sessions
  add constraint oneonone_sessions_owner_session_key unique (owner_id, id);

create table public.oneonone_processing_usage (
  id uuid primary key,
  owner_id uuid not null,
  session_id uuid not null,
  provider text not null check (provider in ('deepgram', 'openai')),
  model text not null,
  provider_request_id text,
  tariff jsonb check (tariff is null or jsonb_typeof(tariff) = 'object'),
  usage jsonb check (usage is null or jsonb_typeof(usage) = 'object'),
  usd_nanos bigint check (usd_nanos >= 0),
  jpy_per_usd numeric not null check (jpy_per_usd > 0),
  exchange_rate_on date not null,
  created_at timestamptz not null default now(),
  foreign key (owner_id, session_id) references public.oneonone_sessions (owner_id, id) on delete cascade
);

create index oneonone_processing_usage_session
  on public.oneonone_processing_usage (owner_id, session_id, created_at, id);

alter table public.oneonone_processing_usage enable row level security;
revoke all on public.oneonone_processing_usage from public, anon, authenticated, service_role;
grant select on public.oneonone_processing_usage to authenticated;
grant select, insert, update on public.oneonone_processing_usage to service_role;

create policy oneonone_processing_usage_owner on public.oneonone_processing_usage
  for select to authenticated using (owner_id = (select auth.uid()));
create policy oneonone_processing_usage_gateway on public.oneonone_processing_usage
  as restrictive for select to authenticated using ((select oneonone_private.gateway_allowed()));

commit;
