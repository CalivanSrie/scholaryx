'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { retentionWorld } = require('./retention');

const MIN = 60e3;
const TOUCHED = ['signIns', 'gradeViews', 'recordViews', 'dataAccess', 'classListViews', 'assistViews', 'integrityViews', 'announcementPeople', 'metricSnapshots', 'calendarFeeds', 'feedback', 'issues', 'issueEvents', 'privacyRequests', 'retentionRules', 'retentionRuns'];
const MARKER = 'MARKER-RETENTION-BODY';

function iso(ms) {
  return new Date(ms).toISOString();
}

async function plant(w) {
  const { db, x, ids, units } = w;
  const P = {};
  const cut = (days) => x.cutoff(days);
  const old = (days) => iso(Date.parse(cut(days).before) - MIN);
  const fresh = (days) => iso(Date.parse(cut(days).before) + MIN);
  const dayBefore = (days) => x.addDays(cut(days).day, -1);

  await db.addSignIn({ userId: ids.student, at: old(30), ok: true, method: 'password' });
  await db.addSignIn({ userId: ids.student, at: fresh(30), ok: true, method: 'password' });
  await db.addGradeView({ studentId: ids.student, viewerId: ids.teacher, what: 'grades', at: old(365) });
  await db.addGradeView({ studentId: ids.student, viewerId: ids.teacher, what: 'grades', at: fresh(365) });
  await db.addRecordView({ recordUserId: ids.student, viewerId: ids.officer, what: 'record', at: old(365) });
  await db.addRecordView({ recordUserId: ids.student, viewerId: ids.officer, what: 'record', at: fresh(365) });
  for (const at of [old(365), old(365), fresh(365)]) {
    await db.addClassListView({ viewerId: ids.teacher, filter: {}, count: 3, what: 'view', at });
    await db.addAssistView({ requestId: 'ar_1', studentId: ids.student, viewerId: ids.officer, what: 'request', at });
    await db.addIntegrityView({ integrityId: 'ic_1', studentId: ids.student, viewerId: ids.officer, what: 'case', at });
  }
  const da = (at) => ({ id: `da_${crypto.randomUUID()}`, subjectId: ids.student, viewerId: ids.teacher, viewerKind: 'user', viewerRef: null, what: 'fees.student', ref: 'r', unitId: units.dept.id, at });
  const many = Math.min(50000, Math.max(2500, (Number(process.env.SCX_FIXTURE_STUDENTS) || 0) * 2));
  for (let i = 0; i < many; i += 500) await db.addDataAccess(Array.from({ length: Math.min(500, many - i) }, () => da(old(365))));
  await db.addDataAccess([da(fresh(365)), da(fresh(365))]);
  P.dataAccessOld = many;

  const ann = async (id, over) => db.saveAnnouncement({
    id, title: { en: MARKER, th: MARKER }, body: { en: MARKER, th: MARKER }, important: false, publishedAt: iso(w.NOW - 400 * 864e5), unitId: units.top.id,
    audience: { kind: 'groups', unitIds: [units.dept.id] }, requireAck: true, ackBy: null, expiresOn: null, status: 'published', fanout: 'done', fanoutAfter: '', audienceCount: 2,
    createdBy: ids.officer, editedAt: null, withdrawnBy: null, withdrawnAt: null, idemKey: null, idemHash: null, ...over,
  }, { expectedVersion: 0 });
  const annDay = cut(90).day;
  P.ann = {
    withdrawnOld: 'ann_rt_w_old', withdrawnNew: 'ann_rt_w_new', expiredOld: 'ann_rt_e_old', expiredToday: 'ann_rt_e_cut', live: 'ann_rt_live',
  };
  await ann(P.ann.withdrawnOld, { status: 'withdrawn', withdrawnAt: old(90), withdrawnBy: ids.officer });
  await ann(P.ann.withdrawnNew, { status: 'withdrawn', withdrawnAt: fresh(90), withdrawnBy: ids.officer });
  await ann(P.ann.expiredOld, { expiresOn: x.addDays(annDay, -1) });
  await ann(P.ann.expiredToday, { expiresOn: annDay });
  await ann(P.ann.live, {});
  for (const id of Object.values(P.ann)) {
    await db.addAnnouncementPeople(id, [ids.student, ids.student2]);
    await db.markAnnouncement({ id, userId: ids.student, ack: true, at: old(90) });
  }

  await db.saveMetricSnapshot({ metric: 'students.active', unitId: units.top.id, termId: null, byKey: '', day: dayBefore(90), rows: [{ value: 1 }] });
  await db.saveMetricSnapshot({ metric: 'students.active', unitId: units.top.id, termId: null, byKey: '', day: cut(90).day, rows: [{ value: 2 }] });

  const feed = (over) => db.saveCalendarFeed({ userId: ids.student, name: 'Feed', sources: ['academic'], lang: 'en', tokenHash: crypto.randomBytes(32).toString('hex'), tokenHint: 'abcd', ...over }, { expectedVersion: 0 });
  P.feeds = {
    revokedOld: (await feed({ status: 'revoked', revokedReason: 'owner', revokedAt: old(30) })).id,
    revokedNew: (await feed({ status: 'revoked', revokedReason: 'owner', revokedAt: fresh(30) })).id,
    active: (await feed({ status: 'active', createdAt: old(400) })).id,
  };

  const fb = (id, over) => db.addFeedback({
    id, unitId: units.dept.id, topic: 'other', subject: 'Subject', text: MARKER, anonymous: false, senderId: ids.student, followHash: null, createdOn: '2029-01-01', status: 'closed',
    closedReason: 'done', replies: [], updatedAt: null, closedOn: dayBefore(365), ...over,
  });
  P.fb = { namedOld: 'fb_rt_named_old', namedCut: 'fb_rt_named_cut', anonOld: 'fb_rt_anon_old', openOld: 'fb_rt_open_old' };
  await fb(P.fb.namedOld, {});
  await fb(P.fb.namedCut, { closedOn: cut(365).day });
  await fb(P.fb.anonOld, { anonymous: true, senderId: null, followHash: crypto.randomBytes(16).toString('hex') });
  await fb(P.fb.openOld, { status: 'in_review', closedReason: null, closedOn: null });

  const filesRoot = path.join(w.ctx.uploads.dir, 'step9', 'issues');
  const photo = (owner) => {
    const hex = crypto.randomBytes(16).toString('hex');
    const dir = path.join(filesRoot, owner);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${hex}.webp`), Buffer.from('RIFF0000WEBP'));
    fs.writeFileSync(path.join(dir, `${hex}.json`), JSON.stringify({ name: 'p.webp', size: 12, sha256: '', at: old(400) }));
    return { id: `ip_${hex}`, file: path.join(dir, `${hex}.webp`) };
  };
  const issue = async (ref, status, closedAt, reporterPhoto, eventPhoto) => db.addIssue({
    ref, reporterId: ids.student, category: 'other', unitId: units.dept.id, campusId: null, building: '', room: '', place: '', title: `Issue ${ref}`, description: MARKER,
    photoIds: reporterPhoto ? [reporterPhoto.id] : [], priority: 'normal', status, assigneeId: null, dueAt: old(400), resolvedAt: closedAt, closedAt, reopened: 0, rating: null, ratingNote: '', ratedAt: null,
  }, { what: 'comment', from: null, to: null, text: MARKER, photoIds: eventPhoto ? [eventPhoto.id] : [], internal: false, by: ids.officer, at: old(400) });
  P.photos = { oldReporter: photo(ids.student), oldEvent: photo(ids.officer), newReporter: photo(ids.student), openReporter: photo(ids.student) };
  P.issues = {
    closedOld: (await issue('RT-0001', 'closed', old(90), P.photos.oldReporter, P.photos.oldEvent)).id,
    closedNew: (await issue('RT-0002', 'closed', fresh(90), P.photos.newReporter, null)).id,
    openOld: (await issue('RT-0003', 'in_progress', null, P.photos.openReporter, null)).id,
  };

  const pr = async (id, kind, status, closedAt) => db.savePrivacyRequest({
    id, ref: `PR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`, userId: ids.student, kind, sealed: `${MARKER}-text`, status, dueOn: '2029-01-31',
    answerSealed: status === 'answered' ? `${MARKER}-answer` : '', refusedReason: status === 'refused' ? 'other' : null, handledBy: status === 'withdrawn' ? null : ids.dpoA,
    idemKey: null, idemHash: null, createdAt: old(1500), updatedAt: closedAt || old(1500), closedAt,
  }, { expectedVersion: 0 });
  P.pr = { answeredOld: 'pr_rt_ans_old', refusedOld: 'pr_rt_ref_old', withdrawnOld: 'pr_rt_wd_old', answeredNew: 'pr_rt_ans_new', openOld: 'pr_rt_open_old' };
  await pr(P.pr.answeredOld, 'access', 'answered', old(1095));
  await pr(P.pr.refusedOld, 'erasure', 'refused', old(1095));
  await pr(P.pr.withdrawnOld, 'correction', 'withdrawn', old(1095));
  await pr(P.pr.answeredNew, 'portability', 'answered', fresh(1095));
  await pr(P.pr.openOld, 'other', 'open', null);
  return P;
}

async function activate(db, key, days, effectiveOn = '2031-03-01') {
  const cur = await db.getRetentionRule(key);
  return db.saveRetentionRule({ key, days, status: 'active', proposedDays: null, effectiveOn, caseId: null, heldReason: null, updatedBy: 'check' }, { expectedVersion: cur ? cur.version : 0 });
}

const PERIODS = { signIns: 30, gradeViews: 365, recordViews: 365, dataAccess: 365, classListViews: 365, assistViews: 365, integrityViews: 365, announcementPeople: 90, metricSnapshots: 90, calendarFeedsRevoked: 30, feedbackNamed: 365, issuePhotos: 90, privacyRequestsClosed: 1095 };

async function retentionPurgeChecks({ check, root }) {
  const w = await retentionWorld(root);
  const { x, db, user, audits, off, clock } = w;
  const file = path.join(w.tmp, 'db.json');
  const snap = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const others = (d) => Object.fromEntries(Object.entries(d).filter(([k]) => !TOUCHED.includes(k)));
  try {
    const P = await plant(w);

    await check('retention purge: nothing is deleted while every kind is off, before 02:00, before the start date, in demo mode or when the stored site mode differs', async () => {
      const before = snap();
      assert.deepEqual(await x.runPurge(), { kinds: {} });
      for (const key of Object.keys(PERIODS)) await activate(db, key, PERIODS[key], '2031-03-11');
      assert.deepEqual(await x.runPurge(), { kinds: {} }, 'never before the start date');
      for (const key of Object.keys(PERIODS)) await activate(db, key, PERIODS[key]);
      clock.add(-9 * 3600e3);
      try {
        assert.deepEqual(await x.runPurge(), { skipped: 'early' });
      } finally {
        clock.reset();
      }
      const was = x.modeNow;
      x.modeNow = () => 'demo';
      try {
        assert.deepEqual(await x.runPurge(), { skipped: 'mode' });
      } finally {
        x.modeNow = was;
      }
      const mode = x.mode;
      x.mode = () => 'demo';
      try {
        assert.deepEqual(await x.runPurge(), { skipped: 'mode' });
      } finally {
        x.mode = mode;
      }
      const after = snap();
      for (const k of ['signIns', 'gradeViews', 'recordViews', 'dataAccess', 'classListViews', 'assistViews', 'integrityViews', 'announcementPeople', 'metricSnapshots', 'calendarFeeds', 'feedback', 'issues', 'issueEvents']) {
        assert.deepEqual(after[k], before[k], k);
      }
      assert.equal(await db.countRetentionRuns({}), 0);
    });

    await check('retention purge: each active kind deletes or anonymises only what is older than the cut-off, planted rows that must stay stay, and every other data set is unchanged', async () => {
      const before = snap();
      const wrapped = db.deleteDataAccessBefore;
      const limits = [];
      db.deleteDataAccessBefore = async (a) => {
        limits.push(a.limit);
        return wrapped(a);
      };
      let out;
      try {
        out = await x.runPurge();
      } finally {
        db.deleteDataAccessBefore = wrapped;
      }
      assert.deepEqual(Object.keys(out.kinds).sort(), Object.keys(PERIODS).sort());
      assert.ok(Object.values(out.kinds).every((k) => k.ok), JSON.stringify(out));
      assert.ok(limits.every((n) => n === 1000) && limits.length === Math.min(50, Math.floor(P.dataAccessOld / 1000) + 1), `chunks of 1,000: ${limits.join(',')}`);
      const after = snap();
      assert.deepEqual(others(after), others(before), 'nothing outside the retention kinds changed (audit, grades, records, documents, money, cases, accounts)');

      const cutOf = (days) => x.cutoff(days).before;
      for (const k of ['classListViews', 'assistViews', 'integrityViews']) assert.deepEqual([before[k].length, out.kinds[k].removed, after[k].length], [3, 2, 1], k);
      for (const [k, days] of [['signIns', 30], ['gradeViews', 365], ['recordViews', 365], ['dataAccess', 365], ['classListViews', 365], ['assistViews', 365], ['integrityViews', 365]]) {
        assert.ok(after[k].length > 0 && after[k].every((r) => r.at >= cutOf(days)), `${k}: only newer rows left`);
        assert.equal(before[k].filter((r) => r.at >= cutOf(days)).length, after[k].length, `${k}: every newer row kept`);
      }
      assert.equal(out.kinds.dataAccess.removed, before.dataAccess.filter((r) => r.at < cutOf(365)).length);

      const peopleOf = (id) => after.announcementPeople.filter((r) => r.announcementId === id).length;
      assert.deepEqual([peopleOf(P.ann.withdrawnOld), peopleOf(P.ann.expiredOld)], [0, 0], 'marks of ended announcements removed');
      assert.deepEqual([peopleOf(P.ann.withdrawnNew), peopleOf(P.ann.expiredToday), peopleOf(P.ann.live)], [2, 2, 2], 'other marks kept');
      assert.equal(after.announcements.length, before.announcements.length, 'announcements themselves are kept');

      assert.deepEqual(after.metricSnapshots.map((s) => s.day), [x.cutoff(90).day]);

      const feedIds = after.calendarFeeds.map((f) => f.id);
      assert.ok(!feedIds.includes(P.feeds.revokedOld) && feedIds.includes(P.feeds.revokedNew) && feedIds.includes(P.feeds.active));

      const fbOf = (id) => after.feedback.find((f) => f.id === id);
      assert.equal(fbOf(P.fb.namedOld).senderId, null, 'named feedback closed long ago loses its sender');
      assert.equal(fbOf(P.fb.namedOld).text, MARKER, 'the text is kept');
      assert.equal(fbOf(P.fb.namedOld).anonymous, false);
      assert.equal(fbOf(P.fb.namedCut).senderId, w.ids.student);
      assert.equal(fbOf(P.fb.openOld).senderId, w.ids.student);
      assert.deepEqual(fbOf(P.fb.anonOld), before.feedback.find((f) => f.id === P.fb.anonOld), 'anonymous feedback is untouched');

      const issueOf = (id) => after.issues.find((i) => i.id === id);
      assert.deepEqual(issueOf(P.issues.closedOld).photoIds, []);
      assert.equal(issueOf(P.issues.closedOld).description, MARKER, 'the report is kept');
      assert.ok(after.issueEvents.filter((e) => e.issueId === P.issues.closedOld).every((e) => !e.photoIds.length));
      assert.equal(fs.existsSync(P.photos.oldReporter.file), false);
      assert.equal(fs.existsSync(P.photos.oldEvent.file), false);
      assert.deepEqual(issueOf(P.issues.closedNew).photoIds, [P.photos.newReporter.id]);
      assert.deepEqual(issueOf(P.issues.openOld).photoIds, [P.photos.openReporter.id]);
      assert.ok(fs.existsSync(P.photos.newReporter.file) && fs.existsSync(P.photos.openReporter.file));

      const prOf = (id) => after.privacyRequests.find((r) => r.id === id);
      const prWas = (id) => before.privacyRequests.find((r) => r.id === id);
      for (const id of [P.pr.answeredOld, P.pr.refusedOld, P.pr.withdrawnOld]) {
        const r = prOf(id);
        assert.deepEqual([r.sealed, r.answerSealed, r.version], ['', '', prWas(id).version + 1], `${id}: closed long ago loses its texts`);
        assert.deepEqual([r.status, r.closedAt, r.ref, r.kind, r.userId], [prWas(id).status, prWas(id).closedAt, prWas(id).ref, prWas(id).kind, prWas(id).userId], `${id}: row and dates kept`);
      }
      assert.equal(out.kinds.privacyRequestsClosed.removed, 3);
      assert.deepEqual(prOf(P.pr.answeredNew), prWas(P.pr.answeredNew), 'a request closed inside the period is untouched');
      assert.deepEqual(prOf(P.pr.openOld), prWas(P.pr.openOld), 'an open request is untouched');

      const runs = await db.listRetentionRuns({ limit: 50 });
      assert.equal(runs.length, Object.keys(PERIODS).length, 'one run row per kind');
      const lines = audits.filter((a) => a.action === 'retention_purged');
      assert.equal(lines.length, Object.keys(PERIODS).length, 'one audit line per kind');
      assert.ok(lines.every((a) => /^[A-Za-z]+ removed=\d+$/.test(a.name) && a.by === 'system'), 'counts only, no ids');
      const text = JSON.stringify({ runs, lines });
      assert.ok(!text.includes(MARKER) && !text.includes(w.ids.student), 'no content and no ids in runs or audit');
    });

    await check('retention purge: closed privacy requests — a cleared request is not counted again and a chunk changes at most its limit, oldest first', async () => {
      const before = x.cutoff(PERIODS.privacyRequestsClosed).before;
      assert.equal(await db.countPrivacyRequestsBefore({ before }), 0, 'already cleared requests are not counted again');
      assert.equal(await db.anonymisePrivacyRequestsBefore({ before, limit: 10 }), 0);
      const at = (ms) => iso(Date.parse(before) - ms);
      const ids = [];
      for (const [i, kind] of ['access', 'correction', 'erasure'].entries()) {
        const id = `pr_rt_lim_${i}`;
        ids.push(id);
        await db.savePrivacyRequest({
          id, ref: `PR-LIM${i}${crypto.randomBytes(2).toString('hex').toUpperCase()}`, userId: w.ids.student2, kind, sealed: MARKER, status: 'answered', dueOn: '2029-01-31', answerSealed: MARKER,
          refusedReason: null, handledBy: w.ids.dpoA, idemKey: null, idemHash: null, createdAt: at(400 * 864e5), updatedAt: at((3 - i) * MIN), closedAt: at((3 - i) * MIN),
        }, { expectedVersion: 0 });
      }
      assert.equal(await db.countPrivacyRequestsBefore({ before }), 3);
      assert.equal(await db.anonymisePrivacyRequestsBefore({ before, limit: 2 }), 2);
      const rows = await Promise.all(ids.map((id) => db.getPrivacyRequest(id)));
      assert.deepEqual(rows.map((r) => r.sealed === ''), [true, true, false], 'the two oldest first');
      assert.equal(await db.countPrivacyRequestsBefore({ before }), 1);
      assert.equal(await db.anonymisePrivacyRequestsBefore({ before, limit: 0 }), 0);
      assert.equal(await db.anonymisePrivacyRequestsBefore({ before, limit: 5 }), 1);
      assert.equal(await db.countPrivacyRequestsBefore({ before }), 0);
    });

    await check('retention purge: once a day per kind — a second run the same day does nothing, the next day after 02:00 it runs again', async () => {
      const count = await db.countRetentionRuns({});
      assert.deepEqual(await x.runPurge(), { kinds: {} });
      assert.equal(await db.countRetentionRuns({}), count);
      clock.add(864e5);
      try {
        const out = await x.runPurge();
        assert.equal(Object.keys(out.kinds).length, Object.keys(PERIODS).length);
      } finally {
        clock.reset();
      }
    });

    await check('retention purge: a held kind and a kind turned off delete nothing and get no run row; a pending shorter period never cuts below the period in use', async () => {
      clock.add(2 * 864e5);
      try {
        const cutAt = (days) => Date.parse(x.cutoff(days).before);
        const signInAt = iso(cutAt(30) - MIN);
        const gradeAt = iso(cutAt(365) - MIN);
        const between = iso(cutAt(365) - MIN);
        await db.addSignIn({ userId: w.ids.student, at: signInAt, ok: true, method: 'password' });
        await db.addGradeView({ studentId: w.ids.student, viewerId: w.ids.teacher, what: 'grades', at: gradeAt });
        await db.addRecordView({ recordUserId: w.ids.student, viewerId: w.ids.officer, what: 'record', at: between });
        const s = await db.getRetentionRule('signIns');
        await db.saveRetentionRule({ ...s, status: 'held', heldReason: 'check' }, { expectedVersion: s.version });
        const g = await db.getRetentionRule('gradeViews');
        await db.saveRetentionRule({ ...g, status: 'off', effectiveOn: null }, { expectedVersion: g.version });
        const r = await activate(db, 'recordViews', 400);
        await db.saveRetentionRule({ ...r, proposedDays: 365, caseId: 'wf_check' }, { expectedVersion: r.version });
        const runs = { signIns: await db.countRetentionRuns({ key: 'signIns' }), gradeViews: await db.countRetentionRuns({ key: 'gradeViews' }) };
        const out = await x.runPurge();
        assert.ok(!('signIns' in out.kinds) && !('gradeViews' in out.kinds), JSON.stringify(out));
        assert.equal(out.kinds.recordViews.ok, true);
        assert.equal(await db.countRetentionRuns({ key: 'signIns' }), runs.signIns);
        assert.equal(await db.countRetentionRuns({ key: 'gradeViews' }), runs.gradeViews);
        const d = snap();
        assert.ok(d.signIns.some((y) => y.at === signInAt), 'held: the old sign-in stays');
        assert.ok(d.gradeViews.some((y) => y.at === gradeAt), 'off: the old grade view stays');
        assert.ok(d.recordViews.some((y) => y.at === between), 'pending shorter period: rows inside the period in use stay');
      } finally {
        clock.reset();
      }
    });

    await check('retention purge: at most 50,000 per kind per day in 1,000-row chunks; the rule, the site mode and the system are checked again before every chunk', async () => {
      const key = 'chunkCheck';
      const rule = await activate(db, key, 30);
      const fake = (purge, extra = {}) => ({ key, feature: 'retention', methods: ['getRetentionRule'], ready: null, purge, ...extra });
      let calls = 0;
      const full = await x.purgeKind(fake(async ({ limit }) => { calls += 1; assert.ok(limit <= 1000); return limit; }), rule);
      assert.deepEqual([full.removed, full.ok, calls], [50000, true, 50]);
      calls = 0;
      const changed = await x.purgeKind(fake(async ({ limit }) => {
        calls += 1;
        if (calls === 3) await activate(db, key, 40);
        return limit;
      }), rule);
      assert.deepEqual([changed.removed, changed.ok, changed.error, calls], [3000, true, 'rule_changed', 3]);
      const now = await db.getRetentionRule(key);
      calls = 0;
      const was = x.modeNow;
      const moved = await x.purgeKind(fake(async ({ limit }) => {
        calls += 1;
        if (calls === 2) x.modeNow = () => 'demo';
        return limit;
      }), now);
      x.modeNow = was;
      assert.deepEqual([moved.removed, moved.error, calls], [2000, 'mode_changed', 2]);
      calls = 0;
      const offMid = await x.purgeKind(fake(async ({ limit }) => {
        calls += 1;
        off.add('retention');
        return limit;
      }), now);
      off.delete('retention');
      assert.deepEqual([offMid.removed, offMid.error, calls], [1000, 'feature_off', 1]);
      const bad = await x.purgeKind(fake(async ({ limit }) => limit + 1), now);
      assert.deepEqual([bad.ok, bad.error], [false, 'bad_count']);
    });

    await check('retention purge: a failure stops that kind for the day, is logged by code only and gives privacy officers a notice', async () => {
      const key = 'failCheck';
      const rule = await activate(db, key, 30);
      const out = await x.purgeKind({ key, feature: 'retention', methods: ['getRetentionRule'], ready: null, purge: async () => { const e = new Error(`secret ${MARKER}`); e.code = 'Disk Full!'; throw e; } }, rule);
      assert.deepEqual([out.ok, out.error, out.removed], [false, 'disk_full_', 0]);
      const [last] = await db.listRetentionRuns({ key, limit: 1 });
      assert.deepEqual([last.ok, last.error], [false, 'disk_full_']);
      assert.ok(!JSON.stringify(audits).includes(MARKER));
      await activate(db, 'signIns', 30);
      await db.addRetentionRun({ key: 'signIns', before: iso(w.NOW - 30 * 864e5), removed: 0, ok: false, error: 'failed', at: iso(w.NOW) });
      const notes = await x.noticesFor(await user('dpoA'), w.NOW - 3600e3);
      assert.ok(notes.length >= 1 && notes.every((n) => n.kind === 'retention_failed' && n.href === '/privacy-office#retention'));
      assert.deepEqual(await x.noticesFor(await user('student'), w.NOW - 3600e3), []);
      assert.deepEqual(await x.noticesFor(await user('admin'), w.NOW - 3600e3), []);
    });

    await check('retention purge: sign-ins keep the fixed 180-day prune while the kind is off or the system is off, and skip it while the rule is in use or held', async () => {
      const { createSignIns } = require('../../server/lib/sign-ins');
      const signIns = createSignIns({ db, features: { on: () => true }, config: {} });
      signIns.useRetention(() => (w.features.on('retention') ? x.keepsSignIns() : true));
      await db.addSignIn({ userId: w.ids.student, at: iso(w.NOW - 200 * 864e5), ok: true, method: 'password' });
      await activate(db, 'signIns', 365);
      assert.deepEqual(await signIns.prune(null, w.NOW), { removed: 0, skipped: 'retention' });
      const cur = await db.getRetentionRule('signIns');
      await db.saveRetentionRule({ ...cur, status: 'held', heldReason: 'x' }, { expectedVersion: cur.version });
      assert.deepEqual(await signIns.prune(null, w.NOW), { removed: 0, skipped: 'retention' });
      off.add('retention');
      try {
        assert.equal((await signIns.prune(null, w.NOW)).removed, 1, 'system off: 180 days as before');
      } finally {
        off.delete('retention');
      }
      await db.addSignIn({ userId: w.ids.student, at: iso(w.NOW - 200 * 864e5), ok: true, method: 'password' });
      const held = await db.getRetentionRule('signIns');
      await db.saveRetentionRule({ ...held, status: 'off', heldReason: null }, { expectedVersion: held.version });
      assert.equal((await signIns.prune(null, w.NOW)).removed, 1, 'kind off: 180 days as before');
    });
  } finally {
    w.cleanup();
  }
}

async function retentionPostgresChecks({ check, root }) {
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
  const before = '1990-01-01T00:00:00.000Z';
  const day = '1990-01-01';
  try {
    await check('retention (postgres): rules and runs round trip with versions; every kind method answers on an empty cut-off; a chunk deletes at most its limit and only older rows', async () => {
      const key = `${tag}Rule`;
      const r1 = await db.saveRetentionRule({ key, days: 30, status: 'proposed', proposedDays: 30, effectiveOn: null, caseId: 'wf_x', heldReason: null, updatedBy: 'u' }, { expectedVersion: 0 });
      assert.deepEqual([r1.version, r1.status, r1.proposedDays], [1, 'proposed', 30]);
      await assert.rejects(db.saveRetentionRule({ ...r1 }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT');
      await assert.rejects(db.saveRetentionRule({ ...r1, status: 'active' }, { expectedVersion: 9 }), (e) => e.code === 'SCX_CONFLICT');
      const r2 = await db.saveRetentionRule({ ...r1, status: 'active', proposedDays: null, caseId: null, effectiveOn: '2031-03-17' }, { expectedVersion: 1 });
      assert.deepEqual([r2.version, r2.status, r2.effectiveOn, r2.caseId], [2, 'active', '2031-03-17', null]);
      await db.addRetentionRun({ key, before, removed: 3, ok: true, error: null, at: '2031-03-10T03:00:00.000Z' });
      await db.addRetentionRun({ key, before, removed: 0, ok: false, error: 'failed', at: '2031-03-11T03:00:00.000Z' });
      assert.deepEqual((await db.listRetentionRuns({ keys: [key], limit: 5 })).map((r) => [r.removed, r.ok]), [[0, false], [3, true]]);
      assert.equal(await db.countRetentionRuns({ keys: [key], ok: false }), 1);
      for (const [count, change] of [['countSignInsBefore', 'purgeSignInsBefore'], ['countGradeViewsBefore', 'deleteGradeViewsBefore'], ['countRecordViewsBefore', 'deleteRecordViewsBefore'],
        ['countDataAccessBefore', 'deleteDataAccessBefore'], ['countClassListViewsBefore', 'deleteClassListViewsBefore'], ['countAssistViewsBefore', 'deleteAssistViewsBefore'],
        ['countIntegrityViewsBefore', 'deleteIntegrityViewsBefore'], ['countAnnouncementPeopleBefore', 'deleteAnnouncementPeopleBefore'], ['countMetricSnapshotsBefore', 'deleteMetricSnapshotsBefore'],
        ['countRevokedCalendarFeedsBefore', 'deleteRevokedCalendarFeedsBefore'], ['countFeedbackNamedBefore', 'anonymiseFeedbackBefore'], ['countIssuePhotosClosedBefore', 'issuePhotosClosedBefore'],
        ['countPrivacyRequestsBefore', 'anonymisePrivacyRequestsBefore']]) {
        assert.equal(typeof await db[count]({ before, day }), 'number', count);
        const out = await db[change]({ before, day, limit: 10 });
        assert.ok(out === 0 || (Array.isArray(out) && out.length === 0), change);
      }
      assert.equal(await db.clearIssuePhotos({ issueIds: [`${tag}none`], before }), 0);
      const viewed = (at) => [
        db.addClassListView({ viewerId: tag, filter: {}, count: 1, what: 'view', at }), db.addAssistView({ requestId: tag, studentId: tag, viewerId: tag, what: 'request', at }),
        db.addIntegrityView({ integrityId: tag, studentId: tag, viewerId: tag, what: 'case', at }),
      ];
      for (const at of ['1989-01-01T00:00:00.000Z', '1989-02-01T00:00:00.000Z', '1989-03-01T00:00:00.000Z', before]) await Promise.all(viewed(at));
      for (const name of ['ClassListViews', 'AssistViews', 'IntegrityViews']) {
        assert.equal(await db[`count${name}Before`]({ before }), 3, name);
        assert.deepEqual([await db[`delete${name}Before`]({ before, limit: 2 }), await db[`delete${name}Before`]({ before, limit: 2 }), await db[`delete${name}Before`]({ before, limit: 2 })], [2, 1, 0], name);
      }
      assert.deepEqual([await db.listClassListViews({ viewerId: tag }), await db.listAssistViews({ studentId: tag }), await db.listIntegrityViews({ studentId: tag })].map((l) => l.length), [1, 1, 1], 'the one at the cut-off stays');
      await client.query(`INSERT INTO scx_data_access (id, subject_id, what, at) SELECT 'da_' || $1::text || '_' || n, $1::text, 'fees.student', $2::timestamptz - make_interval(mins => n) FROM generate_series(1, 25) n`, [tag, before]);
      await client.query(`INSERT INTO scx_data_access (id, subject_id, what, at) VALUES ('da_' || $1::text || '_new', $1::text, 'fees.student', $2::timestamptz + interval '1 minute')`, [tag, before]);
      assert.equal(await db.countDataAccessBefore({ before }), 25);
      assert.equal(await db.deleteDataAccessBefore({ before, limit: 10 }), 10);
      assert.equal(await db.deleteDataAccessBefore({ before, limit: 10 }), 10);
      assert.equal(await db.deleteDataAccessBefore({ before, limit: 10 }), 5);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM scx_data_access WHERE subject_id = $1', [tag])).rows[0].n, 1);
    });
  } finally {
    for (const table of ['scx_class_list_views', 'scx_assist_views', 'scx_integrity_views']) await client.query(`DELETE FROM ${table} WHERE viewer_id = $1`, [tag]).catch(() => {});
    await client.query('DELETE FROM scx_data_access WHERE subject_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_retention_runs WHERE key LIKE $1', [`${tag}%`]).catch(() => {});
    await client.query('DELETE FROM scx_retention_rules WHERE key LIKE $1', [`${tag}%`]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { retentionPurgeChecks, retentionPostgresChecks };
