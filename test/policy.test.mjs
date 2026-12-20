import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const owner = 'a25b1e1e-5a60-420a-b958-5e77b267562c';
const other = '1ec28d79-6786-4750-b744-324217bbb247';
const mentee = '01751f2a-4c52-4141-922b-b16c394acaaa';
const session = 'e271fa0c-1a8f-47de-a491-fa7733c98a00';
const token = 'test-gateway';

test('Postgres enforces gateway, matching ownership and private Storage', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated;
      create schema storage;
      create table storage.buckets(id text primary key, name text, public boolean,
        file_size_limit bigint, allowed_mime_types text[]);
      create table storage.objects(bucket_id text, name text);
      alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      grant select, insert on storage.objects to authenticated;
      create policy other_app_storage on storage.objects
        for all to authenticated using (true) with check (true);
    `);
    const migration = await readFile(new URL('../supabase/migrations/20261213032826_one_on_one.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    await db.query('insert into oneonone_private.gateway(token_hash) values (sha256(convert_to($1, \'UTF8\')))', [token]);
    await db.query('insert into auth.users values ($1), ($2)', [owner, other]);
    await db.query('insert into public.oneonone_mentees(id, owner_id, name) values ($1, $2, $3)', [mentee, owner, 'テスト']);
    await db.query('insert into public.oneonone_sessions(id, owner_id, mentee_id, held_on, title) values ($1, $2, $3, current_date, $4)', [session, owner, mentee, '定例']);
    await db.exec("insert into storage.objects values ('oneonone-recordings', 'sample.mp3'), ('other-app-bucket', 'sample.mp3')");

    const reviewMigration = await readFile(new URL('../supabase/migrations/20261219041905_automatic_review.sql', import.meta.url), 'utf8');
    await db.exec(reviewMigration);
    const costsMigration = await readFile(new URL('../supabase/migrations/20261220024825_meeting_processing_costs.sql', import.meta.url), 'utf8');
    await db.exec(costsMigration);
    const removalMigration = await readFile(new URL('../supabase/migrations/20261220025441_mentee_removal.sql', import.meta.url), 'utf8');
    await db.exec(removalMigration);
    await db.exec(await readFile(new URL('../supabase/migrations/20261220091112_private_upload_parts.sql', import.meta.url), 'utf8'));
    const { rows } = await db.query('select reviewed_at = created_at as migrated, review_state from public.oneonone_sessions');
    assert.deepEqual(rows, [{ migrated: true, review_state: 'idle' }]);
    await db.exec('set role service_role');
    assert.equal((await db.query('select ratings, rated_on from public.oneonone_mentees')).rows.length, 1);
    const insertUsage = ownerId => db.query(`
      insert into public.oneonone_processing_usage
        (id, owner_id, session_id, provider, model, usd_nanos, jpy_per_usd, exchange_rate_on)
      values (gen_random_uuid(), $1, $2, 'deepgram', 'nova-3', 129000000, 161, current_date)`, [ownerId, session]);
    const stage = ownerId => db.query(`insert into public.oneonone_upload_parts
      (owner_id, session_id, upload_id, part, payload, expires_at)
      values ($1, $2, gen_random_uuid(), 0, repeat('x', 24), now() + interval '30 minutes')`, [ownerId, session]);
    await assert.rejects(stage(other), { code: '23503' });
    await stage(owner);
    await insertUsage(owner);
    await assert.rejects(insertUsage(other), { code: '23503' });
    await db.exec('reset role');

    await db.exec('set role authenticated');
    const claims = async (user, header) => {
      await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.headers', $2, false)",
        [user, JSON.stringify(header ? { 'x-1on1-gateway': header } : {})]);
    };
    const visible = async () => (await db.query('select owner_id from public.oneonone_sessions')).rows;
    const visibleUsage = async () => (await db.query('select provider, usd_nanos from public.oneonone_processing_usage')).rows;

    await claims(owner);
    assert.deepEqual(await visible(), []);
    assert.deepEqual(await visibleUsage(), []);
    await claims(owner, 'incorrect-header');
    assert.deepEqual(await visible(), []);
    await claims(other, token);
    assert.deepEqual(await visible(), []);
    assert.deepEqual(await visibleUsage(), []);
    assert.equal((await db.query("update public.oneonone_sessions set title = 'other' returning id")).rows.length, 0);
    assert.deepEqual((await db.query('select review_draft, review_segments from public.oneonone_sessions')).rows, []);
    assert.equal((await db.query("update public.oneonone_sessions set review_state = 'ready' returning id")).rows.length, 0);

    await assert.rejects(db.query('insert into public.oneonone_sessions(owner_id, mentee_id, held_on, title) values ($1, $2, current_date, $3)',
      [other, mentee, '別ユーザー']), { code: '23503' });
    await claims(owner, token);
    await assert.rejects(db.query('select payload from public.oneonone_upload_parts'), { code: '42501' });
    await assert.rejects(stage(owner), { code: '42501' });
    assert.deepEqual(await visible(), [{ owner_id: owner }]);
    assert.deepEqual(await visibleUsage(), [{ provider: 'deepgram', usd_nanos: 129000000 }]);
    await assert.rejects(db.query('update public.oneonone_processing_usage set usd_nanos = 0'), { code: '42501' });
    await db.query('insert into public.oneonone_sessions(owner_id, mentee_id, held_on, title) values ($1, $2, current_date, $3)',
      [owner, mentee, '新規']);
    assert.deepEqual((await db.query("select reviewed_at, processing_consent_at, review_state from public.oneonone_sessions where title = '新規'")).rows,
      [{ reviewed_at: null, processing_consent_at: null, review_state: 'idle' }]);
    assert.equal((await db.query("update public.oneonone_sessions set title = 'updated' where id = $1 returning id", [session])).rows.length, 1);
    await assert.rejects(db.query('update public.oneonone_mentees set owner_id = $1 where id = $2', [other, mentee]), { code: '42501' });
    assert.deepEqual((await db.query('select bucket_id from storage.objects')).rows, [{ bucket_id: 'other-app-bucket' }]);
    await assert.rejects(db.exec("insert into storage.objects values ('oneonone-recordings', 'new.mp3')"), { code: '42501' });
    await db.query('update public.oneonone_mentees set deleting_at = now() where id = $1', [mentee]);
    await assert.rejects(db.query('insert into public.oneonone_sessions(owner_id, mentee_id, held_on, title) values ($1, $2, current_date, $3)',
      [owner, mentee, '削除中']), { code: '23514' });
    await assert.rejects(db.query(`update public.oneonone_sessions
      set audio_key = $1, audio_type = 'audio/mpeg', audio_expires_at = now(), consent_at = now() where id = $2`,
    [owner + '/' + session + '/test.mp3', session]), { code: '23514' });
    await db.query('delete from public.oneonone_sessions where id = $1', [session]);
    assert.deepEqual(await visibleUsage(), []);

    await db.exec('reset role; set role service_role');
    assert.deepEqual((await db.query('select * from public.oneonone_upload_parts')).rows, []);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select payload from public.oneonone_upload_parts'), { code: '42501' });
    await assert.rejects(db.query('select id from public.oneonone_sessions'), { code: '42501' });
  } finally {
    await db.close();
  }
});
