'use strict';

const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const assert = require('node:assert/strict');
const { examWorld } = require('./exams');

const q = (o = {}) => ({ get: (k) => (o[k] === undefined ? '' : String(o[k])) });
const NOW = Date.parse('2031-03-10T03:00:00Z');
const PASSWORD = 'connections-check-pass-1';
const HOSTS = 'hooks.example.org, hooks2.example.org';

function fakeReq({ method = 'GET', headers = {}, ip = '198.51.100.7' } = {}) {
  const req = Readable.from([]);
  req.method = method;
  req.headers = { host: 'localhost', ...headers };
  req.socket = { remoteAddress: ip };
  return req;
}

function fakeRes() {
  const res = { headers: {}, statusCode: 200, headersSent: false, sent: null };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, h = {}) => {
    res.statusCode = status;
    for (const [k, v] of Object.entries(h)) res.headers[k.toLowerCase()] = v;
    res.headersSent = true;
  };
  res.end = (b) => { res.sent = b === undefined ? null : String(b); };
  return res;
}

async function integrationsWorld(root, opts = {}) {
  const w = await examWorld(root, opts);
  const { db, access, ids, units } = w;
  const { hashPassword } = require('../../server/lib/password');
  const hash = await hashPassword(PASSWORD);
  await db.createRole({ id: 'connections', name: { en: 'Connections', th: 'การเชื่อมต่อ' }, permissions: ['admin.integrations'], builtIn: false, requireTwoFactor: false, idleMinutes: 0 });
  const person = async (label, roles, home) => (await db.createUser({
    studentId: `ig${crypto.randomBytes(3).toString('hex')}`, email: `${crypto.randomBytes(4).toString('hex')}@example.org`, name: label, faculty: '', passwordHash: hash, role: 'staff', orgUnitId: home, roles,
  })).id;
  ids.igA = await person('Connections A', [{ roleId: 'connections', scopeUnitId: units.top.id }], units.top.id);
  ids.igB = await person('Connections B', [{ roleId: 'connections', scopeUnitId: units.top.id }], units.top.id);
  ids.igFac = await person('Connections Faculty', [{ roleId: 'connections', scopeUnitId: units.fac.id }], units.fac.id);
  await access.reload(db);
  await require('../lib/grant-keeper').confirmHolders(db, [ids.igA, ids.igB, ids.igFac]);
  await access.reload(db);
  const ctx = w.ctx;
  Object.assign(ctx, { auth: { listSessions: () => [] }, jobs: null, noticeSources: [], siteMode: 'real', demoGuard: null });
  const IG = require('../../server/lib/integrations');
  const x = IG.forCtx(ctx);
  x.env = { SCX_WEBHOOK_HOSTS: opts.hosts === undefined ? HOSTS : opts.hosts };
  let offset = 0;
  x.clock = () => NOW + offset;
  x.modeNow = () => 'real';
  x.log = { warn() {}, log() {}, error() {} };
  const clock = { add: (ms) => { offset += ms; }, reset: () => { offset = 0; } };
  const { createMachineRoutes } = require('../../server/lib/machine-routes');
  const machine = createMachineRoutes(ctx, {});
  const compile = (pattern) => {
    const keys = [];
    const source = pattern.split(/(:\w+)/).map((part) => {
      if (!/^:\w+$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      keys.push(part.slice(1));
      return '([^/]+)';
    }).join('');
    return { re: new RegExp(`^${source}$`), keys };
  };
  const routes = [];
  const fakeRoute = (method, pattern, handler, options = {}) => {
    if (pattern.startsWith('/api/v1/')) {
      machine.add({ method, pattern, ...compile(pattern), handler, feature: options.feature || null, machine: options.machine || null });
      return;
    }
    routes.push({ method, pattern, ...compile(pattern), handler, options });
  };
  require('../../server/api/integrations').register(fakeRoute, ctx);
  x.stopListening();
  const call = async (method, url, { user = null, body = undefined, query = {} } = {}) => {
    const r = routes.find((y) => y.method === method && y.re.test(url));
    if (!r) throw new Error(`no route ${method} ${url}`);
    if (r.options.feature && !ctx.features.on(r.options.feature)) return { status: 404, code: 'not_found' };
    const m = url.match(r.re);
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    try {
      const out = await r.handler({ req: fakeReq({ method }), res: fakeRes(), user, body, params, query: q(query) });
      return { out, status: 200 };
    } catch (err) {
      return { err, status: err.status, code: err.code };
    }
  };
  const api = async (pathname, { key = null, headers = {}, ip = '198.51.100.7', method = 'GET' } = {}) => {
    const res = fakeRes();
    const h = { ...headers };
    if (key) h.authorization = `Bearer ${key}`;
    try {
      await machine.dispatch(fakeReq({ method, headers: h, ip }), res, new URL(pathname, 'http://localhost'), { reading: false });
      return { status: res.statusCode, res, body: res.sent ? JSON.parse(res.sent) : null };
    } catch (err) {
      return { status: err.status, code: err.code, retryAfter: err.retryAfter, res };
    }
  };
  const prove = async () => {};
  const keyFor = async (who, body) => x.createKey(await w.user(who), { name: 'Check key', ...body }, { prove });
  return { ...w, ctx, x, IG, clock, routes, call, api, machine, prove, keyFor, NOW, PASSWORD };
}

async function integrationsChecks({ check, root }) {
  const w = await integrationsWorld(root);
  const { x, db, user, call, api, ids, audits, ctx, keyFor, units } = w;
  try {
    await check('integrations: every admin route needs admin.integrations held at the root (a faculty holder, the admin and a student get 403), a bad id is 404, proof is asked before a change', async () => {
      for (const who of ['igFac', 'admin', 'student', 'officer']) {
        assert.equal((await call('GET', '/api/admin/integrations/keys', { user: await user(who) })).status, 403, who);
        assert.equal((await call('GET', '/api/admin/integrations/settings', { user: await user(who) })).status, 403, who);
        assert.equal((await call('POST', '/api/admin/integrations/keys', { user: await user(who), body: { name: 'x', scopes: ['org.read'], password: PASSWORD } })).status, 403, who);
        assert.equal((await call('GET', '/api/admin/integrations/webhooks', { user: await user(who) })).status, 403, who);
      }
      const a = await user('igA');
      const list = await call('GET', '/api/admin/integrations/keys', { user: a });
      assert.equal(list.status, 200);
      assert.deepEqual(list.out.scopes.map((s) => [s.key, s.personal]), [['org.read', false], ['academics.read', false], ['announcements.read', false], ['documents.verify', false], ['people.read', true], ['enrolments.read', true]]);
      assert.equal((await call('GET', '/api/admin/integrations/keys/ak_00000000-0000-4000-8000-000000000000', { user: a })).status, 404);
      assert.equal((await call('GET', '/api/admin/integrations/keys/nonsense', { user: a })).status, 404);
      const noProof = await call('POST', '/api/admin/integrations/keys', { user: a, body: { name: 'No proof', scopes: ['org.read'] } });
      assert.deepEqual([noProof.status, noProof.code], [403, 'proof_needed']);
      const wrong = await call('POST', '/api/admin/integrations/keys', { user: a, body: { name: 'Wrong', scopes: ['org.read'], password: 'not-it' } });
      assert.equal(wrong.code, 'wrong_password');
      assert.equal(await db.countApiKeys({}), 0, 'nothing saved without proof');
      const made = await call('POST', '/api/admin/integrations/keys', { user: a, body: { name: 'Proved', scopes: ['org.read'], password: PASSWORD } });
      assert.equal(made.status, 200);
      assert.match(made.out.secret, /^scx_[0-9A-HJKMNP-TV-Z]{8}_[A-Za-z0-9_-]{43}$/);
      const bad = await call('POST', '/api/admin/integrations/keys', { user: a, body: { name: '', scopes: ['grades.read'], unitId: 'ou_nowhere', ratePerMinute: 0, expiresOn: '2020-01-01', extra: 1, password: PASSWORD } });
      assert.deepEqual([bad.status, bad.code, Object.keys(bad.err.data ? bad.err.data.fields || {} : bad.err.fields || {}).length > 0], [400, 'invalid_fields', true]);
      const s = (await call('GET', '/api/admin/integrations/settings', { user: a })).out;
      assert.deepEqual(s.settings, { maxKeys: 20, maxWebhooks: 10, defaultRate: 60, maxDays: 365 });
      assert.deepEqual(s.hosts, ['hooks.example.org', 'hooks2.example.org']);
      const off = await call('POST', '/api/admin/integrations/settings', { user: a, body: { settings: { maxKeys: 0 }, password: PASSWORD } });
      assert.equal(off.code, 'invalid_fields');
      const unknown = await call('POST', '/api/admin/integrations/settings', { user: a, body: { settings: { maxKeys: 5, secret: 1 }, password: PASSWORD } });
      assert.equal(unknown.code, 'invalid_fields');
      const saved = await call('POST', '/api/admin/integrations/settings', { user: a, body: { settings: { maxKeys: 5, maxWebhooks: 3, defaultRate: 30, maxDays: 90 }, password: PASSWORD } });
      assert.deepEqual(saved.out.settings, { maxKeys: 5, maxWebhooks: 3, defaultRate: 30, maxDays: 90 });
      assert.ok(audits.some((e) => e.action === 'integrations_settings_changed' && /maxKeys=5/.test(e.name)));
      await call('POST', '/api/admin/integrations/settings', { user: a, body: { settings: { maxKeys: 20, maxWebhooks: 10, defaultRate: 60, maxDays: 365 }, password: PASSWORD } });
    });

    await check('integrations: the session shows manage and webhooks only to root holders, never in demo mode; demo mode answers every admin route 403 demo_locked and the jobs skip', async () => {
      assert.deepEqual(x.session(await user('igA')), { manage: true, webhooks: true });
      assert.deepEqual(x.session(await user('igFac')), { manage: false, webhooks: false });
      assert.deepEqual(x.session(await user('admin')), { manage: false, webhooks: false });
      ctx.siteMode = 'demo';
      try {
        assert.deepEqual(x.session(await user('igA')), { manage: false, webhooks: false });
        for (const [m, u, body] of [['GET', '/api/admin/integrations/keys'], ['GET', '/api/admin/integrations/settings'], ['POST', '/api/admin/integrations/keys', { name: 'x', scopes: ['org.read'], password: PASSWORD }], ['GET', '/api/admin/integrations/webhooks']]) {
          const r = await call(m, u, { user: await user('igA'), body });
          assert.deepEqual([r.status, r.code], [403, 'demo_locked'], u);
        }
        assert.deepEqual(await x.runDeliveries(), { skipped: 'mode' });
        assert.deepEqual(await x.runExpire(), { skipped: 'mode' });
      } finally {
        ctx.siteMode = 'real';
      }
    });

    await check('integrations: off = gone — every admin route and every /api/v1/ route answers 404, no notices, the jobs skip; on again the keys still work', async () => {
      const made = await keyFor('igA', { scopes: ['org.read'] });
      assert.equal((await api('/api/v1/org/units', { key: made.secret })).status, 200);
      w.off.add('integrations');
      try {
        for (const [m, u] of [['GET', '/api/admin/integrations/keys'], ['GET', '/api/admin/integrations/settings'], ['GET', '/api/admin/integrations/webhooks'], ['POST', '/api/admin/integrations/keys']]) {
          assert.equal((await call(m, u, { user: await user('igA'), body: {} })).status, 404, u);
        }
        for (const p of ['/api/v1/org/units', '/api/v1/people', '/api/v1/sections/x/enrolments']) {
          const r = await api(p, { key: made.secret });
          assert.deepEqual([r.status, r.code], [404, 'not_found'], p);
        }
        assert.equal(x.on(), false);
        assert.deepEqual(await x.runDeliveries(), { skipped: 'off' });
        assert.deepEqual(await x.runExpire(), { skipped: 'off' });
        const sources = await Promise.all(ctx.noticeSources.map((fn) => fn(user('igA'), null)));
        assert.deepEqual(sources.flat(), []);
      } finally {
        w.off.delete('integrations');
      }
      assert.equal((await api('/api/v1/org/units', { key: made.secret })).status, 200, 'on again: the key works');
    });

    await check('integrations: /api/v1/ ignores cookies and sessions, answers no-store, keeps to the key unit, and pages with an opaque cursor (limit ≤ 200, a bad cursor is 400)', async () => {
      const k = await keyFor('igA', { scopes: ['org.read', 'academics.read'], unitId: units.fac.id });
      const noKey = await api('/api/v1/org/units', { headers: { cookie: 'scx_sid=planted' } });
      assert.deepEqual([noKey.status, noKey.code], [401, 'invalid_key']);
      const r = await api('/api/v1/org/units', { key: k.secret });
      assert.equal(r.status, 200);
      assert.equal(r.res.headers['cache-control'], 'no-store');
      const got = r.body.items.map((u) => u.id).sort();
      assert.deepEqual(got, [units.fac.id, units.dept.id].sort(), 'only the key unit and below');
      const page = await api('/api/v1/org/units?limit=1', { key: k.secret });
      assert.equal(page.body.items.length, 1);
      assert.ok(typeof page.body.next === 'string' && page.body.next.length > 0);
      const rest = await api(`/api/v1/org/units?limit=1&after=${encodeURIComponent(page.body.next)}`, { key: k.secret });
      assert.equal(rest.body.items.length, 1);
      assert.notEqual(rest.body.items[0].id, page.body.items[0].id);
      assert.equal(rest.body.next, null);
      assert.equal((await api('/api/v1/org/units?limit=5000', { key: k.secret })).status, 200, 'a large limit is cut to 200');
      for (const bad of ['limit=0', 'limit=-1', 'limit=abc', 'after=%7B', 'after=not-a-cursor']) {
        const b = await api(`/api/v1/org/units?${bad}`, { key: k.secret });
        assert.deepEqual([b.status, b.code], [400, 'bad_request'], bad);
      }
      const all = await keyFor('igA', { scopes: ['org.read'] });
      const everything = await api('/api/v1/org/units?limit=200', { key: all.secret });
      assert.ok(everything.body.items.length >= 6);
      assert.ok(everything.body.items.every((u) => !('secretHash' in u)));
      const before = await db.countApiCalls({ keyId: k.key.id });
      assert.ok(before >= 9, 'every call writes one row');
      const calls = await db.listApiCalls({ keyId: k.key.id, limit: 200 });
      assert.ok(calls.every((c) => c.route === '/api/v1/org/units' && !c.route.includes('?')), 'the route pattern, never the values');
    });

    await check('integrations: people and enrolments write one access-log row per person returned (viewer kind apikey), rows outside the key unit are 404, answers hold no hashes or records', async () => {
      const sec = await w.section('EX101', { teachers: ['teacher'], students: ['student', 'student2'] });
      const k = await x.createKey(await user('igA'), { name: 'People', scopes: ['people.read', 'enrolments.read'], unitId: units.dept.id }, { prove: w.prove });
      assert.equal(k.key.status, 'pending');
      await w.decide('igB', k.caseId, 'approve');
      const shown = await x.revealKey(await user('igA'), k.key.id, {}, { prove: w.prove });
      const before = await db.countDataAccess({});
      const people = await api('/api/v1/people?limit=200', { key: shown.secret });
      assert.equal(people.status, 200);
      const homes = new Set(people.body.items.map((p) => p.unitId));
      assert.deepEqual([...homes], [units.dept.id]);
      for (const p of people.body.items) assert.deepEqual(Object.keys(p).sort(), ['accountNumber', 'active', 'email', 'id', 'name', 'roles', 'unitId']);
      const rows = await db.listDataAccess({ what: 'api.people', limit: 500 });
      assert.equal(rows.length, people.body.items.length);
      assert.ok(rows.every((r) => r.viewerKind === 'apikey' && r.viewerRef === k.key.id && !r.viewerId));
      const far = await api(`/api/v1/people/${ids.far}`, { key: shown.secret });
      assert.equal(far.status, 404, 'outside the key unit');
      const one = await api(`/api/v1/people/${ids.student}`, { key: shown.secret });
      assert.equal(one.body.person.id, ids.student);
      const en = await api(`/api/v1/sections/${encodeURIComponent(sec.id)}/enrolments`, { key: shown.secret });
      assert.equal(en.status, 200);
      assert.deepEqual(en.body.items.map((r) => r.userId).sort(), [ids.student, ids.student2].sort());
      assert.deepEqual(en.body.teachers, [ids.teacher]);
      const enRows = await db.listDataAccess({ what: 'api.enrolments', limit: 500 });
      assert.deepEqual(enRows.map((r) => r.subjectId).sort(), [ids.student, ids.student2, ids.teacher].sort());
      assert.ok((await db.countDataAccess({})) > before);
      const plain = await keyFor('igA', { scopes: ['academics.read'] });
      const sections = await api('/api/v1/sections', { key: plain.secret });
      assert.ok(sections.body.items.length >= 1);
      assert.ok(sections.body.items.every((s) => !('teacherIds' in s)), 'no people in academics.read');
      const denied = await api('/api/v1/people', { key: plain.secret });
      assert.deepEqual([denied.status, denied.code], [403, 'scope_missing']);
    });

    await check('integrations: webhooks need SCX_WEBHOOK_HOSTS and the files key; only listed https hosts on 443 are taken, the secret is shown once and stored sealed, events become ids-only deliveries', async () => {
      const a = await user('igA');
      x.env = { SCX_WEBHOOK_HOSTS: '' };
      try {
        assert.equal(x.webhooksOn(), false);
        assert.equal((await call('GET', '/api/admin/integrations/webhooks', { user: a })).status, 404);
        assert.deepEqual(x.session(a), { manage: true, webhooks: false });
        const outsider = await user('student');
        for (const [method, url] of [['GET', '/api/admin/integrations/webhooks'], ['POST', '/api/admin/integrations/webhooks'], ['PUT', '/api/admin/integrations/webhooks/wh_x'],
          ['POST', '/api/admin/integrations/webhooks/wh_x/pause'], ['POST', '/api/admin/integrations/webhooks/wh_x/resume'], ['POST', '/api/admin/integrations/webhooks/wh_x/ping'],
          ['GET', '/api/admin/integrations/webhooks/wh_x/deliveries'], ['POST', '/api/admin/integrations/deliveries/wd_x/resend']]) {
          assert.equal((await call(method, url, { user: outsider, body: { password: PASSWORD } })).status, 404, `${method} ${url}: absent before rights`);
        }
        assert.equal((await call('GET', '/api/admin/integrations/keys', { user: outsider })).status, 403, 'keys still need the right');
      } finally {
        x.env = { SCX_WEBHOOK_HOSTS: HOSTS };
      }
      for (const [url, reason] of [['http://hooks.example.org/in', 'https_only'], ['https://evil.example/in', 'host_not_listed'], ['https://hooks.example.org:8443/in', 'port_443_only'],
        ['https://u:p@hooks.example.org/in', 'no_credentials'], ['https://hooks.example.org/in#x', 'no_fragment'], ['https://127.0.0.1/in', 'host_not_listed']]) {
        const r = await call('POST', '/api/admin/integrations/webhooks', { user: a, body: { name: 'Bad', url, events: ['case.decided'], password: PASSWORD } });
        assert.equal(r.code, 'invalid_fields', url);
        assert.equal(r.err.data ? r.err.data.fields.url : r.err.fields.url, reason, url);
      }
      const made = await call('POST', '/api/admin/integrations/webhooks', { user: a, body: { name: 'Main', url: 'https://hooks.example.org/in', events: ['case.decided', 'document.issued'], password: PASSWORD } });
      assert.equal(made.status, 200);
      assert.match(made.out.secret, /^whsec_[A-Za-z0-9_-]{43}$/);
      const stored = await db.getWebhook(made.out.webhook.id);
      assert.ok(!JSON.stringify(stored).includes(made.out.secret), 'the secret is stored sealed');
      assert.equal(require('../../server/lib/vault').openText('files', stored.secretSealed), made.out.secret);
      assert.ok(!JSON.stringify((await call('GET', '/api/admin/integrations/webhooks', { user: a })).out).includes(made.out.secret), 'never shown again');
      assert.ok(!audits.some((e) => JSON.stringify(e).includes(made.out.secret)), 'never audited');
      const n = await x.onEvent({ id: 'ev_1', event: 'case.decided', at: new Date(w.NOW).toISOString(), data: { caseId: 'wf_abc', status: 'approved', name: 'Somchai Private', note: 'free text here' } });
      assert.equal(n, 1);
      assert.equal(await x.onEvent({ id: 'ev_2', event: 'announcement.published', at: new Date(w.NOW).toISOString(), data: { announcementId: 'an_1' } }), 0, 'only subscribed events');
      const list = (await call('GET', `/api/admin/integrations/webhooks/${made.out.webhook.id}/deliveries`, { user: a })).out.deliveries;
      assert.equal(list.length, 1);
      assert.deepEqual(list[0].data, { caseId: 'wf_abc', type: null, status: 'approved', unitId: null }, 'ids only: the event fields, free text is dropped');
      ctx.siteMode = 'demo';
      try {
        assert.equal(await x.onEvent({ id: 'ev_3', event: 'case.decided', at: new Date(w.NOW).toISOString(), data: { caseId: 'wf_x' } }), 0, 'nothing is queued in demo mode');
      } finally {
        ctx.siteMode = 'real';
      }
      const changed = await call('PUT', `/api/admin/integrations/webhooks/${made.out.webhook.id}`, { user: a, body: { name: 'Main', url: 'https://hooks2.example.org/in', events: ['ping'], version: 99, password: PASSWORD } });
      assert.equal(changed.code, 'webhook_changed');
      const paused = await call('POST', `/api/admin/integrations/webhooks/${made.out.webhook.id}/pause`, { user: a, body: { version: 1, password: PASSWORD } });
      assert.equal(paused.out.webhook.status, 'paused');
      assert.equal((await call('POST', `/api/admin/integrations/webhooks/${made.out.webhook.id}/ping`, { user: a, body: { password: PASSWORD } })).code, 'webhook_state');
      const resumed = await call('POST', `/api/admin/integrations/webhooks/${made.out.webhook.id}/resume`, { user: a, body: { version: 2, password: PASSWORD } });
      assert.equal(resumed.out.webhook.status, 'active');
      for (const action of ['webhook_created', 'webhook_paused', 'webhook_resumed']) assert.ok(audits.some((e) => e.action === action), action);
    });

    await check('integrations: health probe and notices — a key expiring within 14 days and a switched-off webhook warn the holders only', async () => {
      const a = await user('igA');
      const soon = x.addDays(x.today(), 5);
      await x.createKey(a, { name: 'Soon', scopes: ['org.read'], expiresOn: soon }, { prove: w.prove });
      const hooks = await db.listWebhooks({});
      await db.saveWebhook({ ...hooks[0], status: 'disabled', disabledAt: new Date(w.NOW).toISOString() }, { expectedVersion: hooks[0].version });
      const forA = (await Promise.all(ctx.noticeSources.map((fn) => fn(a, null)))).flat();
      assert.ok(forA.some((n) => n.kind === 'integrations_key_expiring'));
      assert.ok(forA.some((n) => n.kind === 'integrations_webhook_disabled'));
      for (const n of forA) assert.ok(n.title.en && n.title.th && n.href.startsWith('/integrations'));
      const other = await user('student');
      assert.deepEqual((await Promise.all(ctx.noticeSources.map((fn) => fn(other, null)))).flat(), []);
      const probe = require('../../server/lib/health/probes').get('integrations');
      assert.ok(probe, 'the probe is registered');
      const out = await probe.run({ db });
      assert.equal(out.status, 'warn');
    });
  } finally {
    w.cleanup();
  }
}

async function integrationsPostgresChecks({ check, root }) {
  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { createDb } = require('../../server/db');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const db = await createDb(config, { root });
  const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl: opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false });
  await client.connect();
  const tag = `fx${crypto.randomBytes(4).toString('hex')}`;
  const keyId = `ak_${crypto.randomUUID()}`;
  const hookId = `wh_${crypto.randomUUID()}`;
  try {
    await check('integrations (postgres): keys, calls, webhooks and deliveries keep the json rules (versions, unique prefix, touch, due list, guarded update, finished-only purge)', async () => {
      const IG = require('../../server/lib/integrations');
      assert.ok(IG.supported(db), 'every method is there');
      const prefix = `Z${crypto.randomBytes(7).toString('hex').toUpperCase().replace(/[^0-9A-HJKMNP-TV-Z]/g, '0').slice(0, 7)}`;
      const k = await db.saveApiKey({ id: keyId, name: tag, note: '', prefix, secretHash: 'a'.repeat(64), scopes: ['org.read'], unitId: null, allowFrom: ['203.0.113.0/24'], ratePerMinute: 60, expiresOn: '2099-01-01', status: 'active', createdBy: 'u_x' }, { expectedVersion: 0 });
      assert.deepEqual([k.version, k.prefix, k.allowFrom, k.expiresOn], [1, prefix, ['203.0.113.0/24'], '2099-01-01']);
      assert.equal((await db.getApiKeyByPrefix(prefix)).id, keyId);
      await assert.rejects(db.saveApiKey({ ...k, id: `ak_${crypto.randomUUID()}` }, { expectedVersion: 0 }), (e) => e.code === 'SCX_CONFLICT' && e.field === 'prefix');
      await assert.rejects(db.saveApiKey({ ...k, name: 'x' }, { expectedVersion: 7 }), (e) => e.code === 'SCX_CONFLICT');
      assert.equal((await db.saveApiKey({ ...k, name: `${tag}2` }, { expectedVersion: 1 })).version, 2);
      assert.equal(await db.touchApiKey(keyId, '2031-03-10T03:00:00.000Z'), true);
      const touched = await db.getApiKey(keyId);
      assert.deepEqual([touched.version, touched.lastUsedAt], [2, '2031-03-10T03:00:00.000Z'], 'touch keeps the version');
      await db.addApiCall({ keyId, method: 'GET', route: '/api/v1/org/units', status: 200, ms: 3, ip: '203.0.113.1', rows: 2, at: '1990-01-01T00:00:00.000Z' });
      await db.addApiCall({ keyId, method: 'GET', route: '/api/v1/org/units', status: 429, ms: 1, ip: '203.0.113.1', rows: 0 });
      assert.deepEqual((await db.apiCallStats({ keyId })).map((r) => [r.route, r.status, r.n]).sort(), [['/api/v1/org/units', 200, 1], ['/api/v1/org/units', 429, 1]]);
      assert.equal(await db.countApiCalls({ keyId, from: '2000-01-01T00:00:00.000Z' }), 1);
      const hook = await db.saveWebhook({ id: hookId, name: tag, url: 'https://hooks.example.org/in', events: ['ping'], secretSealed: 'sealed', status: 'active', failures: 0, createdBy: 'u_x' }, { expectedVersion: 0 });
      assert.equal(hook.version, 1);
      const d1 = `wd_${crypto.randomUUID()}`;
      const d2 = `wd_${crypto.randomUUID()}`;
      assert.equal(await db.addWebhookDeliveries([
        { id: d1, webhookId: hookId, eventId: 'ev_1', event: 'ping', data: { webhookId: hookId }, status: 'pending', attempts: 0, nextAt: '1990-01-01T00:00:00.000Z', createdAt: '1990-01-01T00:00:00.000Z' },
        { id: d2, webhookId: hookId, eventId: 'ev_2', event: 'ping', data: {}, status: 'pending', attempts: 0, nextAt: '2999-01-01T00:00:00.000Z', createdAt: '1990-01-01T00:00:00.000Z' },
      ]), 2);
      const due = await db.dueWebhookDeliveries({ now: '2031-01-01T00:00:00.000Z', webhookIds: [hookId], limit: 10 });
      assert.deepEqual(due.map((d) => d.id), [d1]);
      assert.deepEqual(due[0].data, { webhookId: hookId });
      assert.equal(await db.updateWebhookDelivery(d1, { status: 'sent' }, { fromStatus: 'dead' }), null, 'a guarded update needs the stored status');
      assert.equal((await db.updateWebhookDelivery(d1, { status: 'dead', attempts: 6, nextAt: null, lastCode: 500, lastError: 'x' }, { fromStatus: 'pending' })).status, 'dead');
      assert.equal(await db.countWebhookDeliveriesBefore({ before: '2000-01-01T00:00:00.000Z' }) >= 1, true);
      await db.deleteWebhookDeliveriesBefore({ before: '2000-01-01T00:00:00.000Z', limit: 1000 });
      assert.equal(await db.getWebhookDelivery(d1), null, 'a finished delivery goes');
      assert.ok(await db.getWebhookDelivery(d2), 'a waiting delivery stays');
      const people = await db.listApiPeople({ unitIds: null, after: '', limit: 3 });
      assert.ok(people.length <= 3 && people.every((p, i) => i === 0 || p.id > people[i - 1].id) && people.every((p) => Array.isArray(p.roles)));
    });
  } finally {
    await client.query('DELETE FROM scx_webhook_deliveries WHERE webhook_id = $1', [hookId]).catch(() => {});
    await client.query('DELETE FROM scx_webhooks WHERE id = $1', [hookId]).catch(() => {});
    await client.query('DELETE FROM scx_api_calls WHERE key_id = $1', [keyId]).catch(() => {});
    await client.query('DELETE FROM scx_api_keys WHERE id = $1', [keyId]).catch(() => {});
    await client.end();
    if (typeof db.close === 'function') await db.close();
  }
}

module.exports = { integrationsChecks, integrationsPostgresChecks, integrationsWorld, fakeReq, fakeRes, NOW, PASSWORD, HOSTS };
