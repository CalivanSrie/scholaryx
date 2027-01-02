'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const versionAtLeast = (v, min) => {
  const a = String(v).split('.').map(Number);
  const b = String(min).split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};

async function postgresDb(root) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return null;
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  return createDb({ ...loadConfig().database, adapter: 'postgres' }, { root });
}

async function decisionsOpsChecks({ check, root, privateDir = '' }) {
  const appDir = path.join(root, '..', 'app');
  if (fs.existsSync(path.join(appDir, 'package-lock.json'))) {
    await check('ops 7: the mobile app build tool uses a tar without the known path and link flaws (8.0.2 or newer), and every Capacitor package is the same version', async () => {
      const lock = JSON.parse(fs.readFileSync(path.join(appDir, 'package-lock.json'), 'utf8'));
      const pkgs = lock.packages || {};
      const tars = Object.entries(pkgs).filter(([k]) => k === 'node_modules/tar' || k.endsWith('/node_modules/tar'));
      assert.ok(tars.length, 'tar is in the lock file');
      for (const [k, v] of tars) assert.ok(versionAtLeast(v.version, '8.0.2'), `${k} is ${v.version}`);
      const caps = ['cli', 'core', 'android', 'ios'].map((n) => (pkgs[`node_modules/@capacitor/${n}`] || {}).version);
      assert.ok(caps.every(Boolean), 'all four Capacitor packages are locked');
      assert.equal(new Set(caps).size, 1, `Capacitor versions ${caps.join(', ')}`);
    });
  }

  const opsDb = () => {
    const data = {};
    return { data, ...require('../../server/db/adapters/ops-json')({ data, persist: async () => {} }) };
  };

  await check('ops 6a: two server processes on one database that start the same job at the same moment run it once', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const db = opsDb();
    let runs = 0;
    let open;
    const gate = new Promise((r) => { open = r; });
    const work = async () => { runs += 1; await gate; return { ok: true }; };
    const a = createJobs({ start: false, db, holder: 'a', log: { warn() {} } });
    const b = createJobs({ start: false, db, holder: 'b', log: { warn() {} } });
    a.every('ops.mail', { minutes: 1440 }, work);
    b.every('ops.mail', { minutes: 1440 }, work);
    const first = a.run('ops.mail');
    await new Promise((r) => setImmediate(r));
    const pending = b.run('ops.mail');
    await new Promise((r) => setImmediate(r));
    open();
    const [, second] = await Promise.all([first, pending]);
    await Promise.all([a.stop(), b.stop()]);
    assert.equal(runs, 1);
    assert.deepEqual(second, { skipped: 'elsewhere' });
  });

  const contracts = async (kind, db) => {
    const tag = `grades.remind:2569-1|CS101|01:${crypto.randomBytes(4).toString('hex')}`;
    const job = `ops.daily-${crypto.randomBytes(4).toString('hex')}`;
    await check(`ops 6b (${kind}): a job run that finished well is not run again by another process before its interval, a failed one may be, and a process that died lets go after its hold ends`, async () => {
      const t = Date.parse('2026-12-12T00:00:00Z');
      const day = 24 * 3600e3;
      assert.equal(await db.claimJobRun(job, { holder: 'a', leaseMs: 600e3, gapMs: day - 60e3, now: t }), true);
      assert.equal(await db.claimJobRun(job, { holder: 'b', leaseMs: 600e3, gapMs: day - 60e3, now: t + 1000 }), false);
      assert.equal(await db.endJobRun(job, { holder: 'a', ok: true, now: t + 5000 }), true);
      assert.equal(await db.claimJobRun(job, { holder: 'b', leaseMs: 600e3, gapMs: day - 60e3, now: t + 3600e3 }), false);
      assert.equal(await db.claimJobRun(job, { holder: 'b', leaseMs: 600e3, gapMs: day - 60e3, now: t + day }), true);
      assert.equal(await db.endJobRun(job, { holder: 'b', ok: false, now: t + day + 1000 }), true);
      assert.equal(await db.claimJobRun(job, { holder: 'a', leaseMs: 600e3, gapMs: day - 60e3, now: t + day + 900e3 }), true);
      assert.equal(await db.claimJobRun(job, { holder: 'b', leaseMs: 600e3, gapMs: 0, now: t + day + 901e3 }), false);
      assert.equal(await db.claimJobRun(job, { holder: 'b', leaseMs: 600e3, gapMs: 0, now: t + day + 900e3 + 600e3 }), true);
      const both = await Promise.all(['a', 'b', 'c'].map((holder) => db.claimJobRun(`${job}.race`, { holder, leaseMs: 600e3, gapMs: 0, now: t })));
      assert.equal(both.filter(Boolean).length, 1);
    });

    await check(`ops 6c (${kind}): an email a job sends once per thing is claimed once across processes and retries, and may go again after its keep time`, async () => {
      const t = Date.parse('2026-12-12T00:00:00Z');
      assert.equal(await db.claimOnce(`${tag}:before`, { days: 1, now: t }), true);
      assert.equal(await db.claimOnce(`${tag}:before`, { days: 1, now: t + 1000 }), false);
      assert.equal(await db.claimOnce(`${tag}:overdue`, { days: 1, now: t + 1000 }), true);
      assert.equal(await db.claimOnce(`${tag}:before`, { days: 1, now: t + 2 * 864e5 }), true);
      if (db.data) assert.ok(!JSON.stringify(db.data).includes('CS101'), 'only a hash of the key is kept');
    });

    await check(`ops 14c (${kind}): stored sessions keep at most the newest few a person, hide ended ones, and are removed by person, key, start time or end time`, async () => {
      const t = Date.parse('2026-12-12T00:00:00Z');
      const who = `u-${crypto.randomBytes(4).toString('hex')}`;
      const keys = Array.from({ length: 4 }, () => crypto.randomBytes(32).toString('base64url'));
      for (let i = 0; i < 4; i += 1) await db.createWebSession({ key: keys[i], userId: who, expiresAt: t + 3600e3, lastSeen: t + i, device: `d${i}`, createdAt: t + i }, { maxPerUser: 3 });
      assert.deepEqual((await db.listWebSessions(who, { now: t })).map((r) => r.device), ['d1', 'd2', 'd3']);
      assert.equal(await db.getWebSession(keys[0], { now: t }), null);
      assert.equal((await db.getWebSession(keys[1], { now: t })).userId, who);
      assert.equal(await db.getWebSession(keys[1], { now: t + 3600e3 }), null);
      assert.equal(await db.touchWebSession(keys[1], t + 500), true);
      assert.equal((await db.getWebSession(keys[1], { now: t })).lastSeen, t + 500);
      assert.equal(await db.deleteWebSessions({ key: keys[3] }), 1);
      assert.equal(await db.deleteWebSessions({ userId: who }), 2);
      assert.equal((await db.listWebSessions(who, { now: t })).length, 0);
    });
  };
  await contracts('json', opsDb());
  const pgDb = await postgresDb(root);
  if (pgDb) {
    try {
      await contracts('postgres', pgDb);
    } finally {
      await pgDb.close();
    }
  }

  await check('ops 6d: the grade reminder job does not email teachers again when another process already sent that reminder', async () => {
    const { createReminders } = require('../../server/lib/grades/jobs');
    const db = opsDb();
    const section = { id: 'sec-1', termId: '2569-1', unitId: null, courseCode: 'CS101', section: '01' };
    Object.assign(db, {
      listTerms: async () => [{ id: '2569-1', status: 'active' }],
      listGradeSheets: async () => [],
      listSections: async () => [section],
    });
    const sent = [];
    const svc = {
      db, config: () => ({ remindDaysBefore: 7 }), today: () => '2026-12-15',
      academics: { window: async () => ({ endsOn: '2026-12-18' }) },
      infoOf: async () => ({}), teachersOf: async () => [{ id: 't1' }],
      mails: { reminder: (t) => sent.push(t.id) },
    };
    const one = createReminders(svc);
    const two = createReminders(svc);
    await one.remindDue();
    await two.remindDue();
    assert.deepEqual(sent, ['t1']);
  });

  await check('ops 16: moving open requests to the approval steps at start-up asks the database once per page which cases exist, not once per request', async () => {
    const { createRequestFlow, caseIdOf } = require('../../server/lib/approvals/requests');
    const requests = Array.from({ length: 450 }, (_, i) => ({ id: `rq${i}`, reference: `R-${i}`, status: 'submitted', userId: 'u1', history: [] }));
    const cases = new Set(requests.map((r) => caseIdOf(r.id)));
    let gets = 0;
    let batches = 0;
    const db = {
      ...opsDb(),
      listAllRequests: async ({ status, limit, offset }) => (status === 'submitted' ? requests.slice(offset, offset + limit) : []),
      getCase: async (id) => { gets += 1; return cases.has(id) ? { id } : null; },
      existingCaseIds: async (ids) => { batches += 1; return ids.filter((id) => cases.has(id)); },
    };
    const flow = createRequestFlow({ db, settings: { audit() {} }, access: { tree: () => ({ rootId: 'root', byId: new Map() }) }, engine: () => ({ ready: () => true }), log: { warn() {} } });
    const out = await flow.migrate();
    assert.deepEqual(out, { moved: 0, failed: 0 });
    assert.equal(gets, 0);
    assert.ok(batches <= 6, `${batches} batch reads`);
  });

  await check('ops 13: an approver with more than 5,000 waiting cases sees every one in the inbox, with the right total, the oldest first, and the student sees every own case', async () => {
    const { createEngine } = require('../../server/lib/workflow/engine');
    const { defineType } = require('../../server/lib/workflow/types');
    const types = new Map();
    defineType(types, 'ops.inbox', { defaultSteps: [{ id: 'one', name: { en: 'One' }, approvers: [{ kind: 'context', key: 'who' }] }] });
    const base = Date.parse('2026-01-01T00:00:00Z');
    const user = { id: 'u1', name: 'Approver', role: 'staff', active: true };
    const at = (i) => new Date(base + i * 1000).toISOString();
    const cases = Array.from({ length: 5003 }, (_, i) => ({
      id: `wf_ops${String(i).padStart(6, '0')}`, reference: `WF-${i}`, type: 'ops.inbox', status: 'pending', unitId: 'root', subjectUserId: 's1', createdBy: 's1', round: 1,
      context: { who: ['u1'] }, payload: {}, history: [], participants: [], updatedAt: at(i), createdAt: at(0),
      steps: [{ stepId: 'one', name: { en: 'One' }, approvers: [{ kind: 'context', key: 'who' }], status: 'active', assignees: ['u1'], escalated: [], decisions: [], activatedAt: at(i), dueAt: null }],
    }));
    const has = (v, x) => [].concat(v).includes(x);
    const db = {
      createCase: async () => null, getCase: async (id) => cases.find((c) => c.id === id) || null, updateCase: async () => null,
      getWorkflowFlow: async () => null, saveWorkflowFlow: async () => null, listDelegations: async () => [], createDelegation: async () => null, deleteDelegation: async () => false,
      findUserById: async (id) => (id === 'u1' ? user : { id, name: 'Student', studentId: '1', active: true }),
      listUsers: async ({ ids } = {}) => (ids || []).map((id) => ({ id, name: 'Student', active: true })),
      listCases: async ({ status, assignee, owner, limit = 50, offset = 0 } = {}) => cases
        .filter((c) => (!status || has(status, c.status)) && (!owner || c.subjectUserId === owner) && (!assignee || c.steps.some((s) => s.status === 'active' && s.assignees.some((a) => has(assignee, a)))))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(offset, offset + limit).map((c) => JSON.parse(JSON.stringify(c))),
    };
    const engine = createEngine({ db, access: { tree: () => ({ rootId: 'root', byId: new Map([['root', {}]]) }), can: () => false, permissions: () => [] }, types, log: { warn() {} } });
    const box = await engine.inbox(user, { limit: 20 });
    assert.equal(box.total, 5003);
    assert.equal(box.items.length, 20);
    assert.equal(box.items[0].reference, 'WF-0');
    assert.equal((await engine.summary(user)).waiting, 5003);
    assert.equal((await engine.mine({ id: 's1', name: 'Student', active: true }, { limit: 5 })).total, 5003);
  });

  await check('ops 30: the executive dashboard shows figures at most 90 minutes old, keeps a figure it had to work out for the next viewer, and the snapshot job starts a new pass every hour', async () => {
    const { dashboardWorld } = require('./dashboard');
    const w = await dashboardWorld(root);
    try {
      const { x, units, user, calls, data } = w;
      const viewer = await user('dashRoot');
      const query = { get: () => '' };
      const old = new Date(x.clock() - 5 * 3600e3).toISOString();
      await w.store.saveMetricSnapshot({ metric: 'students.active', unitId: units.top.id, termId: null, byKey: 'unit', day: x.today(), rows: [{ unit: units.campus.id, value: 999 }], computedAt: old });
      const first = await x.overview(viewer, query);
      const tile = first.tiles.find((t) => t.metric === 'students.active');
      assert.equal(tile.value, 15);
      assert.ok(x.clock() - Date.parse(tile.computedAt) < 60e3);
      calls.length = 0;
      await x.overview(viewer, query);
      assert.equal(calls.length, 0, 'the second viewer gets the figures kept by the first');
      x.perRun = 1000;
      assert.equal((await x.runCompute()).done, true);
      assert.equal((await x.runCompute()).saved, 0);
      const c = x.cursor();
      x.saveSettings('dashboardCursor', { day: c.day, next: c.next, startedAt: x.clock() - 61 * 60e3 });
      const again = await x.runCompute();
      assert.ok(again.saved > 0, 'a new pass after an hour');
      assert.ok(data.metricSnapshots.every((s) => s.day !== x.today() || x.clock() - Date.parse(s.computedAt) < 60e3));
    } finally {
      w.cleanup();
    }
  });

  await check('ops 15: the server notices when visitors reach it through a proxy it does not trust (every visitor would share the proxy\'s address in the limits), and stays quiet when the proxy is trusted or the headers come from the internet', async () => {
    const { proxyHeadersIgnored, useProxySettings } = require('../../server/lib/security');
    const req = (peer, headers) => ({ socket: { remoteAddress: peer }, headers });
    assert.equal(proxyHeadersIgnored(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' }), false), true);
    assert.equal(proxyHeadersIgnored(req('::ffff:10.0.0.5', { 'x-forwarded-for': '203.0.113.9' }), false), true);
    assert.equal(proxyHeadersIgnored(req('127.0.0.1', {}), false), false);
    assert.equal(proxyHeadersIgnored(req('198.51.100.4', { 'x-forwarded-for': '203.0.113.9' }), false), false);
    useProxySettings({ trustProxy: 'cloudflare' });
    try {
      assert.equal(proxyHeadersIgnored(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' }), true), false);
    } finally {
      useProxySettings({ trustProxy: true });
    }
    const src = fs.readFileSync(path.join(root, 'server', 'router.js'), 'utf8');
    assert.match(src, /proxyHeadersIgnored\(req, trustProxy\)/);
  });

  await check('ops 14a: sign-ins kept in the database are shared by every server process: a sign-in on one is known on another, and signing out or a role change on one ends it everywhere', async () => {
    const { openDbSessionStore, markSessionsReset } = require('../../server/lib/session-db');
    const { createAuth } = require('../../server/lib/auth');
    const db = opsDb();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ops-'));
    const opened = [];
    const open = async (o = {}) => {
      const s = await openDbSessionStore({ db, ttlHours: 8, maxPerUser: 3, log: { warn() {}, log() {} }, ...o });
      opened.push(s);
      return s;
    };
    try {
      const a = await open();
      const b = await open();
      const users = { 'u-1': { id: 'u-1', role: 'student', active: true } };
      const userDb = { findUserById: async (id) => users[id] || null };
      const authA = createAuth({ db: userDb, sessions: a, secureCookies: false });
      const authB = createAuth({ db: userDb, sessions: b, secureCookies: false });
      const res = { headers: {}, getHeader(n) { return this.headers[n]; }, setHeader(n, v) { this.headers[n] = v; } };
      await authA.startSession(res, users['u-1'], { headers: { 'user-agent': 'Firefox/130 Linux' } });
      const cookie = [].concat(res.headers['Set-Cookie'])[0].split(';')[0];
      const who = async (auth) => ((await auth.currentUser({ headers: { cookie, 'user-agent': 'Firefox/130 Linux' } })) || {}).id || null;
      assert.equal(await who(authB), 'u-1', 'the other process knows the sign-in');
      assert.equal((await authB.listSessions({ headers: { cookie } }, 'u-1')).length, 1);
      await authB.endAllSessions('u-1');
      assert.equal(await who(authA), null, 'signed out everywhere');
      assert.ok(!JSON.stringify(db.data).includes(cookie.split('=')[1]), 'only a hash of the token is stored');
      const tokens = [];
      for (let i = 0; i < 5; i += 1) tokens.push(await a.create('u-2', `device ${i}`));
      assert.equal((await b.listUser('u-2')).length, 3, 'at most maxPerUser sessions a person');
      assert.equal(await b.get(tokens[0]), null, 'the oldest ends first');
      const one = (await b.listUser('u-2', tokens[4])).find((x) => !x.current);
      assert.equal(await b.destroyOne('u-2', one.id), true);
      assert.equal((await a.listUser('u-2')).length, 2);
      const before = await a.create('u-3');
      markSessionsReset(dir, Date.now() + 1000);
      await open({ privateDir: dir });
      assert.equal(await a.get(before), null, 'a reset noted in the private folder signs everyone out at the next start');
      assert.ok(!fs.existsSync(path.join(dir, 'sessions.reset')));
      const crypto2 = require('node:crypto');
      const kept = 'k'.repeat(43);
      const token = crypto2.randomBytes(32).toString('base64url');
      const hash = crypto2.createHash('sha256').update(token).digest('base64url');
      const file = path.join(dir, 'sessions.json');
      fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: [[hash, 'u-4', Date.now() + 3600e3, Date.now(), 'Safari', Date.now()], [kept, 'u-5', Date.now() - 1, Date.now(), '', Date.now()]] }));
      const c = await open({ importFile: file });
      assert.equal((await c.get(token)).userId, 'u-4', 'people signed in before the move stay signed in');
      assert.equal(await db.getWebSession(kept), null, 'an ended one is not moved');
      assert.ok(!fs.existsSync(file), 'the old file is removed so it cannot come back');
    } finally {
      opened.forEach((s) => s.close());
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  if (process.env.SCX_DB_ADAPTER === 'postgres' && process.env.SCX_DB_URL) {
    await check('ops 14b (postgres): two server processes on one database share sign-ins: signed in on one, known on the other; signed out on the other, gone on the first', async () => {
      const { startServer, send } = require('./fuzz-server');
      const { testPort } = require('../lib/ports');
      const { hashPassword } = require('../../server/lib/password');
      const db = await postgresDb(root);
      const id = `ops${crypto.randomBytes(4).toString('hex')}`;
      const password = `Ops-${crypto.randomBytes(8).toString('hex')}`;
      try {
        await db.createUser({ studentId: id, email: `${id}@example.org`, name: 'Ops Two', faculty: '', passwordHash: await hashPassword(password), role: 'student' });
      } finally {
        await db.close();
      }
      const env = { SCX_JOBS: '0', SCX_DB_ADAPTER: 'postgres' };
      const a = await startServer({ root, port: await testPort(), env: privateDir ? { ...env, SCX_PRIVATE_DIR: privateDir } : env });
      const b = await startServer({ root, port: await testPort(), env: { ...env, SCX_PRIVATE_DIR: privateDir || a.dirs.private } });
      try {
        const login = await send(a.port, { method: 'POST', path: '/api/auth/login', body: { identifier: id, password }, headers: { 'Content-Type': 'application/json' }, timeout: 30000 });
        assert.equal(login.status, 200, login.text.slice(0, 300));
        const cookie = [].concat(login.headers['set-cookie'] || []).map((l) => l.split(';')[0]).find((x) => /scx_sid=/.test(x));
        const me = (port) => send(port, { path: '/api/me', headers: { Cookie: cookie }, timeout: 30000 });
        assert.equal((await me(b.port)).status, 200, 'the other process knows the sign-in');
        const out = await send(b.port, { method: 'POST', path: '/api/auth/logout', body: {}, headers: { 'Content-Type': 'application/json', Cookie: cookie }, timeout: 30000 });
        assert.ok(out.status < 300, `${out.status}`);
        assert.equal((await me(a.port)).status, 401, 'signed out on the first too');
      } finally {
        await a.stop();
        await b.stop();
      }
    });
  }

  await check('ops 17: the load test can run several server processes on one database, to measure the production machine the way it will run', async () => {
    const { parseArgs } = require('../load-test');
    assert.equal(parseArgs(['run', '--processes', '3']).processes, 3);
    assert.equal(parseArgs(['run']).processes, 1);
  });

  await check('ops 29: a daily job that failed is tried again in 15 minutes, then 30 and 60, and after three failed retries waits its normal interval', async () => {
    const { createJobs } = require('../../server/lib/jobs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-ops-'));
    try {
      const now = Date.parse('2026-12-12T03:00:00Z');
      const nextWith = (saved) => {
        fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify({ 'ops.daily': saved }));
        const jobs = createJobs({ privateDir: dir, now: () => now, log: { warn() {} } });
        jobs.every('ops.daily', { minutes: 1440 }, () => ({}));
        const next = Date.parse(jobs.status()[0].nextRunAt);
        jobs.stop();
        return next - now;
      };
      const at = (minutesAgo) => new Date(now - minutesAgo * 60e3).toISOString();
      assert.equal(nextWith({ lastRunAt: at(5), lastOk: false, failStreak: 1 }), 10 * 60e3);
      assert.equal(nextWith({ lastRunAt: at(5), lastOk: false, failStreak: 2 }), 25 * 60e3);
      assert.equal(nextWith({ lastRunAt: at(5), lastOk: false, failStreak: 3 }), 55 * 60e3);
      assert.equal(nextWith({ lastRunAt: at(5), lastOk: false, failStreak: 4 }), (1440 - 5) * 60e3);
      assert.equal(nextWith({ lastRunAt: at(5), lastOk: true, failStreak: 0 }), (1440 - 5) * 60e3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { decisionsOpsChecks };
