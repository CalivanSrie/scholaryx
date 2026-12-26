'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

async function attendanceWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access } = w;
  const roles = await db.listRoles();
  const add = async (id, keys) => {
    const r = roles.find((x) => x.id === id);
    await db.updateRole(id, { permissions: [...new Set([...r.permissions, ...keys])] });
  };
  await add('teacher', ['attendance.take']);
  await add('registrar', ['attendance.manage']);
  await access.reload(db);
  for (const code of ['AT101', 'AT102', 'AT201']) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
  }
  let offset = 0;
  const fakeClock = () => Date.now() + offset;
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null, secureCookies: () => false };
  const made = require('../../server/lib/attendance').forCtx(ctx);
  made.clock = fakeClock;
  require('../../server/api/attendance').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, cookie = '', query = {} } = {}) => {
    const r = routes.find((x2) => x2.method === method && x2.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const headers = {};
    const res = { statusCode: 200, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; } };
    const req = { headers: { cookie } };
    try {
      const out = await r.handler({ req, res, user, body, params, query: { get: (k) => (query[k] === undefined ? null : String(query[k])) } });
      return { out, status: res.statusCode, headers };
    } catch (err) {
      return { err, status: err.status, headers };
    }
  };
  return { ...w, x: made, svc: made, clock, call, routeCtx: ctx };
}

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });

async function attendanceChecks({ check, root }) {
  const R = require('../../server/lib/attendance/rules');
  const w = await attendanceWorld(root);
  const { x, db, ids, user, refused, section, audits, mails, clock } = w;
  const SECRET_SEEN = [];
  const keep = (v) => {
    SECRET_SEEN.push(JSON.stringify(v));
    return v;
  };
  const REASON = 'Phone battery died during class';
  try {
    const s1 = await section('AT101', { students: ['student', 'student2', 'student3'], teachers: ['teacher'], schedule: [{ day: 1, start: '09:00', end: '12:00', room: 'A1' }] });
    const s2 = await section('AT102', { students: ['student'], teachers: ['teacher2'] });

    await check('attendance: absence share counts absent plus lates per absence, never excused; levels warn at warnPercent and limit above limitPercent', async () => {
      const cfg = { warnPercent: 15, limitPercent: 20, latesPerAbsence: 3 };
      assert.deepEqual(R.share({ present: 10, late: 4, absent: 2, excused: 5 }, 15, cfg), { present: 10, late: 4, absent: 2, excused: 5, absences: 3, percent: 20, level: 'warn' });
      assert.equal(R.share({ absent: 3, late: 2 }, 14, cfg).percent, 21.4);
      assert.equal(R.share({ absent: 3, late: 2 }, 14, cfg).level, 'limit');
      assert.equal(R.share({ absent: 1, late: 9 }, 15, { ...cfg, latesPerAbsence: 0 }).absences, 1);
      assert.equal(R.share({ excused: 10 }, 15, cfg).level, 'ok');
      assert.equal(R.plannedOf(null, { schedule: [{}, {}] }, { weeksPerTerm: 15 }), 30);
      assert.equal(R.plannedOf(null, { schedule: [] }, { weeksPerTerm: 15 }), 15);
    });

    await check('attendance: teachers of the section only — another teacher, the admin, a teacher removed from teacherIds or without the right get 404; a student gets 404', async () => {
      await refused(x.open(await user('teacher2'), s1.id, { mode: 'qr' }), 'not_found', 404);
      await refused(x.open(await user('admin'), s1.id, { mode: 'qr' }), 'not_found', 404);
      await refused(x.open(await user('student'), s1.id, { mode: 'qr' }), 'not_found', 404);
      await refused(x.sectionView(await user('admin'), s1.id, q()), 'not_found', 404);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher2] });
      await refused(x.open(await user('teacher'), s1.id, { mode: 'qr' }), 'not_found', 404);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher] });
      const role = (await db.listRoles()).find((r) => r.id === 'teacher');
      await db.updateRole('teacher', { permissions: role.permissions.filter((p) => p !== 'attendance.take') });
      await w.access.reload(db);
      await refused(x.open(await user('teacher'), s1.id, { mode: 'qr' }), 'not_found', 404);
      await db.updateRole('teacher', { permissions: [...role.permissions] });
      await w.access.reload(db);
      const officer = await user('officer');
      const view = await x.sectionView(officer, s1.id, q());
      assert.equal(view.readOnly, true);
      await refused(x.open(officer, s1.id, { mode: 'qr' }), 'not_found', 404);
      await refused(x.sectionView(await user('officerFar'), s1.id, q()), 'not_found', 404);
      await refused(x.office(await user('teacher'), q()), 'forbidden', 403);
      await refused(x.office(await user('admin'), q()), 'forbidden', 403);
    });

    await check('attendance: one open session per section even when two opens race; a QR session is today only, a manual one within correctionDays and never in the future', async () => {
      const teacher = await user('teacher');
      const both = await Promise.allSettled([x.open(teacher, s1.id, { mode: 'qr' }), x.open(teacher, s1.id, { mode: 'qr' })]);
      assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(both.find((r) => r.status === 'rejected').reason.code, 'session_open');
      const open = both.find((r) => r.status === 'fulfilled').value.session;
      assert.equal(open.secret, undefined);
      await x.cancel(teacher, open.id);
      const today = x.today();
      const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
      await refused(x.open(teacher, s1.id, { mode: 'qr', date: day(-1) }), 'date_not_allowed', 409);
      await refused(x.open(teacher, s1.id, { mode: 'manual', date: day(1) }), 'date_not_allowed', 409);
      await refused(x.open(teacher, s1.id, { mode: 'manual', date: day(-15) }), 'date_not_allowed', 409);
      await refused(x.open(teacher, s1.id, { mode: 'qr', minutes: 500 }), 'invalid_fields', 400);
      const manual = (await x.open(teacher, s1.id, { mode: 'manual', date: day(-3) })).session;
      await refused(x.code(teacher, manual.id), 'not_open', 409);
      await x.cancel(teacher, manual.id);
    });

    await check('attendance: close marks students without a mark absent; an approved class leave covering the date makes it excused only while absences is on', async () => {
      const teacher = await user('teacher');
      const today = x.today();
      const leave = await db.saveAbsenceRequest({ userId: ids.student3, kind: 'class', termId: '2569-1', from: today, to: today, sectionIds: [s1.id], reasonCode: 'sick', status: 'approved',
        caseIds: [{ sectionId: s1.id, caseId: 'wf_x', status: 'approved' }] }, { expectedVersion: 0 });
      const a = keep((await x.open(teacher, s1.id, { mode: 'manual' })).session);
      const closed = keep(await x.close(teacher, a.id)).session;
      assert.deepEqual(closed.counts, { present: 0, late: 0, absent: 2, excused: 1 });
      const m3 = (await db.listAttendanceMarks({ sessionId: a.id, userId: ids.student3 }))[0];
      assert.deepEqual([m3.status, m3.source], ['excused', 'leave']);
      w.off.add('absences');
      const b = (await x.open(teacher, s1.id, { mode: 'manual' })).session;
      await x.close(teacher, b.id);
      w.off.delete('absences');
      assert.equal((await db.listAttendanceMarks({ sessionId: b.id, userId: ids.student3 }))[0].status, 'absent');
      await refused(x.close(teacher, b.id), 'session_closed', 409);
      await x.cancel(teacher, b.id);
      await db.saveAbsenceRequest({ ...(await db.getAbsenceRequest(leave.id)), status: 'withdrawn', caseIds: [] }, { expectedVersion: leave.version });
    });

    await check('attendance: corrections after close need a reason, write one change row per changed mark, show "changed" to the student without the reason, and are refused after correctionDays or once the grade sheet leaves open', async () => {
      const teacher = await user('teacher');
      const s = (await x.open(teacher, s1.id, { mode: 'manual' })).session;
      const live = await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student, status: 'present', version: 0 }, { userId: ids.far, status: 'present', version: 0 }] });
      assert.deepEqual(live.results.map((r) => r.ok), [true, false]);
      assert.equal(live.results[1].error, 'not_enrolled');
      await x.close(teacher, s.id);
      assert.equal(await db.countAttendanceChanges({ sessionId: s.id }), 0, 'no change rows while open');
      const view = keep(await x.sessionView(teacher, s.id, q()));
      const st = view.marks.find((m) => m.userId === ids.student2);
      await refused(x.saveMarks(teacher, s.id, { items: [{ userId: ids.student2, status: 'present', version: st.version }] }), 'reason_required', 400);
      const out = await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student2, status: 'present', version: st.version, reason: REASON }] });
      assert.equal(out.results[0].ok, true);
      const stale = await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student2, status: 'late', version: st.version, reason: REASON }] });
      assert.equal(stale.results[0].error, 'mark_changed');
      const changes = keep(await x.changes(teacher, s.id, q()));
      assert.equal(changes.total, 1);
      assert.deepEqual([changes.items[0].from, changes.items[0].to, changes.items[0].reason], ['absent', 'present', REASON]);
      const me = keep(await x.me(await user('student2'), q()));
      const row = me.sections.find((r) => r.sectionId === s1.id).marks.find((m) => m.changed);
      assert.ok(row && /^\d{4}-\d{2}-\d{2}$/.test(row.changed));
      assert.ok(!JSON.stringify(me).includes(REASON) && !JSON.stringify(me).includes('Exam Teacher'));
      assert.ok(audits.some((a) => a.action === 'attendance_marks_corrected' && a.name === `${s1.id} 1`));
      assert.ok(audits.every((a) => !String(a.name).includes(REASON)));
      await db.saveGradeSheet({ sectionId: s1.id, termId: '2569-1', courseCode: 'AT101', section: '01', unitId: s1.unitId, components: [], showScores: false, status: 'submitted', version: 0, round: 1, digest: '', scale: null, caseId: 'wf_y', returned: null, signatures: [], editors: [], deciders: {} }, { expectedVersion: 0 });
      const cur = (await x.sessionView(teacher, s.id, q())).marks.find((m) => m.userId === ids.student3);
      await refused(x.saveMarks(teacher, s.id, { items: [{ userId: ids.student3, status: 'present', version: cur.version, reason: REASON }] }), 'correction_closed', 409);
      w.off.add('grades');
      const ok = await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student3, status: 'late', version: cur.version, reason: REASON }] });
      assert.equal(ok.results[0].ok, true, 'grades off: no sheet decides');
      w.off.delete('grades');
      const sheet = await db.getGradeSheet(s1.id);
      await db.saveGradeSheet({ ...sheet, status: 'open', caseId: null }, { expectedVersion: sheet.version });
      clock.add(15 * 864e5);
      const now = (await x.sessionView(teacher, s.id, q())).marks.find((m) => m.userId === ids.student3);
      await refused(x.saveMarks(teacher, s.id, { items: [{ userId: ids.student3, status: 'present', version: now.version, reason: REASON }] }), 'correction_closed', 409);
      clock.reset();
    });

    await check('attendance: warn and limit rows are written once with one mail each, a later correction does not send again; notices name the course only; the office list shows current levels in scope', async () => {
      const teacher = await user('teacher');
      await x.setPlan(teacher, s1.id, { plannedSessions: 4 });
      const before = mails.length;
      const s = (await x.open(teacher, s1.id, { mode: 'manual' })).session;
      await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student, status: 'present', version: 0 }] });
      await x.close(teacher, s.id);
      const rows = await db.listAttendanceWarnings({ sectionId: s1.id, userId: ids.student3 });
      assert.deepEqual(rows.map((r) => r.level).sort(), ['limit', 'warn']);
      const toS3 = mails.slice(before).filter((m) => m.to === ids.student3);
      assert.equal(toS3.length, 1, 'one mail for the new rows');
      assert.ok(toS3[0].text.includes('AT101') && !toS3[0].text.includes(REASON) && !toS3[0].text.includes('sick'));
      const count = mails.length;
      const v = (await x.sessionView(teacher, s.id, q())).marks.find((m) => m.userId === ids.student3);
      await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student3, status: 'present', version: v.version, reason: REASON }] });
      const v2 = (await x.sessionView(teacher, s.id, q())).marks.find((m) => m.userId === ids.student3);
      await x.saveMarks(teacher, s.id, { items: [{ userId: ids.student3, status: 'absent', version: v2.version, reason: REASON }] });
      assert.equal(mails.length, count, 'no second mail');
      assert.equal(await db.countAttendanceWarnings({ sectionId: s1.id, userId: ids.student3 }), 2);
      const since = Date.now() - 864e5;
      const sn = keep(await x.noticesFor(await user('student3'), since));
      assert.ok(sn.some((n) => n.kind === 'attendance_limit' && n.title.en.includes('AT101') && n.href === '/attendance'));
      const tn = keep(await x.noticesFor(teacher, since));
      const over = tn.find((n) => n.kind === 'attendance_students_over');
      assert.ok(over && over.href.startsWith('/attendance?section=') && /students over the absence limit/.test(over.title.en));
      assert.ok(![...sn, ...tn].some((n) => JSON.stringify(n).includes(REASON)));
      const office = keep(await x.office(await user('officer'), q({ level: 'limit' })));
      assert.ok(office.items.some((r) => r.userId === ids.student3 && r.courseCode === 'AT101' && r.level === 'limit'));
      assert.ok(office.counts.limit >= 1 && office.total >= 1);
      assert.equal((await x.office(await user('officerFar'), q({ level: 'limit' }))).items.length, 0);
      const mine = keep(await x.sections(teacher, q()));
      assert.equal(mine.items.length, 1);
      assert.ok(mine.items[0].limit >= 1);
      keep(await x.sectionView(teacher, s1.id, q()));
    });

    await check('attendance: no answer carries the session secret; settings are validated and refuse unknown keys', async () => {
      const teacher = await user('teacher');
      const s = keep((await x.open(teacher, s1.id, { mode: 'qr' })).session);
      keep(await x.code(teacher, s.id));
      keep(await x.sessionView(teacher, s.id, q()));
      keep(await x.extend(teacher, s.id, { minutes: 10 }));
      await refused(x.extend(teacher, s.id, { minutes: 170 }), 'invalid_fields', 400);
      keep(await x.sectionView(teacher, s1.id, q()));
      keep(await x.me(await user('student'), q()));
      const secret = (await db.getAttendanceSession(s.id)).secret;
      assert.ok(secret && secret.length >= 40);
      assert.ok(SECRET_SEEN.every((j) => !j.includes(secret)), 'secret never sent');
      await x.cancel(teacher, s.id);
      for (const done of await db.listAttendanceSessions({ sectionId: s1.id, status: 'closed' })) if (SECRET_SEEN.some((j) => j.includes(done.secret))) assert.fail('a secret leaked');
      assert.deepEqual(x.config(), { warnPercent: 15, limitPercent: 20, latesPerAbsence: 3, weeksPerTerm: 15, defaultMinutes: 15, lateAfterMinutes: 10, correctionDays: 14 });
      await refused(Promise.resolve().then(() => x.readSettings({ warnPercent: 30, limitPercent: 20 })), 'invalid_fields', 400);
      await refused(Promise.resolve().then(() => x.readSettings({ colour: 1 })), 'invalid_fields', 400);
      await refused(Promise.resolve().then(() => x.readSettings({ correctionDays: 61 })), 'invalid_fields', 400);
      const set = await w.call('POST', '/api/attendance/settings', { user: await user('teacher'), body: { correctionDays: 7, password: 'x' } });
      assert.equal(set.err && set.err.status, 403);
      const admin = await w.call('POST', '/api/attendance/settings', { user: await user('admin'), body: { correctionDays: 7, password: 'x' } });
      assert.equal(admin.err && admin.err.status, 403);
    });

    await check('attendance: cancel only while open or within 60 minutes after close; cancelled sessions never count; the close job closes sessions past endsAt', async () => {
      const teacher = await user('teacher');
      const before = (await db.attendanceTotals({ sectionId: s1.id, userId: ids.student2 }))[0];
      const s = (await x.open(teacher, s1.id, { mode: 'manual', minutes: 5 })).session;
      clock.add(6 * 60000);
      const job = await x.closeDue();
      assert.ok(job.closed >= 1);
      assert.equal((await db.getAttendanceSession(s.id)).closedBy, 'system');
      clock.add(61 * 60000);
      await refused(x.cancel(teacher, s.id), 'cancel_too_late', 409);
      clock.reset();
      const t = (await x.open(teacher, s1.id, { mode: 'manual' })).session;
      await x.close(teacher, t.id);
      await x.cancel(teacher, t.id);
      const after = (await db.attendanceTotals({ sectionId: s1.id, userId: ids.student2 }))[0];
      assert.equal(after.absent, before.absent + 1, 'only the job-closed session counts');
      await refused(x.saveMarks(teacher, t.id, { items: [{ userId: ids.student2, status: 'present', version: 1, reason: 'x' }] }), 'session_closed', 409);
    });

    await check('attendance: off = gone — the service is off, notices empty, the session key and menu row hidden; data stays and comes back', async () => {
      const n = (await db.listAttendanceSessions({ sectionId: s1.id })).length;
      w.off.add('attendance');
      assert.equal(x.on(), false);
      assert.deepEqual(await x.noticesFor(await user('student3'), Date.now() - 864e5), []);
      assert.deepEqual(await x.closeDue(), { skipped: 'off' });
      const sources = w.routeCtx.noticeSources || [];
      for (const fn of sources) assert.deepEqual(await fn(await user('student3'), Date.now() - 864e5), []);
      const r = await w.call('GET', '/api/attendance/me', { user: await user('student') });
      assert.equal(r.err && r.err.status, 404);
      const menu = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.ok(/id: 'attendance'.*feature: 'attendance'/.test(menu));
      const authSrc = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
      assert.ok(authSrc.includes("features.on('attendance') && attendance(ctx).on()"));
      w.off.delete('attendance');
      assert.equal(x.on(), true);
      assert.equal((await db.listAttendanceSessions({ sectionId: s1.id })).length, n);
      const session = await x.session(await user('teacher'));
      assert.deepEqual(session, { own: false, teaching: true, office: false, root: false });
      assert.equal((await x.session(await user('student'))).own, true);
      assert.equal((await x.session(await user('officer'))).office, true);
      assert.deepEqual(await x.session(await user('admin')), { own: false, teaching: false, office: false, root: false });
      assert.ok(s2);
    });

    await check('attendance: page scripts never put user text through innerHTML; both languages carry every attendance key', async () => {
      for (const f of ['attendance.js', 'attendance-common.js', 'attendance-teach.js', 'attendance-office.js', 'attend.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
        assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src), f);
      }
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const ek = Object.keys(en).filter((k) => k.startsWith('attendance.'));
      const tk = Object.keys(th).filter((k) => k.startsWith('attendance.'));
      assert.ok(ek.length > 40);
      assert.deepEqual(ek.slice().sort(), tk.slice().sort());
      for (const a of ['attendance_settings_changed', 'attendance_marks_corrected', 'attendance_session_cancelled']) assert.ok(en[`admin.audit.${a}`] && th[`admin.audit.${a}`], a);
      const settingsPage = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'attendance-office.js'), 'utf8');
      assert.ok(settingsPage.includes('withProof') && settingsPage.includes("api('/attendance/settings', { method: 'POST'"), 'the settings form sends the password');
    });
  } finally {
    w.cleanup();
  }
}

async function attendanceScaleChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const blocks = students / 50;
  const sections = blocks * 8;
  const counted = async (fn) => {
    const orig = pg.Pool.prototype.query;
    let n = 0;
    pg.Pool.prototype.query = function counting(...a) {
      n += 1;
      return orig.apply(this, a);
    };
    try {
      return { out: await fn(), n };
    } finally {
      pg.Pool.prototype.query = orig;
    }
  };
  try {
    await check(`attendance scale (postgres): ${students} students × 8 sections × 30 sessions — attendanceTotals and the office list are one query each`, async () => {
      await client.query(`INSERT INTO scx_attendance_sessions (id, section_id, term_id, unit_id, on_date, mode, starts_at, late_after, ends_at, status, secret, opened_by, counts, version)
        SELECT 'ats_' || $1 || '_' || sec || '_' || n, $1 || '|S' || sec, $1, 'ou_' || $1 || (sec % 10), '2999-01-01', 'manual', now(), now(), now(), 'closed', 'x', 'fx', '{}', 1
        FROM generate_series(0, $2::int - 1) sec, generate_series(1, 30) n`, [tag, sections]);
      await client.query(`INSERT INTO scx_attendance_marks (session_id, section_id, user_id, status, source, at, version)
        SELECT 'ats_' || $1 || '_' || sec || '_' || n, $1 || '|S' || sec, $1 || 'u' || ((sec % $3::int) * 50 + k),
          CASE WHEN (k + n) % 10 = 0 THEN 'absent' WHEN (k + n) % 7 = 0 THEN 'late' ELSE 'present' END, 'system', now(), 1
        FROM generate_series(0, $2::int - 1) sec, generate_series(1, 30) n, generate_series(0, 49) k`, [tag, sections, blocks]);
      await client.query(`INSERT INTO scx_attendance_warnings (section_id, user_id, level, term_id, unit_id, absences, planned, at)
        SELECT $1 || '|S' || sec, $1 || 'u' || ((sec % $3::int) * 50 + k), lv, $1, 'ou_' || $1 || (sec % 10), 6, 30, now()
        FROM generate_series(0, $2::int - 1) sec, generate_series(0, 4) k, unnest(ARRAY['warn', 'limit']) lv`, [tag, sections, blocks]);
      await client.query('ANALYZE scx_attendance_marks; ANALYZE scx_attendance_sessions; ANALYZE scx_attendance_warnings');
      const mine = Array.from({ length: 8 }, (_, j) => `${tag}|S${j * blocks}`);
      const totals = await counted(() => db.attendanceTotals({ sectionIds: mine, termId: tag }));
      assert.equal(totals.n, 1);
      assert.equal(totals.out.length, 400);
      assert.ok(totals.out.every((t) => t.present + t.late + t.absent + t.excused === 30));
      const one = await counted(() => db.attendanceTotals({ userId: `${tag}u0`, termId: tag }));
      assert.deepEqual([one.n, one.out.length], [1, 8]);
      const list = await counted(() => db.listAttendanceWarnings({ termId: tag, unitIds: [`ou_${tag}1`], level: 'limit', limit: 50, offset: 0 }));
      assert.deepEqual([list.n, list.out.length], [1, 50]);
      const total = await counted(() => db.countAttendanceWarnings({ termId: tag, unitIds: [`ou_${tag}1`], level: 'limit' }));
      assert.deepEqual([total.n, total.out], [1, (sections / 10) * 5]);
    });
  } finally {
    await client.query('DELETE FROM scx_attendance_marks WHERE section_id LIKE $1', [`${tag}|%`]).catch(() => {});
    await client.query('DELETE FROM scx_attendance_sessions WHERE term_id = $1', [tag]).catch(() => {});
    await client.query('DELETE FROM scx_attendance_warnings WHERE term_id = $1', [tag]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { attendanceChecks, attendanceScaleChecks, attendanceWorld };
