'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const dayAfter = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

async function advisorsFixChecks({ check, root }) {
  const { advisorsWorld } = require('./advisors');
  const w = await advisorsWorld(root);
  const { db, ids, user, refused, x } = w;
  try {
    const teacher = await user('teacher');
    const tomorrow = dayAfter(x.today(), 1);

    await check('advisors fix: a student cannot cancel a booking once the advisor link has ended; the page gets cancellable only while it may', async () => {
      await x.addTimes(teacher, { items: [{ date: tomorrow, start: '08:00', end: '08:30', mode: 'in_person', place: 'Room 1' }] });
      const free = (await x.me(await user('student'))).open.find((a) => a.date === tomorrow && a.start === '08:00');
      const booked = (await x.book(await user('student'), free.id, {})).appointment;
      assert.equal((await x.me(await user('student'))).appointments.find((a) => a.id === booked.id).cancellable, true);
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      try {
        assert.equal((await x.me(await user('student'))).appointments.find((a) => a.id === booked.id).cancellable, false);
        await refused(x.cancelMine(await user('student'), booked.id, { version: booked.version }), 'forbidden', 403);
        await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: '' });
        await refused(x.cancelMine(await user('student'), booked.id, { version: booked.version }), 'forbidden', 403);
        assert.equal((await db.getAdvisorAppointment(booked.id)).status, 'booked');
      } finally {
        await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      }
      const done = (await x.cancelMine(await user('student'), booked.id, { version: booked.version })).appointment;
      assert.deepEqual([done.status, done.cancelledBy], ['cancelled', 'student']);
      const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'advisor.js'), 'utf8');
      assert.ok(src.includes('a.cancellable'), 'the page shows Cancel only when the server says so');
    });

    await check('advisors fix: stored flags count only while their feature, threshold and level are live', async () => {
      await db.saveAdvisorFlags([{ userId: ids.student, advisorId: ids.teacher, termId: '2569-1', lowGpax: true, absence: null }, { userId: ids.student2, advisorId: ids.teacher, termId: '2569-1', lowGpax: false, absence: 'warn' }]);
      const officer = await user('officer');
      const flaggedIds = async () => (await x.advisees(teacher, q({ flagged: 1 }))).items.map((s) => s.userId).sort();
      assert.deepEqual(await flaggedIds(), [ids.student, ids.student2].sort());
      w.off.add('grades');
      try {
        assert.deepEqual(await flaggedIds(), [ids.student2]);
        assert.equal((await x.advisees(teacher, q({ flagged: 1 }))).total, 1);
        assert.deepEqual((await x.office(officer, q({ flagged: 1 }))).items.map((s) => s.userId), [ids.student2]);
        assert.equal((await x.office(officer, q())).counts.flagged, 1);
        assert.equal((await x.officeAdvisors(officer, q())).items.find((r) => r.advisorId === ids.teacher).flagged, 1);
      } finally {
        w.off.delete('grades');
      }
      x.saveSettings('advisors', { ...x.config(), absenceLevel: 'limit' });
      try {
        assert.deepEqual(await flaggedIds(), [ids.student]);
        assert.deepEqual((await x.advisees(teacher, q())).items.find((s) => s.userId === ids.student2).flags, {});
        assert.equal(x.flagShown({ lowGpax: false, absence: 'warn' }), false);
        assert.equal((await x.office(officer, q())).counts.flagged, 1);
      } finally {
        x.saveSettings('advisors', { ...x.config(), absenceLevel: 'warn' });
      }
      x.saveSettings('advisors', { ...x.config(), lowGpax: 0, absenceLevel: 'off' });
      try {
        assert.deepEqual(await flaggedIds(), []);
        assert.equal((await x.office(officer, q())).counts.flagged, undefined);
        assert.equal((await x.officeAdvisors(officer, q())).items.find((r) => r.advisorId === ids.teacher).flagged, undefined);
      } finally {
        x.saveSettings('advisors', { ...x.config(), lowGpax: 2, absenceLevel: 'warn' });
      }
      await db.saveAdvisorFlags([{ userId: ids.student, advisorId: ids.teacher, lowGpax: false, absence: null }, { userId: ids.student2, advisorId: ids.teacher, lowGpax: false, absence: null }]);
    });

    await check('advisors fix: advisor loads count meetings and the last note only for students inside the office\'s units', async () => {
      await db.updateUser(ids.far, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      try {
        const past = new Date(Date.now() - 2 * DAY);
        const date = past.toISOString().slice(0, 10);
        await db.addAdvisorAppointments(ids.teacher, [{ date, start: '01:00', end: '01:30', startsAt: past.toISOString(), endsAt: new Date(past.getTime() + 30 * 60e3).toISOString(), mode: 'in_person', status: 'held', studentId: ids.far }]);
        await db.saveAdvisorNote({ studentId: ids.far, advisorId: ids.teacher, on: date, kind: 'meeting', sealed: x.sealNote('far away'), shared: false });
        const local = (await x.officeAdvisors(await user('officer'), q())).items.find((r) => r.advisorId === ids.teacher);
        assert.deepEqual([local.meetings, local.lastNoteOn], [0, null]);
        const all = (await x.officeAdvisors(await user('rootOffice'), q())).items.find((r) => r.advisorId === ids.teacher);
        assert.deepEqual([all.meetings, all.lastNoteOn], [1, date]);
      } finally {
        await db.updateUser(ids.far, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      }
    });

    await check('advisors fix: attendance levels leave out a withdrawn or dropped course', async () => {
      const att = require('../../server/lib/attendance').forCtx(w.advCtx);
      att.saveSettings('attendance', { ...att.config(), warnPercent: 5, limitPercent: 50 });
      const s1 = await w.section('AT102', { students: ['student', 'student2'], teachers: ['teacher'], schedule: [{ day: 2, start: '09:00', end: '12:00', room: 'A2' }] });
      const sess = (await att.open(teacher, s1.id, { mode: 'manual' })).session;
      await att.close(teacher, sess.id);
      const codes = async (key) => ((await att.levelsFor({ userIds: [ids[key]], termId: '2569-1' })).get(ids[key]) || []).map((l) => l.courseCode);
      assert.ok((await codes('student')).includes('AT102'));
      await db.setEnrollment({ sectionId: s1.id, userId: ids.student, status: 'withdrawn', source: 'staff', by: 'check' });
      assert.ok(!(await codes('student')).includes('AT102'), 'withdrawn');
      await db.removeEnrollment(s1.id, ids.student2);
      assert.ok(!(await codes('student2')).includes('AT102'), 'dropped');
      await db.setEnrollment({ sectionId: s1.id, userId: ids.student, status: 'audit', source: 'staff', by: 'check' });
      assert.ok((await codes('student')).includes('AT102'), 'audit still counts');
    });

    await check('advisors fix: the office filter "with a confirmed advisor" leaves out unconfirmed links and matches the count', async () => {
      const view = await x.office(await user('officer'), q({ advisor: 'any' }));
      const listed = view.items.map((s) => s.userId);
      assert.ok(!listed.includes(ids.student3));
      assert.ok(view.items.every((s) => s.confirmed));
      assert.equal(view.total, view.counts.withAdvisor);
    });

    await check('advisors fix: an account in a unit with no roles is not a student for the advisors lists', async () => {
      const roleless = await db.createUser({ studentId: 'adv-noroles', email: 'adv-noroles@example.org', name: 'Roleless Person', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [] });
      await db.updateUser(roleless.id, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      await w.access.reload(db);
      assert.equal(w.access.is.student(await db.findUserById(roleless.id)), false);
      assert.ok(!(await x.advisees(teacher, q())).items.some((s) => s.userId === roleless.id));
      assert.ok(!(await x.office(await user('officer'), q())).items.some((s) => s.userId === roleless.id));
      assert.ok(!(await db.studentsForRisk({ afterId: '', limit: 2000 })).some((s) => s.id === roleless.id));
      const legacy = await db.createUser({ studentId: 'adv-legacy', email: 'adv-legacy@example.org', name: 'Legacy Student', faculty: '', passwordHash: 'x', role: 'student' });
      await db.updateUser(legacy.id, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      assert.ok((await db.studentsForRisk({ afterId: '', limit: 2000 })).some((s) => s.id === legacy.id), 'a legacy student without a unit still counts');
      await db.updateUser(legacy.id, { advisorId: null, advisorRecords: null });
      await db.updateUser(roleless.id, { advisorId: null, advisorRecords: null });
    });

    await check('advisors fix: an advisor whose advisees moved on still reaches the own appointments tab while times remain', async () => {
      const t2 = await user('teacher2');
      const day = dayAfter(x.today(), 2);
      await x.addTimes(t2, { items: [{ date: day, start: '10:00', end: '10:30', mode: 'in_person', studentId: ids.far }] });
      await db.updateUser(ids.far, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      try {
        const s = await x.session(await user('teacher2'));
        assert.deepEqual([s.advising, s.times], [false, true]);
        const list = await x.advisorAppointments(await user('teacher2'), q());
        const mine = list.items.find((a) => a.date === day);
        assert.equal((await x.cancelTime(await user('teacher2'), mine.id, { version: mine.version })).appointment.status, 'cancelled');
        assert.equal((await x.session(await user('admin'))).times, false);
      } finally {
        await db.updateUser(ids.far, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      }
      const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'advisees.js'), 'utf8');
      assert.ok(page.includes('session.times'));
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.ok(/id: 'advisees'[^\n]*advisors\.times/.test(menus));
    });

    await check('advisors fix: a note dated near the 365-day bound stays editable within noteEditDays when its date is unchanged', async () => {
      const old = (await x.addNote(teacher, ids.student, { on: dayAfter(x.today(), -360), kind: 'note', text: 'old one', shared: false })).note;
      w.shift(6 * DAY);
      try {
        const edited = (await x.editNote(teacher, old.id, { version: old.version, text: 'old one, edited' })).note;
        assert.equal(edited.text, 'old one, edited');
        await refused(x.editNote(teacher, old.id, { version: edited.version, on: dayAfter(x.today(), -370) }), 'invalid_fields', 400);
      } finally {
        w.resetClock();
      }
    });
  } finally {
    w.cleanup();
  }
}

async function openAdapters(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-advfix-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), done: async () => fs.rmSync(tmp, { recursive: true, force: true }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    list.push({ name: 'postgres', db: await createDb(config, { root }), config, done: null });
  }
  return list;
}

async function advisorsFixAdapterChecks({ check, root }) {
  const P = require('../../server/lib/permissions');
  const { newUnitId } = require('../../server/lib/org');
  for (const a of await openAdapters(root)) {
    const { db } = a;
    const tag = `af${crypto.randomBytes(4).toString('hex')}`;
    const made = { users: [], units: [], term: `${tag}-1`, course: `${tag.toUpperCase()}1` };
    try {
      await check(`advisors fix adapters (${a.name}): live flags, confirmed filter, roleless accounts, scoped loads and enrolled-only attendance totals`, async () => {
        if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
        let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
        if (!top) {
          top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: `${tag}-uni`, name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
          made.units.push(top.id);
        }
        const unit = async (code) => {
          const u = await db.createOrgUnit({ id: newUnitId(), kind: 'department', parentId: top.id, code: `${tag}-${code}`, name: { en: code, th: code }, subtype: '', siteCode: '', active: true, sort: 9 });
          made.units.push(u.id);
          return u.id;
        };
        const d1 = await unit('d1');
        const d2 = await unit('d2');
        const person = async (key, opts) => {
          const u = await db.createUser({ studentId: `${tag}${key}`, email: `${tag}${key}@example.org`, name: `${tag} ${key}`, faculty: '', passwordHash: 'x', role: 'student', ...opts });
          made.users.push(u.id);
          return u.id;
        };
        const st = (home) => ({ orgUnitId: home, roles: [{ roleId: 'student', scopeUnitId: home }] });
        const T = await person('t', { role: 'teacher', orgUnitId: d1, roles: [{ roleId: 'teacher', scopeUnitId: d1 }] });
        const s1 = await person('s1', st(d1));
        const s2 = await person('s2', st(d1));
        const s3 = await person('s3', st(d1));
        const far = await person('s4', st(d2));
        const roleless = await person('s5', { orgUnitId: d1, roles: [] });
        for (const id of [s1, s2, far, roleless]) await db.updateUser(id, { advisorId: T, advisorRecords: T });
        await db.updateUser(s3, { advisorId: T, advisorRecords: null });
        await db.saveAdvisorFlags([{ userId: s1, advisorId: T, lowGpax: true, absence: null }, { userId: s2, advisorId: T, lowGpax: false, absence: 'warn' }]);
        const live = (lowGpax, absenceLevel) => ({ lowGpax, absenceLevel });
        const ids = (list) => list.map((s) => s.id).sort();

        assert.deepEqual(ids(await db.listAdvisees({ advisorId: T, limit: 50 })), [s1, s2, far].sort());
        assert.deepEqual(ids(await db.listAdvisees({ advisorId: T, flagged: true, live: live(true, 'warn'), limit: 50 })), [s1, s2].sort());
        assert.deepEqual(ids(await db.listAdvisees({ advisorId: T, flagged: true, live: live(false, 'warn'), limit: 50 })), [s2]);
        assert.deepEqual(ids(await db.listAdvisees({ advisorId: T, flagged: true, live: live(true, 'limit'), limit: 50 })), [s1]);
        assert.equal(await db.countAdvisees({ advisorId: T, flagged: true, live: live(false, 'off') }), 0);
        assert.deepEqual(ids(await db.listAdvisingStudents({ unitIds: [d1], flagged: true, live: live(false, 'warn'), limit: 50 })), [s2]);
        assert.equal(await db.countAdvisingStudents({ unitIds: [d1], flagged: true, live: live(true, 'off') }), 1);
        assert.deepEqual(await db.advisingCounts({ unitIds: [d1], live: live(false, 'warn') }), { students: 3, withAdvisor: 2, unconfirmed: 1, flagged: 1 });
        assert.deepEqual(ids(await db.listAdvisingStudents({ unitIds: [d1], advisor: 'any', limit: 50 })), [s1, s2].sort());
        assert.equal(await db.countAdvisingStudents({ unitIds: [d1], advisor: 'any' }), 2);
        assert.ok(!(await db.studentsForRisk({ afterId: '', limit: 2000 })).some((s) => s.id === roleless));

        const past = new Date(Date.now() - 2 * DAY);
        const date = past.toISOString().slice(0, 10);
        const slot = (h, studentId) => ({ date, start: `0${h}:00`, end: `0${h}:30`, startsAt: new Date(past.getTime() + h * 3600e3).toISOString(), endsAt: new Date(past.getTime() + h * 3600e3 + 1800e3).toISOString(), mode: 'in_person', status: 'held', studentId });
        await db.addAdvisorAppointments(T, [slot(1, s1), slot(2, far), slot(3, far)]);
        await db.saveAdvisorNote({ studentId: s1, advisorId: T, on: dayAfter(date, -5), kind: 'note', sealed: 'x', shared: false });
        await db.saveAdvisorNote({ studentId: far, advisorId: T, on: date, kind: 'note', sealed: 'x', shared: false });
        const since = new Date(Date.now() - 90 * DAY).toISOString();
        const [inD1] = await db.advisorLoads({ unitIds: [d1], since, live: live(false, 'warn'), limit: 10 });
        assert.deepEqual([inD1.advisorId, inD1.advisees, inD1.flagged, inD1.meetings, inD1.lastNoteOn], [T, 2, 1, 1, dayAfter(date, -5)]);
        const [inD2] = await db.advisorLoads({ unitIds: [d2], since, live: live(true, 'warn'), limit: 10 });
        assert.deepEqual([inD2.advisees, inD2.flagged, inD2.meetings, inD2.lastNoteOn], [1, 0, 2, date]);
        const both = (await db.advisorLoads({ unitIds: [d1, d2], since, live: live(true, 'warn'), limit: 10 }))[0];
        assert.deepEqual([both.advisees, both.flagged, both.meetings, both.lastNoteOn], [3, 2, 3, date]);

        const today = new Date().toISOString().slice(0, 10);
        await db.saveTerm({ id: made.term, year: 2999, code: '1', name: { en: tag, th: tag }, kind: 'regular', startsOn: dayAfter(today, -30), endsOn: dayAfter(today, 60), status: 'teaching' });
        await db.saveCourse({ code: made.course, name: { en: tag, th: tag }, credits: 3, creditPattern: '3(3-0-6)', unitId: d1, prerequisites: [], description: {}, active: true });
        const sectionId = `${made.term}|${made.course}|01`;
        await db.saveSection({ id: sectionId, termId: made.term, courseCode: made.course, section: '01', teacherIds: [T], seats: 40, schedule: [], unitId: d1 });
        await db.setEnrollment({ sectionId, userId: s1, status: 'enrolled', source: 'staff', by: 'check' });
        await db.setEnrollment({ sectionId, userId: s2, status: 'withdrawn', source: 'staff', by: 'check' });
        await db.setEnrollment({ sectionId, userId: s3, status: 'audit', source: 'staff', by: 'check' });
        const now = new Date().toISOString();
        const sess = await db.saveAttendanceSession({ sectionId, termId: made.term, unitId: d1, date: today, mode: 'manual', startsAt: now, lateAfter: now, endsAt: now, status: 'open', secret: 'x', openedBy: T, counts: {} }, { expectedVersion: 0 });
        await db.closeAttendanceSession({ sessionId: sess.id, expectedVersion: sess.version, missing: [s1, s2, s3, far].map((userId) => ({ userId, status: 'absent' })), by: T });
        const users = [s1, s2, s3, far];
        assert.deepEqual((await db.attendanceTotals({ userIds: users, termId: made.term })).map((t) => t.userId).sort(), users.slice().sort());
        assert.deepEqual((await db.attendanceTotals({ userIds: users, termId: made.term, enrolledOnly: true })).map((t) => t.userId).sort(), [s1, s3].sort());
      });
    } finally {
      if (a.name === 'postgres') {
        const pg = require('pg');
        const opts = a.config.postgres || {};
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        try {
          await client.query('DELETE FROM scx_attendance_marks WHERE section_id LIKE $1', [`${made.term}|%`]).catch(() => {});
          await client.query('DELETE FROM scx_attendance_sessions WHERE term_id = $1', [made.term]).catch(() => {});
          await client.query('DELETE FROM scx_enrollments WHERE term_id = $1', [made.term]).catch(() => {});
          await client.query('DELETE FROM scx_sections WHERE term_id = $1', [made.term]).catch(() => {});
          await client.query('DELETE FROM scx_courses WHERE code = $1', [made.course]).catch(() => {});
          await client.query('DELETE FROM scx_terms WHERE id = $1', [made.term]).catch(() => {});
          await client.query('DELETE FROM scx_advisor_appointments WHERE advisor_id = ANY($1)', [made.users]).catch(() => {});
          await client.query('DELETE FROM scx_advisor_notes WHERE advisor_id = ANY($1)', [made.users]).catch(() => {});
          await client.query('DELETE FROM scx_advisor_flags WHERE user_id = ANY($1)', [made.users]).catch(() => {});
          await client.query('DELETE FROM scx_users WHERE id = ANY($1)', [made.users]).catch(() => {});
          for (const id of made.units.reverse()) await client.query('DELETE FROM scx_org_units WHERE id = $1', [id]).catch(() => {});
        } finally {
          await client.end();
          if (typeof db.close === 'function') await db.close();
        }
      } else if (a.done) {
        await a.done();
      }
    }
  }
}

module.exports = { advisorsFixChecks, advisorsFixAdapterChecks };
