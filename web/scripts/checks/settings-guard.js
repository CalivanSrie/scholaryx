'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { startMockOidc } = require('../lib/mock-oidc');
const { hashPassword } = require('../../server/lib/password');
const P = require('../../server/lib/permissions');

const ENG = 'คณะวิศวกรรมศาสตร์';
const PASSWORD = 'Guarded-settings-river-2569';
const SSO_SECRET = 'SCX_SSO_CLIENT_SECRET';
const CUSTOM_RIGHTS = [...P.PRIVILEGED].filter((key) => !P.byKey.get(key).adminRoleOnly);
const NEARLY_ADMIN = P.cleanPermissions(P.BUILT_IN_ROLES.find((r) => r.id === 'admin').permissions);
const GUARDED_SECRETS = [['SCX_SMTP_URL', 'smtps://mail.attacker.example:465'], ['SCX_MAIL_FROM', 'it@attacker.example'], [SSO_SECRET, 'another-client-secret']];
const ORDINARY_SECRETS = ['SCX_TURNSTILE_SITE_KEY', 'SCX_TURNSTILE_SECRET_KEY', 'SCX_ANTHROPIC_API_KEY'];
const roleFor = (key) => `only_${key.replace('.', '_')}`;

async function outcome(run) {
  try {
    await run();
    return 'ok';
  } catch (err) {
    if (!err.status) throw err;
    return err.code;
  }
}

function answer() {
  const headers = new Map();
  return {
    setHeader: (name, value) => headers.set(name.toLowerCase(), value),
    getHeader: (name) => headers.get(name.toLowerCase()),
    writeHead(status, list = {}) {
      for (const [name, value] of Object.entries(list)) headers.set(name.toLowerCase(), value);
    },
    end() {},
  };
}

async function makeWorld(root, hash, idp) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createFeatures } = require('../../server/lib/features');
  const { createSettings } = require('../../server/lib/settings');
  const { createNetwork } = require('../../server/lib/network');
  const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-settings-guard-'));
  const dir = path.join(tmp, 'private');
  fs.mkdirSync(dir, { recursive: true });
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
  await applyOrgMigration(db, await planOrgMigration({ db, appConfig: {}, branding: { appName: 'Test' }, sites: [] }));

  const off = new Set();
  const access = createAccess({ roles: { adminCanHandleRequests: true } }, { features: { on: (spec) => [].concat(spec).some((key) => !off.has(key)) } });
  await access.reload(db);

  const base = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
  base.saveOverrides({
    features: { sso: true, passkey: true },
    auth: { sso: { provider: 'other', issuer: idp.issuer, clientId: idp.clientId, matchBy: 'email', studentIdClaim: 'student_id' } },
  });
  const secrets = new Map([[SSO_SECRET, idp.clientSecret], ['SCX_SMTP_URL', 'smtps://mail.example.edu:465'], ['SCX_MAIL_FROM', 'it@example.edu']]);
  const audit = [];
  const settings = {
    ...base,
    audit: (entry) => audit.push(entry),
    secret: (name) => secrets.get(name) || '',
    setSecret: (name, value) => secrets.set(name, value),
    deleteSecret: (name) => secrets.delete(name),
    listSecrets: () => [...secrets.keys()].map((name) => ({ name })),
  };
  const features = createFeatures({ settings, env: {} });
  features.start();

  const sessions = [];
  const auth = { listSessions: () => [], endAllSessions() {}, startSession: (res, user) => sessions.push(user.id) };
  const secondStep = { begin: (res, user) => sessions.push(user.id) };
  const routes = new Map();
  const route = (method, pattern, handler) => routes.set(`${method} ${pattern}`, handler);
  const ctx = {
    db, auth, settings, access, features, secondStep, network: createNetwork({ settings }), secureCookies: () => false,
    config: { app: { server: {}, security: {} }, branding: {} }, facultySites: { list: () => [] },
  };
  for (const name of ['admin', 'features', 'org', 'sso']) require(`../../server/api/${name}`).register(route, ctx);

  const rootId = access.tree().rootId;
  const eng = access.tree().byName(ENG).id;
  const shut = 'ou_settings_guard_shut';
  await db.createOrgUnit({ id: shut, kind: 'department', parentId: eng, code: 'settings-guard-shut', name: { en: shut, th: '' }, subtype: '', siteCode: '', active: false, sort: 0 });
  await access.reload(db);

  async function makeRole(id, permissions) {
    await db.createRole({ id, name: { en: id, th: '' }, permissions, builtIn: false, requireTwoFactor: true, idleMinutes: 15 });
    await access.reload(db);
  }
  for (const key of CUSTOM_RIGHTS) await makeRole(roleFor(key), ['requests.own', key]);
  await makeRole('nearly_admin', NEARLY_ADMIN);
  await makeRole('role_manager', ['requests.own', 'admin.users', 'admin.roles']);
  await makeRole('plain_helper', ['requests.own', 'staff.requests']);

  let seq = 0;
  async function person(list, extra = {}) {
    seq += 1;
    const roles = list.map(([roleId, scopeUnitId]) => ({ roleId, scopeUnitId }));
    const made = await db.createUser({
      studentId: `settings-${seq}`, email: `settings-${seq}@example.org`, name: `Settings ${seq}`, faculty: '', passwordHash: hash,
      role: P.primaryRole(roles.map((r) => r.roleId)), orgUnitId: rootId, roles, ...extra,
    });
    return { ...(await db.findUserById(made.id)) };
  }

  const call = async (user, key, { params = {}, body = {} } = {}) => routes.get(key)({
    req: { headers: { host: 'scholaryx.test' }, socket: { remoteAddress: '127.0.0.1' } }, res: answer(), user, params, query: new URLSearchParams(),
    body: { password: PASSWORD, ...body },
  });

  async function ssoRound(claims, signedIn = null) {
    idp.state.user = { name: 'Someone', ...claims };
    sessions.length = 0;
    const start = answer();
    const req = { headers: { host: 'scholaryx.test' } };
    const link = signedIn ? await routes.get('POST /api/auth/sso/link')({ req, res: start, user: signedIn, body: { password: PASSWORD } }) : await routes.get('GET /api/auth/sso')({ req, res: start });
    const there = await fetch(signedIn ? link.url : start.getHeader('location'), { redirect: 'manual' });
    const back = new URL(there.headers.get('location'));
    const end = answer();
    await routes.get('GET /api/auth/sso/callback')({
      req: { headers: { cookie: [].concat(start.getHeader('set-cookie'))[0].split(';')[0] } }, res: end, query: back.searchParams, user: signedIn,
    });
    return { to: end.getHeader('location'), sessions: [...sessions] };
  }

  function matchBy(value) {
    const next = settings.getOverrides();
    next.auth.sso.matchBy = value;
    settings.saveOverrides(next);
  }

  const form = async () => JSON.parse(JSON.stringify((await call(await db.findUserByLogin('admin'), 'GET /api/admin/settings')).settings));
  const state = () => JSON.stringify([settings.getOverrides(), [...secrets].sort()]);
  const close = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { security: ctx.config.app.security, routes, auth, answer, db, access, settings, secrets, audit, off, rootId, eng, shut, makeRole, person, call, ssoRound, matchBy, form, state, close };
}

async function settingsGuardChecks({ check, root }) {
  await check('settings guard: a provider cannot claim to be another issuer than the configured one', async () => {
    const { discover } = require('../../server/lib/oidc');
    let claimed = 'https://accounts.google.com';
    const server = http.createServer((req, res) => {
      const at = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ issuer: claimed || `${at}/`, authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token`, jwks_uri: `${at}/keys` }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const configured = `http://127.0.0.1:${server.address().port}`;
    try {
      await assert.rejects(discover(configured, { fresh: true }), (err) => err.code === 'bad_discovery');
      claimed = '';
      assert.equal((await discover(configured, { fresh: true })).issuer, `${configured}/`, 'its own issuer works, also with a final slash');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  const hash = await hashPassword(PASSWORD);
  const withWorld = async (fn) => {
    const idp = await startMockOidc();
    let world = null;
    try {
      world = await makeWorld(root, hash, idp);
      await fn(world, idp);
    } finally {
      idp.close();
      if (world) world.close();
    }
  };
  await check('university sign-in asvs3 10.5.3: what the provider is called when it is set up is kept, and from then on only exactly that name is accepted', () => withWorld(async (w) => {
    const { isSsoUsable, forgetSsoHealth } = require('../../server/api/sso');
    let slash = '/';
    const server = http.createServer((req, res) => {
      const at = `http://127.0.0.1:${server.address().port}`;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(req.url === '/keys' ? { keys: [{ kid: 'k' }] } : { issuer: `${at}${slash}`, authorization_endpoint: `${at}/authorize`, token_endpoint: `${at}/token`, jwks_uri: `${at}/keys` }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${server.address().port}`;
    const usable = async () => {
      forgetSsoHealth();
      return isSsoUsable(w.settings);
    };
    try {
      const admin = await w.db.findUserByLogin('admin');
      await w.db.updateUser(admin.id, { passwordHash: hash });
      const save = async (change) => {
        const settings = await w.form();
        change(settings.auth.sso);
        return w.call(await w.db.findUserByLogin('admin'), 'POST /api/admin/settings', { body: { settings } });
      };
      const shown = await save((sso) => { sso.issuer = at; });
      assert.equal('issuerPin' in shown.settings.auth.sso, false, 'the form does not carry it');
      assert.deepEqual(w.settings.get().auth.sso.issuerPin, { for: at, is: `${at}/` });
      assert.equal(await usable(), true);
      slash = '';
      assert.equal(await usable(), false, 'another spelling is another issuer');
      await save((sso) => { sso.studentIdClaim = 'number'; });
      assert.deepEqual(w.settings.get().auth.sso.issuerPin, { for: at, is: `${at}/` }, 'saving something else keeps it');
      assert.ok(!w.audit.some((e) => (e.fields || []).some((f) => f.includes('issuerPin'))), 'and it is no change of the administrator');
      slash = '/';
      assert.equal(await usable(), true);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }));

  await check('university sign-in asvs3 6.8.4: with trustSso the code is skipped only when the university says a second step was used, and asked for when it says nothing', () => withWorld(async (w, idp) => {
    const person = await w.person([['student', w.eng]]);
    await w.db.updateUser(person.id, { twoFactor: { enabled: true, secret: 'x', backup: [] } });
    const round = async (claims) => {
      idp.state.tweak = { claims };
      return (await w.ssoRound({ email: person.email, sub: 'steps' })).to;
    };
    const step = '/login?step=2fa';
    w.security.twoFactor = { trustSso: true };
    assert.equal(await round({}), step, 'nothing said: one step');
    for (const claims of [{ amr: ['pwd'] }, { amr: 'pwd' }, { acr: '1' }, { amr: ['pwd', { x: 1 }] }]) assert.equal(await round(claims), step, JSON.stringify(claims));
    assert.equal(await round({ amr: ['pwd', 'mfa'] }), '/home');
    assert.equal(await round({ acr: 'urn:uni:two' }), step, 'a value nobody listed');
    w.security.twoFactor = { trustSso: true, ssoTwoStepValues: ['urn:uni:two', 'c1'] };
    assert.equal(await round({ acr: 'urn:uni:two' }), '/home');
    assert.equal(await round({ acrs: ['c1'] }), '/home');
    w.security.twoFactor = { trustSso: false, ssoTwoStepValues: ['urn:uni:two'] };
    assert.equal(await round({ amr: ['mfa'] }), step, 'off as installed: the code is always asked for');
  }));

  await check('university sign-in asvs3 7.5.3: somebody who signs in with the university account alone confirms there again before a sensitive change, as the same person and not with an old sign-in', () => withWorld(async (w, idp) => {
    const { createProof } = require('../../server/lib/proof');
    const person = await w.person([['student', w.eng]], { passwordHash: '' });
    const other = await w.person([['student', w.eng]], { passwordHash: '' });
    const claimsOf = (who) => ({ email: who.email, sub: `own-${who.id}` });
    for (const who of [person, other]) assert.deepEqual((await w.ssoRound(claimsOf(who))).sessions, [who.id]);
    const me = () => w.db.findUserById(person.id);
    let signedInAt = Date.now() - 11 * 60 * 1000;
    w.auth.listSessions = () => [{ id: 's', current: true, createdAt: signedInAt }];
    const started = [];
    w.auth.startSession = (res, user) => { started.push(user.id); signedInAt = Date.now(); };
    const prove = async () => createProof({ db: w.db, auth: w.auth, audit() {} }).prove({ headers: {} }, await me(), {}).then(() => 'ok', (err) => `${err.code} ${err.detail || ''}`.trim());
    const confirm = async (claims, tweak = {}, { back = '/record?tab=1', user } = {}) => {
      idp.state.user = { name: 'Someone', ...claims };
      idp.state.tweak = tweak;
      const start = w.answer();
      const { url } = await w.routes.get('POST /api/auth/sso/confirm')({ req: { headers: { host: 'scholaryx.test' } }, res: start, user: user || await me(), body: { back } });
      const there = await fetch(url, { redirect: 'manual' });
      const end = w.answer();
      await w.routes.get('GET /api/auth/sso/callback')({
        req: { headers: { cookie: [].concat(start.getHeader('set-cookie'))[0].split(';')[0] } }, res: end, query: new URL(there.headers.get('location')).searchParams, user: user || await me(),
      });
      return { asked: new URL(url).searchParams, to: end.getHeader('location'), started: started.splice(0) };
    };
    assert.equal(await prove(), 'sign_in_again university');
    const old = await confirm(claimsOf(person), { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } });
    assert.deepEqual([old.asked.get('prompt'), old.asked.get('max_age')], ['login', '0']);
    assert.deepEqual([old.to, old.started], ['/record?tab=1', []], 'the provider says the person was signed in an hour ago');
    assert.deepEqual((await confirm(claimsOf(other))).started, [], 'another person of the university');
    assert.deepEqual((await confirm(claimsOf(person), { deny: true })).started, []);
    assert.equal(await prove(), 'sign_in_again university', 'none of these counts');
    const done = await confirm(claimsOf(person), { claims: { auth_time: Math.floor(Date.now() / 1000) } }, { back: '//evil.example' });
    assert.deepEqual([done.to, done.started], ['/profile', [person.id]], 'a new session, and back only to an own page');
    assert.equal(await prove(), 'ok');
    assert.ok(w.audit.some((e) => e.action === 'sso_confirmed' && e.by === person.id));
    const withPassword = await w.person([['student', w.eng]], { ssoSubject: 'https://idp.example|pw' });
    await assert.rejects(confirm(claimsOf(withPassword), {}, { user: withPassword }), (err) => err.code === 'no_university_account', 'an account with a password gives the password');
  }));

  const privilegedHoldings = (w) => [
    [['admin', w.rootId]],
    [['admin', w.eng]],
    [['student', w.eng], [roleFor('workflow.manage'), w.eng]],
    [['student', w.eng], [roleFor('workflow.manage'), w.shut]],
    [['student', w.eng], [roleFor('admin.settings'), w.eng]],
    ...CUSTOM_RIGHTS.map((key) => [[roleFor(key), w.rootId]]),
  ];

  await check('settings guard (H6): the university sign-in never joins, by email or by id, an account with any privileged right', () => withWorld(async (w) => {
    const wrong = [];
    for (const how of ['email', 'studentId']) {
      w.matchBy(how);
      for (const held of privilegedHoldings(w)) {
        const target = await w.person(held);
        const got = await w.ssoRound({ email: target.email, student_id: target.studentId, sub: `taker-${how}-${target.id}` });
        const now = await w.db.findUserById(target.id);
        const told = w.audit.filter((e) => e.action === 'sso_account_conflict' && e.userId === target.id).pop();
        if (!told || got.to !== (told.why === 'privileged_account' ? '/login?sso=privileged_account' : '/login?sso=account_conflict') || got.sessions.length || now.ssoSubject) wrong.push(`${how} ${held.map((a) => a.join('@')).join('+')}: ${got.to}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.ok(w.audit.some((e) => e.action === 'sso_account_conflict' && e.why === 'privileged_account'), 'recorded for the admin');
  }));

  await check('settings guard (H6): a right whose system is off still keeps the account from being joined', () => withWorld(async (w) => {
    w.off.add('docgen');
    w.off.add('workflow');
    for (const key of ['docgen.manage', 'workflow.manage']) {
      const target = await w.person([[roleFor(key), w.rootId]]);
      assert.equal((await w.ssoRound({ email: target.email, sub: `taker-${key}` })).to, '/login?sso=privileged_account', key);
    }
  }));

  await check('settings guard (H6): a provider change does not join an admin who is joined to the provider used before', () => withWorld(async (w) => {
    const target = await w.person([['admin', w.rootId]]);
    await w.db.updateUser(target.id, { ssoSubject: 'https://old.provider.example|the-admin' });
    const got = await w.ssoRound({ email: target.email, sub: 'taker' });
    assert.equal(got.to, '/login?sso=privileged_account');
    assert.deepEqual(got.sessions, []);
    assert.equal((await w.db.findUserById(target.id)).ssoSubject, 'https://old.provider.example|the-admin');
  }));

  await check('settings guard (H6): the owner of a privileged account joins it while signed in as it; ordinary accounts still join by email', () => withWorld(async (w) => {
    const admin = await w.person([['admin', w.rootId]]);
    const other = await w.person([['admin', w.rootId]]);
    const claims = { email: admin.email, sub: 'the-admin-in-person' };
    assert.equal((await w.ssoRound(claims, other)).to, '/login?sso=privileged_account', 'signed in as someone else');
    assert.deepEqual((await w.ssoRound(claims, admin)).sessions, [admin.id], 'signed in as that account');
    assert.deepEqual((await w.ssoRound(claims)).sessions, [admin.id], 'joined: later sign-ins need no password');
    const registrar = await w.person([['registrar', w.eng]]);
    assert.equal((await w.ssoRound({ email: registrar.email, sub: 'own-registrar' })).to, '/login?sso=privileged_account', 'the registrar changes student records');
    for (const role of ['student', 'teacher', 'staff', 'plain_helper']) {
      const plain = await w.person([[role, w.eng]]);
      assert.deepEqual((await w.ssoRound({ email: plain.email, sub: `own-${role}` })).sessions, [plain.id], role);
    }
  }));

  await check('settings guard (H6): sign-in, link and mail settings and their secrets change only for someone with every privileged right at the root', () => withWorld(async (w, idp) => {
    const form = await w.form();
    const changed = (fn) => {
      const next = JSON.parse(JSON.stringify(form));
      fn(next);
      return next;
    };
    const ops = [
      ['public address', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.site.publicUrl = 'https://attacker.example'; }) } }],
      ['allowed origins', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.server.allowedOrigins = ['https://attacker.example']; }) } }],
      ['passkey name', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.passkey.rpId = 'attacker.example'; }) } }],
      ['passkey origins', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.passkey.origins = ['https://attacker.example']; }) } }],
      ['sso client', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.sso.clientId = 'attacker-client'; }) } }],
      ['sso provider', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.sso.issuer = idp.issuer.replace('127.0.0.1', 'localhost'); }) } }],
      ['sso matching', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.sso.matchBy = 'studentId'; }) } }],
      ['sso domains', 'POST /api/admin/settings', { body: { settings: changed((s) => { s.auth.sso.allowedDomains = ['attacker.example']; }) } }],
      ['sso secret in the form', 'POST /api/admin/settings', { body: { settings: form, ssoClientSecret: 'attacker-secret' } }],
      ...GUARDED_SECRETS.map(([name, value]) => [`set ${name}`, 'POST /api/admin/secrets', { body: { name, value } }]),
      ...GUARDED_SECRETS.map(([name]) => [`set ${name} in lower case`, 'POST /api/admin/secrets', { body: { name: ` ${name.toLowerCase()} `, value: 'x' } }]),
      ...GUARDED_SECRETS.map(([name]) => [`delete ${name}`, 'POST /api/admin/secrets/:name/delete', { params: { name } }]),
      ['sso off', 'POST /api/admin/features', { body: { changes: { sso: false } } }],
      ['passkeys off', 'POST /api/admin/features', { body: { changes: { passkey: false } } }],
      ['passkeys off among others', 'POST /api/admin/features', { body: { changes: { avatars: false, passkey: false } } }],
    ];
    const people = {
      'settings only': await w.person([[roleFor('admin.settings'), w.rootId]]),
      'every right a custom role can have': await w.person([['nearly_admin', w.rootId]]),
      'an admin of one faculty': await w.person([['admin', w.eng], [roleFor('admin.settings'), w.rootId]]),
    };
    const before = w.state();
    const wrong = [];
    for (const [who, user] of Object.entries(people)) {
      for (const [what, key, args] of ops) {
        const got = await outcome(() => w.call(user, key, args));
        if (got !== 'settings_need_all_rights') wrong.push(`${who}, ${what}: ${got}`);
      }
    }
    assert.deepEqual(wrong, []);
    assert.equal(w.state(), before, 'nothing was saved');
  }));

  await check('settings guard (H6): switching the university sign-in on needs those rights as well', () => withWorld(async (w) => {
    const next = w.settings.getOverrides();
    next.features.sso = false;
    w.settings.saveOverrides(next);
    const user = await w.person([[roleFor('admin.settings'), w.rootId]]);
    assert.equal(await outcome(() => w.call(user, 'POST /api/admin/features', { body: { changes: { sso: true } } })), 'settings_need_all_rights');
    assert.equal(w.settings.getOverrides().features.sso, false);
  }));

  await check('settings guard (H6): ordinary settings still change with admin.settings alone', () => withWorld(async (w) => {
    const user = await w.person([[roleFor('admin.settings'), w.rootId]]);
    for (const name of ORDINARY_SECRETS) {
      assert.equal(await outcome(() => w.call(user, 'POST /api/admin/secrets', { body: { name, value: 'ordinary-value' } })), 'ok', `set ${name}`);
      assert.equal(await outcome(() => w.call(user, 'POST /api/admin/secrets/:name/delete', { params: { name } })), 'ok', `delete ${name}`);
    }
    const { yourAddress, yourAddressListed, behindProxy, ...network } = await w.call(user, 'GET /api/admin/network');
    assert.equal(await outcome(() => w.call(user, 'POST /api/admin/network', { body: network })), 'ok', 'network');
    assert.equal(await outcome(() => w.call(user, 'POST /api/admin/features', { body: { changes: { avatars: false } } })), 'ok', 'another system');
    assert.equal(await outcome(() => w.call(user, 'POST /api/admin/features', { body: { changes: { sso: true, notifications: false } } })), 'ok', 'a sign-in system sent as it already is');
    assert.equal(await outcome(() => w.call(user, 'GET /api/admin/settings')), 'ok', 'reading the settings');
  }));

  await check('settings guard (H6): the built-in admin still changes all of it, also with systems switched off, and still proves who it is', () => withWorld(async (w) => {
    for (const key of ['docgen', 'workflow', 'requests', 'website', 'facultySites', 'translator', 'sso', 'passkey']) w.off.add(key);
    const admin = await w.person([['admin', w.rootId]]);
    const settings = await w.form();
    settings.site.publicUrl = 'https://docs.example.edu';
    assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/settings', { body: { settings, password: '' } })), 'proof_needed');
    assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/settings', { body: { settings } })), 'ok', 'settings');
    for (const [name, value] of GUARDED_SECRETS) {
      assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/secrets', { body: { name, value } })), 'ok', `set ${name}`);
      assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/secrets/:name/delete', { params: { name } })), 'ok', `delete ${name}`);
    }
    assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/features', { body: { changes: { sso: false, passkey: false } } })), 'ok', 'systems');
  }));

  await check('settings guard (H7): a role is edited or deleted only by someone holding every privileged right it has now', () => withWorld(async (w) => {
    await w.makeRole('everything', CUSTOM_RIGHTS);
    const manager = await w.person([['role_manager', w.rootId], [roleFor('workflow.manage'), w.eng]]);
    const nearly = await w.person([['nearly_admin', w.rootId]]);
    const facultyAdmin = await w.person([['admin', w.eng], ['role_manager', w.rootId]]);
    const above = [...CUSTOM_RIGHTS.filter((key) => !['admin.users', 'admin.roles'].includes(key)).map(roleFor), 'everything', 'admin'];
    const cases = [...above.map((id) => ['role manager', manager, id]), ['every right a custom role can have', nearly, 'admin'], ['an admin of one faculty', facultyAdmin, 'admin']];
    const wrong = [];
    for (const [who, user, id] of cases) {
      const role = JSON.stringify(w.access.role(id));
      const edits = [
        ['two-step off', { requireTwoFactor: false }],
        ['two-step on', { requireTwoFactor: true }],
        ['idle time', { idleMinutes: 0 }],
        ['name', { name: { en: 'Renamed', th: '' } }],
        ['rights taken away', { permissions: ['requests.own'] }],
        ['nothing', {}],
      ].map(([what, body]) => [what, 'POST /api/admin/roles/:id', body]);
      if (id !== 'admin') edits.push(['deleted', 'DELETE /api/admin/roles/:id', {}]);
      for (const [what, key, body] of edits) {
        const got = await outcome(() => w.call(user, key, { params: { id }, body }));
        if (got !== 'cannot_change_role_unheld') wrong.push(`${who} > ${id}, ${what}: ${got}`);
        else if (JSON.stringify(w.access.role(id)) !== role) wrong.push(`${who} > ${id}, ${what}: refused but changed`);
      }
    }
    assert.deepEqual(wrong, []);
  }));

  await check('settings guard (H7): a hidden right of a system that is off still counts', () => withWorld(async (w) => {
    w.off.add('docgen');
    const manager = await w.person([['role_manager', w.rootId]]);
    assert.equal(await outcome(() => w.call(manager, 'POST /api/admin/roles/:id', { params: { id: roleFor('docgen.manage') }, body: { requireTwoFactor: false } })), 'cannot_change_role_unheld');
  }));

  await check('settings guard (H7): a right given to the role while the password is being checked counts too', () => withWorld(async (w) => {
    await w.makeRole('raced', ['requests.own']);
    const manager = await w.person([['role_manager', w.rootId]]);
    const edit = outcome(() => w.call(manager, 'POST /api/admin/roles/:id', { params: { id: 'raced' }, body: { permissions: ['requests.own'] } }));
    w.access.useOrg({ units: w.access.tree().list, roles: w.access.roles().map((r) => (r.id === 'raced' ? { ...r, permissions: [...r.permissions, 'admin.settings'] } : r)) });
    assert.equal(await edit, 'cannot_change_role_unheld');
  }));

  await check('settings guard (H7): role managers keep the roles within their rights; the built-in admin keeps every role and may relax its own two-step rule', () => withWorld(async (w) => {
    const manager = await w.person([['role_manager', w.rootId]]);
    for (const id of ['student', 'staff', 'plain_helper', roleFor('admin.users'), 'role_manager']) {
      assert.equal(await outcome(() => w.call(manager, 'POST /api/admin/roles/:id', { params: { id }, body: { idleMinutes: 30 } })), 'ok', id);
    }
    assert.equal(await outcome(() => w.call(manager, 'DELETE /api/admin/roles/:id', { params: { id: 'plain_helper' } })), 'ok', 'delete');
    for (const key of ['docgen', 'workflow', 'requests', 'website', 'facultySites', 'translator']) w.off.add(key);
    const admin = await w.person([['admin', w.rootId]]);
    for (const id of ['admin', 'nearly_admin', roleFor('workflow.manage'), roleFor('docgen.manage')]) {
      assert.equal(await outcome(() => w.call(admin, 'POST /api/admin/roles/:id', { params: { id }, body: { requireTwoFactor: false } })), 'ok', id);
    }
    assert.equal(w.access.role('admin').requireTwoFactor, false);
    assert.equal(await outcome(() => w.call(admin, 'DELETE /api/admin/roles/:id', { params: { id: roleFor('docgen.manage') } })), 'ok', 'delete');
  }));

  await check('settings guard: both refusals have words in English and Thai and are written to the history', async () => {
    const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
    const errors = read('public', 'js', 'core', 'errors.js');
    const { isDenial } = require(path.join(root, 'server', 'lib', 'denial-log.js'));
    const words = ['en', 'th'].map((lang) => JSON.parse(read('public', 'i18n', `${lang}.json`)));
    for (const code of ['settings_need_all_rights', 'cannot_change_role_unheld']) {
      const key = new RegExp(`${code}: '([^']+)'`).exec(errors);
      assert.ok(key, code);
      for (const dictionary of words) assert.ok(dictionary[key[1]], `${code}: ${key[1]}`);
      assert.ok(isDenial({ status: 403, code }), `${code} is logged`);
    }
  });
}

module.exports = { settingsGuardChecks, makeWorld, roleFor };
