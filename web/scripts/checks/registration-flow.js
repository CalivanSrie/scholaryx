'use strict';

const path = require('node:path');
const assert = require('node:assert/strict');

const DAY = 864e5;
const isoDay = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

async function regWorld(root) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { grantRoles } = require('../../server/lib/registration/migrate');
  w.regRoles = await grantRoles({ db: w.db, access: w.access, settings: w.settings });
  await w.access.reload(w.db);
  const approvals = require('../../server/lib/approvals');
  const reg = approvals.attach(w.ctx).registration;
  const { db, ids, units } = w;
  await db.setAdvisors([{ userId: ids.student, advisorId: ids.teacher, confirmed: true }, { userId: ids.student2, advisorId: ids.teacher, confirmed: true }, { userId: ids.student3, advisorId: ids.teacherFar, confirmed: true }]);
  await db.saveTerm({ id: '2569-1', year: 2569, code: '1', name: { en: 'Semester 1/2569', th: 'ภาค 1/2569' }, kind: 'regular', startsOn: isoDay(-30), endsOn: isoDay(90), status: 'registration' });
  await db.saveTerm({ id: '2569-3', year: 2569, code: '3', name: { en: 'Summer 2569', th: 'ภาคฤดูร้อน 2569' }, kind: 'summer', startsOn: isoDay(100), endsOn: isoDay(150), status: 'planning' });
  let n = 0;
  const event = (termId, kind, from, to, unitId = null) => db.saveCalendarEvent({ id: `rg-ev-${(n += 1)}`, termId, kind, name: { en: kind, th: kind }, startsOn: from, endsOn: to, unitId });
  w.event = event;
  await event('2569-1', 'registration', isoDay(-5), isoDay(5));
  await event('2569-1', 'add_drop', isoDay(-5), isoDay(10));
  await event('2569-1', 'withdraw', isoDay(-5), isoDay(30));
  const courses = [['RG101', 3, []], ['RG102', 3, []], ['RG103', 3, []], ['RG104', 3, []], ['RG105', 3, []], ['RG106', 3, []], ['RG107', 3, []], ['RG108', 3, []], ['RG109', 3, []], ['RG110', 3, ['GR112']], ['RG111', 3, ['RG199']], ['RG199', 3, []]];
  for (const [code, credits, prerequisites] of courses) {
    await db.saveCourse({ code, name: { en: `Course ${code}`, th: `วิชา ${code}` }, credits, creditPattern: `${credits}(3-0-6)`, unitId: units.dept.id, prerequisites, description: {}, active: true });
  }
  w.sec = async (code, { seats = 40, schedule = [], termId = '2569-1', teachers = ['teacher2'] } = {}) => {
    const s = { id: `${termId}|${code}|01`, termId, courseCode: code, section: '01', teacherIds: teachers.map((k) => ids[k] || k), seats, schedule, unitId: units.dept.id };
    await db.saveSection(s);
    return db.getSection(s.id);
  };
  w.reg = reg;
  const RS = require('../../server/lib/registration/settings');
  w.regSettings = (patch = {}) => w.settings.saveOverrides({ ...w.settings.getOverrides(), registration: { ...RS.DEFAULTS, minCredits: { regular: 0, summer: 0 }, ...patch } });
  w.resetSettings = () => w.regSettings();
  w.resetSettings();
  w.prove = async () => {};
  w.decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return w.engine.decide(caseId, await w.user(who), { action, version: c.version, note }, { prove: w.prove });
  };
  w.cart = async (who, items, termId = '2569-1') => {
    const u = await w.user(who);
    const mine = (await db.listRegRequests({ userId: u.id, termId, status: 'draft', limit: 1 }))[0];
    return reg.saveCart(u, { termId, version: mine ? mine.version : 0, items });
  };
  w.submit = async (who, items, termId = '2569-1') => {
    const out = await w.cart(who, items, termId);
    return reg.submit(await w.user(who), { termId, version: out.cart.version, digest: out.cart.digest });
  };
  w.refused = async (p, code, status) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, `refused with ${code}`);
    assert.equal(err.code, code, `${err.code} ${err.message}`);
    if (status) assert.equal(err.status, status);
    return err;
  };
  w.status = async (sectionId, who) => {
    const e = (await db.listSectionEnrollments({ sectionId, userId: ids[who] || who }))[0];
    return e ? e.status : null;
  };
  return w;
}

async function registrationFlowChecks({ check, root }) {
  const w = await regWorld(root);
  const { db, ids, reg, engine, refused, decide, submit, cart, sec, status, user } = w;
  const P = require('../../server/lib/permissions');
  const B = require('../../server/lib/registration/blocks');

  try {
    await check('registration roles: the step 7 role table gives the registrar registration.manage and .approve once, skips rights not merged yet, keeps the handled keys, and leaves a changed role alone', async () => {
      const roles = new Map((await db.listRoles()).map((r) => [r.id, r.permissions]));
      assert.ok(roles.get('registrar').includes('registration.manage') && roles.get('registrar').includes('registration.approve'));
      for (const id of ['admin', 'staff', 'finance', 'student', 'teacher', 'dean', 'department_head']) assert.ok(!roles.get(id).some((k) => k.startsWith('registration.')), `${id} has none`);
      const { grantRoles, GRANTS, KEY } = require('../../server/lib/registration/migrate');
      const handled = w.settings.getOverrides()[KEY].handled;
      for (const k of Object.values(GRANTS).flat()) assert.equal(handled.includes(k), P.KEYS.has(k), `${k} handled only when known`);
      assert.deepEqual(await grantRoles({ db, access: w.access, settings: w.settings }), [], 'once only');
      const { createDb } = require('../../server/db');
      const other = await createDb({ adapter: 'json', json: { file: path.join(w.tmp, 'reg-roles.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
      if (!(await other.listRoles()).length) for (const r of P.defaultRoles({})) await other.createRole(r);
      const registrar = (await other.listRoles()).find((r) => r.id === 'registrar');
      await other.updateRole('registrar', { permissions: registrar.permissions.filter((k) => k !== 'staff.content') });
      let saved = {};
      const s2 = { audit() {}, get: () => saved, getOverrides: () => saved, saveOverrides: (o) => { saved = o; } };
      const { createAccess } = require('../../server/lib/access');
      const a2 = createAccess({});
      await a2.reload(other);
      await grantRoles({ db: other, access: a2, settings: s2 });
      assert.ok(!(await other.listRoles()).find((r) => r.id === 'registrar').permissions.includes('registration.manage'), 'a role an admin changed is left as it is');
      assert.ok(saved[KEY].handled.includes('registration.manage'));
    });

    await check('registration flow: a cart, then submit holds the seat, the advisor and the registrar approve, the course is enrolled and history rows are written', async () => {
      const s = await sec('RG101');
      const out = await submit('student', [{ action: 'add', sectionId: s.id }]);
      assert.equal(out.request.status, 'pending');
      assert.deepEqual(out.held, [s.id]);
      const c = await db.getCase(out.caseId);
      assert.deepEqual(c.steps.map((x) => [x.stepId, x.status]), [['advisor', 'active'], ['head', 'waiting'], ['registrar', 'waiting']]);
      assert.deepEqual(c.steps[0].assignees, [ids.teacher]);
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'digest', 'requestId', 'termId']);
      await decide('teacher', out.caseId);
      const after = await db.getCase(out.caseId);
      assert.equal(after.steps[1].status, 'skipped', 'no exception, no head step');
      assert.ok(after.steps[2].assignees.includes(ids.registrar));
      await decide('registrar', out.caseId);
      assert.equal(await status(s.id, 'student'), 'enrolled');
      const r = await db.getRegRequest(out.request.id);
      assert.equal(r.status, 'applied');
      assert.equal((await db.listSeatHolds({ requestId: r.id })).length, 0, 'the hold ends with the case');
      const hist = await db.listEnrolmentHistory({ userId: ids.student, termId: '2569-1' });
      assert.ok(hist.some((h) => h.action === 'add' && h.sectionId === s.id && h.batchId === r.id && h.source === 'student'));
    });

    await check('registration windows: add needs the registration or add/drop window, drop the add/drop window, withdraw the withdraw window; no window means closed', async () => {
      await db.saveTerm({ id: '2569-2', year: 2569, code: '2', name: { en: 'Semester 2/2569', th: 'ภาค 2/2569' }, kind: 'regular', startsOn: isoDay(-10), endsOn: isoDay(120), status: 'registration' });
      const s = await sec('RG102', { termId: '2569-2' });
      const ev = await cart('student', [{ action: 'add', sectionId: s.id }], '2569-2');
      assert.ok(ev.checks.some((c) => c.code === 'window_closed'), 'no window = closed');
      await w.event('2569-2', 'withdraw', isoDay(-1), isoDay(1));
      const again = await cart('student', [{ action: 'add', sectionId: s.id }], '2569-2');
      assert.ok(again.checks.some((c) => c.code === 'window_closed'), 'the withdraw window does not open adding');
      await w.event('2569-2', 'add_drop', isoDay(-1), isoDay(1));
      const open = await cart('student', [{ action: 'add', sectionId: s.id }], '2569-2');
      assert.ok(!open.checks.some((c) => c.code === 'window_closed'));
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      const drop = await cart('student', [{ action: 'drop', sectionId: s.id }], '2569-2');
      assert.ok(!drop.checks.some((c) => c.code === 'window_closed'));
      const term = (await db.listTerms()).find((t) => t.id === '2569-2');
      await db.saveTerm({ ...term, status: 'closed' });
      const closed = await cart('student', [{ action: 'drop', sectionId: s.id }], '2569-2');
      assert.ok(closed.checks.some((c) => c.code === 'term_not_open'));
      const left = await cart('student', [], '2569-2');
      assert.equal(left.cart.items.length, 0);
    });

    await check('registration refusals: already enrolled, not enrolled, a closed course, a record status other than studying, withdraw after the grade sheet left open; submit answers 409 with the code', async () => {
      const s = await sec('RG103');
      const enrolled = await sec('RG104');
      await db.setEnrollment({ sectionId: enrolled.id, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
      const out = await cart('student2', [{ action: 'add', sectionId: enrolled.id }, { action: 'drop', sectionId: s.id }]);
      assert.ok(out.checks.some((c) => c.code === 'already_enrolled'));
      assert.ok(out.checks.some((c) => c.code === 'not_enrolled'));
      await refused(reg.submit(await user('student2'), { termId: '2569-1', version: out.cart.version, digest: out.cart.digest }), 'already_enrolled', 409);
      const course = await db.getCourse('RG103');
      await db.saveCourse({ ...course, active: false });
      assert.ok((await cart('student2', [{ action: 'add', sectionId: s.id }])).checks.some((c) => c.code === 'course_closed'));
      await db.saveCourse({ ...course, active: true });
      await db.saveGradeSheet({ ...(await w.grades.blankSheet(enrolled)), status: 'submitted' }, { expectedVersion: 0 });
      assert.ok((await cart('student2', [{ action: 'withdraw', sectionId: enrolled.id }])).checks.some((c) => c.code === 'grades_submitted'));
      if (typeof db.saveStudentRecord === 'function') {
        await db.saveStudentRecord({ userId: ids.student2, open: { status: 'leave' }, sealed: '' }, { expectedVersion: 0 });
        assert.ok((await cart('student2', [{ action: 'add', sectionId: s.id }])).checks.some((c) => c.code === 'student_status'));
        const rec = await db.getStudentRecord(ids.student2);
        await db.saveStudentRecord({ ...rec, open: { status: 'studying' } }, { expectedVersion: rec.version });
      }
      await cart('student2', []);
    });

    await check('registration blocks: a block of a system that is on refuses adding with blocked:<key> and its link; a block that throws or answers badly blocks with check_failed; the invoice link comes from useLink', async () => {
      const s = await sec('RG105');
      B.useBlock({ key: 'check_fees', feature: 'registration', blocked: async ({ studentId }) => (studentId === ids.student2 ? { code: 'fees_unpaid', link: { href: '/pay', label: { en: 'Pay', th: 'ชำระ' } } } : null) });
      try {
        const out = await cart('student2', [{ action: 'add', sectionId: s.id }]);
        assert.ok(out.checks.some((c) => c.code === 'blocked:check_fees'));
        const err = await refused(reg.submit(await user('student2'), { termId: '2569-1', version: out.cart.version, digest: out.cart.digest }), 'blocked', 409);
        assert.match(err.detail, /fees_unpaid/);
        B.useBlock({ key: 'check_fees', feature: 'registration', blocked: async () => { throw new Error('down'); } });
        const me = await reg.me(await user('student2'), new URLSearchParams('termId=2569-1'));
        assert.deepEqual(me.blocks.map((b) => b.code), ['check_failed'], 'fail closed');
        B.useBlock({ key: 'check_fees', feature: 'registration', blocked: async () => 'yes' });
        assert.ok((await cart('student2', [{ action: 'add', sectionId: s.id }])).checks.some((c) => c.code === 'blocked:check_fees'));
        w.off.add('registration');
        B.useBlock({ key: 'check_fees', feature: 'examTimetable', blocked: async () => ({ code: 'x' }) });
        w.off.delete('registration');
        w.off.add('examTimetable');
        assert.ok(!(await cart('student2', [{ action: 'add', sectionId: s.id }])).checks.some((c) => c.code.startsWith('blocked:')), 'a block of a system that is off is not asked');
        w.off.delete('examTimetable');
        assert.equal(me.invoiceLink, null, 'no link hook = no button');
        B.useLink({ key: 'check_invoice', link: async () => ({ href: '/fees/invoice', label: { en: 'Invoice', th: 'ใบแจ้งหนี้' } }) });
        assert.equal((await reg.me(await user('student2'), new URLSearchParams('termId=2569-1'))).invoiceLink.href, '/fees/invoice');
      } finally {
        B.dropBlock('check_fees');
        B.dropLink('check_invoice');
        await cart('student2', []);
      }
    });

    await check('registration exceptions: credit maximum and minimum, probation limit, time clash and exam clash send the request to the head of department; the codes are in the case context', async () => {
      const many = [];
      for (const code of ['RG106', 'RG107', 'RG108', 'RG109']) many.push(await sec(code, { schedule: [{ day: 3, start: `${8 + many.length * 2}:00`.padStart(5, '0'), end: `${9 + many.length * 2}:00`.padStart(5, '0'), room: 'R1' }] }));
      w.settings.saveOverrides({ ...w.settings.getOverrides(), academics: { ...(w.settings.getOverrides().academics || {}), creditLimit: 6 } });
      const over = await cart('student3', many.slice(0, 3).map((s) => ({ action: 'add', sectionId: s.id })));
      assert.ok(over.checks.some((c) => c.code === 'over_credit_limit'));
      const saved = w.settings.getOverrides();
      delete saved.academics;
      w.settings.saveOverrides({ ...saved });
      const kept = w.settings.getOverrides();
      delete kept.registration;
      w.settings.saveOverrides({ ...kept });
      const under = await cart('student3', [{ action: 'add', sectionId: many[0].id }]);
      assert.ok(under.checks.some((c) => c.code === 'under_credit_minimum'));
      assert.deepEqual(under.cart.exceptions, ['under_credit_minimum']);
      B.useStanding({ key: 'check_standing', standing: async () => 'probation' });
      w.regSettings({ probationMaxCredits: 3 });
      try {
        const prob = await cart('student3', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })));
        assert.ok(prob.checks.some((c) => c.code === 'probation_limit'));
      } finally {
        B.dropStanding('check_standing');
      }
      const clashA = await sec('RG102', { schedule: [{ day: 1, start: '09:00', end: '12:00', room: 'R2' }] });
      const clashB = await sec('RG103', { schedule: [{ day: 1, start: '11:00', end: '13:00', room: 'R3' }] });
      const clash = await cart('student3', [{ action: 'add', sectionId: clashA.id }, { action: 'add', sectionId: clashB.id }]);
      assert.ok(clash.checks.some((c) => c.code === 'time_clash'));
      assert.equal(clash.checks.filter((c) => c.code === 'refused').length, 0);
      const slots = [
        { id: 'x1', sectionId: many[0].id, termId: '2569-1', date: isoDay(40), start: '09:00', end: '11:00', status: 'published' },
        { id: 'x2', sectionId: many[1].id, termId: '2569-1', date: isoDay(40), start: '10:00', end: '12:00', status: 'published' },
      ];
      assert.ok(!(await cart('student3', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })))).checks.some((c) => c.code === 'exam_clash'), 'no exam timetable method, no exam check');
      db.listExamSlots = async ({ sectionIds }) => slots.filter((s) => sectionIds.includes(s.sectionId));
      try {
        const ex = await cart('student3', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })));
        assert.ok(ex.checks.some((c) => c.code === 'exam_clash'));
        w.off.add('examTimetable');
        assert.ok(!(await cart('student3', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })))).checks.some((c) => c.code === 'exam_clash'), 'exam timetable off = no exam check');
        w.off.delete('examTimetable');
        const out = await submit('student3', many.slice(0, 2).map((s) => ({ action: 'add', sectionId: s.id })));
        const c = await db.getCase(out.caseId);
        assert.ok(c.context.exceptions.includes('exam_clash'));
        assert.equal(c.steps.find((s) => s.stepId === 'head').onlyIf, 'exceptions');
        await w.reg.withdraw(await user('student3'), out.request.id);
      } finally {
        delete db.listExamSlots;
        w.resetSettings();
      }
    });

    await check('registration prerequisites: a passed or locked earlier attempt, or one in progress, satisfies a prerequisite without its letter reaching the request or the case; none is an exception', async () => {
      const L = require('../../server/lib/grades/lock');
      const earlier = await w.section('GR112', { termId: '2567-1', students: ['student2'] });
      const now = new Date().toISOString();
      await db.createGrades([{ id: 'gr_rg_0001', userId: ids.student2, termId: '2567-1', sectionId: earlier.id, courseCode: 'GR112', courseName: { en: 'x', th: 'x' }, credits: 3, creditPattern: '', letter: 'C', points: 2, gpa: true, earn: true, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: now, publishedBy: 'check', caseId: null }]);
      const s = await sec('RG110');
      L.useLock({ key: 'rg.check', locked: async ({ sectionIds }) => new Set(sectionIds.filter((x) => x === earlier.id)) });
      try {
        const out = await cart('student2', [{ action: 'add', sectionId: s.id }]);
        assert.ok(!out.checks.some((c) => c.code === 'missing_prerequisite'), 'a locked attempt counts as satisfied');
        assert.ok(!JSON.stringify(out).includes('"C"'), 'no letter in the answer');
      } finally {
        L.dropLock('rg.check');
      }
      const missing = await cart('student', [{ action: 'add', sectionId: s.id }]);
      assert.ok(missing.checks.some((c) => c.code === 'missing_prerequisite'));
      const next = await sec('RG111');
      const pre = await sec('RG199', { termId: '2567-2' });
      await db.setEnrollment({ sectionId: pre.id, userId: ids.student, status: 'enrolled', source: 'staff', by: 'check' });
      assert.ok(!(await cart('student', [{ action: 'add', sectionId: next.id }])).checks.some((c) => c.code === 'missing_prerequisite'), 'in progress counts');
      await cart('student', []);
      await cart('student2', []);
    });

    await check('registration seats: two students submitting for the last seat at once — exactly one holds it; the other is told the section is full and is waitlisted or refused when applied', async () => {
      const s = await sec('RG105', { seats: 1 });
      const a = await cart('student', [{ action: 'add', sectionId: s.id }]);
      const b = await cart('student2', [{ action: 'add', sectionId: s.id }]);
      const [ra, rb] = await Promise.all([
        reg.submit(await user('student'), { termId: '2569-1', version: a.cart.version, digest: a.cart.digest }),
        reg.submit(await user('student2'), { termId: '2569-1', version: b.cart.version, digest: b.cart.digest }),
      ]);
      assert.equal(ra.held.length + rb.held.length, 1, 'exactly one holds the seat');
      assert.equal(ra.full.length + rb.full.length, 1);
      const counts = (await db.seatCounts([s.id]))[0];
      assert.equal(counts.held, 1);
      const [loser, winner] = ra.held.length ? [rb, ra] : [ra, rb];
      const loserWho = loser === ra ? 'student' : 'student2';
      await decide('teacher', loser.caseId);
      await decide('registrar', loser.caseId);
      assert.equal(await status(s.id, loserWho), 'waitlisted', 'full at apply time → waitlisted');
      assert.equal((await db.getRegRequest(loser.request.id)).status, 'partly_applied');
      await decide('teacher', winner.caseId, 'return', 'please check');
      assert.equal((await db.getRegRequest(winner.request.id)).status, 'returned');
      assert.equal((await db.seatCounts([s.id]))[0].held, 0, 'a returned case releases its hold');
    });

    await check('registration apply: all or nothing per request — a full section becomes waitlisted or refused while the rest is applied as partly_applied; a rejected or withdrawn request releases its holds', async () => {
      w.regSettings({ waitlist: { enabled: false, max: 30, offerHours: 48 } });
      try {
        const full = await sec('RG106', { seats: 0 });
        const free = await sec('RG107', { seats: 10, schedule: [] });
        const out = await submit('student3', [{ action: 'add', sectionId: full.id }, { action: 'add', sectionId: free.id }]);
        assert.deepEqual(out.full, [full.id]);
        await decide('teacherFar', out.caseId);
        await decide('registrarOut', out.caseId);
        const r = await db.getRegRequest(out.request.id);
        assert.equal(r.status, 'partly_applied');
        assert.deepEqual(r.items.map((x) => [x.sectionId, x.result, x.code]), [[full.id, 'refused', 'section_full'], [free.id, 'applied', null]]);
        assert.equal(await status(full.id, 'student3'), null);
        assert.equal(await status(free.id, 'student3'), 'enrolled');
        const again = await submit('student3', [{ action: 'add', sectionId: (await sec('RG108', { seats: 5, schedule: [] })).id }]);
        assert.equal((await db.listSeatHolds({ requestId: again.request.id })).length, 1);
        await decide('teacherFar', again.caseId, 'reject', 'no');
        assert.equal((await db.getRegRequest(again.request.id)).status, 'rejected');
        assert.equal((await db.listSeatHolds({ requestId: again.request.id })).length, 0);
        const third = await submit('student3', [{ action: 'add', sectionId: (await sec('RG109', { seats: 5, schedule: [] })).id }]);
        await reg.withdraw(await user('student3'), third.request.id);
        assert.equal((await db.getRegRequest(third.request.id)).status, 'withdrawn');
        assert.equal((await db.listSeatHolds({ requestId: third.request.id })).length, 0);
        await refused(reg.withdraw(await user('student3'), third.request.id), 'case_closed', 409);
      } finally {
        w.resetSettings();
      }
    });

    await check('registration holds job: a hold whose request is no longer pending is released', async () => {
      const s = await sec('RG104', { seats: 9 });
      await db.holdSeats({ requestId: 'rr_00000000-0000-4000-8000-000000000000', userId: ids.student3, sectionIds: [s.id] });
      const out = await reg.holdsJob();
      assert.ok(out.released >= 1);
      assert.equal((await db.listSeatHolds({ sectionId: s.id, userId: ids.student3 })).length, 0);
    });

    await check('registration waitlist: join and leave apply at once with history rows; a freed seat is offered to the first student with the seat held; confirming starts the case; an offer not confirmed lapses and the seat passes on', async () => {
      await reg.waitlistJob();
      const s = await sec('RG102', { seats: 1, schedule: [] });
      await db.setEnrollment({ sectionId: s.id, userId: ids.student3, status: 'enrolled', source: 'staff', by: 'check' });
      await refused(reg.join(await user('student'), { sectionId: s.id, join: true }).then(async () => {
        await reg.join(await user('student'), { sectionId: s.id, join: true });
      }), 'already_waitlisted', 409);
      assert.equal((await reg.join(await user('student2'), { sectionId: s.id, join: true })).position, 2);
      assert.equal((await reg.join(await user('student2'), { sectionId: s.id, join: false })).position, null);
      assert.equal(await status(s.id, 'student2'), null);
      assert.equal((await reg.join(await user('student2'), { sectionId: s.id, join: true })).position, 2);
      const hist = await db.listEnrolmentHistory({ userId: ids.student2, sectionId: s.id });
      assert.deepEqual(hist.map((h) => h.action).slice(0, 3), ['waitlist', 'waitlist_left', 'waitlist']);
      assert.equal((await reg.waitlistJob()).offered, 0, 'no free seat, no offer');
      await db.removeEnrollment(s.id, ids.student3);
      const job = await reg.waitlistJob();
      assert.equal(job.offered, 1);
      const offer = (await db.listRegRequests({ userId: ids.student, source: 'waitlist', status: 'pending' }))[0];
      assert.ok(offer && !offer.caseId && offer.createdBy === 'system');
      assert.equal((await db.listSeatHolds({ requestId: offer.id })).length, 1);
      assert.ok(w.mails.some((m) => m.kind === 'letter' && m.to === ids.student && m.text.includes('A seat is offered')));
      assert.equal((await reg.waitlistJob()).offered, 0, 'the held seat is not offered twice');
      const confirmed = await reg.confirm(await user('student'), offer.id);
      assert.ok(confirmed.request.caseId);
      await decide('teacher', confirmed.request.caseId);
      await decide('registrar', confirmed.request.caseId);
      assert.equal(await status(s.id, 'student'), 'enrolled');
      assert.ok((await db.listEnrolmentHistory({ userId: ids.student, sectionId: s.id })).some((h) => h.action === 'promoted'));
      await db.removeEnrollment(s.id, ids.student);
      await reg.waitlistJob();
      const second = (await db.listRegRequests({ userId: ids.student2, source: 'waitlist', status: 'pending' }))[0];
      assert.ok(second);
      await db.saveRegRequest({ ...second, expiresAt: new Date(Date.now() - 1000).toISOString() }, { expectedVersion: second.version });
      await refused(reg.confirm(await user('student2'), second.id), 'offer_lapsed', 409);
      assert.equal((await db.getRegRequest(second.id)).status, 'stale');
      assert.equal(await status(s.id, 'student2'), null, 'a lapsed offer leaves the waitlist');
      assert.equal((await db.listSeatHolds({ requestId: second.id })).length, 0);
    });

    await check('registration waitlist office: staff move a student first, last or remove with a reason; a full waitlist and a switched-off waitlist are refused', async () => {
      const s = await sec('RG103', { seats: 0, schedule: [] });
      await reg.join(await user('student'), { sectionId: s.id, join: true });
      await reg.join(await user('student2'), { sectionId: s.id, join: true });
      const registrar = await user('registrar');
      await refused(reg.move(registrar, s.id, { userId: ids.student2, to: 'first' }), 'invalid_fields', 400);
      const moved = await reg.move(registrar, s.id, { userId: ids.student2, to: 'first', reason: 'priority' });
      assert.equal(moved.items[0].userId, ids.student2);
      await refused(reg.queueView(await user('registrarOut'), s.id), 'not_found', 404);
      const removed = await reg.move(registrar, s.id, { userId: ids.student, to: 'remove', reason: 'left' });
      assert.equal(removed.items.length, 1);
      assert.ok(w.audits.some((a) => a.action === 'waitlist_changed'));
      w.regSettings({ waitlist: { enabled: true, max: 1, offerHours: 48 } });
      await refused(reg.join(await user('student'), { sectionId: s.id, join: true }), 'waitlist_full', 409);
      w.regSettings({ waitlist: { enabled: false, max: 1, offerHours: 48 } });
      await refused(reg.join(await user('student'), { sectionId: s.id, join: true }), 'waitlist_off', 409);
      w.resetSettings();
    });

    await check('registration approvals: steps, required step, notes for return and reject, subject, creator and a decider of another step cannot decide; the live rule drops an advisor who stopped advising; the advisor step is personal (no delegation); a changed subject is refused with 409', async () => {
      const T = require('../../server/lib/approvals/registration');
      const types = await engine.typeList();
      const t = types.find((x) => x.type === 'registration.request');
      assert.deepEqual(t.steps.map((s) => s.id), ['advisor', 'head', 'registrar']);
      assert.equal(t.steps.find((s) => s.id === 'registrar').requireProof, true);
      assert.equal(types.find((x) => x.type === 'registration.import').forceProof, true);
      await refused(engine.saveFlow('registration.request', t.steps.filter((s) => s.id !== 'registrar'), await user('admin')), 'required_steps', 400);
      await refused(engine.saveFlow('registration.request', t.steps.map((s) => (s.id === 'registrar' ? { ...s, onlyIf: 'exceptions' } : s)), await user('admin')), 'required_steps', 400);
      const imp = types.find((x) => x.type === 'registration.import');
      const saved = await engine.saveFlow('registration.import', imp.steps.map((s) => ({ ...s, requireProof: false })), await user('admin'));
      assert.equal(saved.steps[0].requireProof, true, 'forceProof stays after a flow edit');
      await engine.saveFlow('registration.import', null, await user('admin'));
      assert.equal(T.REQUIRED['registration.request'][0], 'registrar');

      const s = await sec('RG108', { seats: 30, schedule: [] });
      const out = await submit('student', [{ action: 'add', sectionId: s.id }]);
      const c0 = await db.getCase(out.caseId);
      await refused(engine.decide(out.caseId, await user('teacher'), { action: 'reject', version: c0.version, note: '' }, { prove: w.prove }), 'invalid_fields', 400);
      await refused(engine.decide(out.caseId, await user('student'), { action: 'approve', version: c0.version }, { prove: w.prove }), 'own_case', 403);
      const def = engine.types.get('registration.request');
      assert.equal(def.personal({ approvers: [{ kind: 'advisor' }] }), true);
      assert.equal(def.personal({ approvers: [{ kind: 'permission', permission: 'registration.approve' }] }), false);
      assert.equal(await def.eligible(c0, await user('teacher2'), { db, step: { stepId: 'advisor' } }), false, 'not the advisor');
      assert.equal(await def.eligible(c0, await user('teacher'), { db, step: { stepId: 'advisor' } }), true);
      await db.setAdvisors([{ userId: ids.student, advisorId: ids.teacher2, confirmed: true }]);
      assert.equal(await def.eligible(c0, await user('teacher'), { db, step: { stepId: 'advisor' } }), false, 'no longer the advisor');
      const inbox = await engine.inbox(await user('teacher'));
      assert.ok(!inbox.items.some((i) => i.id === out.caseId), 'the inbox drops the case');
      await db.setAdvisors([{ userId: ids.student, advisorId: ids.teacher, confirmed: true }]);
      await decide('teacher', out.caseId);
      const c1 = await db.getCase(out.caseId);
      assert.equal(await def.eligible(c1, await user('teacher'), { db, step: { stepId: 'registrar' } }), false, 'the advisor holds no registrar right');
      assert.equal(await def.eligible(c1, await user('registrarOut'), { db, step: { stepId: 'registrar' } }), false, 'out of unit');
      await db.setEnrollment({ sectionId: s.id, userId: ids.student, status: 'waitlisted', source: 'staff', by: 'check' });
      await refused(decide('registrar', out.caseId), 'registration_changed', 409);
      await db.removeEnrollment(s.id, ids.student);
      const paused = await user('registrar');
      const held = w.access.isHeld;
      w.access.isHeld = (u) => Boolean(u) && u.id === paused.id;
      try {
        assert.equal(await def.eligible(c1, paused, { db, step: { stepId: 'registrar' } }), false, 'a paused account decides nothing');
      } finally {
        w.access.isHeld = held;
      }
      await decide('registrar', out.caseId);
      assert.equal(await status(s.id, 'student'), 'enrolled');
    });

    await check('registration on behalf: staff with registration.manage register a student through the same case and never decide it; the admin and out-of-unit staff cannot', async () => {
      const s = await sec('RG109', { seats: 30, schedule: [] });
      const registrar = await user('registrar');
      const out = await reg.behalf(registrar, { studentId: ids.student2, termId: '2569-1', items: [{ action: 'add', sectionId: s.id }] });
      const c = await db.getCase(out.caseId);
      assert.equal(c.createdBy, registrar.id);
      assert.equal(c.subjectUserId, ids.student2);
      await decide('teacher', out.caseId);
      await refused(decide('registrar', out.caseId), 'own_case', 403);
      await decide('registrar2', out.caseId);
      assert.equal(await status(s.id, 'student2'), 'enrolled');
      assert.ok((await db.listEnrolmentHistory({ userId: ids.student2, sectionId: s.id })).some((h) => h.source === 'staff'));
      await refused(reg.behalf(await user('admin'), { studentId: ids.student2, termId: '2569-1', items: [{ action: 'add', sectionId: s.id }] }), 'forbidden', 403);
      await refused(reg.behalf(await user('registrarOut'), { studentId: ids.student2, termId: '2569-1', items: [{ action: 'add', sectionId: s.id }] }), 'not_found', 404);
    });

    await check('registration class codes: section teachers and registration.manage set them; only section members see them; others are refused', async () => {
      const s = await sec('RG101');
      await refused(reg.setClassCode(await user('teacher'), s.id, { classCode: 'abcd12' }), 'not_found', 404);
      await refused(reg.setClassCode(await user('teacher2'), s.id, { classCode: 'a b' }), 'invalid_fields', 400);
      assert.equal((await reg.setClassCode(await user('teacher2'), s.id, { classCode: 'abcd12' })).classCode, 'abcd12');
      const mine = await reg.me(await user('student'), new URLSearchParams('termId=2569-1'));
      assert.equal(mine.enrolled.find((r) => r.sectionId === s.id).classCode, 'abcd12');
      assert.equal(mine.classroomGuide, true);
      const other = await reg.me(await user('student3'), new URLSearchParams('termId=2569-1'));
      assert.ok(!JSON.stringify(other).includes('abcd12'), 'not a member, not shown');
      assert.equal((await reg.setClassCode(await user('registrar'), s.id, { classCode: null })).classCode, null);
      assert.ok(w.audits.some((a) => a.action === 'class_code_changed'));
    });

    await check('registration office: the list is paged and filtered in scope with counts; out of unit is 404; a paused or out-of-scope account sees nothing; the student view adds staff fields', async () => {
      const registrar = await user('registrar');
      const list = await reg.officeList(registrar, new URLSearchParams('termId=2569-1&limit=5'));
      assert.ok(list.total >= 1 && list.items.length <= 5 && typeof list.counts === 'object');
      assert.ok(!list.items.some((i) => i.status === 'draft'));
      assert.ok(!JSON.stringify(list).match(/"letter"|"points"/));
      const far = await reg.officeList(await user('registrarOut'), new URLSearchParams('termId=2569-1'));
      assert.ok(!far.items.some((i) => i.student && [ids.student, ids.student2].includes(i.student.id)), 'other units are not listed');
      await refused(reg.officeList(registrar, new URLSearchParams(`unitId=${w.units.fac2.id}`)), 'not_found', 404);
      await refused(reg.officeList(await user('teacher'), new URLSearchParams('')), 'forbidden', 403);
      await refused(reg.studentView(await user('registrarOut'), ids.student, new URLSearchParams('')), 'not_found', 404);
      const view = await reg.studentView(registrar, ids.student, new URLSearchParams('termId=2569-1'));
      assert.equal(view.student.id, ids.student);
      assert.equal(view.cart, undefined);
      const adv = await reg.studentView(await user('teacher'), ids.student, new URLSearchParams('termId=2569-1'));
      assert.equal(adv.student.id, ids.student, 'the advisor sees the advisee');
    });

    await check('registration import: a file of rows becomes one registration.import case for another holder; on approval each row is applied with its own result and an import history row; out-of-scope rows are refused', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/registration/imports');
      const type = imports.getType('registration-requests');
      await db.saveCourse({ code: 'RG120', name: { en: 'Course RG120', th: 'วิชา RG120' }, credits: 3, creditPattern: '3(3-0-6)', unitId: w.units.dept.id, prerequisites: [], description: {}, active: true });
      const s = await sec('RG120', { seats: 1, schedule: [] });
      const registrar = await user('registrar');
      const ctx = { db, settings: w.settings, access: w.access, user: registrar, state: {} };
      const stu = async (k) => (await user(k)).studentId;
      const row = async (k, action = 'add') => type.parseRow({ student_id: await stu(k), term_id: '2569-1', section_id: s.id, action }, ctx);
      assert.equal((await row('student3')).errors[0].code, 'out_of_scope');
      const a = await row('student');
      const b = await row('student2');
      assert.ok(a.value && b.value);
      assert.equal(type.checkAll([{ line: 2, value: a.value }, { line: 3, value: a.value }], ctx).length, 1, 'duplicates are refused');
      const out = await type.commit([{ line: 2, value: a.value }, { line: 3, value: b.value }], ctx);
      const c = await db.getCase(out.caseId);
      assert.equal(c.type, 'registration.import');
      assert.equal(c.createdBy, registrar.id);
      await refused(decide('registrar', out.caseId), 'own_case', 403);
      await decide('registrar2', out.caseId);
      const r = (await db.listRegRequests({ caseId: out.caseId }))[0];
      assert.equal(r.status, 'partly_applied', 'one seat for two rows');
      assert.deepEqual(r.items.map((x) => x.result).sort(), ['applied', 'waitlisted']);
      const hist = await db.listEnrolmentHistory({ sectionId: s.id });
      assert.ok(hist.some((h) => h.source === 'import' && h.batchId === r.id));
      assert.ok(w.audits.some((x) => x.action === 'registration_import'));
    });

    await check('registration delegation: a delegate never stands in on the advisor step (personal); a permission step may be delegated only between two eligible people', async () => {
      const s = await sec('RG110', { seats: 30, schedule: [] });
      const pre = await sec('GR112', { termId: '2567-1', teachers: ['teacher'] });
      await db.setEnrollment({ sectionId: pre.id, userId: ids.student2, status: 'enrolled', source: 'staff', by: 'check' });
      const out = await submit('student2', [{ action: 'add', sectionId: s.id }]);
      const end = new Date(Date.now() + 5 * DAY).toISOString();
      const canDelegate = (u) => engine.canDelegate(u);
      if (canDelegate(await user('teacher')) && canDelegate(await user('teacher2'))) {
        await engine.delegate(await user('teacher'), { toUserId: ids.teacher2, endsAt: end });
        const inbox = await engine.inbox(await user('teacher2'));
        assert.ok(!inbox.items.some((i) => i.id === out.caseId), 'no stand-in on a personal step');
      }
      await decide('teacher', out.caseId);
      const c = await db.getCase(out.caseId);
      const def = engine.types.get('registration.request');
      assert.equal(await def.eligible(c, await user('teacher'), { db, step: { stepId: 'registrar' } }), false, 'the advisor who decided holds no registrar right');
      await reg.withdraw(await user('student2'), out.request.id);
    });

    await check('registration payloads and mails: case payloads, titles, details and every mail carry ids, codes and counts only — no letter, GPA, score or reason', async () => {
      const cases = (await db.listCases({ limit: 500 })).filter((c) => c.type.startsWith('registration.'));
      assert.ok(cases.length > 3);
      for (const c of cases) {
        const text = JSON.stringify({ payload: c.payload, title: c.title, context: c.context });
        assert.ok(!/"(letter|points|gpa|gpax|score|reason)"/i.test(text), text);
        assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'digest', 'requestId', 'termId']);
      }
      for (const m of w.mails.filter((x) => x.text.includes('registration'))) assert.ok(!/gpax?|"letter"/i.test(m.text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '').replace(/[A-Za-z0-9_-]{12,}/g, '')), m.text);
    });

    await check('registration settings: unknown keys and out-of-range values are refused; defaults come back', async () => {
      const RS = require('../../server/lib/registration/settings');
      assert.deepEqual(RS.settingsOf({ get: () => ({}) }), RS.DEFAULTS);
      assert.throws(() => RS.readSettings({ extra: 1 }), (e) => e.fields.extra === 'unknown_setting');
      assert.throws(() => RS.readSettings({ waitlist: { max: 501 } }), (e) => e.fields['waitlist.max'] === 'invalid');
      assert.throws(() => RS.readSettings({ waitlist: { offerHours: 0 } }), (e) => e.fields['waitlist.offerHours'] === 'invalid');
      assert.throws(() => RS.readSettings({ minCredits: { summer: 10 } }), (e) => e.fields['minCredits.summer'] === 'over_max');
      assert.equal(RS.readSettings({ probationMaxCredits: 12 }).probationMaxCredits, 12);
    });
  } finally {
    if (typeof w.close === 'function') await w.close();
  }
}

function inSteps(db) {
  const kept = {};
  for (const name of ['sendRegRequest', 'closeRegRequest']) {
    kept[name] = db[name];
    db[name] = undefined;
  }
  return () => Object.assign(db, kept);
}

module.exports = { registrationFlowChecks, regWorld, inSteps };
