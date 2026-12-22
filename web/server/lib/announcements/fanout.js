'use strict';

const R = require('./rules');
const appEvents = require('../events');

const RUN_CHUNKS = 25;

module.exports = function fanout(svc) {
  const { db } = svc;

  svc.fanoutOne = async (start, maxChunks = RUN_CHUNKS, spent = { chunks: 0 }) => {
    let cur = start;
    for (let i = 0; i < maxChunks; i += 1) {
      if (!cur || cur.status !== 'published' || cur.fanout !== 'pending') return cur;
      spent.chunks += 1;
      const ids = await db.announcementAudience({ audience: svc.expand(cur.audience), afterId: cur.fanoutAfter || '', limit: R.CHUNK });
      if (ids.length) await db.addAnnouncementPeople(cur.id, ids);
      const done = ids.length < R.CHUNK;
      const patch = done
        ? { fanout: 'done', fanoutAfter: '', audienceCount: await db.countAnnouncementPeople({ id: cur.id }) }
        : { fanoutAfter: ids[ids.length - 1] };
      try {
        cur = await db.saveAnnouncement({ ...cur, ...patch }, { expectedVersion: cur.version });
      } catch (err) {
        if (svc.conflict(err)) return null;
        throw err;
      }
      if (done) appEvents.emit('announcement.published', { announcementId: cur.id, audienceKind: cur.audience && cur.audience.kind });
    }
    return cur;
  };

  svc.runFanout = async ({ maxChunks = RUN_CHUNKS } = {}) => {
    if (!svc.on()) return { skipped: 'off' };
    const pending = (await db.listSentAnnouncements({ fanout: 'pending', status: 'published', limit: 20 })).reverse();
    const spent = { chunks: 0 };
    let done = 0;
    for (const a of pending) {
      if (spent.chunks >= maxChunks) break;
      const out = await svc.fanoutOne(a, maxChunks - spent.chunks, spent);
      if (out && out.fanout === 'done') done += 1;
    }
    return { pending: pending.length, done, chunks: spent.chunks };
  };
};
