begin;

alter table public.oneonone_mentees add column deleting_at timestamptz;
alter table public.oneonone_sessions add column audio_upload_until timestamptz;

create index oneonone_mentees_pending_removal
  on public.oneonone_mentees (deleting_at, id) where deleting_at is not null;

grant select (deleting_at), delete on public.oneonone_mentees to service_role;
grant delete on public.oneonone_sessions to service_role;

-- Serialize new sessions and recording reservations with the removal marker.
create function oneonone_private.guard_mentee_writes()
returns trigger
language plpgsql security invoker
set search_path = ''
as $$
declare
  removal_started timestamptz;
begin
  if tg_op = 'UPDATE' and (new.audio_key is null or new.audio_key is not distinct from old.audio_key) then
    return new;
  end if;
  select deleting_at into removal_started
  from public.oneonone_mentees
  where owner_id = new.owner_id and id = new.mentee_id
  for share;
  if removal_started is not null then
    raise exception 'Mentee removal is in progress' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function oneonone_private.guard_mentee_writes() from public, anon, authenticated;

create trigger oneonone_block_session_changes_during_removal
  before insert or update of audio_key on public.oneonone_sessions
  for each row execute function oneonone_private.guard_mentee_writes();

commit;
