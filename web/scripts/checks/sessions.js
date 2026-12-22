'use strict';

/**
 * Sessions survive a server restart, and the saved file holds no usable token.
 * Any password change ends the "forgot password" links still out for that person.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createSessionStore } = require('../../server/lib/session');

async function sessionChecks({ check }) {
  await check('sessions: still signed in after a restart; the saved file has no real tokens', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sess-'));
    const file = path.join(dir, 'sessions.json');
    try {
      const first = createSessionStore({ ttlHours: 8, file });
      const a = first.create('user-a');
      const b = first.create('user-b');
      const gone = first.create('user-a');
      first.destroy(gone);

      const saved = fs.readFileSync(file, 'utf8');
      assert.ok(!saved.includes(a) && !saved.includes(b), 'tokens are not written, only their hashes');

      const restarted = createSessionStore({ ttlHours: 8, file }); // a new process reading the same file
      assert.equal(restarted.get(a).userId, 'user-a');
      assert.equal(restarted.get(b).userId, 'user-b');
      assert.equal(restarted.get(gone), null, 'signed-out sessions stay signed out');
      assert.equal(restarted.get('made-up-token'), null);

      restarted.destroyUser('user-a');
      assert.equal(createSessionStore({ ttlHours: 8, file }).get(a), null, '"sign out everywhere" is saved too');

      const expired = createSessionStore({ ttlHours: -1, file: path.join(dir, 'old.json') });
      const old = expired.create('user-c');
      assert.equal(createSessionStore({ ttlHours: 8, file: path.join(dir, 'old.json') }).get(old), null, 'expired ones are not brought back');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await resetLinkChecks({ check });
}

async function resetLinkChecks({ check }) {
  await check('forgot password: changing the password (own, by an admin, or by a link) ends every link still out', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-links-'));
    try {
      const { hashPassword } = require('../../server/lib/password');
      const users = new Map([
        ['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', role: 'student', passwordHash: await hashPassword('the old password 2569') }],
        ['u2', { id: 'u2', studentId: 's-0002', name: 'T', email: 's2@example.edu', role: 'student', passwordHash: await hashPassword('another old password 2569') }],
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
      require('../../server/api/account').register(route, { db, auth, settings });
      require('../../server/api/users').register(route, { db, auth, settings, access: { require() {}, canManageAccount: () => true, adminCanHandleRequests: false, async reload() {} } });
      const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      const linkFor = async (identifier) => {
        token = '';
        await routes['POST /api/auth/forgot']({ req, body: { identifier } });
        assert.ok(token, `a link for ${identifier}`);
        return token;
      };
      const useLink = (t, password) => routes['POST /api/auth/reset']({ req, body: { token: t, password } }).then(() => 'ok', (e) => e.code || e.message);

      const own = await linkFor('s-0001');
      const other = await linkFor('s-0002');
      await routes['POST /api/me/password']({ req, res: {}, user: await db.findUserById('u1'), body: { current: 'the old password 2569', next: 'my own new password 2569' } });
      assert.equal(await useLink(own, 'someone else picks this 2569'), 'reset_link_expired', 'after changing it oneself');

      const beforeAdmin = await linkFor('s-0001');
      await routes['POST /api/admin/users/:id/password']({ req, user: await db.findUserById('a1'), params: { id: 'u1' }, body: { password: 'the admin password 2569' } });
      assert.equal(await useLink(beforeAdmin, 'someone else picks this 2569'), 'reset_link_expired', 'after an admin reset');

      const second = await linkFor('s-0002');
      assert.equal(await useLink(other, 'a brand new password 2569'), 'ok', 'another person\'s link still works');
      assert.equal(await useLink(second, 'someone else picks this 2569'), 'reset_link_expired', 'after a reset by link, the other link of the same person');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { sessionChecks };
