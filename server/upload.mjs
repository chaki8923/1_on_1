import { z } from 'zod';
import { partBytes, partParameters } from '../public/upload.js';
import { audioLimit } from './recording.mjs';
import { HttpError } from './supabase.mjs';

export const partLimit = partBytes + 16;
export const partNumber = z.coerce.number().int().min(0).max(Math.ceil(audioLimit / partBytes) - 1);
export const completion = z.object({
  size: z.number().int().gt(partBytes).max(audioLimit),
  type: z.string().min(1).max(64),
  key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
}).strict();

export function uploadParts(db) {
  const table = 'upload_parts';
  const scope = (row, id) => ({
    owner_id: 'eq.' + row.owner_id, session_id: 'eq.' + row.id, upload_id: 'eq.' + id,
  });
  const invalid = () => new HttpError(409, '録音の送信が途中で止まりました。保存を再試行してください。');

  async function save(row, id, part, bytes) {
    if (row.audio_key && row.audio_key !== row.owner_id + '/' + row.id + '/' + id + '.mp3') {
      throw new HttpError(409, '既存の録音を削除してから取り込んでください。');
    }
    if (!Buffer.isBuffer(bytes) || bytes.length <= 16 || bytes.length > partLimit) throw invalid();
    await db.data(table, { select: 'part' }, {
      service: true, method: 'POST', upsert: true,
      body: {
        owner_id: row.owner_id, session_id: row.id, upload_id: id, part, payload: bytes.toString('base64'),
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
      },
    });
  }

  async function assemble(row, id, { size, key }) {
    const raw = Buffer.from(key, 'base64');
    if (raw.length !== 32) throw invalid();
    const oneTime = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const output = Buffer.alloc(size);
    for (let start = 0; start < size; start += partBytes) {
      const index = start / partBytes;
      const [part] = await db.data(table, {
        ...scope(row, id), select: 'payload', part: 'eq.' + index, expires_at: 'gt.' + new Date().toISOString(),
      }, { service: true });
      if (!part) throw invalid();
      const bytes = Buffer.from(part.payload, 'base64');
      if (bytes.length !== Math.min(partBytes, size - start) + 16) throw invalid();
      const plain = await crypto.subtle.decrypt(partParameters(index, id, size), oneTime, bytes)
        .catch(() => { throw invalid(); });
      output.set(new Uint8Array(plain), start);
    }
    return output;
  }

  const remove = query => db.data(table, { ...query, select: 'part' }, { service: true, method: 'DELETE' });
  return {
    save, assemble,
    clear: (row, id) => remove(scope(row, id)),
    purge: () => remove({ expires_at: 'lte.' + new Date().toISOString() }),
  };
}
