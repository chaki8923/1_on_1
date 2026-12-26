import { randomUUID } from 'node:crypto';
import { makeMeetingReview, transcribe } from './providers.mjs';
import { HttpError } from './supabase.mjs';
import { RequestLimitError } from './request-limits.mjs';

const attemptLimit = 3;
const lockDuration = 15 * 60_000;
const iso = (time = Date.now()) => new Date(time).toISOString();

export const clearReview = {
  processing_consent_at: null, review_state: 'idle', review_run: null, review_after: null,
  review_attempts: 0, review_error: null, review_segments: [], review_draft: null,
};

export function queueReview() {
  return { ...clearReview, processing_consent_at: iso(), review_state: 'queued', review_after: iso() };
}

export function automaticReviews(config, db, providers = { transcribe, makeMeetingReview }, forSession) {
  const available = Boolean(config.deepgramKey && config.openAiKey);
  const service = { service: true };
  let running = false;

  async function update(query, fields) {
    const [row] = await db.data('sessions', query, { ...service, method: 'PATCH', body: fields });
    return row;
  }

  async function processNext(sessionId) {
    const [candidate] = await db.data('sessions', {
      select: 'id,audio_key,review_state,review_after,review_attempts',
      ...(sessionId ? { id: 'eq.' + sessionId } : {}),
      processing_consent_at: 'not.is.null', audio_ready: 'eq.true', audio_expires_at: 'gt.' + iso(),
      review_after: 'lte.' + iso(), review_state: 'in.(queued,working)',
      order: 'review_after,id', limit: 1,
    }, service);
    if (!candidate) return false;

    const identity = { id: 'eq.' + candidate.id, audio_key: 'eq.' + candidate.audio_key, audio_ready: 'eq.true' };
    const claim = { ...identity, review_state: 'eq.' + candidate.review_state, review_after: 'eq.' + candidate.review_after };
    if (candidate.review_attempts >= attemptLimit) {
      await update(claim, {
        review_state: 'failed', review_after: null, review_error: '処理が中断されました。再試行できます。',
      });
      return true;
    }
    const row = await update(claim, {
      review_state: 'working', review_run: randomUUID(), review_after: iso(Date.now() + lockDuration),
      review_attempts: candidate.review_attempts + 1, review_error: null,
    });
    if (!row) return true;

    const claimed = { ...identity, review_run: 'eq.' + row.review_run, review_state: 'eq.working' };
    const trackUsage = forSession?.(row);
    let segments = row.review_segments;
    try {
      const [profile] = await db.data('mentees', {
        select: 'ratings,rated_on', owner_id: 'eq.' + row.owner_id, id: 'eq.' + row.mentee_id,
        deleting_at: 'is.null', limit: 1,
      }, service);
      if (!profile) throw new HttpError(422, 'メンティーの回答を読み取れませんでした。');
      if (!segments.length) {
        const audio = await db.storage(row.audio_key);
        segments = await providers.transcribe(config, await audio.arrayBuffer(), row.audio_type, trackUsage);
        if (!await update(claimed, {
          review_segments: segments, review_attempts: 1, review_after: iso(Date.now() + lockDuration),
        })) return true;
        // Start a separate retry budget for drafting once transcription is persisted.
        row.review_attempts = 1;
      }
      const draft = await providers.makeMeetingReview(config, segments, profile, row.held_on, trackUsage);
      await update(claimed, {
        review_state: 'ready', review_after: null, review_draft: { ...draft, model: config.openAiModel },
      });
    } catch (error) {
      if (error instanceof RequestLimitError) {
        await update(claimed, {
          review_state: error.busy ? 'queued' : 'failed',
          review_after: error.busy ? iso(Date.now() + 1000 * error.retryAfter) : null,
          review_attempts: row.review_attempts - 1,
          review_error: error.message,
        });
        return true;
      }
      const terminal = error.status === 422 || [400, 401, 403, 404].includes(error.providerStatus);
      const retry = !terminal && row.review_attempts < attemptLimit;
      const fallback = segments.length ? '下書きの作成が止まりました。' : '文字起こしの処理が止まりました。';
      await update(claimed, {
        review_state: retry ? 'queued' : 'failed',
        review_after: retry ? iso(Date.now() + 12_000 * row.review_attempts) : null,
        review_error: terminal && error.status === 422 ? error.message : fallback,
      });
    }
    return true;
  }

  async function drain() {
    if (!available || running) return;
    running = true;
    try {
      while (await processNext()) {
        // Claim one database row at a time. Other processes can claim different rows.
      }
    } finally {
      running = false;
    }
  }

  return { available, drain, processNext };
}
