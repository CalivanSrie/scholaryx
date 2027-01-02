// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { withLinkWorld } = require('./pub1-links');

const PASSWORD = 'Guarded-links-river-2569';
const codeOf = (promise) => promise.then(() => 'ok', (err) => err.code || String(err.stack));

async function adminWorld(root, run, { strict = false } = {}) {
  await withLinkWorld(root, async (w) => {
    const { createSecondAdmin } = require('../../server/lib/second-admin');
    const letters = [];
    w.ctx.mail.letter = (to, subject) => letters.push([to.id, subject.en]);
    const held = new Set();
    w.ctx.secondAdmin = createSecondAdmin({ db: w.db, settings: w.settings, access: w.access, mail: w.ctx.mail, strict, heldUntil: (u) => (held.has(u.id) ? Date.now() + 1000 : 0) });
    for (const name of ['users', 'org', 'second-admin']) require(`../../server/api/${name}`).register(w.route, w.ctx);
    const body = (more) => ({ password: PASSWORD, ...more });
    const waiting = async (user) => (await w.call('GET /api/admin/confirmations', { user })).items;
    const decide = (user, id, decision = 'confirm') => w.call('POST /api/admin/confirmations/:id', { user, params: { id }, body: body({ decision }) });
    const agree = async (user) => { for (const e of await waiting(user)) await decide(user, e.id); };
    const noted = (action) => w.audit.filter((e) => e.action === `second_admin_${action}`).length;
    await run({ ...w, letters, held, body, waiting, decide, agree, noted });
  });
}

const account = (n, role) => ({ studentId: `second-${n}`, email: `second-${n}@example.org`, name: `Second ${n}`, role });

async function secondAdminChecks({ check, root }) {
  await check('second administrator asvs3 2.3.5: a new administrator is made only after another administrator agreed, once, and for exactly that account', () => adminWorld(root, async (w) => {
    const [a, b] = [await w.person(['admin']), await w.person(['admin'])];
    const add = (who, given) => w.call('POST /api/admin/users', { user: who, body: w.body(given) });
    assert.equal(await codeOf(add(a, account(1, 'admin'))), 'second_admin_needed');
    assert.equal(await codeOf(add(a, account(1, 'admin'))), 'second_admin_needed');
    assert.equal(await w.db.findUserByLogin('second-1'), null, 'nothing is made yet');
    assert.deepEqual([w.noted('asked'), w.letters.filter(([to]) => to === b.id).length], [1, 1], 'asking twice is one request and one letter to each of them');
    assert.ok(!w.letters.some(([to]) => to === a.id));
    const [entry] = await w.waiting(b);
    assert.deepEqual([entry.kind, entry.subject, entry.canDecide], ['admin_account', 'Second 1 (second-1)', true]);
    assert.equal((await w.waiting(a))[0].canDecide, false);
    assert.equal(await codeOf(w.decide(a, entry.id)), 'second_admin_not_you');
    assert.equal(await codeOf(w.call('POST /api/admin/confirmations/:id', { user: b, params: { id: entry.id }, body: { decision: 'confirm' } })), 'proof_needed');
    await w.decide(b, entry.id);
    assert.deepEqual(w.letters.at(-1), [a.id, 'A second administrator confirmed your change']);
    assert.equal(await codeOf(add(a, account(2, 'admin'))), 'second_admin_needed', 'it covers no other account');
    assert.equal(await codeOf(add(b, account(1, 'admin'))), 'second_admin_needed', 'and no other person who asks');
    assert.equal(await codeOf(add(a, account(1, 'admin'))), 'ok');
    assert.equal((await w.db.findUserByLogin('second-1')).role, 'admin');
    assert.equal(w.noted('used'), 1);
    assert.equal(await codeOf(add(a, account(3, 'student'))), 'ok', 'other accounts need nobody');
  }));

  await check('second administrator asvs3 2.3.5: every way to administrator rights asks: the roles of an account, its role, turning an old administrator on again, and rights added to a role', () => adminWorld(root, async (w) => {
    const [a, b] = [await w.person(['admin']), await w.person(['admin'])];
    const rootId = w.access.tree().rootId;
    const fresh = async () => w.person(['student']);
    const asAdmin = [{ roleId: 'admin', scopeUnitId: rootId }];
    const [one, two] = [await fresh(), await fresh()];
    const old = await w.person(['admin'], { active: false });
    await w.db.createRole({ id: 'second_helper', name: { en: 'Helper' }, permissions: ['requests.own'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const ways = {
      roles: () => w.call('POST /api/admin/users/:id/roles', { user: a, params: { id: one.id }, body: w.body({ orgUnitId: rootId, roles: asAdmin }) }),
      role: () => w.call('POST /api/admin/users/:id', { user: a, params: { id: two.id }, body: w.body({ role: 'admin' }) }),
      on: () => w.call('POST /api/admin/users/:id', { user: a, params: { id: old.id }, body: w.body({ active: true }) }),
      rights: () => w.call('POST /api/admin/roles/:id', { user: a, params: { id: 'second_helper' }, body: w.body({ permissions: ['requests.own', 'admin.users'] }) }),
    };
    for (const [name, go] of Object.entries(ways)) assert.equal(await codeOf(go()), 'second_admin_needed', name);
    assert.deepEqual([(await w.db.findUserById(one.id)).role, (await w.db.findUserById(two.id)).role, (await w.db.findUserById(old.id)).active], ['student', 'student', false]);
    assert.ok(!w.access.grantsAdmin('second_helper'));
    await w.agree(b);
    for (const [name, go] of Object.entries(ways)) assert.equal(await codeOf(go()), 'ok', name);
    assert.equal(w.noted('used'), 4);
  }));

  await check('second administrator asvs3 2.3.5: a refusal stands until it is asked again, and a person whose rights are paused or whom it is about cannot agree', () => adminWorld(root, async (w) => {
    const [a, b] = [await w.person(['admin']), await w.person(['admin'])];
    const rootId = w.access.tree().rootId;
    await w.db.createRole({ id: 'second_office', name: { en: 'Office' }, permissions: ['admin.users', 'admin.settings'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
    await w.access.reload(w.db);
    const give = (target, roles) => w.call('POST /api/admin/users/:id/roles', { user: a, params: { id: target.id }, body: w.body({ orgUnitId: rootId, roles }) });
    const more = [{ roleId: 'admin', scopeUnitId: rootId }, { roleId: 'second_office', scopeUnitId: rootId }];
    assert.equal(await codeOf(give(b, more)), 'second_admin_needed');
    assert.equal((await w.waiting(b))[0].canDecide, false, 'not about yourself');
    const c = await w.person(['admin']);
    const [entry] = await w.waiting(c);
    w.held.add(c.id);
    assert.equal(await codeOf(w.decide(c, entry.id)), 'second_admin_not_you', 'not while rights are paused');
    w.held.clear();
    await w.decide(c, entry.id, 'refuse');
    assert.deepEqual(w.letters.at(-1), [a.id, 'A second administrator refused your change']);
    assert.equal(await codeOf(give(b, more)), 'second_admin_needed');
    assert.equal(w.noted('asked'), 2);
  }));

  await check('second administrator asvs3 2.3.5: the only administrator is not locked out, and that is written down', () => adminWorld(root, async (w) => {
    const a = await w.person(['admin']);
    for (const u of await w.db.listUsers({ roleId: 'admin', active: true, limit: 100 })) if (u.id !== a.id) await w.db.updateUser(u.id, { active: false });
    assert.equal(await codeOf(w.call('POST /api/admin/users', { user: a, body: w.body(account(1, 'admin')) })), 'ok');
    assert.deepEqual([w.noted('alone'), w.noted('asked')], [1, 0]);
  }));

  await check('second administrator asvs3 2.3.5: a file of accounts cannot carry a new administrator past the second one', () => adminWorld(root, async (w) => {
    const imports = require('../../server/lib/imports');
    require('../../server/lib/imports/accounts');
    const [a] = [await w.person(['admin']), await w.person(['admin'])];
    const read = async (secondAdmin) => {
      const file = Buffer.from('student_id,email,name,faculty,role\nsecond-7,second-7@example.org,Second 7,,admin\nsecond-8,second-8@example.org,Second 8,,student\n');
      const { entries } = await imports.analyse(imports.getType('accounts'), file, { ...w.ctx, secondAdmin, user: a });
      return entries.map((e) => e.errors.map((x) => `${x.column}:${x.code}`).join());
    };
    assert.deepEqual(await read(w.ctx.secondAdmin), ['role:second_admin_needed', '']);
    assert.deepEqual(await read(null), ['', '']);
  }));

  await check('second administrator asvs3 2.3.5: changes to how people sign in need the second one in strict mode only, and turning them off never does', async () => {
    const before = { settings: {}, secret: () => '', on: () => true };
    const smtp = (url) => ({ ...before, secret: (name) => (name === 'SCX_SMTP_URL' ? url : '') });
    for (const strict of [false, true]) {
      await adminWorld(root, async (w) => {
        const [a] = [await w.person(['admin']), await w.person(['admin'])];
        const go = (from, to) => codeOf(w.ctx.secondAdmin.forSources(a, from, to, ['mail']));
        assert.equal(await go(before, smtp('smtps://u:p@mail.example.org')), strict ? 'second_admin_needed' : 'ok');
        assert.equal(await go(smtp('smtps://u:p@mail.example.org'), before), 'ok');
      }, { strict });
    }
  });

  await check('second administrator asvs3 2.3.5: when no other administrator can be reached, the change is confirmed on the server', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-second-'));
    try {
      const { createDb } = require('../../server/db');
      const { SAMPLE_SEED } = require('../lib/fixtures');
      const file = path.join(tmp, 'db.json');
      const open = () => createDb({ adapter: 'json', json: { file, seed: SAMPLE_SEED } }, { root });
      const env = {
        ...process.env, SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: file, SCX_SEED_FILE: SAMPLE_SEED, SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_SITE_MODE_LOCK: 'real',
      };
      const run = (...args) => spawnSync(process.execPath, [path.join(root, 'scripts', 'second-admin.js'), ...args], { cwd: root, env, encoding: 'utf8', timeout: 60000, windowsHide: true });
      const { planOrgMigration, applyOrgMigration } = require('../../server/lib/org-migrate');
      let db = await open();
      await applyOrgMigration(db, await planOrgMigration({ db, appConfig: {}, branding: { appName: 'Test' }, sites: [] }));
      const admin = await db.findUserByLogin('admin');
      const key = 'k'.repeat(43);
      await db.saveSignInStep({ key, kind: 'second-admin-ask', userId: admin.id, data: { kind: 'admin_account', subject: 'New one (new-1)', details: ['admin'], about: '', at: Date.now(), byName: admin.name }, expiresAt: Date.now() + 3600e3 });
      if (db.close) await db.close();
      const listed = run('list');
      assert.equal(listed.status, 0, listed.stderr);
      assert.match(listed.stdout, /kkkkkkkkkk .*New one \(new-1\)/);
      assert.equal(run('confirm', 'zzzzzzzzzz').status, 1);
      const done = run('confirm', 'kkkkkkkkkk');
      assert.equal(done.status, 0, done.stderr);
      assert.match(run('list').stdout, /Nothing waits/);
      db = await open();
      assert.equal((await db.takeSignInStep('second-admin-yes', key)).data.by, 'system');
      if (db.close) await db.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
}

module.exports = { secondAdminChecks };
