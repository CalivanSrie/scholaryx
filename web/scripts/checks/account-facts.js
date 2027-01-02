// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { t4World, adapters } = require('./class-lists');

const HASH = 'scrypt$MARKER-HASH-4417';
const SECRET = 'MARKER-SECRET-2290';

async function wholeRows(db, run) {
  const real = db.listUsers;
  const asked = [];
  db.listUsers = async (filter = {}) => {
    const out = await real.call(db, filter);
    if (!filter.ids && !filter.q) asked.push(out.length);
    return out;
  };
  try {
    return { out: await run(), most: Math.max(0, ...asked) };
  } finally {
    db.listUsers = real;
  }
}

async function useChecks({ check, root }) {
  const w = await t4World(root, 'af');
  const { db, user, ids, access, settings } = w;
  try {
    for (let i = 0; i < 30; i += 1) {
      const made = await db.createUser({ studentId: `af-many-${i}`, email: `af-many-${i}@example.org`, name: `Many ${i}`, faculty: '', passwordHash: i % 3 ? HASH : '', role: 'student', orgUnitId: w.units.dept.id, mustChangePassword: i === 1, roles: [{ roleId: 'student', scopeUnitId: w.units.dept.id }] });
      if (i % 5 === 0) await db.updateUser(made.id, { active: false });
    }
    await db.updateUser(ids.student, { twoFactor: { enabled: true, secret: SECRET, backup: [SECRET] } });
    const everyone = await db.listUsers({ limit: 100000 });

    await check('account facts: the first page of the back office counts the same people without loading their password hashes or two-step secrets', async () => {
      const routes = {};
      const ctx = {
        db, access: { ...access, require() {}, can: () => false, twoFactorRequired: (u) => u.role !== 'admin' }, mail: null, config: { app: {} }, features: { on: () => false }, signIns: null,
        settings: { ...settings, get: () => ({}), verifyAudit: () => ({ ok: true }), auditKeyInPrivateFolder: () => false, secret: () => '', audit() {} },
      };
      require('../../server/api/admin-overview').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, ctx);
      const { out, most } = await wholeRows(db, () => routes['GET /api/admin/overview']({ user: { id: 'x' } }));
      const on = everyone.filter((u) => u.active !== false);
      assert.equal(out.users.total, everyone.length);
      assert.equal(out.users.off, everyone.length - on.length);
      for (const role of ['student', 'teacher', 'staff', 'admin']) assert.equal(out.users.roles[role] || 0, on.filter((u) => u.role === role).length, role);
      assert.equal(out.users.mustTwoFactorButOff, on.filter((u) => u.role !== 'admin' && !(u.twoFactor && u.twoFactor.enabled)).length);
      assert.equal(most, 0, 'no whole rows were asked for');

      let csv = '';
      const res = { setHeader() {}, writeHead() {}, end(text) { csv = String(text); } };
      const sheet = await wholeRows(db, () => routes['GET /api/admin/users.csv']({ user: { id: 'x' }, query: new URLSearchParams(), res }));
      const lines = csv.trim().split(/\r?\n/).slice(1);
      assert.deepEqual([lines.length, sheet.most], [everyone.length, 0]);
      assert.deepEqual([lines.filter((l) => /(^|,)"?on"?(,|$)/.test(l)).length, csv.includes('MARKER')], [1, false]);
    });

    await check('account facts: temporary passwords that end soon are found without the other accounts', async () => {
      const { noteSecret, warnOfExpiry, dropForHolders } = require('../../server/lib/known-secrets');
      const person = everyone.find((u) => u.mustChangePassword);
      await noteSecret(settings, person.id, { id: 'by' }, person.passwordHash);
      const told = [];
      const mail = { enabled: () => true, secretExpires: (u, kind) => told.push([u.id, kind]) };
      const { most } = await wholeRows(db, () => warnOfExpiry({ db, settings, mail }, Date.now() + 6 * 24 * 3600e3));
      assert.deepEqual([told, most], [[[person.id, 'password']], 0]);
      const dropped = await wholeRows(db, () => dropForHolders({ db, settings }, 'student', { id: 'other', name: 'Other' }));
      assert.deepEqual([dropped.out, dropped.most, (await db.findUserById(person.id)).passwordHash], [1, 0, '']);
    });

    await check('account facts: the record check, the record export and a right gained as an advisor ask for the fields they need only', async () => {
      const report = await wholeRows(db, async () => w.flows.records.quality(await user('admin'), {}));
      assert.equal(report.most, 0);
      const src = (file) => fs.readFileSync(path.join(root, 'server', file), 'utf8');
      for (const file of ['api/admin-overview.js', 'lib/known-secrets.js', 'lib/dirsync/index.js', 'lib/records/imports.js', 'lib/records/quality.js', 'lib/records/self-grant.js']) {
        assert.doesNotMatch(src(file), /listUsers\(\{ (?:active: true, )?limit: (?:\d{4,}|MAX_ACCOUNTS) \}\)/, file);
      }
    });
  } finally {
    w.close();
  }
}

async function dataChecks({ check, root }) {
  const { eachAccount, allAccounts } = require('../../server/lib/account-facts');
  for (const { name, db, cleanup } of await adapters(root)) {
    const tag = crypto.randomBytes(3).toString('hex');
    try {
      await check(`account facts (${name}): every account once, the same answers as the whole rows, and never a hash, a secret or a backup code`, async () => {
        const made = [];
        for (let i = 0; i < 7; i += 1) {
          made.push(await db.createUser({
            studentId: `fa${tag}${i}`, email: `fa${tag}${i}@example.org`, name: `Facts ${tag} ${i}`, faculty: 'Science', passwordHash: i ? HASH : '', role: i % 2 ? 'teacher' : 'student',
            mustChangePassword: i === 4, staffFaculties: i === 5 ? ['Science'] : null, ...(i === 0 ? { invitedAt: new Date().toISOString() } : {}),
          }));
        }
        await db.updateUser(made[3].id, { active: false });
        await db.updateUser(made[1].id, { twoFactor: { enabled: true, secret: `U0NYRTE${SECRET}`, backup: [SECRET] } });
        await db.updateUser(made[2].id, { twoFactor: { enabled: false, pending: `U0NYRTE${tag}` } });
        const mine = (u) => u.studentId.startsWith(`fa${tag}`);
        const facts = await allAccounts(db, {}, mine);
        assert.deepEqual(facts.map((u) => u.id).sort(), made.map((u) => u.id).sort());
        assert.ok(!JSON.stringify(facts).includes('MARKER'), 'no hash, no secret');
        const whole = new Map((await db.listUsers({ q: `fa${tag}`, limit: 50 })).map((u) => [u.id, u]));
        for (const f of facts) {
          const u = whole.get(f.id);
          for (const k of ['studentId', 'email', 'name', 'faculty', 'role', 'active', 'mustChangePassword']) assert.deepEqual(f[k], u[k] === undefined ? (k === 'active') : u[k], k);
          assert.deepEqual([f.roles, f.staffFaculties], [u.roles || [], u.staffFaculties || null]);
          assert.deepEqual([f.hasPassword, f.twoFactor.enabled, f.invited], [Boolean(u.passwordHash), Boolean(u.twoFactor && u.twoFactor.enabled), Boolean(u.invitedAt)]);
        }
        assert.equal((await allAccounts(db, { role: 'teacher' }, mine)).length, 3);
        assert.equal((await allAccounts(db, { active: false }, mine)).length, 1);
        const first = await db.listAccountFacts({ limit: 3 });
        const next = await db.listAccountFacts({ limit: 3, afterId: first[2].id });
        assert.equal(new Set([...first, ...next].map((u) => u.id)).size, 6, 'pages do not overlap');
        const old = new Proxy(db, { get: (t, k) => (k === 'listAccountFacts' ? undefined : t[k]) });
        const same = [];
        for await (const u of eachAccount(old)) if (mine(u)) same.push(u);
        const plain = (list) => JSON.stringify(list.map(({ createdAt, ...u }) => u).sort((a, b) => (a.id < b.id ? -1 : 1)));
        assert.equal(plain(same), plain(facts), 'an adapter without the method gives the same');
        const found = await db.twoFactorSecrets({ startsWith: 'U0NYR', limit: 100000 });
        assert.ok(found.includes(`U0NYRTE${SECRET}`) && found.includes(`U0NYRTE${tag}`));
        assert.deepEqual(await db.twoFactorSecrets({ startsWith: `${tag}%` }), []);
      });
    } finally {
      await cleanup();
    }
  }
}

async function accountFactChecks({ check, root }) {
  await useChecks({ check, root });
  await dataChecks({ check, root });
}

module.exports = { accountFactChecks };
