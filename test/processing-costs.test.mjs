import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processingCosts, summarizeCosts } from '../server/processing-costs.mjs';
import { makeDraft, transcribe } from '../server/providers.mjs';
import { requestLimits } from '../server/request-limits.mjs';

const config = {
  deepgramKey: 'test', deepgramHost: 'https://api.deepgram.com',
  openAiKey: 'test', openAiModel: 'gpt-6-luna', gatewayToken: 'test-gateway',
};
const session = { id: 'session', owner_id: 'owner' };

function fixture(blockedScope) {
  const attempts = new Map();
  const reservations = [];
  const releases = [];
  const db = {
    async rpc(name, body) {
      if (name === 'reserve_limit') {
        reservations.push(body);
        return body.p_scope === blockedScope ? 120 : 0;
      }
      assert.equal(name, 'release_limit');
      releases.push(body.p_lease);
    },
    async data(table, query, { service, method, body }) {
      assert.equal(table, 'processing_usage');
      assert.equal(service, true);
      if (method === 'POST') {
        assert.equal(body.owner_id, session.owner_id);
        assert.equal(body.session_id, session.id);
        attempts.set(body.id, { ...body, usd_nanos: null, usage: null });
      } else {
        const entry = attempts.get(query.id.slice(3));
        assert.ok(entry);
        assert.equal(query.owner_id, 'eq.' + entry.owner_id);
        assert.equal(query.session_id, 'eq.' + entry.session_id);
        Object.assign(entry, body);
      }
    },
  };
  return { attempts, reservations, releases, costs: processingCosts(config, db, requestLimits(config, db)) };
}

test('counts actual Deepgram and OpenAI usage, including a failed draft with billed usage', async t => {
  const { attempts, costs } = fixture();
  assert.equal(Math.round(costs.thirtyMinuteQuote.jpy), 21);
  const track = costs.forSession(session);
  const payloads = [
    { metadata: { duration: 1800, channels: 1, request_id: 'dg-1' }, results: {
      utterances: [{ speaker: 0, start: 0, end: 3, transcript: 'こんにちは。' }],
    } },
    { id: 'resp-1', status: 'incomplete', usage: {
      input_tokens: 10_000, input_tokens_details: { cached_tokens: 2000, cache_write_tokens: 1000,
        cache_write_tokens_details: { ttl_12h_tokens: 200 } },
      output_tokens: 3000, output_tokens_details: { reasoning_tokens: 1000 },
    } },
    { id: 'resp-2', status: 'completed', usage: { input_tokens: 10_000, output_tokens: 1000 },
      output: [{ content: [{ type: 'output_text', text: '{"summary":"確認"}' }] }] },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(payloads.shift()));
  await transcribe(config, new Uint8Array([1]), 'audio/wav', track);
  await assert.rejects(makeDraft(config, 'こんにちは。', track), { status: 422 });
  await makeDraft(config, 'こんにちは。', track);
  const result = summarizeCosts([...attempts.values()]);
  assert.equal(result.attempts, 3);
  assert.equal(result.unpriced, 0);
  assert.equal(result.parts.deepgram.usdNanos, 129_000_000);
  assert.equal(result.parts.deepgram.attempts, 1);
  assert.equal(result.parts.openai.usdNanos, 3_870_000);
  assert.deepEqual([...attempts.values()].map(row => row.provider_request_id), ['dg-1', 'resp-1', 'resp-2']);
});

test('keeps one row per outbound attempt and leaves missing amounts unpriced', async () => {
  const { attempts, costs } = fixture();
  const track = costs.forSession(session);
  await track('deepgram', 'nova-3', async record => {
    await record({ requestId: 'dg-1', raw: { seconds: 60, channels: 1 } });
    await record({ requestId: 'dg-1', raw: { seconds: 60, channels: 1 } });
  });
  await assert.rejects(track('openai', 'gpt-6-luna', () => {
    throw new Error('Timed out');
  }), /Timed out/);
  const result = summarizeCosts([...attempts.values()]);
  assert.equal(result.attempts, 2);
  assert.equal(result.unpriced, 1);
  assert.equal(result.usdNanos, 4_300_000);
  assert.equal(result.parts.openai.usdNanos, null);
  assert.equal(summarizeCosts([]).usdNanos, null);
});

test('reserves a shared provider slot and releases it when a daily quota rejects processing', async () => {
  const { attempts, reservations, releases, costs } = fixture('openai');
  const track = costs.forSession(session);
  await assert.rejects(track('openai', config.openAiModel, assert.fail), { status: 429, retryAfter: 120 });
  assert.deepEqual(reservations.map(entry => [entry.p_scope, entry.p_max]), [['provider_work', 1], ['openai', 20]]);
  assert.deepEqual(releases, [reservations[0].p_lease]);
  assert.equal(attempts.size, 0);
});
