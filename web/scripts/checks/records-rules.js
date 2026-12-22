'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { world, refused, pdf, fullValues } = require('./records');

const ADDRESS_KEYS = ['country', 'number', 'building', 'moo', 'soi', 'road', 'line1', 'line2', 'city', 'region', 'subdistrict', 'district', 'province', 'postcode'];
const SPEC = {
  R: ['studentId', 'facultyId', 'campusId', 'curriculumId', 'majorId', 'level', 'degree', 'admission.year', 'admission.date', 'status', 'admission.method',
    'previous.qualification', 'previous.institution', 'advisorId', 'programType', 'cohortGroup', 'email.google', 'email.microsoft'],
  C: ['creditsCounted', 'creditsEarned', 'gpax'],
  D: ['name.th', 'name.en', 'birth.date', 'birth.province', 'nationality', 'registered.houseCode', ...ADDRESS_KEYS.map((k) => `registered.${k}`),
    'father.name', 'mother.name', 'other.disability'],
  S: ['religion', 'bloodGroup', 'mobile', 'email.personal', 'registered.phone', ...ADDRESS_KEYS.map((k) => `current.${k}`), 'current.phone',
    'father.status', 'father.income', 'father.occupation', 'mother.status', 'mother.income', 'mother.occupation',
    'guardian.name', 'guardian.income', 'guardian.occupation', 'guardian.relationship', 'guardian.phone',
    'other.parentsStatus', 'other.interests', 'other.firstGeneration'],
};
const SEALED_WORDS = ['SEALEDINTEREST71', 'SEALEDBEFORE72', 'sealedmail73', '0817777774', '817777774', 'SEALEDTOKENFILE75', 'SEALEDDISABLE76', 'SEALEDDELEG77'];

const keyVault = (secrets) => require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret() {} });

async function recordRuleChecks({ check, root }) {
  const F = require('../../server/lib/records/fields');
  const geo = require('../../server/lib/geo');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const said = [];
  const consoleWas = { log: console.log, warn: console.warn, error: console.error };
  const w = await world(root);
  const { db, records, engine, access, ids, units } = w;
  const at = (roleId, scopeUnitId) => ({ roleId, scopeUnitId });
  async function person(label, roles, home, extra = {}) {
    const id = `rule${crypto.randomBytes(4).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    if (Object.keys(extra).length) await db.updateUser(made.id, extra);
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    await access.reload(db);
    return db.findUserById(made.id);
  }
  const decide = async (who, caseId, action, note = 'a reason', via = engine) => {
    const c = await db.getCase(caseId);
    return via.decide(caseId, await db.findUserById(who.id), { action, version: c.version, note }, { prove: async () => {} });
  };
  const valuesOf = async (student) => (await records.readRecord(await db.findUserById(student.id))).values;
  const quiet = async (fn) => {
    for (const k of Object.keys(consoleWas)) console[k] = (...parts) => said.push(parts.map(String).join(' '));
    try {
      return await fn();
    } finally {
      Object.assign(console, consoleWas);
    }
  };

  try {
    await db.createRole({ id: 'rule_all', name: { en: 'All records', th: 'ระเบียนทั้งหมด' }, permissions: ['records.view', 'records.manage', 'records.approve', 'records.sensitive', 'records.income'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await db.createRole({ id: 'rule_helper', name: { en: 'Helper', th: 'ผู้ช่วย' }, permissions: ['requests.own'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await access.reload(db);
    const maker = await person('Maker', [at('rule_all', units.campus.id)], units.campus.id);
    const judge = await person('Judge', [at('rule_all', units.campus.id)], units.campus.id);
    const pupil = () => person('Pupil Rules', [at('student', units.dept.id)], units.dept.id);
    const pupilAway = () => person('Pupil Away', [at('student', units.dept2.id)], units.dept2.id);
    const registrar = await w.user('registrar');
    const counsellor = await w.user('counsellor');
    const admin = await w.user('admin');
    const imports = require('../../server/lib/imports');
    require('../../server/lib/records/imports');
    const type = imports.getType('student-records');
    const ctxFor = (user, req = { headers: {} }) => ({ db, settings: w.settings, access, auth: { listSessions: () => [{ current: true, id: 'here', createdAt: new Date().toISOString() }] }, user, req, state: {} });

    await check('records rules: all 65 items of the spec are there with their key, edit kind, and a name in English and in Thai', () => {
      const wanted = Object.entries(SPEC).flatMap(([edit, keys]) => keys.map((key) => [key, edit]));
      assert.equal(wanted.length, 78, 'admission is one item with a year and a date; each address has a country, two lines, a city and a region for places outside Thailand');
      assert.deepEqual(F.FIELDS.map((f) => [f.key, f.edit]).sort(), wanted.sort());
      for (const f of F.FIELDS) {
        assert.match(f.name.th, /[฀-๿]/, f.key);
        assert.match(f.name.en, /^[\x20-\x7e]+$/, f.key);
      }
      assert.deepEqual([...F.CONSENT_KEYS].sort(), ['bloodGroup', 'other.disability', 'religion']);
      for (const name of F.LIST_NAMES) for (const item of F.listOf(name)) assert.ok(item.name.en && item.name.th, `${name}.${item.key}`);
    });

    await check('records rules: a sensitive value needs the student\'s consent; income alone and "prefer not to say" do not', () => quiet(async () => {
      const s = await pupil();
      const err = await refused(records.submit(s, { group: 'sensitive', values: { religion: 'islam' } }), 400, 'invalid_fields');
      assert.equal(err.fields.consent, 'required');
      await refused(records.submit(s, { group: 'sensitive', values: { religion: 'islam' }, consent: 'true' }), 400, 'invalid_fields');
      const staff = await refused(records.registry(maker, s, { religion: 'islam' }), 400, 'invalid_fields');
      assert.equal(staff.fields.religion, 'consent_required');
      assert.equal((await records.view(s, s)).consent.sensitive, false);
      const income = (await records.submit(s, { group: 'sensitive', values: { 'father.income': 'lt10k', religion: 'notStated' } })).change;
      assert.equal(income.status, 'pending');
      await decide(judge, income.caseId, 'approve');
      assert.equal((await valuesOf(s)).religion, 'notStated');
      const given = (await records.submit(s, { group: 'sensitive', values: { religion: 'islam' }, consent: true })).change;
      assert.equal((await records.view(s, s)).consent.sensitive, true);
      await decide(judge, given.caseId, 'approve');
      assert.equal((await valuesOf(s)).religion, 'islam');
      assert.equal((await records.view(s, s)).consent.sensitive, true, 'an applied change keeps the consent');
    }));

    await check('records rules: withdrawing consent deletes the sensitive values, closes what waits and removes the values and evidence of earlier requests', () => quiet(async () => {
      const s = await pupil();
      const file = (await records.saveEvidence(s, pdf())).evidence.id;
      const first = (await records.submit(s, { group: 'sensitive', values: { 'other.disability': 'visual' }, evidenceFileId: file, consent: true })).change;
      await decide(judge, first.caseId, 'approve');
      const waiting = (await records.submit(s, { group: 'sensitive', values: { bloodGroup: 'AB+' } })).change;
      const out = await records.setConsent(s, false);
      assert.equal(out.consent.sensitive, false);
      const left = await valuesOf(s);
      assert.ok(!('other.disability' in left) && !('bloodGroup' in left));
      assert.equal((await db.getRecordChange(waiting.id)).status, 'withdrawn');
      assert.equal((await db.getCase(waiting.caseId)).status, 'cancelled');
      for (const id of [first.id, waiting.id]) {
        const inner = records.unseal((await db.getRecordChange(id)).sealed);
        assert.deepEqual([inner.values, inner.before, inner.evidence], [{}, {}, undefined], id);
      }
      await refused(records.evidenceOf(judge, first.id), 404);
      assert.deepEqual(fs.readdirSync(path.join(w.tmp, 'uploads', s.studentId, 'record-evidence')), []);
      assert.ok((await records.historyOf(s, s)).history.some((h) => h.action === 'consent_withdrawn'));
      await refused(records.submit(s, { group: 'sensitive', values: { bloodGroup: 'O+' } }), 400, 'invalid_fields');
    }));

    await check('records rules: a personal email goes to approval only after the link sent to it is confirmed; the mail carries no name and no value', () => quiet(async () => {
      const s = await pupil();
      const before = w.mails.length;
      const change = (await records.submit(s, { group: 'personal', values: { 'email.personal': 'SealedMail73@example.org', mobile: '0817777774' } })).change;
      assert.deepEqual([change.status, change.caseId, change.awaiting], ['pending', null, 'email']);
      assert.equal((await records.view(s, s)).pending[0].awaiting, 'email');
      const letters = w.mails.slice(before).map((m) => JSON.parse(m)).filter((m) => m.kind === 'letter');
      assert.equal(letters.length, 1);
      const [to, subject, body] = letters[0].a;
      assert.equal(to.email, 'sealedmail73@example.org');
      const text = JSON.stringify([subject, body]);
      assert.ok(!/sealedmail73|817777774|Pupil Rules/i.test(text));
      const token = new URLSearchParams(body.path.split('?')[1]).get('confirm');
      await refused(records.submit(s, { group: 'personal', values: { mobile: '0817777700' } }), 409, 'change_pending');
      await refused(records.confirmEmail(s, change.id, 'x'.repeat(43)), 400, 'record_confirm_invalid');
      await refused(records.confirmEmail(await pupil(), change.id, token), 404);
      assert.equal((await db.getRecordChange(change.id)).caseId, null);
      const opened = (await records.confirmEmail(s, change.id, token)).change;
      assert.ok(opened.caseId && !opened.awaiting);
      await refused(records.confirmEmail(s, change.id, token), 409, 'not_pending');
      assert.equal((await valuesOf(s))['email.personal'], undefined);
      await decide(judge, opened.caseId, 'approve');
      assert.equal((await valuesOf(s))['email.personal'], 'sealedmail73@example.org');
    }));

    await check('records rules: an unconfirmed email can be withdrawn, and an expired link gives way to a new request', () => quiet(async () => {
      const s = await pupil();
      const first = (await records.submit(s, { group: 'personal', values: { 'email.personal': 'one@example.org' } })).change;
      assert.equal((await records.withdraw(s, first.id)).change.status, 'withdrawn');
      const second = (await records.submit(s, { group: 'personal', values: { 'email.personal': 'two@example.org' } })).change;
      const inner = records.unseal((await db.getRecordChange(second.id)).sealed);
      await db.updateRecordChange(second.id, { sealed: records.seal({ ...inner, confirm: { ...inner.confirm, expires: Date.now() - 1 } }) });
      const third = (await records.submit(s, { group: 'personal', values: { mobile: '0817777701' } })).change;
      assert.equal((await db.getRecordChange(second.id)).status, 'withdrawn');
      assert.ok(third.caseId);
    }));

    await check('records rules: without mail there is no personal email to ask for; a protected try-out account cannot rename itself', () => quiet(async () => {
      const { createRecords } = require('../../server/lib/records');
      const s = await pupil();
      const bare = createRecords({ db, settings: w.settings, access, engine: () => engine });
      const editable = (await bare.view(s, s)).editable;
      assert.ok(!('email.personal' in editable) && editable.mobile === 'S');
      await refused(bare.submit(s, { group: 'personal', values: { 'email.personal': 'no@example.org' } }), 400, 'invalid_fields');
      const demo = createRecords({ db, settings: w.settings, access, engine: () => engine, demoGuard: { isProtected: (u) => u.id === s.id } });
      const shown = (await demo.view(s, s)).editable;
      assert.ok(!('name.th' in shown) && !('name.en' in shown) && shown.mobile === 'S');
      await refused(demo.submit(s, { group: 'education', values: { 'name.en': 'Someone Else' } }), 400, 'invalid_fields');
      await refused(demo.registry(maker, s, { 'name.en': 'Someone Else' }), 400, 'invalid_fields');
    }));

    await check('records rules: one waiting change for each part and student, kept by the store as well', () => quiet(async () => {
      const s = await pupil();
      const both = await Promise.allSettled([1, 2].map((n) => records.submit(s, { group: 'other', values: { 'other.interests': `SEALEDINTEREST71 ${n}` } })));
      assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
      const open = (await db.listRecordChanges({ userId: s.id, status: 'pending' }))[0];
      await assert.rejects(db.createRecordChange({ ...open, id: 'rc_aaaaaaaaaaaaaaaa', caseId: null }), (err) => err.code === 'SCX_CONFLICT' && err.field === 'pending');
      assert.ok((await records.submit(s, { group: 'guardian', values: { 'guardian.relationship': 'relative' } })).change.id, 'another part is free');
    }));

    await check('records rules: a registrar\'s edit with sensitive data becomes a case of its own for the holders of records.sensitive', () => quiet(async () => {
      const s = await pupil();
      await records.setConsent(s, true);
      const out = await records.registry(maker, s, { religion: 'hinduism', 'other.interests': 'music' });
      assert.equal(out.changes.length, 2);
      assert.deepEqual(out.change, out.changes[0]);
      const [plain, sensitive] = out.changes;
      assert.deepEqual([plain.fields, sensitive.fields], [['other.interests'], ['religion']]);
      assert.deepEqual([(await db.getCase(plain.caseId)).type, (await db.getCase(sensitive.caseId)).type], ['record.registry', 'record.sensitive']);
      await refused(records.changeView(registrar, sensitive.id), 404);
      await refused(records.changeView(counsellor, plain.id), 404);
      assert.equal((await records.changeView(counsellor, sensitive.id)).after.religion, 'hinduism');
      await refused(decide(registrar, sensitive.caseId, 'approve'), 404);
    }));

    await check('records rules: who asked for a change sees only the fields they may see now', () => quiet(async () => {
      const s = await pupil();
      const asker = await person('Asker', [at('rule_all', units.fac.id)], units.fac.id);
      const change = (await records.registry(asker, s, { mobile: '0817777702', level: 'master' })).change;
      await db.updateUser(asker.id, { roles: [at('dean', units.fac.id)] });
      await require('../lib/grant-keeper').confirmHolders(db, asker.id);
      const now = await db.findUserById(asker.id);
      const seen = await records.changeView(now, change.id);
      assert.deepEqual([Object.keys(seen.after), seen.change.fields], [['level'], ['level']]);
      await db.updateUser(asker.id, { roles: [at('teacher', units.fac.id)] });
      await refused(records.changeView(await db.findUserById(asker.id), change.id), 404);
    }));

    await check('records rules: an import over two faculties shows an approver only the students in their units, and only a holder over all of them decides', () => quiet(async () => {
      const near = await pupil();
      const far = await pupilAway();
      await records.setConsent(near, true);
      const out = await records.importBatch(maker, [
        { student: near, values: { mobile: '+66817777703', religion: 'buddhism' } },
        { student: far, values: { mobile: '+66817777704' } },
      ]);
      assert.equal(out.pending, 2);
      assert.deepEqual(out.cases.map((c) => c.type), ['record.import', 'record.sensitive']);
      const c = await db.getCase(out.caseId);
      assert.equal(c.unitId, units.campus.id);
      assert.ok(!c.steps[0].assignees.includes(ids.registrar));
      await db.updateCase(c.id, { steps: c.steps.map((s) => ({ ...s, assignees: [...s.assignees, ids.registrar] })), participants: [...c.participants, ids.registrar] }, { expectedUpdatedAt: c.updatedAt });
      const list = await db.listRecordChanges({ caseId: c.id });
      const mine = await records.changeView(registrar, list.find((x) => x.userId === near.id).id);
      assert.equal(mine.rows, undefined, JSON.stringify(mine.rows));
      await refused(records.changeView(registrar, list.find((x) => x.userId === far.id).id), 404);
      await refused(decide(registrar, c.id, 'approve'), 404);
      await refused(records.guard(await db.getCase(c.id), { action: 'approve', user: registrar, onBehalfOf: null }), 403, 'not_your_step');
      await refused(records.guard(await db.getCase(c.id), { action: 'approve', user: registrar, onBehalfOf: judge.id }), 403, 'not_your_step');
      const whole = await records.changeView(judge, list[0].id);
      assert.equal(whole.rowsTotal, 1);
      assert.ok(!('religion' in whole.after) && !('religion' in whole.rows[0].after));
      await decide(judge, c.id, 'approve');
      assert.equal((await valuesOf(far)).mobile, '+66817777704');
      assert.equal((await valuesOf(near)).religion, undefined, 'the sensitive part waits for its own approval');
    }));

    await check('records rules: escalation and SLA runs never give a case to someone without the right, and drop an approver who lost it', () => quiet(async () => {
      const s = await pupil();
      const asker = await person('Short registrar', [at('rule_all', units.dept.id)], units.dept.id);
      const name = { en: 'Own step', th: 'ขั้นตอน' };
      await engine.saveFlow('record.change', [{ id: 'own', name, approvers: [{ kind: 'role', roleId: 'rule_all' }], mode: 'any', slaHours: 1, escalateTo: { kind: 'role', roleId: 'admin' } }], admin);
      try {
        const change = (await records.submit(s, { group: 'other', values: { 'other.interests': 'SEALEDDELEG77' } })).change;
        assert.deepEqual((await db.getCase(change.caseId)).steps[0].assignees, [asker.id]);
        const later = createEngine({ db, access, settings: w.settings, mail: null, features: () => ({ on: () => true }), now: () => Date.now() + 5 * 3600e3 });
        await later.runSla();
        assert.deepEqual((await db.getCase(change.caseId)).steps[0].assignees, [asker.id], 'the admin is not escalated to');
        assert.deepEqual((await db.getCase(change.caseId)).steps[0].escalated, []);
        await db.updateUser(asker.id, { roles: [at('teacher', units.dept.id)] });
        await refused(decide(asker, change.caseId, 'approve'), 404);
        await later.runSla();
        const step = (await db.getCase(change.caseId)).steps[0];
        assert.ok(!step.assignees.includes(asker.id));
      } finally {
        await engine.saveFlow('record.change', null, admin);
      }
    }));

    await check('records rules: the sweep re-routes a moved student\'s case and an import, and only types that opt in', () => quiet(async () => {
      const s = await pupil();
      const change = (await records.submit(s, { group: 'other', values: { 'other.interests': 'sweep' } })).change;
      const other = await pupil();
      const batch = await records.importBatch(maker, [{ student: other, values: { level: 'master' } }]);
      for (const one of [s, other]) await db.updateUser(one.id, { orgUnitId: units.dept2.id, roles: [at('student', units.dept2.id)] });
      await engine.runSla();
      for (const caseId of [change.caseId, batch.caseId]) {
        const c = await db.getCase(caseId);
        assert.equal(c.unitId, units.dept2.id);
        assert.ok(c.steps[0].assignees.includes(ids.registrarOut) && !c.steps[0].assignees.includes(ids.registrar), caseId);
      }
      const types = new Map();
      const plain = createEngine({ db, access, settings: w.settings, features: () => ({ on: () => true }), types });
      plain.registerType('plain.case', { defaultSteps: [{ id: 'one', name: { en: 'One', th: 'หนึ่ง' }, approvers: [{ kind: 'permission', permission: 'records.approve' }], slaHours: 0 }] });
      const mover = await pupil();
      const c = await plain.start({ type: 'plain.case', subjectUserId: mover.id, createdBy: mover.id, payload: {} });
      await db.updateUser(mover.id, { orgUnitId: units.dept2.id });
      await plain.runSla();
      assert.equal((await db.getCase(c.id)).unitId, units.dept.id);
    }));

    await check('records rules: a batch whose changes all went stale is closed and writes nothing', () => quiet(async () => {
      const s = await pupil();
      const batch = await records.importBatch(maker, [{ student: s, values: { level: 'master' } }]);
      const edit = (await records.registry(maker, s, { level: 'doctoral' })).change;
      await decide(judge, edit.caseId, 'approve');
      assert.equal((await db.getCase(batch.caseId)).status, 'cancelled');
      assert.equal((await valuesOf(s)).level, 'doctoral');
    }));

    await check('records rules: a decided change keeps what it replaced, so the history of the student status can be read', () => quiet(async () => {
      const s = await pupil();
      for (const status of ['studying', 'leave']) await decide(judge, (await records.registry(maker, s, { status })).change.caseId, 'approve');
      const last = (await records.historyOf(judge, s)).history.filter((h) => h.action === 'applied');
      const views = [];
      for (const h of last) views.push(await records.changeView(judge, h.changeId));
      assert.deepEqual(views.map((v) => `${v.before.status}>${v.after.status}`).sort(), ['null>studying', 'studying>leave']);
    }));

    await check('records rules: results can be imported again with the same values and a newer "as of" date', () => quiet(async () => {
      const s = await pupil();
      for (const resultsAsOf of ['2026-09-01', '2026-11-01']) {
        const out = await records.importBatch(maker, [{ student: s, values: { gpax: 3.1 }, resultsAsOf }]);
        assert.equal(out.pending, 1, resultsAsOf);
        await decide(judge, out.caseId, 'approve');
        assert.equal((await records.view(s, s)).resultsAsOf, resultsAsOf);
      }
    }));

    await check('records rules: the import keeps waiting values sealed on disk and checks rights and consent again when it is saved', () => quiet(async () => {
      const s = await pupil();
      const importer = await person('Importer', [at('rule_all', units.fac.id)], units.fac.id);
      const dir = path.join(w.tmp, 'imports-rules');
      const tokens = imports.createTokenStore(dir);
      const csv = `student_id,other_interests\n${s.studentId},SEALEDTOKENFILE75\n`;
      const seen = await imports.preview(type, Buffer.from(csv), ctxFor(importer), tokens);
      assert.ok(seen.token, JSON.stringify(seen.errors));
      const kept = fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).join('');
      assert.ok(kept && !kept.includes('SEALEDTOKENFILE75'), 'the waiting file is sealed');
      await db.updateUser(importer.id, { roles: [at('dean', units.fac.id)] });
      const out = await imports.commit(type, { token: seen.token, skipInvalid: true }, ctxFor(importer), tokens, { prove: async () => {} }).catch((err) => ({ refused: err.code }));
      assert.ok(out.refused || (!out.pending && out.errors.length), JSON.stringify(out));
      const bad = await imports.preview(type, Buffer.from(`student_id,religion,curriculum_id\n${s.studentId},islam,\n${(await pupil()).studentId},,no-such-curriculum\n`), ctxFor(maker), tokens);
      assert.deepEqual(bad.errors.map((e) => `${e.column}:${e.code}`).sort(), ['curriculum_id:invalid', 'religion:consent_required']);
    }));

    await check('records rules: what is exported imports back unchanged, and no exported cell starts a spreadsheet formula', () => quiet(async () => {
      const s = await pupil();
      const values = fullValues(F, geo);
      Object.assign(values, { curriculumId: null, majorId: '=HYPERLINK("http://example.org")', 'previous.institution': { th: 'Old College', en: '' }, 'guardian.name': { th: '', en: 'Guardian Only' }, 'current.province': null, 'birth.date': '2001-02-03' });
      const now = await db.getStudentRecord(s.id);
      await db.saveStudentRecord({ userId: s.id, ...records.shapeOf(values, '2026-10-01', { given: true, at: new Date().toISOString() }) }, { expectedVersion: now ? now.version : 0 });
      const ctx = ctxFor(maker);
      const proof = require('../../server/lib/proof');
      proof.registerProofPurpose('records.export', { permission: 'records.manage', feature: 'studentRecords' });
      const signer = { ...maker, passwordHash: '', twoFactor: null };
      const findUserById = db.findUserById;
      db.findUserById = async (id) => (id === signer.id ? { ...(await findUserById.call(db, id)), passwordHash: '', twoFactor: null } : findUserById.call(db, id));
      const chunks = [];
      try {
        const { token } = await proof.createProof({ db, auth: ctx.auth, audit() {} }).issueToken(ctx.req, signer, { purpose: 'records.export' });
        ctx.req.headers[proof.TOKEN_HEADER] = token;
        await imports.sendExport({ writeHead() {}, setHeader() {}, end: (b) => chunks.push(b) }, type, ctx, { format: 'csv', query: new URLSearchParams() });
      } finally {
        db.findUserById = findUserById;
      }
      const lines = chunks.join('').replace(/^﻿/, '').trim().split(/\r?\n/);
      const row = lines.find((l) => l.includes(s.studentId));
      assert.ok(row.includes('"\'=HYPERLINK'), row);
      assert.ok(!/(^|,)"[=+@]/.test(row), row);
      const tokens = imports.createTokenStore(path.join(w.tmp, 'imports-round'));
      const back = await imports.preview(type, Buffer.from(`${lines[0]}\n${row}\n`), ctxFor(maker), tokens);
      assert.deepEqual(back.errors, []);
      const out = await imports.commit(type, { token: back.token }, ctxFor(maker), tokens, { prove: async () => {} });
      assert.equal(out.pending, 0, JSON.stringify((await db.listRecordChanges({ userId: s.id })).map((c) => c.fields)));
    }));

    await check('records rules: the data quality report lists empty required fields of students in scope and no values', () => quiet(async () => {
      const s = await pupil();
      const far = await pupilAway();
      const report = await records.quality(registrar, { limit: 100 });
      const mine = report.items.find((i) => i.student.id === s.id);
      assert.ok(mine.missing.includes('birth.date') && mine.missing.includes('name.th') && !mine.missing.includes('name.en'));
      assert.ok(!report.items.some((i) => i.student.id === far.id), 'not outside the units');
      assert.ok(!report.required.some((k) => F.isSensitiveField(k)));
      assert.equal(report.counts['birth.date'] >= 1, true);
      assert.deepEqual(Object.keys(mine).sort(), ['missing', 'student']);
      assert.equal((await records.quality(admin, {})).items.length, 0);
    }));

    await check('records rules: the settable lists take new items with both names, rename built-in ones, and leave the other lists alone', () => quiet(async () => {
      const { readList, saveList } = require('../../server/lib/records/lists');
      const value = readList({ list: 'admissionMethod', items: [{ key: 'scholarship', name: { en: 'Scholarship', th: 'ทุนการศึกษา' } }, { key: 'quota', name: { en: 'Regional quota', th: 'โควตาภูมิภาค' } }] }, w.settings);
      saveList(w.settings, value);
      const list = records.listsView().lists.admissionMethod;
      assert.equal(list.find((x) => x.key === 'quota').name.en, 'Regional quota');
      assert.ok(list.some((x) => x.key === 'portfolio'), 'built-in items stay');
      assert.ok((await records.registry(maker, await pupil(), { 'admission.method': 'scholarship' })).change.id);
      assert.throws(() => readList({ list: 'religion', items: [{ key: 'x', name: { en: 'x', th: 'x' } }] }, w.settings), /invalid_fields/);
      assert.throws(() => readList({ list: 'level', items: [{ key: 'x', name: { th: 'x' } }] }, { get: () => ({ languages: { en: { enabled: true } } }) }), /invalid_fields/);
    }));

    await check('records rules: a directory account fills the institution email of its provider until the registrar writes one', () => quiet(async () => {
      const s = await person('Pupil Directory', [at('student', units.dept.id)], units.dept.id, { directoryId: `google:test|${crypto.randomBytes(4).toString('hex')}` });
      const seen = await records.view(s, s);
      assert.equal(seen.record['email.google'], s.email);
      assert.equal(seen.record['email.microsoft'], undefined);
    }));

    await check('records rules: certificates take education fields only, and a Thai date shows the Buddhist year', () => {
      const { SOURCES } = require('../../server/lib/records/docgen');
      for (const [name, key] of SOURCES) assert.equal(F.BY_KEY.get(key).group, 'education', name);
      const docgen = require('../../server/lib/docgen');
      assert.match(docgen.formatDate('2001-02-03T00:00:00Z', 'th', 'UTC'), /2544/);
      assert.match(docgen.formatDate('2001-02-03T00:00:00Z', 'en', 'UTC'), /2001/);
    });

    await check('records rules: nobody gains a records right through their own move, a renamed or reopened unit, or while the system is off', () => quiet(async () => {
      const guard = require('../../server/lib/records/self-grant');
      const { createAccess } = require('../../server/lib/access');
      const holder = await person('Holder', [at('rule_all', units.dept.id)], units.dept.id);
      const gained = (change) => guard.gainedBySelf(access, holder, change);
      assert.equal(gained({ self: { roles: [at('rule_all', units.fac.id)] } }).length, 5, 'a wider scope');
      assert.equal(gained({ self: { roles: [at('rule_all', units.dept.id), at('rule_all', null)] } }).length, 0, 'the same reach');
      const helper = await person('Helper admin', [at('admin', units.top.id), at('rule_helper', null)], units.top.id);
      const roles = access.roles().map((r) => (r.id === 'rule_helper' ? { ...r, permissions: ['requests.own', 'records.view'] } : r));
      assert.deepEqual(guard.gainedBySelf(access, helper, { roles }), ['records.view'], 'a right over no unit counts');
      const off = createAccess({}, { features: { on: (key) => key !== 'studentRecords' } });
      await off.reload(db);
      assert.deepEqual(guard.gainedBySelf(off, helper, { roles }), ['records.view'], 'the system being off changes nothing');
      const list = access.tree().list.map((u) => (u.id === units.fac2.id ? { ...u, name: { en: 'Renamed', th: 'Renamed' } } : u));
      const staffWith = access.roles().map((r) => (r.id === 'staff' ? { ...r, permissions: [...r.permissions, 'records.view'] } : r));
      const before = createAccess({});
      before.useOrg({ units: access.tree().list, roles: staffWith });
      const oldForm = { id: 'old-form', active: true, role: 'staff', faculty: '', staffFaculties: ['Renamed'] };
      assert.deepEqual(guard.gainedBySelf(before, oldForm, { units: list }), ['records.view'], 'a scope kept by faculty name');
      assert.deepEqual(guard.gainedByMove(access, holder, units.dept2.id, units.dept.id).length, 5);
      assert.deepEqual(guard.gainedByMove(access, maker, units.dept2.id, units.dept.id), []);
      assert.deepEqual(guard.gainedByMove(access, admin, units.dept2.id, units.dept.id), [], 'oversight is no reach');
    }));

    await check('records rules: directory sync neither maps a role with a records right nor moves an account into the reach of who runs it', () => {
      const { makePlan, mappingProblem } = require('../../server/lib/dirsync/plan');
      assert.equal(mappingProblem(access, { roleId: 'dean', unitId: units.fac.id }), 'role_privileged');
      const actor = { id: 'sync-actor', active: true, orgUnitId: units.fac.id, roles: [at('admin', units.top.id), at('dean', units.fac.id)] };
      const moved = { id: 'sync-pupil', active: true, name: 'Moved', email: 'moved@example.org', studentId: 'moved-001', directoryId: 'google:t|p1', orgUnitId: units.dept2.id, roles: [at('student', units.dept2.id)] };
      const mappings = [{ scope: 'group:a', roleId: 'student', unitId: units.dept.id }, { scope: 'group:b', roleId: 'student', unitId: units.dept2.id }];
      const seenPerson = { key: 'p1', enabled: true, verified: true, name: 'Moved', email: 'moved@example.org' };
      const other = { key: 'p2', enabled: true, verified: true, name: 'Other', email: 'other@example.org', employeeId: 'other-002' };
      const run = (actors) => makePlan({ answer: { prefix: 'google:t', lists: [[seenPerson], [other]] }, users: [moved], mappings, access, domains: ['example.org'], actors });
      const held = run([actor]);
      assert.deepEqual([held.update.length, held.conflicts.map((c) => c.reason)], [0, ['records_scope']]);
      assert.deepEqual(run([]).update.map((u) => u.changes), [['roles']], 'others still move accounts');
      assert.deepEqual(run([admin]).update.map((u) => u.changes), [['roles']], 'an admin without records rights still moves accounts');
    });

    await check('records rules: directory sync neither makes an account nor renames one to a name with control or text-direction characters', () => {
      const { makePlan } = require('../../server/lib/dirsync/plan');
      const linked = { id: 'sync-named', active: true, name: 'Plain Name', email: 'named@example.org', studentId: 'named-001', directoryId: 'google:t|n1', orgUnitId: units.dept.id, roles: [at('student', units.dept.id)] };
      const mappings = [{ scope: 'group:a', roleId: 'student', unitId: units.dept.id }];
      const people = [
        { key: 'n1', enabled: true, verified: true, name: 'Plain\n    Role and unit: admin', email: 'named@example.org' },
        { key: 'n2', enabled: true, verified: true, name: 'Eve\u202eevil', email: 'eve@example.org', employeeId: 'eve-002' },
        { key: 'n3', enabled: true, verified: true, name: 'สมชาย ใจดี', email: 'somchai@example.org', employeeId: 'somchai-003' },
      ];
      const plan = makePlan({ answer: { prefix: 'google:t', lists: [people] }, users: [linked], mappings, access, domains: ['example.org'] });
      assert.deepEqual(plan.create.map((c) => c.name), ['สมชาย ใจดี']);
      assert.deepEqual(plan.update, []);
      assert.deepEqual(plan.conflicts.map((c) => [c.reason, c.name]), [['name_not_allowed', 'Plain[U+000A]    Role and unit: admin'], ['name_not_allowed', 'Eve[U+202E]evil']]);
    });

    await check('records rules: every write route of the system has a try-out decision', () => {
      const { listRoutes } = require('./fuzz-routes');
      const { createDemoGuard } = require('../../server/lib/demo-guard');
      const decided = {
        'POST /api/admin/records/lists': 'locked',
        'POST /api/records/me/changes': 'open',
        'POST /api/records/me/consent': 'open',
        'POST /api/records/me/evidence': 'open',
        'POST /api/records/changes/:id/confirm': 'open',
        'POST /api/records/changes/:id/withdraw': 'open',
        'POST /api/records/:userId/registry': 'open',
      };
      const written = listRoutes(root).filter((r) => r.file === 'records.js' && !r.key.startsWith('GET ')).map((r) => r.key).sort();
      assert.deepEqual(written, Object.keys(decided).sort());
      const tryOut = createDemoGuard({ access, protectedIds: ['try-out'], uploadBytes: 1e6, quotaBytes: 1e7 });
      for (const [key, want] of Object.entries(decided)) {
        const [method, pattern] = key.split(' ');
        let got = 'open';
        try {
          tryOut.before({ method, pathname: pattern.replace(':id', 'rc_x').replace(':userId', 'someone'), user: { id: 'try-out', active: true, roles: [] } });
        } catch (err) {
          assert.equal(err.code, 'demo_locked');
          got = 'locked';
        }
        assert.equal(got, want, key);
      }
    });

    await check('records rules: the start-up step runs again without changing anything and leaves roles an admin changed', () => quiet(async () => {
      const { makeRecords, grantRoles, GRANTS } = require('../../server/lib/records/migrate');
      const s = await pupil();
      assert.ok((await makeRecords({ db, access, settings: w.settings, records, backup: false })).made >= 1);
      const row = await db.getStudentRecord(s.id);
      assert.deepEqual(row.open, { 'name.en': 'Pupil Rules' });
      assert.equal((await makeRecords({ db, access, settings: w.settings, records, backup: false })).made, 0);
      assert.deepEqual(await db.getStudentRecord(s.id), row);
      assert.deepEqual(await grantRoles({ db, access, settings: w.settings }), []);
      const plain = require('../../server/lib/permissions').defaultRoles({}).map((r) => (r.id === 'dean' ? { ...r, permissions: ['requests.own'] } : r));
      const given = [];
      let saved = {};
      await grantRoles({
        db: { listRoles: async () => plain, updateRole: async (id) => given.push(id) },
        access: { reload: async () => {} },
        settings: { getOverrides: () => saved, saveOverrides: (o) => { saved = o; }, audit() {} },
      });
      assert.deepEqual(given.sort(), Object.keys(GRANTS).filter((id) => id !== 'dean').sort());
    }));

    await check('records rules: without SCX_RECORDS_KEY every write refuses and nothing is stored', () => quiet(async () => {
      const { makeRecords } = require('../../server/lib/records/migrate');
      const s = await pupil();
      const ready = (await records.submit(s, { group: 'other', values: { 'other.interests': 'SEALEDBEFORE72' } })).change;
      const key = require('../../server/lib/vault');
      const kept = key.seal('records', Buffer.from('probe'));
      const fresh = await pupil();
      const keys = { SCX_RECORDS_KEY: crypto.randomBytes(32).toString('base64url') };
      const snapshot = async () => JSON.stringify([await db.getStudentRecord(fresh.id), await db.listRecordChanges({ userId: fresh.id }), await db.getRecordChange(ready.id)]);
      const start = await snapshot();
      const original = w.keys;
      try {
        keyVault({});
        const no = (promise) => refused(promise, 503, 'records_key_missing');
        await no(records.submit(fresh, { group: 'other', values: { 'other.interests': 'SEALEDDISABLE76' } }));
        await no(records.setConsent(fresh, true));
        await no(records.saveEvidence(fresh, pdf()));
        await no(records.registry(maker, fresh, { level: 'master' }));
        await no(records.importBatch(maker, [{ student: fresh, values: { level: 'master' } }]));
        await refused(decide(judge, ready.caseId, 'approve'), 503, 'records_key_missing');
        assert.equal((await makeRecords({ db, access, settings: w.settings, records, backup: false })).made, 0);
        assert.equal(await snapshot(), start);
        keyVault(keys);
        await no(records.changeView(judge, ready.id));
      } finally {
        keyVault(original);
      }
      assert.equal(key.open('records', kept).toString(), 'probe');
    }));

    await check('records rules: no sealed value is readable in the store, adapter rows, cases, the audit, decided mails, import files or the log', () => quiet(async () => {
      await db.close();
      const texts = {
        store: fs.readFileSync(w.file, 'utf8'),
        rows: w.writes.join('\n'),
        cases: JSON.stringify(await w.raw.listCases({ limit: 1000 })),
        audit: JSON.stringify(w.audits),
        mails: w.mails.filter((m) => !m.includes('Confirm your personal email')).join('\n'),
        log: said.join('\n'),
      };
      const found = [];
      for (const [where, text] of Object.entries(texts)) for (const word of SEALED_WORDS) if (text.toLowerCase().includes(word.toLowerCase())) found.push(`${word} in ${where}`);
      assert.deepEqual(found, []);
      assert.ok(texts.audit.includes('record_change_requested') && texts.mails.includes('caseTask'), 'there was something to search');
    }));
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

module.exports = { recordRuleChecks };
