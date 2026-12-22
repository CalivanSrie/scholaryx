'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');

const ADMIN_PW = 'scholaryx-admin';
const ENG = 'คณะวิศวกรรมศาสตร์';
const pw = (id) => `Steady-${Buffer.from(id).toString('hex').slice(-12)}-river-2569`;
const csv = (lines) => Buffer.from(`${lines.join('\n')}\n`, 'utf8');

function filesIn(dir, re) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(full, re));
    else if (re.test(entry.name)) out.push(full);
  }
  return out;
}

const codeOf = (promise) => Promise.resolve().then(promise).then(() => 'ok', (e) => e.code || e.message);

async function unitChecks({ check, root }) {
  const lib = (name) => require(path.join(root, 'server', 'lib', name));
  const { hashPassword } = lib('password.js');
  const { createProof, registerProofPurpose, TOKEN_MS } = lib('proof.js');
  registerProofPurpose('guardplus_check');
  registerProofPurpose('guardplus_other');
  const hash = await hashPassword('guard plus password 2569');
  const people = {
    a: { id: 'gp-a', studentId: 'gp-a', name: 'A', role: 'admin', passwordHash: hash },
    b: { id: 'gp-b', studentId: 'gp-b', name: 'B', role: 'admin', passwordHash: hash },
    c: { id: 'gp-c', studentId: 'gp-c', name: 'C', role: 'admin', passwordHash: hash },
  };
  let session = 'session-one';
  const auth = { listSessions: () => [{ id: session, current: true, createdAt: Date.now() }] };
  const proof = createProof({ db: {}, auth, audit() {} });
  const req = (token) => ({ headers: token === undefined ? {} : { 'x-scholaryx-proof-token': token }, socket: { remoteAddress: '127.0.0.1' } });
  const issue = (user, body) => proof.issueToken(req(), user, body);
  const use = (user, token, purpose = 'guardplus_check') => codeOf(() => proof.proveWithToken(req(token), user, purpose));
  const right = { purpose: 'guardplus_check', password: 'guard plus password 2569' };

  await check('guard plus: a proof token comes only after the password, is random, and is used once', async () => {
    assert.equal(await codeOf(() => issue(people.a, { purpose: 'guardplus_check' })), 'proof_needed');
    assert.equal(await codeOf(() => issue(people.a, { ...right, purpose: 'not_registered' })), 'bad_purpose');
    const one = await issue(people.a, right);
    const two = await issue(people.a, right);
    assert.match(one.token, /^[A-Za-z0-9_-]{43}$/, '256 random bits');
    assert.notEqual(one.token, two.token);
    assert.ok(one.expiresIn <= 120, 'lives two minutes at most');
    assert.equal(await use(people.a, one.token), 'ok');
    assert.equal(await use(people.a, one.token), 'proof_needed', 'the same token twice');
    assert.equal(await use(people.a, undefined), 'proof_needed');
    assert.equal(await use(people.a, 'x'.repeat(43)), 'proof_needed', 'a made-up token');
    assert.equal(await use(people.a, two.token), 'ok');
  });

  await check('guard plus: a proof token is refused for another person, session or purpose, and after two minutes', async () => {
    const forB = await issue(people.a, right);
    assert.equal(await use(people.b, forB.token), 'proof_needed', 'another person');
    assert.equal(await use(people.a, forB.token), 'ok', 'a refusal for someone else does not spend it');
    const purpose = await issue(people.a, right);
    assert.equal(await use(people.a, purpose.token, 'guardplus_other'), 'proof_needed', 'another purpose');
    assert.equal(await use(people.a, purpose.token), 'proof_needed', 'and a token shown for the wrong purpose is spent');
    const elsewhere = await issue(people.a, right);
    session = 'session-two';
    assert.equal(await use(people.a, elsewhere.token), 'proof_needed', 'another session');
    session = 'session-one';
    assert.equal(await use(people.a, elsewhere.token), 'proof_needed');
    const late = await issue(people.a, right);
    const realNow = Date.now;
    const start = realNow();
    Date.now = () => start + TOKEN_MS + 1000;
    try {
      assert.equal(await use(people.a, late.token), 'proof_needed', 'expired');
    } finally {
      Date.now = realNow;
    }
    assert.equal(await use(people.a, late.token), 'proof_needed', 'an expired token is gone');
  });

  await check('guard plus: wrong passwords for a token count against the same limit as every other proof', async () => {
    for (let i = 0; i < 5; i += 1) assert.equal(await codeOf(() => issue(people.c, { ...right, password: 'not it' })), 'wrong_password');
    assert.equal(await codeOf(() => issue(people.c, right)), 'too_many_attempts');
    assert.equal(await codeOf(() => proof.prove(req(), people.c, { password: 'guard plus password 2569' })), 'too_many_attempts', 'the JSON proof is locked too');
  });

  await check('guard plus: no password or code is read from a request header anywhere', async () => {
    const headers = new Set();
    for (const file of filesIn(path.join(root, 'server'), /\.js$/)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/headers\[\s*['"`]([^'"`]+)['"`]\s*\]/g)) headers.add(m[1].toLowerCase());
      for (const m of text.matchAll(/headers\.([a-z_]+)/gi)) headers.add(m[1].toLowerCase());
    }
    const proofish = [...headers].filter((h) => /pass|proof|secret|code|otp/.test(h)).sort();
    assert.deepEqual(proofish, ['x-scholaryx-proof'], 'the old proof header is only read to be refused');
    assert.equal(lib('proof.js').TOKEN_HEADER, 'x-scholaryx-proof-token');
    assert.match(fs.readFileSync(path.join(root, 'server', 'lib', 'proof.js'), 'utf8'), /req\.headers\[TOKEN_HEADER\]/, 'the token header holds a one-time token, not a password');
    const router = fs.readFileSync(path.join(root, 'server', 'router.js'), 'utf8');
    assert.match(router, /headers\['x-scholaryx-proof'\] !== undefined\) throw new HttpError\(400, 'proof_header_removed'\)/);
    assert.equal(require(path.join(root, 'server', 'lib', 'admin-guard.js')).proofFromHeader, undefined);
    const pages = filesIn(path.join(root, 'public', 'js'), /\.js$/).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    assert.doesNotMatch(pages, /'X-Scholaryx-Proof'/, 'no page sends the password in a header');
    assert.doesNotMatch(pages, /[?&]password=/, 'nor in an address');
  });

  await check('guard plus: a timetable import looks up only the accounts the file names, never every account', async () => {
    const asked = [];
    const saved = [];
    const users = [
      { id: 'u-t1', studentId: 'Teacher-001', name: 'T1', role: 'teacher', roles: [{ roleId: 'teacher' }] },
      { id: 'u-s1', studentId: '64000001', name: 'S1', role: 'student', roles: [{ roleId: 'student' }] },
    ];
    const db = {
      async listUsers() { throw new Error('every account was loaded'); },
      async findUsersByStudentIds(ids) { asked.push([...ids]); return users.filter((u) => ids.includes(u.studentId.toLowerCase())); },
      async findUserById(id) { return users.find((u) => u.id === id) || Object.values(people).find((u) => u.id === id) || null; },
      async replaceTimetableTerm(term, data) { saved.push(data); },
      async replaceEnrollments() {},
      async setAdvisors() {},
      async listTimetableTerms() { return [{ term: '2570/1' }]; },
      async getTimetable() { return { courses: [{ code: 'CPE101', name: 'P' }], sections: [{ id: '2570-1|CPE101|001', courseCode: 'CPE101', section: '001', teacherIds: ['u-t1'], schedule: [] }] }; },
      async listEnrollments() { return ['2570-1|CPE101|001']; },
    };
    const access = {
      require() {},
      can: () => false,
      is: { teacher: (u) => u.role === 'teacher', student: (u) => u.role === 'student' },
    };
    const settings = { audit() {}, get: () => ({ timetable: { currentTerm: '2570/1' } }), getOverrides: () => ({}), saveOverrides() {} };
    const routes = {};
    require(path.join(root, 'server', 'api', 'timetable.js')).register((m, p, handler) => { routes[`${m} ${p}`] = handler; }, { db, auth, settings, access });
    const admin = people.a;
    const { token } = await issue(admin, { purpose: 'timetable_import', password: 'guard plus password 2569' });
    const file = csv(['course_code,course_name,faculty,section,teacher_ids,day,start,end,room', `CPE101,P,${ENG},001,TEACHER-001,1,09:00,12:00,R1`, `CPE102,Q,${ENG},001,teacher-001;Teacher-001,2,09:00,12:00,R2`]);
    const out = await routes['POST /api/admin/timetable/import/:kind']({
      req: req(token), user: admin, params: { kind: 'sections' }, query: new URLSearchParams('term=2570/1'), body: file, purpose: 'csv',
    });
    assert.deepEqual(out.counts, { courses: 2, sections: 2 });
    assert.deepEqual(asked, [['teacher-001']], 'one lookup with the one account number in the file');
    assert.deepEqual(saved[0].sections.map((s) => s.teacherIds), [['u-t1'], ['u-t1']]);
    const again = await codeOf(() => routes['POST /api/admin/timetable/import/:kind']({
      req: req(token), user: admin, params: { kind: 'sections' }, query: new URLSearchParams('term=2570/1'), body: file, purpose: 'csv',
    }));
    assert.equal(again, 'proof_needed', 'the token was spent by the first import');
    const { token: second } = await issue(admin, { purpose: 'timetable_import', password: 'guard plus password 2569' });
    const own = await codeOf(() => routes['POST /api/admin/timetable/import/:kind']({
      req: req(second), user: admin, params: { kind: 'enrollments' }, query: new URLSearchParams('term=2570/1'), body: csv(['student_id,course_code,section', '64000001,CPE101,001']), purpose: 'csv',
    }));
    assert.equal(own, 'own_request', 'a file that would drop the importer from a section');
    const without = async (record) => {
      db.listSectionEnrollments = async () => [{ sectionId: '2570-1|CPE101|001', ...record }];
      const { token: next } = await issue(admin, { purpose: 'timetable_import', password: 'guard plus password 2569' });
      return codeOf(() => routes['POST /api/admin/timetable/import/:kind']({
        req: req(next), user: admin, params: { kind: 'sections' }, query: new URLSearchParams('term=2570/1'), purpose: 'csv',
        body: csv(['course_code,course_name,faculty,section,teacher_ids,day,start,end,room', `CPE102,Q,${ENG},001,teacher-001,2,09:00,12:00,R2`]),
      }));
    };
    const before = saved.length;
    assert.equal(await without({ userId: 'u-s1', status: 'withdrawn' }), 'sections_have_records', 'a section with a withdrawal record is not dropped by a file');
    assert.equal(await without({ userId: 'u-s1', status: 'waitlisted' }), 'sections_have_records', 'nor one with a waiting list');
    assert.equal(await without({ userId: admin.id, status: 'enrolled' }), 'own_request', 'nor one the importer is enrolled in');
    assert.equal(saved.length, before, 'nothing was written');
    assert.equal(await without({ userId: 'u-s1', status: 'enrolled' }), 'ok', 'a section with current enrolments only is still replaced');
    const mine = await routes['GET /api/me/timetable']({ user: users[1] });
    assert.deepEqual(mine.classes.map((c) => c.teachers), [[{ id: 'u-t1', name: 'T1' }]], 'teacher names without loading every teacher');
  });

  await check('guard plus: findUsersByStudentIds finds accounts by number, any case, in the JSON store and the PostgreSQL code', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-guardplus-db-'));
    try {
      const db = await require(path.join(root, 'server', 'db', 'adapters', 'json.js'))({ file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED }, { root });
      const found = await db.findUsersByStudentIds(['64000001', 'TEACHER-001', 'nobody-here', '']);
      assert.deepEqual(found.map((u) => u.studentId).sort(), ['64000001', 'teacher-001']);
      assert.deepEqual(await db.findUsersByStudentIds([]), []);
      const pg = fs.readFileSync(path.join(root, 'server', 'db', 'adapters', 'postgres.js'), 'utf8');
      assert.match(pg, /async findUsersByStudentIds\(ids\)[\s\S]{0,400}lower\(u\.student_id\) = ANY\(\$1::text\[\]\)/);
      assert.ok(fs.readFileSync(path.join(root, 'server', 'db', 'CONTRACT.md'), 'utf8').includes('findUsersByStudentIds('));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

async function serverChecks({ check, root }) {
  const port = await testPort(process.env.SCX_GUARDPLUS_PORT, 'SCX_GUARDPLUS_PORT');
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-guardplus-'));
  const privateDir = path.join(tmp, 'private');
  useSampleConfig(privateDir);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_SEED_FILE: SAMPLE_SEED,
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_SITE_DIR: path.join(tmp, 'site'), SCX_TWO_FACTOR_ROLES: '', SCX_PUBLIC_URL: base, SCX_SMTP_URL: '', SCX_BACKUP_DIR: path.join(tmp, 'backups'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const jars = {};
  async function call(as, method, url, body, { file = null, name = 'list.csv', headers = {} } = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        ...(file ? { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': encodeURIComponent(name) } : body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(jars[as] ? { Cookie: jars[as] } : {}),
        ...headers,
      },
      body: file || (body !== undefined ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) if (line.startsWith('scx_sid=')) jars[as] = line.split(';')[0];
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
  const get = (as, url) => call(as, 'GET', url);
  const post = (as, url, body = {}) => call(as, 'POST', url, body);
  const err = (r) => (r.data && r.data.error) || r.status;
  const signIn = async (as, identifier, password) => {
    jars[as] = '';
    const r = await post(as, '/api/auth/login', { identifier, password });
    assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.data)}`);
    return r.data.user;
  };
  async function person(as, id, roles) {
    const made = await post('admin', '/api/admin/users', { studentId: id, email: `${id}@example.org`, name: `Guard ${id}`, faculty: ENG, role: 'student', password: ADMIN_PW });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const set = await post('admin', `/api/admin/users/${made.data.user.id}/roles`, { orgUnitId: roles[0].scopeUnitId, roles, password: ADMIN_PW });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    await signIn(as, id, made.data.temporaryPassword);
    assert.equal((await post(as, '/api/me/password', { current: made.data.temporaryPassword, next: pw(id) })).status, 200);
    return made.data.user;
  }
  const ctx = {};

  try {
    await waitForServer(server, port, () => log);
    await signIn('admin', 'admin', ADMIN_PW);
    await signIn('admin2', 'admin', ADMIN_PW);
    await signIn('staff', 'staff-001', 'scholaryx-staff');

    await check('guard plus (server): timetable files take a one-time proof token; a password in a header is refused on every route', async () => {
      const list = csv(['student_id,advisor_id', '64000001,teacher-001']);
      const imp = (as, headers) => call(as, 'POST', '/api/admin/timetable/import/advisors', undefined, { file: list, name: 'advisors.csv', headers });
      assert.equal(err(await imp('admin', {})), 'proof_needed');
      assert.equal(err(await imp('admin', { 'X-Scholaryx-Proof': ADMIN_PW })), 'proof_header_removed');
      assert.equal(err(await call('admin', 'POST', '/api/admin/network', {}, { headers: { 'X-Scholaryx-Proof': ADMIN_PW } })), 'proof_header_removed');
      assert.equal(err(await call('anon', 'GET', '/api/branding', undefined, { headers: { 'X-Scholaryx-Proof': ADMIN_PW } })), 'proof_header_removed');
      assert.equal((await post('staff', '/api/proof/token', { purpose: 'timetable_import', password: 'scholaryx-staff' })).status, 403, 'only those who may import get a token');
      assert.equal(err(await post('admin', '/api/proof/token', { purpose: 'everything', password: ADMIN_PW })), 'bad_purpose');
      assert.equal(err(await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: ADMIN_PW, extra: 1 })), 'invalid_fields');
      assert.equal(err(await post('admin', '/api/proof/token', { purpose: 'timetable_import' })), 'proof_needed');
      const t1 = (await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: ADMIN_PW })).data.token;
      assert.equal(err(await imp('admin2', { 'X-Scholaryx-Proof-Token': t1 })), 'proof_needed', 'the same account in another session');
      const t2 = (await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: ADMIN_PW })).data.token;
      const ok = await imp('admin', { 'X-Scholaryx-Proof-Token': t2 });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(err(await imp('admin', { 'X-Scholaryx-Proof-Token': t2 })), 'proof_needed', 'used once');
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'timetable_import'));
      assert.ok(!JSON.stringify(audit).includes(t2), 'the token is not written to the history');
    });

    await check('guard plus (server): a manager who is also enrolled cannot add or remove their own enrolment, one at a time or from a file', async () => {
      const org = (await get('admin', '/api/admin/org-units')).data;
      ctx.root = org.rootId;
      ctx.eng = org.units.find((u) => u.kind === 'faculty' && u.name.th === ENG).id;
      const role = await post('admin', '/api/admin/roles', { id: 'gp_academics', name: { en: 'Guard academics' }, permissions: ['requests.own', 'academics.manage'], password: ADMIN_PW });
      assert.equal(role.status, 201, JSON.stringify(role.data));
      ctx.self = await person('self', 'gp-self', [{ roleId: 'student', scopeUnitId: ctx.eng }, { roleId: 'gp_academics', scopeUnitId: ctx.root }]);
      await person('mgr', 'gp-mgr', [{ roleId: 'gp_academics', scopeUnitId: ctx.root }]);
      const section = encodeURIComponent('2569-2|CPE101|001');
      const own = await post('self', `/api/academics/sections/${section}/enrollments`, { studentId: 'gp-self' });
      assert.equal(own.status, 403);
      assert.equal(err(own), 'own_request');
      assert.equal((await post('mgr', `/api/academics/sections/${section}/enrollments`, { studentId: 'gp-self' })).status, 200, 'another manager may enrol them');
      const roster = (await get('self', `/api/academics/sections/${section}`)).data.students;
      assert.ok(roster.some((s) => s.userId === ctx.self.id), 'they are enrolled now');
      const drop = await post('self', `/api/academics/sections/${section}/enrollments/${ctx.self.id}/delete`, {});
      assert.equal(drop.status, 403);
      assert.equal(err(drop), 'own_request');
      assert.equal(err(await post('self', `/api/academics/sections/${section}/enrollments`, { studentId: 'gp-self', status: 'withdrawn' })), 'own_request', 'nor change its status');
      const file = csv(['term_id,course_code,section,student_id,status', '2569-2,CPE101,001,gp-self,withdrawn']);
      const preview = await call('self', 'POST', '/api/imports/enrollments/preview', undefined, { file, name: 'enrol.csv' });
      assert.equal(preview.status, 200, JSON.stringify(preview.data));
      assert.equal(preview.data.token, null);
      assert.deepEqual(preview.data.errors.map((e) => e.code), ['own_request']);
      assert.ok((await get('mgr', `/api/academics/sections/${section}`)).data.students.some((s) => s.userId === ctx.self.id && s.status === 'enrolled'), 'nothing changed');
    });

    await check('guard plus (server): grading, closing and reopening a term ask for the password; everyday edits do not', async () => {
      const made = await post('mgr', '/api/academics/terms', { year: 2570, code: '1', name: { en: 'Semester 1/2570' }, startsOn: '2027-06-14', endsOn: '2027-10-20' });
      assert.equal(made.status, 200, JSON.stringify(made.data));
      const edit = (body) => post('mgr', '/api/academics/terms/2570-1', { name: { en: 'Semester 1/2570' }, startsOn: '2027-06-14', endsOn: '2027-10-20', ...body });
      assert.equal((await edit({ status: 'registration' })).status, 200);
      assert.equal((await edit({ status: 'teaching', endsOn: '2027-10-21' })).status, 200);
      const course = await post('mgr', '/api/academics/courses', { code: 'GP101', name: { en: 'Guard course' }, credits: 3, unitId: ctx.eng });
      assert.equal(course.status, 200, JSON.stringify(course.data));
      const sec = await post('mgr', '/api/academics/sections', { termId: '2570-1', courseCode: 'GP101', section: '01', teachers: ['teacher-001'] });
      assert.equal(sec.status, 200, JSON.stringify(sec.data));
      ctx.section = encodeURIComponent(sec.data.section.id);
      assert.equal((await post('mgr', `/api/academics/sections/${ctx.section}/enrollments`, { studentId: '64000001' })).status, 200);
      const ev = await post('mgr', '/api/academics/events', { termId: '2570-1', kind: 'final', startsOn: '2027-10-01', endsOn: '2027-10-10' });
      assert.equal(ev.status, 200, JSON.stringify(ev.data));
      ctx.event = ev.data.event.id;
      assert.equal(err(await edit({ status: 'grading' })), 'proof_needed');
      assert.equal(err(await edit({ status: 'grading', password: 'not it' })), 'wrong_password');
      assert.equal((await edit({ status: 'grading', password: pw('gp-mgr') })).status, 200);
      assert.equal(err(await edit({ status: 'closed' })), 'proof_needed');
      assert.equal((await edit({ status: 'closed', password: pw('gp-mgr') })).status, 200);
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'term_updated' && /grading → closed/.test(e.name)));
    });

    await check('guard plus (server): a closed term is read-only until it is reopened, in the forms, the files and the timetable import', async () => {
      const closed = (r, what) => assert.equal(err(r), 'term_closed', what);
      closed(await post('mgr', '/api/academics/terms/2570-1', { name: { en: 'Renamed' }, status: 'closed', startsOn: '2027-06-14', endsOn: '2027-10-20' }), 'rename');
      assert.equal((await post('mgr', '/api/academics/terms/2570-1', { name: { en: 'Semester 1/2570' }, status: 'closed', startsOn: '2027-06-14', endsOn: '2027-10-20' })).status, 200, 'saving it unchanged is no change');
      closed(await post('mgr', '/api/academics/events', { termId: '2570-1', kind: 'holiday', startsOn: '2027-07-01', endsOn: '2027-07-01' }), 'add a date');
      closed(await post('mgr', '/api/academics/events', { id: ctx.event, termId: '2570-1', kind: 'final', startsOn: '2027-10-02', endsOn: '2027-10-10' }), 'move a date');
      closed(await post('mgr', `/api/academics/events/${ctx.event}/delete`, { password: pw('gp-mgr') }), 'delete a date');
      closed(await post('mgr', '/api/academics/sections', { termId: '2570-1', courseCode: 'GP101', section: '02' }), 'add a section');
      closed(await post('mgr', `/api/academics/sections/${ctx.section}`, { seats: 10 }), 'change a section');
      closed(await post('mgr', `/api/academics/sections/${ctx.section}/delete`, { password: pw('gp-mgr') }), 'delete a section');
      closed(await post('mgr', `/api/academics/sections/${ctx.section}/enrollments`, { studentId: '64000001', status: 'withdrawn' }), 'change an enrolment');
      closed(await post('mgr', `/api/academics/sections/${ctx.section}/enrollments/u-demo-student/delete`, {}), 'remove an enrolment');
      closed(await post('mgr', '/api/academics/terms/2570-1/delete', { password: pw('gp-mgr') }), 'delete the term');
      const file = csv(['term_id,course_code,section,student_id,status', '2570-1,GP101,01,64000001,withdrawn']);
      const preview = await call('mgr', 'POST', '/api/imports/enrollments/preview', undefined, { file, name: 'enrol.csv' });
      assert.deepEqual(preview.data.errors.map((e) => e.code), ['term_closed'], JSON.stringify(preview.data));
      const sections = csv(['term_id,course_code,section,teacher_ids,seats,schedule,unit_code', '2570-1,GP101,03,teacher-001,,,']);
      assert.deepEqual((await call('mgr', 'POST', '/api/imports/sections/preview', undefined, { file: sections, name: 's.csv' })).data.errors.map((e) => e.code), ['term_closed']);
      const t = (await post('admin', '/api/proof/token', { purpose: 'timetable_import', password: ADMIN_PW })).data.token;
      const tt = await call('admin', 'POST', `/api/admin/timetable/import/sections?term=${encodeURIComponent('2570/1')}`, undefined, {
        file: csv(['course_code,course_name,faculty,section,teacher_ids,day,start,end,room', `GP101,Guard,${ENG},01,teacher-001,1,09:00,12:00,R1`]), name: 'sections.csv', headers: { 'X-Scholaryx-Proof-Token': t },
      });
      assert.equal(err(tt), 'term_closed', 'a timetable file does not replace a closed term');
      const reopen = { name: { en: 'Semester 1/2570' }, status: 'grading', startsOn: '2027-06-14', endsOn: '2027-10-20' };
      assert.equal(err(await post('mgr', '/api/academics/terms/2570-1', reopen)), 'proof_needed', 'reopening asks for the password');
      assert.equal((await post('mgr', '/api/academics/terms/2570-1', { ...reopen, password: pw('gp-mgr') })).status, 200);
      assert.equal((await post('mgr', `/api/academics/sections/${ctx.section}`, { seats: 10 })).status, 200, 'open again, it can change');
    });

    await check('guard plus (server): deleting a calendar date asks for the password', async () => {
      assert.equal(err(await post('mgr', `/api/academics/events/${ctx.event}/delete`, {})), 'proof_needed');
      assert.equal((await post('mgr', `/api/academics/events/${ctx.event}/delete`, { password: pw('gp-mgr') })).status, 200);
      const audit = (await get('admin', '/api/admin/audit')).data.entries;
      assert.ok(audit.some((e) => e.action === 'calendar_event_deleted' && e.by));
    });
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function guardPlusChecks({ check, root }) {
  await unitChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { guardPlusChecks };
