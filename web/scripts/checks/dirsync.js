'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { startFakeDirectory } = require('../lib/fake-directory');
const { hashPassword } = require('../../server/lib/password');
const P = require('../../server/lib/permissions');

const PASSWORD = 'Directory-sync-river-2569';
const ENG = 'คณะวิศวกรรมศาสตร์';
const GROUP_A = '0a0a0a0a-0000-4000-8000-00000000000a';
const GROUP_B = '0b0b0b0b-0000-4000-8000-00000000000b';
const SECRET_NAMES = ['SCX_DIRSYNC_MS_SECRET', 'SCX_DIRSYNC_GOOGLE_KEY'];

async function outcome(run) {
  try {
    return await run();
  } catch (err) {
    if (!err.status) throw err;
    return { error: err.code, fields: err.fields, detail: err.detail };
  }
}

async function makeWorld(root) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createSettings } = require('../../server/lib/settings');
  const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-dirsync-'));
  const dir = path.join(tmp, 'private');
  fs.mkdirSync(dir, { recursive: true });
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
  await applyOrgMigration(db, await planOrgMigration({ db, appConfig: {}, branding: { appName: 'Test' }, sites: [] }));
  const access = createAccess({});
  await access.reload(db);
  const base = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
  const audit = [];
  const settings = { ...base, audit: (entry) => audit.push(JSON.parse(JSON.stringify(entry))) };
  const fake = startFakeDirectory();
  const ended = [];
  const auth = { listSessions: () => [], endAllSessions: (id) => ended.push(id) };
  const on = new Set(['dirSync']);
  const readiness = {};
  const features = { on: (k) => on.has(k) || k !== 'dirSync', ready: (k, fn) => { readiness[k] = fn; } };
  const jobs = { has: () => false, every: (name, opts, fn) => { jobs.fn = fn; } };
  const routes = new Map();
  const route = (method, pattern, handler, opts) => routes.set(`${method} ${pattern}`, { handler, opts });
  const ctx = { db, auth, settings, access, features, jobs, dirSyncFetch: fake.fetchImpl, config: { app: { server: {} }, branding: {} } };
  const made = require('../../server/api/dirsync').register(route, ctx);
  const rootId = access.tree().rootId;
  const eng = access.tree().byName(ENG).id;
  const hash = await hashPassword(PASSWORD);
  let seq = 0;
  async function person(list, extra = {}) {
    seq += 1;
    const roles = list.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId }));
    const u = await db.createUser({
      studentId: `dsync-${seq}`, email: `dsync-${seq}@example.org`, name: `Sync ${seq}`, faculty: '', passwordHash: hash,
      role: P.primaryRole(roles.map((r) => r.roleId)), orgUnitId: rootId, roles, ...extra,
    });
    return { ...(await db.findUserById(u.id)) };
  }
  const call = async (user, key, body = {}) => routes.get(key).handler({
    req: { headers: { host: 'scholaryx.test' }, socket: { remoteAddress: '127.0.0.1' } }, res: {}, user, params: {}, query: new URLSearchParams(),
    body: key.startsWith('GET ') ? {} : { password: PASSWORD, ...body },
  });
  const close = () => {
    for (const name of SECRET_NAMES) delete process.env[name];
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  return { tmp, dir, db, access, settings, audit, fake, ended, routes, call, person, rootId, eng, close, jobs, readiness, sync: made.sync, features, on };
}

const msConfig = (w, mappings = [{ scope: `group:${GROUP_A}`, label: 'Students', roleId: 'student', unitId: w.eng }]) => ({
  provider: 'microsoft', tenantId: w.fake.TENANT, clientId: w.fake.MS_CLIENT, domains: ['example.edu'], mappings, schedule: { on: false, hours: 24 }, maxShare: 10,
});

async function dirsyncChecks({ check, root }) {
  const realFetch = globalThis.fetch;
  const withWorld = async (fn) => {
    globalThis.fetch = () => { throw new Error('the directory sync checks must never reach the network'); };
    const w = await makeWorld(root);
    try {
      await fn(w);
      const hosts = new Set(w.fake.state.seen);
      for (const h of hosts) assert.ok(['https://login.microsoftonline.com', 'https://graph.microsoft.com', 'https://oauth2.googleapis.com', 'https://admin.googleapis.com'].includes(h), h);
    } finally {
      globalThis.fetch = realFetch;
      w.close();
    }
  };

  await check('directory sync: only the fixed provider addresses over https, never a redirect, a bounded answer and a time limit', async () => {
    const { requestJson } = require('../../server/lib/dirsync/http');
    const fake = startFakeDirectory();
    const code = (url, opts = {}) => requestJson(url, { fetchImpl: fake.fetchImpl, ...opts }).then(() => 'ok', (e) => e.code);
    for (const bad of ['https://evil.example/v1.0/organization', 'http://graph.microsoft.com/v1.0/organization', 'https://graph.microsoft.com:8443/v1.0/organization',
      'https://user:pw@graph.microsoft.com/v1.0/organization', 'https://graph.microsoft.com.evil.example/x', 'file:///etc/passwd']) {
      assert.equal(await code(bad), 'bad_host', bad);
    }
    assert.deepEqual(fake.state.seen, [], 'nothing was sent for a refused address');
    fake.state.tweak = { redirect: true };
    assert.equal(await code('https://graph.microsoft.com/v1.0/organization'), 'redirected');
    fake.state.tweak = { huge: true };
    assert.equal(await code('https://graph.microsoft.com/v1.0/organization'), 'too_large');
    fake.state.tweak = { hang: true };
    const awake = setInterval(() => {}, 1000);
    try {
      assert.equal(await code('https://graph.microsoft.com/v1.0/organization', { timeoutMs: 60 }), 'timeout');
    } finally {
      clearInterval(awake);
    }
  });

  await check('directory sync: setting it up needs every admin right and the password; a mapping never gives a privileged right', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    await w.db.createRole({ id: 'settings_only', name: { en: 'S', th: '' }, permissions: ['requests.own', 'admin.settings'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.db.createRole({ id: 'flow_role', name: { en: 'F', th: '' }, permissions: ['requests.own', 'workflow.manage'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const partial = await w.person([['settings_only', w.rootId]]);
    for (const key of ['GET /api/admin/dirsync', 'POST /api/admin/dirsync', 'GET /api/admin/dirsync/scopes', 'POST /api/admin/dirsync/preview', 'POST /api/admin/dirsync/commit', 'POST /api/admin/dirsync/run']) {
      assert.equal(w.routes.get(key).opts.feature, 'dirSync', key);
      assert.equal((await outcome(() => w.call(partial, key, { config: msConfig(w) }))).error, 'settings_need_all_rights', key);
    }
    const noProof = await outcome(() => w.routes.get('POST /api/admin/dirsync').handler({ req: { headers: {} }, user: owner, body: { config: msConfig(w), secret: w.fake.MS_SECRET } }));
    assert.equal(noProof.error, 'proof_needed');
    assert.equal(w.settings.secret('SCX_DIRSYNC_MS_SECRET'), '', 'nothing saved without the password');
    for (const [roleId, want] of [['admin', 'role_missing'], ['staff', 'role_privileged'], ['flow_role', 'role_privileged'], ['nope', 'role_missing']]) {
      const r = await outcome(() => w.call(owner, 'POST /api/admin/dirsync', { config: msConfig(w, [{ scope: `group:${GROUP_A}`, roleId, unitId: w.eng }]) }));
      assert.equal(r.fields['mappings.0.roleId'], want, roleId);
    }
    const bad = await outcome(() => w.call(owner, 'POST /api/admin/dirsync', { config: { ...msConfig(w), tenantId: 'common', domains: ['not a domain'], mappings: [{ scope: 'group:../../x', roleId: 'student', unitId: 'ou_nothing' }] } }));
    assert.deepEqual(Object.keys(bad.fields).sort(), ['domains', 'mappings.0.scope', 'mappings.0.unitId', 'tenantId']);
    const unknown = await outcome(() => w.call(owner, 'POST /api/admin/dirsync', { config: { ...msConfig(w), redirectTo: 'https://evil.example' } }));
    assert.equal(unknown.error, 'invalid_settings');
    assert.equal(w.readiness.dirSync(), false, 'not set up yet');
    const saved = await w.call(owner, 'POST /api/admin/dirsync', { config: msConfig(w), secret: w.fake.MS_SECRET });
    assert.equal(saved.configured, true);
    assert.equal(w.readiness.dirSync(), true);
    assert.deepEqual(saved.secretSet, { microsoft: true, google: false });
    assert.ok(!JSON.stringify(saved).includes(w.fake.MS_SECRET), 'the secret is never sent back');
    assert.ok(!saved.roles.some((r) => ['admin', 'staff', 'registrar', 'flow_role', 'settings_only'].includes(r.id)), 'only roles without privileged rights are offered');
    assert.match(fs.readFileSync(path.join(w.dir, 'secrets.env'), 'utf8'), /^SCX_DIRSYNC_MS_SECRET=/m, 'kept in secrets.env');
    assert.ok(!fs.readFileSync(path.join(w.dir, 'settings.json'), 'utf8').includes(w.fake.MS_SECRET));
    assert.ok(!JSON.stringify(w.audit).includes(w.fake.MS_SECRET));
    assert.deepEqual(w.audit.find((e) => e.action === 'dirsync_saved').fields.includes('secret'), true);
  }));

  async function setUp(w, members) {
    const owner = await w.person([['admin', w.rootId]]);
    w.fake.state.groups[GROUP_A] = { name: 'Students', members };
    await w.call(owner, 'POST /api/admin/dirsync', { config: msConfig(w), secret: w.fake.MS_SECRET });
    return owner;
  }
  const previewAndCommit = async (w, owner, extra = {}) => {
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    return { p, c: await outcome(() => w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId, ...extra })) };
  };

  await check('directory sync: the preview names what it would make, link and refuse; committing makes exactly that', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    const signedUp = await w.person([['student', w.eng]], { email: 'made.here@example.edu', signedUp: true });
    const unverified = await w.person([['student', w.eng]], { email: 'student.x@example.org' });
    const ms = w.fake.msUser;
    const members = [
      ms(1), ms(2),
      ms(3, { mail: 'jirayu.j@example.edu' }),
      ms(4, { mail: 'admin@example.edu' }),
      ms(5, { mail: 'carol@other.org' }),
      ms(6, { mail: 'guest_x#EXT#@example.edu' }),
      ms(7, { mail: 'made.here@example.edu' }),
      ms(8, { accountEnabled: false }),
      ms(9, { employeeId: '', mail: 'bad name!@example.edu' }),
      ms(10, { employeeId: 'staff-001' }),
      ms(11, { mail: 'student.x@example.org' }),
    ];
    w.fake.state.groups[GROUP_A] = { name: 'Students', members };
    await w.call(owner, 'POST /api/admin/dirsync', { config: { ...msConfig(w), domains: ['example.edu', 'example.org'] }, secret: w.fake.MS_SECRET });
    const before = JSON.stringify(await w.db.listUsers({ limit: 100000 }));
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.equal(JSON.stringify(await w.db.listUsers({ limit: 100000 })), before, 'a preview changes nothing');
    assert.deepEqual(p.held, []);
    assert.deepEqual(p.counts, { create: 2, update: 1, deactivate: 0, conflicts: 7, unchanged: 0, inScope: 10 });
    assert.deepEqual(p.rows.update[0].changes, ['link']);
    const reasons = Object.fromEntries(p.rows.conflicts.map((c) => [c.email, c.reason]));
    assert.equal(reasons['admin@example.edu'], 'privileged_account');
    assert.equal(reasons['carol@other.org'], 'email_not_allowed');
    assert.equal(reasons['guest_x#ext#@example.edu'], 'email_not_allowed');
    assert.equal(reasons['made.here@example.edu'], 'made_on_signup');
    assert.equal(reasons['person10@example.edu'], 'account_number_taken');
    assert.equal(reasons['student.x@example.org'], 'email_not_allowed', 'an address the tenant has not verified never links an account');
    const c = await w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId });
    assert.equal(c.applied, true);
    assert.deepEqual(c.done, { created: 2, updated: 1, deactivated: 0, failed: 0 });
    const made = await w.db.findUserByLogin('D6900001');
    assert.equal(made.email, 'person1@example.edu');
    assert.equal(made.directoryId, `microsoft:${w.fake.TENANT}|${ms(1).id}`);
    assert.deepEqual(made.roles, [{ roleId: 'student', scopeUnitId: w.eng }]);
    assert.equal(made.passwordHash, '', 'no password is made: the person signs in with the university account or an invitation');
    assert.equal((await w.db.findUserByLogin('jirayu.j@example.edu')).directoryId, `microsoft:${w.fake.TENANT}|${ms(3).id}`);
    for (const id of ['admin', 'staff-001']) assert.ok(!(await w.db.findUserByLogin(id)).directoryId, `${id} untouched`);
    assert.ok(!(await w.db.findUserById(signedUp.id)).directoryId);
    assert.ok(!(await w.db.findUserById(unverified.id)).directoryId);
    const entry = w.audit.find((e) => e.action === 'dirsync_applied');
    assert.deepEqual(entry.counts, { created: 2, updated: 1, deactivated: 0, conflicts: 7, failed: 0 });
    assert.equal(entry.ids.created.length, 2);
    assert.ok(!/@example\.edu|Directory Person/.test(JSON.stringify(w.audit)), 'the history holds counts and ids only');
    assert.equal((await outcome(() => w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId }))).error, 'dirsync_preview_expired', 'a preview is used once');
  }));

  await check('directory sync: someone who left the groups is turned off and signed out, never deleted; accounts it did not make or link are never touched', () => withWorld(async (w) => {
    const ms = w.fake.msUser;
    const people = Array.from({ length: 12 }, (_, i) => ms(i + 1));
    const owner = await setUp(w, people);
    await w.call(owner, 'POST /api/admin/dirsync/run', {});
    const others = (await w.db.listUsers({ limit: 100000 })).filter((u) => !u.directoryId).map((u) => [u.id, u.active, u.email]);
    w.fake.state.groups[GROUP_A].members = people.slice(1);
    const r = await w.call(owner, 'POST /api/admin/dirsync/run', {});
    assert.equal(r.applied, true);
    assert.equal(r.done.deactivated, 1);
    const gone = await w.db.findUserByLogin('D6900001');
    assert.ok(gone, 'kept');
    assert.equal(gone.active, false);
    assert.ok(w.ended.includes(gone.id), 'signed out everywhere');
    assert.deepEqual((await w.db.listUsers({ limit: 100000 })).filter((u) => !u.directoryId).map((u) => [u.id, u.active, u.email]), others);
    w.fake.state.groups[GROUP_A].members = people;
    const back = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.equal(back.rows.conflicts[0].reason, 'account_off', 'a turned-off account is not turned on again by the sync');
    w.fake.state.groups[GROUP_A].members = [...people.slice(0, 2).map((p) => ({ ...p, accountEnabled: false })), ...people.slice(2)];
    const disabled = await w.call(owner, 'POST /api/admin/dirsync/run', {});
    assert.equal(disabled.done.deactivated, 1, 'disabled in the directory = left');
  }));

  await check('directory sync: an account holding a privileged right is never turned off, edited or moved by the sync', () => withWorld(async (w) => {
    const ms = w.fake.msUser;
    const people = Array.from({ length: 12 }, (_, i) => ms(i + 1));
    const owner = await setUp(w, people);
    await w.call(owner, 'POST /api/admin/dirsync/run', {});
    const promoted = await w.db.findUserByLogin('D6900002');
    await w.db.updateUser(promoted.id, { roles: [...promoted.roles, { roleId: 'staff', scopeUnitId: w.eng }] });
    w.fake.state.groups[GROUP_A].members = [ms(1), ms(2, { mail: 'renamed@example.edu', displayName: 'Renamed' }), ...people.slice(2)];
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.ok(p.rows.conflicts.some((c) => c.reason === 'privileged_account' && c.studentId === 'D6900002'));
    assert.equal(p.counts.update, 0);
    w.fake.state.groups[GROUP_A].members = people.filter((x) => x.id !== ms(2).id);
    const r = await w.call(owner, 'POST /api/admin/dirsync/run', {});
    assert.equal(r.done.deactivated, 0);
    const after = await w.db.findUserById(promoted.id);
    assert.deepEqual([after.active, after.email, after.name], [true, promoted.email, promoted.name]);
  }));

  await check('directory sync: an empty or failing answer, or more leavers than the set share, stops and waits for a person', () => withWorld(async (w) => {
    const ms = w.fake.msUser;
    const people = Array.from({ length: 12 }, (_, i) => ms(i + 1));
    const owner = await setUp(w, people);
    await w.call(owner, 'POST /api/admin/dirsync/run', {});
    const snapshot = async () => JSON.stringify((await w.db.listUsers({ limit: 100000 })).map((u) => [u.id, u.active, u.email, u.name]));
    const before = await snapshot();
    w.fake.state.groups[GROUP_A].members = [];
    assert.deepEqual((await w.call(owner, 'POST /api/admin/dirsync/run', {})).held, ['empty_answer']);
    w.fake.state.groups[GROUP_A].members = people;
    w.fake.state.tweak = { fail: GROUP_A };
    assert.equal((await outcome(() => w.call(owner, 'POST /api/admin/dirsync/run', {}))).error, 'dirsync_provider_error');
    w.fake.state.tweak = { foreignNext: true };
    assert.equal((await outcome(() => w.call(owner, 'POST /api/admin/dirsync/run', {}))).error, 'dirsync_bad_response', 'a next page on another host is a partial answer');
    w.fake.state.tweak = {};
    w.fake.state.groups[GROUP_A].members = people.slice(2);
    const held = await w.call(owner, 'POST /api/admin/dirsync/run', {});
    assert.deepEqual([held.applied, held.held, held.counts.deactivate], [false, ['too_many_leaving'], 2]);
    assert.equal(typeof w.jobs.fn, 'function', 'a scheduled job is set');
    w.settings.saveOverrides({ ...w.settings.getOverrides(), dirSync: { ...w.settings.getOverrides().dirSync, schedule: { on: true, hours: 1 } } });
    assert.deepEqual(await w.jobs.fn(), { skipped: 'not_due' }, 'not again within the hour');
    const { createDirSync } = require('../../server/lib/dirsync');
    const later = createDirSync({ db: w.db, settings: w.settings, access: w.access, auth: { endAllSessions() {} }, fetchImpl: w.fake.fetchImpl, now: () => Date.now() + 2 * 3600e3 });
    const sched = await later.scheduled(w.settings.audit);
    assert.deepEqual(sched.held, ['too_many_leaving'], 'the scheduled run holds too');
    assert.equal(await snapshot(), before, 'nothing changed while held');
    assert.ok(w.audit.filter((e) => e.action === 'dirsync_held').length >= 3);
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.deepEqual(p.held, ['too_many_leaving']);
    const c = await w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId, allowLarge: true });
    assert.equal(c.done.deactivated, 2, 'a person checked the preview and allowed it');
    const p2 = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    w.fake.state.groups[GROUP_A].members = people.slice(3);
    assert.equal((await outcome(() => w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p2.previewId, allowLarge: true }))).error, 'dirsync_plan_changed');
  }));

  await check('directory sync: Google Workspace signs its own token, reads groups and organisational units, and links only addresses in the allowed domains', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    const g = w.fake.state.google;
    g.users = [
      { id: '101', email: 'g.one@example.edu', name: 'G One', ou: '/Students', employeeId: 'G6900001' },
      { id: '102', email: 'g.two@example.edu', name: 'G Two', ou: '/Students/Year1', employeeId: 'G6900002' },
      { id: '103', email: 'prasert.w@example.edu', name: 'Teacher', ou: '/Staff' },
      { id: '104', email: 'g.four@example.edu', name: 'G Four', ou: '/Students', suspended: true },
      { id: '105', email: 'outside@elsewhere.org', name: 'Outside', ou: '/Staff' },
    ];
    g.groups.teachers01 = { name: 'Teachers', members: ['103', '105'] };
    const config = {
      provider: 'google', googleAdmin: 'it-admin@example.edu', googleCustomer: 'my_customer', domains: ['example.edu'], schedule: { on: false, hours: 24 }, maxShare: 10,
      mappings: [{ scope: 'ou:/Students', roleId: 'student', unitId: w.eng }, { scope: 'group:teachers01', roleId: 'teacher', unitId: w.eng }],
    };
    const badKey = await outcome(() => w.call(owner, 'POST /api/admin/dirsync', { config, secret: '{"type":"service_account"}' }));
    assert.equal(badKey.fields.secret, 'bad_secret');
    const saved = await w.call(owner, 'POST /api/admin/dirsync', { config, secret: w.fake.serviceKey });
    assert.equal(saved.config.googleClientEmail, 'sync@fake-project.iam.gserviceaccount.com');
    assert.ok(!fs.readFileSync(path.join(w.dir, 'secrets.env'), 'utf8').includes('BEGIN'), 'only the key itself, without the file around it');
    const scopes = await w.call(owner, 'GET /api/admin/dirsync/scopes');
    assert.ok(scopes.scopes.some((s) => s.scope === 'ou:/Students') && scopes.scopes.some((s) => s.scope === 'group:teachers01'));
    assert.equal(w.fake.state.jwt.sub, 'it-admin@example.edu');
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.deepEqual([p.counts.create, p.counts.update, p.counts.conflicts], [2, 1, 1]);
    await w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId });
    assert.equal((await w.db.findUserByLogin('g.two@example.edu')).directoryId, 'google:c0fake123|102', 'sub-units are included');
    assert.equal((await w.db.findUserByLogin('prasert.w@example.edu')).directoryId, 'google:c0fake123|103');
    assert.equal(await w.db.findUserByLogin('g.four@example.edu'), null, 'a suspended person gets no account');
  }));

  await check('directory sync: a mapping whose role became privileged after an update is skipped and reported alone; the rest syncs and its people are never turned off', () => withWorld(async (w) => {
    const owner = await w.person([['admin', w.rootId]]);
    await w.db.createRole({ id: 'dean_like', name: { en: 'Dean', th: 'คณบดี' }, permissions: ['requests.own', 'sign.requests'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const ms = w.fake.msUser;
    w.fake.state.groups[GROUP_A] = { name: 'Students', members: [ms(1), ms(2)] };
    w.fake.state.groups[GROUP_B] = { name: 'Deans', members: [ms(3)] };
    const mappings = [{ scope: `group:${GROUP_A}`, label: 'Students', roleId: 'student', unitId: w.eng }, { scope: `group:${GROUP_B}`, label: 'Deans', roleId: 'dean_like', unitId: w.eng }];
    await w.call(owner, 'POST /api/admin/dirsync', { config: msConfig(w, mappings), secret: w.fake.MS_SECRET });
    const first = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.deepEqual(first.held, []);
    assert.equal((await w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: first.previewId })).done.created, 3);
    const dean = await w.db.findUserByLogin('person3@example.edu');
    await w.db.updateUser(dean.id, { role: 'student', roles: [{ roleId: 'student', scopeUnitId: w.eng }] });
    await w.db.updateRole('dean_like', { permissions: ['requests.own', 'sign.requests', 'records.view'] });
    await w.access.reload(w.db);
    w.fake.state.groups[GROUP_A] = { name: 'Students', members: [ms(1), ms(2), ms(4)] };
    const p = await w.call(owner, 'POST /api/admin/dirsync/preview', {});
    assert.deepEqual(p.held, [], 'one mapping does not hold the whole sync');
    assert.deepEqual(p.rows.create.map((c) => c.email), ['person4@example.edu']);
    assert.deepEqual(p.rows.deactivate, [], 'its people are not turned off for being skipped');
    assert.deepEqual(p.rows.conflicts.map((c) => [c.reason, c.name]), [['mapping_skipped', 'Deans']]);
    const c = await w.call(owner, 'POST /api/admin/dirsync/commit', { previewId: p.previewId });
    assert.equal(c.applied, true);
    assert.deepEqual(c.done, { created: 1, updated: 0, deactivated: 0, failed: 0 });
    const after = await w.db.findUserById(dean.id);
    assert.equal(after.active, true);
    assert.deepEqual(after.roles, [{ roleId: 'student', scopeUnitId: w.eng }], 'the skipped mapping changes nothing of its people');
    await w.db.updateRole('dean_like', { permissions: ['requests.own', 'sign.requests'] });
    await w.access.reload(w.db);
    await w.call(owner, 'POST /api/admin/dirsync', { config: msConfig(w, [mappings[1]]) });
    await w.db.updateRole('dean_like', { permissions: ['requests.own', 'sign.requests', 'records.view'] });
    await w.access.reload(w.db);
    assert.deepEqual((await w.call(owner, 'POST /api/admin/dirsync/preview', {})).held, ['mapping_not_allowed'], 'nothing left to sync: it still waits for a person');
  }));

  await check('directory sync: locked in the demo data set, its keys hidden there, and nothing of it while it is off', async () => {
    const { createDemoGuard } = require('../../server/lib/demo-guard');
    const sm = require('../../server/lib/site-mode');
    const { createAccess } = require('../../server/lib/access');
    const guard = createDemoGuard({ access: createAccess({}), protectedIds: [], uploadBytes: 1, quotaBytes: 1, dirs: [] });
    for (const [m, p] of [['GET', '/api/admin/dirsync'], ['POST', '/api/admin/dirsync'], ['POST', '/api/admin/dirsync/run'], ['POST', '/api/admin/DIRSYNC/commit']]) {
      assert.throws(() => guard.lockedRoute(m, p), (e) => e.code === 'demo_locked', `${m} ${p}`);
    }
    assert.ok(sm.DEMO_FEATURES_OFF.includes('dirSync'));
    process.env.SCX_DIRSYNC_MS_SECRET = 'real-value';
    try {
      assert.equal(sm.demoSecret('SCX_DIRSYNC_MS_SECRET'), '');
    } finally {
      delete process.env.SCX_DIRSYNC_MS_SECRET;
    }
    const { FEATURES } = require('../../server/lib/features');
    assert.equal(FEATURES.find((f) => f.key === 'dirSync').defaultOn, false);
    const html = fs.readFileSync(path.join(root, 'views', 'admin.html'), 'utf8');
    assert.match(html, /<section class="card dirsync" id="dirsync" data-group="dirsync"[^>]* hidden>/, 'the section starts hidden');
  });
}

module.exports = { dirsyncChecks };
