'use strict';

// The test servers must not read an installer's .env (it could point at a real database or turn on https-only cookies).
process.env.SCX_NO_DOTENV = '1';
// Every test server (they inherit this environment) starts from the sample university, not the blank kit.
process.env.SCX_SEED_FILE = require('node:path').join(__dirname, 'fixtures', 'seed.json');

/**
 * End-to-end check: starts the server on a free port (picked by the system) with a throwaway database,
 * walks through every screen's API, then shuts down. Run: npm run check
 */

const { spawn, ChildProcess } = require('node:child_process');
const fs = require('node:fs');

const killChild = ChildProcess.prototype.kill;
ChildProcess.prototype.kill = function kill(signal) {
  return killChild.call(this, signal === undefined ? 'SIGKILL' : signal);
};
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer, dropClosedConnections } = require('./lib/ports');
const { useSampleConfig } = require('./lib/fixtures');
const { useRunTemp } = require('./lib/run-temp');
const { checksIfThere } = require('./lib/show-site');

useRunTemp();
const root = path.resolve(__dirname, '..');
let port = 0;
let base = '';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-check-'));
const dbFile = path.join(tmpDir, 'db.json');

const privateDir = path.join(tmpDir, 'private');
const uploadDir = path.join(tmpDir, 'uploads');
const formsDir = path.join(tmpDir, 'forms');
const siteDir = path.join(tmpDir, 'site');
fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), formsDir, { recursive: true });
useSampleConfig(privateDir);
const suiteConfig = path.join(privateDir, 'config', 'app.json');
fs.writeFileSync(suiteConfig, JSON.stringify({ ...JSON.parse(fs.readFileSync(suiteConfig, 'utf8')), security: { rateLimits: { api: { perAddress: 6000 } } } }));
process.env.SCX_BACKUP_DIR = process.env.SCX_BACKUP_DIR || path.join(tmpDir, 'backups');

let cookie = ''; // the sign-in session (scx_sid)
let ssoCookie = ''; // the short-lived university sign-in cookie (scx_sso)
const results = [];

async function call(method, url, { body, headers = {}, raw = false, at = base, plain = false } = {}) {
  const approving = !plain && method === 'POST' && body && typeof body === 'object' && body.status === 'approved' && body.version === undefined
    && /^\/api\/staff\/requests\/[^/]+\/status$/.test(url);
  if (approving) {
    const seen = await call('GET', url.replace(/\/status$/, ''), { headers, at });
    if (seen.data && seen.data.request) body = { ...body, version: seen.data.request.version };
  }
  const jar = [cookie, ssoCookie].filter(Boolean).join('; ');
  await dropClosedConnections();
  const res = await fetch(at + url, {
    method,
    redirect: 'manual',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(jar ? { Cookie: jar } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(';')[0];
    if (pair.startsWith('scx_sso=')) ssoCookie = pair === 'scx_sso=' ? '' : pair;
    else cookie = pair;
  }
  const type = res.headers.get('content-type') || '';
  const data = raw ? await res.arrayBuffer() : type.includes('json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, data };
}

async function addAccount({ studentId, name, email, password, faculty = undefined }) {
  cookie = '';
  await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
  const made = await call('POST', '/api/admin/users', { body: { studentId, name, email, role: 'student', ...(faculty ? { faculty } : {}) } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  cookie = '';
  assert.equal((await call('POST', '/api/auth/login', { body: { identifier: studentId, password: made.data.temporaryPassword } })).status, 200);
  const set = await call('POST', '/api/me/password', { body: { current: made.data.temporaryPassword, next: password } });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  cookie = '';
  return made.data.user;
}

let checking = '';
process.on('uncaughtExceptionMonitor', () => fs.writeSync(2, `\nThe run stopped during or after: ${checking}\n`));

async function check(name, fn) {
  checking = name;
  try {
    await fn();
    results.push(['ok', name]);
  } catch (err) {
    results.push(['FAIL', `${name} — ${err.message}`]);
  }
}

// ---------- Passkeys: a software "device" that signs exactly like a real one ----------

const crypto = require('node:crypto');
const { softDevice } = require('./lib/soft-device');

async function passkeyChecks() {
  const at = `http://localhost:${port}`;
  const device = softDevice('localhost', at);
  const login = async () => {
    cookie = '';
    await call('POST', '/api/auth/login', { at, body: { identifier: '64000001', password: 'scholaryx-demo' } });
  };
  const loginOptions = async () => (await call('POST', '/api/auth/passkey/options', { at, body: {} })).data.publicKey.challenge;

  await check('passkey: refused on a bare IP address with a clear reason', async () => {
    await login();
    const r = await call('POST', '/api/passkeys/register/options', { body: {} });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'passkey_needs_name');
  });
  await check('passkey: turning it on asks for the current password again', async () => {
    await login();
    assert.equal((await call('GET', '/api/passkeys', { at })).data.confirmWith, 'password');
    assert.equal((await call('POST', '/api/passkeys/register/options', { at, body: {} })).data.error, 'proof_needed');
    const wrong = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'not my password' } });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.data.error, 'wrong_password');
    assert.equal(wrong.data.publicKey, undefined);
  });
  await check('passkey: turning it on works, with the person\'s details in the options', async () => {
    await login();
    const opt = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'scholaryx-demo' } });
    assert.equal(opt.status, 200);
    assert.equal(opt.data.publicKey.rp.id, 'localhost');
    assert.equal(opt.data.publicKey.authenticatorSelection.userVerification, 'required');
    const r = await call('POST', '/api/passkeys/register/verify', { at, body: device.register(opt.data.publicKey.challenge) });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const list = await call('GET', '/api/passkeys', { at });
    assert.equal(list.data.passkeys.length, 1);
    assert.equal(list.data.passkeys[0].label, 'Test device');
    assert.equal(list.data.passkeys[0].publicKey, undefined, 'public key must not be sent back');
  });
  await check('passkey: a challenge cannot be used twice', async () => {
    const opt = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'scholaryx-demo' } });
    const body = softDevice('localhost', at).register(opt.data.publicKey.challenge);
    await call('POST', '/api/passkeys/register/verify', { at, body });
    const again = await call('POST', '/api/passkeys/register/verify', { at, body });
    assert.equal(again.data.error, 'passkey_expired');
    const list = await call('GET', '/api/passkeys', { at });
    for (const p of list.data.passkeys.filter((x) => x.id !== device.id)) {
      await call('POST', `/api/passkeys/${p.id}/delete`, { at, body: { password: 'scholaryx-demo' } });
    }
  });
  await check('passkey: turning on without fingerprint/face check is refused', async () => {
    const opt = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'scholaryx-demo' } });
    const r = await call('POST', '/api/passkeys/register/verify', { at, body: softDevice('localhost', at).register(opt.data.publicKey.challenge, { flags: 0x41 }) });
    assert.equal(r.data.error, 'passkey_not_verified');
  });
  await check('passkey: a passkey made for another website is refused', async () => {
    const opt = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'scholaryx-demo' } });
    const r = await call('POST', '/api/passkeys/register/verify', { at, body: softDevice('localhost', 'https://evil.example').register(opt.data.publicKey.challenge) });
    assert.equal(r.status, 403);
  });
  await check('passkey: one-button sign-in works after signing out', async () => {
    await call('POST', '/api/auth/logout', { at, body: {} });
    cookie = '';
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions()) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user.studentId, '64000001');
    assert.equal((await call('GET', '/api/me', { at })).status, 200);
    const list = await call('GET', '/api/passkeys', { at });
    assert.ok(list.data.passkeys[0].lastUsedAt, 'last used date recorded');
  });
  await check('passkey: wrong signature is refused', async () => {
    cookie = '';
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions(), { tamper: true }) });
    assert.equal(r.status, 401);
    assert.equal(cookie, '');
  });
  await check('passkey: a counter that does not go up (copied device) is refused', async () => {
    cookie = '';
    const ok = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions()) });
    assert.equal(ok.status, 200, 'fresh sign-in first');
    cookie = '';
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions(), { keepCounter: true }) });
    assert.equal(r.status, 401);
    assert.equal(cookie, '');
  });
  await check('passkey: sign-in without fingerprint/face check is refused', async () => {
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions(), { flags: 0x01 }) });
    assert.equal(r.data.error, 'passkey_not_verified');
  });
  await check('passkey: an unknown device gets a "not set up" answer', async () => {
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: softDevice('localhost', at).signIn(await loginOptions()) });
    assert.equal(r.data.error, 'passkey_unknown');
  });
  await check('passkey: another person cannot remove it; the owner can', async () => {
    cookie = '';
    await call('POST', '/api/auth/login', { at, body: { identifier: 'test@example.org', password: 'long-enough-pw' } });
    assert.equal((await call('POST', `/api/passkeys/${device.id}/delete`, { at, body: {} })).status, 404);
    await login();
    assert.equal((await call('POST', `/api/passkeys/${device.id}/delete`, { at, body: {} })).data.error, 'proof_needed');
    assert.equal((await call('POST', `/api/passkeys/${device.id}/delete`, { at, body: { password: 'scholaryx-demo' } })).status, 200);
    cookie = '';
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: device.signIn(await loginOptions()) });
    assert.equal(r.data.error, 'passkey_unknown');
  });
  await check('passkey: broken data is rejected cleanly', async () => {
    const r = await call('POST', '/api/auth/passkey/verify', { at, body: { id: 'x', clientDataJSON: '!!!', authenticatorData: 'AA', signature: 'AA' } });
    assert.equal(r.status, 400);
  });
  await check('passkey: an account without a password confirms with a two-step code, or else a sign-in less than 10 minutes old', async () => {
    const { register } = require('../server/api/passkey');
    const vault = require('../server/lib/vault');
    vault.initVault({ secret: () => 'passkey-check-key', setSecret() {} });
    const totp = require('../server/lib/totp');
    const secret = totp.newSecret();
    const users = new Map([
      ['s1', { id: 's1', studentId: 'sso-1', name: 'S', email: 's1@example.edu', twoFactor: { enabled: true, secret: vault.sealText('twoFactor', secret), lastStep: 0, backup: [] } }],
      ['s2', { id: 's2', studentId: 'sso-2', name: 'T', email: 's2@example.edu' }],
    ]);
    const db = {
      async findUserById(id) { return users.has(id) ? JSON.parse(JSON.stringify(users.get(id))) : null; },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
      async listPasskeys() { return []; },
      async findPasskey() { return null; },
      async addPasskey(r) { return r; },
      async updatePasskeyUse() {},
      async deletePasskey() { return false; },
    };
    let signedInAt = Date.now();
    const routes = {};
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, config: { app: { server: {}, security: {} }, branding: {} }, network: { limits: { loginPerAddress: 10 } },
      settings: { get: () => ({ auth: { passkey: { enabled: true } } }), audit() {} },
      auth: { listSessions: () => [{ current: true, createdAt: signedInAt }] },
    });
    const req = { headers: { host: 'localhost' }, socket: { remoteAddress: '127.0.0.1' } };
    const options = (user, body) => routes['POST /api/passkeys/register/options']({ req, user, body }).then((r) => (r.publicKey ? 'ok' : r), (e) => e.code || e.message);
    const s1 = await db.findUserById('s1');
    assert.equal((await routes['GET /api/passkeys']({ user: s1 })).confirmWith, 'code');
    assert.equal(await options(s1, { password: 'anything' }), 'proof_needed');
    assert.equal(await options(s1, { code: '000000' }), 'wrong_code');
    const code = totp.codeAt(secret);
    assert.equal(await options(s1, { code }), 'ok');
    assert.equal(await options(s1, { code }), 'wrong_code', 'a code works once');
    const s2 = await db.findUserById('s2');
    assert.equal((await routes['GET /api/passkeys']({ user: s2 })).confirmWith, 'signin');
    assert.equal(await options(s2, {}), 'ok', 'just signed in');
    signedInAt = Date.now() - 11 * 60 * 1000;
    assert.equal(await options(s2, {}), 'sign_in_again');
  });
  await check('passkey: after five wrong passwords, adding one waits', async () => {
    cookie = '';
    await call('POST', '/api/auth/login', { at, body: { identifier: 'admin', password: 'scholaryx-admin' } });
    const made = await call('POST', '/api/admin/users', { at, body: { studentId: 'pk-0002', email: 'pk.two@example.org', name: 'Passkey Two', faculty: '', role: 'student' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    cookie = '';
    await call('POST', '/api/auth/login', { at, body: { identifier: 'pk-0002', password: made.data.temporaryPassword } });
    assert.equal((await call('POST', '/api/me/password', { at, body: { current: made.data.temporaryPassword, next: 'passkey two pw 2569' } })).status, 200);
    for (let i = 0; i < 5; i++) await call('POST', '/api/passkeys/register/options', { at, body: { password: `wrong ${i}` } });
    const r = await call('POST', '/api/passkeys/register/options', { at, body: { password: 'passkey two pw 2569' } });
    assert.equal(r.status, 429);
    assert.equal(r.data.error, 'too_many_attempts');
  });
  await check('passkey: admins see how many each person has; "remove all", a two-step reset and a password reset remove them', async () => {
    const totp = require('../server/lib/totp');
    const asAdmin = async () => {
      cookie = '';
      await call('POST', '/api/auth/login', { at, body: { identifier: 'admin', password: 'scholaryx-admin' } });
    };
    await asAdmin();
    const made = await call('POST', '/api/admin/users', { at, body: { studentId: 'pk-0001', email: 'pk.one@example.org', name: 'Passkey Person', faculty: '', role: 'student' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.user.passkeys, 0);
    const id = made.data.user.id;
    const password = 'passkey person pw 2569';
    const asPerson = async () => {
      cookie = '';
      await call('POST', '/api/auth/login', { at, body: { identifier: 'pk-0001', password } });
    };
    cookie = '';
    await call('POST', '/api/auth/login', { at, body: { identifier: 'pk-0001', password: made.data.temporaryPassword } });
    assert.equal((await call('POST', '/api/me/password', { at, body: { current: made.data.temporaryPassword, next: password } })).status, 200);
    const add = async (proof = {}) => {
      const d = softDevice('localhost', at);
      const opt = await call('POST', '/api/passkeys/register/options', { at, body: { password, ...proof } });
      assert.equal(opt.status, 200, JSON.stringify(opt.data));
      assert.equal((await call('POST', '/api/passkeys/register/verify', { at, body: d.register(opt.data.publicKey.challenge) })).status, 201);
      return d;
    };
    const countNow = async () => (await call('GET', '/api/admin/users?q=pk-0001', { at })).data.users.find((u) => u.id === id).passkeys;
    const gone = async (d) => {
      cookie = '';
      return (await call('POST', '/api/auth/passkey/verify', { at, body: d.signIn(await loginOptions()) })).data.error === 'passkey_unknown';
    };

    const first = await add();
    await add();
    await asAdmin();
    assert.equal(await countNow(), 2);
    assert.equal((await call('POST', `/api/admin/users/${id}`, { at, body: { removePasskeys: true, password: 'scholaryx-admin' } })).status, 200);
    assert.equal(await countNow(), 0);
    assert.ok(await gone(first), 'after "remove all"');

    // Two-step turned on by the person, then reset by an admin (a lost phone): the passkey goes too.
    await asPerson();
    const s = (await call('POST', '/api/me/2fa/setup', { at, body: { password } })).data;
    const turnedOn = await call('POST', '/api/me/2fa/enable', { at, body: { code: totp.codeAt(s.secret) } });
    assert.equal(turnedOn.status, 200);
    assert.equal((await call('POST', '/api/passkeys/register/options', { at, body: { password } })).data.detail, 'code', 'with two-step on, a code is asked for too');
    const second = await add({ code: turnedOn.data.backupCodes[0] });
    await asAdmin();
    assert.equal(await countNow(), 1);
    assert.equal((await call('POST', `/api/admin/users/${id}/2fa/reset`, { at, body: { password: 'scholaryx-admin', identityCheck: 'in_person' } })).status, 200);
    assert.equal(await countNow(), 0);
    assert.ok(await gone(second), 'after a two-step reset');

    // A password reset by an admin: the passkey goes too.
    await asPerson();
    const third = await add();
    await asAdmin();
    assert.equal((await call('POST', `/api/admin/users/${id}/password`, { at, body: { password: 'scholaryx-admin' } })).status, 200);
    assert.ok(await gone(third), 'after a password reset');

    await asAdmin();
    const entries = (await call('GET', '/api/admin/audit', { at })).data.entries;
    assert.ok(entries.some((e) => e.action === 'user_passkeys_removed' && e.name === 'pk-0001: 2'), '"remove all" is in the history');
    assert.ok(entries.some((e) => e.action === 'two_factor_reset' && e.name === 'pk-0001; identity checked: in_person; passkeys removed: 1'));
    assert.ok(entries.some((e) => e.action === 'user_password_reset' && e.name === 'pk-0001; passkeys removed: 1'));
    assert.ok(entries.some((e) => e.action === 'passkey_added' && e.name.startsWith('pk-0001: ')));
    // Not on one's own account here (that is one at a time, on the account page).
    const adminId = (await call('GET', '/api/me', { at })).data.user.id;
    assert.equal((await call('POST', `/api/admin/users/${adminId}`, { at, body: { removePasskeys: true } })).data.error, 'cannot_change_self');
  });
  await check('passkey: the owner gets an email when one is added (only when email is on)', async () => {
    const { createMailNotices } = require('../server/lib/mail-notices');
    const sent = [];
    const settings = { get: () => ({ site: { publicUrl: 'https://uni.example.edu' } }) };
    const user = { studentId: '64000001', name: 'Somchai', email: 's@example.edu' };
    createMailNotices({ mailer: { enabled: true, send: (m) => sent.push(m) }, settings, branding: {} }).passkeyAdded(user, { label: 'Windows · Edge' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 's@example.edu');
    assert.match(sent[0].subject, /Fingerprint or face sign-in turned on/);
    assert.ok(sent[0].text.includes('Windows · Edge') && sent[0].text.includes('https://uni.example.edu/profile'));
    createMailNotices({ mailer: { enabled: false, send: (m) => sent.push(m) }, settings, branding: {} }).passkeyAdded(user, { label: 'x' });
    assert.equal(sent.length, 1, 'email off: nothing sent');
  });
}

// ---------- Admin back office + university account sign-in (against a mock provider) ----------

async function adminAndSsoChecks() {
  const { startMockOidc } = require('./lib/mock-oidc');
  const idp = await startMockOidc();
  const signIn = async (identifier, password) => {
    cookie = '';
    ssoCookie = '';
    return call('POST', '/api/auth/login', { body: { identifier, password } });
  };
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const ssoSettings = (sso = {}, extra = {}) => ({
    site: { publicUrl: '' },
    auth: {
      passkey: { enabled: true, rpId: '', origins: [] },
      sso: {
        enabled: true, provider: 'other', tenantId: '', issuer: idp.issuer, clientId: idp.clientId,
        scopes: 'openid email profile', matchBy: 'email', studentIdClaim: 'student_id',
        allowedDomains: [], ...sso,
      },
    },
    server: { allowedOrigins: [] },
    ...extra,
  });
  const save = async (settings, secret = '') => {
    await asAdmin();
    return call('POST', '/api/admin/settings', { body: { settings, ssoClientSecret: secret, password: 'scholaryx-admin' } });
  };
  // Press the button, let the "university" answer, return where it sends the browser back to.
  // keep: stay signed in to the account this browser has open (joining it to the university account).
  const ssoRound = async ({ keep = false, password = '' } = {}) => {
    if (!keep) cookie = '';
    ssoCookie = '';
    const start = keep ? await call('POST', '/api/auth/sso/link', { body: { password } }) : await call('GET', '/api/auth/sso');
    assert.equal(start.status, keep ? 200 : 302);
    const toIdp = keep ? start.data.url : start.headers.get('location');
    assert.ok(toIdp.startsWith(`${idp.issuer}/authorize`), `went to ${toIdp}`);
    const back = await fetch(toIdp, { redirect: 'manual' });
    const u = new URL(back.headers.get('location'));
    return u.pathname + u.search;
  };
  const finish = async (callbackPath) => (await call('GET', callbackPath)).headers.get('location');

  try {
    await check('admin: students and signed-out visitors cannot open the back office', async () => {
      cookie = '';
      assert.equal((await call('GET', '/api/admin/settings')).status, 401);
      await signIn('64000001', 'scholaryx-demo');
      assert.equal((await call('GET', '/api/admin/settings')).status, 403);
      const page = await call('GET', '/console');
      assert.equal(page.status, 302);
      assert.equal(page.headers.get('location'), '/home');
    });
    await check('admin: back office loads; university sign-in starts switched off', async () => {
      await asAdmin();
      const r = await call('GET', '/api/admin/settings');
      assert.equal(r.status, 200);
      assert.equal(r.data.status.ssoReady, false);
      assert.equal(r.data.ssoRedirectUri, `${base}/api/auth/sso/callback`);
      assert.equal((await call('GET', '/console')).status, 200);
      assert.equal((await call('GET', '/api/branding')).data.auth.sso, false);
      assert.equal((await call('GET', '/api/auth/sso')).status, 404, 'a system that is off has no address');
      assert.ok(!(await call('GET', '/api/branding')).data.features.includes('sso'));
    });
    await check('admin: the back office is at /console, /admin is gone, and robots.txt and the sitemap name neither', async () => {
      cookie = '';
      assert.equal((await call('GET', '/console', { headers: { Accept: 'text/html' } })).headers.get('location'), '/login?next=%2Fconsole', 'sign-in leads back to the page that was asked for');
      assert.equal((await call('GET', '/admin', { headers: { Accept: 'text/html' } })).status, 404);
      for (const file of ['/robots.txt', '/sitemap.xml']) {
        const r = await call('GET', file);
        assert.equal(r.status, 200, file);
        assert.doesNotMatch(r.data, /\/admin\b|\/console\b/, file);
      }
    });
    await check('admin: the university sign-in is switched on in Systems; until it is set up it shows nowhere', async () => {
      await asAdmin();
      const r = await call('POST', '/api/admin/features', { body: { changes: { sso: true }, password: 'scholaryx-admin' } });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const sso = r.data.features.find((f) => f.key === 'sso');
      assert.equal(sso.on, true);
      assert.equal(sso.needsSetup, true);
      const branding = (await call('GET', '/api/branding')).data;
      assert.equal(branding.auth.sso, false);
      assert.ok(!branding.features.includes('sso'));
      assert.equal((await call('GET', '/api/auth/sso')).headers.get('location'), '/login?sso=off');
    });
    await check('admin: bad values are refused and the field is named', async () => {
      const r = await save(ssoSettings({ issuer: 'http://evil.example' }));
      assert.equal(r.status, 400);
      assert.equal(r.data.fields['auth.sso.issuer'], 'bad_url');
      assert.equal(r.data.fields['auth.sso.clientSecret'], 'required');
    });
    await check('admin: a shared Microsoft tenant (any organisation could sign in) is refused by name', async () => {
      for (const tenantId of ['common', 'Organizations', 'consumers']) {
        const r = await save(ssoSettings({ provider: 'microsoft', tenantId, issuer: '' }), 'secret');
        assert.equal(r.status, 400, tenantId);
        assert.equal(r.data.fields['auth.sso.tenantId'], 'shared_tenant', tenantId);
      }
      await asAdmin();
      assert.equal((await call('POST', '/api/admin/sso/test', { body: { provider: 'microsoft', tenantId: 'common' } })).data.error, 'bad_tenant');
    });
    await check('admin: "test the connection" reaches the provider, and reports failures', async () => {
      await asAdmin();
      const ok = await call('POST', '/api/admin/sso/test', { body: { provider: 'other', issuer: idp.issuer } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal(ok.data.keys, 1);
      const bad = await call('POST', '/api/admin/sso/test', { body: { provider: 'other', issuer: 'https://127.0.0.1:1' } });
      assert.equal(bad.status, 400);
      assert.ok(bad.data.detail);
    });
    await check('admin: saving turns it on; the secret goes to the private folder and is never sent back', async () => {
      const r = await save(ssoSettings(), idp.clientSecret);
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.status.ssoReady, true);
      assert.equal(r.data.secretsSet.ssoClientSecret, true);
      assert.ok(!JSON.stringify(r.data).includes(idp.clientSecret), 'secret must not be in the response');
      const envFile = path.join(privateDir, 'secrets.env');
      assert.ok(fs.readFileSync(envFile, 'utf8').includes('SCX_SSO_CLIENT_SECRET='));
      assert.ok(!path.resolve(envFile).startsWith(path.join(root, 'public')), 'secrets must live outside public/');
      assert.equal((await call('GET', '/api/branding')).data.auth.sso, true);
      assert.equal((await call('GET', '/.env')).status, 404);
      assert.equal((await call('GET', '/..%2f..%2fscholaryx-private%2fsecrets.env')).status, 404);
    });
    await check('sso: full sign-in with the university account', async () => {
      const where = await finish(await ssoRound());
      assert.equal(where, '/home');
      const me = await call('GET', '/api/me');
      assert.equal(me.data.user.studentId, '64000001');
      assert.equal(ssoCookie, '', 'temporary cookie cleared');
    });
    await check('sso: a return link cannot be used twice', async () => {
      const back = await ssoRound();
      assert.equal(await finish(back), '/home');
      cookie = '';
      assert.equal(await finish(back), '/login?sso=expired');
    });
    await check('sso: a return link from another browser is refused (sign-in forgery)', async () => {
      const back = await ssoRound();
      ssoCookie = '';
      assert.equal(await finish(back), '/login?sso=expired');
      assert.equal(cookie, '');
    });
    for (const [label, tweak] of [
      ['a forged signature', { badSig: true }],
      ['a token for another app', { claims: { aud: 'someone-else' } }],
      ['an expired token', { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }],
      ['a token from another sign-in', { claims: { nonce: 'not-this-one' } }],
      ['a token from another issuer', { claims: { iss: 'https://evil.example' } }],
    ]) {
      await check(`sso: ${label} is refused`, async () => {
        idp.state.tweak = tweak;
        const where = await finish(await ssoRound());
        idp.state.tweak = {};
        assert.equal(where, '/login?sso=failed');
        assert.equal(cookie, '');
      });
    }
    await check('sso: pressing cancel at the university page is explained', async () => {
      idp.state.tweak = { deny: true };
      const where = await finish(await ssoRound());
      idp.state.tweak = {};
      assert.equal(where, '/login?sso=cancelled');
    });
    await check('sso: email outside the allowed domains is refused', async () => {
      await save(ssoSettings({ allowedDomains: ['university.ac.th'] }));
      const where = await finish(await ssoRound());
      assert.equal(where, '/login?sso=domain_not_allowed');
      await save(ssoSettings());
    });
    await check('sso: an email with a second "@" does not pass as the allowed domain', async () => {
      await save(ssoSettings({ allowedDomains: ['university.ac.th'] }));
      idp.state.tweak = { claims: { email: 'x@university.ac.th@evil.example' } };
      const where = await finish(await ssoRound());
      idp.state.tweak = {};
      assert.equal(where, '/login?sso=domain_not_allowed');
      await save(ssoSettings());
    });
    await check('sso: someone not in the system is refused and no account is made, even when an old form still sends "create accounts"', async () => {
      idp.state.user = { email: 'new.person@example.edu', name: 'New Person', student_id: '65001234' };
      assert.equal(await finish(await ssoRound()), '/login?sso=no_account');
      assert.equal(cookie, '', 'no session');
      const retired = await save(ssoSettings({ createUsers: true }));
      assert.equal(retired.status, 400, 'a setting the form no longer has is refused, not ignored');
      assert.equal(retired.data.fields['settings.auth.sso.createUsers'], 'unknown_setting');
      assert.equal((await call('GET', '/api/admin/settings')).data.settings.auth.sso.createUsers, undefined, 'the setting is gone');
      assert.equal(await finish(await ssoRound()), '/login?sso=no_account');
      assert.equal(cookie, '');
      await asAdmin();
      const found = (await call('GET', '/api/admin/users?q=new.person%40example.edu')).data.users;
      assert.deepEqual(found, [], 'no account was made');
      await save(ssoSettings());
    });
    await check('sso: matching by student number works, and an account an admin made is joined on its first sign-in', async () => {
      await save(ssoSettings({ matchBy: 'studentId' }));
      // Someone who signed in before is known by the university's own ID for them, whatever their email is now.
      idp.state.user = { email: 'someone@other.org', name: 'จิรายุ', student_id: '64000001', sub: 'sub-jirayu.j@example.edu' };
      assert.equal(await finish(await ssoRound()), '/home');
      assert.equal((await call('GET', '/api/me')).data.user.studentId, '64000001');
      await asAdmin();
      const made = await call('POST', '/api/admin/users', { body: { studentId: '65004444', email: 'made.by.admin@example.edu', name: 'Made By Admin', role: 'student' } });
      assert.equal(made.status, 201, JSON.stringify(made.data));
      idp.state.user = { email: 'made.by.admin@other.org', name: 'Made By Admin', student_id: '65004444' };
      assert.equal(await finish(await ssoRound()), '/home');
      assert.equal((await call('GET', '/api/me')).data.user.studentId, '65004444');
      idp.state.user = { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' };
      await save(ssoSettings());
    });
    await check('sso: matching by student number never joins a staff or admin account by itself; its owner joins it while signed in', async () => {
      await save(ssoSettings({ matchBy: 'studentId' }));
      for (const id of ['staff-001', 'admin', 'teacher-001']) {
        idp.state.user = { email: `someone.${id}@other.org`, name: 'Someone', student_id: id, sub: `sub-claims-${id}` };
        assert.equal(await finish(await ssoRound()), '/login?sso=account_conflict', id);
        assert.equal(cookie, '', `${id}: no session`);
      }
      assert.equal((await signIn('staff-001', 'scholaryx-staff')).status, 200);
      idp.state.user = { email: 'staff.own@other.org', name: 'Staff', student_id: 'staff-001', sub: 'sub-staff-own' };
      assert.equal(await finish(await ssoRound({ keep: true, password: 'scholaryx-staff' })), '/staff');
      assert.equal(await finish(await ssoRound()), '/staff', 'joined: later sign-ins need no password');
      assert.equal((await call('GET', '/api/me')).data.user.studentId, 'staff-001');
      idp.state.user = { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' };
      await save(ssoSettings());
    });
    await check('sso: matching by email never matches a student number instead', async () => {
      // A provider that sends a user name with no "@" where the email should be.
      idp.state.user = { email: '64000001', name: 'Not an email', student_id: '' };
      const where = await finish(await ssoRound());
      idp.state.user = { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' };
      assert.equal(where, '/login?sso=no_account');
      assert.equal(cookie, '');
    });
    for (const [label, claims] of [
      ['an email the provider does not say it checked', { email_verified: undefined }],
      ['an email the provider says it did not check ("false")', { email_verified: 'false' }],
      ['a user name in place of an email', { email: undefined, email_verified: undefined, preferred_username: 'jirayu.j@example.edu' }],
    ]) {
      await check(`sso: ${label} is not trusted from a provider other than Microsoft`, async () => {
        idp.state.user = { ...{ email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' }, sub: 'sub-someone-new' };
        idp.state.tweak = { claims };
        const where = await finish(await ssoRound());
        idp.state.tweak = {};
        idp.state.user = { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' };
        assert.equal(where, '/login?sso=failed');
        assert.equal(cookie, '');
      });
    }
    await check('sso: an account joined to one university account is not opened by another one with the same email', async () => {
      idp.state.user = { ...{ email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' }, sub: 'sub-a-different-person' };
      assert.equal(await finish(await ssoRound()), '/login?sso=account_conflict');
      assert.equal(cookie, '');
      idp.state.user = { email: 'jirayu.j@example.edu', name: 'จิรายุ ใจดี', student_id: '64000001' };
      assert.equal(await finish(await ssoRound()), '/home', 'the person it is joined to still gets in');
    });
    await check('sso: Microsoft: the tenant\'s own sign-in name may stand in for the email, a guest\'s may not; accounts are known by tenant and object ID', async () => {
      const { trustedEmail, ssoSubjectOf } = require('../server/api/sso');
      const ms = { provider: 'microsoft', tenantId: 'aaaa-tenant' };
      const iss = 'https://login.microsoftonline.com/aaaa-tenant/v2.0';
      const member = { iss, tid: 'AAAA-tenant', oid: 'OID-1', sub: 'pairwise', preferred_username: 'Student@Uni.ac.th' };
      assert.equal(trustedEmail(ms, member), 'student@uni.ac.th');
      assert.equal(trustedEmail(ms, { ...member, email: 'mail@uni.ac.th' }), 'mail@uni.ac.th');
      assert.equal(trustedEmail(ms, { ...member, email: 'x@evil.example', xms_edov: false }), 'student@uni.ac.th', 'an unchecked email is skipped');
      assert.equal(trustedEmail(ms, { ...member, idp: 'https://sts.windows.net/other-tenant/' }), '', 'a guest from another organisation');
      assert.equal(ssoSubjectOf(ms, member), 'microsoft:aaaa-tenant|oid-1');
      const other = { provider: 'other' };
      assert.equal(trustedEmail(other, { email: 'a@b.example', email_verified: true }), 'a@b.example');
      assert.equal(trustedEmail(other, { email: 'a@b.example', email_verified: 'true' }), 'a@b.example');
      assert.equal(trustedEmail(other, { email: 'a@b.example' }), '');
      assert.equal(trustedEmail(other, { preferred_username: 'a@b.example', email_verified: true }), '');
      assert.equal(ssoSubjectOf(other, { iss: 'https://idp.example', sub: 'auth0|42' }), 'https://idp.example|auth0|42');
      assert.equal(ssoSubjectOf(other, { iss: 'https://idp.example' }), '');
    });
    await check('admin: secrets editor adds, refuses bad names, deletes', async () => {
      await asAdmin();
      const add = await call('POST', '/api/admin/secrets', { body: { name: 'SCX_TURNSTILE_SECRET_KEY', value: 'abc123', password: 'scholaryx-admin' } });
      assert.equal(add.status, 200);
      assert.ok(add.data.secrets.find((s) => s.name === 'SCX_TURNSTILE_SECRET_KEY' && s.set && s.editable));
      assert.ok(!JSON.stringify(add.data).includes('abc123'));
      assert.equal((await call('POST', '/api/admin/secrets', { body: { name: 'PATH', value: 'x' } })).data.error, 'bad_secret_name');
      assert.equal((await call('POST', '/api/admin/secrets', { body: { name: 'NODE_OPTIONS', value: 'x' } })).status, 400);
      assert.equal((await call('POST', '/api/admin/secrets/SCX_TURNSTILE_SECRET_KEY/delete', { body: {} })).data.error, 'proof_needed', 'removing a secret needs the password');
      assert.equal((await call('POST', '/api/admin/secrets/SCX_TURNSTILE_SECRET_KEY/delete', { body: { password: 'scholaryx-admin' } })).status, 200);
      assert.equal((await call('POST', '/api/admin/secrets/SCX_TURNSTILE_SECRET_KEY/delete', { body: { password: 'scholaryx-admin' } })).status, 404);
    });
    await check('admin: the secrets editor cannot set server switches, database addresses or the server\'s keys', async () => {
      await asAdmin();
      for (const name of ['SCX_TRUST_PROXY', 'SCX_TWO_FACTOR_ROLES', 'SCX_PUBLIC_URL', 'SCX_SMTP_INSECURE', 'SCX_UPLOAD_DIR', 'SCX_DB_URL', 'SCX_FORM_KEY', 'SCX_TEST_KEY']) {
        const r = await call('POST', '/api/admin/secrets', { body: { name, value: 'x' } });
        assert.equal(r.status, 400, name);
        assert.equal(r.data.error, 'bad_secret_name', name);
      }
      assert.equal((await call('POST', '/api/admin/secrets/SCX_FILES_KEY/delete', { body: {} })).status, 400);
      const env = fs.readFileSync(path.join(privateDir, 'secrets.env'), 'utf8');
      assert.ok(!/SCX_(TRUST_PROXY|TWO_FACTOR_ROLES|PUBLIC_URL|TEST_KEY)=/.test(env), 'nothing was written');
      const list = (await call('GET', '/api/admin/secrets')).data.secrets;
      assert.ok(list.filter((s) => s.name === 'SCX_FILES_KEY').every((s) => s.editable === false), 'listed as not changeable here');
    });
    await check('admin: change history records who and what, never the values', async () => {
      const r = await call('GET', '/api/admin/audit');
      assert.ok(r.data.entries.length >= 3);
      assert.ok(r.data.entries.some((e) => e.action === 'settings_saved' && e.byName === 'วิชัย ดูแลระบบ'));
      assert.ok(!JSON.stringify(r.data).includes(idp.clientSecret));
    });
  } finally {
    idp.close();
  }
}

// ---------- Staff back office, attached files, announcements and the document list ----------

const testFiles = require('./lib/test-files');
const { fileSafetyChecks } = require('./checks/file-safety');
const { rateLimitChecks } = require('./checks/rate-limits');
const { opsScriptChecks } = require('./checks/ops-scripts');
const deployBundleChecks = checksIfThere('deploy-bundle', 'deployBundleChecks');
const { roleChecks } = require('./checks/roles');
const { rbacUnitChecks, rbacHttpChecks } = require('./checks/rbac');
const { signatureChecks } = require('./checks/signatures');
const { storageChecks } = require('./checks/storage');
const { requestContactChecks } = require('./checks/request-contact');
const { timetableChecks } = require('./checks/timetable');
const { sessionChecks } = require('./checks/sessions');
const { authProofChecks } = require('./checks/auth-proof');
const { signInChecks } = require('./checks/sign-in');
const { signInLockChecks } = require('./checks/sign-in-locks');
const { signInHistoryChecks } = require('./checks/sign-ins');
const { twoFactorChecks } = require('./checks/two-factor');
const { networkChecks } = require('./checks/network');
const { setupChecks } = require('./checks/setup');
const { landingChecks } = require('./checks/landing');
const { siteChecks } = require('./checks/site');
const { bisiteUnitChecks, bisiteHttpChecks } = require('./checks/bisite');
const { errorPageChecks } = require('./checks/errors');
const { workflowChecks } = require('./checks/workflow');
const { approvalChecks } = require('./checks/approvals');
const { requestApprovalChecks } = require('./checks/request-approvals');
const { s4Checks } = require('./checks/s4-followups');
const { mailChecks } = require('./checks/mail');
const { inviteChecks } = require('./checks/invites');
const { botCheckChecks } = require('./checks/bot-check');
const { offStateChecks } = require('./checks/off-states');
const { featureChecks } = require('./checks/features');
const { menusChecks } = require('./checks/menus');
const { languageChecks } = require('./checks/languages');
const { messageChecks } = require('./checks/messages');
const { adapterChecks } = require('./checks/adapters');
const { i18nChecks } = require('./checks/i18n');
const { geoChecks } = require('./checks/geo');
const { secretsSafetyChecks } = require('./checks/secrets-safety');
const { appChecks } = require('./checks/app');
const { appOnlyChecks } = require('./checks/app-only');
const { appFilesChecks } = require('./checks/app-files');
const { appLicensesChecks } = require('./checks/app-licenses');
const { earlySubmitChecks } = require('./checks/early-submit');
const { appPasskeyChecks } = require('./checks/app-passkey');
const { adminPageChecks } = require('./checks/admin-pages');
const { serverCoreChecks } = require('./checks/server-core');
const { apiFuzzChecks } = require('./checks/api-fuzz');
const { localSafetyChecks } = require('./checks/local-safety');
const { httpSafetyChecks } = require('./checks/http-safety');
const { dosLimitChecks } = require('./checks/dos-limits');
const { importChecks } = require('./checks/imports');
const { translateChecks } = require('./checks/translate');
const { academicsChecks } = require('./checks/academics');
const { docgenChecks } = require('./checks/docgen');
const { adminLimitChecks } = require('./checks/admin-limits');
const { siteModeChecks } = require('./checks/site-mode');
const { demoAdminLockChecks } = require('./checks/demo-admin-lock');
const { demoTwoFactorChecks } = require('./checks/demo-two-factor');
const { demoTextChecks } = require('./checks/demo-text');
const { demoPublicFixChecks } = require('./checks/demo-public-fixes');
const { demoRichChecks } = require('./checks/demo-rich');
const { demoWeeklyChecks } = require('./checks/demo-weekly');
const demoInsideChecks = checksIfThere('demo-inside', 'demoInsideChecks');
const { demoApprovalChecks } = require('./checks/demo-approvals');
const { guardPlusChecks } = require('./checks/guard-plus');
const { accountGuardChecks } = require('./checks/account-guard');
const { accountGuardFixChecks } = require('./checks/account-guard-fixes');
const { settingsGuardChecks } = require('./checks/settings-guard');
const { dirsyncChecks } = require('./checks/dirsync');
const { recordChecks, recordHttpChecks } = require('./checks/records');
const { recordPhotoChecks } = require('./checks/record-photos');
const { photoDelegationFixChecks } = require('./checks/photo-delegation-fixes');
const { recordPageChecks, recordPageHttpChecks } = require('./checks/record-pages');
const { recordRuleChecks } = require('./checks/records-rules');
const { recordsGuardHttpChecks } = require('./checks/records-guard');
const { recordFixChecks } = require('./checks/records-fixes');
const { engineFixChecks, vaultFixChecks } = require('./checks/engine-fixes');
const { recordHardeningChecks } = require('./checks/records-hardening');
const { grantConfirmHttpChecks, grantUpgradeChecks } = require('./checks/grant-confirm');
const { grantAttackChecks } = require('./checks/grant-attacks');
const { recordsCopyChecks } = require('./checks/records-copy');
const { protectedHoldChecks } = require('./checks/protected-holds');
const { gradeChecks, gradeAdapterChecks } = require('./checks/grades');
const { gradeFlowChecks, gradeHttpChecks } = require('./checks/grades-flow');
const { gradeFixChecks } = require('./checks/grades-fixes');
const { gradeFix2Checks } = require('./checks/grades-fixes2');
const { gradeFix3Checks } = require('./checks/grades-fixes3');
const { gradeFix4Checks } = require('./checks/grades-fixes4');
const { gradeFix8dChecks } = require('./checks/grades-fixes8d');
const { workflowVisibleFixChecks } = require('./checks/workflow-visible-fixes');
const { recordDelegationFixChecks } = require('./checks/records-delegation-fixes');
const { recordImportRightsChecks } = require('./checks/records-import-rights');
const { recordAssigneeRightsChecks } = require('./checks/records-assignee-rights');
const { gradeListChecks } = require('./checks/grades-lists');
const { gradeImportFixChecks } = require('./checks/grades-imports-fixes');
const { gradeFix8bChecks } = require('./checks/grades-fixes8b');
const { workflowDecideFixChecks } = require('./checks/workflow-decide-fixes');
const { workflowRetryFixChecks } = require('./checks/workflow-retry-fixes');
const { workflowDelegationRightsChecks } = require('./checks/workflow-delegation-rights');
const { workflowLiveApproverChecks } = require('./checks/workflow-live-approver');
const { gradeRowsChecks } = require('./checks/grades-rows');
const { graduationChecks, t3PageChecks, t3HttpChecks, t3AdapterChecks } = require('./checks/graduation');
const { graduationCheckChecks } = require('./checks/graduation-check');
const { standingChecks } = require('./checks/standing');
const { competencyChecks } = require('./checks/competency');
const { standingGradMediumFixChecks } = require('./checks/standing-grad-medium-fixes');
const { gradeMathFixChecks } = require('./checks/grades-math-fixes');
const { gradeStaffPageChecks, gradeStaffPageHttpChecks } = require('./checks/grade-staff-pages');
const { gradeStudentChecks } = require('./checks/grade-student');
const { registrationChecks, registrationHttpChecks, registrationAdapterChecks } = require('./checks/registration');
const { registrationFlowChecks } = require('./checks/registration-flow');
const { registrationFixChecks } = require('./checks/registration-fixes');
const { registrationMediumFixChecks } = require('./checks/registration-medium-fixes');
const { examChecks, examAdapterChecks } = require('./checks/exams');
const { examConflictChecks } = require('./checks/exams-conflicts');
const { examsGradesFixChecks } = require('./checks/exams-grades-fixes');
const { assistanceChecks } = require('./checks/assistance');
const { absenceChecks } = require('./checks/absences');
const { classListChecks } = require('./checks/class-lists');
const { transferChecks } = require('./checks/transfer');
const { thesisChecks } = require('./checks/thesis');
const { integrityChecks } = require('./checks/integrity');
const { attendanceChecks, attendanceScaleChecks } = require('./checks/attendance');
const { attendanceQrChecks } = require('./checks/attendance-qr');
const { attendanceFixChecks } = require('./checks/attendance-fixes');
const { assignmentChecks } = require('./checks/assignments');
const { assignmentFixChecks } = require('./checks/assignments-fixes');
const { assignmentGradeChecks, assignmentScaleChecks } = require('./checks/assignments-grades');
const { issueChecks, issueScaleChecks } = require('./checks/issues');
const { issueReviewChecks, issuePostgresReviewChecks } = require('./checks/issues-review');
const { evaluationChecks } = require('./checks/evaluation');
const { evaluationAnonymityChecks } = require('./checks/evaluation-anonymity');
const { evaluationLockChecks, evaluationLockScaleChecks } = require('./checks/evaluation-lock');
const { evaluationFixChecks } = require('./checks/evaluation-fixes');
const { advisorsChecks } = require('./checks/advisors');
const { advisorsRiskChecks, advisorsScaleChecks } = require('./checks/advisors-risk');
const { loadHotspotChecks, loadIndexChecks } = require('./checks/load-hotspots');
const { dataParityChecks } = require('./checks/data-parity');
const { advisorsFixChecks, advisorsFixAdapterChecks } = require('./checks/advisors-fix');
const { feedbackChecks, feedbackScaleChecks } = require('./checks/feedback');
const { feedbackAnonymityChecks } = require('./checks/feedback-anonymity');
const { feedbackFixChecks, feedbackFixPostgresChecks } = require('./checks/feedback-fixes');
const { bookingsChecks, bookingsScaleChecks } = require('./checks/bookings');
const { bookingsRaceChecks, bookingsRacePostgresChecks } = require('./checks/bookings-race');
const { scholarshipsChecks } = require('./checks/scholarships');
const { scholarshipAwardsChecks, scholarshipAwardsPostgresChecks, scholarshipScaleChecks } = require('./checks/scholarships-awards');
const { scholarshipFixChecks } = require('./checks/scholarships-fixes');
const { scholarshipRereviewChecks } = require('./checks/scholarships-rereview');
const { activitiesChecks } = require('./checks/activities');
const { activitiesCheckinChecks } = require('./checks/activities-checkin');
const { activitiesReviewChecks } = require('./checks/activities-review');
const { activitiesRereviewChecks, activitiesRereviewPostgresChecks } = require('./checks/activities-rereview');
const { internshipsChecks } = require('./checks/internships');
const { internshipsRaceChecks, internshipsPostgresChecks } = require('./checks/internships-link');
const { internshipsReviewChecks, internshipsReviewPostgresChecks } = require('./checks/internships-review');
const { internshipsRereviewChecks, internshipsRereviewPostgresChecks } = require('./checks/internships-rereview');
const { moneyChecks } = require('./checks/money');
const { calendarChecks, calendarAdapterChecks, calendarScaleChecks, calendarHttpChecks } = require('./checks/calendar');
const { calendarIcsChecks } = require('./checks/calendar-ics');
const { step10aBaseChecks } = require('./checks/step10a-base');
const { step10bBaseChecks } = require('./checks/step10b-base');
const { accessLogChecks } = require('./checks/access-log');
const { accessLogViewsChecks, accessLogPostgresChecks } = require('./checks/access-log-views');
const { privacyChecks, privacyHttpChecks, privacyPostgresChecks } = require('./checks/privacy');
const { privacyConsentChecks } = require('./checks/privacy-consent');
const { privacyNotice1218Checks } = require('./checks/privacy-notice-1218');
const { announcementsChecks, announcementsScaleChecks } = require('./checks/announcements');
const { announcementsRaceChecks, announcementsRacePostgresChecks } = require('./checks/announcements-race');
const { qualityChecks, qualityScaleChecks } = require('./checks/quality');
const { healthChecks, healthScaleChecks } = require('./checks/health');
const { dashboardChecks, dashboardAdapterChecks, dashboardScaleChecks } = require('./checks/dashboard');
const { metricsSuppressChecks } = require('./checks/metrics-suppress');
const { retentionChecks } = require('./checks/retention');
const { retentionPurgeChecks, retentionPostgresChecks } = require('./checks/retention-purge');
const { dataExportChecks, dataExportScaleChecks } = require('./checks/data-export');
const { dataExportLeakChecks } = require('./checks/data-export-leaks');
const { statsChecks, statsScaleChecks } = require('./checks/stats');
const { integrationsChecks, integrationsPostgresChecks } = require('./checks/integrations');
const { integrationsKeyChecks } = require('./checks/integrations-keys');
const { integrationsEgressChecks } = require('./checks/integrations-egress');
const { backupsChecks } = require('./checks/backups');
const { admissionsUnitChecks, admissionsJsonChecks, admissionsPostgresChecks, admissionsHttpChecks } = require('./checks/admissions-base');
const { admissionsRoundsUnitChecks, admissionsRoundsPostgresChecks, admissionsRoundsHttpChecks, admissionsRoundsOffChecks, admissionsRoundsScaleChecks } = require('./checks/admissions-rounds');
const { admissionsApplyUnitChecks, admissionsApplyHttpChecks, admissionsApplyAdapterChecks, admissionsApplyScaleChecks, admissionsApplyI18nChecks } = require('./checks/admissions-apply');
const { admissionsReviewUnitChecks, admissionsReviewJsonChecks, admissionsReviewPostgresChecks, admissionsReviewChecks, admissionsReviewHttpChecks, admissionsReviewI18nChecks } = require('./checks/admissions-review');
const { admissionsEnrolChecks, admissionsEnrolAdapterChecks, admissionsEnrolHttpChecks, admissionsSeatJoinChecks, admissionsOfficeMenuChecks, admissionsFlowHttpChecks } = require('./checks/admissions-enrol');
const { backupsRestoreTestChecks } = require('./checks/backups-restore-test');
const { backupsSealedChecks } = require('./checks/backups-sealed');
const { keyStrengthChecks } = require('./checks/key-strength');
const { oldSealChecks } = require('./checks/old-seals');
const { fileCheckThreadChecks } = require('./checks/file-check-threads');
const { virusScanChecks } = require('./checks/virus-scan');
const { rotateAdmissionsChecks } = require('./checks/rotate-admissions');
const { rotateSigningChecks } = require('./checks/rotate-signing');
const { testServerChecks } = require('./checks/test-servers');
const { multiProcessChecks } = require('./checks/multi-process');
const { multiProcessAttemptChecks } = require('./checks/multi-process-attempts');
const { multiProcessStepChecks } = require('./checks/multi-process-steps');
const { multiProcessStateChecks } = require('./checks/multi-process-state');
const { standardVectorChecks } = require('./checks/standard-vectors');
const { harden1FixChecks } = require('./checks/harden1-fixes');
const { harden1LowChecks } = require('./checks/harden1-low');
const { harden1PickedChecks } = require('./checks/harden1-picked');
const { harden2SmallChecks } = require('./checks/harden2-small');
const { harden2RegistrationChecks } = require('./checks/harden2-registration');
const { harden2FlowChecks } = require('./checks/harden2-flow');
const { harden2FileChecks } = require('./checks/harden2-files');
const { uploadTotalChecks } = require('./checks/upload-totals');
const { registrationOneStepChecks } = require('./checks/registration-one-step');
const { oneStepChecks } = require('./checks/one-step');
const { stepPaceChecks } = require('./checks/step-pace');
const { openOnceChecks } = require('./checks/open-once');
const { accountFactChecks } = require('./checks/account-facts');
const { sameAnswerChecks } = require('./checks/same-answer');
const { next1RaceChecks } = require('./checks/next1-races');
const { feesChecks } = require('./checks/fees');
const { feesMoneyChecks } = require('./checks/fees-money');
const { feesReviewChecks } = require('./checks/fees-review');
const { feesRereviewChecks, feesRereviewPostgresChecks } = require('./checks/fees-rereview');
const { feesRaceChecks, feesRacePostgresChecks, feesScaleChecks } = require('./checks/fees-race');
const { flowRightsFixChecks } = require('./checks/flow-rights-fixes');
const { transferIntegrityFixChecks } = require('./checks/transfer-integrity-fixes');
const { examsWorkflowMediumFixChecks } = require('./checks/exams-workflow-medium-fixes');
const { transferThesisMediumFixChecks } = require('./checks/transfer-thesis-medium-fixes');
const { bugHuntAChecks } = require('./checks/bug-hunt-a');
const { escapeFixChecks } = require('./checks/escape-fixes-1218');
const { plumbingChecks } = require('./checks/plumbing-r2');
const { accessMatrixChecks } = require('./checks/access-matrix');
const { serverFollowupChecks } = require('./checks/server-followup');
const e2eRoles = require('./checks/e2e-roles');
const { a11yChecks, a11yContrastChecks } = require('./checks/a11y');
const { viewportCssChecks } = require('./checks/viewports');
const { uiPolishChecks } = require('./checks/ui-polish');
const { uiPolishAChecks } = require('./checks/ui-polish-a');
const { uiPolishBChecks } = require('./checks/ui-polish-b');
const { uiPolishCChecks } = require('./checks/ui-polish-c');
const { frontendBugHuntChecks } = require('./checks/frontend-x');
const { narrowPagesChecks } = require('./checks/narrow-pages');
const { uxSharedChecks } = require('./checks/ux-shared');
const { uiFixes1218Checks } = require('./checks/ui-fixes-1218');
const { uxStudentChecks } = require('./checks/ux-student');
const { uxTeacherChecks } = require('./checks/ux-teacher');
const { uxStaffChecks } = require('./checks/ux-staff');
const { uxAdminChecks } = require('./checks/ux-admin');
const { uxFollowupChecks } = require('./checks/ux-followup');
const { decisionsSecChecks } = require('./checks/decisions-sec');
const { decisionsPrivChecks } = require('./checks/decisions-priv');
const { decisionsOpsChecks } = require('./checks/decisions-ops');
const { hardeningWebChecks } = require('./checks/hardening-web');
const { hardeningSupplyChecks } = require('./checks/hardening-supply');
const { hardeningPrivChecks } = require('./checks/hardening-priv');
const { hardeningA11yChecks } = require('./checks/hardening-a11y');
const { hardeningDocsChecks } = require('./checks/hardening-docs');
const { decisionsStuChecks } = require('./checks/decisions-stu');
const { hardeningAuthChecks } = require('./checks/hardening-auth');
const { decisionsStaffChecks } = require('./checks/decisions-staff');
const { decisionsUiChecks } = require('./checks/decisions-ui');
const { sitemap1218Checks } = require('./checks/sitemap-1218');
const { s13DecisionsChecks } = require('./checks/s13-decisions');
const { s13BugsServerChecks } = require('./checks/s13-bugs-server');
const { s13BugsClientChecks } = require('./checks/s13-bugs-client');
const { s13SecurityChecks } = require('./checks/s13-security');
const { s13PerfChecks } = require('./checks/s13-perf');
const { s13UiChecks } = require('./checks/s13-ui');
const { s13bLegalChecks } = require('./checks/s13b-legal');
const demoLegalChecks = checksIfThere('demo-legal', 'demoLegalChecks');
const { s13bShellChecks } = require('./checks/s13b-shell');
const { s13bPerf2Checks } = require('./checks/s13b-perf2');
const { s13bMobileChecks } = require('./checks/s13b-mobile');
const { s13bGreenChecks } = require('./checks/s13b-green');
const { s13bPolishChecks } = require('./checks/s13b-polish');
const { s13bDesignChecks } = require('./checks/s13b-design');
const { s13bNavChecks } = require('./checks/s13b-nav');
const { s13bAuditChecks } = require('./checks/s13b-audit');
const { s13bFlakyChecks } = require('./checks/s13b-flaky');
const { s13cOssChecks } = require('./checks/s13c-oss');
const { s13cMtextChecks } = require('./checks/s13c-mtext');
const { s13cEnglishChecks } = require('./checks/s13c-english');
const { s13cFacultyChecks } = require('./checks/s13c-faculty');
const { s13cAltTitleChecks } = require('./checks/s13c-alt-title');
const { s13cDemoRebuildChecks } = require('./checks/s13c-demo-rebuild');
const { pub1SigninChecks } = require('./checks/pub1-signin');
const { pub1LinkChecks } = require('./checks/pub1-links');
const { pub1EntryChecks } = require('./checks/pub1-entry');
const { pub2FixChecks } = require('./checks/pub2-fixes');
const { pub3FixChecks } = require('./checks/pub3-fixes');
const { pub3GuidesChecks } = require('./checks/pub3-guides');
const { facultyLookChecks } = require('./checks/faculty-look');
const { siteFrontChecks } = require('./checks/site-front');
const { pressedButtonChecks } = require('./checks/pressed-button');
const { uiux1A1Checks } = require('./checks/uiux1-a1');
const { uiux1A2Checks } = require('./checks/uiux1-a2');
const { uiux1IChecks } = require('./checks/uiux1-i');
const { uiux1LChecks } = require('./checks/uiux1-l');
const { uiux1BChecks } = require('./checks/uiux1-b');
const { uiux1CChecks } = require('./checks/uiux1-c');
const { uiux1DChecks } = require('./checks/uiux1-d');
const { uiux1FChecks } = require('./checks/uiux1-f');
const { uiux1EChecks } = require('./checks/uiux1-e');
const { uiux1I2Checks } = require('./checks/uiux1-i2');
const { uiux1GChecks } = require('./checks/uiux1-g');
const { uiux1J1Checks } = require('./checks/uiux1-j1');
const { uiux1HChecks } = require('./checks/uiux1-h');
const uiux1J2Checks = checksIfThere('uiux1-j2', 'uiux1J2Checks');
const { uiux1K2Checks } = require('./checks/uiux1-k2');
const { uiux1K1Checks } = require('./checks/uiux1-k1');
const { readinessChecks } = require('./checks/readiness');
const { shareCardChecks } = require('./checks/share-card');
const { trafficLogChecks } = require('./checks/traffic-log');
const { steadyServerChecks } = require('./checks/steady-server');
const { appSignInChecks } = require('./checks/app-sign-in');
const { accountNoticeChecks } = require('./checks/account-notices');
const { pausedPageChecks } = require('./checks/paused-pages');
const { firstSecondChecks } = require('./checks/first-seconds');
const { phoneNoticeChecks } = require('./checks/phone-notices');
const { sealedFileChecks } = require('./checks/sealed-files');
const { readinessPageChecks } = require('./checks/readiness-page');
const { publicAnswerChecks } = require('./checks/public-answers');
const { strictModeChecks } = require('./checks/strict-mode');
const { signInRuleChecks } = require('./checks/sign-in-rules');
const { secondAdminChecks } = require('./checks/second-admin');
const { internalTlsChecks } = require('./checks/internal-tls');
const { fileDetailChecks } = require('./checks/file-details');
const { releasePackageChecks } = require('./checks/release-package');
const { logTrailChecks } = require('./checks/log-trail');
const { cspReportChecks } = require('./checks/csp-reports');
const { oldBrowserChecks } = require('./checks/old-browser');
const { leavingChecks } = require('./checks/leaving');
const { leastFieldChecks } = require('./checks/least-fields');
const { ownHostChecks } = require('./checks/own-hosts');

const PDF = testFiles.PDF.ok;
const PHOTO = testFiles.WEBP.lossy;
const DOCX = testFiles.DOCX.ok;

async function upload(url, bytes, name, { headers = {}, withCookie = true } = {}) {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Scholaryx-Upload': '1',
      'X-File-Name': encodeURIComponent(name),
      ...(withCookie && cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: bytes,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

async function staffSignIn(identifier, password) {
  cookie = '';
  await call('POST', '/api/auth/login', { body: { identifier, password } });
}

async function staffChecks() {
  const signIn = staffSignIn;
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  let requestId = '';
  let studentFileId = '';

  await check('staff: students cannot use the staff pages or tools', async () => {
    await asStudent();
    assert.equal((await call('GET', '/api/staff/requests')).status, 403);
    assert.equal((await call('POST', '/api/staff/announcements', { body: { titleTh: 'x' } })).status, 403);
    assert.equal((await call('GET', '/staff')).headers.get('location'), '/home');
  });
  await check('files: a student attaches a filled-in form when submitting', async () => {
    await asStudent();
    const created = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: 'scholarship' } });
    assert.equal(created.status, 201);
    requestId = created.data.request.id;
    const up = await upload(`/api/requests/${requestId}/files`, PDF, 'ใบสมัครทุน กรอกแล้ว.pdf');
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.equal(up.data.file.name, 'ใบสมัครทุน กรอกแล้ว.pdf');
    studentFileId = up.data.file.id;
    const img = await upload(`/api/requests/${requestId}/files`, PHOTO, 'photo');
    assert.equal(img.status, 201, JSON.stringify(img.data));
    assert.equal(img.data.file.name, 'photo.webp', 'real extension is added');
    const r = await call('GET', `/api/requests/${requestId}`);
    assert.equal(r.data.request.files.length, 2);
  });
  await check('files: wrong types are refused even when named .pdf', async () => {
    assert.equal((await upload(`/api/requests/${requestId}/files`, Buffer.from('<html><script>alert(1)</script>'), 'x.pdf')).status, 415);
    assert.equal((await upload(`/api/requests/${requestId}/files`, Buffer.from('MZ\x90\x00program'), 'setup.pdf')).status, 415);
    assert.equal((await upload(`/api/requests/${requestId}/files`, DOCX, 'form.docx')).status, 415, 'Word files are for staff only');
    assert.equal((await upload(`/api/requests/${requestId}/files`, Buffer.alloc(0), 'empty.pdf')).status, 400);
  });
  await check('files: uploads need sign-in, the upload header and this site', async () => {
    assert.equal((await upload(`/api/requests/${requestId}/files`, PDF, 'a.pdf', { withCookie: false })).status, 401);
    assert.equal((await upload(`/api/requests/${requestId}/files`, PDF, 'a.pdf', { headers: { 'X-Scholaryx-Upload': '0' } })).status, 400);
    assert.equal((await upload(`/api/requests/${requestId}/files`, PDF, 'a.pdf', { headers: { Origin: 'https://evil.example' } })).status, 403);
  });
  await check('files: more than 10 MB is refused', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]);
    assert.equal((await upload(`/api/requests/${requestId}/files`, big, 'big.pdf')).status, 413);
  });
  await check('files: other students cannot download it; the owner and staff can', async () => {
    await signIn('test@example.org', 'long-enough-pw');
    assert.equal((await call('GET', `/api/files/${studentFileId}`)).status, 404);
    await asStudent();
    const own = await call('GET', `/api/files/${studentFileId}`, { raw: true });
    assert.equal(own.status, 200);
    assert.ok(Buffer.from(own.data).equals(PDF), 'same bytes back');
    assert.match(own.headers.get('content-disposition'), /^attachment;/);
    assert.match(own.headers.get('content-security-policy'), /sandbox/);
    await asStaff();
    assert.equal((await call('GET', `/api/files/${studentFileId}`, { raw: true })).status, 200);
    // One folder per person: <account number>/requests/<reference>/<random>.<ext>
    const stored = fs.readdirSync(uploadDir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.relative(uploadDir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
    assert.ok(stored.length > 0, 'files stored');
    assert.ok(stored.every((n) => /^[A-Za-z0-9-]+\/(profile|requests\/SCX-[A-Z0-9]+)\/[a-f0-9]{32}\.(pdf|webp)$/.test(n)), stored.join(', '));
    assert.ok(stored.every((n) => n.startsWith('64000001/requests/')), "the student's files are in the student's folder");
  });
  await check('staff: sees every request with student details; search by student number', async () => {
    await asStaff();
    const all = await call('GET', '/api/staff/requests');
    const mine = all.data.requests.find((r) => r.id === requestId);
    assert.equal(mine.student.studentId, '64000001');
    assert.equal(mine.files.length, 2);
    const found = await call('GET', '/api/staff/requests?q=64000001');
    assert.ok(found.data.requests.length >= 1 && found.data.requests.every((r) => r.student.studentId === '64000001'));
    const counts = await call('GET', '/api/staff/summary');
    assert.ok(counts.data.counts.submitted >= 1);
  });
  await check('staff: sending back needs a reason, and the student sees it', async () => {
    const noReason = await call('POST', `/api/staff/requests/${requestId}/status`, { body: { status: 'attention' } });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.data.fields.note, 'required');
    const back = await call('POST', `/api/staff/requests/${requestId}/status`, { body: { status: 'attention', note: 'กรุณาแนบสำเนาบัตรนักศึกษา' } });
    assert.equal(back.status, 200);
    await asStudent();
    const r = await call('GET', `/api/requests/${requestId}`);
    assert.equal(r.data.request.status, 'attention');
    assert.equal(r.data.request.note, 'กรุณาแนบสำเนาบัตรนักศึกษา');
    assert.equal(r.data.request.history.at(-1).byName, 'สมศรี ทะเบียนดี');
  });
  await check('staff: moves that make no sense are refused', async () => {
    await asStaff();
    const r = await call('POST', `/api/staff/requests/${requestId}/status`, { body: { status: 'approved' } });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'not_allowed_now');
  });
  await check('student: fixes it, attaches a new file and sends it again', async () => {
    await asStudent();
    assert.equal((await upload(`/api/requests/${requestId}/files`, PHOTO, 'บัตรนักศึกษา.webp')).status, 201);
    const again = await call('POST', `/api/requests/${requestId}/resubmit`, { body: { message: 'แนบบัตรแล้วครับ' } });
    assert.equal(again.status, 200);
    assert.equal(again.data.request.status, 'submitted');
    assert.equal(again.data.request.note, '');
    assert.equal(again.data.request.history.at(-1).resubmitted, true);
    assert.equal((await call('POST', `/api/requests/${requestId}/resubmit`, { body: {} })).status, 409);
  });
  await check('staff: approves with the issued document; the student downloads it', async () => {
    await asStaff();
    assert.equal((await call('POST', `/api/staff/requests/${requestId}/status`, { body: { status: 'processing' } })).status, 200);
    const issued = await upload(`/api/staff/requests/${requestId}/files`, PDF, 'ผลการพิจารณาทุน.pdf');
    assert.equal(issued.status, 201, JSON.stringify(issued.data));
    assert.equal((await call('POST', `/api/staff/requests/${requestId}/status`, { body: { status: 'approved', note: 'อนุมัติแล้ว' } })).status, 200);
    await asStudent();
    const r = await call('GET', `/api/requests/${requestId}`);
    assert.equal(r.data.request.status, 'approved');
    const doc = r.data.request.files.find((f) => f.kind === 'issued');
    assert.equal(doc.name, 'ผลการพิจารณาทุน.pdf');
    assert.equal((await call('GET', `/api/files/${doc.id}`, { raw: true })).status, 200);
    assert.equal((await upload(`/api/requests/${requestId}/files`, PDF, 'late.pdf')).data.error, 'request_locked');
  });
  await check('staff: announcements can be added, edited and removed; students see them', async () => {
    await asStaff();
    assert.equal((await call('POST', '/api/staff/announcements', { body: { titleTh: '' } })).status, 400);
    const made = await call('POST', '/api/staff/announcements', { body: { titleTh: 'ปิดสำนักงานวันศุกร์', titleEn: 'Office closed on Friday', bodyTh: 'งดให้บริการ 1 วัน', important: true } });
    assert.equal(made.status, 201);
    const id = made.data.announcement.id;
    assert.equal((await call('POST', `/api/staff/announcements/${id}`, { body: { titleTh: 'ปิดสำนักงานวันศุกร์นี้', titleEn: 'Office closed this Friday', important: false } })).status, 200);
    await asStudent();
    const home = await call('GET', '/api/home');
    assert.ok(home.data.announcements.some((a) => a.title.th === 'ปิดสำนักงานวันศุกร์นี้'));
    await asStaff();
    assert.equal((await call('POST', `/api/staff/announcements/${id}/delete`, { body: {} })).status, 200);
    assert.equal((await call('POST', `/api/staff/announcements/${id}/delete`, { body: {} })).status, 404);
  });
  await check('staff: document list add, upload a real blank form, students download it, remove', async () => {
    await asStaff();
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'general', titleTh: 'คำร้องขอใบแทนบัตรนักศึกษา', titleEn: 'Replacement Student Card' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const id = made.data.item.id;
    const file = await upload(`/api/staff/items/${id}/file`, DOCX, 'แบบฟอร์มขอบัตรใหม่.docx');
    assert.equal(file.status, 200, JSON.stringify(file.data));
    assert.equal(file.data.item.hasFile, true);
    await asStudent();
    const listed = await call('GET', `/api/items?kind=form&q=${encodeURIComponent('ใบแทน')}`);
    assert.ok(listed.data.items.some((i) => i.id === id && i.hasFile));
    const dl = await call('GET', `/api/items/${id}/download`, { raw: true });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-type'), /wordprocessingml/);
    assert.ok(dl.headers.get('content-disposition').includes(encodeURIComponent('แบบฟอร์มขอบัตรใหม่.docx')));
    await asStaff();
    assert.equal((await call('POST', `/api/staff/items/${id}/delete`, { body: {} })).status, 200);
    assert.equal((await call('POST', '/api/staff/items/scholarship/delete', { body: {} })).data.error, 'item_in_use');
    assert.equal((await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId: 'nope', titleTh: 'x' } })).data.fields.categoryId, 'required');
  });
  await check('staff: their actions appear in the change history', async () => {
    await signIn('admin', 'scholaryx-admin');
    const r = await call('GET', '/api/admin/audit');
    assert.ok(r.data.entries.some((e) => e.action === 'request_status' && e.byName === 'สมศรี ทะเบียนดี'));
    assert.ok(r.data.entries.some((e) => e.action === 'item_file'));
  });
}

async function main() {
  // Default: throwaway json database. SCX_DB_ADAPTER=postgres tests a freshly set-up
  // postgres database instead (run `node scripts/setup-postgres.js --demo` first).
  const adapter = process.env.SCX_DB_ADAPTER || 'json';
  const dbEnv = adapter === 'json' ? { SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: dbFile } : { SCX_DB_ADAPTER: adapter };
  port = await testPort();
  base = `http://127.0.0.1:${port}`;
  console.log(`Testing with the ${adapter} database adapter\n`);
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    // Two-step sign-in is not required here, so staff and admin checks can sign in quickly;
    // scripts/checks/two-factor.js starts its own server with it required.
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: uploadDir, SCX_FORMS_DIR: formsDir, SCX_SITE_DIR: siteDir, SCX_TWO_FACTOR_ROLES: '', SCX_WORKFLOW_DEMO: '1', ...dbEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));

  try {
    await waitForServer(server, port, () => serverLog).catch((err) => {
      console.log('Server output:\n' + serverLog);
      throw err;
    });

    await check('root shows the public front page without signing in', async () => {
      const r = await call('GET', '/');
      assert.equal(r.status, 200);
      assert.match(r.data, /<h1 class="lp-hero__title"/, 'the page arrives finished, made on the server');
    });
    await check('protected page redirects when signed out', async () => {
      const r = await call('GET', '/home');
      assert.equal(r.status, 302);
    });
    await check('login page loads with security headers', async () => {
      const r = await call('GET', '/login');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
    });
    await check('brand.css is generated from config', async () => {
      const r = await call('GET', '/brand.css');
      assert.match(r.data, /--brand-primary: #/);
    });
    await check('branding endpoint is public and hides secrets', async () => {
      const r = await call('GET', '/api/branding');
      assert.equal(r.status, 200);
      assert.equal(r.data.appName, 'Scholaryx');
      assert.equal(typeof r.data.auth.sso, 'boolean');
    });
    await check('API refuses signed-out access', async () => {
      assert.equal((await call('GET', '/api/home')).status, 401);
    });
    await check('path traversal is blocked', async () => {
      const r = await call('GET', '/..%2f..%2fconfig%2fapp.json');
      assert.equal(r.status, 404);
      const r2 = await call('GET', '/%2e%2e/data/seed.json');
      assert.equal(r2.status, 404);
    });
    await check('login rejects non-JSON posts', async () => {
      const r = await call('POST', '/api/auth/login', { body: 'identifier=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
      assert.equal(r.status, 415);
    });
    await check('login rejects other websites', async () => {
      const r = await call('POST', '/api/auth/login', { body: { identifier: 'a', password: 'b' }, headers: { Origin: 'https://evil.example' } });
      assert.equal(r.status, 403);
    });
    await check('wrong password is refused', async () => {
      const r = await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'nope' } });
      assert.equal(r.status, 401);
      assert.equal(r.data.error, 'invalid_credentials');
    });
    await check('demo student can sign in by student number', async () => {
      const r = await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'scholaryx-demo' } });
      assert.equal(r.status, 200);
      assert.equal(r.data.user.studentId, '64000001');
      assert.equal(r.data.user.passwordHash, undefined);
      assert.ok(cookie.startsWith('scx_sid='));
    });
    await check('signed-in visitor going to /login lands on /home', async () => {
      const r = await call('GET', '/login');
      assert.equal(r.status, 302);
      assert.equal(r.headers.get('location'), '/home');
    });
    await check('home summary counts', async () => {
      const r = await call('GET', '/api/home');
      assert.equal(r.status, 200);
      assert.deepEqual(
        { p: r.data.counts.pending, a: r.data.counts.attention, ok: r.data.counts.approved },
        { p: 2, a: 1, ok: 1 },
      );
      assert.ok(r.data.announcements.length >= 1);
    });
    await check('every screen page loads when signed in', async () => {
      for (const p of ['/home', '/hub', '/request', '/status', '/profile']) {
        assert.equal((await call('GET', p)).status, 200, p);
      }
    });
    await check('categories list', async () => {
      const r = await call('GET', '/api/categories');
      assert.ok(r.data.categories.length >= 3);
    });
    await check('forms filter returns only forms', async () => {
      const r = await call('GET', '/api/items?kind=form');
      assert.ok(r.data.items.length > 0);
      assert.ok(r.data.items.every((i) => i.kind === 'form'));
    });
    await check('search finds Thai and English titles', async () => {
      assert.equal((await call('GET', `/api/items?q=${encodeURIComponent('transcript')}`)).data.items.length, 2);
      assert.equal((await call('GET', `/api/items?q=${encodeURIComponent('ผลการเรียน')}`)).data.items.length, 2);
    });
    await check('form download works and counts the use', async () => {
      const before = (await call('GET', '/api/items?kind=form')).data.items.find((i) => i.id === 'add-drop').uses;
      const r = await call('GET', '/api/items/add-drop/download', { raw: true });
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'application/pdf');
      assert.equal(Buffer.from(r.data).subarray(0, 5).toString(), '%PDF-');
      const after = (await call('GET', '/api/items?kind=form')).data.items.find((i) => i.id === 'add-drop').uses;
      assert.equal(after, before + 1);
    });
    await check('new request is created once, duplicate blocked', async () => {
      const first = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: 'transcript-en' } });
      assert.equal(first.status, 201);
      assert.equal(first.data.request.status, 'submitted');
      const again = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: 'transcript-en' } });
      assert.equal(again.status, 409);
    });
    await check('unknown item cannot be requested', async () => {
      assert.equal((await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: 'nope' } })).status, 400);
    });
    await check('status filter and search', async () => {
      const att = await call('GET', '/api/requests?status=attention');
      assert.equal(att.data.requests.length, 1);
      assert.ok(att.data.requests[0].note.length > 0);
      const all = await call('GET', '/api/requests');
      assert.equal(all.data.requests.length, 5);
      const one = await call('GET', `/api/requests/${all.data.requests[0].id}`);
      assert.equal(one.status, 200);
    });
    await check('sign out ends the session', async () => {
      assert.equal((await call('POST', '/api/auth/logout', { body: {} })).status, 200);
      cookie = '';
      assert.equal((await call('GET', '/api/me')).status, 401);
    });
    await check('an admin adds an account; a second one with the same email or a bad email is refused', async () => {
      const body = { studentId: '65000099', name: 'Test Person', email: 'test@example.org', password: 'long-enough-pw' };
      await addAccount(body);
      await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' } });
      const dup = await call('POST', '/api/admin/users', { body: { ...body, studentId: '65000100', role: 'student' } });
      assert.equal(dup.status, 409);
      const bad = await call('POST', '/api/admin/users', { body: { ...body, email: 'not-an-email', studentId: '65000101', role: 'student' } });
      assert.equal(bad.status, 400);
      cookie = '';
    });
    await check('other users cannot see the demo student\'s requests', async () => {
      await call('POST', '/api/auth/login', { body: { identifier: 'test@example.org', password: 'long-enough-pw' } });
      assert.equal((await call('GET', '/api/requests')).data.requests.length, 0);
    });
    await check('search matches words, not the language codes inside stored text', async () => {
      const all = (await call('GET', '/api/items')).data.items.length;
      const th = (await call('GET', '/api/items?q=%22th%22')).data.items.length;
      assert.equal(th, 0, 'searching "th" (with quotes) should match nothing');
      assert.ok(all > 0);
    });
    await check('malformed address returns 400, not a crash', async () => {
      assert.equal((await call('GET', '/api/items/%E0%A4%A/download')).status, 400);
    });
    await check('HEAD on the API does not run download counters', async () => {
      assert.equal((await call('HEAD', '/api/items/add-drop/download', { raw: true })).status, 405);
    });
    await check('signing in many times keeps only the newest 10 sessions', async () => {
      cookie = '';
      await call('POST', '/api/auth/login', { body: { identifier: 'test@example.org', password: 'long-enough-pw' } });
      const first = cookie;
      for (let i = 0; i < 10; i++) {
        cookie = '';
        await call('POST', '/api/auth/login', { body: { identifier: 'test@example.org', password: 'long-enough-pw' } });
      }
      const newest = cookie;
      cookie = first;
      assert.equal((await call('GET', '/api/me')).status, 401, 'oldest session should be gone');
      cookie = newest;
      assert.equal((await call('GET', '/api/me')).status, 200, 'newest session should work');
    });
    await check('wrong passwords count per account, whether typed as student number or email', async () => {
      cookie = '';
      const person = { studentId: '65000777', name: 'Lock Test', email: 'lock.two@example.org', password: 'long-enough-pw' };
      await addAccount(person);
      for (let i = 0; i < 10; i++) {
        const identifier = [person.studentId, person.email, person.email.toUpperCase()][i % 3];
        assert.equal((await call('POST', '/api/auth/login', { body: { identifier, password: 'wrong-guess' } })).status, 401);
      }
      for (const identifier of [person.studentId, person.email]) {
        const r = await call('POST', '/api/auth/login', { body: { identifier, password: person.password } });
        assert.equal(r.status, 401, 'ten wrong guesses in all, so this account is locked for a while; the answer does not tell that both names are one account');
        assert.equal(cookie, '');
      }
    });
    await passkeyChecks();
    await adminAndSsoChecks();
    await staffChecks();
    await fileSafetyChecks({ check, call, upload, signIn: staffSignIn, uploadDir, formsDir, files: testFiles });
    await check('repeated wrong passwords get locked out', async () => {
      cookie = '';
      let last;
      for (let i = 0; i < 11; i++) {
        last = await call('POST', '/api/auth/login', { body: { identifier: 'lockme', password: 'x' } });
      }
      assert.equal(last.status, 429);
    });
    await roleChecks({ check, call, upload, signIn: staffSignIn, files: testFiles, currentCookie: () => cookie });
    await rbacUnitChecks({ check, root });
    await step10aBaseChecks({ check, root, call, signIn: staffSignIn });
    await step10bBaseChecks({ check, root, call, signIn: staffSignIn });
    await privacyHttpChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await calendarHttpChecks({ check, call, signIn: staffSignIn });
    await rbacHttpChecks({ check, call, signIn: staffSignIn });
    await signatureChecks({ check, call, upload, signIn: staffSignIn, files: testFiles, currentCookie: () => cookie });
    await storageChecks({ check, call, upload, signIn: staffSignIn, files: testFiles, uploadDir });
    await requestContactChecks({ check, call, signIn: staffSignIn, dbFile: adapter === 'json' ? dbFile : '' });
    await workflowChecks({ check, call, upload, signIn: staffSignIn, files: testFiles });
    await approvalChecks({ check, root, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await timetableChecks({ check, call, upload, signIn: staffSignIn, files: testFiles });
    await landingChecks({ check, call, upload, signIn: staffSignIn, signOut: () => { cookie = ''; }, files: testFiles, siteDir });
    await siteChecks({ check, call, upload, signIn: staffSignIn, signOut: () => { cookie = ''; }, files: testFiles, siteDir });
    await bisiteUnitChecks({ check });
    await bisiteHttpChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; }, siteDir });
    await errorPageChecks({ check, call, signOut: () => { cookie = ''; }, root });
    await serverCoreChecks({ check, call, base, signIn: staffSignIn, currentCookie: () => cookie });
    await sessionChecks({ check });
    await authProofChecks({ check });
    await signInChecks({ check });
    await signInLockChecks({ check });
    await signInHistoryChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await twoFactorChecks({ check, root, files: testFiles });
    await mailChecks({ check, root });
    await inviteChecks({ check, root, call, signIn: staffSignIn });
    await importChecks({ check, root });
    await translateChecks({ check, root });
    await academicsChecks({ check, root });
    await docgenChecks({ check, root, call, signIn: staffSignIn });
    await messageChecks({ check, root });
    await botCheckChecks({ check, root, call });
    await offStateChecks({ check, root, call, signIn: staffSignIn });
    await featureChecks({ check, root });
    await menusChecks({ check, root });
    await languageChecks({ check, root });
    await adminLimitChecks({ check, root });
    await siteModeChecks({ check, root });
    await demoAdminLockChecks({ check, root });
    await demoTwoFactorChecks({ check, root });
    await demoTextChecks({ check, root });
    await demoPublicFixChecks({ check, root });
    await demoRichChecks({ check, root });
    await demoWeeklyChecks({ check, root });
    await demoInsideChecks({ check, root });
    await demoApprovalChecks({ check, root });
    await guardPlusChecks({ check, root });
    await accountGuardChecks({ check, root });
    await accountGuardFixChecks({ check, root });
    await settingsGuardChecks({ check, root });
    await dirsyncChecks({ check, root });
    await adapterChecks({ check, root, files: testFiles });
    await i18nChecks({ check, root });
    await geoChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await networkChecks({ check, root });
    await httpSafetyChecks({ check, root, files: testFiles });
    await dosLimitChecks({ check, call, upload, base, signIn: staffSignIn, currentCookie: () => cookie });
    await setupChecks({ check, root });
    await viewportCssChecks({ check, root });
    await uiPolishChecks({ check, root });
    await uiPolishAChecks({ check, root });
    await uiPolishBChecks({ check, root });
    await uiPolishCChecks({ check, root });
    await uxSharedChecks({ check, root });
    await uiFixes1218Checks({ check, root });
    await uxStudentChecks({ check, root });
    await uxTeacherChecks({ check, root });
    await uxStaffChecks({ check, root });
    await uxAdminChecks({ check, root });
    await uxFollowupChecks({ check, root });
    await decisionsSecChecks({ check, root });
    await decisionsPrivChecks({ check, root });
    await decisionsOpsChecks({ check, root, privateDir });
    await hardeningAuthChecks({ check, root });
    await hardeningWebChecks({ check, root });
    await hardeningSupplyChecks({ check, root });
    await hardeningPrivChecks({ check, root });
    await hardeningA11yChecks({ check, root });
    await hardeningDocsChecks({ check, root });
    await decisionsStuChecks({ check, root });
    await decisionsStaffChecks({ check, root });
    await decisionsUiChecks({ check, root });
    await sitemap1218Checks({ check, root });
    const recordStudent = { id: '65009901', password: 'Record-student-river-2569' };
    await addAccount({ studentId: recordStudent.id, name: 'Record Student', email: 'record.student@example.edu', password: recordStudent.password, faculty: 'คณะวิศวกรรมศาสตร์' });
    await recordPhotoChecks({ check, root, call, upload, signIn: staffSignIn, student: recordStudent });
    await photoDelegationFixChecks({ check, root });
    await rateLimitChecks({ check, call, signIn: staffSignIn });
    await opsScriptChecks({ check, root, serverJsonFile: adapter === 'json' ? dbFile : '' });
    await deployBundleChecks({ check, root });
    await secretsSafetyChecks({ check });
    await localSafetyChecks({ check, root });
    await appChecks({ check, root });
    await appFilesChecks({ check, root });
    await appLicensesChecks({ check, root });
    await earlySubmitChecks({ check, root });
    await appPasskeyChecks({ check, root });
    await appOnlyChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; }, root });
    await requestApprovalChecks({ check, root, call, signIn: staffSignIn });
    await s4Checks({ check, root, call, signIn: staffSignIn });
    await recordChecks({ check, root });
    await recordHttpChecks({ check, call, signIn: staffSignIn, student: recordStudent });
    await recordPageChecks({ check, root });
    await recordPageHttpChecks({ check, call, signIn: staffSignIn });
    await recordRuleChecks({ check, root });
    await recordsGuardHttpChecks({ check, root });
    await recordFixChecks({ check, root });
    await engineFixChecks({ check, root });
    await vaultFixChecks({ check, root });
    await recordHardeningChecks({ check, root });
    await grantConfirmHttpChecks({ check, root });
    await grantUpgradeChecks({ check, root });
    await grantAttackChecks({ check, root });
    await recordsCopyChecks({ check, root });
    await protectedHoldChecks({ check, root });
    await gradeChecks({ check, root });
    await gradeAdapterChecks({ check, root });
    await gradeFlowChecks({ check, root });
    await gradeFixChecks({ check, root });
    await gradeFix2Checks({ check, root });
    await gradeFix3Checks({ check, root });
    await gradeFix4Checks({ check, root });
    await gradeFix8dChecks({ check, root });
    await workflowVisibleFixChecks({ check, root });
    await recordDelegationFixChecks({ check, root });
    await recordImportRightsChecks({ check, root });
    await recordAssigneeRightsChecks({ check, root });
    await gradeListChecks({ check, root });
    await gradeImportFixChecks({ check, root });
    await gradeFix8bChecks({ check, root });
    await workflowDecideFixChecks({ check });
    await workflowRetryFixChecks({ check });
    await workflowDelegationRightsChecks({ check, root });
    await workflowLiveApproverChecks({ check, root });
    await gradeRowsChecks({ check, root });
    await gradeMathFixChecks({ check, root });
    await gradeHttpChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await gradeStaffPageChecks({ check, root });
    await gradeStaffPageHttpChecks({ check, call, signIn: staffSignIn });
    await gradeStudentChecks({ check, root });
    await registrationFlowChecks({ check, root });
    await registrationFixChecks({ check, root });
    await registrationMediumFixChecks({ check, root });
    await registrationChecks({ check, root });
    await registrationAdapterChecks({ check, root });
    await registrationHttpChecks({ check, call, signIn: staffSignIn, signOut: () => { cookie = ''; } });
    await examChecks({ check, root });
    await examAdapterChecks({ check, root });
    await examConflictChecks({ check, root });
    await examsGradesFixChecks({ check, root });
    await assistanceChecks({ check, root });
    await absenceChecks({ check, root });
    await graduationCheckChecks({ check, root });
    await t3AdapterChecks({ check, root });
    await graduationChecks({ check, root });
    await standingChecks({ check, root });
    await competencyChecks({ check, root });
    await standingGradMediumFixChecks({ check, root });
    await t3PageChecks({ check, root });
    await t3HttpChecks({ check, call, signIn: staffSignIn });
    await classListChecks({ check, root });
    await transferChecks({ check, root });
    await thesisChecks({ check, root });
    await integrityChecks({ check, root });
    await attendanceChecks({ check, root });
    await attendanceQrChecks({ check, root });
    await attendanceScaleChecks({ check, root });
    await attendanceFixChecks({ check, root });
    await assignmentChecks({ check, root });
    await assignmentFixChecks({ check, root });
    await assignmentGradeChecks({ check, root });
    await assignmentScaleChecks({ check, root });
    await issueChecks({ check, root });
    await issueScaleChecks({ check, root });
    await issueReviewChecks({ check, root });
    await issuePostgresReviewChecks({ check, root });
    await evaluationChecks({ check, root });
    await evaluationAnonymityChecks({ check, root });
    await evaluationLockChecks({ check, root });
    await evaluationLockScaleChecks({ check, root });
    await evaluationFixChecks({ check, root });
    await advisorsChecks({ check, root });
    await advisorsRiskChecks({ check, root });
    await advisorsScaleChecks({ check, root });
    await advisorsFixChecks({ check, root });
    await advisorsFixAdapterChecks({ check, root });
    await feedbackChecks({ check, root });
    await feedbackAnonymityChecks({ check, root });
    await feedbackScaleChecks({ check, root });
    await feedbackFixChecks({ check, root });
    await feedbackFixPostgresChecks({ check, root });
    await bookingsChecks({ check, root });
    await bookingsRaceChecks({ check, root });
    await bookingsRacePostgresChecks({ check, root });
    await bookingsScaleChecks({ check, root });
    await scholarshipsChecks({ check, root });
    await scholarshipAwardsChecks({ check, root });
    await scholarshipAwardsPostgresChecks({ check, root });
    await scholarshipScaleChecks({ check, root });
    await scholarshipFixChecks({ check, root });
    await scholarshipRereviewChecks({ check, root });
    await activitiesChecks({ check, root });
    await activitiesCheckinChecks({ check, root });
    await activitiesReviewChecks({ check, root });
    await activitiesRereviewChecks({ check, root });
    await activitiesRereviewPostgresChecks({ check, root });
    await internshipsChecks({ check, root });
    await internshipsRaceChecks({ check, root });
    await internshipsPostgresChecks({ check, root });
    await internshipsReviewChecks({ check, root });
    await internshipsReviewPostgresChecks({ check, root });
    await internshipsRereviewChecks({ check, root });
    await internshipsRereviewPostgresChecks({ check, root });
    await accessLogChecks({ check, root });
    await accessLogViewsChecks({ check, root });
    await accessLogPostgresChecks({ check, root });
    await privacyChecks({ check, root });
    await privacyConsentChecks({ check, root });
    await privacyNotice1218Checks({ check, root });
    await privacyPostgresChecks({ check, root });
    await announcementsChecks({ check, root });
    await announcementsRaceChecks({ check, root });
    await announcementsRacePostgresChecks({ check, root });
    await announcementsScaleChecks({ check, root });
    await calendarIcsChecks({ check, root });
    await calendarChecks({ check, root });
    await calendarAdapterChecks({ check, root });
    await calendarScaleChecks({ check, root });
    await qualityChecks({ check, root });
    await qualityScaleChecks({ check, root });
    await healthChecks({ check, root });
    await healthScaleChecks({ check, root });
    await metricsSuppressChecks({ check, root });
    await dashboardAdapterChecks({ check, root });
    await dashboardChecks({ check, root });
    await dashboardScaleChecks({ check, root });
    await retentionChecks({ check, root });
    await retentionPurgeChecks({ check, root });
    await retentionPostgresChecks({ check, root });
    await dataExportChecks({ check, root });
    await dataExportLeakChecks({ check, root });
    await dataExportScaleChecks({ check, root });
    await statsChecks({ check, root });
    await statsScaleChecks({ check, root });
    await integrationsChecks({ check, root });
    await integrationsKeyChecks({ check, root });
    await integrationsEgressChecks({ check, root });
    await integrationsPostgresChecks({ check, root });
    await backupsChecks({ check, root });
    await backupsRestoreTestChecks({ check, root });
    await backupsSealedChecks({ check, root });
    await keyStrengthChecks({ check, root });
    await oldSealChecks({ check, root });
    await fileCheckThreadChecks({ check, root });
    await virusScanChecks({ check, root });
    await rotateAdmissionsChecks({ check, root });
    await rotateSigningChecks({ check, root });
    await testServerChecks({ check });
    await multiProcessChecks({ check, root });
    await multiProcessAttemptChecks({ check, root });
    await multiProcessStepChecks({ check, root });
    await multiProcessStateChecks({ check, root });
    await standardVectorChecks({ check, root });
    await harden1FixChecks({ check, root });
    await harden1LowChecks({ check, root });
    await harden1PickedChecks({ check, root });
    await harden2SmallChecks({ check, root });
    await harden2RegistrationChecks({ check, root });
    await harden2FlowChecks({ check, root });
    await harden2FileChecks({ check, root });
    await uploadTotalChecks({ check, root });
    await registrationOneStepChecks({ check, root });
    await oneStepChecks({ check, root });
    await stepPaceChecks({ check, root });
    await openOnceChecks({ check, root });
    await accountFactChecks({ check, root });
    await sameAnswerChecks({ check, root });
    await next1RaceChecks({ check, root });
    await admissionsUnitChecks({ check, root });
    await admissionsJsonChecks({ check, root });
    await admissionsPostgresChecks({ check, root });
    await admissionsHttpChecks({ check, root });
    await admissionsRoundsUnitChecks({ check, root });
    await admissionsRoundsPostgresChecks({ check, root });
    await admissionsRoundsHttpChecks({ check, root });
    await admissionsRoundsOffChecks({ check, root });
    await admissionsRoundsScaleChecks({ check, root });
    await admissionsApplyUnitChecks({ check, root });
    await admissionsApplyAdapterChecks({ check, root });
    await admissionsApplyHttpChecks({ check, root });
    await admissionsApplyScaleChecks({ check, root });
    await admissionsApplyI18nChecks({ check, root });
    await admissionsReviewUnitChecks({ check, root });
    await admissionsReviewJsonChecks({ check, root });
    await admissionsReviewPostgresChecks({ check, root });
    await admissionsReviewChecks({ check, root });
    await admissionsReviewHttpChecks({ check, root });
    await admissionsReviewI18nChecks({ check, root });
    await admissionsEnrolChecks({ check, root });
    await admissionsEnrolAdapterChecks({ check, root });
    await admissionsEnrolHttpChecks({ check, root });
    await admissionsSeatJoinChecks({ check, root });
    await admissionsOfficeMenuChecks({ check, root });
    await admissionsFlowHttpChecks({ check, root });
    await moneyChecks({ check, root });
    await feesChecks({ check, root });
    await feesMoneyChecks({ check, root });
    await feesReviewChecks({ check, root });
    await feesRereviewChecks({ check, root });
    await feesRereviewPostgresChecks({ check, root });
    await feesRaceChecks({ check, root });
    await feesRacePostgresChecks({ check, root });
    await feesScaleChecks({ check, root });
    await flowRightsFixChecks({ check, root });
    await transferIntegrityFixChecks({ check, root });
    await examsWorkflowMediumFixChecks({ check, root });
    await transferThesisMediumFixChecks({ check, root });
    await adminPageChecks({ check, root });
    await bugHuntAChecks({ check, root });
    await escapeFixChecks({ check, root });
    await plumbingChecks({ check, root });
    await accessMatrixChecks({ check, root });
    await serverFollowupChecks({ check, root });
    await loadHotspotChecks({ check, root });
    await loadIndexChecks({ check, root });
    await dataParityChecks({ check, root });
    for (const name of ['inlineStyleChecks', 'studentJourney', 'registrationJourney', 'teacherJourney', 'staffJourney', 'adminJourney', 'executiveJourney']) await e2eRoles[name]({ check, root });
    await a11yChecks({ check, root });
    await a11yContrastChecks({ check, root });
    await frontendBugHuntChecks({ check, root });
    await narrowPagesChecks({ check, root });
    await s13DecisionsChecks({ check, root });
    await s13SecurityChecks({ check, root });
    // Thousands of odd requests on every API route, on a server of its own (about a minute). Opt-in: SCX_FUZZ=1 npm run check
    if (process.env.SCX_FUZZ === '1') await apiFuzzChecks({ check, root });
    await s13BugsServerChecks({ check, root });
    await s13BugsClientChecks({ check, root });
    await s13PerfChecks({ check, root });
    await s13UiChecks({ check, root });
    await s13bLegalChecks({ check, root });
    await demoLegalChecks({ check, root });
    await s13bShellChecks({ check, root });
    await s13bPerf2Checks({ check, root });
    await s13bMobileChecks({ check, root });
    await s13bGreenChecks({ check, root });
    await s13bPolishChecks({ check, root });
    await s13bDesignChecks({ check, root });
    await s13bNavChecks({ check, root });
    await s13bAuditChecks({ check, root });
    await s13bFlakyChecks({ check, root });
    await s13cOssChecks({ check, root });
    await s13cMtextChecks({ check, root });
    await s13cEnglishChecks({ check, root });
    await s13cFacultyChecks({ check, root });
    await s13cAltTitleChecks({ check, root });
    await s13cDemoRebuildChecks({ check, root });
    await pub1SigninChecks({ check });
    await pub1LinkChecks({ check, root });
    await pub1EntryChecks({ check, root });
    await pub2FixChecks({ check, root });
    await pub3FixChecks({ check, root });
    await pub3GuidesChecks({ check, root });
    await facultyLookChecks({ check, root });
    await siteFrontChecks({ check, root });
    await pressedButtonChecks({ check, root });
    await uiux1A1Checks({ check, root });
    await uiux1A2Checks({ check, root });
    await uiux1IChecks({ check, root });
    await uiux1LChecks({ check, root });
    await uiux1BChecks({ check, root });
    await uiux1CChecks({ check, root });
    await uiux1DChecks({ check, root });
    await uiux1FChecks({ check, root });
    await uiux1EChecks({ check, root });
    await uiux1I2Checks({ check, root });
    await uiux1GChecks({ check, root });
    await uiux1J1Checks({ check, root });
    await uiux1HChecks({ check, root });
    await uiux1J2Checks({ check, root });
    await uiux1K2Checks({ check, root });
    await uiux1K1Checks({ check, root });
    await readinessChecks({ check, root });
    await shareCardChecks({ check, root });
    await trafficLogChecks({ check, root });
    await steadyServerChecks({ check, root });
    await appSignInChecks({ check, root });
    await accountNoticeChecks({ check, root });
    await pausedPageChecks({ check, root });
    await firstSecondChecks({ check, root });
    await phoneNoticeChecks({ check, root });
    await sealedFileChecks({ check, root });
    await readinessPageChecks({ check, root });
    await publicAnswerChecks({ check });
    await strictModeChecks({ check, root });
    await signInRuleChecks({ check, root });
    await secondAdminChecks({ check, root });
    await internalTlsChecks({ check, root });
    await fileDetailChecks({ check, root });
    await releasePackageChecks({ check, root });
    await logTrailChecks({ check, root });
    await cspReportChecks({ check, root });
    await oldBrowserChecks({ check, root });
    await leavingChecks({ check, root });
    await leastFieldChecks({ check, root });
    await ownHostChecks({ check, root });
  } finally {
    const exited = server.exitCode !== null || server.signalCode !== null ? Promise.resolve() : new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.error(`Could not remove ${tmpDir}: ${err.message}`);
    }
  }

  for (const [mark, name] of results) console.log(`${mark === 'ok' ? '✔' : '✘'} ${name}`);
  const failed = results.filter(([m]) => m !== 'ok').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  if (failed) {
    console.log('\nServer output:\n' + serverLog);
    console.log(`\nFailed:\n${results.filter(([m]) => m !== 'ok').map(([, name]) => `  ${name}`).join('\n')}`);
    await new Promise((resolve) => process.stdout.write('\n', resolve));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
