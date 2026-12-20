import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { OFFICE_IP, officeAccess } from '../server/access.mjs';
import { deepgramSegments, resolveDue } from '../server/providers.mjs';
import { HttpError } from '../server/supabase.mjs';
import { assessNeeds, needScores, ratingKeys } from '../public/communication.js';

const owner = 'a25b1e1e-5a60-420a-b958-5e77b267562c';
const other = '1ec28d79-6786-4750-b744-324217bbb247';
const session = 'e271fa0c-1a8f-47de-a491-fa7733c98a00';
const origin = 'https://app.example.jp';

test('only the trusted loopback proxy and approved office address pass production IP checks', () => {
  assert.equal(officeAccess(true, '127.0.0.1', OFFICE_IP), true);
  assert.equal(officeAccess(true, '127.0.0.1', '203.0.113.1'), false);
  assert.equal(officeAccess(true, '127.0.0.1', undefined), false);
  assert.equal(officeAccess(true, '203.0.113.1', OFFICE_IP), false);
  assert.equal(officeAccess(false, '127.0.0.1', undefined), true);
});

test('protected endpoints require login, same origin for writes and an owned session', async () => {
  const db = {
    async auth(path, _body, token) {
      if (path === 'user' && token === 'owner') return { id: owner, email: 'owner@example.test' };
      if (path === 'user' && token === 'other') return { id: other, email: 'other@example.test' };
      throw new HttpError(401, 'Unauthorized');
    },
    async data(table, query, { token }) {
      assert.equal(table, 'sessions');
      assert.equal(query.id, 'eq.' + session);
      const allowedOwner = token === 'owner' ? owner : other;
      assert.equal(query.owner_id, 'eq.' + allowedOwner);
      return allowedOwner === owner ? [{ id: session, owner_id: owner, title: 'テスト' }] : [];
    },
    async storage() { assert.fail('Audio storage should not be called without an owned recording'); },
  };
  const { app } = createApp({ production: true, origin }, db);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/sessions/' + session;
    const office = { 'X-1on1-Source-IP': OFFICE_IP };
    const auth = token => ({ ...office, Cookie: '__Host-1on1_access=' + token });

    assert.equal((await fetch(base, { headers: { Cookie: '__Host-1on1_access=owner' } })).status, 403);
    assert.equal((await fetch(base, { headers: office })).status, 401);
    assert.equal((await fetch(base, { headers: auth('other') })).status, 404);
    assert.equal((await fetch(base + '/audio', { headers: auth('other') })).status, 404);
    assert.equal((await fetch(base + '/review', { headers: auth('other') })).status, 404);
    assert.equal((await fetch(base + '/cost', { headers: auth('other') })).status, 404);
    assert.equal((await fetch(base + '/audio', { headers: auth('owner') })).status, 404);
    assert.equal((await fetch(base, { method: 'DELETE', headers: auth('owner') })).status, 403);
    const result = await fetch(base, { headers: auth('owner') });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal((await result.json()).id, session);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('speaker labels keep their timestamp and support unknown speakers', () => {
  assert.deepEqual(deepgramSegments({ results: { utterances: [
    { speaker: 0, start: 0.2, end: 1.5, transcript: ' こんにちは ' },
    { speaker: 1, start: 2.1, end: 3.5, transcript: 'よろしくお願いします' },
    { start: 4, end: 6, transcript: '面談を始めましょう' },
  ] } }), [
    { speaker: '0', start: 0.2, end: 1.5, text: 'こんにちは' },
    { speaker: '1', start: 2.1, end: 3.5, text: 'よろしくお願いします' },
    { speaker: '?', start: 4, end: 6, text: '面談を始めましょう' },
  ]);
});

test('deadlines are resolved from cited wording and the meeting date', () => {
  assert.equal(resolveDue('金曜日', '2026-12-16'), '2026-12-18');
  assert.equal(resolveDue('来週月曜日', '2026-12-16'), '2026-12-21');
  assert.equal(resolveDue('明日までに', '2026-12-31'), '2027-01-01');
  assert.equal(resolveDue('１２月１８日', '2026-12-16'), '2026-12-18');
  assert.equal(resolveDue('金曜日', '2026-12-18'), null);
  assert.equal(resolveDue('今週月曜日', '2026-12-16'), null);
  assert.equal(resolveDue('近日中', '2026-12-16'), null);
  assert.equal(resolveDue('2027年2月29日', '2026-12-16'), null);
});

test('profile averages exclude unanswered items', () => {
  const [safety, belonging, impact] = needScores({ safety: 5, achievement: 2, contribution: 5 });
  assert.equal(safety.value, 5);
  assert.equal(safety.count, 1);
  assert.equal(belonging.value, null);
  assert.equal(impact.value, 3.5);
  assert.equal(impact.count, 2);
});

test('complete answers calculate all tied types and recalculate after editing', () => {
  const ratings = Object.fromEntries(ratingKeys.map(key => [key, 2]));
  Object.assign(ratings, { safety: 4, health: 5, humor: 4, curiosity: 4, learning: 5, creativity: 5 });
  const profile = { ratings, rated_on: '2026-12-13' };
  assert.deepEqual(assessNeeds(profile).leaders.map(({ label, value }) => [label, value]), [
    ['生存', 4.5], ['楽しみ', 4.5],
  ]);
  Object.assign(ratings, { autonomy: 5, change: 5, identity: 5 });
  assert.deepEqual(assessNeeds(profile).leaders.map(({ label }) => label), ['自由']);
  assert.deepEqual(assessNeeds({ ...profile, rated_on: null }).leaders, []);
  delete ratings.safety;
  assert.deepEqual(assessNeeds(profile).leaders, []);
});

test('registration requires all answers and existing partial profiles must complete before a new session', async () => {
  const personId = '01751f2a-4c52-4141-922b-b16c394acaaa';
  const legacy = {
    id: personId, owner_id: owner, name: 'テスト', context: '', communication_note: '',
    ratings: { safety: 4 }, rated_on: '2026-12-13', version: 1,
  };
  const profile = {
    name: 'テスト', context: '', communication_note: '',
    ratings: Object.fromEntries(ratingKeys.map(key => [key, 3])),
    rated_on: '2026-12-13',
  };
  let saved = { ...legacy };
  const calls = [];
  const db = {
    async auth() { return { id: owner, email: 'owner@example.test' }; },
    async data(table, _query, { method, body }) {
      if (!method) return [saved];
      calls.push([table, method]);
      if (method === 'PATCH') {
        saved = { ...saved, ...body };
        return [saved];
      }
      return [{ id: session, ...body }];
    },
  };
  const { app } = createApp({ origin, production: false }, db);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port + '/api/mentees';
    const readWrite = (path, method, payload) => fetch(base + path, {
      method, headers: { Origin: origin, Cookie: '1on1_access=owner', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const { id, owner_id, ...legacyFields } = legacy;
    const postSession = () => readWrite('/' + personId + '/sessions', 'POST', { held_on: '2026-12-13', title: '定例' });
    assert.equal((await readWrite('', 'POST', { ...profile, ratings: {} })).status, 400);
    assert.equal((await readWrite('', 'POST', { ...profile, ratings: { ...profile.ratings, safety: 6 } })).status, 400);
    assert.equal((await postSession()).status, 409);
    assert.deepEqual(calls, []);
    assert.equal((await readWrite('', 'POST', profile)).status, 201);
    assert.equal((await readWrite('/' + personId, 'PATCH', { ...legacyFields, name: '更新名' })).status, 200);
    assert.equal((await readWrite('/' + personId, 'PATCH', { ...legacyFields, version: 2, ratings: { safety: 5 } })).status, 400);
    assert.equal((await readWrite('/' + personId, 'PATCH', { ...profile, version: 2 })).status, 200);
    assert.equal((await postSession()).status, 201);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
