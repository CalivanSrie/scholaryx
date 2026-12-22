'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const MARK_NOTE = 'PLANTED-NOTE-7Q4Z';
const MARK_TOPIC = 'PLANTED-TOPIC-K2W9';
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const DAY = 864e5;

async function advisorsWorld(root) {
  const { attendanceWorld } = require('./attendance');
  const w = await attendanceWorld(root);
  const { db, access, ids } = w;
  const roles = await db.listRoles();
  const add = async (id, keys) => {
    const r = roles.find((x) => x.id === id);
    await db.updateRole(id, { permissions: [...new Set([...r.permissions, ...keys])] });
  };
  await add('teacher', ['advisors.advise']);
  for (const r of ['registrar', 'department_head', 'dean']) await add(r, ['advisors.manage']);
  const { hashPassword } = require('../../server/lib/password');
  const PASSWORD = 'advisors-root-check-pw';
  ids.rootOffice = (await db.createUser({ studentId: 'adv-root', email: 'adv-root@example.org', name: 'Advising Root', faculty: '', passwordHash: await hashPassword(PASSWORD), role: 'student',
    orgUnitId: w.units.top.id, roles: [{ roleId: 'registrar', scopeUnitId: w.units.top.id }] })).id;
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
  await db.updateUser(ids.student2, { advisorId: ids.teacher, advisorRecords: ids.teacher });
  await db.updateUser(ids.student3, { advisorId: ids.teacher, advisorRecords: '' });
  await db.updateUser(ids.far, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
  let offset = 0;
  const routes = [];
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null };
  const x = require('../../server/lib/advisors').forCtx(ctx);
  x.clock = () => Date.now() + offset;
  require('../../server/api/advisors').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, pattern, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((x2) => x2.method === method && x2.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    const res = { statusCode: 200, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; } };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode, headers };
    } catch (err) {
      return { err, status: err.status, code: err.code, headers };
    }
  };
  return { ...w, x, adv: x, routes, call, advCtx: ctx, PASSWORD, shift: (ms) => { offset += ms; }, resetClock: () => { offset = 0; } };
}

const dayAfter = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

async function advisorsChecks({ check, root }) {
  const w = await advisorsWorld(root);
  const { db, ids, user, refused, call, audits, mails, x } = w;
  const vault = require('../../server/lib/vault');
  const seenText = [];
  try {
    const teacher = await user('teacher');
    const tomorrow = dayAfter(x.today(), 1);

    await check('advisors: only the confirmed link counts — an unconfirmed advisee, another advisor\'s advisee, the admin and a student get nothing', async () => {
      const list = await x.advisees(teacher, q());
      assert.deepEqual(list.items.map((s) => s.userId).sort(), [ids.student, ids.student2].sort());
      assert.equal(list.total, 2);
      await refused(x.advisee(teacher, ids.student3), 'not_found', 404);
      await refused(x.advisee(teacher, ids.far), 'not_found', 404);
      await refused(x.advisee(await user('teacher2'), ids.student), 'not_found', 404);
      await refused(x.advisee(await user('admin'), ids.student), 'not_found', 404);
      await refused(x.advisees(await user('admin'), q()), 'forbidden', 403);
      await refused(x.advisees(await user('student'), q()), 'forbidden', 403);
      const me3 = await x.me(await user('student3'));
      assert.deepEqual([me3.confirmed, me3.open.length, me3.advisor.email], [false, 0, '']);
      assert.equal((await x.session(teacher)).advising, true);
      assert.equal((await x.session(await user('student'))).own, true);
      assert.deepEqual(await x.session(await user('admin')), { own: false, advising: false, times: false, notes: true, office: false, root: false });
      const r = await call('GET', '/api/advisors/advisees', { user: teacher });
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(x.pageOf(q({ limit: 5000 })).limit, 200);
    });

    await check('advisors: a link moved to another advisor ends the first advisor\'s access at once', async () => {
      await db.updateUser(ids.student2, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      await refused(x.advisee(teacher, ids.student2), 'not_found', 404);
      assert.equal((await x.advisee(await user('teacher2'), ids.student2)).student.userId, ids.student2);
      await db.updateUser(ids.student2, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      assert.equal((await x.advisee(teacher, ids.student2)).student.userId, ids.student2);
    });

    let shared;
    let privateNote;
    await check('advisors: notes are sealed at rest, shared ones reach only the student, a later advisor does not see them, and there is no delete', async () => {
      const add = await call('POST', `/api/advisors/advisees/${ids.student}/notes`, { user: teacher, body: { on: x.today(), kind: 'meeting', text: `${MARK_NOTE} private`, shared: false } });
      assert.equal(add.status, 201);
      privateNote = add.out.note;
      shared = (await x.addNote(teacher, ids.student, { on: x.today(), kind: 'followup', text: `${MARK_NOTE} shared`, shared: true })).note;
      seenText.push(privateNote, shared);
      const stored = await db.getAdvisorNote(privateNote.id);
      assert.ok(stored.sealed && !stored.sealed.includes(MARK_NOTE));
      assert.ok(!fs.readFileSync(path.join(w.tmp, 'db.json'), 'utf8').includes(MARK_NOTE), 'note text never in the json file');
      const mine = await x.me(await user('student'));
      assert.deepEqual(mine.notes.map((n) => n.id), [shared.id]);
      assert.equal(mine.notes[0].by.name, teacher.name);
      assert.equal((await x.me(await user('student2'))).notes.length, 0);
      await refused(x.addNote(teacher, ids.student, { on: dayAfter(x.today(), 1), kind: 'note', text: 'x', shared: false }), 'invalid_fields', 400);
      await refused(x.addNote(teacher, ids.student, { on: dayAfter(x.today(), -400), kind: 'note', text: 'x', shared: false }), 'invalid_fields', 400);
      await refused(x.addNote(teacher, ids.student3, { on: x.today(), kind: 'note', text: 'x', shared: false }), 'not_found', 404);
      assert.ok(!w.routes.some((r) => r.method === 'DELETE'));
      await db.updateUser(ids.student, { advisorId: ids.teacher2, advisorRecords: ids.teacher2 });
      assert.equal((await x.notesFor(await user('teacher2'), ids.student, q())).total, 0);
      await refused(x.notesFor(teacher, ids.student, q()), 'not_found', 404);
      await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      assert.equal((await x.notesFor(teacher, ids.student, q())).total, 2);
      assert.ok(audits.some((a) => a.action === 'advisor_note_added' && a.name === `${ids.student} ${privateNote.id}`));
    });

    await check('advisors: notes are edited by the author within noteEditDays only, with the version', async () => {
      const edited = (await x.editNote(teacher, privateNote.id, { version: privateNote.version, text: `${MARK_NOTE} edited` })).note;
      assert.equal(edited.text, `${MARK_NOTE} edited`);
      await refused(x.editNote(teacher, privateNote.id, { version: privateNote.version, text: 'stale' }), 'note_changed', 409);
      await refused(x.editNote(await user('teacher2'), privateNote.id, { version: edited.version, text: 'other' }), 'not_found', 404);
      w.shift(15 * DAY);
      try {
        await refused(x.editNote(teacher, privateNote.id, { version: edited.version, text: 'late' }), 'edit_closed', 409);
      } finally {
        w.resetClock();
      }
      privateNote = edited;
    });

    await check('advisors: without the records key the notes routes are 404 and the notes part is absent', async () => {
      vault.initVault({ secret: (n) => (n === 'SCX_RECORDS_KEY' ? '' : w.settings.secret(n)), setSecret() {} });
      try {
        assert.equal((await call('GET', `/api/advisors/advisees/${ids.student}/notes`, { user: teacher })).status, 404);
        assert.equal((await call('POST', `/api/advisors/advisees/${ids.student}/notes`, { user: teacher, body: { on: x.today(), kind: 'note', text: 'x', shared: false } })).status, 404);
        assert.equal((await call('PUT', `/api/advisors/notes/${privateNote.id}`, { user: teacher, body: { version: privateNote.version, text: 'x' } })).status, 404);
        assert.equal((await x.advisee(teacher, ids.student)).notes, false);
        assert.deepEqual((await x.me(await user('student'))).notes, []);
        assert.equal((await x.session(teacher)).notes, false);
      } finally {
        vault.initVault({ secret: (n) => w.settings.secret(n), setSecret() {} });
      }
      assert.equal((await x.notesFor(teacher, ids.student, q())).total, 2, 'notes kept');
    });

    let slot;
    await check('advisors: two advisees racing for one open time — one wins, the other gets taken; maxBookedPerStudent gives too_many', async () => {
      const made = await x.addTimes(teacher, { items: [{ date: tomorrow, start: '09:00', end: '09:30', mode: 'in_person', place: 'Room 12' }, { date: tomorrow, start: '10:00', end: '10:30', mode: 'online', link: 'https://meet.example.org/a' }] });
      assert.equal(made.created, 2);
      const open = (await x.me(await user('student'))).open;
      assert.equal(open.length, 2);
      const [a, b] = open;
      const race = await Promise.allSettled([x.book(await user('student'), a.id, { topic: MARK_TOPIC }), x.book(await user('student2'), a.id, { topic: MARK_TOPIC })]);
      assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(race.find((r) => r.status === 'rejected').reason.code, 'taken');
      const winner = race[0].status === 'fulfilled' ? 'student' : 'student2';
      const loser = winner === 'student' ? 'student2' : 'student';
      slot = race.find((r) => r.status === 'fulfilled').value.appointment;
      seenText.push(slot);
      assert.equal(slot.topic, MARK_TOPIC);
      assert.ok(!JSON.stringify(await db.getAdvisorAppointment(slot.id)).includes(MARK_TOPIC), 'topic sealed at rest');
      x.saveSettings('advisors', { ...x.config(), maxBookedPerStudent: 1 });
      try {
        await refused(x.book(await user(winner), b.id, {}), 'too_many', 409);
      } finally {
        x.saveSettings('advisors', { ...x.config(), maxBookedPerStudent: 3 });
      }
      await refused(x.book(await user('student3'), b.id, {}), 'not_found', 404);
      await refused(x.book(await user('far'), b.id, {}), 'not_found', 404);
      const other = (await x.book(await user(loser), b.id, {})).appointment;
      const cancelled = (await x.cancelMine(await user(loser), other.id, { version: other.version })).appointment;
      assert.deepEqual([cancelled.status, cancelled.cancelledBy], ['cancelled', 'student']);
      await refused(x.cancelMine(await user(loser), other.id, { version: cancelled.version }), 'appointment_changed', 409);
      await refused(x.markTime(teacher, slot.id, { version: (await db.getAdvisorAppointment(slot.id)).version, status: 'held' }), 'too_early', 409);
      const since = Date.now() - 60e3;
      const notices = await x.noticesFor(teacher, since);
      assert.ok(notices.some((n) => n.kind === 'advisor_appointment_booked'));
      assert.ok(notices.some((n) => n.kind === 'advisor_appointment_cancelled'));
      seenText.push(notices, await x.noticesFor(await user(winner), since));
    });

    await check('advisors: overlapping series sent at once give one overlap; times in the past are refused; series limits hold', async () => {
      const day = dayAfter(x.today(), 3);
      const series = { from: day, to: day, days: [new Date(`${day}T00:00:00Z`).getUTCDay()], start: '13:00', minutes: 30, count: 2, mode: 'in_person', place: 'Room 3' };
      const both = await Promise.allSettled([x.addTimes(teacher, { series }), x.addTimes(teacher, { series: { ...series, start: '13:15' } })]);
      assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(both.find((r) => r.status === 'rejected').reason.code, 'overlap');
      await refused(x.addTimes(teacher, { items: [{ date: dayAfter(x.today(), -1), start: '09:00', end: '10:00', mode: 'in_person' }] }), 'in_past', 409);
      await refused(x.addTimes(teacher, { series: { ...series, to: dayAfter(day, 61) } }), 'invalid_fields', 400);
      await refused(x.addTimes(teacher, { items: [{ date: day, start: '15:00', end: '16:00', mode: 'online', link: 'http://insecure.example.org' }] }), 'invalid_fields', 400);
      await refused(x.addTimes(await user('admin'), { series }), 'forbidden', 403);
      const direct = await x.addTimes(teacher, { items: [{ date: day, start: '16:00', end: '16:30', mode: 'in_person', studentId: ids.student2 }] });
      assert.equal(direct.created, 1);
      await refused(x.addTimes(teacher, { items: [{ date: day, start: '17:00', end: '17:30', mode: 'in_person', studentId: ids.student3 }] }), 'not_found', 404);
      const n = await x.noticesFor(await user('student2'), Date.now() - 60e3);
      assert.ok(n.some((v) => v.kind === 'advisor_appointment_set'));
    });

    await check('advisors: levelsFor reads attendance totals once for many students; the risk job flags absences and stops when attendance or grades are off', async () => {
      const att = require('../../server/lib/attendance').forCtx(w.advCtx);
      att.saveSettings('attendance', { ...att.config(), warnPercent: 5, limitPercent: 50 });
      const s1 = await w.section('AT101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'], schedule: [{ day: 1, start: '09:00', end: '12:00', room: 'A1' }] });
      const sess = (await att.open(teacher, s1.id, { mode: 'manual' })).session;
      await att.close(teacher, sess.id);
      const orig = db.attendanceTotals;
      let calls = 0;
      db.attendanceTotals = async (...a) => { calls += 1; return orig.apply(db, a); };
      let levels;
      try {
        levels = await att.levelsFor({ userIds: [ids.student, ids.student2, ids.student3], termId: '2569-1' });
      } finally {
        db.attendanceTotals = orig;
      }
      assert.equal(calls, 1);
      assert.equal(levels.get(ids.student)[0].level, 'warn');
      const since = Date.now() - 1000;
      const run = await x.riskRun();
      assert.ok(run.checked >= 3);
      const list = await x.advisees(teacher, q({ flagged: 1 }));
      assert.ok(list.items.some((s) => s.userId === ids.student && s.flags.absence === 'warn'));
      const notices = await x.noticesFor(teacher, since);
      const flagged = notices.find((n) => n.kind === 'advisees_flagged');
      assert.ok(flagged && flagged.href === '/advisees?flagged=1');
      seenText.push(notices, list);
      w.off.add('attendance');
      try {
        assert.deepEqual((await x.advisees(teacher, q())).items.find((s) => s.userId === ids.student).flags, {});
        assert.equal((await x.advisee(teacher, ids.student)).attendance, null);
        await x.riskRun();
        assert.ok(!(await x.advisees(teacher, q({ flagged: 1 }))).items.some((s) => s.userId === ids.student), 'the next run clears the absence flag');
        w.off.add('grades');
        assert.equal((await x.office(await user('officer'), q())).counts.flagged, undefined, 'no flag column with grades and attendance off');
        assert.equal((await x.officeAdvisors(await user('officer'), q())).items[0].flagged, undefined);
      } finally {
        w.off.delete('attendance');
        w.off.delete('grades');
      }
      w.off.add('grades');
      try {
        assert.equal((await x.advisee(teacher, ids.student)).results, null);
        assert.equal(x.flagsOf({ lowGpax: true, absence: 'warn' }).lowGpax, undefined);
      } finally {
        w.off.delete('grades');
      }
      await x.riskRun();
    });

    await check('advisors: the risk cursor walks the students in chunks and wraps to the start', async () => {
      const all = (await db.studentsForRisk({ afterId: '', limit: 100 })).map((s) => s.id);
      assert.ok(all.length >= 3);
      w.settings.saveOverrides({ ...w.settings.getOverrides(), advisorsRisk: { cursor: '' } });
      const cursors = [];
      for (let i = 0; i <= all.length; i += 1) cursors.push((await x.riskRun({ size: 1, chunk: 1 })).cursor);
      assert.deepEqual(cursors, [...all, all[0]]);
      const two = await x.riskRun({ size: 2, chunk: 1 });
      assert.deepEqual([two.checked, two.cursor], [2, all[2]]);
      assert.equal(x.riskCursor(), all[2]);
    });

    await check('advisors: the office sees counts and students of its units only, never GPA or note text; the admin and other units get 403/404', async () => {
      const officer = await user('officer');
      const view = await x.office(officer, q());
      const listed = view.items.map((s) => s.userId);
      assert.ok(listed.includes(ids.student) && listed.includes(ids.student3) && !listed.includes(ids.far));
      assert.ok(view.counts.unconfirmed >= 1);
      assert.equal(view.items.find((s) => s.userId === ids.student3).confirmed, false);
      const far = await x.office(await user('officerFar'), q());
      assert.deepEqual(far.items.map((s) => s.userId), [ids.far]);
      await refused(x.office(officer, q({ unitId: w.units.dept2.id })), 'not_found', 404);
      await refused(x.office(await user('admin'), q()), 'forbidden', 403);
      await refused(x.office(teacher, q()), 'forbidden', 403);
      const loads = await x.officeAdvisors(officer, q());
      const mine = loads.items.find((r) => r.advisorId === ids.teacher);
      assert.ok(mine && mine.advisees === 2 && mine.total === undefined);
      const text = JSON.stringify([view, loads]);
      assert.ok(!text.includes(MARK_NOTE) && !/gpax|"gpa"/i.test(text));
    });

    await check('advisors: settings are root-only, need the password, refuse unknown keys and write one audit entry', async () => {
      assert.equal((await call('GET', '/api/advisors/settings', { user: await user('officer') })).status, 403);
      assert.equal((await call('GET', '/api/advisors/settings', { user: await user('admin') })).status, 403);
      const root = await user('rootOffice');
      assert.equal((await call('GET', '/api/advisors/settings', { user: root })).out.settings.lowGpax, 2);
      const unknown = await call('POST', '/api/advisors/settings', { user: root, body: { lowGpax: 2.5, surprise: 1, password: w.PASSWORD } });
      assert.deepEqual([unknown.status, unknown.code], [400, 'invalid_fields']);
      assert.equal((await call('POST', '/api/advisors/settings', { user: root, body: { lowGpax: 4.5, password: w.PASSWORD } })).status, 400);
      const noProof = await call('POST', '/api/advisors/settings', { user: root, body: { lowGpax: 2.5 } });
      assert.ok(noProof.status >= 400 && noProof.status < 500);
      assert.equal(x.config().lowGpax, 2);
      const ok = await call('POST', '/api/advisors/settings', { user: root, body: { lowGpax: 2.5, absenceLevel: 'limit', password: w.PASSWORD } });
      assert.equal(ok.status, 200);
      assert.deepEqual([x.config().lowGpax, x.config().absenceLevel], [2.5, 'limit']);
      assert.ok(audits.some((a) => a.action === 'advisors_settings_changed'));
      x.saveSettings('advisors', { ...x.config(), lowGpax: 2, absenceLevel: 'warn' });
    });

    await check('advisors: held or inactive accounts get 404 on person-level writes; limits answer 429', async () => {
      await db.updateUser(ids.student2, { active: false });
      const open = await x.addTimes(teacher, { items: [{ date: dayAfter(x.today(), 5), start: '08:00', end: '08:30', mode: 'in_person' }] });
      assert.equal(open.created, 1);
      const free = (await x.me(await user('student'))).open.find((a) => a.date === dayAfter(x.today(), 5));
      await refused(x.book(await user('student2'), free.id, {}), 'not_found', 404);
      await refused(x.advisee(teacher, ids.student2), 'not_found', 404);
      await db.updateUser(ids.student2, { active: true });
      await db.updateUser(ids.teacher, { active: false });
      await refused(x.addNote(await user('teacher'), ids.student, { on: x.today(), kind: 'note', text: 'x', shared: false }), 'not_found', 404);
      await db.updateUser(ids.teacher, { active: true });
      const s3 = await user('student3');
      let last;
      for (let i = 0; i < 21; i += 1) last = await call('POST', '/api/advisors/me/appointments/ava_00000000-0000-0000-0000-000000000000/book', { user: s3, body: {} });
      assert.equal(last.status, 429);
    });

    await check('advisors: switched off, every route is 404 before any rights check, notices and the job stop, and the data stays', async () => {
      w.off.add('advisors');
      try {
        for (const r of w.routes) {
          const url = r.pattern.replace(/:(\w+)/g, 'x');
          const out = await call(r.method, url, { user: await user('admin'), body: {} });
          assert.deepEqual([out.status, out.code], [404, 'not_found'], `${r.method} ${r.pattern}`);
        }
        assert.deepEqual(await x.noticesFor(teacher, 0), []);
        assert.deepEqual(await x.riskRun(), { skipped: 'off' });
      } finally {
        w.off.delete('advisors');
      }
      assert.equal((await x.notesFor(teacher, ids.student, q())).total, 2);
      assert.equal((await db.getAdvisorAppointment(slot.id)).id, slot.id);
    });

    await check('advisors: notes, topics and figures never reach notices, mails, audit entries or logs', async () => {
      const text = JSON.stringify([audits, mails, await x.noticesFor(teacher, 0), await x.noticesFor(await user('student'), 0)]);
      assert.ok(!text.includes(MARK_NOTE) && !text.includes(MARK_TOPIC));
      assert.ok(!/gpax|percent|absences/i.test(JSON.stringify(await x.noticesFor(teacher, 0))));
      assert.ok(seenText.length > 0);
    });

    await check('advisors: page scripts never put user text through innerHTML; both languages carry every advisors key; the settings form sends the password', async () => {
      for (const f of ['advisor.js', 'advisees.js', 'advisees-student.js', 'advisees-office.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
        assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src), f);
        assert.ok(!/\/\/|\/\*/.test(src.replace(/https?:\/\/|'\/\/'/g, '')), `${f} has no comments`);
      }
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const ek = Object.keys(en).filter((k) => k.startsWith('advisors.'));
      assert.ok(ek.length > 100);
      assert.deepEqual(ek.slice().sort(), Object.keys(th).filter((k) => k.startsWith('advisors.')).sort());
      for (const a of ['advisors_settings_changed', 'advisor_note_added', 'advisor_note_changed']) assert.ok(en[`admin.audit.${a}`] && th[`admin.audit.${a}`], a);
      assert.ok(en['gradepage.view.advising'] && th['gradepage.view.advising']);
      const office = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'advisees-office.js'), 'utf8');
      assert.ok(office.includes('withProof') && office.includes("api('/advisors/settings', { method: 'POST'"));
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { advisorsChecks, advisorsWorld };
