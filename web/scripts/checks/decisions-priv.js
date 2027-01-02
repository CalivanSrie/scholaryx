'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

async function privDbs(root) {
  const { createDb } = require('../../server/db');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-priv-'));
  const list = [{ name: 'json', db: await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root }), url: '' }];
  const url = process.env.SCX_DB_ADAPTER === 'postgres' ? process.env.SCX_DB_URL : '';
  if (url) list.push({ name: 'postgres', db: await require('../../server/db/adapters/postgres')({ url }), url });
  return { list, done: async () => { for (const x of list) if (x.db.close) await x.db.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

async function decisionsPrivChecks({ check, root }) {
  await check('decisions priv 18: a Buddhist-era year in a date column of an import is refused with its own reason instead of being saved as a year five centuries ahead', async () => {
    const imports = require('../../server/lib/imports');
    const col = { key: 'd', type: 'date', name: { en: 'D' } };
    assert.deepEqual(imports.readCell(col, '2569-05-30'), { code: 'buddhist_year' });
    assert.deepEqual(imports.readCell(col, '2201-01-01'), { code: 'buddhist_year' });
    assert.deepEqual(imports.readCell(col, '2200-01-01'), { value: '2200-01-01' });
    assert.deepEqual(imports.readCell(col, '2026-05-30'), { value: '2026-05-30' });
    for (const lang of ['en', 'th']) {
      const dict = require(`${root}/public/i18n/${lang}.json`);
      assert.ok(dict['imports.reason.buddhist_year'], `${lang} has the reason`);
    }
  });
  await check('decisions priv 11: an advisor link nobody has confirmed gives no approval right anywhere (approval flows, exams, graduation, registration, leave, transfer), the same rule the records and advisor pages use', async () => {
    const tree = { rootId: 'root', byId: new Map([['root', { id: 'root' }]]), ancestors: () => ['root'] };
    const teacher = { id: 't1', active: true };
    const plain = { id: 's1', active: true, advisorId: 't1' };
    const confirmed = { ...plain, advisorRecords: 't1' };
    const people = new Map([['t1', teacher]]);
    const access = { tree: () => tree, is: { teacher: (u) => u.id === 't1', student: (u) => u.id === 's1' }, can: () => false, assignmentsOf: () => [], scopeUnits: () => [] };
    const step = { stepId: 'a', status: 'active', approvers: [{ kind: 'advisor' }], assignees: ['t1'] };
    const caseOf = () => ({ id: 'wf1', subjectUserId: 's1', createdBy: 's1', unitId: 'root', steps: [step] });
    for (const [label, student, want] of [['unconfirmed', plain, false], ['confirmed', confirmed, true]]) {
      people.set('s1', student);
      const db = { findUserById: async (id) => people.get(id) || null };
      const resolver = require('../../server/lib/workflow/resolve').createResolver({ db, access });
      assert.deepEqual(await resolver.resolve(caseOf(), [{ kind: 'advisor' }]), want ? ['t1'] : [], `${label}: workflow assignees`);
      assert.equal(await resolver.live(caseOf(), { kind: 'advisor' }, teacher), want, `${label}: workflow live`);
      assert.equal(await require('../../server/lib/exams/live').createLive({ db, access }).eligible(caseOf(), teacher, step), want, `${label}: exams`);
      assert.equal(await require('../../server/lib/graduation/approver').createApprover({ db, access }).eligible(caseOf(), teacher, step), want, `${label}: graduation`);
      assert.equal(require('../../server/lib/registration/rights').createRights({ db, access }).advises(teacher, student), want, `${label}: registration`);
    }
    const rule = require('../../server/lib/advisor-rule');
    assert.equal(rule.confirmedAdvisorId({ id: 's1', advisorId: 's1', advisorRecords: 's1' }), null, 'nobody advises themselves');
    assert.equal(rule.isConfirmedAdvisor(teacher, { ...confirmed, advisorRecords: 't2' }), false, 'confirmed for someone else');
    const sources = ['absences/index.js', 'transfer/index.js', 'graduation/index.js', 'records/advisees.js'].map((f) => require('node:fs').readFileSync(`${root}/server/lib/${f}`, 'utf8'));
    for (const src of sources) assert.ok(!/advisorId === user\.id/.test(src) && /isConfirmedAdvisor/.test(src));
  });
  const dbs = await privDbs(root);
  try {
    for (const { name, db } of dbs.list) {
      await check(`decisions priv 27 (${name}): staff adding a student to a section counts audits and the seats held by registration requests, checks and writes as one step, and two at the last seat give one place`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        const termId = '2569-1';
        await db.saveTerm({ id: termId, year: 2569, code: '1', name: { en: 'Term 1' }, kind: 'regular', startsOn: '2026-06-01', endsOn: '2026-10-31', status: 'teaching' });
        await db.saveCourse({ code: `PV${tag}`.slice(0, 10).toUpperCase(), name: { en: 'Seats' }, credits: 3, creditPattern: '3(3-0-6)', unitId: null, prerequisites: [], description: {}, active: true });
        const code = `PV${tag}`.slice(0, 10).toUpperCase();
        const section = (n, seats) => db.saveSection({ id: `${termId}|${code}|0${n}`, termId, courseCode: code, section: `0${n}`, teacherIds: [], seats, schedule: [], unitId: null });
        const two = await section(1, 2);
        const one = await section(2, 1);
        const people = [];
        for (let i = 0; i < 5; i += 1) people.push((await db.createUser({ studentId: `pv${tag}${i}`, email: `pv${tag}${i}@example.org`, name: `Seat ${i}`, faculty: '', passwordHash: 'x', role: 'student' })).id);
        const put = (sectionId, userId, status = 'enrolled', opts = { seats: true }) => db.setEnrollment({ sectionId, userId, status, source: 'staff', by: 'check' }, opts);
        const full = (e) => e && e.code === 'SCX_CONFLICT' && e.field === 'seats';
        await put(two.id, people[0], 'audit');
        await db.holdSeats({ requestId: `rr_${tag}`, userId: people[1], sectionIds: [two.id] });
        await assert.rejects(put(two.id, people[2]), full, 'an audit and a held seat fill two seats');
        await assert.rejects(put(two.id, people[2], 'audit'), full, 'an audit takes a seat too');
        assert.equal((await put(two.id, people[2], 'waitlisted')).status, 'waitlisted', 'a waiting place takes no seat');
        assert.equal((await put(two.id, people[1])).status, 'enrolled', 'the student holding the seat may be added');
        assert.equal((await put(two.id, people[0])).status, 'enrolled', 'audit to enrolled keeps the same seat');
        assert.equal((await put(two.id, people[3], 'enrolled', {})).status, 'enrolled', 'without the option nothing is counted (imports and registration count for themselves)');
        const race = await Promise.allSettled([put(one.id, people[2]), put(one.id, people[4])]);
        assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(race.map((r) => r.status)));
        assert.ok(race.some((r) => r.status === 'rejected' && full(r.reason)));
        const rows = await db.listSectionEnrollments({ sectionId: one.id });
        assert.equal(rows.filter((r) => r.status === 'enrolled').length, 1);
      });
      await check(`decisions priv 2 (${name}): the public news list holds only announcements to everyone marked for the public page, and an expiry day is the institution's day`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        const base = { title: { en: 'N' }, body: null, important: false, publishedAt: new Date().toISOString(), unitId: null, requireAck: false, ackBy: null, status: 'published', fanout: 'none', audienceCount: 0, createdBy: 'check' };
        const everyone = { kind: 'everyone', roles: [], unitIds: [], admitYears: [], sectionIds: [], curriculumIds: [] };
        const mk = (id, extra) => db.saveAnnouncement({ ...base, id: `ann_pv${tag}${id}`, audience: everyone, expiresOn: null, ...extra }, { expectedVersion: 0 });
        const open = await mk('a', { publicPage: true, expiresOn: '2026-06-01' });
        const inside = await mk('b', {});
        assert.equal(open.publicPage, true);
        assert.equal(inside.publicPage, false, 'not on the public page unless marked');
        const ids = async (o) => (await db.listAnnouncements({ limit: 5000, ...o })).map((a) => a.id).filter((id) => id.includes(tag));
        assert.deepEqual((await ids({ publicOnly: true, today: '2026-06-01' })).sort(), [open.id]);
        assert.deepEqual((await ids({ today: '2026-06-01' })).sort(), [open.id, inside.id].sort());
        assert.deepEqual(await ids({ publicOnly: true, today: '2026-06-02' }), [], 'gone the day after its expiry day');
        const again = await db.saveAnnouncement({ ...open, publicPage: false }, { expectedVersion: open.version });
        assert.equal(again.publicPage, false);
        assert.deepEqual(await ids({ publicOnly: true, today: '2026-06-01' }), []);
      });
      await check(`decisions priv 26 (${name}): lists of people come in Thai dictionary order (เ แ โ ใ ไ with their consonant, any case of English together), the same on json and PostgreSQL whatever the database collation`, async () => {
        const tag = crypto.randomBytes(4).toString('hex');
        const names = ['ไก่ ทดสอบ', 'ขา ทดสอบ', 'Bob Test', 'กา ทดสอบ', 'alice Test', 'เก ทดสอบ', 'โต ทดสอบ'];
        const made = [];
        for (const [i, n] of names.entries()) made.push((await db.createUser({ studentId: `nm${tag}${i}`, email: `nm${tag}${i}@example.org`, name: n, faculty: '', passwordHash: 'x', role: 'student' })).id);
        const want = [...names].sort((a, b) => a.localeCompare(b, 'th'));
        const got = (await db.listUsers({ ids: made, limit: 50 })).map((u) => u.name);
        assert.deepEqual(got, want);
        assert.deepEqual(want, ['กา ทดสอบ', 'เก ทดสอบ', 'ไก่ ทดสอบ', 'ขา ทดสอบ', 'โต ทดสอบ', 'alice Test', 'Bob Test']);
      });
    }
    const pgx = dbs.list.find((x) => x.name === 'postgres');
    if (pgx) {
      await check('decisions priv 12 (postgres): a start-up table update that fails is reported loudly and marked for system health, the server still opens, and the grade-view rule is no longer rebuilt and re-checked at every start', async () => {
        const schemaName = `scx_priv12_${crypto.randomBytes(4).toString('hex')}`;
        const sql = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
        const q = async (text) => {
          const { Client } = require('pg');
          const c = new Client({ connectionString: pgx.url });
          await c.connect();
          try { return (await c.query(text)).rows || []; } finally { await c.end(); }
        };
        assert.deepEqual(pgx.db.schemaState(), { auto: true, ok: true });
        const oid = async () => ((await q("SELECT oid::text AS o FROM pg_constraint WHERE conname = 'scx_grade_views_what_check'"))[0] || {}).o;
        const before = await oid();
        assert.ok(before);
        await q(sql);
        assert.equal(await oid(), before, 'running the schema again keeps the same grade-view rule');
        await q(`CREATE SCHEMA ${schemaName}; CREATE VIEW ${schemaName}.scx_users AS SELECT 1 AS id;`);
        const said = [];
        const keep = console.error;
        console.error = (...a) => said.push(a.join(' '));
        let broken = null;
        try {
          const url = `${pgx.url}${pgx.url.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${schemaName}`)}`;
          broken = await require('../../server/db/adapters/postgres')({ url });
          assert.deepEqual(broken.schemaState(), { auto: true, ok: false });
          assert.ok(said.some((x) => /ERROR: the tables were NOT brought up to date/.test(x) && /npm run db:postgres/.test(x)), said.join('|'));
          assert.ok(await broken.ping());
        } finally {
          console.error = keep;
          if (broken) await broken.close().catch(() => {});
          await q(`DROP SCHEMA ${schemaName} CASCADE`);
        }
        const off = process.env.SCX_DB_AUTO_UPGRADE;
        process.env.SCX_DB_AUTO_UPGRADE = '0';
        let quiet = null;
        try {
          quiet = await require('../../server/db/adapters/postgres')({ url: pgx.url });
          assert.deepEqual(quiet.schemaState(), { auto: false, ok: null });
        } finally {
          if (off === undefined) delete process.env.SCX_DB_AUTO_UPGRADE; else process.env.SCX_DB_AUTO_UPGRADE = off;
          if (quiet) await quiet.close().catch(() => {});
        }
      });
    }
  } finally {
    await dbs.done();
  }
  await check('decisions priv 27: the staff page asks the database to count the seats, and a full section still answers section_full', async () => {
    const src = fs.readFileSync(path.join(root, 'server', 'api', 'academics.js'), 'utf8');
    const at = src.indexOf("'/api/academics/sections/:id/enrollments'");
    const body = src.slice(at, src.indexOf('route(', at + 10));
    assert.match(body, /setEnrollment\([^;]*\{ seats: true, history \}\)/);
    assert.match(body, /err\.field === 'seats'\) throw conflict\('section_full'\)/);
    assert.doesNotMatch(body, /status: 'enrolled' \}\)\)\.length/);
  });
  await check('decisions priv 26: every PostgreSQL list of people sorted by name uses the Thai collation, and the schema makes it (ICU th-TH, or byte order where ICU is missing) and keeps the name index on it', async () => {
    const dir = path.join(root, 'server', 'db', 'adapters');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('postgres.js'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(src, /ORDER BY u\.name(?! COLLATE scx_name)/, f);
    }
    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    assert.match(schema, /CREATE COLLATION scx_name \(provider = icu, locale = 'th-TH'\);\s+EXCEPTION WHEN OTHERS THEN\s+CREATE COLLATION scx_name FROM "C";/);
    assert.match(schema, /CREATE INDEX scx_users_name_idx ON scx_users \(name COLLATE scx_name\);/);
  });
  await check('decisions priv 12: system health shows the database as failing, with what to run, when the start-up table update (main or admissions) failed, while the live answer stays ok so the server is not restarted in a loop', async () => {
    const { createHealth } = require('../../server/lib/health');
    const probes = require('../../server/lib/health/probes');
    const fake = (ok) => ({ name: 'postgres', ping: async () => ({ pool: null }), schemaState: () => ({ auto: ok !== null, ok }) });
    const run = async (db, admissionsDb = null) => probes.get('database').run(createHealth({ db, admissionsDb, settings: { get: () => ({}) } }));
    assert.deepEqual((await run(fake(true))).status, 'ok');
    assert.deepEqual((await run(fake(null))).status, 'ok', 'SCX_DB_AUTO_UPGRADE=0: nothing tried, nothing reported');
    const main = await run(fake(false));
    assert.deepEqual([main.status, main.detail], ['fail', ['schema_upgrade_failed']]);
    const adm = await run(fake(true), fake(false));
    assert.deepEqual([adm.status, adm.detail], ['fail', ['admissions_schema_upgrade_failed']]);
    assert.equal(await createHealth({ db: fake(false), settings: { get: () => ({}) } }).live(), true);
    for (const lang of ['en', 'th']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      for (const k of ['schema_upgrade_failed', 'admissions_schema_upgrade_failed']) assert.ok(dict[`health.detail.${k}`], `${lang} ${k}`);
    }
    const adminSrc = fs.readFileSync(path.join(root, 'server', 'db', 'admissions', 'admissions-postgres.js'), 'utf8');
    assert.match(adminSrc, /schemaUpgrade\.ok = false;\s+console\.error\(/);
    const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');
    assert.doesNotMatch(schema, /^ALTER TABLE scx_grade_views (DROP|ADD) CONSTRAINT/m, 'the grade-view rule is only rebuilt when it is not yet the newest');
  });
  await check('decisions priv 2: staff choose per announcement whether it also shows on the public news page (off unless ticked, only for announcements to everyone), and /news asks only for those, by the institution day', async () => {
    const { announcementWorld } = require('./announcements');
    const w = await announcementWorld(root);
    try {
      const { x, user, refused } = w;
      const groups = { kind: 'groups', roles: [], unitIds: [w.units.dept.id], admitYears: [], sectionIds: [], curriculumIds: [] };
      const plain = (await x.createAnnouncement(await user('content'), { titleTh: 'ภายใน', titleEn: 'Inside' })).announcement;
      assert.equal(plain.publicPage, false);
      const pub = (await x.createAnnouncement(await user('content'), { titleTh: 'สาธารณะ', titleEn: 'Public', publicPage: true })).announcement;
      assert.equal(pub.publicPage, true);
      await refused(x.createAnnouncement(await user('poster'), { titleTh: 'กลุ่ม', titleEn: 'Group', audience: groups, publicPage: true }), 'invalid_fields', 400);
      await refused(x.createAnnouncement(await user('content'), { titleTh: 'ผิด', titleEn: 'Bad', publicPage: 'yes' }), 'invalid_fields', 400);
      const off = (await x.updateAnnouncement(await user('content'), pub.id, { version: pub.version, titleTh: 'สาธารณะ', titleEn: 'Public', publicPage: false })).announcement;
      assert.equal(off.publicPage, false);
      const kept = (await x.updateAnnouncement(await user('content'), plain.id, { version: plain.version, titleTh: 'ภายใน', titleEn: 'Inside two' })).announcement;
      assert.equal(kept.publicPage, false, 'an edit that does not send the box keeps it as it was');
    } finally {
      await w.cleanup();
    }
    const src = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.match(src, /renderNews\(\{ \.\.\.options, site, announcements: await db\.listAnnouncements\(\{ limit: 30, publicOnly: true, today: require\('\.\/lib\/announcements'\)\.todayOf\(settings\) \}\) \}\)/);
    const html = fs.readFileSync(path.join(root, 'views', 'staff.html'), 'utf8');
    assert.match(html, /<input type="checkbox" name="publicPage">/);
    for (const lang of ['en', 'th']) assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['announcements.publicPage'], lang);
  });
  await check('decisions priv 3: when retention clears a round, an enrolled applicant with nothing left to apply for is anonymised (no email, no details, no sessions or codes) and kept only as the link; one still applying elsewhere keeps signing in; a deleted applicant takes their sessions along', async () => {
    const { enrolWorld } = require('./admissions-enrol');
    const w = await enrolWorld(root);
    try {
      const { adb, svc, user, round, application } = w;
      const DAY = 864e5;
      const old = await round({ status: 'done', confirmBy: new Date(Date.now() - 400 * DAY).toISOString() });
      const fresh = await round({ status: 'announced' });
      const later = new Date(Date.now() + DAY).toISOString();
      const sid = () => crypto.randomBytes(32).toString('hex');
      const access = async (who) => {
        const s = await adb.createApplySession({ id: sid(), applicantId: who.applicant.id, expiresAt: later });
        await adb.saveApplyCode({ applicantId: who.applicant.id, codeHash: 'h'.repeat(64), expiresAt: later });
        return s.id;
      };
      const done = await application(old);
      const busy = await application(old);
      const failed = await application(old, { status: 'failed' });
      await adb.saveApplication({ roundId: fresh.round.id, applicantId: busy.applicant.id, programmeIds: [fresh.programme.id], status: 'confirmed' }, { assignNumber: true });
      await svc.enrolOne(done.app.id, await user('enrolB'), 'wf_priv3a');
      await svc.enrolOne(busy.app.id, await user('enrolB'), 'wf_priv3b');
      const doneSid = await access(done);
      const busySid = await access(busy);
      const failedSid = await access(failed);
      const ret = require('../../server/lib/admissions/retention');
      await ret.createRetention(w.ctx).purgeRound(old.round);
      const gone = await adb.getApplicant(done.applicant.id);
      assert.ok(gone, 'kept as the link of the enrolled application');
      assert.deepEqual([gone.emailHash, gone.emailSealed, gone.sealed, gone.lang, gone.lastSignInAt], [`${ret.FORGOTTEN}${gone.id}`, '', '', null, null]);
      assert.equal(await adb.getApplicantByEmailHash(w.x.emailHash(done.email)), null, 'the email no longer finds them');
      assert.equal(await adb.getApplySession(doneSid), null);
      assert.equal(await adb.getApplyCode(done.applicant.id), null);
      assert.equal((await adb.getApplication(done.app.id)).status, 'enrolled');
      const still = await adb.getApplicantByEmailHash(w.x.emailHash(busy.email));
      assert.ok(still && still.emailSealed && still.sealed, 'still applying in an open round');
      assert.ok(await adb.getApplySession(busySid));
      assert.equal(await adb.getApplicant(failed.applicant.id), null);
      assert.equal(await adb.getApplySession(failedSid), null, 'a deleted applicant leaves no session behind');
      await ret.createRetention(w.ctx).purgeRound(old.round);
      assert.equal((await adb.getApplicant(done.applicant.id)).version, gone.version, 'nothing rewritten twice');
    } finally {
      w.cleanup();
    }
  });
  await check('decisions priv 28: the demo graduation data puts the demo curriculum in the demo student record when it has none, so the graduation page shows a real check, and a second run changes nothing', async () => {
    const { spawnSync } = require('node:child_process');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-priv28-'));
    try {
      const dbFile = path.join(tmp, 'db.json');
      const env = { ...process.env, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: dbFile, SCX_SEED_FILE: path.join(root, 'scripts', 'fixtures', 'seed.json') };
      const run = (script) => spawnSync(process.execPath, [path.join(root, 'scripts', script), '--student', '64000001'], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
      for (const script of ['demo-academics.js', 'demo-graduation.js']) {
        const r = run(script);
        assert.equal(r.status, 0, `${script}: ${r.stdout}${r.stderr}`);
      }
      const data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      const student = data.users.find((u) => u.studentId === '64000001');
      const rec = (data.studentRecords || []).find((r) => r.userId === student.id);
      assert.ok(rec && rec.open.curriculumId, 'the record names a curriculum');
      assert.ok(data.academics.curricula.some((c) => c.id === rec.open.curriculumId));
      assert.ok((data.recordHistory || []).some((h) => h.userId === student.id && h.fields.includes('curriculumId')), 'the record history says so');
      const again = run('demo-graduation.js');
      assert.equal(again.status, 0, again.stderr);
      assert.match(again.stdout, /Everything was already there/);
      const after = JSON.parse(fs.readFileSync(dbFile, 'utf8')).studentRecords.find((r) => r.userId === student.id);
      assert.equal(after.version, rec.version);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { decisionsPrivChecks };
