'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hostWorld, setEnv, until, siteModeRoutes, ownerTry, OWNER_PW } = require('./site-host-fixes');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const copy = (x) => (x ? JSON.parse(JSON.stringify(x)) : x);

function slowDb(db) {
  return new Proxy(db, {
    get(target, key) {
      const value = target[key];
      if (key === 'findUserById') {
        return async (...args) => {
          await sleep(150);
          return copy(await value.apply(target, args));
        };
      }
      if (key === 'updateUser') {
        return async (...args) => {
          await sleep(150);
          return value.apply(target, args);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const BACKUP = ['KKKK-LLLL-MM', 'NNNN-PPPP-QQ', 'RRRR-SSSS-TT'];

async function ownerWithCodes(id = 'u-owner', studentId = 'owner') {
  const { hashPassword } = require('../../server/lib/password');
  const totp = require('../../server/lib/totp');
  const secret = totp.newSecret();
  const row = {
    id, studentId, email: `${studentId}@example.edu`, name: 'Owner', role: 'admin', active: true,
    passwordHash: await hashPassword(OWNER_PW),
    twoFactor: { enabled: true, secret: Buffer.from(secret).toString('base64'), lastStep: 0, backup: BACKUP.map(totp.hashBackupCode) },
  };
  return { row, secret, totp };
}

async function codeRaceChecks({ check, root }) {
  await check('site mode (K2-3): owner confirmations sent at the same moment on the demo use one backup code or one app code once only', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const { row, secret, totp } = await ownerWithCodes();
      fs.writeFileSync(w.real.json, JSON.stringify({ users: [row] }));
      await w.start();
      const { call } = siteModeRoutes(w);
      const same = await Promise.all(Array.from({ length: 5 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[0]), ip: `198.51.100.${i + 1}` })));
      assert.equal(same.filter((r) => r.status === 200).length, 1, `one backup code: ${same.map((r) => r.status)}`);
      const code = totp.codeAt(secret);
      const app = await Promise.all(Array.from({ length: 5 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, code), ip: `198.51.101.${i + 1}` })));
      assert.equal(app.filter((r) => r.status === 200).length, 1, `one app code: ${app.map((r) => r.status)}`);
      const saved = JSON.parse(fs.readFileSync(w.real.json, 'utf8')).users[0].twoFactor;
      assert.equal(saved.backup.length, BACKUP.length - 1);
      assert.ok(saved.lastStep > 0);
    });
  });

  await check('site mode (K2-3): on the real site an owner confirmation and a sign-in code sent at the same moment share one queue, so a code is used once even when the database answers slowly', async () => {
    const { codeCheckFor } = require('../../server/lib/second-step');
    await hostWorld(root, { mode: 'real' }, async (w) => {
      const { row, secret, totp } = await ownerWithCodes();
      fs.writeFileSync(w.real.json, JSON.stringify({ users: [row] }));
      w.wrapDb = slowDb;
      await w.start();
      const db = w.host.current().db;
      const { call } = siteModeRoutes(w, { mode: 'real' });
      const signIn = () => codeCheckFor(db).use({ id: row.id }, BACKUP[1]).then((r) => ({ status: r.used ? 200 : 401 }));
      const all = await Promise.all([
        ...Array.from({ length: 4 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[1]), ip: `198.51.102.${i + 1}` })),
        signIn(), signIn(),
      ]);
      assert.equal(all.filter((r) => r.status === 200).length, 1, `one backup code: ${all.map((r) => r.status)}`);
      const code = totp.codeAt(secret);
      const signInCode = () => codeCheckFor(db).use({ id: row.id }, code).then((r) => ({ status: r.used ? 200 : 401 }));
      const app = await Promise.all([
        ...Array.from({ length: 4 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, code), ip: `198.51.103.${i + 1}` })),
        signInCode(), signInCode(),
      ]);
      assert.equal(app.filter((r) => r.status === 200).length, 1, `one app code: ${app.map((r) => r.status)}`);
    });
  });

  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    await check('site mode (K2-3, postgres): owner confirmations sent at the same moment use one backup code or one app code once only, as on json', async () => {
      const { createDb } = require('../../server/db');
      const { createSiteHost } = require('../../server/lib/site-host');
      const { loadConfig } = require('../../server/lib/config');
      const sm = require('../../server/lib/site-mode');
      const database = { ...loadConfig().database, adapter: 'postgres' };
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-pg-'));
      const restore = setEnv({ SCX_PRIVATE_DIR: path.join(base, 'private'), SCX_SITE_MODE_LOCK: '', SCX_JOBS: '0' });
      const tag = crypto.randomBytes(4).toString('hex');
      const db = await createDb(database, { root });
      let host = null;
      let made = null;
      try {
        fs.mkdirSync(path.join(base, 'private'), { recursive: true });
        const { row, secret, totp } = await ownerWithCodes(`k2-${tag}`, `k2-owner-${tag}`);
        made = await db.createUser({ studentId: row.studentId, email: row.email, name: row.name, role: 'admin', passwordHash: row.passwordHash });
        await db.updateUser(made.id, { twoFactor: row.twoFactor });
        const envState = { dir: path.join(base, 'private'), file: path.join(base, 'private', 'secrets.env'), external: new Set(), fileValues: {} };
        const config = { root, app: { server: {} }, database };
        host = createSiteHost({ config, envState, log: { log() {}, warn() {}, error() {} }, open: async () => { throw new Error('not opened'); } });
        const { call } = siteModeRoutes({ host: { api: host.api, current: () => null }, config }, { db: null });
        const same = await Promise.all(Array.from({ length: 5 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry(row.studentId, OWNER_PW, BACKUP[0]), ip: `198.51.104.${i + 1}` })));
        const ok = (r) => r.status === 200 || r.code === 'demo_not_prepared';
        assert.equal(same.filter(ok).length, 1, `one backup code: ${same.map((r) => r.code || r.status)}`);
        const code = totp.codeAt(secret);
        const app = await Promise.all(Array.from({ length: 5 }, (_, i) => call('POST', '/api/site-mode', { body: ownerTry(row.studentId, OWNER_PW, code), ip: `198.51.105.${i + 1}` })));
        assert.equal(app.filter(ok).length, 1, `one app code: ${app.map((r) => r.code || r.status)}`);
        const fresh = await db.findUserById(made.id);
        assert.equal(fresh.twoFactor.backup.length, BACKUP.length - 1);
        assert.equal(sm.lockedMode(), '');
      } finally {
        if (host) await host.close().catch(() => {});
        if (made) await db.updateUser(made.id, { active: false, twoFactor: null }).catch(() => {});
        await db.close();
        restore();
        fs.rmSync(base, { recursive: true, force: true });
      }
    });
  }
}

async function demoHistoryChecks({ check }) {
  await check('site mode (K2-5): the demo history never stores a visitor address, so nothing shown to the shared admin can be matched against one', async () => {
    const sm = require('../../server/lib/site-mode');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-audit-'));
    const restore = setEnv({ SCX_PRIVATE_DIR: path.join(base, 'private'), SCX_DB_URL: undefined, SCX_DEMO_DB_URL: undefined });
    try {
      fs.mkdirSync(path.join(base, 'private', 'demo'), { recursive: true });
      const envState = { dir: path.join(base, 'private'), file: path.join(base, 'private', 'secrets.env'), external: new Set(), fileValues: {} };
      const ip = '203.0.113.42';
      const demo = sm.settingsFor('demo', { appConfig: { server: {}, site: {} }, envState });
      demo.audit({ action: 'login_failed', name: 'visitor', ip });
      demo.audit({ action: 'signed_in', name: 'visitor', by: 'u1', byName: 'Visitor', ip });
      const raw = fs.readFileSync(path.join(sm.demoDir(), 'admin-audit.log'), 'utf8');
      assert.ok(!raw.includes(ip), 'no address in the demo history file');
      for (const entry of demo.readAudit(10)) {
        assert.equal(entry.ip, undefined);
        for (const key of ['hash', 'prev', 'mac']) assert.equal(entry[key], undefined, `no ${key} shown on the demo`);
      }
      assert.equal(demo.verifyAudit().ok, true, 'the demo history chain stays whole');
      const real = sm.settingsFor('real', { appConfig: { server: {}, site: {} }, envState });
      real.audit({ action: 'login_failed', name: 'person', ip });
      const [line] = real.readAudit(1);
      assert.equal(line.ip, ip, 'the real history keeps addresses');
      assert.ok(line.hash, 'and its chain');
    } finally {
      restore();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

const ownerMark = (r) => ([].concat(r.headers['set-cookie'] || []).find((c) => /scholaryx_owner=/.test(c)) || '').split(';')[0];

async function ownerDeviceChecks({ check, root }) {
  await check('site mode (K2-6): confirming again on a proved browser replaces its mark, and one owner with many browsers cannot push out the browsers of another owner', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const { row } = await ownerWithCodes();
      fs.writeFileSync(w.real.json, JSON.stringify({ users: [row] }));
      await w.start();
      const { call } = siteModeRoutes(w);
      const first = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[0]), ip: '198.51.110.1' });
      assert.equal(first.status, 200, JSON.stringify(first));
      const old = ownerMark(first);
      const again = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[1]), ip: '198.51.110.1', cookie: old });
      assert.equal(again.status, 200, JSON.stringify(again));
      const devices = w.host.api.ownerDevice;
      assert.equal(devices.find(old.split('=')[1]), null, 'the replaced mark no longer counts');
      assert.ok(devices.find(ownerMark(again).split('=')[1]), 'the new mark counts');
      const other = devices.issue('u-other');
      for (let i = 0; i < 30; i++) devices.issue('u-owner');
      assert.ok(devices.find(other.token), 'the other owner keeps their browser');
    });
  });

  await check('site mode (K2-6): a browser mark of an account that lost the right to change the mode, or was turned off, no longer gets its own count of tries', async () => {
    for (const change of [{ role: 'student' }, { active: false }]) {
      await hostWorld(root, { mode: 'demo' }, async (w) => {
        const { row } = await ownerWithCodes();
        fs.writeFileSync(w.real.json, JSON.stringify({ users: [row] }));
        await w.start();
        const { call } = siteModeRoutes(w);
        const shared = '203.0.113.60';
        const first = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[0]), ip: shared });
        assert.equal(first.status, 200, JSON.stringify(first));
        const mark = ownerMark(first);
        const users = JSON.parse(fs.readFileSync(w.real.json, 'utf8')).users;
        Object.assign(users[0], change);
        fs.writeFileSync(w.real.json, JSON.stringify({ users }));
        for (let i = 0; i < 5; i++) await call('POST', '/api/site-mode', { body: ownerTry(`nobody-${i}`, 'wrong-password-123', '123456'), ip: shared });
        const after = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, BACKUP[1]), ip: shared, cookie: mark });
        assert.equal(after.status, 429, `${JSON.stringify(change)}: ${JSON.stringify(after)}`);
        assert.equal(w.host.api.ownerDevice.find(mark.split('=')[1]), null, 'the mark is forgotten');
      });
    }
  });
}

async function verifyChecks({ check }) {
  await check('site mode (K2-7): a document made on the demo is shown as a demo on the verify page whatever data set answers', async () => {
    const docgen = require('../../server/lib/docgen');
    const verify = require('../../server/api/verify');
    let before = null;
    try {
      before = docgen.engine();
    } catch {
      before = null;
    }
    const code = docgen.newCode();
    const record = (snapshot) => ({ code, title: { en: 'Letter' }, issuedAt: '2026-11-20T00:00:00.000Z', fingerprint: 'ff', revokedAt: null, snapshot: Buffer.from(JSON.stringify(snapshot)).toString('base64') });
    try {
      docgen.bind(docgen.createDocgen({ db: {}, access: {}, settings: { siteMode: 'real', get: () => ({}) } }));
      for (const [snapshot, demo] of [[{ subject: { name: 'Ann Lee', studentId: '64000001' }, demo: true }, true], [{ subject: { name: 'Ann Lee', studentId: '64000001' } }, false]]) {
        const routes = [];
        verify.register((m, p, h) => routes.push(h), { db: { getIssuedDocumentByCode: async () => record(snapshot) }, siteMode: 'real' });
        const out = await routes[0]({ params: { code } });
        if (demo) assert.deepEqual([out.valid, out.status, out.demo], [false, 'demo', true]);
        else assert.deepEqual([out.valid, out.status, out.demo], [true, 'valid', undefined]);
      }
    } finally {
      docgen.bind(before);
    }
  });
}

async function sessionChecks({ check }) {
  const { createSessionStore } = require('../../server/lib/session');
  await check('site mode (K2-8): the demo keeps a bound on all sessions together, dropping the least recently used, and sample-account sign-ins are saved in one go that closing still writes', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-sessions-'));
    const file = path.join(base, 'sessions.json');
    try {
      const store = createSessionStore({ ttlHours: 8, file, sharedAccount: (id) => id.startsWith('demo-'), maxTotal: 40 });
      const kept = store.create('u-made-0');
      for (let i = 1; i <= 10; i++) {
        for (let j = 0; j < 10; j++) store.create(`u-made-${i}`);
        store.touch(kept);
      }
      const total = Array.from({ length: 11 }, (_, i) => store.listUser(`u-made-${i}`).length).reduce((a, b) => a + b, 0);
      assert.ok(total <= 40, `sessions kept: ${total}`);
      assert.ok(store.get(kept), 'a session still in use is kept');
      const shared = Array.from({ length: 5 }, () => store.create('demo-student'));
      const saved = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).sessions || [] : []).filter((r) => r[1] === 'demo-student').length;
      assert.equal(saved(), 0, 'sample-account sign-ins wait for one write');
      store.close();
      assert.equal(saved(), 5, 'closing writes them');
      const again = createSessionStore({ ttlHours: 8, file, sharedAccount: (id) => id.startsWith('demo-') });
      try {
        assert.ok(shared.every((t) => again.get(t)), 'and they survive a restart');
      } finally {
        again.close();
      }
      const real = createSessionStore({ ttlHours: 8 });
      try {
        const many = Array.from({ length: 200 }, (_, i) => real.create(`u-${i}`));
        assert.ok(many.every((t) => real.get(t)), 'no bound on the real site');
      } finally {
        real.close();
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
  await check('site mode (K2-9): after a restart the visitor who used the site last is kept over an idle one when the bound is reached', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-order-'));
    const file = path.join(base, 'sessions.json');
    try {
      const now = Date.now();
      const hash = (t) => crypto.createHash('sha256').update(t).digest('base64url');
      const active = crypto.randomBytes(32).toString('base64url');
      const idle = crypto.randomBytes(32).toString('base64url');
      const rows = [
        [hash(active), 'demo-student', now + 6 * 3600e3, now - 60e3, '', now - 2 * 3600e3],
        [hash(idle), 'demo-student', now + 7 * 3600e3, now - 3600e3, '', now - 3600e3],
      ];
      fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: rows }));
      const store = createSessionStore({ ttlHours: 8, file, sharedAccount: (id) => id.startsWith('demo-'), maxShared: 2 });
      try {
        store.create('demo-student');
        assert.ok(store.get(active), 'the visitor using the site is kept');
        assert.equal(store.get(idle), null, 'the idle one went first');
      } finally {
        store.close();
      }
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
}

async function startStopChecks({ check, root }) {
  await check('site mode (K2-10): closing the server while it is still making the demo at start waits for that to stop and opens nothing afterwards', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-start-'));
    const fakeRoot = path.join(base, 'root');
    fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-a.js'), 'setTimeout(() => {}, 30000);');
    try {
      await hostWorld(fakeRoot, { mode: 'demo' }, async (w) => {
        fs.rmSync(path.join(w.demo.snapshot, 'manifest.json'));
        const starting = w.start().then(() => 'started', (err) => err.code || err.message);
        await sleep(800);
        const asked = Date.now();
        await w.host.close();
        assert.ok(Date.now() - asked < 8000, `closing took ${Date.now() - asked} ms`);
        const startDone = await Promise.race([starting, sleep(5000).then(() => 'still starting')]);
        assert.notEqual(startDone, 'still starting', 'the start ended with the close');
        await sleep(400);
        assert.equal(w.host.current(), null, `nothing is open after the close (${w.host.mode()})`);
        assert.equal(w.host.mode(), '', 'no data set was opened after the close');
      });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('site mode (K2-10): Ctrl+C or a stop signal during the start is handled, so a demo being made is stopped cleanly', async () => {
    const source = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    const main = source.slice(source.indexOf('async function main()'));
    const signal = main.indexOf("process.on('SIGINT'");
    const start = main.indexOf('await host.start()');
    assert.ok(signal > 0 && start > 0 && signal < start, 'the stop signals are heard before the start');
  });
}

async function halfResetChecks({ check, root }) {
  await check('site mode (K2-11): a demo reset that fails after it began emptying the demo does not serve the half-reset demo, and the demo opens again once the reset is made whole', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      await w.start();
      assert.ok(w.up('demo'));
      fs.writeFileSync(path.join(w.sm.demoDir(), 'made-in-demo.txt'), 'x');
      const files = path.join(w.demo.snapshot, 'files');
      fs.rmSync(files, { recursive: true, force: true });
      fs.writeFileSync(files, 'not a folder');
      const before = w.lines.length;
      w.host.api.requestReset('owner');
      await until('the failed reset', () => w.lines.slice(before).some((l) => /demo reset/.test(l)), 5000);
      const seen = [];
      for (let i = 0; i < 10; i++) {
        seen.push((await w.serve()).status);
        await sleep(60);
      }
      assert.ok(seen.every((s) => s === 503), `the half-reset demo is not served: ${seen}`);
      fs.rmSync(files, { force: true });
      fs.mkdirSync(files, { recursive: true });
      await until('the demo again', () => w.up('demo'), 8000);
      assert.equal((await w.serve()).status, 200);
      assert.equal(fs.existsSync(path.join(w.sm.demoDir(), 'made-in-demo.txt')), false, 'the demo is its starting copy');
    });
  });
}

async function ownerOracleChecks({ check, root }) {
  await check('site mode (K2-12): wrong tries from an address the owner signs in from answer the same way as tries on a name that is no owner, so the answers do not tell which names are owners', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const { row } = await ownerWithCodes();
      fs.writeFileSync(w.real.json, JSON.stringify({ users: [row] }));
      const known = '203.0.113.50';
      fs.writeFileSync(path.join(w.real.privateDir, 'login-locks.json'), JSON.stringify({ known: [[row.id, [[known, Date.now() - 60000]]]] }));
      await w.start();
      assert.equal(w.host.api.knownAddress(row.id, known), true);
      const { call } = siteModeRoutes(w);
      const tries = async (identifier, ip) => {
        const out = [];
        for (let i = 0; i < 6; i++) {
          const r = await call('POST', '/api/site-mode', { body: ownerTry(identifier, 'wrong-password-123', '123456'), ip });
          out.push(`${r.status}${r.retryAfter ? `:${r.retryAfter}` : ''}`);
        }
        return out;
      };
      const owner = await tries('owner', known);
      const nobody = await tries('nobody-at-all', '203.0.113.51');
      assert.deepEqual(owner.map((x) => x.split(':')[0]), nobody.map((x) => x.split(':')[0]), `owner ${owner} / nobody ${nobody}`);
      assert.equal(owner[4], nobody[4], 'the same wait on the fifth try');
    });
  });
}

async function cancelSwitchChecks({ check, root }) {
  await check('site mode (K2-13): a switch to the demo that is called back while the demo is being made opens the real data again without ever opening the demo or signing real users out', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-cancel-'));
    const fakeRoot = path.join(base, 'root');
    fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-a.js'), 'setTimeout(() => {}, 1500);');
    try {
      await hostWorld(fakeRoot, { mode: 'real' }, async (w) => {
        fs.rmSync(path.join(w.demo.snapshot, 'manifest.json'));
        await w.start();
        const sessions = path.join(w.real.privateDir, 'sessions.json');
        fs.writeFileSync(sessions, JSON.stringify({ version: 1, sessions: [] }));
        w.host.api.request('demo', 'owner');
        await until('the real data closed for the demo', () => w.closed.includes('real'), 8000);
        w.sm.writeState({ mode: 'real', changedAt: new Date().toISOString(), changedBy: 'npm run site-mode', via: 'cli' });
        await until('the real data again', () => w.up('real'), 10000);
        await sleep(400);
        assert.ok(!w.lines.some((l) => /now using the demo data set/.test(l)), w.lines.join(' | '));
        assert.ok(fs.existsSync(sessions), 'real users stay signed in');
        assert.ok(w.up('real'));
      });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('site mode (K2-13): asking for the demo again while a switch to it is already under way is refused instead of recorded twice', async () => {
    await hostWorld(root, { mode: 'real' }, async (w) => {
      await w.start();
      const routes = [];
      const audits = [];
      require('../../server/api/site-mode').register((method, p, handler) => routes.push({ method, p, handler }), {
        db: w.host.current().db, auth: { listSessions: () => [] }, config: w.config, settings: { audit: (e) => audits.push(e) },
        access: { require() {} }, siteHost: w.host.api, siteMode: 'real',
      });
      const admin = routes.find((r) => r.method === 'POST' && r.p === '/api/admin/site-mode');
      w.sm.writeState({ mode: 'demo', changedAt: new Date().toISOString(), changedBy: 'owner', via: 'web' });
      const out = await admin.handler({ req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: null, user: { id: 'u-owner', name: 'Owner', twoFactor: { enabled: true } }, body: { mode: 'demo', confirm: 'DEMO', password: 'x' } })
        .then(() => 'ok', (err) => err.code || err.message);
      assert.equal(out, 'already_in_mode');
    });
  });
}

async function dummyHashChecks({ check, root }) {
  await check('site mode (K2-14): the stand-in password for a name that is no account is made when the routes start, so the first such try costs no more than any other', async () => {
    const { freshSiteModeApi } = require('./site-host-fixes');
    const { hashPassword } = require('../../server/lib/password');
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      await w.start();
      let made = 0;
      const api = freshSiteModeApi({ hashPassword: (...args) => { made += 1; return hashPassword(...args); } });
      const { call } = siteModeRoutes(w, { api });
      const atStart = made;
      const r = await call('POST', '/api/site-mode', { body: ownerTry('nobody-here', 'wrong-password-123'), ip: '203.0.113.70' });
      assert.equal(r.status, 401);
      assert.equal(atStart, 1, 'made once when the routes start');
      assert.equal(made, 1, 'no password hashing during the first try');
    });
  });
}

async function siteHostK2Checks({ check, root }) {
  await codeRaceChecks({ check, root });
  await ownerDeviceChecks({ check, root });
  await verifyChecks({ check, root });
  await demoHistoryChecks({ check, root });
  await sessionChecks({ check, root });
  await startStopChecks({ check, root });
  await halfResetChecks({ check, root });
  await ownerOracleChecks({ check, root });
  await cancelSwitchChecks({ check, root });
  await dummyHashChecks({ check, root });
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
  siteHostK2Checks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { siteHostK2Checks, slowDb };
