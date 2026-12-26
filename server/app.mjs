import express from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { accessLayer } from './access.mjs';
import { HttpError, supabase } from './supabase.mjs';
import { audioLimit, hasPlayableAudio, recordings } from './recording.mjs';
import { uploadParts, partLimit, partNumber, completion } from './upload.mjs';
import { makeDraft, transcribe } from './providers.mjs';
import { automaticReviews, clearReview, queueReview } from './automatic-review.mjs';
import { processingCosts, summarizeCosts } from './processing-costs.mjs';
import { requestLimits, RequestLimitError } from './request-limits.mjs';
import { menteeRemoval } from './mentee-removal.mjs';
import {
  approvalSchema, confirmReviewSchema, emailSchema, menteeCreateSchema, menteeUpdateSchema, otpSchema, parse,
  sessionSchema, sessionUpdateSchema, setActionSchema, transcribeSchema, uuid,
} from './validation.mjs';
import { hasCompleteNeeds, ratingKeys } from '../public/communication.js';

const publicPath = fileURLToPath(new URL('../public/', import.meta.url));
const sessionOverview = 'id,mentee_id,held_on,title,summary,situation,goal,will,mentor_review,communication_review,actions,version,reviewed_at,review_state';
const pendingReview = row => ['queued', 'working', 'ready'].includes(row.review_state);

function requireRow(rows) {
  if (!rows[0]) throw new HttpError(404, '記録が見つかりません。');
  return rows[0];
}

function ownerData(db, user) {
  return (table, query, options) => db.data(table, options?.method === 'POST' ? query : { ...query, owner_id: 'eq.' + user.id }, {
    ...options, token: user.token,
  });
}

async function list(data, table, query) {
  const results = [];
  const limit = 250;
  for (let offset = 0; ; offset += limit) {
    const rows = await data(table, { ...query, offset, limit });
    results.push(...rows);
    if (rows.length < limit) return results;
  }
}

function timestamp(seconds) {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  return minutes + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

export function createApp(config, db = supabase(config), reviewProviders) {
  const app = express();
  const access = accessLayer(config, db);
  const limits = requestLimits(config, db);
  const audio = recordings(db, config.ffmpeg, limits);
  const parts = config.vercel ? uploadParts(db) : null;
  const removal = menteeRemoval(db, audio);
  const costs = processingCosts(config, db, limits);
  const reviews = automaticReviews(config, db, reviewProviders, costs.forSession);
  function continueReview(row) {
    if (config.waitUntil && reviews.available && ['queued', 'working'].includes(row.review_state)
      && Date.parse(row.review_after) <= Date.now()) {
      config.waitUntil(reviews.processNext(row.id).catch(() => console.warn('Review will be retried.')));
    }
    return row;
  }
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
    });
    next();
  });
  app.use(access.network, access.origin);
  app.use('/api', express.json({ limit: '8mb' }));

  app.post('/api/auth/code', async (req, res) => {
    const email = parse(emailSchema, req.body).email.toLowerCase();
    await limits.otp('send', req.sourceIp, email);
    try {
      await db.auth('otp', { email, create_user: false });
    } catch (error) {
      if (error.status === 429) throw new HttpError(429, '少し待ってからコードを再送してください。');
      if (![400, 403, 404, 422].includes(error.status)) throw error;
    }
    res.json({ sent: true });
  });

  app.post('/api/auth/verify', async (req, res) => {
    const { email: address, code } = parse(otpSchema, req.body);
    const email = address.toLowerCase();
    await limits.otp('verify', req.sourceIp, email);
    try {
      const session = await db.auth('verify', { email, token: code, type: 'email' });
      if (!session.user?.id || session.user.is_anonymous) throw new HttpError(401, 'ログインできませんでした。');
      access.setCookies(res, session);
      res.json({ email: session.user.email });
    } catch (error) {
      if ([400, 401, 403, 422].includes(error.status)) {
        throw new HttpError(401, 'コードが違うか、有効期限が切れています。');
      }
      throw error;
    }
  });

  app.use('/api', access.requireUser, (req, _res, next) => {
    req.data = ownerData(db, req.account);
    next();
  });

  app.get('/api/me', (req, res) => res.json({
    ...(parts ? { splitUploads: true } : {}),
    email: req.account.email, transcription: Boolean(config.deepgramKey),
    drafts: Boolean(config.openAiKey), automaticReview: reviews.available,
  }));

  app.post('/api/auth/logout', async (req, res) => {
    try {
      await db.auth('logout?scope=local', {}, req.account.token);
    } finally {
      access.clearCookies(res);
    }
    res.status(204).end();
  });

  async function owned(req, table, value) {
    return requireRow(await req.data(table, {
      select: '*', id: 'eq.' + parse(uuid, value), limit: 1,
      ...(table === 'mentees' ? { deleting_at: 'is.null' } : {}),
    }));
  }

  async function patch(req, table, row, fields, expected = row.version, guard = {}) {
    const [result] = await req.data(table, { id: 'eq.' + row.id, version: 'eq.' + expected, ...guard }, {
      method: 'PATCH', body: { ...fields, version: expected + 1 },
    });
    if (!result) throw new HttpError(409, '別の画面で更新されました。内容を控えてからページを開き直してください。');
    return result;
  }

  app.get('/api/mentees', async (req, res) => {
    res.json(await list(req.data, 'mentees', { select: 'id,name', deleting_at: 'is.null', order: 'name,id' }));
  });

  app.post('/api/mentees', async (req, res) => {
    const fields = parse(menteeCreateSchema, req.body);
    const rows = await req.data('mentees', {}, { method: 'POST', body: { ...fields, owner_id: req.account.id } });
    res.status(201).json(requireRow(rows));
  });

  app.get('/api/mentees/:id', async (req, res) => {
    const mentee = await owned(req, 'mentees', req.params.id);
    const sessions = await list(req.data, 'sessions', {
      select: sessionOverview, mentee_id: 'eq.' + mentee.id, order: 'held_on.desc,created_at.desc,id',
    });
    res.json({ mentee, sessions });
  });

  app.patch('/api/mentees/:id', async (req, res) => {
    const { version, ...fields } = parse(menteeUpdateSchema, req.body);
    const current = await owned(req, 'mentees', req.params.id);
    const answersChanged = current.rated_on !== fields.rated_on
      || ratingKeys.some(key => current.ratings?.[key] !== fields.ratings[key]);
    if (answersChanged && !hasCompleteNeeds(fields)) {
      throw new HttpError(400, '確認日と15項目すべての回答を入力してください。');
    }
    res.json(await patch(req, 'mentees', current, fields, version));
  });

  app.delete('/api/mentees/:id', async (req, res) => {
    const id = parse(uuid, req.params.id);
    const criteria = { id: 'eq.' + id, select: 'id,owner_id,deleting_at' };
    const mentee = requireRow(await req.data('mentees', criteria));
    const marked = mentee.deleting_at ? mentee : requireRow(await req.data('mentees', { ...criteria, deleting_at: 'is.null' }, {
      method: 'PATCH', body: { deleting_at: new Date().toISOString() },
    }));
    if (await removal.finish(marked)) return res.status(204).end();
    res.status(202).json({ deleting: true });
  });

  app.post('/api/mentees/:id/sessions', async (req, res) => {
    const mentee = await owned(req, 'mentees', req.params.id);
    if (!hasCompleteNeeds(mentee)) {
      throw new HttpError(409, '面談を作成する前に、欲求タイプの15項目を入力してください。');
    }
    const fields = parse(sessionSchema, req.body);
    const rows = await req.data('sessions', {}, {
      method: 'POST', body: { ...fields, mentee_id: mentee.id, owner_id: req.account.id },
    });
    res.status(201).json(requireRow(rows));
  });

  app.get('/api/sessions/:id', async (req, res) => {
    res.json(await owned(req, 'sessions', req.params.id));
  });

  app.get('/api/sessions/:id/cost', async (req, res) => {
    const row = await owned(req, 'sessions', req.params.id);
    const entries = await list(req.data, 'processing_usage', {
      select: 'provider,usd_nanos,usage,jpy_per_usd,exchange_rate_on', session_id: 'eq.' + row.id, order: 'created_at,id',
    });
    res.json({ quote: costs.thirtyMinuteQuote, ...summarizeCosts(entries) });
  });

  app.patch('/api/sessions/:id', async (req, res) => {
    const { version, ...fields } = parse(sessionUpdateSchema, req.body);
    const row = await owned(req, 'sessions', req.params.id);
    if (!row.reviewed_at && pendingReview(row)) throw new HttpError(409, '下書きができてから面談記録を確定してください。');
    const guard = row.reviewed_at ? {} : { review_state: 'eq.' + row.review_state };
    res.json(await patch(req, 'sessions', row, {
      ...fields, reviewed_at: row.reviewed_at ?? new Date().toISOString(),
    }, version, guard));
  });

  app.get('/api/sessions/:id/review', async (req, res) => {
    const row = requireRow(await req.data('sessions', {
      select: 'id,review_state,review_error,review_run,review_after', id: 'eq.' + parse(uuid, req.params.id), limit: 1,
    }));
    continueReview(row);
    res.json({ review_state: row.review_state, review_error: row.review_error, review_run: row.review_run });
  });

  app.post('/api/sessions/:id/review', async (req, res) => {
    parse(approvalSchema, req.body);
    if (!reviews.available) throw new HttpError(503, '自動下書きの接続が完了していません。');
    const id = parse(uuid, req.params.id);
    res.status(202).json(await audio.exclusively(id, async () => {
      const row = await owned(req, 'sessions', id);
      await owned(req, 'mentees', row.mentee_id);
      if (pendingReview(row)) return continueReview(row);
      if (!hasPlayableAudio(row)) throw new HttpError(404, '処理できる録音がありません。');
      const queued = queueReview();
      const fields = row.processing_consent_at ? {
        ...queued, processing_consent_at: row.processing_consent_at, review_segments: row.review_segments,
      } : queued;
      const [updated] = await req.data('sessions', {
        id: 'eq.' + id, audio_key: 'eq.' + row.audio_key, audio_ready: 'eq.true', review_state: 'eq.' + row.review_state,
      }, { method: 'PATCH', body: fields });
      if (!updated) throw new HttpError(409, '録音情報が更新されました。ページを開き直してください。');
      return continueReview(updated);
    }));
  });

  app.post('/api/sessions/:id/review/confirm', async (req, res) => {
    const { version, review_run, ...fields } = parse(confirmReviewSchema, req.body);
    const row = await owned(req, 'sessions', req.params.id);
    if (row.review_state !== 'ready' || row.review_run !== review_run) {
      throw new HttpError(409, '下書きが更新されました。ページを開き直してください。');
    }
    if (new Set(Object.values(fields.speaker_roles)).size !== Object.keys(fields.speaker_roles).length) {
      throw new HttpError(400, '同じ役割を複数の話者に割り当てることはできません。');
    }
    res.json(await patch(req, 'sessions', row, {
      ...clearReview, processing_consent_at: row.processing_consent_at,
      ...fields, reviewed_at: new Date().toISOString(),
    }, version, { review_run: 'eq.' + review_run, review_state: 'eq.ready' }));
  });

  app.patch('/api/sessions/:id/actions/:action', async (req, res) => {
    const { done, version } = parse(setActionSchema, req.body);
    const actionId = parse(uuid, req.params.action);
    const row = await owned(req, 'sessions', req.params.id);
    if (!row.actions.some(item => item.id === actionId)) throw new HttpError(404, 'アクションが見つかりません。');
    const actions = row.actions.map(item => item.id === actionId ? { ...item, done } : item);
    const result = await patch(req, 'sessions', row, { actions }, version);
    res.json({ actions: result.actions, version: result.version });
  });

  app.delete('/api/sessions/:id', async (req, res) => {
    const id = parse(uuid, req.params.id);
    await audio.exclusively(id, async () => {
      const row = await owned(req, 'sessions', id);
      await audio.remove(row, req.data);
      requireRow(await req.data('sessions', { id: 'eq.' + id, version: 'eq.' + row.version }, { method: 'DELETE' }));
    });
    res.status(204).end();
  });

  function recordingConsent(req) {
    if (req.headers['x-recording-consent'] !== 'confirmed') throw new HttpError(400, '参加者全員の同意を確認してください。');
  }

  async function recordingSession(req) {
    const row = await owned(req, 'sessions', req.params.id);
    await owned(req, 'mentees', row.mentee_id);
    return row;
  }

  async function storeAudio(req, res, split) {
    recordingConsent(req);
    const id = parse(uuid, req.params.id);
    const uploadId = parse(split ? uuid : uuid.optional(), req.get('X-Upload-Id'));
    const processAudio = req.get('X-Processing-Consent') === 'confirmed';
    if (processAudio && !reviews.available) throw new HttpError(503, '自動下書きの接続が完了していません。');
    const updated = await audio.exclusively(id, async () => {
      const row = await recordingSession(req);
      if (split) {
        const meta = parse(completion, req.body);
        if (row.audio_ready && row.audio_key === row.owner_id + '/' + id + '/' + uploadId + '.mp3') return row;
        const readInput = () => parts.assemble(row, uploadId, meta);
        const result = await audio.register(row, req.data, readInput, meta.type, processAudio, uploadId);
        await parts.clear(row, uploadId).catch(() => console.warn('Temporary upload cleanup will be retried.'));
        return result;
      }
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, '録音データがありません。');
      const type = req.get('Content-Type')?.split(';')[0].toLowerCase();
      return audio.register(row, req.data, () => req.body, type, processAudio, uploadId);
    });
    res.status(201).json(continueReview(updated));
  }

  const binary = limit => express.raw({ type: () => true, limit, inflate: false });
  app.post('/api/sessions/:id/audio', binary(audioLimit), (req, res) => storeAudio(req, res, false));
  if (parts) {
    app.post('/api/sessions/:id/audio/parts/:part', binary(partLimit), async (req, res) => {
      recordingConsent(req);
      const uploadId = parse(uuid, req.get('X-Upload-Id'));
      const index = parse(partNumber, req.params.part);
      await parts.save(await recordingSession(req), uploadId, index, req.body);
      res.status(204).end();
    });
    app.post('/api/sessions/:id/audio/complete', (req, res) => storeAudio(req, res, true));
  }

  app.get('/api/sessions/:id/audio', async (req, res) => {
    const row = await owned(req, 'sessions', req.params.id);
    if (!hasPlayableAudio(row)) throw new HttpError(404, '再生できる録音がありません。');
    const range = req.get('Range');
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/i.test(range)) throw new HttpError(416, '音声の範囲を指定し直してください。');
    const source = await db.storage(row.audio_key, { range });
    res.status(source.status).set('Content-Type', row.audio_type);
    for (const header of ['content-range', 'accept-ranges']) {
      if (source.headers.has(header)) res.set(header, source.headers.get(header));
    }
    if (source.headers.has('content-length') && !source.headers.has('content-encoding')) {
      res.set('content-length', source.headers.get('content-length'));
    }
    if (req.method === 'HEAD' || !source.body) {
      await source.body?.cancel();
      return res.end();
    }
    await pipeline(Readable.fromWeb(source.body), res);
  });

  app.delete('/api/sessions/:id/audio', async (req, res) => {
    const id = parse(uuid, req.params.id);
    res.json(await audio.exclusively(id, async () => audio.remove(await owned(req, 'sessions', id), req.data)));
  });

  app.post('/api/sessions/:id/transcribe', async (req, res) => {
    const { version } = parse(transcribeSchema, req.body);
    if (!config.deepgramKey) throw new HttpError(503, '文字起こしは未設定です。');
    const id = parse(uuid, req.params.id);
    res.json(await audio.exclusively(id, async () => {
      const row = await owned(req, 'sessions', id);
      await owned(req, 'mentees', row.mentee_id);
      if (pendingReview(row)) throw new HttpError(409, '自動で面談記録を作成中です。');
      if (row.version !== version) throw new HttpError(409, '記録が更新されています。ページを開き直してください。');
      if (!hasPlayableAudio(row)) throw new HttpError(404, '文字起こしできる録音がありません。');
      const recording = await db.storage(row.audio_key);
      const segments = await transcribe(config, await recording.arrayBuffer(), row.audio_type, costs.forSession(row));
      return patch(req, 'sessions', row, { segments, speaker_roles: {} });
    }));
  });

  app.post('/api/sessions/:id/draft', async (req, res) => {
    parse(approvalSchema, req.body);
    const row = await owned(req, 'sessions', req.params.id);
    await owned(req, 'mentees', row.mentee_id);
    const transcript = row.segments.filter(item => item.text.trim()).map(item => {
      const role = ({ mentor: 'メンター', mentee: 'メンティー' })[row.speaker_roles[item.speaker]] ?? '役割不明';
      return timestamp(item.start) + ' ' + role + '：' + item.text;
    }).join('\n');
    if (!transcript) throw new HttpError(400, '文字起こしを入力して保存してください。');
    if (transcript.length > 180000) throw new HttpError(413, '文字起こしが下書き作成の上限を超えています。');
    res.json(await makeDraft(config, transcript, costs.forSession(row)));
  });

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'ページが見つかりません。')));
  app.use(express.static(publicPath, { maxAge: 0, etag: false, cacheControl: false }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent || res.destroyed) return;
    const status = Number(error.status) || 500;
    if (error instanceof RequestLimitError) res.set('Retry-After', String(error.retryAfter));
    if (status >= 500) console.warn('Request failed with HTTP ' + status + '.');
    const message = status === 413
      ? 'ファイルまたは入力が上限を超えています。'
      : error instanceof HttpError ? error.message : '操作を完了できませんでした。もう一度お試しください。';
    res.status(status).json({ error: message });
  });
  return {
    app, purge: () => Promise.all([audio.purge(), parts?.purge(), limits.purge()]),
    draftQueue: reviews.drain, removalQueue: removal.drain,
  };
}
