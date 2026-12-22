'use strict';

const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const silent = { log() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setEnv(values) {
  const saved = Object.keys(values).map((k) => [k, process.env[k]]);
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

async function until(what, fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(25);
  }
  assert.fail(`timed out waiting for ${what}`);
}

async function hostWorld(root, { lock = '', mode = 'real', app = {}, options = {} } = {}, fn) {
  const sm = require('../../server/lib/site-mode');
  const { createSiteHost } = require('../../server/lib/site-host');
  const { createDb } = require('../../server/db');
  const { useCookieSpace } = require('../../server/lib/http');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-host-'));
  const restoreEnv = setEnv({
    SCX_PRIVATE_DIR: path.join(base, 'private'),
    SCX_UPLOAD_DIR: path.join(base, 'data', 'uploads'),
    SCX_SITE_DIR: path.join(base, 'data', 'site'),
    SCX_FORMS_DIR: path.join(base, 'data', 'files'),
    SCX_BACKUP_DIR: path.join(base, 'backups'),
    SCX_DB_URL: undefined,
    SCX_DEMO_DB_URL: undefined,
    SCX_SITE_MODE_LOCK: lock,
    SCX_JOBS: '0',
    ...Object.fromEntries([...sm.DERIVED_SECRETS].map((k) => [k, crypto.randomBytes(32).toString('base64url')])),
  });
  const hosts = [];
  try {
    const config = { root, app: { server: {}, ...app }, database: { adapter: 'json', json: { file: path.join(base, 'data', 'db.json') } } };
    const real = sm.paths('real', config);
    const demo = sm.paths('demo', config);
    for (const dir of [real.privateDir, demo.privateDir, path.dirname(demo.json)]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(real.json, '{"users":[]}');
    fs.mkdirSync(path.join(demo.snapshot, 'files'), { recursive: true });
    fs.writeFileSync(demo.json, '{"users":[]}');
    fs.writeFileSync(path.join(demo.snapshot, 'db.json'), '{"users":[]}');
    fs.writeFileSync(path.join(demo.snapshot, 'manifest.json'), JSON.stringify({ accounts: [], adapter: 'json', db: sm.dbIdentity('demo', config) }));
    sm.writeState({ mode });
    const envState = { dir: real.privateDir, file: path.join(real.privateDir, 'secrets.env'), external: new Set(), fileValues: {} };
    const w = { sm, config, real, demo, fail: {}, closed: [], lines: [], base };
    const line = (text) => w.lines.push(String(text));
    w.up = (which) => w.host.mode() === which && Boolean(w.host.current());
    w.start = async () => {
      w.host = createSiteHost({
        config,
        envState,
        log: { log: line, warn: line, error: line },
        watchMs: 40,
        retryMs: 120,
        ...options,
        open: async (which) => {
          const db = await createDb(sm.dbConfig(which, config.database), { root });
          if (w.fail[which]) {
            await db.close();
            throw new Error(`${which} does not open`);
          }
          const settings = sm.settingsFor(which, { appConfig: config.app, envState });
          const access = require('../../server/lib/access').createAccess(config.app);
          await access.reload(db);
          return {
            db: w.wrapDb ? w.wrapDb(db) : db,
            access,
            settings,
            flush() {},
            async handle(req, res) {
              res.writeHead(200);
              res.end();
            },
            async close() {
              w.closed.push(which);
              await db.close();
              return w.closeResult ? w.closeResult(which) : undefined;
            },
          };
        },
      });
      hosts.push(w.host);
      await w.host.start();
    };
    w.serve = async () => {
      const res = new EventEmitter();
      const headers = {};
      let status = 0;
      res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
      res.writeHead = (code, more = {}) => {
        status = code;
        for (const [k, v] of Object.entries(more)) headers[k.toLowerCase()] = v;
      };
      res.end = () => res.emit('close');
      await w.host.handle({ headers: {} }, res);
      return { status, headers };
    };
    try {
      await fn(w);
    } finally {
      for (const host of hosts) await host.close().catch(() => {});
    }
  } finally {
    useCookieSpace('');
    restoreEnv();
    fs.rmSync(base, { recursive: true, force: true });
  }
}

const OWNER_PW = 'Owner-real-pass-2026!x';

async function ownerRows() {
  const { hashPassword } = require('../../server/lib/password');
  const { hashBackupCode } = require('../../server/lib/totp');
  const passwordHash = await hashPassword(OWNER_PW);
  const backup = ['AAAA-BBBB-CC', 'DDDD-EEEE-FF', 'GGGG-HHHH-JJ'].map(hashBackupCode);
  return [
    { id: 'u-owner', studentId: 'owner', email: 'owner@example.edu', name: 'Owner', role: 'admin', active: true, passwordHash, twoFactor: { enabled: true, secret: 'sealed', backup } },
    { id: 'u-plain', studentId: 'plain', email: 'plain@example.edu', name: 'Plain', role: 'student', active: true, passwordHash },
  ];
}

function freshSiteModeApi(patch = {}) {
  const password = require('../../server/lib/password');
  const saved = { ...password };
  Object.assign(password, patch);
  const file = require.resolve('../../server/api/site-mode');
  delete require.cache[file];
  try {
    return require('../../server/api/site-mode');
  } finally {
    Object.assign(password, saved);
    delete require.cache[file];
  }
}

function siteModeRoutes(w, { api = freshSiteModeApi(), mode = 'demo', db = w.host.current() ? w.host.current().db : null } = {}) {
  const routes = [];
  const audits = [];
  api.register((method, p, handler) => routes.push({ method, p, handler }), {
    db,
    auth: { startSession() {}, listSessions: () => [] },
    config: w.config,
    settings: { audit: (e) => audits.push(e) },
    access: { require() {}, homePath: () => '/' },
    mail: null,
    siteHost: w.host.api,
    siteMode: mode,
  });
  const call = async (method, p, { body = {}, ip = '203.0.113.10', cookie = '' } = {}) => {
    const r = routes.find((x) => x.method === method && x.p === p);
    const headers = {};
    const res = { getHeader: (k) => headers[k.toLowerCase()], setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, statusCode: 200 };
    const req = { headers: cookie ? { cookie } : {}, socket: { remoteAddress: ip } };
    try {
      return { status: res.statusCode, data: await r.handler({ req, res, body, query: new URLSearchParams() }), headers };
    } catch (err) {
      return { status: err.status || 500, code: err.code || err.message, retryAfter: err.retryAfter, headers };
    }
  };
  return { call, audits };
}

const ownerTry = (identifier, password = OWNER_PW, code = 'AAAA-BBBB-CC', task = 'reset') => ({ task, identifier, password, code, confirm: task === 'real' ? 'REAL' : 'RESET' });

async function siteHostFixChecks({ check, root }) {
  await check('site mode (low): the answer while the data set switches carries the same security headers as every other answer', async () => {
    await hostWorld(root, { app: { server: { secureCookies: true } } }, async (w) => {
      await w.start();
      w.fail.demo = true;
      const closing = w.host.current();
      const realClose = closing.close;
      let seen = null;
      closing.close = async () => {
        seen = await w.serve();
        return realClose();
      };
      w.host.api.request('demo', 'owner');
      await until('the try', () => seen);
      assert.equal(seen.status, 503);
      assert.match(String(seen.headers['content-security-policy'] || ''), /default-src 'self'/);
      assert.equal(seen.headers['x-content-type-options'], 'nosniff');
      assert.equal(seen.headers['x-frame-options'], 'DENY');
      assert.match(String(seen.headers['strict-transport-security'] || ''), /max-age=/);
    });
  });

  await check('site mode (low): wrong passwords typed to confirm a change are counted per data set, so demo visitors cannot hold up the real account with the same id', async () => {
    const { createProof, useProofSet } = require('../../server/lib/proof');
    const [owner] = await ownerRows();
    const user = { ...owner, id: `u-k2-${crypto.randomBytes(4).toString('hex')}` };
    const demoDb = {};
    const realDb = {};
    useProofSet(demoDb, 'demo');
    useProofSet(realDb, 'real');
    const proofOf = (db) => createProof({ db, auth: { listSessions: () => [] }, audit() {} });
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push(await proofOf(demoDb).prove({}, user, { password: 'wrong-password-1' }).then(() => 'ok', (err) => err.code));
    assert.equal(codes[codes.length - 1], 'too_many_attempts', 'the demo count still stops guessing');
    assert.equal(await proofOf(realDb).prove({}, user, { password: 'wrong-password-1' }).then(() => 'ok', (err) => err.code), 'wrong_password', 'the real set has its own count');
    assert.equal(await proofOf(realDb).prove({}, user, { password: OWNER_PW }).then(() => 'ok', (err) => err.code), 'ok');
  });

  await check('site mode (M6): the public mode question does its file and folder checks at most once a second however often it is asked, and wrong tries at the same moment never pass the limit', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      fs.writeFileSync(w.real.json, JSON.stringify({ users: await ownerRows() }));
      await w.start();
      const { verifyPassword } = require('../../server/lib/password');
      let checked = 0;
      const { call } = siteModeRoutes(w, { api: freshSiteModeApi({ verifyPassword: (...args) => { checked += 1; return verifyPassword(...args); } }) });
      const counted = { demoAvailable: 0, manifestOf: 0, readState: 0 };
      const saved = {};
      for (const name of Object.keys(counted)) {
        saved[name] = w.sm[name];
        w.sm[name] = (...args) => {
          counted[name] += 1;
          return saved[name](...args);
        };
      }
      try {
        const answers = await Promise.all(Array.from({ length: 60 }, () => call('GET', '/api/site-mode')));
        assert.ok(answers.every((r) => r.status === 200 && r.data.mode === 'demo' && r.data.demoPrepared === true), JSON.stringify(answers[0]));
      } finally {
        Object.assign(w.sm, saved);
      }
      assert.ok(Object.values(counted).every((n) => n <= 1), JSON.stringify(counted));
      const tries = await Promise.all(Array.from({ length: 12 }, () => call('POST', '/api/site-mode', { body: ownerTry('owner', 'wrong-password-123'), ip: '198.51.100.7' })));
      assert.equal(checked, 5, `password checks: ${tries.map((r) => r.status).join(',')}`);
      assert.ok(tries.every((r) => r.status === 401 || r.status === 429));
    });
  });

  await check('site mode (G1c): a demo the site is locked to that failed is tried again later on its own, without a restart and without ever opening the real data', async () => {
    await hostWorld(root, { lock: 'demo', options: { lockedRetryMs: 900 } }, async (w) => {
      w.fail.demo = true;
      await w.start();
      await sleep(400);
      assert.ok(!w.host.current());
      assert.equal((await w.serve()).status, 503);
      assert.deepEqual(w.closed, [], 'the real data was never opened');
      w.fail.demo = false;
      await until('the demo without a restart', () => w.up('demo'), 5000);
      assert.equal((await w.serve()).status, 200);
    });
  });

  await check('site mode (G1b): someone on the owner address who uses up the tries does not keep the owner out on a browser the owner already proved, and guessing stays limited', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      fs.writeFileSync(w.real.json, JSON.stringify({ users: await ownerRows() }));
      await w.start();
      const { call } = siteModeRoutes(w);
      const shared = '203.0.113.50';
      const first = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, 'AAAA-BBBB-CC'), ip: shared });
      assert.equal(first.status, 200, JSON.stringify(first));
      const set = [].concat(first.headers['set-cookie'] || []).find((c) => /scholaryx_owner=/.test(c)) || '';
      assert.match(set, /HttpOnly/, 'the proven browser gets its own count');
      const device = set.split(';')[0];
      for (let i = 0; i < 8; i++) await call('POST', '/api/site-mode', { body: ownerTry('owner', 'wrong-password-123', '123456'), ip: shared });
      const stranger = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, 'DDDD-EEEE-FF'), ip: shared });
      assert.equal(stranger.status, 429, 'without the proven browser the address stays limited');
      const forged = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, 'DDDD-EEEE-FF'), ip: shared, cookie: 'scholaryx_owner=made-up-value-made-up-value-made-up-value' });
      assert.equal(forged.status, 429, 'a made-up browser mark counts nothing');
      const owner = await call('POST', '/api/site-mode', { body: ownerTry('owner', OWNER_PW, 'DDDD-EEEE-FF'), ip: shared, cookie: device });
      assert.equal(owner.status, 200, `the owner on the proven browser gets in: ${JSON.stringify(owner)}`);
      const guesses = [];
      for (let i = 0; i < 8; i++) guesses.push((await call('POST', '/api/site-mode', { body: ownerTry('owner', 'wrong-password-123', '123456'), ip: shared, cookie: device })).status);
      assert.ok(guesses.filter((s) => s === 401).length <= 5 && guesses.slice(-2).every((s) => s === 429), `the proven browser is limited too: ${guesses}`);
    });
  });

  await check('site mode (G1a): the owner page explains backup codes and the own count of a confirmed browser, in Thai and English', async () => {
    const view = fs.readFileSync(path.join(root, 'views', 'site-mode.html'), 'utf8');
    assert.match(view, /data-i18n="s4\.siteModeBackupNote"/);
    for (const lang of ['th', 'en']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      assert.ok(String(dict['s4.siteModeBackupNote'] || '').length > 40, lang);
    }
  });

  await check('site mode (M5): visitors of a shared demo account do not sign each other out, the least recently used one goes first when the bound is reached, and other accounts keep their limit of 10', async () => {
    const { createSessionStore } = require('../../server/lib/session');
    const store = createSessionStore({ ttlHours: 8, sharedAccount: (id) => id.startsWith('demo-'), maxShared: 30, maxSharedTotal: 40 });
    try {
      const first = store.create('demo-student');
      const many = Array.from({ length: 25 }, () => store.create('demo-student'));
      assert.ok(store.get(first), 'the first visitor is still signed in after 25 more');
      store.touch(first);
      const more = Array.from({ length: 10 }, () => store.create('demo-student'));
      assert.ok(store.get(first), 'a visitor still using the site is kept');
      assert.equal(store.get(many[0]), null, 'the least recently used one went first');
      assert.equal(store.listUser('demo-student').length, 30);
      Array.from({ length: 15 }, () => store.create('demo-teacher'));
      assert.ok(store.listUser('demo-student').length + store.listUser('demo-teacher').length <= 40, 'all shared accounts together stay bounded');
      assert.ok(store.get(more[more.length - 1]));
      const own = Array.from({ length: 11 }, () => store.create('u-real'));
      assert.equal(store.get(own[0]), null, 'a normal account still keeps at most 10');
      assert.equal(store.listUser('u-real').length, 10);
    } finally {
      store.close();
    }
  });

  await check('site mode (P8): on the demo, the shared admin cannot export the accounts and nobody sees the addresses, devices or sign-ins; the real site is unchanged', async () => {
    const sm = require('../../server/lib/site-mode');
    const { createDemoGuard } = require('../../server/lib/demo-guard');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-p8-'));
    const restore = setEnv({ SCX_PRIVATE_DIR: path.join(base, 'private'), SCX_DB_URL: undefined, SCX_DEMO_DB_URL: undefined });
    try {
      const access = { role: () => true, grantsAdmin: () => false, holdsAdminRights: () => false };
      const guard = createDemoGuard({ access, protectedIds: ['u-demo-admin', 'u-demo-student'], uploadBytes: 1000, quotaBytes: 10 ** 9 });
      const codeOf = (fn) => {
        try {
          fn();
          return 'ok';
        } catch (err) {
          return err.code;
        }
      };
      assert.equal(codeOf(() => guard.lockedRoute('GET', '/api/admin/users.csv')), 'demo_locked', 'no account export on the demo');
      const envState = { dir: path.join(base, 'private'), file: path.join(base, 'private', 'secrets.env'), external: new Set(), fileValues: {} };
      fs.mkdirSync(path.join(base, 'private', 'demo'), { recursive: true });
      for (const mode of ['real', 'demo']) {
        const settings = sm.settingsFor(mode, { appConfig: { server: {}, site: {} }, envState });
        settings.audit({ action: 'signed_in', name: 'visitor', by: 'u1', byName: 'Visitor', ip: '198.51.100.23' });
        const [entry] = settings.readAudit(5);
        assert.equal(entry.action, 'signed_in');
        if (mode === 'demo') assert.equal(entry.ip, undefined, 'no visitor address in the demo history');
        else assert.equal(entry.ip, '198.51.100.23', 'the real history keeps addresses');
      }
      const signIns = require('../../server/api/sign-ins');
      const rows = [{ at: '2026-11-20T01:00:00.000Z', ok: true, reason: '', method: 'password', ip: '198.51.100.23', device: 'Chrome · Windows' }];
      const db = { listSignIns: async (id, { ok }) => (ok ? rows : []), signInMonths: async () => ['2026-11'] };
      for (const mode of ['real', 'demo']) {
        const routes = [];
        signIns.register((m, p, h) => routes.push({ m, p, h }), { db, settings: { privateDir: '' }, signIns: { prune() {} }, jobs: { has: () => true, every() {} }, siteMode: mode });
        const out = await routes.find((r) => r.p === '/api/me/sign-ins').h({ user: { id: 'u-demo-student' }, query: new URLSearchParams() });
        if (mode === 'demo') assert.deepEqual([out.signIns[0].ip, out.signIns[0].device], ['', ''], 'the demo hides where and how visitors signed in');
        else assert.deepEqual([out.signIns[0].ip, out.signIns[0].device], ['198.51.100.23', 'Chrome · Windows']);
      }
      const accountApi = require('../../server/api/account');
      const list = [{ id: 'a', device: 'Firefox · Linux', current: false }, { id: 'b', device: 'Chrome · Windows', current: true }];
      for (const [demoGuard, user, want] of [[guard, { id: 'u-demo-student' }, ['b']], [guard, { id: 'u-made-here' }, ['a', 'b']], [null, { id: 'u-demo-student' }, ['a', 'b']]]) {
        const routes = [];
        accountApi.register((m, p, h) => routes.push({ m, p, h }), { db: {}, auth: { listSessions: () => list }, settings: { audit() {} }, demoGuard });
        const out = await routes.find((r) => r.m === 'GET' && r.p === '/api/me/sessions').h({ req: {}, user });
        assert.deepEqual(out.sessions.map((x) => x.id), want, `${user.id} ${demoGuard ? 'demo' : 'real'}`);
      }
    } finally {
      restore();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('site mode (M9): a document made on the demo site carries a DEMO mark on every page and the verify page says it is a demo, not a real document; real documents are unchanged', async () => {
    const docgen = require('../../server/lib/docgen');
    const textOf = (page) => page.filter((it) => it.t === 'text').map((it) => it.glyphs.map((g) => g.text || '').join('')).join(' ');
    const snapshot = { blocks: [{ type: 'paragraph', text: 'Certificate body' }], page: {}, title: { en: 'Letter' }, lang: 'en', code: 'ABCD-EFGH-JKLM', issuedAt: '2026-11-20T00:00:00.000Z', verifyUrl: '' };
    for (const mode of ['real', 'demo']) {
      const engine = docgen.createDocgen({ db: {}, access: {}, settings: { siteMode: mode, get: () => ({}) } });
      const { pdf, layout } = await engine.render({ ...snapshot });
      assert.ok(Buffer.isBuffer(pdf) && pdf.length > 1000);
      for (const page of layout.pages) {
        const text = textOf(page);
        if (mode === 'demo') {
          assert.match(text, /DEMO/, 'every demo page is marked');
          assert.ok(page.some((it) => it.t === 'text' && it.gray > 0), 'the mark is drawn in grey');
        } else assert.doesNotMatch(text, /DEMO/);
      }
    }
    const verify = require('../../server/api/verify');
    const file = { id: '0123456789abcdef0123', kind: 'issued', requestId: 'r1', name: 'letter.pdf', createdAt: '2026-11-20T00:00:00.000Z', sha256: 'aa', size: 10 };
    const db = {
      getFile: async () => file,
      getRequestById: async () => ({ status: 'approved', item: { title: { en: 'Letter' } }, reference: 'R-1', student: { name: 'Ann Lee', studentId: '64000001' }, history: [], updatedAt: file.createdAt }),
    };
    for (const mode of ['real', 'demo']) {
      const routes = [];
      verify.register((m, p, h) => routes.push(h), { db, siteMode: mode });
      const out = await routes[0]({ params: { code: file.id } });
      if (mode === 'demo') assert.deepEqual([out.valid, out.status, out.demo], [false, 'demo', true]);
      else assert.deepEqual([out.valid, out.demo], [true, undefined]);
    }
    for (const lang of ['th', 'en']) {
      const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
      assert.ok(dict['verify.demo'] && dict['verify.demoHelp'], lang);
    }
  });

  await check('site mode (M8): making the demo runs its scripts without stopping the server from answering, a stop in the middle ends the script and keeps no starting copy, and the next try makes it cleanly', async () => {
    const dr = require('../../server/lib/demo-reset');
    const sm = require('../../server/lib/site-mode');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-m8-'));
    const fakeRoot = path.join(base, 'root');
    fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
    const slowFile = path.join(base, 'slow');
    fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-a.js'), "const ms = Number(require('fs').existsSync(process.env.K2_SLOW_FILE || '') ? require('fs').readFileSync(process.env.K2_SLOW_FILE, 'utf8') : 0); setTimeout(() => {}, ms);");
    const restore = setEnv({
      SCX_PRIVATE_DIR: path.join(base, 'private'),
      SCX_UPLOAD_DIR: path.join(base, 'data', 'uploads'),
      SCX_SITE_DIR: path.join(base, 'data', 'site'),
      SCX_FORMS_DIR: path.join(base, 'data', 'files'),
      SCX_BACKUP_DIR: path.join(base, 'backups'),
      SCX_DB_URL: undefined,
      SCX_DEMO_DB_URL: undefined,
      SCX_SITE_MODE_LOCK: undefined,
      K2_SLOW_FILE: slowFile,
    });
    const config = { root: fakeRoot, app: {}, database: { adapter: 'json', json: { file: path.join(base, 'data', 'db.json') } } };
    try {
      fs.writeFileSync(slowFile, '1500');
      let ticks = 0;
      const timer = setInterval(() => { ticks += 1; }, 50);
      try {
        assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: true });
      } finally {
        clearInterval(timer);
      }
      assert.ok(ticks >= 15, `the server kept answering while the script ran (${ticks} ticks)`);
      assert.ok(sm.manifestOf());
      fs.rmSync(path.join(sm.demoDir(), 'snapshot'), { recursive: true, force: true });
      fs.writeFileSync(slowFile, '30000');
      const stop = new AbortController();
      const started = Date.now();
      const made = dr.prepareDemo(config, { log: silent, signal: stop.signal }).then(() => 'made', (err) => err.code || err.message);
      await sleep(600);
      stop.abort();
      assert.equal(await made, 'stopping');
      assert.ok(Date.now() - started < 8000, 'the running script was ended');
      assert.equal(sm.manifestOf(), null, 'no starting copy after a stop');
      fs.writeFileSync(slowFile, '0');
      assert.deepEqual(await dr.prepareDemo(config, { log: silent }), { created: true });
      const halted = new AbortController();
      halted.abort();
      fs.writeFileSync(path.join(sm.demoDir(), 'made-in-demo.txt'), 'x');
      assert.equal(await dr.restoreDemo(config, { log: silent, signal: halted.signal }).then(() => 'ok', (err) => err.code), 'stopping', 'a reset asked to stop before it starts changes nothing');
      assert.ok(fs.existsSync(path.join(sm.demoDir(), 'made-in-demo.txt')));
      await dr.restoreDemo(config, { log: silent });
      assert.equal(fs.existsSync(path.join(sm.demoDir(), 'made-in-demo.txt')), false);
    } finally {
      restore();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('site mode (M8): closing the server while the demo is being made waits for it to stop cleanly, and requests were answered at once meanwhile', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-k2-m8h-'));
    const fakeRoot = path.join(base, 'root');
    fs.mkdirSync(path.join(fakeRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, 'scripts', 'demo-a.js'), 'setTimeout(() => {}, 30000);');
    try {
      await hostWorld(fakeRoot, {}, async (w) => {
        fs.rmSync(path.join(w.demo.snapshot, 'manifest.json'));
        await w.start();
        w.host.api.request('demo', 'owner');
        await until('the demo script', () => fs.existsSync(path.join(w.sm.demoDir(), 'settings.json')) || w.lines.some((l) => /demo/.test(l)), 3000).catch(() => {});
        await sleep(500);
        const asked = Date.now();
        const answer = await w.serve();
        assert.ok([200, 503].includes(answer.status) && Date.now() - asked < 300, `answered at once while the demo is made: ${answer.status} after ${Date.now() - asked} ms`);
        const started = Date.now();
        await w.host.close();
        assert.ok(Date.now() - started < 8000, `closing waited ${Date.now() - started} ms`);
        assert.equal(w.sm.manifestOf(), null, 'no half-made starting copy');
      });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  await check('site mode (low): a name that is no account costs the same password work as a real one, so the time taken does not tell which names exist', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      fs.writeFileSync(w.real.json, JSON.stringify({ users: await ownerRows() }));
      await w.start();
      const { verifyPassword } = require('../../server/lib/password');
      let checked = 0;
      const api = freshSiteModeApi({ verifyPassword: (...args) => { checked += 1; return verifyPassword(...args); } });
      const { call } = siteModeRoutes(w, { api });
      for (const [who, ip] of [['owner', '203.0.113.1'], ['nobody-here', '203.0.113.2'], ['plain', '203.0.113.3']]) {
        checked = 0;
        const r = await call('POST', '/api/site-mode', { body: ownerTry(who, 'wrong-password-123'), ip });
        assert.equal(r.status, 401, who);
        assert.equal(checked, 1, `${who}: one password check`);
      }
    });
  });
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
  siteHostFixChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { siteHostFixChecks, hostWorld, until, silent, setEnv, ownerRows, freshSiteModeApi, siteModeRoutes, ownerTry, OWNER_PW };
