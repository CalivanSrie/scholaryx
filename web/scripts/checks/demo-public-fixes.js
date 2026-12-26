'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { softDevice } = require('../lib/soft-device');
const { hostWorld, until, setEnv } = require('./site-host-fixes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RESET_FLAG = 'SCX_DEMO_RESET_ON_START';

const demoUsers = (w) => (JSON.parse(fs.readFileSync(w.demo.json, 'utf8')).users || []).map((u) => u.studentId);
const visitor = (studentId) => ({ id: `u-${studentId}`, studentId, email: `${studentId}@demo.example`, name: 'Visitor', role: 'student', active: true, passwordHash: 'x' });

async function watchStatuses(w, ms) {
  const seen = new Set();
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) seen.add((await w.serve()).status);
  return [...seen];
}

async function lockChecks({ check, root }) {
  await check('demo lock (Q1): a site locked to the demo whose demo cannot open never opens the real data, answers 503, and opens the demo once it can', async () => {
    await hostWorld(root, { lock: 'demo' }, async (w) => {
      w.fail.demo = true;
      await w.start();
      assert.notEqual(w.host.mode(), 'real', 'the real data is not opened');
      assert.equal(w.host.current(), null);
      assert.deepEqual(await watchStatuses(w, 600), [503]);
      assert.notEqual(w.host.mode(), 'real', 'a later try does not open the real data either');
      assert.ok(!w.lines.some((l) => l.includes('starting with the real data')), w.lines.join('\n'));
      w.fail.demo = false;
      await until('the demo', () => w.up('demo'), 5000);
      assert.equal((await w.serve()).status, 200);
    });
  });

  await check('demo lock (Q1): with the reset at start on, a reset that cannot run keeps a demo-locked site closed (503) instead of opening the real data, and the demo opens only after the reset is done', async () => {
    await hostWorld(root, { mode: 'demo', lock: 'demo' }, async (w) => {
      fs.writeFileSync(w.demo.json, JSON.stringify({ users: [visitor('visitor-1')] }));
      fs.writeFileSync(path.join(w.demo.privateDir, 'sessions.json'), '{"old":1}');
      const snapshot = path.join(w.demo.snapshot, 'db.json');
      fs.renameSync(snapshot, `${snapshot}.away`);
      const restore = setEnv({ [RESET_FLAG]: '1' });
      try {
        await w.start();
        assert.notEqual(w.host.mode(), 'real');
        assert.deepEqual(await watchStatuses(w, 400), [503]);
        assert.deepEqual(demoUsers(w), ['visitor-1'], 'nothing was opened or reset yet');
        fs.renameSync(`${snapshot}.away`, snapshot);
        await until('the demo after its reset', () => w.up('demo'), 5000);
        assert.deepEqual(demoUsers(w), [], 'the demo opened with the starting copy');
        assert.equal(fs.existsSync(path.join(w.demo.privateDir, 'sessions.json')), false, 'sign-ins from before the restart are gone');
        assert.notEqual(w.host.mode(), 'real');
      } finally {
        restore();
      }
    });
  });

  await check('demo lock (Q1): with the reset at start on, a broken live demo database is put back from the starting copy before it is opened, so the demo starts instead of failing', async () => {
    await hostWorld(root, { mode: 'demo', lock: 'demo' }, async (w) => {
      fs.writeFileSync(w.demo.json, '{broken');
      const restore = setEnv({ [RESET_FLAG]: '1' });
      try {
        await w.start();
        assert.ok(w.up('demo'), `mode ${w.host.mode()}: ${w.lines.join(' | ')}`);
        assert.deepEqual(demoUsers(w), []);
      } finally {
        restore();
      }
    });
  });

  await check('demo lock (Q1): without a lock, a demo that cannot open still starts the site with the real data as before', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      w.fail.demo = true;
      await w.start();
      assert.ok(w.up('real'));
      assert.equal((await w.serve()).status, 200);
    });
  });
}

function fakeRes() {
  const headers = new Map();
  return {
    getHeader: (k) => headers.get(k.toLowerCase()),
    setHeader: (k, v) => headers.set(k.toLowerCase(), v),
    cookie() {
      const set = [].concat(headers.get('set-cookie') || []);
      return set.map((c) => c.split(';')[0]).filter((pair) => !pair.endsWith('=')).join('; ');
    },
  };
}

function withLock(value, fn) {
  const restore = setEnv({ SCX_SITE_MODE_LOCK: value });
  return Promise.resolve().then(fn).finally(restore);
}

function twoStepWorld() {
  const { register } = require('../../server/api/twofactor');
  const { createSecondStep } = require('../../server/lib/second-step');
  const people = new Map([
    ['u-admin', { id: 'u-admin', studentId: 'admin', name: 'Admin', role: 'admin', roles: ['admin'] }],
    ['u-staff', { id: 'u-staff', studentId: 'staff-001', name: 'Staff', role: 'staff', roles: ['staff'] }],
  ]);
  const secondStep = createSecondStep({ secure: false });
  const sessions = [];
  const routes = {};
  const ctx = {
    db: {
      async findUserById(id) {
        await sleep(1);
        return people.has(id) ? { ...people.get(id) } : null;
      },
      async updateUser(id, patch) {
        people.set(id, { ...people.get(id), ...patch });
        return people.get(id);
      },
    },
    config: { app: { server: {} }, branding: {} },
    settings: { audit() {} },
    access: {
      twoFactorRequired: () => false,
      roleIdsOf: (u) => u.roles || [],
      roleTwoFactor: (id) => id === 'admin' || id === 'staff',
      homePath: () => '/home',
    },
    auth: { startSession(res, user) { sessions.push(user.id); }, endAllSessions() {} },
    features: { on: () => true },
    siteMode: 'demo',
    demoGuard: { isProtected: (u) => Boolean(u) && people.has(u.id) },
    secondStep,
  };
  register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, ctx);
  const waiting = (userId, address = '127.0.0.1') => {
    const res = fakeRes();
    secondStep.begin(res, people.get(userId), { demo: true });
    return { headers: { cookie: res.cookie() }, socket: { remoteAddress: address } };
  };
  const settle = (p) => p.then((out) => ({ ok: true, out }), (err) => ({ ok: false, status: err.status, code: err.code }));
  const pass = (req) => settle(Promise.resolve().then(() => routes['POST /api/auth/2fa/demo-pass']({ req, res: fakeRes(), body: {} })));
  const typed = (req, code = '000000') => settle(Promise.resolve().then(() => routes['POST /api/auth/2fa']({ req, res: fakeRes(), body: { code } })));
  return { sessions, waiting, pass, typed };
}

async function twoStepChecks({ check }) {
  await check('demo two-step (F2): a demo sign-in step sent to the code route is refused, ends after five tries and never counts against the sample account, so others can still press the pass button', async () => {
    await withLock('demo', async () => {
      const t = twoStepWorld();
      for (let round = 0; round < 3; round += 1) {
        const req = t.waiting('u-admin', `198.18.40.${round + 1}`);
        for (let i = 0; i < 5; i += 1) {
          const r = await t.typed(req);
          assert.deepEqual([r.status, r.code], [401, i < 4 ? 'wrong_code' : 'two_factor_expired'], `round ${round} try ${i}`);
        }
      }
      assert.deepEqual(t.sessions, []);
      const other = await t.pass(t.waiting('u-admin', '198.18.40.99'));
      assert.equal(other.ok, true, JSON.stringify(other));
      assert.deepEqual(t.sessions, ['u-admin']);
    });
  });

  await check('demo two-step (F2): the pass button is limited per address, not per shared sample account', async () => {
    await withLock('demo', async () => {
      const t = twoStepWorld();
      const results = [];
      for (let i = 0; i < 61; i += 1) results.push(await t.pass(t.waiting(i % 2 ? 'u-admin' : 'u-staff', '198.18.41.7')));
      assert.ok(results.slice(0, 60).every((r) => r.ok), JSON.stringify(results.filter((r) => !r.ok)));
      assert.deepEqual([results[60].status, results[60].code], [429, 'too_many_attempts']);
      const elsewhere = await t.pass(t.waiting('u-admin', '198.18.41.8'));
      assert.equal(elsewhere.ok, true, 'another address is not held up');
    });
  });

  await check('demo two-step (F6): one waiting demo step pressed many times at once gives exactly one session', async () => {
    await withLock('demo', async () => {
      const t = twoStepWorld();
      const req = t.waiting('u-staff', '198.18.42.1');
      const all = await Promise.all(Array.from({ length: 8 }, () => t.pass(req)));
      assert.equal(all.filter((r) => r.ok).length, 1, JSON.stringify(all));
      assert.ok(all.filter((r) => !r.ok).every((r) => r.status === 401 && r.code === 'two_factor_expired'));
      assert.deepEqual(t.sessions, ['u-staff']);
    });
  });

  await check('two-step (F6): the code route gives no session when its waiting step was already used up by another request', async () => {
    const { createSecondStep } = require('../../server/lib/second-step');
    const step = createSecondStep({ secure: false });
    const res = fakeRes();
    step.begin(res, { id: 'u-x' });
    const req = { headers: { cookie: res.cookie() } };
    assert.equal(step.peek(req), 'u-x');
    assert.equal(step.finish(req, fakeRes()), true);
    assert.equal(step.finish(req, fakeRes()), false);
    assert.equal(step.peek(req), null);
  });
}

function fakeGuard() {
  const { createDemoGuard } = require('../../server/lib/demo-guard');
  const access = {
    role: (id) => ['admin', 'staff', 'student'].includes(id),
    grantsAdmin: (id) => id === 'admin',
    holdsAdminRights: (u) => Boolean(u) && u.role === 'admin',
  };
  return createDemoGuard({ access, protectedIds: ['u-admin', 'u-staff', 'u-student'], quickTry: [], uploadBytes: 10 ** 7, quotaBytes: 10 ** 12, dirs: [] });
}

function outcome(fn) {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return `${e.status} ${e.code}`;
  }
}

async function guardChecks({ check }) {
  await check('demo guard (F7): an encoded slash or backslash inside an id does not slip past a locked route', async () => {
    const g = fakeGuard();
    const staff = { id: 'u-staff', role: 'staff', active: true };
    for (const [m, p] of [
      ['GET', '/api/admin/roles/a%2Fb'], ['GET', '/api/admin/roles/a%5Cb'], ['POST', '/api/imports/a%2Fb/commit'],
      ['POST', '/api/imports/x%2F..%2Fy/commit'], ['POST', '/api/imports/a%2Fb/preview'],
      ['POST', '/api/privacy/office/requests/a%2Fb/prepare-export'], ['POST', '/api/admissions/rounds/a%2Fb/enrol'],
    ]) {
      assert.equal(outcome(() => g.lockedRoute(m, p)), '403 demo_locked', `${m} ${p}`);
      assert.equal(outcome(() => g.before({ method: m, pathname: p, user: staff })), '403 demo_locked', `${m} ${p} (before)`);
    }
    for (const p of ['/api/passkeys/a%2Fb/delete', '/api/records/photos/a%2Fb/withdraw', '/api/passkeys/a%5Cb/delete']) {
      assert.equal(outcome(() => g.before({ method: 'POST', pathname: p, user: staff })), '403 demo_locked', p);
    }
  });

  await check('demo guard: the sample student may add and remove passkeys to try them, and nothing else of the account; staff and admins may not', async () => {
    const g = fakeGuard();
    const student = { id: 'u-student', role: 'student', active: true };
    const mine = ['/api/passkeys/register/options', '/api/passkeys/register/verify', '/api/passkeys/x/delete'];
    for (const p of mine) {
      assert.equal(outcome(() => g.before({ method: 'POST', pathname: p, user: student })), 'ok', p);
      for (const [id, role] of [['u-staff', 'staff'], ['u-admin', 'admin']]) assert.equal(outcome(() => g.before({ method: 'POST', pathname: p, user: { id, role, active: true } })), '403 demo_locked', `${role} ${p}`);
    }
    for (const p of ['/api/me/password', '/api/me/2fa/start', '/api/me/avatar', '/api/me/sessions/end-others', '/api/records/me/photo']) assert.equal(outcome(() => g.before({ method: 'POST', pathname: p, user: student })), '403 demo_locked', p);
    assert.equal(g.canTryPasskeys({ id: 'u-new', role: 'student' }), false, 'only the sample accounts');
  });

  await check('demo guard (Q3): a locked write route is locked for every write method, and a locked read for HEAD too, while the reads next to them stay open', async () => {
    const g = fakeGuard();
    const staff = { id: 'u-staff', role: 'staff', active: true };
    const paths = ['/api/data-export/me', '/api/data-export/me/x/download', '/api/calendar/feeds', '/api/calendar/feeds/x/revoke', '/api/imports/x/commit',
      '/api/privacy/office/requests/x/prepare-export', '/api/me/delegations/x/delete', '/api/auth/forgot', '/api/internships/evaluate'];
    for (const m of ['PUT', 'PATCH', 'DELETE']) {
      for (const p of paths) assert.equal(outcome(() => g.lockedRoute(m, p)), '403 demo_locked', `${m} ${p}`);
      for (const p of ['/api/me/password', '/api/passkeys/x/delete']) assert.equal(outcome(() => g.before({ method: m, pathname: p, user: staff })), '403 demo_locked', `${m} ${p}`);
      assert.equal(outcome(() => g.before({ method: m, pathname: '/api/admin/users/u-staff/password', user: staff })), '403 demo_locked', `${m} target`);
    }
    assert.equal(outcome(() => g.lockedRoute('HEAD', '/api/admin/users.csv')), '403 demo_locked');
    for (const p of ['/api/data-export/me', '/api/calendar/feeds', '/api/stats/templates', '/api/privacy/me', '/api/me/sessions']) {
      assert.equal(outcome(() => g.lockedRoute('GET', p)), 'ok', p);
      assert.equal(outcome(() => g.before({ method: 'GET', pathname: p, user: staff })), 'ok', p);
    }
    assert.equal(outcome(() => g.before({ method: 'POST', pathname: '/api/requests', user: staff })), 'ok', 'desk work stays open');
  });
}

async function signInStoreChecks({ check }) {
  await check('demo sign-in history (F8): on the demo the address and device of a sign-in are never stored; on the real site they are', async () => {
    const { createSignIns } = require('../../server/lib/sign-ins');
    for (const demo of [true, false]) {
      const rows = [];
      const signIns = createSignIns({ db: { async addSignIn(row) { rows.push(row); } }, features: { on: () => true }, config: { app: { server: { trustProxy: true } } }, demo });
      const req = { headers: { 'x-forwarded-for': '198.18.43.9', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0' }, socket: { remoteAddress: '127.0.0.1' } };
      signIns.record(req, { id: 'u-admin' }, { ok: true, method: 'password' });
      signIns.record(req, { id: 'u-admin' }, { ok: false, method: 'password', reason: 'wrong_password' });
      await sleep(5);
      assert.equal(rows.length, 2);
      if (demo) assert.ok(rows.every((r) => r.ip === '' && r.device === ''), JSON.stringify(rows));
      else assert.ok(rows.every((r) => r.ip === '198.18.43.9' && r.device), JSON.stringify(rows));
    }
  });
}

function jarClient(base, agent) {
  const jar = new Map();
  async function call(method, url, { body, address = '' } = {}) {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        Origin: base,
        'User-Agent': agent,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(address ? { 'X-Forwarded-For': address } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v && !/Max-Age=0/i.test(line)) jar.set(k, v);
      else jar.delete(k);
    }
    const text = await res.text();
    return { status: res.status, text, data: (res.headers.get('content-type') || '').includes('json') ? JSON.parse(text) : text };
  }
  return { call, clear: () => jar.clear() };
}

function filesUnder(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

async function serverChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-demofix-'));
  const d = {
    private: path.join(tmp, 'private'),
    uploads: path.join(tmp, 'data', 'uploads'),
    site: path.join(tmp, 'data', 'site'),
    forms: path.join(tmp, 'data', 'files'),
    backups: path.join(tmp, 'backups'),
    json: path.join(tmp, 'data', 'db.json'),
  };
  fs.mkdirSync(d.private, { recursive: true });
  useSampleConfig(d.private);
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), d.forms, { recursive: true });
  fs.writeFileSync(path.join(d.private, 'site-mode.json'), `${JSON.stringify({ mode: 'demo' })}\n`);
  const port = await testPort(process.env.SCX_DEMOFIX_PORT, 'SCX_DEMOFIX_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    SCX_PRIVATE_DIR: d.private, SCX_UPLOAD_DIR: d.uploads, SCX_SITE_DIR: d.site, SCX_FORMS_DIR: d.forms, SCX_BACKUP_DIR: d.backups,
    PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', NODE_ENV: 'development',
    SCX_JSON_FILE: d.json, SCX_SEED_FILE: SAMPLE_SEED, SCX_TWO_FACTOR_ROLES: 'admin,staff', SCX_SMTP_URL: '',
    SCX_SITE_MODE_LOCK: 'demo', SCX_DEMO_DB_URL: '', SCX_TRUST_PROXY: 'true', SCX_JOBS: '0', [RESET_FLAG]: '',
  };
  let log = '';
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (x) => { log += x; });
  server.stderr.on('data', (x) => { log += x; });
  try {
    await waitForServer(server, port, () => log);
    const visitorClient = jarClient(base, 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0');
    const { call } = jarClient(base, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36');
    for (let i = 0; i < 600; i += 1) {
      const r = await call('GET', '/api/branding').catch(() => ({ status: 0 }));
      if (r.status === 200 && r.data.siteMode === 'demo') break;
      if (i === 599) throw new Error(`the demo did not open:\n${log.slice(-1500)}`);
      await sleep(200);
    }

    await check('demo: a visitor who pressed "Student" adds a passkey without a password and signs in with it, the oldest makes room for the eleventh, and "Teacher" gets no passkeys', async () => {
      const at = `http://localhost:${port}`;
      const v = jarClient(at, 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36');
      const pressed = await v.call('POST', '/api/auth/demo/student', { body: {}, address: '198.18.46.1' });
      assert.equal(pressed.status, 200, pressed.text);
      const me = (await v.call('GET', '/api/me')).data;
      assert.deepEqual([me.demoAccount, me.canTryPasskeys, me.canChangePassword], [true, true, false]);
      assert.equal((await v.call('GET', '/api/passkeys')).data.confirmWith, 'signin');
      const devices = [];
      for (let i = 0; i < 11; i += 1) {
        const device = softDevice('localhost', at);
        const start = await v.call('POST', '/api/passkeys/register/options', { body: {} });
        assert.equal(start.status, 200, start.text);
        const added = await v.call('POST', '/api/passkeys/register/verify', { body: device.register(start.data.publicKey.challenge) });
        assert.equal(added.status, 201, added.text);
        devices.push(device);
        await sleep(5);
      }
      const left = (await v.call('GET', '/api/passkeys')).data.passkeys.map((p) => p.id);
      assert.deepEqual([left.length, left.includes(devices[0].id), left.includes(devices[10].id)], [10, false, true]);
      v.clear();
      const asked = await v.call('POST', '/api/auth/passkey/options', { body: {}, address: '198.18.46.1' });
      const signedIn = await v.call('POST', '/api/auth/passkey/verify', { body: devices[10].signIn(asked.data.publicKey.challenge), address: '198.18.46.1' });
      assert.equal(signedIn.status, 200, signedIn.text);
      v.clear();
      const teacher = await v.call('POST', '/api/auth/demo/teacher', { body: {}, address: '198.18.46.2' });
      if (teacher.data.demoPass) assert.equal((await v.call('POST', '/api/auth/2fa/demo-pass', { body: {}, address: '198.18.46.2' })).status, 200);
      assert.equal((await v.call('GET', '/api/me')).data.canTryPasskeys, false);
      assert.equal((await v.call('POST', '/api/passkeys/register/options', { body: {} })).data.error, 'demo_locked');
    });

    await check('demo admin (F8): the read-only demo admin sees no visitor address or device in the change history, its spreadsheet or the sign-in history, and none is stored', async () => {
      const mark = '198.18.44.';
      const v = visitorClient;
      const wrong = await v.call('POST', '/api/auth/login', { body: { identifier: 'staff-001', password: 'not-the-password-1' }, address: `${mark}10` });
      assert.equal(wrong.status, 401, wrong.text);
      v.clear();
      const step = await v.call('POST', '/api/auth/demo/admin', { body: {}, address: `${mark}11` });
      assert.deepEqual(step.data, { twoFactor: true, demoPass: true }, step.text);
      const typed = await v.call('POST', '/api/auth/2fa', { body: { code: '000000' }, address: `${mark}11` });
      assert.deepEqual([typed.status, typed.data.error], [401, 'wrong_code']);
      v.clear();
      await v.call('POST', '/api/auth/demo/admin', { body: {}, address: `${mark}11` });
      const passed = await v.call('POST', '/api/auth/2fa/demo-pass', { body: {}, address: `${mark}11` });
      assert.equal(passed.status, 200, passed.text);
      await call('POST', '/api/auth/demo/admin', { body: {}, address: '198.18.45.1' });
      assert.equal((await call('POST', '/api/auth/2fa/demo-pass', { body: {}, address: '198.18.45.1' })).status, 200);
      const reads = [
        await call('GET', '/api/admin/audit/search?limit=2000', { address: '198.18.45.1' }),
        await call('GET', '/api/admin/audit.csv', { address: '198.18.45.1' }),
        await call('GET', '/api/me/sign-ins', { address: '198.18.45.1' }),
        await call('GET', '/api/admin/overview', { address: '198.18.45.1' }),
        await call('GET', '/api/me/sessions', { address: '198.18.45.1' }),
      ];
      for (const r of reads) {
        assert.equal(r.status, 200, r.text.slice(0, 300));
        assert.ok(!r.text.includes(mark), `an address is shown: ${r.text.slice(0, 400)}`);
        assert.ok(!r.text.includes('Firefox'), `a device is shown: ${r.text.slice(0, 400)}`);
      }
      assert.ok(reads[2].data.signIns.length > 0, 'the sign-in history has rows');
      await sleep(300);
      const stored = filesUnder(tmp).filter((f) => fs.readFileSync(f, 'latin1').includes(mark));
      assert.deepEqual(stored.map((f) => path.relative(tmp, f)), [], 'no visitor address is stored in the demo data');
    });
  } finally {
    server.kill();
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function demoPublicFixChecks({ check, root }) {
  await lockChecks({ check, root });
  await twoStepChecks({ check, root });
  await guardChecks({ check, root });
  await signInStoreChecks({ check, root });
  await serverChecks({ check, root });
}

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.stack || err.message}`]);
    }
  };
  demoPublicFixChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { demoPublicFixChecks };
