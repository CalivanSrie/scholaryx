'use strict';

const assert = require('node:assert/strict');

const DAY = 864e5;

async function gradeFix8bChecks({ check, root }) {
  const { gradeWorld } = require('./grades-flow');
  const w = await gradeWorld(root);
  const { db, grades: g, engine, ids, user, section } = w;
  require('../../server/lib/vault').initVault({ secret: (n) => w.settings.secret(n) || 'grades-fix8b-key', setSecret() {} });
  const I = require('../../server/lib/imports');
  require('../../server/lib/grades/imports');
  require('../../server/lib/grades/transcript');
  const approvals = require('../../server/lib/approvals');
  const { documentIdOf } = require('../../server/lib/approvals/certificates');
  const prove = async () => {};
  const refused = async (p) => {
    let err = null;
    try {
      await p;
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'refused');
    return err;
  };
  const confirm = async () => {
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
  };
  let n = 0;
  const person = async (label, roles, home = w.units.dept.id, { confirmed = true } = {}) => {
    n += 1;
    const sid = `grfix8b${n}${label}`.slice(0, 30);
    const id = (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home, roles })).id;
    if (confirmed) await confirm();
    else await w.access.reload(db);
    return id;
  };
  const setRoles = async (id, roles) => {
    await db.updateUser(id, { roles });
    await w.access.reload(db);
  };
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const rg = (unitId = w.units.fac.id) => at('registrar', unitId);
  const decide = async (who, caseId, action = 'approve', note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action, version: c.version, note }, { prove });
  };
  const gradeRow = (userId, courseCode, letter = 'A') => ({
    userId, termId: '2567-1', sectionId: null, courseCode, courseName: { en: courseCode, th: courseCode }, credits: 3, creditPattern: '', letter, points: 4, gpa: true, earn: true, register: true,
    scaleVersion: 1, source: 'import', status: 'current', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'check', caseId: null, unitId: w.units.dept.id,
  });
  const historyCtx = async (who) => ({ db, user: await user(who), access: w.access, settings: w.settings, state: {} });
  const importFor = async (who, rows) => {
    const type = I.getType('grades-history');
    const ctx = await historyCtx(who);
    await type.prepare(ctx);
    const items = [];
    for (const [i, r] of rows.entries()) {
      const out = await type.parseRow({ student_id: (await db.findUserById(r.userId)).studentId, term_id: r.termId || '2563-1', course_code: r.courseCode, credits: 3, letter: r.letter || 'B' }, ctx);
      assert.ok(out.value, `row ${i}: ${JSON.stringify(out.errors)}`);
      items.push({ line: i + 2, value: out.value });
    }
    return type.commit(items, ctx);
  };

  const docRoutes = new Map();
  const dctx = { ...w.ctx, auth: { listSessions: () => [] }, config: {} };
  require('../../server/api/docgen').register((m, p, fn) => docRoutes.set(`${m} ${p}`, fn), dctx);
  w.ctx.docgen = dctx.docgen;
  const certs = approvals.attach(w.ctx).certificates;
  const res = () => ({ statusCode: 200, body: null, writeHead(s) { this.statusCode = s; }, end(b) { this.body = b; } });
  const pdf = async (who, id) => {
    const r = res();
    await docRoutes.get('GET /api/docgen/documents/:id/pdf')({ req: { headers: {}, socket: {} }, res: r, user: await user(who), params: { id }, query: new URLSearchParams() });
    return r;
  };
  const listDocs = async (who) => (await docRoutes.get('GET /api/docgen/documents')({ user: await user(who), query: new URLSearchParams() })).documents.map((d) => d.id);
  const transcriptFor = async (subjectKey, byKey) => {
    const template = await dctx.docgen.getTemplate('transcript_official');
    const subject = await user(subjectKey);
    return certs.request({ template, subject, lang: 'en', fields: {}, by: await user(byKey) });
  };

  try {
    await db.createGrades([gradeRow(ids.student, 'GR901'), gradeRow(ids.student2, 'GR901', 'B')]);

    await check('grades fixes8 B1: an official transcript PDF needs live grades.view over the student (not while held or unconfirmed) and logs a grade view; the student keeps their own copy; an unconfirmed registrar cannot approve it', async () => {
      const fresh = await person('unconf', [rg()], w.units.fac.id, { confirmed: false });
      assert.equal(w.access.can(await user(fresh), 'grades.view', await user('student')), false, 'unconfirmed');
      assert.equal(w.access.can(await user(fresh), 'docgen.issue', await user('student')), true);
      const c = await transcriptFor('student', 'student');
      const err = await refused(decide(fresh, c.id));
      assert.ok(err.status === 403 || err.status === 404 || err.status === 409, `${err.status} ${err.code}`);
      assert.equal(await db.getIssuedDocument(documentIdOf(c.id)), null, 'not issued by the unconfirmed registrar');
      await decide('registrar', c.id);
      const id = documentIdOf(c.id);
      assert.ok(await db.getIssuedDocument(id), 'issued');
      const clerk = await person('clerk', [at('staff', w.units.fac.id)], w.units.fac.id, { confirmed: false });
      assert.equal(w.access.can(await user(clerk), 'docgen.issue', await user('student')), true);
      assert.equal(w.access.can(await user(clerk), 'grades.view', await user('student')), false);
      assert.equal((await refused(pdf(clerk, id))).status, 404, 'no grades.view → hidden');
      assert.ok(!(await listDocs(clerk)).includes(id), 'not listed without grades.view');
      assert.equal((await refused(pdf(fresh, id))).status, 404, 'unconfirmed → hidden');
      const reg = ids.registrar;
      w.access.useHolds((u) => (u && u.id === reg ? Date.now() + DAY : 0));
      try {
        assert.equal((await refused(pdf(reg, id))).status, 404, 'held → hidden');
      } finally {
        w.access.useHolds(null);
      }
      const before = (await db.listGradeViews({ studentId: ids.student, limit: 500 })).length;
      assert.equal((await pdf(reg, id)).statusCode, 200);
      assert.ok((await listDocs(reg)).includes(id));
      const views = await db.listGradeViews({ studentId: ids.student, limit: 500 });
      assert.equal(views.length, before + 1, 'a grade view is logged');
      assert.ok(views.some((v) => v.viewerId === reg && v.what === 'transcript'));
      assert.equal((await pdf('student', id)).statusCode, 200, 'the student reads their own copy');
      const ss = await refused(pdf('student2', id));
      assert.equal(ss.status, 404);
    });

    await check('grades fixes8 B22: an official transcript requested by staff who later lose grades.view is issued for the approving registrar, not stuck', async () => {
      const asker = await person('asker', [rg()], w.units.fac.id);
      const c = await transcriptFor('student2', asker);
      await setRoles(asker, []);
      await decide('registrar', c.id);
      const after = await db.getCase(c.id);
      assert.equal(after.status, 'approved');
      assert.ok(await db.getIssuedDocument(documentIdOf(c.id)), 'issued');
      assert.ok(!(after.history || []).some((h) => h.action === 'effect' && h.state !== 'done'), JSON.stringify((after.history || []).filter((h) => h.action === 'effect')));
    });

    await check('grades fixes8 B2: a registrar who is also one of the imported students is not an approver of the grade import and cannot approve it', async () => {
      const stuReg = await person('stureg', [at('student', w.units.dept.id), rg()], w.units.dept.id);
      const out = await importFor('registrar', [{ userId: stuReg, courseCode: 'GR902' }, { userId: ids.student, courseCode: 'GR902' }]);
      const c = await db.getCase(out.caseId);
      const step = c.steps.find((s) => s.status === 'active');
      assert.ok(!step.assignees.includes(stuReg), 'not assigned');
      assert.equal(await g.changeEligible(c, await user(stuReg)), false);
      await refused(decide(stuReg, out.caseId));
      assert.ok(!(await db.listGrades({ userId: stuReg, limit: 50 })).some((x) => x.courseCode === 'GR902'), 'no grade written');
      await engine.cancel(out.caseId, ids.registrar).catch(() => {});
    });

    await check('grades fixes8 B4: the grade import approver check reads the students\' units live, so a student who moved out of scope takes the import out of a faculty registrar\'s hands', async () => {
      const mover = await person('mover', [at('student', w.units.dept.id)], w.units.dept.id);
      const out = await importFor('registrar', [{ userId: mover, courseCode: 'GR903' }]);
      const c = await db.getCase(out.caseId);
      const reg2 = await user('registrar2');
      assert.equal(await g.changeEligible(c, reg2), true, 'eligible while in scope');
      await db.updateUser(mover, { orgUnitId: w.units.dept2.id, roles: [at('student', w.units.dept2.id)] });
      await w.access.reload(db);
      assert.equal(await g.changeEligible(await db.getCase(out.caseId), reg2), false, 'out of scope after the move');
      await refused(decide('registrar2', out.caseId));
      assert.ok(!(await db.listGrades({ userId: mover, limit: 50 })).some((x) => x.courseCode === 'GR903'), 'no grade written');
    });

    await check('grades fixes8 Q1: an earlier results import by a root grades manager is routed to the students\' tightest common unit, so faculty registrars approve it', async () => {
      const root = await person('rootreg', [rg(w.units.top.id)], w.units.top.id);
      const out = await importFor(root, [{ userId: ids.student, courseCode: 'GR904' }, { userId: ids.student2, courseCode: 'GR904' }]);
      const c = await db.getCase(out.caseId);
      assert.equal(c.unitId, w.units.dept.id);
      const step = c.steps.find((s) => s.status === 'active');
      assert.ok(step.assignees.includes(ids.registrar), `faculty registrar assigned: ${JSON.stringify(step.assignees)}`);
      const both = await importFor(root, [{ userId: ids.student, courseCode: 'GR905' }, { userId: ids.student3, courseCode: 'GR905' }]);
      assert.equal((await db.getCase(both.caseId)).unitId, w.units.fac.parentId);
    });

    await check('grades fixes8 B11: a student who is also grade staff does not read their own or their section\'s grade history, nor a change of their own grade', async () => {
      const stuHead = await person('stuhead', [at('student', w.units.dept.id), at('department_head', w.units.dept.id), rg(w.units.top.id)], w.units.dept.id);
      const s = await section('GR113', { students: ['student', 'student2', stuHead] });
      const other = await section('GR112');
      const t = await user('teacher');
      const fill = async (sec, people) => {
        const v = await g.view(t, sec.id);
        await g.saveEntries(t, sec.id, { sheetVersion: v.sheet.version, items: people.map((u) => ({ userId: u, version: (v.entries.find((e) => e.userId === u) || { version: 0 }).version, letter: 'B+' })) });
      };
      await fill(s, [ids.student, ids.student2, stuHead]);
      await fill(other, [ids.student, ids.student2]);
      const me = await user(stuHead);
      const q = (o) => new URLSearchParams(o);
      const e1 = await refused(g.auditList(me, q({ sectionId: s.id })));
      assert.ok(e1.status === 403 || e1.status === 404);
      const e2 = await refused(g.auditList(me, q({ userId: stuHead })));
      assert.equal(e2.status, 404);
      const all = await g.auditList(me, q({}));
      assert.ok(all.items.length > 0, 'other rows are listed');
      assert.ok(!all.items.some((r) => r.sectionId === s.id || (r.student && r.student.id === stuHead)), 'own and own-section rows hidden');
      assert.ok((await g.auditList(await user('head'), q({ sectionId: s.id }))).items.length > 0, 'the plain head still reads the section');

      await db.createGrades([{ ...gradeRow(stuHead, 'GR907'), id: 'gr_fix8b_own' }]);
      const change = { id: 'gc_fix8b_own_change1', kind: 'change', sectionId: s.id, createdBy: ids.teacher, items: [{ gradeId: 'gr_fix8b_own', userId: stuHead, baseVersion: 1, from: 'A', to: 'B', reason: 'x' }], reason: '', status: 'pending', caseId: null, createdAt: new Date().toISOString(), digest: 'x' };
      await db.createGradeChange(change);
      assert.equal((await refused(g.changeView(me, change.id))).status, 404);
      assert.ok((await g.changeView(await user('head'), change.id)).change, 'a plain head reads it');
      const listed = await g.listChanges(me, q({}));
      assert.ok(!listed.items.some((x) => x.id === change.id), 'not listed for the student-staff');
    });

    await check('grades fixes8 B18: the transcript routes answer 404 when the grade store is not supported', async () => {
      const routes = new Map();
      const tctx = { ...w.ctx, auth: { listSessions: () => [] }, config: {}, docgen: dctx.docgen };
      const features = require('../../server/lib/features');
      const real = features.validSpec;
      const apiFile = require.resolve('../../server/api/grades-transcript');
      delete require.cache[apiFile];
      if (!real('grades')) features.validSpec = (spec) => spec === 'grades' || real(spec);
      try {
        require(apiFile).register((m, p, fn) => routes.set(`${m} ${p}`, fn), tctx);
      } finally {
        features.validSpec = real;
        delete require.cache[apiFile];
      }
      const saved = db.addGradeView;
      db.addGradeView = undefined;
      try {
        const me = await user('student');
        const e1 = await refused(routes.get('GET /api/grades/me/transcript.pdf')({ req: { headers: {} }, res: res(), user: me, query: new URLSearchParams() }));
        assert.equal(e1.status, 404, `${e1.status} ${e1.message}`);
        const e2 = await refused(routes.get('POST /api/grades/me/transcript/request')({ req: { headers: {}, socket: {} }, res: res(), user: me, body: {} }));
        assert.equal(e2.status, 404, `${e2.status} ${e2.message}`);
        const tr = require('../../server/lib/grades/transcript');
        const e3 = await refused(tr.viewOf({ db, access: w.access, settings: w.settings }, me, me));
        assert.equal(e3.status, 404, `${e3.status} ${e3.message}`);
      } finally {
        db.addGradeView = saved;
      }
    });
  } finally {
    require('node:fs').rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { gradeFix8bChecks };
