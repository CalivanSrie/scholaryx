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
    assert.deepEqual(await run('POST /api/me/sessions/end-others', { password: 'the old password 2569' }), { ok: true });
    assert.equal(ended, before + 1);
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
