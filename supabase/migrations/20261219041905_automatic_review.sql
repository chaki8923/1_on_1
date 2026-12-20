begin;

alter table public.oneonone_sessions
  add column reviewed_at timestamptz,
  add column processing_consent_at timestamptz,
  add column review_state text not null default 'idle'
    check (review_state in ('idle', 'queued', 'working', 'ready', 'failed')),
  add column review_run uuid,
  add column review_after timestamptz,
  add column review_attempts integer not null default 0 check (review_attempts between 0 and 3),
  add column review_error text,
  add column review_segments jsonb not null default '[]' check (jsonb_typeof(review_segments) = 'array'),
  add column review_draft jsonb check (review_draft is null or jsonb_typeof(review_draft) = 'object');

-- All records created before this workflow retain their place in the history.
update public.oneonone_sessions set reviewed_at = created_at;

create index oneonone_sessions_review_queue
  on public.oneonone_sessions (review_after, id)
  where review_state in ('queued', 'working') and audio_ready;

-- The worker needs only the assessment, scope and identity of this profile.
grant select (id, owner_id, ratings, rated_on) on public.oneonone_mentees to service_role;

commit;
