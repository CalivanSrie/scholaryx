'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const RECORDS_KEY = crypto.randomBytes(32).toString('base64url');
const ADVISOR_KEYS = ['mobile', 'email.personal', 'email.google', 'email.microsoft', 'guardian.phone'];
const ALL = ['education', 'results', 'contact', 'family', 'sensitive', 'income'];
const MARKERS = {
  'other.interests': 'MARKINTEREST91',
  'registered.number': 'MARKNUM92',
  'guardian.name': { th: 'MARKGUARDTH93', en: 'MARKGUARDEN93' },
  'email.personal': 'markmail94@example.org',
  mobile: '+66899990094',
  religion: 'hinduism',
  'father.income': '50k-100k',
};

async function refused(promise, status, code) {
  let err = null;
  try {
    await promise;
  } catch (e) {
    err = e;
  }
  assert.ok(err, `expected ${status} ${code || ''}, but it went through`);
  assert.equal(err.status, status, `${err.status} ${err.code} (${err.message})`);
  if (code) assert.equal(err.code, code);
  return err;
}

const pdf = () => Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');

function recording(db, writes) {
  return new Proxy(db, {
    get(target, key) {
      const v = target[key];
      if (typeof v !== 'function') return v;
      if (typeof key === 'string' && /^(create|update|save|apply|add|set)/.test(key)) {
        return (...args) => {
          writes.push(`${key} ${JSON.stringify(args)}`);
          return v.apply(target, args);
        };
      }
      return v.bind(target);
    },
  });
}

async function world(root) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const approvals = require('../../server/lib/approvals');
  const { grantRoles } = require('../../server/lib/records/migrate');
  const secrets = { SCX_RECORDS_KEY: RECORDS_KEY, SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url') };
  require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-records-'));
  const file = path.join(tmp, 'db.json');
  const raw = await createDb({ adapter: 'json', json: { file, seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  const writes = [];
  const db = recording(raw, writes);
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'rc-campus');
  const fac = await unit('faculty', campus.id, 'rc-faculty');
  const dept = await unit('department', fac.id, 'rc-dept');
  const fac2 = await unit('faculty', campus.id, 'rc-faculty2');
  const dept2 = await unit('department', fac2.id, 'rc-dept2');
  let overrides = {};
  const audits = [];
  const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; }, privateDir: tmp };
  const access = createAccess({});
  await access.reload(db);
  await grantRoles({ db, access, settings });
  await db.createRole({ id: 'rec_sensitive', name: { en: 'Counsellor', th: 'ผู้ให้คำปรึกษา' }, permissions: ['records.view', 'records.sensitive'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'rec_income', name: { en: 'Scholarships', th: 'งานทุน' }, permissions: ['records.income'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  let n = 0;
  async function person(label, roles, home) {
    n += 1;
    const id = `rc${n}${crypto.randomBytes(2).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles });
    return made.id;
  }
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const ids = {
    student: await person('นักศึกษา ทดสอบ', [at('student', dept.id)], dept.id),
    student2: await person('Student Two', [at('student', dept2.id)], dept2.id),
    teacher: await person('Teacher Advisor', [at('teacher', dept.id)], dept.id),
    teacher2: await person('Teacher Other', [at('teacher', dept.id)], dept.id),
    head: await person('Head In', [at('department_head', dept.id)], dept.id),
    headOut: await person('Head Out', [at('department_head', dept2.id)], dept2.id),
    dean: await person('Dean In', [at('dean', fac.id)], fac.id),
    registrar: await person('Registrar A', [at('registrar', fac.id)], fac.id),
    registrar2: await person('Registrar B', [at('registrar', fac.id)], fac.id),
    registrarOut: await person('Registrar Out', [at('registrar', fac2.id)], fac2.id),
    counsellor: await person('Counsellor', [at('rec_sensitive', fac.id)], fac.id),
    finance: await person('Scholarships', [at('rec_income', fac.id)], fac.id),
    admin: await person('Admin', [at('admin', top.id)], top.id),
    studentRegistrar: await person('Student Registrar', [at('student', dept.id), at('registrar', fac.id)], dept.id),
  };
  await db.updateUser(ids.student, { advisorId: ids.teacher, advisorRecords: ids.teacher });
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const mails = [];
  const mail = new Proxy({}, { get: (_, kind) => (typeof kind === 'string' ? (...a) => mails.push(JSON.stringify({ kind, a })) : undefined) });
  const off = new Set(['grades']);
  const features = { on: (k) => !off.has(k) };
  const engine = createEngine({ db, access, settings, mail, features: () => features });
  approvals.registerTypes();
  const ctx = { db, settings, access, features, workflow: engine, mail, uploads: { dir: path.join(tmp, 'uploads') } };
  const records = approvals.attach(ctx).records;
  const user = async (key) => db.findUserById(ids[key]);
  return { tmp, keys: secrets, file, raw, db, writes, audits, mails, settings, access, engine, records, ids, user, off, units: { top, campus, fac, dept, fac2, dept2 } };
}

function fullValues(F, geo) {
  const province = geo.provinces()[0].id;
  const district = geo.districtsOf(province)[0].id;
  const subdistrict = geo.subdistrictsOf(district)[0].id;
  const out = {};
  for (const f of F.FIELDS) {
    if (f.source || F.INTL_TEXT.includes(f.key.slice(f.key.lastIndexOf('.') + 1))) continue;
    let v;
    if (f.type === 'text') v = f.pattern ? '12345678901' : `T${f.key.replace(/\W/g, '')}`.slice(0, f.max || 60);
    else if (f.type === 'text2') v = { th: 'ไทย', en: 'English' };
    else if (f.type === 'date') v = '2001-02-03';
    else if (f.type === 'phone') v = '+66812345678';
    else if (f.type === 'email') v = 'someone@example.org';
    else if (f.type === 'province') v = province;
    else if (f.type === 'district') v = district;
    else if (f.type === 'subdistrict') v = subdistrict;
    else if (f.type === 'postcode') v = '10200';
    else if (f.type === 'number') v = f.key === 'gpax' ? 3.5 : f.key === 'admission.year' ? 2022 : 100;
    else if (f.type === 'curriculum') v = 'no-such-curriculum';
    else v = F.listOf(F.listName(f))[0].key;
    out[f.key] = v;
  }
  return { ...out, ...MARKERS };
}

async function recordChecks({ check, root }) {
  const F = require('../../server/lib/records/fields');
  const geo = require('../../server/lib/geo');
  const w = await world(root);
  const { db, records, engine, ids } = w;
  const decide = async (who, caseId, action, note = '') => {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await w.user(who), { action, version: c.version, note }, { prove: async () => {} });
  };
  const current = async (who = 'student') => (await records.readRecord(await w.user(who))).values;

  try {
    await check('records: 65 fields in nine groups, each with Thai and English names, the edit kind and a known type', async () => {
      assert.equal(F.FIELDS.length, 78, '65 rows, one of them (admission) with a year and a date, two for the programme, and five more for each of the two addresses (country, two lines, city, region)');
      assert.equal(new Set(F.KEYS).size, F.KEYS.length);
      for (const f of F.FIELDS) {
        assert.ok(F.GROUPS.includes(f.group) && F.EDITS.includes(f.edit) && f.name.th && f.name.en, f.key);
        if (f.type.startsWith('select:')) assert.ok(F.listOf(F.listName(f)), f.key);
      }
      for (const key of ['religion', 'bloodGroup', 'other.disability']) assert.equal(F.BY_KEY.get(key).sensitive, true, key);
      for (const key of ['father.income', 'mother.income', 'guardian.income']) assert.equal(F.BY_KEY.get(key).income, true, key);
      assert.equal(F.listOf('nationality').length, 249, 'ISO 3166 countries');
      assert.deepEqual([...F.OPEN_KEYS].every((k) => F.BY_KEY.get(k).group === 'education'), true, 'only the education group is kept open');
    });

    const student = await w.user('student');
    const full = fullValues(F, geo);
    const saved = await db.saveStudentRecord({ userId: student.id, ...records.shapeOf(full, '2026-10-01') }, { expectedVersion: (await db.getStudentRecord(student.id) || { version: 0 }).version });
    assert.equal(saved.version >= 1, true);
    const student2 = await w.user('student2');
    await db.saveStudentRecord({ userId: student2.id, ...records.shapeOf(full, '2026-10-01') }, { expectedVersion: (await db.getStudentRecord(student2.id) || { version: 0 }).version });

    const keysOf = (classes) => {
      if (!classes) return null;
      const out = new Set(F.FIELDS.filter((f) => classes.includes(f.cls)).map((f) => f.key));
      if (classes.includes('advisor')) ADVISOR_KEYS.forEach((k) => out.add(k));
      return [...out].sort();
    };
    const INSIDE = {
      teacher: ['education', 'results', 'advisor'],
      teacher2: null,
      head: ['education', 'results'],
      headOut: null,
      dean: ['education', 'results'],
      registrar: ['education', 'results', 'contact', 'family'],
      registrar2: ['education', 'results', 'contact', 'family'],
      registrarOut: null,
      counsellor: ['education', 'results', 'sensitive', 'income'],
      finance: ['education', 'income'],
      admin: null,
      student2: null,
    };
    const OUTSIDE = {
      teacher: null, teacher2: null, head: null, headOut: ['education', 'results'], dean: null, registrar: null, registrar2: null,
      registrarOut: ['education', 'results', 'contact', 'family'], counsellor: null, finance: null, admin: null, student: null,
    };

    await check('records: every role × field group × inside or outside the unit sees exactly the table of the spec, cut on the server', async () => {
      const wrong = [];
      const run = async (target, table) => {
        const subject = await w.user(target);
        const present = new Set(Object.keys((await records.view(subject, subject)).record));
        for (const [who, classes] of Object.entries(table)) {
          const viewer = await w.user(who);
          let got = null;
          try {
            got = Object.keys((await records.view(viewer, subject)).record).sort();
          } catch (err) {
            if (err.status !== 404) throw err;
          }
          const all = keysOf(classes);
          const want = all ? all.filter((k) => present.has(k)) : null;
          if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${who} → ${target}: got ${got ? got.length : 'none'} fields, want ${want ? want.length : 'none'}`);
        }
      };
      await run('student', { student: ALL, ...INSIDE });
      await run('student2', { student2: ALL, ...OUTSIDE });
      assert.deepEqual(wrong, []);
    });

    await check('records: opening another person\'s record is logged, and the student sees who opened it', async () => {
      const before = (await records.viewsOf(student)).views.length;
      await records.view(await w.user('registrar'), student);
      await records.view(student, student);
      const after = (await records.viewsOf(student)).views;
      assert.equal(after.length, before + 1, 'the owner\'s own look is not logged');
      assert.equal(after[0].viewer.name, 'Registrar A');
    });

    let mobileChange;
    await check('records: a change waits for approval and the current value stays until then; the payload has the change id and field names only', async () => {
      const out = await records.submit(student, { group: 'personal', values: { mobile: '0811111111' } });
      mobileChange = out.change;
      assert.equal(out.change.status, 'pending');
      assert.equal((await current()).mobile, MARKERS.mobile, 'not changed yet');
      const c = await db.getCase(out.change.caseId);
      assert.equal(c.type, 'record.change');
      assert.deepEqual(Object.keys(c.payload).sort(), ['changeId', 'fields', 'group', 'kind']);
      assert.deepEqual(c.payload.fields, ['mobile']);
      const view = await records.view(student, student);
      assert.equal(view.record.mobile, MARKERS.mobile);
      assert.ok(view.pending.some((p) => p.id === out.change.id && p.fields.includes('mobile')));
      await refused(records.submit(student, { group: 'personal', values: { 'email.personal': 'x@example.org' } }), 409, 'change_pending');
    });

    await check('records: nobody approves their own change: the student, the registrar who asked, an importer, a registrar whose own record is in the change', async () => {
      await refused(decide('student', mobileChange.caseId, 'approve'), 403, 'own_case');
      const reg = await records.registry(await w.user('registrar'), await w.user('studentRegistrar'), { 'other.interests': 'edited by registrar A' });
      await refused(decide('registrar', reg.change.caseId, 'approve'), 403, 'own_case');
      await refused(decide('studentRegistrar', reg.change.caseId, 'approve'), 403);
      const c = await db.getCase(reg.change.caseId);
      assert.ok(!c.steps[0].assignees.includes(ids.registrar) && !c.steps[0].assignees.includes(ids.studentRegistrar), 'neither is asked');
      await refused(records.guard(c, { action: 'approve', user: await w.user('studentRegistrar'), onBehalfOf: null }), 403, 'own_change');
      await decide('registrar2', reg.change.caseId, 'approve');
      assert.equal((await current('studentRegistrar'))['other.interests'], 'edited by registrar A');
      const batch = await records.importBatch(await w.user('registrar'), [{ student: await w.user('studentRegistrar'), values: { 'other.interests': 'from a file' } }]);
      await refused(decide('registrar', batch.caseId, 'approve'), 403, 'own_case');
      await refused(records.guard(await db.getCase(batch.caseId), { action: 'approve', user: await w.user('studentRegistrar'), onBehalfOf: null }), 403, 'own_change');
      await decide('registrar2', batch.caseId, 'reject', 'not now');
      assert.equal((await current('studentRegistrar'))['other.interests'], 'edited by registrar A', 'rejected import wrote nothing');
    });

    await check('records: rejected, withdrawn and sent-back changes write nothing; an approved one writes and keeps only field names in the history', async () => {
      await refused(decide('registrar', mobileChange.caseId, 'reject'), 400);
      await decide('registrar', mobileChange.caseId, 'reject', 'wrong number');
      assert.equal((await db.getRecordChange(mobileChange.id)).status, 'rejected');
      assert.equal((await current()).mobile, MARKERS.mobile);

      const again = (await records.submit(student, { group: 'personal', values: { mobile: '0822222222' } })).change;
      await records.withdraw(student, again.id);
      assert.equal((await db.getRecordChange(again.id)).status, 'withdrawn');
      assert.equal((await current()).mobile, MARKERS.mobile);

      const third = (await records.submit(student, { group: 'personal', values: { mobile: '0833333333' } })).change;
      await decide('registrar', third.caseId, 'return', 'add the area code');
      assert.equal((await db.getRecordChange(third.id)).status, 'returned');
      assert.equal((await current()).mobile, MARKERS.mobile);

      const fourth = (await records.submit(student, { group: 'personal', values: { mobile: '0844444444' } })).change;
      await refused(records.withdraw(await w.user('registrar'), fourth.id), 404);
      await decide('registrar', fourth.caseId, 'approve');
      assert.equal((await db.getRecordChange(fourth.id)).status, 'applied');
      assert.equal((await current()).mobile, '+66844444444');
      const history = (await records.historyOf(student, student)).history;
      assert.ok(history.some((h) => h.action === 'applied' && h.fields.includes('mobile')));
      assert.ok(history.every((h) => !JSON.stringify(h).includes('844444444')), 'no values in the history');
    });

    await check('records: a change whose fields changed meanwhile is stale and writes nothing; its case is closed', async () => {
      const mine = (await records.submit(student, { group: 'other', values: { 'other.interests': 'chess' } })).change;
      const reg = (await records.registry(await w.user('registrar'), student, { 'other.interests': 'go' })).change;
      await decide('registrar2', reg.caseId, 'approve');
      assert.equal((await current())['other.interests'], 'go');
      assert.equal((await db.getRecordChange(mine.id)).status, 'stale');
      assert.equal((await db.getCase(mine.caseId)).status, 'cancelled');
      assert.equal((await current())['other.interests'], 'go', 'the stale change wrote nothing');

      const late = (await records.submit(student, { group: 'other', values: { 'other.interests': 'tennis' } })).change;
      const snapshot = await db.getStudentRecord(student.id);
      const { shapeOf } = records;
      await db.saveStudentRecord({ userId: student.id, ...shapeOf({ ...(await current()), 'other.interests': 'swimming' }, '2026-10-01') }, { expectedVersion: snapshot.version });
      await refused(decide('registrar', late.caseId, 'approve'), 409, 'record_changed');
      await records.onDecided({ ...(await db.getCase(late.caseId)), status: 'approved', steps: [{ decisions: [{ action: 'approve' }] }] });
      assert.equal((await db.getRecordChange(late.id)).status, 'stale');
      assert.equal((await current())['other.interests'], 'swimming');
    });

    await check('records: fields that need evidence need an uploaded file; sensitive fields go to holders of records.sensitive only', async () => {
      await refused(records.submit(student, { group: 'personal', values: { 'birth.date': '2002-03-04' } }), 400, 'invalid_fields');
      const ev = (await records.saveEvidence(student, pdf())).evidence;
      const withProof = (await records.submit(student, { group: 'personal', values: { 'birth.date': '2002-03-04' }, evidenceFileId: ev.id })).change;
      assert.equal((await db.getCase(withProof.caseId)).type, 'record.evidence');
      const file = await records.evidenceOf(await w.user('registrar'), withProof.id);
      assert.equal(file.buffer.subarray(0, 5).toString(), '%PDF-');
      await refused(records.evidenceOf(await w.user('dean'), withProof.id), 404);
      const stored = fs.readdirSync(path.join(w.tmp, 'uploads', student.studentId, 'record-evidence'));
      assert.ok(stored.every((name) => !fs.readFileSync(path.join(w.tmp, 'uploads', student.studentId, 'record-evidence', name)).includes('%PDF')), 'evidence is sealed on disk');

      const sens = (await records.submit(student, { group: 'sensitive', values: { religion: 'none' }, consent: true })).change;
      const c = await db.getCase(sens.caseId);
      assert.equal(c.type, 'record.sensitive');
      assert.deepEqual(c.steps[0].assignees, [ids.counsellor]);
      await refused(decide('registrar', sens.caseId, 'approve'), 404, 'not_found');
      await decide('counsellor', sens.caseId, 'approve');
      assert.equal((await current()).religion, 'none');
      await refused(records.submit(student, { group: 'personal', values: { religion: 'islam' } }), 400, 'invalid_fields');
      await refused(records.submit(student, { group: 'education', values: { studentId: 'X' } }), 400, 'invalid_fields');
      await refused(records.submit(student, { group: 'education', values: { level: 'master' } }), 400, 'invalid_fields');
    });

    await check('records: an approved name change updates the account name in the same write; the other language is never guessed', async () => {
      assert.deepEqual(records.initialValues({ name: 'สมชาย ใจดี' }), { 'name.th': 'สมชาย ใจดี' });
      assert.deepEqual(records.initialValues({ name: 'Jane Doe' }), { 'name.en': 'Jane Doe' });
      const ev = (await records.saveEvidence(student, pdf())).evidence;
      const ch = (await records.submit(student, { group: 'education', values: { 'name.th': 'นักศึกษา ชื่อใหม่' }, evidenceFileId: ev.id })).change;
      assert.equal((await w.user('student')).name, 'นักศึกษา ทดสอบ');
      await decide('registrar', ch.caseId, 'approve');
      assert.equal((await w.user('student')).name, 'นักศึกษา ชื่อใหม่');
    });

    await check('records: addresses keep the district inside the province and the subdistrict inside the district', async () => {
      const [p1, p2] = geo.provinces();
      const d2 = geo.districtsOf(p2.id)[0];
      await refused(records.submit(student, { group: 'current', values: { 'current.province': p1.id, 'current.district': d2.id } }), 400, 'invalid_fields');
      await refused(records.submit(student, { group: 'current', values: { 'current.province': { abroad: true, typed: 'Tokyo' }, 'current.district': null, 'current.subdistrict': null } }), 400, 'invalid_fields');
      const none = Object.fromEntries(['province', 'district', 'subdistrict', 'number', 'building', 'moo', 'soi', 'road'].map((k) => [`current.${k}`, null]));
      const ok = (await records.submit(student, { group: 'current', values: { ...none, 'current.country': 'JP', 'current.city': 'Tokyo', 'current.postcode': '100-0001' } })).change;
      assert.equal(ok.status, 'pending');
    });

    await check('records: the student-records import checks rights and values, waits for another registrar, then writes; the export needs proof', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/records/imports');
      const type = imports.getType('student-records');
      assert.ok(type && type.permission === 'records.manage');
      assert.ok(imports.columnsOf(type, w.settings).length <= 76, 'fits the column limit of the import');
      const registrar = await w.user('registrar');
      const ctx = { db, settings: w.settings, access: w.access, auth: { listSessions: () => [] }, user: registrar, req: { headers: {} }, state: {} };
      const store = imports.createTokenStore(path.join(w.tmp, 'imports'));
      const s2 = await w.user('student2');
      const p = geo.provinces()[1];
      const d = geo.districtsOf(p.id)[0];
      const sd = geo.subdistrictsOf(d.id)[0];
      const csv = [
        'student_id,mobile,registered_province,registered_district,registered_subdistrict,religion,gpax,results_as_of',
        `${student.studentId},0855555555,${p.th},${d.en},${sd.id},,3.25,2026-11-01`,
        `${student.studentId},0866666666,,,,,,`,
        `${s2.studentId},0877777777,,,,,,`,
        `${student.studentId},,,,,islam,,`,
      ].join('\n');
      const preview = await imports.preview(type, Buffer.from(csv, 'utf8'), ctx, store);
      const codes = preview.errors.map((e) => `${e.line}:${e.column}:${e.code}`).sort();
      assert.ok(codes.includes('3:student_id:duplicate_in_file'), codes.join(' '));
      assert.ok(codes.includes('4:student_id:out_of_scope'), codes.join(' '));
      assert.ok(codes.includes('5:religion:not_allowed'), codes.join(' '));
      const out = await imports.commit(type, { token: preview.token, skipInvalid: true }, ctx, store, { prove: async () => {} });
      assert.equal(out.pending, 1);
      assert.equal((await current()).gpax, 3.5, 'nothing written before the approval');
      await refused(decide('registrar', out.caseId, 'approve'), 403, 'own_case');
      await decide('registrar2', out.caseId, 'approve');
      const now = await current();
      assert.equal(now.gpax, 3.25);
      assert.deepEqual([now['registered.province'], now['registered.district'], now['registered.subdistrict']], [p.id, d.id, sd.id]);
      assert.equal(now.mobile, '+66855555555');
      assert.equal((await records.view(student, student)).resultsAsOf, '2026-11-01');
      await refused(type.exportRows(ctx, new URLSearchParams()), 403, 'proof_needed');
    });

    await check('records: while grades are on, an import row with credits counted, credits earned or GPAX is refused with results_from_grades; other columns still pass', async () => {
      const imports = require('../../server/lib/imports');
      require('../../server/lib/records/imports');
      const type = imports.getType('student-records');
      const ctx = { db, settings: w.settings, access: w.access, auth: { listSessions: () => [] }, user: await w.user('registrar'), req: { headers: {} }, state: {} };
      if (type.prepare) await type.prepare(ctx);
      const row = (extra) => type.parseRow({ student_id: student.studentId, ...extra }, ctx);
      w.off.delete('grades');
      try {
        for (const column of ['credits_counted', 'credits_earned', 'gpax']) {
          const out = await row({ [column]: '3', results_as_of: '2026-06-01' });
          assert.ok((out.errors || []).some((x) => x.column === column && x.code === 'results_from_grades'), `${column}: ${JSON.stringify(out.errors)}`);
        }
        const all = await row({ credits_counted: '90', credits_earned: '88', gpax: '3.1', results_as_of: '2026-06-01' });
        assert.deepEqual((all.errors || []).filter((x) => x.code === 'results_from_grades').map((x) => x.column).sort(), ['credits_counted', 'credits_earned', 'gpax']);
        assert.equal((await row({ mobile: '0855555556' })).errors, undefined, 'other columns pass');
      } finally {
        w.off.add('grades');
      }
      assert.equal((await row({ gpax: '3.1', results_as_of: '2026-06-01' })).errors, undefined, 'with grades off the stored values may be imported again');
    });

    await check('records: no sealed value is readable in the json store, the rows sent to the adapter (what postgres stores), case payloads, the audit or mails', async () => {
      await db.close();
      const texts = {
        'json store': fs.readFileSync(w.file, 'utf8'),
        'adapter rows': w.writes.join('\n'),
        cases: JSON.stringify(await w.raw.listCases({ limit: 1000 })),
        audit: JSON.stringify(w.audits),
        mails: w.mails.join('\n'),
      };
      const needles = ['MARKINTEREST91', 'MARKNUM92', 'MARKGUARDTH93', 'MARKGUARDEN93', 'markmail94', '899990094', 'hinduism', '50k-100k', 'chess', 'tennis', 'swimming', 'Tokyo', '0811111111', '811111111', '844444444'];
      const found = [];
      for (const [where, text] of Object.entries(texts)) for (const n of needles) if (text.includes(n)) found.push(`${n} in ${where}`);
      assert.deepEqual(found, []);
      assert.ok(texts['json store'].includes('"sealed"'), 'the store has sealed parts');
    });
  } finally {
    await w.db.close();
    fs.rmSync(w.tmp, { recursive: true, force: true });
  }
}

async function recordHttpChecks({ check, call, signIn, student = { id: '64000001', password: 'scholaryx-demo' } }) {
  await check('records http: a student reads their own record, the lists and the field registry, without caching; another student\'s record is not found', async () => {
    await signIn(student.id, student.password);
    const me = await call('GET', '/api/records/me');
    assert.equal(me.status, 200, JSON.stringify(me.data));
    assert.ok(me.data.record && me.data.editable && Array.isArray(me.data.pending) && me.data.lists.religion);
    assert.equal(me.data.editable.mobile, 'S');
    assert.equal(me.data.editable['birth.date'], 'D');
    assert.ok(!('studentId' in me.data.editable));
    const lists = await call('GET', '/api/records/lists');
    assert.equal(lists.status, 200);
    assert.equal(lists.data.fields.length, 78);
    const page = await call('GET', '/record');
    assert.equal(page.status, 200);
    const change = await call('POST', '/api/records/me/changes', { body: { group: 'personal', values: { mobile: '0891234567' } } });
    assert.equal(change.status, 200, JSON.stringify(change.data));
    assert.equal(change.data.change.status, 'pending');
    const withdrawn = await call('POST', `/api/records/changes/${change.data.change.id}/withdraw`, { body: {} });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.data));
    assert.equal(withdrawn.data.change.status, 'withdrawn');
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', `/api/records/${encodeURIComponent(me.data.student.id)}`)).status, 404, 'an admin does not see records by default');
  });
}

module.exports = { recordChecks, recordHttpChecks, world, refused, pdf, fullValues };
