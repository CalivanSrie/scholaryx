'use strict';

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { announcementWorld } = require('./announcements');

const q = () => ({ get: () => '' });
const codeOf = (r) => (r.status === 'rejected' ? r.reason.code : 'ok');
const groups = (over) => ({ kind: 'groups', roles: [], unitIds: [], admitYears: [], sectionIds: [], curriculumIds: [], ...over });

async function announcementsRaceChecks({ check, root }) {
  const w = await announcementWorld(root);
  const { x, db, ids, user, units } = w;
  try {
    const crowd = [];
    for (let i = 0; i < 30; i += 1) {
      crowd.push(await db.createUser({
        studentId: `anr${i}${crypto.randomBytes(2).toString('hex')}`, email: `anr${i}${crypto.randomBytes(3).toString('hex')}@example.org`, name: `Reader ${i}`, faculty: '', passwordHash: 'x',
        role: 'student', orgUnitId: units.dept.id, roles: [{ roleId: 'student', scopeUnitId: units.dept.id }],
      }));
    }
    await w.access.reload(db);
    const audience = groups({ unitIds: [units.dept.id], roles: ['student'] });
    const post = async (over = {}) => (await x.createAnnouncement(await user('poster'), { titleTh: 'แข่ง', titleEn: 'Race', audience, ...over })).announcement;

    await check('announcements race: one person sending 20 acknowledgements and 20 reads at once — one read time, one acknowledgement time, the counts stay 1', async () => {
      const a = await post({ requireAck: true });
      const me = await user('student');
      const all = await Promise.allSettled([
        ...Array.from({ length: 20 }, () => x.acknowledge(me, a.id)),
        ...Array.from({ length: 20 }, () => x.markRead(me, a.id)),
      ]);
      assert.deepEqual([...new Set(all.map(codeOf))], ['ok']);
      const acks = new Set(all.slice(0, 20).map((r) => r.value.ackAt));
      assert.equal(acks.size, 1);
      const row = await db.markAnnouncement({ id: a.id, userId: me.id });
      assert.equal(row.ackAt, [...acks][0]);
      assert.equal(await db.countAnnouncementPeople({ id: a.id, state: 'acked' }), 1);
      assert.equal(await db.countAnnouncementPeople({ id: a.id, state: 'read' }), 1);
    });

    await check('announcements race: 30 recipients acknowledging at once — 30 acknowledgements, the poster sees 30 of the audience', async () => {
      const a = await post({ requireAck: true });
      const all = await Promise.allSettled(crowd.map((p) => x.acknowledge(p, a.id)));
      assert.deepEqual([...new Set(all.map(codeOf))], ['ok']);
      const sent = (await x.sentList(await user('poster'), { get: (k) => (k === 'mine' ? '1' : '') })).items.find((y) => y.id === a.id);
      assert.equal(sent.ackCount, 30);
      assert.equal(sent.audienceCount, a.audienceCount);
    });

    await check('announcements race: 20 posts with one idempotency key at once — one announcement, every answer names it', async () => {
      const key = crypto.randomBytes(12).toString('hex');
      const before = await db.countSentAnnouncements({});
      const all = await Promise.allSettled(Array.from({ length: 20 }, async () => x.createAnnouncement(await user('poster'), { titleTh: 'ครั้งเดียว', titleEn: 'Once', audience, idemKey: key })));
      assert.deepEqual([...new Set(all.map(codeOf))], ['ok']);
      assert.equal(new Set(all.map((r) => r.value.announcement.id)).size, 1);
      assert.equal(all.filter((r) => r.value.existing === false).length, 1);
      assert.equal(await db.countSentAnnouncements({}), before + 1);
    });

    await check('announcements race: 10 edits from the same version at once — one is kept, the other 9 get 409 announcement_changed', async () => {
      const a = await post();
      const poster = await user('poster');
      const all = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => x.updateAnnouncement(poster, a.id, { version: a.version, titleTh: `แก้ ${i}`, titleEn: `Edit ${i}` })));
      assert.equal(all.filter((r) => r.status === 'fulfilled').length, 1);
      assert.deepEqual([...new Set(all.filter((r) => r.status === 'rejected').map(codeOf))], ['announcement_changed']);
      assert.equal((await db.getAnnouncement(a.id)).version, a.version + 1);
    });

    await check('announcements race: two fan-out runs over the same chunked announcement at once — every recipient row is written once and the count matches the audience', async () => {
      const R = require('../../server/lib/announcements/rules');
      const expected = await db.countAnnouncementAudience({ audience: x.expand(audience) });
      const row = {
        id: `ann_${crypto.randomUUID()}`, title: { en: 'Fan race', th: 'กระจายพร้อมกัน' }, body: null, important: false, publishedAt: new Date().toISOString(), unitId: units.fac.id,
        audience, requireAck: false, ackBy: null, expiresOn: null, status: 'published', fanout: 'pending', fanoutAfter: '', audienceCount: expected, createdBy: ids.poster,
      };
      const saved = await db.saveAnnouncement(row, { expectedVersion: 0 });
      const realChunk = R.CHUNK;
      const orig = db.announcementAudience;
      db.announcementAudience = (o) => orig({ ...o, limit: 4 });
      R.CHUNK = 4;
      try {
        await Promise.all([x.runFanout({ maxChunks: 50 }), x.runFanout({ maxChunks: 50 }), x.fanoutOne(saved, 50)]);
        let left = await db.getAnnouncement(saved.id);
        for (let i = 0; i < 20 && left.fanout === 'pending'; i += 1) left = (await x.fanoutOne(left, 50)) || (await db.getAnnouncement(saved.id));
        assert.equal(left.fanout, 'done');
      } finally {
        db.announcementAudience = orig;
        R.CHUNK = realChunk;
      }
      const rows = await db.listAnnouncementPeople({ id: saved.id, limit: 1000 });
      assert.equal(rows.length, expected);
      assert.equal(new Set(rows.map((r) => r.userId)).size, expected);
      assert.equal((await db.getAnnouncement(saved.id)).audienceCount, expected);
      assert.ok((await x.mine(crowd[0], q())).items.some((y) => y.id === saved.id));
    });

    await check('announcements race: withdrawing while people acknowledge — the rows stay, nobody can acknowledge after the withdrawal lands', async () => {
      const a = await post({ requireAck: true });
      const poster = await user('poster');
      const all = await Promise.allSettled([x.withdrawAnnouncement(poster, a.id, { version: a.version }), ...crowd.slice(0, 10).map((p) => x.acknowledge(p, a.id))]);
      assert.equal(all[0].status, 'fulfilled');
      assert.ok(all.slice(1).every((r) => r.status === 'fulfilled' || r.reason.code === 'withdrawn'));
      await assert.rejects(x.acknowledge(crowd[20], a.id), (e) => e.code === 'withdrawn');
      assert.equal(await db.countAnnouncementPeople({ id: a.id }), a.audienceCount);
    });
  } finally {
    w.cleanup();
  }
}

async function announcementsRacePostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const fieldOf = (r) => (r.status === 'rejected' ? r.reason.field || r.reason.message : 'ok');
  const row = (n, over = {}) => ({
    id: `ann_${tag}_${n}`, title: { en: 'Race' }, body: null, important: false, publishedAt: new Date().toISOString(), unitId: `ou_${tag}`,
    audience: { kind: 'groups', unitIds: [`ou_${tag}`] }, requireAck: true, ackBy: null, expiresOn: null, status: 'published', fanout: 'done', fanoutAfter: '',
    audienceCount: 0, createdBy: `${tag}poster`, ...over,
  });
  const peopleCount = async (id) => Number((await client.query('SELECT count(*)::int AS n FROM scx_announcement_people WHERE announcement_id = $1', [id])).rows[0].n);
  try {
    await check('announcements race (postgres): 20 inserts with one idempotency key at once — one row, 19 ConflictError idem; 20 saves from one version — one wins, 19 version', async () => {
      const key = crypto.randomBytes(12).toString('hex');
      const ins = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => db.saveAnnouncement(row(`idem${i}`, { idemKey: key, idemHash: 'h' }), { expectedVersion: 0 })));
      assert.equal(ins.filter((r) => r.status === 'fulfilled').length, 1);
      assert.deepEqual([...new Set(ins.filter((r) => r.status === 'rejected').map(fieldOf))], ['idem']);
      const cur = await db.saveAnnouncement(row('ver'), { expectedVersion: 0 });
      const ups = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => db.saveAnnouncement({ ...cur, title: { en: `Edit ${i}` } }, { expectedVersion: cur.version })));
      assert.equal(ups.filter((r) => r.status === 'fulfilled').length, 1);
      assert.deepEqual([...new Set(ups.filter((r) => r.status === 'rejected').map(fieldOf))], ['version']);
      assert.equal((await db.getAnnouncement(cur.id)).version, cur.version + 1);
    });

    await check('announcements race (postgres): overlapping fan-out chunks at once write each person once; 30 acknowledgements and reads by one person keep the first time', async () => {
      const a = await db.saveAnnouncement(row('fan'), { expectedVersion: 0 });
      const people = Array.from({ length: 300 }, (_, i) => `${tag}u${i}`);
      const chunks = Array.from({ length: 10 }, (_, i) => people.slice(i * 20, i * 20 + 120));
      const added = await Promise.all(chunks.map((c) => db.addAnnouncementPeople(a.id, c)));
      const expected = new Set(chunks.flat()).size;
      assert.equal(added.reduce((s, n) => s + n, 0), expected);
      assert.equal(await peopleCount(a.id), expected);
      const me = people[5];
      const all = await Promise.allSettled([
        ...Array.from({ length: 30 }, (_, i) => db.markAnnouncement({ id: a.id, userId: me, ack: true, at: new Date(Date.UTC(2031, 0, 1, 0, 0, i)).toISOString() })),
        ...Array.from({ length: 30 }, (_, i) => db.markAnnouncement({ id: a.id, userId: me, read: true, at: new Date(Date.UTC(2031, 0, 2, 0, 0, i)).toISOString() })),
      ]);
      assert.deepEqual([...new Set(all.map(fieldOf))], ['ok']);
      const final = await db.markAnnouncement({ id: a.id, userId: me });
      assert.equal(new Set(all.slice(0, 30).map((r) => r.value.ackAt)).size, 1);
      assert.equal(final.ackAt, all[0].value.ackAt);
      assert.equal(final.recipient, true);
      assert.equal(await peopleCount(a.id), expected);
      await assert.rejects(db.markAnnouncement({ id: a.id, userId: `${tag}stranger`, ack: true }), (e) => e.field === 'not_recipient');
    });

    await check('announcements race (postgres): 30 readers of an everyone post at once get one row each; a delete racing a first read never leaves a row without its announcement', async () => {
      const open = await db.saveAnnouncement(row('open', { audience: { kind: 'everyone' }, requireAck: false, fanout: 'none' }), { expectedVersion: 0 });
      const readers = Array.from({ length: 30 }, (_, i) => `${tag}r${i}`);
      const reads = await Promise.allSettled([...readers, ...readers].map((u) => db.markAnnouncement({ id: open.id, userId: u, read: true })));
      assert.deepEqual([...new Set(reads.map(fieldOf))], ['ok']);
      assert.equal(await peopleCount(open.id), 30);
      for (let i = 0; i < 5; i += 1) {
        const gone = await db.saveAnnouncement(row(`del${i}`, { audience: { kind: 'everyone' }, requireAck: false, fanout: 'none' }), { expectedVersion: 0 });
        const [del, read] = await Promise.allSettled([db.deleteAnnouncement(gone.id), db.markAnnouncement({ id: gone.id, userId: `${tag}d${i}`, read: true })]);
        assert.equal(del.status, 'fulfilled');
        const exists = Boolean(await db.getAnnouncement(gone.id));
        if (del.value) {
          assert.equal(exists, false);
          assert.ok(read.status === 'fulfilled' || read.reason.field === 'announcement');
        } else {
          assert.equal(exists, true);
          assert.equal(read.status, 'fulfilled');
        }
        assert.equal(await peopleCount(gone.id), exists ? 1 : 0);
      }
    });
  } finally {
    await client.query('DELETE FROM scx_announcements WHERE id LIKE $1', [`ann_${tag}_%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { announcementsRaceChecks, announcementsRacePostgresChecks };
