import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.mjs';
import { HttpError } from '../server/supabase.mjs';

test('Postgres shares quota state and protects active leases from stale releases', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema oneonone_private;
    `);
    await db.exec(await readFile(new URL('../supabase/migrations/20261226021643_oneonone_usage_limits.sql', import.meta.url), 'utf8'));
    const subject = 'a'.repeat(64);
    const lease = crypto.randomUUID();
    const reserve = async (scope, max, token = null) => (await db.query(
      'select public.oneonone_reserve_limit($1, $2, $3, 60, $4) as retry', [scope, subject, max, token],
    )).rows[0].retry;
    const release = token => db.query('select public.oneonone_release_limit($1, $2, $3)', ['work', subject, token]);

    await db.exec('set role anon');
    await assert.rejects(reserve('count', 2), { code: '42501' });
    await db.exec('set role authenticated');
    await assert.rejects(reserve('count', 2), { code: '42501' });
    await db.exec('set role service_role');
    assert.equal(await reserve('count', 2), 0);
    assert.equal(await reserve('count', 2), 0);
    assert.ok(await reserve('count', 2) > 0);
    assert.equal(await reserve('work', 1, lease), 0);
    await release(crypto.randomUUID());
    assert.ok(await reserve('work', 1, crypto.randomUUID()) > 0);
    await release(lease);
    assert.equal(await reserve('work', 1, crypto.randomUUID()), 0);
    await db.exec("update oneonone_private.usage_limits set expires_at = now() - interval '1 second' where scope = 'count'");
    assert.equal(await reserve('count', 2), 0);
    assert.equal(await reserve('count', 2), 0);
    assert.ok(await reserve('count', 2) > 0);
    await db.exec("update oneonone_private.usage_limits set expires_at = now() - interval '1 second' where scope = 'count'");
    await db.exec('select public.oneonone_purge_limits()');
    const { rows } = await db.query('select scope from oneonone_private.usage_limits');
    assert.deepEqual(rows, [{ scope: 'work' }]);
  } finally {
    await db.close();
  }
});

test('OTP routes use shared limits and reject excess attempts before calling Auth', async t => {
  const counts = new Map();
  const upstream = [];
  const origin = 'http://localhost:3030';
  const db = {
    async rpc(name, args) {
      assert.equal(name, 'reserve_limit');
      assert.match(args.p_subject, /^[a-f0-9]{64}$/);
      const key = args.p_scope + args.p_subject;
      const attempts = (counts.get(key) || 0) + 1;
      counts.set(key, attempts);
      return attempts > args.p_max ? 42 : 0;
    },
    async auth(path, body) {
      upstream.push([path, body.email]);
      if (path === 'verify') throw new HttpError(401, 'Wrong code');
    },
  };
  const { app } = createApp({ origin, gatewayToken: 'test-gateway', production: false }, db);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const api = (route, email) => fetch(`http://127.0.0.1:${server.address().port}/api/auth/${route}`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code: '000000' }),
  });

  for (let index = 0; index < 4; index++) assert.equal((await api('code', 'Mentor@example.test')).status, 200);
  const limitedSend = await api('code', 'mentor@example.test');
  assert.equal(limitedSend.status, 429);
  assert.equal(limitedSend.headers.get('retry-after'), '42');
  for (let index = 0; index < 8; index++) assert.equal((await api('verify', 'mentor@example.test')).status, 401);
  assert.equal((await api('verify', 'Mentor@example.test')).status, 429);
  assert.equal(upstream.length, 12);
  assert.ok(upstream.every(([, email]) => email === 'mentor@example.test'));
  assert.equal(counts.size, 4);
});
