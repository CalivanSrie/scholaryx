'use strict';

/**
 * A stolen session alone cannot turn on two-step sign-in or sign the owner out of their other devices;
 * an admin changing someone's email ends their "forgot password" links; a sign-in waiting for its code ends
 * with the password.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createSecondStep } = require('../../server/lib/second-step');

async function authProofChecks({ check }) {
  await check('proof: two-step setup and "sign out other devices" need the password, and turning it on emails the owner', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const vault = require('../../server/lib/vault');
    vault.initVault({ secret: () => 'auth-proof-key', setSecret() {} });
    const totp = require('../../server/lib/totp');
    const users = new Map([['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', role: 'student', passwordHash: await hashPassword('the old password 2569') }]]);
    const db = {
      async findUserById(id) { return users.has(id) ? JSON.parse(JSON.stringify(users.get(id))) : null; },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
    };
    let ended = 0;
    const auth = { endAllSessions() { ended += 1; }, startSession() {}, listSessions: () => [{ current: true, createdAt: Date.now() }] };
    const settings = { audit() {}, privateDir: os.tmpdir(), get: () => ({}) };
    const sent = [];
    const routes = {};
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    require('../../server/api/twofactor').register(route, {
      db, auth, settings, config: { app: { server: {} }, branding: {} }, access: { twoFactorRequired: () => false }, secondStep: {},
      mail: { twoFactorOn: (u) => sent.push(u.email) },
    });
    require('../../server/api/account').register(route, { db, auth, settings });
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const run = (name, body) => routes[name]({ req, res: {}, user: users.get('u1'), body }).then((r) => r, (e) => e.code);
    assert.equal(await run('POST /api/me/2fa/setup', {}), 'proof_needed');
    assert.equal(await run('POST /api/me/2fa/setup', { password: 'not it' }), 'wrong_password');
    assert.equal(users.get('u1').twoFactor, undefined, 'nothing was started');
    const started = await run('POST /api/me/2fa/setup', { password: 'the old password 2569' });
    assert.ok(started.secret);
    assert.equal(sent.length, 0);
    const on = await run('POST /api/me/2fa/enable', { code: totp.codeAt(started.secret) });
    assert.equal(on.backupCodes.length, 10);
    assert.deepEqual(sent, ['s1@example.edu'], 'the owner is told');
    const before = ended;
    assert.equal(await run('POST /api/me/sessions/end-others', {}), 'proof_needed');
    assert.equal(await run('POST /api/me/sessions/end-others', { password: 'not it' }), 'wrong_password');
    assert.equal(ended, before, 'no session was ended without the proof');
    assert.equal(await run('POST /api/me/sessions/end-others', { password: 'the old password 2569' }), 'proof_needed', 'two-step is on now, so a code is asked for as well');
    assert.equal(ended, before);
    assert.deepEqual(await run('POST /api/me/sessions/end-others', { password: 'the old password 2569', code: on.backupCodes[0] }), { ok: true });
    assert.equal(ended, before + 1);
  });

  await check('proof: signing out one other device needs the password; new backup codes and turning two-step off sign out the other devices and keep this one', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const vault = require('../../server/lib/vault');
    vault.initVault({ secret: () => 'auth-proof-key', setSecret() {} });
    const totp = require('../../server/lib/totp');
    const { codes, hashes } = await totp.newBackupCodes();
    let user = { id: 'u1', studentId: 's-0001', name: 'S', role: 'student', passwordHash: await hashPassword('the old password 2569'), twoFactor: { enabled: true, secret: vault.sealText('twoFactor', totp.newSecret()), backup: hashes } };
    const db = { async findUserById() { return JSON.parse(JSON.stringify(user)); }, async updateUser(id, patch) { user = { ...user, ...patch }; return user; } };
    const done = [];
    const auth = {
      listSessions: () => [{ id: 'here', current: true, createdAt: Date.now() }, { id: 'other', current: false }],
      endSessionById: (id, session) => done.push(['one', session]),
      endAllSessions: () => done.push(['all']),
      startSession: (res, u, req, options) => done.push(['start', options]),
    };
    const routes = {};
    const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
    require('../../server/api/twofactor').register(route, { db, auth, settings: { audit() {} }, config: { app: { server: {} }, branding: {} }, access: { twoFactorRequired: () => false }, secondStep: {} });
    const told = [];
    require('../../server/api/account').register(route, { db, auth, settings: { audit() {}, get: () => ({}) }, mail: { passwordChanged: (u) => told.push(u.studentId) } });
    const run = (name, body, params = {}) => routes[name]({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {}, user, body, params }).then(() => 'ok', (e) => e.code);
    assert.equal(await run('POST /api/me/sessions/:id/end', {}, { id: 'other' }), 'proof_needed');
    assert.deepEqual(done, []);
    const password = 'the old password 2569';
    const asked = async (name, body, params = {}) => routes[name]({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {}, user, body, params }).then(() => 'ok', (e) => `${e.code} ${e.detail || ''}`.trim());
    assert.equal(await asked('POST /api/me/sessions/:id/end', { password }, { id: 'other' }), 'proof_needed code', 'with two-step on, the password alone is not enough');
    assert.equal(await asked('POST /api/me/sessions/:id/end', { password, code: 'wrong-code' }, { id: 'other' }), 'wrong_code');
    assert.deepEqual(done, []);
    assert.equal(await run('POST /api/me/sessions/:id/end', { password, code: codes[1] }, { id: 'other' }), 'ok');
    assert.deepEqual(done.splice(0), [['one', 'other']]);
    const change = { current: password, next: 'a new and long password 2570' };
    assert.equal(await asked('POST /api/me/password', change), 'proof_needed code');
    assert.deepEqual([done.length, told.length], [0, 0]);
    for (const name of ['POST /api/me/2fa/backup-codes', 'POST /api/me/2fa/disable']) {
      assert.equal(await asked(name, { code: codes[0] }), 'proof_needed password');
      assert.equal(await asked(name, { password }), 'proof_needed code');
    }
    assert.equal(await run('POST /api/me/2fa/backup-codes', { password, code: 'wrong-code' }), 'wrong_code');
    assert.deepEqual(done, []);
    assert.equal(await run('POST /api/me/2fa/backup-codes', { password, code: codes[0] }), 'ok');
    assert.deepEqual(done.splice(0), [['all'], ['start', { renew: true }]]);
    const fresh = await totp.newBackupCodes();
    user = { ...user, twoFactor: { ...user.twoFactor, backup: fresh.hashes } };
    assert.equal(await asked('POST /api/me/password', { ...change, code: fresh.codes[1] }), 'ok');
    assert.deepEqual(told, ['s-0001'], 'the owner gets a mail');
    done.length = 0;
    assert.equal(await run('POST /api/me/2fa/disable', { password: change.next, code: fresh.codes[0] }), 'ok');
    assert.deepEqual(done.splice(0), [['all'], ['start', { renew: true }]]);
    assert.equal(user.twoFactor, null);
  });

  await check('proof: a password is checked exactly as it was typed: nothing after the longest length is dropped, and one of spaces only is a password too', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const { createProof } = require('../../server/lib/proof');
    const { createNetwork } = require('../../server/lib/network');
    const longest = 'Aa1-'.repeat(64);
    const spaces = ' '.repeat(12);
    const settings = { audit() {}, privateDir: '', get: () => ({ security: {} }), secret: () => '' };
    for (const password of [longest, spaces]) {
      const user = { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', role: 'student', passwordHash: await hashPassword(password) };
      const db = { async findUserById() { return { ...user }; }, async findUserByLogin() { return { ...user }; }, async updateUser(id, patch) { return Object.assign(user, patch); } };
      const auth = { startSession() {}, endAllSessions() {}, listSessions: () => [] };
      const routes = {};
      const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
      require('../../server/api/auth').register(route, { db, auth, settings, config: { app: { server: {}, security: {} } }, access: { homePath: () => '/home' }, secondStep: { begin() {} }, network: createNetwork({ settings }) });
      require('../../server/api/account').register(route, { db, auth, settings });
      const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      const codeOf = (work) => work.then(() => 'ok', (e) => e.code);
      const proof = createProof({ db, auth, audit() {} });
      const signIn = (given) => codeOf(routes['POST /api/auth/login']({ req, res: {}, body: { identifier: 's-0001', password: given } }));
      const change = (current) => codeOf(routes['POST /api/me/password']({ req, res: {}, user, body: { current, next: 'short' } }));
      const prove = (given) => codeOf(proof.prove(req, user, { password: given }));
      assert.deepEqual([await signIn(password), await change(password), await prove(password)], ['ok', 'weak_password', 'ok'], `${password.length} characters`);
      assert.deepEqual([await signIn(`${password}x`), await change(`${password}x`), await prove(`${password}x`)], ['invalid_credentials', 'wrong_password', 'wrong_password'], `${password.length} characters and one more`);
      assert.equal(await prove(''), 'proof_needed');
    }
  });

  await check('proof: the shipped settings sign teachers out after 60 minutes without use, admins and staff after 30, students not', () => {
    const { createAccess } = require('../../server/lib/access');
    const access = createAccess(JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'config', 'app.json'), 'utf8')));
    assert.deepEqual(['admin', 'staff', 'teacher', 'student'].map((role) => access.idleMinutes({ id: role, role, active: true })), [30, 30, 60, 0]);
  });

  await check('proof: an admin changing a person\'s email ends their "forgot password" links', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-proof-'));
    try {
      const { hashPassword } = require('../../server/lib/password');
      const users = new Map([
        ['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', role: 'student', passwordHash: await hashPassword('the old password 2569') }],
        ['a1', { id: 'a1', studentId: 'admin', name: 'A', email: 'a@example.edu', role: 'admin', passwordHash: await hashPassword('the admin password 2569') }],
      ]);
      const db = {
        async findUserByLogin(id) { return [...users.values()].find((u) => u.studentId === id) || null; },
        async findUserById(id) { return users.has(id) ? { ...users.get(id) } : null; },
        async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return { ...users.get(id) }; },
        async listUsers() { return [...users.values()]; },
        async listFaculties() { return []; },
      };
      const settings = { privateDir: dir, audit() {}, get: () => ({}) };
      const auth = { endAllSessions() {}, startSession() {} };
      const routes = {};
      const route = (method, url, handler) => { routes[`${method} ${url}`] = handler; };
      let token = '';
      require('../../server/api/reset').register(route, {
        db, auth, settings, config: { app: { server: {} } }, rateLimits: { take() {} },
        mail: { passwordResetReady: () => true, passwordReset(u, t) { token = t; } },
      });
      require('../../server/api/users').register(route, { db, auth, settings, access: { require() {}, canManageAccount: () => true, adminCanHandleRequests: false, twoFactorRequired: () => false, async reload() {} } });
      const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      const admin = await db.findUserById('a1');
      await routes['POST /api/auth/forgot']({ req, body: { identifier: 's-0001' } });
      const link = token;
      assert.ok(link);
      await routes['POST /api/admin/users/:id']({ user: admin, params: { id: 'u1' }, body: { name: 'S Renamed' } });
      const unproven = await routes['POST /api/admin/users/:id']({ req, user: admin, params: { id: 'u1' }, body: { email: 'new@example.edu' } }).then(() => 'ok', (e) => e.code || e.message);
      assert.equal(unproven, 'proof_needed', 'changing the sign-in email needs the admin password');
      await routes['POST /api/admin/users/:id']({ req, user: admin, params: { id: 'u1' }, body: { email: 'new@example.edu', password: 'the admin password 2569' } });
      const used = await routes['POST /api/auth/reset']({ req, body: { token: link, password: 'someone else picks this 2569' } }).then(() => 'ok', (e) => e.code || e.message);
      assert.equal(used, 'reset_link_expired');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('proof: a sign-in waiting for its code ends when the person signs out everywhere or changes the password', async () => {
    const second = createSecondStep({ secure: false });
    const jar = {};
    const res = { setHeader: (k, v) => { jar[k.toLowerCase()] = v; }, getHeader: (k) => jar[k.toLowerCase()] };
    second.begin(res, { id: 'u1' });
    const cookie = [].concat(jar['set-cookie']).map((c) => c.split(';')[0]).join('; ');
    const req = { headers: { cookie } };
    assert.equal(second.peek(req), 'u1');
    second.dropUser('u2');
    assert.equal(second.peek(req), 'u1', 'another person\'s step is kept');

    second.dropUser('u1');
    assert.equal(second.peek(req), null);
  });
}

module.exports = { authProofChecks };
