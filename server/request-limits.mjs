import { createHmac, randomUUID } from 'node:crypto';
import { HttpError } from './supabase.mjs';

const otpWindow = 15 * 60;
const day = 24 * 60 * 60;
const leaseSeconds = 15 * 60;
const otpLimits = {
  send: { ip: 30, email: 4 },
  verify: { ip: 60, email: 8 },
};
const dailyLimits = { recording: 12, deepgram: 20, openai: 20 };
const recordingBusy = 'ほかの録音を変換中です。少し待ってからお試しください。';
const providerBusy = '文字起こしまたは下書きの作成中です。少し待ってからお試しください。';

export class RequestLimitError extends HttpError {
  constructor(message, retryAfter, busy) {
    super(429, message);
    this.retryAfter = retryAfter;
    this.busy = busy;
  }
}

export function requestLimits(config, db) {
  function key(scope, subject) {
    return createHmac('sha256', config.gatewayToken).update(scope + ':' + subject).digest('hex');
  }

  async function reserve({ p_scope, p_subject, p_lease }, max, seconds, message) {
    const retryAfter = await db.rpc('reserve_limit', {
      p_scope, p_subject, p_max: max, p_seconds: seconds, p_lease,
    });
    if (!Number.isInteger(retryAfter) || retryAfter < 0) {
      throw new HttpError(503, '利用上限を確認できませんでした。少し待ってからお試しください。');
    }
    if (retryAfter) {
      throw new RequestLimitError(message, p_lease ? Math.min(retryAfter, 30) : retryAfter, Boolean(p_lease));
    }
  }

  async function otp(kind, ip, email) {
    const message = '試行回数の上限に達しました。時間をおいてからログインをお試しください。';
    for (const [dimension, value] of [['ip', ip], ['email', email]]) {
      const scope = 'otp_' + kind + '_' + dimension;
      await reserve({ p_scope: scope, p_subject: key(scope, value) }, otpLimits[kind][dimension], otpWindow, message);
    }
  }

  async function run(work, operation, owner, busyMessage, limitMessage, perform) {
    const slot = { p_scope: work, p_subject: key(work, owner), p_lease: randomUUID() };
    await reserve(slot, 1, leaseSeconds, busyMessage);
    try {
      await reserve({ p_scope: operation, p_subject: key(operation, owner) }, dailyLimits[operation], day, limitMessage);
      return await perform();
    } finally {
      await db.rpc('release_limit', slot).catch(() => console.warn('Processing slot will expire automatically.'));
    }
  }

  return {
    otp,
    recording: (owner, perform) => run('recording_work', 'recording', owner, recordingBusy,
      '録音変換の24時間あたりの上限に達しました。時間をおいてからお試しください。', perform),
    provider: (provider, owner, perform) => run('provider_work', provider, owner, providerBusy,
      '外部サービスの24時間あたりの利用上限に達しました。時間をおいてからお試しください。', perform),
    purge: () => db.rpc('purge_limits', {}),
  };
}
