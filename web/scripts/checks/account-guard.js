'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { listRoutes } = require('./fuzz-routes');
const { createDemoGuard } = require('../../server/lib/demo-guard');
const { hashPassword } = require('../../server/lib/password');
const P = require('../../server/lib/permissions');

const ENG = 'คณะวิศวกรรมศาสตร์';
const PASSWORD = 'Guarded-account-river-2569';
const HEAD = 'student_id,email,name,faculty,role,staff_faculties,invite';
const ADMIN_RIGHTS = P.PERMISSIONS.filter((p) => p.group === 'admin').map((p) => p.key);
const TARGET_KEYS = ['', '/password', '/roles', '/invite', '/2fa/reset', '/sessions/end', '/sso/unlink'].map((s) => `POST /api/admin/users/:id${s}`);
const OPERATIONS = [
  ['invite', '/invite', {}], ['name', '', { name: 'Renamed' }], ['email', '', { email: 'changed@example.org' }], ['faculty', '', { faculty: ENG }],
  ['teaching', '', { teaching: { faculties: [ENG] } }], ['turn off', '', { active: false }], ['turn on', '', { active: true }],
  ['passkeys', '', { removePasskeys: true }], ['role', '', { role: 'student' }], ['password', '/password', {}], ['two-step', '/2fa/reset', { identityCheck: 'in_person' }], ['roles', '/roles', null], ['sessions', '/sessions/end', {}],
  ['university account', '/sso/unlink', {}],
];

async function outcome(run) {
  try {
    await run();
    return 'ok';
  } catch (err) {
    if (!err.status) throw err;
    return err.code;
  }
}

async function makeWorld(root, hash) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createSettings } = require('../../server/lib/settings');
  const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-account-guard-'));
  const dir = path.join(tmp, 'private');
  fs.mkdirSync(dir, { recursive: true });
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
  await applyOrgMigration(db, await planOrgMigration({ db, appConfig: {}, branding: { appName: 'Test' }, sites: [] }));
  const access = createAccess({});
  await access.reload(db);
  const base = createSettings({
    appConfig: { auth: { passkey: { enabled: true } } },
    envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} },
  });
  const settings = { ...base, privateDir: dir, audit() {} };
  require('../../server/lib/vault').initVault({ secret: () => 'account-guard-check-key', setSecret() {} });
  const events = { ended: [], mails: [] };
  const auth = { listSessions: () => [], endAllSessions: (id) => events.ended.push(id) };
  const mail = { passwordResetReady: () => true, invitation: (to) => events.mails.push(to.id) };
  const routes = new Map();
  const route = (method, pattern, handler) => routes.set(`${method} ${pattern}`, handler);
  const ctx = { db, auth, settings, access, mail, config: { app: { server: {} }, branding: {} }, facultySites: { list: () => [] } };
  for (const name of ['users', 'org', 'invites', 'twofactor', 'imports']) require(`../../server/api/${name}`).register(route, ctx);

  const rootId = access.tree().rootId;
  const eng = access.tree().byName(ENG).id;
  const other = access.tree().list.find((u) => u.kind === 'faculty' && u.id !== eng);
  for (const [id, parentId, active] of [['ou_guard_dept', eng, true], ['ou_guard_shut', other.id, false]]) {
    await db.createOrgUnit({ id, kind: 'department', parentId, code: id.replace(/_/g, '-'), name: { en: id, th: '' }, subtype: '', siteCode: '', active, sort: 0 });
  }
  async function makeRole(id, permissions) {
    await db.createRole({ id, name: { en: id, th: '' }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await access.reload(db);
  }
  async function addRight(id, permission) {
    await db.updateRole(id, { permissions: [...access.role(id).permissions, permission] });
    await access.reload(db);
  }
  await makeRole('help_desk', ['requests.own', 'admin.users']);
  await makeRole('role_manager', ['requests.own', 'admin.users', 'admin.roles']);
  await makeRole('flow_manager', ['requests.own', 'workflow.manage']);
  await makeRole('template_editor', ['requests.own', 'docgen.manage']);

  let seq = 0;
  async function person(list, { active = true, hasPassword = true, orgUnitId = rootId, faculty = '', staffFaculties = null, university = false } = {}) {
    seq += 1;
    const roles = list.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId }));
    const made = await db.createUser({
      studentId: `guard-${seq}`, email: `guard-${seq}@example.org`, name: `Guard ${seq}`, faculty, staffFaculties, passwordHash: hasPassword ? hash : '',
      role: P.primaryRole(roles.map((r) => r.roleId)), orgUnitId, roles,
    });
    await db.updateUser(made.id, { twoFactor: { enabled: true, secret: 'x', backup: [] }, ...(active ? {} : { active: false }), ...(university ? { ssoSubject: `https://idp.example|${made.id}` } : {}) });
    return { ...(await db.findUserById(made.id)) };
  }

  const call = async (user, key, { params = {}, body = {} } = {}) => routes.get(key)({
    req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {}, user, params, query: new URLSearchParams(), url: {},
    body: Buffer.isBuffer(body) ? body : { password: PASSWORD, ...body },
  });
  const { codes: [code], hashes } = await require('../../server/lib/totp').newBackupCodes(1);
  const manage = async (user, target, suffix, body) => {
    await db.updateUser(user.id, { twoFactor: { enabled: true, secret: 'x', backup: hashes } });
    return call(user, `POST /api/admin/users/:id${suffix}`, {
      params: { id: target.id }, body: { code, ...(body || { orgUnitId: rootId, roles: [{ roleId: 'student', scopeUnitId: rootId }] }) },
    });
  };
  const preview = (user, lines) => call(user, 'POST /api/imports/:type/preview', { params: { type: 'accounts' }, body: Buffer.from(`${[HEAD, ...lines].join('\n')}\n`, 'utf8') });
  const commit = (user, token) => call(user, 'POST /api/imports/:type/commit', { params: { type: 'accounts' }, body: { token } });
  const close = () => fs.rmSync(tmp, { recursive: true, force: true });
  return {
    db, access, settings, events, rootId, eng, other: { id: other.id, name: other.name.th || other.name.en }, dept: 'ou_guard_dept', shut: 'ou_guard_shut',
    makeRole, addRight, person, call, manage, preview, commit, close,
  };
}

async function accountGuardChecks({ check, root }) {
  const hash = await hashPassword(PASSWORD);
  const withWorld = async (fn) => {
    const world = await makeWorld(root, hash);
    try {
      await fn(world);
    } finally {
      world.close();
    }
  };
  const labelOf = (who, held, what) => `${who} > ${held.map((a) => a.join('@')).join('+')}: ${what}`;

  await check('account guard (H1): an account import grants only what the account form lets that person grant', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    const manager = await w.person([['role_manager', w.rootId]]);
    const help = await w.person([['help_desk', w.rootId]]);
    const local = await w.person([['help_desk', w.rootId], ['flow_manager', w.eng]]);
    await w.addRight('staff', 'workflow.manage');
    const cases = [
      ['owner, admin', owner, 'admin', '', 'ok'],
      ['owner, staff everywhere', owner, 'staff', '*', 'ok'],
      ['role manager, admin', manager, 'admin', '', 'cannot_grant_unheld'],
      ['help desk, admin', help, 'admin', '', 'admin_roles_only'],
      ['help desk, staff with a privileged right', help, 'staff', ENG, 'cannot_grant_unheld'],
      ['scoped, staff in the same faculty', local, 'staff', ENG, 'ok'],
      ['scoped, staff in another faculty', local, 'staff', w.other.name, 'cannot_grant_unheld'],
      ['scoped, staff everywhere', local, 'staff', '*', 'cannot_grant_unheld'],
      ['scoped, staff in both', local, 'staff', `${ENG};${w.other.name}`, 'cannot_grant_unheld'],
      ['help desk, student', help, 'student', '', 'ok'],
    ];
    const wrong = [];
    for (const [i, [what, user, role, faculties, want]] of cases.entries()) {
      const given = faculties === '*' ? { allFaculties: true } : { staffFaculties: faculties ? faculties.split(';') : [] };
      const form = await outcome(() => w.call(user, 'POST /api/admin/users', { body: { studentId: `form-${i}00`, email: `form-${i}@example.org`, name: `Form ${i}`, role, ...given } }));
      const seen = await w.preview(user, [`file-${i}00,file-${i}@example.org,File ${i},,${role},${faculties},`]);
      const file = seen.errors.length ? seen.errors.map((e) => e.code).join() : 'ok';
      if (form !== want) wrong.push(`form: ${what}: ${form}`);
      if (file !== want) wrong.push(`preview: ${what}: ${file}`);
      if (seen.token) {
        const saved = await outcome(() => w.commit(user, seen.token));
        if (saved !== want) wrong.push(`commit: ${what}: ${saved}`);
      }
      if (Boolean(await w.db.findUserByLogin(`file-${i}00`)) !== (want === 'ok')) wrong.push(`accounts saved: ${what}`);
    }
    assert.deepEqual(wrong, []);
  }));

  await check('account guard (H1): an account import is checked again when it is saved, after the role gained a right', () => withWorld(async (w) => {
    const importer = await w.person([['help_desk', w.rootId], ['flow_manager', w.eng]]);
    const seen = await w.preview(importer, [`late-100,late1@example.org,Late One,,staff,${w.other.name},`]);
    assert.ok(seen.token, 'staff has nothing privileged yet');
    await w.addRight('staff', 'workflow.manage');
    assert.equal(await outcome(() => w.commit(importer, seen.token)), 'import_has_errors');
    assert.equal(await w.db.findUserByLogin('late-100'), null);
  }));

  await check('account guard (H1): an account import is checked again when it is saved, after the importer lost a right', () => withWorld(async (w) => {
    const importer = await w.person([['admin', w.rootId]]);
    const seen = await w.preview(importer, ['late-200,late2@example.org,Late Two,,admin,,']);
    assert.ok(seen.token);
    await w.db.updateUser(importer.id, { roles: [{ roleId: 'role_manager', scopeUnitId: w.rootId }] });
    const now = { ...(await w.db.findUserById(importer.id)) };
    assert.equal(await outcome(() => w.commit(now, seen.token)), 'import_has_errors');
    assert.equal(await w.db.findUserByLogin('late-200'), null);
  }));

  await check('account guard (H1): an importer who loses the right during a long import creates no more accounts', () => withWorld(async (w) => {
    const importer = await w.person([['admin', w.rootId]]);
    const lines = Array.from({ length: 12 }, (_, i) => `long-${i}00,long${i}@example.org,Long ${i},,admin,,`);
    const seen = await w.preview(importer, lines);
    const create = w.db.createUser;
    w.db.createUser = async function createThenDemote(...args) {
      const made = await create.apply(this, args);
      await w.db.updateUser(importer.id, { roles: [{ roleId: 'student', scopeUnitId: w.rootId }] });
      return made;
    };
    const out = await w.commit(importer, seen.token);
    assert.ok(out.created < lines.length, `created ${out.created}`);
    assert.equal(out.created + out.errors.length, lines.length, 'the rest are reported');
    assert.equal(await w.db.findUserByLogin('long-1100'), null);
  }));

  await check('account guard (H1): roles, faculty moves and role edits grant a privileged right only in units where the person holds it', () => withWorld(async (w) => {
    const local = await w.person([['role_manager', w.rootId], ['flow_manager', w.eng]]);
    const give = async (scope) => {
      const target = await w.person([['student', w.eng]]);
      return outcome(() => w.manage(local, target, '/roles', { orgUnitId: w.eng, roles: [{ roleId: 'flow_manager', scopeUnitId: scope }] }));
    };
    const wrong = [];
    const expect = (what, got, want) => {
      if (got !== want) wrong.push(`${what}: ${got}`);
    };
    expect('own faculty', await give(w.eng), 'ok');
    expect('a department of it', await give(w.dept), 'ok');
    expect('the university', await give(w.rootId), 'cannot_grant_unheld');
    expect('another faculty', await give(w.other.id), 'cannot_grant_unheld');

    await w.addRight('staff', 'workflow.manage');
    await w.addRight('teacher', 'workflow.manage');
    const edit = async (role, body) => {
      const target = await w.person([[role, w.eng]], { orgUnitId: w.eng, faculty: ENG, staffFaculties: role === 'staff' ? [ENG] : null });
      return outcome(() => w.manage(local, target, '', body));
    };
    expect('a new role everywhere', await edit('student', { role: 'staff', allFaculties: true }), 'cannot_grant_unheld');
    expect('a wider scope', await edit('staff', { allFaculties: true }), 'cannot_grant_unheld');
    expect('a move to another faculty', await edit('teacher', { faculty: w.other.name }), 'cannot_grant_unheld');

    await w.makeRole('plain_helper', ['requests.own']);
    await w.person([['plain_helper', w.other.id]]);
    const edited = await outcome(() => w.call(local, 'POST /api/admin/roles/:id', { params: { id: 'plain_helper' }, body: { permissions: ['requests.own', 'workflow.manage'] } }));
    expect('a role held in another faculty', edited, 'cannot_grant_unheld');
    assert.deepEqual(wrong, []);
  }));

  await check('account guard (H2): every route on another account refuses someone without all of that account\'s privileged rights, and changes nothing', () => withWorld(async (w) => {
    const actors = {
      help: await w.person([['help_desk', w.rootId]]),
      manager: await w.person([['role_manager', w.rootId]]),
      local: await w.person([['role_manager', w.rootId], ['flow_manager', w.eng]]),
    };
    const pairs = [
      ['help', [['admin', w.rootId]], 'admin_roles_only'],
      ['help', [['flow_manager', w.eng]], 'cannot_manage_unheld'],
      ['help', [['template_editor', w.rootId]], 'cannot_manage_unheld'],
      ['help', [['student', w.eng], ['template_editor', w.rootId]], 'cannot_manage_unheld'],
      ['help', [['flow_manager', null]], 'cannot_manage_unheld'],
      ['manager', [['admin', w.rootId]], 'cannot_manage_unheld'],
      ['manager', [['admin', w.eng]], 'cannot_manage_unheld'],
      ['manager', [['flow_manager', w.shut]], 'cannot_manage_unheld'],
      ['local', [['admin', w.rootId]], 'cannot_manage_unheld'],
      ['local', [['flow_manager', w.rootId]], 'cannot_manage_unheld'],
      ['local', [['flow_manager', w.other.id]], 'cannot_manage_unheld'],
    ];
    const wrong = [];
    for (const [who, held, want] of pairs) {
      for (const [what, suffix, body] of OPERATIONS) {
        const target = await w.person(held, { active: what !== 'turn on', hasPassword: what !== 'invite', university: what === 'university account' });
        const before = JSON.stringify(await w.db.findUserById(target.id));
        const got = await outcome(() => w.manage(actors[who], target, suffix, body));
        if (got !== want) wrong.push(`${labelOf(who, held, what)}: ${got}`);
        else if (JSON.stringify(await w.db.findUserById(target.id)) !== before || w.events.ended.includes(target.id) || w.events.mails.includes(target.id)) wrong.push(`${labelOf(who, held, what)}: changed`);
      }
    }
    assert.deepEqual(wrong, []);
  }));

  await check('account guard (H2): the admin still manages everyone, a help desk still resets students and staff, a faculty manager their own units', () => withWorld(async (w) => {
    const actors = {
      owner: await w.person([['admin', w.rootId]]),
      help: await w.person([['help_desk', w.rootId]]),
      local: await w.person([['role_manager', w.rootId], ['flow_manager', w.eng]]),
    };
    const pairs = [
      ['owner', [['admin', w.rootId]]], ['owner', [['role_manager', w.rootId]]], ['owner', [['flow_manager', w.shut]]], ['owner', [['template_editor', w.rootId]]],
      ['owner', [['flow_manager', null]]], ['owner', [['flow_manager', 'ou_gone']]], ['owner', [['student', w.eng]]], ['owner', [['registrar', w.eng]]],
      ['help', [['student', w.eng]]], ['help', [['student', w.other.id]]], ['help', [['teacher', w.eng]]], ['help', [['staff', w.rootId]]],
      ['local', [['flow_manager', w.eng]]], ['local', [['flow_manager', w.dept]]], ['local', [['help_desk', w.rootId]]],
    ];
    const wrong = [];
    for (const [who, held] of pairs) {
      for (const [what, suffix, body] of OPERATIONS) {
        if (['role', 'faculty', 'teaching'].includes(what)) continue;
        const target = await w.person(held, { active: what !== 'turn on', hasPassword: what !== 'invite', university: what === 'university account' });
        const got = await outcome(() => w.manage(actors[who], target, suffix, what === 'email' ? { email: `${target.studentId}.new@example.org` } : body));
        if (got !== 'ok') wrong.push(`${labelOf(who, held, what)}: ${got}`);
      }
    }
    assert.deepEqual(wrong, []);
    const admin = w.access.rolePermissions('admin');
    assert.deepEqual(ADMIN_RIGHTS.filter((p) => !admin.has(p) && !P.ADMIN_OVERSEES.has(p)), [], 'the admin role holds every privileged right but the student-record ones, which it only oversees');
    assert.deepEqual(ADMIN_RIGHTS.filter((p) => !w.access.holdsOver(actors.owner, p, w.rootId)), [], 'an admin holds or oversees every privileged right, so admins can always manage each other');
  }));

  await check('account guard: removing the fingerprint or face sign-in of a person signs them out everywhere, and a new name does not', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    const target = await w.person([['student', w.rootId]]);
    await w.manage(owner, target, '', { name: 'Renamed' });
    assert.deepEqual(w.events.ended, []);
    await w.manage(owner, target, '', { removePasskeys: true });
    assert.deepEqual(w.events.ended, [target.id]);
  }));

  await check('account guard (H2): the last working admin is never turned off or demoted, even by a request from an admin who just left', () => withWorld(async (w) => {
    const left = await w.person([['admin', w.rootId]]);
    await w.db.updateUser(left.id, { role: 'student', roles: [{ roleId: 'student', scopeUnitId: w.rootId }] });
    const last = await w.db.findUserByLogin('admin');
    assert.equal(await outcome(() => w.manage(left, last, '', { active: false })), 'last_admin');
    assert.equal(await outcome(() => w.manage(left, last, '', { role: 'staff', allFaculties: true })), 'last_admin');
    assert.equal(await outcome(() => w.manage(left, last, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'staff', scopeUnitId: w.rootId }] })), 'last_admin');
  }));

  await check('account guard (H2): no route on another account is outside these checks', async () => {
    const found = listRoutes(root).map((r) => r.key).filter((key) => /^(POST|PUT|PATCH|DELETE) \/api\/admin\/users\//.test(key)).sort();
    assert.deepEqual(found, [...TARGET_KEYS].sort());
    assert.deepEqual([...new Set(OPERATIONS.map(([, suffix]) => `POST /api/admin/users/:id${suffix}`))].sort(), found);
  });

  await check('account guard (M1): no encoding, case or slash spelling gets past any list of the demo guard', async () => {
    const access = { role: (id) => id === 'admin', grantsAdmin: (id) => id === 'admin', holdsAdminRights: () => false };
    const guard = createDemoGuard({ access, protectedIds: ['Person-1a'], uploadBytes: 1, quotaBytes: 1 });
    const everyChar = (s) => [...s].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join('');
    const change = (p, fn) => p.split('/').map((s) => (s ? fn(s) : s)).join('/');
    const spellings = (p) => [
      change(p, everyChar),
      change(p, (s) => everyChar(s).toUpperCase()),
      change(p, (s) => `%${s.charCodeAt(0).toString(16)}${s.slice(1)}`),
      change(p, (s) => s.toUpperCase()),
      change(p, (s) => everyChar(s.toUpperCase())),
      change(p, (s) => `%20${s}%20`),
      change(p, (s) => `${s}%2F`),
      change(p, (s) => `%2f${s}`),
      change(p, (s) => `${s}%5C`),
      `${p}/`,
      p.replace(/\//g, '//'),
      p.replace(/\//g, '\\'),
    ];
    const fill = (p) => p.replace(/:(\w+)/g, (_, key) => (key === 'type' ? 'accounts' : key === 'lang' ? 'en' : 'some-id'));
    const routes = listRoutes(root).map((r) => r.key.split(' ')).map(([method, p]) => [method, fill(p)]);
    const sample = { id: 'Person-1a' };
    const grant = { role: 'admin', roles: [{ roleId: 'admin' }] };
    const lists = [
      ['lockedRoute', routes, (method, pathname) => guard.lockedRoute(method, pathname)],
      ['before', routes, (method, pathname) => guard.before({ method, pathname, user: sample })],
      ['target', ['', '/password', '/2fa/reset', '/roles', '/invite', '/sessions/end', '/sso/unlink'].map((s) => ['POST', `/api/admin/users/Person-1a${s}`]), (method, pathname) => guard.before({ method, pathname })],
      ['body', [['POST', '/api/admin/users'], ['POST', '/api/admin/users/some-id'], ['POST', '/api/admin/users/some-id/roles']], (method, pathname) => guard.body({ method, pathname, body: grant })],
    ];
    const wrong = [];
    for (const [name, cases, run] of lists) {
      let locked = 0;
      for (const [method, plain] of cases) {
        if ((await outcome(() => run(method, plain))) !== 'demo_locked') continue;
        locked += 1;
        const others = [...spellings(plain), ...(plain.includes('some-id') ? [plain.replace('some-id', 'some%2Fid')] : [])];
        for (const p of others) if ((await outcome(() => run(method, p))) !== 'demo_locked') wrong.push(`${name} ${method} ${p}`);
      }
      assert.ok(locked >= Math.min(cases.length, 20), `${name}: ${locked} locked`);
    }
    assert.deepEqual(wrong.slice(0, 12), [], `${wrong.length} spellings got past`);
    assert.equal(await outcome(() => guard.lockedRoute('POST', '/api/requests')), 'ok', '/api/requests');
    for (const p of ['/api/imports/org-units/commit', '/api/imports/%E0%A4/commit']) assert.equal(await outcome(() => guard.lockedRoute('POST', p)), 'demo_locked', p);
    assert.equal(await outcome(() => guard.before({ method: 'POST', pathname: '/api/admin/users/someone-else/password' })), 'demo_locked');
  });
}

module.exports = { accountGuardChecks, makeWorld, outcome, PASSWORD };
