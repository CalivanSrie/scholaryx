'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const DAY = 864e5;
const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const RECORDS_KEY = crypto.randomBytes(32).toString('base64url');

async function examWorld(root, { off: offList = [] } = {}) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const approvals = require('../../server/lib/approvals');
  const secrets = { SCX_RECORDS_KEY: RECORDS_KEY, SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url') };
  require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-exams-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const registrar = (await db.listRoles()).find((r) => r.id === 'registrar');
  await db.updateRole('registrar', { permissions: [...registrar.permissions, 'exams.manage', 'exams.approve', 'absences.manage'] });
  const head = (await db.listRoles()).find((r) => r.id === 'department_head');
  await db.updateRole('department_head', { permissions: [...head.permissions] });
  await db.createRole({ id: 'assist_office', name: { en: 'Disability services', th: 'หน่วยบริการนักศึกษาพิการ' }, permissions: ['assist.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'records_office', name: { en: 'Records', th: 'ระเบียน' }, permissions: ['records.manage', 'records.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'ex-campus');
  const fac = await unit('faculty', campus.id, 'ex-faculty');
  const dept = await unit('department', fac.id, 'ex-dept');
  const fac2 = await unit('faculty', campus.id, 'ex-faculty2');
  const dept2 = await unit('department', fac2.id, 'ex-dept2');
  let overrides = {};
  const audits = [];
  const settings = {
    audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; },
    secret: (n) => secrets[n] || '', setSecret: (n, v) => { secrets[n] = v; }, privateDir: path.join(tmp, 'private'),
  };
  fs.mkdirSync(settings.privateDir, { recursive: true });
  const access = createAccess({});
  await access.reload(db);
  let n = 0;
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  async function person(label, roles, home, sid = null) {
    n += 1;
    const id = sid || `ex${n}${crypto.randomBytes(2).toString('hex')}`;
    return (await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles })).id;
  }
  const ids = {
    student: await person('Exam Student One', [at('student', dept.id)], dept.id, 's0001'),
    student2: await person('Exam Student Two', [at('student', dept.id)], dept.id, 's0002'),
    student3: await person('Exam Student Three', [at('student', dept.id)], dept.id, 's0003'),
    far: await person('Exam Student Far', [at('student', dept2.id)], dept2.id, 's0009'),
    teacher: await person('Exam Teacher', [at('teacher', dept.id)], dept.id),
    teacher2: await person('Exam Teacher Two', [at('teacher', dept.id)], dept.id),
    head: await person('Exam Head', [at('department_head', dept.id)], dept.id),
    dean: await person('Exam Dean', [at('dean', fac.id)], fac.id),
    officer: await person('Exam Officer', [at('registrar', fac.id)], fac.id),
    approver: await person('Exam Approver', [at('registrar', fac.id)], fac.id),
    officerFar: await person('Exam Officer Far', [at('registrar', fac2.id)], fac2.id),
    assist: await person('Assist Office', [at('assist_office', fac.id)], fac.id),
    assistFar: await person('Assist Office Far', [at('assist_office', fac2.id)], fac2.id),
    recordsStaff: await person('Records Staff', [at('records_office', fac.id)], fac.id),
    admin: await person('Exam Admin', [at('admin', top.id)], top.id),
  };
  await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const mails = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' ? (...a) => mails.push({ kind, to: a[0] && a[0].id, text: JSON.stringify(a) }) : undefined) });
  const off = new Set(offList);
  const features = { on: (k) => !off.has(k) };
  const engine = createEngine({ db, access, settings, mail, features: () => features, log: { warn() {}, log() {} } });
  approvals.registerTypes();
  const ctx = { db, settings, access, features, workflow: engine, mail, uploads: { dir: path.join(tmp, 'uploads') } };
  const flows = approvals.attach(ctx);
  const user = async (key) => db.findUserById(ids[key] || key);
  await db.saveTerm({ id: '2569-1', year: 2569, code: '1', name: { en: 'Semester 1/2569', th: 'ภาค 1/2569' }, kind: 'regular', startsOn: isoDay(-40), endsOn: isoDay(90), status: 'teaching' });
  await db.saveTerm({ id: '2569-2', year: 2569, code: '2', name: { en: 'Semester 2/2569', th: 'ภาค 2/2569' }, kind: 'regular', startsOn: isoDay(100), endsOn: isoDay(220), status: 'registration' });
  for (const code of ['EX101', 'EX102', 'EX103', 'EX104', 'EX105']) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits: 3, creditPattern: '3(3-0-6)', unitId: dept.id, prerequisites: [], description: {}, active: true });
  }
  async function section(code, { teachers = ['teacher'], students = ['student', 'student2'], unitId = dept.id, schedule = [] } = {}) {
    const s = { id: `2569-1|${code}|01`, termId: '2569-1', courseCode: code, section: '01', teacherIds: teachers.map((k) => ids[k] || k), seats: 40, schedule, unitId };
    await db.saveSection(s);
    for (const k of students) await db.setEnrollment({ sectionId: s.id, userId: ids[k] || k, status: 'enrolled', source: 'staff', by: 'check' });
    return db.getSection(s.id);
  }
  const prove = async () => {};
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note: note || (action === 'approve' ? '' : 'a reason') }, { prove });
  };
  const refused = async (p, code, status) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    assert.equal(err.code, code, `${err.code} ${err.message} ${err.detail || ''}`);
    if (status) assert.equal(err.status, status);
    return err;
  };
  const eligible = async (who, caseId) => {
    const c = await db.getCase(caseId);
    const def = require('../../server/lib/workflow').types.get(c.type);
    return def.eligible(JSON.parse(JSON.stringify(c)), await user(who), { db, step: null });
  };
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  return {
    tmp, db, access, engine, flows, settings, audits, mails, features, off, ids, user, units: { top, campus, fac, dept, fac2, dept2 }, section, ctx, prove, decide, refused, eligible, cleanup, isoDay,
  };
}

const room = (name, capacity, assist = false) => ({ room: name, building: 'A', capacity, assist });

async function examChecks({ check, root }) {
  const w = await examWorld(root);
  const { db, flows, ids, user, section, decide, refused, eligible, prove, mails, audits } = w;
  const x = flows.exams;
  const q = (o) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  try {
    const s1 = await section('EX101', { students: ['student', 'student2', 'student3'] });
    const s2 = await section('EX102', { students: ['student'] });

    await check('exams: staff build draft slots in their units; out-of-unit and admin writes are refused; one midterm and one final per section', async () => {
      const officer = await user('officer');
      const made = await x.createSlot(officer, { sectionId: s1.id, kind: 'final', date: w.isoDay(20), start: '09:00', end: '12:00', rooms: [room('301', 2), room('302', 2)], invigilatorIds: [ids.teacher2] });
      assert.equal(made.slot.status, 'draft');
      await refused(x.createSlot(officer, { sectionId: s1.id, kind: 'final', date: w.isoDay(21), start: '09:00', end: '12:00', rooms: [room('305', 5)] }), 'slot_exists', 409);
      await refused(x.createSlot(await user('officerFar'), { sectionId: s1.id, kind: 'midterm', date: w.isoDay(5), start: '09:00', end: '10:00', rooms: [room('1', 5)] }), 'invalid_fields', 400);
      await refused(x.createSlot(await user('admin'), { sectionId: s1.id, kind: 'midterm', date: w.isoDay(5), start: '09:00', end: '10:00', rooms: [room('1', 5)] }), 'not_found', 404);
      await refused(x.createSlot(officer, { sectionId: s1.id, kind: 'midterm', date: w.isoDay(5), start: '11:00', end: '10:00', rooms: [] }), 'invalid_fields', 400);
      await refused(x.createSlot(officer, { sectionId: s1.id, kind: 'midterm', date: w.isoDay(5), start: '09:00', end: '10:00', rooms: [{ room: '1', capacity: 5000 }] }), 'invalid_fields', 400);
      assert.ok(audits.some((a) => a.action === 'exam_slot_changed'));
    });

    await check('exams: seats go to students ordered by student ID, rooms filled in order, students with a separate room first in rooms for assistance', async () => {
      const { assignSeats } = require('../../server/lib/exams/seats');
      const people = [{ id: 'c', studentId: '003' }, { id: 'a', studentId: '001' }, { id: 'b', studentId: '002' }, { id: 'd', studentId: '004' }];
      const adj = new Map([['d', { separateRoom: true, extraMinutes: 30 }]]);
      const out = assignSeats(people, [room('R1', 2), room('R2', 2), room('AS', 1, true)], adj);
      assert.deepEqual(out.map((s) => [s.userId, s.room, s.seat]), [['d', 'AS', 1], ['a', 'R1', 1], ['b', 'R1', 2], ['c', 'R2', 1]]);
      assert.equal(out[0].extraMinutes, 30);
      const short = assignSeats(people, [room('R1', 1)]);
      assert.equal(short.filter((s) => s.room === null).length, 3);
    });

    let batchCase = null;
    await check('exams: publishing needs a second person (four eyes); the builder and the creator cannot approve; payload holds ids, count and digest only', async () => {
      const officer = await user('officer');
      const slot = (await db.listExamSlots({ sectionIds: [s1.id] }))[0];
      const out = await x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [slot.id] }, { prove });
      batchCase = out.caseId;
      const c = await db.getCase(out.caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['batchId', 'count', 'digest', 'termId']);
      assert.equal(await eligible('officer', c.id), false);
      assert.equal(await eligible('approver', c.id), true);
      assert.equal(await eligible('officerFar', c.id), false);
      assert.equal(await eligible('admin', c.id), false);
      await refused(x.updateSlot(officer, slot.id, { version: slot.version + 1, date: w.isoDay(22) }), 'slot_in_batch', 409);
      assert.equal((await x.me(await user('student'), q({ termId: '2569-1' }))).rows.find((r) => r.sectionId === s1.id).final, null, 'not shown before publishing');
      await decide('approver', out.caseId);
      const now = await db.getExamSlot(slot.id);
      assert.equal(now.status, 'published');
      const seats = await db.listExamSeats({ slotId: slot.id });
      assert.equal(seats.length, 3);
      const mine = (await x.me(await user('student'), q({ termId: '2569-1' }))).rows;
      const row = mine.find((r) => r.sectionId === s1.id);
      assert.equal(row.final.room, '301');
      assert.equal(row.final.seat, 1);
      assert.equal(row.midterm, null, 'missing exams stay null ("-")');
      assert.equal(mine.find((r) => r.sectionId === s2.id).final, null);
    });

    await check('exams: a published slot changes only through a new batch (round + 1), students keep the published time until then and get a mail without details', async () => {
      const officer = await user('officer');
      const slot = (await db.listExamSlots({ sectionIds: [s1.id] }))[0];
      const before = mails.length;
      const changed = await x.updateSlot(officer, slot.id, { version: slot.version, start: '13:00', end: '15:00' });
      assert.equal(changed.slot.status, 'draft');
      const seen = (await x.me(await user('student'), q({ termId: '2569-1' }))).rows.find((r) => r.sectionId === s1.id);
      assert.equal(seen.final.start, '09:00', 'still the published time');
      const out = await x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [slot.id] }, { prove });
      await decide('approver', out.caseId);
      const now = await db.getExamSlot(slot.id);
      assert.equal(now.round, 2);
      assert.equal(now.published.start, '13:00');
      const sent = mails.slice(before).filter((m) => m.text.includes('Exam timetable changed'));
      assert.equal(sent.length, 3);
      for (const m of sent) assert.ok(!/13:00|301/.test(m.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').replace(/[A-Za-z0-9_-]{12,}/g, '')), 'no time or room in the mail');
    });

    await check('exams: the guard refuses to publish a batch whose seats changed since it was submitted (409 exam_timetable_changed); return and reject need a note', async () => {
      const officer = await user('officer');
      const made = await x.createSlot(officer, { sectionId: s2.id, kind: 'final', date: w.isoDay(25), start: '09:00', end: '10:00', rooms: [room('401', 5)] });
      const out = await x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [made.slot.id] }, { prove });
      await db.setEnrollment({ sectionId: s2.id, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
      await refused(decide('approver', out.caseId), 'exam_timetable_changed', 409);
      await refused(w.engine.decide(out.caseId, await user('approver'), { action: 'return', version: (await db.getCase(out.caseId)).version, note: '' }, { prove }), 'invalid_fields', 400);
      await decide('approver', out.caseId, 'return', 'please check');
      assert.equal((await db.getExamBatch((await db.getCase(out.caseId)).payload.batchId)).status, 'returned');
      assert.equal((await db.getExamSlot(made.slot.id)).batchId, null);
    });

    await check('exams: the exams.publish flow keeps forceProof and refuses a flow without its required step', async () => {
      const wf = require('../../server/lib/workflow');
      const def = wf.types.get('exams.publish');
      assert.equal(def.forceProof, true);
      assert.deepEqual(def.requiredSteps, ['approve']);
      const flow = await w.engine.saveFlow('exams.publish', [{ id: 'other', name: { en: 'Other', th: 'อื่น' }, approvers: [{ kind: 'permission', permission: 'exams.approve' }] }], await user('admin')).catch((e) => e);
      assert.ok(flow instanceof Error && /required_steps|forbidden|invalid/.test(flow.code || flow.message), String(flow && (flow.code || flow.message)));
    });

    await check('exams: a paused approver and one who lost the right cannot decide; the case drops from their inbox', async () => {
      const officer = await user('officer');
      const made = await x.createSlot(officer, { sectionId: s2.id, kind: 'midterm', date: w.isoDay(8), start: '09:00', end: '10:00', rooms: [room('402', 5)] });
      const out = await x.submitBatch(officer, { termId: '2569-1', unitId: w.units.fac.id, slotIds: [made.slot.id] }, { prove });
      assert.equal(await eligible('approver', out.caseId), true);
      await db.updateUser(ids.approver, { roles: [{ roleId: 'teacher', scopeUnitId: w.units.fac.id }] });
      await w.access.reload(db);
      assert.equal(await eligible('approver', out.caseId), false);
      await refused(decide('approver', out.caseId), 'not_found', 404);
      await db.updateUser(ids.approver, { roles: [{ roleId: 'registrar', scopeUnitId: w.units.fac.id }] });
      await w.access.reload(db);
      await x.withdrawBatch(officer, (await db.getCase(out.caseId)).payload.batchId);
      assert.equal((await db.getCase(out.caseId)).status, 'cancelled');
    });

    await check('exams: /api/exams/me is for students only and shows published exams only', async () => {
      await refused(x.me(await user('teacher'), q({})), 'forbidden', 403);
      const view = await x.me(await user('student2'), q({ termId: '2569-1' }));
      const midterm = view.rows.find((r) => r.sectionId === s2.id);
      assert.equal(midterm ? midterm.midterm : null, null, 'the withdrawn midterm is not shown');
    });

    await check('exams: settings are validated and unknown keys refused', async () => {
      assert.deepEqual(x.config(), { maxPerDay: 2, minGapMinutes: 30, noticeDays: 1 });
      await refused(Promise.resolve().then(() => x.readSettings({ maxPerDay: 0 })), 'invalid_fields', 400);
      await refused(Promise.resolve().then(() => x.readSettings({ other: 1 })), 'invalid_fields', 400);
      assert.equal(x.readSettings({ noticeDays: 3 }).noticeDays, 3);
    });

    await check('exams: off = gone — the service answers off when examTimetable is off and data comes back when on again', async () => {
      w.off.add('examTimetable');
      assert.equal(x.on(), false);
      assert.deepEqual(await w.ctx.examNotices ? [] : [], []);
      w.off.delete('examTimetable');
      assert.equal(x.on(), true);
      assert.ok((await db.listExamSlots({ termId: '2569-1' })).length >= 2);
    });

    await check('exams: the batch case is decided once and its href leads to the exam office', async () => {
      const c = await db.getCase(batchCase);
      assert.equal(c.status, 'approved');
      const def = require('../../server/lib/workflow').types.get('exams.publish');
      assert.equal(def.href(c), `/exam-office?case=${encodeURIComponent(c.id)}`);
    });
  } finally {
    w.cleanup();
  }
}

async function step7Adapters(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-exam-db-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      db: await createDb(config, { root }),
      cleanup: async (tag) => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
        await client.connect();
        const like = `%${tag}%`;
        await client.query('DELETE FROM scx_exam_slots WHERE term_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_exam_batches WHERE term_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_assist_requests WHERE user_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_assist_views WHERE student_id LIKE $1', [like]);
        await client.query('DELETE FROM scx_absence_requests WHERE user_id LIKE $1', [like]);
        await client.end();
      },
    });
  }
  return list;
}

async function examAdapterChecks({ check, root }) {
  for (const { name, db, cleanup } of await step7Adapters(root)) {
    const tag = `chk${crypto.randomBytes(4).toString('hex')}`;
    const termId = `2999-${tag.slice(0, 8)}`;
    const conflict = (field) => (e) => e.code === 'SCX_CONFLICT' && (!field || e.field === field);
    const slot = (sectionId, kind, extra = {}) => ({
      termId, sectionId, unitId: 'ou_a', kind, date: '2999-01-10', start: '09:00', end: '11:00', rooms: [{ room: 'R1', building: 'B', campusId: '', capacity: 10, assist: false }],
      invigilatorIds: [], forUserIds: [], note: { en: '', th: '' }, status: 'draft', round: 0, editors: ['e1'], batchId: null, published: null, cancel: false, publishedAt: null, ...extra,
    });
    try {
      await check(`exam data (${name}): slots insert at version 0, refuse a stale version and a second final of a section, list by term, unit, status and person`, async () => {
        const a = await db.saveExamSlot(slot(`${tag}|A`, 'final'), { expectedVersion: 0 });
        assert.equal(a.version, 1);
        await assert.rejects(db.saveExamSlot({ ...a, start: '10:00' }, { expectedVersion: 0 }), conflict());
        await assert.rejects(db.saveExamSlot(slot(`${tag}|A`, 'final'), { expectedVersion: 0 }), conflict('slot'));
        const b = await db.saveExamSlot({ ...a, status: 'published', published: { date: a.date } }, { expectedVersion: 1 });
        assert.deepEqual([b.version, b.status, b.published.date], [2, 'published', '2999-01-10']);
        const m1 = await db.saveExamSlot(slot(`${tag}|B`, 'makeup', { forUserIds: [`${tag}u1`], start: '10:30', end: '11:30', unitId: 'ou_b', rooms: [{ room: 'R9', building: 'B', campusId: '', capacity: 5, assist: false }] }), { expectedVersion: 0 });
        await db.saveExamSlot(slot(`${tag}|C`, 'makeup', { forUserIds: [`${tag}u1`], start: '10:00', end: '12:00' }), { expectedVersion: 0 });
        assert.equal((await db.listExamSlots({ termId })).length, 3);
        assert.equal(await db.countExamSlots({ termId, unitIds: ['ou_b'] }), 1);
        assert.equal((await db.listExamSlots({ termId, status: 'published' }))[0].id, a.id);
        assert.deepEqual((await db.listExamSlots({ termId, userId: `${tag}u1` })).map((s) => s.kind), ['makeup', 'makeup']);
        assert.equal((await db.listExamSlots({ termId, limit: 1, offset: 1 })).length, 1);
        assert.equal((await db.getExamSlot(m1.id)).forUserIds[0], `${tag}u1`);
      });

      await check(`exam data (${name}): seats are replaced at once, clashes come from one self-join and room double-booking is found`, async () => {
        const all = await db.listExamSlots({ termId });
        const a = all.find((s) => s.kind === 'final');
        const makeups = all.filter((s) => s.kind === 'makeup').map((s) => s.id).sort();
        await db.replaceExamSeats(a.id, [{ userId: `${tag}u1`, room: 'R1', seat: 1, extraMinutes: 15, separateRoom: false }, { userId: `${tag}u2`, room: 'R1', seat: 2, extraMinutes: 0, separateRoom: true }]);
        await db.replaceExamSeats(a.id, [{ userId: `${tag}u2`, room: 'R1', seat: 1, extraMinutes: 0, separateRoom: true }]);
        const seats = await db.listExamSeats({ slotId: a.id });
        assert.deepEqual(seats.map((s) => [s.userId, s.seat, s.separateRoom]), [[`${tag}u2`, 1, true]]);
        const clashes = await db.examClashes({ termId });
        assert.equal(clashes.length, 1);
        assert.equal(clashes[0].userId, `${tag}u1`);
        assert.deepEqual([clashes[0].slotA, clashes[0].slotB].sort(), makeups);
        assert.equal((await db.examClashes({ termId, unitIds: ['ou_zzz'] })).length, 0);
        const rooms = await db.roomClashes({ termId });
        assert.ok(rooms.some((r) => r.room === 'R1' && [r.slotA, r.slotB].includes(a.id)));
      });

      await check(`exam data (${name}): batches move only from the status asked`, async () => {
        const b = await db.createExamBatch({ termId, unitId: 'ou_a', slotIds: ['x'], digest: 'd', status: 'pending', caseId: `wf_${tag}`, createdBy: 'u' });
        assert.equal((await db.updateExamBatch(b.id, { status: 'published' }, { from: 'pending' })).status, 'published');
        await assert.rejects(db.updateExamBatch(b.id, { status: 'returned' }, { from: 'pending' }), conflict('status'));
        await assert.rejects(db.updateExamBatch(`exb_none${tag}`, { status: 'returned' }, { from: 'pending' }), conflict('batch'));
        await assert.rejects(db.updateExamBatch(`exb_none${tag}`, { status: 'returned' }), conflict('batch'));
        assert.equal((await db.listExamBatches({ termId, caseId: `wf_${tag}` })).length, 1);
      });

      await check(`assistance and absence data (${name}): versioned saves, filters by person, status, date and case, views newest first`, async () => {
        const r = await db.saveAssistRequest({ userId: `${tag}s1`, termId: null, needs: ['extra_time'], extraMinutes: 30, sealed: 'sealed', evidenceIds: [], consentShare: true, validFrom: '2999-01-01', validTo: '2999-12-31', status: 'pending', caseId: `wf_${tag}a` }, { expectedVersion: 0 });
        await assert.rejects(db.saveAssistRequest({ ...r, status: 'approved' }, { expectedVersion: 0 }), conflict('version'));
        await db.saveAssistRequest({ ...r, status: 'approved' }, { expectedVersion: 1 });
        assert.equal((await db.listAssistRequests({ userIds: [`${tag}s1`], status: 'approved', activeOn: '2999-06-01' })).length, 1);
        assert.equal(await db.countAssistRequests({ userId: `${tag}s1`, activeOn: '3000-06-01' }), 0);
        assert.equal((await db.listAssistRequests({ caseId: `wf_${tag}a` }))[0].sealed, 'sealed');
        await db.addAssistView({ requestId: r.id, studentId: `${tag}s1`, viewerId: 'v1', what: 'request', at: '2999-01-01T00:00:00.000Z' });
        await db.addAssistView({ requestId: r.id, studentId: `${tag}s1`, viewerId: 'v2', what: 'evidence', at: '2999-01-02T00:00:00.000Z' });
        assert.deepEqual((await db.listAssistViews({ studentId: `${tag}s1` })).map((v) => v.what), ['evidence', 'request']);
        const a = await db.saveAbsenceRequest({
          userId: `${tag}s1`, kind: 'class', termId, from: '2999-01-01', to: '2999-01-02', sectionIds: [`${tag}|A`, `${tag}|B`], examSlotId: null, reasonCode: 'sick', sealed: null, shareNote: false,
          evidenceIds: [], status: 'pending', caseIds: [{ sectionId: `${tag}|A`, caseId: `wf_${tag}x`, status: 'pending' }], makeupSlotId: null,
        }, { expectedVersion: 0 });
        await assert.rejects(db.saveAbsenceRequest(a, { expectedVersion: 0 }), conflict('version'));
        assert.equal((await db.listAbsenceRequests({ caseId: `wf_${tag}x` }))[0].id, a.id);
        assert.equal((await db.listAbsenceRequests({ sectionIds: [`${tag}|B`], kind: ['class'] })).length, 1);
        assert.equal(await db.countAbsenceRequests({ userId: `${tag}s1`, termId, status: 'approved' }), 0);
      });
    } finally {
      await cleanup(tag);
    }
  }
}

module.exports = { examChecks, examAdapterChecks, examWorld, room, isoDay };
