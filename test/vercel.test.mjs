import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import handler from '../api/index.mjs';
import { createApp } from '../server/app.mjs';
import { OFFICE_IP } from '../server/access.mjs';
import { readConfig } from '../server/config.mjs';
import { uploadParts, partLimit } from '../server/upload.mjs';
import { sendRecording } from '../public/upload.js';

const firstIp = '192.0.2.10';
const secondIp = '198.51.100.20';
const firstNetwork = { 'x-vercel-forwarded-for': firstIp };
const secondNetwork = { 'x-vercel-forwarded-for': secondIp };
const origin = 'https://kasane.example.test';
const owner = crypto.randomUUID();
const session = crypto.randomUUID();
const mentee = crypto.randomUUID();
const upload = crypto.randomUUID();
const base = '/sessions/' + session;
const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';
const config = {
  vercel: true, production: true, origin, ffmpeg,
  allowedIps: new Set([firstIp, secondIp]),
  gatewayToken: 'test-gateway', deepgramKey: 'test', openAiKey: 'test', openAiModel: 'test',
};

async function listen(t, app) {
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  return (path, options) => fetch(url + path, options);
}

test('Vercel uses only the configured IPs and rejects invalid, missing or untrusted addresses', async t => {
  const env = process.env;
  process.env = { VERCEL: '1' };
  t.after(() => { process.env = env; });
  const request = await listen(t, handler);
  assert.equal((await request('/', { headers: firstNetwork })).status, 403);
  for (const invalid of [firstIp + ',*', firstIp + ',192.0.2.0/24', firstIp + ',']) {
    process.env.KASANE_ALLOWED_IPS = invalid;
    assert.equal((await request('/', { headers: firstNetwork })).status, 403);
  }
  process.env.KASANE_ALLOWED_IPS = firstIp + ', ' + secondIp;
  const forged = { 'x-1on1-source-ip': firstIp, 'x-forwarded-for': firstIp };
  for (const path of ['/', '/app.js', '/api/me']) {
    for (const ip of ['', '203.0.113.9', OFFICE_IP, firstIp + ', 203.0.113.9']) {
      const headers = { ...forged, 'x-vercel-forwarded-for': ip };
      assert.equal((await request(path, { headers })).status, 403);
    }
  }
  assert.equal((await request('/api/maintenance', { headers: firstNetwork })).status, 403);
  assert.equal((await request('/', { headers: firstNetwork })).status, 503);
  assert.equal((await request('/', { headers: secondNetwork })).status, 503);
  delete process.env.KASANE_ALLOWED_IPS;
  process.env.CRON_SECRET = 'a'.repeat(40);
  assert.equal((await request('/api/maintenance', { headers: { authorization: 'Bearer ' + 'b'.repeat(40) } })).status, 403);
  assert.equal((await request('/api/maintenance', { headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } })).status, 503);
  Object.assign(process.env, {
    NODE_ENV: 'development', VERCEL_PROJECT_PRODUCTION_URL: 'kasane.example.test',
    KASANE_ALLOWED_IPS: firstIp + ',' + secondIp,
    SUPABASE_URL: 'https://storage.example.test', SUPABASE_GATEWAY_TOKEN: 'a'.repeat(64),
    SUPABASE_PUBLISHABLE_KEY: 'test-public', SUPABASE_SECRET_KEY: 'test-private',
  });
  assert.equal(readConfig(process.env, true).production, true);
  assert.equal(readConfig(process.env, true).origin, origin);
  for (const headers of [firstNetwork, secondNetwork]) {
    assert.equal((await request('/app.js', { headers })).status, 200);
    assert.equal((await request('/api/me', { headers })).status, 401);
  }
  assert.equal((await request('/api/auth/code', { method: 'POST', headers: { ...firstNetwork, origin: 'https://other.test' } })).status, 403);
});

function fixture() {
  const row = { owner_id: owner, id: session, mentee_id: mentee, review_state: 'idle', held_on: '2026-12-20' };
  const chunks = new Map();
  const reservations = [];
  const db = {
    async rpc(name, body) {
      if (name === 'reserve_limit') {
        reservations.push(body.p_scope);
        return 0;
      }
      assert.equal(name, 'release_limit');
    },
    async auth(_path, _body, token) {
      return { id: token === 'owner' ? owner : crypto.randomUUID() };
    },
    async data(table, query, { method, body, service, upsert }) {
      if (table === 'upload_parts') {
        assert.ok(service);
        if (method === 'POST') {
          assert.ok(upsert);
          assert.equal(body.owner_id, owner);
          assert.equal(body.session_id, session);
          assert.ok(Date.parse(body.expires_at) > Date.now());
          chunks.set('eq.' + body.part, body.payload);
          return [{ part: body.part }];
        }
        assert.equal(query.session_id, 'eq.' + session);
        assert.equal(query.owner_id, 'eq.' + owner);
        assert.equal(query.upload_id, 'eq.' + upload);
        if (method === 'DELETE') return chunks.clear();
        return chunks.has(query.part) ? [{ payload: chunks.get(query.part) }] : [];
      }
      if (!service && query.owner_id !== 'eq.' + owner) return [];
      if (table === 'mentees') return [{ id: mentee, owner_id: owner, ratings: {} }];
      assert.equal(table, 'sessions');
      assert.equal(query.id, 'eq.' + session);
      if (method === 'PATCH') Object.assign(row, body);
      return [structuredClone(row)];
    },
    async storage(key, options) {
      assert.equal(key, owner + '/' + session + '/' + upload + '.mp3');
      if (options?.method === 'POST') {
        assert.equal(options.type, 'audio/mpeg');
        db.audio = options.body;
        return new Response();
      }
      return new Response(db.audio);
    },
  };
  return { row, chunks, db, reservations };
}

test('incomplete, reordered or altered temporary audio cannot be assembled', async () => {
  const { db, row, chunks } = fixture();
  const parts = uploadParts(db);
  const blob = new Blob([new Uint8Array(8_000_001)], { type: 'audio/webm' });
  const meta = await sendRecording(async (path, _method, body) => {
    if (path.endsWith('/complete')) return body;
    await parts.save(row, upload, Number(path.split('/').pop()), Buffer.from(await body.arrayBuffer()));
  }, base, blob, { 'X-Upload-Id': upload }, true);
  const first = chunks.get('eq.0');
  chunks.set('eq.0', chunks.get('eq.1'));
  await assert.rejects(parts.assemble(row, upload, meta), { status: 409 });
  chunks.set('eq.0', first);
  chunks.delete('eq.2');
  await assert.rejects(parts.assemble(row, upload, meta), { status: 409 });
  await assert.rejects(parts.assemble(row, upload, { ...meta, size: meta.size - 1 }), { status: 409 });
});

test('recording passes IP, auth, consent and upload limits, queues one review after conversion', async t => {
  const { db, chunks, row, reservations } = fixture();
  const tasks = [];
  const providers = {
    async transcribe(_config, audio) {
      assert.equal(audio.byteLength, db.audio.length);
      return [{ text: 'テスト', start: 0, end: 5, speaker: '0' }];
    },
    async makeMeetingReview() { return { summary: 'テストの要点' }; },
  };
  const { app } = createApp({ ...config, waitUntil: promise => tasks.push(promise) }, db, providers);
  const request = await listen(t, app);
  const auth = { ...firstNetwork, origin, cookie: '__Host-1on1_access=owner' };
  const path = '/api' + base + '/audio/parts/0';
  const binary = { ...auth, 'X-Upload-Id': upload, 'content-type': 'application/octet-stream' };
  assert.equal((await request(path, { method: 'POST', headers: binary, body: 'x' })).status, 400);
  const other = { ...binary, cookie: '__Host-1on1_access=other', 'X-Recording-Consent': 'confirmed' };
  assert.equal((await request(path, { method: 'POST', headers: other, body: 'x' })).status, 404);
  assert.equal(chunks.size, 0);

  const duration = process.env.KASANE_LONG_TEST ? 1800 : 8;
  const { stdout } = await promisify(execFile)(ffmpeg, [
    '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', String(duration),
    '-b:a', '48k', '-c:a', 'libopus', '-vbr', 'off', '-f', 'webm', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 48_000_000 });
  const file = new Blob(duration === 1800 ? [stdout] : [stdout, new Uint8Array(4_000_000)], { type: 'audio/webm' });
  let parts = 0;
  let completion;
  const api = async (path, method, body, headers) => {
    const binary = body instanceof Blob;
    if (binary) {
      parts++;
      assert.ok(body.size <= partLimit);
      assert.ok(!Buffer.from(await body.arrayBuffer()).subarray(0, 16).equals(stdout.subarray(0, 16)));
    } else {
      completion = () => api(path, method, body, headers);
    }
    const res = await request('/api' + path, {
      method, body: binary ? body : JSON.stringify(body), headers: {
        ...auth, ...headers, 'X-Recording-Consent': 'confirmed',
        'Content-Type': binary ? 'application/octet-stream' : 'application/json',
      },
    });
    assert.equal(res.status, binary ? 204 : 201);
    return binary ? null : res.json();
  };
  const saved = await sendRecording(api, base, file, {
    'X-Upload-Id': upload, 'X-Processing-Consent': 'confirmed',
  }, true);
  assert.ok(parts >= 2);
  assert.equal(saved.review_state, 'queued');
  assert.ok(saved.audio_ready);
  assert.equal(chunks.size, 0);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
  assert.equal(row.review_state, 'ready');
  assert.equal((await completion()).review_state, 'ready');
  assert.equal(tasks.length, 1);
  assert.deepEqual(reservations, ['recording_work', 'recording']);
  if (duration === 1800) {
    assert.ok(db.audio.length > 10_700_000);
    t.diagnostic(JSON.stringify({ duration, input: file.size, parts, mp3: db.audio.length }));
  }
});
