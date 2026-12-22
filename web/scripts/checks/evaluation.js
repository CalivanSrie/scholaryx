'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const PASSWORD = 'Evaluation-root-1234';

async function evaluationWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, units } = w;
  const roles = await db.listRoles();
  const add = async (id, keys) => {
    const r = roles.find((x) => x.id === id);
    await db.updateRole(id, { permissions: [...new Set([...r.permissions, ...keys])] });
  };
  await add('registrar', ['evaluation.manage']);
  await add('department_head', ['evaluation.view']);
  await add('dean', ['evaluation.view']);
  const { hashPassword } = require('../../server/lib/password');
  const person = async (key, label, roleId, unitId, extra = {}) => {
    const id = `ev${crypto.randomBytes(3).toString('hex')}`;
    w.ids[key] = (await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: unitId, roles: [{ roleId, scopeUnitId: unitId }], ...extra })).id;
  };
  await person('rootOfficer', 'Evaluation Root Officer', 'registrar', units.top.id, { passwordHash: await hashPassword(PASSWORD) });
  await person('headFar', 'Evaluation Head Far', 'department_head', units.dept2.id);
  for (const k of ['student4', 'student5', 'student6', 'student7', 'student8']) await person(k, `Evaluation ${k}`, 'student', units.dept.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  let offset = 0;
  const clock = { add: (ms) => { offset += ms; }, set: (ms) => { offset = ms - Date.now(); }, reset: () => { offset = 0; }, now: () => Date.now() + offset };
  const routes = [];
  const ctx = { ...w.ctx, auth: { listSessions: () => [] }, jobs: null };
  const x = require('../../server/lib/evaluation').forCtx(ctx);
  x.clock = clock.now;
  require('../../server/api/evaluation').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((r2) => r2.method === method && r2.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200, setHeader() {}, getHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: { get: (k) => (query[k] === undefined ? null : String(query[k])) } });
      return { out, status: res.statusCode };
    } catch (err) {
      return { err, status: err.status };
    }
  };
  const day = (n) => require('../../server/lib/evaluation/rules').addDays(x.today(), n);
  const prove = async () => {};
  const draft = async (who, extra = {}) => (await x.createRound(await w.user(who), { termId: '2569-1', unitId: units.dept.id, formKey: 'standard', opensOn: day(2), closesOn: day(10), ...extra })).round;
  const submit = async (who, id) => {
    const u = await w.user(who);
    const v = await x.roundView(u, id);
    return x.submitRound(u, id, { version: v.round.version, digest: v.digest }, { prove });
  };
  const approveAs = async (who, caseId) => w.decide(who, caseId, 'approve');
  const openRound = async (round) => {
    const r = await db.getEvaluationRound(round.id);
    clock.set(Date.parse(r.opensAt) + HOUR);
    return r;
  };
  const answers = (v = 4) => Object.fromEntries(['preparation', 'clarity', 'materials', 'fairness', 'feedback', 'punctuality', 'respect', 'questions', 'class_time', 'overall'].map((k) => [k, v]));
  const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
  return { ...w, x, clock, call, routeCtx: ctx, day, prove, draft, submit, approveAs, openRound, answers, q };
}

async function evaluationChecks({ check, root }) {
  const w = await evaluationWorld(root);
  const { x, db, ids, user, refused, section, audits, clock, call, day, prove, draft, submit, approveAs, openRound, answers, q, units } = w;
  try {
    const s1 = await section('EX101', { students: ['student', 'student2', 'student3', 'student4', 'student5', 'student6'], teachers: ['teacher'] });
    const s2 = await section('EX102', { students: ['student', 'student7'], teachers: ['teacher2'] });
    const s3 = await section('EX103', { students: ['student'], teachers: [] });
    const s4 = await section('EX104', { students: ['student8'], teachers: ['teacher'] });
    await db.setEnrollment({ sectionId: s4.id, userId: ids.student2, status: 'audit', source: 'staff', by: 'check' });

    await check('evaluation settings: defaults, limits and unknown keys refused; only evaluation.manage at the root unit with proof; the admin and a faculty officer get 403', async () => {
      assert.deepEqual(x.config(), { minResponses: 5, allowComments: true, remindDaysBefore: 3 });
      const root2 = await user('rootOfficer');
      assert.equal((await call('GET', '/api/evaluation/settings', { user: await user('officer') })).status, 403);
      assert.equal((await call('GET', '/api/evaluation/settings', { user: await user('admin') })).status, 403);
      assert.equal((await call('POST', '/api/evaluation/settings', { user: await user('admin'), body: { minResponses: 3 } })).status, 403);
      const bad = await call('POST', '/api/evaluation/settings', { user: root2, body: { minResponses: 2, remindDaysBefore: 15, extra: 1, password: PASSWORD } });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.err.fields, { minResponses: 'invalid', remindDaysBefore: 'invalid', extra: 'unknown_setting' });
      assert.equal((await call('POST', '/api/evaluation/settings', { user: root2, body: { minResponses: 3 } })).err.code, 'proof_needed');
      const ok = await call('POST', '/api/evaluation/settings', { user: root2, body: { minResponses: 3, allowComments: true, remindDaysBefore: 2, password: PASSWORD } });
      assert.equal(ok.status, 200, JSON.stringify(ok.err && ok.err.code));
      assert.deepEqual(x.config(), { minResponses: 3, allowComments: true, remindDaysBefore: 2 });
      assert.ok(audits.some((a) => a.action === 'evaluation_settings_changed' && a.name === 'minResponses=3 allowComments=true remindDaysBefore=2'));
      const demo = fs.readFileSync(path.join(root, 'server', 'lib', 'demo-guard.js'), 'utf8');
      assert.ok(demo.includes('[ANY, /^\\/api\\/evaluation\\/settings$/]'));
    });

    await check('evaluation forms: the standard form is seeded once with ten scale questions and one comment; edits need the root unit, proof and a valid form; at most one comment, never required', async () => {
      const list = (await x.listForms(await user('officer'))).items;
      const std = list.find((f) => f.key === 'standard');
      assert.equal(std.questions.filter((qq) => qq.kind === 'scale').length, 10);
      assert.equal(std.questions.filter((qq) => qq.kind === 'comment').length, 1);
      assert.equal(std.name.th, 'แบบประเมินการสอนมาตรฐาน');
      assert.equal(w.settings.getOverrides().evaluationSetup, true);
      await db.saveEvaluationForm({ ...std, active: false }, { expectedVersion: std.version });
      await x.seed();
      assert.equal((await db.getEvaluationForm('standard')).active, false, 'never seeded again');
      await db.saveEvaluationForm({ ...(await db.getEvaluationForm('standard')), active: true }, { expectedVersion: std.version + 1 });
      await refused(x.saveForm(await user('officer'), 'short', { version: 0 }, { prove }), 'forbidden', 403);
      await refused(x.saveForm(await user('admin'), 'short', { version: 0 }, { prove }), 'not_found', 404);
      const root2 = await user('rootOfficer');
      const body = (extra = {}) => ({ version: 0, name: { en: 'Short form', th: 'แบบสั้น' }, questions: [{ key: 'overall', kind: 'scale', text: { en: 'Overall', th: 'โดยรวม' } }], ...extra });
      const fields = async (b, key = 'short') => (await refused(x.saveForm(root2, key, b, { prove }), 'invalid_fields', 400)).fields;
      assert.equal((await fields(body({ questions: [{ key: 'a', kind: 'comment', text: { en: 'a' } }, { key: 'b', kind: 'comment', text: { en: 'b' } }] }))).questions, 'scale_required');
      assert.equal((await fields(body({ questions: [{ key: 'a', kind: 'scale', text: { en: 'a' } }, { key: 'b', kind: 'comment', text: { en: 'b' } }, { key: 'c', kind: 'comment', text: { en: 'c' } }] }))).questions, 'one_comment_only');
      assert.equal((await fields(body({ questions: [{ key: 'a', kind: 'scale', text: { en: 'a' } }, { key: 'b', kind: 'comment', text: { en: 'b' }, required: true }] })))['questions.1.required'], 'comment_not_required');
      assert.equal((await fields(body(), 'Bad-Key')).key, 'invalid');
      assert.equal((await fields(body({ extra: 1 }))).extra, 'unknown_setting');
      const made = (await x.saveForm(root2, 'short', body(), { prove })).form;
      assert.equal(made.version, 1);
      await refused(x.saveForm(root2, 'short', body(), { prove }), 'form_changed', 409);
      assert.ok(audits.some((a) => a.action === 'evaluation_form_changed' && a.name === 'short v1: 1'));
    });

    let round;
    await check('evaluation rounds: drafts never open today or earlier, close after opening and within 60 days; unknown keys refused; out of scope 404; the admin holds no right', async () => {
      const officer = await user('officer');
      const base = { termId: '2569-1', unitId: units.dept.id, formKey: 'standard', opensOn: day(2), closesOn: day(10) };
      const fields = async (b) => (await refused(x.createRound(officer, { ...base, ...b }), 'invalid_fields', 400)).fields;
      assert.equal((await fields({ opensOn: day(0) })).opensOn, 'invalid');
      assert.equal((await fields({ opensOn: day(-5), closesOn: day(5) })).opensOn, 'invalid');
      assert.equal((await fields({ closesOn: day(2) })).closesOn, 'invalid');
      assert.equal((await fields({ closesOn: day(63) })).closesOn, 'invalid');
      assert.equal((await fields({ formKey: 'nope' })).formKey, 'invalid');
      assert.equal((await fields({ status: 'published' })).status, 'unknown_setting');
      await refused(x.createRound(await user('officerFar'), base), 'not_found', 404);
      await refused(x.createRound(await user('admin'), base), 'not_found', 404);
      await refused(x.createRound(await user('teacher'), base), 'not_found', 404);
      round = await draft('officer', { exemptSectionIds: [] });
      assert.equal(round.status, 'draft');
      assert.equal(Date.parse(round.closesAt) - Date.parse(round.opensAt), 9 * DAY);
      await refused(x.roundView(await user('officerFar'), round.id), 'not_found', 404);
      const listed = await x.listRounds(officer, q({ termId: '2569-1' }));
      assert.ok(listed.items.some((r) => r.id === round.id));
      assert.equal((await x.listRounds(await user('officerFar'), q({ termId: '2569-1' }))).items.length, 0);
      await refused(x.listRounds(await user('head'), q()), 'forbidden', 403);
    });

    let caseId;
    await check('evaluation approval: submit checks the digest and proof; the payload has ids and counts only; the creator and an editor cannot approve; another manager can while holding the right', async () => {
      const officer = await user('officer');
      const v = await x.roundView(officer, round.id);
      assert.equal(v.targetCount, 3, 'sections with a teacher only');
      await refused(x.submitRound(officer, round.id, { version: v.round.version, digest: 'x' }, { prove }), 'round_changed', 409);
      let proved = 0;
      const out = await x.submitRound(officer, round.id, { version: v.round.version, digest: v.digest }, { prove: async () => { proved += 1; } });
      assert.equal(proved, 1);
      caseId = out.caseId;
      assert.equal(out.round.status, 'pending');
      const c = await db.getCase(caseId);
      assert.deepEqual(Object.keys(c.payload).sort(), ['count', 'digest', 'roundId', 'termId']);
      assert.equal(c.payload.count, 3);
      assert.ok(audits.some((a) => a.action === 'evaluation_round_submitted' && a.name === `${round.id} 2569-1: 3`));
      assert.equal(await w.eligible('officer', caseId), false, 'the creator');
      assert.equal(await w.eligible('approver', caseId), true);
      assert.equal(await w.eligible('officerFar', caseId), false, 'out of unit');
      assert.equal(await w.eligible('admin', caseId), false);
      await refused(x.updateRound(await user('officerFar'), round.id, { version: 1 }), 'not_found', 404);
      const r = await db.getEvaluationRound(round.id);
      await db.saveEvaluationRound({ ...r, editors: [...r.editors, ids.approver] }, { expectedVersion: r.version });
      assert.equal(await w.eligible('approver', caseId), false, 'an editor');
      const back = await db.getEvaluationRound(round.id);
      await db.saveEvaluationRound({ ...back, editors: [ids.officer] }, { expectedVersion: back.version });
      w.access.useHolds((u) => (u && u.id === ids.approver ? Date.now() + HOUR : 0));
      try {
        assert.equal(await w.eligible('approver', caseId), false, 'a paused approver');
      } finally {
        w.access.useHolds(() => 0);
      }
    });

    await check('evaluation approval: a flow without the approve step is refused; a round changed after submit is refused at approval with 409', async () => {
      const def = require('../../server/lib/workflow').types.get('evaluation.round');
      assert.deepEqual(def.requiredSteps, ['approve']);
      assert.equal(def.forceProof, true);
      await refused(w.engine.saveFlow('evaluation.round', [{ ...def.defaultSteps[0], id: 'other' }], await user('admin')), 'required_steps', 400);
      const s5 = await section('EX105', { students: ['student'], teachers: ['teacher2'] });
      await refused(approveAs('approver', caseId), 'evaluation_round_changed', 409);
      await db.saveSection({ ...s5, teacherIds: [] });
      await approveAs('approver', caseId);
      const r = await db.getEvaluationRound(round.id);
      assert.equal(r.status, 'published');
      assert.equal(r.sectionCount, 3);
      const tallies = await db.listEvaluationTallies({ roundId: round.id });
      assert.deepEqual(tallies.map((t) => t.sectionId).sort(), [s1.id, s2.id, s4.id].sort());
      assert.ok(tallies.every((t) => t.n === 0 && !t.closed));
      assert.ok(!tallies.some((t) => t.sectionId === s3.id), 'no teacher, no tally');
      assert.ok(audits.some((a) => a.action === 'evaluation_round_published'));
    });

    await check('evaluation rounds: an overlapping round is refused at submit and at approval; extend moves the close later only; cancel only before opening and removes the tallies', async () => {
      const officer = await user('officer');
      const second = await draft('officer', { unitId: units.fac.id });
      const v = await x.roundView(officer, second.id);
      await refused(x.submitRound(officer, second.id, { version: v.round.version, digest: v.digest }, { prove }), 'round_overlap', 409);
      const dept3 = await db.createOrgUnit({ id: require('../../server/lib/org').newUnitId(), kind: 'department', parentId: units.fac.id, code: 'ev-dept3', name: { en: 'ev-dept3', th: 'ev-dept3' }, subtype: '', siteCode: '', active: true, sort: 9 });
      await w.access.reload(db);
      await db.saveCourse({ code: 'EX106', name: { en: 'Course EX106', th: 'วิชา EX106' }, credits: 3, creditPattern: '3(3-0-6)', unitId: dept3.id, prerequisites: [], description: {}, active: true });
      const far = await section('EX106', { students: ['far'], teachers: ['teacher2'], unitId: dept3.id });
      const r = await db.getEvaluationRound(round.id);
      await refused(x.extendRound(officer, round.id, { closesOn: day(9) }, { prove }), 'invalid_fields', 400);
      await refused(x.extendRound(officer, round.id, { closesOn: R2(r.opensOn, 61) }, { prove }), 'invalid_fields', 400);
      const ext = (await x.extendRound(officer, round.id, { closesOn: day(12) }, { prove })).round;
      assert.equal(ext.closesOn, day(12));
      assert.ok(audits.some((a) => a.action === 'evaluation_round_extended'));
      const temp = await draft('officer', { unitId: dept3.id, opensOn: day(3), closesOn: day(6) });
      const sub = await submit('officer', temp.id);
      await approveAs('approver', sub.caseId);
      assert.equal((await db.getEvaluationRound(temp.id)).status, 'published');
      assert.deepEqual((await db.listEvaluationTallies({ roundId: temp.id })).map((t) => t.sectionId), [far.id]);
      const cancelled = (await x.cancelRound(officer, temp.id, {}, { prove })).round;
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(await db.countEvaluationTallies({ roundId: temp.id }), 0);
      assert.ok(audits.some((a) => a.action === 'evaluation_round_cancelled'));
      const clash = await draft('officer', { unitId: dept3.id, opensOn: day(3), closesOn: day(6) });
      const sub2 = await submit('officer', clash.id);
      const blocker = await db.saveEvaluationRound({ ...(await db.getEvaluationRound(clash.id)), id: undefined, status: 'pending', caseId: null, createdBy: ids.approver }, { expectedVersion: 0 });
      await db.publishEvaluationRound({ roundId: blocker.id, expectedVersion: blocker.version, unitIds: [], sectionIds: [far.id], at: new Date().toISOString() });
      await approveAs('approver', sub2.caseId);
      const after = await db.getEvaluationRound(clash.id);
      assert.deepEqual([after.status, after.note], ['returned', 'round_overlap']);
      assert.equal(await db.countEvaluationTallies({ roundId: clash.id }), 0);
      const b = await db.getEvaluationRound(blocker.id);
      await db.cancelEvaluationRound({ roundId: b.id, expectedVersion: b.version, at: new Date().toISOString() });
      await openRound(round);
      await refused(x.cancelRound(officer, round.id, {}, { prove }), 'already_open', 409);
      clock.reset();
    });

    await check('evaluation answers: before opening not_open; open: the form, required answers, values 1 to 5 and a short comment; one answer set per section; others, audit enrolment and teachers get 404', async () => {
      const student = await user('student');
      await refused(x.formFor(student, s1.id, q({ roundId: round.id })), 'not_open', 409);
      await openRound(round);
      const form = await x.formFor(student, s1.id, q({ roundId: round.id }));
      assert.equal(form.counted, true);
      assert.equal(form.allowComments, true);
      assert.equal(form.form.questions.length, 11);
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: { overall: 5 } }), 'answers_required', 400);
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: { ...answers(), overall: 6 } }), 'invalid_fields', 400);
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: { ...answers(), nope: 3 } }), 'invalid_fields', 400);
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: answers(), comment: 'x'.repeat(1001) }), 'invalid_fields', 400);
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: answers(), extra: 1 }), 'invalid_fields', 400);
      const r = await call('POST', `/api/evaluation/me/${encodeURIComponent(s1.id)}`, { user: student, body: { roundId: round.id, answers: answers(5), comment: 'Clear lectures' } });
      assert.equal(r.status, 201, JSON.stringify(r.err && r.err.code));
      assert.deepEqual(r.out, { done: true, counted: true });
      await refused(x.answer(student, s1.id, { roundId: round.id, answers: answers() }), 'already_done', 409);
      await refused(x.formFor(student, s1.id, q({ roundId: round.id })), 'already_done', 409);
      await refused(x.answer(await user('student7'), s1.id, { roundId: round.id, answers: answers() }), 'not_found', 404);
      await refused(x.answer(await user('student2'), s4.id, { roundId: round.id, answers: answers() }), 'not_found', 404);
      await refused(x.answer(await user('teacher'), s1.id, { roundId: round.id, answers: answers() }), 'not_found', 404);
      await refused(x.answer(await user('admin'), s1.id, { roundId: round.id, answers: answers() }), 'not_found', 404);
      const me = await x.me(student, q());
      const row = me.items.find((i) => i.sectionId === s1.id);
      assert.deepEqual([row.state, row.done, row.gradeLocked], ['open', true, false]);
      const other = me.items.find((i) => i.sectionId === s2.id);
      assert.deepEqual([other.state, other.done, other.gradeLocked], ['open', false, true]);
      assert.deepEqual(other.teachers, ['Exam Teacher Two']);
      assert.ok(!JSON.stringify(me).includes('"answers"'), 'answers are never echoed');
    });

    await check('evaluation progress: during the window only unit rates for evaluation.manage; teachers see the state without counts; per-section counts only after close', async () => {
      const officer = await user('officer');
      const p = await x.progress(officer, round.id, q());
      assert.equal(p.by, 'unit');
      assert.deepEqual(p.items.map((i) => Object.keys(i).sort()), [['done', 'eligible', 'unitCode', 'unitId', 'unitName']]);
      assert.equal(p.items[0].done, 1);
      assert.equal(p.items[0].eligible, 9);
      await refused(x.progress(await user('head'), round.id, q()), 'not_found', 404);
      await refused(x.progress(await user('teacher'), round.id, q()), 'not_found', 404);
      const t = await x.teaching(await user('teacher'), q({ termId: '2569-1' }));
      const item = t.items.find((i) => i.sectionId === s1.id);
      assert.deepEqual([item.state, item.released, item.reason, item.n], ['open', false, 'open', null]);
      await refused(x.teachingResult(await user('teacher'), s1.id, q({ roundId: round.id })), 'not_found', 404);
      const sessionTeacher = await x.session(await user('teacher'));
      assert.deepEqual(sessionTeacher, { own: false, teaching: true, office: false });
      assert.deepEqual(await x.session(await user('student')), { own: true, teaching: false, office: false });
      assert.deepEqual(await x.session(await user('head')), { own: false, teaching: false, office: true });
      assert.deepEqual(await x.session(await user('admin')), { own: false, teaching: false, office: false });
    });

    await check('evaluation notices: students are told when the round opens and before it closes with counts only; nothing names an answer', async () => {
      const r = await db.getEvaluationRound(round.id);
      const student2 = await user('student2');
      const opened = await x.noticesFor(student2, Date.parse(r.opensAt) - HOUR);
      assert.ok(opened.some((n) => n.kind === 'evaluation_open' && n.href === '/evaluation' && n.title.en.includes('1 course')));
      clock.set(Date.parse(r.closesAt) - 2 * DAY + HOUR);
      const closing = await x.noticesFor(student2, Date.parse(r.closesAt) - 3 * DAY);
      assert.ok(closing.some((n) => n.kind === 'evaluation_closing'));
      const sources = w.routeCtx.noticeSources || [];
      assert.ok(sources.length >= 1);
      assert.ok(!JSON.stringify(closing).includes('Clear lectures'));
    });

    await check('evaluation answers: more students answer; a late answer only marks done and unlocks; the close job snapshots the teachers; a teacher added later sees nothing', async () => {
      for (const k of ['student2', 'student3']) await x.answer(await user(k), s1.id, { roundId: round.id, answers: answers(3), comment: `Note from ${k === 'student2' ? 'B' : 'C'}` });
      const r = await db.getEvaluationRound(round.id);
      clock.set(Date.parse(r.closesAt) + HOUR);
      const late = await x.formFor(await user('student4'), s1.id, q({ roundId: round.id }));
      assert.equal(late.counted, false);
      const before = await db.getEvaluationTally(round.id, s1.id);
      assert.deepEqual(await x.answer(await user('student4'), s1.id, { roundId: round.id, answers: answers(1), comment: 'late words' }), { done: true, counted: false });
      const afterLate = await db.getEvaluationTally(round.id, s1.id);
      assert.deepEqual([afterLate.n, afterLate.answers, afterLate.comments.length], [before.n, before.answers, before.comments.length]);
      assert.ok(!JSON.stringify(afterLate).includes('late words'));
      const me = await x.me(await user('student5'), q());
      assert.equal(me.items.find((i) => i.sectionId === s1.id).state, 'late');
      assert.deepEqual(await x.closeDue(), { closed: 1 });
      const closed = await db.getEvaluationTally(round.id, s1.id);
      assert.deepEqual([closed.closed, closed.teacherIds, closed.enrolled], [true, [ids.teacher], 6]);
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher, ids.teacher2] });
      const t2 = await x.teaching(await user('teacher2'), q({ termId: '2569-1' }));
      assert.ok(!t2.items.some((i) => i.sectionId === s1.id), 'added after close');
      await db.saveSection({ ...(await db.getSection(s1.id)), teacherIds: [ids.teacher2] });
      const t1 = await x.teaching(await user('teacher'), q({ termId: '2569-1' }));
      assert.ok(t1.items.some((i) => i.sectionId === s1.id && i.state === 'closed' && i.n === 3), 'the snapshot keeps the teacher');
    });

    await check('evaluation results: released only after close, with the grade sheet published (grades on) and at least the minimum; below the minimum nothing at all; evaluation.view by unit', async () => {
      const teacher = await user('teacher');
      const notPublished = await refused(x.teachingResult(teacher, s1.id, q({ roundId: round.id })), 'not_released', 404);
      assert.equal(notPublished.extra.reason, 'grades_not_published');
      await db.saveGradeSheet({ sectionId: s1.id, termId: '2569-1', courseCode: 'EX101', unitId: units.dept.id, status: 'published', publishedAt: new Date().toISOString(), components: [], cutoffs: [] }, { expectedVersion: 0 })
        .catch(async () => db.saveGradeSheet({ ...(await db.getGradeSheet(s1.id)), status: 'published', publishedAt: new Date().toISOString() }, { expectedVersion: (await db.getGradeSheet(s1.id)).version }));
      const out = (await x.teachingResult(teacher, s1.id, q({ roundId: round.id }))).result;
      assert.deepEqual([out.n, out.enrolled, out.minResponses], [3, 6, 3]);
      const overall = out.questions.find((qq) => qq.key === 'overall');
      assert.deepEqual(overall.counts, [0, 0, 2, 0, 1]);
      assert.equal(overall.mean, 3.66);
      assert.deepEqual(out.comments.slice().sort(), ['Clear lectures', 'Note from B', 'Note from C']);
      const head = await user('head');
      const viaHead = (await x.resultFor(head, round.id, s1.id)).result;
      assert.deepEqual(viaHead, out);
      await refused(x.resultFor(await user('headFar'), round.id, s1.id), 'not_found', 404);
      await refused(x.resultFor(await user('officer'), round.id, s1.id), 'forbidden', 403);
      await refused(x.resultFor(await user('admin'), round.id, s1.id), 'not_found', 404);
      const s2r = await refused(x.resultFor(head, round.id, s2.id), 'not_released', 404);
      assert.equal(s2r.extra.reason, 'grades_not_published');
      await db.saveGradeSheet({ sectionId: s2.id, termId: '2569-1', courseCode: 'EX102', unitId: units.dept.id, status: 'published', publishedAt: new Date().toISOString(), components: [], cutoffs: [] }, { expectedVersion: 0 });
      const few = await refused(x.resultFor(head, round.id, s2.id), 'not_released', 404);
      assert.deepEqual(Object.keys(few.extra), ['reason']);
      assert.equal(few.extra.reason, 'too_few');
      const list = await x.results(head, q({ termId: '2569-1' }));
      assert.deepEqual(list.items.map((i) => i.sectionId), [s1.id]);
      assert.equal(list.total, 1);
      assert.deepEqual([list.combined.sections, list.combined.n], [1, 3]);
      w.off.add('grades');
      try {
        assert.equal((await x.results(head, q({ termId: '2569-1' }))).total, 1, 'grades off: no sheet needed, still the minimum');
      } finally {
        w.off.delete('grades');
      }
      const p = await x.progress(await user('officer'), round.id, q());
      assert.equal(p.by, 'section');
      const notices = await x.noticesFor(teacher, Date.now() - DAY);
      assert.ok(notices.some((n) => n.kind === 'evaluation_results' && n.title.en.endsWith('EX101')));
      assert.ok(!JSON.stringify(notices).includes('Clear lectures'));
    });

    await check('evaluation: off = gone — every route 404, notices empty, the session key gone; data stays and comes back; the admin gets 403/404 on every write; answers are rate limited', async () => {
      const n = await db.countEvaluationTallies({ roundId: round.id });
      w.off.add('evaluation');
      try {
        assert.equal(x.on(), false);
        for (const [m, u] of [['GET', '/api/evaluation/me'], ['GET', '/api/evaluation/teaching'], ['GET', '/api/evaluation/results'], ['GET', '/api/evaluation/settings'], ['GET', '/api/evaluation/forms'], ['GET', '/api/evaluation/rounds']]) {
          assert.equal((await call(m, u, { user: await user('rootOfficer') })).status, 404, u);
        }
        for (const fn of w.routeCtx.noticeSources || []) assert.deepEqual(await fn(await user('student2'), Date.now() - 30 * DAY), []);
        const authSrc = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
        assert.ok(authSrc.includes("features.on('evaluation') && evaluation(ctx).on()"));
      } finally {
        w.off.delete('evaluation');
      }
      assert.equal(await db.countEvaluationTallies({ roundId: round.id }), n);
      const admin = await user('admin');
      for (const [m, u, b] of [['POST', '/api/evaluation/rounds', {}], ['PUT', `/api/evaluation/rounds/${round.id}`, {}], ['POST', `/api/evaluation/rounds/${round.id}/submit`, {}],
        ['POST', `/api/evaluation/rounds/${round.id}/cancel`, {}], ['POST', `/api/evaluation/rounds/${round.id}/extend`, {}], ['POST', '/api/evaluation/forms/standard', {}], ['POST', '/api/evaluation/settings', {}],
        ['POST', `/api/evaluation/me/${encodeURIComponent(s1.id)}`, { roundId: round.id, answers: answers() }]]) {
        const r = await call(m, u, { user: admin, body: b });
        assert.ok([403, 404].includes(r.status), `${m} ${u} ${r.status}`);
      }
      const student = await user('student6');
      let last;
      for (let i = 0; i < 31; i += 1) last = await call('POST', `/api/evaluation/me/${encodeURIComponent(s2.id)}`, { user: student, body: { roundId: round.id, answers: {} } });
      assert.equal(last.status, 429);
    });

    await check('evaluation pages: no innerHTML anywhere; both languages carry every evaluation key; settings and forms send the password; menu rows follow the session', async () => {
      for (const f of ['evaluation.js', 'evaluation-form.js', 'evaluation-results.js', 'evaluation-office.js', 'evaluation-office-forms.js', 'evaluation-office-rounds.js']) {
        const src = fs.readFileSync(path.join(root, 'public', 'js', 'pages', f), 'utf8');
        assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src), f);
      }
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const ek = Object.keys(en).filter((k) => k.startsWith('evaluation.'));
      assert.ok(ek.length > 60);
      assert.deepEqual(ek.slice().sort(), Object.keys(th).filter((k) => k.startsWith('evaluation.')).sort());
      for (const a of ['evaluation_settings_changed', 'evaluation_form_changed', 'evaluation_round_submitted', 'evaluation_round_published', 'evaluation_round_extended', 'evaluation_round_cancelled']) {
        assert.ok(en[`admin.audit.${a}`] && th[`admin.audit.${a}`], a);
      }
      for (const k of [1, 2, 3, 4, 5]) assert.ok(en[`evaluation.scale.${k}`] && th[`evaluation.scale.${k}`]);
      const office = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'evaluation-office.js'), 'utf8') + fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'evaluation-office-forms.js'), 'utf8');
      assert.ok(office.includes('withProof'));
      const menu = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.ok(/id: 'evaluation', href: '\/evaluation', icon: 'form'.*me\.evaluation\.own \|\| me\.evaluation\.teaching/.test(menu));
      assert.ok(/id: 'evaluation-office', href: '\/evaluation-office', icon: 'clipboard'.*me\.evaluation\.office/.test(menu));
      const order = ['attendance', 'assignments', 'evaluation', 'evaluation-office'].map((id) => menu.indexOf(`{ id: '${id}'`));
      assert.deepEqual(order.slice().sort((a, b) => a - b), order);
    });
  } finally {
    clock.reset();
    w.cleanup();
  }
}

function R2(date, n) {
  return require('../../server/lib/evaluation/rules').addDays(date, n);
}

module.exports = { evaluationChecks, evaluationWorld, PASSWORD };
