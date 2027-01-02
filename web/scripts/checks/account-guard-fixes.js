'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { hashPassword, verifyPassword } = require('../../server/lib/password');
const { resetLinks } = require('../../server/api/reset');
const P = require('../../server/lib/permissions');
const { makeWorld, outcome, PASSWORD } = require('./account-guard');
const settingsGuard = require('./settings-guard');
const { startMockOidc } = require('../lib/mock-oidc');
const { createProof, useProofAccess, registerProofPurpose, TOKEN_HEADER } = require('../../server/lib/proof');
const { createAccess } = require('../../server/lib/access');
const grants = require('../../server/lib/grants');

const RECORD_WRITES = [
  'grades.enter', 'grades.review', 'grades.approve', 'grades.manage', 'academics.manage', 'registration.manage', 'registration.approve',
  'absences.manage', 'graduation.manage', 'standing.manage', 'competency.manage', 'competency.approve', 'transfer.approve', 'thesis.manage',
  'integrity.decide', 'records.manage', 'records.approve',
];

async function accountGuardFixChecks({ check, root }) {
  const hash = await hashPassword(PASSWORD);
  const withWorld = async (fn) => {
    const world = await makeWorld(root, hash);
    try {
      await fn(world);
    } finally {
      world.close();
    }
  };

  await check('account guard fixes: every right that changes grades or student records is privileged, so a help desk cannot reset the password of the registrar', () => withWorld(async (w) => {
    assert.deepEqual(RECORD_WRITES.filter((k) => !P.PRIVILEGED.has(k)), []);
    assert.deepEqual(RECORD_WRITES.filter((k) => !P.ADMIN_OVERSEES.has(k)), [], 'an admin still manages the people who hold them');
    const help = await w.person([['help_desk', w.rootId]]);
    const owner = await w.person([['admin', w.rootId]]);
    const wrong = [];
    const registrar = await w.person([['registrar', w.eng]]);
    if ((await outcome(() => w.manage(help, registrar, '/password'))) !== 'cannot_manage_unheld') wrong.push('help desk reset the registrar');
    for (const k of RECORD_WRITES) {
      const id = `holds_${k.replace('.', '_')}`;
      await w.makeRole(id, ['requests.own', k]);
      const target = await w.person([[id, w.eng]]);
      if ((await outcome(() => w.manage(help, target, '/password'))) !== 'cannot_manage_unheld') wrong.push(`help desk reset a holder of ${k}`);
      if ((await outcome(() => w.manage(owner, target, '/password'))) !== 'ok') wrong.push(`the admin could not reset a holder of ${k}`);
    }
    assert.deepEqual(wrong, []);
    const student = await w.person([['student', w.eng]]);
    assert.equal(await outcome(() => w.manage(help, student, '/password')), 'ok');
  }));

  await check('account guard fixes: moving a unit cannot widen anyone\'s privileged rights beyond what the mover holds, and changes nothing when refused', () => withWorld(async (w) => {
    await w.db.createOrgUnit({ id: 'ou_far', kind: 'department', parentId: w.other.id, code: 'ou-far', name: { en: 'ou_far', th: '' }, subtype: '', siteCode: '', active: true, sort: 0 });
    await w.makeRole('org_editor', ['requests.own', 'admin.org']);
    const parentOf = async (id) => (await w.db.listOrgUnits()).find((u) => u.id === id).parentId;
    const move = (user, id, parentId) => outcome(() => w.call(user, 'POST /api/admin/org-units/:id', { params: { id }, body: { parentId } }));
    const self = await w.person([['org_editor', w.rootId], ['flow_manager', w.eng]]);
    assert.equal(await move(self, 'ou_far', w.eng), 'unit_change_widens_rights', 'into the mover\'s own faculty');
    assert.equal(await parentOf('ou_far'), w.other.id);
    const plain = await w.person([['org_editor', w.rootId]]);
    await w.person([['flow_manager', w.eng]]);
    assert.equal(await move(plain, 'ou_far', w.eng), 'unit_change_widens_rights', 'into another person\'s faculty');
    assert.equal(await parentOf('ou_far'), w.other.id);
    assert.equal(await move(plain, w.shut, w.eng), 'unit_change_widens_rights', 'a turned-off unit too');
    assert.equal(await move(plain, w.dept, w.other.id), 'ok', 'out of the faculty: nobody gains');
    assert.equal(await move(plain, w.dept, w.eng), 'unit_change_widens_rights', 'and back in');
    const owner = await w.person([['admin', w.rootId]]);
    assert.equal(await move(owner, 'ou_far', w.eng), 'ok', 'the admin holds every right everywhere');
    assert.equal(await parentOf('ou_far'), w.eng);
  }));

  await check('account guard fixes: a temporary password or invitation someone else made stops working when the account gains privileged rights', () => withWorld(async (w) => {
    const help = await w.person([['help_desk', w.rootId]]);
    const owner = await w.person([['admin', w.rootId]]);
    const links = (id) => {
      const out = [];
      resetLinks(w.settings).prune((v) => {
        if (v && v.userId === id) out.push(v);
        return true;
      });
      return out;
    };
    const promote = (target, how) => (how === 'roles'
      ? w.manage(owner, target, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'flow_manager', scopeUnitId: w.rootId }] })
      : w.manage(owner, target, '', { role: 'admin' }));
    const wrong = [];
    for (const how of ['roles', 'account form', 'role edit']) {
      const made = await w.call(help, 'POST /api/admin/users', { body: { studentId: `temp-${how.length}00`, email: `temp${how.length}@example.org`, name: `Temp ${how}`, role: 'student' } });
      assert.ok(made.temporaryPassword);
      const target = await w.db.findUserById(made.user.id);
      if (how === 'role edit') {
        await w.makeRole(`grows_${how.length}`, ['requests.own']);
        await w.manage(owner, target, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: `grows_${how.length}`, scopeUnitId: w.rootId }] });
        assert.ok(await verifyPassword(made.temporaryPassword, (await w.db.findUserById(target.id)).passwordHash), 'an ordinary role keeps it');
        await w.call(owner, 'POST /api/admin/roles/:id', { params: { id: `grows_${how.length}` }, body: { permissions: ['requests.own', 'workflow.manage'] } });
      } else {
        await promote(target, how);
      }
      const after = await w.db.findUserById(target.id);
      if (after.passwordHash && await verifyPassword(made.temporaryPassword, after.passwordHash)) wrong.push(`${how}: the temporary password still works`);
      if (after.mustChangePassword) wrong.push(`${how}: still asked to change it`);
    }
    const invited = await w.person([['student', w.rootId]], { hasPassword: false });
    assert.equal(await outcome(() => w.manage(help, invited, '/invite')), 'ok');
    assert.equal(links(invited.id).length, 1);
    await promote(invited, 'roles');
    if (links(invited.id).length) wrong.push('invitation: the link still works');
    const own = await w.person([['student', w.rootId]]);
    await promote(own, 'roles');
    assert.ok(await verifyPassword(PASSWORD, (await w.db.findUserById(own.id)).passwordHash), 'a password the person set stays');
    const mine = await w.call(owner, 'POST /api/admin/users', { body: { studentId: 'temp-mine', email: 'temp.mine@example.org', name: 'Temp Mine', role: 'student' } });
    await promote(await w.db.findUserById(mine.user.id), 'roles');
    assert.ok(await verifyPassword(mine.temporaryPassword, (await w.db.findUserById(mine.user.id)).passwordHash), 'one the promoter made stays: they hold those rights already');
    assert.deepEqual(wrong, []);
  }));

  await check('account guard fixes: the person is read again after the password proof, so a change made while it was checked stops the action', () => withWorld(async (w) => {
    const find = w.db.findUserById;
    const during = (whenId, change) => {
      let done = false;
      w.db.findUserById = async function lookUp(id) {
        if (id === whenId && !done) {
          done = true;
          await change();
        }
        return find.call(this, id);
      };
    };
    const cases = [
      ['turned off', 'target', async (actor) => w.db.updateUser(actor.id, { active: false })],
      ['roles taken away', 'target', async (actor) => w.db.updateUser(actor.id, { roles: [{ roleId: 'student', scopeUnitId: w.rootId }] })],
      ['the role lost the right', 'actor', async () => w.db.updateRole('help_desk', { permissions: ['requests.own'] }).then(() => w.access.reload(w.db))],
      ['password reset', 'target', async (actor) => w.db.updateUser(actor.id, { passwordHash: await hashPassword('Another-password-river-2569') })],
    ];
    const wrong = [];
    for (const [what, when, change] of cases) {
      await w.db.updateRole('help_desk', { permissions: ['requests.own', 'admin.users'] });
      await w.access.reload(w.db);
      const help = await w.person([['help_desk', w.rootId]]);
      const target = await w.person([['student', w.eng]]);
      const before = (await find.call(w.db, target.id)).passwordHash;
      during(when === 'actor' ? help.id : target.id, () => change(help));
      const got = await outcome(() => w.manage(help, target, '/password'));
      w.db.findUserById = find;
      if (got !== 'sign_in_again') wrong.push(`${what}: ${got}`);
      if ((await w.db.findUserById(target.id)).passwordHash !== before) wrong.push(`${what}: the password was reset`);
    }
    assert.deepEqual(wrong, []);
    const help = await w.person([['help_desk', w.rootId]]);
    await w.db.updateRole('help_desk', { permissions: ['requests.own', 'admin.users'] });
    await w.access.reload(w.db);
    const target = await w.person([['student', w.eng]]);
    assert.equal(await outcome(() => w.manage(help, target, '/password')), 'ok', 'nothing changed: it goes ahead');
  }));

  await check('account guard fixes: sign-in and request limits above a safe ceiling are refused field by field, and the form shows the same ceilings', async () => {
    const { validateNetwork } = require('../../server/api/admin');
    const form = (limits = {}, listedLimits = {}) => ({
      allowlist: [], adminOnlyFromAllowlist: false,
      listedLimits: { apiPerAddress: 6000, loginPerAddress: 1000, ...listedLimits },
      limits: { apiPerAccount: 300, apiPerAddress: 600, uploads: 60, downloads: 300, loginPerAccount: 10, loginPerAddress: 100, ...limits },
    });
    assert.deepEqual(validateNetwork(form(), {}).errors, {});
    const high = validateNetwork(form({ loginPerAccount: 1000000, loginPerAddress: 1000000, apiPerAccount: 1000000 }, { loginPerAddress: 1000000 }), {}).errors;
    assert.deepEqual(high, { 'limits.loginPerAccount': 'limit_too_high', 'limits.loginPerAddress': 'limit_too_high', 'limits.apiPerAccount': 'limit_too_high', 'network.listedLimits.loginPerAddress': 'limit_too_high' });
    const html = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
    const wrong = [];
    const inputs = [...html.matchAll(/data-limit="([A-Za-z.]+)"[^>]*[ ]max="([0-9]+)"/g)];
    assert.equal(inputs.length, 8);
    for (const m of inputs) {
      const [, field, max] = m;
      const [part, key] = field.split('.').length === 3 ? ['listedLimits', field.split('.')[2]] : ['limits', field.split('.')[1]];
      const at = (v) => validateNetwork(part === 'limits' ? form({ [key]: v }) : form({}, { [key]: v }), {}).errors[field];
      if (at(Number(max)) !== undefined || at(Number(max) + 1) !== 'limit_too_high') wrong.push(`${field} max ${max}`);
    }
    assert.equal(wrong.length, 0, wrong.join('; '));
    assert.ok([...html.matchAll(/data-limit=/g)].length >= 8);
  });

  await check('account guard fixes: the settings form, guarded secrets and sign-in switches are shown only to someone who may save them', async () => {
    const idp = await startMockOidc();
    const settingsHash = await hashPassword('Guarded-settings-river-2569');
    let w = null;
    try {
      w = await settingsGuard.makeWorld(root, settingsHash, idp);
      const admin = await w.db.findUserByLogin('admin');
      const only = await w.person([[settingsGuard.roleFor('admin.settings'), w.rootId]]);
      const seen = async (user) => ({
        form: (await w.call(user, 'GET /api/admin/settings')).canSave,
        secrets: (await w.call(user, 'GET /api/admin/secrets')).secrets.map((s) => s.mayChange),
        switches: (await w.call(user, 'GET /api/admin/features')).canSwitchSignIn,
        saves: await outcome(() => w.call(user, 'POST /api/admin/settings', { body: { settings: {} } })),
      });
      const mine = await seen(only);
      assert.equal(mine.form, false);
      assert.ok(mine.secrets.length && mine.secrets.every((v) => v === false), JSON.stringify(mine.secrets));
      assert.equal(mine.switches, false);
      assert.equal(mine.saves, 'settings_need_all_rights', 'hidden exactly when saving is refused');
      const full = await seen(admin);
      assert.equal(full.form, true);
      assert.ok(full.secrets.every((v) => v === true));
      assert.equal(full.switches, true);
      assert.notEqual(full.saves, 'settings_need_all_rights');
    } finally {
      idp.close();
      if (w) w.close();
    }
    const read = (file) => fs.readFileSync(path.join(root, 'public', 'js', 'pages', file), 'utf8');
    assert.ok(read('admin.js').includes('snapshot.canSave === false) form.remove()'));
    assert.ok(read('admin.js').includes('s.mayChange === false ? null'));
    assert.ok(read('admin-features.js').includes('state.data.canSwitchSignIn === false && (state.data.signInSystems || []).includes(f.key)'));
  });
  const whileProving = (w, id, change) => {
    const find = w.db.findUserById;
    let done = false;
    w.db.findUserById = async function lookUp(wanted) {
      if (wanted === id && !done) {
        done = true;
        await change();
      }
      return find.call(this, wanted);
    };
    return () => {
      w.db.findUserById = find;
    };
  };
  const PROTECTED_RIGHT = 'grades.view';
  const withCases = (w) => {
    const started = [];
    const engine = { ready: () => true, start: async (c) => { started.push(c); return { ...c, reference: `K3-${started.length}`, version: 1, steps: [] }; } };
    const auth = { listSessions: () => [], endAllSessions: (id) => w.events.ended.push(id) };
    const g = grants.attach({ db: w.db, settings: w.settings, access: w.access, auth, mail: null, workflow: engine });
    const keeper = async (scope) => {
      const made = await w.person([['k3_keep', scope]]);
      await grants.confirmRole(w.db, w.access, await w.db.findUserById(made.id), 'k3_keep', [PROTECTED_RIGHT], 'server');
      return { ...(await w.db.findUserById(made.id)) };
    };
    const confirm = async (by, c = started[started.length - 1]) => {
      const decided = { ...c, status: 'approved', history: [{ action: 'approve', by: by.id }] };
      const guarded = await outcome(() => g.guard(decided, { action: 'approve', user: by }));
      await g.onDecided(decided);
      return guarded;
    };
    return { started, g, keeper, confirm };
  };
  const tempWorks = async (w, id, password) => {
    const u = await w.db.findUserById(id);
    return Boolean(u.passwordHash) && u.mustChangePassword === true && verifyPassword(password, u.passwordHash);
  };

  await check('account guard fixes (K3): on the json store the proof compares the person with how they were before it, so a change made to the stored account during it is seen', () => withWorld(async (w) => {
    const other = await hashPassword('Another-password-river-2569');
    const cases = [
      ['password changed', (id) => w.db.updateUser(id, { passwordHash: other })],
      ['turned off', (id) => w.db.updateUser(id, { active: false })],
      ['roles taken away', (id) => w.db.updateUser(id, { roles: [{ roleId: 'student', scopeUnitId: w.rootId }] })],
    ];
    const wrong = [];
    for (const [what, change] of cases) {
      const made = await w.person([['help_desk', w.rootId]]);
      const help = await w.db.findUserById(made.id);
      const target = await w.person([['student', w.eng]]);
      const before = (await w.db.findUserById(target.id)).passwordHash;
      const undo = whileProving(w, help.id, () => change(help.id));
      const got = await outcome(() => w.manage(help, target, '/password'));
      undo();
      if (got !== 'sign_in_again') wrong.push(`route, ${what}: ${got}`);
      if ((await w.db.findUserById(target.id)).passwordHash !== before) wrong.push(`route, ${what}: the password was reset`);
    }
    const proof = createProof({ db: w.db, auth: { listSessions: () => [] }, audit() {} });
    for (const [what, change] of cases) {
      const made = await w.person([['help_desk', w.rootId]]);
      const live = await w.db.findUserById(made.id);
      const undo = whileProving(w, live.id, () => change(live.id));
      const got = await outcome(() => proof.prove({ headers: {} }, live, { password: PASSWORD }));
      undo();
      if (got !== 'sign_in_again') wrong.push(`no access, ${what}: ${got}`);
    }
    assert.deepEqual(wrong, []);
  }));

  await check('account guard fixes (K3): a proof stops when the person lost a right in one unit while keeping it in another, or lost a right of a feature that is off', () => withWorld(async (w) => {
    useProofAccess(w.db, w.access);
    const help = await w.person([['help_desk', w.rootId], ['flow_manager', w.eng], ['flow_manager', w.other.id]]);
    const target = await w.person([['flow_manager', w.other.id]]);
    const before = (await w.db.findUserById(target.id)).passwordHash;
    const undo = whileProving(w, help.id, () => w.db.updateUser(help.id, { roles: [{ roleId: 'help_desk', scopeUnitId: w.rootId }, { roleId: 'flow_manager', scopeUnitId: w.eng }] }));
    assert.equal(await outcome(() => w.manage(help, target, '/password')), 'sign_in_again');
    undo();
    assert.equal((await w.db.findUserById(target.id)).passwordHash, before);
    const off = new Set(['workflow']);
    const acc = createAccess({}, { features: { on: (key) => !off.has(key) } });
    await acc.reload(w.db);
    const proof = createProof({ db: w.db, auth: { listSessions: () => [] }, audit() {}, access: acc });
    const keeper = await w.person([['help_desk', w.rootId], ['flow_manager', w.eng]]);
    const gone = whileProving(w, keeper.id, () => w.db.updateUser(keeper.id, { roles: [{ roleId: 'help_desk', scopeUnitId: w.rootId }] }));
    assert.equal(await outcome(() => proof.prove({ headers: {} }, keeper, { password: PASSWORD })), 'sign_in_again');
    gone();
    const same = await w.person([['help_desk', w.rootId], ['flow_manager', w.eng]]);
    assert.equal(await outcome(() => proof.prove({ headers: {} }, same, { password: PASSWORD })), 'ok', 'nothing changed: it goes ahead');
  }));

  await check('account guard fixes (K3): a fresh sign-in or a proof token is checked against the account as it is now', () => withWorld(async (w) => {
    useProofAccess(w.db, w.access);
    registerProofPurpose('k3_check');
    const session = { id: 'k3-session', current: true, createdAt: Date.now() };
    const proof = createProof({ db: w.db, auth: { listSessions: () => [session] }, audit() {} });
    const req = (token) => ({ headers: token ? { [TOKEN_HEADER]: token } : {}, socket: { remoteAddress: '127.0.0.1' } });
    const sso = await w.person([['help_desk', w.rootId]], { hasPassword: false });
    await w.db.updateUser(sso.id, { twoFactor: null });
    const stale = { ...(await w.db.findUserById(sso.id)) };
    assert.equal(await outcome(() => proof.prove(req(), stale, {})), 'ok', 'a fresh sign-in proves it');
    await w.db.updateUser(sso.id, { roles: [{ roleId: 'student', scopeUnitId: w.rootId }] });
    assert.equal(await outcome(() => proof.prove(req(), stale, {})), 'sign_in_again', 'lost the right since the request began');
    const holder = await w.person([['help_desk', w.rootId]]);
    const { token } = await proof.issueToken(req(), holder, { purpose: 'k3_check', password: PASSWORD });
    await w.db.updateUser(holder.id, { roles: [{ roleId: 'student', scopeUnitId: w.rootId }] });
    assert.equal(await outcome(() => proof.proveWithToken(req(token), holder, 'k3_check')), 'sign_in_again', 'lost the right after the token was given');
    const keeps = await w.person([['help_desk', w.rootId]]);
    const kept = await proof.issueToken(req(), keeps, { purpose: 'k3_check', password: PASSWORD });
    assert.equal(await outcome(() => proof.proveWithToken(req(kept.token), keeps, 'k3_check')), 'ok');
  }));

  await check('account guard fixes (K3): the account is checked again after the proof, so one that gained rights meanwhile is refused and left as it was', () => withWorld(async (w) => {
    const promote = (id) => () => w.db.updateUser(id, { roles: [{ roleId: 'flow_manager', scopeUnitId: w.rootId }] });
    const ops = [
      ['password', '/password', {}],
      ['email', '', { email: 'k3.changed@example.org' }],
      ['turn off', '', { active: false }],
      ['two-step', '/2fa/reset', { identityCheck: 'in_person' }],
      ['roles', '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'student', scopeUnitId: w.eng }] }],
    ];
    const wrong = [];
    for (const [what, suffix, body] of ops) {
      const help = await w.person([['help_desk', w.rootId]]);
      const target = await w.person([['student', w.rootId]]);
      const undo = whileProving(w, help.id, promote(target.id));
      const got = await outcome(() => w.manage(help, target, suffix, body));
      undo();
      const now = await w.db.findUserById(target.id);
      if (got !== 'cannot_manage_unheld') wrong.push(`${what}: ${got}`);
      if (now.passwordHash !== target.passwordHash || now.email !== target.email || now.active === false || !now.twoFactor
        || JSON.stringify(now.roles) !== JSON.stringify([{ roleId: 'flow_manager', scopeUnitId: w.rootId }])) wrong.push(`${what}: changed`);
    }
    assert.deepEqual(wrong, []);
    const help = await w.person([['help_desk', w.rootId]]);
    const target = await w.person([['student', w.rootId]]);
    assert.equal(await outcome(() => w.manage(help, target, '/password')), 'ok', 'nothing changed: it goes ahead');
  }));

  await check('account guard fixes (K3): a protected right confirmed later, for a role or a person, ends a temporary password that someone other than the confirmer made', () => withWorld(async (w) => {
    const { started, keeper, confirm } = withCases(w);
    await w.makeRole('k3_keep', ['requests.own', PROTECTED_RIGHT]);
    await w.makeRole('k3_plain', ['requests.own']);
    const r = await keeper(w.rootId);
    const owner = await w.person([['admin', w.rootId]]);
    const help = await w.person([['help_desk', w.rootId]]);
    const wrong = [];

    const made = await w.call(help, 'POST /api/admin/users', { body: { studentId: 'k3-role-100', email: 'k3.role@example.org', name: 'K3 Role', role: 'student' } });
    await w.manage(owner, made.user, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'k3_plain', scopeUnitId: w.rootId }] });
    const edited = await w.call(owner, 'POST /api/admin/roles/:id', { params: { id: 'k3_plain' }, body: { permissions: ['requests.own', PROTECTED_RIGHT] } });
    assert.deepEqual(edited.grant && edited.grant.rights, [PROTECTED_RIGHT], JSON.stringify(edited.grant));
    assert.ok(await tempWorks(w, made.user.id, made.temporaryPassword), 'kept while the right waits');
    assert.equal(await confirm(r), 'ok');
    assert.ok(w.access.rolePermissions('k3_plain').has(PROTECTED_RIGHT), 'the role has the right now');
    if (await tempWorks(w, made.user.id, made.temporaryPassword)) wrong.push('role: the temporary password still works');

    const mine = await w.call(owner, 'POST /api/admin/users', { body: { studentId: 'k3-assign-100', email: 'k3.assign@example.org', name: 'K3 Assign', role: 'student' } });
    const before = started.length;
    await w.manage(owner, mine.user, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'k3_keep', scopeUnitId: w.rootId }] });
    assert.equal(started.length, before + 1, 'the right waits for a holder');
    assert.ok(await tempWorks(w, mine.user.id, mine.temporaryPassword), 'the maker gave the roles: kept while it waits');
    assert.equal(await confirm(r), 'ok');
    assert.ok(w.access.scopesHeld(await w.db.findUserById(mine.user.id), PROTECTED_RIGHT).length, 'confirmed');
    if (await tempWorks(w, mine.user.id, mine.temporaryPassword)) wrong.push('assign: the temporary password the admin made still works');

    const both = await w.person([['help_desk', w.rootId], ['k3_keep', w.rootId]]);
    await grants.confirmRole(w.db, w.access, await w.db.findUserById(both.id), 'k3_keep', [PROTECTED_RIGHT], 'server');
    await w.makeRole('k3_plain_two', ['requests.own']);
    const hers = await w.call({ ...(await w.db.findUserById(both.id)) }, 'POST /api/admin/users', { body: { studentId: 'k3-own-100', email: 'k3.own@example.org', name: 'K3 Own', role: 'student' } });
    await w.manage(owner, hers.user, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'k3_plain_two', scopeUnitId: w.rootId }] });
    await w.call(owner, 'POST /api/admin/roles/:id', { params: { id: 'k3_plain_two' }, body: { permissions: ['requests.own', PROTECTED_RIGHT] } });
    assert.equal(await confirm({ ...(await w.db.findUserById(both.id)) }), 'ok');
    assert.ok(await tempWorks(w, hers.user.id, hers.temporaryPassword), 'the confirmer made it: it stays');
    assert.deepEqual(wrong, []);
  }));

  await check('account guard fixes (K3): when an account gains privileged rights, a reset link the person asked for and an invitation someone else sent stop working', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    const links = (id) => {
      const out = [];
      resetLinks(w.settings).prune((v) => {
        if (v && v.userId === id) out.push(v);
        return true;
      });
      return out;
    };
    const promote = (target) => w.manage(owner, target, '/roles', { orgUnitId: w.rootId, roles: [{ roleId: 'flow_manager', scopeUnitId: w.rootId }] });
    const asked = (id) => resetLinks(w.settings).set(`k3-${id}`, { userId: id, expires: Date.now() + 30 * 60 * 1000 });
    const wrong = [];
    const changed = await w.call(owner, 'POST /api/admin/users', { body: { studentId: 'k3-own-200', email: 'k3.own2@example.org', name: 'K3 Own Two', role: 'student' } });
    await w.db.updateUser(changed.user.id, { passwordHash: await hashPassword(PASSWORD), mustChangePassword: false });
    asked(changed.user.id);
    await promote(changed.user);
    if (links(changed.user.id).length) wrong.push('a link the person asked for after setting their own password');
    const temp = await w.call(owner, 'POST /api/admin/users', { body: { studentId: 'k3-temp-200', email: 'k3.temp2@example.org', name: 'K3 Temp Two', role: 'student' } });
    asked(temp.user.id);
    await promote(temp.user);
    if (links(temp.user.id).length) wrong.push('a link the person asked for while on a temporary password');
    assert.ok(await tempWorks(w, temp.user.id, temp.temporaryPassword), 'the temporary password the promoter made stays');
    const invited = await w.person([['student', w.rootId]], { hasPassword: false });
    await w.manage(owner, invited, '/invite');
    await promote(invited);
    assert.equal(links(invited.id).length, 1, 'an invitation the promoter sent stays');
    const help = await w.person([['help_desk', w.rootId]]);
    const theirs = await w.person([['student', w.rootId]], { hasPassword: false });
    await w.manage(help, theirs, '/invite');
    await promote(theirs);
    if (links(theirs.id).length) wrong.push('an invitation someone else sent');
    assert.deepEqual(wrong, []);
  }));

  await check('account guard fixes (K3): a unit move that waits for a protected right is checked again when confirmed, so it cannot widen other privileged rights given meanwhile', () => withWorld(async (w) => {
    const { started, keeper, confirm } = withCases(w);
    await w.makeRole('k3_keep', ['requests.own', PROTECTED_RIGHT]);
    await w.makeRole('org_editor', ['requests.own', 'admin.org']);
    await w.db.createOrgUnit({ id: 'ou_k3', kind: 'department', parentId: w.other.id, code: 'ou-k3', name: { en: 'ou_k3', th: '' }, subtype: '', siteCode: '', active: true, sort: 0 });
    await w.access.reload(w.db);
    await keeper(w.eng);
    const confirmer = await keeper(w.rootId);
    const editor = await w.person([['org_editor', w.rootId]]);
    const parentOf = async (id) => (await w.db.listOrgUnits()).find((u) => u.id === id).parentId;
    const moved = await w.call(editor, 'POST /api/admin/org-units/:id', { params: { id: 'ou_k3' }, body: { parentId: w.eng } });
    assert.ok(moved.grant && moved.grant.unit, JSON.stringify(moved));
    const asked = started[started.length - 1];
    await w.person([['flow_manager', w.eng]]);
    assert.equal(await confirm(confirmer, asked), 'grant_stale');
    assert.equal(await parentOf('ou_k3'), w.other.id, 'the move is not made');
  }));
}

module.exports = { accountGuardFixChecks };
