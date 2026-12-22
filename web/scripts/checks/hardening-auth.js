'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function keyServer(extra = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'z1', use: 'sig', ...extra };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const sign = (claims) => {
    const data = `${b64({ alg: 'RS256', kid: 'z1', typ: 'JWT' })}.${b64(claims)}`;
    return `${data}.${crypto.sign('sha256', Buffer.from(data), privateKey).toString('base64url')}`;
  };
  return { jwksUri: `http://127.0.0.1:${server.address().port}/jwks-${crypto.randomBytes(4).toString('hex')}`, sign, close: () => server.close() };
}

const fakeRes = () => {
  const headers = {};
  return { statusCode: 200, headers, getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; } };
};

const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);

async function hardeningAuthChecks({ check }) {
  const { passwordProblem } = require('../../server/lib/password');

  await check('auth z1: common passwords and their usual variations (a word or keyboard row with digits or symbols around it, look-alike letters, a repeated word) are refused as too common', async () => {
    const weak = ['Password2024!', 'P@ssw0rd2026', 'iloveyou123', 'qwerty12345', '1q2w3e4r5t', '0987654321', 'abc1234567', 'football2569', 'Bangkok2569!', 'asdfghjkl;', 'lalalalala', 'passwordpassword', 'Thailand@2026', 'Admin@12345', 'zxcvbnm123', 'Scholaryx2026!', 'ab12345678', 'Welcome2026', 'Sawasdee123', 'iloveyou!!', 'Student2026', 'Teacher@123'];
    const missed = weak.filter((p) => passwordProblem(p) !== 'too_common');
    assert.deepEqual(missed, [], `not refused: ${missed.join(', ')}`);
    const fine = ['Strong-Pass-2026', 'a brand new password 2569', 'correct horse battery staple', '8462019573', 'tR7#kq92Lm', 'love my dog bingo', 'ทดสอบรหัสผ่านยาว', 'x'.repeat(4) + 'Lq9#mZ2v'];
    const refused = fine.filter((p) => passwordProblem(p) !== null);
    assert.deepEqual(refused, [], `refused by mistake: ${refused.join(', ')}`);
    assert.equal(passwordProblem('a'.repeat(9) + 'b'.repeat(55) + 'c'.repeat(64)), null, 'a long password of 128 characters is accepted');
  });

  const totp = require('../../server/lib/totp');

  await check('auth z2: backup codes are kept as salted slow hashes, still match however they are typed, and older plain hashes keep working', async () => {
    const { codes, hashes } = await totp.newBackupCodes();
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.ok(codes.every((c) => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(c)), codes.join(' '));
    assert.ok(hashes.every((h) => /^scrypt\$\d+\$[\w-]+\$[\w-]+$/.test(h)), 'salted scrypt form');
    assert.ok(hashes.every((h, i) => h !== totp.hashBackupCode(codes[i]) && !h.includes(totp.hashBackupCode(codes[i]))), 'not the plain SHA-256');
    const again = await totp.newBackupCodes();
    assert.notEqual(hashes[0].split('$')[2], again.hashes[0].split('$')[2], 'each set has its own salt');
    assert.equal(await totp.matchBackupCode(codes[3], hashes), hashes[3]);
    assert.equal(await totp.matchBackupCode(codes[3].toUpperCase().replace('-', ' '), hashes), hashes[3]);
    assert.equal(await totp.matchBackupCode('zzzz-zzzz', hashes), null);
    assert.equal(await totp.matchBackupCode(codes[3], again.hashes), null);
    const legacy = totp.backupCodes();
    assert.equal(await totp.matchBackupCode(legacy.codes[1], [...legacy.hashes, ...hashes]), legacy.hashes[1]);
  });

  await check('auth z3: turning on two-step sign-in stores the backup codes as salted hashes, and each still signs in once', async () => {
    const vault = require('../../server/lib/vault');
    const { register } = require('../../server/api/twofactor');
    vault.initVault({ secret: () => 'hardening-auth-key', setSecret() {} });
    const secret = totp.newSecret();
    const users = new Map([['u1', { id: 'u1', studentId: 'z-user', name: 'Z', role: 'student', passwordHash: 'x', twoFactor: { enabled: false, pending: vault.sealText('twoFactor', secret) } }]]);
    const db = {
      async findUserById(id) { return users.has(id) ? JSON.parse(JSON.stringify(users.get(id))) : null; },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
    };
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, config: { app: { server: {} }, branding: {} }, settings: { audit() {} }, access: { twoFactorRequired: () => false },
      auth: { async startSession() {}, async endAllSessions() {} },
      secondStep: { peek: () => 'u1', fail: () => false, finish() {} },
    });
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const on = await routes['POST /api/me/2fa/enable']({ req, res: fakeRes(), user: await db.findUserById('u1'), body: { code: totp.codeAt(secret) } });
    const stored = users.get('u1').twoFactor.backup;
    assert.equal(stored.length, 10);
    assert.ok(stored.every((h) => h.startsWith('scrypt$')), 'salted');
    assert.ok(on.backupCodes.every((c) => !stored.includes(totp.hashBackupCode(c))), 'no plain SHA-256 of a code is stored');
    const signIn = (code) => codeOf(routes['POST /api/auth/2fa']({ req, res: fakeRes(), body: { code } }));
    assert.equal(await signIn(on.backupCodes[0]), 'ok');
    assert.equal(await signIn(on.backupCodes[0]), 'wrong_code');
    assert.equal(users.get('u1').twoFactor.backup.length, 9);
  });

  const oidc = require('../../server/lib/oidc');

  await check('auth z4: the university sign-in refuses an ID token that is not valid yet (nbf), and a token whose key is listed for another signature type', async () => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: 'https://idp.example.edu', aud: 'app', nonce: 'n1', sub: 's1', iat: now, exp: now + 600 };
    const keys = await keyServer({ alg: 'RS256' });
    try {
      const opts = { jwksUri: keys.jwksUri, issuer: claims.iss, clientId: 'app', nonce: 'n1' };
      assert.equal((await oidc.verifyIdToken(keys.sign(claims), opts)).sub, 's1');
      assert.equal((await oidc.verifyIdToken(keys.sign({ ...claims, nbf: now - 5 }), opts)).sub, 's1');
      await assert.rejects(oidc.verifyIdToken(keys.sign({ ...claims, nbf: now + 3600 }), opts), (err) => err.code === 'bad_claims');
      await assert.rejects(oidc.verifyIdToken(keys.sign({ ...claims, nbf: 'soon' }), opts), (err) => err.code === 'bad_claims');
    } finally {
      keys.close();
    }
    const other = await keyServer({ alg: 'RS512' });
    try {
      await assert.rejects(oidc.verifyIdToken(other.sign(claims), { jwksUri: other.jwksUri, issuer: claims.iss, clientId: 'app', nonce: 'n1' }), (err) => err.code === 'bad_token');
    } finally {
      other.close();
    }
  });

  await check('auth z5: removing a passkey asks for the password (or code) first, like adding one; someone else\'s passkey stays not found', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const { register } = require('../../server/api/passkey');
    const me = { id: 'pz1', studentId: 'pz-1', name: 'P', email: 'p@example.edu', role: 'student', active: true, passwordHash: await hashPassword('Passkey-owner-2569!') };
    const keys = [{ id: 'k-mine', userId: me.id, label: 'Phone' }, { id: 'k-other', userId: 'pz2', label: 'Other' }];
    const db = {
      async findUserById(id) { return id === me.id ? { ...me } : null; },
      async listPasskeys(userId) { return keys.filter((k) => k.userId === userId); },
      async findPasskey(id) { return keys.find((k) => k.id === id) || null; },
      async addPasskey() {},
      async updatePasskeyUse() {},
      async deletePasskey(userId, id) {
        const i = keys.findIndex((k) => k.userId === userId && k.id === id);
        if (i < 0) return false;
        keys.splice(i, 1);
        return true;
      },
    };
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db,
      auth: { listSessions: async () => [{ id: 's', current: true, createdAt: Date.now() }] },
      config: { app: { server: {}, security: {} }, branding: {} },
      settings: { get: () => ({ auth: { passkey: { enabled: true } } }), audit() {} },
      network: { limits: { loginPerAddress: () => 100 } },
    });
    const del = (id, body) => codeOf(routes['POST /api/passkeys/:id/delete']({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, user: { ...me }, params: { id }, body }));
    assert.equal(await del('k-mine', {}), 'proof_needed');
    assert.equal(await del('k-mine', { password: 'not-my-password-1' }), 'wrong_password');
    assert.equal(keys.length, 2, 'nothing removed without the password');
    assert.equal(await del('k-other', { password: 'Passkey-owner-2569!' }), 'not_found');
    assert.equal(await del('k-mine', { password: 'Passkey-owner-2569!' }), 'ok');
    assert.deepEqual(keys.map((k) => k.id), ['k-other']);
  });

  await check('auth z6: an applicant who signs in again on the same browser ends the applicant session that browser had before', async () => {
    const codes = require('../../server/lib/admissions/codes');
    const applicants = require('../../server/lib/admissions/applicants');
    const gate = require('../../server/lib/admissions');
    const { REQUIRED_METHODS } = require('../../server/db/admissions');
    const calls = [];
    const rows = { applicant: { id: 'ap_1', version: 1, lang: 'en' }, code: null };
    const own = {
      async getApplicantByEmailHash() { return rows.applicant; },
      async getApplicant() { return rows.applicant; },
      async getApplyCode() { return rows.code; },
      async spendApplyCodeTry() { return { ...rows.code, tries: 1 }; },
      async deleteApplyCode() { return true; },
      async saveApplicant(patch) { return { ...rows.applicant, ...patch, version: 2 }; },
      async createApplySession(s) { calls.push(['create', s.id]); },
      async deleteApplySession(id) { calls.push(['delete', id]); return true; },
      async addAdmissionsAudit() {},
    };
    const db = Object.fromEntries(REQUIRED_METHODS.map((m) => [m, own[m] || (async () => null)]));
    const key = crypto.randomBytes(32).toString('base64url');
    const ctx = { admissionsDb: db, settings: { secret: () => key }, secureCookies: false };
    const x = gate.forCtx(ctx);
    rows.code = { id: 'c1', tries: 0, expiresAt: new Date(Date.now() + 600e3).toISOString(), codeHash: codes.codeHash(x, 'ap_1', '123456') };
    const before = crypto.randomBytes(32).toString('base64url');
    const req = { headers: { cookie: `scx_apply=${before}` }, socket: { remoteAddress: '127.0.0.1' } };
    await codes.signIn(ctx, { email: 'someone@example.edu', code: '123456' }, { ip: '203.0.113.9', res: fakeRes(), req });
    assert.deepEqual(calls.filter((c) => c[0] === 'delete'), [['delete', applicants.hashOf(before)]], 'the earlier session is ended');
    assert.equal(calls.filter((c) => c[0] === 'create').length, 1);
    assert.notEqual(calls.find((c) => c[0] === 'create')[1], applicants.hashOf(before), 'a new session id');
  });

  await check('auth z7: a temporary password from an admin stops working after 7 days unused; a newer one, or the person\'s own password, is not affected', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const { noteSecret, TEMPORARY_DAYS } = require('../../server/lib/known-secrets');
    const { register } = require('../../server/api/auth');
    assert.equal(TEMPORARY_DAYS, 7);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-zauth-'));
    try {
      const audits = [];
      const notes = [];
      let started = 0;
      const settings = { privateDir: tmp, siteMode: 'real', get: () => ({ site: {} }), secret: () => '', audit: (e) => audits.push(e) };
      const users = new Map();
      const add = async (id, password, mustChangePassword) => users.set(id, { id, studentId: id, email: `${id}@example.edu`, name: id, role: 'student', active: true, passwordHash: await hashPassword(password), mustChangePassword });
      await add('old-temp', 'Temp-old-Kq7mZ2', true);
      await add('new-temp', 'Temp-new-Lp8nX3', true);
      await add('own-pw', 'My-own-choice-2569', false);
      const db = {
        async findUserByLogin(text) { return users.get(text) || null; },
        async findUserById(id) { return users.get(id) || null; },
      };
      const routes = {};
      const made = register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
        db, settings, config: { app: { server: {}, security: {} }, branding: {} },
        auth: { async startSession() { started += 1; } }, access: { homePath: () => '/' }, features: { on: () => true },
        secondStep: { begin() {} }, signIns: { record: (req, user, o) => notes.push(o) },
        network: { limits: { loginPerAccount: () => 100, loginPerAddress: () => 1000, loginAccountLock: () => ({ maxFailures: 50, firstWaitMinutes: 5, maxWaitMinutes: 60 }) } },
      });
      const realNow = Date.now;
      const admin = { id: 'admin-1' };
      try {
        Date.now = () => realNow() - 8 * 24 * 3600e3;
        noteSecret(settings, 'old-temp', admin, users.get('old-temp').passwordHash);
        noteSecret(settings, 'own-pw', admin, await hashPassword('the-temporary-one-9'));
        Date.now = () => realNow() - 2 * 24 * 3600e3;
        noteSecret(settings, 'new-temp', admin, users.get('new-temp').passwordHash);
      } finally {
        Date.now = realNow;
      }
      const login = (identifier, password) => codeOf(routes['POST /api/auth/login']({ req: { headers: {}, socket: { remoteAddress: '198.51.100.7' } }, res: fakeRes(), body: { identifier, password } }));
      assert.equal(await login('old-temp', 'Temp-old-Kq7mZ2'), 'temporary_password_expired');
      assert.equal(started, 0, 'no session for an expired temporary password');
      assert.ok(audits.some((a) => a.action === 'login_temporary_password_expired' && a.name === 'old-temp'));
      assert.ok(notes.some((n) => n.reason === 'temporary_password_expired'));
      assert.equal(await login('old-temp', 'a-wrong-password-1'), 'invalid_credentials', 'a wrong password still says only that');
      assert.equal(await login('new-temp', 'Temp-new-Lp8nX3'), 'ok');
      assert.equal(await login('own-pw', 'My-own-choice-2569'), 'ok');
      users.set('own-pw', { ...users.get('own-pw'), mustChangePassword: true });
      assert.equal(await login('own-pw', 'My-own-choice-2569'), 'ok', 'an old note about another password does not lock out the person\'s own password');
      assert.equal(started, 3);
      if (made && typeof made.flush === 'function') made.flush();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { hardeningAuthChecks };
