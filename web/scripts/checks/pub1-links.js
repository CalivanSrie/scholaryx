// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { SAMPLE_SEED } = require('../lib/fixtures');
const { startMockOidc } = require('../lib/mock-oidc');
const { hashPassword, verifyPassword } = require('../../server/lib/password');
const P = require('../../server/lib/permissions');

const PASSWORD = 'Guarded-links-river-2569';
const NEXT = 'A-new-river-password-2570';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FLOOD = 10050;
const CAMPUS = '203.0.113.7';
const SITE = 'http://localhost';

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

const cookieOf = (res) => [].concat(res.getHeader('set-cookie'))[0].split(';')[0];

async function makeWorld(root, hash, idp) {
  const { createDb } = require('../../server/db');
  const { createAccess } = require('../../server/lib/access');
  const { createSettings } = require('../../server/lib/settings');
  const { createNetwork } = require('../../server/lib/network');
  const { createProtectedHolds } = require('../../server/lib/protected-holds');
  const { createInvites } = require('../../server/lib/invites');
  const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-links-'));
  const dir = path.join(tmp, 'private');
  fs.mkdirSync(dir, { recursive: true });
  const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: SAMPLE_SEED } }, { root });
  const appConfig = { security: { twoFactor: { requiredRoles: ['admin', 'staff'] } } };
  await applyOrgMigration(db, await planOrgMigration({ db, appConfig, branding: { appName: 'Test' }, sites: [] }));
  const access = createAccess(appConfig);
  await access.reload(db);
  const base = createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
  base.saveOverrides({
    features: { sso: true, passkey: true },
    auth: {
      sso: { enabled: true, provider: 'other', issuer: idp.issuer, clientId: idp.clientId, matchBy: 'email', studentIdClaim: 'student_id' },
      passkey: { enabled: true },
    },
    network: { allowlist: [{ address: CAMPUS, note: 'campus' }] },
  });
  const audit = [];
  const settings = { ...base, privateDir: dir, audit: (entry) => audit.push(entry), secret: (name) => (name === 'SCX_SSO_CLIENT_SECRET' ? idp.clientSecret : '') };
  const sent = [];
  const mail = {
    passwordResetReady: () => true,
    invitation: (to, token) => sent.push({ kind: 'invite', to: to.id, token }),
    passwordReset: (to, token) => sent.push({ kind: 'reset', to: to.id, token }),
  };
  const sessions = [];
  const auth = {
    listSessions: () => [{ id: 'here', current: true, createdAt: Date.now() }],
    endAllSessions() {},
    startSession: (res, user) => sessions.push(user.id),
  };
  const protectedHolds = createProtectedHolds({ db, settings, access });
  const routes = new Map();
  const route = (method, pattern, handler) => routes.set(`${method} ${pattern}`, handler);
  const ctx = {
    db, auth, settings, access, mail, protectedHolds, network: createNetwork({ settings }), secureCookies: () => false,
    secondStep: { begin: (res, user) => sessions.push(user.id) }, rateLimits: { take() {} },
    config: { app: { server: {}, security: {} }, branding: {} }, facultySites: { list: () => [] },
  };
  for (const name of ['invites', 'reset', 'sso', 'passkey']) require(`../../server/api/${name}`).register(route, ctx);

  const rootId = access.tree().rootId;
  let seq = 0;
  async function person(roleIds, extra = {}) {
    seq += 1;
    const roles = roleIds.map((roleId) => ({ roleId, scopeUnitId: rootId }));
    const made = await db.createUser({
      studentId: `links-${seq}`, email: `links-${seq}@example.org`, name: `Links ${seq}`, faculty: '', passwordHash: hash,
      role: P.primaryRole(roleIds), orgUnitId: rootId, roles,
    });
    if (Object.keys(extra).length) await db.updateUser(made.id, extra);
    return { ...(await db.findUserById(made.id)) };
  }
  const reqFrom = (address, cookie = '') => ({ headers: { host: 'localhost', ...(cookie ? { cookie } : {}) }, socket: { remoteAddress: address } });
  const call = async (key, { user = null, params = {}, body = {}, address = '127.0.0.1', res = answer(), query = new URLSearchParams(), cookie = '' } = {}) =>
    routes.get(key)({ req: reqFrom(address, cookie), res, user, params, body, query });
  const invite = (by, target, body = { password: PASSWORD }) => call('POST /api/admin/users/:id/invite', { user: by, params: { id: target.id }, body });
  const setPassword = (token, password = NEXT) => outcome(() => call('POST /api/auth/reset', { body: { token, password } }));
  const invitedAgo = async (target, by, ms) => {
    await createInvites({ db, settings, mail }, { now: () => Date.now() - ms }).send(target, by);
    return sent.at(-1).token;
  };
  const forgot = async (target) => {
    await call('POST /api/auth/forgot', { body: { identifier: target.email } });
    return sent.at(-1).token;
  };

  async function startSso({ address = '127.0.0.1', link = null, body = { password: PASSWORD } } = {}) {
    const res = answer();
    if (link) return { to: (await call('POST /api/auth/sso/link', { user: link, body, address, res })).url, cookie: cookieOf(res) };
    await call('GET /api/auth/sso', { address, res });
    return { to: res.getHeader('location'), cookie: cookieOf(res) };
  }
  async function finishSso(start, { user = null } = {}) {
    sessions.length = 0;
    const there = await fetch(start.to, { redirect: 'manual' });
    const res = answer();
    await call('GET /api/auth/sso/callback', { user, res, query: new URL(there.headers.get('location')).searchParams, cookie: start.cookie });
    return { to: res.getHeader('location'), sessions: [...sessions] };
  }
  const giveUp = (start) => call('GET /api/auth/sso/callback', {
    query: new URLSearchParams({ error: 'access_denied', state: new URL(start.to).searchParams.get('state') }), cookie: start.cookie,
  });
  const comesAs = (target, sub = `sub-${target.id}`) => {
    idp.state.user = { email: target.email, name: target.name, student_id: target.studentId, sub };
  };
  const close = () => fs.rmSync(tmp, { recursive: true, force: true });
  return { ctx, route, settings, db, access, audit, sent, protectedHolds, person, call, invite, setPassword, invitedAgo, forgot, startSso, finishSso, giveUp, comesAs, close };
}

async function count429(times, start) {
  let refused = 0;
  for (let i = 0; i < times; i += 1) {
    try {
      await start(i);
    } catch (err) {
      if (err.status !== 429) throw err;
      assert.ok(err.retryAfter > 0, 'says how long to wait');
      refused += 1;
    }
  }
  return refused;
}

const neighbour = (i) => `2001:db8:5:5:${(i >> 8).toString(16)}:${(i & 255).toString(16)}::1`;
const clientData = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin: SITE })).toString('base64url');

async function linkChecks({ check, withWorld }) {
  await check('invitation links: a password set on the sixth day pauses protected access for 24 hours from that moment', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const invited = await w.person(['student'], { passwordHash: '' });
    const token = await w.invitedAgo(invited, admin, 6 * DAY);
    assert.equal(w.protectedHolds.heldUntil(invited), 0, 'no pause is running any more');
    const at = Date.now();
    assert.equal(await w.setPassword(token), 'ok');
    const until = w.protectedHolds.heldUntil(await w.db.findUserById(invited.id));
    assert.ok(until >= at + DAY && until <= Date.now() + DAY, `paused until ${new Date(until).toISOString()}`);
    assert.ok(w.audit.some((e) => e.action === 'protected_hold' && e.name.includes('invite_used')));
  }));

  await check('password links: "forgot password" by the person pauses nothing, also for an account with both a password and a university account', () => withWorld(async (w) => {
    for (const extra of [{}, { ssoSubject: 'https://idp.example|both' }]) {
      const person = await w.person(['student'], extra);
      assert.equal(await w.setPassword(await w.forgot(person)), 'ok');
      const after = await w.db.findUserById(person.id);
      assert.ok(await verifyPassword(NEXT, after.passwordHash));
      assert.equal(after.ssoSubject || '', extra.ssoSubject || '');
      assert.equal(w.protectedHolds.heldUntil(after), 0);
    }
  }));

  await check('university accounts: an account that signs in with one is sent no set-password link, and is told why', () => withWorld(async (w, root) => {
    const admin = await w.person(['admin']);
    const joined = await w.person(['student'], { passwordHash: '', ssoSubject: 'https://idp.example|joined' });
    assert.equal(await outcome(() => w.invite(admin, joined)), 'uses_university_account');
    assert.deepEqual(w.sent, []);
    assert.equal(w.protectedHolds.heldUntil(joined), 0, 'nothing happened, so nothing is paused');
    for (const lang of ['en', 'th']) assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'))['admin.users.error.usesUniversity'], lang);
  }));

  await check('university accounts: an invitation sent earlier sets no password once the account is joined', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const invited = await w.person(['student'], { passwordHash: '' });
    const token = await w.invitedAgo(invited, admin, 2 * DAY);
    await w.db.updateUser(invited.id, { ssoSubject: 'https://idp.example|joined-since' });
    assert.equal(await w.setPassword(token), 'reset_link_expired');
    assert.equal((await w.db.findUserById(invited.id)).passwordHash, '');
  }));

  await check('university accounts: joining one ends the invitation and the "forgot password" links sent before', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const wrong = [];
    for (const [what, extra, link] of [
      ['invitation', { passwordHash: '' }, (p) => w.invitedAgo(p, admin, HOUR)],
      ['forgot password', {}, (p) => w.forgot(p)],
    ]) {
      const person = await w.person(['student'], extra);
      const token = await link(person);
      w.comesAs(person);
      assert.deepEqual((await w.finishSso(await w.startSso())).sessions, [person.id], what);
      const before = await w.db.findUserById(person.id);
      assert.ok(before.ssoSubject, what);
      const got = await w.setPassword(token);
      const after = await w.db.findUserById(person.id);
      if (got !== 'reset_link_expired' || await verifyPassword(NEXT, after.passwordHash || '')) wrong.push(`${what}: ${got}`);
    }
    assert.deepEqual(wrong, []);
  }));

  await check('university accounts: a link used in the same moment the account is joined sets no password', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const find = w.db.findUserById;
    const wrong = [];
    for (const [what, extra, link] of [
      ['invitation', { passwordHash: '' }, (p) => w.invitedAgo(p, admin, HOUR)],
      ['forgot password', {}, (p) => w.forgot(p)],
    ]) {
      const person = await w.person(['student'], extra);
      const token = await link(person);
      let reads = 0;
      w.db.findUserById = async function joinedMeanwhile(id) {
        const seen = { ...(await find.call(this, id)) };
        reads += 1;
        if (id === person.id && reads === 1) await w.db.updateUser(id, { ssoSubject: `https://idp.example|${id}` });
        return seen;
      };
      const got = await w.setPassword(token);
      w.db.findUserById = find;
      const after = await w.db.findUserById(person.id);
      if (got !== 'reset_link_expired' || await verifyPassword(NEXT, after.passwordHash || '')) wrong.push(`${what}: ${got}`);
    }
    assert.deepEqual(wrong, []);
  }));
}

async function inviteProofChecks({ check, withWorld }) {
  await check('invitations: sending one again asks the admin for their password; without it nothing is sent or paused', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const invited = await w.person(['student'], { passwordHash: '' });
    assert.equal(await outcome(() => w.invite(admin, invited, {})), 'proof_needed');
    assert.equal(await outcome(() => w.invite(admin, invited, { password: 'not the password' })), 'wrong_password');
    assert.deepEqual(w.sent, []);
    assert.equal(w.protectedHolds.heldUntil(invited), 0);
    assert.equal((await w.db.findUserById(invited.id)).invitedAt || null, null);
    assert.equal(await outcome(() => w.invite(admin, invited)), 'ok');
    assert.deepEqual(w.sent.map((m) => [m.kind, m.to]), [['invite', invited.id]]);
    assert.ok(w.protectedHolds.heldUntil(invited) > Date.now());
  }));

  await check('invitations: the account is read again after the password, so one that gained admin rights or a university account meanwhile gets no link', () => withWorld(async (w) => {
    await w.db.createRole({ id: 'links_help_desk', name: { en: 'Help desk', th: '' }, permissions: ['requests.own', 'admin.users'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const helper = await w.person(['links_help_desk']);
    const find = w.db.findUserById;
    const rootId = w.access.tree().rootId;
    const got = [];
    for (const change of [{ role: 'admin', roles: [{ roleId: 'admin', scopeUnitId: rootId }] }, { ssoSubject: 'https://idp.example|meanwhile' }]) {
      const invited = await w.person(['student'], { passwordHash: '' });
      let done = false;
      w.db.findUserById = async function changedMeanwhile(id) {
        if (id === helper.id && !done) {
          done = true;
          await w.db.updateUser(invited.id, change);
        }
        return find.call(this, id);
      };
      got.push(await outcome(() => w.invite(helper, invited)));
      w.db.findUserById = find;
    }
    assert.deepEqual(got, ['admin_roles_only', 'uses_university_account']);
    assert.deepEqual(w.sent, []);
  }));
}

async function pendingChecks({ check, withWorld }) {
  await check('university sign-in: a flood of starts from one network is refused with 429 and does not end the sign-in of someone else', () => withWorld(async (w) => {
    const person = await w.person(['student']);
    w.comesAs(person);
    const mine = await w.startSso({ address: '198.51.100.1' });
    const refused = await count429(FLOOD, (i) => w.startSso({ address: neighbour(i) }));
    assert.deepEqual((await w.finishSso(mine)).sessions, [person.id], 'the sign-in begun before the flood still works');
    assert.ok(refused > FLOOD / 2, `refused ${refused} of ${FLOOD}`);
    assert.ok((await w.startSso({ address: '198.51.100.2' })).to.startsWith('http'), 'other addresses still start');
  }));

  await check('university sign-in: many people behind one address can start together, more on a listed address, and a finished or expired start makes room', () => withWorld(async (w) => {
    const address = '198.51.100.9';
    assert.equal(await count429(1500, () => w.startSso({ address })), 0, '1,500 unfinished starts behind one address');
    assert.equal(await count429(5000, () => w.startSso({ address: CAMPUS })), 0, '5,000 behind a listed one');
    let last = null;
    const begin = async () => { last = await w.startSso({ address }); };
    assert.ok(await count429(1500, begin) > 0);
    assert.equal(await count429(1, begin), 1, 'full');
    await w.giveUp(last);
    assert.equal(await count429(1, begin), 0, 'one left the queue');
    assert.equal(await count429(1, begin), 1);
    const now = Date.now;
    Date.now = () => now() + 11 * 60 * 1000;
    try {
      assert.equal(await count429(1500, begin), 0, 'the old ones are over');
    } finally {
      Date.now = now;
    }
  }));

  await check('passkeys: a flood of sign-in starts from one network is refused with 429 and ends neither another sign-in nor a passkey being added', () => withWorld(async (w) => {
    const options = (address) => w.call('POST /api/auth/passkey/options', { address });
    const person = await w.person(['student']);
    const signIn = (await options('198.51.100.1')).publicKey.challenge;
    const adding = (await w.call('POST /api/passkeys/register/options', { user: person, body: { password: PASSWORD } })).publicKey.challenge;
    const refused = await count429(FLOOD, (i) => options(neighbour(i)));
    const verify = () => w.call('POST /api/auth/passkey/verify', { body: { id: 'AAAA', clientDataJSON: clientData('webauthn.get', signIn) } });
    const add = () => w.call('POST /api/passkeys/register/verify', { user: person, body: { clientDataJSON: clientData('webauthn.create', adding), attestationObject: 'oA' } });
    assert.equal(await outcome(verify), 'passkey_unknown', 'the challenge is still good; only this test device is unknown');
    assert.equal(await outcome(verify), 'passkey_expired', 'and works once');
    assert.notEqual(await outcome(add), 'passkey_expired', 'adding a passkey goes on');
    assert.ok(refused > FLOOD / 2, `refused ${refused} of ${FLOOD}`);
  }));

  await check('passkeys: one account starting to add a passkey over and over only replaces its own starts', () => withWorld(async (w) => {
    const person = await w.person(['student'], { passwordHash: '' });
    const begin = async () => (await w.call('POST /api/passkeys/register/options', { user: person })).publicKey.challenge;
    const add = (challenge) => outcome(() => w.call('POST /api/passkeys/register/verify', { user: person, body: { clientDataJSON: clientData('webauthn.create', challenge), attestationObject: 'oA' } }));
    const signIn = (await w.call('POST /api/auth/passkey/options', { address: '198.51.100.1' })).publicKey.challenge;
    const first = await begin();
    let last = '';
    for (let i = 0; i < FLOOD; i += 1) last = await begin();
    const verify = () => w.call('POST /api/auth/passkey/verify', { body: { id: 'AAAA', clientDataJSON: clientData('webauthn.get', signIn) } });
    assert.equal(await outcome(verify), 'passkey_unknown', 'someone else\'s sign-in goes on');
    assert.equal(await add(first), 'passkey_expired');
    assert.notEqual(await add(last), 'passkey_expired', 'the newest one works');
  }));
}

async function joinProofChecks({ check, withWorld }) {
  await check('university accounts: an open session alone cannot join one to an account with admin rights; the password is asked first', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    w.comesAs(admin);
    const bare = await w.finishSso(await w.startSso(), { user: admin });
    assert.equal(bare.to, '/login?sso=privileged_account');
    assert.deepEqual(bare.sessions, []);
    assert.equal((await w.db.findUserById(admin.id)).ssoSubject || '', '');
    assert.equal(await outcome(() => w.startSso({ link: admin, body: {} })), 'proof_needed');
    assert.equal(await outcome(() => w.startSso({ link: admin, body: { password: 'not the password' } })), 'wrong_password');
    const done = await w.finishSso(await w.startSso({ link: admin }), { user: admin });
    assert.deepEqual(done.sessions, [admin.id]);
    const after = await w.db.findUserById(admin.id);
    assert.ok(after.ssoSubject);
    assert.equal(w.protectedHolds.heldUntil(after), 0, 'the owner did it, so nothing is paused');
    assert.equal(await outcome(() => w.startSso({ link: after })), 'university_account_linked');
  }));

  await check('university accounts: the password given for one account does not let another session, or a signed-out browser, finish the joining', () => withWorld(async (w) => {
    const admin = await w.person(['admin']);
    const other = await w.person(['admin']);
    w.comesAs(admin);
    for (const [by, ends] of [[other, admin], [other, other], [admin, other], [admin, null]]) {
      const got = await w.finishSso(await w.startSso({ link: by }), { user: ends });
      assert.equal(got.to, '/login?sso=privileged_account', `${by === admin ? 'owner' : 'other'} → ${ends ? (ends === admin ? 'owner' : 'other') : 'signed out'}`);
    }
    assert.equal((await w.db.findUserById(admin.id)).ssoSubject || '', '');
  }));

  await check('university accounts: one joined to a student account from an open session without the password counts as joined from outside and pauses it', () => withWorld(async (w) => {
    const bare = await w.person(['student']);
    w.comesAs(bare);
    assert.deepEqual((await w.finishSso(await w.startSso(), { user: bare })).sessions, [bare.id]);
    assert.ok(w.protectedHolds.heldUntil(await w.db.findUserById(bare.id)) > Date.now());
    const proven = await w.person(['student']);
    w.comesAs(proven);
    assert.deepEqual((await w.finishSso(await w.startSso({ link: proven }), { user: proven })).sessions, [proven.id]);
    assert.equal(w.protectedHolds.heldUntil(await w.db.findUserById(proven.id)), 0);
  }));
}

const FAKE_PAGE = `
globalThis.Node = class Node {};
class El extends Node {
  constructor(tag) { super(); this.tag = tag; this.attrs = {}; this.children = []; this.listeners = {}; this.value = ''; this.style = {}; this.dataset = {}; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...c) { this.children.push(...c); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { const event = { type, target: this, prevented: false, preventDefault() { this.prevented = true; } }; return { event, done: Promise.all((this.listeners[type] || []).map((f) => f(event))) }; }
  remove() { shown.delete(this); }
  focus() {}
  select() {}
  showModal() { shown.add(this); }
  close() { this.fire('close'); }
}
const shown = new Set();
globalThis.document = {
  body: new El('body'), documentElement: new El('html'), cookie: '', addEventListener() {}, dispatchEvent() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
  createElement: (tag) => new El(tag), createElementNS: (ns, tag) => new El(tag), createTextNode: (text) => String(text),
};
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
const went = [];
globalThis.location = { pathname: '/', origin: 'http://localhost', href: 'http://localhost/', search: '', assign: (to) => went.push(to) };
const calls = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push([String(url), body]);
  const ok = body.password === 'mine';
  const data = ok ? { ok: true, url: 'https://idp.example/authorize' } : body.password ? { error: 'wrong_password' } : { error: 'proof_needed', detail: 'password' };
  return { ok, status: ok ? 200 : 403, json: async () => data, headers: { get: () => null } };
};
const tick = () => new Promise((r) => setTimeout(r, 20));
const find = (el, test) => { if (!el || typeof el !== 'object') return null; if (test(el)) return el; for (const c of el.children) { const hit = find(c, test); if (hit) return hit; } return null; };
const top = () => [...shown].at(-1);
const answerProof = async (password) => {
  find(top(), (el) => el.attrs.type === 'password').value = password;
  find(top(), (el) => el.tag === 'form').fire('submit');
  await tick();
};
`;

async function pageChecks({ check, root }) {
  const run = (body) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-links-page-'));
    try {
      fs.cpSync(path.join(root, 'public', 'js'), path.join(dir, 'js'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'js', 'package.json'), '{"type":"module"}');
      fs.writeFileSync(path.join(dir, 'run.mjs'), `${FAKE_PAGE}\n${body}\nconsole.log(JSON.stringify({ calls, went, left: shown.size, after }));\nprocess.exit(0);\n`);
      const r = spawnSync(process.execPath, [path.join(dir, 'run.mjs')], { encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  await check('accounts page: "Resend invitation" asks for the password when the server does, tries again after a wrong one, then sends', async () => {
    const out = run(`
      const { setInviteReady, inviteActions } = await import('./js/pages/admin-invites.js');
      let after = 0;
      setInviteReady(true);
      const [button] = inviteActions({ id: 'u1', name: 'N', email: 'n@example.org', active: true, invitedAt: 'x', hasPassword: false }, async () => { after += 1; });
      button.fire('click');
      await tick();
      find(top(), (el) => el.attrs.type === 'submit').fire('click');
      top().close();
      await tick();
      await answerProof('wrong');
      await answerProof('mine');`);
    assert.deepEqual(out.calls, [{}, { password: 'wrong' }, { password: 'mine' }].map((body) => ['/api/admin/users/u1/invite', body]));
    assert.deepEqual([out.left, out.after], [0, 1], 'the box is closed and the list loads again');
  });

  await check('account page: "Link university account" asks for the password before it goes to the university', async () => {
    const out = run(`
      const { setUpUniversityLink } = await import('./js/pages/profile-university-link.js');
      const link = new El('a');
      setUpUniversityLink(link);
      const { event } = link.fire('click');
      await tick();
      const early = [...went];
      await answerProof('mine');
      const after = [event.prevented, early, link.hasAttribute('aria-busy')];`);
    assert.deepEqual(out.calls, [{}, { password: 'mine' }].map((body) => ['/api/auth/sso/link', body]));
    assert.deepEqual(out.after, [true, [], false]);
    assert.deepEqual(out.went, ['https://idp.example/authorize']);
    const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'profile.js'), 'utf8');
    assert.match(page, /setUpUniversityLink\(\$\('#sso-link'\)\)/, 'the account page uses it');
  });
}

async function withLinkWorld(root, fn, hash = '') {
  const idp = await startMockOidc();
  let world = null;
  try {
    world = await makeWorld(root, hash || await hashPassword(PASSWORD), idp);
    await fn(world, root);
  } finally {
    idp.close();
    if (world) world.close();
  }
}

async function pub1LinkChecks({ check, root }) {
  const hash = await hashPassword(PASSWORD);
  const withWorld = (fn) => withLinkWorld(root, fn, hash);
  await linkChecks({ check, withWorld });
  await inviteProofChecks({ check, withWorld });
  await pendingChecks({ check, withWorld });
  await joinProofChecks({ check, withWorld });
  await pageChecks({ check, root });
}

module.exports = { pub1LinkChecks, withLinkWorld };
