begin;

create table oneonone_private.usage_limits (
  scope text not null,
  subject text not null check (subject ~ '^[0-9a-f]{64}$'),
  used integer not null check (used > 0),
  expires_at timestamptz not null,
  lease_id uuid,
  primary key (scope, subject)
);
create index oneonone_usage_limits_expiry on oneonone_private.usage_limits (expires_at);
alter table oneonone_private.usage_limits enable row level security;
revoke all on oneonone_private.usage_limits from public, anon, authenticated, service_role;
grant usage on schema oneonone_private to service_role;
grant select, insert, update, delete on oneonone_private.usage_limits to service_role;

create function public.oneonone_reserve_limit(
  p_scope text, p_subject text, p_max integer, p_seconds integer, p_lease uuid default null
) returns integer
language plpgsql security invoker
set search_path = ''
as $$
declare
  checked_at timestamptz := statement_timestamp();
  changed integer;
  retry_seconds integer;
begin
  if p_max is null or p_max < 1 or p_seconds is null or p_seconds not between 1 and 86400
    or (p_lease is not null and p_max <> 1) then
    raise exception 'Invalid usage limit' using errcode = '22023';
  end if;

  -- One statement allocates capacity across all application instances.
  insert into oneonone_private.usage_limits as current_limit (scope, subject, used, expires_at, lease_id)
  values (p_scope, p_subject, 1, checked_at + p_seconds * interval '1 second', p_lease)
  on conflict (scope, subject) do update set
    used = case when current_limit.expires_at <= checked_at then 1 else current_limit.used + 1 end,
    expires_at = case when current_limit.expires_at <= checked_at then excluded.expires_at else current_limit.expires_at end,
    lease_id = excluded.lease_id
  where current_limit.expires_at <= checked_at or current_limit.used < p_max
  returning 1 into changed;
  if found then
    return 0;
  end if;

  select greatest(1, ceil(extract(epoch from expires_at - checked_at))::integer)
  into strict retry_seconds
  from oneonone_private.usage_limits
  where scope = p_scope and subject = p_subject;
  return retry_seconds;
end;
$$;

create function public.oneonone_release_limit(p_scope text, p_subject text, p_lease uuid)
returns void
language sql security invoker
set search_path = ''
as $$
  delete from oneonone_private.usage_limits
  where scope = p_scope and subject = p_subject and lease_id = p_lease;
$$;

create function public.oneonone_purge_limits()
returns void
language sql security invoker
set search_path = ''
as $$
  delete from oneonone_private.usage_limits where expires_at <= statement_timestamp();
$$;

revoke execute on function public.oneonone_reserve_limit(text, text, integer, integer, uuid),
  public.oneonone_release_limit(text, text, uuid), public.oneonone_purge_limits()
  from public, anon, authenticated, service_role;
grant execute on function public.oneonone_reserve_limit(text, text, integer, integer, uuid),
  public.oneonone_release_limit(text, text, uuid), public.oneonone_purge_limits() to service_role;

notify pgrst, 'reload schema';
commit;
