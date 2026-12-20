begin;

-- Keep this schema out of the Data API's exposed schemas.
create schema oneonone_private;
revoke all on schema oneonone_private from public, anon, authenticated;
grant usage on schema oneonone_private to authenticated;

create table oneonone_private.gateway (
  singleton boolean primary key default true check (singleton),
  token_hash bytea not null check (octet_length(token_hash) = 32)
);
revoke all on oneonone_private.gateway from public, anon, authenticated;
alter table oneonone_private.gateway enable row level security;

create function oneonone_private.gateway_allowed()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from oneonone_private.gateway
    where token_hash = pg_catalog.sha256(pg_catalog.convert_to(
      coalesce(nullif(pg_catalog.current_setting('request.headers', true), '')::jsonb
        ->> 'x-1on1-gateway', ''), 'UTF8'))
  );
$$;
revoke all on function oneonone_private.gateway_allowed() from public, anon;
grant execute on function oneonone_private.gateway_allowed() to authenticated;

create table public.oneonone_mentees (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  context text not null default '',
  communication_note text not null default '',
  ratings jsonb not null default '{}' check (jsonb_typeof(ratings) = 'object'),
  rated_on date,
  created_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0),
  unique (owner_id, id)
);

create table public.oneonone_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  mentee_id uuid not null,
  held_on date not null,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  summary text not null default '',
  situation text not null default '',
  goal text not null default '',
  options text not null default '',
  will text not null default '',
  mentor_review text not null default '',
  communication_review text not null default '',
  actions jsonb not null default '[]' check (jsonb_typeof(actions) = 'array'),
  segments jsonb not null default '[]' check (jsonb_typeof(segments) = 'array'),
  speaker_roles jsonb not null default '{}' check (jsonb_typeof(speaker_roles) = 'object'),
  consent_at timestamptz,
  audio_key text unique,
  audio_type text,
  audio_expires_at timestamptz,
  audio_ready boolean not null default false,
  created_at timestamptz not null default now(),
  version integer not null default 1 check (version > 0),
  foreign key (owner_id, mentee_id) references public.oneonone_mentees(owner_id, id)
    on delete restrict,
  check (
    (audio_key is null and audio_type is null and audio_expires_at is null and not audio_ready)
    or (audio_key is not null and audio_type is not null and audio_expires_at is not null
      and consent_at is not null
      and audio_key like owner_id::text || '/' || id::text || '/%')
  )
);

create index oneonone_sessions_history
  on public.oneonone_sessions (owner_id, mentee_id, held_on desc, created_at desc);
create index oneonone_sessions_audio_expiry
  on public.oneonone_sessions (audio_expires_at) where audio_key is not null;

alter table public.oneonone_mentees enable row level security;
alter table public.oneonone_sessions enable row level security;
revoke all on public.oneonone_mentees, public.oneonone_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.oneonone_mentees, public.oneonone_sessions to authenticated;
grant select, update on public.oneonone_sessions to service_role;

create policy oneonone_mentees_owner on public.oneonone_mentees
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy oneonone_mentees_gateway on public.oneonone_mentees
  as restrictive for all to authenticated
  using ((select oneonone_private.gateway_allowed()))
  with check ((select oneonone_private.gateway_allowed()));

create policy oneonone_sessions_owner on public.oneonone_sessions
  for all to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

create policy oneonone_sessions_gateway on public.oneonone_sessions
  as restrictive for all to authenticated
  using ((select oneonone_private.gateway_allowed()))
  with check ((select oneonone_private.gateway_allowed()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('oneonone-recordings', 'oneonone-recordings', false, 48000000, array[
  'audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'video/mp4'
]);

-- The application proxies playback and upload after checking the session owner.
create policy oneonone_recordings_server_only on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'oneonone-recordings')
  with check (bucket_id <> 'oneonone-recordings');

commit;
