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

  await check('auth asvs1 6.2.4: well-known leaked passwords that only a longer list catches are refused, and ordinary ones still pass', async () => {
    const weak = ['1234567891', 'cinderella', 'california', 'Cinderella', 'California1!', 'homelesspa', 'passer2009'];
    const missed = weak.filter((p) => passwordProblem(p) !== 'too_common');
    assert.deepEqual(missed, [], `not refused: ${missed.join(', ')}`);
    const { COMMON_PASSWORDS } = require('../../server/lib/common-passwords');
    assert.ok([...COMMON_PASSWORDS].filter((p) => p.length >= 10).length > 2700, 'the list holds words as long as the shortest password allowed');
    const fine = ['river stone lamp 48', 'Kx7-moonlit-harbor', 'ฝนตกหนักวันจันทร์', 'green-kettle-91-road'];
    assert.deepEqual(fine.filter((p) => passwordProblem(p) !== null), []);
  });

  await check('auth asvs3 6.2.4: the list holds more than 3,000 of the most used passwords that are long enough to be allowed, and names where it comes from', async () => {
    const { COMMON_PASSWORDS } = require('../../server/lib/common-passwords');
    assert.ok([...COMMON_PASSWORDS].filter((p) => p.length >= 10).length > 5000);
    const weak = ['dreamtheater', 'motorola123', 'uchihasaske', 'gwiazdeczka'];
    assert.deepEqual(weak.filter((p) => passwordProblem(p) !== 'too_common'), []);
    const folder = path.join(__dirname, '..', '..', 'server', 'assets', 'passwords');
    const lines = fs.readFileSync(path.join(folder, 'common.txt'), 'utf8').split('\n').filter(Boolean);
    const source = fs.readFileSync(path.join(folder, 'SOURCE.md'), 'utf8');
    assert.ok(source.includes(`(${lines.length.toLocaleString('en-US')} passwords`), `SOURCE.md must say ${lines.length}`);
    for (const licence of ['LICENSE-django', 'LICENSE-seclists']) {
      assert.ok(source.includes(licence));
      assert.ok(fs.existsSync(path.join(folder, licence)), licence);
    }
  });

  await check('auth asvs2 6.1.2: a password made only of the names of the system, the university, its address and the roles is refused, whatever digits and symbols are around them; one with a word of its own passes', async () => {
    const site = { branding: { appName: 'Learnbridge', institution: { name: 'University of Example City', nameLocal: 'มหาวิทยาลัยตัวอย่าง' } }, publicUrl: 'https://docs.unicorner.ac.th' };
    const weak = ['Learnbridge#2570', 'unicorner-Example-1', 'Docs.Unicorner.ac.th!'.replace('.ac.th', ''), '2570มหาวิทยาลัยตัวอย่าง', 'uec-uec-uec-2570', 'examplecity(admin)', 'University...Staff...'];
    const missed = weak.filter((p) => passwordProblem(p, {}, site) !== 'too_common');
    assert.deepEqual(missed, [], `not refused: ${missed.join(', ')}`);
    const fine = ['Learnbridge kettle 91', 'unicorner-velvet-7', 'example of a longer sentence', '8462019573'];
    assert.deepEqual(fine.filter((p) => passwordProblem(p, {}, site) !== null), []);
    assert.equal(passwordProblem('Learnbridge#2570'), null, 'a name of another site is no reason here');

    const { hashPassword } = require('../../server/lib/password');
    const user = { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', passwordHash: await hashPassword('the old password 2569') };
    const routes = {};
    require('../../server/api/account').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db: { async findUserById() { return user; }, async updateUser() { return user; } },
      auth: {}, settings: { audit() {}, get: () => ({ site: { publicUrl: site.publicUrl } }) }, config: { branding: site.branding },
    });
    const change = (next) => routes['POST /api/me/password']({ req: { headers: {} }, res: {}, user, body: { current: 'the old password 2569', next } }).then(() => 'ok', (err) => err.detail || err.code);
    assert.equal(await change('Learnbridge#2570'), 'too_common', 'the page that changes a password uses the names of this site');
    assert.equal(await change('unicorner@2570'), 'too_common');
  });

  await check('auth: "sign out on all other devices" gives this browser a new key, but the sign-in stays as old as it was and ends when it would have', async () => {
    const { createAuth } = require('../../server/lib/auth');
    const { createSessionStore } = require('../../server/lib/session');
    const { openDbSessionStore } = require('../../server/lib/session-db');
    const rows = new Map();
    const table = {
      async createWebSession(row) { rows.set(row.key, row); },
      async getWebSession(key) { return rows.get(key) || null; },
      async touchWebSession() {},
      async listWebSessions(userId) { return [...rows.values()].filter((r) => r.userId === userId); },
      async deleteWebSessions({ key, userId }) { for (const [k, r] of rows) if (k === key || r.userId === userId) rows.delete(k); },
    };
    const user = { id: 'u1', studentId: 's-0001', name: 'S', role: 'student', passwordHash: '' };
    const real = Date.now;
    for (const [name, sessions] of [['private folder', createSessionStore({ ttlHours: 8 })], ['database', await openDbSessionStore({ db: table, ttlHours: 8, now: () => Date.now() })]]) {
      const db = { async findUserById() { return { ...user }; } };
      const auth = createAuth({ db, sessions, secureCookies: false });
      const routes = {};
      require('../../server/api/account').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, { db, auth, settings: { audit() {} } });
      const cookieOf = (res) => String([].concat(res.headers['set-cookie']).at(-1)).split(';')[0];
      const first = fakeRes();
      const begun = real();
      try {
        Date.now = () => begun;
        await auth.startSession(first, user, { headers: {} });
        let cookie = cookieOf(first);
        const press = async () => {
          const req = { headers: { cookie }, method: 'POST', socket: { remoteAddress: '127.0.0.1' } };
          const res = fakeRes();
          const who = await auth.currentUser(req);
          if (!who) return 'signed out';
          const said = await codeOf(routes['POST /api/me/sessions/end-others']({ req, res, user: who, body: {} }));
          if (said === 'ok') cookie = cookieOf(res);
          return said;
        };
        const old = cookie;
        Date.now = () => begun + 9 * 60 * 1000;
        assert.equal(await press(), 'ok', name);
        assert.notEqual(cookie, old, `${name}: a new key`);
        const [here] = await auth.listSessions({ headers: { cookie } }, user.id);
        assert.equal(here.createdAt, begun, `${name}: the sign-in is not younger`);
        Date.now = () => begun + 11 * 60 * 1000;
        assert.equal(await press(), 'sign_in_again', `${name}: pressing it again and again does not keep the sign-in fresh`);
        const req = { headers: { cookie }, method: 'GET' };
        assert.ok(await auth.currentUser(req));
        assert.equal(auth.sessionEndsIn(req), 8 * 3600 - 11 * 60, `${name}: the page is told when the session ends`);
      } finally {
        Date.now = real;
        sessions.close();
      }
    }
  });

  await check('json database: after one write that failed, the next one saves everything again, and no half-written file is left', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-json-again-'));
    const fsp = require('node:fs/promises');
    const rename = fsp.rename;
    try {
      const file = path.join(dir, 'db.json');
      const seed = path.join(dir, 'seed.json');
      fs.writeFileSync(seed, '{}');
      const db = await require('../../server/db/adapters/json')({ file, seed }, { root: dir });
      const person = (n) => ({ studentId: `s-${n}`, email: `s${n}@example.edu`, name: `S${n}`, role: 'student', passwordHash: '' });
      fsp.rename = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
      await assert.rejects(db.createUser(person(1)), { code: 'EBUSY' });
      fsp.rename = rename;
      await db.createUser(person(2));
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')).users.map((u) => u.studentId);
      assert.deepEqual(saved, ['s-1', 's-2']);
      assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
    } finally {
      fsp.rename = rename;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const totp = require('../../server/lib/totp');

  await check('auth z2: backup codes are kept as salted slow hashes, still match however they are typed, and older plain hashes keep working', async () => {
    const { codes, hashes } = await totp.newBackupCodes();
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.ok(codes.every((c) => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(c)), codes.join(' '));
    assert.ok(hashes.every((h) => /^scrypt\$\d+:\d+:\d+\$[\w-]+\$[\w-]+$/.test(h)), 'salted scrypt form, with its settings');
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
    const sessions = [];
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
      auth: {
        listSessions: async () => [{ id: 's', current: true, createdAt: Date.now() }],
        endAllSessions: async (id) => { sessions.push(`end ${id}`); },
        startSession: async (res, user, req, { renew }) => { sessions.push(`start ${user.id} ${renew}`); },
      },
      config: { app: { server: {}, security: {} }, branding: {} },
      settings: { get: () => ({ auth: { passkey: { enabled: true } } }), audit() {} },
      network: { limits: { loginPerAddress: () => 100 } },
    });
    const del = (id, body) => codeOf(routes['POST /api/passkeys/:id/delete']({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, user: { ...me }, params: { id }, body }));
    assert.equal(await del('k-mine', {}), 'proof_needed');
    assert.equal(await del('k-mine', { password: 'not-my-password-1' }), 'wrong_password');
    assert.equal(keys.length, 2, 'nothing removed without the password');
    assert.equal(await del('k-other', { password: 'Passkey-owner-2569!' }), 'not_found');
    assert.deepEqual(sessions, [], 'a refused request signs nobody out');
    assert.equal(await del('k-mine', { password: 'Passkey-owner-2569!' }), 'ok');
    assert.deepEqual(sessions, ['end pz1', 'start pz1 true'], 'a device that signed in with it is signed out, this one stays');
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
