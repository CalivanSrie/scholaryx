'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const DAY = 864e5;
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const idem = () => crypto.randomBytes(12).toString('hex');
const ALLOWED = new Set(['admission.year', 'admission.date', 'admission.method', 'curriculumId', 'majorId', 'level', 'programType', 'status', 'name.th', 'name.en',
  'birth.date', 'nationality', 'mobile', 'email.personal', 'previous.qualification', 'previous.institution']);
const allowedKey = (k) => ALLOWED.has(k) || ((k.startsWith('registered.') || k.startsWith('current.')) && k !== 'registered.houseCode');

async function enrolWorld(root) {
  const w = await examWorld(root);
  const { db, access, settings, units, ctx } = w;
  settings.setSecret('SCX_ADMISSIONS_KEY', crypto.randomBytes(32).toString('base64url'));
  const createJson = require('../../server/db/admissions/admissions-json');
  const { ConflictError } = require('../../server/db');
  ctx.admissionsDb = await createJson({ file: path.join(w.tmp, 'admissions', 'admissions.json') }, { ConflictError });
  await db.createRole({ id: 'adm_office', name: { en: 'Admissions office', th: 'งานรับสมัคร' }, permissions: ['admissions.enrol', 'admissions.view', 'admissions.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  await db.createRole({ id: 'adm_viewer', name: { en: 'Admissions viewer', th: 'ผู้ดูใบสมัคร' }, permissions: ['admissions.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const make = async (label, roleId, unitId) => {
    const sid = `adm-${crypto.randomBytes(3).toString('hex')}`;
    return (await db.createUser({ studentId: sid, email: `${sid}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: unitId, roles: [{ roleId, scopeUnitId: unitId }] })).id;
  };
  Object.assign(w.ids, {
    enrolA: await make('Enrol Officer A', 'adm_office', units.fac.id),
    enrolB: await make('Enrol Officer B', 'adm_office', units.fac.id),
    enrolFar: await make('Enrol Officer Far', 'adm_office', units.fac2.id),
    viewer: await make('Applicant Viewer', 'adm_viewer', units.fac.id),
  });
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db);
  await access.reload(db);
  const enrol = require('../../server/lib/admissions/enrol');
  const x = require('../../server/lib/admissions').forCtx(ctx);
  const svc = enrol.forCtx(ctx);
  const adb = ctx.admissionsDb;
  await db.saveCurriculum({ id: 'cur-adm-1', code: 'ADM-CUR-1', unitId: units.dept.id, name: { en: 'Admissions Curriculum', th: 'หลักสูตรรับสมัคร' } });
  let roundNo = 0;
  async function round({ status = 'announced', unitId = units.fac.id, kind = 'quota', confirmBy = null } = {}) {
    roundNo += 1;
    const r = await adb.saveRound({ code: `T4R${roundNo}${crypto.randomBytes(2).toString('hex').toUpperCase()}`, unitId, kind, name: { en: `Round ${roundNo}`, th: `รอบ ${roundNo}` }, status, confirmBy, createdBy: w.ids.enrolA });
    const p = await adb.saveProgramme({ roundId: r.id, curriculumId: 'cur-adm-1', majorId: 'major-1', level: 'bachelor', programType: 'regular', seats: 9999 });
    return { round: r, programme: p };
  }
  let applicantNo = 0;
  async function application(r, { status = 'confirmed', values = {} } = {}) {
    applicantNo += 1;
    const email = `t4-applicant-${applicantNo}-${crypto.randomBytes(2).toString('hex')}@example.org`;
    const details = {
      'name.th': `ผู้สมัคร ทดสอบ${applicantNo}`, 'name.en': `Applicant Test${applicantNo}`, 'birth.date': '2007-05-01', nationality: 'TH', mobile: '0812345678',
      'email.personal': email, 'current.road': 'Thanon Test', religion: 'buddhism', bloodGroup: 'A', 'father.income': 'over100k', 'other.disability': 'none',
      nationalId: '1101700203451', 'registered.houseCode': '12345678901', ...values,
    };
    const a = await adb.saveApplicant({ emailHash: x.emailHash(email), emailSealed: x.seal(email), sealed: x.sealJson({ values: details }), lang: 'th' });
    const app = await adb.saveApplication({ roundId: r.round.id, applicantId: a.id, programmeIds: [r.programme.id], status }, { assignNumber: true });
    return { app, applicant: a, email };
  }
  const caseOf = async (out) => db.getCase(out.caseId);
  return { ...w, enrol, x, svc, adb, round, application, caseOf };
}

async function admissionsEnrolChecks({ check, root }) {
  const w = await enrolWorld(root);
  const { db, svc, adb, ids, user, decide, refused, eligible, round, application, mails, audits, engine } = w;
  const prove = async () => {};
  try {
    await check('admissions enrol: the student ID format is read safely (one {seq}, known parts, default when broken) and rendered with year and faculty digits', async () => {
      const { parseFormat, renderFormat, readSettings, DEFAULT_FORMAT } = w.enrol;
      assert.ok(parseFormat(DEFAULT_FORMAT));
      for (const bad of ['', '{YY}', '{seq:4}{seq:4}', '{YY}{seq:2}', '{YY}<b>{seq:4}', '{faculty:9}{seq:4}', 'x'.repeat(61)]) assert.equal(parseFormat(bad), null, bad);
      const r = renderFormat(parseFormat('S{YYYY}-{faculty:2}{seq:5}X'), { year: 2569, faculty: '7' });
      assert.deepEqual(r, { before: 'S2569-07', after: 'X', width: 5, counterKey: 'S2569-07_X' });
      assert.equal(renderFormat(parseFormat(DEFAULT_FORMAT), { year: 2569, faculty: '123' }).before, '6923');
      assert.deepEqual(readSettings({ retentionDays: 10, studentIdFormat: '{bad}' }), { retentionDays: 365, studentIdFormat: DEFAULT_FORMAT });
      assert.deepEqual(readSettings({ retentionDays: 400, studentIdFormat: '{YYYY}{seq:6}' }), { retentionDays: 400, studentIdFormat: '{YYYY}{seq:6}' });
    });

    const r1 = await round();
    const a1 = await application(r1);
    const a2 = await application(r1);
    const sent = await application(r1, { status: 'sent' });

    await check('admissions enrol: one or a batch of confirmed applicants goes to one approval case; the main database gets no applicant or application id in it', async () => {
      const officer = await user('enrolA');
      const list = await svc.applications(officer, r1.round.id, q());
      assert.deepEqual(list.items.map((i) => i.id).sort(), [a1.app.id, a2.app.id].sort());
      assert.equal(list.names, true);
      assert.ok(list.items.every((i) => i.name && i.name.th.startsWith('ผู้สมัคร')));
      const key = idem();
      const out = await svc.request(officer, r1.round.id, { applicationIds: [a1.app.id, a2.app.id], idemKey: key }, { prove });
      const again = await svc.request(officer, r1.round.id, { applicationIds: [a1.app.id, a2.app.id], idemKey: key }, { prove });
      assert.equal(again.caseId, out.caseId, 'the same key and body give the same case');
      await refused(svc.request(officer, r1.round.id, { applicationIds: [a1.app.id], idemKey: key }, { prove }), 'idempotency_mismatch', 409);
      const c = await w.caseOf(out);
      assert.equal(c.type, 'admissions.enrolment');
      assert.equal(c.payload.count, 2);
      const text = JSON.stringify(c);
      assert.ok(!text.includes(a1.app.id) && !text.includes(r1.round.id) && !text.includes(a1.applicant.id), 'the case holds the batch sealed');
      const waiting = await svc.applications(officer, r1.round.id, q());
      assert.ok(waiting.items.every((i) => i.waiting === c.reference));
      await refused(svc.request(officer, r1.round.id, { applicationIds: [a1.app.id], idemKey: idem() }, { prove }), 'enrol_pending', 409);
      await refused(svc.request(officer, r1.round.id, { applicationIds: [sent.app.id], idemKey: idem() }, { prove }), 'not_confirmed', 409);
      await refused(svc.request(officer, r1.round.id, { applicationIds: Array.from({ length: 201 }, () => `aa_${crypto.randomUUID()}`), idemKey: idem() }, { prove }), 'invalid_fields', 400);
      await refused(svc.request(officer, r1.round.id, { applicationIds: [a1.app.id], idemKey: 'short' }, { prove }), 'invalid_fields', 400);
      await refused(svc.request(officer, r1.round.id, { applicationIds: [a1.app.id], idemKey: idem(), nationalId: '1' }, { prove }), 'invalid_fields', 400);
      await refused(svc.request(await user('enrolFar'), r1.round.id, { applicationIds: [a1.app.id], idemKey: idem() }, { prove }), 'not_found', 404);
      await refused(svc.request(await user('viewer'), r1.round.id, { applicationIds: [a1.app.id], idemKey: idem() }, { prove }), 'forbidden', 403);
      await refused(svc.request(await user('admin'), r1.round.id, { applicationIds: [a1.app.id], idemKey: idem() }, { prove }), 'forbidden', 403);
      w.first = c;
    });

    await check('admissions enrol: four eyes: the asker, an admin and an officer of another faculty cannot approve; a second enrol holder can', async () => {
      const c = w.first;
      assert.equal(await eligible('enrolA', c.id), false, 'not the asker');
      assert.equal(await eligible('admin', c.id), false, 'admin never gets admissions rights');
      assert.equal(await eligible('enrolFar', c.id), false, 'not out of the round unit');
      assert.equal(await eligible('viewer', c.id), false, 'needs admissions.enrol');
      assert.equal(await eligible('enrolB', c.id), true);
    });

    await check('admissions enrol: on approval each applicant becomes a student account (unit of the curriculum, must change password, invited), a numbered student ID and a record with only the listed fields', async () => {
      const before = mails.filter((m) => m.kind === 'invitation').length;
      await decide('enrolB', w.first.id, 'approve');
      const done = await db.getCase(w.first.id);
      assert.equal(done.status, 'approved');
      const rows = await db.listAdmissionEnrolments({ applicationIds: [a1.app.id, a2.app.id] });
      assert.equal(rows.length, 2);
      const year = String(Number(new Date().toISOString().slice(0, 4)) + 543).slice(-2);
      for (const [a, row] of [[a1, rows.find((r) => r.applicationId === a1.app.id)], [a2, rows.find((r) => r.applicationId === a2.app.id)]]) {
        assert.equal(row.status, 'done');
        assert.match(row.studentId, new RegExp(`^${year}\\d{2}\\d{4}$`));
        const u = await db.findUserById(row.userId);
        assert.equal(u.studentId, row.studentId);
        assert.equal(u.email, a.email);
        assert.equal(u.role, 'student');
        assert.equal(u.orgUnitId, w.units.dept.id);
        assert.deepEqual(u.roles, [{ roleId: 'student', scopeUnitId: w.units.dept.id }]);
        assert.equal(u.mustChangePassword, true);
        assert.ok(!u.passwordHash, 'no password until the invitation is used');
        assert.ok(u.invitedAt, 'invited');
        const rec = await require('../../server/lib/records/store').createStore({ db }).readRecord(u);
        const keys = Object.keys(rec.values);
        assert.deepEqual(keys.filter((k) => !allowedKey(k)), [], 'only the listed fields');
        for (const k of ['admission.year', 'admission.date', 'admission.method', 'curriculumId', 'majorId', 'level', 'programType', 'status', 'name.th', 'birth.date', 'nationality', 'mobile', 'email.personal', 'current.road']) assert.ok(keys.includes(k), k);
        assert.equal(rec.values['admission.method'], 'quota');
        assert.equal(rec.values.status, 'studying');
        assert.equal(rec.values.curriculumId, 'cur-adm-1');
        assert.equal((await adb.getApplication(a.app.id)).status, 'enrolled');
      }
      const seqs = rows.map((r) => r.seq).sort((p, n) => p - n);
      assert.equal(seqs[1] - seqs[0], 1, 'gapless');
      assert.equal(mails.filter((m) => m.kind === 'invitation').length, before + 2);
      assert.ok(audits.some((e) => e.action === 'admissions_enrolled'));
      const list = await svc.applications(await user('enrolA'), r1.round.id, q({ status: 'enrolled' }));
      assert.deepEqual(list.items.map((i) => i.studentId).sort(), rows.map((r) => r.studentId).sort());
      await refused(svc.request(await user('enrolA'), r1.round.id, { applicationIds: [a1.app.id], idemKey: idem() }, { prove }), 'not_confirmed', 409);
    });

    await check('admissions enrol: a crash after any step leaves nothing half done and a retry finishes with the same student ID and one account', async () => {
      const actor = await user('enrolB');
      const steps = ['claim', 'account', 'record', 'enrolment', 'invite'];
      let last = null;
      for (const step of steps) {
        const a = await application(r1);
        let thrown = false;
        svc.hook = async (at) => {
          if (at === step && !thrown) {
            thrown = true;
            throw new Error(`crash after ${step}`);
          }
        };
        await assert.rejects(svc.enrolOne(a.app.id, actor, 'wf_check'), new RegExp(`crash after ${step}`));
        assert.equal((await adb.getApplication(a.app.id)).status, 'confirmed', 'the application changes last');
        const claimed = await db.getAdmissionEnrolment(a.app.id);
        svc.hook = async () => {};
        const out = await svc.enrolOne(a.app.id, actor, 'wf_check');
        assert.equal(out.state, 'enrolled');
        assert.equal(out.studentId, claimed.studentId, 'the reserved ID is kept');
        assert.equal((await db.listUsers({ limit: 5000 })).filter((u) => u.email === a.email).length, 1, 'one account');
        const row = await db.getAdmissionEnrolment(a.app.id);
        assert.equal(row.status, 'done');
        if (last) assert.equal(row.seq, last + 1, 'no number lost to a crash');
        last = row.seq;
        assert.equal((await adb.getApplication(a.app.id)).status, 'enrolled');
        assert.equal((await svc.enrolOne(a.app.id, actor, 'wf_check')).state, 'already', 'a repeat does nothing');
      }
    });

    await check('admissions enrol: when approval fails half way the workflow retries it and it finishes', async () => {
      const a = await application(r1);
      const out = await svc.request(await user('enrolA'), r1.round.id, { applicationIds: [a.app.id], idemKey: idem() }, { prove });
      let thrown = false;
      svc.hook = async (at) => {
        if (at === 'record' && !thrown) {
          thrown = true;
          throw new Error('crash');
        }
      };
      await decide('enrolB', out.caseId, 'approve');
      assert.equal((await adb.getApplication(a.app.id)).status, 'confirmed');
      svc.hook = async () => {};
      await engine.runEffects();
      assert.equal((await adb.getApplication(a.app.id)).status, 'enrolled');
      assert.equal((await db.getAdmissionEnrolment(a.app.id)).status, 'done');
    });

    await check('admissions enrol: 20 enrolments at once get 20 different, consecutive student IDs', async () => {
      const actor = await user('enrolB');
      const apps = [];
      for (let i = 0; i < 20; i += 1) apps.push(await application(r1));
      const outs = await Promise.all(apps.map((a) => svc.enrolOne(a.app.id, actor, 'wf_many')));
      assert.equal(new Set(outs.map((o) => o.studentId)).size, 20);
      const seqs = (await db.listAdmissionEnrolments({ applicationIds: apps.map((a) => a.app.id) })).map((r) => r.seq).sort((p, n) => p - n);
      assert.equal(seqs[19] - seqs[0], 19, 'gapless');
      const users = await db.listUsers({ limit: 5000 });
      assert.equal(new Set(users.map((u) => u.studentId.toLowerCase())).size, users.length);
    });

    await check('admissions enrol: an email that already has an account is refused for that applicant only, without using up a student ID', async () => {
      const taken = await application(r1, {});
      await db.createUser({ studentId: `own-${crypto.randomBytes(2).toString('hex')}`, email: taken.email, name: 'Someone', faculty: '', passwordHash: 'x', role: 'student', orgUnitId: w.units.dept.id, roles: [] });
      const fine = await application(r1);
      const out = await svc.request(await user('enrolA'), r1.round.id, { applicationIds: [taken.app.id, fine.app.id], idemKey: idem() }, { prove });
      await decide('enrolB', out.caseId, 'approve');
      assert.equal(await db.getAdmissionEnrolment(taken.app.id), null);
      assert.equal((await adb.getApplication(taken.app.id)).status, 'confirmed');
      assert.equal((await adb.getApplication(fine.app.id)).status, 'enrolled');
      assert.ok(audits.some((e) => e.action === 'admissions_enrol_refused' && /email_taken=1/.test(e.name)));
    });

    await check('admissions enrol: summary has counts only; the applicant list needs admissions.view and is written down in the admissions history before it is sent', async () => {
      const exportsOf = require('../../server/lib/admissions/exports').forCtx(w.ctx);
      const s = await exportsOf.summary(await user('enrolA'), r1.round.id);
      assert.ok(s.counts.applications >= 3);
      assert.ok(!JSON.stringify(s).includes('ผู้สมัคร'), 'no names');
      await refused(exportsOf.summary(await user('viewer'), r1.round.id), 'forbidden', 403);
      await refused(exportsOf.summary(await user('enrolFar'), r1.round.id), 'not_found', 404);
      const before = (await adb.listAdmissionsAudit({ roundId: r1.round.id, limit: 500 })).filter((e) => e.action === 'export.applicants').length;
      const file = await exportsOf.applicantsXlsx(await user('viewer'), r1.round.id, q({ lang: 'en' }));
      const { readXlsx } = require('../../server/lib/imports/xlsx');
      const rows = readXlsx(file.buffer).rows || readXlsx(file.buffer);
      const flat = JSON.stringify(rows);
      assert.ok(flat.includes('Application number') && flat.includes('ผู้สมัคร'));
      const after = (await adb.listAdmissionsAudit({ roundId: r1.round.id, limit: 500 })).filter((e) => e.action === 'export.applicants');
      assert.equal(after.length, before + 1);
      assert.equal(after[0].by, ids.viewer);
      assert.ok(audits.some((e) => e.action === 'admissions_applicants_exported'));
      const summaryFile = await exportsOf.summaryXlsx(await user('enrolA'), r1.round.id, q());
      assert.ok(!JSON.stringify(readXlsx(summaryFile.buffer)).includes('ผู้สมัคร'));
    });

    await check('admissions enrol: routes: the applicant list is limited to 10 an hour; demo mode refuses enrolment; no right is 403 and another unit is 404', async () => {
      const handlers = new Map();
      const sameCtx = w.ctx;
      sameCtx.auth = sameCtx.auth || {};
      require('../../server/api/admissions-enrol').register((m, p, fn) => handlers.set(`${m} ${p}`, fn), sameCtx);
      const res = () => ({ status: 0, writeHead(s) { this.status = s; }, end() {} });
      const exportRoute = handlers.get('GET /api/admissions/rounds/:id/export.xlsx');
      const viewer = await user('viewer');
      for (let i = 0; i < 10; i += 1) await exportRoute({ user: viewer, params: { id: r1.round.id }, query: q({ kind: 'applicants' }), res: res() });
      await refused(exportRoute({ user: viewer, params: { id: r1.round.id }, query: q({ kind: 'applicants' }), res: res() }), 'too_many_requests', 429);
      await refused(exportRoute({ user: await user('viewer'), params: { id: r1.round.id }, query: q({ kind: 'summary' }), res: res() }), 'forbidden', 403);
      await refused(exportRoute({ user: await user('enrolA'), params: { id: r1.round.id }, query: q({ kind: 'other' }), res: res() }), 'invalid_fields', 400);
      await refused(handlers.get('GET /api/admissions/rounds/:id/enrol')({ user: await user('enrolFar'), params: { id: r1.round.id }, query: q() }), 'not_found', 404);
      await refused(handlers.get('GET /api/admissions/enrol/rounds')({ user: await user('student'), query: q() }), 'forbidden', 403);
      const rounds = await handlers.get('GET /api/admissions/enrol/rounds')({ user: await user('viewer'), query: q() });
      assert.ok(rounds.items.some((r) => r.id === r1.round.id && r.view && !r.enrol && !r.manage));
      sameCtx.siteMode = 'demo';
      try {
        await refused(handlers.get('POST /api/admissions/rounds/:id/enrol')({ user: await user('enrolA'), params: { id: r1.round.id }, body: {}, req: {} }), 'demo_locked', 403);
      } finally {
        sameCtx.siteMode = 'real';
      }
      const me = svc.session(await user('enrolA'));
      assert.deepEqual(me, { enrol: true, view: true, manage: true });
      assert.equal(svc.session(await user('admin')), null, 'admin gets no admissions part');
    });

    await check('admissions enrol: retention deletes applicants, documents and notes of a round done more than retentionDays ago, keeps counts, keeps enrolled links and never touches the audit', async () => {
      const old = await round({ status: 'done', confirmBy: new Date(Date.now() - 400 * DAY).toISOString() });
      const fresh = await round({ status: 'done', confirmBy: new Date(Date.now() - 10 * DAY).toISOString() });
      const gone = await application(old, { status: 'failed' });
      const gone2 = await application(old, { status: 'declined' });
      const kept = await application(old);
      const keep = await application(fresh, { status: 'failed' });
      const x = w.x;
      const saved = await x.writeFile(gone.applicant.id, Buffer.from('a document'));
      await adb.addApplicationFile({ id: saved.id, applicationId: gone.app.id, docKey: 'transcript', size: saved.size, sha256: saved.sha256 });
      const keptFile = await x.writeFile(kept.applicant.id, Buffer.from('kept'));
      await adb.addApplicationFile({ id: keptFile.id, applicationId: kept.app.id, docKey: 'transcript', size: keptFile.size, sha256: keptFile.sha256 });
      await svc.enrolOne(kept.app.id, await user('enrolB'), 'wf_ret');
      await adb.addAdmissionsAudit({ action: 'check_note', roundId: old.round.id, applicationId: gone.app.id, by: ids.enrolA, detail: { n: 1 } });
      const auditBefore = (await adb.listAdmissionsAudit({ roundId: old.round.id, limit: 500 })).length;
      assert.ok(x.fileExists(gone.applicant.id, saved.id));
      const ret = require('../../server/lib/admissions/retention').forCtx(w.ctx);
      const run = await ret.run();
      assert.ok(run.rounds >= 1);
      assert.equal(await adb.getApplication(gone.app.id), null);
      assert.equal(await adb.getApplication(gone2.app.id), null);
      assert.equal(await adb.getApplicant(gone.applicant.id), null);
      assert.equal(x.fileExists(gone.applicant.id, saved.id), false, 'the document is gone from disk');
      assert.equal(x.fileExists(kept.applicant.id, keptFile.id), false);
      const k = await adb.getApplication(kept.app.id);
      assert.equal(k.status, 'enrolled', 'the enrolled application stays as the link');
      assert.equal((await adb.getApplicant(kept.applicant.id)).sealed, '', 'its details are cleared');
      assert.equal((await adb.listApplicationFiles(kept.app.id)).length, 0);
      assert.ok(await adb.getApplication(keep.app.id), 'a round inside the period is untouched');
      const counts = await adb.getAdmissionsRoundCounts(old.round.id);
      assert.equal(counts.counts.applications, 3);
      assert.equal(counts.counts.files, 2);
      assert.ok(counts.purgedAt);
      const s = await require('../../server/lib/admissions/exports').forCtx(w.ctx).summary(await user('enrolA'), old.round.id);
      assert.equal(s.kept, true);
      assert.equal(s.counts.applications, 3);
      const auditAfter = await adb.listAdmissionsAudit({ roundId: old.round.id, limit: 500 });
      assert.equal(auditAfter.length, auditBefore + 1, 'the audit only grows');
      assert.ok(auditAfter.some((e) => e.action === 'retention.purged'));
      assert.ok(audits.some((e) => e.action === 'admissions_round_purged'));
      assert.equal((await ret.run()).rounds, 0, 'nothing twice');
      assert.ok(await db.getAdmissionEnrolment(kept.app.id), 'the main link stays');
    });

    await check('admissions enrol: the main database holds no applicant data; only the enrolment links point at admissions rows', async () => {
      const data = JSON.parse(fs.readFileSync(path.join(w.tmp, 'db.json'), 'utf8'));
      const links = data.admissionEnrolments;
      assert.ok(Array.isArray(links) && links.length > 0);
      const rest = JSON.stringify({ ...data, admissionEnrolments: [] });
      assert.doesNotMatch(rest, /\bac_[0-9a-f]{8}-/, 'no applicant id');
      assert.doesNotMatch(rest, /\baa_[0-9a-f]{8}-/, 'no application id');
      assert.doesNotMatch(rest, /\bar_[0-9a-f]{8}-/, 'no round id');
      for (const l of links) assert.deepEqual(Object.keys(l).sort(), ['applicationId', 'at', 'by', 'counterKey', 'doneAt', 'seq', 'status', 'studentId', 'userId']);
    });

    await check('admissions enrol scale: 2000 confirmed applicants list, export and count fast, and a batch of 100 enrols in one go', async () => {
      const big = await round();
      const many = [];
      for (let i = 0; i < 2000; i += 1) many.push(await application(big));
      const officer = await user('enrolA');
      let t = Date.now();
      const page = await svc.applications(officer, big.round.id, q({ limit: 200, offset: 1800 }));
      assert.equal(page.total, 2000);
      assert.equal(page.items.length, 200);
      assert.ok(Date.now() - t < 3000, `list took ${Date.now() - t} ms`);
      t = Date.now();
      const file = await require('../../server/lib/admissions/exports').forCtx(w.ctx).applicantsXlsx(await user('viewer'), big.round.id, q());
      assert.ok(file.buffer.length > 1000);
      assert.ok(Date.now() - t < 10000, `export took ${Date.now() - t} ms`);
      const out = await svc.request(officer, big.round.id, { applicationIds: many.slice(0, 100).map((a) => a.app.id), idemKey: idem() }, { prove });
      t = Date.now();
      await decide('enrolB', out.caseId, 'approve');
      assert.ok(Date.now() - t < 60000, `enrolment took ${Date.now() - t} ms`);
      assert.equal(await adb.countApplications({ roundId: big.round.id, status: 'enrolled' }), 100);
    });

    await check('admissions enrol: every Enrol tab text has English and Thai, and the page and menu are wired', async () => {
      const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      const own = Object.keys(en).filter((k) => k.startsWith('admissions.enrol.'));
      assert.ok(own.length > 30);
      for (const k of own) {
        assert.ok(th[k], `th ${k}`);
        assert.match(th[k], /[฀-๿]/, `Thai text for ${k}`);
      }
      const src = ['public/js/pages/admissions-office-enrol.js', 'public/js/pages/admissions-office.js', 'views/admissions-office.html', 'public/js/core/menus.js'].map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
      for (const m of src.matchAll(/['"`](admissions\.enrol\.[A-Za-z.]+)['"`]/g)) assert.ok(en[m[1]] && th[m[1]], m[1]);
      for (const k of ['admin.audit.admissions_enrol_requested', 'admin.audit.admissions_enrolled', 'admin.audit.admissions_enrol_refused', 'admin.audit.admissions_round_purged', 'admin.audit.admissions_applicants_exported']) assert.ok(en[k] && th[k], k);
      assert.doesNotMatch(fs.readFileSync(path.join(root, 'public/js/pages/admissions-office-enrol.js'), 'utf8'), /innerHTML/);
      assert.match(fs.readFileSync(path.join(root, 'views/admissions-office.html'), 'utf8'), /data-view="enrol" data-module="\.\/admissions-office-enrol\.js"/);
    });
  } finally {
    svc.hook = async () => {};
    await adb.close().catch(() => {});
    w.cleanup();
  }
}

async function enrolAdapters(root) {
  const os = require('node:os');
  const { createDb, ConflictError } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-t4-db-'));
  const list = [{
    name: 'json',
    main: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }),
    adm: await require('../../server/db/admissions/admissions-json')({ file: path.join(tmp, 'admissions.json') }, { ConflictError }),
    cleanup: async () => fs.rmSync(tmp, { recursive: true, force: true }),
  }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL && process.env.SCX_ADMISSIONS_DB_URL) {
    const { loadConfig } = require('../../server/lib/config');
    const config = { ...loadConfig().database, adapter: 'postgres' };
    const opts = config.postgres || {};
    list.push({
      name: 'postgres',
      main: await createDb(config, { root }),
      adm: await require('../../server/db/admissions/admissions-postgres')({ url: process.env.SCX_ADMISSIONS_DB_URL, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError }),
      cleanup: async () => {},
    });
  }
  return list;
}

async function admissionsEnrolAdapterChecks({ check, root }) {
  for (const { name, main, adm, cleanup } of await enrolAdapters(root)) {
    const tag = crypto.randomBytes(4).toString('hex').toUpperCase();
    try {
      await check(`admissions enrol data (${name}): student IDs are claimed once per application, gapless under 20 claims at once, never reused, skipping IDs already taken`, async () => {
        const before = `T${tag}`;
        await main.createUser({ studentId: `${before}0002`, email: `taken-${tag}@example.org`, name: 'Taken', faculty: '', passwordHash: 'x', role: 'student' });
        const claim = (i) => main.claimAdmissionEnrolment({ applicationId: `aa_${tag}_${i}`, counterKey: `${before}_`, before, after: '', width: 4, by: 'u1', at: '2030-01-01T00:00:00Z' });
        const rows = await Promise.all(Array.from({ length: 20 }, (_, i) => claim(i)));
        const ids = rows.map((r) => r.studentId);
        assert.equal(new Set(ids).size, 20);
        assert.ok(!ids.includes(`${before}0002`), 'an account number is skipped');
        assert.deepEqual(rows.map((r) => r.seq).sort((a, b) => a - b), Array.from({ length: 21 }, (_, i) => i + 1).filter((n) => n !== 2));
        const again = await claim(3);
        assert.equal(again.studentId, rows[3].studentId, 'a second claim returns the first');
        assert.equal(again.status, 'claimed');
        assert.equal(again.userId, null);
        await assert.rejects(main.claimAdmissionEnrolment({ applicationId: 'x', counterKey: 'a b', before: '', after: '', width: 4 }), TypeError);
        await assert.rejects(main.claimAdmissionEnrolment({ applicationId: 'x', counterKey: 'k', before: '<', after: '', width: 4 }), TypeError);
        await assert.rejects(main.claimAdmissionEnrolment({ applicationId: 'x', counterKey: 'k', before: '', after: '', width: 0 }), TypeError);
        const full = (i) => main.claimAdmissionEnrolment({ applicationId: `aa_${tag}_f${i}`, counterKey: `F${tag}_`, before: `F${tag}`, after: '', width: 1 });
        for (let i = 0; i < 9; i += 1) await full(i);
        await assert.rejects(full(9), (e) => e.code === 'SCX_CONFLICT' && e.field === 'student_id_full');
        const done = await main.finishAdmissionEnrolment(`aa_${tag}_3`, { userId: `u_${tag}_1`, at: '2030-01-02T00:00:00Z' });
        assert.equal(done.status, 'done');
        assert.equal(done.userId, `u_${tag}_1`);
        assert.equal((await main.finishAdmissionEnrolment(`aa_${tag}_3`, { userId: `u_${tag}_1` })).status, 'done', 'a repeat is fine');
        await assert.rejects(main.finishAdmissionEnrolment(`aa_${tag}_3`, { userId: `u_${tag}_2` }), (e) => e.field === 'userId');
        await assert.rejects(main.finishAdmissionEnrolment(`aa_${tag}_4`, { userId: `u_${tag}_1` }), (e) => e.field === 'userId', 'one user, one application');
        assert.equal(await main.finishAdmissionEnrolment(`aa_${tag}_none`, { userId: 'u' }), null);
        assert.equal((await main.listAdmissionEnrolments({ applicationIds: [`aa_${tag}_3`, `aa_${tag}_4`, 'nope'] })).length, 2);
        assert.equal(await main.getAdmissionEnrolment('nope'), null);
      });

      await check(`admissions enrol data (${name}): counts are kept once, rounds past the cut are listed until purged, and a purge removes files, scores and results but keeps an enrolled application`, async () => {
        const r = await adm.saveRound({ code: `P${tag}`, kind: 'quota', status: 'done', confirmBy: '2001-01-01T00:00:00Z' });
        const fresh = await adm.saveRound({ code: `Q${tag}`, kind: 'quota', status: 'done', confirmBy: '2999-01-01T00:00:00Z' });
        const p = await adm.saveProgramme({ roundId: r.id, seats: 3 });
        const people = [];
        for (let i = 0; i < 3; i += 1) people.push(await adm.saveApplicant({ emailHash: `h${tag}${i}`, sealed: 'sealed' }));
        const apps = [];
        for (let i = 0; i < 3; i += 1) apps.push(await adm.saveApplication({ roundId: r.id, applicantId: people[i].id, programmeIds: [p.id], status: i === 0 ? 'enrolled' : 'failed' }));
        await adm.addApplicationFile({ applicationId: apps[0].id, docKey: 'a', size: 1, sha256: 'x' });
        await adm.addApplicationFile({ applicationId: apps[1].id, docKey: 'a', size: 1, sha256: 'x' });
        await adm.addAdmissionsAudit({ action: 'check_note', roundId: r.id, applicationId: apps[1].id, by: 'u1' });
        const counts = await adm.admissionsRoundCounts(r.id);
        assert.equal(counts.applications, 3);
        assert.deepEqual(counts.byStatus, { enrolled: 1, failed: 2 });
        assert.deepEqual(counts.byChoice, [{ programmeId: p.id, status: 'enrolled', n: 1 }, { programmeId: p.id, status: 'failed', n: 2 }]);
        assert.equal(counts.files, 2);
        const placed = await adm.admissionsPlacements(apps.map((a) => a.id));
        assert.ok(placed instanceof Map);
        const byId = await adm.admissionsApplicantsByIds([people[0].id, 'ac_none']);
        assert.equal(byId.get(people[0].id).sealed, 'sealed');
        assert.equal(byId.size, 1);
        const due = (await adm.listAdmissionsRoundsToPurge({ before: '2020-01-01T00:00:00Z' })).map((x) => x.id);
        assert.ok(due.includes(r.id) && !due.includes(fresh.id));
        const kept = await adm.keepAdmissionsRoundCounts(r.id, counts);
        assert.equal(kept.counts.applications, 3);
        assert.equal((await adm.keepAdmissionsRoundCounts(r.id, { applications: 0 })).counts.applications, 3, 'kept once');
        assert.deepEqual(await adm.purgeAdmissionsApplication(apps[0].id, { keep: true }), { files: 1, removed: false });
        assert.deepEqual(await adm.purgeAdmissionsApplication(apps[1].id), { files: 1, removed: true });
        assert.equal(await adm.deleteAdmissionsApplicantIfUnused(people[0].id), false, 'still has an application');
        assert.equal(await adm.deleteAdmissionsApplicantIfUnused(people[1].id), true);
        assert.equal(await adm.getApplicant(people[1].id), null);
        assert.ok(await adm.getApplication(apps[0].id));
        assert.equal(await adm.getApplication(apps[1].id), null);
        assert.equal((await adm.listAdmissionsAudit({ roundId: r.id })).length, 1, 'the audit is untouched');
        const marked = await adm.markAdmissionsRoundPurged(r.id, '2030-01-01T00:00:00Z');
        assert.equal(marked.purgedAt, '2030-01-01T00:00:00.000Z');
        assert.ok(!(await adm.listAdmissionsRoundsToPurge({ before: '2020-01-01T00:00:00Z' })).some((x) => x.id === r.id));
        assert.equal((await adm.getAdmissionsRoundCounts(r.id)).counts.files, 2);
      });
    } finally {
      await adm.close().catch(() => {});
      if (typeof main.close === 'function') await main.close().catch(() => {});
      await cleanup();
    }
  }
}

async function admissionsEnrolHttpChecks({ check, root }) {
  const os = require('node:os');
  const { startAdmissionsServer, newKey } = require('./admissions-fixture');
  const { ConflictError } = require('../../server/db');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-t4-http-'));
  const key = newKey();
  const env = { SCX_JSON_FILE: path.join(dir, 'db.json'), SCX_ADMISSIONS_JSON_FILE: path.join(dir, 'admissions', 'admissions.json') };
  try {
    await (await startAdmissionsServer(root, { key, env })).stop();
    const main = JSON.parse(fs.readFileSync(env.SCX_JSON_FILE, 'utf8'));
    const faculty = main.orgUnits.find((u) => u.kind === 'faculty' && u.name.th === 'คณะวิศวกรรมศาสตร์');
    const adb = await require('../../server/db/admissions/admissions-json')({ file: env.SCX_ADMISSIONS_JSON_FILE }, { ConflictError });
    const x = require('../../server/lib/admissions').forCtx({ settings: { secret: () => key }, admissionsDb: adb, features: { on: () => true } });
    const r = await adb.saveRound({ code: 'T4HTTP', unitId: faculty.id, kind: 'portfolio', status: 'announced', name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' } });
    const p = await adb.saveProgramme({ roundId: r.id, seats: 10, level: 'bachelor', programType: 'regular' });
    const apps = [];
    for (let i = 1; i <= 2; i += 1) {
      const email = `t4-http-${i}@example.org`;
      const a = await adb.saveApplicant({ emailHash: x.emailHash(email), emailSealed: x.seal(email), sealed: x.sealJson({ 'name.th': `ผู้สมัคร เว็บ${i}`, 'name.en': `Web Applicant${i}` }) });
      apps.push(await adb.saveApplication({ roundId: r.id, applicantId: a.id, programmeIds: [p.id], status: 'confirmed' }, { assignNumber: true }));
    }
    await adb.close();
    const s = await startAdmissionsServer(root, { key, env });
    try {
      await check('admissions enrol over HTTP: staff of the whole university asks with a password, staff of the faculty approves in the approvals inbox, and both applicants become students', async () => {
        await s.signIn('a', { identifier: 'staff-001', password: 'scholaryx-staff' });
        await s.signIn('b', { identifier: 'staff-002', password: 'scholaryx-staff2' });
        const list = await s.call('GET', `/api/admissions/rounds/${r.id}/enrol`, { as: 'a' });
        assert.equal(list.status, 200, JSON.stringify(list.data));
        assert.equal(list.data.total, 2);
        const body = { applicationIds: apps.map((a) => a.id), idemKey: 'http-check-enrol-0001' };
        const noProof = await s.call('POST', `/api/admissions/rounds/${r.id}/enrol`, { as: 'a', body });
        assert.equal(noProof.status, 403);
        assert.equal(noProof.data.error, 'proof_needed');
        const asked = await s.call('POST', `/api/admissions/rounds/${r.id}/enrol`, { as: 'a', body: { ...body, password: 'scholaryx-staff' } });
        assert.equal(asked.status, 200, JSON.stringify(asked.data));
        const own = await s.call('GET', `/api/workflow/cases/${asked.data.caseId}`, { as: 'a' });
        const self = await s.call('POST', `/api/workflow/cases/${asked.data.caseId}/decide`, { as: 'a', body: { action: 'approve', version: own.data.case.version, password: 'scholaryx-staff' } });
        assert.ok(self.status >= 400, 'the asker cannot approve');
        const c = await s.call('GET', `/api/workflow/cases/${asked.data.caseId}`, { as: 'b' });
        assert.equal(c.status, 200, JSON.stringify(c.data));
        const ok = await s.call('POST', `/api/workflow/cases/${asked.data.caseId}/decide`, { as: 'b', body: { action: 'approve', version: c.data.case.version, password: 'scholaryx-staff2' } });
        assert.equal(ok.status, 200, JSON.stringify(ok.data));
        const done = await s.call('GET', `/api/admissions/rounds/${r.id}/enrol?status=enrolled`, { as: 'a' });
        assert.equal(done.data.total, 2, JSON.stringify(done.data));
        for (const item of done.data.items) assert.match(item.studentId, /^\d{2}01\d{4}$/);
        const sum = await s.call('GET', `/api/admissions/rounds/${r.id}/export.xlsx?kind=summary`, { as: 'a' });
        assert.equal(sum.status, 200);
        assert.match(sum.headers.get('content-type'), /spreadsheetml/);
        assert.doesNotMatch(s.log(), /unexpected error|\[unhandled\]/);
      });
    } finally {
      await s.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function admissionsSeatJoinChecks({ check }) {
  const os = require('node:os');
  const { ConflictError } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-adm-join-'));
  const list = [{ name: 'json', adb: await require('../../server/db/admissions/admissions-json')({ file: path.join(tmp, 'admissions.json') }, { ConflictError }) }];
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_ADMISSIONS_DB_URL) {
    const opts = require('../../server/lib/config').loadConfig().database.postgres || {};
    list.push({ name: 'postgres', adb: await require('../../server/db/admissions/admissions-postgres')({ url: process.env.SCX_ADMISSIONS_DB_URL, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError }) });
  }
  try {
    if (list.length > 1) {
      await check('admissions data (postgres): the whole admissions schema file runs on an empty schema, so every table of rounds, review and enrolment is made', async () => {
        const pg = require('pg');
        const client = new pg.Client({ connectionString: process.env.SCX_ADMISSIONS_DB_URL, ssl: process.env.SCX_DB_SSL === 'off' ? false : undefined });
        await client.connect();
        const schema = `adm_fresh_${crypto.randomBytes(4).toString('hex')}`;
        try {
          await client.query('BEGIN');
          await client.query(`CREATE SCHEMA ${schema}`);
          await client.query(`SET LOCAL search_path TO ${schema}`);
          await client.query(fs.readFileSync(path.join(__dirname, '..', '..', 'server', 'db', 'schema.admissions.postgres.sql'), 'utf8'));
          const made = (await client.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1', [schema])).rows.map((r) => r.table_name);
          for (const t of ['adm_rounds', 'adm_applications', 'adm_sessions', 'adm_results', 'adm_rankings', 'adm_round_counts']) assert.ok(made.includes(t), t);
        } finally {
          await client.query('ROLLBACK').catch(() => {});
          await client.end();
        }
      });
    }
    for (const { name, adb } of list) {
      await check(`admissions enrol data (${name}): the seats applicants confirm through review are the ones the enrol list reads, placed in the programme of their result`, async () => {
        const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
        const r = await adb.saveRound({ code: `JOIN${tag}`, status: 'closed', confirmBy: '2099-01-01T00:00:00Z' });
        const p1 = await adb.saveProgramme({ roundId: r.id, seats: 1, waitlist: 1, sort: 0 });
        const p2 = await adb.saveProgramme({ roundId: r.id, seats: 1, waitlist: 0, sort: 1 });
        const apps = [];
        for (const [i, choices] of [[p1.id, p2.id], [p1.id], [p1.id]].entries()) {
          const a = await adb.saveApplicant({ emailHash: crypto.randomBytes(16).toString('base64url') });
          apps.push(await adb.saveApplication({ roundId: r.id, applicantId: a.id, programmeIds: choices, status: 'sent', sentAt: `2030-01-0${i + 1}T00:00:00Z` }, { assignNumber: true }));
        }
        await adb.writeResults(r.id, [
          { applicationId: apps[0].id, programmeId: p2.id, rank: 1, outcome: 'passed', total: 70 },
          { applicationId: apps[1].id, programmeId: p1.id, rank: 1, outcome: 'passed', total: 90 },
          { applicationId: apps[2].id, programmeId: p1.id, rank: 1, outcome: 'waitlist', total: 60 },
        ], { caseId: `wf_join${tag}` });
        assert.equal(await adb.publishResults(r.id, { at: '2030-02-01T00:00:00Z', confirmBy: '2099-01-01T00:00:00Z' }), 3);
        await adb.confirmSeat(apps[0].id, { at: '2030-02-02T00:00:00Z' });
        await adb.confirmSeat(apps[1].id, { at: '2030-02-02T00:00:00Z' });
        const confirmed = async () => (await adb.listApplications({ roundId: r.id, status: 'confirmed' })).map((a) => a.id);
        assert.deepEqual(await confirmed(), [apps[0].id, apps[1].id]);
        assert.equal(await adb.countApplications({ roundId: r.id, status: 'confirmed' }), 2);
        const placed = await adb.admissionsPlacements(await confirmed());
        assert.equal(placed.get(apps[0].id).programmeId, p2.id, 'the programme of the result, not the first choice');
        assert.equal(placed.get(apps[1].id).programmeId, p1.id);
        await adb.declineSeat(apps[1].id, { at: '2030-02-03T00:00:00Z' });
        assert.deepEqual((await adb.offerSeats({ programmeId: p1.id, at: '2030-02-03T00:00:00Z', confirmBy: '2099-01-01T00:00:00Z' })).map((o) => o.applicationId), [apps[2].id]);
        await adb.confirmSeat(apps[2].id, { at: '2030-02-04T00:00:00Z' });
        assert.deepEqual(await confirmed(), [apps[0].id, apps[2].id], 'a seat taken from the waiting list is confirmed for enrolment too');
        assert.equal((await adb.admissionsPlacements([apps[2].id])).get(apps[2].id).programmeId, p1.id);
        assert.equal((await adb.admissionsRoundCounts(r.id)).byStatus.confirmed, 2);
      });
    }
  } finally {
    for (const { adb } of list) await adb.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function admissionsOfficeMenuChecks({ check, root }) {
  const load = async (rel) => import(`data:text/javascript;base64,${Buffer.from(fs.readFileSync(path.join(root, rel), 'utf8')).toString('base64')}`);
  await check('admissions office: the menu shows the office to anyone with a right of rounds, review or enrolment, and every tab is loaded by its own ready()', async () => {
    const { menuFor } = await load('public/js/core/menus.js');
    const has = (me) => menuFor({ permissions: [], user: {}, ...me }).items.some((i) => i.id === 'admissions-office');
    assert.equal(has({}), false);
    assert.equal(has({ admissions: { office: false }, admissionsReview: { office: false, view: false, committee: false, decide: false } }), false);
    assert.equal(has({ admissions: { office: true } }), true);
    assert.equal(has({ admissionsReview: { office: false, view: false, committee: true, decide: false } }), true, 'a committee member without the rounds key');
    assert.equal(has({ admissionsEnrol: { enrol: true, view: false, manage: false } }), true, 'an enrolment officer without the rounds key');
    const html = fs.readFileSync(path.join(root, 'views', 'admissions-office.html'), 'utf8');
    const tabs = [...html.matchAll(/data-view="([a-z]+)" data-module="\.\/(admissions-office-[a-z-]+\.js)"/g)];
    assert.deepEqual(tabs.map((m) => m[1]).sort(), ['enrol', 'review', 'rounds', 'settings']);
    for (const [, , file] of tabs) assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'pages', file), 'utf8'), /export (const ready = |function ready\()/, file);
    const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.equal([...index.matchAll(/^ {2}'\/admissions-office': /gm)].length, 1, 'one page entry, so its rights are not lost to a second one');
  });
}

async function admissionsFlowHttpChecks({ check, root }) {
  const os = require('node:os');
  const { startAdmissionsServer, newKey } = require('./admissions-fixture');
  const { fakeSmtp } = require('./mail');
  const { PDF } = require('../lib/test-files');
  const { createDb, ConflictError } = require('../../server/db');
  const { closeDue } = require('../../server/lib/admissions/rounds');
  const { caseIdOf } = require('../../server/lib/admissions/review');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (ms) => { const wait = ms - Date.now(); if (wait > 0) await sleep(wait); };
  const PEOPLE = { s1: ['staff-001', 'scholaryx-staff'], s2: ['staff-002', 'scholaryx-staff2'], t1: ['teacher-001', 'scholaryx-teacher'], student: ['64000001', 'scholaryx-demo'] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-adm-flow-'));
  const key = newKey();
  const smtp = await fakeSmtp();
  const env = {
    SCX_JSON_FILE: path.join(dir, 'db.json'), SCX_ADMISSIONS_JSON_FILE: path.join(dir, 'admissions', 'admissions.json'), SCX_UPLOAD_DIR: path.join(dir, 'uploads'), SCX_RECORDS_KEY: newKey(),
    SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>', SCX_PUBLIC_URL: 'http://127.0.0.1',
  };
  const jars = new Map();
  let s = null;
  const call = async (as, method, url, { body, raw, html = false } = {}) => {
    const jar = jars.get(as) || {};
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(s.base + url, {
      method,
      redirect: 'manual',
      headers: {
        Origin: s.base,
        ...(html ? { Accept: 'text/html' } : {}),
        ...(raw !== undefined ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'document.pdf' } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const next = { ...jar };
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(pair.indexOf('=') + 1);
      if (/Max-Age=0/.test(line) || value === '') delete next[name];
      else next[name] = value;
    }
    jars.set(as, next);
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
  const signIn = async (...names) => {
    for (const as of names) {
      jars.delete(as);
      const [identifier, password] = PEOPLE[as];
      const r = await call(as, 'POST', '/api/auth/login', { body: { identifier, password } });
      assert.equal(r.status, 200, `${as}: ${JSON.stringify(r.data)}`);
    }
  };
  const boot = async (extra = {}) => {
    if (s) await s.stop();
    s = null;
    s = await startAdmissionsServer(root, { key, env: { ...env, ...extra } });
    for (const as of Object.keys(PEOPLE)) jars.delete(as);
  };
  const mailTo = async (to, from, test = () => true) => {
    for (let i = 0; i < 100; i += 1) {
      const hit = smtp.mails.slice(from).find((m) => m.to === to && test(m));
      if (hit) return hit;
      await sleep(100);
    }
    return null;
  };
  const decide = async (as, caseId) => {
    const c = await call(as, 'GET', `/api/workflow/cases/${caseId}`);
    assert.equal(c.status, 200, JSON.stringify(c.data));
    const out = await call(as, 'POST', `/api/workflow/cases/${caseId}/decide`, { body: { action: 'approve', version: c.data.case.version, password: PEOPLE[as][1] } });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data;
  };
  const caseStatus = async (as, id) => (await call(as, 'GET', `/api/workflow/cases/${id}`)).data.case.status;
  try {
    await boot();
    await s.stop();
    s = null;
    const seeded = JSON.parse(fs.readFileSync(env.SCX_JSON_FILE, 'utf8'));
    const rootUnit = seeded.orgUnits.find((u) => u.kind === 'university').id;
    const eng = seeded.orgUnits.find((u) => u.kind === 'faculty' && u.name.th === 'คณะวิศวกรรมศาสตร์').id;
    const main = await createDb({ adapter: 'json', json: { file: env.SCX_JSON_FILE, seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    await main.createRole({ id: 'adm_flow_decide', name: { en: 'Admission results approver', th: 'ผู้อนุมัติผลการคัดเลือก' }, permissions: ['admissions.decide'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    const decider = await main.findUserById('u-demo-staff');
    await main.updateUser(decider.id, { roles: [...(decider.roles || []), { roleId: 'adm_flow_decide', scopeUnitId: rootUnit }] });
    await require('../lib/grant-keeper').confirmHolders(main, [decider.id]);
    await main.saveCurriculum({ id: 'cur-flow-1', code: 'FLOW-2569', unitId: eng, name: { en: 'Flow Engineering', th: 'วิศวกรรมทดสอบ' }, active: true });
    if (typeof main.close === 'function') await main.close();
    await boot();

    const tag = crypto.randomBytes(2).toString('hex').toUpperCase();
    const code = `FLOW${tag}`;
    const now = Date.now();
    const closesAt = now + 30e3;
    const announceAt = closesAt + 40e3;
    let round = null;
    let pim = null;
    let kai = null;
    const pimEmail = `flow-pim-${tag.toLowerCase()}@example.org`;
    const kaiEmail = `flow-kai-${tag.toLowerCase()}@example.org`;

    await check('admissions end to end: staff makes and publishes a round; applicants sign in by emailed code, apply and send; sending opens the review case and withdrawing closes it', async () => {
      await signIn('s2', 't1', 'student');
      const made = await call('s2', 'POST', '/api/admissions/rounds', {
        body: {
          code, unitId: eng, name: { en: 'Flow round', th: 'รอบทดสอบ' }, kind: 'portfolio',
          opensAt: new Date(now - 3600e3).toISOString(), closesAt: new Date(closesAt).toISOString(), announceAt: new Date(announceAt).toISOString(), confirmBy: new Date(now + 5 * DAY).toISOString(),
          scoreItems: [{ key: 'portfolio', name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' }, max: 100, weight: 1 }], passScore: 50,
          privacyNotice: { en: 'We use your details only to decide on your application.', th: 'ใช้ข้อมูลเพื่อพิจารณาใบสมัครเท่านั้น' },
          documents: [{ key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true }],
          programmes: [{ curriculumId: 'cur-flow-1', seats: 1, waitlist: 1, level: 'bachelor', programType: 'regular', minQualification: 'highSchool' }],
          committeeIds: ['u-demo-teacher-eng'], idemKey: crypto.randomUUID(),
        },
      });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      const published = await call('s2', 'POST', `/api/admissions/rounds/${made.data.round.id}/publish`, { body: { version: made.data.round.version } });
      assert.equal(published.status, 200, JSON.stringify(published.data));
      round = published.data.round || made.data.round;
      assert.equal((await call('t1', 'GET', '/admissions-office', { html: true })).status, 200, 'a committee member opens the office');
      assert.ok([302, 303].includes((await call('student', 'GET', '/admissions-office', { html: true })).status), 'a person with no admissions right is sent home');
      const form = (await call('anon', 'GET', '/api/apply/me')).data.form;
      const open = await call('anon', 'GET', `/api/apply/rounds/${code}`);
      assert.equal(open.status, 200, JSON.stringify(open.data));
      const programmeId = open.data.round.programmes[0].id;
      await sleep(3200);
      const apply = async (as, email, name) => {
        const from = smtp.mails.length;
        assert.deepEqual((await call(as, 'POST', '/api/apply/code', { body: { email, _t: form.token, lang: 'en' } })).data, { ok: true });
        const mail = await mailTo(email, from);
        assert.ok(mail, `a code was mailed to ${email}`);
        const signed = await call(as, 'POST', '/api/apply/sign-in', { body: { email, code: /\b(\d{6})\b/.exec(mail.text)[1] } });
        assert.equal(signed.status, 200, JSON.stringify(signed.data));
        let a = (await call(as, 'POST', '/api/apply/applications', { body: { round: code, idemKey: crypto.randomUUID() } })).data.application;
        const details = { 'name.th': `${name} ทดสอบ`, 'name.en': `${name} Test`, 'birth.date': '2007-03-04', nationality: 'TH', mobile: '+66812345678', 'current.country': 'TH', 'previous.qualification': 'highSchool', 'previous.institution': { th: 'โรงเรียนสาธิต', en: 'Demonstration School' } };
        const saved = await call(as, 'POST', `/api/apply/applications/${a.id}`, { body: { version: a.version, details, programmeIds: [programmeId] } });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        a = saved.data.application;
        assert.equal((await call(as, 'POST', `/api/apply/applications/${a.id}/files?doc=transcript`, { raw: PDF.ok })).status, 200);
        const fromSent = smtp.mails.length;
        const sent = await call(as, 'POST', `/api/apply/applications/${a.id}/send`, { body: { version: a.version, consent: true } });
        assert.equal(sent.status, 200, JSON.stringify(sent.data));
        assert.equal(sent.data.application.number.startsWith(`${code}-`), true);
        assert.ok(await mailTo(email, fromSent, (m) => m.text.includes(sent.data.application.number)), 'the number is mailed');
        return sent.data.application;
      };
      pim = await apply('pim', pimEmail, 'Pim');
      kai = await apply('kai', kaiEmail, 'Kai');
      assert.equal(await caseStatus('s2', caseIdOf(pim.id)), 'pending', 'sending opened the committee case');
      assert.equal(await caseStatus('s2', caseIdOf(kai.id)), 'pending');
      const w = await call('kai', 'POST', `/api/apply/applications/${kai.id}/withdraw`, { body: { version: (await call('kai', 'GET', `/api/apply/applications/${kai.id}`)).data.application.version } });
      assert.equal(w.data.application.status, 'withdrawn', JSON.stringify(w.data));
      assert.equal(await caseStatus('s2', caseIdOf(kai.id)), 'cancelled', 'withdrawing closed the case');
      const scored = await call('t1', 'POST', `/api/admissions/applications/${pim.id}/score`, { body: { items: { portfolio: 90 } } });
      assert.equal(scored.status, 200, JSON.stringify(scored.data));
      assert.equal(await caseStatus('s2', caseIdOf(pim.id)), 'approved', 'the committee case closes once the scores are in');
    });

    await check('admissions end to end: after the round closes the manager ranks, a second person approves, and nothing shows before the announcement time', async () => {
      assert.ok(pim && round, 'the first step ran');
      await until(closesAt + 500);
      await s.stop();
      s = null;
      const adb = await require('../../server/db/admissions/admissions-json')({ file: env.SCX_ADMISSIONS_JSON_FILE }, { ConflictError });
      try {
        assert.equal((await closeDue(adb)).closed, 1, 'the closing job closes the round at its closing time');
      } finally {
        await adb.close();
      }
      await boot();
      await signIn('s1', 's2');
      const ranked = await call('s2', 'POST', `/api/admissions/rounds/${round.id}/rank`, { body: {} });
      assert.equal(ranked.status, 200, JSON.stringify(ranked.data));
      await decide('s1', ranked.data.ranking.caseId);
      assert.ok(Date.now() < announceAt, 'approved before the announcement time');
      const mine = await call('pim', 'GET', `/api/apply/applications/${pim.id}`);
      assert.equal(mine.status, 200, JSON.stringify(mine.data));
      assert.equal(mine.data.result, null, 'no result before the announcement time');
      assert.equal((await call('pim', 'GET', '/api/apply/me')).data.items[0].result, null);
      const early = await call('pim', 'GET', `/api/apply/applications/${pim.id}/result`);
      assert.equal(early.status, 200, JSON.stringify(early.data));
      assert.equal(early.data.result.published, false);
      assert.equal((await call('pim', 'POST', `/api/apply/applications/${pim.id}/confirm`, { body: {} })).data.error, 'not_offered');
    });

    await check('admissions end to end: at the announcement time the applicant is mailed that results are out, sees the result and confirms; enrolment with a second officer makes the student account', async () => {
      assert.ok(pim && round, 'the earlier steps ran');
      await until(announceAt + 500);
      const from = smtp.mails.length;
      await boot({ SCX_JOBS: '1' });
      let result = null;
      for (let i = 0; i < 60 && !result; i += 1) {
        const me = await call('pim', 'GET', '/api/apply/me');
        assert.equal(me.status, 200, JSON.stringify(me.data) + s.log().slice(-800));
        result = me.data.items[0].result;
        if (!result) await sleep(1500);
      }
      assert.ok(result, 'the announcement job published the result');
      assert.equal(result.status, 'passed');
      const out = await mailTo(pimEmail, from, (m) => m.text.includes(`/apply/result/${pim.id}`));
      assert.ok(out, 'the results-out mail links to the result page');
      assert.ok(out.text.includes(pim.number));
      assert.doesNotMatch(`${out.subject}\n${out.text}`, /passed|selected|waiting|confirm/i, 'the mail holds no outcome');
      assert.equal(await mailTo(kaiEmail, from, (m) => m.text.includes('/apply/result/')), null, 'a withdrawn application is not mailed');
      const view = await call('pim', 'GET', `/api/apply/applications/${pim.id}`);
      assert.equal(view.data.result.status, 'passed');
      assert.equal(view.data.result.can.confirm, true);
      assert.equal(view.data.result.programme.curriculumId, 'cur-flow-1');
      const text = JSON.stringify(view.data.result);
      for (const word of ['total', 'score', 'rank', 'reviewer', 'note']) assert.ok(!text.includes(word), `no ${word}`);
      assert.equal((await call('pim', 'GET', `/apply/result/${pim.id}`, { html: true })).status, 200);
      const confirmed = await call('pim', 'POST', `/api/apply/applications/${pim.id}/confirm`, { body: {} });
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
      assert.equal(confirmed.data.result.status, 'confirmed');
      assert.equal((await call('pim', 'GET', '/api/apply/me')).data.items[0].result.status, 'confirmed');
      await signIn('s1', 's2');
      const list = await call('s1', 'GET', `/api/admissions/rounds/${round.id}/enrol`);
      assert.equal(list.status, 200, JSON.stringify(list.data));
      assert.deepEqual(list.data.items.map((x) => x.id || x.applicationId), [pim.id]);
      const asked = await call('s1', 'POST', `/api/admissions/rounds/${round.id}/enrol`, { body: { applicationIds: [pim.id], idemKey: `flow-enrol-${tag.toLowerCase()}-0001`, password: PEOPLE.s1[1] } });
      assert.equal(asked.status, 200, JSON.stringify(asked.data));
      await decide('s2', asked.data.caseId);
      const done = await call('s1', 'GET', `/api/admissions/rounds/${round.id}/enrol?status=enrolled`);
      assert.equal(done.data.total, 1, JSON.stringify(done.data) + s.log().slice(-800));
      const studentId = done.data.items[0].studentId;
      assert.match(String(studentId), /^\d+$/);
      assert.doesNotMatch(s.log(), /unexpected error|\[unhandled\]/);
      await s.stop();
      s = null;
      const after = JSON.parse(fs.readFileSync(env.SCX_JSON_FILE, 'utf8'));
      const student = after.users.find((u) => u.studentId === studentId);
      assert.ok(student, 'the student account exists');
      assert.equal(student.role, 'student');
      assert.equal(student.email, pimEmail);
    });
  } finally {
    if (s) await s.stop();
    smtp.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { admissionsEnrolChecks, admissionsEnrolAdapterChecks, admissionsEnrolHttpChecks, admissionsSeatJoinChecks, admissionsOfficeMenuChecks, admissionsFlowHttpChecks, enrolWorld };
