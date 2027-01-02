// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { withLinkWorld } = require('./pub1-links');

const PASSWORD = 'Guarded-links-river-2569';
const DAY = 24 * 60 * 60 * 1000;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function changeChecks({ check, root }) {
  await check('account notices: every change to how an account signs in is emailed to its owner once, with who did it, and a change of email goes to the earlier address', () => withLinkWorld(root, async (w) => {
    const vault = require('../../server/lib/vault');
    const totp = require('../../server/lib/totp');
    vault.initVault({ secret: () => 'account-notices-key', setSecret() {} });
    for (const name of ['twofactor', 'users']) require(`../../server/api/${name}`).register(w.route, w.ctx);
    const told = [];
    w.ctx.mail.signInChanged = (person, what, { byAdmin = false } = {}) => told.push([what, person.email, byAdmin]);
    const admin = await w.person(['admin']);
    const passkeyFor = (user) => w.db.addPasskey({ id: crypto.randomUUID(), userId: user.id, publicKey: {}, alg: -7, signCount: 0, label: 'Phone', transports: [], createdAt: new Date().toISOString() });
    const twoStep = async (user) => {
      const { codes, hashes } = await totp.newBackupCodes(3);
      await w.db.updateUser(user.id, { twoFactor: { enabled: true, secret: vault.sealText('twoFactor', totp.newSecret()), backup: hashes } });
      return codes;
    };
    const now = (user) => w.db.findUserById(user.id);

    const teacher = await w.person(['teacher']);
    const byAdmin = (url, body = {}) => w.call(`POST /api/admin/users/:id${url}`, { user: admin, params: { id: teacher.id }, body: { password: PASSWORD, ...body } });
    await byAdmin('/password');
    await twoStep(teacher);
    await byAdmin('/2fa/reset', { identityCheck: 'in_person' });
    await passkeyFor(teacher);
    await byAdmin('', { removePasskeys: true });
    await byAdmin('', { removePasskeys: true });
    await byAdmin('', { email: 'moved@example.org' });
    await byAdmin('', { name: 'Another Name' });
    assert.deepEqual(told.splice(0), [
      ['password_reset', teacher.email, true], ['two_step_reset', teacher.email, true], ['passkeys_removed', teacher.email, true], ['email_changed', teacher.email, true],
    ]);

    const own = await w.person(['teacher']);
    const codes = await twoStep(own);
    await w.call('POST /api/me/2fa/backup-codes', { user: await now(own), body: { password: PASSWORD, code: codes[0] } });
    const fresh = await twoStep(own);
    await w.call('POST /api/me/2fa/disable', { user: await now(own), body: { password: PASSWORD, code: fresh[0] } });
    await passkeyFor(own);
    const [key] = await w.db.listPasskeys(own.id);
    await w.call('POST /api/passkeys/:id/delete', { user: await now(own), params: { id: key.id }, body: { password: PASSWORD } });
    w.comesAs(own);
    await w.finishSso(await w.startSso({ link: await now(own) }), { user: await now(own) });
    assert.ok((await now(own)).ssoSubject);
    await w.finishSso(await w.startSso());
    assert.deepEqual(told.splice(0), [
      ['backup_codes', own.email, false], ['two_step_off', own.email, false], ['passkey_removed', own.email, false], ['university_linked', own.email, false],
    ]);

    const student = await w.person(['student']);
    await w.call('POST /api/admin/users/:id/password', { user: admin, params: { id: student.id }, body: { password: PASSWORD } });
    assert.deepEqual(told, [], 'the notice about the pause of protected rights already says it');
    const never = await w.person(['teacher'], { passwordHash: '' });
    w.comesAs(never);
    await w.finishSso(await w.startSso());
    assert.ok((await now(never)).ssoSubject);
    assert.deepEqual(told, [], 'the first use of a new account is no change');
  }));

  await check('accounts asvs2 7.5.1: an administrator with two-step on gives the password and the code before the way another person signs in is changed, and so does a person who links a university account; other changes ask for the password alone', () => withLinkWorld(root, async (w) => {
    const vault = require('../../server/lib/vault');
    const totp = require('../../server/lib/totp');
    vault.initVault({ secret: () => 'account-notices-key', setSecret() {} });
    for (const name of ['twofactor', 'users']) require(`../../server/api/${name}`).register(w.route, w.ctx);
    const withTwoStep = async (user) => {
      const { codes, hashes } = await totp.newBackupCodes(8);
      await w.db.updateUser(user.id, { twoFactor: { enabled: true, secret: vault.sealText('twoFactor', totp.newSecret()), backup: hashes } });
      return codes;
    };
    const now = (user) => w.db.findUserById(user.id);
    const outcome = (work) => work.then(() => 'ok', (err) => `${err.code} ${err.detail || ''}`.trim());
    const admin = await w.person(['admin']);
    const codes = await withTwoStep(admin);
    const teacher = await w.person(['teacher']);
    const ask = async (url, body, code) => outcome(w.call(`POST /api/admin/users/:id${url}`, { user: await now(admin), params: { id: teacher.id }, body: { password: PASSWORD, ...body, ...(code ? { code } : {}) } }));
    for (const [url, body] of [['/password', {}], ['/2fa/reset', { identityCheck: 'in_person' }], ['', { removePasskeys: true }], ['', { email: 'moved@example.org' }]]) {
      const before = JSON.stringify(await now(teacher));
      assert.equal(await ask(url, body), 'proof_needed code', `${url} ${JSON.stringify(body)}`);
      assert.equal(JSON.stringify(await now(teacher)), before, 'nothing changed yet');
      assert.equal(await ask(url, body, codes.pop()), 'ok', `${url} ${JSON.stringify(body)}`);
    }
    assert.equal(await ask('', { active: false }), 'ok', 'turning an account off asks for the password alone');
    assert.equal(await ask('', { active: true }), 'proof_needed code', 'turning it on again lets somebody in');

    const own = await w.person(['teacher']);
    const [code] = await withTwoStep(own);
    const link = async (body) => outcome(w.call('POST /api/auth/sso/link', { user: await now(own), body: { password: PASSWORD, ...body } }));
    assert.equal(await link({}), 'proof_needed code');
    assert.equal(await link({ code }), 'ok');
  }));

  await check('accounts asvs1 6.4.1: a password an administrator made for somebody cannot become their own again, neither by changing it back later nor through a link', () => withLinkWorld(root, async (w) => {
    const { noteSecret } = require('../../server/lib/known-secrets');
    const { hashPassword } = require('../../server/lib/password');
    const { saveLink } = require('../../server/lib/reset-links');
    require('../../server/api/account').register(w.route, w.ctx);
    const admin = await w.person(['admin']);
    const temporary = 'Kq7mZt2vRb9xWd';
    const teacher = await w.person(['teacher']);
    await noteSecret(w.ctx.settings, teacher.id, admin, await hashPassword(temporary));
    const change = async (next) => w.call('POST /api/me/password', { user: await w.db.findUserById(teacher.id), body: { current: PASSWORD, next } }).then(() => 'ok', (err) => err.detail || err.code);
    assert.equal(await change(temporary), 'same_as_before');
    const token = crypto.randomBytes(32).toString('base64url');
    await saveLink(w.ctx.settings, token, { userId: teacher.id, expires: Date.now() + 60000 });
    const byLink = (password) => w.call('POST /api/auth/reset', { body: { token, password } }).then(() => 'ok', (err) => err.detail || err.code);
    assert.equal(await byLink(temporary), 'same_as_before');
    assert.equal(await byLink('a password of their own 91'), 'ok');
  }));

  await check('account notices: each letter is a security notice in both languages, names the account and holds no password, code or link that opens it', () => {
    const { createMailNotices } = require('../../server/lib/mail-notices');
    for (const lang of ['th', 'en']) {
      const sent = [];
      const notices = createMailNotices({
        mailer: { enabled: true, send: (msg, opts) => sent.push({ ...msg, opts }) }, branding: { appName: 'Uni' },
        settings: { get: () => ({ site: { publicUrl: 'https://uni.example' }, languages: { enabled: ['th', 'en'], default: 'th' } }), audit() {} },
      });
      const user = { id: 'u1', studentId: 's-0001', name: 'Somchai', email: 's@example.org', role: 'teacher', lang };
      for (const what of ['two_step_off', 'two_step_reset', 'backup_codes', 'passkey_removed', 'passkeys_removed', 'university_linked', 'password_reset', 'email_changed']) {
        notices.signInChanged(user, what);
        notices.signInChanged(user, what, { byAdmin: true });
      }
      for (const kind of ['after_failures', 'second_step', 'long_unused']) notices.unusualSignIn(user, kind, { count: 7 });
      for (const kind of ['password', 'invitation']) notices.secretExpires(user, kind, Date.parse('2027-01-05T03:00:00Z'));
      assert.equal(sent.length, 21);
      for (const m of sent) {
        assert.equal(m.to, 's@example.org');
        assert.equal(m.opts.pool, 'security');
        assert.match(m.text, /s-0001/);
        assert.doesNotMatch(`${m.subject} ${m.text} ${m.html}`, /undefined|\[object|token=|NaN/);
        assert.equal(/[\u0e00-\u0e7f]/.test(m.subject), lang === 'th', m.subject);
      }
      assert.match(sent[16].text, /7/);
      assert.match(sent[19].text, lang === 'th' ? /5 มกราคม 2570.*10:00/ : /5 January 2027.*10:00/);
      notices.signInChanged(user, 'no such change');
      notices.signInChanged({ ...user, email: '' }, 'two_step_off');
      assert.equal(sent.length, 21);
      notices.signInChanged(user, 'university_unlinked');
      assert.match(sent[21].text, lang === 'th' ? /ยกเลิกการเชื่อมกับบัญชีมหาวิทยาลัย/ : /university account was unlinked/);
      assert.equal(sent[21].opts.pool, 'security');
    }
  });
}

async function unusualChecks({ check }) {
  await check('account notices: a sign-in after five wrong tries, the right password without the second step, and a sign-in after months without use are emailed, once a day each; ordinary sign-ins are not', async () => {
    const { createSignIns } = require('../../server/lib/sign-ins');
    const T = Date.parse('2027-01-10T00:00:00Z');
    const iso = (ms) => new Date(ms).toISOString();
    const make = (rows = [], demo = false) => {
      const told = [];
      const db = {
        async addSignIn() {},
        async listSignIns(userId, { from = '', to = '', ok = null, limit = 500 } = {}) { return rows.filter((r) => r.userId === userId && r.at >= from && (!to || r.at < to) && (ok === null || r.ok === ok)).slice(0, limit); },
        async countSignInsBefore({ before }) { return rows.filter((r) => r.at < before).length; },
      };
      const signIns = createSignIns({ db, features: { on: () => true }, config: {}, demo, mail: { unusualSignIn: (user, kind, details) => told.push([user.id, kind, details.count || 0]) } });
      const at = async (ms, user, outcome, times = 1) => {
        for (let i = 0; i < times; i += 1) signIns.record({ headers: {}, socket: {} }, user, { method: 'password', ...outcome }, ms);
        await sleep(5);
      };
      return { told, at };
    };
    const bad = { ok: false, reason: 'wrong_password' };
    const good = { ok: true };
    const user = { id: 'u1', createdAt: iso(T - 400 * DAY) };
    const lately = [{ userId: 'u1', ok: true, at: iso(T - 3 * DAY) }, { userId: 'u9', ok: true, at: iso(T - 178 * DAY) }];

    const w = make(lately);
    await w.at(T, user, good);
    await w.at(T, user, bad, 4);
    await w.at(T, user, good);
    assert.deepEqual(w.told, [], 'a few typing mistakes');
    await w.at(T, user, bad, 5);
    await w.at(T + 1000, user, good);
    await w.at(T + 2000, user, bad, 6);
    await w.at(T + 3000, user, good);
    assert.deepEqual(w.told.splice(0), [['u1', 'after_failures', 5]], 'once a day');
    await w.at(T + 2 * DAY, user, bad, 5);
    await w.at(T + 3 * DAY + 1000, user, good);
    assert.deepEqual(w.told, [], 'tries of another day');
    await w.at(T, user, { ok: false, reason: 'account_disabled' }, 9);
    await w.at(T, user, good);
    assert.deepEqual(w.told, []);
    await w.at(T, user, { ok: false, reason: 'wrong_code', method: 'two_step', ended: true }, 2);
    assert.deepEqual(w.told.splice(0), [['u1', 'second_step', 0]]);

    const long = make([{ userId: 'u9', ok: true, at: iso(T - 178 * DAY) }]);
    await long.at(T, user, good);
    assert.deepEqual(long.told.splice(0), [['u1', 'long_unused', 0]]);
    await long.at(T, { id: 'u2', createdAt: iso(T - 10 * DAY) }, good);
    assert.deepEqual(long.told, [], 'a new account');
    const fresh = make([{ userId: 'u9', ok: true, at: iso(T - 5 * DAY) }]);
    await fresh.at(T, user, good);
    assert.deepEqual(fresh.told, [], 'the history does not reach back far enough to tell');
    const demo = make(lately, true);
    await demo.at(T, user, bad, 9);
    await demo.at(T, user, good);
    assert.deepEqual(demo.told, []);
  });

  await check('account notices: wrong tries that reached different server processes count together, and the owner is told once', async () => {
    const { createSignIns } = require('../../server/lib/sign-ins');
    const { shareAttempts } = require('../../server/lib/attempts');
    const counts = new Map();
    const none = async () => null;
    const db = {
      undoAttempt: none, takeSpread: none, removeSpread: none, beginGuess: none, releaseGuess: none, succeedGuess: none, failGuess: none, restoreGuess: none, saveMark: none, hasMark: none, sweepAttempts: none,
      async takeAttempt(key, { max }) {
        const n = counts.get(key) || 0;
        if (n >= max) return 60;
        counts.set(key, n + 1);
        return 0;
      },
      async attemptBlocked(key, { max }) { return (counts.get(key) || 0) >= max; },
      async resetAttempt(key) { counts.delete(key); },
      async addSignIn() {},
    };
    const unshare = await shareAttempts(db);
    try {
      const told = [];
      const make = () => createSignIns({ db, features: { on: () => true }, config: {}, mail: { unusualSignIn: (who, kind, details) => told.push([who.id, kind, details.count || 0]) } });
      const servers = [make(), make()];
      const user = { id: 'u1', createdAt: new Date().toISOString() };
      const sign = async (server, outcome) => {
        servers[server].record({ headers: {}, socket: {} }, user, { method: 'password', ...outcome });
        await sleep(5);
      };
      const bad = { ok: false, reason: 'wrong_password' };
      for (const server of [0, 1, 0]) await sign(server, bad);
      await sign(1, { ok: true });
      assert.deepEqual(told, [], 'three typing mistakes');
      for (const server of [0, 1, 0, 1, 0, 1]) await sign(server, bad);
      await sign(1, { ok: true });
      assert.deepEqual(told, [['u1', 'after_failures', 5]], 'each server alone saw only three');
      for (let i = 0; i < 6; i += 1) await sign(0, bad);
      await sign(0, { ok: true });
      assert.equal(told.length, 1, 'once a day, whichever server it was');
    } finally {
      unshare();
    }
  });

  await check('account notices: running out of tries at the second step is passed on as the end of that sign-in', async () => {
    const { hashes } = await require('../../server/lib/totp').newBackupCodes(1);
    const user = { id: 'u1', studentId: 's-1', name: 'S', twoFactor: { enabled: true, secret: '', backup: hashes } };
    const noted = [];
    const routes = {};
    let left = 2;
    require('../../server/api/twofactor').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db: { async findUserById() { return user; }, async updateUser() { return user; } }, auth: {}, settings: { audit() {} }, config: { app: { server: {} }, branding: {} }, access: {},
      secondStep: { async peek() { return 'u1'; }, async fail() { left -= 1; return left === 0; } }, signIns: { record: (req, who, outcome) => noted.push(outcome) },
    });
    const attempt = () => routes['POST /api/auth/2fa']({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {}, body: { code: 'zzzz-zzzz' } }).catch((err) => err.code);
    assert.deepEqual([await attempt(), await attempt()], ['wrong_code', 'two_factor_expired']);
    assert.deepEqual(noted.map((n) => n.ended), [false, true]);
  });
}

async function expiryChecks({ check, root }) {
  await check('account notices: two days before a temporary password or an invitation ends its owner is reminded once; one that was used, replaced, ended or turned off is not', () => withLinkWorld(root, async (w) => {
    const { warnOfExpiry, noteSecret } = require('../../server/lib/known-secrets');
    const { hashPassword } = require('../../server/lib/password');
    const admin = await w.person(['admin']);
    const told = [];
    Object.assign(w.ctx.mail, { enabled: () => true, secretExpires: (user, kind, expires) => told.push([user.studentId, kind, Math.round((expires - Date.now()) / DAY)]) });
    const hash = await hashPassword(PASSWORD);
    const temporary = async (extra = {}) => {
      const person = await w.person(['teacher'], { mustChangePassword: true, passwordHash: hash, ...extra });
      await noteSecret(w.settings, person.id, admin, hash);
      return person;
    };
    const waiting = await temporary();
    await temporary({ active: false });
    const used = await temporary();
    await w.db.updateUser(used.id, { mustChangePassword: false });
    const invited = await w.person(['teacher'], { passwordHash: '' });
    await w.invite(admin, invited);
    const joined = await w.person(['teacher'], { passwordHash: '' });
    await w.invite(admin, joined);
    await w.db.updateUser(joined.id, { ssoSubject: 'https://idp.example|joined' });
    const run = (days) => warnOfExpiry(w.ctx, Date.now() + days * DAY);
    assert.deepEqual([await run(0), await run(4.9), await run(7.1)], [{ told: 0 }, { told: 0 }, { told: 0 }], 'too early, and too late');
    assert.deepEqual(await run(5.1), { told: 2 });
    assert.deepEqual(told.splice(0).toSorted(), [[invited.studentId, 'invitation', 7], [waiting.studentId, 'password', 7]].toSorted());
    assert.deepEqual(await run(5.6), { told: 0 }, 'once');
    const { temporaryPasswordExpired } = require('../../server/lib/known-secrets');
    const now = await w.db.findUserById(waiting.id);
    assert.deepEqual([await temporaryPasswordExpired(w.settings, now, Date.now() + 6 * DAY), await temporaryPasswordExpired(w.settings, now, Date.now() + 8 * DAY)], [false, true], 'the reminder does not make it last longer');
    await noteSecret(w.settings, waiting.id, admin, hash);
    assert.deepEqual(await run(5.1), { told: 1 }, 'a new temporary password is a new one');
    w.ctx.mail.enabled = () => false;
    await noteSecret(w.settings, waiting.id, admin, hash);
    assert.deepEqual(await run(5.1), { told: 0 }, 'no email set up: nothing is marked as told');
  }));
}

async function accountNoticeChecks({ check, root }) {
  await changeChecks({ check, root });
  await unusualChecks({ check });
  await expiryChecks({ check, root });
}

module.exports = { accountNoticeChecks };
