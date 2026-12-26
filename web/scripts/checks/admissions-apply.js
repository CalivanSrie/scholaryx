'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const assert = require('node:assert/strict');
const { startAdmissionsServer, newKey, ADMIN, STUDENT } = require('./admissions-fixture');
const { fakeSmtp } = require('./mail');
const { PDF } = require('../lib/test-files');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 3600e3;
const iso = (ms) => new Date(ms).toISOString();

async function openJsonDb(file) {
  const { ConflictError } = require('../../server/db');
  const createJson = require('../../server/db/admissions/admissions-json');
  return createJson({ file }, { ConflictError });
}

async function seedRound(adb, { code, status = 'open', opensAt = iso(Date.now() - DAY), closesAt = iso(Date.now() + 30 * DAY), docs = null, programmes = 2 } = {}) {
  const r = await adb.saveRound({ code, name: { en: `Round ${code}`, th: `รอบ ${code}` }, kind: 'portfolio', status, opensAt, closesAt, createdBy: 'staff-x' });
  const progs = [];
  for (let i = 0; i < programmes; i += 1) progs.push(await adb.saveProgramme({ roundId: r.id, curriculumId: `cur-${i}`, level: 'bachelor', seats: 5, sort: i }));
  await adb.saveRoundDocuments(r.id, docs || [
    { key: 'transcript', name: { en: 'Transcript', th: 'ใบแสดงผลการเรียน' }, required: true },
    { key: 'portfolio', name: { en: 'Portfolio', th: 'แฟ้มสะสมผลงาน' }, required: false },
  ]);
  return { round: r, programmes: progs };
}

function makeClient(base) {
  const jars = new Map();
  async function call(method, url, { body, raw, headers = {}, as = null } = {}) {
    const jar = as ? jars.get(as) || {} : {};
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(raw !== undefined ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'document.pdf' } : {}),
        ...(cookie ? { Cookie: cookie } : {}), Origin: base, ...headers,
      },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (as) {
      const next = { ...(jars.get(as) || {}) };
      for (const line of res.headers.getSetCookie()) {
        const [pair] = line.split(';');
        const at = pair.indexOf('=');
        const name = pair.slice(0, at);
        const value = pair.slice(at + 1);
        if (/Max-Age=0/.test(line) || value === '') delete next[name];
        else next[name] = value;
      }
      jars.set(as, next);
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }
  return { call, jars };
}

async function inProcessCtx({ settings = {}, siteMode = 'real', mailbox = null, rounds = [] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-apply-unit-'));
  const adb = await openJsonDb(path.join(tmp, 'admissions.json'));
  const key = newKey();
  const formKey = crypto.randomBytes(32).toString('base64url');
  const store = { admissions: settings };
  const settingsApi = {
    get: () => store,
    secret: (n) => (n === 'SCX_ADMISSIONS_KEY' ? key : n === 'SCX_FORM_KEY' ? formKey : ''),
    setSecret: () => {},
    audit: () => {},
  };
  const { createMessages } = require('../../server/lib/messages');
  const messages = createMessages({ db: {}, settings: settingsApi, mail: null, siteSettings: () => ({ contact: { categories: [] }, footer: { email: [] } }) });
  const ctx = {
    features: { on: (k) => k === 'admissions' }, settings: settingsApi, admissionsDb: adb, uploads: { dir: path.join(tmp, 'uploads') }, siteMode,
    messages, turnstile: null, secureCookies: () => false, db: { getCurriculum: async () => null },
    mail: mailbox ? { letter: (person, subject, letter) => mailbox.push({ to: person.email, subject, letter }) } : null,
  };
  const seeded = [];
  for (const r of rounds) seeded.push(await seedRound(adb, r));
  return { ctx, adb, tmp, key, seeded, stop: async () => { await adb.close(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

const fakeRes = () => {
  const headers = {};
  return { headers, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; } };
};

async function signedInApplicant(t, email) {
  const codes = require('../../server/lib/admissions/codes');
  const apply = require('../../server/lib/admissions/applicants');
  const mailbox = [];
  const ctx = { ...t.ctx, mail: { letter: (p, s, l) => mailbox.push({ to: p.email, letter: l }) }, messages: { tokenProblem: () => '', formToken: () => '' } };
  await codes.requestCode(ctx, { email }, { ip: `10.${crypto.randomInt(250)}.${crypto.randomInt(250)}.1` });
  const code = mailbox[0].letter.rows[0].value;
  const res = fakeRes();
  await codes.signIn(ctx, { email, code }, { ip: '10.9.9.9', res });
  const token = /scx_apply=([^;]+)/.exec([].concat(res.headers['set-cookie'])[0])[1];
  const found = await apply.sessionOf(t.ctx, { headers: { cookie: `scx_apply=${token}` } });
  return { applicant: found.applicant, token };
}

async function admissionsApplyUnitChecks({ check, root }) {
  const apply = require('../../server/lib/admissions/apply');
  const applicants = require('../../server/lib/admissions/applicants');
  const codes = require('../../server/lib/admissions/codes');

  await check('apply: settings are read with defaults (one choice, 10-minute codes, public listing) and out-of-range values fall back', async () => {
    assert.deepEqual(apply.settingsOf({ settings: { get: () => ({}) } }), { maxChoices: 1, codeMinutes: 10, confirmDays: 7, retentionDays: 365, publicListing: true });
    const s = apply.settingsOf({ settings: { get: () => ({ admissions: { maxChoices: 3, codeMinutes: 99, publicListing: false, retentionDays: 10 } }) } });
    assert.equal(s.maxChoices, 3);
    assert.equal(s.codeMinutes, 10);
    assert.equal(s.retentionDays, 365);
    assert.equal(s.publicListing, false);
  });

  await check('apply: personal details take only the listed record fields; a national ID, religion, blood group, disability or income is unknown_field', async () => {
    assert.deepEqual(applicants.DETAIL_KEYS.filter((k) => !k.startsWith('current.')),
      ['name.th', 'name.en', 'birth.date', 'nationality', 'mobile', 'email.personal', 'previous.qualification', 'previous.institution']);
    for (const bad of ['nationalId', 'national.id', 'citizenId', 'religion', 'bloodGroup', 'other.disability', 'father.income', 'registered.houseCode', 'studentId']) {
      assert.throws(() => applicants.cleanDetails({ [bad]: '1234567890123' }), (err) => err.status === 400 && err.code === 'unknown_field', bad);
    }
    const ok = applicants.cleanDetails({ 'name.en': '  Somchai   Jaidee ', mobile: '+66 81 234 5678', 'birth.date': '2007-05-01', nationality: 'TH', 'current.country': 'TH', 'previous.qualification': 'highSchool', 'previous.institution': { th: 'โรงเรียน', en: 'School' } });
    assert.equal(ok['name.en'], 'Somchai Jaidee');
    assert.equal(ok.mobile, '+66812345678', 'phones are kept in E.164');
    assert.throws(() => applicants.cleanDetails({ mobile: 'call me' }), (err) => err.code === 'invalid_details' && err.fields.mobile === 'invalid');
    assert.throws(() => applicants.cleanDetails({ 'birth.date': '2999-01-01' }), (err) => err.code === 'invalid_details');
    assert.throws(() => applicants.cleanDetails({ 'current.country': 'US', 'current.province': 10 }), (err) => err.code === 'invalid_details' && err.fields['current.province'] === 'mixed_abroad', 'country first: a foreign address takes no Thai province');
    assert.deepEqual(applicants.missingDetails(ok), []);
    assert.deepEqual(applicants.missingDetails({}).slice(0, 2), ['name.en', 'birth.date']);
  });

  await check('apply: a sign-in code is 6 digits, kept only as a keyed hash, works for codeMinutes, at most 5 tries, once', async () => {
    const mailbox = [];
    const t = await inProcessCtx({ settings: { codeMinutes: 5 }, mailbox });
    const ctx = { ...t.ctx, messages: { tokenProblem: () => '', formToken: () => '' } };
    try {
      const email = 'pim@example.org';
      const askedAt = Date.now();
      assert.deepEqual(await codes.requestCode(ctx, { email }, { ip: '10.0.0.1' }), { ok: true });
      const answeredAt = Date.now();
      const code = mailbox[0].letter.rows[0].value;
      assert.match(code, /^\d{6}$/);
      const x =require('../../server/lib/admissions').forCtx(ctx);
      const applicant = await t.adb.getApplicantByEmailHash(x.emailHash(email));
      const row = await t.adb.getApplyCode(applicant.id);
      assert.ok(!JSON.stringify(row).includes(code), 'the code itself is not stored');
      const madeAt = Date.parse(row.expiresAt) - 5 * 60e3;
      assert.ok(madeAt >= askedAt && madeAt <= answeredAt, 'valid for codeMinutes');
      const raw = fs.readFileSync(path.join(t.tmp, 'admissions.json'), 'utf8');
      assert.ok(!raw.includes(email), 'the email is sealed, never stored in plain text');
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < 5; i += 1) await assert.rejects(codes.signIn(ctx, { email, code: wrong }, { ip: '10.0.0.2', res: fakeRes() }), (e) => e.code === 'code_wrong');
      await assert.rejects(codes.signIn(ctx, { email, code }, { ip: '10.0.0.2', res: fakeRes() }), (e) => e.code === 'code_wrong', 'after 5 wrong tries the right code is dead too');
      mailbox.length = 0;
      await codes.requestCode(ctx, { email }, { ip: '10.0.0.1' });
      const second = mailbox[0].letter.rows[0].value;
      const res = fakeRes();
      assert.deepEqual(await codes.signIn(ctx, { email, code: second }, { ip: '10.0.0.3', res }), { ok: true });
      const cookie = [].concat(res.headers['set-cookie'])[0];
      assert.match(cookie, /^scx_apply=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800$/);
      await assert.rejects(codes.signIn(ctx, { email, code: second }, { ip: '10.0.0.3', res: fakeRes() }), (e) => e.code === 'code_wrong', 'single use');
      mailbox.length = 0;
      await codes.requestCode(ctx, { email }, { ip: '10.0.0.1' });
      const third = mailbox[0].letter.rows[0].value;
      const stale = await t.adb.getApplyCode(applicant.id);
      await t.adb.saveApplyCode({ applicantId: applicant.id, codeHash: stale.codeHash, expiresAt: iso(Date.now() - 1000) });
      await assert.rejects(codes.signIn(ctx, { email, code: third }, { ip: '10.0.0.4', res: fakeRes() }), (e) => e.code === 'code_wrong', 'an expired code is refused');
      assert.equal(await t.adb.getApplyCode(applicant.id), null, 'and removed');
      await assert.rejects(codes.signIn(ctx, { email: 'nobody@example.org', code: '123456' }, { ip: '10.0.0.4', res: fakeRes() }), (e) => e.status === 400 && e.code === 'code_wrong', 'an unknown email gets the same answer');
    } finally {
      await t.stop();
    }
  });

  await check('apply: code checks are timing-safe and an unknown email does the same hashing work', async () => {
    const src = fs.readFileSync(path.join(root, 'server', 'lib', 'admissions', 'codes.js'), 'utf8');
    assert.match(src, /crypto\.timingSafeEqual/);
    assert.match(src, /if \(!row\) \{\n\s+sameHash\(codeHash\(x, DUMMY, given\)/);
    assert.match(src, /const match = sameHash\(codeHash\(x, applicant\.id, given\), row\.codeHash\);\n\s+if \(!spent\)/, 'the hash is compared before the try count decides');
  });

  await check('apply: code requests always answer ok; honeypot, per-email limits and demo mode send nothing; per-address limit answers 429', async () => {
    const mailbox = [];
    const t = await inProcessCtx({ mailbox });
    const ctx = { ...t.ctx, messages: { tokenProblem: () => '', formToken: () => '' } };
    try {
      assert.deepEqual(await codes.requestCode(ctx, { email: 'bot@example.org', website: 'http://spam' }, { ip: '10.1.0.1' }), { ok: true });
      assert.equal(mailbox.length, 0, 'the honeypot sends nothing');
      for (let i = 0; i < 5; i += 1) assert.deepEqual(await codes.requestCode(ctx, { email: 'many@example.org' }, { ip: '10.1.1.1' }), { ok: true });
      assert.equal(mailbox.length, 3, 'three codes per email from one address in 15 minutes');
      for (let i = 0; i < 9; i += 1) assert.deepEqual(await codes.requestCode(ctx, { email: 'many@example.org' }, { ip: `10.1.2.${i + 100}` }), { ok: true });
      assert.equal(mailbox.length, 8, 'eight codes per email in 15 minutes, from any address');
      await assert.rejects(codes.requestCode(ctx, { email: 'not an email' }, { ip: '10.1.0.2' }), (e) => e.status === 400 && e.code === 'bad_email');
      await assert.rejects(codes.requestCode({ ...t.ctx }, { email: 'x@example.org', _t: 'forged' }, { ip: '10.1.0.3' }), (e) => e.status === 400 && e.code === 'form_expired', 'the signed form time is checked');
      const fresh = t.ctx.messages.formToken(codes.FORM);
      await assert.rejects(codes.requestCode({ ...t.ctx }, { email: 'x@example.org', _t: fresh }, { ip: '10.1.0.3' }), (e) => e.code === 'too_fast');
      const refusing = { ...ctx, turnstile: { verify: async (answer) => answer === 'good' } };
      await assert.rejects(codes.requestCode(refusing, { email: 'y@example.org' }, { ip: '10.1.0.4' }), (e) => e.status === 400 && e.code === 'bot_check');
      const before = mailbox.length;
      assert.deepEqual(await codes.requestCode(refusing, { email: 'y@example.org', turnstile: 'good' }, { ip: '10.1.0.4' }), { ok: true });
      assert.equal(mailbox.length, before + 1);
      let limited = null;
      for (let i = 0; i < 25 && !limited; i += 1) {
        try {
          await codes.requestCode(ctx, { email: `ip${i}@example.org` }, { ip: '10.1.9.9' });
        } catch (err) {
          limited = err;
        }
      }
      assert.ok(limited && limited.status === 429, 'one address is limited');
      const prior = process.env.SCX_DEMO_EMAIL_DOMAIN;
      process.env.SCX_DEMO_EMAIL_DOMAIN = 'demo.example.ac.th';
      try {
        const demo = { ...ctx, siteMode: 'demo' };
        const n = mailbox.length;
        assert.deepEqual(await codes.requestCode(demo, { email: 'outside@example.org' }, { ip: '10.1.2.1' }), { ok: true });
        assert.equal(mailbox.length, n, 'demo mode mails only its own domain');
        await codes.requestCode(demo, { email: 'inside@demo.example.ac.th' }, { ip: '10.1.2.1' });
        assert.equal(mailbox.length, n + 1);
      } finally {
        if (prior === undefined) delete process.env.SCX_DEMO_EMAIL_DOMAIN;
        else process.env.SCX_DEMO_EMAIL_DOMAIN = prior;
      }
    } finally {
      await t.stop();
    }
  });

  await check('apply: the applicant session lives in the admissions database, 2 hours idle and 8 hours at most', async () => {
    const t = await inProcessCtx();
    try {
      const { applicant, token } = await signedInApplicant(t, 'sess@example.org');
      const req = { headers: { cookie: `scx_apply=${token}` } };
      const sid = applicants.hashOf(token);
      const s = await t.adb.getApplySession(sid);
      assert.equal(s.applicantId, applicant.id);
      assert.ok(!fs.readFileSync(path.join(t.tmp, 'admissions.json'), 'utf8').includes(token), 'only the hash of the cookie is kept');
      const now = Date.now();
      assert.ok(await applicants.sessionOf(t.ctx, req, now + 119 * 60e3), 'used within two hours');
      assert.ok(await applicants.sessionOf(t.ctx, req, now + 230 * 60e3), 'still there: the last use counts');
      assert.equal(await applicants.sessionOf(t.ctx, req, now + 351 * 60e3 + 2 * 3600e3), null, 'idle for over two hours: gone');
      const two = await signedInApplicant(t, 'max@example.org');
      const req2 = { headers: { cookie: `scx_apply=${two.token}` } };
      let at = Date.now();
      for (let h = 1; h < 8; h += 1) {
        at = Date.now() + h * 3600e3;
        assert.ok(await applicants.sessionOf(t.ctx, req2, at), `hour ${h}`);
      }
      assert.equal(await applicants.sessionOf(t.ctx, req2, Date.now() + 8 * 3600e3 + 1000), null, 'eight hours at most');
    } finally {
      await t.stop();
    }
  });

  await check('apply: documents go through inspect() with the student policy, are sealed at rest, and at most 10 unused files are kept', async () => {
    const t = await inProcessCtx({ rounds: [{ code: `U${crypto.randomBytes(2).toString('hex')}` }] });
    try {
      const { applicant } = await signedInApplicant(t, 'docs@example.org');
      const { round } = t.seeded[0];
      const a = (await apply.create(t.ctx, applicant, { round: round.code, idemKey: crypto.randomUUID() })).application;
      await assert.rejects(apply.upload(t.ctx, applicant, a.id, PDF.javascript, 'transcript'), (e) => e.status === 422, 'a PDF with JavaScript is refused');
      await assert.rejects(apply.upload(t.ctx, applicant, a.id, Buffer.from('MZ program'), 'transcript'), (e) => e.status === 415);
      await assert.rejects(apply.upload(t.ctx, applicant, a.id, PDF.ok, 'passport'), (e) => e.status === 400 && e.code === 'bad_document');
      const f = (await apply.upload(t.ctx, applicant, a.id, PDF.ok, 'transcript')).file;
      const where = path.join(t.tmp, 'uploads', 'admissions', applicant.id, f.id);
      const stored = fs.readFileSync(where);
      assert.ok(require('../../server/lib/vault').isSealed(stored), 'sealed');
      assert.ok(!stored.includes(PDF.ok.subarray(0, 32)), 'no plain bytes');
      if (process.platform !== 'win32') assert.equal(fs.statSync(where).mode & 0o077, 0);
      const again = (await apply.upload(t.ctx, applicant, a.id, PDF.ok, 'transcript')).file;
      assert.ok(!fs.existsSync(where), 'a replaced document is removed');
      assert.deepEqual((await t.adb.listApplicationFiles(a.id)).map((x) => x.id), [again.id]);
      for (let i = 0; i < 10; i += 1) await t.adb.addApplicationFile({ applicationId: a.id, docKey: `old${i}`, size: 1, sha256: 'x' });
      await assert.rejects(apply.upload(t.ctx, applicant, a.id, PDF.ok, 'portfolio'), (e) => e.status === 409 && e.code === 'too_many_files');
    } finally {
      await t.stop();
    }
  });

  await check('apply: job admissions.cleanup removes unused files after 24 hours, ended sessions and codes, and never-used applicants; used files stay', async () => {
    const t = await inProcessCtx({ rounds: [{ code: `C${crypto.randomBytes(2).toString('hex')}` }] });
    try {
      const { applicant } = await signedInApplicant(t, 'clean@example.org');
      const x = require('../../server/lib/admissions').forCtx(t.ctx);
      const a = (await apply.create(t.ctx, applicant, { round: t.seeded[0].round.code, idemKey: crypto.randomUUID() })).application;
      const used = (await apply.upload(t.ctx, applicant, a.id, PDF.ok, 'transcript')).file;
      const orphan = await x.writeFile(applicant.id, PDF.ok);
      await t.adb.addApplicationFile({ id: orphan.id, applicationId: a.id, docKey: 'removed-doc', size: orphan.size, sha256: orphan.sha256, at: iso(Date.now() - 25 * 3600e3) });
      const young = await x.writeFile(applicant.id, PDF.ok);
      await t.adb.addApplicationFile({ id: young.id, applicationId: a.id, docKey: 'removed-doc2', size: young.size, sha256: young.sha256 });
      await t.adb.saveApplicant({ emailHash: 'never-signed-in', createdAt: iso(Date.now() - 2 * DAY) });
      const out = await apply.cleanup(t.ctx, Date.now());
      assert.equal(out.files, 1);
      assert.equal(out.applicants, 1);
      assert.ok(!x.fileExists(applicant.id, orphan.id));
      assert.ok(x.fileExists(applicant.id, young.id), 'younger than 24 hours: kept');
      assert.ok(x.fileExists(applicant.id, used.id), 'a used document is never removed');
      const later = await apply.cleanup(t.ctx, Date.now() + 9 * 3600e3);
      assert.equal(later.sessions, 1, 'the session ended after 8 hours');
      assert.equal((await apply.cleanup(t.ctx, Date.now() + 2 * DAY)).files, 1);
      assert.ok(x.fileExists(applicant.id, used.id));
      const jobs = require('../../server/lib/jobs').createJobs({ start: false, features: () => ({ on: () => false }) });
      apply.registerJobs({ ...t.ctx, jobs });
      const st = jobs.status().find((j) => j.name === 'admissions.cleanup');
      assert.equal(st.minutes, 1440);
      assert.equal(st.feature, 'admissions');
      assert.deepEqual(await jobs.run('admissions.cleanup'), { skipped: 'feature_off' }, 'off: the job does nothing');
      await jobs.stop();
    } finally {
      await t.stop();
    }
  });

  await check('apply: the approval case is opened only when admissions.application is registered; sending works either way', async () => {
    const workflow = require('../../server/lib/workflow');
    const t = await inProcessCtx({ rounds: [{ code: `K${crypto.randomBytes(2).toString('hex')}` }] });
    const had = workflow.types.get(apply.CASE_TYPE);
    try {
      const { round, programmes } = t.seeded[0];
      const fill = async (email) => {
        const { applicant } = await signedInApplicant(t, email);
        let a = (await apply.create(t.ctx, applicant, { round: round.code, idemKey: crypto.randomUUID() })).application;
        a = (await apply.update(t.ctx, applicant, a.id, { version: a.version, programmeIds: [programmes[0].id], details: { 'name.en': 'A B', 'birth.date': '2007-01-01', nationality: 'TH', mobile: '+66812345678', 'current.country': 'TH', 'previous.qualification': 'highSchool', 'previous.institution': { en: 'School', th: '' } } })).application;
        await apply.upload(t.ctx, applicant, a.id, PDF.ok, 'transcript');
        return { applicant, a: (await apply.getOwn(t.ctx, applicant, a.id)).application };
      };
      workflow.types.delete(apply.CASE_TYPE);
      let calls = 0;
      apply.useCaseOpener(async () => { calls += 1; return 'wf_case000000000000000001'; });
      const one = await fill('case1@example.org');
      const sent = (await apply.send(t.ctx, one.applicant, one.a.id, { version: one.a.version, consent: true })).application;
      assert.equal(sent.status, 'sent');
      assert.equal((await t.adb.getApplication(sent.id)).caseId, null, 'no type registered: no case');
      assert.equal(calls, 0);
      workflow.types.set(apply.CASE_TYPE, { type: apply.CASE_TYPE, feature: 'admissions' });
      const two = await fill('case2@example.org');
      await apply.send(t.ctx, two.applicant, two.a.id, { version: two.a.version, consent: true });
      assert.equal((await t.adb.getApplication(two.a.id)).caseId, 'wf_case000000000000000001');
      apply.useCaseOpener(async () => { throw new Error('engine down'); });
      const three = await fill('case3@example.org');
      const third = (await apply.send(t.ctx, three.applicant, three.a.id, { version: three.a.version, consent: true })).application;
      assert.equal(third.status, 'sent', 'a case that cannot open does not undo the sending');
      assert.equal(third.number, `${round.code}-00003`, 'and keeps the number: no gaps');
    } finally {
      apply.useCaseOpener(null);
      if (had) workflow.types.set(apply.CASE_TYPE, had);
      else workflow.types.delete(apply.CASE_TYPE);
      await t.stop();
    }
  });

  await check('apply: public listing off hides the round list; a round outside its dates or not open is not found', async () => {
    const code = `P${crypto.randomBytes(2).toString('hex')}`;
    const t = await inProcessCtx({ settings: { publicListing: false }, rounds: [{ code }, { code: `${code}D`, status: 'draft' }, { code: `${code}L`, closesAt: iso(Date.now() - 1000) }] });
    try {
      await assert.rejects(apply.listRounds(t.ctx, new URLSearchParams()), (e) => e.status === 404);
      assert.equal((await apply.getRound(t.ctx, code)).round.code, code, 'a direct link still opens an open round');
      for (const c of [`${code}D`, `${code}L`, '../x', '']) await assert.rejects(apply.getRound(t.ctx, c), (e) => e.status === 404, c);
    } finally {
      await t.stop();
    }
  });
}

function applySweepPaths(root) {
  const { listRoutes } = require('./fuzz-routes');
  return listRoutes(root).map((r) => {
    const [method, p] = r.key.split(' ');
    return { method, path: p.replace(/:(\w+)/g, (_, k) => (k === 'id' ? 'aa_00000000-0000-0000-0000-000000000000' : 'x')) };
  });
}

async function admissionsApplyHttpChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-apply-http-'));
  const file = path.join(tmp, 'admissions', 'admissions.json');
  const code = `T${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const adb = await openJsonDb(file);
  const seeded = await seedRound(adb, { code });
  await seedRound(adb, { code: `${code}DRAFT`, status: 'draft' });
  await seedRound(adb, { code: `${code}OLD`, opensAt: iso(Date.now() - 10 * DAY), closesAt: iso(Date.now() - DAY) });
  await adb.close();
  const smtp = await fakeSmtp();
  let s = null;
  try {
    s = await startAdmissionsServer(root, {
      settings: { admissions: { maxChoices: 2 } },
      env: { SCX_ADMISSIONS_JSON_FILE: file, SCX_SMTP_URL: `smtp://mailer:secret@127.0.0.1:${smtp.port}`, SCX_SMTP_INSECURE: '1', SCX_MAIL_FROM: 'Scholaryx <no-reply@example.ac.th>', SCX_PUBLIC_URL: 'http://127.0.0.1' },
    });
    const { call } = makeClient(s.base);
    const mailTo = async (to, from) => {
      for (let i = 0; i < 60; i += 1) {
        const hit = smtp.mails.slice(from).find((m) => m.to === to);
        if (hit) return hit;
        await sleep(100);
      }
      return null;
    };
    const form = (await call('GET', '/api/apply/me', { as: 'anon' })).data.form;
    await sleep(3200);
    const signIn = async (as, email) => {
      const from = smtp.mails.length;
      const r = await call('POST', '/api/apply/code', { as, body: { email, _t: form.token, lang: 'en' } });
      assert.deepEqual(r.data, { ok: true });
      const mail = await mailTo(email, from);
      assert.ok(mail, `a code was mailed to ${email}`);
      const got = /\b(\d{6})\b/.exec(mail.text)[1];
      const done = await call('POST', '/api/apply/sign-in', { as, body: { email, code: got } });
      assert.equal(done.status, 200, JSON.stringify(done.data));
      return mail;
    };

    await check('apply (server): the code route always answers ok, mails a 6-digit code, and the sign-in sets an HttpOnly scx_apply cookie', async () => {
      assert.equal(form.token.length > 10, true);
      const unknown = await call('POST', '/api/apply/code', { body: { email: 'first.time@example.org', _t: form.token } });
      assert.deepEqual(unknown.data, { ok: true });
      assert.equal(unknown.headers.get('cache-control'), 'no-store');
      const noStamp = await call('POST', '/api/apply/code', { body: { email: 'a@example.org' } });
      assert.equal(noStamp.status, 400);
      assert.equal(noStamp.data.error, 'form_expired');
      const from = smtp.mails.length;
      const r = await call('POST', '/api/apply/code', { as: 'pim', body: { email: 'pim@example.org', _t: form.token } });
      assert.deepEqual(r.data, { ok: true });
      const mail = await mailTo('pim@example.org', from);
      assert.match(mail.text, /\b\d{6}\b/);
      assert.ok(!/pim@example\.org/.test(mail.subject));
      const bad = await call('POST', '/api/apply/sign-in', { as: 'pim', body: { email: 'pim@example.org', code: '12345' } });
      assert.equal(bad.status, 400);
      assert.equal(bad.data.error, 'code_wrong');
      const good = await call('POST', '/api/apply/sign-in', { as: 'pim', body: { email: 'pim@example.org', code: /\b(\d{6})\b/.exec(mail.text)[1] } });
      assert.equal(good.status, 200);
      const cookie = good.headers.getSetCookie().find((c) => c.startsWith('scx_apply='));
      assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800/);
      const me = await call('GET', '/api/apply/me', { as: 'pim' });
      assert.equal(me.data.signedIn, true);
      assert.equal(me.data.applicant.email, 'pim@example.org');
      assert.ok(!fs.readFileSync(file, 'utf8').includes('pim@example.org'), 'the email is sealed at rest');
    });

    await check('apply (server): an applicant session is refused (404) on every route outside /api/apply, and staff sessions on every /api/apply route', async () => {
      const paths = applySweepPaths(root);
      assert.ok(paths.length > 300, `${paths.length} routes`);
      const leaks = [];
      for (const r of paths) {
        if (r.path.startsWith('/api/apply/')) continue;
        const got = await call(r.method, r.path, { as: 'pim' });
        const open = r.method === 'GET' && r.path === '/api/branding';
        if (open ? got.status !== 200 : got.status !== 404 || got.data.error !== 'not_found') leaks.push(`${r.method} ${r.path} → ${got.status}`);
      }
      assert.deepEqual(leaks, []);
      assert.equal((await call('POST', '/api/auth/login', { as: 'admin', body: ADMIN })).status, 200);
      assert.equal((await call('POST', '/api/auth/login', { as: 'student', body: STUDENT })).status, 200);
      const applyPaths = paths.filter((r) => r.path.startsWith('/api/apply/'));
      assert.ok(applyPaths.length >= 14);
      for (const as of ['admin', 'student']) {
        for (const r of applyPaths) {
          const target = r.path.replace('/x', `/${code}`);
          const got = r.path.endsWith('/files')
            ? await call(r.method, `${target}?doc=transcript`, { as, raw: PDF.ok })
            : await call(r.method, target, { as, body: r.method === 'GET' ? undefined : { email: 'pim@example.org' } });
          if (got.status !== 404) leaks.push(`${as} ${r.method} ${r.path} → ${got.status}`);
        }
      }
      assert.deepEqual(leaks, []);
      for (const page of ['/home', '/login', '/profile', '/console']) assert.equal((await call('GET', page, { as: 'pim', headers: { Accept: 'text/html' } })).status, 404, `applicant on ${page}`);
      for (const page of ['/apply', '/apply/me', `/apply/round/${code}`]) {
        assert.equal((await call('GET', page, { as: 'pim', headers: { Accept: 'text/html' } })).status, 200, `applicant on ${page}`);
        assert.equal((await call('GET', page, { as: 'admin', headers: { Accept: 'text/html' } })).status, 404, `staff on ${page}`);
        assert.equal((await call('GET', page, { headers: { Accept: 'text/html' } })).status, 200, `visitor on ${page}`);
      }
      const router = fs.readFileSync(path.join(root, 'server', 'router.js'), 'utf8');
      const d = router.indexOf('async function dispatch(');
      assert.ok(router.indexOf('applyAccess.applicantFor(ctx, req, req.method, url.pathname)', d) < router.indexOf('isMachinePath(url.pathname)', d), 'checked first, for every route');
    });

    await check('apply (server): the public list shows only open rounds within their dates, and a round page its programmes and documents', async () => {
      const list = await call('GET', '/api/apply/rounds');
      assert.equal(list.status, 200);
      const codes = list.data.items.map((r) => r.code);
      assert.ok(codes.includes(code));
      assert.ok(!codes.includes(`${code}DRAFT`) && !codes.includes(`${code}OLD`));
      assert.equal(list.data.limit, 50);
      assert.equal((await call('GET', '/api/apply/rounds?limit=1000')).data.limit, 200, 'at most 200 a page');
      const one = await call('GET', `/api/apply/rounds/${code.toLowerCase()}`);
      assert.equal(one.data.round.programmes.length, 2);
      assert.deepEqual(one.data.round.documents.map((d) => [d.key, d.required]), [['transcript', true], ['portfolio', false]]);
      assert.equal(one.data.round.maxChoices, 2);
      assert.ok(!JSON.stringify(one.data).includes('staff-x'), 'who made the round is not shown');
      assert.equal((await call('GET', `/api/apply/rounds/${code}DRAFT`)).status, 404);
      assert.equal((await call('GET', `/api/apply/rounds/${code}OLD`)).status, 404);
    });

    let app = null;
    await check('apply (server): one application per round, created once per idemKey; another applicant cannot reuse the key', async () => {
      const key = crypto.randomUUID();
      const a = await call('POST', '/api/apply/applications', { as: 'pim', body: { round: code, idemKey: key } });
      assert.equal(a.status, 200, JSON.stringify(a.data));
      const again = await call('POST', '/api/apply/applications', { as: 'pim', body: { round: code, idemKey: key } });
      assert.equal(again.data.application.id, a.data.application.id, 'the same key gives the same application');
      const other = await call('POST', '/api/apply/applications', { as: 'pim', body: { round: code, idemKey: crypto.randomUUID() } });
      assert.equal(other.status, 409);
      assert.equal(other.data.error, 'already_applied');
      assert.equal(other.data.detail.id, a.data.application.id);
      assert.equal((await call('POST', '/api/apply/applications', { as: 'pim', body: { round: `${code}DRAFT`, idemKey: crypto.randomUUID() } })).status, 404);
      assert.equal((await call('POST', '/api/apply/applications', { body: { round: code, idemKey: crypto.randomUUID() } })).status, 401, 'signed out');
      await signIn('kai', 'kai@example.org');
      const stolen = await call('POST', '/api/apply/applications', { as: 'kai', body: { round: code, idemKey: key } });
      assert.equal(stolen.status, 409);
      assert.equal(stolen.data.error, 'idempotency_mismatch');
      assert.equal((await call('GET', `/api/apply/applications/${a.data.application.id}`, { as: 'kai' })).status, 404, 'someone else\'s application is not found');
      app = a.data.application;
    });

    await check('apply (server): personal details: no national ID field accepted (unknown_field); valid ones are sealed at rest', async () => {
      const nid = await call('POST', `/api/apply/applications/${app.id}`, { as: 'pim', body: { version: app.version, details: { nationalId: '1101700203451' } } });
      assert.equal(nid.status, 400);
      assert.equal(nid.data.error, 'unknown_field');
      const details = { 'name.th': 'พิมพ์ชนก ใจดี', 'name.en': 'Pimchanok Jaidee', 'birth.date': '2007-03-04', nationality: 'TH', mobile: '+66 81 234 5678', 'current.country': 'TH', 'previous.qualification': 'highSchool', 'previous.institution': { th: 'โรงเรียนสาธิต', en: 'Demonstration School' } };
      const saved = await call('POST', `/api/apply/applications/${app.id}`, { as: 'pim', body: { version: app.version, details, programmeIds: [seeded.programmes[1].id, seeded.programmes[0].id] } });
      assert.equal(saved.status, 200, JSON.stringify(saved.data));
      assert.equal(saved.data.details.mobile, '+66812345678');
      assert.deepEqual(saved.data.application.programmeIds, [seeded.programmes[1].id, seeded.programmes[0].id], 'choices keep their order');
      const raw = fs.readFileSync(file, 'utf8');
      for (const plain of ['Pimchanok', 'พิมพ์ชนก', '812345678', 'Demonstration']) assert.ok(!raw.includes(plain), `${plain} is sealed`);
      const three = await call('POST', `/api/apply/applications/${app.id}`, { as: 'pim', body: { version: saved.data.application.version, programmeIds: [seeded.programmes[0].id, seeded.programmes[1].id, seeded.programmes[0].id] } });
      assert.equal(three.data.error, 'too_many_choices');
      const stale = await call('POST', `/api/apply/applications/${app.id}`, { as: 'pim', body: { version: 1, programmeIds: [] } });
      assert.equal(stale.status, 409);
      app = saved.data.application;
    });

    await check('apply (server): sending needs consent and the required documents; it numbers the application and mails the number only', async () => {
      const noConsent = await call('POST', `/api/apply/applications/${app.id}/send`, { as: 'pim', body: { version: app.version } });
      assert.equal(noConsent.status, 400);
      assert.equal(noConsent.data.error, 'consent_needed');
      const noDocs = await call('POST', `/api/apply/applications/${app.id}/send`, { as: 'pim', body: { version: app.version, consent: true } });
      assert.equal(noDocs.status, 409);
      assert.equal(noDocs.data.error, 'documents_missing');
      assert.deepEqual(noDocs.data.detail.documents, ['transcript']);
      const js = await call('POST', `/api/apply/applications/${app.id}/files?doc=transcript`, { as: 'pim', raw: PDF.javascript });
      assert.equal(js.status, 422);
      const up = await call('POST', `/api/apply/applications/${app.id}/files?doc=transcript`, { as: 'pim', raw: PDF.ok });
      assert.equal(up.status, 200, JSON.stringify(up.data));
      assert.equal((await call('POST', `/api/apply/applications/${app.id}/files?doc=transcript`, { raw: PDF.ok })).status, 401);
      const stored = fs.readdirSync(path.join(s.tmp, 'uploads', 'admissions'));
      assert.equal(stored.length, 1);
      const from = smtp.mails.length;
      const sent = await call('POST', `/api/apply/applications/${app.id}/send`, { as: 'pim', body: { version: app.version, consent: true } });
      assert.equal(sent.status, 200, JSON.stringify(sent.data));
      assert.equal(sent.data.application.status, 'sent');
      assert.equal(sent.data.application.number, `${code}-00001`);
      const mail = await mailTo('pim@example.org', from);
      assert.ok(mail.text.includes(`${code}-00001`));
      for (const word of ['Pimchanok', 'พิมพ์ชนก', 'Demonstration', '812345678']) assert.ok(!mail.text.includes(word) && !mail.html.includes(word), `${word} is not in the mail`);
      const twice = await call('POST', `/api/apply/applications/${app.id}/send`, { as: 'pim', body: { version: app.version, consent: true } });
      assert.equal(twice.data.application.number, `${code}-00001`, 'sending twice changes nothing');
      const late = await call('POST', `/api/apply/applications/${app.id}`, { as: 'pim', body: { version: sent.data.application.version, programmeIds: [] } });
      assert.equal(late.status, 409);
      const locked = await call('POST', `/api/apply/applications/${app.id}/files?doc=portfolio`, { as: 'pim', raw: PDF.ok });
      assert.equal(locked.status, 409);
      const audit = JSON.parse(fs.readFileSync(file, 'utf8')).audit.filter((e) => e.applicationId === app.id);
      assert.ok(audit.some((e) => e.action === 'apply.sent' && e.detail.number === `${code}-00001` && e.detail.consent === true));
      assert.ok(!JSON.stringify(audit).match(/Pimchanok|pim@example|812345678/), 'the audit keeps ids and numbers only');
      app = sent.data.application;
    });

    await check('apply (server): a withdrawn application cannot be sent; withdrawing twice is harmless; a decided one cannot be withdrawn', async () => {
      const w = await call('POST', `/api/apply/applications/${app.id}/withdraw`, { as: 'pim', body: { version: app.version } });
      assert.equal(w.status, 200, JSON.stringify(w.data));
      assert.equal(w.data.application.status, 'withdrawn');
      assert.equal((await call('POST', `/api/apply/applications/${app.id}/withdraw`, { as: 'pim', body: { version: app.version } })).data.application.status, 'withdrawn');
      assert.equal((await call('POST', `/api/apply/applications/${app.id}/send`, { as: 'pim', body: { version: w.data.application.version, consent: true } })).status, 409);
      const mine = await call('GET', '/api/apply/me', { as: 'pim' });
      assert.equal(mine.data.total, 1);
      assert.equal(mine.data.items[0].round.code, code);
    });

    await check('apply (server): sign-out ends the session in the admissions database; the cookie no longer opens anything', async () => {
      const cookieBefore = (await call('GET', '/api/apply/me', { as: 'kai' })).data.signedIn;
      assert.equal(cookieBefore, true);
      const out = await call('POST', '/api/apply/sign-out', { as: 'kai', body: {} });
      assert.equal(out.status, 200);
      assert.equal((await call('GET', '/api/apply/me', { as: 'kai' })).data.signedIn, false);
      assert.equal((await call('GET', '/api/me', { as: 'kai' })).status, 401, 'a signed-out applicant is an ordinary visitor again');
    });
  } finally {
    if (s) await s.stop();
    smtp.server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  await check('apply (server): switched off, the apply pages and routes are gone and an old scx_apply cookie changes nothing', async () => {
    const off = await startAdmissionsServer(root, { features: { admissions: false } });
    try {
      const cookie = { Cookie: `scx_apply=${crypto.randomBytes(32).toString('base64url')}` };
      for (const [m, u] of [['GET', '/api/apply/rounds'], ['POST', '/api/apply/code'], ['GET', '/api/apply/me'], ['GET', '/api/apply/geo/th/provinces']]) {
        const r = await off.call(m, u, { headers: cookie, body: m === 'POST' ? { email: 'x@example.org' } : undefined });
        assert.equal(r.status, 404, `${m} ${u}`);
      }
      for (const page of ['/apply', '/apply/me']) assert.equal((await off.call('GET', page)).status, 404);
      assert.equal((await off.call('GET', '/api/branding', { headers: cookie })).status, 200);
      assert.equal((await off.call('GET', '/login', { headers: cookie })).status, 200);
      const branding = (await off.call('GET', '/api/branding')).data;
      assert.ok(!branding.features.includes('admissions'));
      const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
      const answer = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: off.port, method: 'POST', path: '/api/apply/applications/aa_00000000-0000-0000-0000-000000000000/files?doc=x',
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': big.length, 'X-Scholaryx-Upload': '1', 'X-File-Name': 'a.pdf', Origin: off.base } }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, connection: res.headers.connection, text: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end(big);
      });
      assert.equal(answer.status, 404);
      assert.equal(JSON.parse(answer.text).error, 'not_found');
      assert.notEqual(answer.connection, 'close', 'a full-size upload to the switched-off route is read to the end and answered, not cut off');
    } finally {
      await off.stop();
    }
  });
}

async function applyAdapterSemantics(check, label, open) {
  const adb = await open();
  const tag = crypto.randomBytes(3).toString('hex').toUpperCase();
  try {
    await check(`apply (${label}): one live code per applicant; tries are spent atomically and stop at the limit; a code is used once`, async () => {
      const p = await adb.saveApplicant({ emailHash: `h-${tag}-1` });
      const c1 = await adb.saveApplyCode({ applicantId: p.id, codeHash: 'one', expiresAt: iso(Date.now() + 60e3) });
      const c2 = await adb.saveApplyCode({ applicantId: p.id, codeHash: 'two', expiresAt: iso(Date.now() + 60e3) });
      assert.equal((await adb.getApplyCode(p.id)).id, c2.id);
      assert.equal(await adb.spendApplyCodeTry(c1.id), null, 'the earlier code is gone');
      const spent = await Promise.all(Array.from({ length: 12 }, () => adb.spendApplyCodeTry(c2.id, { maxTries: 5 })));
      assert.equal(spent.filter(Boolean).length, 5, 'five tries, even at once');
      const c3 = await adb.saveApplyCode({ applicantId: p.id, codeHash: 'three', expiresAt: iso(Date.now() + 60e3) });
      const used = await Promise.all([adb.deleteApplyCode(c3.id), adb.deleteApplyCode(c3.id)]);
      assert.equal(used.filter(Boolean).length, 1, 'used once');
      const old = await adb.saveApplyCode({ applicantId: p.id, codeHash: 'old', expiresAt: iso(Date.now() - 1000) });
      assert.equal(await adb.spendApplyCodeTry(old.id), null, 'expired');
      await assert.rejects(adb.saveApplyCode({ applicantId: `ac_${crypto.randomUUID()}`, codeHash: 'x', expiresAt: iso(Date.now() + 1000) }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'applicant');
    });

    await check(`apply (${label}): sessions are found by id, touched, ended and purged when idle or past their end`, async () => {
      const p = await adb.saveApplicant({ emailHash: `h-${tag}-2` });
      const id = crypto.randomBytes(32).toString('hex');
      const s = await adb.createApplySession({ id, applicantId: p.id, createdAt: iso(Date.now() - 3 * 3600e3), expiresAt: iso(Date.now() + 5 * 3600e3) });
      assert.equal(s.lastSeenAt, s.createdAt);
      await assert.rejects(adb.createApplySession({ id, applicantId: p.id, expiresAt: iso(Date.now() + 1000) }), (e) => e.code === 'SCX_CONFLICT');
      const touched = await adb.touchApplySession(id, iso(Date.now()));
      assert.ok(Date.parse(touched.lastSeenAt) > Date.parse(s.createdAt));
      const idle = crypto.randomBytes(32).toString('hex');
      await adb.createApplySession({ id: idle, applicantId: p.id, createdAt: iso(Date.now() - 3 * 3600e3), expiresAt: iso(Date.now() + 5 * 3600e3) });
      const ended = crypto.randomBytes(32).toString('hex');
      await adb.createApplySession({ id: ended, applicantId: p.id, createdAt: iso(Date.now() - 9 * 3600e3), expiresAt: iso(Date.now() - 3600e3) });
      const out = await adb.purgeApplyAccess({ now: iso(Date.now()), idleBefore: iso(Date.now() - 2 * 3600e3) });
      assert.ok(out.sessions >= 2);
      assert.ok(await adb.getApplySession(id));
      assert.equal(await adb.getApplySession(idle), null);
      assert.equal(await adb.getApplySession(ended), null);
      assert.equal(await adb.deleteApplySessionsOf(p.id), 1);
      assert.equal(await adb.deleteApplySession(id), null);
    });

    await check(`apply (${label}): unused files are the replaced ones and those of documents the round no longer asks for`, async () => {
      const p = await adb.saveApplicant({ emailHash: `h-${tag}-3` });
      const r = await adb.saveRound({ code: `F${tag}`, status: 'open' });
      await adb.saveRoundDocuments(r.id, [{ key: 'a', name: { en: 'A' }, required: true }, { key: 'b', name: { en: 'B' } }]);
      const a = await adb.saveApplication({ roundId: r.id, applicantId: p.id });
      const old = Date.now() - 2 * DAY;
      const f1 = await adb.addApplicationFile({ applicationId: a.id, docKey: 'a', size: 1, sha256: 's', at: iso(old) });
      const f2 = await adb.addApplicationFile({ applicationId: a.id, docKey: 'a', size: 1, sha256: 's', at: iso(old + 1000) });
      const f3 = await adb.addApplicationFile({ applicationId: a.id, docKey: 'gone', size: 1, sha256: 's', at: iso(old) });
      const f4 = await adb.addApplicationFile({ applicationId: a.id, docKey: 'b', size: 1, sha256: 's', at: iso(old) });
      const mine = await adb.listApplicantFiles(p.id);
      assert.deepEqual(Object.fromEntries(mine.map((f) => [f.id, f.used])), { [f1.id]: false, [f2.id]: true, [f3.id]: false, [f4.id]: true });
      assert.ok(mine.every((f) => f.roundId === r.id && f.applicantId === p.id));
      const unused = await adb.listUnusedApplicationFiles({ before: iso(Date.now() - DAY), limit: 500 });
      const ours = unused.filter((f) => f.applicationId === a.id).map((f) => f.id).sort();
      assert.deepEqual(ours, [f1.id, f3.id].sort());
      assert.ok(unused.every((f) => f.applicantId));
      assert.deepEqual((await adb.listUnusedApplicationFiles({ before: iso(old - 1000), limit: 500 })).filter((f) => f.applicationId === a.id), [], 'none older than the cut');
    });

    await check(`apply (${label}): applicants who never signed in, applied or hold a live code are purged after a day; others stay`, async () => {
      const idle = await adb.saveApplicant({ emailHash: `h-${tag}-4`, createdAt: iso(Date.now() - 2 * DAY) });
      const fresh = await adb.saveApplicant({ emailHash: `h-${tag}-5` });
      const signed = await adb.saveApplicant({ emailHash: `h-${tag}-6`, createdAt: iso(Date.now() - 2 * DAY), lastSignInAt: iso(Date.now() - DAY / 2) });
      const waiting = await adb.saveApplicant({ emailHash: `h-${tag}-7`, createdAt: iso(Date.now() - 2 * DAY) });
      await adb.saveApplyCode({ applicantId: waiting.id, codeHash: 'w', expiresAt: iso(Date.now() + 60e3) });
      const r = await adb.saveRound({ code: `G${tag}`, status: 'open' });
      const applied = await adb.saveApplicant({ emailHash: `h-${tag}-8`, createdAt: iso(Date.now() - 2 * DAY) });
      await adb.saveApplication({ roundId: r.id, applicantId: applied.id });
      await adb.purgeIdleApplicants({ before: iso(Date.now() - DAY), limit: 1000 });
      assert.equal(await adb.getApplicant(idle.id), null);
      for (const keep of [fresh, signed, waiting, applied]) assert.ok(await adb.getApplicant(keep.id));
    });

    await check(`apply (${label}): applicants who signed in but never applied are purged once their last sign-in is older than the cut, with their ended codes and sessions; a live code, live session, application or recent sign-in keeps them`, async () => {
      const long = iso(Date.now() - 3 * DAY);
      const last = iso(Date.now() - 2 * DAY);
      const gone = await adb.saveApplicant({ emailHash: `h-${tag}-9`, emailSealed: 'sealed-mail', lang: 'th', createdAt: long, lastSignInAt: last });
      const endedCode = await adb.saveApplyCode({ applicantId: gone.id, codeHash: 'e', expiresAt: iso(Date.now() - 1000) });
      const endedSession = crypto.randomBytes(32).toString('hex');
      await adb.createApplySession({ id: endedSession, applicantId: gone.id, createdAt: last, expiresAt: iso(Date.now() - 1000) });
      const recent = await adb.saveApplicant({ emailHash: `h-${tag}-10`, createdAt: long, lastSignInAt: iso(Date.now() - 3600e3) });
      const coded = await adb.saveApplicant({ emailHash: `h-${tag}-11`, createdAt: long, lastSignInAt: last });
      await adb.saveApplyCode({ applicantId: coded.id, codeHash: 'c', expiresAt: iso(Date.now() + 60e3) });
      const live = await adb.saveApplicant({ emailHash: `h-${tag}-12`, createdAt: long, lastSignInAt: last });
      const liveSession = crypto.randomBytes(32).toString('hex');
      await adb.createApplySession({ id: liveSession, applicantId: live.id, createdAt: iso(Date.now() - 600e3), expiresAt: iso(Date.now() + 3600e3) });
      const r = await adb.saveRound({ code: `P${tag}`, status: 'open' });
      const applied = await adb.saveApplicant({ emailHash: `h-${tag}-13`, createdAt: long, lastSignInAt: last });
      await adb.saveApplication({ roundId: r.id, applicantId: applied.id });
      assert.ok(await adb.purgeIdleApplicants({ before: iso(Date.now() - DAY), limit: 1000 }) >= 1);
      assert.equal(await adb.getApplicant(gone.id), null, 'signed in two days ago, never applied');
      assert.equal(await adb.getApplicantByEmailHash(`h-${tag}-9`), null, 'the email hash is gone');
      assert.equal(await adb.getApplyCode(gone.id), null, `the ended code ${endedCode.id} is gone`);
      assert.equal(await adb.getApplySession(endedSession), null, 'the ended session is gone');
      for (const keep of [recent, coded, live, applied]) assert.ok(await adb.getApplicant(keep.id), keep.emailHash);
      assert.ok(await adb.getApplySession(liveSession), 'the live session stays');
    });
  } finally {
    await adb.close();
  }
}

async function admissionsApplyAdapterChecks({ check }) {
  const { ConflictError } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-apply-adapter-'));
  try {
    const createJson = require('../../server/db/admissions/admissions-json');
    await applyAdapterSemantics(check, 'json', () => createJson({ file: path.join(tmp, 'admissions.json') }, { ConflictError }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const url = process.env.SCX_ADMISSIONS_DB_URL;
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !url) return;
  const { loadConfig } = require('../../server/lib/config');
  const createPg = require('../../server/db/admissions/admissions-postgres');
  const opts = loadConfig().database.postgres || {};
  await applyAdapterSemantics(check, 'postgres', () => createPg({ url, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized }, { ConflictError }));
}

async function admissionsApplyScaleChecks({ check }) {
  const apply = require('../../server/lib/admissions/apply');
  const n = Math.max(500, Number(process.env.SCX_FIXTURE_APPLICANTS) || 2000);
  const t = await inProcessCtx({ rounds: [{ code: `S${crypto.randomBytes(2).toString('hex')}` }] });
  try {
    await check(`apply scale (json): ${n} applicants — an applicant's list, the round list and the cleanup each read a fixed number of times`, async () => {
      const { round } = t.seeded[0];
      const ids = [];
      for (let i = 0; i < n; i += 1) {
        const p = await t.adb.saveApplicant({ emailHash: `scale-${i}` });
        const a = await t.adb.saveApplication({ roundId: round.id, applicantId: p.id, status: 'draft' });
        if (i % 10 === 0) await t.adb.addApplicationFile({ applicationId: a.id, docKey: 'transcript', size: 1, sha256: 'x' });
        ids.push(p);
      }
      const counts = {};
      const real = t.ctx.admissionsDb;
      t.ctx.admissionsDb = new Proxy(real, { get: (o, k) => (typeof o[k] === 'function' ? (...a) => { counts[k] = (counts[k] || 0) + 1; return o[k](...a); } : o[k]) });
      const require_ = require('../../server/lib/admissions');
      const view = { ...t.ctx };
      const cached = require_.forCtx(view);
      assert.ok(cached.db());
      const started = Date.now();
      const out = await apply.me(view, ids[n - 1], new URLSearchParams('limit=500'));
      assert.equal(out.total, 1);
      assert.equal(out.limit, 200, 'pages hold at most 200');
      assert.deepEqual(Object.keys(counts).sort(), ['countApplications', 'listApplications', 'listRounds']);
      assert.ok(Object.values(counts).every((v) => v === 1), JSON.stringify(counts));
      for (const k of Object.keys(counts)) delete counts[k];
      const list = await apply.listRounds(view, new URLSearchParams());
      assert.equal(list.total, 1);
      assert.deepEqual(counts, { listRounds: 1, countRounds: 1 });
      for (const k of Object.keys(counts)) delete counts[k];
      await apply.cleanup(view);
      assert.equal(counts.listUnusedApplicationFiles, 1, 'one read finds every file to remove');
      assert.ok(Date.now() - started < 10000);
      t.ctx.admissionsDb = real;
    });
  } finally {
    await t.stop();
  }
}

async function admissionsApplyI18nChecks({ check, root }) {
  await check('apply: every apply.* text used by the pages and the server exists in English and Thai', async () => {
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    const files = ['public/js/pages/apply.js', 'public/js/pages/apply-form.js', 'public/js/pages/apply-common.js', 'views/apply.html', 'server/index.js'].map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
    const used = new Set([...files.matchAll(/['"`](apply\.[A-Za-z0-9_.]+)['"`]/g)].map((m) => m[1]).filter((k) => !k.endsWith('.')));
    assert.ok(used.size > 30, `${used.size} keys`);
    const missing = [...used].filter((k) => !en[k] || !th[k]);
    assert.deepEqual(missing, []);
    const ownKeys = Object.keys(en).filter((k) => k.startsWith('apply.'));
    assert.deepEqual(ownKeys.filter((k) => !th[k]), []);
    assert.deepEqual(Object.keys(th).filter((k) => k.startsWith('apply.') && !en[k]), []);
  });
}

module.exports = { admissionsApplyUnitChecks, admissionsApplyHttpChecks, admissionsApplyAdapterChecks, admissionsApplyScaleChecks, admissionsApplyI18nChecks, seedRound, makeClient, inProcessCtx, fakeRes };
