import { readConfig } from './config.mjs';
import { HttpError } from './supabase.mjs';
import { createApp } from './app.mjs';

try {
  process.loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const config = readConfig(process.env);
const { app, purge, draftQueue, removalQueue } = createApp(config);
const server = app.listen(config.port, '127.0.0.1', () => console.log('KASANE ready at ' + config.origin));
server.requestTimeout = 300_000;
const cleanup = () => purge().catch(error => {
  console.warn('Recording cleanup will be retried' + (error instanceof HttpError ? ' (HTTP ' + error.status + ')' : '') + '.');
});
cleanup();
setInterval(cleanup, 900_000).unref();
const runDraftQueue = () => draftQueue().catch(() => console.warn('The draft queue will be checked again.'));
runDraftQueue();
setInterval(runDraftQueue, 3000).unref();
const runRemovalQueue = () => removalQueue().catch(() => console.warn('The mentee removal queue will be checked again.'));
runRemovalQueue();
setInterval(runRemovalQueue, 10_000).unref();
