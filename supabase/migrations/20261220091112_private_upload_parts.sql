begin;

-- Only ciphertext is staged here. The one-time key arrives with the final request.
create unlogged table public.oneonone_upload_parts (
  owner_id uuid not null,
  session_id uuid not null,
  upload_id uuid not null,
  part smallint not null check (part between 0 and 11),
  payload text not null check (octet_length(payload) between 24 and 5333356),
  expires_at timestamptz not null,
  primary key (owner_id, session_id, part),
  foreign key (owner_id, session_id) references public.oneonone_sessions (owner_id, id) on delete cascade
);
create index oneonone_upload_parts_expiry on public.oneonone_upload_parts (expires_at);
alter table public.oneonone_upload_parts enable row level security;
revoke all on public.oneonone_upload_parts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.oneonone_upload_parts to service_role;

commit;
