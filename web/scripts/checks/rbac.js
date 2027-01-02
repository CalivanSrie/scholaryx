'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const ADMIN_PW = 'scholaryx-admin';
const ENG = 'คณะวิศวกรรมศาสตร์';
const BUS = 'คณะบริหารธุรกิจ';

function legacyAccess(appConfig = {}) {
  const key = (f) => String(f || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  const handle = (appConfig.roles || {}).adminCanHandleRequests === true;
  const BASE = {
    student: ['requests.own'],
    teacher: ['requests.own', 'sign.requests'],
    staff: ['requests.own', 'staff.requests', 'staff.content', 'site.edit', 'faculty.site'],
    admin: ['requests.own', 'admin.settings', 'admin.users', 'admin.audit', 'site.edit', 'faculty.site'],
  };
  const scopeOf = (u) => (u && Array.isArray(u.staffFaculties) ? new Set(u.staffFaculties.map(key)) : null);
  const all = (u) => scopeOf(u) === null;
  function permissions(u) {
    if (!u || u.active === false || !BASE[u.role]) return [];
    const list = new Set(BASE[u.role]);
    if (u.role === 'admin' && handle) ['staff.requests', 'staff.content'].forEach((p) => list.add(p));
    if (list.has('staff.content') && !all(u)) list.delete('staff.content');
    if (u.role === 'staff' && list.has('site.edit') && !all(u)) list.delete('site.edit');
    return [...list];
  }
  const can = (u, p) => permissions(u).includes(p);
  const inScope = (u, s) => can(u, 'staff.requests') && (scopeOf(u) === null || Boolean(s && scopeOf(u).has(key(s.faculty))));
  const homePath = (u) => (can(u, 'admin.settings') ? '/console' : (can(u, 'staff.requests') || can(u, 'staff.content')) ? '/staff' : can(u, 'sign.requests') ? '/teacher' : '/home');
  const canEditFaculty = (u, f) => can(u, 'faculty.site') && (can(u, 'site.edit') || scopeOf(u) === null || scopeOf(u).has(key(f)));
  const req2fa = new Set(((appConfig.security || {}).twoFactor || {}).requiredRoles || ['admin', 'staff']);
  return { permissions, can, inScope, homePath, canEditFaculty, twoFactorRequired: (u) => req2fa.has(u.role) };
}

async function migratedCopy(root, { seedUsers = [], appConfig = {} } = {}) {
  const { createDb } = require('../../server/db');
  const { SAMPLE_SEED } = require('../lib/fixtures');
  const M = require('../../server/lib/org-migrate');
  const { createAccess } = require('../../server/lib/access');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-rbac-'));
  const file = path.join(tmp, 'db.json');
  const db = await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
  for (const u of seedUsers) await db.createUser({ passwordHash: 'x', ...u });
  const before = await db.listUsers({ limit: 1e6 });
  const plan = await M.planOrgMigration({ db, appConfig, branding: { appName: 'Test' }, sites: [] });
  await M.applyOrgMigration(db, plan);
  const access = createAccess(appConfig);
  await access.reload(db);
  return { db, access, tmp, file, plan, before: before.map((u) => JSON.parse(JSON.stringify(u))) };
}

async function rbacUnitChecks({ check, root }) {
  const P = require('../../server/lib/permissions');
  const M = require('../../server/lib/org-migrate');
  const { createAccess } = require('../../server/lib/access');
  const { createTree } = require('../../server/lib/org');
  const extra = [
    { studentId: 'x-staff-none', email: 'x1@example.org', name: 'No faculties', faculty: ENG, role: 'staff', staffFaculties: [] },
    { studentId: 'x-staff-two', email: 'x2@example.org', name: 'Two faculties', faculty: BUS, role: 'staff', staffFaculties: [`  ${BUS.toUpperCase()} `, 'คณะวิทยาศาสตร์'] },
    { studentId: 'x-student-bus', email: 'x3@example.org', name: 'Bus student', faculty: ` ${BUS}`, role: 'student' },
    { studentId: 'x-student-none', email: 'x4@example.org', name: 'No faculty', faculty: '', role: 'student' },
    { studentId: 'x-admin-off', email: 'x5@example.org', name: 'Off admin', faculty: '', role: 'admin' },
  ];

  for (const appConfig of [{ security: { twoFactor: { requiredRoles: ['admin', 'staff'] } } }, { roles: { adminCanHandleRequests: true }, security: { twoFactor: { requiredRoles: ['admin', 'staff', 'teacher'] } } }]) {
    const label = appConfig.roles ? 'admins handle requests, teachers need two steps' : 'default settings';
    await check(`rbac: after the migration every demo account may do exactly what it could before (${label})`, async () => {
      const { db, access, before } = await migratedCopy(root, { seedUsers: extra, appConfig });
      const old = legacyAccess(appConfig);
      const off = before.find((u) => u.studentId === 'x-admin-off');
      await db.updateUser(off.id, { active: false });
      off.active = false;
      const after = new Map((await db.listUsers({ limit: 1e6 })).map((u) => [u.id, u]));
      const faculties = [ENG, BUS, 'คณะวิทยาศาสตร์', 'สำนักทะเบียนและประมวลผล', 'คณะที่ไม่มีใคร'];
      const students = [...after.values()].filter((u) => u.role === 'student');
      for (const was of before) {
        const now = { ...after.get(was.id), active: was.active };
        assert.ok(now.orgUnitId, `${was.studentId} has a home unit`);
        const NEW = new Set(['admin.roles', 'admin.org', 'workflow.manage', 'translate.use', 'docgen.manage', 'system.mode', 'admin.health', 'quality.view', 'admin.backups']);
        assert.deepEqual(access.permissions(now).filter((p) => !NEW.has(p) && p !== 'docgen.issue').sort(), [...old.permissions(was)].sort(), `${was.studentId} permissions`);
        assert.equal(access.permissions(now).some((p) => NEW.has(p)), old.can(was, 'admin.users'), `${was.studentId} new admin permissions only for admins`);
        assert.equal(access.homePath(now), old.homePath(was), `${was.studentId} home`);
        assert.equal(access.twoFactorRequired(now), old.twoFactorRequired(was), `${was.studentId} two-step`);
        for (const s of students) {
          const legacyStudent = before.find((b) => b.id === s.id);
          assert.equal(access.inScope(now, s), old.inScope(was, legacyStudent), `${was.studentId} covers ${s.studentId}`);
          assert.equal(access.can(now, 'staff.requests', { student: s }), old.inScope(was, legacyStudent), `${was.studentId} request of ${s.studentId}`);
        }
        for (const f of faculties.slice(0, 4)) assert.equal(access.canEditFaculty(now, f), old.canEditFaculty(was, f), `${was.studentId} edits ${f}`);
      }
      const staff = [...after.values()].find((u) => u.studentId === 'staff-002');
      const ids = access.scopeUnits(staff, 'staff.requests');
      const listed = (await db.listAllRequests({ orgUnits: ids, limit: 1000 })).map((r) => r.id).sort();
      const legacy = (await db.listAllRequests({ faculties: was(before, 'staff-002').staffFaculties, limit: 1000 })).map((r) => r.id).sort();
      assert.deepEqual(listed, legacy, 'the database filter by units gives the same requests as by faculty names');
      assert.deepEqual(await db.countRequestsByStatus({ orgUnits: ids }), await db.countRequestsByStatus({ faculties: was(before, 'staff-002').staffFaculties }));
      assert.equal(access.scopeUnits(after.get(was(before, 'staff-001').id), 'staff.requests'), null, 'all faculties = no filter');
      assert.deepEqual(access.scopeUnits(after.get(was(before, 'x-staff-none').id), 'staff.requests'), [], 'no faculties = nothing');
    });
  }

  function was(list, studentId) {
    return list.find((u) => u.studentId === studentId);
  }

  await check('rbac: the migration runs again without changing anything, and keeps the old fields', async () => {
    const { db, file, before } = await migratedCopy(root, { seedUsers: extra });
    const snapshot = fs.readFileSync(file, 'utf8');
    const again = await M.planOrgMigration({ db, appConfig: {}, branding: {}, sites: [] });
    assert.ok(M.isEmpty(again), M.describe(again).join('\n'));
    await M.applyOrgMigration(db, again);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(fs.readFileSync(file, 'utf8'), snapshot, 'the data file is byte for byte the same');
    const now = await db.listUsers({ limit: 1e6 });
    for (const b of before) {
      const u = now.find((x) => x.id === b.id);
      assert.equal(u.role, b.role);
      assert.equal(u.faculty, b.faculty);
      assert.deepEqual(u.staffFaculties, b.staffFaculties);
    }
    const units = await db.listOrgUnits();
    assert.equal(units.filter((u) => !u.parentId).length, 1, 'one university');
    assert.equal(units.filter((u) => u.kind === 'campus' && u.code === 'main').length, 1, 'one main campus');
    const keys = units.filter((u) => u.kind === 'faculty').map((u) => u.name.th.toLowerCase().replace(/\s+/g, ' ').trim());
    assert.equal(new Set(keys).size, keys.length, 'one unit per faculty, whatever the spaces or case');
    assert.deepEqual((await db.listRoles()).map((r) => r.id).sort(), P.BUILT_IN_ROLES.map((r) => r.id).sort());
  });

  await check('rbac: npm run migrate:org-rbac --dry-run writes nothing; the real run backs up first, then a second run has nothing to do', async () => {
    const { createDb } = require('../../server/db');
    const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-rbac-script-'));
    const file = path.join(tmp, 'db.json');
    await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
    useSampleConfig(path.join(tmp, 'private'));
    const env = { ...process.env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups') };
    const run = (args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'migrate-org-rbac.js'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
    const original = fs.readFileSync(file);
    const dry = run(['--dry-run']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run: nothing was written/);
    assert.match(dry.stdout, /unit\s+\+ university/);
    assert.ok(fs.readFileSync(file).equals(original), 'the data file is untouched');
    assert.ok(!fs.existsSync(path.join(tmp, 'backups')), 'no backup for a dry run');
    const real = run([]);
    assert.equal(real.status, 0, real.stderr);
    const backups = fs.readdirSync(path.join(tmp, 'backups'));
    assert.equal(backups.length, 1);
    assert.ok(fs.readFileSync(path.join(tmp, 'backups', backups[0])).equals(original), 'the backup is the data before the change');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(data.orgUnits.length >= 3 && data.users.every((u) => u.orgUnitId && Array.isArray(u.roles)));
    const second = run([]);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Nothing to do/);
    assert.equal(fs.readdirSync(path.join(tmp, 'backups')).length, 1, 'no second backup');
    const auditFile = fs.readdirSync(path.join(tmp, 'private')).find((n) => n === 'admin-audit.log');
    assert.ok(auditFile && fs.readFileSync(path.join(tmp, 'private', auditFile), 'utf8').includes('org_rbac_migrated'), 'written to the change history');
  });

  await check('rbac: the server sets up the organisation by itself at start, backing up an existing json database first', async () => {
    const { createDb } = require('../../server/db');
    const { SAMPLE_SEED } = require('../lib/fixtures');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-rbac-start-'));
    const file = path.join(tmp, 'db.json');
    await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
    const db = await createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
    assert.equal(db.createdFromSeed, false);
    const entries = [];
    const previous = process.env.SCX_BACKUP_DIR;
    process.env.SCX_BACKUP_DIR = path.join(tmp, 'backups');
    try {
      const plan = await M.migrateAtStart({ db, config: { app: {}, branding: {}, database: { adapter: 'json' }, root }, settings: { audit: (e) => entries.push(e) }, jsonFile: file });
      assert.ok(plan && plan.createUnits.length);
      assert.equal(fs.readdirSync(path.join(tmp, 'backups')).length, 1);
      assert.equal(entries[0].action, 'org_rbac_migrated');
      assert.equal(await M.migrateAtStart({ db, config: { app: {}, branding: {}, database: { adapter: 'json' }, root }, settings: { audit: (e) => entries.push(e) }, jsonFile: file }), null, 'nothing the second time');
      assert.equal(entries.length, 1);
    } finally {
      if (previous === undefined) delete process.env.SCX_BACKUP_DIR;
      else process.env.SCX_BACKUP_DIR = previous;
    }
  });

  await check('rbac: can() for every built-in role and permission, inside and outside its unit', async () => {
    const units = [
      { id: 'ou_uni', kind: 'university', parentId: null, code: 'uni', name: { en: 'U' }, active: true },
      { id: 'ou_main', kind: 'campus', parentId: 'ou_uni', code: 'main', name: { en: 'Main' }, active: true },
      { id: 'ou_fa', kind: 'faculty', parentId: 'ou_main', code: 'fa', name: { en: 'Faculty A' }, active: true },
      { id: 'ou_da', kind: 'department', parentId: 'ou_fa', code: 'da', name: { en: 'Dept A' }, active: true },
      { id: 'ou_pa', kind: 'program', parentId: 'ou_da', code: 'pa', name: { en: 'Prog A' }, active: true },
      { id: 'ou_fb', kind: 'faculty', parentId: 'ou_main', code: 'fb', name: { en: 'Faculty B' }, active: true },
      { id: 'ou_off', kind: 'faculty', parentId: 'ou_main', code: 'off', name: { en: 'Closed' }, active: false },
    ];
    const access = createAccess({});
    access.useOrg({ units, roles: P.defaultRoles({}) });
    const person = (roleId, scopeUnitId, extraFields = {}) => ({ id: `p-${roleId}`, role: roleId, orgUnitId: 'ou_fa', roles: [{ roleId, scopeUnitId }], ...extraFields });
    const at = (unitId) => ({ orgUnitId: unitId });
    for (const role of P.BUILT_IN_ROLES) {
      const perms = access.rolePermissions(role.id);
      for (const p of P.PERMISSIONS) {
        const has = perms.has(p.key);
        const inFaculty = person(role.id, 'ou_fa');
        const whole = person(role.id, 'ou_uni');
        assert.equal(access.can(inFaculty, p.key), has && !p.rootOnly, `${role.id}@faculty ${p.key}`);
        assert.equal(access.can(inFaculty, p.key, at('ou_pa')), has && !p.rootOnly, `${role.id}@faculty ${p.key} on a program inside`);
        assert.equal(access.can(inFaculty, p.key, { student: at('ou_da') }), has && !p.rootOnly, `${role.id}@faculty ${p.key} on a request inside`);
        assert.equal(access.can(inFaculty, p.key, at('ou_fb')), false, `${role.id}@faculty ${p.key} on another faculty`);
        assert.equal(access.can(inFaculty, p.key, at('ou_main')), false, `${role.id}@faculty ${p.key} above its unit`);
        assert.equal(access.can(inFaculty, p.key, at('')), false, `${role.id}@faculty ${p.key} on someone with no unit`);
        assert.equal(access.can(whole, p.key, at('ou_fb')), has, `${role.id}@university ${p.key}`);
        assert.equal(access.can({ ...whole, active: false }, p.key), false, `${role.id} turned off`);
        assert.equal(access.can(person(role.id, 'ou_off'), p.key), false, `${role.id} over a closed unit`);
        assert.equal(access.can(person(role.id, null), p.key, at('ou_fa')), false, `${role.id} over no unit covers nobody`);
        assert.equal(access.can(person(role.id, null), p.key), has && !p.rootOnly, `${role.id} over no unit still holds it`);
      }
    }
    const dept = person('staff', 'ou_da');
    assert.deepEqual(access.scopeUnits(dept, 'staff.requests').sort(), ['ou_da', 'ou_pa']);
    assert.deepEqual(access.scopeUnits(dept, 'admin.users'), []);
    assert.equal(access.scopeUnits(person('staff', 'ou_uni'), 'staff.requests'), null);
    const two = { id: 'p2', orgUnitId: 'ou_fa', roles: [{ roleId: 'teacher', scopeUnitId: 'ou_fa' }, { roleId: 'finance', scopeUnitId: 'ou_fb' }] };
    assert.deepEqual(access.permissions(two), ['requests.own', 'sign.requests', 'staff.requests']);
    assert.equal(access.can(two, 'staff.requests', at('ou_fa')), false, 'a role over one unit does not reach the other role\'s unit');
    assert.equal(access.can(two, 'staff.requests', at('ou_fb')), true);
    assert.equal(access.can(two, 'not.a.permission'), false);
    assert.equal(access.homePath(two), '/staff');
    assert.equal(P.primaryRole(['teacher', 'finance']), 'finance');
    assert.equal(P.primaryRole(['student', 'my_custom']), 'staff', 'a custom role counts as staff');
    const custom = createAccess({});
    custom.useOrg({ units, roles: [...P.defaultRoles({}), { id: 'helper', name: { en: 'H' }, permissions: ['requests.own', 'admin.users', 'nonsense'] }] });
    assert.deepEqual(custom.permissions({ orgUnitId: 'ou_uni', roles: [{ roleId: 'helper', scopeUnitId: 'ou_uni' }] }), ['requests.own', 'admin.users']);
    assert.ok(custom.grantsAdmin('helper') && !custom.grantsAdmin('registrar'));
    const lockedAdmin = createAccess({});
    lockedAdmin.useOrg({ units, roles: P.defaultRoles({}).map((r) => (r.id === 'admin' ? { ...r, permissions: [] } : r)) });
    assert.ok(lockedAdmin.can({ orgUnitId: 'ou_uni', roles: [{ roleId: 'admin', scopeUnitId: 'ou_uni' }] }, 'admin.roles'), 'the admin role always keeps its permissions');
    assert.ok(createTree(units).covers('ou_fa', 'ou_pa'));
  });

  await check('rbac: the account form makes a faculty unit only for someone allowed to manage the organisation', async () => {
    const { createRoleAssign } = require('../../server/lib/role-assign');
    const { db, access } = await migratedCopy(root);
    const roleAssign = createRoleAssign({ db, access, settings: { audit() {} }, auth: {} });
    const before = (await db.listOrgUnits()).length;
    const rootId = access.tree().rootId;
    const accountsOnly = { id: 'u-acc', active: true, orgUnitId: rootId, roles: [{ roleId: 'helper', scopeUnitId: rootId }] };
    access.useOrg({ units: await db.listOrgUnits(), roles: [...access.roles(), { id: 'helper', name: { en: 'H' }, permissions: ['requests.own', 'admin.users'] }] });
    const plain = await roleAssign.fromLegacy({ role: 'staff', faculty: 'คณะใหม่ A', staffFaculties: ['คณะใหม่ A', ENG] }, accountsOnly);
    assert.equal(plain.orgUnitId, rootId);
    assert.deepEqual(plain.roles, [{ roleId: 'staff', scopeUnitId: access.tree().byName(ENG).id }], 'an unknown faculty gives no scope');
    const none = await roleAssign.fromLegacy({ role: 'staff', faculty: '', staffFaculties: ['คณะใหม่ A'] }, accountsOnly);
    assert.deepEqual(none.roles, [{ roleId: 'staff', scopeUnitId: null }], 'only unknown faculties: covers nobody');
    assert.equal((await roleAssign.fromLegacy({ role: 'student', faculty: 'คณะใหม่ A' })).orgUnitId, rootId, 'nobody named: nothing made');
    assert.equal((await db.listOrgUnits()).length, before);
    const admin = { id: 'u-adm', active: true, orgUnitId: rootId, roles: [{ roleId: 'admin', scopeUnitId: rootId }] };
    const made = await roleAssign.fromLegacy({ role: 'teacher', faculty: 'คณะใหม่ A' }, admin);
    assert.equal((await db.listOrgUnits()).length, before + 1);
    assert.equal(access.tree().byId.get(made.orgUnitId).name.th, 'คณะใหม่ A');
    assert.deepEqual(made.roles, [{ roleId: 'teacher', scopeUnitId: made.orgUnitId }]);
  });

  await check('rbac: the larger email allowance follows what a person may do, not the name of their main role', async () => {
    const { createMailNotices } = require('../../server/lib/mail-notices');
    const units = [
      { id: 'ou_uni', kind: 'university', parentId: null, code: 'uni', name: { en: 'U' }, active: true },
      { id: 'ou_fa', kind: 'faculty', parentId: 'ou_uni', code: 'fa', name: { en: 'Faculty A' }, active: true },
    ];
    const access = createAccess({});
    access.useOrg({ units, roles: P.defaultRoles({}) });
    const sent = [];
    const mailer = { enabled: true, send: (m, opts) => sent.push(opts || {}) };
    const notices = createMailNotices({ mailer, settings: { get: () => ({ site: {} }), audit() {} }, branding: {}, access });
    const r = { reference: 'R-1', item: { title: { th: 'x' } }, student: { email: 's@example.org', name: 'S' } };
    const who = (id, role, roles, extra = {}) => ({ id, name: id, role, orgUnitId: 'ou_fa', roles, ...extra });
    const people = [
      [who('registrar', 'registrar', [{ roleId: 'registrar', scopeUnitId: 'ou_fa' }]), true],
      [who('finance', 'finance', [{ roleId: 'finance', scopeUnitId: 'ou_uni' }]), true],
      [who('admin', 'admin', [{ roleId: 'admin', scopeUnitId: 'ou_uni' }]), true],
      [who('dean', 'dean', [{ roleId: 'dean', scopeUnitId: 'ou_fa' }]), false],
      [who('was-staff', 'staff', [{ roleId: 'student', scopeUnitId: 'ou_fa' }]), false],
      [who('staff-off', 'staff', [{ roleId: 'staff', scopeUnitId: 'ou_uni' }], { active: false }), false],
    ];
    for (const [person, staff] of people) {
      sent.length = 0;
      notices.statusChanged(r, 'processing', '', person);
      assert.equal(sent[0].staff === true, staff, person.id);
    }
  });
}

async function rbacHttpChecks({ check, call, signIn }) {
  const { PROTECTED } = require('../../server/lib/permissions');
  const MAIN_ADMIN_PW = ADMIN_PW;
  const ctx = { people: {} };
  const pw = (id) => `Quiet-${Buffer.from(id).toString('hex').slice(-12)}-river-2569`;
  const asMainAdmin = () => signIn('admin', MAIN_ADMIN_PW);
  const asAdmin = () => signIn('rbac-admin', pw('rbac-admin'));

  await check('rbac: a second admin account for these checks (an admin role needs the password again)', async () => {
    await asMainAdmin();
    const body = { studentId: 'rbac-admin', email: 'rbac-admin@example.org', name: 'Rbac Admin', faculty: '', role: 'admin' };
    assert.equal((await call('POST', '/api/admin/users', { body })).data.error, 'proof_needed');
    const made = await call('POST', '/api/admin/users', { body: { ...body, password: MAIN_ADMIN_PW } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await signIn('rbac-admin', made.data.temporaryPassword);
    assert.equal((await call('POST', '/api/me/password', { body: { current: made.data.temporaryPassword, next: pw('rbac-admin') } })).status, 200);
    ctx.people['rbac-admin'] = made.data.user.id;
  });
  const adminPw = pw('rbac-admin');

  async function makePerson(id) {
    await asAdmin();
    const made = await call('POST', '/api/admin/users', { body: { studentId: id, email: `${id}@example.org`, name: `Rbac ${id}`, faculty: ENG, role: 'student' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await signIn(id, made.data.temporaryPassword);
    assert.equal((await call('POST', '/api/me/password', { body: { current: made.data.temporaryPassword, next: pw(id) } })).status, 200);
    ctx.people[id] = made.data.user.id;
    return made.data.user.id;
  }
  async function secondAdminAgrees() {
    await asMainAdmin();
    for (const item of (await call('GET', '/api/admin/confirmations')).data.items.filter((x) => x.canDecide)) {
      const said = await call('POST', `/api/admin/confirmations/${item.id}`, { body: { decision: 'confirm', password: MAIN_ADMIN_PW } });
      assert.equal(said.status, 200, JSON.stringify(said.data));
    }
  }
  const assign = async (id, roles, home) => {
    const give = async () => {
      await asAdmin();
      return call('POST', `/api/admin/users/${ctx.people[id]}/roles`, { body: { orgUnitId: home || ctx.eng, roles, password: adminPw } });
    };
    const answer = await give();
    if (answer.data.error !== 'second_admin_needed') return answer;
    await secondAdminAgrees();
    return give();
  };

  await check('rbac: the back office lists units, roles and the permission registry', async () => {
    await asAdmin();
    const org = (await call('GET', '/api/admin/org-units')).data;
    ctx.root = org.rootId;
    ctx.eng = org.units.find((u) => u.kind === 'faculty' && u.name.th === ENG).id;
    ctx.bus = org.units.find((u) => u.kind === 'faculty' && u.name.th === BUS).id;
    assert.ok(ctx.root && ctx.eng && ctx.bus);
    const roles = (await call('GET', '/api/admin/roles')).data.roles;
    assert.deepEqual(roles.map((r) => r.id).sort(), ['admin', 'dean', 'department_head', 'finance', 'registrar', 'staff', 'student', 'teacher']);
    assert.ok(roles.find((r) => r.id === 'admin').locked);
    const reg = (await call('GET', '/api/admin/permissions')).data.permissions;
    assert.ok(['admin.roles', 'admin.org', 'staff.requests', 'sign.requests'].every((k) => reg.some((p) => p.key === k)));
    assert.equal(reg.find((p) => p.key === 'sign.requests').feature, 'signatures');
    assert.equal(reg.find((p) => p.key === 'site.edit').feature, 'website');
    for (const who of [['64000001', 'scholaryx-demo'], ['staff-001', 'scholaryx-staff'], ['teacher-001', 'scholaryx-teacher']]) {
      await signIn(...who);
      for (const url of ['/api/admin/org-units', '/api/admin/roles', '/api/admin/permissions']) assert.equal((await call('GET', url)).status, 403, `${who[0]} ${url}`);
      assert.equal((await call('POST', '/api/admin/roles', { body: { id: 'sneaky', name: { en: 'x' }, permissions: ['admin.roles'], password: who[1] } })).status, 403);
      assert.equal((await call('POST', `/api/admin/users/${ctx.people.none || 'x'}/roles`, { body: { orgUnitId: ctx.root, roles: [], password: who[1] } })).status, 403);
    }
  });

  await check('rbac: giving roles needs the password again, is refused for oneself, and is in the change history', async () => {
    await makePerson('rbac-one');
    await asAdmin();
    const url = `/api/admin/users/${ctx.people['rbac-one']}/roles`;
    const body = { orgUnitId: ctx.eng, roles: [{ roleId: 'teacher', scopeUnitId: ctx.eng }] };
    assert.equal((await call('POST', url, { body })).data.error, 'proof_needed');
    assert.equal((await call('POST', url, { body: { ...body, password: 'not-the-password' } })).data.error, 'wrong_password');
    assert.equal((await call('POST', url, { body: { ...body, roles: [{ roleId: 'ghost', scopeUnitId: ctx.eng }], password: adminPw } })).data.error, 'invalid_fields');
    assert.equal((await call('POST', url, { body: { ...body, orgUnitId: 'ou_nothing', password: adminPw } })).data.error, 'invalid_fields');
    const ok = await call('POST', url, { body: { ...body, password: adminPw } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.user.role, 'teacher');
    const me = (await call('GET', '/api/me')).data.user;
    assert.equal((await call('POST', `/api/admin/users/${me.id}/roles`, { body: { orgUnitId: ctx.root, roles: [{ roleId: 'admin', scopeUnitId: ctx.root }], password: adminPw } })).data.error, 'cannot_change_self');
    const audit = (await call('GET', '/api/admin/audit')).data.entries;
    assert.ok(audit.some((e) => e.action === 'user_roles_changed' && e.name.includes('rbac-one')));
    await signIn('rbac-one', pw('rbac-one'));
    assert.equal((await call('GET', '/api/me')).data.home, '/teacher');
  });

  await check('rbac: each built-in role over one faculty works there only; announcements, pages and administration need the whole university', async () => {
    await asAdmin();
    for (const id of ['department_head', 'dean', 'registrar', 'finance']) {
      const r = await call('POST', `/api/admin/roles/${id}`, { body: { requireTwoFactor: false, password: adminPw } });
      assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.data)}`);
    }
    await signIn('64000001', 'scholaryx-demo');
    const mine = (await call('GET', '/api/requests')).data.requests;
    const engRequest = mine.find((r) => r.status !== 'cancelled') || mine[0];
    const items = (await call('GET', '/api/items?kind=issued')).data.items;
    await makePerson('rbac-bus-student');
    await assign('rbac-bus-student', [{ roleId: 'student', scopeUnitId: ctx.bus }], ctx.bus);
    await signIn('rbac-bus-student', pw('rbac-bus-student'));
    let busRequest = null;
    for (const item of items) {
      const r = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } });
      if (r.status === 201) {
        busRequest = r.data.request;
        break;
      }
    }
    assert.ok(engRequest && busRequest);
    await makePerson('rbac-holder');
    const roles = (await (async () => {
      await asAdmin();
      return (await call('GET', '/api/admin/roles')).data.roles;
    })());
    for (const role of roles) {
      for (const [where, scope] of [['faculty', ctx.eng], ['university', ctx.root]]) {
        const set = await assign('rbac-holder', [{ roleId: role.id, scopeUnitId: scope }]);
        assert.equal(set.status, 200, `${role.id}: ${JSON.stringify(set.data)}`);
        const waiting = new Set((set.data.waiting || []).flatMap((w) => w.rights));
        assert.ok([...waiting].every((p) => PROTECTED.has(p)), `${role.id}: only protected rights wait for a confirmation`);
        await signIn('rbac-holder', pw('rbac-holder'));
        const me = (await call('GET', '/api/me')).data;
        const first = (set.data.grant && set.data.grant.first) || [];
        if (first.length) assert.ok(first.every((p) => waiting.has(p) && !me.permissions.includes(p)), `${role.id}: ${first.join(', ')} nobody has held waits for the server`);
        const paused = (p) => Boolean(me.hold) && PROTECTED.has(p);
        const has = (p) => role.permissions.includes(p) && !waiting.has(p) && !paused(p) && (where === 'university' || !['staff.content', 'site.edit', 'admin.settings', 'admin.users', 'admin.audit', 'admin.roles', 'admin.org', 'docgen.manage', 'system.mode', 'admin.health', 'admin.backups', 'stats.manage'].includes(p));
        const label = `${role.id}@${where}`;
        assert.deepEqual(me.permissions.sort(), role.permissions.filter(has).sort(), `${label} permissions`);
        const expectStatus = async (url, allowed, { denied = 403, method = 'GET', body } = {}) => {
          const res = await call(method, url, body === undefined ? {} : { body });
          if (allowed) assert.ok(res.status < 300, `${label} ${url}: ${res.status} ${JSON.stringify(res.data).slice(0, 120)}`);
          else assert.equal(res.status, denied, `${label} ${url}: ${res.status}`);
          return res;
        };
        const list = await expectStatus('/api/staff/requests?status=', has('staff.requests'));
        if (has('staff.requests')) {
          const listed = list.data.requests.map((r) => r.id);
          assert.equal(listed.includes(busRequest.id), where === 'university', `${label} sees the other faculty only over the university`);
          await expectStatus(`/api/staff/requests/${engRequest.id}`, true);
          await expectStatus(`/api/staff/requests/${busRequest.id}`, where === 'university', { denied: 404 });
        } else {
          await expectStatus(`/api/staff/requests/${busRequest.id}`, false);
        }
        await expectStatus('/api/staff/announcements', has('staff.content') || has('announcements.post'));
        await expectStatus('/api/teacher/requests', has('sign.requests'));
        await expectStatus('/api/site/faculties', has('faculty.site'));
        await expectStatus('/api/site', has('site.edit'));
        await expectStatus('/api/admin/users', has('admin.users'));
        await expectStatus('/api/admin/settings', has('admin.settings'));
        await expectStatus('/api/admin/audit', has('admin.audit'));
        await expectStatus('/api/admin/roles', has('admin.roles') || has('admin.users'));
        const home = has('admin.settings') ? '/console' : (has('staff.requests') || has('staff.content')) ? '/staff' : has('sign.requests') ? '/teacher' : '/home';
        assert.equal(me.home, home, `${label} home`);
      }
    }
    await assign('rbac-holder', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
  });

  await check('rbac: a role over a department covers that department only, closing a unit takes its roles away, and moving needs the password', async () => {
    await asAdmin();
    const made = await call('POST', '/api/admin/org-units', { body: { kind: 'department', parentId: ctx.eng, code: 'rbac-cpe', name: { en: 'Computer Engineering', th: 'วิศวกรรมคอมพิวเตอร์' } } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    ctx.dept = made.data.unit.id;
    assert.equal((await call('POST', '/api/admin/org-units', { body: { kind: 'department', parentId: ctx.root, code: 'rbac-bad', name: { en: 'x' } } })).data.fields.parentId, 'invalid', 'a department belongs to a faculty');
    assert.equal((await call('POST', '/api/admin/org-units', { body: { kind: 'department', parentId: ctx.eng, code: 'rbac-cpe', name: { en: 'x' } } })).data.error, 'code_taken');
    assert.equal((await call('POST', '/api/admin/org-units', { body: { kind: 'university', code: 'rbac-uni', name: { en: 'x' } } })).data.fields.kind, 'one_university');
    await makePerson('rbac-dept-student');
    await assign('rbac-dept-student', [{ roleId: 'student', scopeUnitId: ctx.dept }], ctx.dept);
    await makePerson('rbac-dept-staff');
    await assign('rbac-dept-staff', [{ roleId: 'staff', scopeUnitId: ctx.dept }], ctx.dept);
    await signIn('rbac-dept-student', pw('rbac-dept-student'));
    const items = (await call('GET', '/api/items?kind=issued')).data.items;
    let deptRequest = null;
    for (const item of items) {
      const r = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: item.id } });
      if (r.status === 201) {
        deptRequest = r.data.request;
        break;
      }
    }
    await signIn('rbac-dept-staff', pw('rbac-dept-staff'));
    const list = (await call('GET', '/api/staff/requests?status=')).data.requests;
    assert.deepEqual(list.map((r) => r.id), [deptRequest.id], 'only the department\'s request');
    assert.equal((await call('GET', `/api/staff/requests/${deptRequest.id}`)).status, 200);
    await signIn('staff-002', 'scholaryx-staff2');
    assert.ok((await call('GET', '/api/staff/requests?status=')).data.requests.some((r) => r.id === deptRequest.id), 'faculty staff cover its departments');
    await asAdmin();
    const url = `/api/admin/org-units/${ctx.dept}`;
    assert.equal((await call('POST', url, { body: { parentId: ctx.bus } })).data.error, 'proof_needed', 'moving needs the password');
    assert.equal((await call('POST', url, { body: { active: false } })).data.error, 'proof_needed', 'closing needs the password');
    assert.equal((await call('POST', url, { body: { name: { en: 'Computer Engineering', th: 'วิศวกรรมคอมพิวเตอร์ (ใหม่)' } } })).data.error, 'proof_needed', 'renaming too (names link faculty websites)');
    assert.equal((await call('POST', url, { body: { sort: 4 } })).status, 200, 'only the order needs nothing more');
    assert.equal((await call('POST', url, { body: { active: false, password: adminPw } })).status, 200);
    await signIn('rbac-dept-staff', pw('rbac-dept-staff'));
    assert.equal((await call('GET', '/api/staff/requests')).status, 403, 'a role over a closed unit gives nothing');
    await asAdmin();
    assert.equal((await call('POST', url, { body: { active: true, parentId: ctx.bus, password: adminPw } })).status, 200);
    await signIn('staff-002', 'scholaryx-staff2');
    assert.equal((await call('GET', `/api/staff/requests/${deptRequest.id}`)).status, 404, 'moved out of Engineering: out of scope, answered as not found');
    await asAdmin();
    assert.equal((await call('DELETE', url, { body: { password: adminPw } })).data.error, 'in_use', 'a unit people belong to cannot be deleted');
    assert.equal((await call('POST', `/api/admin/org-units/${ctx.root}`, { body: { active: false, password: adminPw } })).data.fields.active, 'root');
    const spare = (await call('POST', '/api/admin/org-units', { body: { kind: 'program', parentId: ctx.dept, code: 'rbac-prog', name: { en: 'Spare' } } })).data.unit.id;
    assert.equal((await call('DELETE', `/api/admin/org-units/${spare}`, { body: {} })).data.error, 'proof_needed');
    assert.equal((await call('DELETE', `/api/admin/org-units/${spare}`, { body: { password: adminPw } })).status, 200);
    const actions = new Set((await call('GET', '/api/admin/audit')).data.entries.map((e) => e.action));
    for (const a of ['org_unit_created', 'org_unit_updated', 'org_unit_deleted', 'role_updated']) assert.ok(actions.has(a), a);
  });

  await check('rbac: custom roles; admin rights only from someone allowed to manage roles; the admin role is locked; never zero working admins', async () => {
    await asAdmin();
    const create = (body) => call('POST', '/api/admin/roles', { body: { password: adminPw, ...body } });
    assert.equal((await create({ id: 'Bad Id', name: { en: 'x' }, permissions: [] })).data.fields.id, 'invalid');
    assert.equal((await create({ id: 'x_role', name: { en: 'x' }, permissions: ['admin.everything'] })).data.fields.permissions, 'invalid');
    assert.equal((await call('POST', '/api/admin/roles', { body: { id: 'acct_manager', name: { en: 'Account manager' }, permissions: ['admin.users'] } })).data.error, 'proof_needed');
    assert.equal((await create({ id: 'acct_manager', name: { en: 'Account manager', th: 'ผู้จัดการบัญชี' }, permissions: ['requests.own', 'admin.users'] })).status, 201);
    assert.equal((await create({ id: 'acct_manager', name: { en: 'Again' }, permissions: [] })).data.fields.id, 'taken');
    assert.equal((await create({ id: 'super_admin', name: { en: 'Role manager' }, permissions: ['requests.own', 'admin.users', 'admin.roles'] })).status, 201);
    assert.equal((await call('POST', '/api/admin/roles/admin', { body: { permissions: ['requests.own'], password: adminPw } })).data.error, 'role_locked');
    assert.equal((await call('DELETE', '/api/admin/roles/staff', { body: { password: adminPw } })).data.error, 'built_in');

    await makePerson('rbac-manager');
    await makePerson('rbac-plain');
    assert.equal((await assign('rbac-manager', [{ roleId: 'acct_manager', scopeUnitId: ctx.root }])).status, 200);
    await signIn('rbac-manager', pw('rbac-manager'));
    const me = (await call('GET', '/api/me')).data;
    assert.ok(me.permissions.includes('admin.users') && !me.permissions.includes('admin.roles'));
    const target = ctx.people['rbac-plain'];
    const give = (roles, password = pw('rbac-manager')) => call('POST', `/api/admin/users/${target}/roles`, { body: { orgUnitId: ctx.eng, roles, password } });
    assert.equal((await give([{ roleId: 'admin', scopeUnitId: ctx.root }])).data.error, 'admin_roles_only');
    assert.equal((await give([{ roleId: 'super_admin', scopeUnitId: ctx.root }])).data.error, 'admin_roles_only', 'a custom role with admin rights counts too');
    assert.equal((await call('POST', '/api/admin/users', { body: { studentId: 'rbac-sneak', email: 'sneak@example.org', name: 'Sneak', role: 'admin', password: pw('rbac-manager') } })).data.error, 'admin_roles_only');
    assert.equal((await give([{ roleId: 'staff', scopeUnitId: ctx.eng }])).status, 200, 'other roles are fine');
    assert.equal((await give([{ roleId: 'finance', scopeUnitId: ctx.eng }])).data.error, 'cannot_grant_unheld', 'the Finance role carries the protected fee rights, which an account manager cannot hand out');
    assert.equal((await give([{ roleId: 'registrar', scopeUnitId: ctx.eng }])).data.error, 'cannot_grant_unheld', 'the Registrar role carries student record rights, which an account manager cannot hand out');
    await asAdmin();
    assert.equal((await assign('rbac-one', [{ roleId: 'registrar', scopeUnitId: ctx.eng }])).status, 200, 'an admin still gives the Registrar role');
    assert.equal((await assign('rbac-one', [{ roleId: 'finance', scopeUnitId: ctx.eng }])).status, 200);
    await signIn('rbac-manager', pw('rbac-manager'));
    assert.equal((await call('POST', '/api/admin/roles', { body: { id: 'nope', name: { en: 'x' }, permissions: [], password: pw('rbac-manager') } })).status, 403);
    const adminId = (await call('GET', '/api/admin/users?q=admin')).data.users.find((u) => u.studentId === 'admin').id;
    assert.equal((await call('POST', `/api/admin/users/${adminId}/roles`, { body: { orgUnitId: ctx.root, roles: [], password: pw('rbac-manager') } })).data.error, 'admin_roles_only', 'nor take admin rights away');
    assert.equal((await call('POST', `/api/admin/users/${adminId}/password`, { body: {} })).data.error, 'admin_roles_only', 'nor reset the password of an admin (it would show it to them)');
    assert.equal((await call('POST', `/api/admin/users/${adminId}`, { body: { email: 'mine@example.org' } })).data.error, 'admin_roles_only', 'nor change the email of an admin');
    assert.equal((await call('POST', `/api/admin/users/${adminId}`, { body: { active: false } })).data.error, 'admin_roles_only', 'nor turn an admin off');
    assert.equal((await call('POST', `/api/admin/users/${adminId}/2fa/reset`, { body: {} })).data.error, 'admin_roles_only', 'nor reset two-step sign-in of an admin');
    assert.equal((await call('POST', `/api/admin/users/${target}`, { body: { name: 'Rbac rbac-one' } })).status, 200, 'other accounts are fine');

    await asAdmin();
    await makePerson('rbac-roles');
    assert.equal((await assign('rbac-roles', [{ roleId: 'super_admin', scopeUnitId: ctx.root }])).status, 200);
    await signIn('rbac-roles', pw('rbac-roles'));
    const helperRoles = (roles) => call('POST', `/api/admin/users/${ctx.people['rbac-admin']}/roles`, { body: { orgUnitId: ctx.root, roles, password: pw('rbac-roles') } });
    assert.equal((await helperRoles([{ roleId: 'student', scopeUnitId: ctx.root }])).data.error, 'cannot_manage_unheld', 'a role manager without every admin right cannot take an admin\'s role');
    assert.equal((await call('POST', `/api/admin/users/${adminId}/password`, { body: { password: pw('rbac-roles') } })).data.error, 'cannot_manage_unheld', 'nor reset the password of an admin');
    await asMainAdmin();
    const demote = { orgUnitId: ctx.root, roles: [{ roleId: 'student', scopeUnitId: ctx.root }], password: MAIN_ADMIN_PW };
    assert.equal((await call('POST', `/api/admin/users/${ctx.people['rbac-admin']}/roles`, { body: demote })).status, 200, 'another admin is left, so this one may go');
    const admins = (await call('GET', '/api/admin/users?roleId=admin')).data.users.filter((u) => u.active);
    assert.deepEqual(admins.map((u) => u.studentId), ['admin'], 'one working admin left');
    const keep = { orgUnitId: ctx.root, roles: [{ roleId: 'staff', scopeUnitId: ctx.root }] };
    assert.equal((await call('POST', `/api/admin/users/${adminId}/roles`, { body: { ...keep, password: MAIN_ADMIN_PW } })).data.error, 'cannot_change_self', 'the only working admin cannot step down');
    await signIn('rbac-roles', pw('rbac-roles'));
    const last = await call('POST', `/api/admin/users/${adminId}/roles`, { body: { ...keep, password: pw('rbac-roles') } });
    assert.equal(last.data.error, 'cannot_manage_unheld', 'the only working admin keeps the role');
    assert.equal((await call('POST', `/api/admin/users/${adminId}`, { body: { active: false } })).data.error, 'cannot_manage_unheld', 'nor is turned off');
    assert.equal((await helperRoles([{ roleId: 'admin', scopeUnitId: ctx.root }])).data.error, 'cannot_grant_unheld', 'a role manager without every admin right cannot hand out the admin role');
    assert.equal((await call('POST', '/api/admin/roles/super_admin', { body: { permissions: ['requests.own', 'admin.users', 'admin.roles', 'admin.settings'], password: pw('rbac-roles') } })).data.error, 'cannot_grant_unheld', 'nor add an admin right it lacks to its own role');
    await signIn('admin', 'scholaryx-admin');
    assert.equal((await call('POST', `/api/admin/users/${ctx.people['rbac-admin']}/roles`, { body: { orgUnitId: ctx.root, roles: [{ roleId: 'admin', scopeUnitId: ctx.root }], password: 'scholaryx-admin' } })).status, 200);
    await asAdmin();
    assert.equal((await call('DELETE', '/api/admin/roles/acct_manager', { body: { password: adminPw } })).data.error, 'in_use');
    await assign('rbac-manager', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    assert.equal((await call('DELETE', '/api/admin/roles/acct_manager', { body: { password: adminPw } })).status, 200);
    await assign('rbac-roles', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    await assign('rbac-one', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    const actions = new Set((await call('GET', '/api/admin/audit')).data.entries.map((e) => e.action));
    for (const a of ['role_created', 'role_deleted', 'user_roles_changed']) assert.ok(actions.has(a), a);
  });

  await check('rbac: a privileged role on a new account needs the password again; a student or teacher does not', async () => {
    await asAdmin();
    const staff = await call('POST', '/api/admin/users', { body: { studentId: 'rbac-new-staff', email: 'new.staff@example.org', name: 'New Staff', faculty: BUS, role: 'staff', staffFaculties: [BUS] } });
    assert.equal(staff.data.error, 'proof_needed');
    const made = await call('POST', '/api/admin/users', { body: { studentId: 'rbac-new-staff', email: 'new.staff@example.org', name: 'New Staff', faculty: BUS, role: 'staff', staffFaculties: [BUS], password: adminPw } });
    assert.equal(made.status, 201);
    assert.deepEqual(made.data.user.roles, [{ roleId: 'staff', scopeUnitId: ctx.bus }]);
    assert.equal(made.data.user.orgUnitId, ctx.bus);
  });

  const accountOf = async (id) => (await call('GET', `/api/admin/users?q=${encodeURIComponent(id)}`)).data.users.find((u) => u.studentId === id);
  const edit = (id, body) => call('POST', `/api/admin/users/${ctx.people[id]}`, { body });
  const sorted = (list) => [...list].sort((a, b) => `${a.roleId}|${a.scopeUnitId}`.localeCompare(`${b.roleId}|${b.scopeUnitId}`));

  await check('rbac: the account form refuses to change roles, scopes or faculty of an account given roles it cannot show', async () => {
    await makePerson('rbac-mixed');
    const mixed = [{ roleId: 'staff', scopeUnitId: ctx.eng }, { roleId: 'dean', scopeUnitId: ctx.bus }];
    assert.equal((await assign('rbac-mixed', mixed)).status, 200);
    const shown = await accountOf('rbac-mixed');
    assert.equal(shown.role, 'staff');
    assert.deepEqual(shown.staffFaculties, [ENG]);
    const scope = await edit('rbac-mixed', { role: 'staff', allFaculties: false, staffFaculties: [BUS], password: adminPw });
    assert.equal(scope.status, 409, JSON.stringify(scope.data));
    assert.equal(scope.data.error, 'roles_not_legacy');
    assert.equal((await edit('rbac-mixed', { faculty: BUS })).data.error, 'roles_not_legacy', 'nor moves it to another faculty');
    assert.equal((await edit('rbac-mixed', { role: 'teacher', password: adminPw, confirmSameName: true })).data.error, 'roles_not_legacy');
    const same = await edit('rbac-mixed', { name: 'Rbac mixed', email: 'rbac-mixed@example.org', faculty: ENG, role: 'staff', allFaculties: false, staffFaculties: [ENG] });
    assert.equal(same.status, 200, `the form saved as it was shown still works: ${JSON.stringify(same.data)}`);
    const after = await accountOf('rbac-mixed');
    assert.deepEqual(sorted(after.roles), sorted(mixed), 'both roles kept');
    assert.equal(after.orgUnitId, ctx.eng);

    const role = await call('POST', '/api/admin/roles', { body: { id: 'rbac_librarian', name: { en: 'Librarian', th: 'บรรณารักษ์' }, permissions: ['requests.own', 'staff.requests'], password: adminPw } });
    assert.equal(role.status, 201, JSON.stringify(role.data));
    await makePerson('rbac-librarian');
    assert.equal((await assign('rbac-librarian', [{ roleId: 'rbac_librarian', scopeUnitId: ctx.eng }])).status, 200);
    assert.equal((await accountOf('rbac-librarian')).role, 'staff', 'a custom role is shown as staff');
    await asAdmin();
    assert.equal((await edit('rbac-librarian', { role: 'staff', allFaculties: true, password: adminPw })).data.error, 'roles_not_legacy', 'never turned into the full staff role');
    assert.deepEqual((await accountOf('rbac-librarian')).roles, [{ roleId: 'rbac_librarian', scopeUnitId: ctx.eng }]);
    await assign('rbac-librarian', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    await assign('rbac-mixed', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    assert.equal((await call('DELETE', '/api/admin/roles/rbac_librarian', { body: { password: adminPw } })).status, 200);
  });

  await check('rbac: a custom role with only the content permission opens Staff with the content tabs and nothing of the requests, and the requests routes stay refused', async () => {
    await asAdmin();
    const role = await call('POST', '/api/admin/roles', { body: { id: 'rbac_editor', name: { en: 'Content editor' }, permissions: ['requests.own', 'staff.content'], password: adminPw } });
    assert.equal(role.status, 201, JSON.stringify(role.data));
    await makePerson('rbac-editor');
    assert.equal((await assign('rbac-editor', [{ roleId: 'rbac_editor', scopeUnitId: ctx.root }], ctx.root)).status, 200);
    await signIn('rbac-editor', pw('rbac-editor'));
    const me = (await call('GET', '/api/me')).data;
    assert.ok(me.permissions.includes('staff.content') && !me.permissions.includes('staff.requests'));
    assert.equal(me.home, '/staff');
    assert.equal(me.staffFaculties, undefined, 'no request data in the profile');
    assert.equal((await call('GET', '/staff')).status, 200, 'the page opens');
    const { menuFor } = await import(pathToFileURL(path.join(__dirname, '..', '..', 'public', 'js', 'core', 'menus.js')).href);
    const hrefs = (on) => menuFor(me, { featureOn: (k) => (Array.isArray(k) ? k : [k]).some((x) => on.includes(x)) }).items.map((i) => i.href);
    const all = ['requests', 'announcements', 'documents'];
    assert.deepEqual(hrefs(all).filter((h) => h.startsWith('/staff')), ['/staff#news', '/staff#items'], 'content tabs only, no requests item');
    assert.ok(!hrefs(['requests']).includes('/staff#news') && hrefs(['requests']).includes('/staff#items'));
    assert.equal((await call('GET', '/api/staff/announcements')).status, 200);
    assert.equal((await call('GET', '/api/staff/items')).status, 200);
    for (const [method, url] of [['GET', '/api/staff/requests?status='], ['GET', '/api/staff/requests.csv'], ['GET', '/api/staff/requests/none'], ['POST', '/api/staff/requests/none/status']]) {
      assert.equal((await call(method, url, method === 'POST' ? { body: { status: 'processing' } } : {})).status, 403, `${method} ${url}`);
    }
    await asAdmin();
    const off = await call('POST', '/api/admin/features', { body: { changes: { announcements: false, documents: false, requests: false }, password: adminPw } });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    try {
      await signIn('rbac-editor', pw('rbac-editor'));
      const nothing = (await call('GET', '/api/me')).data;
      assert.ok(!nothing.permissions.includes('staff.content'));
      assert.notEqual((await call('GET', '/staff')).status, 200, 'nothing to manage: the page is not offered');
      assert.ok(!hrefs([]).some((h) => h.startsWith('/staff')));
    } finally {
      await asAdmin();
      const on = await call('POST', '/api/admin/features', { body: { changes: { announcements: true, documents: true, requests: true }, password: adminPw } });
      assert.equal(on.status, 200, JSON.stringify(on.data));
    }
    await assign('rbac-editor', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    assert.equal((await call('DELETE', '/api/admin/roles/rbac_editor', { body: { password: adminPw } })).status, 200);
  });

  await check('rbac: moving an account to another faculty on the form moves its student or teacher role along; a staff scope stays as chosen', async () => {
    await makePerson('rbac-mover');
    await asAdmin();
    assert.equal((await edit('rbac-mover', { faculty: BUS })).data.error, 'proof_needed', 'a move changes who may see the account');
    const moved = await edit('rbac-mover', { faculty: BUS, password: adminPw });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    assert.equal(moved.data.user.orgUnitId, ctx.bus);
    assert.deepEqual(moved.data.user.roles, [{ roleId: 'student', scopeUnitId: ctx.bus }]);
    assert.equal((await edit('rbac-mover', { role: 'teacher', confirmSameName: true, password: adminPw })).status, 200);
    const back = await edit('rbac-mover', { faculty: ENG, password: adminPw });
    assert.equal(back.status, 200, JSON.stringify(back.data));
    assert.equal(back.data.user.orgUnitId, ctx.eng);
    assert.deepEqual(back.data.user.roles, [{ roleId: 'teacher', scopeUnitId: ctx.eng }]);
    assert.equal((await edit('rbac-mover', { role: 'staff', allFaculties: false, staffFaculties: [ENG], password: adminPw })).status, 200);
    const staff = await edit('rbac-mover', { faculty: BUS, password: adminPw });
    assert.equal(staff.data.user.orgUnitId, ctx.bus);
    assert.deepEqual(staff.data.user.roles, [{ roleId: 'staff', scopeUnitId: ctx.eng }]);
    assert.equal((await edit('rbac-mover', { role: 'student', faculty: ENG, password: adminPw })).status, 200);
  });

  await check('rbac: only someone allowed to manage the organisation adds faculties through the account form, and never for a refused account', async () => {
    await asAdmin();
    const units = async () => (await call('GET', '/api/admin/org-units')).data.units.map((u) => u.id).sort();
    const before = await units();
    const made = await call('POST', '/api/admin/roles', { body: { id: 'rbac_accounts', name: { en: 'Accounts only' }, permissions: ['requests.own', 'admin.users'], password: adminPw } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    await makePerson('rbac-accounts');
    assert.equal((await assign('rbac-accounts', [{ roleId: 'rbac_accounts', scopeUnitId: ctx.root }])).status, 200);
    await signIn('rbac-accounts', pw('rbac-accounts'));
    const NEW = 'คณะที่ยังไม่มีในโครงสร้าง';
    const created = await call('POST', '/api/admin/users', { body: { studentId: 'rbac-newfac', email: 'rbac-newfac@example.org', name: 'Rbac newfac', faculty: NEW, role: 'student' } });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.user.faculty, NEW, 'the faculty text is kept');
    assert.equal(created.data.user.orgUnitId, ctx.root);
    assert.deepEqual(created.data.user.roles, [{ roleId: 'student', scopeUnitId: ctx.root }]);
    ctx.people['rbac-newfac'] = created.data.user.id;
    assert.equal((await edit('rbac-newfac', { faculty: `${NEW} 2`, password: pw('rbac-accounts') })).status, 200);
    await asAdmin();
    assert.deepEqual(await units(), before, 'no unit made by someone without admin.org');
    const taken = await call('POST', '/api/admin/users', { body: { studentId: 'rbac-newfac', email: 'other-newfac@example.org', name: 'Rbac again', faculty: `${NEW} 3`, role: 'student' } });
    assert.equal(taken.data.error, 'student_id_taken');
    const email = await call('POST', '/api/admin/users', { body: { studentId: 'rbac-newfac2', email: 'rbac-newfac@example.org', name: 'Rbac again', faculty: `${NEW} 4`, role: 'student' } });
    assert.equal(email.data.error, 'email_taken');
    assert.equal((await edit('rbac-newfac', { email: 'rbac-admin@example.org', faculty: `${NEW} 5` })).data.error, 'email_taken');
    assert.deepEqual(await units(), before, 'no unit left behind by a refused account');
    await assign('rbac-accounts', [{ roleId: 'student', scopeUnitId: ctx.eng }]);
    assert.equal((await call('DELETE', '/api/admin/roles/rbac_accounts', { body: { password: adminPw } })).status, 200);
  });
}

module.exports = { rbacUnitChecks, rbacHttpChecks, legacyAccess };
