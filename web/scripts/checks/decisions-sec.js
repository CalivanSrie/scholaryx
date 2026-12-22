'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const L = (en, th = '') => ({ en, th });
const col = (key, metric, filter = {}) => ({ key: `col_${key.toLowerCase()}`, header: L(key), metric, filter, value: 'value' });
const LETTERS = ['A', 'B', 'C', 'D'];
const ALL = '*';

function lineLeaks({ units, children, get, values }) {
  const leaks = [];
  for (const u of units) {
    const kids = children(u);
    for (const v of [ALL, ...values]) {
      if (!kids.length || get(u, v) === null) continue;
      const unknown = kids.filter((c) => get(c, v) === null);
      if (unknown.length === 1) leaks.push(`${unknown[0]} ${v} = ${u} ${v} minus its other parts`);
    }
    if (get(u, ALL) === null) continue;
    const unknown = values.filter((v) => get(u, v) === null);
    if (unknown.length === 1) leaks.push(`${u} ${unknown[0]} = ${u} total minus its other values`);
  }
  return leaks;
}

async function dashboardKnown({ m, viewer, key, dim, values, unitIds, top, termId }) {
  const known = new Map();
  const set = (u, v, row) => {
    const value = row && !row.suppressed && row.value !== null && row.value !== undefined ? row.value : null;
    if (value !== null) known.set(`${u}|${v}`, value);
    else if (!known.has(`${u}|${v}`)) known.set(`${u}|${v}`, null);
  };
  const tile = (await m.overview(viewer, q({ termId }))).tiles.find((t) => t.metric === key);
  assert.ok(tile, `${key} has a tile`);
  set(top, ALL, tile);
  for (const u of unitIds) {
    const byValue = await m.detail(await m.prepare(viewer, key, q({ by: dim, unitId: u, termId })));
    for (const r of byValue.rows) set(u, String(r[dim]), r);
    const byUnit = await m.detail(await m.prepare(viewer, key, q({ unitId: u, termId })));
    for (const r of byUnit.rows) if (r.unit !== u) set(r.unit, ALL, r);
  }
  return known;
}

function joinKnown(...maps) {
  const out = new Map();
  for (const map of maps) {
    for (const [k, v] of map) {
      if (v !== null) out.set(k, v);
      else if (!out.has(k)) out.set(k, null);
    }
  }
  return (u, v) => (out.has(`${u}|${v}`) ? out.get(`${u}|${v}`) : 0);
}

async function differencingChecks({ check, root }) {
  const { statsWorld } = require('./stats');
  const w = await statsWorld(root);
  const { db, units, data, call, make } = w;
  try {
    const far = data.users.filter((u) => u.orgUnitId === units.dept2.id && u.role === 'student').map((u) => u.id);
    for (let i = 0; i < 2; i += 1) {
      data.grades.push({ id: `sec_g${i}`, userId: far[i % far.length], termId: '2569-1', sectionId: '2569-1|EX201|01', courseCode: `EX2${i}`, unitId: units.dept2.id, letter: 'A', status: 'current', publishedAt: new Date(Date.now() - 864e5).toISOString(), gpa: 3 });
    }
    await db.createRole({ id: 'sec_dash', name: L('sec_dash', 'sec_dash'), permissions: ['dashboard.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    const viewer = await db.createUser({
      studentId: `sq${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: 'Sec Viewer', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.top.id, roles: [{ roleId: 'sec_dash', scopeUnitId: units.top.id }],
    });
    await w.access.reload(db);
    await require('../lib/grant-keeper').confirmHolders(db);
    await w.access.reload(db);
    const m = require('../../server/lib/metrics').forCtx(w.routeCtx);
    const tree = w.access.tree();
    const unitIds = [...tree.byId.keys()];
    const children = (u) => unitIds.filter((id) => (tree.byId.get(id).parentId || null) === u);
    const known = () => dashboardKnown({ m, viewer: { ...viewer }, key: 'grades.distribution', dim: 'letter', values: LETTERS, unitIds, top: units.top.id, termId: '2569-1' });

    await check('decisions SEC 1: the dashboard hides enough small grade counts that no hidden count is the total minus the counts it shows', async () => {
      const get = joinKnown(await known());
      assert.equal(get(units.dept2.id, 'A'), null, 'the department with 2 grades A is hidden');
      assert.deepEqual(lineLeaks({ units: unitIds, children, get, values: LETTERS }), []);
    });

    await check('decisions SEC 1: the statistics file and the dashboard together still give no hidden grade count by subtraction', async () => {
      const tpl = await make({ code: 'SEC_Q1', name: L('Grades by department', 'เกรดตามภาควิชา'), rows: { by: 'unit', unitKind: 'department' }, params: ['term'], columns: [...LETTERS.map((l) => col(l, 'grades.distribution', { letter: l })), col('total', 'grades.distribution')] });
      const r = await call('POST', `/api/stats/templates/${tpl.id}/preview`, { user: await w.user('exRoot'), body: { params: { termId: '2569-1' } } });
      assert.equal(r.status, 200, `${r.code}`);
      const fromFile = new Map();
      for (const row of r.out.rows) {
        if (!row.key) continue;
        [...LETTERS, ALL].forEach((v, i) => fromFile.set(`${row.key}|${v}`, row.cells[i].suppressed ? null : row.cells[i].value));
      }
      assert.ok(fromFile.has(`${units.dept2.id}|A`), 'the file has a row per department');
      const get = joinKnown(await known(), fromFile);
      assert.deepEqual(lineLeaks({ units: unitIds, children, get, values: LETTERS }), []);
    });
  } finally {
    w.cleanup();
  }
}

async function lastAdminChecks({ check, root }) {
  const { examWorld } = require('./exams');
  const w = await examWorld(root);
  const { db, access, units } = w;
  try {
    const { hashPassword } = require('../../server/lib/password');
    const password = 'sec-admin-pass-2569';
    const passwordHash = await hashPassword(password);
    const routes = {};
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    const ctx = { ...w.ctx, auth: { listSessions: () => [], endAllSessions() {}, startSession() {} } };
    require('../../server/api/users').register(route, ctx);
    require('../../server/api/org').register(route, ctx);
    const working = async () => (await db.listUsers({ roleId: 'admin', active: true, limit: 100000 })).filter((u) => access.isWorkingAdmin(u));

    const race = async (pattern, body, calls) => {
      for (const u of await working()) await db.updateUser(u.id, { active: false });
      const admin = (label) => db.createUser({
        studentId: `sa${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash, role: 'admin', orgUnitId: units.top.id, roles: [{ roleId: 'admin', scopeUnitId: units.top.id }],
      });
      const a = await admin('Sec Admin A');
      const b = await admin('Sec Admin B');
      await access.reload(db);
      await require('../lib/grant-keeper').confirmHolders(db);
      await access.reload(db);
      assert.equal((await working()).length, 2);
      const find = db.findUserById;
      let seen = 0;
      db.findUserById = async (id) => {
        const out = await find.call(db, id);
        if (id === b.id && ++seen === calls) await db.updateUser(a.id, { active: false });
        return out;
      };
      let err = null;
      try {
        await routes[pattern]({ req: { headers: {} }, user: JSON.parse(JSON.stringify(await find.call(db, a.id))), params: { id: b.id }, body: { ...body, password }, query: q() });
      } catch (e) {
        err = e;
      } finally {
        db.findUserById = find;
      }
      const left = await working();
      for (const u of left) await db.updateUser(u.id, { active: false });
      await db.updateUser(a.id, { active: true });
      return { err, left: left.length };
    };

    await check('decisions SEC 21: turning off an admin while the other admin is turned off at the same moment never leaves the site with no admin', async () => {
      const r = await race('POST /api/admin/users/:id', { active: false }, 2);
      assert.equal(r.err && r.err.code, 'last_admin', r.err ? r.err.code : 'the change went through');
      assert.equal(r.left, 1);
    });

    await check('decisions SEC 21: taking the admin role away while the other admin loses it at the same moment never leaves the site with no admin', async () => {
      const r = await race('POST /api/admin/users/:id/roles', { orgUnitId: units.top.id, roles: [] }, 3);
      assert.equal(r.err && r.err.code, 'last_admin', r.err ? r.err.code : 'the change went through');
      assert.equal(r.left, 1);
    });
  } finally {
    w.cleanup();
  }
}

async function unitChecks({ check, root }) {
  await check('decisions SEC 4: a made-up role with admin or other privileged rights needs two-step sign-in and signs out when idle like the built-in admin', async () => {
    const { createAccess } = require('../../server/lib/access');
    const P = require('../../server/lib/permissions');
    const access = createAccess({ session: { idleMinutes: { admin: 30, staff: 30 } } });
    const plain = { requireTwoFactor: false, idleMinutes: 0, builtIn: false, name: L('x', 'x') };
    access.useOrg({
      units: [{ id: 'ou_sec_root', kind: 'university', parentId: null, code: 'u', name: L('U', 'U'), active: true }],
      roles: [P.BUILT_IN_ROLES.find((r) => r.id === 'admin'), { ...plain, id: 'sec_people', permissions: ['admin.users'] }, { ...plain, id: 'sec_records', permissions: ['records.manage'] }, { ...plain, id: 'sec_view', permissions: ['dashboard.view'] }, { ...plain, id: 'sec_long', permissions: ['admin.audit'], idleMinutes: 120 }],
    });
    const person = (roleId) => ({ id: `u_${roleId}`, role: 'staff', orgUnitId: 'ou_sec_root', active: true, roles: [{ roleId, scopeUnitId: 'ou_sec_root' }] });
    for (const id of ['sec_people', 'sec_records', 'sec_long']) {
      assert.equal(access.twoFactorRequired(person(id)), true, `${id} needs two-step sign-in`);
      assert.equal(access.idleMinutes(person(id)), 30, `${id} signs out after 30 idle minutes`);
    }
    assert.equal(access.twoFactorRequired(person('sec_view')), false, 'a role without privileged rights is unchanged');
    assert.equal(access.idleMinutes(person('sec_view')), 0);
    const loose = createAccess({ security: { twoFactor: { requiredRoles: [] } } });
    loose.useOrg({ units: [{ id: 'ou_sec_root', kind: 'university', parentId: null, code: 'u', name: L('U', 'U'), active: true }], roles: [{ ...P.BUILT_IN_ROLES.find((r) => r.id === 'admin'), requireTwoFactor: false }, { ...plain, id: 'sec_people', permissions: ['admin.users'] }] });
    assert.equal(loose.twoFactorRequired(person('sec_people')), false, 'it follows the admin setting, not a stricter one of its own');
  });

  await check('decisions SEC 5: a missing or wrong files or two-step key with encrypted data refuses to start and makes no new key; a new install still makes one', async () => {
    const vault = require('../../server/lib/vault');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sec-keys-'));
    try {
      const world = ({ secrets = {}, checks = {}, users = [] } = {}) => {
        const made = [];
        let overrides = {};
        const settings = {
          secret: (n) => secrets[n] || '',
          setSecret: (n, v) => { made.push(n); secrets[n] = v; },
          getOverrides: () => overrides,
          saveOverrides: (o) => { overrides = o; },
        };
        const db = {
          async listUsers() { return users; },
          async getVaultCheck(name) { return checks[name] ? { name, check: checks[name] } : null; },
          async addVaultCheck(row) { checks[row.name] = row.check; },
        };
        return { settings, db, made, secrets, checks };
      };
      const quiet = { log() {}, warn() {}, error() {} };
      const fresh = world();
      await vault.startKeys({ settings: fresh.settings, db: fresh.db, uploadsDir: path.join(tmp, 'none'), log: quiet });
      assert.deepEqual(fresh.made.sort(), ['SCX_2FA_KEY', 'SCX_FILES_KEY'], 'a new install makes both keys');
      assert.ok(fresh.checks.files && fresh.checks.twoFactor, 'and keeps a check value of each');

      const refused = async (w, name, uploadsDir = path.join(tmp, 'none')) => {
        await assert.rejects(vault.startKeys({ settings: w.settings, db: w.db, uploadsDir, log: quiet }), (err) => err.code === 'vault_key' && err.message.includes(name) && err.message.includes('secrets.env'));
        assert.deepEqual(w.made, [], 'no new key was made');
      };
      await refused(world({ secrets: { SCX_2FA_KEY: fresh.secrets.SCX_2FA_KEY }, checks: { ...fresh.checks } }), 'SCX_FILES_KEY');
      await refused(world({ secrets: { SCX_FILES_KEY: fresh.secrets.SCX_FILES_KEY }, checks: { ...fresh.checks } }), 'SCX_2FA_KEY');

      const files = path.join(tmp, 'uploads', 'a', 'b');
      fs.mkdirSync(files, { recursive: true });
      fs.writeFileSync(path.join(files, 'doc.bin'), vault.sealWithKey(fresh.secrets.SCX_FILES_KEY, Buffer.from('file')));
      await refused(world({ secrets: { SCX_2FA_KEY: fresh.secrets.SCX_2FA_KEY } }), 'SCX_FILES_KEY', path.join(tmp, 'uploads'));
      const secret = vault.sealWithKey(fresh.secrets.SCX_2FA_KEY, Buffer.from('JBSWY3DPEHPK3PXP')).toString('base64');
      await refused(world({ secrets: { SCX_FILES_KEY: fresh.secrets.SCX_FILES_KEY }, users: [{ id: 'u1', twoFactor: { enabled: true, secret } }] }), 'SCX_2FA_KEY', path.join(tmp, 'uploads'));

      const other = crypto.randomBytes(32).toString('base64url');
      await refused(world({ secrets: { SCX_FILES_KEY: other, SCX_2FA_KEY: fresh.secrets.SCX_2FA_KEY }, checks: { ...fresh.checks } }), 'SCX_FILES_KEY');
      await refused(world({ secrets: { SCX_FILES_KEY: other, SCX_2FA_KEY: fresh.secrets.SCX_2FA_KEY } }), 'SCX_FILES_KEY', path.join(tmp, 'uploads'));

      const upgrade = world({ secrets: { ...fresh.secrets }, users: [{ id: 'u1', twoFactor: { enabled: true, secret } }] });
      await vault.startKeys({ settings: upgrade.settings, db: upgrade.db, uploadsDir: path.join(tmp, 'uploads'), log: quiet });
      assert.deepEqual(upgrade.made, []);
      assert.ok(upgrade.checks.files && upgrade.checks.twoFactor, 'the right keys on data from before get their check values');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('decisions SEC 8: in the demo the settings of academics, the access log, staff news and the dashboard are locked, with no settings screen', async () => {
    const { createDemoGuard } = require('../../server/lib/demo-guard');
    const { createAccess } = require('../../server/lib/access');
    const guard = createDemoGuard({ access: createAccess({}) });
    for (const area of ['academics', 'access-log', 'announcements', 'dashboard']) {
      for (const method of ['GET', 'POST', 'PUT']) assert.equal(guard.isLockedRoute(method, `/api/${area}/settings`), true, `${method} /api/${area}/settings`);
    }
    assert.equal(guard.isLockedRoute('GET', '/api/academics/terms'), false, 'the rest of the system stays open');
    for (const page of ['academics-terms.js', 'access-log.js', 'staff-news.js', 'dashboard.js']) {
      assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'pages', page), 'utf8'), /dataset\.siteMode !== 'demo'/, page);
    }
  });

  await check('decisions SEC 22: every demo lock line matches a route that exists', async () => {
    const { LOCKED_ROUTES } = require('../../server/lib/demo-guard');
    const { listRoutes } = require('./fuzz-routes');
    const types = fs.readdirSync(path.join(root, 'server', 'lib', 'imports')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
    const paths = [];
    for (const r of listRoutes(root)) {
      const [m, p] = r.key.split(' ');
      for (const fill of ['x', ...types]) paths.push([m, p.replace(/:[A-Za-z]+/g, fill)]);
    }
    const dead = LOCKED_ROUTES.filter(([lm, re]) => !paths.some(([m, p]) => (lm === null || lm === m) && re.test(p))).map(([lm, re]) => `${lm || 'ANY'} ${re.source}`);
    assert.deepEqual(dead, []);
  });
}

async function serverChecks({ check, root }) {
  const { startServer } = require('./bug-hunt-a');
  const s = await startServer(root, { SCX_TRUST_PROXY: 'true' });
  const LISTED = '203.0.113.9';
  const AWAY = '198.51.100.7';
  const from = (ip) => (method, url, body) => s.call(method, url, body, { 'X-Forwarded-For': ip });
  const ADMIN_PW = 'scholaryx-admin';
  try {
    const person = async (roleId, permissions) => {
      await s.as('admin', ADMIN_PW);
      let r = await s.call('POST', '/api/admin/roles', { id: roleId, name: L(roleId, roleId), permissions, password: ADMIN_PW });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const studentId = roleId.replace(/_/g, '-');
      r = await s.call('POST', '/api/admin/users', { studentId, name: `Sec ${roleId}`, email: `${studentId}@example.edu`, role: 'student', password: ADMIN_PW });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      const { id } = r.data.user;
      const temporary = r.data.temporaryPassword;
      const { rootId } = (await s.call('GET', '/api/admin/org-units')).data;
      r = await s.call('POST', `/api/admin/users/${id}/roles`, { orgUnitId: rootId, roles: [{ roleId, scopeUnitId: rootId }], password: ADMIN_PW });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await s.as(studentId, temporary);
      const next = `Sec-Long-Pass-${roleId}-2569!`;
      r = await s.call('POST', '/api/me/password', { current: temporary, next });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      return { studentId, password: next };
    };

    await check('decisions SEC 20: someone with only part of the back-office rights opens /console and gets the back-office link', async () => {
      await person('sec_people', ['admin.users']);
      const page = await s.call('GET', '/console', undefined, { Accept: 'text/html' });
      assert.equal(page.status, 200, `/console answered ${page.status} ${page.headers.get('location') || ''}`);
      const { permissions } = (await s.call('GET', '/api/me')).data;
      assert.deepEqual(permissions, ['admin.users']);
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(menus).toString('base64')}`);
      assert.ok(menuFor({ permissions, siteOn: true }).items.some((i) => i.href === '/console'), 'the menu has the back office');
      assert.equal((await s.call('GET', '/api/admin/settings')).status, 403, 'the settings themselves stay closed');
    });

    await check('decisions SEC 10: the back-office people search finds a full ID or e-mail, or the start of first and last name, and at most 20 people', async () => {
      await s.as('admin', ADMIN_PW);
      const search = async (text) => {
        const r = await s.call('GET', `/api/admin/users?q=${encodeURIComponent(text)}`);
        assert.equal(r.status, 200, JSON.stringify(r.data));
        return r.data.users;
      };
      assert.deepEqual((await search('teacher-001')).map((u) => u.studentId), ['teacher-001'], 'a full ID');
      assert.deepEqual(await search('teacher-00'), [], 'part of an ID finds nobody');
      assert.deepEqual(await search('example.edu'), [], 'part of an e-mail finds nobody');
      const teacher = (await search('teacher-001'))[0];
      const [first, ...rest] = teacher.name.trim().split(/\s+/);
      const byName = await search(`${first.slice(0, 2)} ${rest.length ? rest[rest.length - 1].slice(0, 2) : ''}`.trim());
      assert.ok(byName.some((u) => u.studentId === 'teacher-001'), 'the start of first and last name');
      assert.ok(byName.length <= 20);
      assert.deepEqual((await search(teacher.email)).map((u) => u.studentId), ['teacher-001'], 'a full e-mail for an admin');
      for (const text of ['a', 'e', 's']) assert.ok((await search(text)).length <= 20, text);
      const inner = teacher.name.trim().slice(2, 6);
      assert.ok(!(await search(inner)).some((u) => u.studentId === 'teacher-001' && !teacher.name.toLowerCase().startsWith(inner.toLowerCase())), 'the middle of a name finds nobody');
    });

    await check('decisions SEC 9: with the back office locked to listed addresses, admin-level rights outside admin.* are locked too, and other people are not', async () => {
      const flow = await person('sec_flow', ['workflow.manage']);
      await s.as('admin', ADMIN_PW);
      const form = {
        allowlist: [{ address: '203.0.113.0/24', note: 'Main campus' }], adminOnlyFromAllowlist: true,
        listedLimits: { apiPerAddress: 6000, loginPerAddress: 1000 },
        limits: { apiPerAccount: 300, apiPerAddress: 600, uploads: 60, downloads: 300, loginPerAccount: 10, loginPerAddress: 100 },
        password: ADMIN_PW,
      };
      let r = await from(LISTED)('POST', '/api/admin/network', form);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await s.as(flow.studentId, flow.password);
      r = await from(AWAY)('POST', '/api/me/language', { lang: 'en' });
      assert.deepEqual([r.status, r.data.error], [403, 'admin_address_not_allowed'], 'workflow.manage from an unlisted address');
      r = await from(LISTED)('POST', '/api/me/language', { lang: 'en' });
      assert.notEqual(r.data.error, 'admin_address_not_allowed', 'from a listed address');
      await s.as('64000001', 'scholaryx-demo');
      r = await from(AWAY)('POST', '/api/me/language', { lang: 'en' });
      assert.notEqual(r.data.error, 'admin_address_not_allowed', 'a student is not affected');
      await s.as('admin', ADMIN_PW);
      r = await from(LISTED)('POST', '/api/admin/network', { ...form, adminOnlyFromAllowlist: false });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    });

    await check('decisions SEC 23: the Thai address helper is gone with student records switched off, for the signed in and the signed out', async () => {
      await s.as('admin', ADMIN_PW);
      assert.equal((await s.call('GET', '/api/geo/th/provinces')).status, 200, 'on while student records are on');
      const r = await s.call('POST', '/api/admin/features', { changes: { studentRecords: false, assistance: false, classLists: false, integrity: false, advisors: false, admissions: false }, password: ADMIN_PW });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      for (const url of ['/api/geo/th/provinces', '/api/geo/th/provinces/1/districts', '/api/geo/th/districts/1001/subdistricts']) {
        const signedIn = await s.call('GET', url);
        assert.deepEqual([signedIn.status, signedIn.data.error], [404, 'not_found'], url);
      }
      s.jar.cookie = '';
      const out = await s.call('GET', '/api/geo/th/provinces');
      assert.deepEqual([out.status, out.data.error], [404, 'not_found'], 'signed out');
    });
  } finally {
    s.stop();
  }
}

async function decisionsSecChecks({ check, root }) {
  await unitChecks({ check, root });
  await differencingChecks({ check, root });
  await lastAdminChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { decisionsSecChecks };
