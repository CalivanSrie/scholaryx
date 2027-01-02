'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const SECRET_MARK = 'pw-Secret-77231';
const PATH_MARK = 'scx-health-path-marker';
const quiet = { warn() {}, error() {}, log() {} };
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function fakeStatfs(percents) {
  return async (dir) => {
    const label = Object.keys(percents).find((k) => dir.endsWith(`${PATH_MARK}-${k}`));
    if (!label) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const blocks = 1000000;
    return { bsize: 4096, blocks, bavail: Math.round((blocks * percents[label]) / 100), bfree: 0 };
  };
}

function fakeJobs(rows) {
  return { status: () => rows, has: () => true, every() {} };
}

async function healthWorld(root, options = {}) {
  const w = await examWorld(root);
  const { createHealth } = require('../../server/lib/health');
  const dirs = Object.fromEntries(['data', 'uploads', 'forms', 'private', 'backups'].map((k) => [k, path.join(w.tmp, `${PATH_MARK}-${k}`)]));
  const mail = { enabled: () => true, waiting: () => 3, held: () => 0 };
  const settings = { ...w.settings, get: () => ({ site: { publicUrl: 'https://scholaryx.example.org' } }), verifyAudit: () => ({ ok: true, lines: 4 }) };
  const base = {
    mail, jobs: () => fakeJobs([]), dirs, statfs: fakeStatfs({ data: 50, uploads: 50, forms: 50, private: 50, backups: 50 }), env: { SCX_SMTP_URL: `smtps://mailer:${SECRET_MARK}@smtp.example.org:465` },
    hasKey: () => true, sso: () => ({ ready: true, issuer: 'https://login.example.org' }), fetchImpl: async () => { throw new Error('no network in checks'); },
    connectImpl: async () => 'smtp_ok', log: quiet, privateDir: path.join(w.tmp, 'health-private'), ...options,
  };
  const make = (extra = {}) => createHealth({ db: w.db, settings, access: w.access, features: w.features, ...base, ...extra });
  const routeCtx = (extra = {}) => ({ db: extra.db || w.db, settings, access: w.access, features: w.features, config: { app: { server: {} } }, jobs: null, healthOptions: { ...base, ...extra } });
  return { ...w, make, routeCtx, dirs, mail };
}

function routesOf(ctx) {
  const routes = [];
  require('../../server/api/health').register((method, pattern, handler, opts = {}) => {
    routes.push({ method, pattern, handler, opts });
  }, ctx);
  const call = async (method, pattern, { user = null, body = {}, res = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.pattern === pattern);
    if (!r) throw new Error(`no route ${method} ${pattern}`);
    if (r.opts.feature && !ctx.features.on(r.opts.feature)) return { status: 404, code: 'not_found' };
    try {
      const out = await r.handler({ req: { headers: {}, socket: { remoteAddress: '203.0.113.9' } }, res, user, body, params: {}, query: new URLSearchParams() });
      return { status: res.statusCode || 200, out };
    } catch (err) {
      return { status: err.status, code: err.code, err };
    }
  };
  return { routes, call };
}

async function healthChecks({ check, root }) {
  const w = await healthWorld(root);
  const { make, user, refused, audits, off } = w;
  const P = require('../../server/lib/health/probes');
  try {
    await check('system health: each probe stops at 3 seconds and all run in parallel', async () => {
      const svc = { clock: Date.now, warn() {} };
      const hang = (key) => ({ key, name: { en: key, th: key }, run: () => new Promise(() => {}) });
      const started = Date.now();
      const out = await Promise.all([P.runOne(hang('a_one'), svc), P.runOne(hang('a_two'), svc), P.runOne({ key: 'a_ok', name: { en: 'x', th: 'x' }, run: async () => ({ status: 'ok', value: { n: 1 } }) }, svc)]);
      const took = Date.now() - started;
      assert.ok(took >= 2900 && took < 4500, `took ${took} ms`);
      assert.deepEqual(out.map((r) => [r.status, r.detail]), [['unknown', ['timed_out']], ['unknown', ['timed_out']], ['ok', []]]);
      assert.equal(P.overallOf(out), 'ok');
      const x = make({ db: { ...w.db, name: 'json', ping: () => new Promise(() => {}) } });
      const t0 = Date.now();
      const res = await x.check();
      assert.ok(Date.now() - t0 < 4500);
      const dbProbe = res.probes.find((p) => p.key === 'database');
      assert.deepEqual([dbProbe.status, dbProbe.detail], ['fail', ['database_timeout']]);
      const bad = await P.runOne({ key: 'a_throw', name: { en: 'x', th: 'x' }, run: async () => { throw new Error(`/srv/${PATH_MARK}`); } }, svc);
      assert.deepEqual([bad.status, bad.detail], ['unknown', ['probe_error']]);
    });

    await check('system health: disk warns under 15 % free and fails under 5 %, shown by label only', async () => {
      const run = async (percents) => (await make({ statfs: fakeStatfs(percents) }).check()).probes.find((p) => p.key === 'disk');
      const ok = await run({ data: 40, uploads: 16, forms: 90, private: 70, backups: 30 });
      assert.equal(ok.status, 'ok');
      assert.deepEqual(ok.value.volumes.map((v) => v.label), ['data', 'uploads', 'forms', 'private', 'backups']);
      assert.equal(ok.value.minPercent, 16);
      const warn = await run({ data: 40, uploads: 14, forms: 90, private: 70, backups: 30 });
      assert.equal(warn.status, 'warn');
      assert.deepEqual(warn.detail, ['disk_low_uploads']);
      const fail = await run({ data: 4, uploads: 14, forms: 90, private: 70 });
      assert.equal(fail.status, 'fail');
      assert.deepEqual(fail.detail, ['disk_low_data', 'disk_low_uploads', 'disk_unreadable_backups']);
      assert.ok(!JSON.stringify(fail).includes(PATH_MARK), 'no folder path in the answer');
    });

    await check('system health: the database answers ok, warns when slow, fails on error, unknown without ping', async () => {
      const db = (ping, extra = {}) => ({ name: 'json', ping, storageSize: async () => 1234, ...extra });
      const probe = async (d) => (await make({ db: d }).check()).probes.find((p) => p.key === 'database');
      const ok = await probe(db(async () => ({ pool: { total: 3, idle: 2, waiting: 0 } })));
      assert.equal(ok.status, 'ok');
      assert.deepEqual([ok.value.sizeBytes, ok.value.pool], [1234, { total: 3, idle: 2, waiting: 0 }]);
      const slow = await probe(db(async () => { await sleep(230); return {}; }));
      assert.deepEqual([slow.status, slow.detail], ['warn', ['database_slow']]);
      const down = await probe(db(async () => { throw new Error(`password=${SECRET_MARK}`); }));
      assert.deepEqual([down.status, down.detail], ['fail', ['database_error']]);
      assert.ok(!JSON.stringify(down).includes(SECRET_MARK));
      const none = await probe({ name: 'custom' });
      assert.deepEqual([none.status, none.detail], ['unknown', ['ping_missing']]);
      const real = await w.db.ping();
      assert.ok(real && real.pool === null);
      assert.ok((await w.db.storageSize()) > 0);
    });

    await check('system health: jobs warn on a failed or late run, fail after 3 failures in a row; off jobs are unknown', async () => {
      const now = Date.now();
      const ago = (min) => new Date(now - min * 60e3).toISOString();
      const row = (name, extra) => ({ name, minutes: 5, feature: null, on: true, running: false, lastRunAt: ago(1), lastOk: true, lastError: `/srv/${PATH_MARK}`, durationMs: 4, nextRunAt: null, failStreak: 0, ...extra });
      const probe = async (rows) => (await make({ jobs: () => fakeJobs(rows) }).check()).probes.find((p) => p.key === 'jobs');
      assert.equal((await probe([row('a.ok')])).status, 'ok');
      const failed = await probe([row('a.ok'), row('a.failed', { lastOk: false, failStreak: 1 })]);
      assert.deepEqual([failed.status, failed.detail], ['warn', ['job_failed']]);
      const late = await probe([row('a.late', { lastRunAt: ago(16) })]);
      assert.deepEqual([late.status, late.detail], ['warn', ['job_overdue']]);
      assert.equal((await probe([row('a.late', { lastRunAt: ago(14) })])).status, 'ok');
      const failing = await probe([row('a.failing', { lastOk: false, failStreak: 3 })]);
      assert.equal(failing.status, 'fail');
      assert.ok(failing.detail.includes('job_failing'));
      const offRow = await probe([row('a.off', { on: false, lastRunAt: ago(999) })]);
      assert.equal(offRow.status, 'ok');
      assert.deepEqual(offRow.value.jobs, []);
      assert.ok(!JSON.stringify(failing).includes(PATH_MARK), 'job errors are never shown');
    });

    await check('system health: jobs keep a failStreak that counts failures in a row and resets after a success', async () => {
      const { createJobs } = require('../../server/lib/jobs');
      const jobs = createJobs({ privateDir: path.join(w.tmp, 'jobs-private'), start: false, log: quiet });
      let fail = true;
      jobs.every('health.check-streak', { minutes: 5 }, async () => {
        if (fail) throw new Error('down');
        return { ok: true };
      });
      const streak = () => jobs.status().find((j) => j.name === 'health.check-streak').failStreak;
      assert.equal(streak(), 0);
      for (let i = 1; i <= 3; i += 1) {
        await jobs.run('health.check-streak');
        assert.equal(streak(), i);
      }
      fail = false;
      await jobs.run('health.check-streak');
      assert.equal(streak(), 0);
      await jobs.stop();
    });

    await check('system health: the samples ring keeps the newest 2,016 rows in health-samples.json, counts and times only', async () => {
      const { createSampleStore, RING } = require('../../server/lib/health/samples');
      const dir = path.join(w.tmp, 'ring');
      const store = createSampleStore(dir, { saveDelayMs: 1 });
      const t0 = Date.parse('2026-11-01T00:00:00Z');
      for (let i = 0; i < RING + 84; i += 1) store.add({ at: new Date(t0 + i * 300e3).toISOString(), diskMinPercent: 50, dbMs: 2, mailWaiting: 0, jobsFailing: 0, rssMb: 80, loopP99Ms: 12, name: 'Marker' });
      store.flush();
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'health-samples.json'), 'utf8'));
      assert.equal(RING, 2016);
      assert.equal(saved.samples.length, 2016);
      assert.equal(saved.samples[0].at, new Date(t0 + 84 * 300e3).toISOString());
      assert.deepEqual(Object.keys(saved.samples[0]).sort(), ['at', 'dbMs', 'diskMinPercent', 'jobsFailing', 'loopP99Ms', 'mailWaiting', 'rssMb']);
      const x = make({ privateDir: path.join(w.tmp, 'ring-job') });
      const out = await x.sample();
      assert.equal(out.overall, 'ok');
      assert.equal(x.history().samples.length, 1);
      assert.equal(x.history().samples[0].diskMinPercent, 50);
    });

    await check('system health: a failing probe notifies admin.health holders once per 6 hours, then "working again"; nobody else', async () => {
      let clock = Date.parse('2026-11-20T00:00:00Z');
      let percent = 3;
      const x = make({ clock: () => clock, statfs: async () => ({ bsize: 1, blocks: 100, bavail: percent }), privateDir: path.join(w.tmp, 'alerts') });
      const admin = await user('admin');
      const tick = async (min) => {
        clock += min * 60e3;
        await x.sample();
        return (await x.noticesFor(admin, 0)).filter((n) => n.key === 'disk');
      };
      assert.deepEqual((await tick(0)).map((n) => n.kind), ['health_problem']);
      await tick(5);
      await tick(5);
      assert.equal(x.samples.events().filter((e) => e.kind === 'health_problem').length, 1, 'once per 6 hours');
      await tick(6 * 60);
      assert.equal(x.samples.events().filter((e) => e.kind === 'health_problem').length, 2);
      percent = 12;
      await tick(5);
      assert.equal(x.samples.events().length, 2, 'disk still warns: no recovery yet');
      percent = 60;
      const after = await tick(5);
      assert.deepEqual(after.map((n) => n.kind).sort(), ['health_problem', 'health_recovered']);
      assert.ok(after.every((n) => n.href === '/system-health' && n.title.en && n.title.th));
      assert.deepEqual(await x.noticesFor(await user('officer'), 0), []);
      assert.deepEqual(await x.noticesFor(await user('student'), 0), []);
      off.add('systemHealth');
      try {
        assert.deepEqual(await x.noticesFor(admin, 0), []);
      } finally {
        off.delete('systemHealth');
      }
    });

    await check('system health: no folder path, connection string or secret in any answer; values are codes, numbers and short words', async () => {
      const x = make({ jobs: () => fakeJobs([{ name: 'a.b', minutes: 5, on: true, lastRunAt: new Date().toISOString(), lastOk: false, lastError: `${SECRET_MARK} /srv/${PATH_MARK}`, lastResult: { path: `/srv/${PATH_MARK}` }, failStreak: 1 }]) });
      const deep = x.view(await x.check({ deep: true }));
      const text = JSON.stringify(deep) + JSON.stringify(x.history());
      for (const bad of [SECRET_MARK, PATH_MARK, 'smtp.example.org', 'login.example.org', 'mailer', w.tmp]) assert.ok(!text.includes(bad), `no ${bad}`);
      assert.ok(!/[\\/]/.test(JSON.stringify(deep.probes.map((p) => p.value))), 'no slashes in values');
      assert.deepEqual(P.cleanValue({ a: '/etc/passwd', b: 'C:\\data', c: 'https://x.example', d: 'v22.1.0', e: 3.14159 }), { a: null, b: null, c: null, d: 'v22.1.0', e: 3.14 });
    });

    await check('system health: "check now" connects only to the configured SMTP host and SSO issuer', async () => {
      const seen = [];
      const x = make({
        connectImpl: async (target, ms) => { seen.push(['smtp', target.host, target.port, target.secure, ms <= 3000]); return 'smtp_tls_failed'; },
        fetchImpl: async (url, opts) => { seen.push(['fetch', url, opts.redirect]); return { ok: true, json: async () => ({ issuer: 'https://login.example.org', authorization_endpoint: 'https://login.example.org/a' }) }; },
      });
      const plain = (await x.check()).probes.find((p) => p.key === 'connections');
      assert.equal(plain.value.checked, false);
      assert.deepEqual(seen, [], 'nothing leaves the server without "check now"');
      const deep = (await x.check({ deep: true })).probes.find((p) => p.key === 'connections');
      assert.deepEqual(seen, [['smtp', 'smtp.example.org', 465, true, true], ['fetch', 'https://login.example.org/.well-known/openid-configuration', 'error']]);
      assert.deepEqual([deep.status, deep.value.smtp, deep.value.ssoIssuer, deep.detail], ['fail', 'smtp_tls_failed', 'sso_ok', ['smtp_tls_failed']]);
      seen.length = 0;
      const none = make({ env: {}, sso: () => ({ ready: false }), connectImpl: async () => { seen.push('smtp'); return 'smtp_ok'; }, fetchImpl: async () => { seen.push('fetch'); return null; } });
      const quietDeep = (await none.check({ deep: true })).probes.find((p) => p.key === 'connections');
      assert.deepEqual(seen, []);
      assert.deepEqual([quietDeep.status, quietDeep.value.smtp, quietDeep.value.ssoIssuer], ['ok', null, null]);
      const http = make({ sso: () => ({ ready: true, issuer: 'http://login.example.org' }), fetchImpl: async () => { seen.push('fetch'); return null; } });
      assert.equal((await http.check({ deep: true })).probes.find((p) => p.key === 'connections').value.ssoIssuer, 'sso_bad_address');
      assert.deepEqual(seen, []);
      const { smtpTargetOf } = require('../../server/lib/health');
      assert.deepEqual(smtpTargetOf({ SCX_SMTP_URL: 'smtp://u:p@mail.example.org' }), { host: 'mail.example.org', port: 587, secure: false, insecure: false });
      assert.equal(smtpTargetOf({ SCX_SMTP_URL: 'http://mail.example.org' }), null);
    });

    await check('system health: mail, runtime and security probes read the mail queue, the audit chain and key presence', async () => {
      const x = make({ mail: { enabled: () => true, waiting: () => 51, held: () => 2 }, hasKey: (k) => k !== 'twoFactor', settings: { ...w.settings, get: () => ({ site: { publicUrl: 'http://localhost' } }), verifyAudit: () => ({ ok: false, lines: 9 }) } });
      await x.sample();
      const by = Object.fromEntries((await x.check()).probes.map((p) => [p.key, p]));
      assert.deepEqual([by.mail.status, by.mail.detail], ['warn', ['mail_queue_long', 'mail_held']]);
      assert.equal(by.security.status, 'fail');
      assert.deepEqual(by.security.detail, ['audit_chain_broken', 'two_factor_key_missing', 'site_not_https']);
      assert.deepEqual(by.security.value.keys, { files: true, twoFactor: false, records: true });
      assert.equal(by.runtime.value.node, process.versions.node.split('.')[0], 'the main number of Node.js only');
      assert.ok(process.version.startsWith(`v${by.runtime.value.node}.`));
      const onDemo = (await make({ siteMode: 'demo' }).check()).probes;
      assert.equal(onDemo.find((p) => p.key === 'runtime').value.node, null, 'a demo site does not say it');
      for (const probes of [Object.values(by), onDemo]) assert.ok(!JSON.stringify(probes).includes(process.versions.node), 'the full version is sent');
      assert.equal(typeof by.runtime.value.rssMb, 'number');
      const offMail = (await make({ mail: { enabled: () => false } }).check()).probes.find((p) => p.key === 'mail');
      assert.deepEqual([offMail.status, offMail.detail], ['unknown', ['mail_off']]);
      assert.equal((await make().check()).overall, 'ok');
    });

    await check('system health: routes need admin.health at the root, answer 404 when off, cache for 60 s, limit "check now" to 6 an hour and audit it', async () => {
      const ctx = w.routeCtx();
      const r = routesOf(ctx);
      const x = require('../../server/lib/health').forCtx(ctx);
      const admin = await user('admin');
      const got = await r.call('GET', '/api/admin/health', { user: admin });
      assert.equal(got.status, 200, got.code);
      assert.deepEqual(Object.keys(got.out).sort(), ['at', 'deep', 'overall', 'probes']);
      assert.deepEqual(got.out.probes.map((p) => p.key).slice(0, 7), ['disk', 'database', 'mail', 'jobs', 'connections', 'runtime', 'security']);
      assert.equal((await r.call('GET', '/api/admin/health', { user: admin })).out.at, got.out.at, 'cached for 60 s');
      for (const who of ['officer', 'student', 'teacher']) assert.equal((await r.call('GET', '/api/admin/health', { user: await user(who) })).status, 403, who);
      assert.equal((await r.call('GET', '/api/admin/health', { user: { ...admin, active: false } })).status, 403);
      assert.deepEqual(Object.keys((await r.call('GET', '/api/admin/health/history', { user: admin })).out), ['samples']);
      audits.length = 0;
      for (let i = 0; i < 6; i += 1) assert.equal((await r.call('POST', '/api/admin/health/check', { user: admin })).status, 200);
      const seventh = await r.call('POST', '/api/admin/health/check', { user: admin });
      assert.equal(seventh.status, 429);
      assert.equal(audits.filter((a) => a.action === 'health_checked').length, 6);
      assert.ok(audits[0].name.startsWith('disk,database,mail,jobs,connections,runtime,security'));
      assert.ok(!JSON.stringify(audits).includes(SECRET_MARK) && !JSON.stringify(audits).includes('smtp.example.org'));
      assert.equal(x.session(admin).view, true);
      assert.equal(x.session(await user('officer')).view, false);
      off.add('systemHealth');
      try {
        for (const [m, p] of [['GET', '/api/admin/health'], ['POST', '/api/admin/health/check'], ['GET', '/api/admin/health/history'], ['GET', '/api/health/live']]) {
          assert.equal((await r.call(m, p, { user: null })).status, 404, `${m} ${p} off`);
        }
        await refused(Promise.resolve().then(() => r.routes.find((y) => y.pattern === '/api/admin/health').handler({ user: admin })), 'not_found', 404);
        assert.deepEqual(await ctx.noticeSources[0](admin, 0), []);
      } finally {
        off.delete('systemHealth');
      }
      assert.ok(r.routes.find((y) => y.pattern === '/api/health/live').opts.public);
      assert.ok(r.routes.filter((y) => y.pattern !== '/api/health/live').every((y) => y.pattern.startsWith('/api/admin/health') && !y.opts.public));
    });

    await check('system health: /api/health/live answers only { ok }, 503 when the database does not answer, 60 a minute per address', async () => {
      const make2 = (db) => routesOf(w.routeCtx({ db }));
      const up = make2({ ...w.db, ping: async () => ({}) });
      const ok = await up.call('GET', '/api/health/live', { res: {} });
      assert.deepEqual([ok.status, ok.out], [200, { ok: true }]);
      const down = make2({ ...w.db, ping: async () => { throw new Error(SECRET_MARK); } });
      const res = {};
      const bad = await down.call('GET', '/api/health/live', { res });
      assert.deepEqual([bad.status, bad.out], [503, { ok: false }]);
      let last = null;
      for (let i = 0; i < 60; i += 1) last = await up.call('GET', '/api/health/live', { res: {} });
      assert.equal(last.status, 429);
    });

    await check('system health: demo mode locks every admin health route; session key, page and menu row follow the right', async () => {
      const { createDemoGuard } = require('../../server/lib/demo-guard');
      const { createAccess } = require('../../server/lib/access');
      const guard = createDemoGuard({ access: createAccess({}), protectedIds: [], uploadBytes: 1, quotaBytes: 1, dirs: [] });
      for (const [m, p] of [['GET', '/api/admin/health'], ['POST', '/api/admin/health/check'], ['GET', '/api/admin/health/history']]) {
        assert.throws(() => guard.lockedRoute(m, p), (e) => e.code === 'demo_locked', `${m} ${p}`);
      }
      assert.doesNotThrow(() => guard.lockedRoute('GET', '/api/health/live'));
      const menus = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'menus.js'), 'utf8');
      assert.match(menus, /id: 'system-health', href: '\/system-health', icon: 'chart', label: 'health.nav', group: 'manage'[^\n]*me\.health && me\.health\.view/);
      const index = fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8');
      assert.match(index, /'\/system-health': \{ view: 'system-health', auth: true, needs: 'admin.health'[^\n]*feature: 'systemHealth'/);
      const auth = fs.readFileSync(path.join(root, 'server', 'api', 'auth.js'), 'utf8');
      assert.match(auth, /features\.on\('systemHealth'\) && health\(ctx\)\.on\(\) \? \{ health: health\(ctx\)\.session\(user\) \}/);
      for (const f of ['server/lib/health/index.js', 'server/lib/health/probes.js', 'server/lib/health/builtin.js', 'server/api/health.js', 'public/js/pages/system-health.js']) {
        const text = fs.readFileSync(path.join(root, ...f.split('/')), 'utf8');
        assert.ok(!/innerHTML/.test(text), `${f} never uses innerHTML`);
      }
    });

    await check('system health: a database that does not answer in time is a failure with database_timeout and sends a notice', async () => {
      const { DB_TIMEOUT_MS } = require('../../server/lib/health/builtin');
      assert.ok(DB_TIMEOUT_MS < P.TIMEOUT_MS);
      const x = make({ db: { name: 'json', ping: () => new Promise(() => {}), storageSize: async () => 1 }, privateDir: path.join(w.tmp, 'db-timeout') });
      await x.sample();
      const got = (await x.check()).probes.find((p) => p.key === 'database');
      assert.deepEqual([got.status, got.detail], ['fail', ['database_timeout']]);
      assert.deepEqual(x.samples.events().filter((e) => e.key === 'database').map((e) => [e.kind, e.status]), [['health_problem', 'fail']]);
      const sizeHangs = (await make({ db: { name: 'json', ping: async () => ({}), storageSize: () => new Promise(() => {}) } }).check()).probes.find((p) => p.key === 'database');
      assert.deepEqual([sizeHangs.status, sizeHangs.value.sizeBytes], ['ok', null]);
    });

    await check('system health: jobs of switched-off systems are not listed', async () => {
      const row = (name, on) => ({ name, minutes: 5, feature: on ? null : 'translator', on, running: false, lastRunAt: new Date().toISOString(), lastOk: on ? true : false, durationMs: 1, nextRunAt: null, failStreak: on ? 0 : 5 });
      const got = (await make({ jobs: () => fakeJobs([row('b.off', false), row('a.on', true)]) }).check()).probes.find((p) => p.key === 'jobs');
      assert.deepEqual(got.value.jobs.map((j) => j.name), ['a.on']);
      assert.deepEqual([got.status, got.detail, got.value.failing], ['ok', [], 0]);
    });

    await check('system health: the security probe reads a cached audit check that the health.sample job refreshes', async () => {
      let calls = 0;
      let intact = true;
      const settings = { ...w.settings, get: () => ({ site: { publicUrl: 'https://scholaryx.example.org' } }), verifyAudit: () => { calls += 1; return { ok: intact, lines: 7 }; } };
      const ctx = w.routeCtx({ settings, privateDir: path.join(w.tmp, 'audit-cache') });
      let job = null;
      ctx.jobs = { has: () => false, every: (name, opts, fn) => { if (name === 'health.sample') job = fn; } };
      require('../../server/lib/health/jobs').registerJobs(ctx);
      assert.equal(typeof job, 'function');
      const x = require('../../server/lib/health').forCtx(ctx);
      const before = (await x.check({ fresh: true })).probes.find((p) => p.key === 'security');
      assert.equal(calls, 0, 'the probe never runs verifyAudit itself');
      assert.deepEqual([before.status, before.detail, before.value.auditIntact, before.value.auditCheckedAt], ['unknown', ['audit_pending'], null, null]);
      await job();
      assert.equal(calls, 1);
      const after = (await x.check({ fresh: true })).probes.find((p) => p.key === 'security');
      assert.deepEqual([after.status, after.detail, after.value.auditIntact, after.value.auditLines], ['ok', [], true, 7]);
      assert.ok(after.value.auditCheckedAt);
      await x.check({ fresh: true });
      assert.equal(calls, 1);
      intact = false;
      await job();
      assert.equal(calls, 2);
      assert.equal((await x.check()).probes.find((p) => p.key === 'security').status, 'fail');
    });

    await check('system health: disk volumes are read in parallel and a slow volume times out on its own', async () => {
      const { VOLUME_MS } = require('../../server/lib/health/builtin');
      assert.ok(VOLUME_MS < P.TIMEOUT_MS);
      const inner = fakeStatfs({ data: 50, uploads: 50, forms: 50, private: 50, backups: 50 });
      const slow = async (dir) => { await sleep(400); return inner(dir); };
      let t0 = Date.now();
      const fast = (await make({ statfs: slow }).check()).probes.find((p) => p.key === 'disk');
      assert.ok(Date.now() - t0 < 1200, `took ${Date.now() - t0} ms`);
      assert.deepEqual([fast.status, fast.value.volumes.length], ['ok', 5]);
      t0 = Date.now();
      const hung = (await make({ statfs: (dir) => (dir.endsWith(`${PATH_MARK}-uploads`) ? new Promise(() => {}) : slow(dir)) }).check()).probes.find((p) => p.key === 'disk');
      const took = Date.now() - t0;
      assert.ok(took >= VOLUME_MS - 50 && took < P.TIMEOUT_MS, `took ${took} ms`);
      assert.deepEqual([hung.status, hung.detail], ['ok', ['disk_timeout_uploads']]);
      assert.deepEqual(hung.value.volumes.map((v) => v.status), ['ok', 'unknown', 'ok', 'ok', 'ok']);
    });

    await check('system health: an SSO discovery answer over 256 KB is refused as too large', async () => {
      const http = require('node:http');
      let mode = 'small';
      const good = JSON.stringify({ issuer: 'https://login.example.org', authorization_endpoint: 'https://login.example.org/a' });
      const server = http.createServer((req, res) => {
        if (mode === 'small') return res.end(good);
        const big = JSON.stringify({ issuer: 'https://login.example.org', authorization_endpoint: 'https://login.example.org/a', pad: 'x'.repeat(300 * 1024) });
        if (mode === 'length') {
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(big) });
          return res.end(big);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        for (let i = 0; i < big.length; i += 16384) res.write(big.slice(i, i + 16384));
        return res.end();
      });
      await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
      const port = server.address().port;
      try {
        const x = make({ fetchImpl: (url, opts) => fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, opts) });
        const conn = async () => (await x.check({ deep: true })).probes.find((p) => p.key === 'connections');
        assert.equal((await conn()).value.ssoIssuer, 'sso_ok');
        for (const m of ['length', 'chunked']) {
          mode = m;
          const got = await conn();
          assert.deepEqual([got.status, got.value.ssoIssuer, got.detail], ['fail', 'sso_too_large', ['sso_too_large']], m);
        }
      } finally {
        await new Promise((ok) => { server.close(ok); });
      }
    });

    await check('system health: in demo mode the session hides System health and no health notice is shown', async () => {
      const admin = await user('admin');
      const real = make({ siteMode: 'real' });
      assert.equal(real.session(admin).view, true);
      const demo = make({ siteMode: 'demo', clock: () => Date.parse('2026-11-20T00:00:00Z'), statfs: async () => ({ bsize: 1, blocks: 100, bavail: 1 }), privateDir: path.join(w.tmp, 'demo-notices') });
      assert.equal(demo.session(admin).view, false);
      await demo.sample();
      assert.ok(demo.samples.events().length > 0);
      assert.deepEqual(await demo.noticesFor(admin, 0), []);
    });

    await check('system health: probes from other systems join through useProbe and are absent when their feature is off', async () => {
      const { useProbe } = require('../../server/lib/health');
      if (!P.get('zz_check_probe')) useProbe({ key: 'zz_check_probe', feature: 'translator', order: 999, name: { en: 'Check probe', th: 'ทดสอบ' }, run: async () => ({ status: 'warn', value: { n: 1 }, detail: ['x_code', 'Bad Code!'] }) });
      try {
        const x = make();
        const got = (await x.check()).probes.find((p) => p.key === 'zz_check_probe');
        assert.deepEqual([got.status, got.detail], ['warn', ['x_code']]);
        off.add('translator');
        const gone = (await make().check()).probes.map((p) => p.key);
        assert.ok(!gone.includes('zz_check_probe'));
        assert.throws(() => useProbe({ key: 'zz_check_probe', run: async () => ({}) }), /already set/);
        assert.throws(() => useProbe({ key: 'Bad Key', run: async () => ({}) }), /bad probe key/);
      } finally {
        off.delete('translator');
      }
    });

    await check('system health: json last university sign-in is the newest successful SSO row in 400 days; postgres uses the same rules', async () => {
      const at = (d) => new Date(Date.now() - d * 864e5).toISOString();
      await w.db.addSignIn({ userId: w.ids.student, at: at(3), ok: true, reason: '', method: 'sso', ip: '', device: '' });
      await w.db.addSignIn({ userId: w.ids.student, at: at(1), ok: false, reason: 'x', method: 'sso', ip: '', device: '' });
      await w.db.addSignIn({ userId: w.ids.student, at: at(0.5), ok: true, reason: '', method: 'password', ip: '', device: '' });
      const got = await w.db.healthLastSignIn({ method: 'sso' });
      assert.ok(got && Math.abs(Date.parse(got) - Date.parse(at(3))) < 5000, got);
      const pgCalls = [];
      const pg = require('../../server/db/adapters/health-postgres')({ one: async (sql, params) => { pgCalls.push([sql, params]); return sql.includes('pg_database_size') ? { n: '42' } : sql.includes('scx_sign_ins') ? { at: new Date(0) } : { ok: 1 }; }, pool: { totalCount: 4, idleCount: 3, waitingCount: 1 } });
      assert.deepEqual(await pg.ping(), { pool: { total: 4, idle: 3, waiting: 1 } });
      assert.equal(await pg.storageSize(), 42);
      assert.equal(await pg.healthLastSignIn({ method: 'sso' }), new Date(0).toISOString());
      assert.match(pgCalls[2][0], /ok AND method = \$1 AND at >= now\(\) - interval '400 days' ORDER BY at DESC LIMIT 1/);
      assert.deepEqual(pgCalls[2][1], ['sso']);
    });
  } finally {
    w.cleanup();
  }
}

async function healthScaleChecks({ check, root }) {
  const students = Math.max(1000, Number(process.env.SCX_FIXTURE_STUDENTS) || 10000);
  const rows = students * 20;
  await check(`system health scale (json): the last university sign-in over ${rows} sign-in rows is one pass and fast`, async () => {
    const at0 = Date.now() - 300 * 864e5;
    const signIns = Array.from({ length: rows }, (_, i) => ({ id: `si${i}`, userId: 'u1', at: new Date(at0 + i * 1000).toISOString(), ok: i % 7 !== 0, method: i % 50 === 0 ? 'sso' : 'password' }));
    const store = require('../../server/db/adapters/health-json')({ data: { signIns }, file: path.join(root, 'package.json') });
    const started = Date.now();
    const last = await store.healthLastSignIn({ method: 'sso' });
    const expect = signIns.filter((r) => r.ok && r.method === 'sso').pop().at;
    assert.equal(last, expect);
    assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
    assert.ok((await store.storageSize()) > 0);
  });
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const crypto = require('node:crypto');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fxh${crypto.randomBytes(4).toString('hex')}`;
  try {
    await check(`system health scale (postgres): ping, size and the last university sign-in over ${rows} sign-in rows, one query each`, async () => {
      await client.query("INSERT INTO scx_users (id, student_id, email, name, password_hash) VALUES ($1, $1, $1 || '@example.org', 'Health Scale', 'x')", [tag]);
      await client.query(`INSERT INTO scx_sign_ins (id, user_id, at, ok, method)
        SELECT $1 || '_' || n, $1, now() - (n || ' seconds')::interval, n % 7 <> 0, CASE WHEN n % 50 = 7 THEN 'sso' ELSE 'password' END
        FROM generate_series(1, $2::int) n`, [tag, rows]);
      await client.query('ANALYZE scx_sign_ins');
      const orig = pg.Pool.prototype.query;
      let n = 0;
      pg.Pool.prototype.query = function counting(...a) {
        n += 1;
        return orig.apply(this, a);
      };
      let last;
      const started = Date.now();
      try {
        const ping = await db.ping();
        assert.ok(ping.pool && ping.pool.total >= 1);
        assert.ok((await db.storageSize()) > 0);
        last = await db.healthLastSignIn({ method: 'sso' });
      } finally {
        pg.Pool.prototype.query = orig;
      }
      assert.equal(n, 3, 'one query each');
      assert.ok(last);
      assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
      const plan = (await client.query("EXPLAIN SELECT at FROM scx_sign_ins WHERE ok AND method = 'sso' AND at >= now() - interval '400 days' ORDER BY at DESC LIMIT 1")).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, /Limit/, plan);
    });
  } finally {
    await client.query('DELETE FROM scx_users WHERE id = $1', [tag]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { healthChecks, healthScaleChecks, healthWorld, routesOf };
