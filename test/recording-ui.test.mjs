import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { recordingControls } from '../public/media.js';
import { recordings } from '../server/recording.mjs';

// Keep the real capture callbacks, Blob assembly and consent guards. Simulate
// the browser controls and the input device without using a real microphone.
function harness(t, api = async () => ({})) {
  const items = new Map();
  const idleOnly = {};
  const view = {
    isConnected: true, dataset: {},
    set innerHTML(html) {
      items.clear();
      for (const key of html.matchAll(/data-([\w-]+)/g)) {
        items.set(key[1], { focus() {}, click() {} });
      }
    },
    querySelector: selector => items.get(selector.slice(6,-1)),
    closest: () => ({ querySelectorAll: () => [idleOnly] }),
  };
  const calls = [], saved = [], messages = [];
  let device, micRequests = 0, clock;
  const stub = (name, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  };
  stub('window', { MediaRecorder: true });
  stub('confirm', () => true);
  stub('setInterval', fn => { clock = fn; });
  stub('navigator', { mediaDevices: { getUserMedia: async () => {
    micRequests++;
    return { getTracks: () => [], getAudioTracks: () => [] };
  } } });
  stub('MediaRecorder', class {
    static isTypeSupported() { return true; }
    mimeType = 'audio/webm';
    start() { device = this; this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob(['end']) });
        this.onstop();
      });
    }
  });
  const controls = recordingControls({
    element: view, base: '/sessions/test', esc: String, getSession: () => ({}),
    setSession: session => { saved.push(session); view.isConnected = false; },
    me: { automaticReview: true }, busy: (_, fn) => fn(), beforeChange() {},
    notify: msg => messages.push(msg),
    api: (...args) => { calls.push(args); return api(...args); },
  });
  const item = key => items.get(key);
  const consent = () => { item('consent').checked = true; item('consent').onchange(); };
  const record = async () => {
    consent();
    await item('record').onclick();
    device.ondataavailable({ data: new Blob(['start']) });
  };
  return { calls, controls, messages, saved, item, consent, record, idleOnly,
    micRequests: () => micRequests, tick: () => clock(), device: () => device };
}

test('consent protects both inputs and import requires preview before any upload', async t => {
  const ui = harness(t);
  await ui.item('record').onclick();
  let opened = 0;
  ui.item('file').click = () => opened++;
  ui.item('import').onclick();
  assert.equal(ui.micRequests(), 0);
  assert.equal(opened, 0);
  ui.consent();
  ui.item('import').onclick();
  assert.equal(opened, 1);
  ui.item('file').files = [Object.assign(new Blob(['audio']), { name: 'two.wav' })];
  ui.item('file').onchange();
  assert.ok(ui.item('upload'));
  ui.item('discard').onclick();
  assert.equal(ui.controls.working(), false);
  assert.equal(ui.calls.length, 0);
});

test('finish includes the final data chunk and repeated clicks upload only once', async t => {
  const ui = harness(t);
  await ui.record();
  assert.equal(ui.idleOnly.inert, true);
  assert.equal(ui.controls.preventLeaving(), true);
  const stop = ui.item('stop');
  stop.onclick();
  stop.onclick();
  await setImmediate();
  assert.equal(ui.calls.length, 1);
  const [path, method, file, headers] = ui.calls[0];
  assert.equal(path, '/sessions/test/audio');
  assert.equal(method, 'POST');
  assert.equal(await file.text(), 'startend');
  assert.equal(headers['X-Processing-Consent'], 'confirmed');
  assert.ok(headers['X-Upload-Id']);
  assert.equal(ui.saved.length, 1);
});

for (const reason of ['listen', 'error', 'timeout', 'external']) {
  test(reason + ' stops at a local preview with no transmission', async t => {
    const ui = harness(t);
    await ui.record();
    if (reason === 'timeout') {
      const now = Date.now();
      t.mock.method(Date, 'now', () => now + 3_600_001);
      ui.tick();
    } else if (reason === 'error') {
      ui.device().onerror();
      ui.item('stop').onclick();
    } else if (reason === 'external') ui.device().stop();
    else ui.item('listen').onclick();
    await setImmediate();
    assert.equal(ui.calls.length, 0);
    assert.ok(ui.item('upload'));
    assert.equal(ui.idleOnly.inert, true);
    ui.item('discard').onclick();
    assert.equal(ui.calls.length, 0);
    assert.equal(ui.idleOnly.inert, false);
  });
}

test('retry after network failure checks session and reuses the same Blob and upload ID', async t => {
  let count = 0;
  const ui = harness(t, async () => {
    if (++count === 1) throw new TypeError('offline');
    return {};
  });
  await ui.record();
  ui.item('stop').onclick();
  await setImmediate();
  await ui.item('upload').onclick();
  assert.equal(ui.calls[1][0], '/sessions/test');
  assert.equal(ui.calls[0][2], ui.calls[2][2]);
  assert.equal(ui.calls[0][3]['X-Upload-Id'], ui.calls[2][3]['X-Upload-Id']);
  assert.equal(ui.saved.length, 1);
});

test('lost response recovers the matching upload only, without a second POST', async t => {
  let key;
  const ui = harness(t, async (_path, method, file, headers) => {
    if (method === 'POST') {
      key = headers['X-Upload-Id'];
      throw new TypeError('lost response');
    }
    return { audio_key: 'owner/session/' + key + '.mp3', audio_ready: true };
  });
  await ui.record();
  ui.item('stop').onclick();
  await setImmediate();
  const actual = key;
  key = 'other';
  await ui.item('upload').onclick();
  assert.equal(ui.saved.length, 0);
  key = actual;
  await ui.item('upload').onclick();
  assert.equal(ui.saved.length, 1);
  assert.equal(ui.calls.filter(([,method]) => method === 'POST').length, 1);
});

test('replaying the same completed upload returns its session without queuing more work', async () => {
  const audio = recordings({});
  const id = crypto.randomUUID();
  const row = { owner_id: 'owner', id: 'session', audio_key: 'owner/session/' + id + '.mp3', audio_ready: true };
  const send = key => audio.register(row, assert.fail, Buffer.from('x'), 'audio/webm', true, key);
  assert.equal(await send(id), row);
  await assert.rejects(send(crypto.randomUUID()), { status: 409 });
});

test('a retry waits for the active upload and can resume the same interrupted upload', async t => {
  let key, deadline = Date.now() + 60_000;
  const ui = harness(t, async (_path, method, _file, headers) => {
    if (method === 'POST') {
      if (key) return { audio_key: key, audio_ready: true };
      key = 'owner/session/' + headers['X-Upload-Id'] + '.mp3';
      throw new TypeError('timeout');
    }
    return { audio_key: key, audio_ready: false, audio_upload_until: new Date(deadline).toISOString() };
  });
  await ui.record();
  ui.item('stop').onclick();
  await setImmediate();
  await ui.item('upload').onclick();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.saved.length, 0);
  deadline = Date.now() - 5000;
  await ui.item('upload').onclick();
  assert.equal(ui.calls[3][2], ui.calls[0][2]);
  assert.equal(ui.calls[3][3]['X-Upload-Id'], ui.calls[0][3]['X-Upload-Id']);
  assert.equal(ui.saved.length, 1);
});

test('a stored object survives a failed final update and is queued once on recovery', async () => {
  const id = crypto.randomUUID();
  const row = { id: 'session', owner_id: 'owner', audio_key: 'owner/session/' + id + '.mp3',
    audio_ready: false, audio_upload_until: new Date(Date.now() - 5000).toISOString(),
    audio_expires_at: new Date(Date.now() + 86400000).toISOString() };
  const expiry = row.audio_expires_at;
  let probes = 0, fail = true, queued = 0;
  const audio = recordings({
    async storage(key, options) {
      assert.equal(key, row.audio_key);
      assert.deepEqual(options, { range: 'bytes=0-0' });
      probes++;
      return new Response('x', { status: 206 });
    },
  });
  const data = async (table, query, { body }) => {
    assert.equal(table, 'sessions');
    assert.equal(query.audio_key, 'eq.' + row.audio_key);
    assert.equal(query.audio_upload_until, 'eq.' + row.audio_upload_until);
    if (body.audio_ready && fail) {
      fail = false;
      throw new Error('database timeout');
    }
    if (body.review_state === 'queued') queued++;
    Object.assign(row, body);
    return [{ ...row }];
  };
  const resume = () => audio.register({ ...row }, data, Buffer.from('x'), 'audio/webm', true, id);
  await assert.rejects(resume(), /database timeout/);
  assert.equal(row.audio_ready, false);
  assert.ok(Date.parse(row.audio_upload_until) <= Date.now());
  assert.equal((await resume()).audio_ready, true);
  assert.equal((await resume()).review_state, 'queued');
  assert.equal(row.audio_expires_at, expiry);
  assert.equal(probes, 2);
  assert.equal(queued, 1);
});
