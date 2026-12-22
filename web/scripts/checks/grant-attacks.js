'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const REC = ['requests.own', 'records.view', 'records.manage', 'records.approve'];
const LONG_TH = 'คณะวิศวกรรมศาสตร์และเทคโนโลยีอุตสาหกรรมเพื่อการพัฒนาท้องถิ่นอย่างยั่งยืน';

async function world(root, { latched = true } = {}) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const grants = require('../../server/lib/grants');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grant-attacks-'));
  const raw = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
  const hooks = { beforeCreate: null, beforeUpdate: null };
  const db = new Proxy(raw, {
    get(target, key) {
      if (key === 'createUser') {
        return async (u) => {
          if (hooks.beforeCreate) await hooks.beforeCreate(u);
          return target.createUser(u);
        };
      }
      if (key === 'updateUser') {
        return async (id, patch) => {
          if (hooks.beforeUpdate) await hooks.beforeUpdate(id, patch);
          return target.updateUser(id, patch);
        };
      }
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  let top = (await db.listOrgUnits()).find((x) => x.kind === 'university' && !x.parentId);
  if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
  if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
  const unit = (kind, parentId, code, th = code) => db.createOrgUnit({ id: newUnitId(), kind, parentId, code, name: { en: code, th }, subtype: kind === 'faculty' ? 'faculty' : '', siteCode: '', active: true, sort: 1 });
  const units = {};
  units.top = top;
  units.campus = await unit('campus', top.id, 'ga-campus');
  units.facA = await unit('faculty', units.campus.id, 'ga-fac-a', 'คณะเอ');
  units.facB = await unit('faculty', units.campus.id, 'ga-fac-b');
  units.deptA = await unit('department', units.facA.id, 'ga-dept-a');
  units.campus2 = await unit('campus', top.id, 'ga-campus2');
  for (const [id, permissions] of [['ga_rec', REC], ['ga_inc', ['records.income']], ['ga_plain', ['requests.own']]]) {
    await db.createRole({ id, name: { en: id, th: id }, permissions, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  }
  let overrides = latched ? { protectedRights: { everHeld: Object.fromEntries([...P.PROTECTED].map((k) => [k, new Date().toISOString()])) } } : {};
  const settings = {
    audit() {}, get: () => overrides, getOverrides: () => JSON.parse(JSON.stringify(overrides)), saveOverrides: (o) => { overrides = o; }, privateDir: tmp,
  };
  const access = createAccess({});
  await access.reload(db);
  const engine = createEngine({ db, access, settings, log: { warn() {}, log() {} } });
  const ctx = { db, settings, access, workflow: engine, mail: null };
  const flow = grants.attach(ctx);
  let n = 0;
  const at = (roleId, u) => ({ roleId, scopeUnitId: u === null ? null : u.id });
  async function person(label, roles, home = units.deptA) {
    n += 1;
    const made = await raw.createUser({ studentId: `ga${n}`, email: `ga${n}@example.org`, name: label, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: home.id, roles });
    return made.id;
  }
  async function confirm(id) {
    await access.reload(db);
    const u = await db.findUserById(id);
    const confirmed = [];
    for (const a of u.roles || []) {
      for (const right of access.rolePermissions(a.roleId)) {
        if (!P.PROTECTED.has(right)) continue;
        const token = typeof access.tokenOf === 'function' ? access.tokenOf(a.roleId, right) : '';
        confirmed.push({ roleId: a.roleId, scopeUnitId: a.scopeUnitId, right, token, how: 'server', by: 'system', caseId: '', at: new Date().toISOString() });
      }
    }
    await raw.updateUser(id, { confirmed });
  }
  const admin = await person('Admin', [at('admin', top)], top);
  const keeper = await person('Keeper', [at('ga_rec', top)], top);
  await confirm(keeper);
  const user = (id) => db.findUserById(id);
  async function give(actor, list) {
    const session = flow.session(await user(actor));
    for (const [id, roles] of list) {
      const fresh = await user(id);
      const planned = await session.plan(fresh, roles);
      const out = await db.updateUser(id, { roles, withheld: planned.withheld });
      await session.add(planned, out);
    }
    return session.finish();
  }
  async function can(id, right, u) {
    await access.reload(db);
    return access.can(await user(id), right, { unitId: u.id });
  }
  async function approve(who, caseId) {
    const c = await db.getCase(caseId);
    return engine.decide(caseId, await user(who), { action: 'approve', version: c.version, note: '' }, { proven: true });
  }
  async function casesOf() {
    return db.listCases({ type: grants.TYPE, limit: 5000 });
  }
  const unitNow = async (id) => (await db.listOrgUnits()).find((x) => x.id === id);
  return {
    db, raw, hooks, unit, access, engine, flow, settings, units, at, person, confirm, admin, keeper, give, can, approve, casesOf, unitNow, user, ctx,
    latch: () => ((overrides.protectedRights || {}).everHeld || {}),
    stop: () => fs.rmSync(tmp, { recursive: true, force: true }),
  };
}

async function inWorld(root, fn, opts) {
  const w = await world(root, opts);
  try {
    await fn(w);
  } finally {
    w.stop();
  }
}

async function grantAttackChecks({ check, root }) {
  await check('grant attacks 1: a puppet turned off while its role gains a record right reads nothing after it is turned on again', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const puppet = await w.person('Puppet', [at('ga_plain', units.facA)]);
    await w.db.updateUser(puppet, { active: false });
    const planned = await w.flow.planRole(await w.user(w.admin), 'ga_plain', ['requests.own'], ['requests.own', 'records.view']);
    await w.db.updateRole('ga_plain', { permissions: planned.now });
    await w.db.updateUser(puppet, { active: true });
    assert.equal(await w.can(puppet, 'records.view', units.deptA), false);
  }));

  await check('grant attacks 2: an organisation-unit import that moves a unit into a holder\'s reach waits and changes nothing', () => inWorld(root, async (w) => {
    const { at, units } = w;
    require('../../server/lib/imports/org-units');
    const imports = require('../../server/lib/imports');
    const holder = await w.person('Holder B', [at('ga_rec', units.facB)], units.facB);
    await w.confirm(holder);
    const value = { code: units.deptA.code, kind: 'department', parentCode: units.facB.code, name: units.deptA.name, subtype: 'faculty', siteCode: '', active: true };
    const out = await imports.getType('org-units').commit([{ line: 2, value }], { ...w.ctx, user: await w.user(w.admin), facultySites: null, state: {} });
    assert.equal((await w.unitNow(units.deptA.id)).parentId, units.facA.id, JSON.stringify(out));
    assert.equal(await w.can(holder, 'records.view', units.deptA), false);
    assert.deepEqual((out.waiting || []).map((r) => r.line), [2], JSON.stringify(out));
  }));

  await check('grant attacks 3: an assignment left to a deleted role id gives nothing when the id is made again with a record right', () => inWorld(root, async (w) => {
    const ghost = await w.person('Ghost', [w.at('ga_ghost', w.units.facA)]);
    await w.db.createRole({ id: 'ga_ghost', name: { en: 'G', th: 'G' }, permissions: ['records.view'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    assert.equal(await w.can(ghost, 'records.view', w.units.deptA), false);
  }));

  await check('grant attacks 4: moving a faculty under a turned-off holder\'s campus waits for a confirmation', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const narrow = await w.person('Narrow', [at('ga_rec', units.campus2)], units.campus2);
    await w.confirm(narrow);
    await w.db.updateUser(narrow, { active: false });
    await w.access.reload(w.db);
    const planned = await w.flow.planUnit(await w.user(w.admin), units.facA.id, { parentId: units.campus2.id });
    assert.ok(planned && planned.needs.length, 'the move widens the reach of a holder who is off now');
  }));

  await check('grant attacks 5: approving one case of a large import gives exactly the rights that case shows', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const payer = await w.person('Payer', [at('ga_inc', units.top)], units.top);
    await w.confirm(payer);
    const list = [];
    for (let i = 0; i < 119; i += 1) list.push([await w.person('F', []), [at('ga_inc', units.facA)]]);
    const split = await w.person('S', []);
    list.push([split, [at('ga_inc', units.facA), at('ga_inc', units.facB)]]);
    list.push([await w.person('L', []), [at('ga_inc', units.facA)]]);
    await w.give(w.admin, list);
    const cases = (await w.casesOf()).filter((c) => c.status === 'pending' && c.payload.kind === 'assign');
    const target = cases.find((c) => c.payload.items.some((i) => i.userId === split && i.scopeUnitId === units.facB.id));
    assert.ok(target, 'a case asks for the B unit');
    await w.approve(payer, target.id);
    const shows = target.payload.items.some((i) => i.userId === split && i.scopeUnitId === units.facA.id);
    assert.equal(await w.can(split, 'records.income', units.deptA), shows);
    assert.equal(await w.can(split, 'records.income', units.facB), true);
  }));

  await check('grant attacks 6: an account made while its role gains a record right does not hold it', () => inWorld(root, async (w) => {
    const { createAccountRules } = require('../../server/lib/account-rules');
    const rules = createAccountRules({ db: w.db, auth: { endAllSessions() {} }, settings: w.settings, access: w.access, mail: null });
    const studentRole = (await w.db.listRoles()).find((r) => r.id === 'student');
    w.hooks.beforeCreate = async () => {
      w.hooks.beforeCreate = null;
      await w.db.updateRole('student', { permissions: [...studentRole.permissions, 'records.view'] });
    };
    const account = { studentId: 'ga-race', email: 'ga-race@example.org', name: 'Race', faculty: w.units.facA.name.th, role: 'student', staffFaculties: null, teaching: null };
    const { created } = await rules.create(account, await w.user(w.admin));
    assert.equal(await w.can(created.id, 'records.view', w.units.deptA), false);
  }));

  await check('grant attacks 7: any writer that gives a role with a record right (directory sync, imports, the database) gives nothing protected', () => inWorld(root, async (w) => {
    const synced = await w.person('Synced', [w.at('ga_rec', w.units.facA)]);
    assert.equal(await w.can(synced, 'records.view', w.units.deptA), false);
    const moved = await w.person('Moved', [w.at('ga_plain', w.units.facA)]);
    await w.db.updateUser(moved, { roles: [w.at('ga_rec', w.units.facB)] });
    assert.equal(await w.can(moved, 'records.view', w.units.facB), false);
  }));

  await check('grant attacks 8: a unit move confirmed after a new holder appeared is stale unless the confirmer covers that holder too', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const viewer = await w.person('Viewer B', [at('ga_rec', units.facB)], units.facB);
    await w.confirm(viewer);
    const actor = await w.user(w.admin);
    const patch = { parentId: units.facB.id };
    const planned = await w.flow.planUnit(actor, units.deptA.id, patch);
    const asked = await w.flow.askUnit(actor, units.deptA.id, patch, planned);
    const income = await w.person('Income B', [at('ga_inc', units.facB)], units.facB);
    await w.confirm(income);
    let refused = null;
    try {
      await w.approve(w.keeper, asked.cases[0].id);
    } catch (err) {
      refused = err.code;
    }
    assert.equal((await w.unitNow(units.deptA.id)).parentId, units.facA.id, `refused: ${refused}`);
    assert.equal(await w.can(income, 'records.income', units.deptA), false);
  }));

  await check('grant attacks 9: a role change saved while a confirmation is carried out is never lost into an unconfirmed right', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const target = await w.person('Target', []);
    const res = await w.give(w.admin, [[target, [at('ga_rec', units.facA)]]]);
    const caseId = res.waiting.cases[0].id;
    w.hooks.beforeUpdate = async (id) => {
      if (id !== target) return;
      w.hooks.beforeUpdate = null;
      const cur = await w.raw.findUserById(target);
      await w.raw.updateUser(target, {
        roles: [at('ga_rec', units.facA), at('ga_inc', units.facB)],
        withheld: [...(cur.withheld || []), { roleId: 'ga_inc', scopeUnitId: units.facB.id, rights: ['records.income'], caseId: 'wf_grother' }],
      });
    };
    await w.approve(w.keeper, caseId);
    w.hooks.beforeUpdate = null;
    assert.equal(await w.can(target, 'records.view', units.deptA), true);
    assert.equal(await w.can(target, 'records.income', units.facB), false);
  }));

  await check('grant attacks 12: 120 accounts with Thai names make confirmation cases instead of failing as too large', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const long = await w.unit('faculty', units.campus.id, 'ga-fac-th', LONG_TH);
    await w.db.createRole({ id: 'ga_th', name: { en: 'Registry', th: `งานทะเบียน ${LONG_TH}` }, permissions: REC, builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const list = [];
    for (let i = 0; i < 120; i += 1) list.push([await w.person(`นางสาวทดสอบ ${LONG_TH} ${i}`, []), [at('ga_th', long)]]);
    const res = await w.give(w.admin, list);
    assert.ok(res.waiting && res.waiting.cases.length >= 1, JSON.stringify(res));
    const asked = new Set((await w.casesOf()).flatMap((c) => (c.payload.items || []).map((i) => i.userId)));
    assert.deepEqual(list.filter(([id]) => !asked.has(id)), []);
  }));

  await check('grant attacks 13: a holder of two faculties confirms a request for both, and a request with no unit, at the shared campus', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const both = await w.person('Both', [at('ga_inc', units.facA), at('ga_inc', units.facB)], units.facA);
    await w.confirm(both);
    const one = await w.person('Asks two', []);
    const res = await w.give(w.admin, [[one, [at('ga_inc', units.facA), at('ga_inc', units.facB)]]]);
    const c = await w.db.getCase(res.waiting.cases[0].id);
    assert.ok(c.steps.some((s) => s.status === 'active' && s.assignees.includes(both)), JSON.stringify(c.steps));
    const none = await w.person('No unit', []);
    const res2 = await w.give(w.admin, [[none, [at('ga_inc', null)]]]);
    const c2 = await w.db.getCase(res2.waiting.cases[0].id);
    assert.ok(c2.steps.some((s) => s.status === 'active' && s.assignees.includes(both)), JSON.stringify(c2.steps));
  }));

  await check('grant attacks 14: no account becomes the first holder from the web, with or without a unit, alone or in one operation with others', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const nowhere = await w.person('Nowhere', []);
    await w.give(w.admin, [[nowhere, [at('ga_inc', null)]]]);
    assert.equal(w.latch()['records.income'], undefined);
    const a = await w.person('First A', []);
    const b = await w.person('First B', []);
    const res = await w.give(w.admin, [[a, [at('ga_inc', units.facA)]], [b, [at('ga_inc', units.facA)]]]);
    const held = [await w.can(a, 'records.income', units.deptA), await w.can(b, 'records.income', units.deptA)];
    assert.deepEqual(held, [false, false]);
    assert.equal(w.latch()['records.income'], undefined);
    assert.ok(res.waiting.cases.every((c) => c.server === true), JSON.stringify(res.waiting));
  }, { latched: false }));

  await check('grant attacks 18: a new protected right is handled like the record rights: self-grant guard and confirmers', async () => {
    const P = require('../../server/lib/permissions');
    const key = 'grades.view';
    const real = P.byKey.has(key);
    const def = real ? P.byKey.get(key) : { key, feature: 'studentRecords', group: 'admin', rootOnly: false, name: { en: 'See grades', th: 'ดูผลการเรียน' } };
    if (!real) {
      P.PERMISSIONS.push(def);
      P.KEYS.add(key);
      P.byKey.set(key, def);
      P.PROTECTED.add(key);
      P.PRIVILEGED.add(key);
    }
    try {
      assert.ok(P.PROTECTED.has(key) && P.PRIVILEGED.has(key));
      assert.ok(require('../../server/lib/records/self-grant').RECORD_RIGHTS.includes(key));
      await inWorld(root, async (w) => {
        const { at, units } = w;
        await w.db.createRole({ id: 'ga_grade', name: { en: 'Grades', th: 'ผลการเรียน' }, permissions: [key], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
        const holder = await w.person('Grades holder', [at('ga_grade', units.facA)], units.facA);
        await w.confirm(holder);
        const asker = await w.person('Grades asker', []);
        const res = await w.give(w.admin, [[asker, [at('ga_grade', units.deptA)]]]);
        const c = await w.db.getCase(res.waiting.cases[0].id);
        assert.ok(c.steps.some((s) => s.status === 'active' && s.assignees.includes(holder)), JSON.stringify(c.steps));
      });
    } finally {
      if (!real) {
        P.PERMISSIONS.splice(P.PERMISSIONS.indexOf(def), 1);
        P.KEYS.delete(key);
        P.byKey.delete(key);
        P.PROTECTED.delete(key);
        P.PRIVILEGED.delete(key);
      }
    }
  });

  const headRole = (w) => w.db.createRole({ id: 'ga_head', name: { en: 'ga_head', th: 'ga_head' }, permissions: ['requests.own'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });

  await check('grant attacks 19: an admin holding a record right without confirmation cannot add it to their own other role', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const selfGrant = require('../../server/lib/records/self-grant');
    await headRole(w);
    const a = await w.person('Admin A', [at('admin', units.top), at('ga_inc', units.top), at('ga_head', units.facA)], units.top);
    await w.access.reload(w.db);
    const actor = await w.user(a);
    await assert.rejects(
      selfGrant.assertRoleChange({ db: w.db, access: w.access, user: actor, role: { id: 'ga_head', permissions: ['requests.own', 'records.income'] } }),
      (e) => e.status === 403 && e.code === 'records_no_self_grant',
    );
    await selfGrant.assertUnitChange({ db: w.db, access: w.access, user: actor, id: units.facB.id, patch: { name: { en: 'B2', th: 'บี 2' } } });
    await selfGrant.assertRoleChange({ db: w.db, access: w.access, user: actor, role: { id: 'ga_plain', permissions: ['requests.own'] } });
  }, { latched: false }));

  await check('grant attacks 20: the acting account is never made the first holder of a right nobody has held', () => inWorld(root, async (w) => {
    const { at, units } = w;
    await headRole(w);
    const a = await w.person('Admin A', [at('admin', units.top), at('ga_head', units.facA)], units.top);
    await w.access.reload(w.db);
    const actor = await w.user(a);
    const planned = await w.flow.planRole(actor, 'ga_head', ['requests.own'], ['requests.own', 'records.income']);
    assert.equal(planned.firstEntries, undefined);
    assert.ok(planned.others.some((x) => x.userId === a));
    const session = w.flow.session(actor);
    const mine = await session.plan(actor, [...actor.roles, at('ga_inc', units.facA)]);
    assert.deepEqual(mine.records, []);
    assert.ok(mine.ask.some((e) => e.rights.includes('records.income')));
    const other = await w.person('Other', []);
    const theirs = await session.plan(await w.user(other), [at('ga_inc', units.facB)]);
    assert.deepEqual(theirs.records, []);
    assert.ok(theirs.ask.some((e) => e.rights.includes('records.income')));
    assert.equal(w.latch()['records.income'], undefined);
  }, { latched: false }));

  await check('grant attacks 21: the first-holder notice goes through the security mail allowance', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const pools = [];
    w.ctx.mail = { letter: (person, subject, opts) => pools.push(opts && opts.pool) };
    const first = await w.person('First', []);
    const res = await w.give(w.admin, [[first, [at('ga_inc', units.facA)]]]);
    assert.deepEqual(res.first, ['records.income']);
    assert.deepEqual(pools, []);
    const c = await w.db.getCase(res.waiting.cases[0].id);
    await w.flow.onDecided(await w.db.updateCase(c.id, { status: 'approved' }, { expectedUpdatedAt: c.updatedAt }), { recovery: true });
    assert.ok(pools.length > 0);
    assert.ok(pools.every((p) => p === 'security'), JSON.stringify(pools));
  }, { latched: false }));

  await check('grant attacks 22: an upgrade stopped after the role change still confirms the non-admin members at the next start', () => inUpgrade(root, async (u) => {
    const { db, access: first, settings, grantRoles, upgradeCaseId } = u;
    u.armAfterRole();
    await assert.rejects(grantRoles({ db, access: first, settings }), /stopped/);
    assert.ok((await db.listRoles()).find((r) => r.id === 'registrar').permissions.includes('records.manage'));
    const access = await u.start();
    await grantRoles({ db, access, settings });
    await access.reload(db);
    assert.ok(await u.can(access, u.reg, 'records.manage'), 'the member is confirmed at the next start');
    assert.equal(await u.can(access, u.adminReg, 'records.manage'), false);
    assert.ok(await db.getCase(upgradeCaseId(u.adminReg.id, 'registrar')));
    assert.equal(u.overrides().recordsSetup.roles, true);
    assert.equal(u.overrides().recordsSetup.pending, undefined);
    const later = await u.make('gc-later', [{ roleId: 'registrar', scopeUnitId: u.fac.id }]);
    u.setOverrides({ ...u.overrides(), recordsSetup: { ...u.overrides().recordsSetup, roles: false } });
    await grantRoles({ db, access, settings });
    assert.equal(await u.can(access, later, 'records.manage'), false, 'a member added later is not confirmed by the upgrade');
  }));

  await check('grant attacks 23: an admin who makes a second account with a right nobody has held gets nothing for it from the web; only the server confirms its first holder', () => inWorld(root, async (w) => {
    const { at, units } = w;
    const P = require('../../server/lib/permissions');
    const audits = [];
    w.settings.audit = (e) => audits.push(e);
    const actor = await w.user(w.admin);
    const session = w.flow.session(actor);
    const planned = await session.plan(null, [at('ga_inc', units.facA)]);
    assert.deepEqual(planned.records, []);
    assert.deepEqual(planned.ask.flatMap((e) => e.rights), ['records.income']);
    assert.deepEqual(planned.first, ['records.income']);
    const made = await w.raw.createUser({ studentId: 'ga-b', email: 'ga-b@example.org', name: 'Account B', faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: units.facA.id, roles: [at('ga_inc', units.facA)] });
    await session.add(planned, made);
    const res = await session.finish();
    assert.deepEqual(res.first, ['records.income']);
    assert.equal(res.waiting.cases.length, 1);
    assert.equal(res.waiting.cases[0].server, true);
    assert.equal(res.waiting.noConfirmer, true);
    assert.equal(await w.can(made.id, 'records.income', units.deptA), false);
    assert.equal(w.latch()['records.income'], undefined);
    assert.ok(!((await w.user(made.id)).confirmed || []).some((m) => P.PROTECTED.has(m.right)));
    assert.ok(!audits.some((e) => e.action === 'grant_first_holder'));
    const c = await w.db.getCase(res.waiting.cases[0].id);
    assert.equal(c.status, 'pending');
    const saved = await w.db.updateCase(c.id, { status: 'approved' }, { expectedUpdatedAt: c.updatedAt });
    await w.flow.onDecided(saved, { recovery: true });
    assert.equal(await w.can(made.id, 'records.income', units.deptA), true);
    assert.ok(w.latch()['records.income']);
    assert.ok(audits.some((e) => e.action === 'grant_first_holder' && e.name.includes('records.income')));
    const next = await w.person('Next', []);
    const again = await w.give(w.admin, [[next, [at('ga_inc', units.facA)]]]);
    assert.deepEqual(again.first, []);
    assert.equal(again.waiting.cases[0].server, false);
    assert.ok(again.waiting.confirmers >= 1);
  }, { latched: false }));

  await check('grant attacks 24: an upgrade stopped after the role change confirms only the members it listed, not accounts or units added before the next start', () => inUpgrade(root, async (u) => {
    const { db, access: first, settings, grantRoles } = u;
    u.armAfterRole();
    await assert.rejects(grantRoles({ db, access: first, settings }), /stopped/);
    const mid = await u.make('gc-mid', [{ roleId: 'registrar', scopeUnitId: u.fac.id }]);
    await db.updateUser(u.reg.id, { roles: [{ roleId: 'registrar', scopeUnitId: u.fac.id }, { roleId: 'registrar', scopeUnitId: u.fac2.id }] });
    const access = await u.start();
    await grantRoles({ db, access, settings });
    await access.reload(db);
    assert.ok(await u.can(access, u.reg, 'records.manage'), 'the listed member is confirmed');
    assert.equal(await u.can(access, u.reg, 'records.manage', u.fac2), false, 'a unit added meanwhile is not confirmed');
    assert.equal(await u.can(access, mid, 'records.manage'), false, 'an account added meanwhile is not confirmed');
    assert.equal(u.overrides().recordsSetup.pending, undefined);
  }));
}

async function inUpgrade(root, fn) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createEngine } = require('../../server/lib/workflow/engine');
  const { newUnitId } = require('../../server/lib/org');
  const P = require('../../server/lib/permissions');
  const grants = require('../../server/lib/grants');
  const { grantRoles, upgradeCaseId } = require('../../server/lib/records/migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-grant-crash-'));
  let raw = null;
  try {
    raw = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    let armed = false;
    let crash = false;
    const db = new Proxy(raw, {
      get(target, key) {
        if (key === 'updateRole') {
          return async (...args) => {
            const out = await target.updateRole(...args);
            if (armed) {
              armed = false;
              crash = true;
            }
            return out;
          };
        }
        if (key === 'listUsers') {
          return async (...args) => {
            if (crash) {
              crash = false;
              throw new Error('stopped');
            }
            return target.listUsers(...args);
          };
        }
        const v = target[key];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    let top = (await db.listOrgUnits()).find((x) => x.kind === 'university' && !x.parentId);
    if (!top) top = await db.createOrgUnit({ id: newUnitId(), kind: 'university', parentId: null, code: 'university', name: { en: 'U', th: 'U' }, subtype: '', siteCode: '', active: true, sort: 0 });
    if (!(await db.listRoles()).length) for (const r of P.defaultRoles({})) await db.createRole(r);
    const plain = P.BUILT_IN_ROLES.find((r) => r.id === 'registrar').permissions.filter((k) => !k.startsWith('records.'));
    await db.updateRole('registrar', { permissions: plain });
    const fac = await db.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: top.id, code: 'gc-fac', name: { en: 'F', th: 'คณะ' }, subtype: 'faculty', siteCode: '', active: true, sort: 1 });
    const fac2 = await db.createOrgUnit({ id: newUnitId(), kind: 'faculty', parentId: top.id, code: 'gc-fac2', name: { en: 'F2', th: 'คณะสอง' }, subtype: 'faculty', siteCode: '', active: true, sort: 2 });
    const make = (id, roles) => db.createUser({ studentId: id, email: `${id}@example.org`, name: id, faculty: '', passwordHash: 'x', role: 'staff', orgUnitId: fac.id, roles });
    const reg = await make('gc-reg', [{ roleId: 'registrar', scopeUnitId: fac.id }]);
    const adminReg = await make('gc-admin-reg', [{ roleId: 'admin', scopeUnitId: top.id }, { roleId: 'registrar', scopeUnitId: fac.id }]);
    let overrides = {};
    const settings = { audit() {}, get: () => overrides, getOverrides: () => JSON.parse(JSON.stringify(overrides)), saveOverrides: (o) => { overrides = o; } };
    const start = async () => {
      const access = createAccess({});
      await access.reload(db);
      grants.attach({ db, settings, access, workflow: createEngine({ db, access, settings, log: { warn() {}, log() {} } }) });
      return access;
    };
    const access = await start();
    await fn({
      db, settings, access, start, make, fac, fac2, reg, adminReg, grantRoles, upgradeCaseId,
      armAfterRole: () => { armed = true; },
      overrides: () => overrides,
      setOverrides: (o) => { overrides = o; },
      can: async (acc, u, k, unit = fac) => acc.can(await db.findUserById(u.id), k, { orgUnitId: unit.id }),
    });
  } finally {
    if (raw && typeof raw.close === 'function') await raw.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { grantAttackChecks };
