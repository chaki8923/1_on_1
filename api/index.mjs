import { finished } from 'node:stream/promises';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { waitUntil } from '@vercel/functions';
import { readAllowedIps } from '../server/access.mjs';
import { createApp } from '../server/app.mjs';
import { readConfig } from '../server/config.mjs';

export const config = { supportsResponseStreaming: true };

const ffmpeg = fileURLToPath(new URL('../vendor/ffmpeg/ffmpeg', import.meta.url));

function isScheduledRequest(req, secret) {
  if (req.method !== 'GET' || !secret || secret.length < 32) return false;
  const received = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from('Bearer ' + secret);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

let runtime;

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const scheduled = req.url === '/api/maintenance';
  const allowedIps = readAllowedIps(process.env.KASANE_ALLOWED_IPS);
  if (process.env.VERCEL !== '1' || (scheduled
    ? !isScheduledRequest(req, process.env.CRON_SECRET)
    : !allowedIps.has(req.headers['x-vercel-forwarded-for']))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('アクセスできません。');
  }
  if (!runtime) {
    try {
      runtime = createApp({ ...readConfig(process.env, true), allowedIps, waitUntil, ffmpeg });
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('サーバーの接続設定が完了していません。');
    }
  }
  if (scheduled) {
    const outcomes = await Promise.allSettled([runtime.purge(), runtime.removalQueue(), runtime.draftQueue()]);
    res.writeHead(outcomes.some(result => result.status === 'rejected') ? 503 : 204);
    return res.end();
  }
  runtime.app(req, res);
  await finished(res, { cleanup: true });
}
