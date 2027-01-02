'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const codeOf = (p) => p.then(() => 'ok', (e) => e.code || e.message);

async function endSessionsChecks({ check, root }) {
  await check('s13 security 1: an admin signs one person out on every device from the accounts page, with the password asked again, written to the change history, never for themselves', async () => {
    const { hashPassword } = require('../../server/lib/password');
    const { createSessionStore } = require('../../server/lib/session');
    const { createAuth } = require('../../server/lib/auth');
    const users = new Map([
      ['u1', { id: 'u1', studentId: 's-0001', name: 'S', email: 's1@example.edu', role: 'student', active: true, passwordHash: 'x' }],
      ['u2', { id: 'u2', studentId: 's-0002', name: 'T', email: 's2@example.edu', role: 'student', active: true, passwordHash: 'x' }],
      ['a1', { id: 'a1', studentId: 'admin', name: 'A', email: 'a@example.edu', role: 'admin', active: true, passwordHash: await hashPassword('the admin password 2569') }],
      ['h1', { id: 'h1', studentId: 'helper', name: 'H', email: 'h@example.edu', role: 'teacher', active: true, passwordHash: await hashPassword('the helper password 2569') }],
    ]);
    const db = {
      async findUserByLogin(id) { return [...users.values()].find((u) => u.studentId === id) || null; },
      async findUserById(id) { return users.has(id) ? { ...users.get(id) } : null; },
      async updateUser(id, patch) { users.set(id, { ...users.get(id), ...patch }); return { ...users.get(id) }; },
      async listUsers() { return [...users.values()]; },
      async listFaculties() { return []; },
    };
    const sessions = createSessionStore({ ttlHours: 8 });
    const auth = createAuth({ db, sessions, secureCookies: false });
    const history = [];
    const settings = { privateDir: '', audit: (e) => history.push(e), get: () => ({}) };
    const access = {
      require(user, right) {
        if (user.id === 'h1' && right === 'admin.users') {
          const err = new Error('forbidden');
          err.status = 403;
          err.code = 'forbidden';
          throw err;
        }
      },
      canManageAccount: () => true,
      adminCanHandleRequests: false,
      async reload() {},
    };
    const routes = {};
    require('../../server/api/users').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, { db, auth, settings, access });
    const end = routes['POST /api/admin/users/:id/sessions/end'];
    assert.equal(typeof end, 'function', 'the route exists');
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const s1 = [sessions.create('u1', 'Phone'), sessions.create('u1', 'Laptop')];
    const other = sessions.create('u2', 'Phone');
    const mine = sessions.create('a1', 'Desk');
    const call = (by, id, body) => codeOf(end({ req, res: {}, user: users.get(by), params: { id }, body }));
    assert.equal(await call('a1', 'u1', {}), 'proof_needed', 'the password is asked first');
    assert.equal(await call('a1', 'u1', { password: 'not the password 2569' }), 'wrong_password');
    assert.equal(await call('a1', 'a1', { password: 'the admin password 2569' }), 'cannot_change_self', 'own devices are ended from the profile instead');
    assert.equal(await call('h1', 'u1', { password: 'the helper password 2569' }), 'forbidden', 'only with the right to manage accounts');
    assert.equal(await call('a1', 'nobody', { password: 'the admin password 2569' }), 'not_found');
    assert.ok(s1.every((t) => sessions.get(t)), 'nothing ended before the password');
    assert.deepEqual(history.splice(0).map((e) => [e.action, e.by]), [['password_proof_failed', 'a1']], 'only the wrong password is written down');
    const out = await end({ req, res: {}, user: users.get('a1'), params: { id: 'u1' }, body: { password: 'the admin password 2569' } });
    assert.deepEqual(out, { ended: 2 });
    assert.ok(s1.every((t) => sessions.get(t) === null), 'both devices are signed out');
    assert.ok(sessions.get(other) && sessions.get(mine), 'other people stay signed in');
    assert.deepEqual(history.map((e) => [e.action, e.name, e.by]), [['user_sessions_ended', 's-0001: 2', 'a1']]);
  });

  await check('s13 security 1: the sign-out-everywhere action is locked in the demo, has its Thai and English text, and the accounts page calls it with the password dialog', async () => {
    const { createDemoGuard } = require('../../server/lib/demo-guard');
    const access = { role: (id) => id === 'admin', grantsAdmin: (id) => id === 'admin', holdsAdminRights: (u) => Boolean(u) && u.role === 'admin' };
    const guard = createDemoGuard({ access, protectedIds: ['u-demo'], uploadBytes: 1, quotaBytes: 1 });
    const tried = (args) => { try { guard.before(args); return 'ok'; } catch (err) { return err.code; } };
    assert.equal(tried({ method: 'POST', pathname: '/api/admin/users/u-demo/sessions/end' }), 'demo_locked');
    assert.equal(tried({ method: 'POST', pathname: '/api/admin/users/someone/sessions/end', user: { id: 'x', role: 'admin' } }), 'demo_locked');
    const en = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'en.json'), 'utf8'));
    const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
    for (const key of ['admin.users.endSessions', 'admin.users.endSessionsConfirm', 'admin.users.endSessionsDone', 'admin.audit.user_sessions_ended']) {
      assert.ok(en[key] && th[key] && en[key] !== th[key], key);
    }
    const page = fs.readFileSync(path.join(root, 'public', 'js', 'pages', 'admin-users.js'), 'utf8');
    assert.match(page, /withProof\(\(proof\) => api\(`\/admin\/users\/\$\{encodeURIComponent\(u\.id\)\}\/sessions\/end`/);
    assert.match(page, /t\('admin\.users\.endSessions'\)/);
  });
}

async function liveSettingsChecks({ check, root }) {
  await check('s13 security 3: a rate limit window from the config that is not a number, zero, negative or too long falls back to the default and the limit still holds', async () => {
    const { createRateLimits } = require('../../server/lib/rate-limits');
    const { createRateLimiter, windowMinutesOf } = require('../../server/lib/rate-limit');
    for (const windowMinutes of ['x', -5, 0, 10 ** 9, null, true]) {
      const limits = createRateLimits({ rateLimits: { api: { perAccount: 2, perAddress: 2, windowMinutes }, uploads: { maxPerWindow: 1, windowMinutes }, downloads: { maxPerWindow: 1, windowMinutes } } });
      const after = (name, key, times) => {
        let last = 'ok';
        for (let i = 0; i < times; i += 1) {
          try {
            limits.take(name, key);
            last = 'ok';
          } catch (err) {
            last = `${err.status}:${err.retryAfter > 0}`;
          }
        }
        return last;
      };
      assert.equal(after('account', 'acc-1', 3), '429:true', `api window ${JSON.stringify(windowMinutes)}`);
      assert.equal(after('uploads', 'acc-1', 2), '429:true', `uploads window ${JSON.stringify(windowMinutes)}`);
      assert.equal(after('downloads', 'acc-1', 2), '429:true', `downloads window ${JSON.stringify(windowMinutes)}`);
    }
    assert.equal(windowMinutesOf('15', 1), 15);
    assert.equal(windowMinutesOf(0.5, 1), 0.5);
    assert.equal(windowMinutesOf(7 * 24 * 60 + 1, 1), 1, 'a window past a week would overflow the sweep timer');
    for (const bad of ['x', 0, -1, NaN, Infinity, 10 ** 9]) {
      assert.throws(() => createRateLimiter({ max: 1, windowMinutes: bad }), TypeError, `createRateLimiter ${bad}`);
    }
  });

  await check('s13 security 3: sign-in, passkey and contact-form limits read their window through the same guard', async () => {
    for (const file of ['server/api/auth.js', 'server/api/passkey.js']) {
      const src = fs.readFileSync(path.join(root, file), 'utf8');
      assert.match(src, /windowMinutesOf\(security\.loginWindowMinutes, 15\)/, file);
      assert.doesNotMatch(src, /security\.loginWindowMinutes \|\| 15/, file);
    }
    assert.match(fs.readFileSync(path.join(root, 'server/lib/messages.js'), 'utf8'), /windowMinutesOf\(positive\(given\.windowMinutes/);
  });

  await check('s13 security 3: a live site lists every unsafe setting it refuses (no code for admins, mail without TLS, made-up leave form, key over http, believing any X-Forwarded-For, no https address) and a proper Cloudflare set-up passes', async () => {
    const { liveProblems, refuseUnsafeLive } = require('../../server/lib/live-guard');
    const https = { get: () => ({ site: { publicUrl: 'https://docs.example.ac.th' } }) };
    const noUrl = { get: () => ({ site: {} }) };
    const good = { server: { host: '127.0.0.1', trustProxy: 'cloudflare', trustedProxies: [] } };
    assert.deepEqual(liveProblems({ env: {}, app: good, settings: https }), { refuse: [], warn: [] });
    assert.deepEqual(liveProblems({ env: { SCX_TWO_FACTOR_ROLES: 'admin,staff,teacher' }, app: good, settings: https }).refuse, []);
    const refused = (env, app = good, settings = https) => liveProblems({ env, app, settings }).refuse.join(' | ');
    assert.match(refused({ SCX_TWO_FACTOR_ROLES: '' }), /SCX_TWO_FACTOR_ROLES leaves out admin and staff/);
    assert.match(refused({ SCX_TWO_FACTOR_ROLES: 'admin' }), /leaves out staff/);
    assert.match(refused({ SCX_SMTP_INSECURE: '1' }), /SCX_SMTP_INSECURE/);
    assert.match(refused({ SCX_WORKFLOW_DEMO: '1' }), /SCX_WORKFLOW_DEMO/);
    assert.match(refused({ SCX_TRANSLATE_API_URL: 'http://127.0.0.1:9/v1/messages' }), /SCX_TRANSLATE_API_URL/);
    assert.equal(refused({ SCX_TRANSLATE_API_URL: 'https://api.example.org/v1/messages' }), '');
    assert.match(refused({}, { server: { host: '0.0.0.0', trustProxy: true, trustedProxies: [] } }), /SCX_TRUST_PROXY=true/);
    assert.equal(refused({}, { server: { host: '0.0.0.0', trustProxy: true, trustedProxies: ['10.0.0.5'] } }), '');
    assert.equal(refused({}, { server: { host: '127.0.0.1', trustProxy: true } }), '');
    assert.match(refused({}, good, noUrl), /without an https address/);
    assert.equal(refused({}, { server: { ...good.server, secureCookies: true } }, noUrl), '');
    const warned = liveProblems({ env: { SCX_IDLE_MINUTES: 'admin=600', SCX_ALLOW_PLAIN_STORAGE: '1' }, app: { server: { host: '0.0.0.0', trustProxy: 'cloudflare' } }, settings: https }).warn.join(' | ');
    assert.match(warned, /SCX_TRUST_PROXY=cloudflare while the server listens on 0\.0\.0\.0/);
    assert.match(warned, /SCX_IDLE_MINUTES/);
    assert.match(warned, /SCX_ALLOW_PLAIN_STORAGE/);
    const quiet = { warn() {} };
    assert.throws(() => refuseUnsafeLive({ env: { SCX_SMTP_INSECURE: '1', SCX_WORKFLOW_DEMO: '1' }, app: good, settings: https, log: quiet }), (err) => err.code === 'unsafe_live_settings' && /SCX_SMTP_INSECURE[\s\S]*SCX_WORKFLOW_DEMO/.test(err.message));
  });

  await check('s13 security 3: a live server (NODE_ENV=production) started with two-step sign-in turned off for admins stops before it opens the database', async () => {
    const { spawn } = require('node:child_process');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-s13-live-'));
    try {
      const child = spawn(process.execPath, ['server/index.js'], {
        cwd: root,
        env: {
          ...process.env, NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'json',
          SCX_JSON_FILE: path.join(tmp, 'db.json'), SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_UPLOAD_DIR: path.join(tmp, 'uploads'),
          SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_SMTP_URL: '',
          SCX_PUBLIC_URL: 'https://docs.example.ac.th', SCX_TWO_FACTOR_ROLES: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let log = '';
      child.stdout.on('data', (d) => { log += d; });
      child.stderr.on('data', (d) => { log += d; });
      const code = await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('timeout'); }, 30000);
        child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
      });
      assert.notEqual(code, 'timeout', log.slice(-800));
      assert.notEqual(code, 0, log.slice(-800));
      assert.match(log, /SCX_TWO_FACTOR_ROLES leaves out admin and staff/, log.slice(-800));
      assert.equal(fs.existsSync(path.join(tmp, 'db.json')), false, 'no database was made');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

const newKey = () => require('node:crypto').randomBytes(32).toString('base64url');
const KEY_LINES = ['SCX_FILES_KEY', 'SCX_2FA_KEY', 'SCX_RECORDS_KEY'];

function readSecrets(dir) {
  const { parseEnv } = require('../../server/lib/settings');
  return parseEnv(fs.readFileSync(path.join(dir, 'secrets.env'), 'utf8'));
}

function writeSecrets(dir, values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${JSON.stringify(v)}`);
  fs.writeFileSync(path.join(dir, 'secrets.env'), `${lines.join('\n')}\n`, { mode: 0o600 });
}

function toolEnv(w) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SCX_') && k !== 'NODE_ENV'));
  return {
    ...env, NODE_ENV: 'development', SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: w.privateDir, SCX_UPLOAD_DIR: w.uploads, SCX_SITE_DIR: path.join(w.tmp, 'site'),
    SCX_BACKUP_DIR: path.join(w.tmp, 'backups'), SCX_DB_ADAPTER: w.adapter, SCX_DB_SSL: 'off',
    ...(w.adapter === 'json' ? { SCX_JSON_FILE: w.jsonFile } : { SCX_DB_URL: w.dbUrl }),
  };
}

function tool(root, w, args) {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, ['scripts/rotate-keys.js', ...args], { cwd: root, env: toolEnv(w), encoding: 'utf8', timeout: 120000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

function secretsStub(keys) {
  let overrides = {};
  return {
    secret: (name) => keys[name] || '',
    setSecret(name, value) { keys[name] = value; },
    getOverrides: () => JSON.parse(JSON.stringify(overrides)),
    saveOverrides(next) { overrides = JSON.parse(JSON.stringify(next)); },
    privateDir: '',
  };
}

async function openWorldDb(root, w) {
  const { createDb } = require('../../server/db');
  const { SAMPLE_SEED } = require('../lib/fixtures');
  if (w.adapter === 'json') return createDb({ adapter: 'json', json: { file: w.jsonFile, seed: SAMPLE_SEED } }, { root });
  return createDb({ adapter: 'postgres', postgres: { url: w.dbUrl, ssl: false, poolSize: 2 } }, { root });
}

async function rotationRoundTrip({ check, root, adapter, dbUrl = '' }) {
  const vault = require('../../server/lib/vault');
  const S = require('../../server/lib/records/store');
  const F = require('../../server/lib/records/fields');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `scx-s13-rotate-${adapter}-`));
  const w = { tmp, adapter, dbUrl, privateDir: path.join(tmp, 'private'), uploads: path.join(tmp, 'uploads'), jsonFile: path.join(tmp, 'db.json') };
  fs.mkdirSync(w.privateDir, { recursive: true, mode: 0o700 });
  const old = { SCX_FILES_KEY: newKey(), SCX_2FA_KEY: newKey(), SCX_RECORDS_KEY: newKey() };
  writeSecrets(w.privateDir, { ...old, SCX_AUDIT_KEY: newKey(), SCX_SIGNING_KEY: newKey() });
  const foreignKey = require('node:crypto').randomBytes(32);
  const plain = {
    upload: Buffer.from(`%PDF-1.4 upload ${adapter} ${'x'.repeat(4000)}`),
    evidence: Buffer.from(`evidence ${adapter}`),
    imported: Buffer.from(JSON.stringify({ rows: [1, 2, 3] })),
    totp: 'JBSWY3DPEHPK3PXP',
    phone: '+66 81 234 5678',
  };
  const files = {
    upload: path.join(w.uploads, 's-1', 'requests', 'SCX-1', 'a.pdf'),
    evidence: path.join(w.uploads, 's-1', 'records', 'e.png'),
    imported: path.join(w.privateDir, 'imports', 'aaaaaaaaaaaaaaaa-1.bin'),
    stranger: path.join(w.uploads, 's-1', 'requests', 'SCX-1', 'b.pdf'),
    applicant: path.join(w.uploads, 'admissions', 'ap1', 'f1'),
  };
  for (const f of Object.values(files)) fs.mkdirSync(path.dirname(f), { recursive: true });
  let student;
  let fieldKeys;
  let changeId;
  try {
    await check(`s13 security 2 (${adapter}): data sealed with the old keys (uploaded files, records evidence, import files, two-step secrets, student records and a waiting record change) is in place`, async () => {
      const db = await openWorldDb(root, w);
      try {
        const stub = secretsStub({ ...old });
        await vault.startKeys({ settings: stub, db, uploadsDir: w.uploads, log: { log() {}, warn() {}, error() {} } });
        vault.useSecrets(stub);
        fs.writeFileSync(files.upload, vault.seal('files', plain.upload), { mode: 0o600 });
        fs.writeFileSync(files.evidence, vault.seal('records', plain.evidence), { mode: 0o600 });
        fs.writeFileSync(files.imported, vault.seal('files', plain.imported), { mode: 0o600 });
        fs.writeFileSync(files.stranger, vault.sealBuffer(foreignKey, Buffer.from('another key')), { mode: 0o600 });
        fs.writeFileSync(files.applicant, vault.sealBuffer(foreignKey, Buffer.from('applicant key')), { mode: 0o600 });
        await vault.startRecordsKey({ settings: stub, db, log: { log() {}, warn() {}, error() {} } });
        student = await db.createUser({ studentId: `s13-rot-${adapter}`, email: `s13-rot-${adapter}@example.org`, name: 'ทดสอบ หมุนกุญแจ', faculty: '', passwordHash: 'x', role: 'student' });
        assert.ok(student && student.id, 'a student');
        await db.updateUser(student.id, { twoFactor: { enabled: true, secret: vault.sealText('twoFactor', plain.totp), backup: [] } });
        const secretField = [...F.BY_KEY.keys()].find((k) => !F.OPEN_KEYS.has(k) && !F.DERIVED.has(k));
        fieldKeys = ['name.th', secretField];
        const store = S.createStore({ db, log: { warn() {} } });
        const rec = await store.writeRecord(student, (v) => ({ ...v, 'name.th': 'ทดสอบ หมุนกุญแจ', [secretField]: plain.phone }));
        assert.equal(rec.values[secretField], plain.phone);
        changeId = `rc_s13_${adapter}`;
        await db.createRecordChange({ id: changeId, userId: student.id, kind: 'change', group: 's13', fields: fieldKeys, sealed: vault.sealText('records', JSON.stringify({ to: 'x' })), baseVersion: rec.version, baseHash: S.hashOf(student.id, rec.values, fieldKeys), status: 'pending', createdBy: student.id });
      } finally {
        if (typeof db.close === 'function') await db.close();
      }
    });

    await check(`s13 security 2 (${adapter}): status and dry runs change nothing; start keeps the old keys as *_PREVIOUS, and data under either key reads while the change runs`, async () => {
      const before = fs.readFileSync(files.upload);
      const status = tool(root, w, ['status']);
      assert.equal(status.code, 0, status.out);
      assert.match(status.out, /SCX_FILES_KEY: in use/);
      assert.match(status.out, /sealed with the key in use: SCX_FILES_KEY [1-9]\d*, SCX_2FA_KEY [1-9]\d*, SCX_RECORDS_KEY [1-9]\d*/);
      assert.match(status.out, /not one of these \(left as it is\): 1\b/, 'the file under another key is counted, the applicants\' folder is left out');
      const dry = tool(root, w, ['start', '--dry-run']);
      assert.equal(dry.code, 0, dry.out);
      assert.deepEqual(readSecrets(w.privateDir).SCX_FILES_KEY, old.SCX_FILES_KEY, 'a dry run makes no key');
      const started = tool(root, w, ['start']);
      assert.equal(started.code, 0, started.out);
      const plan = tool(root, w, ['run', '--dry-run']);
      assert.equal(plan.code, 0, plan.out);
      assert.match(plan.out, /would be sealed again: SCX_FILES_KEY [1-9]\d*, SCX_2FA_KEY [1-9]\d*, SCX_RECORDS_KEY [1-9]\d*/);
      assert.ok(fs.readFileSync(files.upload).equals(before), 'a dry run seals nothing again');
      const keys = readSecrets(w.privateDir);
      for (const name of KEY_LINES) {
        assert.equal(keys[`${name}_PREVIOUS`], old[name], `${name}_PREVIOUS is the old key`);
        assert.ok(keys[name] && keys[name] !== old[name], `${name} is new`);
      }
      assert.equal(tool(root, w, ['start']).code, 0, 'starting again changes nothing');
      assert.deepEqual(readSecrets(w.privateDir), keys);
      vault.useSecrets(secretsStub({ ...keys }));
      assert.ok(vault.open('files', fs.readFileSync(files.upload)).equals(plain.upload), 'the old key still reads');
      const during = vault.seal('files', Buffer.from('written while the change runs'));
      assert.throws(() => vault.openBuffer(vault.keyFromRaw(old.SCX_FILES_KEY), during), 'new data uses the new key');
      fs.writeFileSync(path.join(w.uploads, 's-1', 'requests', 'SCX-1', 'c.pdf'), during, { mode: 0o600 });
      const db = await openWorldDb(root, w);
      try {
        const stub = secretsStub({ ...keys });
        await vault.startKeys({ settings: stub, db, uploadsDir: w.uploads, log: { log() {}, warn() {}, error() {} } });
        vault.useSecrets(stub);
        assert.equal(await vault.startRecordsKey({ settings: stub, db, log: { log() {}, warn() {}, error() {} } }), 'ok', 'the server starts in the middle of the change');
        const rec = await S.createStore({ db, log: { warn() {} } }).readRecord(student);
        assert.equal(rec.values[fieldKeys[1]], plain.phone);
        assert.equal(S.hashOf(student.id, rec.values, fieldKeys), (await db.getRecordChange(changeId)).baseHash, 'a waiting change still matches its record');
      } finally {
        if (typeof db.close === 'function') await db.close();
      }
    });

    await check(`s13 security 2 (${adapter}): run stops after --limit and goes on where it stopped, a half-written copy is cleaned, finish refuses while old data is left`, async () => {
      fs.writeFileSync(`${files.upload}.scx-rotating-tmp`, 'half');
      const part = tool(root, w, ['run', '--limit', '1']);
      assert.equal(part.code, 0, part.out);
      assert.match(part.out, /Stopped after 1 item/);
      assert.equal(fs.existsSync(`${files.upload}.scx-rotating-tmp`), false, 'the half-written copy is gone');
      const early = tool(root, w, ['finish']);
      assert.notEqual(early.code, 0, early.out);
      assert.match(early.out, /still sealed with an old key/);
      assert.ok(readSecrets(w.privateDir).SCX_FILES_KEY_PREVIOUS, 'nothing retired');
      const rest = tool(root, w, ['run']);
      assert.equal(rest.code, 0, rest.out);
      assert.match(rest.out, /Done\. Next: npm run keys:rotate -- finish/);
      const again = tool(root, w, ['run', '--dry-run']);
      assert.match(again.out, /would be sealed again: SCX_FILES_KEY 0, SCX_2FA_KEY 0, SCX_RECORDS_KEY 0/, again.out);
      assert.equal(tool(root, w, ['finish', '--dry-run']).code, 0);
      assert.ok(readSecrets(w.privateDir).SCX_FILES_KEY_PREVIOUS, 'a dry finish retires nothing');
    });

    await check(`s13 security 2 (${adapter}): a finish stopped half way keeps the server from starting; finishing again retires the old keys, and everything written under them reads with the new keys alone`, async () => {
      const keys = readSecrets(w.privateDir);
      fs.writeFileSync(path.join(w.privateDir, vault.ROTATION_NOTE), '{"stage":"finish"}\n');
      const stub = secretsStub({ ...keys });
      await assert.rejects(vault.startKeys({ settings: { ...stub, privateDir: w.privateDir }, db: null, log: { log() {}, warn() {}, error() {} } }), (err) => err.code === 'vault_key' && /stopped half way/.test(err.message));
      const done = tool(root, w, ['finish']);
      assert.equal(done.code, 0, done.out);
      assert.equal(fs.existsSync(path.join(w.privateDir, vault.ROTATION_NOTE)), false);
      const after = readSecrets(w.privateDir);
      for (const name of KEY_LINES) {
        assert.equal(after[`${name}_PREVIOUS`], undefined, `${name}_PREVIOUS is gone`);
        assert.equal(after[name], keys[name]);
      }
      const retired = fs.readFileSync(path.join(w.privateDir, 'retired-keys.txt'), 'utf8');
      for (const name of KEY_LINES) assert.ok(retired.includes(`${name} ${old[name]}`), `${name} kept for older backups`);
      if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(w.privateDir, 'retired-keys.txt')).mode & 0o077, 0);
      const audit = fs.readFileSync(path.join(w.privateDir, 'admin-audit.log'), 'utf8');
      assert.match(audit, /keys_rotation_started/);
      assert.match(audit, /keys_rotation_finished/);

      const onlyNew = secretsStub({ ...after });
      vault.useSecrets(onlyNew);
      assert.ok(vault.open('files', fs.readFileSync(files.upload)).equals(plain.upload));
      assert.ok(vault.open('records', fs.readFileSync(files.evidence)).equals(plain.evidence));
      assert.ok(vault.open('files', fs.readFileSync(files.imported)).equals(plain.imported));
      for (const f of [files.upload, files.evidence, files.imported]) {
        assert.throws(() => vault.openBuffer(vault.keyFromRaw(old.SCX_FILES_KEY), fs.readFileSync(f)));
        assert.throws(() => vault.openBuffer(vault.keyFromRaw(old.SCX_RECORDS_KEY), fs.readFileSync(f)));
        if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o077, 0, 'still owner only');
      }
      assert.equal(vault.openBuffer(foreignKey, fs.readFileSync(files.stranger)).toString(), 'another key', 'data under another key is left alone');
      assert.equal(vault.openBuffer(foreignKey, fs.readFileSync(files.applicant)).toString(), 'applicant key');
      const db = await openWorldDb(root, w);
      try {
        const log = { log() {}, warn() {}, error() {} };
        await vault.startKeys({ settings: onlyNew, db, uploadsDir: w.uploads, log });
        vault.useSecrets(onlyNew);
        assert.equal(await vault.startRecordsKey({ settings: onlyNew, db, log }), 'ok', 'the stored checks are the new keys');
        const user = await db.findUserById(student.id);
        assert.equal(vault.openText('twoFactor', user.twoFactor.secret), plain.totp);
        const rec = await S.createStore({ db, log: { warn() {} } }).readRecord(student);
        assert.equal(rec.values[fieldKeys[1]], plain.phone);
        const change = await db.getRecordChange(changeId);
        assert.equal(change.status, 'pending');
        assert.equal(S.hashOf(student.id, rec.values, fieldKeys), change.baseHash, 'the waiting change still matches its record under the new key');
        assert.equal(JSON.parse(vault.openText('records', change.sealed)).to, 'x');
        const wrong = secretsStub({ ...after, SCX_FILES_KEY: old.SCX_FILES_KEY });
        await assert.rejects(vault.startKeys({ settings: wrong, db, uploadsDir: w.uploads, log }), (err) => err.code === 'vault_key', 'the old key alone is refused now');
      } finally {
        if (typeof db.close === 'function') await db.close();
      }
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function rotationUnitChecks({ check }) {
  await check('s13 security 2: sealed text with a short prefix, inside nested data, keeps its form when sealed again; text that only looks sealed is left alone; the demo derives its previous key the same way', async () => {
    const vault = require('../../server/lib/vault');
    const R = require('../../server/lib/key-rotation');
    const sm = require('../../server/lib/site-mode');
    const raws = { current: { files: newKey() }, previous: { files: newKey() } };
    const ring = R.ringFrom(raws);
    const oldKey = vault.keyFromRaw(raws.previous.files);
    const sealed = vault.sealBuffer(oldKey, Buffer.from('note')).toString('base64');
    const count = R.createCount();
    const data = { a: [`s1:${sealed}`, { b: sealed }], c: 'U0NYRTE but not sealed', f: `${sealed.slice(0, 40)}AAAA`, d: 7, e: null };
    const r = R.rotateJson(ring, data, count);
    assert.equal(r.changed, true);
    assert.match(r.value.a[0], /^s1:U0NYRT[EFGH]/);
    assert.equal(r.value.f, data.f, 'cut sealed text that does not open is left as it is');
    assert.equal(vault.openBuffer(vault.keyFromRaw(raws.current.files), Buffer.from(r.value.a[0].slice(3), 'base64')).toString(), 'note');
    assert.equal(vault.openBuffer(vault.keyFromRaw(raws.current.files), Buffer.from(r.value.a[1].b, 'base64')).toString(), 'note');
    assert.equal(r.value.c, data.c);
    assert.deepEqual([count.resealed.files, count.other], [2, 1]);
    assert.equal(R.rotateJson(ring, r.value, R.createCount()).changed, false, 'a second pass changes nothing');
    const same = R.ringFrom({ current: { files: raws.current.files }, previous: { files: raws.current.files } });
    assert.deepEqual(R.rotating(same), [], 'the same key twice is not a change');
    const keep = { real: process.env.SCX_FILES_KEY, prev: process.env.SCX_FILES_KEY_PREVIOUS };
    try {
      process.env.SCX_FILES_KEY = raws.previous.files;
      const derivedOld = sm.demoSecret('SCX_FILES_KEY');
      process.env.SCX_FILES_KEY = raws.current.files;
      process.env.SCX_FILES_KEY_PREVIOUS = raws.previous.files;
      assert.equal(sm.demoSecret('SCX_FILES_KEY_PREVIOUS'), derivedOld, 'the demo reads its older data during the change');
      assert.notEqual(sm.demoSecret('SCX_FILES_KEY'), derivedOld);
    } finally {
      if (keep.real === undefined) delete process.env.SCX_FILES_KEY;
      else process.env.SCX_FILES_KEY = keep.real;
      if (keep.prev === undefined) delete process.env.SCX_FILES_KEY_PREVIOUS;
      else process.env.SCX_FILES_KEY_PREVIOUS = keep.prev;
    }
  });

  await check('s13 security 2: the tool computes a record change\'s digest exactly as the records system does', async () => {
    const vault = require('../../server/lib/vault');
    const S = require('../../server/lib/records/store');
    const R = require('../../server/lib/key-rotation');
    const raw = newKey();
    vault.useSecrets(secretsStub({ SCX_RECORDS_KEY: raw }));
    const values = { 'name.th': 'ก ข', 'name.en': 'A B', level: 'bachelor' };
    const fields = ['name.en', 'level', 'name.th', 'missing'];
    assert.equal(vault.digestWith(vault.keyFromRaw(raw), R.digestText('u1', values, fields)), S.hashOf('u1', values, fields));
  });
}

async function rotationChecks({ check, root }) {
  await rotationUnitChecks({ check, root });
  await rotationRoundTrip({ check, root, adapter: 'json' });
  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    const pg = require('pg');
    const schema = `scx_rot_${require('node:crypto').randomBytes(4).toString('hex')}`;
    const admin = new pg.Client({ connectionString: process.env.SCX_DB_URL });
    await admin.connect();
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      const url = new URL(process.env.SCX_DB_URL);
      url.searchParams.set('options', `-c search_path=${schema}`);
      await rotationRoundTrip({ check, root, adapter: 'postgres', dbUrl: url.toString() });
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await admin.end();
    }
  }
}

function walkFiles(dir, pattern, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, pattern, out);
    else if (pattern.test(e.name)) out.push(full);
  }
  return out;
}

async function envExampleChecks({ check, root }) {
  await check('s13 security 4: .env.example describes every SCX_ setting the server and the npm tools read, nothing else, and gives no value', async () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const tools = Object.entries(pkg.scripts).filter(([name]) => !name.startsWith('check'))
      .map(([, cmd]) => /node (?:--watch )?(\S+\.js)/.exec(cmd)).filter(Boolean).map((m) => path.join(root, m[1]));
    const files = [...walkFiles(path.join(root, 'server'), /\.js$/), ...new Set(tools)];
    const source = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const NOT_SETTINGS = { SCX_CONFLICT: 'an error code', SCX_SERVER_RUNNING: 'an error code', SCX_CYBERMAIL_API_KEY: 'a retired secret name, kept quiet when an old secrets.env has it' };
    for (const [name, why] of Object.entries(NOT_SETTINGS)) {
      assert.doesNotMatch(source, new RegExp(`process\\.env(\\.${name}\\b|\\[['"]${name}['"]\\])`), `${name} is ${why}, never read as a setting`);
    }
    const read = new Set([...source.matchAll(/\bSCX_[A-Z0-9_]*[A-Z0-9]\b/g)].map((m) => m[0]).filter((n) => !(n in NOT_SETTINGS)));
    const example = fs.readFileSync(path.join(root, '..', '.env.example'), 'utf8');
    const described = new Set([...example.matchAll(/\bSCX_[A-Z0-9_]*[A-Z0-9]\b/g)].map((m) => m[0]));
    assert.deepEqual([...read].filter((n) => !described.has(n)).sort(), [], 'read by the code but missing from .env.example');
    const fromFile = (n) => n.endsWith('_FILE') && read.has(n.slice(0, -'_FILE'.length));
    assert.deepEqual([...described].filter((n) => !read.has(n) && !fromFile(n)).sort(), [], 'in .env.example but read nowhere');
    const filled = example.split(/\r?\n/).filter((l) => /^#?\s*SCX_[A-Z0-9_]+=\S/.test(l));
    assert.deepEqual(filled, [], 'every SCX_ line is empty');
    for (const name of ['SCX_SSO_PRIVATE_HOSTS', 'SCX_FILES_KEY_PREVIOUS', 'SCX_2FA_KEY_PREVIOUS', 'SCX_RECORDS_KEY_PREVIOUS']) assert.ok(described.has(name), name);
  });
}

async function s13SecurityChecks({ check, root }) {
  await envExampleChecks({ check, root });
  await endSessionsChecks({ check, root });
  await liveSettingsChecks({ check, root });
  await rotationChecks({ check, root });
}

module.exports = { s13SecurityChecks };
