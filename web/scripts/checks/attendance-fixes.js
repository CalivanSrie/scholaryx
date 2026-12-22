'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { attendanceWorld } = require('./attendance');

const HOUR = 3600e3;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function attendanceFixChecks({ check, root }) {
  const R = require('../../server/lib/attendance/rules');
  const w = await attendanceWorld(root);
  const { x, db, ids, user, refused, section, clock } = w;
  try {
    const s1 = await section('AT101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });

    await check('attendance fix: a held student gets 404 on their attendance page and check-in, no notices and no own flag; teacher and office paths stay as they were', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr', minutes: 30 })).session;
      const c = await x.code(teacher, opened.id);
      await db.addAttendanceWarnings([{ sectionId: s1.id, userId: ids.student, level: 'warn', termId: s1.termId, unitId: s1.unitId || null, absences: 3, planned: 15, at: x.nowIso() }]);
      const since = Date.now() - 1000;
      assert.equal((await x.noticesFor(await user('student'), since)).length, 1);
      assert.equal((await x.session(await user('student'))).own, true);
      w.access.useHolds((u) => (u && u.id === ids.student ? Date.now() + HOUR : 0));
      try {
        const held = await user('student');
        await refused(x.me(held, q()), 'not_found', 404);
        await refused(x.checkIn(held, { sessionId: opened.id, token: c.token }, 'dev-h'), 'not_found', 404);
        await refused(x.checkIn(held, { code: c.code }, 'dev-h'), 'not_found', 404);
        assert.deepEqual(await x.noticesFor(held, since), []);
        assert.equal((await x.session(held)).own, false);
        assert.equal((await db.listAttendanceMarks({ sessionId: opened.id, userId: ids.student })).length, 0);
      } finally {
        w.access.useHolds(() => 0);
      }
      assert.equal((await x.checkIn(await user('student'), { sessionId: opened.id, token: c.token }, 'dev-h')).status, 'present');
      assert.equal((await x.me(await user('student'), q())).sections.length, 1);
      await x.close(teacher, opened.id);
    });

    await check('attendance fix: a mark save is refused when the session was closed or cancelled while the save was running, and nothing is written', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr', minutes: 30 })).session;
      const c = await x.code(teacher, opened.id);
      await x.checkIn(await user('student'), { sessionId: opened.id, token: c.token }, 'dev-r1');
      const mark = (await db.listAttendanceMarks({ sessionId: opened.id, userId: ids.student }))[0];
      const roster = x.roster;
      let hit = null;
      x.roster = async (id) => {
        x.roster = roster;
        await hit();
        return roster(id);
      };
      try {
        hit = () => x.close(teacher, opened.id);
        await refused(x.saveMarks(teacher, opened.id, { items: [{ userId: ids.student, status: 'absent', version: mark.version }] }), 'session_changed', 409);
      } finally {
        x.roster = roster;
      }
      assert.equal((await db.listAttendanceMarks({ sessionId: opened.id, userId: ids.student }))[0].status, 'present');
      assert.equal((await db.listAttendanceChanges({ sessionId: opened.id })).length, 0);
      await assert.rejects(db.saveAttendanceMarks(opened.id, { expectedStatus: 'open', items: [{ mark: { userId: ids.student, status: 'absent' }, expectedVersion: mark.version }] }), (err) => err.code === 'SCX_CONFLICT');
      await x.cancel(teacher, opened.id);
      await assert.rejects(db.saveAttendanceMarks(opened.id, { expectedStatus: 'closed', items: [] }), (err) => err.code === 'SCX_CONFLICT');
      assert.equal((await db.listAttendanceMarks({ sessionId: opened.id, userId: ids.student }))[0].status, 'present');
    });

    await check('attendance fix: the QR code answer carries the server time and the QR viewer counts down from it, so a browser clock that runs ahead cannot loop requests, and a closed viewer starts no timer', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr', minutes: 30 })).session;
      const c = await x.code(teacher, opened.id);
      assert.equal(Date.parse(c.now) <= Date.parse(c.expiresAt), true);
      assert.ok(Date.parse(c.expiresAt) - Date.parse(c.now) <= 15000);
      assert.ok(Date.parse(c.expiresAt) - Date.parse(c.now) > 0);
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance-teach.js'), 'utf8');
      const fn = src.slice(src.indexOf('function showQr'));
      assert.ok(fn.includes('Date.parse(c.expiresAt) - Date.parse(c.now)') && !fn.includes('expires = Date.parse(c.expiresAt)'));
      assert.ok(/await api\([^\n]*\/code`\);\r?\n\s*if \(stopped\) return;/.test(fn));
      await x.cancel(teacher, opened.id);
    });

    await check('attendance fix: the office list looks sections up in one call and totals only for the listed students, and the totals and section lookups take id lists', async () => {
      const teacher = await user('teacher');
      const manual = (await x.open(teacher, s1.id, { mode: 'manual' })).session;
      await x.close(teacher, manual.id);
      const all = await db.attendanceTotals({ sectionIds: [s1.id] });
      assert.equal(all.length >= 3, true);
      const some = await db.attendanceTotals({ sectionIds: [s1.id], userIds: [ids.student, ids.student2] });
      assert.deepEqual(some.map((t) => t.userId).sort(), [ids.student, ids.student2].sort());
      assert.deepEqual(await db.attendanceTotals({ sectionIds: [s1.id], userIds: [] }), []);
      assert.deepEqual((await db.listSections({ ids: [s1.id], limit: 5 })).map((s2) => s2.id), [s1.id]);
      assert.deepEqual(await db.listSections({ ids: [], limit: 5 }), []);
      await db.addAttendanceWarnings([{ sectionId: s1.id, userId: ids.student2, level: 'warn', termId: s1.termId, unitId: s1.unitId || null, absences: 3, planned: 15, at: x.nowIso() }]);
      const seen = { sections: 0, lists: 0, userIds: null };
      const { getSection, listSections, attendanceTotals } = db;
      db.getSection = async (...a) => { seen.sections += 1; return getSection.apply(db, a); };
      db.listSections = async (...a) => { if (a[0] && a[0].ids) seen.lists += 1; return listSections.apply(db, a); };
      db.attendanceTotals = async (f2) => { seen.userIds = f2.userIds; return attendanceTotals.call(db, f2); };
      try {
        const out = await x.office(await user('officer'), q({ level: 'warn' }));
        assert.equal(out.items.some((i) => i.userId === ids.student2 && i.courseCode === 'AT101'), true);
        assert.deepEqual([seen.sections, seen.lists], [0, 1]);
        assert.deepEqual(seen.userIds, [...new Set(out.items.map((i) => i.userId))]);
      } finally {
        Object.assign(db, { getSection, listSections, attendanceTotals });
      }
    });

    await check('attendance fix: the teacher students table shows the leave column only while absences is on', async () => {
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance-teach.js'), 'utf8');
      assert.ok(/import \{ featureOn \} from '\.\.\/core\/features\.js';/.test(src));
      assert.ok(src.includes("const showLeave = featureOn('absences');"));
      assert.ok(src.includes("...(showLeave ? [t('attendance.col.leave')] : [])"));
      assert.ok(src.includes('...(showLeave ? [r.leaveDates.length'));
      assert.equal((src.match(/attendance\.col\.leave/g) || []).length, 1);
    });

    await check('attendance fix: every check-in adds to the open session counts, and a check-in that loses the race with the close answers not_open instead of the absent mark the close wrote', async () => {
      const teacher = await user('teacher');
      const opened = (await x.open(teacher, s1.id, { mode: 'qr', minutes: 30, lateAfterMinutes: 1 })).session;
      const c = await x.code(teacher, opened.id);
      await x.checkIn(await user('student'), { sessionId: opened.id, token: c.token }, 'dev-c1');
      assert.deepEqual((await db.getAttendanceSession(opened.id)).counts, { present: 1, late: 0, absent: 0, excused: 0 });
      clock.add(2 * 60000);
      const c2 = await x.code(teacher, opened.id);
      await x.checkIn(await user('student2'), { sessionId: opened.id, token: c2.token }, 'dev-c2');
      assert.deepEqual((await db.getAttendanceSession(opened.id)).counts, { present: 1, late: 1, absent: 0, excused: 0 });
      await x.checkIn(await user('student'), { sessionId: opened.id, token: c2.token }, 'dev-c1');
      assert.deepEqual((await db.getAttendanceSession(opened.id)).counts, { present: 1, late: 1, absent: 0, excused: 0 });
      const view = await x.sectionView(teacher, s1.id, q());
      assert.deepEqual(view.sessions.find((v) => v.id === opened.id).counts, { present: 1, late: 1, absent: 0, excused: 0 });
      const enrolment = x.rights.enrolment;
      let calls = 0;
      x.rights.enrolment = async (...a) => {
        calls += 1;
        if (calls === 2) {
          x.rights.enrolment = enrolment;
          await x.close(teacher, opened.id);
        }
        return enrolment(...a);
      };
      try {
        await refused(x.checkIn(await user('student3'), { sessionId: opened.id, token: c2.token }, 'dev-c3'), 'not_open', 409);
      } finally {
        x.rights.enrolment = enrolment;
      }
      assert.equal((await db.listAttendanceMarks({ sessionId: opened.id, userId: ids.student3 }))[0].status, 'absent');
      const raced = await db.checkIn({ sessionId: opened.id, sectionId: s1.id, userId: ids.student3, status: 'present', at: x.nowIso(), deviceHash: null });
      assert.deepEqual([raced.ok, raced.reason], [false, 'not_open']);
      const done = await db.checkIn({ sessionId: opened.id, sectionId: s1.id, userId: ids.student, status: 'present', at: x.nowIso(), deviceHash: 'x' });
      assert.deepEqual([done.ok, done.reason], [false, 'not_open']);
    });

    await check('attendance fix: only a holder of attendance.manage at the root unit is told they can open the settings tab, and the section link is read when the teach tab opens', async () => {
      const officer = await x.session(await user('officer'));
      assert.deepEqual([officer.office, officer.root], [true, false]);
      const top = await db.createUser({ studentId: 'rootreg1', email: 'rootreg1@example.org', name: 'Root Registrar', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.access.tree().rootId,
        roles: [{ roleId: 'registrar', scopeUnitId: w.access.tree().rootId }] });
      await w.access.reload(db);
      assert.deepEqual(await x.session(await db.findUserById(top.id)), { own: false, teaching: false, office: true, root: true });
      assert.equal((await x.session(await user('admin'))).root, false);
      assert.equal((await x.session(await user('student'))).root, false);
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance.js'), 'utf8');
      assert.ok(src.includes("a.root ? 'settings' : ''") && !src.includes("a.office ? 'settings'"));
      assert.ok(src.includes("teach: (box) => teachView(box, new URLSearchParams(location.search).get('section') || '')"));
      assert.ok(!/const sectionId = new URLSearchParams/.test(src));
    });

    await check('attendance fix: an approved class leave is still found when the section has more than 500 other class leave requests', async () => {
      const today = x.today();
      const old = await db.saveAbsenceRequest({ userId: ids.student3, kind: 'class', termId: s1.termId, from: today, to: today, sectionIds: [s1.id], reasonCode: 'sick', status: 'approved',
        caseIds: [{ sectionId: s1.id, caseId: 'wf_old', status: 'approved' }], createdAt: '2020-01-01T00:00:00.000Z' }, { expectedVersion: 0 });
      for (let i = 0; i < 520; i += 1) {
        await db.saveAbsenceRequest({ userId: ids.student2, kind: 'class', termId: s1.termId, from: today, to: today, sectionIds: [s1.id], reasonCode: 'sick', status: 'withdrawn', caseIds: [] }, { expectedVersion: 0 });
      }
      const found = await x.leaves(await db.getSection(s1.id));
      assert.deepEqual(found.get(ids.student3), [{ from: today, to: today }]);
      assert.equal(found.has(ids.student2), false);
      await db.saveAbsenceRequest({ ...(await db.getAbsenceRequest(old.id)), status: 'withdrawn', caseIds: [] }, { expectedVersion: old.version });
    });

    await check('attendance fix: warnings read their students in one batch and still mail each of them; the teacher section list asks for open sessions once', async () => {
      const teacher = await user('teacher');
      const s2 = await section('AT102', { students: ['student', 'student2', 'student3'], teachers: ['teacher'] });
      await x.setPlan(teacher, s2.id, { plannedSessions: 5 });
      const before = w.mails.length;
      const asked = [];
      const find = db.findUserById;
      db.findUserById = async (id) => { asked.push(id); return find.call(db, id); };
      let opened;
      try {
        opened = (await x.open(teacher, s2.id, { mode: 'manual' })).session;
        await x.close(teacher, opened.id);
      } finally {
        db.findUserById = find;
      }
      assert.deepEqual(asked.filter((id) => [ids.student, ids.student2, ids.student3].includes(id)), []);
      assert.equal(w.mails.length - before, 3);
      assert.equal((await x.noticesFor(await user('student'), Date.now() - 60000)).some((n) => n.kind === 'attendance_warning'), true);
      let lists = 0;
      const list = db.listAttendanceSessions;
      db.listAttendanceSessions = async (f2) => { if (f2 && f2.status === 'open') lists += 1; return list.call(db, f2); };
      try {
        const out = await x.sections(teacher, q());
        assert.equal(out.items.length >= 2, true);
        assert.equal(lists, 1);
        assert.equal(out.items.find((i) => i.sectionId === s2.id).warn, 3);
      } finally {
        db.listAttendanceSessions = list;
      }
    });

    await check('attendance fix: the list of corrections leaves out the rows about the viewer when a manager is enrolled in the section, and its total excludes them too', async () => {
      const teacher = await user('teacher');
      const s3 = await section('AT201', { students: ['student', 'officer'], teachers: ['teacher'] });
      const opened = (await x.open(teacher, s3.id, { mode: 'manual' })).session;
      await x.close(teacher, opened.id);
      const marks = await db.listAttendanceMarks({ sessionId: opened.id });
      const items = marks.map((m) => ({ userId: m.userId, status: 'present', version: m.version, reason: 'Was present, signed late' }));
      assert.equal(items.length, 2);
      await x.saveMarks(teacher, opened.id, { items });
      const seen = await x.changes(await user('officer'), opened.id, q());
      assert.deepEqual(seen.items.map((c) => c.userId), [ids.student]);
      assert.equal(seen.total, 1);
      const full = await x.changes(teacher, opened.id, q());
      assert.equal(full.total, 2);
      assert.equal((await db.listAttendanceChanges({ sessionId: opened.id, excludeUserId: ids.officer })).length, 1);
      assert.equal(await db.countAttendanceChanges({ sessionId: opened.id, excludeUserId: ids.officer }), 1);
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { attendanceFixChecks };
