import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automaticReviews, queueReview } from '../server/automatic-review.mjs';
import { HttpError } from '../server/supabase.mjs';
import { RequestLimitError } from '../server/request-limits.mjs';

const config = { deepgramKey: 'test', openAiKey: 'test', openAiModel: 'test-model' };
const segments = [{ speaker: '0', start: 0, end: 4, text: '引き継ぎの話をしましょう。' }];
const initialDraft = { summary: { text: '引き継ぎを相談した。', sources: [1] } };
const due = '2026-12-16T00:00:00.000Z';

function fixture() {
  const row = {
    id: 'session', owner_id: 'owner', mentee_id: 'mentee', audio_key: 'owner/session/first.mp3',
    audio_ready: true, audio_type: 'audio/mpeg', held_on: '2026-12-16',
    audio_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    summary: '以前に確定した要点', ...queueReview(), review_after: due,
  };
  const db = {
    async data(table, query, { method, body, service }) {
      assert.ok(service);
      if (table === 'mentees') {
        assert.equal(query.owner_id, 'eq.owner');
        assert.equal(query.id, 'eq.mentee');
        return [{ ratings: {}, rated_on: null }];
      }
      if (method === 'PATCH') {
        for (const [key, value] of Object.entries(query)) {
          assert.ok(value.startsWith('eq.'));
          if (value.slice(3) !== String(row[key])) return [];
        }
        Object.assign(row, body);
        return [structuredClone(row)];
      }
      return ['queued', 'working'].includes(row.review_state) && row.audio_ready
        && row.processing_consent_at && row.review_after <= query.review_after.slice(4) ? [structuredClone(row)] : [];
    },
    async storage() { return new Response('test recording'); },
  };
  return { row, db };
}

test('the queue reuses a saved transcript when drafting is retried after restart', async () => {
  const { row, db } = fixture();
  let transcriptions = 0;
  let drafts = 0;
  const providers = {
    async transcribe() { transcriptions++; return segments; },
    async makeMeetingReview(_config, input) {
      assert.deepEqual(input, segments);
      drafts++;
      if (drafts === 1) throw new HttpError(502, 'Temporary failure');
      return initialDraft;
    },
  };
  await automaticReviews(config, db, providers).drain();
  assert.equal(row.review_state, 'queued');
  assert.deepEqual(row.review_segments, segments);
  row.review_after = due;
  await automaticReviews(config, db, providers).drain();
  assert.equal(row.review_state, 'ready');
  assert.equal(row.summary, '以前に確定した要点');
  assert.deepEqual(row.review_draft, { ...initialDraft, model: 'test-model' });
  assert.equal(transcriptions, 1);
  assert.equal(drafts, 2);
});

test('a replaced recording never receives the result of its previous job', async () => {
  const { row, db } = fixture();
  const providers = {
    async transcribe() { return segments; },
    async makeMeetingReview() {
      Object.assign(row, queueReview(), {
        audio_key: 'owner/session/replacement.mp3',
        review_after: new Date(Date.now() + 60_000).toISOString(),
      });
      return initialDraft;
    },
  };
  await automaticReviews(config, db, providers).drain();
  assert.equal(row.review_state, 'queued');
  assert.equal(row.review_draft, null);
  assert.deepEqual(row.review_segments, []);
});

test('a second worker cannot claim the same recording', async () => {
  const { row, db } = fixture();
  let calls = 0;
  const providers = {
    async transcribe() { calls++; return segments; },
    async makeMeetingReview() { return initialDraft; },
  };
  await Promise.all([
    automaticReviews(config, db, providers).drain(),
    automaticReviews(config, db, providers).drain(),
  ]);
  assert.equal(calls, 1);
  assert.equal(row.review_state, 'ready');
});

test('a busy provider slot defers the job without losing its transcript or retry budget', async () => {
  const { row, db } = fixture();
  const providers = {
    async transcribe() { return segments; },
    async makeMeetingReview() { throw new RequestLimitError('Busy', 30, true); },
  };
  await automaticReviews(config, db, providers).drain();
  assert.equal(row.review_state, 'queued');
  assert.equal(row.review_attempts, 0);
  assert.ok(Date.parse(row.review_after) > Date.now());
  assert.deepEqual(row.review_segments, segments);
});
