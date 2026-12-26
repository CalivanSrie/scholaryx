'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const idem = () => crypto.randomUUID();

async function scholarshipWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  await db.updateUser(ids.student, { advisorRecords: null });
  for (const [id, perms] of [['sch_manage', ['scholarships.manage']], ['sch_review', ['scholarships.review']], ['sch_award', ['scholarships.award']]]) {
    await db.createRole({ id, name: { en: id, th: id }, permissions: perms, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  }
  const person = async (label, roles, home, role = 'staff') => (await db.createUser({
    studentId: `sc${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: 'x', role, orgUnitId: home, roles,
  })).id;
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  ids.mgr = await person('Scholarship Manager', [at('sch_manage', units.fac.id)], units.fac.id);
  ids.mgrFar = await person('Scholarship Manager Far', [at('sch_manage', units.fac2.id)], units.fac2.id);
  ids.mgrRoot = await person('Scholarship Manager Root', [at('sch_manage', units.top.id)], units.top.id);
  ids.rev1 = await person('Committee One', [at('sch_review', units.fac.id)], units.fac.id);
  ids.rev2 = await person('Committee Two', [at('sch_review', units.fac.id)], units.fac.id);
  ids.rev3 = await person('Committee Three', [at('sch_review', units.fac.id)], units.fac.id);
  ids.revFar = await person('Committee Far', [at('sch_review', units.fac2.id)], units.fac2.id);
  ids.fin = await person('Finance One', [at('sch_award', units.fac.id)], units.fac.id);
  ids.finFar = await person('Finance Far', [at('sch_award', units.fac2.id)], units.fac2.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const x = w.flows.scholarships;
  const years = new Map();
  x.admitYearOf = async (u) => (u && years.has(u.id) ? years.get(u.id) : null);
  const routes = [];
  const ctx = { ...w.ctx, auth: {}, jobs: null };
  require('../../server/api/scholarships').register((method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, handler });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { statusCode: 200, setHeader() {}, writeHead() {}, end() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: res.statusCode };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const newCall = async (over = {}, who = 'mgr') => (await x.createCall(await w.user(who), {
    unitId: units.fac.id, code: `SC${crypto.randomBytes(3).toString('hex').toUpperCase()}`, name: { en: 'Merit scholarship', th: 'ทุนเรียนดี' }, sponsor: 'Alumni', kind: 'grant',
    amountSatang: 500000, awards: 5, opensOn: w.isoDay(-2), closesOn: w.isoDay(30), committeeIds: [ids.rev1, ids.rev2], minReviews: 2, idemKey: idem(), ...over,
  })).call;
  const open = async (over = {}) => {
    const c = await newCall(over);
    return (await x.callAction(await w.user('mgr'), c.id, 'publish', { version: c.version })).call;
  };
  const files = require('../lib/test-files');
  const draft = async (who, c, extra = {}) => (await x.createApplication(await w.user(who), { callId: c.id, idemKey: idem(), ...extra })).application;
  const submitted = async (who, c, extra = {}) => {
    const a = await draft(who, c, extra);
    return (await x.submit(await w.user(who), a.id, { version: a.version })).application;
  };
  const caseOf = async (applicationId) => db.getCase((await db.getScholarshipApplication(applicationId)).caseId);
  const score = async (who, applicationId, value, note = '') => {
    const a = await db.getScholarshipApplication(applicationId);
    return x.review(await w.user(who), applicationId, { version: a.version, score: value, note });
  };
  const sink = { grants: [], withdrawals: [], credits: new Map() };
  sink.use = () => require('../../server/lib/fee-credits').useCreditSink({
    grant: async (c, args) => {
      if (!sink.credits.has(args.idemKey)) {
        sink.grants.push(args);
        sink.credits.set(args.idemKey, { creditId: `fc_${crypto.randomUUID()}`, status: 'applied', appliedSatang: args.amountSatang });
      }
      return sink.credits.get(args.idemKey);
    },
    withdraw: async (c, args) => {
      const cur = sink.credits.get(args.idemKey);
      if (!cur) return null;
      if (cur.status !== 'withdrawn') sink.withdrawals.push(args);
      cur.status = 'withdrawn';
      return { creditId: cur.creditId, status: 'withdrawn' };
    },
    status: async (c, key) => sink.credits.get(key) || null,
  });
  sink.drop = () => require('../../server/lib/fee-credits').dropCreditSink();
  return { ...w, x, years, call, newCall, open, files, draft, submitted, caseOf, score, sink, routeCtx: ctx };
}

async function scholarshipsChecks({ check, root }) {
  const w = await scholarshipWorld(root);
  const { x, db, ids, user, refused, units, decide, eligible, audits, call, newCall, open, files, draft, submitted, caseOf, score, sink, years } = w;
  const MARK = 'STATEMENT-MARKER-5519 family income story';
  const NOTE = 'NOTE-MARKER-8842 private committee view';
  const logs = [];
  const keepLog = { warn: (...a) => logs.push(a.join(' ')), log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  x.log = keepLog;
  try {
    await check('scholarships: settings — integers in range, statement a boolean, unknown keys refused', async () => {
      assert.deepEqual(x.readSettings({ maxOpen: 2, statement: false }), { maxOpen: 2, statement: false, minReviews: 2, declineDays: 14 });
      await refused(Promise.resolve().then(() => x.readSettings({ maxOpen: 11 })), 'invalid_fields', 400);
      await refused(Promise.resolve().then(() => x.readSettings({ statement: 'yes' })), 'invalid_fields', 400);
      await refused(Promise.resolve().then(() => x.readSettings({ colour: 1 })), 'invalid_fields', 400);
      const r = await call('POST', '/api/scholarships/settings', { user: await user('mgr'), body: { maxOpen: 2, password: 'x' } });
      assert.equal(r.status, 403);
      const a = await call('GET', '/api/scholarships/settings', { user: await user('admin') });
      assert.equal(a.status, 403);
    });

    await check('scholarships: calls — only scholarships.manage over the unit; admin 403, another unit 404, code unique, committee must hold the review right, idempotent create', async () => {
      const admin = await user('admin');
      await refused(x.createCall(admin, { unitId: units.fac.id, code: 'ADM-1', idemKey: idem() }), 'forbidden', 403);
      await refused(x.officeCalls(admin, q()), 'forbidden', 403);
      await refused(newCall({ code: 'FAR-1' }, 'mgrFar'), 'not_found', 404);
      const key = idem();
      const c = await newCall({ code: 'MERIT-1', idemKey: key });
      assert.equal(c.status, 'draft');
      assert.equal(c.currency, 'THB');
      const again = await newCall({ code: 'MERIT-1', idemKey: key });
      assert.equal(again.id, c.id);
      await refused(newCall({ code: 'MERIT-1', idemKey: key, awards: 9 }), 'idempotency_mismatch', 409);
      await refused(newCall({ code: 'merit-1' }), 'code_taken', 409);
      await refused(newCall({ committeeIds: [ids.revFar] }), 'committee_not_allowed', 400);
      await refused(newCall({ committeeIds: [ids.admin] }), 'committee_not_allowed', 400);
      await refused(newCall({ committeeIds: [ids.rev1], minReviews: 2 }), 'committee_not_allowed', 400);
      await refused(newCall({ kind: 'tuition', termId: null }), 'invalid_fields', 400);
      await refused(newCall({ amountSatang: 12.5 }), 'invalid_fields', 400);
      await refused(newCall({ colour: 'red' }), 'invalid_fields', 400);
      assert.ok(audits.some((e) => e.action === 'scholarship_call_saved' && e.name === `${c.id} MERIT-1`));
      assert.equal((await x.officeCalls(await user('mgrFar'), q())).items.some((i) => i.id === c.id), false);
      await refused(x.officeCalls(await user('mgrFar'), q({ unitId: units.fac.id })), 'not_found', 404);
      const capped = await x.officeCalls(await user('mgr'), q({ limit: 5000 }));
      assert.ok(capped.items.length <= 200 && capped.total >= 1);
    });

    await check('scholarships: publish — required documents without the records key keep the call closed; after the first submission the money and eligibility fields are locked', async () => {
      const c = await newCall({ documents: [{ key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true }] });
      const realKey = x.hasKey;
      x.hasKey = () => false;
      try {
        await refused(x.callAction(await user('mgr'), c.id, 'publish', { version: c.version }), 'check_unavailable', 409);
      } finally {
        x.hasKey = realKey;
      }
      const opened = (await x.callAction(await user('mgr'), c.id, 'publish', { version: c.version })).call;
      assert.equal(opened.status, 'open');
      const file = (await x.upload(await user('student3'), w.files.PDF.ok)).file;
      assert.match(file.id, /^sf_[a-f0-9]{32}$/);
      const a = await draft('student3', opened, { documents: [{ key: 'transcript', fileId: file.id }] });
      await x.submit(await user('student3'), a.id, { version: a.version });
      const now = await db.getScholarshipCall(c.id);
      await refused(x.updateCall(await user('mgr'), c.id, { version: now.version, amountSatang: 900000 }), 'call_locked', 409);
      await refused(x.updateCall(await user('mgr'), c.id, { version: now.version, closesOn: w.isoDay(10) }), 'call_locked', 409);
      const later = (await x.updateCall(await user('mgr'), c.id, { version: now.version, closesOn: w.isoDay(40), committeeIds: [ids.rev1, ids.rev2, ids.rev3] })).call;
      assert.equal(later.closesOn, w.isoDay(40));
      const got = await x.officeFile(await user('rev1'), a.id, file.id);
      assert.ok(got.buffer.equals(w.files.PDF.ok));
      const raw = fs.readFileSync(path.join(w.tmp, 'uploads', 'step9', 'scholarships', ids.student3, `${file.id.slice(3)}.pdf`));
      assert.equal(raw.includes(w.files.PDF.ok.subarray(0, 40)), false);
      await refused(x.officeFile(await user('revFar'), a.id, file.id), 'not_found', 404);
      await refused(x.myFile(await user('student'), file.id), 'not_found', 404);
    });

    await check('scholarships: eligibility by unit subtree and admission year; a student outside sees nothing and cannot apply', async () => {
      const unitCall = await open({ eligibility: { unitIds: [units.fac2.id] } });
      const yearCall = await open({ eligibility: { admitYears: [2024] } });
      years.set(ids.student, 2024);
      years.set(ids.student2, 2023);
      const mine = await x.calls(await user('student'), q({ limit: 200 }));
      assert.equal(mine.items.some((i) => i.id === unitCall.id), false);
      assert.equal(mine.items.find((i) => i.id === yearCall.id).eligible, true);
      assert.equal((await x.calls(await user('far'), q({ limit: 200 }))).items.some((i) => i.id === unitCall.id), true);
      assert.equal((await x.calls(await user('student2'), q({ limit: 200 }))).items.some((i) => i.id === yearCall.id), false);
      await refused(draft('student2', yearCall), 'not_found', 404);
      await refused(draft('student', unitCall), 'not_found', 404);
      await refused(x.calls(await user('teacher'), q()), 'forbidden', 403);
      assert.equal((await x.call(await user('student2'), yearCall.id).catch((e) => e)).code, 'not_found');
      years.clear();
    });

    await check('scholarships: minGpax — grades off gives check_unavailable; an E5-locked F is left out of the GPAX the student would see', async () => {
      const lock = require('../../server/lib/grades/lock');
      const c = await open({ eligibility: { minGpax: 3.5 } });
      w.off.add('grades');
      try {
        const listed = (await x.calls(await user('student'), q({ limit: 200 }))).items.find((i) => i.id === c.id);
        assert.equal(listed.reason, 'check_unavailable');
        await refused(draft('student', c), 'check_unavailable', 409);
        await refused(newCall({ eligibility: { minGpax: 2 } }), 'invalid_fields', 400);
      } finally {
        w.off.delete('grades');
      }
      const s1 = await w.section('EX101', { students: ['student'] });
      const s2 = await w.section('EX102', { students: ['student'] });
      const g = (code, letter, sectionId, points) => ({
        id: `gr_sch_${code}`, userId: ids.student, termId: '2569-1', sectionId, courseCode: code, courseName: { en: code, th: code }, credits: 3, creditPattern: '3(3-0-6)',
        letter, points, gpa: true, earn: points > 0, register: true, scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null,
      });
      await db.createGrades([g('EX101', 'A', s1.id, 4), g('EX102', 'F', s2.id, 0)]);
      assert.equal((await x.calls(await user('student'), q({ limit: 200 }))).items.find((i) => i.id === c.id).reason, 'gpax');
      lock.useLock({ key: 'sch-check', locked: async ({ sectionIds }) => new Set(sectionIds.filter((id) => id === s2.id)) });
      try {
        assert.equal(await x.gpaxOf(await user('student')), 4);
        const listed = (await x.calls(await user('student'), q({ limit: 200 }))).items.find((i) => i.id === c.id);
        assert.equal(listed.eligible, true);
      } finally {
        lock.dropLock('sch-check');
      }
    });

    let main;
    await check('scholarships: apply — idempotent draft, sealed statement, documents, consent, one per call, maxOpen; the advisor step is skipped without a confirmed advisor', async () => {
      main = await open({ code: 'MAIN-1', amountSatang: 123457, kind: 'tuition', termId: '2569-2', committeeIds: [ids.rev1, ids.rev2, ids.rev3], advisorStep: true,
        eligibility: { showGpax: true }, documents: [{ key: 'id_card', name: { en: 'ID card', th: 'บัตรประชาชน' }, required: true }] });
      const student = await user('student');
      const file = (await x.upload(student, w.files.PDF.ok)).file;
      const key = idem();
      const body = { callId: main.id, statement: MARK, documents: [{ key: 'id_card', fileId: file.id }], idemKey: key };
      const a = (await x.createApplication(student, body)).application;
      assert.equal((await x.createApplication(student, body)).application.id, a.id);
      await refused(x.createApplication(student, { ...body, shareGpax: true }), 'idempotency_mismatch', 409);
      await refused(x.createApplication(student, { ...body, idemKey: idem() }), 'applied', 409);
      const stored = await db.getScholarshipApplication(a.id);
      assert.ok(!JSON.stringify(stored).includes('STATEMENT-MARKER'));
      assert.equal(a.statement, MARK);
      await refused(x.submit(student, a.id, { version: a.version }), 'consent_needed', 400);
      const edited = (await x.updateApplication(student, a.id, { version: a.version, shareGpax: true })).application;
      await refused(x.updateApplication(student, a.id, { version: a.version, shareGpax: false }), 'application_changed', 409);
      await refused(x.updateApplication(await user('student2'), a.id, { version: edited.version, shareGpax: false }), 'not_found', 404);
      const sent = (await x.submit(student, a.id, { version: edited.version })).application;
      assert.equal(sent.status, 'submitted');
      const c = await caseOf(a.id);
      assert.equal(c.type, 'scholarships.application');
      assert.deepEqual(c.payload, { applicationId: a.id, callId: main.id, version: (await db.getScholarshipApplication(a.id)).version, submittedOn: x.today() });
      assert.equal(c.steps.find((s) => s.stepId === 'advisor').status, 'skipped');
      assert.equal(c.steps.find((s) => s.stepId === 'committee').status, 'active');
      assert.equal(c.unitId, units.fac.id);
      const nodoc = await open({ documents: [{ key: 'id_card', name: { en: 'ID card' }, required: true }] });
      const b = await draft('student2', nodoc);
      await refused(x.submit(await user('student2'), b.id, { version: b.version }), 'documents_missing', 409);
      x.saveSettings('scholarships', { ...x.config(), maxOpen: 1 });
      try {
        const other = await open();
        const d = await draft('student', other);
        await refused(x.submit(student, d.id, { version: d.version }), 'too_many', 409);
      } finally {
        x.saveSettings('scholarships', { ...x.config(), maxOpen: 3 });
      }
    });

    await check('scholarships: the advisor step is used with a confirmed advisor and only that advisor may decide it', async () => {
      await db.updateUser(ids.student2, { advisorId: ids.teacher, advisorRecords: ids.teacher });
      const c = await open({ advisorStep: true });
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      assert.equal(k.steps.find((s) => s.stepId === 'advisor').status, 'active');
      assert.equal(await eligible('teacher', k.id), true);
      assert.equal(await eligible('teacher2', k.id), false);
      assert.equal(await eligible('rev1', k.id), false);
      await decide('teacher', k.id);
      assert.equal((await db.getCase(k.id)).steps.find((s) => s.stepId === 'committee').status, 'active');
      await db.updateUser(ids.student2, { advisorId: null, advisorRecords: null });
    });

    await check('scholarships: committee — only live members score; reviews_missing below minReviews; a removed member can no longer score or approve; names and scores never reach the student', async () => {
      const a = (await db.listScholarshipApplications({ callId: main.id, studentId: ids.student, limit: 1 }))[0];
      const k = await caseOf(a.id);
      await refused(score('revFar', a.id, 50), 'not_found', 404);
      await refused(score('mgr', a.id, 50), 'not_found', 404);
      await refused(score('rev1', a.id, 101), 'invalid_fields', 400);
      await score('rev1', a.id, 80, NOTE);
      await score('rev1', a.id, 82, NOTE);
      assert.equal((await db.getScholarshipApplication(a.id)).reviews.length, 1);
      assert.ok(!JSON.stringify(await db.getScholarshipApplication(a.id)).includes('NOTE-MARKER'));
      assert.equal(await eligible('rev1', k.id), true);
      assert.equal(await eligible('admin', k.id), false);
      assert.equal(await eligible('fin', k.id), false);
      await refused(decide('rev1', k.id), 'reviews_missing', 409);
      await score('rev3', a.id, 70);
      const cur = await db.getScholarshipCall(main.id);
      await x.updateCall(await user('mgr'), main.id, { version: cur.version, committeeIds: [ids.rev1, ids.rev2], minReviews: 2 });
      assert.equal(await eligible('rev3', k.id), false);
      await refused(score('rev3', a.id, 60), 'not_found', 404);
      await refused(decide('rev1', k.id), 'reviews_missing', 409);
      await score('rev2', a.id, 90);
      const memberView = await x.officeApplication(await user('rev2'), a.id);
      assert.equal(memberView.reviews.length, 1);
      assert.equal(memberView.gpax !== undefined, true);
      const full = await x.officeApplication(await user('mgr'), a.id);
      assert.equal(full.reviews.length, 3);
      assert.ok(full.reviews.some((r) => r.note === NOTE && r.by.name === 'Committee One'));
      assert.equal(full.application.statement, MARK);
      const list = await x.callApplications(await user('mgr'), main.id, q());
      assert.equal(list.items.find((i) => i.id === a.id).meanScore, 80.67);
      const views = await db.listGradeViews({ studentId: ids.student, limit: 50 });
      assert.ok(views.some((v) => v.what === 'scholarship' && v.viewerId === ids.rev2));
      await decide('rev1', k.id);
      assert.equal((await db.getCase(k.id)).steps.find((s) => s.stepId === 'finance').status, 'active');
      await refused(score('rev2', a.id, 10), 'review_closed', 409);
      const mine = JSON.stringify(await x.mine(await user('student'), q()));
      assert.ok(!mine.includes('Committee') && !mine.includes('NOTE-MARKER') && !mine.includes('"score"'));
    });

    await check('scholarships: award — finance holder over the unit only (never admin, student or a committee member who decided); a tuition award waits for the announcement before it becomes a fee credit', async () => {
      sink.use();
      const a = (await db.listScholarshipApplications({ callId: main.id, studentId: ids.student, limit: 1 }))[0];
      const k = await caseOf(a.id);
      assert.equal(await eligible('admin', k.id), false);
      assert.equal(await eligible('finFar', k.id), false);
      assert.equal(await eligible('rev1', k.id), false);
      assert.equal(await eligible('student', k.id), false);
      assert.equal(await eligible('fin', k.id), true);
      await decide('fin', k.id);
      const award = (await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0];
      assert.equal(award.status, 'active');
      assert.equal(award.amountSatang, 123457);
      assert.equal(award.payout, 'outside');
      assert.equal(award.creditKey, `sch|${award.id}`);
      assert.equal(award.creditStatus, null);
      await x.onDecided(await db.getCase(k.id));
      assert.equal(sink.grants.length, 0);
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'awarded');
    });

    await check('scholarships: results stay hidden until the call is announced; announce waits for every submitted application', async () => {
      const own = await x.mine(await user('student'), q());
      const row = own.items.find((i) => i.callId === main.id);
      assert.equal(row.status, 'in_review');
      assert.equal(row.award, null);
      const m = await user('mgr');
      let cur = await db.getScholarshipCall(main.id);
      const doc = (await x.upload(await user('student3'), w.files.PDF.ok)).file;
      const other = await submitted('student3', cur, { documents: [{ key: 'id_card', fileId: doc.id }], shareGpax: true });
      cur = await db.getScholarshipCall(main.id);
      await refused(x.callAction(m, main.id, 'announce', { version: cur.version }), 'still_pending', 409);
      await x.withdraw(await user('student3'), other.id, { version: (await db.getScholarshipApplication(other.id)).version });
      assert.equal((await db.getScholarshipApplication(other.id)).status, 'withdrawn');
      assert.equal((await caseOf(other.id)).status, 'cancelled');
      await refused(x.callAction(m, main.id, 'cancel', { version: cur.version }), 'has_awards', 409);
      cur = await db.getScholarshipCall(main.id);
      const done = (await x.callAction(m, main.id, 'announce', { version: cur.version })).call;
      assert.equal(done.status, 'announced');
      const after = (await x.mine(await user('student'), q())).items.find((i) => i.callId === main.id);
      assert.equal(after.status, 'awarded');
      assert.equal(after.award.amountSatang, 123457);
      assert.equal(after.award.creditStatus, 'applied');
      const award = await db.getScholarshipAward(after.award.id);
      assert.deepEqual([award.payout, award.creditKey, award.creditStatus], ['fee_credit', `sch|${award.id}`, 'applied']);
      assert.equal(sink.grants.length, 1);
      assert.deepEqual({ ...sink.grants[0], by: 'x' }, { idemKey: `sch|${award.id}`, studentId: ids.student, termId: '2569-2', amountSatang: 123457, source: 'scholarship', sourceRef: award.id, by: 'x' });
      await x.onDecided(await caseOf(after.id));
      assert.equal(sink.grants.length, 1);
      const notes = await x.noticesFor(await user('student'), new Date(Date.now() - 3600e3).toISOString());
      assert.ok(notes.some((n) => n.kind === 'scholarship_result'));
    });

    await check('scholarships: ending an award — withdraw by a finance holder with a reason, decline by the student within declineDays; both reverse the credit', async () => {
      const award = (await db.listScholarshipAwards({ callId: main.id, limit: 1 }))[0];
      await refused(x.withdrawAward(await user('finFar'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove }), 'not_found', 404);
      await refused(x.withdrawAward(await user('admin'), award.id, { version: award.version, reason: 'left' }, { prove: w.prove }), 'not_found', 404);
      await refused(x.withdrawAward(await user('fin'), award.id, { version: award.version, reason: 'bored' }, { prove: w.prove }), 'invalid_fields', 400);
      await refused(x.decline(await user('student'), award.id, { version: award.version + 1 }), 'award_changed', 409);
      const call2 = await db.getScholarshipCall(main.id);
      await db.saveScholarshipCall({ ...call2, announcedOn: w.isoDay(-40) }, { expectedVersion: call2.version });
      await refused(x.decline(await user('student'), award.id, { version: award.version }), 'decline_closed', 409);
      const call3 = await db.getScholarshipCall(main.id);
      await db.saveScholarshipCall({ ...call3, announcedOn: w.isoDay(0) }, { expectedVersion: call3.version });
      const declined = (await x.decline(await user('student'), award.id, { version: award.version })).award;
      assert.equal(declined.status, 'declined');
      assert.equal(declined.creditStatus, 'withdrawn');
      assert.equal(sink.withdrawals.length, 1);
      assert.ok(audits.some((e) => e.action === 'scholarship_award_declined'));
      const notes = await x.noticesFor(await user('student'), new Date(Date.now() - 3600e3).toISOString());
      assert.ok(notes.some((n) => n.kind === 'scholarship_award_ended'));
      const c2 = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
      const b = await submitted('student2', c2);
      await score('rev1', b.id, 77);
      await decide('rev1', (await caseOf(b.id)).id);
      await decide('fin', (await caseOf(b.id)).id);
      await x.callAction(await user('mgr'), c2.id, 'announce', { version: (await db.getScholarshipCall(c2.id)).version });
      const w2 = (await db.listScholarshipAwards({ applicationId: b.id, limit: 1 }))[0];
      assert.equal(w2.payout, 'fee_credit');
      const ended = (await x.withdrawAward(await user('fin'), w2.id, { version: w2.version, reason: 'left' }, { prove: w.prove })).award;
      assert.equal(ended.status, 'withdrawn');
      assert.equal(ended.creditStatus, 'withdrawn');
      assert.equal(sink.withdrawals.length, 2);
      assert.ok(audits.some((e) => e.action === 'scholarship_award_withdrawn' && e.name === `${w2.id} ${c2.code}: left`));
    });

    await check('scholarships: fees off or no sink — a tuition award is paid outside Scholaryx and still shows', async () => {
      w.off.add('fees');
      try {
        const c = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
        const a = await submitted('student3', c);
        await score('rev1', a.id, 60);
        await decide('rev1', (await caseOf(a.id)).id);
        await decide('fin', (await caseOf(a.id)).id);
        const award = (await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0];
        assert.equal(award.payout, 'outside');
        assert.equal(award.creditKey, null);
      } finally {
        w.off.delete('fees');
      }
      sink.drop();
      const c = await open({ kind: 'tuition', termId: '2569-2', minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student2', c);
      await score('rev1', a.id, 60);
      await decide('rev1', (await caseOf(a.id)).id);
      await decide('fin', (await caseOf(a.id)).id);
      assert.equal((await db.listScholarshipAwards({ applicationId: a.id, limit: 1 }))[0].payout, 'outside');
    });

    await check('scholarships: return and reject — returned goes back to the student who edits and sends it again in the same case; rejected is not_awarded', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student3', c);
      const k = await caseOf(a.id);
      await decide('rev1', k.id, 'return', 'please add details');
      const back = await db.getScholarshipApplication(a.id);
      assert.equal(back.status, 'returned');
      const notes = await x.noticesFor(await user('student3'), new Date(Date.now() - 3600e3).toISOString());
      assert.ok(notes.some((n) => n.kind === 'scholarship_returned'));
      const edited = (await x.updateApplication(await user('student3'), a.id, { version: back.version, statement: 'more' })).application;
      await x.submit(await user('student3'), a.id, { version: edited.version });
      const k2 = await db.getCase(k.id);
      assert.equal(k2.status, 'pending');
      assert.equal(k2.round, 2);
      await refused(decide('rev1', k.id), 'reviews_missing', 409);
      await score('rev1', a.id, 40);
      await decide('rev1', k.id, 'reject', 'not this time');
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'not_awarded');
    });

    await check('scholarships: the call closes by the job; a cancelled call withdraws its open applications', async () => {
      const c = await open({ closesOn: w.isoDay(5) });
      const a = await submitted('student2', c);
      const cur = await db.getScholarshipCall(c.id);
      await db.saveScholarshipCall({ ...cur, closesOn: w.isoDay(-3), opensOn: w.isoDay(-5) }, { expectedVersion: cur.version });
      const out = await x.closeDue();
      assert.ok(out.closed >= 1);
      const closed = await db.getScholarshipCall(c.id);
      assert.equal(closed.status, 'closed');
      const mgrNotes = await x.noticesFor(await user('mgr'), new Date(Date.now() - 3600e3).toISOString());
      assert.ok(mgrNotes.some((n) => n.kind === 'scholarship_call_closed'));
      const revNotes = await x.noticesFor(await user('rev1'), new Date(Date.now() - 2 * 86400e3).toISOString());
      assert.ok(revNotes.some((n) => n.kind === 'scholarship_reviews_waiting'));
      await refused(draft('student3', closed), 'not_found', 404);
      await x.callAction(await user('mgr'), c.id, 'cancel', { version: closed.version });
      await x.closeDue();
      assert.equal((await db.getScholarshipApplication(a.id)).status, 'withdrawn');
    });

    await check('scholarships: off = gone — every route 404 before rights, no session key; on again the data is intact', async () => {
      const before = await db.countScholarshipCalls({});
      w.off.add('scholarships');
      try {
        for (const [m, u] of [['GET', '/api/scholarships/calls'], ['GET', '/api/scholarships/me'], ['GET', '/api/scholarships/office/calls'], ['POST', '/api/scholarships/settings'], ['GET', '/api/scholarships/office/awards']]) {
          const r = await call(m, u, { user: await user('admin'), body: {} });
          assert.equal(r.status, 404, `${m} ${u}`);
        }
        assert.equal(x.on(), false);
      } finally {
        w.off.delete('scholarships');
      }
      assert.equal(await db.countScholarshipCalls({}), before);
      const s = await x.session(await user('student'));
      assert.equal(s.own, true);
      const admin = await x.session(await user('admin'));
      assert.deepEqual([admin.office, admin.award, admin.reviewing, admin.root], [false, false, false, false]);
      for (const [m, u, body] of [['POST', '/api/scholarships/office/calls', { idemKey: idem() }], ['GET', '/api/scholarships/office/awards'], ['GET', '/api/scholarships/office/report'], ['GET', '/api/scholarships/settings']]) {
        const r = await call(m, u, { user: await user('admin'), body });
        assert.ok([403, 404].includes(r.status), `${m} ${u} ${r.status}`);
      }
    });

    await check('scholarships: a held or inactive account gets 404 on person-level writes and is not eligible in inboxes', async () => {
      const c = await open({ minReviews: 1, committeeIds: [ids.rev1] });
      const a = await submitted('student2', c);
      const k = await caseOf(a.id);
      w.access.useHolds((u) => (u && u.id === ids.rev1 ? Date.now() + 3600e3 : 0));
      try {
        assert.equal(await eligible('rev1', k.id), false);
        await refused(score('rev1', a.id, 50), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      w.access.useHolds((u) => (u && u.id === ids.student3 ? Date.now() + 3600e3 : 0));
      try {
        await refused(draft('student3', c), 'not_found', 404);
      } finally {
        w.access.useHolds(() => 0);
      }
      await db.updateUser(ids.student3, { active: false });
      try {
        await refused(x.calls(await user('student3'), q()), 'not_found', 404);
        await refused(draft('student3', c), 'not_found', 404);
      } finally {
        await db.updateUser(ids.student3, { active: true });
      }
      assert.equal(await eligible('rev1', k.id), true);
    });

    await check('scholarships: privacy — statements, notes, the amount and GPAX never appear in audit, case payloads, describe rows, notices or log lines', async () => {
      const cases = await db.listCases({ limit: 500 });
      const types = require('../../server/lib/workflow').types;
      const described = cases.filter((c) => c.type === 'scholarships.application').map((c) => types.get(c.type).describe(c));
      const notes = [];
      for (const k of ['student', 'student2', 'student3', 'mgr', 'rev1', 'fin']) notes.push(...await x.noticesFor(await user(k), new Date(Date.now() - 86400e3).toISOString()));
      const text = JSON.stringify([audits, cases.filter((c) => c.type === 'scholarships.application').map((c) => [c.payload, c.title, c.context]), described, notes, logs, w.mails]);
      for (const bad of ['STATEMENT-MARKER', 'NOTE-MARKER', '123457', '1234.57']) assert.ok(!text.includes(bad), bad);
      assert.ok(described.every((rows) => rows.length === 3));
    });
  } finally {
    sink.drop();
    w.cleanup();
  }
}

module.exports = { scholarshipsChecks, scholarshipWorld };
