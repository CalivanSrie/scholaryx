'use strict';

/**
 * Two-step sign-in and the other account protections, on a server of its own where two-step
 * sign-in IS required for admins and staff (the main checks turn it off to sign in quickly):
 *   - staff must turn it on before anything else; then a password alone is not enough
 *   - wrong, reused and old codes are refused; backup codes work once; admin can reset it
 *   - slow guessing over days: from the 20th wrong code app codes wait (doubling, up to a day); backup codes still work
 *   - staff are signed out after a while without use; "sign out everywhere"
 *   - uploaded files are encrypted on disk; opening someone else's file is recorded with the address
 *   - the change history is a hash chain and reports when a line was removed
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const totp = require('../../server/lib/totp');
const { testPort, waitForServer } = require('../lib/ports');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IDLE_MS = 12000;

/**
 * The two-step routes on a database that waits on I/O between reading and writing, as PostgreSQL does
 * (the json database answers from memory, so requests never overlap there).
 */
async function sameMomentChecks({ check }) {
  const vault = require('../../server/lib/vault');
  const { register } = require('../../server/api/twofactor');
  vault.initVault({ secret: () => 'two-step-check-key', setSecret() {} });
  await check('two-step: the same code (or backup code) sent twice at the same moment works once, even on a slow database', async () => {
    const secret = totp.newSecret();
    const { codes, hashes } = totp.backupCodes();
    const lastStep = totp.stepAt() - 1;
    const users = new Map([['u1', { id: 'u1', studentId: 'staff-x', name: 'X', role: 'staff', twoFactor: { enabled: true, secret: vault.sealText('twoFactor', secret), lastStep, backup: hashes } }]]);
    const io = () => new Promise((r) => setTimeout(r, 5));
    const db = {
      async findUserById(id) { await io(); return users.has(id) ? JSON.parse(JSON.stringify(users.get(id))) : null; },
      async updateUser(id, patch) { await io(); users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
    };
    const routes = {};
    let sessions = 0;
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, config: { app: { server: {} }, branding: {} }, settings: { audit() {} }, access: { twoFactorRequired: () => false },
      auth: { startSession() { sessions += 1; }, endAllSessions() {} },
      secondStep: { peek: () => 'u1', fail: () => false, finish() {} },
    });
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const signIn = (code) => routes['POST /api/auth/2fa']({ req, res: {}, body: { code } }).then(() => 'ok', (e) => e.code || e.message);
    const code = totp.codeAt(secret);
    const byCode = await Promise.all([signIn(code), signIn(code), signIn(code)]);
    assert.equal(byCode.filter((r) => r === 'ok').length, 1, `one app code, answers ${byCode}`);
    const byBackup = await Promise.all([signIn(codes[0]), signIn(codes[0]), signIn(codes[0])]);
    assert.equal(byBackup.filter((r) => r === 'ok').length, 1, `one backup code, answers ${byBackup}`);
    assert.equal(users.get('u1').twoFactor.backup.length, 9, 'the backup code is gone');
    assert.equal(sessions, 2);
    // A new set of backup codes asked for twice with one code: only one set is made.
    const user = await db.findUserById('u1');
    const renew = () => routes['POST /api/me/2fa/backup-codes']({ req, user, body: { code: codes[1] } }).then(() => 'ok', (e) => e.code || e.message);
    const both = await Promise.all([renew(), renew()]);
    assert.equal(both.filter((r) => r === 'ok').length, 1, `answers ${both}`);
  });
}
/** Wrong codes counted over days on the account, with a fake clock (server/lib/second-step.js). */
async function slowGuessChecks({ check }) {
  const vault = require('../../server/lib/vault');
  const { createCodeCheck, codeWait, afterWrongCode, LOCK_AFTER } = require('../../server/lib/second-step');
  const MIN = 60 * 1000;
  const DAY = 24 * 60 * MIN;

  await check('two-step: from the 20th wrong code the wait doubles, up to a day; a full quiet day starts the count over', async () => {
    let g = null;
    const t0 = 1e12;
    for (let i = 1; i < LOCK_AFTER; i++) g = afterWrongCode(g, t0 + i * 1000);
    assert.equal(g.count, 19);
    assert.equal(codeWait(g, t0 + 20000), 0, 'no wait before the 20th');
    const waits = [];
    let at = t0 + 20000;
    for (let i = 0; i < 9; i++) {
      g = afterWrongCode(g, at);
      waits.push(codeWait(g, at) / 60);
      at = g.lockedUntil + 1000; // the next wrong code after the wait
    }
    assert.deepEqual(waits, [15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
    // One wrong code a day, each just after the wait: it never starts over.
    assert.equal(afterWrongCode(g, g.lockedUntil + DAY - 1000).count, g.count + 1);
    assert.equal(afterWrongCode(g, g.lockedUntil + DAY + 1000).count, 1, 'a full quiet day after the wait');
    // Wrong codes spread out, each less than a day apart, still add up.
    let slow = null;
    for (let i = 0; i < LOCK_AFTER; i++) slow = afterWrongCode(slow, t0 + i * (DAY - MIN));
    assert.ok(slow.lockedUntil > 0);
  });

  await check('two-step: a locked account refuses app codes but takes a backup code; the wait is recorded; no password, no count', async () => {
    const secret = totp.newSecret();
    const { codes, hashes } = totp.backupCodes();
    let now = 2e12;
    const users = new Map([['u1', { id: 'u1', studentId: 'admin-x', name: 'X', role: 'admin', twoFactor: { enabled: true, secret: vault.sealText('twoFactor', secret), lastStep: 0, backup: hashes } }]]);
    const db = {
      async findUserById(id) { return users.has(id) ? JSON.parse(JSON.stringify(users.get(id))) : null; },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return users.get(id); },
    };
    const guardOf = () => users.get('u1').twoFactor.guard;
    const checker = createCodeCheck(db, { now: () => now });
    const user = { id: 'u1' };
    for (let i = 0; i < LOCK_AFTER - 1; i++) assert.equal((await checker.use(user, '000000')).used, null);
    assert.equal(guardOf().count, LOCK_AFTER - 1);
    const twentieth = await checker.use(user, '000001');
    assert.equal(twentieth.lockedFor, 15 * 60, 'the 20th wrong code starts a 15-minute wait');
    assert.equal(twentieth.firstWait, true, 'the first wait since the count started over (the owner is told)');
    const right = totp.codeAt(secret, now);
    const refused = await checker.use(user, right);
    assert.equal(refused.used, null, 'a right app code is not even checked during the wait');
    assert.ok(refused.wait > 0 && refused.wait <= 15 * 60);
    assert.equal(guardOf().count, LOCK_AFTER, 'a refused code is not counted again');
    assert.equal((await checker.use(user, codes[0])).used, 'backup', 'a backup code still works');
    assert.equal(guardOf(), undefined, 'and starts the count over');
    now += 60 * 1000;
    assert.equal((await checker.use(user, totp.codeAt(secret, now))).used, 'code');

    // The sign-in route: the lock answers 429 with how long to wait, the change history says so, and the owner
    // gets one email (not again for wrong backup codes that start a longer wait).
    const { register } = require('../../server/api/twofactor');
    const entries = [];
    const notices = [];
    const routes = {};
    let waiting = 'u1';
    users.get('u1').twoFactor.guard = { count: LOCK_AFTER - 1, lastAt: Date.now(), lockedUntil: 0 };
    register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
      db, config: { app: { server: {} }, branding: {} }, settings: { audit(e) { entries.push(e); } }, access: { twoFactorRequired: () => false },
      auth: { startSession() {}, endAllSessions() {} },
      secondStep: { peek: () => waiting, fail: () => false, finish() {} },
      mail: { twoStepLocked: (u, minutes) => notices.push([u.id, minutes]) },
    });
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const signIn = (code) => routes['POST /api/auth/2fa']({ req, res: {}, body: { code } }).then(() => 'ok', (e) => e);
    assert.equal((await signIn('000000')).code, 'wrong_code');
    assert.ok(entries.some((e) => e.action === 'two_factor_locked' && e.name === 'admin-x: 15 min'), JSON.stringify(entries));
    const locked = await signIn(totp.codeAt(secret, Date.now() + 30000));
    assert.equal(locked.code, 'two_factor_locked');
    assert.equal(locked.status, 429);
    assert.ok(locked.retryAfter > 800 && locked.retryAfter <= 900, `retry after ${locked.retryAfter}`);
    assert.equal((await signIn('aaaa-bbbb-cccc')).code, 'wrong_code', 'a wrong backup code during the wait');
    assert.equal(entries.filter((e) => e.action === 'two_factor_locked').length, 2, 'starts a longer wait, in the history');
    assert.deepEqual(notices, [['u1', 15]], 'one email to the owner, for the first wait only');
    // Without the password step first (no waiting sign-in), nothing is checked or counted.
    waiting = null;
    const count = users.get('u1').twoFactor.guard.count;
    assert.equal((await signIn('000000')).code, 'two_factor_expired');
    assert.equal(users.get('u1').twoFactor.guard.count, count);
    waiting = 'u1';
    assert.equal(await signIn(codes[1]), 'ok', 'the owner signs in with a backup code');
  });
}

async function twoFactorChecks({ check, root, files }) {
  const port = await testPort();
  const base = `http://127.0.0.1:${port}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-2fa-'));
  const privateDir = path.join(tmp, 'private');
  const uploadDir = path.join(tmp, 'uploads');
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_JSON_FILE: path.join(tmp, 'db.json'),
      SCX_PRIVATE_DIR: privateDir, SCX_UPLOAD_DIR: uploadDir, SCX_FORMS_DIR: path.join(root, 'scripts', 'fixtures', 'files'),
      SCX_TWO_FACTOR_ROLES: 'admin,staff', SCX_IDLE_MINUTES: `staff=${IDLE_MS / 60000}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  // A small client with its own cookie jar.
  const jar = new Map();
  async function call(method, url, { body, raw = false, headers = {} } = {}) {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v) jar.set(k, v);
      else jar.delete(k);
    }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: raw ? await res.arrayBuffer() : type.includes('json') ? await res.json() : await res.text() };
  }
  const login = async (identifier, password) => {
    jar.clear();
    return call('POST', '/api/auth/login', { body: { identifier, password } });
  };
  /** A code for the next 30-second step (codes cannot be reused within a step). */
  const nextCode = (secret, after = 0) => {
    let ms = Date.now();
    while (totp.stepAt(ms) <= after) ms += 30000;
    return { code: totp.codeAt(secret, ms), step: totp.stepAt(ms) };
  };
  const ctx = {};
  /** Signs in with password + one unused backup code (codes from the app cannot repeat within 30 s). */
  const signIn2 = async (identifier, password, codes) => {
    const r = await login(identifier, password);
    assert.equal(r.data.twoFactor, true, `${identifier} should be asked for a code`);
    const ok = await call('POST', '/api/auth/2fa', { body: { code: codes.shift() } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
  };

  await sameMomentChecks({ check });
  await slowGuessChecks({ check });

  try {
    await waitForServer(server, port, () => log);

    await check('two-step: staff must turn it on before using anything else', async () => {
      const r = await login('staff-001', 'scholaryx-staff');
      assert.equal(r.status, 200);
      assert.equal(r.data.twoFactor, undefined, 'not on yet, so the password signs in…');
      const me = (await call('GET', '/api/me')).data;
      assert.equal(me.needsTwoFactorSetup, true);
      assert.equal((await call('GET', '/api/staff/requests')).data.error, 'two_factor_setup_required', '…but only to set it up');
      assert.equal((await call('GET', '/staff')).headers.get('location'), '/profile');
      // Students are not required.
      await login('64000001', 'scholaryx-demo');
      assert.equal((await call('GET', '/api/home')).status, 200);
    });

    await check('two-step: set up with the authenticator app; a wrong code does not turn it on', async () => {
      await login('staff-001', 'scholaryx-staff');
      const setup = (await call('POST', '/api/me/2fa/setup', { body: { password: 'scholaryx-staff' } })).data;
      assert.match(setup.otpauth, /^otpauth:\/\/totp\/.*secret=/);
      ctx.secret = setup.secret;
      assert.equal((await call('POST', '/api/me/2fa/enable', { body: { code: '000000' } })).data.error, 'wrong_code');
      const { code, step } = nextCode(ctx.secret);
      const on = await call('POST', '/api/me/2fa/enable', { body: { code } });
      assert.equal(on.status, 200, JSON.stringify(on.data));
      assert.equal(on.data.backupCodes.length, 10);
      ctx.backup = on.data.backupCodes;
      ctx.lastStep = step;
      assert.equal((await call('GET', '/api/staff/requests')).status, 200, 'now the staff page works');
      const db = fs.readFileSync(path.join(tmp, 'db.json'), 'utf8');
      assert.ok(!db.includes(ctx.secret), 'the secret is stored encrypted');
      assert.ok(!ctx.backup.some((b) => db.includes(b)), 'backup codes are stored as hashes');
    });

    await check('two-step: a password alone no longer signs in; the code does, once', async () => {
      const r = await login('staff-001', 'scholaryx-staff');
      assert.deepEqual(r.data, { twoFactor: true });
      assert.equal((await call('GET', '/api/me')).status, 401, 'no session yet');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code: '123456' } })).data.error, 'wrong_code');
      const { code, step } = nextCode(ctx.secret, ctx.lastStep);
      const ok = await call('POST', '/api/auth/2fa', { body: { code } });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      assert.equal((await call('GET', '/api/me')).status, 200);
      ctx.lastStep = step;
      // The same code again (someone who saw it) is refused.
      await login('staff-001', 'scholaryx-staff');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code } })).data.error, 'wrong_code');
    });

    await check('two-step: five wrong codes and the sign-in starts again from the password', async () => {
      await login('staff-001', 'scholaryx-staff');
      let last;
      for (let i = 0; i < 5; i++) last = await call('POST', '/api/auth/2fa', { body: { code: '000000' } });
      assert.equal(last.data.error, 'two_factor_expired');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code: nextCode(ctx.secret, ctx.lastStep).code } })).data.error, 'two_factor_expired');
    });

    await check('two-step: a backup code works once', async () => {
      await login('staff-001', 'scholaryx-staff');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code: ctx.backup[0].toUpperCase() } })).status, 200);
      assert.equal((await call('GET', '/api/me/2fa')).data.backupLeft, 9);
      await login('staff-001', 'scholaryx-staff');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code: ctx.backup[0] } })).data.error, 'wrong_code');
      assert.equal((await call('POST', '/api/auth/2fa', { body: { code: ctx.backup[1] } })).status, 200);
    });

    await check('two-step: staff cannot turn it off; an admin can reset it for someone who lost their phone', async () => {
      assert.equal((await call('POST', '/api/me/2fa/disable', { body: { code: ctx.backup[2] } })).data.error, 'two_factor_required');
      // The admin has to set up their own first.
      await login('admin', 'scholaryx-admin');
      const s = (await call('POST', '/api/me/2fa/setup', { body: { password: 'scholaryx-admin' } })).data;
      const adminFirst = nextCode(s.secret);
      const adminOn = await call('POST', '/api/me/2fa/enable', { body: { code: adminFirst.code } });
      ctx.adminSecret = s.secret;
      ctx.adminLastStep = adminFirst.step;
      assert.equal(adminOn.status, 200);
      ctx.adminCodes = adminOn.data.backupCodes;
      const staff = (await call('GET', '/api/admin/users?q=staff-001')).data.users[0];
      assert.equal(staff.twoFactor, true);
      const me = (await call('GET', '/api/me')).data.user;
      assert.equal((await call('POST', `/api/admin/users/${me.id}/2fa/reset`, { body: {} })).data.error, 'cannot_change_self');
      assert.equal((await call('POST', `/api/admin/users/${staff.id}/2fa/reset`, { body: {} })).data.error, 'proof_needed', 'a reset needs the admin password');
      const half = await call('POST', `/api/admin/users/${staff.id}/2fa/reset`, { body: { password: 'scholaryx-admin' } });
      assert.deepEqual([half.data.error, half.data.detail], ['proof_needed', 'code'], 'and a code, because the admin has two-step on');
      for (const identityCheck of [undefined, 'a hunch']) {
        const unseen = await call('POST', `/api/admin/users/${staff.id}/2fa/reset`, { body: { password: 'scholaryx-admin', code: ctx.adminCodes.shift(), identityCheck } });
        assert.deepEqual([unseen.status, unseen.data.error, unseen.data.fields], [400, 'invalid_fields', { identityCheck: identityCheck ? 'invalid' : 'required' }], 'how the person was recognised has to be chosen');
      }
      assert.equal((await call('GET', '/api/admin/users?q=staff-001')).data.users[0].twoFactor, true, 'nothing was reset yet');
      assert.equal((await call('POST', `/api/admin/users/${staff.id}/2fa/reset`, { body: { password: 'scholaryx-admin', code: ctx.adminCodes.shift(), identityCheck: 'video_call' } })).status, 200);
      const line = (await call('GET', '/api/admin/audit/search?action=two_factor_reset')).data.entries[0];
      assert.match(line.name, /^staff-001; identity checked: video_call/, 'and is kept in the change history');
      const again = await login('staff-001', 'scholaryx-staff');
      assert.equal(again.data.twoFactor, undefined, 'after the reset: sign in, then set it up again');
      assert.equal((await call('GET', '/api/me')).data.needsTwoFactorSetup, true);
    });

    await check('two-step: one code (or backup code) sent from several browsers at the same moment signs in only once', async () => {
      // Each browser has its own password step; none of this touches the cookie jar the other checks use.
      const waiting = async () => {
        const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: 'admin', password: 'scholaryx-admin' }) });
        return r.headers.getSetCookie().map((l) => l.split(';')[0]).find((p) => p.startsWith('scx_2fa='));
      };
      const send = (cookie, code) => fetch(`${base}/api/auth/2fa`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ code }) }).then((r) => r.status);
      const { code, step } = nextCode(ctx.adminSecret, ctx.adminLastStep);
      const browsers = await Promise.all([1, 2, 3].map(waiting));
      const byCode = await Promise.all(browsers.map((c) => send(c, code)));
      assert.equal(byCode.filter((st) => st === 200).length, 1, `one app code, answers ${byCode}`);
      ctx.adminLastStep = step;
      const backup = ctx.adminCodes.shift();
      const more = await Promise.all([1, 2, 3].map(waiting));
      const byBackup = await Promise.all(more.map((c) => send(c, backup)));
      assert.equal(byBackup.filter((st) => st === 200).length, 1, `one backup code, answers ${byBackup}`);
    });

    await check('sessions: staff are signed out after a while without use; "sign out everywhere"', async () => {
      // Set up again so the account works.
      const s = (await call('POST', '/api/me/2fa/setup', { body: { password: 'scholaryx-staff' } })).data;
      const staffOn = await call('POST', '/api/me/2fa/enable', { body: { code: nextCode(s.secret).code } });
      assert.equal(staffOn.status, 200);
      ctx.staffCodes = staffOn.data.backupCodes;
      assert.equal((await call('GET', '/api/me')).status, 200);
      await sleep(IDLE_MS + 1000);
      const idle = await call('GET', '/api/me');
      assert.equal(idle.status, 401);
      assert.equal(idle.data.error, 'idle_timeout');

      await login('64000001', 'scholaryx-demo');
      const first = jar.get('scx_sid');
      jar.clear();
      await call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'scholaryx-demo' } });
      assert.equal((await call('POST', '/api/me/sessions/end-others', { body: { password: 'scholaryx-demo' } })).status, 200);
      assert.equal((await call('GET', '/api/me')).status, 200, 'this browser stays signed in');
      const here = jar.get('scx_sid');
      jar.set('scx_sid', first);
      assert.equal((await call('GET', '/api/me')).status, 401, 'the other one is signed out');
      jar.set('scx_sid', here);
    });

    await check('sessions: the page refreshing itself (the bell) does not keep an idle session alive', async () => {
      await signIn2('staff-001', 'scholaryx-staff', ctx.staffCodes);
      const errors = [];
      for (let i = 0; i < 4; i++) {
        await sleep(IDLE_MS / 4 + 400);
        const r = await call('GET', '/api/notifications', { headers: { 'X-Scholaryx-Background': '1' } });
        if (r.status !== 200) errors.push(r.data.error);
      }
      // One of the refreshes found the session idle and ended it; the next real use is signed out.
      assert.ok(errors.includes('idle_timeout'), `a refresh saw the session end for being idle (${errors})`);
      assert.equal((await call('GET', '/api/me')).status, 401, 'signed out: background refreshes are not use');
    });

    await check('files: stored encrypted; opening someone else\'s file is recorded with the address', async () => {
      await login('64000001', 'scholaryx-demo');
      const forms = (await call('GET', '/api/items?kind=form&sort=name')).data.items.filter((i) => !i.signing);
      let req;
      for (const f of forms) {
        const r = await call('POST', '/api/requests', { body: { contact: { phone: '0812345678', email: 'student@example.edu' }, itemId: f.id } });
        if (r.status === 201) {
          req = r.data.request;
          break;
        }
      }
      const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const up = await fetch(`${base}/api/requests/${req.id}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-Scholaryx-Upload': '1', 'X-File-Name': 'secret.pdf', Cookie: cookie },
        body: files.PDF.ok,
      }).then((r) => r.json());
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
      const stored = walk(uploadDir).find((p) => p.endsWith('.pdf'));
      const onDisk = fs.readFileSync(stored);
      assert.equal(onDisk.subarray(0, 5).toString(), 'SCXE1', 'encrypted on disk');
      assert.ok(!onDisk.includes(Buffer.from('%PDF')), 'no readable PDF on disk');
      const back = await call('GET', `/api/files/${up.file.id}`, { raw: true });
      assert.ok(Buffer.from(back.data).equals(files.PDF.ok), 'the owner gets the same bytes back');

      // Staff of the faculty open it: recorded with who and from where.
      await signIn2('staff-001', 'scholaryx-staff', ctx.staffCodes);
      assert.equal((await call('GET', `/api/files/${up.file.id}`, { raw: true })).status, 200);
      await signIn2('admin', 'scholaryx-admin', ctx.adminCodes);
      const opened = (await call('GET', '/api/admin/audit')).data.entries.filter((e) => e.action === 'file_opened');
      assert.equal(opened.length, 1, 'only staff opening it is recorded, not the owner');
      assert.equal(opened[0].byName, 'สมศรี ทะเบียนดี');
      assert.ok(opened[0].ip && opened[0].name.includes('secret.pdf'));
    });

    await check('history: a hash chain that shows when a line was removed', async () => {
      const a = (await call('GET', '/api/admin/audit')).data;
      assert.equal(a.integrity.ok, true, JSON.stringify(a.integrity));
      assert.ok(a.entries.some((e) => e.action === 'login_failed' || e.action === 'two_factor_failed'));
      assert.ok(a.entries.some((e) => e.action === 'two_factor_failed' && e.ip), 'refusals carry the address');
      const file = path.join(privateDir, 'admin-audit.log');
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
      fs.writeFileSync(file, `${lines.filter((_, i) => i !== 2).join('\n')}\n`);
      const b = (await call('GET', '/api/admin/audit')).data;
      assert.equal(b.integrity.ok, false);
      assert.equal(b.integrity.brokenAt, 3);
    });
  } finally {
    server.kill();
    await sleep(300);
    fs.rmSync(tmp, { recursive: true, force: true });
    if (process.env.SCX_SHOW_2FA_LOG) console.log(log);
  }
}

module.exports = { twoFactorChecks };
