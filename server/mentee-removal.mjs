export function menteeRemoval(db, audio) {
  const removing = new Set();
  let draining = false;
  const data = (table, query, options) => db.data(table, query, { ...options, service: true });
  const selected = 'id,owner_id,deleting_at';
  const size = 50;

  async function finish(person) {
    if (removing.has(person.id)) return false;
    removing.add(person.id);
    const owner = { owner_id: 'eq.' + person.owner_id };
    try {
      for (;;) {
        const sessions = await data('sessions', {
          ...owner, mentee_id: 'eq.' + person.id, select: 'id,audio_key,audio_upload_until', order: 'id', limit: size,
        });
        if (!sessions.length) break;
        let deleted = 0;
        for (const session of sessions) {
          await audio.exclusively(session.id, async () => {
            const scoped = (table, query, options) => data(table, { ...query, ...owner }, options);
            await audio.remove(session, scoped);
            const rows = await scoped('sessions', {
              id: 'eq.' + session.id, mentee_id: 'eq.' + person.id, audio_key: 'is.null', select: 'id',
            }, { method: 'DELETE' });
            deleted += rows.length;
          });
        }
        if (!deleted) return false;
      }
      await data('mentees', {
        ...owner, id: 'eq.' + person.id, deleting_at: 'not.is.null', select: 'id',
      }, { method: 'DELETE' });
      return true;
    } catch (error) {
      if (error.status !== 409) console.warn('Mentee removal will be retried.');
      return false;
    } finally {
      removing.delete(person.id);
    }
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      let offset = 0;
      for (;;) {
        const rows = await data('mentees', {
          select: selected, deleting_at: 'not.is.null', order: 'deleting_at,id', offset, limit: size,
        });
        for (const row of rows) {
          if (!await finish(row)) offset += 1;
        }
        if (rows.length < size) return;
      }
    } finally {
      draining = false;
    }
  }

  return { finish, drain };
}
