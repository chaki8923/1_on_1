import assert from 'node:assert/strict';
import { test } from 'node:test';
import { menteeRemoval } from '../server/mentee-removal.mjs';
import { recordings } from '../server/recording.mjs';
import { HttpError } from '../server/supabase.mjs';

test('removal retries Storage before removing session rows and the mentee', async () => {
  const owner = 'owner';
  const person = { id: 'person', owner_id: owner, deleting_at: new Date().toISOString() };
  const sessions = [
    { id: 'first', owner_id: owner, mentee_id: person.id, audio_key: 'owner/first/test.mp3' },
    { id: 'second', owner_id: owner, mentee_id: person.id, audio_key: 'owner/second/test.mp3' },
    { id: 'other', owner_id: 'other-owner', mentee_id: 'different', audio_key: 'other-owner/other/test.mp3' },
  ];
  const objects = new Set(sessions.map(row => row.audio_key));
  let profile = person;
  let uploadsLocked = true;
  const db = {
    async data(table, query, { service, method, body }) {
      assert.equal(service, true);
      if (table === 'mentees') {
        if (method === 'DELETE') {
          assert.equal(query.owner_id, 'eq.' + owner);
          assert.equal(query.id, 'eq.' + person.id);
          assert.ok(sessions.every(row => row.mentee_id !== person.id));
          profile = null;
          return [person];
        }
        return profile ? [profile] : [];
      }
      assert.equal(query.owner_id, 'eq.' + owner);
      if (!method) return sessions.filter(row => row.mentee_id === person.id).map(row => ({ ...row }));
      const index = sessions.findIndex(row => 'eq.' + row.id === query.id);
      if (method === 'PATCH') {
        Object.assign(sessions[index], body);
        return [sessions[index]];
      }
      assert.equal(query.audio_key, 'is.null');
      assert.equal(sessions[index].audio_key, null);
      return sessions.splice(index, 1);
    },
    async storage(key, { method }) {
      assert.equal(method, 'DELETE');
      if (uploadsLocked) throw new HttpError(409, 'Storage temporarily locked');
      assert.equal(objects.delete(key), true);
      return new Response(null, { status: 204 });
    },
  };
  const removal = menteeRemoval(db, recordings(db));
  assert.equal(await removal.finish(person), false);
  assert.equal(sessions.length, 3);
  assert.equal(objects.size, 3);
  assert.equal(profile, person);

  uploadsLocked = false;
  await removal.drain();
  assert.equal(profile, null);
  assert.deepEqual(sessions.map(row => row.id), ['other']);
  assert.deepEqual([...objects], ['other-owner/other/test.mp3']);
});
