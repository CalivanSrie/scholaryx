'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
const modeOf = (p) => fs.statSync(p).mode & 0o777;

async function localSafetyChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-local-'));
  const { keepOwnerOnly, makePrivateDir, ownerOnlyProblems } = require('../../server/lib/owner-only');

  await check('private: the json database and its temporary copy are readable by this account only', async () => {
    const createJsonAdapter = require('../../server/db/adapters/json');
    const dir = path.join(tmp, 'json');
    fs.mkdirSync(dir);
    const seed = path.join(dir, 'seed.json');
    fs.writeFileSync(seed, JSON.stringify({ categories: [] }));
    const file = path.join(dir, 'db.json');
    const open = () => createJsonAdapter({ file, seed }, { root });
    const db = await open();
    assert.ok(fs.existsSync(file));
    if (!WINDOWS) assert.equal(modeOf(file), 0o600, 'a new db.json');
    fs.writeFileSync(`${file}.${process.pid}.tmp`, 'left over', { mode: 0o644 });
    if (!WINDOWS) fs.chmodSync(`${file}.${process.pid}.tmp`, 0o644);
    await db.createUser({ studentId: 'mode-check', email: 'mode@example.org', name: 'Mode', passwordHash: '' });
    if (!WINDOWS) assert.equal(modeOf(file), 0o600, 'written over a temporary copy left with wider rights');
    if (!WINDOWS) fs.chmodSync(file, 0o644);
    const again = await open();
    assert.ok(await again.findUserByLogin('mode-check'));
    if (!WINDOWS) assert.equal(modeOf(file), 0o600, 'an older db.json readable by others is closed at start');
    assert.match(fs.readFileSync(path.join(root, 'server', 'db', 'adapters', 'json.js'), 'utf8'), /writeFile\(tmp, [^\n]*mode: 0o600/);
  });

  await check('private: the private folder and what is made in it are this account\'s only (Windows: access list)', async () => {
    const dir = path.join(tmp, 'private-old');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'secrets.env'), 'SCX_FILES_KEY="x"\n', { mode: 0o644 });
    if (!WINDOWS) {
      fs.chmodSync(dir, 0o755);
      fs.chmodSync(path.join(dir, 'secrets.env'), 0o644);
    }
    assert.ok(ownerOnlyProblems(dir).length > 0, 'a plain folder must not pass the check');
    const { createSettings } = require('../../server/lib/settings');
    const envState = { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: { SCX_FILES_KEY: 'x' } };
    const settings = createSettings({ appConfig: {}, envState });
    if (WINDOWS) assert.deepEqual(ownerOnlyProblems(dir), [], 'an existing private folder is closed at start');
    if (!WINDOWS) assert.equal(modeOf(dir), 0o700, 'an existing private folder is closed at start');
    settings.setSecret('SCX_SMTP_URL', 'smtp://mail.example');
    settings.audit({ action: 'check' });
    if (WINDOWS) fs.writeFileSync(path.join(dir, 'later.json'), '{}');
    assert.deepEqual(ownerOnlyProblems(dir), [], 'files written later');

    const fresh = path.join(tmp, 'private-new', 'inner');
    const made = createSettings({ appConfig: {}, envState: { dir: fresh, file: path.join(fresh, 'secrets.env'), external: new Set(), fileValues: {} } });
    made.setSecret('SCX_SMTP_URL', 'smtp://mail.example');
    const { createSessionStore } = require('../../server/lib/session');
    const { createPrivateStore } = require('../../server/lib/private-store');
    createSessionStore({ ttlHours: 1, file: path.join(fresh, 'sessions.json') }).create('u-1');
    const store = createPrivateStore(path.join(fresh, 'store.json'));
    store.set('a', 1);
    store.flush();
    assert.deepEqual(ownerOnlyProblems(fresh), [], 'a private folder made by the server');

    const sessionsDir = path.join(tmp, 'sessions-only');
    createSessionStore({ ttlHours: 1, file: path.join(sessionsDir, 'sessions.json') }).create('u-1');
    assert.deepEqual(ownerOnlyProblems(sessionsDir), [], 'made first by the sign-in sessions');

    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, 'a.txt'), 'a', { mode: 0o644 });
    if (!WINDOWS) fs.chmodSync(path.join(plain, 'a.txt'), 0o644);
    assert.equal(keepOwnerOnly(plain), true);
    if (WINDOWS) assert.deepEqual(ownerOnlyProblems(plain), []);
    makePrivateDir(path.join(plain, 'made'));
    assert.deepEqual(ownerOnlyProblems(path.join(plain, 'made')), []);
    const warned = [];
    assert.equal(keepOwnerOnly(path.join(tmp, 'not-there'), { warn: (m) => warned.push(m) }), false);
    assert.match(warned[0] || '', /could not make .* readable by this account only/);
  });

  await check('private: the json database folder and the upload folders are closed at start, once, and later files stay closed', async () => {
    const { keepDataPrivate, closeIfOpen } = require('../../server/lib/owner-only');
    const data = path.join(tmp, 'data');
    const uploadsIn = path.join(data, 'uploads');
    const uploadsOut = path.join(tmp, 'elsewhere', 'uploads');
    const picture = path.join(uploadsIn, '64000001', 'profile', 'a.webp');
    fs.mkdirSync(path.dirname(picture), { recursive: true });
    for (const f of [path.join(data, 'db.json'), picture]) fs.writeFileSync(f, 'x', { mode: 0o644 });
    if (!WINDOWS) {
      for (const d of [data, uploadsIn, path.join(uploadsIn, '64000001')]) fs.chmodSync(d, 0o755);
      for (const f of [path.join(data, 'db.json'), picture]) fs.chmodSync(f, 0o644);
    }
    assert.ok(ownerOnlyProblems(data).length > 0, 'a plain folder must not pass the check');
    const logged = [];
    const warned = [];
    const opts = { root, log: (m) => logged.push(m), warn: (m) => warned.push(m) };
    assert.deepEqual(keepDataPrivate([uploadsOut, uploadsIn, data], opts), [data, uploadsOut]);
    assert.deepEqual(warned, []);
    assert.equal(logged.length, 1, 'the open folder is closed; the one made new is private from the start');
    assert.deepEqual(ownerOnlyProblems(data), [], 'the data folder and everything already in it');
    assert.deepEqual(ownerOnlyProblems(uploadsOut), [], 'an upload folder elsewhere, made at start');
    const later = path.join(uploadsIn, '64000002', 'requests', 'SCX-ABCD1234');
    fs.mkdirSync(later, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(later, 'b.pdf'), 'x', { mode: 0o600 });
    fs.writeFileSync(path.join(data, `db.json.${process.pid}.tmp`), '{}', { mode: 0o600 });
    fs.renameSync(path.join(data, `db.json.${process.pid}.tmp`), path.join(data, 'db.json'));
    if (WINDOWS) fs.writeFileSync(path.join(uploadsOut, 'later.pdf'), 'x');
    assert.deepEqual(ownerOnlyProblems(data), [], 'files written and renamed in later');
    assert.deepEqual(ownerOnlyProblems(uploadsOut), []);
    keepDataPrivate([data, uploadsIn, uploadsOut], opts);
    assert.equal(logged.length, 1, 'a closed folder is left alone at the next start');

    if (WINDOWS) spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'icacls.exe'), [picture, '/grant', '*S-1-1-0:R', '/Q'], { windowsHide: true });
    else fs.chmodSync(picture, 0o644);
    assert.ok(ownerOnlyProblems(data).length > 0, 'the deep check sees a file opened by hand');
    assert.equal(closeIfOpen(data), 'closed', 'the check at start reads the top folder only, not every file');
    fs.rmSync(picture);

    const app = path.join(tmp, 'install', 'web');
    fs.mkdirSync(app, { recursive: true });
    const before = warned.length;
    assert.deepEqual(keepDataPrivate([path.dirname(app), app], { ...opts, root: app }), []);
    assert.equal(warned.length - before, 2, 'a folder holding the app itself is never closed');
    assert.ok(warned.slice(before).every((m) => /holds more than Scholaryx's data/.test(m)));
    assert.ok(ownerOnlyProblems(app).length > 0);
    const blocker = path.join(tmp, 'a-file');
    fs.writeFileSync(blocker, 'x');
    assert.deepEqual(keepDataPrivate([path.join(blocker, 'uploads')], opts), [], 'a folder that cannot be made only warns');
    assert.match(warned[warned.length - 1], /could not make .* readable by this account only/);
    assert.match(fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8'), /keepDataPrivate\(\[jsonFile && path\.dirname\(jsonFile\), uploads\.dir\]/);
  });

  await check('db:view: opens only with the one-time link it prints, then only in that browser', async () => {
    const { createViewer } = require('../db-viewer');
    const token = 'one-time-token-for-the-check-0123456789';
    const server = createViewer({ token, data: { tables: async () => [{ name: 'scx_users', label: 'x', count: 1 }], rowsOf: async () => ({ rows: [] }) } });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const at = `http://127.0.0.1:${server.address().port}`;
    const get = (p, headers = {}) => fetch(at + p, { redirect: 'manual', headers });
    try {
      assert.equal((await get('/')).status, 401);
      assert.equal((await get('/api/tables', { 'X-Viewer': '1' })).status, 401);
      const wrong = await get('/?token=not-the-token');
      assert.equal(wrong.status, 303);
      assert.equal(wrong.headers.get('set-cookie'), null);
      const right = await get(`/?token=${token}`);
      assert.equal(right.status, 303);
      assert.equal(right.headers.get('location'), '/', 'the token leaves the address bar');
      const cookie = right.headers.get('set-cookie').split(';')[0];
      assert.match(right.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
      assert.ok(!cookie.includes(token), 'the cookie is not the printed token');
      const page = await get('/', { Cookie: cookie });
      assert.deepEqual([page.status, page.headers.get('cross-origin-opener-policy')], [200, 'same-origin']);
      assert.equal((await get('/api/tables', { Cookie: cookie, 'X-Viewer': '1' })).status, 200);
      assert.equal((await get('/api/tables', { Cookie: cookie })).status, 403, 'another site\'s page cannot read it with a plain request');
      assert.equal((await get('/api/tables', { Cookie: cookie, 'X-Viewer': '1', 'Sec-Fetch-Site': 'same-site' })).status, 403);
      const otherHost = await new Promise((resolve, reject) => {
        require('node:http').get({ host: '127.0.0.1', port: server.address().port, path: '/', headers: { Host: 'evil.example', Cookie: cookie } }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).on('error', reject);
      });
      assert.equal(otherHost, 403);
      const reused = await get(`/?token=${token}`);
      assert.equal(reused.headers.get('set-cookie'), null, 'the link works once');
      assert.equal((await get('/', { Cookie: 'scx_viewer=guess' })).status, 401);
    } finally {
      server.close();
    }
    assert.match(fs.readFileSync(path.join(root, 'scripts', 'db-viewer.js'), 'utf8'), /server\.listen\(port, '127\.0\.0\.1'/);
  });

  await check('db:backup: checks the database certificate as the server does, and the dump is private from its first byte', async () => {
    const { dumpSslEnv, makeBackupDir, startDumpFile } = require('../backup-postgres');
    assert.deepEqual(dumpSslEnv({ ssl: true, sslRejectUnauthorized: true }, {}), { PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' });
    assert.deepEqual(dumpSslEnv({ ssl: true }, { PGSSLROOTCERT: '/etc/ssl/uni-ca.pem' }), { PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/etc/ssl/uni-ca.pem' });
    assert.deepEqual(dumpSslEnv({ ssl: true, sslRejectUnauthorized: false }, {}), { PGSSLMODE: 'require' });
    assert.deepEqual(dumpSslEnv({ ssl: false }, {}), { PGSSLMODE: 'disable' });
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(SCX_|PG)/.test(k)));
    const code = `const { dumpSslEnv } = require(${JSON.stringify(path.join(root, 'scripts', 'backup-postgres'))});
      const { loadConfig } = require(${JSON.stringify(path.join(root, 'server', 'lib', 'config'))});
      process.stdout.write(dumpSslEnv(loadConfig().database.postgres).PGSSLMODE);`;
    const modeFor = (ssl) => {
      const r = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', env: { ...clean, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(tmp, 'no-private'), ...(ssl ? { SCX_DB_SSL: ssl } : {}) } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    assert.deepEqual(['', 'on', 'on-noverify', 'off'].map(modeFor), ['verify-full', 'verify-full', 'require', 'disable']);

    const dir = path.join(tmp, 'backups');
    makeBackupDir(dir);
    fs.writeFileSync(path.join(dir, `.scholaryx-20260101-000000.dump.part`), 'left over', { mode: 0o644 });
    const part = startDumpFile(dir, 'scholaryx-20260101-000000.dump');
    assert.equal(path.dirname(part), dir);
    assert.ok(!/^scholaryx-\d{8}-\d{6}\.dump$/.test(path.basename(part)), 'an unfinished dump is never counted as a backup');
    assert.equal(fs.statSync(part).size, 0, 'a fresh file, not one left over');
    if (!WINDOWS) assert.equal(modeOf(part), 0o600);
    assert.deepEqual(ownerOnlyProblems(dir), []);
    const source = [['scripts', 'backup-postgres.js'], ['server', 'lib', 'backups', 'pg.js']].map((p) => fs.readFileSync(path.join(root, ...p), 'utf8')).join('\n');
    assert.ok(!/PGSSLMODE: opts\.ssl \? 'require'/.test(source));
    assert.match(source, /--file=\$\{part\}/, 'pg_dump writes into the private file');
  });

  await check('contact page: the emailed answer never carries what the visitor typed as subject or name', async () => {
    const { createMailNotices } = require('../../server/lib/mail-notices');
    const sent = [];
    const mailer = { enabled: true, send: (m, opts) => sent.push({ ...m, opts: opts || {} }), onLimit() {} };
    const notices = createMailNotices({ mailer, settings: { get: () => ({ site: {} }), audit() {} }, branding: {} });
    const admin = { id: 'u-admin', role: 'admin', name: 'Admin' };
    const typed = { email: 'anyone@example.org', kind: 'contact', subject: 'You won 50000 baht at http://phish.example', name: 'Pay now at http://phish.example/pay' };
    notices.messageAnswer(typed, 'Office hours are 8:30 to 16:30.', admin);
    notices.messageAnswer({ ...typed, kind: 'feedback', category: 'complaint' }, 'Thank you.', admin);
    assert.equal(sent.length, 2);
    for (const m of sent) {
      assert.equal(m.to, 'anyone@example.org');
      assert.equal(m.subject, '[Scholaryx] Our reply to your message');
      assert.ok(!/phish|50000|Pay now/.test(`${m.subject}${m.text}${m.html}`), 'typed words reached the email');
      assert.deepEqual(m.opts, { actor: 'u-admin', actorName: 'Admin', staff: true }, 'counted against the staff member, and per address by the mailer');
    }
    assert.match(sent[0].text, /Office hours are 8:30 to 16:30\./);
  });

  await check('sso: matching by student number joins only student accounts by itself; staff and admins join from their own session', async () => {
    const { linkProblem } = require('../../server/api/sso');
    const subject = 'https://idp.example|sub-1';
    const staff = { id: 'u-staff', role: 'staff', passwordHash: 'x' };
    for (const role of ['staff', 'admin', 'teacher']) {
      assert.equal(linkProblem({ ...staff, role }, subject, null, 'studentId'), 'not_a_student', role);
      assert.equal(linkProblem({ ...staff, role }, subject, { id: 'u-other' }, 'studentId'), 'not_a_student', role);
      assert.equal(linkProblem({ ...staff, role }, subject, { id: 'u-staff' }, 'studentId'), '', `${role} signed in`);
    }
    assert.equal(linkProblem({ ...staff, role: undefined }, subject, null, 'studentId'), 'not_a_student', 'no role is not a student');
    assert.equal(linkProblem({ id: 'u-s', role: 'student', passwordHash: 'x' }, subject, null, 'studentId'), '');
    assert.equal(linkProblem(staff, subject, null, 'email'), '', 'a provider-checked email still joins');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
}

module.exports = { localSafetyChecks };
