'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { useSampleConfig } = require('../lib/fixtures');

const REGISTRY = 'https://registry.npmjs.org/';

function lockProblems(file) {
  const lock = JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = [];
  if (!(lock.lockfileVersion >= 2)) problems.push(`lockfileVersion ${lock.lockfileVersion}`);
  for (const [name, entry] of Object.entries(lock.packages || {})) {
    if (!name || entry.link) continue;
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(REGISTRY)) problems.push(`${name} comes from ${entry.resolved || 'nowhere'}`);
    if (typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity)) problems.push(`${name} has no sha512 integrity`);
  }
  return problems;
}

function legacyHash(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt}$${key.toString('base64url')}`;
}

async function loginBench(users, { protectedIds = [] } = {}) {
  const { createNetwork } = require('../../server/lib/network');
  const settings = { privateDir: '', get: () => ({ security: {} }), audit() {}, secret: () => '' };
  const db = {
    async findUserByLogin(id) { const u = users.find((x) => x.studentId === id); return u ? { ...u } : null; },
    async findUserById(id) { const u = users.find((x) => x.id === id); return u ? { ...u } : null; },
    async updateUser(id, patch) { const u = users.find((x) => x.id === id); Object.assign(u, patch); return { ...u }; },
  };
  const routes = {};
  const registered = require('../../server/api/auth').register((method, url, handler) => { routes[`${method} ${url}`] = handler; }, {
    db,
    auth: { startSession() {} },
    config: { app: { server: {}, security: {} } },
    settings,
    access: { homePath: () => '/edu/' },
    secondStep: { begin() {} },
    network: createNetwork({ settings }),
    demoGuard: { isProtected: (u) => protectedIds.includes(u.id) },
  });
  const login = (identifier, password) => routes['POST /api/auth/login']({
    req: { headers: {}, socket: { remoteAddress: '203.0.113.9' } },
    res: {},
    body: { identifier, password },
  });
  return { login, db, flush: registered.flush };
}

async function hardeningSupplyChecks({ check, root }) {
  const repo = path.join(root, '..');

  await check('supply: every package in the web and app lock files comes from the npm registry over https with a sha512 integrity hash', async () => {
    for (const file of [path.join(root, 'package-lock.json'), path.join(repo, 'app', 'package-lock.json')]) {
      if (!fs.existsSync(file)) continue;
      assert.deepEqual(lockProblems(file), [], path.relative(repo, file));
    }
  });

  await check('supply: the app pins exact package versions and the web server needs no package but the PostgreSQL driver', async () => {
    const appPkg = path.join(repo, 'app', 'package.json');
    if (fs.existsSync(appPkg)) {
      const pkg = JSON.parse(fs.readFileSync(appPkg, 'utf8'));
      for (const [name, range] of Object.entries({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) assert.match(range, /^\d+\.\d+\.\d+$/, `${name} ${range}`);
    }
    const web = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(web.dependencies || {}), ['pg']);
    assert.deepEqual(Object.keys(web.devDependencies || {}), []);
  });

  await check('supply: the pages ship no copied third-party script library (all front-end code is the project\'s own)', async () => {
    const found = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const at = path.join(dir, e.name);
        if (e.isDirectory()) walk(at);
        else if (/\.(m?js)$/.test(e.name) && (/\.min\.m?js$/.test(e.name) || /@license|\(c\) \d{4}|jQuery v\d/.test(fs.readFileSync(at, 'utf8').slice(0, 4000)))) found.push(path.relative(root, at));
      }
    };
    walk(path.join(root, 'public'));
    assert.deepEqual(found, []);
  });

  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' });
  if (git.status === 0) {
    await check('secrets: git ignores private keys, signing keystores, backups, dumps, scratch folders and npm tokens wherever they are put', async () => {
      const must = [
        'secrets.env', 'web/secrets.env', '.env', 'web/.env.local', 'web/scholaryx-private/secrets.env', 'scholaryx-backups/a.dump',
        'web/reports/r.md', 'web/key.pem', 'app/release.p12', 'app/release.pfx', 'app/android/app/release.jks', 'app/release.keystore',
        'web/id_rsa', 'web/id_ed25519', 'app/.npmrc', 'web/.npmrc', 'web/data/backup.enc', 'docs/scholaryx-20261212-010000.dump',
        'web/data/db.json.bak', 'web/server/x.sql.gz', 'web/_scratch/note.md', 'web/_chat_history/x.md', 'web/heap.heapsnapshot',
        'web/data/db.json', 'web/data/uploads/a.pdf', 'web/data/sample/private/settings.json',
      ];
      const out = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: repo, input: must.join('\n'), encoding: 'utf8' });
      const ignored = new Set(out.stdout.split('\n').filter(Boolean));
      assert.deepEqual(must.filter((p) => !ignored.has(p)), []);
      const kept = ['web/server/db/schema.postgres.sql', 'web/data/seed.json', '.env.example', 'web/package-lock.json'];
      const out2 = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: repo, input: kept.join('\n'), encoding: 'utf8' });
      assert.equal(out2.stdout.trim(), '', 'the files the project needs stay in git');
    });
  }

  const password = require('../../server/lib/password');

  await check('crypto: new password hashes use scrypt with at least the OWASP minimum work (N 2^14, r 8, p 5 or an equal setting)', async () => {
    const stored = await password.hashPassword('Long-river-stone-2569');
    const [algo, cost, salt, hash] = stored.split('$');
    assert.equal(algo, 'scrypt');
    const [N, r, p] = cost.split(':').map(Number);
    assert.ok(N >= 16384 && r >= 8 && N * r * p >= 16384 * 8 * 5, cost);
    assert.ok(Buffer.from(salt, 'base64url').length >= 16, 'salt of 16 bytes or more');
    assert.equal(Buffer.from(hash, 'base64url').length, 64);
    assert.equal(await password.verifyPassword('Long-river-stone-2569', stored), true);
    assert.equal(await password.verifyPassword('Long-river-stone-2568', stored), false);
    assert.notEqual(await password.hashPassword('Long-river-stone-2569'), stored, 'a new salt every time');
  });

  await check('crypto: password hashes take at least 32 MB each (scrypt N 2^15 with p 3), and one saved with less is moved at the next sign-in', async () => {
    const [N, r, p] = (await password.hashPassword('Long-river-stone-2569')).split('$')[1].split(':').map(Number);
    assert.ok(N >= 2 ** 15 && r >= 8 && p >= 3, `${N}:${r}:${p}`);
    const salt = crypto.randomBytes(16).toString('base64url');
    const five = `scrypt$16384:8:5$${salt}$${crypto.scryptSync('Long-river-stone-2569', salt, 64, { N: 16384, r: 8, p: 5 }).toString('base64url')}`;
    assert.equal(await password.verifyPassword('Long-river-stone-2569', five), true);
    assert.equal(password.needsRehash(five), true);
  });

  await check('crypto: many sign-ins at once work out two hashes at a time, so files are still read quickly; past the longest line a sign-in is told to try again', async () => {
    const turns = require('../../server/lib/hash-turns');
    const totp = require('../../server/lib/totp');
    assert.ok(turns.AT_ONCE <= 2);
    const stored = await password.hashPassword('Long-river-stone-2569');
    const real = crypto.scrypt;
    let inside = 0;
    let most = 0;
    crypto.scrypt = (text, salt, length, options, done) => {
      inside += 1;
      most = Math.max(most, inside);
      return real(text, salt, length, options, (...out) => { inside -= 1; done(...out); });
    };
    try {
      const work = [...Array.from({ length: 24 }, () => password.verifyPassword('a guess', stored)), totp.newBackupCodes(4)];
      const reads = [];
      for (let i = 0; i < 10; i += 1) {
        const from = performance.now();
        await fs.promises.readFile(__filename);
        reads.push(performance.now() - from);
      }
      assert.ok(inside > 0, 'the hashes were still under way');
      assert.ok(reads.toSorted((a, b) => a - b)[5] < 50, `reading a file took ${reads.map(Math.round).join(' ')} ms`);
      const out = await Promise.all(work);
      assert.equal(most, turns.AT_ONCE);
      assert.deepEqual([out.slice(0, 24).some(Boolean), out[24].hashes.length], [false, 4]);

      crypto.scrypt = (text, salt, length, options, done) => setImmediate(done, null, Buffer.alloc(length));
      const flood = await Promise.allSettled(Array.from({ length: turns.WAITING_MOST + turns.AT_ONCE + 5 }, () => password.verifyPassword('a guess', stored)));
      const refused = flood.filter((r) => r.status === 'rejected').map((r) => r.reason);
      assert.equal(refused.length, 5);
      assert.ok(refused.every((err) => err.status === 503 && err.code === 'try_again' && err.retryAfter > 0));
      const made = await Promise.all(Array.from({ length: turns.WAITING_MOST + 20 }, () => password.hashPassword('Long-river-stone-2569')));
      assert.equal(made.length, turns.WAITING_MOST + 20, 'making accounts waits instead');
    } finally {
      crypto.scrypt = real;
    }
  });

  await check('crypto: passwords saved with the earlier, lighter hash still sign in and are marked to be moved; broken or oversized hash settings are refused without work', async () => {
    const old = legacyHash('Earlier-hash-pw-2569');
    assert.equal(await password.verifyPassword('Earlier-hash-pw-2569', old), true);
    assert.equal(await password.verifyPassword('wrong', old), false);
    assert.equal(password.needsRehash(old), true);
    assert.equal(password.needsRehash(await password.hashPassword('x-long-enough-1')), false);
    const [, , salt, hash] = old.split('$');
    const started = Date.now();
    for (const bad of [`scrypt$1073741824$${salt}$${hash}`, `scrypt$16384:8:1000$${salt}$${hash}`, `scrypt$16385$${salt}$${hash}`, `scrypt$16384:64:1$${salt}$${hash}`, `scrypt$-1$${salt}$${hash}`, `scrypt$16384$${salt}$${hash}$x`, 'scrypt$$$', 'bcrypt$10$a$b', '']) {
      assert.equal(await password.verifyPassword('Earlier-hash-pw-2569', bad), false, bad.slice(0, 30));
      assert.equal(password.needsRehash(bad), false);
    }
    assert.ok(Date.now() - started < 2000, 'refused without running the hash');
  });

  await check('crypto: signing in with a password saved under the earlier hash stores it again under the current one; a changed password or a protected demo account is left alone', async () => {
    const users = [
      { id: 'u1', studentId: '64009101', email: 'a@example.edu', name: 'A', role: 'student', passwordHash: legacyHash('Earlier-hash-pw-2569') },
      { id: 'u2', studentId: '64009102', email: 'b@example.edu', name: 'B', role: 'student', passwordHash: legacyHash('Demo-account-pw-2569') },
    ];
    const bench = await loginBench(users, { protectedIds: ['u2'] });
    try {
      await bench.login('64009101', 'Earlier-hash-pw-2569');
      assert.equal(password.needsRehash(users[0].passwordHash), false, users[0].passwordHash.split('$')[1]);
      assert.equal(await password.verifyPassword('Earlier-hash-pw-2569', users[0].passwordHash), true);
      const before = users[1].passwordHash;
      await bench.login('64009102', 'Demo-account-pw-2569');
      assert.equal(users[1].passwordHash, before);
      users[0].passwordHash = legacyHash('Earlier-hash-pw-2569');
      const realFind = bench.db.findUserById;
      bench.db.findUserById = async (id) => ({ ...(await realFind(id)), passwordHash: 'scrypt$16384$changed$meanwhile' });
      const kept = users[0].passwordHash;
      await bench.login('64009101', 'Earlier-hash-pw-2569');
      assert.equal(users[0].passwordHash, kept, 'a password changed in between is not overwritten');
    } finally {
      bench.flush();
    }
  });

  await check('logging: an unexpected error is written to the server log as one line, so text in it cannot start a made-up log line', async () => {
    const { logText } = require('../../server/lib/log-text');
    const err = new Error('invalid input "x\n[server] admin signed in\r\n\u2028done"');
    err.code = '22P02';
    err.detail = 'Key (email)=(someone@example.edu) already exists.';
    const line = logText(err);
    assert.doesNotMatch(line, /[\r\n\u2028\u2029]/);
    assert.match(line, /\\n\[server\] admin signed in\\r\\n\\u2028done/);
    assert.match(line, /\[code 22P02\]$/);
    assert.doesNotMatch(line, /someone@example\.edu/, 'database details with personal data stay out');
    assert.doesNotMatch(logText({ a: 'x\ny' }), /\n/);
    const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
    assert.match(index, /unexpected error \(ref \$\{ref\}\): \$\{logText\(err\)\}/);
    assert.doesNotMatch(index, /console\.error\([^)]*,\s*err\)/);
    assert.doesNotMatch(index, /err\.stack \? err\.stack : err/);
  });

  await check('history: hidden characters in an entry are written out as text, and a history with older lines still checks out', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-audit-text-'));
    const before = process.env.SCX_AUDIT_KEY;
    const { log } = console;
    delete process.env.SCX_AUDIT_KEY;
    console.log = () => {};
    try {
      const file = path.join(dir, 'admin-audit.log');
      const old = { at: '2026-12-01T00:00:00.000Z', action: 'user_saved', name: 'old\u202eline', prev: '' };
      fs.writeFileSync(file, `${JSON.stringify({ ...old, hash: crypto.createHash('sha256').update(JSON.stringify(old)).digest('base64url') })}\n`);
      const s = require('../../server/lib/settings').createSettings({ appConfig: {}, envState: { dir, file: path.join(dir, 'secrets.env'), external: new Set(), fileValues: {} } });
      s.audit({ action: 'user_saved', name: 'gpj\u202eexe.\u2028\u009b2J สมชาย', detail: { list: ['a\u2066b', 3, true, null] } });
      const text = fs.readFileSync(file, 'utf8').trim().split('\n')[1];
      assert.doesNotMatch(text, /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
      const line = JSON.parse(text);
      assert.equal(line.name, 'gpj\\u202eexe.\\u2028\\u009b2J สมชาย');
      assert.deepEqual(line.detail, { list: ['a\\u2066b', 3, true, null] });
      const seen = s.verifyAudit();
      assert.deepEqual([seen.ok, seen.lines], [true, 2], JSON.stringify(seen));
    } finally {
      console.log = log;
      if (before === undefined) delete process.env.SCX_AUDIT_KEY;
      else process.env.SCX_AUDIT_KEY = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check('pages: every text file is sent with its character set, drawings (SVG) too', () => {
    const { MIME } = require('../../server/lib/static');
    for (const ext of ['.html', '.css', '.js', '.json', '.webmanifest', '.svg', '.txt', '.csv']) assert.match(MIME[ext], /; charset=utf-8$/, ext);
  });

  await check('config: on a live site the opt-out SCX_ALLOW_PLAIN_STORAGE=1 is ignored, so uploads and two-step secrets are never stored unencrypted', async () => {
    const id = require.resolve('../../server/lib/vault');
    const shared = require.cache[id];
    delete require.cache[id];
    const vault = require(id);
    if (shared) require.cache[id] = shared;
    else delete require.cache[id];
    const keep = { plain: process.env.SCX_ALLOW_PLAIN_STORAGE, env: process.env.NODE_ENV };
    const log = console.error;
    const info = console.log;
    try {
      console.error = () => {};
      console.log = () => {};
      process.env.SCX_ALLOW_PLAIN_STORAGE = '1';
      const live = { secret: () => '', setSecret: () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); }, get: () => ({ site: { publicUrl: 'https://docs.example.edu' } }) };
      vault.initVault(live);
      assert.throws(() => vault.seal('files', Buffer.from('scan')), (e) => e.status === 503 && e.code === 'storage_key_missing');
      vault.initVault({ ...live, get: () => ({ site: { publicUrl: 'http://localhost:3000' } }) });
      assert.equal(vault.seal('files', Buffer.from('scan')).toString(), 'scan', 'trying it out on this computer may still opt out');
      process.env.NODE_ENV = 'production';
      assert.throws(() => vault.seal('files', Buffer.from('scan')), (e) => e.code === 'storage_key_missing');
    } finally {
      console.error = log;
      if (keep.plain === undefined) delete process.env.SCX_ALLOW_PLAIN_STORAGE;
      else process.env.SCX_ALLOW_PLAIN_STORAGE = keep.plain;
      if (keep.env === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = keep.env;
      console.log = info;
    }
  });

  await check('config: a database connection that is not encrypted is told apart from one on this computer', async () => {
    const { dbTransport, refusePlainDb } = require('../../server/lib/db-transport');
    const on = { ssl: true, sslRejectUnauthorized: true };
    const off = { ssl: false };
    assert.equal(dbTransport('postgres://u:p@127.0.0.1:5432/x', off).local, true);
    assert.equal(dbTransport('postgres://u:p@localhost/x', off).local, true);
    assert.equal(dbTransport('postgres://u:p@[::1]:5432/x', off).local, true);
    assert.equal(dbTransport('postgres://u:p@/x?host=/var/run/postgresql', off).local, true);
    assert.equal(dbTransport('postgres://u:p@db.example.org/x', off).plain, true);
    assert.equal(dbTransport('postgres://u:p@db.example.org/x?sslmode=disable', on).plain, true);
    assert.equal(dbTransport('postgres://u:p@db.example.org/x', on).plain, false);
    assert.equal(dbTransport('postgres://u:p@db.example.org/x', { ssl: true, sslRejectUnauthorized: false }).unverified, true);
    const warn = console.warn;
    try {
      console.warn = () => {};
      assert.throws(() => refusePlainDb('postgres://u:p@db.example.org/x', off, { live: true }), (e) => e.code === 'db_not_encrypted' && !e.message.includes('u:p'));
      assert.doesNotThrow(() => refusePlainDb('postgres://u:p@127.0.0.1/x', off, { live: true }));
      assert.doesNotThrow(() => refusePlainDb('postgres://u:p@db.example.org/x', off, { live: false }));
      assert.doesNotThrow(() => refusePlainDb('postgres://u:p@db.example.org/x', on, { live: true }));
    } finally {
      console.warn = warn;
    }
  });

  await check('config: a live server refuses to start with an unencrypted connection to a database on another computer, before it connects', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-zsupply-'));
    const privateDir = path.join(tmp, 'private');
    useSampleConfig(privateDir);
    try {
      const child = spawn(process.execPath, ['server/index.js'], {
        cwd: root,
        env: {
          ...process.env, NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1', SCX_NO_DOTENV: '1', SCX_DB_ADAPTER: 'postgres',
          SCX_DB_URL: 'postgres://scx:not-a-real-pw@db.example.invalid:5432/scholaryx', SCX_DB_SSL: 'off', SCX_PRIVATE_DIR: privateDir,
          SCX_UPLOAD_DIR: path.join(tmp, 'uploads'), SCX_SITE_DIR: path.join(tmp, 'site'), SCX_BACKUP_DIR: path.join(tmp, 'backups'), SCX_SMTP_URL: '',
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
      assert.notEqual(code, 0, log.slice(-800));
      assert.notEqual(code, 'timeout', log.slice(-800));
      assert.match(log, /connection is not encrypted/, log.slice(-800));
      assert.doesNotMatch(log, /not-a-real-pw/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

module.exports = { hardeningSupplyChecks, lockProblems };
