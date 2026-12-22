'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { unzip } = require('./data-export');

const MARK = {
  anon: 'MARKER-DX-ANONYMOUS-FEEDBACK',
  named: 'MARKER-DX-NAMED-FEEDBACK',
  internal: 'MARKER-DX-INTERNAL-NOTE',
  issue: 'MARKER-DX-OWN-ISSUE',
  secret: 'MARKERDXSECRET2FA',
  token: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
};

function objectsWith(value, test, out = []) {
  if (Array.isArray(value)) for (const v of value) objectsWith(v, test, out);
  else if (value && typeof value === 'object') {
    if (test(value)) out.push(value);
    for (const v of Object.values(value)) objectsWith(v, test, out);
  }
  return out;
}

async function dataExportLeakChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section, units } = w;
  const L = require('../../server/lib/grades/lock');
  const secrets = { SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url'), SCX_RECORDS_KEY: crypto.randomBytes(32).toString('base64url') };
  require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret: (n, v) => { secrets[n] = v; } });
  const prove = async () => {};
  const fill = async (s, letters) => {
    const t = await user('teacher');
    const v = await g.view(t, s.id);
    const items = Object.entries(letters).map(([k, letter]) => ({ userId: ids[k], version: (v.entries.find((e) => e.userId === ids[k]) || { version: 0 }).version, letter }));
    return g.saveEntries(t, s.id, { sheetVersion: v.sheet.version, items });
  };
  const decide = async (who, caseId) => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action: 'approve', version: c.version, note: '' }, { prove });
  };
  const publish = async (s, letters) => {
    await fill(s, letters);
    const t = await user('teacher');
    const v = await g.view(t, s.id);
    const { caseId } = await g.submit(t, s.id, { version: v.sheet.version, digest: v.currentDigest }, { prove });
    await decide('head', caseId);
    await decide('registrar', caseId);
    assert.equal((await db.getGradeSheet(s.id)).status, 'published');
  };
  const ctx = { ...w.ctx, noticeSources: [], siteMode: 'real', auth: {}, jobs: null };
  const DX = require('../../server/lib/data-export');
  const x = DX.forCtx(ctx);
  const { buildZip } = require('../../server/lib/data-export/build');
  let lockedId = null;
  L.useLock({ key: 'data-export.check', locked: async ({ sectionIds }) => new Set(sectionIds.filter((id) => id === lockedId)) });
  try {
    const locked = await section('GR101', { students: ['student', 'student2'] });
    const open = await section('GR102', { students: ['student', 'student2'] });
    await publish(locked, { student: 'A', student2: 'B' });
    await publish(open, { student: 'C', student2: 'D' });
    lockedId = locked.id;
    await db.addFeedback({
      id: `fb_${crypto.randomUUID()}`, unitId: units.dept.id, topic: 'other', subject: 'Anonymous', text: MARK.anon, anonymous: true, senderId: null,
      followHash: crypto.randomBytes(16).toString('hex'), createdOn: '2030-01-01', status: 'new', closedReason: null, replies: [], updatedAt: null, closedOn: null,
    });
    await db.addFeedback({
      id: `fb_${crypto.randomUUID()}`, unitId: units.dept.id, topic: 'other', subject: MARK.named, text: MARK.named, anonymous: false, senderId: ids.student,
      followHash: null, createdOn: '2030-01-02', status: 'new', closedReason: null, replies: [], updatedAt: null, closedOn: null,
    });
    await db.addIssue({
      ref: 'DX-0001', reporterId: ids.student, category: 'other', unitId: units.dept.id, campusId: null, building: '', room: '', place: '', title: MARK.issue, description: MARK.issue,
      photoIds: [], priority: 'normal', status: 'in_progress', assigneeId: ids.registrar, dueAt: null, resolvedAt: null, closedAt: null, reopened: 0, rating: null, ratingNote: '', ratedAt: null,
    }, { what: 'comment', from: null, to: null, text: MARK.internal, photoIds: [], internal: true, by: ids.registrar, at: new Date().toISOString() });
    await db.updateUser(ids.student, { twoFactor: { enabled: true, secret: MARK.secret, backup: [MARK.secret] }, passwordHash: await require('../../server/lib/password').hashPassword('Leak-check-pass-2031!') });
    if (typeof db.saveCalendarFeed === 'function') {
      await db.saveCalendarFeed({ userId: ids.student, name: 'My classes', sources: ['academic'], lang: 'en', tokenHash: MARK.token, tokenHint: MARK.token.slice(-4) }, { expectedVersion: 0 });
    }
    const student = await user('student');
    const classmate = await user('student2');
    const out = await buildZip(ctx, student, x.liveSections().map((s) => s.key), { live: x.live });
    const files = unzip(out.zip);
    const all = [...files.values()].join('\n');

    await check('data export leaks: the copy is made from every part that is on, none failing, and the grades, feedback and problem report parts are in it', async () => {
      assert.deepEqual(out.missing, []);
      for (const k of ['account', 'grades', 'feedback', 'issues', 'calendar', 'views']) assert.ok(out.included.includes(k), k);
    });

    await check('data export leaks: a grade locked for the student (E5) shows no letter, an open grade shows its letter', async () => {
      const gradesJson = JSON.parse(files.get('grades.json'));
      const lockedRows = objectsWith(gradesJson, (o) => o.courseCode === 'GR101' && 'letter' in o);
      const openRows = objectsWith(gradesJson, (o) => o.courseCode === 'GR102' && 'letter' in o);
      assert.ok(openRows.length && openRows.every((o) => o.letter === 'C'), JSON.stringify(openRows));
      assert.ok(lockedRows.length > 0, 'the locked course is listed');
      assert.ok(lockedRows.every((o) => o.letter === null || o.letter === undefined || o.letter === ''), JSON.stringify(lockedRows));
      const own = await g.me(student);
      assert.deepEqual(objectsWith(own, (o) => o.courseCode === 'GR101' && 'letter' in o).map((o) => o.letter ?? null), lockedRows.map((o) => o.letter ?? null), 'the same as the student page');
    });

    await check('data export leaks: anonymous feedback, internal problem-report notes, classmates, the two-step secret, calendar tokens and password hashes are never in the copy', async () => {
      assert.ok(all.includes(MARK.named), 'the named feedback is there');
      assert.ok(all.includes(MARK.issue), 'the own problem report is there');
      for (const [what, text] of [['anonymous feedback', MARK.anon], ['internal note', MARK.internal], ['2FA secret', MARK.secret], ['calendar token hash', MARK.token],
        ['calendar token hint', MARK.token.slice(-4) + '"'], ['classmate name', classmate.name], ['classmate number', classmate.studentId], ['password hash', String(student.passwordHash).slice(0, 24)]]) {
        assert.ok(!all.includes(text), `${what} leaked`);
      }
      const keys = new Set();
      for (const [name, text] of files) if (name.endsWith('.json')) objectsWith(JSON.parse(text), (o) => { for (const k of Object.keys(o)) keys.add(k); return false; });
      for (const k of keys) assert.ok(!/^(passwordHash|secret|token|tokenHash|tokenHint|sha256|hash|idemKey|followHash)$|(Hash|Secret|Token|Sealed)$/.test(k), `key ${k}`);
    });

    await check('data export leaks: amounts are written as decimal money, never as satang keys', async () => {
      assert.ok(![...all.matchAll(/"([A-Za-z]+Satang)"/g)].length, 'no *Satang key');
    });
  } finally {
    L.dropLock('data-export.check');
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { dataExportLeakChecks };
