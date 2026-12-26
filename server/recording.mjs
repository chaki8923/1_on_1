import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './supabase.mjs';
import { clearReview, queueReview } from './automatic-review.mjs';

const run = promisify(execFile);
export const audioLimit = 48_000_000;
const days = 30;
const retention = days * 86_400_000;
const uploadLease = 7 * 60_000;
const formats = {
  'audio/webm': 'matroska', 'audio/mp4': 'mov', 'video/mp4': 'mov',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac',
};
const emptyAudio = { audio_key: null, audio_expires_at: null, audio_type: null, audio_ready: false, audio_upload_until: null };

export async function convertRecording(input, type, executable = 'ffmpeg') {
  if (!Object.hasOwn(formats, type)) throw new HttpError(415, '対応する音声・会議録画ファイルを選んでください。');
  const folder = await mkdtemp(join(tmpdir(), 'oneonone-'));
  try {
    const source = join(folder, 'source');
    const target = join(folder, 'recording.mp3');
    await writeFile(source, input, { mode: 0o600 });
    try {
      await run(executable, [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
        '-f', formats[type], '-i', source, '-map', '0:a:0', '-vn', '-sn', '-dn',
        '-map_metadata', '-1', '-map_chapters', '-1',
        '-ac', '1', '-ar', '24000', '-b:a', '48k', '-fs', String(audioLimit + 1), target,
      ], { timeout: 180_000, env: { PATH: process.env.PATH } });
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(503, '音声の取り込みにはサーバーに FFmpeg が必要です。');
      throw new HttpError(422, '音声を読み取れませんでした。ファイル形式と音声トラックを確認してください。');
    }
    const result = await readFile(target);
    if (result.length >= audioLimit) throw new HttpError(413, '音声が長すぎます。短いファイルで取り込んでください。');
    return result;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function recordings(db, executable, limits) {
  const locks = new Set();
  async function exclusively(id, task) {
    if (locks.has(id)) throw new HttpError(409, '録音を処理中です。少し待ってからやり直してください。');
    locks.add(id);
    try {
      return await task();
    } finally {
      locks.delete(id);
    }
  }

  async function removeObject(key) {
    const response = await db.storage(key, { method: 'DELETE' });
    await response.body?.cancel();
  }

  async function register(row, data, readInput, type, processAudio, uploadId = randomUUID()) {
    const key = [row.owner_id, row.id, uploadId + '.mp3'].join('/');
    // A lost HTTP response must not enqueue a second review for the same recording.
    if (row.audio_key === key && row.audio_ready) return row;
    const resume = row.audio_key === key && Date.parse(row.audio_upload_until) <= Date.now()
      && Date.parse(row.audio_expires_at) > Date.now();
    if (row.audio_key && !resume) throw new HttpError(409, '既存の録音を削除してから取り込んでください。');

    // A crash may leave an object in Storage before the session is marked ready.
    // Recover only this upload, after the original reservation has expired.
    let stored = false;
    if (resume) {
      try {
        const probe = await db.storage(key, { range: 'bytes=0-0' });
        await probe.body?.cancel();
        stored = probe.ok;
      } catch (error) {
        if (![400, 404].includes(error.status)) throw error;
      }
    }
    const audio = stored ? null : await limits.recording(row.owner_id, async () =>
      convertRecording(await readInput(), type, executable));
    const condition = resume
      ? { audio_key: 'eq.' + key, audio_ready: 'eq.false', audio_upload_until: 'eq.' + row.audio_upload_until }
      : { audio_key: 'is.null' };
    const [prepared] = await data('sessions', { id: 'eq.' + row.id, ...condition }, {
      method: 'PATCH', body: {
        audio_key: key, audio_type: 'audio/mpeg', audio_ready: false, consent_at: new Date().toISOString(),
        audio_upload_until: new Date(Date.now() + uploadLease).toISOString(),
        audio_expires_at: resume ? row.audio_expires_at : new Date(Date.now() + retention).toISOString(),
      },
    });
    if (!prepared) throw new HttpError(409, '録音情報が更新されました。ページを開き直してください。');
    const lease = { id: 'eq.' + prepared.id, audio_key: 'eq.' + key, audio_upload_until: 'eq.' + prepared.audio_upload_until };
    try {
      if (!stored) {
        const response = await db.storage(key, { method: 'POST', type: 'audio/mpeg', body: audio });
        await response.body?.cancel();
      }
      const [ready] = await data('sessions', lease, {
        method: 'PATCH', body: { audio_ready: true, audio_upload_until: null, ...(processAudio ? queueReview() : clearReview) },
      });
      if (!ready) throw new HttpError(409, '録音情報が更新されました。ページを開き直してください。');
      return ready;
    } catch (error) {
      // The upload or the final PATCH may have succeeded despite a timeout.
      // Release only our reservation, leaving any saved object intact for retry.
      await data('sessions', lease, {
        method: 'PATCH', body: { audio_upload_until: new Date().toISOString() },
      }).catch(() => {});
      throw error;
    }
  }

  async function remove(row, data, expired = false) {
    if (!row.audio_key) return row;
    if (Date.parse(row.audio_upload_until) > Date.now()) throw new HttpError(409, '録音のアップロードが終わるまでお待ちください。');
    const current = { id: 'eq.' + row.id, audio_key: 'eq.' + row.audio_key };
    const [reserved] = await data('sessions', {
      ...current, audio_upload_until: row.audio_upload_until ? 'eq.' + row.audio_upload_until : 'is.null',
    }, {
      method: 'PATCH', body: { audio_ready: false, audio_upload_until: null, ...(expired ? {} : clearReview) },
    });
    if (!reserved) return row;
    await removeObject(row.audio_key);
    const [updated] = await data('sessions', current, {
      method: 'PATCH', body: { ...emptyAudio, ...(expired && reserved.review_state !== 'ready' ? clearReview : {}) },
    });
    return updated ?? row;
  }

  let sweeping = false;
  async function purge() {
    if (sweeping) return;
    sweeping = true;
    const data = (table, query, options) => db.data(table, query, { ...options, service: true });
    try {
      const cutoff = new Date().toISOString();
      const query = {
        select: 'id,audio_key,audio_upload_until',
        audio_expires_at: 'lte.' + cutoff,
        order: 'audio_expires_at,id',
        limit: 250,
      };
      let offset = 0;
      while (true) {
        const rows = await data('sessions', { ...query, offset });
        if (!rows.length) break;
        for (const row of rows) {
          try {
            await exclusively(row.id, () => remove(row, data, true));
          } catch {
            offset += 1;
            console.warn('A recording cleanup will be retried.');
          }
        }
      }
    } finally {
      sweeping = false;
    }
  }

  return { exclusively, register, remove, purge };
}

export function hasPlayableAudio(row) {
  return row.audio_ready && Date.parse(row.audio_expires_at) > Date.now();
}
