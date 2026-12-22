'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const PASSWORD = 'backups-check-pass-1';
const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const HOUR = 60 * 60 * 1000;
const KEY = crypto.randomBytes(32).toString('base64url');

function fakeSpawn({ bytes = 400, status = 0, fail = false } = {}) {
  const calls = [];
  const spawnImpl = (file, args, opts) => {
    calls.push({ file, args: [...args], env: { ...opts.env } });
    if (fail) throw new Error('no such program');
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const out = args.find((a) => a.startsWith('--file='));
    setImmediate(() => {
      if (out && status === 0) fs.writeFileSync(out.slice('--file='.length), crypto.randomBytes(bytes));
      child.stderr.emit('data', Buffer.from('noise'));
      child.emit('close', status);
    });
    return child;
  };
  return { spawnImpl, calls };
}

function fakeClient({ name = 'scholaryx_restore_test', tables = null, unreachable = false } = {}) {
  const sql = [];
  const schema = require('../../server/lib/backups/pg').schemaTables(path.join(__dirname, '..', '..', 'server', 'db', 'schema.postgres.sql'));
  const list = tables || schema;
  const clientImpl = () => ({
    async connect() {
      if (unreachable) throw new Error('ECONNREFUSED');
    },
    async query(text) {
      sql.push(text);
      if (/current_database/.test(text)) return { rows: [{ name }] };
      if (/information_schema\.tables/.test(text)) return { rows: list.map((t) => ({ name: t })) };
      if (/count\(\*\)/.test(text)) return { rows: [{ n: '3' }] };
      return { rows: [] };
    },
    async end() {},
  });
  return { clientImpl, sql, schema };
}

async function backupsWorld(root, extra = {}) {
  const w = await examWorld(root);
  const { db, ids } = w;
  const { hashPassword } = require('../../server/lib/password');
  await db.updateUser(ids.admin, { passwordHash: await hashPassword(PASSWORD) });
  const dir = path.join(w.tmp, 'backups');
  const state = { mode: 'real', now: Date.now() };
  const env = { ...(extra.env || {}) };
  const routes = [];
  const ctx = {
    ...w.ctx,
    jobs: null,
    auth: { listSessions: () => [] },
    backupsOptions: { dir, privateDir: w.settings.privateDir, modeNow: () => state.mode, env, clock: () => state.now, ...(extra.options || {}) },
  };
  require('../../server/api/backups').register((method, pattern, handler, options = {}) => {
    const keys = [];
    const re = new RegExp(`^${pattern.split(/(:\w+)/).map((part) => {
      if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      keys.push(part.slice(1));
      return '([^/]+)';
    }).join('')}$`);
    routes.push({ method, pattern, re, keys, handler, options });
  }, ctx);
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) return { status: 404, code: 'no_route' };
    if (r.options.feature && !w.features.on(r.options.feature)) return { status: 404, code: 'not_found' };
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const res = { writeHead() {}, end() {}, setHeader() {} };
    try {
      const out = await r.handler({ req: { headers: {} }, res, user, body, params, query: q(query) });
      return { out, status: 200 };
    } catch (err) {
      return { err, status: err.status, code: err.code, fields: err.fields };
    }
  };
  const x = require('../../server/lib/backups').forCtx(ctx);
  const files = () => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);
  return { ...w, x, ctx, call, routes, dir, state, env, files };
}

async function backupsChecks({ check, root }) {
  const w = await backupsWorld(root);
  const { x, call, user, audits, dir, state, files, refused } = w;
  const run = async (who = 'admin') => call('POST', '/api/admin/backups/run', { user: await user(who), body: { password: PASSWORD } });
  try {
    await check('backups: a json backup is made atomically in the backup folder (owner-only, no part file left), listed with its sha256 and table counts, and audited by id', async () => {
      const r = await run();
      assert.equal(r.status, 200, `${r.code}`);
      const b = r.out.backup;
      assert.equal(b.ok, true);
      assert.equal(b.by, 'you');
      assert.equal(b.encrypted, false);
      assert.match(b.file, /^scholaryx-\d{8}-\d{6}\.json$/);
      assert.deepEqual(files().filter((f) => !f.startsWith('.scholaryx-backup.lock')), [b.file]);
      const file = path.join(dir, b.file);
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'owner-only file');
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), b.sha256);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.ok(Array.isArray(data.users) && data.users.length > 5);
      assert.ok(b.tables > 3 && b.rows > 5);
      const audit = audits.filter((a) => a.action === 'backup_made').pop();
      assert.equal(audit.name, `${b.id} size=${b.size}`);
      assert.equal(audit.by, w.ids.admin);
      const stored = JSON.parse(fs.readFileSync(path.join(w.settings.privateDir, 'backups.json'), 'utf8')).items;
      assert.equal(stored[0].id, b.id);
      assert.equal(stored[0].sha256, b.sha256);
      assert.ok(!fs.existsSync(path.join(dir, '.scholaryx-backup.lock')), 'the lock is released');
      const again = await run();
      assert.deepEqual([again.status, again.code], [429, 'too_many_backups'], 'one backup by hand per 10 minutes');
    });

    await check('backups: a test restore of a json backup reads a copy in a temporary private folder, counts the tables, leaves nothing behind and is audited', async () => {
      const id = x.records.list()[0].id;
      const r = await call('POST', `/api/admin/backups/${id}/test`, { user: await user('admin'), body: { password: PASSWORD } });
      assert.equal(r.status, 200, `${r.code}`);
      assert.equal(r.out.test.ok, true);
      assert.equal(r.out.test.error, null);
      assert.ok(Object.keys(r.out.test.tables).includes('users'));
      const temp = path.join(w.settings.privateDir, 'restore-test');
      assert.deepEqual(fs.readdirSync(temp), [], 'the temporary copy is gone');
      assert.equal(x.records.get(id).test.ok, true);
      assert.equal(audits.filter((a) => a.action === 'backup_tested').pop().name, `${id} ok`);
      const view = (await call('GET', '/api/admin/backups', { user: await user('admin') })).out;
      assert.equal(view.items[0].test.ok, true);
      assert.equal(view.items[0].test.by, 'you');
    });

    await check('backups: a changed backup file fails its test with sha_mismatch, raises a notice for the backup holder only, and a missing file is refused', async () => {
      state.now += 2000;
      const made = await x.run({ by: w.ids.admin, user: await user('admin') });
      const file = path.join(dir, made.file);
      fs.appendFileSync(file, ' ');
      const since = Date.now() - HOUR;
      const r = await call('POST', `/api/admin/backups/${made.id}/test`, { user: await user('admin'), body: { password: PASSWORD } });
      assert.equal(r.out.test.ok, false);
      assert.equal(r.out.test.error, 'sha_mismatch');
      assert.equal(audits.filter((a) => a.action === 'backup_tested').pop().name, `${made.id} failed sha_mismatch`);
      const notes = await x.noticesFor(await user('admin'), since);
      assert.ok(notes.some((n) => n.kind === 'backup_test_failed' && n.href === '/backups' && n.title.en && n.title.th));
      assert.deepEqual(await x.noticesFor(await user('officer'), since), []);
      fs.rmSync(file);
      await refused(x.test(made.id, { by: w.ids.admin }), 'backup_missing', 409);
      const unknown = await call('POST', '/api/admin/backups/bk_20200101-000000/test', { user: await user('admin'), body: { password: PASSWORD } });
      assert.deepEqual([unknown.status, unknown.code], [404, 'not_found']);
      const bad = await call('POST', '/api/admin/backups/..%2Fsecrets/test', { user: await user('admin'), body: { password: PASSWORD } });
      assert.equal(bad.status, 404);
    });

    await check('backups: every route needs the admin.backups right at the root (403 for others) and the right password; a wrong password changes nothing', async () => {
      for (const who of ['student', 'officer', 'dean', 'teacher']) {
        for (const [m, url, body] of [['GET', '/api/admin/backups'], ['POST', '/api/admin/backups/run', { password: PASSWORD }], ['GET', '/api/admin/backups/settings'], ['POST', '/api/admin/backups/settings', { keep: 5, password: PASSWORD }], ['POST', `/api/admin/backups/${x.records.list()[0].id}/test`, { password: PASSWORD }]]) {
          const r = await call(m, url, { user: await user(who), body });
          assert.deepEqual([r.status, r.code], [403, 'forbidden'], `${who} ${m} ${url}`);
        }
        assert.deepEqual(x.session(await user(who)), { manage: false });
      }
      assert.deepEqual(x.session(await user('admin')), { manage: true });
      const count = x.records.list().length;
      const wrong = await call('POST', '/api/admin/backups/run', { user: await user('admin'), body: { password: 'not-it' } });
      assert.equal(wrong.status, 400);
      assert.equal(wrong.code, 'wrong_password');
      const none = await call('POST', '/api/admin/backups/run', { user: await user('admin'), body: {} });
      assert.ok([401, 403].includes(none.status), `${none.status} ${none.code}`);
      const extra = await call('POST', '/api/admin/backups/run', { user: await user('admin'), body: { password: PASSWORD, dir: '/tmp' } });
      assert.deepEqual([extra.status, extra.code], [400, 'invalid_fields']);
      assert.equal(x.records.list().length, count, 'nothing was made');
    });

    await check('backups: switched off, every route is 404 before any rights check and the session key is gone; demo mode (or a site switched to demo) is 403 demo_locked', async () => {
      w.off.add('backups');
      try {
        for (const who of ['student', 'admin']) {
          for (const [m, url] of [['GET', '/api/admin/backups'], ['POST', '/api/admin/backups/run'], ['GET', '/api/admin/backups/settings'], ['POST', '/api/admin/backups/settings']]) {
            const r = await call(m, url, { user: await user(who), body: {} });
            assert.deepEqual([r.status, r.code], [404, 'not_found'], `${who} ${m} ${url}`);
          }
        }
        assert.equal(x.on(), false);
        assert.deepEqual(x.session(await user('admin')), { manage: false });
        assert.deepEqual((await x.tick()), { skipped: 'off' });
      } finally {
        w.off.delete('backups');
      }
      state.mode = 'demo';
      try {
        for (const [m, url, body] of [['GET', '/api/admin/backups'], ['POST', '/api/admin/backups/run', { password: PASSWORD }], ['GET', '/api/admin/backups/settings'], ['POST', '/api/admin/backups/settings', { keep: 5, password: PASSWORD }]]) {
          const r = await call(m, url, { user: await user('admin'), body });
          assert.deepEqual([r.status, r.code], [403, 'demo_locked'], `${m} ${url}`);
        }
        assert.deepEqual(await x.tick(), { skipped: 'mode' });
      } finally {
        state.mode = 'real';
      }
      const demo = require('../../server/lib/backups').createBackups({ db: w.db, settings: w.settings, access: w.access, features: w.features, siteMode: 'demo', dir, privateDir: w.settings.privateDir, modeNow: () => 'demo' });
      assert.deepEqual(demo.session(await user('admin')), { manage: false });
      await refused(demo.run({ by: 'schedule' }), 'demo_locked', 403);
    });

    await check('backups: there is no download or restore route; the list names no folder path, database address or user id', async () => {
      const paths = w.routes.map((r) => `${r.method} ${r.pattern}`).sort();
      assert.deepEqual(paths, ['GET /api/admin/backups', 'GET /api/admin/backups/settings', 'POST /api/admin/backups/:id/test', 'POST /api/admin/backups/run', 'POST /api/admin/backups/settings']);
      for (const r of w.routes) assert.ok(!/download|file|restore/.test(r.pattern), r.pattern);
      const view = (await call('GET', '/api/admin/backups', { user: await user('admin'), query: { limit: 500, offset: -3 } })).out;
      const text = JSON.stringify(view);
      assert.ok(!text.includes(dir) && !text.includes(w.tmp), 'no folder path');
      assert.ok(!text.includes(w.ids.admin), 'no user id');
      assert.ok(!/postgres:\/\//.test(text));
      assert.equal(view.testPlace, 'folder');
      assert.deepEqual(view.folders, ['uploads', 'forms', 'private']);
      assert.match(view.restoreCommand, /^npm run db:restore -- --file <name> --yes-replace-all-data$/);
      const other = (await call('GET', '/api/admin/backups', { user: await user('admin') })).out;
      assert.ok(other.items.length >= 2);
      const second = (await call('GET', '/api/admin/backups', { user: await user('admin'), query: { limit: 1, offset: 1 } })).out;
      assert.deepEqual(second.items.map((i) => i.id), [other.items[1].id]);
    });

    await check('backups: settings are checked (unknown keys, days, hour, keep), need the password, are saved and audited without personal data', async () => {
      const admin = await user('admin');
      const post = (body) => call('POST', '/api/admin/backups/settings', { user: admin, body: { ...body, password: PASSWORD } });
      for (const [body, field] of [
        [{ extra: 1 }, 'extra'], [{ schedule: { enabled: 'yes' } }, 'schedule.enabled'], [{ schedule: { days: [] } }, 'schedule.days'], [{ schedule: { days: [1, 1] } }, 'schedule.days'],
        [{ schedule: { days: [0] } }, 'schedule.days'], [{ schedule: { hour: 24 } }, 'schedule.hour'], [{ schedule: { at: 1 } }, 'schedule.at'], [{ keep: 2 }, 'keep'], [{ keep: 61 }, 'keep'], [{ testAfter: 1 }, 'testAfter'],
      ]) {
        const r = await post(body);
        assert.deepEqual([r.status, r.code], [400, 'invalid_fields'], JSON.stringify(body));
        assert.ok(field in r.fields, `${field} in ${JSON.stringify(r.fields)}`);
      }
      const wrong = await call('POST', '/api/admin/backups/settings', { user: admin, body: { keep: 5, password: 'nope' } });
      assert.equal(wrong.code, 'wrong_password');
      assert.equal(x.config().keep, 14);
      const ok = await post({ schedule: { enabled: true, days: [7, 1, 3], hour: 4 }, keep: 5, testAfter: false });
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.out.settings, { schedule: { enabled: true, days: [1, 3, 7], hour: 4 }, testAfter: false, keep: 5 });
      assert.deepEqual((await call('GET', '/api/admin/backups/settings', { user: admin })).out.settings, ok.out.settings);
      assert.equal(audits.filter((a) => a.action === 'backups_settings_changed').pop().name, 'schedule=on days=1,3,7 hour=4 testAfter=off keep=5');
      const partial = await post({ keep: 14 });
      assert.deepEqual(partial.out.settings.schedule, { enabled: true, days: [1, 3, 7], hour: 4 });
      await post({ schedule: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], hour: 2 }, testAfter: true, keep: 14 });
    });

    await check('backups: rotation keeps the newest backups up to the number kept and never removes the newest backup that passed a test', async () => {
      const admin = await user('admin');
      x.saveSettings('backups', { ...x.config(), keep: 3 });
      state.now += 10000;
      const good = await x.run({ by: w.ids.admin, user: admin });
      assert.equal((await x.test(good.id, { by: w.ids.admin, user: admin })).ok, true);
      const made = [];
      for (let i = 0; i < 5; i += 1) {
        state.now += 5000;
        made.push(await x.run({ by: w.ids.admin, user: admin }));
      }
      const left = files().filter((f) => /^scholaryx-/.test(f));
      assert.deepEqual(left, [good.file, ...made.slice(-3).map((r) => r.file)].sort(), 'newest three plus the newest tested');
      for (const r of made.slice(0, 2)) assert.ok(x.records.get(r.id).removedAt, `${r.id} marked removed`);
      assert.equal(x.records.get(good.id).removedAt, null);
      assert.ok(audits.some((a) => a.action === 'backups_rotated' && /^removed=\d+ kept=\d+$/.test(a.name)));
      const view = (await call('GET', '/api/admin/backups', { user: admin })).out;
      assert.ok(view.items.some((i) => i.removed));
      await refused(x.test(made[0].id, { by: w.ids.admin }), 'backup_missing', 409);
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept');
      await x.rotateNow();
      assert.ok(fs.existsSync(path.join(dir, 'notes.txt')), 'files that are not backups stay');
      x.saveSettings('backups', { ...x.config(), keep: 14 });
    });

    await check('backups: with more than 200 records, trimming drops removed and failed rows first and never the newest tested backup or a row whose file is still there', async () => {
      const R = require('../../server/lib/backups/records');
      const tmpPriv = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkrec-'));
      try {
        const stamp = (i) => `2030${String(1 + Math.floor(i / 28 / 24)).padStart(2, '0')}${String(1 + (Math.floor(i / 24) % 28)).padStart(2, '0')}-${String(i % 24).padStart(2, '0')}0000`;
        const sha = 'a'.repeat(64);
        const row = (i, extra) => ({ id: `bk_${stamp(i)}`, file: `scholaryx-${stamp(i)}.json`, driver: 'json', size: 10, sha256: sha, startedAt: '2030-01-01T00:00:00Z', finishedAt: '2030-01-01T00:00:00Z', by: 'schedule', ok: true, error: null, manifest: { appVersion: null, tables: {} }, test: null, ...extra });
        const present = new Set();
        const recs = R.createRecords(tmpPriv, { exists: (f) => present.has(f) });
        const tested = row(0, { test: { at: '2030-01-01T01:00:00Z', by: 'schedule', ok: true, tables: {}, missing: [], error: null } });
        recs.add(tested);
        const kept = row(1);
        present.add(kept.file);
        recs.add(kept);
        const gone = row(2);
        recs.add(gone);
        for (let i = 3; i < 260; i += 1) recs.add(i % 2 ? row(i, { ok: false, error: 'backup_failed' }) : row(i, { removedAt: '2030-02-01T00:00:00Z' }));
        const list = recs.list();
        assert.equal(list.length, R.MAX_ROWS);
        assert.ok(list.some((r) => r.id === tested.id), 'the newest tested backup stays');
        assert.ok(list.some((r) => r.id === kept.id), 'a row whose file is still there stays');
        assert.ok(list.some((r) => r.id === gone.id), 'removed and failed rows go before a row that only lost its file');
        assert.ok(!list.some((r) => r.id === `bk_${stamp(3)}`), 'the oldest failed row went');
        assert.equal(list[0].id, `bk_${stamp(259)}`, 'the newest rows stay');
        const lots = R.trim(Array.from({ length: 230 }, (_, i) => R.clean(row(300 + i))), { exists: () => true });
        assert.equal(lots.length, 230, 'rows whose files are there are never dropped');
        const older = R.trim([R.clean(tested), ...Array.from({ length: 230 }, (_, i) => R.clean(row(300 + i, { ok: false, error: 'backup_failed' })))]);
        assert.ok(older.some((r) => r.id === tested.id) && older.length === R.MAX_ROWS);
      } finally {
        fs.rmSync(tmpPriv, { recursive: true, force: true });
      }
    });

    await check('backups: rotation (holding the backup lock) removes part files and test-restore folders left by a crash an hour ago, and leaves fresh ones and other files alone', async () => {
      const old = new Date(Date.now() - 2 * HOUR);
      const leftovers = ['.scholaryx-20300101-010000.json.part', '.scholaryx-20300101-010001.dump.enc.part', '..scholaryx-20300101-010002.json.part.0123456789ab.tmp'];
      for (const n of leftovers) {
        fs.writeFileSync(path.join(dir, n), 'plain secrets');
        fs.utimesSync(path.join(dir, n), old, old);
      }
      const fresh = '.scholaryx-20300101-010003.dump.part';
      fs.writeFileSync(path.join(dir, fresh), 'in progress');
      fs.writeFileSync(path.join(dir, '.notes.part'), 'other');
      fs.utimesSync(path.join(dir, '.notes.part'), old, old);
      const base = path.join(w.settings.privateDir, 'restore-test');
      fs.mkdirSync(base, { recursive: true });
      const stale = ['0123456789abcdef', 'restore-fedcba9876543210'];
      for (const n of stale) {
        fs.mkdirSync(path.join(base, n));
        fs.writeFileSync(path.join(base, n, 'scholaryx-20300101-010000.json'), 'plain');
        fs.utimesSync(path.join(base, n), old, old);
      }
      fs.mkdirSync(path.join(base, 'aaaaaaaaaaaaaaaa'));
      const lock = path.join(dir, '.scholaryx-backup.lock');
      const { identityOfThisProcess } = require('../../server/lib/running-server');
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...identityOfThisProcess() }));
      try {
        assert.deepEqual(await x.rotate(), { skipped: 'running' });
        assert.deepEqual(await x.sweep(), { skipped: 'running' });
        for (const n of leftovers) assert.ok(fs.existsSync(path.join(dir, n)), `kept while another holds the lock: ${n}`);
      } finally {
        fs.rmSync(lock, { force: true });
      }
      await x.rotate();
      for (const n of leftovers) assert.ok(!fs.existsSync(path.join(dir, n)), `removed ${n}`);
      for (const n of stale) assert.ok(!fs.existsSync(path.join(base, n)), `removed ${n}`);
      assert.ok(fs.existsSync(path.join(dir, fresh)), 'a fresh part file stays');
      assert.ok(fs.existsSync(path.join(dir, '.notes.part')), 'other files stay');
      assert.ok(fs.existsSync(path.join(base, 'aaaaaaaaaaaaaaaa')), 'a fresh test folder stays');
      fs.rmSync(path.join(dir, fresh), { force: true });
      fs.rmSync(path.join(dir, '.notes.part'), { force: true });
      fs.rmSync(path.join(base, 'aaaaaaaaaaaaaaaa'), { recursive: true, force: true });
      fs.writeFileSync(path.join(dir, leftovers[0]), 'again');
      fs.utimesSync(path.join(dir, leftovers[0]), old, old);
      assert.deepEqual(await x.sweep(), { cleaned: 1 });
      assert.ok(!fs.existsSync(path.join(dir, leftovers[0])));
    });

    await check('backups: a second backup or test while one runs (in this process or another holding the lock file) is refused with 409 backup_running', async () => {
      const lock = path.join(dir, '.scholaryx-backup.lock');
      const { identityOfThisProcess } = require('../../server/lib/running-server');
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), ...identityOfThisProcess() }));
      try {
        state.now += 5000;
        await refused(x.run({ by: w.ids.admin }), 'backup_running', 409);
        await refused(x.test(x.records.list().find((r) => r.ok && !r.removedAt).id, { by: w.ids.admin }), 'backup_running', 409);
      } finally {
        fs.rmSync(lock, { force: true });
      }
      fs.writeFileSync(lock, JSON.stringify({ pid: 999999999, at: new Date().toISOString() }));
      state.now += 5000;
      const stale = await x.run({ by: w.ids.admin });
      assert.equal(stale.ok, true, 'a lock left by a stopped process does not block');
      const [a, b] = await Promise.allSettled([x.run({ by: w.ids.admin }), x.run({ by: w.ids.admin })]);
      assert.ok([a, b].some((p) => p.status === 'rejected' && p.reason.code === 'backup_running'));
    });

    await check('backups: the schedule makes one backup in the chosen local hour, tests it, and does nothing more in that hour or on other days', async () => {
      state.now = Math.floor(state.now / HOUR) * HOUR + HOUR + 15 * 60 * 1000;
      const now = x.localNow();
      x.saveSettings('backups', { schedule: { enabled: true, days: [now.weekday], hour: now.hour }, testAfter: true, keep: 14 });
      const before = x.records.list().length;
      const out = await x.tick();
      assert.equal(out.ok, true);
      assert.equal(out.tested, true);
      const row = x.records.list()[0];
      assert.equal(row.by, 'schedule');
      assert.equal(row.test.by, 'schedule');
      assert.equal(x.records.list().length, before + 1);
      state.now += 1000;
      assert.deepEqual(await x.tick(), { skipped: 'done' });
      x.saveSettings('backups', { schedule: { enabled: true, days: [(now.weekday % 7) + 1], hour: now.hour }, testAfter: true, keep: 14 });
      assert.deepEqual(await x.tick(), { skipped: 'not_due' });
      x.saveSettings('backups', { schedule: { enabled: false, days: [now.weekday], hour: now.hour }, testAfter: true, keep: 14 });
      assert.deepEqual(await x.tick(), { skipped: 'schedule_off' });
      const view = (await call('GET', '/api/admin/backups', { user: await user('admin') })).out;
      assert.equal(view.items[0].by, 'schedule');
    });

    await check('backups: the health probe warns without encryption, fails when the last backup is over a week old with a schedule, and reports only codes and numbers', async () => {
      const h = x.health();
      assert.equal(h.status, 'warn');
      assert.ok(h.detail.includes('backup_not_encrypted'));
      assert.equal(h.value.encrypted, false);
      for (const v of Object.values(h.value)) assert.ok(v === null || ['number', 'boolean', 'string'].includes(typeof v));
      x.saveSettings('backups', { schedule: { enabled: true, days: [1, 2, 3, 4, 5, 6, 7], hour: 2 }, testAfter: true, keep: 14 });
      state.now += 8 * 24 * HOUR;
      const old = x.health();
      assert.equal(old.status, 'fail');
      assert.ok(old.detail.includes('backup_old'));
      state.now -= 8 * 24 * HOUR;
      x.saveSettings('backups', { schedule: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], hour: 2 }, testAfter: true, keep: 14 });
      const P = require('../../server/lib/health/probes');
      const probe = P.get('backups');
      assert.ok(probe && probe.feature === 'backups' && probe.name.en && probe.name.th);
      assert.deepEqual((await probe.run({ db: w.db })).status, x.health().status);
      const th = JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', 'th.json'), 'utf8'));
      for (const code of ['backup_unavailable', 'backup_none', 'backup_old', 'backup_test_failed', 'backup_key_invalid', 'backup_not_encrypted', 'backup_last_failed']) assert.ok(th[`health.detail.${code}`], code);
    });

    await check('backups: a failed backup is listed with its code, audited as backup_failed and raises a notice; the backup folder keeps no part file', async () => {
      const since = Date.now() - HOUR;
      const realSnap = w.db.snapshotTo;
      w.db.snapshotTo = async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      };
      try {
        state.now += 5000;
        const row = await x.run({ by: w.ids.admin, user: await user('admin') });
        const view = x.itemView(row, await user('admin'));
        assert.deepEqual([view.ok, view.error, view.by, view.size, view.sha256], [false, 'backup_failed', 'you', 0, '']);
      } finally {
        w.db.snapshotTo = realSnap;
      }
      assert.ok(audits.filter((a) => a.action === 'backup_failed').pop().name.endsWith(' backup_failed'));
      assert.ok((await x.noticesFor(await user('admin'), since)).some((n) => n.kind === 'backup_failed'));
      assert.ok(x.health().detail.includes('backup_last_failed'));
      assert.deepEqual(files().filter((f) => f.endsWith('.part') || f.endsWith('.tmp')), []);
    });
  } finally {
    w.cleanup();
  }

  await check('backups: with SCX_BACKUP_KEY set, backups are AES-256-GCM encrypted (.enc), test-restore after decrypting, and an invalid key stops backups', async () => {
    const e = await backupsWorld(root, { env: { SCX_BACKUP_KEY: KEY } });
    try {
      const made = await e.x.run({ by: e.ids.admin });
      assert.equal(made.ok, true);
      assert.match(made.file, /\.json\.enc$/);
      const raw = fs.readFileSync(path.join(e.dir, made.file));
      assert.equal(raw.subarray(0, 4).toString('latin1'), 'SCXB');
      assert.ok(!raw.includes(Buffer.from('"users"')), 'no plain text');
      assert.equal((await e.x.test(made.id, { by: e.ids.admin })).ok, true);
      assert.equal(e.x.view(await e.user('admin')).encrypted, true);
      assert.ok(!e.x.health().detail.includes('backup_not_encrypted'));
      e.env.SCX_BACKUP_KEY = '';
      const noKey = await e.x.test(made.id, { by: e.ids.admin });
      assert.deepEqual([noKey.ok, noKey.error], [false, 'key_missing']);
      e.env.SCX_BACKUP_KEY = crypto.randomBytes(32).toString('base64url');
      const wrongKey = await e.x.test(made.id, { by: e.ids.admin });
      assert.deepEqual([wrongKey.ok, wrongKey.error], [false, 'decrypt_failed']);
      e.env.SCX_BACKUP_KEY = 'too-short';
      e.state.now += 5000;
      const bad = await e.x.run({ by: e.ids.admin });
      assert.deepEqual([bad.ok, bad.error], [false, 'backup_key_invalid']);
      assert.equal(e.x.view(await e.user('admin')).keyInvalid, true);
      assert.equal(e.x.health().status, 'fail');
    } finally {
      e.cleanup();
    }
  });

  await check('backups: the encrypted format round-trips several 1 MB chunks and refuses a changed byte, a cut-off end, a dropped or added chunk and a changed header', async () => {
    const C = require('../../server/lib/backups/crypt');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkcrypt-'));
    try {
      const key = C.keyFrom(KEY);
      assert.equal(key.state, 'ok');
      assert.equal(C.keyFrom('').state, 'none');
      assert.equal(C.keyFrom(crypto.randomBytes(16).toString('base64')).state, 'invalid');
      assert.equal(C.keyFrom('not base64 !').state, 'invalid');
      assert.equal(C.keyFrom(crypto.randomBytes(32).toString('base64')).state, 'ok');
      const plain = path.join(tmp, 'plain');
      const data = crypto.randomBytes(C.CHUNK * 2 + 12345);
      fs.writeFileSync(plain, data);
      const enc = path.join(tmp, 'enc');
      await C.encryptFile(plain, enc, key.key);
      if (process.platform !== 'win32') assert.equal(fs.statSync(enc).mode & 0o077, 0);
      await refused(C.encryptFile(plain, enc, key.key), 'EEXIST');
      const back = path.join(tmp, 'back');
      await C.decryptFile(enc, back, key.key);
      assert.ok(fs.readFileSync(back).equals(data));
      const good = fs.readFileSync(enc);
      const chunk = 4 + C.CHUNK + 16;
      const cases = {
        'changed byte': (() => { const b = Buffer.from(good); b[C.HEADER + 100] ^= 1; return b; })(),
        'cut-off end': good.subarray(0, good.length - 10),
        'last chunk dropped': good.subarray(0, C.HEADER + chunk * 2),
        'chunk added': Buffer.concat([good, good.subarray(C.HEADER, C.HEADER + chunk)]),
        'header changed': (() => { const b = Buffer.from(good); b[C.HEADER - 1] ^= 1; return b; })(),
        'empty': Buffer.alloc(0),
      };
      for (const [label, bytes] of Object.entries(cases)) {
        const src = path.join(tmp, `case-${label.replace(/\W/g, '')}`);
        fs.writeFileSync(src, bytes);
        const out = path.join(tmp, `out-${label.replace(/\W/g, '')}`);
        await refused(C.decryptFile(src, out, key.key), 'decrypt_failed');
        assert.ok(!fs.existsSync(out), `${label}: no partial output`);
      }
      const empty = path.join(tmp, 'empty-plain');
      fs.writeFileSync(empty, '');
      await C.encryptFile(empty, path.join(tmp, 'empty-enc'), key.key);
      await C.decryptFile(path.join(tmp, 'empty-enc'), path.join(tmp, 'empty-back'), key.key);
      assert.equal(fs.readFileSync(path.join(tmp, 'empty-back')).length, 0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('backups: postgres backups run pg_dump with fixed arguments and the password only in its environment; the test restore goes only to a separate *_restore_test database and empties it again', async () => {
    const B = require('../../server/lib/backups');
    const T = require('../../server/lib/backups/test-restore');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-bkpg-'));
    const secret = 'pg-Secret-pw-42';
    const live = `postgres://scx:${secret}@db.example:5433/scholaryx`;
    const testUrl = `postgres://scx:${secret}@db.example:5433/scholaryx_restore_test`;
    const audits = [];
    let overrides = {};
    const settings = { audit: (e) => audits.push(e), get: () => overrides, getOverrides: () => overrides, saveOverrides: (o) => { overrides = o; }, privateDir: path.join(tmp, 'private') };
    const make = (env, spawn, client) => B.createBackups({
      db: { name: 'postgres' }, settings, access: { tree: () => ({ rootId: 'root' }), can: () => true }, features: { on: () => true }, siteMode: 'real', modeNow: () => 'real',
      dir: path.join(tmp, 'backups'), privateDir: settings.privateDir, database: { adapter: 'postgres', postgres: { url: live } }, env, spawnImpl: spawn.spawnImpl, clientImpl: client.clientImpl, log: { warn() {}, log() {} },
    });
    try {
      const spawn = fakeSpawn();
      const client = fakeClient();
      const svc = make({ SCX_RESTORE_TEST_DB_URL: testUrl, PATH: process.env.PATH }, spawn, client);
      assert.equal(svc.ready(), true);
      assert.deepEqual(svc.testPlace(), { kind: 'database', url: testUrl, name: 'scholaryx_restore_test' });
      const row = await svc.run({ by: 'schedule' });
      assert.equal(row.ok, true, row.error);
      assert.match(row.file, /^scholaryx-\d{8}-\d{6}\.dump$/);
      const dump = spawn.calls[0];
      assert.match(path.basename(dump.file), /^pg_dump(\.exe)?$/);
      const part = dump.args.find((a) => a.startsWith('--file='));
      assert.deepEqual(dump.args, ['--format=custom', '--compress=6', '--no-owner', part, '--dbname=postgres://scx@db.example:5433/scholaryx']);
      assert.ok(!dump.args.join(' ').includes(secret), 'no password on the command line');
      assert.equal(dump.env.PGPASSWORD, secret);
      assert.equal(dump.env.PGSSLMODE, 'disable');
      assert.ok(client.sql.some((s) => /REPEATABLE READ READ ONLY/.test(s)));
      assert.ok(Object.keys(row.manifest.tables).length > 3);

      const tested = await svc.test(row.id, { by: 'schedule' });
      assert.equal(tested.ok, true, tested.error);
      const restore = spawn.calls[1];
      assert.match(path.basename(restore.file), /^pg_restore(\.exe)?$/);
      assert.deepEqual(restore.args.slice(0, -1), ['--clean', '--if-exists', '--no-owner', '--dbname=postgres://scx@db.example:5433/scholaryx_restore_test']);
      assert.equal(restore.args[restore.args.length - 1], path.join(tmp, 'backups', row.file));
      assert.ok(!restore.args.join(' ').includes(secret));
      assert.equal(restore.env.PGPASSWORD, secret);
      assert.equal(client.sql.filter((s) => /DROP SCHEMA public CASCADE/.test(s)).length, 2, 'emptied before and after');

      const missing = fakeClient({ tables: client.schema.slice(1) });
      const svc2 = make({ SCX_RESTORE_TEST_DB_URL: testUrl }, spawn, missing);
      const t2 = await T.runTest({ svc: svc2, row, driver: B.DRIVERS[0], place: svc2.testPlace(), spawnImpl: spawn.spawnImpl, clientImpl: missing.clientImpl });
      assert.deepEqual([t2.ok, t2.error, t2.missing], [false, 'tables_missing', [client.schema[0]]]);

      const other = fakeClient({ name: 'scholaryx' });
      const before = spawn.calls.length;
      const svc3 = make({ SCX_RESTORE_TEST_DB_URL: testUrl }, spawn, other);
      const t3 = await T.runTest({ svc: svc3, row, driver: B.DRIVERS[0], place: svc3.testPlace(), spawnImpl: spawn.spawnImpl, clientImpl: other.clientImpl });
      assert.deepEqual([t3.ok, t3.error], [false, 'wrong_database']);
      assert.equal(spawn.calls.length, before, 'pg_restore was not started against another database');
      assert.ok(!other.sql.some((s) => /DROP SCHEMA/.test(s)), 'nothing was emptied');

      const down = fakeClient({ unreachable: true });
      const t4 = await T.runTest({ svc: svc3, row, driver: B.DRIVERS[0], place: svc3.testPlace(), spawnImpl: spawn.spawnImpl, clientImpl: down.clientImpl });
      assert.equal(t4.error, 'test_db_unreachable');

      const failing = fakeSpawn({ status: 1 });
      const svc4 = make({}, failing, client);
      const failed = await svc4.run({ by: 'schedule' });
      assert.deepEqual([failed.ok, failed.error], [false, 'dump_failed']);
      const absent = fakeSpawn({ fail: true });
      const svc5 = make({}, absent, client);
      const notStarted = await svc5.run({ by: 'schedule' });
      assert.deepEqual([notStarted.ok, notStarted.error], [false, 'dump_not_started']);
      assert.deepEqual(fs.readdirSync(path.join(tmp, 'backups')).filter((f) => f.endsWith('.part')), []);
      await refused(svc4.test(row.id, { by: 'schedule' }), 'test_unavailable', 409);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await check('backups: pg_dump and pg_restore get the whole address as one --dbname (IPv6, a socket host in the query, sslmode and a dash-leading name kept), the password only in PGPASSWORD', async () => {
    const PG = require('../../server/lib/backups/pg');
    const cases = [
      ['postgres://scx:p%40ss@[2001:db8::1]:5433/scholaryx', 'postgres://scx@[2001:db8::1]:5433/scholaryx', 'p@ss'],
      ['postgres://scx@/scholaryx?host=/var/run/postgresql', 'postgres://scx@/scholaryx?host=/var/run/postgresql', null],
      ['postgres:///scholaryx?host=%2Ftmp&password=q%26p', 'postgres:///scholaryx?host=%2Ftmp', 'q&p'],
      ['postgresql://scx:pw@db.example/scholaryx?sslmode=verify-full&application_name=scx', 'postgresql://scx@db.example/scholaryx?sslmode=verify-full&application_name=scx', 'pw'],
      ['postgres://scx:pw@db.example:5432/-W', 'postgres://scx@db.example:5432/-W', 'pw'],
    ];
    for (const [raw, dbname, password] of cases) {
      const dump = PG.dumpArgs(raw, '/b/.scholaryx-x.dump.part');
      assert.deepEqual(dump, ['--format=custom', '--compress=6', '--no-owner', '--file=/b/.scholaryx-x.dump.part', `--dbname=${dbname}`], raw);
      assert.deepEqual(PG.testRestoreArgs(raw, '/b/f.dump'), ['--clean', '--if-exists', '--no-owner', `--dbname=${dbname}`, '/b/f.dump'], raw);
      assert.deepEqual(PG.liveRestoreArgs(raw, '/b/f.dump'), ['--clean', '--if-exists', '--single-transaction', `--dbname=${dbname}`, '/b/f.dump'], raw);
      assert.ok(dump.every((a) => a.startsWith('--')), 'nothing an option parser could misread');
      if (password) assert.ok(!dump.join(' ').includes(password) && !dump.join(' ').includes(encodeURIComponent(password)), raw);
      const env = PG.childEnv(raw, {}, { PATH: '/bin' });
      assert.equal(env.PGPASSWORD, password === null ? undefined : password, raw);
    }
    for (const bad of ['mysql://u:p@h/db', 'not a url', '']) assert.throws(() => PG.dumpArgs(bad, '/b/x'), (e) => e.code === 'bad_db_url', bad);
  });

  await check('backups: the test database must be named *_restore_test and differ from the live and demo databases, or test restores are unavailable', async () => {
    const T = require('../../server/lib/backups/test-restore');
    const live = 'postgres://u:p@db.example:5432/scholaryx';
    const place = (url, liveUrl = live) => T.testDatabase({ env: { SCX_RESTORE_TEST_DB_URL: url }, database: { adapter: 'postgres', postgres: { connectionString: liveUrl } }, liveUrl });
    assert.equal(T.testDatabase({ env: {}, liveUrl: live }), null);
    assert.equal(place('postgres://u:p@db.example:5432/scholaryx'), null, 'the live database');
    assert.equal(place('postgres://u:p@db.example:5432/scholaryx_test'), null, 'wrong suffix');
    assert.equal(place('postgres://u:p@db.example:5432/_restore_test'), null, 'suffix alone');
    assert.equal(place('not a url'), null);
    assert.equal(place('postgres://u:p@db.example:5432/live_restore_test', 'postgres://u:p@db.example:5432/live_restore_test'), null, 'live itself named like a test database');
    assert.deepEqual(place('postgres://u:p@db.example:5432/scholaryx_restore_test'), { url: 'postgres://u:p@db.example:5432/scholaryx_restore_test', name: 'scholaryx_restore_test' });
    assert.deepEqual(place('postgres://u:p@other.example:5432/x_restore_test').name, 'x_restore_test');
  });

  await check('backups: the page, menu, router, session and i18n are wired: no comments or innerHTML in the page files, every backups.* key in both languages', async () => {
    const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
    const js = read('public/js/pages/backups.js');
    const html = read('views/backups.html');
    const css = read('public/css/pages/backups.css');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(js));
    assert.ok(!/^\s*\/\/|\/\*/m.test(js), 'no comments in the page script');
    assert.ok(!/\/\*/.test(css), 'no comments in the page css');
    assert.ok(!/<!--/.test(html), 'no comments in the view');
    assert.ok(!/download|Blob\(|createObjectURL/i.test((html + js).replace(/backups\.restoreNoDownload/g, '')), 'no download from the web');
    const en = JSON.parse(read('public/i18n/en.json'));
    const th = JSON.parse(read('public/i18n/th.json'));
    const keys = Object.keys(en).filter((k) => k.startsWith('backups.'));
    assert.ok(keys.length > 60);
    for (const k of keys) assert.ok(th[k] && en[k], k);
    assert.match(js, /r\.driver === 'postgres' \? 'backups\.result\.rowsAbout'/, 'postgres row counts are labelled approximate');
    assert.match(en['backups.result.rowsAbout'], /about/);
    assert.match(th['backups.result.rowsAbout'], /ประมาณ/);
    for (const m of (js + html).matchAll(/(?:t\(|data-i18n=)['"](backups\.[A-Za-z0-9_.]+)['"]/g)) assert.ok(en[m[1]], m[1]);
    assert.match(read('server/index.js'), /'\/backups': \{ view: 'backups', auth: true, needs: 'admin\.backups'/);
    assert.match(read('public/js/core/menus.js'), /id: 'backups', href: '\/backups'.*group: 'manage'/);
    assert.match(read('public/js/core/app-shell.js'), /'\/backups'/);
    assert.match(read('server/router.js'), /require\('\.\/api\/backups'\)/);
    assert.match(read('server/api/auth.js'), /backups: backupsOf\(ctx\)\.session\(user\)/);
    assert.match(read('package.json'), /"db:restore": "node scripts\/restore-backup\.js"/);
    const example = fs.readFileSync(path.join(root, '..', '.env.example'), 'utf8');
    for (const name of ['SCX_BACKUP_KEY', 'SCX_RESTORE_TEST_DB_URL', 'PG_BIN', 'SCX_BACKUP_DIR']) assert.match(example, new RegExp(`^${name}=$`, 'm'), name);
    const { isSecretName } = require('../../server/lib/settings');
    for (const name of ['SCX_BACKUP_KEY', 'SCX_RESTORE_TEST_DB_URL']) assert.ok(isSecretName(name), name);
  });
}

module.exports = { backupsChecks, backupsWorld, fakeSpawn, fakeClient, PASSWORD, KEY };
