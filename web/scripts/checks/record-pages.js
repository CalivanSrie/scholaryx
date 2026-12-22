'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const read = (root, ...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

async function searchWorld(root) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const approvals = require('../../server/lib/approvals');
  const { grantRoles } = require('../../server/lib/records/migrate');
  const secrets = { SCX_RECORDS_KEY: crypto.randomBytes(32).toString('base64url'), SCX_FILES_KEY: crypto.randomBytes(32).toString('base64url') };
  require('../../server/lib/vault').initVault({ secret: (n) => secrets[n] || '', setSecret() {} });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-recpages-'));
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  let top = (await db.listOrgUnits()).find((u) => u.kind === 'university' && !u.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'University', th: 'มหาวิทยาลัย' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const unit = (kind, parentId, code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th: code }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 9 });
  const campus = await unit('campus', top.id, 'rp-campus');
  const fac = await unit('faculty', campus.id, 'rp-faculty');
  const dept = await unit('department', fac.id, 'rp-dept');
  const fac2 = await unit('faculty', campus.id, 'rp-faculty2');
  const dept2 = await unit('department', fac2.id, 'rp-dept2');
  let overrides = {};
  const settings = { audit() {}, get: () => ({}), getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; }, privateDir: tmp };
  const access = createAccess({});
  await access.reload(db);
  await grantRoles({ db, access, settings });
  let n = 0;
  const person = async (label, roles, home, extra = {}) => {
    n += 1;
    const id = `rp${n}${crypto.randomBytes(2).toString('hex')}`;
    const made = await db.createUser({ studentId: id, email: `${id}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'student', orgUnitId: home, roles, ...extra });
    await require('../lib/grant-keeper').confirmHolders(db, made.id);
    return made;
  };
  const at = (roleId, unitId) => ({ roleId, scopeUnitId: unitId });
  const advisor = await person('Pages Advisor', [at('teacher', dept.id)], dept.id);
  const ids = {
    student: await person('Pagesfind Inside', [at('student', dept.id)], dept.id),
    outside: await person('Pagesfind Outside', [at('student', dept2.id)], dept2.id),
    advisee: await person('Pagesfind Advisee', [at('student', dept2.id)], dept2.id, { advisorId: advisor.id }),
    registrar: await person('Pages Registrar', [at('registrar', fac.id)], fac.id),
    head: await person('Pages Head', [at('department_head', dept.id)], dept.id),
    admin: await person('Pages Admin', [at('admin', top.id)], top.id),
    other: await person('Pages Teacher', [at('teacher', dept.id)], dept.id),
  };
  await db.updateUser(ids.advisee.id, { advisorId: advisor.id, advisorRecords: advisor.id });
  await access.reload(db);
  const features = { on: () => true };
  const engine = createEngine({ db, access, settings, mail: new Proxy({}, { get: () => () => {} }), features: () => features });
  approvals.registerTypes();
  const ctx = { db, settings, access, features, workflow: engine, uploads: { dir: path.join(tmp, 'uploads') } };
  const handlers = {};
  require('../../server/api/record-search').register((m, p, fn, opt) => { handlers[`${m} ${p}`] = { fn, opt }; }, ctx);
  const search = async (who, q) => {
    const user = who === 'advisor' ? advisor : await db.findUserById(ids[who].id);
    const headers = {};
    return handlers['GET /api/record-students'].fn({ res: { setHeader: (k, v) => { headers[k] = v; } }, user, query: new URLSearchParams({ q }) }).then((out) => ({ out, headers }));
  };
  async function crowd(outside, inside) {
    for (let i = 0; i < outside; i += 1) await person(`Crowd A ${i}`, [at('student', dept2.id)], dept2.id);
    await person(inside, [at('student', dept.id)], dept.id);
  }
  return { search, ids, tmp, crowd };
}

async function recordPageChecks({ check, root }) {
  await check('record pages: the page, its back button, its styles and its scripts exist; the menu, profile and inbox are wired', async () => {
    const view = read(root, 'views', 'record.html');
    assert.match(view, /id="record-back"/);
    assert.match(view, /id="record-badge"/);
    assert.match(view, /\/css\/pages\/record\.css/);
    assert.match(view, /lazy\.js\?page=record/);
    for (const file of ['public/css/pages/record.css', 'public/js/pages/record.js', 'public/js/components/record/editor.js', 'public/js/components/record/case-detail.js', 'public/js/components/record/search.js']) {
      assert.ok(fs.existsSync(path.join(root, file)), file);
    }
    assert.match(read(root, 'public', 'js', 'pages', 'inbox.js'), /recordCaseDetail\(c\)/);
    assert.match(read(root, 'public', 'js', 'pages', 'profile.js'), /record-row/);
  });

  await check('record pages: no field key is listed in the page code (the registry from the server drives it)', async () => {
    const dir = path.join(root, 'public', 'js', 'components', 'record');
    const text = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    const keys = require('../../server/lib/records/fields').KEYS.filter((k) => k.includes('.'));
    const used = keys.filter((k) => text.includes(`'${k}'`));
    assert.deepEqual(used.sort(), ['guardian.name', 'guardian.occupation', 'guardian.relationship']);
  });

  await check('record pages: the student menu and the finder menu appear only with the system on and the right held', async () => {
    const source = read(root, 'public', 'js', 'core', 'menus.js');
    const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${Math.random()}`);
    const hrefs = (menu) => menu.items.filter((i) => i.href === '/record').map((i) => i.id);
    const base = { user: {}, canChangePassword: true };
    assert.deepEqual(hrefs(menuFor({ ...base, permissions: ['requests.own'], records: { own: true } })), ['record']);
    assert.deepEqual(hrefs(menuFor({ ...base, permissions: ['requests.own'] })), [], 'a student without the system on sees nothing');
    assert.deepEqual(hrefs(menuFor({ ...base, permissions: ['staff.requests', 'records.view'] })), ['record-find']);
    assert.deepEqual(hrefs(menuFor({ ...base, permissions: ['admin.settings', 'staff.requests'] })), [], 'an admin without the right sees nothing');
    assert.deepEqual(hrefs(menuFor({ ...base, permissions: ['staff.requests', 'records.view'], records: { own: true } }, { featureOn: (k) => k !== 'studentRecords' })), [], 'system off: no link');
  });

  await check('record pages: every text the pages use exists in both languages (recpage.*)', async () => {
    const en = JSON.parse(read(root, 'public', 'i18n', 'en.json'));
    const th = JSON.parse(read(root, 'public', 'i18n', 'th.json'));
    const mine = Object.keys(en).filter((k) => k.startsWith('recpage.'));
    assert.ok(mine.length > 100, `recpage keys (${mine.length})`);
    assert.deepEqual(mine.filter((k) => !th[k]), []);
    for (const group of require('../../server/lib/records/fields').GROUPS.concat(['sensitive', 'registry', 'import'])) assert.ok(en[`recpage.group.${group}`] && th[`recpage.group.${group}`], group);
  });

  await check('record pages: the student finder lists only students the viewer may open, never caches, and answers 404 to everyone else', async () => {
    const w = await searchWorld(root);
    try {
      const names = async (who, q) => (await w.search(who, q)).out.students.map((s) => s.name).sort();
      assert.deepEqual(await names('registrar', 'Pagesfind'), ['Pagesfind Inside']);
      assert.deepEqual(await names('head', 'Pagesfind'), ['Pagesfind Inside']);
      assert.deepEqual(await names('advisor', 'Pagesfind'), ['Pagesfind Advisee']);
      assert.deepEqual(await names('registrar', 'P'), [], 'one letter is not a search');
      assert.equal((await w.search('registrar', 'Pagesfind')).headers['Cache-Control'], 'no-store');
      for (const who of ['admin']) {
        await assert.rejects(w.search(who, 'Pagesfind'), (err) => err.status === 404, `${who} gets 404`);
      }
      const found = (await w.search('registrar', 'Pagesfind')).out.students[0];
      assert.deepEqual(Object.keys(found).sort(), ['faculty', 'facultyName', 'id', 'name', 'studentId']);
    } finally {
      fs.rmSync(w.tmp, { recursive: true, force: true });
    }
  });

  await check('record pages: the finder still finds a student in scope behind hundreds of matches outside it', async () => {
    const w = await searchWorld(root);
    try {
      await w.crowd(420, 'Crowd Z Inside');
      assert.deepEqual((await w.search('registrar', 'Crowd')).out.students.map((s) => s.name), ['Crowd Z Inside']);
    } finally {
      fs.rmSync(w.tmp, { recursive: true, force: true });
    }
  });
}

async function recordPageHttpChecks({ check, call, signIn }) {
  await check('record pages http: the page is served to a student; the finder is 404 for a student, an admin and staff without the right', async () => {
    await signIn('64000001', 'scholaryx-demo');
    const page = await call('GET', '/record');
    assert.equal(page.status, 200);
    assert.equal((await call('GET', '/api/record-students?q=jira')).status, 404);
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('GET', '/api/record-students?q=jira')).status, 404);
    await signIn('staff-001', 'scholaryx-staff');
    assert.equal((await call('GET', '/api/record-students?q=jira')).status, 404);
    await signIn('teacher-001', 'scholaryx-teacher');
    const advisor = await call('GET', '/api/record-students?q=jira');
    assert.equal(advisor.status, 200, JSON.stringify(advisor.data));
    assert.ok(Array.isArray(advisor.data.students));
  });
}

module.exports = { recordPageChecks, recordPageHttpChecks };
