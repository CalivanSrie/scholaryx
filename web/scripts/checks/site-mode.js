'use strict';

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { testPort, waitForServer } = require('../lib/ports');
const { SAMPLE_SEED, useSampleConfig } = require('../lib/fixtures');
const { ROUTES } = require('./fuzz-routes');
const { isAdmissionsApi } = require('../../server/lib/admissions');
const { siteHostChecks, until } = require('./site-mode-host');
const { demoResetFixChecks } = require('./demo-reset-fixes');
const { siteHostFixChecks } = require('./site-host-fixes');
const { demoResetK1Checks } = require('./demo-reset-k1');
const { demoResetStartChecks } = require('./demo-reset-start');
const { demoResetHourChecks } = require('./demo-reset-hour');
const { siteHostK2Checks } = require('./site-host-k2');
const { siteHostKf2Checks } = require('./site-host-kf2');
const { siteHostKf3Checks } = require('./site-host-kf3');
const { siteHostKf4Checks } = require('./site-host-kf4');

const ENV_NAMES = ['SCX_PRIVATE_DIR', 'SCX_UPLOAD_DIR', 'SCX_SITE_DIR', 'SCX_FORMS_DIR', 'SCX_BACKUP_DIR', 'SCX_DB_URL', 'SCX_DEMO_DB_URL', 'SCX_SITE_MODE_LOCK', 'SCX_DEMO_EMAIL_DOMAIN'];
const CONTROL = new Set(['site-mode.json', 'site-mode.server', 'site-mode-locks.json']);
const OWNER_PW = 'Owner-real-pass-2026!x';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oldPage = (title) => ({ slug: '7', title, body: '<p>ดูรายละเอียดที่ <a href="https://example.ac.th/apply">หน้ารับสมัคร</a></p>', published: true, createdAt: '2026-01-07T00:00:00.000Z', updatedAt: '2026-01-07T00:00:00.000Z' });
const writeOldPage = (site, title) => {
  fs.mkdirSync(path.join(site, 'pages'), { recursive: true });
  fs.writeFileSync(path.join(site, 'pages', '7.json'), JSON.stringify(oldPage(title)));
};
const readPage = (site) => JSON.parse(fs.readFileSync(path.join(site, 'pages', '7.json'), 'utf8'));
const movedPage = (title) => ({ ...oldPage(title), title: { th: title }, body: { th: oldPage(title).body } });

function withEnv(values, fn) {
  const saved = Object.fromEntries(ENV_NAMES.map((k) => [k, process.env[k]]));
  for (const k of ENV_NAMES) delete process.env[k];
  Object.assign(process.env, values);
  const restore = () => {
    for (const k of ENV_NAMES) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function codeOf(fn) {
  try {
    fn();
    return 'ok';
  } catch (err) {
    return err.code || err.message;
  }
}

function fingerprint(target, { skip = () => false } = {}) {
  const out = {};
  const walk = (p, rel) => {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) {
        const r = rel ? `${rel}/${name}` : name;
        if (!skip(r)) walk(path.join(p, name), r);
      }
    } else if (st.isFile()) {
      out[rel || path.basename(p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(target, '');
  return out;
}

function tempDirs(base) {
  const d = {
    base,
    private: path.join(base, 'private'),
    uploads: path.join(base, 'data', 'uploads'),
    site: path.join(base, 'data', 'site'),
    forms: path.join(base, 'data', 'files'),
    backups: path.join(base, 'backups'),
    json: path.join(base, 'data', 'db.json'),
  };
  d.env = { SCX_PRIVATE_DIR: d.private, SCX_UPLOAD_DIR: d.uploads, SCX_SITE_DIR: d.site, SCX_FORMS_DIR: d.forms, SCX_BACKUP_DIR: d.backups };
  return d;
}

async function unitChecks({ check, root }) {
  const sm = require('../../server/lib/site-mode');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sitemode-unit-'));
  const d = tempDirs(tmp);
  const jsonConfig = { root, database: { adapter: 'json', json: { file: d.json } } };
  const pgConfig = { root, database: { adapter: 'postgres', postgres: {} } };

  await check('site mode: no folder, file or database of the demo data set is shared with the real one', async () => {
    withEnv(d.env, () => {
      const real = sm.stores('real', jsonConfig);
      const demo = sm.stores('demo', jsonConfig);
      for (const a of real) for (const b of demo) assert.equal(sm.overlaps(a, b), false, `${a} and ${b}`);
      assert.equal(sm.assertSeparate(jsonConfig), true);
      assert.notEqual(sm.dbIdentity('real', jsonConfig), sm.dbIdentity('demo', jsonConfig));
      assert.equal(sm.paths('demo', jsonConfig).json, path.join(tmp, 'data', 'demo', 'db.json'));
      assert.equal(sm.paths('demo', jsonConfig).privateDir, path.join(d.private, 'demo'));
    });
    withEnv({ ...d.env, SCX_DB_URL: 'postgres://u:p@db.example:5432/scholaryx' }, () => {
      assert.match(sm.demoDbUrl(pgConfig.database), /\/scholaryx_demo$/);
      assert.equal(sm.dbIdentity('real', pgConfig), 'postgres:db.example:5432/scholaryx');
      assert.equal(sm.dbIdentity('demo', pgConfig), 'postgres:db.example:5432/scholaryx_demo');
      assert.equal(sm.dbConfig('demo', pgConfig.database).postgres.url, 'postgres://u:p@db.example:5432/scholaryx_demo');
      assert.equal(sm.assertSeparate(pgConfig), true);
    });
    withEnv({ ...d.env, SCX_DB_URL: 'postgres://u:p@db.example/scholaryx', SCX_DEMO_DB_URL: 'postgres://u:p@db.example/scholaryx' }, () => {
      assert.equal(codeOf(() => sm.dbConfig('demo', pgConfig.database)), 'demo_db_name');
    });
    withEnv({ ...d.env, SCX_DB_URL: 'postgres://u:p@db.example/scholaryx_demo', SCX_DEMO_DB_URL: 'postgres://u:p@db.example:5432/scholaryx_demo' }, () => {
      assert.equal(codeOf(() => sm.dbConfig('demo', pgConfig.database)), 'demo_db_same');
    });
    withEnv({ ...d.env, SCX_DB_URL: 'postgres://u:p@db.example/scholaryx', SCX_DEMO_DB_URL: 'postgres://u:p@other.example/sandbox_demo' }, () => {
      assert.equal(sm.dbIdentity('demo', pgConfig), 'postgres:other.example:5432/sandbox_demo');
    });
    withEnv(d.env, () => assert.equal(sm.demoAvailable(pgConfig).reason, 'demo_db_missing'));
    withEnv({ ...d.env, SCX_UPLOAD_DIR: path.join(d.private, 'demo', 'uploads') }, () => {
      assert.equal(sm.demoAvailable(jsonConfig).reason, 'demo_overlaps_real', 'real uploads inside the demo folder');
    });
    withEnv(d.env, () => {
      const inside = { root, database: { adapter: 'json', json: { file: path.join(d.private, 'demo', 'db.json') } } };
      assert.equal(sm.demoAvailable(inside).reason, 'demo_overlaps_real', 'real json file where the demo one goes');
    });
  });

  await check('site mode: the real data set is exactly what the site used before (same folders, database settings and environment)', async () => {
    const { privateDirFor } = require('../../server/lib/settings');
    const { siteDirFor } = require('../../server/lib/landing');
    const { formsDirFor } = require('../../server/lib/uploads');
    const { backupDirFor } = require('../../server/lib/org-migrate');
    withEnv(d.env, () => {
      const p = sm.paths('real', jsonConfig);
      assert.equal(p.privateDir, privateDirFor(root));
      assert.equal(p.uploads, path.resolve(d.uploads));
      assert.equal(p.site, siteDirFor(root));
      assert.equal(p.forms, formsDirFor(root));
      assert.equal(p.backups, backupDirFor(root));
      assert.equal(p.json, path.resolve(d.json));
      assert.equal(sm.dbConfig('real', jsonConfig.database), jsonConfig.database, 'the same object, untouched');
      assert.equal(sm.envFor('real'), process.env);
      assert.equal(sm.current(), 'real', 'no site-mode.json: real');
    });
    withEnv({ ...d.env, SCX_SITE_MODE_LOCK: 'demo' }, () => assert.equal(sm.current(), 'demo'));
    withEnv({ ...d.env, SCX_SITE_MODE_LOCK: 'nonsense' }, () => assert.equal(sm.current(), 'real'));
  });

  await check('site mode: the demo turns off outside services, hides their keys and uses its own derived keys', async () => {
    withEnv(d.env, () => {
      process.env.SCX_FILES_KEY_BEFORE = process.env.SCX_FILES_KEY || '';
      const savedKey = process.env.SCX_FILES_KEY;
      const savedAi = process.env.SCX_ANTHROPIC_API_KEY;
      process.env.SCX_FILES_KEY = 'real-files-key';
      process.env.SCX_ANTHROPIC_API_KEY = 'sk-test';
      try {
        const env = sm.envFor('demo');
        for (const key of ['sso', 'translator']) assert.ok(env.SCX_FEATURES_OFF.split(',').includes(key), key);
        assert.equal(env.SCX_TURNSTILE_SECRET_KEY, '');
        assert.ok(Number(env.SCX_MAIL_MAX_PER_HOUR) <= 20);
        assert.equal(sm.demoSecret('SCX_ANTHROPIC_API_KEY'), '');
        assert.ok(sm.demoSecret('SCX_FILES_KEY') && sm.demoSecret('SCX_FILES_KEY') !== 'real-files-key');
      } finally {
        if (savedKey === undefined) delete process.env.SCX_FILES_KEY;
        else process.env.SCX_FILES_KEY = savedKey;
        if (savedAi === undefined) delete process.env.SCX_ANTHROPIC_API_KEY;
        else process.env.SCX_ANTHROPIC_API_KEY = savedAi;
        delete process.env.SCX_FILES_KEY_BEFORE;
      }
    });
  });

  await check('site mode: demo email goes only to the demo domain (none without one) and the rest is counted, not sent', async () => {
    const { createMailer } = require('../../server/lib/mailer');
    const env = { SCX_SMTP_URL: 'smtp://user:pw@127.0.0.1:9', SCX_MAIL_FROM: 'noreply@example.org' };
    assert.equal(createMailer(env, { onlyDomain: '' }).enabled, false, 'no demo domain: no email at all');
    const mailer = createMailer(env, { onlyDomain: 'demo.example' });
    assert.equal(mailer.enabled, true);
    await mailer.sendNow({ to: 'someone@real.example', subject: 's', text: 't' });
    await mailer.sendNow({ to: 'other@gmail.com', subject: 's', text: 't' });
    assert.equal(mailer.held(), 2);
    assert.equal(createMailer(env).held(), 0, 'the real site sends as before');
  });

  await check('site mode: only the top admin role gets system.mode; no role editor can give it', async () => {
    const P = require('../../server/lib/permissions');
    const admin = P.defaultRoles({}).find((r) => r.id === 'admin');
    assert.ok(admin.permissions.includes('system.mode'));
    for (const r of P.defaultRoles({}).filter((x) => x.id !== 'admin')) assert.ok(!r.permissions.includes('system.mode'), r.id);
    assert.deepEqual(P.cleanPermissions(['system.mode', 'requests.own']), ['requests.own']);
  });

  await check('site mode: the nightly reset is due once a day from 03:00 Bangkok time', async () => {
    const at = (iso) => Date.parse(iso);
    assert.equal(sm.nightlyDue({ demoResetOn: '' }, at('2026-11-21T19:59:00Z')), false, '02:59 in Bangkok');
    assert.equal(sm.nightlyDue({ demoResetOn: '' }, at('2026-11-21T20:00:00Z')), true, '03:00 in Bangkok');
    assert.equal(sm.nightlyDue({ demoResetOn: '2026-11-22' }, at('2026-11-21T23:00:00Z')), false, 'already reset that day');
    assert.equal(sm.nightlyDue({ demoResetOn: '2026-11-22' }, at('2026-11-22T20:30:00Z')), true, 'the next night');
  });

  await check('site mode: the demo guard locks the listed areas for every demo account, and the sample accounts themselves', async () => {
    const { createDemoGuard } = require('../../server/lib/demo-guard');
    const access = { role: (id) => ['admin', 'student', 'super'].includes(id), grantsAdmin: (id) => id === 'admin' || id === 'super', holdsAdminRights: (u) => u.role === 'admin' };
    const g = createDemoGuard({ access, protectedIds: ['u-admin', 'u-student'], quickTry: ['student'], uploadBytes: 1000, quotaBytes: 10 ** 9, dirs: [] });
    const err = (fn) => {
      try {
        fn();
        return 'ok';
      } catch (e) {
        return `${e.status} ${e.code}`;
      }
    };
    for (const [m, p] of [['POST', '/api/admin/settings'], ['GET', '/api/admin/secrets'], ['POST', '/api/admin/features'], ['POST', '/api/admin/languages'], ['POST', '/api/admin/roles'], ['DELETE', '/api/admin/roles/x'],
      ['POST', '/api/admin/landing'], ['POST', '/api/site/pages'], ['POST', '/api/staff/categories/general'], ['POST', '/api/admin/translate/save'], ['POST', '/api/staff/announcements'], ['POST', '/api/admin/site-mode'], ['POST', '/api/auth/forgot'], ['POST', '/api/imports/accounts/commit']]) {
      assert.equal(err(() => g.lockedRoute(m, p)), '403 demo_locked', `${m} ${p}`);
    }
    for (const [m, p] of [['GET', '/api/admin/users'], ['GET', '/api/site-mode'], ['POST', '/api/requests']]) assert.equal(err(() => g.lockedRoute(m, p)), 'ok', `${m} ${p}`);
    const sample = { id: 'u-student', role: 'student' };
    const other = { id: 'u-new', role: 'student' };
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/me/password', user: sample })), '403 demo_locked');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/me/2fa/setup', user: sample })), '403 demo_locked');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/me/password', user: other })), 'ok', 'an account made in the demo may');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/admin/users/u-admin', user: other })), '403 demo_locked');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/admin/users/u-admin/roles', user: other })), '403 demo_locked');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/admin/users/u-new/password', user: other })), '403 demo_locked', 'no back-office write on the demo');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/requests', user: other })), 'ok');
    assert.equal(err(() => g.body({ method: 'POST', pathname: '/api/admin/users', body: { role: 'admin' } })), '403 demo_locked');
    assert.equal(err(() => g.body({ method: 'POST', pathname: '/api/admin/users/u-new/roles', body: { roles: [{ roleId: 'super' }] } })), '403 demo_locked');
    assert.equal(err(() => g.body({ method: 'POST', pathname: '/api/admin/users', body: { role: 'student' } })), 'ok');
    assert.equal(err(() => g.before({ method: 'POST', pathname: '/api/requests/x/files', user: other, upload: 'student', req: { headers: { 'content-length': '5000' } } })), '413 file_too_large');
    assert.deepEqual(g.quickTryRoles(), ['student']);
    assert.equal(g.quickTryAllowed({ id: 'u-admin', role: 'admin' }), true, 'the sample admin, read only');
    assert.equal(g.quickTryAllowed({ id: 'u-new', role: 'student' }), false, 'only sample accounts');
  });
  fs.rmSync(tmp, { recursive: true, force: true });
}

function client(base) {
  let jar = '';
  const extra = new Map();
  async function call(method, p, { body, raw = false, headers = {}, cookie } = {}) {
    const h = { Origin: base, ...headers };
    const use = cookie === undefined ? [jar, ...[...extra].map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ') : cookie;
    if (use) h.Cookie = use;
    let payload;
    if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const c of set) {
      const pair = c.split(';')[0];
      const name = pair.split('=')[0];
      const gone = /=$/.test(pair) || /Max-Age=0/i.test(c);
      if (/^(__Host-)?scx_([a-z]+_)?sid$/.test(name)) jar = gone ? '' : pair;
      else if (gone) extra.delete(name);
      else extra.set(name, pair.slice(name.length + 1));
    }
    const text = await res.text();
    let data = text;
    if (!raw) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: res.status, data, headers: res.headers };
  }
  return { call, cookie: () => jar, setCookie: (c) => { jar = c; extra.clear(); } };
}

async function serverChecks({ check, root }) {
  const totp = require('../../server/lib/totp');
  const { LOCKED_ROUTES } = require('../../server/lib/demo-guard');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-sitemode-'));
  const d = tempDirs(tmp);
  fs.mkdirSync(d.private, { recursive: true });
  useSampleConfig(d.private);
  fs.cpSync(path.join(root, 'scripts', 'fixtures', 'files'), d.forms, { recursive: true });
  const port = await testPort(process.env.SCX_SITEMODE_PORT, 'SCX_SITEMODE_PORT');
  const base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env, ...d.env, PORT: String(port), HOST: '127.0.0.1', SCX_DB_ADAPTER: 'json', SCX_NO_DOTENV: '1', NODE_ENV: 'development',
    SCX_JSON_FILE: d.json, SCX_SEED_FILE: SAMPLE_SEED, SCX_TWO_FACTOR_ROLES: '', SCX_SMTP_URL: '', SCX_DEMO_UPLOAD_MB: '1', SCX_SITE_MODE_LOCK: '', SCX_DEMO_DB_URL: '', SCX_TRUST_PROXY: 'true',
  };
  let server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (x) => { log += x; });
  server.stderr.on('data', (x) => { log += x; });
  const restart = async () => {
    server.kill();
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    server = spawn(process.execPath, ['server/index.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (x) => { log += x; });
    server.stderr.on('data', (x) => { log += x; });
    await waitForServer(server, port, () => log);
  };
  const { call, cookie, setCookie } = client(base);
  const demoDir = path.join(d.private, 'demo');
  const demoJson = path.join(tmp, 'data', 'demo', 'db.json');
  const realPrint = () => ({
    private: fingerprint(d.private, { skip: (r) => r === 'demo' || CONTROL.has(r) }),
    json: fingerprint(d.json),
    uploads: fingerprint(d.uploads),
    site: fingerprint(d.site),
    forms: fingerprint(d.forms),
    backups: fingerprint(d.backups),
  });
  const demoPrint = () => ({ private: fingerprint(demoDir), json: fingerprint(demoJson) });
  const waitMode = async (want) => {
    for (let i = 0; i < 300; i++) {
      const r = await call('GET', '/api/site-mode', { cookie: '' }).catch(() => ({ status: 0 }));
      if (r.status === 200 && r.data.mode === want) return;
      await sleep(200);
    }
    throw new Error(`the site did not switch to ${want}:\n${log.slice(-1500)}`);
  };
  const signIn = async (identifier, password, code = '') => {
    setCookie('');
    const r = await call('POST', '/api/auth/login', { body: { identifier, password } });
    assert.equal(r.status, 200, `${identifier}: ${JSON.stringify(r.data)}`);
    if (r.data.twoFactor) {
      const step = await call('POST', '/api/auth/2fa', { body: { code } });
      assert.equal(step.status, 200, `${identifier} code: ${JSON.stringify(step.data)}`);
    }
    return cookie();
  };
  let backup = [];
  let secret = '';
  let realOld = null;
  let ownerCookie = '';
  const resetsDone = () => fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8').split('"action":"demo_reset"').length - 1;
  const waitResets = async (count) => {
    await until(`demo reset ${count}`, () => resetsDone() >= count, 60000);
    await waitMode('demo');
  };
  try {
    await waitForServer(server, port, () => log);

    await check('site mode: the real site behaves as before (no banner, no demo buttons, no demo sign-in, demo passwords as before)', async () => {
      const page = await call('GET', '/login', { raw: true, cookie: '' });
      assert.equal(page.status, 200);
      assert.ok(!page.data.includes('demo-banner'));
      const brand = await call('GET', '/api/branding', { cookie: '' });
      assert.equal(brand.data.siteMode, undefined);
      assert.equal(brand.data.demoTry, undefined);
      assert.equal((await call('POST', '/api/auth/demo/student', { body: {}, cookie: '' })).status, 404);
      assert.equal((await call('GET', '/api/site-mode', { cookie: '' })).data.mode, 'real');
      const owner = await call('GET', '/site-mode', { raw: true, cookie: '' });
      assert.equal(owner.status, 200);
      assert.match(owner.headers.get('x-robots-tag') || '', /noindex/);
      assert.ok(!owner.data.includes('demo-banner'));
      await signIn('admin', 'scholaryx-admin');
      assert.ok(cookie().startsWith('scx_sid='), 'the real session cookie keeps its name');
      const me = await call('GET', '/api/me');
      assert.ok(me.data.permissions.includes('system.mode'));
      assert.equal(me.data.demoAccount, undefined);
    });

    await check('site mode: switching needs system.mode, two-step sign-in, the typed word and the password, and is recorded', async () => {
      await signIn('64000001', 'scholaryx-demo');
      assert.equal((await call('GET', '/api/admin/site-mode')).status, 403);
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'DEMO' } })).status, 403);
      await signIn('admin', 'scholaryx-admin');
      const changed = await call('POST', '/api/me/password', { body: { current: 'scholaryx-admin', next: OWNER_PW } });
      assert.equal(changed.status, 200, JSON.stringify(changed.data));
      await signIn('admin', OWNER_PW);
      const state = await call('GET', '/api/admin/site-mode');
      assert.equal(state.status, 200);
      assert.equal(state.data.mode, 'real');
      assert.equal(state.data.twoFactor, false);
      assert.equal(state.data.demo.available, true);
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'DEMO', password: OWNER_PW } })).data.error, 'two_factor_needed');
      const setup = await call('POST', '/api/me/2fa/setup', { body: { password: OWNER_PW } });
      assert.equal(setup.status, 200, JSON.stringify(setup.data));
      const on = await call('POST', '/api/me/2fa/enable', { body: { code: totp.codeAt(setup.data.secret) } });
      assert.equal(on.status, 200, JSON.stringify(on.data));
      backup = on.data.backupCodes || on.data.codes || [];
      secret = setup.data.secret;
      assert.ok(backup.length >= 4, 'backup codes for the owner page');
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'real', confirm: 'DEMO', password: OWNER_PW } })).status, 400);
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'demo please', password: OWNER_PW } })).data.error, 'confirm_needed');
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'DEMO' } })).data.error, 'proof_needed');
      assert.equal((await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'DEMO', password: 'wrong-password' } })).data.error, 'wrong_password');
      writeOldPage(d.site, 'ประกาศของข้อมูลจริง');
      writeOldPage(path.join(demoDir, 'site'), 'ประกาศของข้อมูลทดลอง');
      realOld = { bytes: fs.readFileSync(path.join(d.site, 'pages', '7.json'), 'utf8'), backups: fingerprint(d.backups) };
      const realCookie = cookie();
      const go = await call('POST', '/api/admin/site-mode', { body: { mode: 'demo', confirm: 'DEMO', password: OWNER_PW } });
      assert.equal(go.status, 200, JSON.stringify(go.data));
      await waitMode('demo');
      assert.equal((await call('GET', '/api/me', { cookie: realCookie })).status, 401, 'everyone signs in again');
      const audit = fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8');
      assert.match(audit, /"action":"site_mode_changed","name":"real → demo"/, 'recorded in the real history');
      assert.ok(fs.existsSync(path.join(demoDir, 'snapshot', 'manifest.json')), 'the demo starting copy');
    });

    await check('site mode: the page text move works on the selected data set only: the demo is moved without any backup, its starting copy has the moved pages, and the real pages and backups are untouched', async () => {
      assert.equal(fs.readFileSync(path.join(d.site, 'pages', '7.json'), 'utf8'), realOld.bytes, 'the demo start neither moved nor rewrote the real page');
      assert.deepEqual(fingerprint(d.backups), realOld.backups, 'and backed up nothing of the real set');
      assert.ok(!fs.existsSync(path.join(demoDir, 'backups')), 'nor of the demo set');
      const moved = movedPage('ประกาศของข้อมูลทดลอง');
      assert.deepEqual(readPage(path.join(demoDir, 'site')), moved);
      assert.deepEqual(readPage(path.join(demoDir, 'snapshot', 'files', 'site')), moved, 'the starting copy is made after the move');
    });

    await check('site mode: in the demo site pages, faculty websites, the translator and category names are locked for admin and staff, with no screen for them', async () => {
      const routes = [
        ['GET', '/api/site'], ['GET', '/api/site/pages/7'], ['POST', '/api/site/pages'], ['POST', '/api/site/pages/7/delete'], ['POST', '/api/site/settings'],
        ['GET', '/api/site/faculties'], ['POST', '/api/site/faculties'], ['POST', '/api/site/faculties/science'], ['POST', '/api/site/faculties/science/delete'],
        ['GET', '/api/admin/translate/missing'], ['POST', '/api/admin/translate/draft'], ['POST', '/api/admin/translate/save'],
        ['POST', '/api/staff/categories/general'],
      ];
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      const { menuFor } = await import(`data:text/javascript;base64,${Buffer.from(menus).toString('base64')}`);
      assert.ok(menuFor({ permissions: ['admin.settings', 'site.edit', 'faculty.site'], siteOn: true }).items.some((i) => i.href === '/site'), 'the real admin keeps the link');
      for (const [who, password] of [['admin', 'scholaryx-admin'], ['staff-001', 'scholaryx-staff']]) {
        await signIn(who, password);
        for (const [m, p] of routes) {
          const r = await call(m, p, { body: m === 'GET' ? undefined : {} });
          const anon = await call(m, p, { body: m === 'GET' ? undefined : {}, cookie: '' });
          const off = p.startsWith('/api/admin/translate/');
          assert.deepEqual([anon.status, anon.data.error], off ? [404, 'not_found'] : [403, 'demo_locked'], `signed out ${m} ${p}`);
          assert.deepEqual([r.status, r.data.error], off ? [404, 'not_found'] : [403, 'demo_locked'], `${who} ${m} ${p}`);
        }
        const { permissions } = (await call('GET', '/api/me')).data;
        for (const key of ['site.edit', 'faculty.site', 'staff.content', 'translate.use']) assert.ok(!permissions.includes(key), `${who}: ${key}`);
        const links = menuFor({ permissions, siteOn: true }).items.map((i) => i.href);
        for (const href of ['/site', '/staff#news', '/staff#items']) assert.ok(!links.includes(href), `${who}: no ${href} in the menu`);
        const editor = await call('GET', '/site', { raw: true });
        assert.notEqual(editor.status, 200, `${who}: no site editor`);
        assert.ok(!editor.data.includes('id="se-editor"'), who);
      }
      assert.ok(!(await call('GET', '/api/branding', { cookie: '' })).data.features.includes('translator'));
      assert.match(fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'admin.js'), 'utf8'), /function removeDemoLocked\(\) \{\s*for \(const view of \[[^\]]*'translations'/);
    });

    let realBefore;
    await check('site mode: the demo shows the banner on every kind of page, offers student, teacher, staff and read-only admin buttons, and its own session cookie', async () => {
      realBefore = realPrint();
      for (const p of ['/login', '/', '/verify', '/no-such-page', '/forgot']) {
        const r = await call('GET', p, { raw: true, cookie: '', headers: { Accept: 'text/html' } });
        if (r.status >= 300 && r.status < 400) continue;
        assert.ok(r.data.includes('class="demo-banner"'), `${p} (${r.status})`);
        assert.ok(r.data.includes('data-site-mode="demo"'), p);
        assert.ok(/ห้ามใส่ข้อมูลจริง|Do not enter real personal data/.test(r.data), `${p}: the banner warns that the data is shared and must not be real`);
      }
      for (const [lang, words] of [['th', /ทุกคนเห็นร่วมกัน.*ห้ามใส่ข้อมูลจริง/], ['en', /shared by everyone.*Do not enter real personal data/]]) {
        const dict = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
        assert.match(dict['sitemode.banner'], words, `${lang} banner`);
      }
      const owner = await call('GET', '/site-mode', { raw: true, cookie: '' });
      assert.equal(owner.status, 200);
      const brand = await call('GET', '/api/branding', { cookie: '' });
      assert.equal(brand.data.siteMode, 'demo');
      assert.deepEqual(brand.data.demoTry, ['student', 'teacher', 'staff', 'approver', 'admin']);
      assert.equal(brand.data.auth.passwordReset, false);
      assert.equal(brand.data.auth.sso, false);
      assert.equal((await call('POST', '/api/auth/demo/admin', { body: {}, cookie: '' })).status, 200, 'the read-only admin button');
      setCookie('');
      const tryIt = await call('POST', '/api/auth/demo/student', { body: {} });
      assert.equal(tryIt.status, 200, JSON.stringify(tryIt.data));
      assert.ok(cookie().startsWith('scx_demo_sid='), cookie());
      const me = await call('GET', '/api/me');
      assert.equal(me.data.user.studentId, '64000001');
      assert.equal(me.data.demoAccount, true);
      assert.equal(me.data.canChangePassword, false);
      assert.equal((await call('POST', '/api/me/password', { body: { current: 'scholaryx-demo', next: 'another-long-password-9' } })).data.error, 'demo_locked');
      for (const who of ['teacher', 'staff']) assert.equal((await call('POST', `/api/auth/demo/${who}`, { body: {}, cookie: '' })).status, 200, who);
    });

    await check('site mode: every locked admin route answers 403 demo_locked to the demo admin, and no admin route fails', async () => {
      await signIn('admin', 'scholaryx-admin');
      const me = await call('GET', '/api/me');
      assert.ok(!me.data.permissions.includes('system.mode'), 'the demo admin never holds system.mode');
      assert.ok(!me.data.permissions.includes('admin.roles'));
      const isLocked = (m, p) => LOCKED_ROUTES.some(([lm, re]) => (lm === null || lm === m) && re.test(p));
      const fill = (p) => p.replace(/:([a-z]+)/gi, (_, k) => (k === 'lang' ? 'en' : k === 'type' ? 'accounts' : 'no-such-id'));
      let locked = 0;
      for (const r of ROUTES) {
        const p = fill(r.p);
        const lockedHere = isLocked(r.m, p);
        if (!p.startsWith('/api/admin/') && !lockedHere) continue;
        if (r.session) continue;
        const body = r.m === 'GET' || r.m === 'HEAD' ? undefined : typeof r.body === 'function' || r.body === undefined ? {} : r.body;
        const res = await call(r.m, p, { body });
        assert.ok(res.status < 500, `${r.m} ${p}: ${res.status}`);
        const offHere = lockedHere && res.status === 404 && (await call(r.m, p, { body, cookie: '' })).status === 404;
        if (lockedHere && (isAdmissionsApi(p) || offHere)) {
          assert.equal(res.status, 404, `${r.m} ${p}: its system is switched off in the demo, so its routes are gone before any lock`);
          assert.equal(res.data.error, 'not_found', `${r.m} ${p}`);
        } else if (lockedHere) {
          locked += 1;
          assert.equal(res.status, 403, `${r.m} ${p}: ${res.status} ${JSON.stringify(res.data).slice(0, 100)}`);
          assert.equal(res.data.error, 'demo_locked', `${r.m} ${p}`);
        }
      }
      assert.ok(locked >= 20, `locked routes tried: ${locked}`);
    });

    await check('site mode (M1): an encoded, upper-case or slashed route value does not open a demo lock', async () => {
      await signIn('admin', 'scholaryx-admin');
      const teacher = (await call('GET', '/api/admin/users?q=teacher-001')).data.users.find((u) => u.studentId === 'teacher-001');
      const encoded = (s) => [...s].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
      const paths = [];
      for (const kind of [encoded('accounts'), '%61ccounts', 'ACCOUNTS', 'accounts%2F', '%20accounts']) {
        paths.push(`/api/imports/${kind}/preview`, `/api/imports/${kind}/commit`);
      }
      for (const id of [encoded(teacher.id), teacher.id.toUpperCase(), `${teacher.id}%2F`]) {
        for (const tail of ['', '/password', '/roles']) paths.push(`/api/admin/users/${id}${tail}`);
      }
      for (const p of paths) assert.equal((await call('POST', p, { body: {} })).data.error, 'demo_locked', p);
    });

    await check('site mode (K2-1): a route written with a dot matches only that dot, so another character cannot reach the locked account list', async () => {
      await signIn('admin', 'scholaryx-admin');
      for (const p of ['/api/admin/usersXcsv', '/api/admin/users_csv', '/api/admin/users-csv', '/api/admin/audit_csv']) {
        const r = await call('GET', p);
        assert.equal(r.status, 404, `${p}: ${r.status} ${String(typeof r.data === 'string' ? r.data : JSON.stringify(r.data)).slice(0, 80)}`);
      }
      assert.equal((await call('GET', '/api/admin/users.csv')).data.error, 'demo_locked');
    });

    await check('site mode (K2-2): on the demo the shared admin cannot export the accounts through the import panel either, and the accounts import is not offered', async () => {
      await signIn('admin', 'scholaryx-admin');
      for (const p of ['/api/imports/accounts/export?format=csv', '/api/imports/accounts/export?format=xlsx', '/api/imports/ACCOUNTS/export', '/api/imports/%61ccounts/export', '/api/imports/accounts/template']) {
        const r = await call('GET', p, { raw: true });
        assert.equal(r.status, 403, `${p}: ${r.status} ${String(r.data).slice(0, 80)}`);
        assert.match(String(r.data), /demo_locked/, p);
      }
      const types = await call('GET', '/api/imports/types');
      assert.equal(types.status, 200, JSON.stringify(types.data));
      assert.ok(!types.data.types.some((x) => x.key === 'accounts'), types.data.types.map((x) => x.key).join(','));
    });

    await check('site mode (K2-8): one address signing in to the sample accounts again and again is slowed down, so it cannot push other visitors out', async () => {
      const login = (address) => call('POST', '/api/auth/login', { body: { identifier: '64000001', password: 'scholaryx-demo' }, cookie: '', headers: { 'X-Forwarded-For': address } });
      const other = await login('198.18.8.1');
      assert.equal(other.status, 200, JSON.stringify(other.data));
      const otherCookie = (other.headers.getSetCookie().find((c) => /sid=/.test(c)) || '').split(';')[0];
      const statuses = [];
      for (let i = 0; i < 60 && !statuses.includes(429); i++) statuses.push((await login('198.18.8.8')).status);
      assert.ok(statuses.includes(429), `no limit after ${statuses.length} sign-ins`);
      assert.ok(statuses.length <= 40, `stopped after ${statuses.length}`);
      assert.equal((await call('GET', '/api/me', { cookie: otherCookie })).status, 200, 'the other visitor is still signed in');
      assert.equal((await login('198.18.8.2')).status, 200, 'another address still signs in');
    });

    await check('site mode (K2-7): the certificate the demo starts with carries the demo mark inside the document itself', async () => {
      const { parseEnv } = require('../../server/lib/settings');
      const { openTextWithKey } = require('../../server/lib/vault');
      const real = parseEnv(fs.readFileSync(path.join(d.private, 'secrets.env'), 'utf8')).SCX_FILES_KEY || process.env.SCX_FILES_KEY;
      assert.ok(real, 'the real files key');
      const key = crypto.createHmac('sha256', real).update('scholaryx-site-mode-demo:SCX_FILES_KEY').digest('base64url');
      const sample = (JSON.parse(fs.readFileSync(path.join(demoDir, 'snapshot', 'db.json'), 'utf8')).issuedDocuments || []).find((x) => x.source === 'demo');
      assert.ok(sample, 'the sample certificate');
      assert.equal(JSON.parse(openTextWithKey(key, sample.snapshot)).demo, true);
    });

    await check('site mode: the demo starts with sample academic records and a certificate, and its own records and documents stay in the demo', async () => {
      setCookie('');
      assert.equal((await call('POST', '/api/auth/demo/student', { body: {} })).status, 200);
      const mine = await call('GET', '/api/academics/mine');
      assert.equal(mine.status, 200, JSON.stringify(mine.data));
      assert.ok(mine.data.enrolled.length >= 1, 'the sample student is enrolled');
      const docs = await call('GET', '/api/docgen/documents');
      assert.ok(docs.data.documents.length >= 1, `the sample certificate: ${JSON.stringify(docs.data).slice(0, 200)}`);
      const pdf = await call('GET', `/api/docgen/documents/${docs.data.documents[0].id}/pdf`, { raw: true });
      assert.equal(pdf.status, 200);
      setCookie('');
      assert.equal((await call('POST', '/api/auth/demo/staff', { body: {} })).status, 200);
      const student = (await call('GET', '/api/docgen/students?q=64000001')).data.students[0];
      const issued = await call('POST', '/api/docgen/issue', { body: { templateKey: 'student_status', subjectUserId: student.id, lang: 'en', fields: { purpose: 'demo' }, password: 'scholaryx-staff' } });
      assert.equal(issued.status, 201, JSON.stringify(issued.data));
      const courses = await call('GET', '/api/academics/courses?q=CS1101');
      if (courses.status === 200) assert.ok(courses.data.courses.some((c) => c.code === 'CS1101'), 'the sample courses');
      await signIn('admin', 'scholaryx-admin');
      assert.equal((await call('GET', '/api/admin/docgen/templates')).data.error, 'demo_locked', 'the template editor is locked');
      assert.equal((await call('POST', '/api/admin/translate/draft', { body: {} })).data.error, 'not_found', 'the translator is switched off in the demo, so it is gone before any lock');
      const term = await call('POST', '/api/academics/terms', { body: { year: 2570, code: '1', kind: 'regular', name: { en: 'Demo term', th: 'ภาคทดลอง' } } });
      assert.ok(term.status < 500, JSON.stringify(term.data));
    });

    await check('site mode: in the demo the sample accounts cannot be changed, no account can be made, and uploads are smaller', async () => {
      await signIn('admin', 'scholaryx-admin');
      const users = (await call('GET', '/api/admin/users?q=teacher-001')).data.users;
      const teacher = users.find((u) => u.studentId === 'teacher-001');
      assert.equal(teacher.demoAccount, true);
      for (const [p, body] of [[`/api/admin/users/${teacher.id}/password`, {}], [`/api/admin/users/${teacher.id}`, { active: false }], [`/api/admin/users/${teacher.id}/roles`, { roles: [] }]]) {
        assert.equal((await call('POST', p, { body })).data.error, 'demo_locked', p);
      }
      const asAdmin = await call('POST', '/api/admin/users', { body: { studentId: 'sm-admin', email: 'sm-admin@example.org', name: 'Sneaky Admin', role: 'admin', password: 'scholaryx-admin' } });
      assert.equal(asAdmin.data.error, 'demo_locked');
      const student = await call('POST', '/api/admin/users', { body: { studentId: 'sm-student', email: 'sm-student@example.org', name: 'Demo Visitor', role: 'student', password: 'long-enough-password-1' } });
      assert.equal(student.data.error, 'demo_locked', 'the demo admin is read only');
      await signIn('64000001', 'scholaryx-demo');
      const reqs = (await call('GET', '/api/requests')).data.requests;
      const big = await fetch(`${base}/api/requests/${reqs[0].id}/files`, {
        method: 'POST', headers: { Origin: base, Cookie: cookie(), 'Content-Type': 'application/octet-stream', 'X-File-Name': 'scan.pdf', 'X-Scholaryx-Upload': '1' }, body: Buffer.alloc(1536 * 1024, 1),
      });
      assert.equal(big.status, 413);
    });

    await check('site mode (KF2-K2-8): a visitor cannot make an account on the demo, and one address signing in again and again to another sample account is slowed down the same way', async () => {
      await signIn('admin', 'scholaryx-admin');
      const made = await call('POST', '/api/admin/users', { body: { studentId: 'kf2-visitor', email: 'kf2-visitor@example.org', name: 'Visitor Made', role: 'student' } });
      assert.equal(made.data.error, 'demo_locked', JSON.stringify(made.data));
      setCookie('');
      const login = () => call('POST', '/api/auth/login', { body: { identifier: 'teacher-002', password: 'scholaryx-teacher2' }, cookie: '', headers: { 'X-Forwarded-For': '198.18.11.11' } });
      const first = await login();
      assert.equal(first.status, 200, JSON.stringify(first.data));
      const statuses = [];
      for (let i = 0; i < 60 && !statuses.includes(429); i++) statuses.push((await login()).status);
      assert.ok(statuses.includes(429), `no limit after ${statuses.length} sign-ins`);
      assert.ok(statuses.length <= 40, `stopped after ${statuses.length}`);
    });

    await check('site mode: what happens in the demo leaves every byte of the real data as it was', async () => {
      await sleep(2500);
      assert.deepEqual(realPrint(), realBefore);
    });

    await check('site mode: only an owner of the real data with two-step sign-in uses /site-mode; demo passwords never work there', async () => {
      const send = (body) => call('POST', '/api/site-mode', { body: { task: 'reset', confirm: 'RESET', ...body }, cookie: '' });
      assert.equal((await send({ identifier: 'admin', password: 'scholaryx-admin', code: backup[0] })).status, 401, 'the public demo password');
      assert.equal((await send({ identifier: 'admin', password: 'wrong-password-1', code: backup[0] })).status, 401);
      assert.equal((await send({ identifier: 'admin', password: OWNER_PW, code: '000000' })).status, 401, 'a wrong code');
      assert.equal((await send({ identifier: 'admin', password: OWNER_PW, code: backup[0], confirm: 'NOPE' })).data.error, 'confirm_needed');
      assert.equal((await call('POST', '/api/site-mode', { body: { task: 'demo', identifier: 'a', password: 'b', code: 'c', confirm: 'DEMO' }, cookie: '' })).status, 400);
      assert.match(fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8'), /site_mode_refused/);
      writeOldPage(path.join(demoDir, 'snapshot', 'files', 'site'), 'สำเนาตั้งต้นรูปแบบเดิม');
      const ok = await send({ identifier: 'admin', password: OWNER_PW, code: backup[0] });
      assert.equal(ok.status, 200, JSON.stringify(ok.data));
      await waitResets(1);
      let gone = false;
      for (let i = 0; i < 100 && !gone; i++) {
        await sleep(200);
        try {
          const r = await call('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'scholaryx-admin' }, cookie: '' });
          if (r.status !== 200) continue;
          setCookie(cookie());
          const found = await call('GET', '/api/admin/users?q=sm-student');
          gone = found.status === 200 && !found.data.users.some((u) => u.studentId === 'sm-student');
        } catch (err) {
          if (!(err instanceof TypeError && err.cause)) throw err;
        }
      }
      assert.ok(gone, 'the account made in the demo is gone after the reset');
      assert.match(fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8'), /"action":"demo_reset"/);
    });

    await check('site mode: an old-format starting copy is moved after every demo reset, the same way each time, and is never backed up or changed itself', async () => {
      const site = path.join(demoDir, 'site');
      const copy = path.join(demoDir, 'snapshot', 'files', 'site', 'pages', '7.json');
      const copyBytes = fs.readFileSync(copy, 'utf8');
      const want = movedPage('สำเนาตั้งต้นรูปแบบเดิม');
      assert.deepEqual(readPage(site), want, 'after the first reset');
      const first = fs.readFileSync(path.join(site, 'pages', '7.json'), 'utf8');
      const count = resetsDone();
      const run = spawnSync(process.execPath, ['scripts/site-mode.js', 'reset'], { cwd: root, env, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr || run.stdout);
      await waitResets(count + 1);
      assert.equal(fs.readFileSync(path.join(site, 'pages', '7.json'), 'utf8'), first, 'after the second reset');
      assert.equal(fs.readFileSync(copy, 'utf8'), copyBytes, 'the starting copy stays as it was');
      assert.ok(!fs.existsSync(path.join(demoDir, 'backups')), 'no demo backup');
      assert.equal(fs.readFileSync(path.join(d.site, 'pages', '7.json'), 'utf8'), realOld.bytes, 'the real page is still as it was');
    });

    const ownerForm = (body, address) => call('POST', '/api/site-mode', {
      body: { task: 'reset', confirm: 'RESET', identifier: 'admin', password: OWNER_PW, ...body }, cookie: '', headers: address ? { 'X-Forwarded-For': address } : {},
    });

    await check('site mode: guessing from many addresses is stopped, and cannot keep the owner out of /site-mode (a known address, or a backup code anywhere)', async () => {
      const guess = { password: 'a-guessed-password-1', code: '000000' };
      for (let i = 1; i <= 5; i++) {
        const r = await ownerForm(i === 2 ? { ...guess, identifier: ' ADMIN ' } : guess, `198.18.1.${i}`);
        assert.equal(r.status, i < 5 ? 401 : 429, `guess ${i}: ${JSON.stringify(r.data)}`);
      }
      assert.equal((await ownerForm(guess, '198.18.2.1')).status, 429, 'a new address waits');
      assert.equal((await ownerForm({ ...guess, code: 'abcd-efgh' }, '198.18.2.2')).status, 429, 'a made-up backup code waits too');
      assert.equal((await ownerForm({ code: '000000' }, '198.18.2.3')).status, 429, 'the right password is not checked from a new address while it waits');
      const count = resetsDone();
      const known = await ownerForm({ code: totp.codeAt(secret, Date.now() + 30000) });
      assert.equal(known.status, 200, `the owner from a known address: ${JSON.stringify(known.data)}`);
      await waitResets(count + 1);
      const anywhere = await ownerForm({ code: backup[4] }, '198.18.2.4');
      assert.equal(anywhere.status, 200, `the owner with a backup code: ${JSON.stringify(anywhere.data)}`);
      await waitResets(count + 2);
      assert.equal((await ownerForm({ code: backup[4] }, '198.18.2.5')).status, 429, 'a used backup code opens nothing');
      for (let i = 1; i <= 5; i++) {
        assert.equal((await ownerForm({ password: 'a-guessed-password-2', code: backup[5] }, `198.18.3.${i}`)).status, i < 5 ? 401 : 429, `guess ${i} with a backup code`);
      }
      for (let i = 1; i <= 5; i++) await ownerForm({ ...guess, identifier: `nobody-${i}` }, '198.18.4.1');
      assert.equal((await ownerForm({ ...guess, identifier: 'nobody-6' }, '198.18.4.1')).status, 429, 'one address is still limited across names');
    });

    await check('site mode: guesses sent at the same moment from many addresses do not get past the limit', async () => {
      const checked = () => fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8').split('"action":"site_mode_refused"').length - 1;
      const before = checked();
      const all = await Promise.all(Array.from({ length: 15 }, (_, i) => ownerForm({ identifier: 'staff-001', password: 'a-guessed-password-3', code: '000000' }, `198.18.5.${i + 1}`)));
      assert.ok(all.filter((r) => r.status === 401).length <= 4, all.map((r) => r.status).join(' '));
      const guesses = checked() - before;
      assert.ok(guesses <= 5, `passwords checked: ${guesses}`);
    });

    await check('site mode (K2-4): someone on the owner address who uses up the address limit of the whole API does not keep the owner out of /site-mode on a browser the owner already proved', async () => {
      const shared = '198.18.7.7';
      const count = resetsDone();
      const first = await ownerForm({ code: backup[backup.length - 1] }, shared);
      assert.equal(first.status, 200, JSON.stringify(first.data));
      const owner = (first.headers.getSetCookie().find((c) => /scholaryx_owner=/.test(c)) || '').split(';')[0];
      assert.ok(owner, 'the owner browser is marked');
      ownerCookie = owner;
      await waitResets(count + 1);
      const asStranger = () => call('GET', '/api/site-mode', { cookie: '', headers: { 'X-Forwarded-For': shared } });
      let refused = false;
      for (let round = 0; round < 200 && !refused; round++) {
        const batch = await Promise.all(Array.from({ length: 50 }, asStranger));
        refused = batch.some((r) => r.status === 429);
      }
      assert.ok(refused, 'the stranger reached the address limit');
      assert.equal((await asStranger()).status, 429);
      const seen = await call('GET', '/api/site-mode', { cookie: owner, headers: { 'X-Forwarded-For': shared } });
      assert.equal(seen.status, 200, `the owner page loads: ${JSON.stringify(seen.data)}`);
      const sent = await call('POST', '/api/site-mode', {
        body: { task: 'reset', confirm: 'RESET', identifier: 'admin', password: 'a-wrong-password-k2', code: '000000' }, cookie: owner, headers: { 'X-Forwarded-For': shared },
      });
      assert.equal(sent.status, 401, `the owner form is heard: ${JSON.stringify(sent.data)}`);
      const forged = await call('GET', '/api/site-mode', { cookie: 'scholaryx_owner=made-up-value-made-up-value-made-up-value', headers: { 'X-Forwarded-For': shared } });
      assert.equal(forged.status, 429, 'a made-up mark counts with the address');
    });

    await check('site mode (KF2-3): a proved owner browser that is also signed in to a sample account whose count others used up still reaches /site-mode', async () => {
      assert.ok(ownerCookie, 'the owner browser from the check before');
      const teacher = await signIn('teacher-001', 'scholaryx-teacher');
      setCookie('');
      let refused = false;
      for (let round = 0; round < 40 && !refused; round++) {
        const batch = await Promise.all(Array.from({ length: 25 }, (_, i) => call('GET', '/api/me', { cookie: teacher, headers: { 'X-Forwarded-For': `198.18.9.${i + 1}` } })));
        refused = batch.some((r) => r.status === 429);
      }
      assert.ok(refused, 'the shared account reached its limit');
      const both = `${ownerCookie}; ${teacher}`;
      const seen = await call('GET', '/api/site-mode', { cookie: both, headers: { 'X-Forwarded-For': '198.18.9.200' } });
      assert.equal(seen.status, 200, `the owner page loads: ${JSON.stringify(seen.data)}`);
      const sent = await call('POST', '/api/site-mode', {
        body: { task: 'reset', confirm: 'RESET', identifier: 'admin', password: 'a-wrong-password-kf2', code: '000000' }, cookie: both, headers: { 'X-Forwarded-For': '198.18.9.200' },
      });
      assert.equal(sent.status, 401, `the owner form is heard: ${JSON.stringify(sent.data)}`);
    });

    await check('site mode (KF2-4): the browser mark of an owner whose account was turned off no longer gets past a used-up address count, and is forgotten', async () => {
      assert.ok(ownerCookie, 'the owner browser from the check before');
      const shared = '198.18.10.10';
      const asStranger = () => call('GET', '/api/site-mode', { cookie: '', headers: { 'X-Forwarded-For': shared } });
      let refused = false;
      for (let round = 0; round < 200 && !refused; round++) {
        const batch = await Promise.all(Array.from({ length: 50 }, asStranger));
        refused = batch.some((r) => r.status === 429);
      }
      assert.ok(refused, 'the stranger reached the address limit');
      const asOwner = () => call('GET', '/api/site-mode', { cookie: ownerCookie, headers: { 'X-Forwarded-For': shared } });
      assert.equal((await asOwner()).status, 200, 'a live owner mark has its own count');
      const before = fs.readFileSync(d.json);
      try {
        const data = JSON.parse(before.toString('utf8'));
        data.users.find((u) => u.studentId === 'admin').active = false;
        fs.writeFileSync(d.json, JSON.stringify(data));
        assert.equal((await asOwner()).status, 429, 'a turned-off owner counts with the address');
      } finally {
        fs.writeFileSync(d.json, before);
      }
      assert.equal((await asOwner()).status, 429, 'the mark was forgotten');
    });

    await check('site mode: /site-mode keeps to the real data set\'s allowed networks, and npm run site-mode still works', async () => {
      const file = path.join(d.private, 'settings.json');
      const before = fs.readFileSync(file, 'utf8');
      const limited = JSON.parse(before);
      limited.network = { ...limited.network, adminOnlyFromAllowlist: true, allowlist: [{ address: '198.51.100.0/24', note: 'office' }] };
      try {
        fs.writeFileSync(file, JSON.stringify(limited));
        const out = await ownerForm({ identifier: 'nobody-there', code: backup[6] }, '198.19.1.1');
        assert.deepEqual([out.status, out.data.error, out.data.detail], [403, 'admin_address_not_allowed', '198.19.1.1']);
        assert.match(fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8'), /"action":"site_mode_refused"[^\n]*"ip":"198\.19\.1\.1"/, 'kept in the real history');
        assert.equal((await ownerForm({ identifier: 'nobody-there', code: '000000' }, '198.51.100.9')).status, 401, 'a listed address is heard');
        const count = resetsDone();
        const run = spawnSync(process.execPath, ['scripts/site-mode.js', 'reset'], { cwd: root, env, encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr || run.stdout);
        await waitResets(count + 1);
      } finally {
        fs.writeFileSync(file, before);
      }
    });

    let demoBefore;
    await check('site mode: npm run site-mode -- real switches a running server back without a restart', async () => {
      const demoCookie = await signIn('64000001', 'scholaryx-demo');
      const out = spawnSync(process.execPath, ['scripts/site-mode.js', 'real'], { cwd: root, env, encoding: 'utf8' });
      assert.equal(out.status, 0, out.stderr || out.stdout);
      assert.match(out.stdout, /running server/);
      await waitMode('real');
      assert.equal((await call('GET', '/api/me', { cookie: demoCookie })).status, 401, 'demo sessions end');
      await sleep(500);
      assert.deepEqual(readPage(d.site), movedPage('ประกาศของข้อมูลจริง'), 'the real set is moved when it opens itself');
      const copies = Object.keys(fingerprint(d.backups)).filter((p) => /before-bilingual[^/]*\/pages\/7\.json$/.test(p));
      assert.equal(copies.length, 1, 'after a backup');
      assert.equal(fs.readFileSync(path.join(d.backups, ...copies[0].split('/')), 'utf8'), realOld.bytes);
      demoBefore = demoPrint();
      await signIn('admin', OWNER_PW, backup[2]);
      assert.ok(cookie().startsWith('scx_sid='), cookie());
      assert.match(fs.readFileSync(path.join(d.private, 'admin-audit.log'), 'utf8'), /"action":"site_mode_changed","name":"demo → real"/);
      const status = spawnSync(process.execPath, ['scripts/site-mode.js', 'status'], { cwd: root, env, encoding: 'utf8' });
      assert.match(status.stdout, /Data set now: real/);
    });

    await check('site mode: what happens in the real site leaves every byte of the demo data as it was', async () => {
      await signIn('staff-001', 'scholaryx-staff');
      await call('GET', '/api/staff/requests?status=');
      const student = (await call('GET', '/api/docgen/students?q=64000001')).data.students[0];
      const issued = await call('POST', '/api/docgen/issue', { body: { templateKey: 'student_status', subjectUserId: student.id, lang: 'en', fields: { purpose: 'real' }, password: 'scholaryx-staff' } });
      assert.equal(issued.status, 201, JSON.stringify(issued.data));
      await signIn('admin', OWNER_PW, backup[3]);
      const made = await call('POST', '/api/admin/users', { body: { studentId: 'sm-real', email: 'sm-real@example.org', name: 'Real Person', role: 'student', password: 'long-enough-password-2' } });
      assert.ok(made.status < 300, JSON.stringify(made.data));
      await sleep(2500);
      assert.deepEqual(demoPrint(), demoBefore);
      assert.ok(!(await call('GET', '/login', { raw: true, cookie: '' })).data.includes('demo-banner'));
      const again = await call('POST', '/api/site-mode', { body: { task: 'real', confirm: 'REAL', identifier: 'admin', password: OWNER_PW, code: backup[1] }, cookie: '' });
      assert.equal(again.data.error, 'already_in_mode');
    });

    await check('site mode: a plain restart keeps everyone signed in; only a switch or a demo reset signs people out', async () => {
      const staffCookie = await signIn('staff-001', 'scholaryx-staff');
      assert.equal((await call('GET', '/api/me', { cookie: staffCookie })).status, 200);
      await sleep(1500);
      await restart();
      const me = await call('GET', '/api/me', { cookie: staffCookie });
      assert.equal(me.status, 200, `signed out by a restart: ${me.status}`);
      assert.equal(me.data.user.studentId, 'staff-001');
    });

    await check('site mode: a server locked to a demo it cannot open never serves the real site: every request, the health check too, answers 503', async () => {
      const staffCookie = await signIn('staff-001', 'scholaryx-staff');
      fs.writeFileSync(demoJson, '{broken');
      env.SCX_SITE_MODE_LOCK = 'demo';
      await restart();
      for (let i = 0; i < 16; i++) {
        await sleep(350);
        const me = await call('GET', '/api/me', { cookie: staffCookie, headers: { Connection: 'close' } });
        assert.equal(me.status, 503, `try ${i}: ${me.status}`);
      }
      const live = await call('GET', '/api/health/live', { headers: { Connection: 'close' } });
      assert.equal(live.status, 503);
    });
  } finally {
    server.kill();
    await new Promise((r) => (server.exitCode !== null ? r() : server.once('exit', r)));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function siteModeChecks({ check, root }) {
  await unitChecks({ check, root });
  await demoResetFixChecks({ check, root });
  await demoResetK1Checks({ check, root });
  await demoResetStartChecks({ check, root });
  await demoResetHourChecks({ check, root });
  await siteHostFixChecks({ check, root });
  await siteHostK2Checks({ check, root });
  await siteHostKf2Checks({ check, root });
  await siteHostKf3Checks({ check, root });
  await siteHostKf4Checks({ check, root });
  await siteHostChecks({ check, root });
  await serverChecks({ check, root });
}

module.exports = { siteModeChecks };
